//! Watching authors and single books (embre, 19 November): the books an
//! author has out or coming, and a book's release date, looked up on Google
//! Books (free, no account), Audible, Open Library (embre, 3 December: a
//! Kindle book out two days showed "No date found"; Open Library takes in
//! Amazon's listings), and Hardcover when it's connected (embre, 2 December:
//! new releases reach those first). The app keeps the
//! watch list and decides what counts as news: a book newly announced, or one
//! whose release date has come.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Error, Result};
use crate::hardcover::{graphql, Transport};
use crate::providers::Providers;
use crate::library::Library;
use crate::manage::{author_key, title_key};

/// A book found online for a watched author or book.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedBook {
    /// The same for every edition of the book: its title, compared loosely.
    pub key: String,
    pub title: String,
    pub authors: Vec<String>,
    /// When it comes out (or came out): "2027-03-04", "2027-03" or "2027".
    pub date: Option<String>,
    pub cover_url: Option<String>,
    /// Its page on the site that knew it first (Google Books, Hardcover or Audible).
    pub link: Option<String>,
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// Whether a book's authors include the one asked about.
fn by(authors: &[String], author: &str) -> bool {
    let want = author_key(&[author.to_string()]);
    want.is_empty() || authors.iter().any(|a| author_key(std::slice::from_ref(a)) == want)
}

/// A date as Google gives it, if it's one: "2027", "2027-03" or "2027-03-04".
fn date_of(v: &Value) -> Option<String> {
    let d = text(v)?;
    let ok = matches!(d.len(), 4 | 7 | 10) && d.chars().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == '-' } else { c.is_ascii_digit() });
    ok.then_some(d)
}

/// The books in a Google Books answer by `author`, one per title: the
/// edition with the most exact date, then the earliest.
pub fn books_from_google(data: &Value, author: &str) -> Vec<WatchedBook> {
    let mut found = Vec::new();
    for item in data["items"].as_array().into_iter().flatten() {
        let info = &item["volumeInfo"];
        let Some(title) = text(&info["title"]) else { continue };
        let authors: Vec<String> = info["authors"].as_array().map(|a| a.iter().filter_map(text).collect()).unwrap_or_default();
        found.push(WatchedBook {
            key: title_key(&title),
            title,
            authors,
            date: date_of(&info["publishedDate"]),
            cover_url: text(&info["imageLinks"]["thumbnail"]).map(|c| c.replace("http://", "https://")),
            link: text(&info["infoLink"]).or_else(|| text(&info["canonicalVolumeLink"])),
        });
    }
    one_per_title(vec![found], author)
}

/// Audible's answer as books by `author`, one per title.
pub fn books_from_audible(data: &Value, author: &str) -> Vec<WatchedBook> {
    let mut found = Vec::new();
    for p in data["products"].as_array().into_iter().flatten() {
        let Some(title) = text(&p["title"]) else { continue };
        let authors: Vec<String> = p["authors"].as_array().map(|a| a.iter().filter_map(|x| text(&x["name"])).collect()).unwrap_or_default();
        let cover = p["product_images"].as_object().and_then(|images| ["500", "1024", "252"].iter().find_map(|size| images.get(*size)).and_then(text));
        found.push(WatchedBook {
            key: title_key(&title),
            title,
            authors,
            date: date_of(&p["release_date"]),
            cover_url: cover.map(|c| c.replace("http://", "https://")),
            link: text(&p["asin"]).map(|asin| format!("https://www.audible.com/pd/{asin}")),
        });
    }
    one_per_title(vec![found], author)
}

/// Hardcover's answer (a list of books) as books by `author`, one per title.
pub fn books_from_hardcover(data: &Value, author: &str) -> Vec<WatchedBook> {
    let mut found = Vec::new();
    for b in data["books"].as_array().into_iter().flatten() {
        let Some(title) = text(&b["title"]) else { continue };
        let authors: Vec<String> = b["contributions"].as_array().map(|c| c.iter().filter_map(|x| text(&x["author"]["name"])).collect()).unwrap_or_default();
        found.push(WatchedBook {
            key: title_key(&title),
            title,
            authors,
            date: date_of(&b["release_date"]),
            cover_url: text(&b["image"]["url"]),
            link: text(&b["slug"]).map(|slug| format!("https://hardcover.app/books/{slug}")),
        });
    }
    one_per_title(vec![found], author)
}

