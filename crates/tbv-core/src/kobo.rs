//! Kobo (embre, 30 November 2026): sign in to a Kobo account and bring its
//! books and audiobooks into TBV.
//!
//! Kobo has no public way in, so TBV talks to Kobo's store the way a Kobo
//! e-reader does (as the open-source kobodl does), and that can stop working
//! whenever Kobo changes it. Signing in is the e-reader's own: TBV shows a
//! code, the person types it at kobo.com/activate while signed in there, and
//! Kobo hands TBV a token. TBV never sees the password. Each device signs in
//! for itself (embre chose), and the sign-in is kept on that device only.
//!
//! Only books Kobo sends without copy protection are brought in (Humble
//! Bundle's are). A protected one is never unlocked: it is listed as locked
//! and opens in Kobo's own app. The list of Kobo books is synced, so a book
//! one device brought in isn't fetched again by another.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::library::Library;
use crate::time::now_utc;

const AFFILIATE: &str = "Kobo";
const APP_VERSION: &str = "4.38.23171";
const PLATFORM_ID: &str = "00000000-0000-0000-0000-000000000373";
const DISPLAY_PROFILE: &str = "Android";
const DEVICE_OS: &str = "3.0.35+";
const USER_AGENT: &str =
    "Mozilla/5.0 (Linux; U; Android 2.0; en-us;) AppleWebKit/538.1 (KHTML, like Gecko) Version/4.0 Mobile Safari/538.1 (Kobo Touch 0373/4.38.23171)";
const AUTH: &str = "https://auth.kobobooks.com";
const STORE: &str = "https://storeapi.kobo.com";
/// Where the person types the code.
pub const ACTIVATE_URL: &str = "https://www.kobo.com/activate";

/// The device setting holding this device's Kobo sign-in.
pub const ACCOUNT_KEY: &str = "kobo.account";
/// The device setting with when this device last looked at the Kobo library.
pub const CHECKED_KEY: &str = "kobo.checked";

/// This device's Kobo sign-in. The ids are made up once, as an e-reader's are.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Account {
    pub email: String,
    pub user_id: String,
    pub user_key: String,
    pub device_id: String,
    pub serial: String,
    pub access_token: String,
    pub refresh_token: String,
}

/// What Commune shows about Kobo.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KoboStatus {
    /// The signed-in account's email, or None when signed out here.
    pub account: Option<String>,
    pub books: u32,
    pub audiobooks: u32,
    pub locked: u32,
    /// When this device last looked at the Kobo library.
    pub checked: Option<String>,
}

/// A book in the Kobo library.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KoboItem {
    /// Kobo's id for the book (its RevisionId).
    pub id: String,
    pub title: String,
    pub author: String,
    pub series: Option<String>,
    pub series_number: Option<String>,
    pub cover_url: Option<String>,
    pub audiobook: bool,
    /// Removed from the Kobo library ("archived"): Kobo hands over nothing
    /// until it's restored on kobo.com.
    pub archived: bool,
    /// The Kobo store's page for it.
    pub link: Option<String>,
    /// The download addresses the library listing gave (needed for audiobooks).
    #[serde(skip)]
    pub urls: Option<Value>,
}

/// A locked book, for the list of them.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LockedBook {
    pub id: String,
    pub title: String,
    pub author: String,
    pub cover_url: Option<String>,
    pub audiobook: bool,
    pub link: Option<String>,
}

/// What Kobo will hand over for one book.
#[derive(Debug, Clone, PartialEq)]
pub enum Fetch {
    /// A book file without copy protection, and its extension.
    File { url: String, extension: String },
    /// An audiobook: a list of its parts at this address.
    Audiobook { url: String },
    /// Copy-protected: never brought in.
    Locked,
    /// Kobo gave no file (removed from the library, say).
    Nothing,
}

/// A sign-in waiting for the code to be typed.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activation {
    /// The code to type at kobo.com/activate.
    pub code: String,
    pub url: String,
    #[serde(skip)]
    pub poll: String,
    #[serde(skip)]
    device_id: String,
    #[serde(skip)]
    serial: String,
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .user_agent(USER_AGENT)
        .build()
        .into()
}

