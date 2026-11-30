use serde_json::json;

use super::*;

fn entry(meta: Value, audiobook: bool, entitlement: Value) -> Value {
    if audiobook {
        json!({ "NewEntitlement": { "AudiobookEntitlement": entitlement, "AudiobookMetadata": meta } })
    } else {
        json!({ "NewEntitlement": { "BookEntitlement": entitlement, "BookMetadata": meta } })
    }
}

#[test]
fn reads_the_activation_page() {
    let page = r#"<div data-poll-endpoint="/ActivateOnWeb/Check?x=1&amp;y=2"></div>
        <img src="https://auth.kobobooks.com/qrcodegenerator/generate?url=https%3A%2F%2Fwww.kobo.com%2Factivate%3Fx%3D1%26code%3D482913&amp;s=1">"#;
    let (poll, code) = activation_from_page(page).unwrap();
    assert_eq!(poll, "https://auth.kobobooks.com/ActivateOnWeb/Check?x=1&y=2");
    assert_eq!(code, "482913");
    assert!(activation_from_page("<html>changed</html>").is_none());
}

#[test]
fn reads_a_finished_activation() {
    assert_eq!(completed_activation(&json!({ "Status": "Pending" })), None);
    let done = json!({ "Status": "Complete", "RedirectUrl": "kobo://UserAuthenticated?userId=u1&userKey=k1&email=a%40b.com" });
    assert_eq!(completed_activation(&done), Some(("a@b.com".into(), "u1".into(), "k1".into())));
}

#[test]
fn lists_books_and_audiobooks_but_not_previews_or_refunds() {
    let book = entry(
        json!({ "RevisionId": "r1", "Title": " Dune ", "ContributorRoles": [{ "Name": "Frank Herbert", "Role": "Author" }, { "Name": "Someone", "Role": "Translator" }],
                "Series": { "Name": "Dune", "Number": "1" }, "CoverImageId": "img1", "Slug": "dune",
                "DownloadUrls": [{ "DrmType": "None", "Format": "EPUB3", "Url": "https://storedownloads.kobo.com/x?b=1&c=2" }] }),
        false,
        json!({ "IsRemoved": false }),
    );
    let item = item_from(&book).unwrap();
    assert_eq!(item.id, "r1");
    assert_eq!(item.title, "Dune");
    assert_eq!(item.author, "Frank Herbert");
    assert_eq!(item.series.as_deref(), Some("Dune"));
    assert_eq!(item.series_number.as_deref(), Some("1"));
    assert_eq!(item.cover_url.as_deref(), Some("https://cdn.kobo.com/book-images/img1/353/569/90/False/image.jpg"));
    assert_eq!(item.link.as_deref(), Some("https://www.kobo.com/ebook/dune"));
    assert!(!item.audiobook && !item.archived);

    let audio = entry(json!({ "RevisionId": "a1", "Title": "Heard", "ContributorRoles": [{ "Name": "N. Arrator" }] }), true, json!({ "IsRemoved": true }));
    let item = item_from(&audio).unwrap();
    assert!(item.audiobook && item.archived);
    assert_eq!(item.author, "N. Arrator");

    let preview = entry(json!({ "RevisionId": "p", "Title": "Sample" }), false, json!({ "Accessibility": "Preview" }));
    assert!(item_from(&preview).is_none());
    let refunded = entry(json!({ "RevisionId": "q", "Title": "Gone" }), false, json!({ "IsLocked": true }));
    assert!(item_from(&refunded).is_none());
    assert!(item_from(&json!({ "DeletedTagEntitlement": {} })).is_none());
}

#[test]
fn picks_an_unprotected_file_and_never_a_protected_one() {
    let urls = json!([
        { "DrmType": "KDRM", "Format": "KEPUB", "Url": "https://storedownloads.kobo.com/locked" },
        { "DrmType": "None", "Format": "EPUB", "Url": "https://storedownloads.kobo.com/open?b=x&k=1" },
    ]);
    match pick_url(&urls, false) {
        Some(Pick::Open(url, ext)) => {
            assert_eq!(url, "https://storedownloads.kobo.com/open?k=1");
            assert_eq!(ext, "epub");
        }
        _ => panic!("expected the open file"),
    }
    let locked = json!([{ "DRMType": "AdobeDrm", "UrlFormat": "EPUB", "DownloadUrl": "https://x/y" }]);
    assert!(matches!(pick_url(&locked, false), Some(Pick::Locked)));
    assert!(pick_url(&json!([]), false).is_none());
}

#[test]
fn orders_audiobook_parts() {
    let list = json!({ "Spine": [
        { "Id": 1, "Url": "https://p/2", "FileExtension": "mp3" },
        { "Id": 0, "Url": "https://p/1", "FileExtension": ".MP3" },
    ] });
    assert_eq!(audiobook_parts(&list).unwrap(), vec![("https://p/1".to_string(), "mp3".to_string()), ("https://p/2".to_string(), "mp3".to_string())]);
    assert!(audiobook_parts(&json!({})).is_none());
}

#[test]
fn makes_safe_file_names() {
    let item = KoboItem { title: "What? A/B: \"Tale\"".into(), author: "Ann Author".into(), ..Default::default() };
    assert_eq!(file_name(&item), "Ann Author - What A B Tale");
}

#[test]
fn keeps_the_list_and_what_was_fetched_or_locked() {
    let (_dir, library) = crate::library::tests::open_temp_library();
    let a = KoboItem { id: "a".into(), title: "A".into(), ..Default::default() };
    let b = KoboItem { id: "b".into(), title: "B".into(), audiobook: true, ..Default::default() };
    let c = KoboItem { id: "c".into(), title: "C".into(), archived: true, ..Default::default() };
    library.save_kobo_items(&[a.clone(), b, c]).unwrap();
    let ids: Vec<String> = library.kobo_to_fetch().unwrap().into_iter().map(|i| i.id).collect();
    assert_eq!(ids, vec!["a", "b"]);
    library.kobo_fetched("a").unwrap();
    library.kobo_locked("b").unwrap();
    assert!(library.kobo_to_fetch().unwrap().is_empty());
    let status = library.kobo_status().unwrap();
    assert_eq!((status.books, status.audiobooks, status.locked), (2, 0, 1));
    assert!(status.checked.is_some());
    assert_eq!(library.kobo_locked_books().unwrap()[0].title, "B");
    // Seeing the list again keeps what was learned.
    library.save_kobo_items(&[KoboItem { title: "A, renamed".into(), ..a }]).unwrap();
    assert!(library.kobo_to_fetch().unwrap().is_empty());

    let account = Account { email: "a@b.com".into(), ..Default::default() };
    library.save_kobo_account(Some(&account)).unwrap();
    assert_eq!(library.kobo_status().unwrap().account.as_deref(), Some("a@b.com"));
    library.save_kobo_account(None).unwrap();
    let status = library.kobo_status().unwrap();
    assert!(status.account.is_none() && status.checked.is_none());
}
