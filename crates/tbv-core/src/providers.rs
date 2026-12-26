//! Attunement › Nexus › Metadata / services providers (embre, 26 December):
//! the one list of places TBV looks books up. Hardcover is always on it;
//! every other place is added there by the person, and only then does any
//! part of TBV (Find info online, series lists, Watching, covers,
//! suggestions) ask it. The list is a synced kept list (src/lib/keptStore.ts,
//! "providers"), so every device of one library uses the same places.
//!
//! An entry is a web address. TBV reads book details from the services it
//! has code for, recognised by the address's site, wherever the address
//! points; any other address is a website search only. Google Books is read
//! only with the person's own Google Books API key (its terms bar charging
//! for an app that uses it); without one it's a website search too.

use std::collections::BTreeSet;

use rusqlite::OptionalExtension;

use crate::{Library, Result};

/// The kept list's name, and its stored values (see src/lib/providers.ts).
const KEPT_NAME: &str = "providers";
const LIST_STORE: &str = "tbv.providers";
const GOOGLE_KEY_STORE: &str = "tbv.providers.googleKey";

/// What a feature says when there's nowhere to look books up (embre, 26 December).
pub const NOWHERE: &str =
    "TBV has nowhere to look books up yet. Sign in to Hardcover (a free account), or add your own source in Attunement › Nexus › Metadata / services providers.";

/// The services TBV can read book details from, by the name used everywhere
/// in the code. "apple" covers Apple Books and Apple Music; "musicbrainz"
/// covers MusicBrainz and the Cover Art Archive it keeps pictures in.
pub const KINDS: [&str; 8] = ["hardcover", "google", "openlibrary", "audible", "apple", "isfdb", "wikidata", "musicbrainz"];

/// Which of the services an address is, by its site; None for any other site.
pub fn kind_of(address: &str) -> Option<&'static str> {
    let rest = address.trim();
    let rest = rest.split_once("://").map_or(rest, |(_, r)| r);
    let host = rest.split(['/', '?', '#']).next().unwrap_or("").rsplit('@').next().unwrap_or("");
    let host = host.split(':').next().unwrap_or("").trim_end_matches('.').to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let labels: Vec<&str> = host.split('.').filter(|l| !l.is_empty()).collect();
    if labels.len() < 2 {
        return None;
    }
    let is = |site: &str| host == site || host.ends_with(&format!(".{site}"));
    // A country ending, like "com", "co.uk" or "de", for services with a site per country.
    let country = |rest: &[&str]| (1..=2).contains(&rest.len()) && rest.iter().all(|l| l.len() <= 3);
    if is("hardcover.app") {
        Some("hardcover")
    } else if labels[0] == "books" && labels[1] == "google" && country(&labels[2..]) {
        Some("google")
    } else if is("openlibrary.org") {
        Some("openlibrary")
    } else if labels[0] == "audible" && country(&labels[1..]) {
        Some("audible")
    } else if matches!(labels[0], "books" | "music" | "itunes") && host.ends_with("apple.com") && labels.len() == 3 {
        Some("apple")
    } else if is("isfdb.org") {
        Some("isfdb")
    } else if is("wikidata.org") {
        Some("wikidata")
    } else if is("musicbrainz.org") {
        Some("musicbrainz")
    } else {
        None
    }
}

/// The places this library looks books up, as the list in Nexus says.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Providers {
    kinds: BTreeSet<&'static str>,
    google_key: Option<String>,
    /// Unlocked with the owner's code (embre, 26 December: "my version should
    /// work entirely"): Google Books is asked without a key, as before the
    /// list. Sold copies need the person's own key. No key is ever built in.
    owner: bool,
}

impl Providers {
    /// From the list's addresses and the Google Books key, if any.
    pub fn from_list<'a>(addresses: impl IntoIterator<Item = &'a str>, google_key: Option<&str>) -> Self {
        Providers {
            kinds: addresses.into_iter().filter_map(kind_of).collect(),
            google_key: google_key.map(str::trim).filter(|k| !k.is_empty()).map(String::from),
            owner: false,
        }
    }

    /// The same list on a device unlocked with the owner's code.
    pub fn for_owner(mut self, owner: bool) -> Self {
        self.owner = owner;
        self
    }

    /// Every service, for tests and tools that look everywhere.
    pub fn every(google_key: &str) -> Self {
        Providers { kinds: KINDS.into_iter().collect(), google_key: Some(google_key.to_string()), owner: false }
    }

    /// Whether TBV reads book details from this service: Hardcover always
    /// (when connected), Google Books only with a key (or on the owner's
    /// devices), the rest once listed.
    pub fn uses(&self, kind: &str) -> bool {
        match kind {
            "hardcover" => true,
            "google" => self.kinds.contains("google") && (self.google_key.is_some() || self.owner),
            other => self.kinds.contains(other),
        }
    }

    /// Whether anything besides Hardcover gives book details.
    pub fn uses_others(&self) -> bool {
        KINDS.iter().any(|k| *k != "hardcover" && self.uses(k))
    }

    /// The person's own Google Books API key, sent with every Google request
    /// (None on the owner's devices without one: Google is asked keyless).
    pub fn google_key(&self) -> Option<&str> {
        self.google_key.as_deref()
    }
}