fn offline(error: ureq::Error) -> Error {
    Error::Offline(format!("Kobo: {error}"))
}

fn read_json(mut response: ureq::http::Response<ureq::Body>) -> (u16, Value, ureq::http::HeaderMap) {
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let text = response.body_mut().with_config().limit(64 * 1024 * 1024).read_to_string().unwrap_or_default();
    (status, serde_json::from_str(&text).unwrap_or(Value::Null), headers)
}

fn changed() -> Error {
    Error::Cloud("Kobo answered in a way TBV doesn't understand. Kobo may have changed how its store works.".into())
}

fn hex_id(len: usize) -> String {
    let mut out = String::new();
    while out.len() < len {
        out.push_str(&crate::ids::new_record_id().replace('-', ""));
    }
    out.retain(|c| c.is_ascii_hexdigit());
    out.truncate(len);
    out.to_lowercase()
}

fn client_key() -> String {
    base64::engine::general_purpose::STANDARD.encode(PLATFORM_ID)
}

/// Asks Kobo for a sign-in code, as an e-reader does.
pub fn begin_sign_in() -> Result<Activation> {
    let device_id = hex_id(64);
    let serial = hex_id(32);
    let answer = agent()
        .get(format!("{AUTH}/ActivateOnWeb"))
        .query("pwspid", PLATFORM_ID)
        .query("wsa", AFFILIATE)
        .query("pwsdid", &device_id)
        .query("pwsav", APP_VERSION)
        .query("pwsdm", PLATFORM_ID)
        .query("pwspos", DEVICE_OS)
        .query("pwspov", "NA")
        .call()
        .map_err(offline)?;
    let mut answer = answer;
    if !answer.status().is_success() {
        return Err(Error::Cloud(format!("Kobo answered with status {}", answer.status().as_u16())));
    }
    let page = answer.body_mut().read_to_string().map_err(|e| Error::Offline(format!("Kobo: {e}")))?;
    let (poll, code) = activation_from_page(&page).ok_or_else(changed)?;
    Ok(Activation { code, url: ACTIVATE_URL.into(), poll, device_id, serial })
}

/// The address to ask whether the code was typed, and the code, from Kobo's activation page.
fn activation_from_page(page: &str) -> Option<(String, String)> {
    let start = page.find("data-poll-endpoint=\"")? + "data-poll-endpoint=\"".len();
    let end = page[start..].find('"')? + start;
    let poll = format!("{AUTH}{}", page[start..end].replace("&amp;", "&"));
    let marker = "%26code%3D";
    let at = page.find("qrcodegenerator/generate")?;
    let code_at = page[at..].find(marker)? + at + marker.len();
    let code: String = page[code_at..].chars().take_while(char::is_ascii_digit).collect();
    (!code.is_empty()).then_some((poll, code))
}

/// Whether the code has been typed: the account's email, id and key once it has.
pub fn poll_sign_in(activation: &Activation) -> Result<Option<(String, String, String)>> {
    let (status, body, _) = read_json(agent().post(&activation.poll).send_empty().map_err(offline)?);
    if !(200..300).contains(&status) {
        return Err(Error::Cloud(format!("Kobo answered with status {status}")));
    }
    Ok(completed_activation(&body))
}

fn completed_activation(body: &Value) -> Option<(String, String, String)> {
    if body.get("Status").and_then(Value::as_str) != Some("Complete") {
        return None;
    }
    let redirect = url::Url::parse(body.get("RedirectUrl")?.as_str()?).ok()?;
    let get = |name: &str| redirect.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    Some((get("email").unwrap_or_default(), get("userId")?, get("userKey")?))
}