/// Books from every source as one list by `author`: one per title, with the
/// earliest date any source gives (then the most exact), so a reprint or a
/// later audiobook never makes an old book look unreleased.
fn one_per_title(lists: Vec<Vec<WatchedBook>>, author: &str) -> Vec<WatchedBook> {
    let mut found: Vec<WatchedBook> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for mut book in lists.into_iter().flatten() {
        if book.key.is_empty() || book.authors.is_empty() || !by(&book.authors, author) || not_one_book(&book.title) {
            continue;
        }
        book.date = book.date.and_then(|d| real_date(&d));
        match at.get(&book.key) {
            None => {
                at.insert(book.key.clone(), found.len());
                found.push(book);
            }
            Some(&i) => {
                let kept = &mut found[i];
                let better = match (&book.date, &kept.date) {
                    (Some(_), None) => true,
                    (Some(new), Some(old)) => {
                        let common = new.len().min(old.len());
                        new[..common] < old[..common] || (new[..common] == old[..common] && new.len() > old.len())
                    }
                    _ => false,
                };
                if better {
                    kept.date = book.date;
                }
                if kept.cover_url.is_none() {
                    kept.cover_url = book.cover_url;
                }
                if kept.link.is_none() {
                    kept.link = book.link;
                }
            }
        }
    }
    // Hardcover keeps placeholder records for books it hasn't named yet
    // (embre, 5 December: "Medieval England", dated 2200, was really The
    // Frugal Wizard's Handbook for Surviving Medieval England): an undated
    // title that is only the end of another title by the author is that book.
    let keys: Vec<String> = found.iter().map(|b| b.key.clone()).collect();
    found.retain(|b| b.date.is_some() || b.key.split(' ').count() < 2 || !keys.iter().any(|k| k != &b.key && k.ends_with(&format!(" {}", b.key))));
    found
}

/// A date sites write for a book they don't have one for yet is no date:
/// 2100 or later (Hardcover's "2200-01-01"). A 1 January date is usually a
/// guess at the year, so only the year is kept.
fn real_date(date: &str) -> Option<String> {
    let year: u32 = date.get(..4)?.parse().ok()?;
    if year >= 2100 {
        return None;
    }
    Some(if date.len() == 10 && date.ends_with("-01-01") { date[..4].to_string() } else { date.to_string() })
}

/// Whether a listing is a translation listed with its original title
/// ("Elantris / Elantris (Spanish)") or a box set of books, not one book.
fn not_one_book(title: &str) -> bool {
    let t = title.to_lowercase();
    t.contains(" / ") || ["box set", "boxed set", "boxset", "box-set", "collection set"].iter().any(|w| t.contains(w))
}

/// The answers of every source asked, as one list: an error only when none of them answered.
fn combine(answers: Vec<Result<Vec<WatchedBook>>>, author: &str) -> Result<Vec<WatchedBook>> {
    // Nowhere to look (no provider in use, Hardcover not signed in): "Couldn't
    // check", never "No date found", which would say the sources were asked.
    if answers.is_empty() {
        return Err(Error::Unsuitable(crate::providers::NOWHERE.into()));
    }
    if answers.iter().all(Result::is_err) {
        return Err(answers.into_iter().find_map(Result::err).unwrap_or_else(|| Error::Offline("No source could be reached.".into())));
    }
    Ok(one_per_title(answers.into_iter().filter_map(Result::ok).collect(), author))
}

fn audible(params: &[(&str, &str)]) -> Result<Value> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        .user_agent(concat!("The Bound Vigil/", env!("CARGO_PKG_VERSION"), " (desktop eBook reader)"))
        .build()
        .into();
    let mut request = agent
        .get("https://api.audible.com/1.0/catalog/products")
        .query("num_results", "50")
        .query("response_groups", "contributors,media,product_attrs");
    for (k, v) in params {
        request = request.query(*k, *v);
    }
    let mut response = request.call().map_err(|e| Error::Offline(format!("Audible couldn't be reached: {e}")))?;
    response.body_mut().read_json().map_err(|e| Error::Offline(format!("Audible's answer couldn't be read: {e}")))
}

