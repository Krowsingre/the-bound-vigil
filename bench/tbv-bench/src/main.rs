// Timing harness for TBV's library reads at embre's scale. Made-up data only.
// Usage: tbv-bench <data-dir> build | time
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tbv_core::library::{Library, LibraryPaths};
use tbv_core::model::LibraryQuery;

const BOOKS: usize = 11_200;
const SERIES: usize = 1_040;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; self.0 }
    fn below(&mut self, n: usize) -> usize { (self.next() % n as u64) as usize }
}
const WORDS: &[&str] = &["shadow","crown","ember","vigil","night","storm","blade","river","throne","ash","iron","glass","wolf","raven","silver","oath","winter","fire","sea","star","bone","ghost","queen","king","forest","sleeping","beauty","war","song","dawn","dusk","empire","witch","dragon","heart","stone","rose","thorn","gate","tower","hunter","exile","jade","born","rule","hero","world","another","house","blood","moon","sun","lost","city","dark","light","secret","garden","hollow","keep"];
const FIRST: &[&str] = &["Anna","Brandon","Clara","David","Elena","Frank","Grace","Henry","Iris","James","Kate","Leo","Maria","Nathan","Olivia","Paul","Quinn","Rosa","Sam","Tara","Ursula","Victor","Wendy","Xavier","Yara","Zoe"];
const LAST: &[&str] = &["Abbott","Barker","Carter","Dalton","Ellis","Fischer","Graves","Hale","Ingram","Jordan","Kemp","Lowe","Marsh","Nash","Oakes","Pike","Quill","Reyes","Stone","Thorne","Underwood","Vance","Webb","Yates","Zeller","Le Guin","Sanderson","Herbert","Patterson","Lee"];

fn words(r: &mut Rng, n: usize) -> String {
    let w: Vec<String> = (0..n).map(|_| { let s = WORDS[r.below(WORDS.len())]; let mut c = s.chars(); c.next().unwrap().to_uppercase().collect::<String>() + c.as_str() }).collect();
    w.join(" ")
}
fn blurb(r: &mut Rng) -> String {
    let n = 120 + r.below(180);
    (0..n).map(|_| WORDS[r.below(WORDS.len())]).collect::<Vec<_>>().join(" ")
}
fn esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;") }