/// Finishes signing in once the code was typed: registers this device with
/// the account and takes its token.
pub fn finish_sign_in(activation: &Activation, email: String, user_id: String, user_key: String) -> Result<Account> {
    let body = json!({
        "AffiliateName": AFFILIATE,
        "AppVersion": APP_VERSION,
        "ClientKey": client_key(),
        "DeviceId": activation.device_id,
        "PlatformId": PLATFORM_ID,
        "SerialNumber": activation.serial,
        "UserKey": user_key,
    });
    let (status, answer, _) = read_json(agent().post(format!("{STORE}/v1/auth/device")).send_json(&body).map_err(offline)?);
    if !(200..300).contains(&status) {
        return Err(Error::Cloud(format!("Kobo didn't finish signing in (status {status}).")));
    }
    let (access, refresh) = tokens(&answer).ok_or_else(changed)?;
    let user_key = answer.get("UserKey").and_then(Value::as_str).map(str::to_string).unwrap_or(user_key);
    Ok(Account {
        email,
        user_id,
        user_key,
        device_id: activation.device_id.clone(),
        serial: activation.serial.clone(),
        access_token: access,
        refresh_token: refresh,
    })
}

fn tokens(answer: &Value) -> Option<(String, String)> {
    if answer.get("TokenType").and_then(Value::as_str) != Some("Bearer") {
        return None;
    }
    let access = answer.get("AccessToken")?.as_str()?.to_string();
    let refresh = answer.get("RefreshToken")?.as_str()?.to_string();
    (!access.is_empty()).then_some((access, refresh))
}

/// Talks to Kobo's store as a signed-in device. A token that ran out is
/// renewed on the way; `renewed` says the account should be saved again.
pub struct Client {
    pub account: Account,
    pub renewed: bool,
    resources: Value,
    agent: ureq::Agent,
}

impl Client {
    pub fn new(account: Account) -> Result<Self> {
        let mut client = Self { account, renewed: false, resources: Value::Null, agent: agent() };
        let (_, init) = client.get_json(&format!("{STORE}/v1/initialization"), None)?;
        client.resources = init.get("Resources").cloned().ok_or_else(changed)?;
        Ok(client)
    }

    fn resource(&self, name: &str) -> Result<String> {
        self.resources.get(name).and_then(Value::as_str).map(str::to_string).ok_or_else(changed)
    }

    fn refresh(&mut self) -> Result<()> {
        let body = json!({
            "AppVersion": APP_VERSION,
            "ClientKey": client_key(),
            "PlatformId": PLATFORM_ID,
            "RefreshToken": self.account.refresh_token,
        });
        let (status, answer, _) = read_json(
            self.agent
                .post(format!("{STORE}/v1/auth/refresh"))
                .header("Authorization", &format!("Bearer {}", self.account.access_token))
                .send_json(&body)
                .map_err(offline)?,
        );
        if status == 401 || status == 403 {
            return Err(Error::SignedOut);
        }
        let (access, refresh) = tokens(&answer).ok_or(Error::SignedOut)?;
        self.account.access_token = access;
        self.account.refresh_token = refresh;
        self.renewed = true;
        Ok(())
    }

    /// A signed-in GET, renewing the token once if Kobo says it ran out.
    fn get_json(&mut self, url: &str, sync_token: Option<&str>) -> Result<(ureq::http::HeaderMap, Value)> {
        for attempt in 0..2 {
            let mut request = self.agent.get(url).header("Authorization", &format!("Bearer {}", self.account.access_token));
            if let Some(token) = sync_token.filter(|t| !t.is_empty()) {
                request = request.header("x-kobo-synctoken", token);
            }
            let (status, body, headers) = read_json(request.call().map_err(offline)?);
            match status {
                200..=299 => return Ok((headers, body)),
                401 if attempt == 0 => self.refresh()?,
                401 | 403 => return Err(Error::SignedOut),
                _ => return Err(Error::Cloud(format!("Kobo answered with status {status}"))),
            }
        }
        Err(Error::SignedOut)
    }