/// Open Library's answer as books by `author`, one per title. Its dates are
/// written many ways ("Dec 01, 2026", "2026-12-01", "2026"): the earliest
/// full one is kept.
pub fn books_from_open_library(data: &Value, author: &str) -> Vec<WatchedBook> {
    let mut found = Vec::new();
    for d in data["docs"].as_array().into_iter().flatten() {
        let Some(title) = text(&d["title"]) else { continue };
        let authors: Vec<String> = d["author_name"].as_array().map(|a| a.iter().filter_map(text).collect()).unwrap_or_default();
        let mut dates: Vec<String> = d["publish_date"].as_array().into_iter().flatten().filter_map(|v| v.as_str().and_then(written_date)).collect();
        if let Some(year) = d["first_publish_year"].as_i64() {
            dates.push(year.to_string());
        }
        found.push(WatchedBook {
            key: title_key(&title),
            title,
            authors,
            date: earliest(dates),
            cover_url: d["cover_i"].as_i64().map(|id| format!("https://covers.openlibrary.org/b/id/{id}-M.jpg")),
            link: text(&d["key"]).map(|key| format!("https://openlibrary.org{key}")),
        });
    }
    one_per_title(vec![found], author)
}

/// A date as people write it, as "2026-12-01", "2026-12" or "2026".
fn written_date(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if let Some(d) = date_of(&Value::String(raw.to_string())) {
        return Some(d);
    }
    const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let words: Vec<String> = raw.to_ascii_lowercase().split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect();
    let year = words.iter().find(|w| w.len() == 4 && w.chars().all(|c| c.is_ascii_digit()))?;
    let month = words.iter().find_map(|w| MONTHS.iter().position(|m| w.starts_with(m)).filter(|_| w.chars().all(|c| c.is_ascii_alphabetic())));
    let day = words.iter().find(|w| (1..=2).contains(&w.len()) && w.chars().all(|c| c.is_ascii_digit())).and_then(|d| d.parse::<u32>().ok()).filter(|d| (1..=31).contains(d));
    Some(match (month, day) {
        (Some(m), Some(d)) => format!("{year}-{:02}-{d:02}", m + 1),
        (Some(m), None) => format!("{year}-{:02}", m + 1),
        _ => year.clone(),
    })
}

/// The earliest of some dates (then the most exact).
fn earliest(dates: Vec<String>) -> Option<String> {
    dates.into_iter().reduce(|kept, new| {
        let common = new.len().min(kept.len());
        if new[..common] < kept[..common] || (new[..common] == kept[..common] && new.len() > kept.len()) {
            new
        } else {
            kept
        }
    })
}

fn open_library(params: &[(&str, &str)]) -> Result<Value> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        .user_agent(concat!("The Bound Vigil/", env!("CARGO_PKG_VERSION"), " (eBook reader)"))
        .build()
        .into();
    let mut request = agent
        .get("https://openlibrary.org/search.json")
        .query("fields", "key,title,author_name,first_publish_year,publish_date,cover_i")
        .query("limit", "60");
    for (k, v) in params {
        request = request.query(*k, *v);
    }
    let mut response = request.call().map_err(|e| Error::Offline(format!("Open Library couldn't be reached: {e}")))?;
    response.body_mut().read_json().map_err(|e| Error::Offline(format!("Open Library's answer couldn't be read: {e}")))
}

const HARDCOVER_BOOK: &str = "title release_date slug image { url } contributions(limit: 3) { author { name } }";

/// `key`: the person's own key; None only on the owner's devices (providers.rs).
fn ask(q: &str, newest: bool, key: Option<&str>) -> Result<Value> {
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(20))).build().into();
    let mut request = agent.get("https://www.googleapis.com/books/v1/volumes").query("q", q).query("maxResults", "40").query("printType", "books");
    if let Some(key) = key {
        request = request.query("key", key);
    }
    if newest {
        request = request.query("orderBy", "newest");
    }
    let mut response = request.call().map_err(|e| Error::Offline(format!("Google Books couldn't be reached: {e}")))?;
    response.body_mut().read_json().map_err(|e| Error::Offline(format!("Google Books' answer couldn't be read: {e}")))
}