impl Library {
    /// The providers list as last kept (Hardcover only until one is added).
    pub fn providers(&self) -> Result<Providers> {
        let items: Option<String> = self
            .conn
            .query_row("SELECT items FROM kept_lists WHERE name = ?1", [KEPT_NAME], |r| r.get(0))
            .optional()?;
        let all: serde_json::Value = items.and_then(|i| serde_json::from_str(&i).ok()).unwrap_or_default();
        let live = |store: &str| -> Vec<String> {
            all.get(store)
                .and_then(|l| l.as_object())
                .map(|l| l.values().filter_map(|item| item.get("v").and_then(|v| v.as_str()).map(String::from)).collect())
                .unwrap_or_default()
        };
        let addresses = live(LIST_STORE);
        let key = live(GOOGLE_KEY_STORE).into_iter().next();
        let owner = self.setting(crate::license::CODE)?.is_some();
        Ok(Providers::from_list(addresses.iter().map(String::as_str), key.as_deref()).for_owner(owner))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_known_by_their_site_whatever_the_page() {
        for (address, kind) in [
            ("https://hardcover.app/search?q=%s", Some("hardcover")),
            ("books.google.com", Some("google")),
            ("https://books.google.co.uk/books?q=%s", Some("google")),
            ("https://www.openlibrary.org/search?q=%s", Some("openlibrary")),
            ("audible.com", Some("audible")),
            ("https://www.audible.co.uk/search?keywords=%s", Some("audible")),
            ("https://books.apple.com/us/search?term=%s", Some("apple")),
            ("music.apple.com", Some("apple")),
            ("https://www.isfdb.org/cgi-bin/se.cgi?arg=%s", Some("isfdb")),
            ("wikidata.org", Some("wikidata")),
            ("https://musicbrainz.org/search?query=%s", Some("musicbrainz")),
            ("https://www.booknotification.com", None),
            ("https://example.org/?q=audible.com", None),
            ("https://notaudible.com", None),
            ("https://audible.evil.example", None),
            ("https://books.google.evil.example", None),
            ("https://www.apple.com", None),
            ("google.com", None),
            ("", None),
        ] {
            assert_eq!(kind_of(address), kind, "{address}");
        }
    }

    #[test]
    fn hardcover_is_always_used_and_google_needs_a_key() {
        let none = Providers::from_list([], None);
        assert!(none.uses("hardcover"));
        assert!(!none.uses_others());
        assert!(Providers::from_list(["isfdb.org"], None).uses_others());
        assert!(!Providers::from_list(["books.google.com"], None).uses_others(), "Google Books without a key gives no details");
        assert!(!none.uses("audible") && !none.uses("google") && !none.uses("openlibrary"));
        let listed = Providers::from_list(["audible.com", "books.google.com"], None);
        assert!(listed.uses("audible"));
        assert!(!listed.uses("google"), "Google Books without a key is a website search only");
        let keyed = Providers::from_list(["books.google.com"], Some(" AIza123 "));
        assert!(keyed.uses("google"));
        assert_eq!(keyed.google_key(), Some("AIza123"));
        assert!(!Providers::from_list([], Some("AIza123")).uses("google"), "a key alone doesn't add Google Books");
        let owner = Providers::from_list(["books.google.com"], None).for_owner(true);
        assert!(owner.uses("google") && owner.google_key().is_none(), "the owner's devices ask Google Books without a key");
        assert!(!Providers::from_list([], None).for_owner(true).uses("google"), "only while it's on the list");
    }

    #[test]
    fn the_kept_list_is_read_with_taken_away_items_left_out() {
        let (_dir, lib) = crate::library::tests::open_temp_library();
        assert_eq!(lib.providers().unwrap(), Providers::default());
        let items = serde_json::json!({
            "tbv.providers": {
                "https://www.audible.com/search?keywords=%s": { "at": 1, "v": "https://www.audible.com/search?keywords=%s" },
                "https://openlibrary.org/search?q=%s": { "at": 2, "v": null }
            },
            "tbv.providers.googleKey": { "=": { "at": 1, "v": "AIzaKEY" } }
        });
        lib.set_kept_list(KEPT_NAME, &items.to_string()).unwrap();
        let p = lib.providers().unwrap();
        assert!(p.uses("audible"));
        assert!(!p.uses("openlibrary"));
        assert!(!p.uses("google"));
        assert_eq!(p.google_key(), Some("AIzaKEY"));
    }
}