    /// Every book and audiobook in the account's library.
    pub fn library(&mut self) -> Result<Vec<KoboItem>> {
        let url = self.resource("library_sync")?;
        let mut items = Vec::new();
        let mut token = String::new();
        // Kobo hands the library over a page at a time; a guard stops a loop.
        for _ in 0..500 {
            let (headers, page) = self.get_json(&url, Some(&token))?;
            for entry in page.as_array().map(Vec::as_slice).unwrap_or_default() {
                if let Some(item) = item_from(entry) {
                    if let Some(old) = items.iter_mut().find(|i: &&mut KoboItem| i.id == item.id) {
                        *old = item;
                    } else {
                        items.push(item);
                    }
                }
            }
            let more = headers.get("x-kobo-sync").and_then(|v| v.to_str().ok()) == Some("continue");
            token = headers.get("x-kobo-synctoken").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
            if !more || token.is_empty() {
                break;
            }
        }
        Ok(items)
    }

    /// What Kobo will hand over for `item`.
    pub fn fetch(&mut self, item: &KoboItem) -> Result<Fetch> {
        let metadata_urls = item.urls.as_ref();
        if item.audiobook {
            return Ok(match metadata_urls.and_then(|urls| pick_url(urls, true)) {
                Some(Pick::Open(url, _)) => Fetch::Audiobook { url },
                Some(Pick::Locked) => Fetch::Locked,
                None => Fetch::Nothing,
            });
        }
        let url = self.resource("content_access_book")?.replace("{ProductId}", &item.id);
        let url = format!("{url}{}DisplayProfile={DISPLAY_PROFILE}", if url.contains('?') { '&' } else { '?' });
        let (_, answer) = self.get_json(&url, None)?;
        let urls = content_urls(&answer).filter(|u| u.as_array().is_some_and(|a| !a.is_empty())).or(metadata_urls.cloned());
        Ok(match urls.as_ref().and_then(|u| pick_url(u, false)) {
            Some(Pick::Open(url, extension)) => Fetch::File { url, extension },
            Some(Pick::Locked) => Fetch::Locked,
            None => Fetch::Nothing,
        })
    }

    /// Downloads `url` to `out`, telling `progress` the bytes so far and the
    /// size; it returns false to stop.
    pub fn download(&mut self, url: &str, out: &Path, progress: &mut dyn FnMut(u64, u64) -> bool) -> Result<()> {
        let mut request = self.agent.get(url).header("x-amz-request-payer", "requester");
        if url.contains("kobo.com") && !url.contains("amazonaws.com") {
            request = request.header("Authorization", &format!("Bearer {}", self.account.access_token));
        }
        let mut response = request.call().map_err(offline)?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(Error::Cloud(format!("Kobo answered with status {status} for a download")));
        }
        let size = response.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0);
        let partial = out.with_extension("downloading");
        let mut file = fs::File::create(&partial)?;
        let mut reader = response.body_mut().with_config().limit(u64::MAX).reader();
        let mut buffer = vec![0u8; 256 * 1024];
        let mut done = 0u64;
        loop {
            let n = std::io::Read::read(&mut reader, &mut buffer)?;
            if n == 0 {
                break;
            }
            file.write_all(&buffer[..n])?;
            done += n as u64;
            if !progress(done, size) {
                drop(file);
                let _ = fs::remove_file(&partial);
                return Err(Error::Unsuitable("Stopped".into()));
            }
        }
        file.flush()?;
        drop(file);
        fs::rename(&partial, out)?;
        Ok(())
    }

    /// Downloads an audiobook's parts into `folder`, numbered in order.
    pub fn download_audiobook(&mut self, url: &str, folder: &Path, progress: &mut dyn FnMut(u64, u64) -> bool) -> Result<()> {
        let mut request = self.agent.get(url).header("x-amz-request-payer", "requester");
        if url.contains("kobo.com") && !url.contains("amazonaws.com") {
            request = request.header("Authorization", &format!("Bearer {}", self.account.access_token));
        }
        let (status, list, _) = read_json(request.call().map_err(offline)?);
        if !(200..300).contains(&status) {
            return Err(Error::Cloud(format!("Kobo answered with status {status} for an audiobook")));
        }
        let parts = audiobook_parts(&list).ok_or_else(changed)?;
        fs::create_dir_all(folder)?;
        let width = parts.len().to_string().len().max(2);
        for (i, (part_url, extension)) in parts.iter().enumerate() {
            let out = folder.join(format!("{:0width$}.{extension}", i + 1));
            self.download(part_url, &out, progress)?;
        }
        Ok(())
    }
}