/// A title without its subtitle or series note, as sites file it: "Zeroed
/// (Meridian Book 1)" is "Zeroed", "Sea Shifter: An Urban Fantasy" is "Sea
/// Shifter". Searching with the whole title found nothing where a site
/// keeps only the main title (the same cut as `title_key`).
fn main_title(title: &str) -> &str {
    let main = title.split([':', '(', '[']).next().unwrap_or(title).trim();
    if main.is_empty() { title.trim() } else { main }
}

/// Text for a Hardcover `_ilike` pattern that matches only itself.
fn like_text(text: &str) -> String {
    text.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// An author's books on Hardcover, newest first (Watching, and Sanctum's
/// suggestions when Hardcover is connected).
pub fn hardcover_author_books(net: &dyn Transport, token: &str, author: &str) -> Result<Vec<WatchedBook>> {
    let author = author.trim();
    if author.is_empty() {
        return Ok(Vec::new());
    }
    graphql(
        net,
        token,
        &format!(
            "query ($name: String!) {{ books(where: {{contributions: {{author: {{name: {{_ilike: $name}}}}}}}}, \
             order_by: {{release_date: desc_nulls_last}}, limit: 60) {{ {HARDCOVER_BOOK} }} }}"
        ),
        // Any capitals: "Kaz velveto" on the site is still the author watched.
        serde_json::json!({ "name": like_text(author) }),
    )
    .map(|d| books_from_hardcover(&d, author))
}

/// Runs the searches of the providers in use at once; the answers in the order given.
fn each_provider<'a>(searches: Vec<Box<dyn FnOnce() -> Result<Vec<WatchedBook>> + Send + 'a>>) -> Vec<Result<Vec<WatchedBook>>> {
    std::thread::scope(|scope| {
        let running: Vec<_> = searches.into_iter().map(|search| scope.spawn(search)).collect();
        running
            .into_iter()
            .map(|h| h.join().unwrap_or_else(|_| Err(Error::Offline("a search stopped unexpectedly".into()))))
            .collect()
    })
}

/// An author's books, out or coming, from every provider in use at once.
/// `hardcover` is the person's Hardcover connection, when there is one.
pub fn author_books(author: &str, hardcover: Option<(&dyn Transport, &str)>, providers: &Providers) -> Result<Vec<WatchedBook>> {
    let author = author.trim();
    if author.is_empty() {
        return Ok(Vec::new());
    }
    let mut searches: Vec<Box<dyn FnOnce() -> Result<Vec<WatchedBook>> + Send + '_>> = Vec::new();
    if providers.uses("google") {
        let key = providers.google_key();
        searches.push(Box::new(move || {
            let q = format!("inauthor:\"{author}\"");
            // The newest for what's coming, and the usual order too, so an old book
            // in a new edition is seen with its first date and isn't taken for new.
            let newest = ask(&q, true, key)?;
            let usual = ask(&q, false, key).unwrap_or_default();
            let items: Vec<Value> = [&newest, &usual].iter().flat_map(|d| d["items"].as_array().cloned().unwrap_or_default()).collect();
            Ok(books_from_google(&serde_json::json!({ "items": items }), author))
        }));
    }
    if providers.uses("audible") {
        searches.push(Box::new(move || audible(&[("author", author), ("products_sort_by", "-ReleaseDate")]).map(|d| books_from_audible(&d, author))));
    }
    if providers.uses("openlibrary") {
        searches.push(Box::new(move || open_library(&[("author", author), ("sort", "new")]).map(|d| books_from_open_library(&d, author))));
    }
    let mut answers = each_provider(searches);
    if let Some((net, token)) = hardcover {
        answers.push(hardcover_author_books(net, token, author));
    }
    combine(answers, author)
}