fn write_epub(path: &Path, title: &str, author: &str, desc: &str, series: Option<(&str, f64)>) {
    use zip::write::SimpleFileOptions;
    let file = std::fs::File::create(path).unwrap();
    let mut zip = zip::ZipWriter::new(file);
    let stored = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file("mimetype", stored).unwrap();
    zip.write_all(b"application/epub+zip").unwrap();
    zip.start_file("META-INF/container.xml", stored).unwrap();
    zip.write_all(br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#).unwrap();
    let extra = series.map(|(s, i)| format!(r#"<meta name="calibre:series" content="{}"/><meta name="calibre:series_index" content="{i}"/>"#, esc(s))).unwrap_or_default();
    let opf = format!(r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{}</dc:title><dc:creator>{}</dc:creator><dc:description>{}</dc:description><dc:publisher>Test House</dc:publisher><dc:language>en</dc:language>{extra}</metadata><manifest><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#, esc(title), esc(author), esc(desc));
    zip.start_file("OEBPS/content.opf", stored).unwrap();
    zip.write_all(opf.as_bytes()).unwrap();
    zip.start_file("OEBPS/text/ch1.xhtml", stored).unwrap();
    zip.write_all(b"<html><body><p>Hello</p></body></html>").unwrap();
    zip.finish().unwrap();
}

fn paths(dir: &Path) -> LibraryPaths {
    LibraryPaths { database: dir.join("library.sqlite3"), books_dir: dir.join("books"), covers_dir: dir.join("covers"), profile_dir: dir.join("profile"), pictures_dir: dir.join("pictures") }
}

struct Plan { series: Vec<(String, String, Vec<(String, f64, bool)>)> } // name, author, (title, pos, owned)

fn plan() -> (Plan, Vec<(String, String, Option<(String, f64)>)>) {
    let mut r = Rng(0x5eed_1234_abcd);
    let mut series = Vec::new();
    let mut books = Vec::new();
    for s in 0..SERIES {
        let author = format!("{} {}", FIRST[r.below(FIRST.len())], LAST[r.below(LAST.len())]);
        let name = format!("{} {}", words(&mut r, 2), if s % 3 == 0 { "Saga" } else if s % 3 == 1 { "Chronicles" } else { "Cycle" });
        let n = 4 + r.below(12);
        let mut entries = Vec::new();
        for i in 1..=n {
            let title = if s % 5 == 0 { format!("{name}: {}", words(&mut r, 2)) } else { words(&mut r, 3) };
            let owned = r.below(10) < 7;
            entries.push((title.clone(), i as f64, owned));
            if owned && books.len() < BOOKS {
                // About 3% lose their series label: these become "might be in your series".
                let label = if r.below(33) == 0 { None } else { Some((name.clone(), i as f64)) };
                books.push((title, author.clone(), label));
            }
        }
        series.push((name, author, entries));
    }
    while books.len() < BOOKS {
        let author = format!("{} {}", FIRST[r.below(FIRST.len())], LAST[r.below(LAST.len())]);
        books.push((words(&mut r, 3), author, None));
    }
    (Plan { series }, books)
}

fn build(dir: &Path) {
    let (plan, books) = plan();
    let src = dir.join("src");
    std::fs::create_dir_all(&src).unwrap();
    let mut r = Rng(42);
    let mut files = Vec::new();
    for (i, (t, a, s)) in books.iter().enumerate() {
        let p = src.join(format!("b{i:05}.epub"));
        write_epub(&p, t, a, &blurb(&mut r), s.as_ref().map(|(n, x)| (n.as_str(), *x)));
        files.push(p);
    }
    let mut lib = Library::open(paths(dir)).unwrap();
    let t = Instant::now();
    for chunk in files.chunks(200) {
        let res = lib.import_files(chunk);
        let bad = res.iter().filter(|r| !matches!(r, tbv_core::model::ImportResult::Imported { .. })).count();
        if bad > 0 { eprintln!("{bad} not imported in a chunk: {:?}", res.iter().find(|r| !matches!(r, tbv_core::model::ImportResult::Imported { .. }))); }
    }
    eprintln!("imported {} in {:?}", files.len(), t.elapsed());
    let t = Instant::now();
    for (name, author, entries) in &plan.series {
        let list: Vec<tbv_core::series::SeriesEntry> = entries.iter().map(|(title, pos, _)| serde_json::from_value(serde_json::json!({
            "title": title, "position": pos, "authors": [author], "coverUrl": null, "source": "Test"
        })).unwrap()).collect();
        lib.save_series_found(name, list).unwrap();
    }
    eprintln!("saved {} series lists in {:?}", plan.series.len(), t.elapsed());
    std::fs::remove_dir_all(&src).ok();
}

fn q(v: serde_json::Value) -> LibraryQuery { serde_json::from_value(v).unwrap() }
fn archive(search: Option<&str>) -> LibraryQuery {
    q(serde_json::json!({"kind":"books","shelf":"all","sort":"recently_added","search":search,"groupSeries":true,"mixSeries":true,"omitFacets":true,"page":0,"pageSize":24}))
}
fn ms(d: Duration) -> f64 { d.as_secs_f64() * 1000.0 }
fn timed<T>(f: impl FnOnce() -> T) -> (T, f64) { let t = Instant::now(); let v = f(); (v, ms(t.elapsed())) }
fn stats(v: &mut Vec<f64>) -> String {
    if v.is_empty() { return "n/a".into(); }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p = |x: f64| v[((v.len() - 1) as f64 * x).round() as usize];
    format!("n={} median={:.0}ms p90={:.0}ms max={:.0}ms", v.len(), p(0.5), p(0.9), v[v.len() - 1])
}

fn time(dir: &Path) {
    let (plan, _) = plan();
    let lib = Library::open(paths(dir)).unwrap();
    let names: Vec<String> = plan.series.iter().map(|s| s.0.clone()).collect();
    println!("== Single reads (no other work running) ==");
    let total = lib.library_page(&archive(None)).unwrap().total;
    println!("Archive cards (series stacked): {total}");
    for term in ["s", "sl", "sleeping beauty", "sanderson", "hollow keep", "zzzz", "test house"] {
        let mut v = Vec::new();
        let mut hits = 0;
        for _ in 0..5 { let (p, t) = timed(|| lib.library_page(&archive(Some(term))).unwrap()); hits = p.total; v.push(t); }
        println!("Archive search {term:?} ({hits} found): {}", stats(&mut v));
    }
    let mut v = Vec::new();
    for _ in 0..5 { v.push(timed(|| lib.library_page(&archive(None)).unwrap()).1); }
    println!("Archive page, no search: {}", stats(&mut v));
    let mut v = Vec::new();
    for _ in 0..5 { v.push(timed(|| {
        for k in ["books", "documents"] { lib.library_page(&q(serde_json::json!({"kind":k,"shelf":"all","sort":"recently_added","omitFacets":true,"page":0,"pageSize":1}))).unwrap(); }
    }).1); }
    println!("Books + Documents counts (0.250.19, both): {}", stats(&mut v));
    // Kindle picker: background, facets not left out.
    let mut v = Vec::new();
    for _ in 0..5 { v.push(timed(|| lib.library_page(&q(serde_json::json!({"kind":"books","shelf":"all","sort":"title","search":"sleeping","page":0,"pageSize":24}))).unwrap()).1); }
    println!("Kindle picker search (facets on): {}", stats(&mut v));
    let mut v = Vec::new();
    for _ in 0..3 { v.push(timed(|| lib.collections_overview().unwrap()).1); }
    println!("Compendium overview: {}", stats(&mut v));
    let ids: Vec<String> = lib.library_page(&q(serde_json::json!({"kind":"books","shelf":"all","sort":"title","omitFacets":true,"page":3,"pageSize":20}))).unwrap().books.iter().map(|b| b.id.to_string()).collect();
    let mut v = Vec::new();
    for id in &ids { v.push(timed(|| lib.book_details(id).unwrap()).1); }
    println!("Book Details read: {}", stats(&mut v));
    let mut v = Vec::new();
    let mut found = 0;
    for _ in 0..3 { let (s, t) = timed(|| lib.series_suggestions().unwrap()); found = s.iter().map(|x| x.matches.len()).sum(); v.push(t); }
    println!("For review scan (series_suggestions, {found} offered): {}", stats(&mut v));
    let mut v = Vec::new();
    for n in names.iter().step_by(26) { v.push(timed(|| lib.series_review(n).unwrap()).1); }
    let review_med = { let mut c = v.clone(); c.sort_by(|a,b| a.partial_cmp(b).unwrap()); c[c.len()/2] };
    println!("One series review (whole-library read): {}", stats(&mut v));
    let mut v = Vec::new();
    for (name, author, entries) in plan.series.iter().step_by(26) {
        let list: Vec<tbv_core::series::SeriesEntry> = entries.iter().map(|(title, pos, _)| serde_json::from_value(serde_json::json!({"title": title, "position": pos, "authors": [author], "source": "Test"})).unwrap()).collect();
        v.push(timed(|| lib.save_series_found(name, list).unwrap()).1);
    }
    let save_med = { let mut c = v.clone(); c.sort_by(|a,b| a.partial_cmp(b).unwrap()); c[c.len()/2] };
    println!("One series save + review (held under the write lock in the app): {}", stats(&mut v));
    println!("Series re-check, library reads only, all {} series: about {:.0} s ({:.0} s of it holding the write lock), plus network and 3 s rests", names.len(), (review_med + save_med) * names.len() as f64 / 1000.0, save_med * names.len() as f64 / 1000.0);
    drop(lib);

    println!("\n== Same lock setup as the app: 1 writer + 3 readers, background reads leave 1 free ==");
    let writer = Arc::new(Mutex::new(Library::open(paths(dir)).unwrap()));
    let readers: Vec<Library> = { let w = writer.lock().unwrap(); (0..3).map(|_| w.open_reader().unwrap()).collect() };
    let pool = Arc::new(Pool { cap: readers.len(), ready: Mutex::new(readers), wake: std::sync::Condvar::new() });
    let book = ids[0].clone();
    let locator: tbv_core::model::ReaderLocator = serde_json::from_str(r#"{"cfi":"epubcfi(/6/2!/4/2)","totalProgression":0.25}"#).unwrap();
    let probe = |label: &str, secs: u64| {
        let end = Instant::now() + Duration::from_secs(secs);
        let (mut save, mut details, mut search) = (Vec::new(), Vec::new(), Vec::new());
        while Instant::now() < end {
            let t = Instant::now();
            { let w = writer.lock().unwrap(); w.save_position(&book, &locator).unwrap(); }
            save.push(ms(t.elapsed()));
            // View info from Compendium: a background read before the page moves.
            let t = Instant::now();
            let r = pool.take(false); r.book_details(&book).unwrap(); pool.put(r);
            details.push(ms(t.elapsed()));
            // Archive search: a front-of-queue read.
            let t = Instant::now();
            let r = pool.take(true); r.library_page(&archive(Some("sleeping beauty"))).unwrap(); pool.put(r);
            search.push(ms(t.elapsed()));
            std::thread::sleep(Duration::from_millis(250));
        }
        println!("{label}\n  save reading place (write lock): {}\n  View info's Book Details read (background): {}\n  Archive search (front): {}", stats(&mut save), stats(&mut details), stats(&mut search));
    };
    probe("Idle:", 15);
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let checker = {
        let (w2, p2, s2, plan_series) = (writer.clone(), pool.clone(), stop.clone(), plan.series.clone());
        std::thread::spawn(move || {
            let mut n = 0;
            for (name, author, entries) in plan_series.iter().cycle() {
                if s2.load(std::sync::atomic::Ordering::Relaxed) { break; }
                let r = p2.take(false); r.series_review(name).unwrap(); p2.put(r);
                let list: Vec<tbv_core::series::SeriesEntry> = entries.iter().map(|(title, pos, _)| serde_json::from_value(serde_json::json!({"title": title, "position": pos, "authors": [author], "source": "Test"})).unwrap()).collect();
                { let w = w2.lock().unwrap(); w.save_series_found(name, list).unwrap(); }
                n += 1;
            }
            n
        })
    };
    probe("During the series re-check (no network wait or 3 s rest: worst case):", 20);
    // Opening For review (or the check finishing) runs the whole-library scan on a background reader too.
    let scanner = {
        let (p2, s2) = (pool.clone(), stop.clone());
        std::thread::spawn(move || { let mut n = 0; while !s2.load(std::sync::atomic::Ordering::Relaxed) { let r = p2.take(false); r.series_suggestions().unwrap(); p2.put(r); n += 1; } n })
    };
    probe("Re-check plus the For review scan running again and again:", 20);
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    let n = checker.join().unwrap();
    let m = scanner.join().unwrap();
    println!("  (series checked meanwhile: {n}; For review scans: {m})");
    let all = lib_count(dir);
    println!("books in the library (not grouped): {all}");
}

fn lib_count(dir: &Path) -> u32 {
    let lib = Library::open(paths(dir)).unwrap();
    lib.library_page(&q(serde_json::json!({"kind":"books","shelf":"all","sort":"title","omitFacets":true,"page":0,"pageSize":1}))).unwrap().total
}

/// The app's read pool (src-tauri/src/read_pool.rs): 3 readers, background reads leave 1 free for the front page.
struct Pool { ready: Mutex<Vec<Library>>, wake: std::sync::Condvar, cap: usize }
impl Pool {
    fn take(&self, foreground: bool) -> Library {
        let reserved = usize::from(!foreground && self.cap > 1);
        let mut r = self.ready.lock().unwrap();
        while r.len() <= reserved { r = self.wake.wait(r).unwrap(); }
        r.pop().unwrap()
    }
    fn put(&self, l: Library) { self.ready.lock().unwrap().push(l); self.wake.notify_all(); }
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let dir = PathBuf::from(&a[1]);
    match a[2].as_str() { "build" => build(&dir), _ => time(&dir) }
}