enum Pick {
    Open(String, String),
    Locked,
}

fn content_urls(answer: &Value) -> Option<Value> {
    answer.get("DownloadUrls").or_else(|| answer.get("ContentUrls")).cloned()
}

/// The first unprotected file among Kobo's URLs, or Locked when every one is protected.
fn pick_url(urls: &Value, audiobook: bool) -> Option<Pick> {
    let list = urls.as_array()?;
    let mut locked = false;
    let mut open: Vec<(i32, String, String)> = Vec::new();
    for u in list {
        let drm = u.get("DrmType").or_else(|| u.get("DRMType")).and_then(Value::as_str).unwrap_or("");
        let format = u.get("UrlFormat").or_else(|| u.get("Format")).and_then(Value::as_str).unwrap_or("").to_string();
        let Some(url) = u.get("DownloadUrl").or_else(|| u.get("Url")).and_then(Value::as_str).filter(|s| !s.is_empty()) else { continue };
        if !matches!(drm, "" | "None" | "SignedNoDrm") {
            locked = true;
            continue;
        }
        let (rank, extension) = match format.to_ascii_uppercase().as_str() {
            _ if audiobook => (0, "json".to_string()),
            "EPUB3" | "EPUB3FL" => (0, "epub".to_string()),
            "EPUB" => (1, "epub".to_string()),
            "KEPUB" => (2, "kepub.epub".to_string()),
            "PDF" => (3, "pdf".to_string()),
            _ => (9, "epub".to_string()),
        };
        open.push((rank, clean_url(url), extension));
    }
    open.sort_by_key(|o| o.0);
    match open.into_iter().next() {
        Some((_, url, extension)) => Some(Pick::Open(url, extension)),
        None if locked => Some(Pick::Locked),
        None => None,
    }
}

/// Kobo's own download addresses carry a `b` setting that has to go (as kobodl found).
fn clean_url(raw: &str) -> String {
    if raw.contains("amazonaws.com") {
        return raw.to_string();
    }
    match url::Url::parse(raw) {
        Ok(mut parsed) => {
            let kept: Vec<(String, String)> = parsed.query_pairs().filter(|(k, _)| k != "b").map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
            if kept.is_empty() {
                parsed.set_query(None);
            } else {
                parsed.query_pairs_mut().clear().extend_pairs(kept);
            }
            parsed.to_string()
        }
        Err(_) => raw.to_string(),
    }
}

fn audiobook_parts(list: &Value) -> Option<Vec<(String, String)>> {
    let spine = list.get("Spine")?.as_array()?;
    let mut parts: Vec<(i64, String, String)> = spine
        .iter()
        .filter_map(|p| {
            let id = p.get("Id").and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok())).unwrap_or(0);
            let url = p.get("Url")?.as_str()?.to_string();
            let ext = p.get("FileExtension").and_then(Value::as_str).unwrap_or("mp3").trim_start_matches('.').to_lowercase();
            Some((id, url, ext))
        })
        .collect();
    parts.sort_by_key(|p| p.0);
    (!parts.is_empty()).then(|| parts.into_iter().map(|(_, u, e)| (u, e)).collect())
}

/// The metadata of a library entry, and whether it's an audiobook.
fn entry_metadata(entry: &Value) -> Option<(&Value, bool)> {
    let new = entry.get("NewEntitlement").or_else(|| entry.get("ChangedEntitlement"))?;
    if let Some(m) = new.get("BookMetadata") {
        return Some((m, false));
    }
    new.get("AudiobookMetadata").map(|m| (m, true))
}