/// One book, by its title and author, from every source at once: None when
/// none of them knows it, an error when none of them could be asked.
pub fn find_book(title: &str, author: &str, hardcover: Option<(&dyn Transport, &str)>, providers: &Providers) -> Result<Option<WatchedBook>> {
    let key = title_key(title);
    if key.is_empty() {
        return Ok(None);
    }
    let whole_title = title;
    let (title, author) = (main_title(title), author.trim());
    let with_author = |mut params: Vec<(&'static str, String)>| {
        if !author.is_empty() {
            params.push(("author", author.to_string()));
        }
        params
    };
    let mut searches: Vec<Box<dyn FnOnce() -> Result<Vec<WatchedBook>> + Send + '_>> = Vec::new();
    if providers.uses("google") {
        let google_key = providers.google_key();
        searches.push(Box::new(move || {
            let mut q = format!("intitle:\"{title}\"");
            if !author.is_empty() {
                q.push_str(&format!(" inauthor:\"{author}\""));
            }
            ask(&q, false, google_key).map(|d| books_from_google(&d, author))
        }));
    }
    if providers.uses("audible") {
        let params = with_author(vec![("title", title.to_string())]);
        searches.push(Box::new(move || {
            let params: Vec<(&str, &str)> = params.iter().map(|(k, v)| (*k, v.as_str())).collect();
            audible(&params).map(|d| books_from_audible(&d, author))
        }));
    }
    if providers.uses("openlibrary") {
        let params = with_author(vec![("title", title.to_string())]);
        searches.push(Box::new(move || {
            let params: Vec<(&str, &str)> = params.iter().map(|(k, v)| (*k, v.as_str())).collect();
            open_library(&params).map(|d| books_from_open_library(&d, author))
        }));
    }
    let mut answers = each_provider(searches);
    if let Some((net, token)) = hardcover {
        answers.push(
            graphql(
                net,
                token,
                // The main title alone, or with a subtitle or series note after it.
                &format!(
                    "query ($title: String!, $whole: String!, $subtitled: String!, $noted: String!, $bracketed: String!) {{ books(where: {{_or: [\
                     {{title: {{_ilike: $title}}}}, {{title: {{_ilike: $whole}}}}, {{title: {{_ilike: $subtitled}}}}, \
                     {{title: {{_ilike: $noted}}}}, {{title: {{_ilike: $bracketed}}}}]}}, limit: 30) {{ {HARDCOVER_BOOK} }} }}"
                ),
                serde_json::json!({
                    "title": like_text(title),
                    // The whole title as watched, too, for a site that keeps it so.
                    "whole": like_text(whole_title.trim()),
                    "subtitled": format!("{}:%", like_text(title)),
                    "noted": format!("{} (%", like_text(title)),
                    "bracketed": format!("{} [%", like_text(title)),
                }),
            )
            .map(|d| books_from_hardcover(&d, author)),
        );
    }
    Ok(combine(answers, author)?.into_iter().find(|b| b.key == key))
}

/// A book found online, as the library is asked about it (embre, 4 December:
/// watch news and books watched by hand are checked against the library).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchProbe {
    pub title: String,
    #[serde(default)]
    pub authors: Vec<String>,
    /// Its series and number there, when they're known.
    #[serde(default)]
    pub series: Option<String>,
    #[serde(default)]
    pub number: Option<f64>,
}

/// A book of the library as it's compared.
struct Held {
    title: String,
    authors: HashSet<String>,
    series: String,
    number: Option<f64>,
}

/// Each author as it compares: "Stoker, Bram" and "Bram Stoker" alike.
fn author_keys(authors: &[String]) -> HashSet<String> {
    authors.iter().map(|a| author_key(std::slice::from_ref(a))).filter(|k| !k.is_empty()).collect()
}

fn fold(s: &str) -> String {
    s.trim().to_lowercase()
}

impl WatchProbe {
    /// Whether this book of the library is the one asked about: the same
    /// series and number, or (when the library's copy has no other number in
    /// that series) the same title, loosely, by the same author. An author
    /// unknown on either side doesn't stand in the way.
    fn is(&self, held: &Held, authors: &HashSet<String>) -> bool {
        let same_author = authors.is_empty() || held.authors.is_empty() || !authors.is_disjoint(&held.authors);
        if !same_author {
            return false;
        }
        let series = self.series.as_deref().map(fold).filter(|s| !s.is_empty());
        if let (Some(series), Some(number)) = (&series, self.number) {
            if *series == held.series {
                if let Some(at) = held.number {
                    // "Book 7" is never book 1 of the same name.
                    return (at - number).abs() < 1e-6;
                }
            }
        }
        let title = title_key(&self.title);
        !title.is_empty() && title == held.title
    }
}

impl Library {
    /// The library's books as they're compared with books found online.
    fn held_books(&self) -> Result<Vec<Held>> {
        let sql = format!(
            "SELECT COALESCE(o_title.value, f_title.value, b.title), COALESCE(o_authors.value, f_authors.value, b.authors), \
             COALESCE(o_series.value, f_series.value, b.series), \
             CASE WHEN o_series_index.value = '' THEN NULL ELSE COALESCE(CAST(o_series_index.value AS REAL), CAST(NULLIF(f_series_index.value, '') AS REAL), b.series_index) END \
             {}",
            // Owned, shown or not: a hidden book is never "new" (embre's spec, 28 December).
            crate::home::book_from_owned()
        );
        let mut statement = self.conn.prepare(&sql)?;
        let rows = statement.query_map([], |r| {
            Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<f64>>(3)?))
        })?;
        let mut held = Vec::new();
        for row in rows {
            let (title, authors, series, number) = row?;
            let authors: Vec<String> = authors.and_then(|a| serde_json::from_str(&a).ok()).unwrap_or_default();
            held.push(Held { title: title_key(&title.unwrap_or_default()), authors: author_keys(&authors), series: fold(&series.unwrap_or_default()), number });
        }
        Ok(held)
    }

    /// For each book asked about, whether the library has it, in any format
    /// (embre, 4 December): by title and author, or by its series and number.
    pub fn has_watched_books(&self, books: &[WatchProbe]) -> Result<Vec<bool>> {
        if books.is_empty() {
            return Ok(Vec::new());
        }
        let held = self.held_books()?;
        Ok(books
            .iter()
            .map(|b| {
                let authors = author_keys(&b.authors);
                held.iter().any(|h| b.is(h, &authors))
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn one_book_per_title_with_the_most_exact_date() {
        let data = json!({ "items": [
            { "volumeInfo": { "title": "The Winds of Winter", "authors": ["George R. R. Martin"], "publishedDate": "2027", "infoLink": "https://books.google.com/a" } },
            { "volumeInfo": { "title": "The Winds of Winter: A Song of Ice and Fire", "authors": ["George R.R. Martin"], "publishedDate": "2027-03-04", "imageLinks": { "thumbnail": "http://books.google.com/c.jpg" } } },
            { "volumeInfo": { "title": "Fire & Blood", "authors": ["George R. R. Martin"], "publishedDate": "2018-11-20" } },
            { "volumeInfo": { "title": "A Guide to Westeros", "authors": ["Someone Else"], "publishedDate": "2020" } },
            { "volumeInfo": { "title": "No Authors" } },
            { "volumeInfo": { "title": "Odd Date", "authors": ["George R. R. Martin"], "publishedDate": "2019-01-01T00:00" } }
        ]});
        let found = books_from_google(&data, "George R. R. Martin");
        let titles: Vec<&str> = found.iter().map(|b| b.title.as_str()).collect();
        assert_eq!(titles, ["The Winds of Winter", "Fire & Blood", "Odd Date"]);
        assert_eq!(found[0].date.as_deref(), Some("2027-03-04"));
        assert_eq!(found[0].cover_url.as_deref(), Some("https://books.google.com/c.jpg"));
        assert_eq!(found[0].link.as_deref(), Some("https://books.google.com/a"));
        assert_eq!(found[2].date, None);
    }

    #[test]
    fn placeholder_dates_and_titles_are_not_news() {
        let data = json!({ "books": [
            { "title": "The Frugal Wizard's Handbook for Surviving Medieval England", "release_date": "2023-07-11", "contributions": [{ "author": { "name": "Brandon Sanderson" } }] },
            { "title": "Medieval England", "release_date": "2200-01-01", "slug": "medieval-england-2200", "contributions": [{ "author": { "name": "Brandon Sanderson" } }] },
            { "title": "Untitled Stormlight Book", "release_date": "2031-01-01", "contributions": [{ "author": { "name": "Brandon Sanderson" } }] },
            { "title": "Elantris / Elantris (Spanish)", "release_date": "2026-11-01", "contributions": [{ "author": { "name": "Brandon Sanderson" } }] },
            { "title": "Mistborn Box Set", "release_date": "2026-11-01", "contributions": [{ "author": { "name": "Brandon Sanderson" } }] },
            { "title": "Isles of the Emberdark", "release_date": "2025-11-04", "contributions": [{ "author": { "name": "Brandon Sanderson" } }] }
        ]});
        let found = books_from_hardcover(&data, "Brandon Sanderson");
        let titles: Vec<&str> = found.iter().map(|b| b.title.as_str()).collect();
        assert_eq!(titles, ["The Frugal Wizard's Handbook for Surviving Medieval England", "Untitled Stormlight Book", "Isles of the Emberdark"]);
        assert_eq!(found[1].date.as_deref(), Some("2031"));
        assert_eq!(found[2].date.as_deref(), Some("2025-11-04"));
        assert_eq!(real_date("2200-01-01"), None);
    }

    #[test]
    fn a_reprint_never_makes_an_old_book_look_new() {
        let data = json!({ "items": [
            { "volumeInfo": { "title": "Old Tales", "authors": ["A. Writer"], "publishedDate": "2001" } },
            { "volumeInfo": { "title": "Old Tales", "authors": ["A. Writer"], "publishedDate": "2027-03-04" } },
            { "volumeInfo": { "title": "Old Tales", "authors": ["A. Writer"], "publishedDate": "2001-05-06" } }
        ]});
        let found = books_from_google(&data, "A. Writer");
        assert_eq!(found[0].date.as_deref(), Some("2001-05-06"));
    }

    #[test]
    fn audible_and_hardcover_answers_become_books() {
        let audible = json!({ "products": [
            { "asin": "B0NEW", "title": "Ember Crown (Book 3)", "authors": [{ "name": "Kaz Velveto" }], "release_date": "2026-11-25",
              "product_images": { "500": "http://m.media-amazon.com/x.jpg" } },
            { "asin": "B0OTHER", "title": "Someone's Book", "authors": [{ "name": "Other Person" }], "release_date": "2026-11-25" }
        ]});
        let found = books_from_audible(&audible, "Kaz Velveto");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].date.as_deref(), Some("2026-11-25"));
        assert_eq!(found[0].link.as_deref(), Some("https://www.audible.com/pd/B0NEW"));
        assert_eq!(found[0].cover_url.as_deref(), Some("https://m.media-amazon.com/x.jpg"));
        let hardcover = json!({ "books": [
            { "title": "Ember Crown", "release_date": "2026-11-25", "slug": "ember-crown", "image": { "url": "https://h/c.jpg" },
              "contributions": [{ "author": { "name": "Velveto, Kaz" } }] }
        ]});
        let found = books_from_hardcover(&hardcover, "Kaz Velveto");
        assert_eq!(found[0].key, title_key("Ember Crown"));
        assert_eq!(found[0].link.as_deref(), Some("https://hardcover.app/books/ember-crown"));
    }

    #[test]
    fn books_are_searched_by_their_main_title() {
        assert_eq!(main_title("Zeroed (Meridian Book 1)"), "Zeroed");
        assert_eq!(main_title("Sea Shifter: An Urban Fantasy Adventure (Coastal Curves Book 3)"), "Sea Shifter");
        assert_eq!(main_title("Bond to Ascend"), "Bond to Ascend");
        assert_eq!(main_title("(Untitled)"), "(Untitled)");
        assert_eq!(like_text("100%_done"), "100\\%\\_done");
    }

    #[test]
    fn sources_combine_and_only_all_failing_is_an_error() {
        let book = |title: &str, date: Option<&str>| WatchedBook {
            key: title_key(title),
            title: title.into(),
            authors: vec!["A. Writer".into()],
            date: date.map(Into::into),
            cover_url: None,
            link: Some(title.into()),
        };
        // Google doesn't know the new book's date yet; Audible does.
        let found = combine(
            vec![Ok(vec![book("New One", None)]), Err(Error::Offline("x".into())), Ok(vec![book("New One", Some("2026-11-25"))])],
            "A. Writer",
        )
        .unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].date.as_deref(), Some("2026-11-25"));
        assert!(combine(vec![Err(Error::Offline("a".into())), Err(Error::Offline("b".into()))], "A. Writer").is_err());
        assert!(combine(vec![Err(Error::Offline("a".into())), Ok(vec![])], "A. Writer").unwrap().is_empty());
        // Nowhere asked is "couldn't check", not "nothing found".
        assert!(combine(vec![], "A. Writer").is_err());
    }

    #[test]
    fn books_found_online_are_matched_with_the_library_by_title_author_and_number() {
        let (dir, mut library) = crate::library::tests::open_temp_library();
        let path = dir.path().join("book.epub");
        crate::epub::tests::write_test_epub(&path, "Lathe", "Ursula K. Le Guin", false);
        let crate::model::ImportResult::Imported { book_id, .. } = &library.import_files(&[path])[0] else { panic!() };
        for (field, value) in [("title", "The Lathe of Heaven: A Novel"), ("series", "Orsinian Tales"), ("series_index", "7")] {
            library
                .conn
                .execute(
                    "INSERT INTO metadata_overrides (book_id, field, value, updated_at) VALUES (?1, ?2, ?3, '2026-12-04T00:00:00Z')",
                    rusqlite::params![book_id, field, value],
                )
                .unwrap();
        }
        let probe = |title: &str, author: &str, series: Option<&str>, number: Option<f64>| WatchProbe {
            title: title.into(),
            authors: if author.is_empty() { vec![] } else { vec![author.into()] },
            series: series.map(str::to_string),
            number,
        };
        let has = library
            .has_watched_books(&[
                // Edited title, compared loosely, any way the author is written.
                probe("Lathe of Heaven", "Le Guin, Ursula K.", None, None),
                probe("Lathe of Heaven", "", None, None),
                // Same title, someone else's.
                probe("The Lathe of Heaven", "Someone Else", None, None),
                // By its series and number, whatever the title says.
                probe("Orsinian Tales 7", "Ursula K. Le Guin", Some("orsinian tales"), Some(7.0)),
                // Another number of the same series isn't this book, even under its title.
                probe("The Lathe of Heaven", "Ursula K. Le Guin", Some("Orsinian Tales"), Some(8.0)),
                probe("Lathe", "Ursula K. Le Guin", None, None),
            ])
            .unwrap();
        assert_eq!(has, [true, true, false, true, false, false]);
    }

    #[test]
    fn open_library_dates_are_read_however_they_are_written() {
        let data = json!({ "docs": [
            { "key": "/works/OL1W", "title": "Bond to Ascend", "author_name": ["Kaz Velveto"], "publish_date": ["Dec 01, 2026", "2027"], "cover_i": 42 },
            { "key": "/works/OL2W", "title": "Old One", "author_name": ["Kaz Velveto"], "publish_date": ["March 2019"], "first_publish_year": 2019 },
            { "key": "/works/OL3W", "title": "Not Theirs", "author_name": ["Someone"], "publish_date": ["2026-11-30"] }
        ]});
        let found = books_from_open_library(&data, "Kaz Velveto");
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].date.as_deref(), Some("2026-12-01"));
        assert_eq!(found[0].link.as_deref(), Some("https://openlibrary.org/works/OL1W"));
        assert_eq!(found[0].cover_url.as_deref(), Some("https://covers.openlibrary.org/b/id/42-M.jpg"));
        assert_eq!(found[1].date.as_deref(), Some("2019-03"));
        assert_eq!(written_date("1 December 2026").as_deref(), Some("2026-12-01"));
        assert_eq!(written_date("someday"), None);
    }
}