/// One library entry as a Kobo book, leaving out previews, refunds and subscriptions.
pub fn item_from(entry: &Value) -> Option<KoboItem> {
    let new = entry.get("NewEntitlement").or_else(|| entry.get("ChangedEntitlement"))?;
    let entitlement = new.get("BookEntitlement").or_else(|| new.get("AudiobookEntitlement"));
    if let Some(e) = entitlement {
        if e.get("Accessibility").and_then(Value::as_str) == Some("Preview") || e.get("IsLocked").and_then(Value::as_bool) == Some(true) {
            return None;
        }
    }
    let (meta, audiobook) = entry_metadata(entry)?;
    let id = meta.get("RevisionId").or_else(|| meta.get("Id")).and_then(Value::as_str)?.to_string();
    let title = meta.get("Title").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if title.is_empty() {
        return None;
    }
    let contributors = meta.get("ContributorRoles").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let mut authors: Vec<String> = contributors
        .iter()
        .filter(|c| c.get("Role").and_then(Value::as_str) == Some("Author"))
        .filter_map(|c| c.get("Name").and_then(Value::as_str).map(str::to_string))
        .collect();
    if authors.is_empty() {
        authors.extend(contributors.first().and_then(|c| c.get("Name")).and_then(Value::as_str).map(str::to_string));
    }
    let series = meta.get("Series").filter(|s| s.is_object());
    let image = meta.get("CoverImageId").or_else(|| meta.get("ImageId")).and_then(Value::as_str).filter(|s| !s.is_empty());
    let slug = meta.get("Slug").and_then(Value::as_str).filter(|s| !s.is_empty());
    Some(KoboItem {
        id,
        title,
        author: authors.join(" & "),
        series: series.and_then(|s| s.get("Name")).and_then(Value::as_str).map(str::to_string),
        series_number: series
            .and_then(|s| s.get("Number").or_else(|| s.get("NumberFloat")))
            .and_then(|n| n.as_str().map(str::to_string).or_else(|| n.as_f64().map(|f| f.to_string()))),
        cover_url: image.map(|i| format!("https://cdn.kobo.com/book-images/{i}/353/569/90/False/image.jpg")),
        audiobook,
        archived: entitlement.and_then(|e| e.get("IsRemoved")).and_then(Value::as_bool).unwrap_or(false),
        link: slug.map(|s| format!("https://www.kobo.com/{}/{s}", if audiobook { "audiobook" } else { "ebook" })),
        urls: content_urls(meta),
    })
}

/// A file name for a book: "Author - Title", with nothing a file system minds.
pub fn file_name(item: &KoboItem) -> String {
    let raw = if item.author.is_empty() { item.title.clone() } else { format!("{} - {}", item.author, item.title) };
    let mut name: String = raw.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { ' ' } else { c }).collect();
    name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    name.truncate(name.char_indices().nth(100).map(|(i, _)| i).unwrap_or(name.len()));
    name.trim_matches(['.', ' ']).to_string()
}

impl Library {
    pub fn kobo_account(&self) -> Result<Option<Account>> {
        Ok(self.setting(ACCOUNT_KEY)?.and_then(|s| serde_json::from_str(&s).ok()))
    }

    pub fn save_kobo_account(&self, account: Option<&Account>) -> Result<()> {
        match account {
            Some(a) => self.set_setting(ACCOUNT_KEY, &serde_json::to_string(a)?),
            None => {
                self.conn.execute("DELETE FROM device_settings WHERE key IN (?1, ?2)", params![ACCOUNT_KEY, CHECKED_KEY])?;
                Ok(())
            }
        }
    }

    pub fn kobo_status(&self) -> Result<KoboStatus> {
        let account = self.kobo_account()?;
        let count = |sql: &str| -> Result<u32> { Ok(self.conn.query_row(sql, [], |r| r.get(0))?) };
        Ok(KoboStatus {
            account: account.map(|a| a.email),
            books: count("SELECT COUNT(*) FROM kobo_items WHERE audiobook = 0 AND locked = 0")?,
            audiobooks: count("SELECT COUNT(*) FROM kobo_items WHERE audiobook = 1 AND locked = 0")?,
            locked: count("SELECT COUNT(*) FROM kobo_items WHERE locked = 1")?,
            checked: self.setting(CHECKED_KEY)?,
        })
    }

    /// Keeps the list of Kobo books up to date with what the account holds.
    pub fn save_kobo_items(&self, items: &[KoboItem]) -> Result<()> {
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for i in items {
            tx.execute(
                "INSERT INTO kobo_items (id, title, author, series, series_number, cover_url, link, audiobook, archived, locked, added_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10, ?10)
                 ON CONFLICT(id) DO UPDATE SET title = ?2, author = ?3, series = ?4, series_number = ?5,
                     cover_url = COALESCE(?6, cover_url), link = COALESCE(?7, link), audiobook = ?8, archived = ?9, updated_at = ?10
                 WHERE title IS NOT ?2 OR author IS NOT ?3 OR series IS NOT ?4 OR series_number IS NOT ?5
                     OR (?6 IS NOT NULL AND cover_url IS NOT ?6) OR (?7 IS NOT NULL AND link IS NOT ?7) OR audiobook IS NOT ?8 OR archived IS NOT ?9",
                params![i.id, i.title, i.author, i.series, i.series_number, i.cover_url, i.link, i.audiobook, i.archived, now],
            )?;
        }
        tx.commit()?;
        self.set_setting(CHECKED_KEY, &now)?;
        Ok(())
    }

    /// Kobo books not brought in by any device yet, and not locked or removed.
    pub fn kobo_to_fetch(&self) -> Result<Vec<KoboItem>> {
        let mut statement = self.conn.prepare(
            "SELECT id, title, author, series, series_number, cover_url, audiobook, link FROM kobo_items
             WHERE fetched_at IS NULL AND locked = 0 AND archived = 0 ORDER BY added_at, title",
        )?;
        let rows = statement.query_map([], |r| {
            Ok(KoboItem {
                id: r.get(0)?,
                title: r.get(1)?,
                author: r.get(2)?,
                series: r.get(3)?,
                series_number: r.get(4)?,
                cover_url: r.get(5)?,
                audiobook: r.get(6)?,
                archived: false,
                link: r.get(7)?,
                urls: None,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Marks a Kobo book as handed to the import queue, so no device fetches it again.
    pub fn kobo_fetched(&self, id: &str) -> Result<()> {
        self.conn.execute("UPDATE kobo_items SET fetched_at = ?2, updated_at = ?2 WHERE id = ?1", params![id, now_utc()])?;
        Ok(())
    }

    /// Marks a Kobo book as copy-protected: it's listed, never brought in.
    pub fn kobo_locked(&self, id: &str) -> Result<()> {
        self.conn.execute("UPDATE kobo_items SET locked = 1, updated_at = ?2 WHERE id = ?1 AND locked = 0", params![id, now_utc()])?;
        Ok(())
    }

    /// The locked Kobo books, for their list.
    pub fn kobo_locked_books(&self) -> Result<Vec<LockedBook>> {
        let mut statement = self.conn.prepare(
            "SELECT id, title, author, cover_url, audiobook, link FROM kobo_items WHERE locked = 1 ORDER BY title COLLATE NOCASE",
        )?;
        let rows = statement.query_map([], |r| {
            Ok(LockedBook { id: r.get(0)?, title: r.get(1)?, author: r.get(2)?, cover_url: r.get(3)?, audiobook: r.get(4)?, link: r.get(5)? })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Signed in here, and the Kobo library not looked at for `every`.
    pub fn kobo_due(&self, every: Duration) -> Result<bool> {
        if self.kobo_account()?.is_none() {
            return Ok(false);
        }
        let checked = self.setting(CHECKED_KEY)?.and_then(|c| chrono::DateTime::parse_from_rfc3339(&c).ok());
        Ok(checked.is_none_or(|c| chrono::Utc::now().signed_duration_since(c).to_std().unwrap_or_default() >= every))
    }

    /// The book's store page, for "Read in Kobo" when Kobo's app isn't there.
    pub fn kobo_link(&self, id: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT link FROM kobo_items WHERE id = ?1", [id], |r| r.get(0)).optional()?.flatten())
    }
}

/// Where downloads wait before the import queue takes them.
pub fn downloads_dir(library: &Library) -> PathBuf {
    library.books_dir().with_file_name("Kobo downloads")
}

#[cfg(test)]
mod tests;
