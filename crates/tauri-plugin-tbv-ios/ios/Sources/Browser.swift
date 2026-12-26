import Tauri
import UIKit
import UniformTypeIdentifiers
import WebKit

struct BrowserFrameArgs: Decodable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct BrowserPaneArgs: Decodable {
  let tab: String
  let frame: BrowserFrameArgs
}

struct BrowserProtectionArgs: Decodable {
  /// "strict", "balanced" or "off".
  let level: String
  /// WKContentRuleList JSON, made by TBV from its lists.
  let rules: String
  /// The shared block lists instead: a name for this version of them, and
  /// the file holding their rules (read only when not compiled already).
  let rulesId: String?
  let rulesFile: String?
  let redirects: String?
  let redirectAllowlist: [String]?
}

class BrowserArgs: Decodable {
  let action: String
  let tab: String?
  let url: String?
  let frame: BrowserFrameArgs?
  let panes: [BrowserPaneArgs]?
  let protection: BrowserProtectionArgs?
  let text: String?
  let backwards: Bool?
  let script: String?
  let id: String?
  let zoom: Double?
  /// A private tab: nothing it does is kept.
  let incognito: Bool?
  /// Runs first on every page (src-tauri/src/browser_stand_ins.js).
  let standIns: String?
  /// Picture in picture, run in every frame (src-tauri/src/browser_pip.js).
  let pip: String?
  /// Keep videos playing in the background (Preferences › Discover).
  let on: Bool?
}

/// Tab sound on iPad: the page's own script says whether it's playing sound
/// (Apple's web view doesn't), and its tab shows a speaker that mutes it.
private class SoundTold: NSObject, WKScriptMessageHandler {
  weak var browser: TbvBrowser?
  init(_ browser: TbvBrowser) { self.browser = browser }
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let view = message.webView, message.frameInfo.isMainFrame else { return }
    browser?.soundPlaying(of: view, (message.body as? NSNumber)?.boolValue ?? false)
  }
}

/// Hears a frame inside a page say a video started playing in it, so the
/// Picture in picture button can reach that frame too. Holds the browser
/// weakly: the web view's configuration keeps its handlers.
private class PipFrames: NSObject, WKScriptMessageHandler {
  weak var browser: TbvBrowser?
  init(_ browser: TbvBrowser) { self.browser = browser }
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let view = message.webView, !message.frameInfo.isMainFrame else { return }
    browser?.videoPlaying(in: message.frameInfo, of: view)
  }
}

/// Discover's browser on iPhone and iPad: a tab is one of Apple's web views,
/// laid over the space TBV's page keeps for it; only the tab in front shows.
/// Sites in them can't reach TBV. What they do (the page each is on, files
/// brought down, a pop-up opening as a new tab) waits in a queue that the
/// Rust side reads one at a time.
/// A tab's web view, with TBV's own items in the text menu that opens on
/// chosen words (iOS 16 and newer): Search <engine> and Translate with <AI>.
final class TbvWebView: WKWebView {
  /// Title, picture name and action ("search" or "translate") of each item.
  var textItems: () -> [(String, String, String)] = { [] }
  var onTextItem: ((String) -> Void)?

  override func buildMenu(with builder: UIMenuBuilder) {
    super.buildMenu(with: builder)
    guard #available(iOS 16.0, *), builder.system == .context else { return }
    let actions = textItems().map { item in
      UIAction(title: item.0, image: UIImage(systemName: item.1)) { [weak self] _ in self?.onTextItem?(item.2) }
    }
    guard !actions.isEmpty else { return }
    builder.insertSibling(UIMenu(title: "", options: .displayInline, children: actions), afterMenu: .standardEdit)
  }
}

class TbvBrowser: NSObject, WKNavigationDelegate, WKUIDelegate, UIGestureRecognizerDelegate {
  static let shared = TbvBrowser()

  private var views = [String: WKWebView]()
  private var front: String?
  private var frame = CGRect.zero
  /// Counts shows and hides, so a show that waited (for protection rules)
  /// doesn't bring a page up after a later hide.
  private var turn = 0
  private var waiting: Invoke?
  private var queue = [[String: Any]]()
  /// Downloads under way: their id, where each is saved, its tab and address.
  var activeDownloads: [String] { saving.values.map { $0.id } }
  /// How far each download has come: [id, bytes so far, whole size or -1].
  var downloadProgress: [[Any]] {
    guard #available(iOS 14.5, *) else { return [] }
    return downloads.compactMap { id, download in
      guard let progress = (download as? WKDownload)?.progress else { return nil }
      return [id, progress.completedUnitCount, progress.totalUnitCount > 0 ? progress.totalUnitCount : -1]
    }
  }
  private var saving = [ObjectIdentifier: (id: String, target: URL, tab: String, url: String)]()
  private var closingAfterDownload = Set<String>()
  private var downloads = [String: AnyObject]()
  /// When each address last started coming down, so a page asking again and
  /// again (as one waiting for a sign-in can) brings it down once.
  private var recent = [String: Date]()
  /// The protection level's rules, once compiled.
  private var rules: WKContentRuleList?
  private var standIns: String?
  private var pipScript: String?
  /// Frames inside each tab's page where a video last played, newest last.
  private var videoFrames = [String: [WKFrameInfo]]()

  /// Preferences › Discover › Keep videos playing in the background.
  private var keepPlaying = false
  private var watchingLeave = false

  /// Changes the background choice: the script new pages get (every tab's
  /// scripts are put back with the new one) and the pages open now.
  private func setKeepPlaying(_ on: Bool, script: String?, now: String?) {
    keepPlaying = on
    if let script = script { pipScript = script }
    if on && !watchingLeave {
      watchingLeave = true
      NotificationCenter.default.addObserver(self, selector: #selector(leavingApp), name: UIApplication.willResignActiveNotification, object: nil)
    }
    var done = Set<ObjectIdentifier>()
    for (tab, view) in views {
      let controller = view.configuration.userContentController
      if done.insert(ObjectIdentifier(controller)).inserted {
        controller.removeAllUserScripts()
        if let standIns = standIns {
          controller.addUserScript(WKUserScript(source: standIns, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        if let script = pipScript {
          controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        }
      }
      guard let now = now else { continue }
      view.evaluateJavaScript(now) { _, _ in }
      for frame in videoFrames[tab] ?? [] {
        view.evaluateJavaScript(now, in: frame, in: .page) { _ in }
      }
    }
  }

  /// Leaving the app with a video playing: it's popped out, so it goes on
  /// showing (WebKit stops a video's picture once the app is out of sight).
  @objc private func leavingApp() {
    guard keepPlaying else { return }
    let ask = "return window.__tbvPipNow ? await window.__tbvPipNow(true) : 'none';"
    var targets = [(WKWebView, WKFrameInfo?)]()
    // The tab in front first.
    let order = views.sorted { a, _ in a.key == front }.map { $0.value }
    for view in order {
      guard let tab = nameOf(view) else { continue }
      targets.append((view, nil))
      targets += (videoFrames[tab] ?? []).reversed().map { (view, Optional($0)) }
    }
    func next(_ index: Int) {
      guard index < targets.count else { return }
      let (view, frame) = targets[index]
      view.callAsyncJavaScript(ask, arguments: [:], in: frame, in: .page) { result in
        if case .success(let answer) = result, let answer = answer as? String, answer == "popped" || answer == "already" { return }
        next(index + 1)
      }
    }
    next(0)
  }

  fileprivate func soundPlaying(of view: WKWebView, _ playing: Bool) {
    guard let tab = nameOf(view) else { return }
    tell(["kind": "sound", "tab": tab, "playing": playing])
  }

  fileprivate func videoPlaying(in frame: WKFrameInfo, of view: WKWebView) {
    guard let tab = nameOf(view) else { return }
    var frames = (videoFrames[tab] ?? []).filter { $0 != frame }
    frames.append(frame)
    videoFrames[tab] = Array(frames.suffix(8))
  }

  /// Pops out the video playing in a tab (the page itself first, then the
  /// frames where a video last played), or brings back one popped out.
  /// WebKit counts a script TBV runs as the person's own tap, which Picture
  /// in picture needs. Answers "popped", "exited", "refused" or "none".
  private func pip(_ view: WKWebView, tab: String, done: @escaping (String) -> Void) {
    let ask = "return window.__tbvPipNow ? await window.__tbvPipNow() : 'none';"
    var frames: [WKFrameInfo?] = [nil]
    frames += (videoFrames[tab] ?? []).reversed().map { Optional($0) }
    func next(_ index: Int) {
      guard index < frames.count else { return done("none") }
      view.callAsyncJavaScript(ask, arguments: [:], in: frames[index], in: .page) { result in
        if case .success(let answer) = result, let answer = answer as? String, answer != "none" {
          done(answer)
        } else {
          next(index + 1)
        }
      }
    }
    next(0)
  }
  private var redirectMode = "allow"
  private var redirectAllowlist = Set<String>()
  private var requested = [String: URL]()
  private var provisional = [String: URL]()

  private func load(_ address: URL, in view: WKWebView) {
    if let tab = nameOf(view) { requested[tab] = address }
    view.load(URLRequest(url: address))
  }

  private func refuseRedirect(tab: String, from: URL, to: URL) -> Bool {
    guard redirectMode != "allow", let host = from.host?.lowercased(), ["http", "https"].contains(to.scheme ?? "") else { return false }
    let source = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    if redirectAllowlist.contains(where: { source == $0 || source.hasSuffix("." + $0) }) { return false }
    tell(["kind": "redirect", "tab": tab, "from": from.absoluteString, "url": to.absoluteString, "ask": redirectMode == "ask"])
    return true
  }
  /// Sites shown as on a computer (Request desktop site), by host.
  private var desktopHosts = Set<String>()
  /// The text menu's items: the search engine's name, and the AI set up in Attunement (none: no item).
  private var searchName = ""
  private var aiName = ""
  /// What private tabs share while any is open, kept in memory only.
  private var privateStore: WKWebsiteDataStore?
  /// TBV's own web view. The browser sits beside it, in the same view, so
  /// the two share their top-left corner.
  weak var tbv: WKWebView?

  /// The folder the browser's downloads wait in, until added or let go.
  static var downloadsFolder: URL {
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    return caches.appendingPathComponent("Browser downloads", isDirectory: true)
  }

  private func tell(_ event: [String: Any]) {
    if let invoke = waiting {
      waiting = nil
      invoke.resolve(event)
    } else {
      queue.append(event)
      if queue.count > 100 { queue.removeFirst(queue.count - 100) }
    }
  }

  private func nameOf(_ view: WKWebView) -> String? {
    views.first(where: { $0.value === view })?.key
  }

  private func tellPage(_ view: WKWebView, loading: Bool) {
    guard let tab = nameOf(view) else { return }
    var event: [String: Any] = ["kind": "page", "tab": tab, "url": view.url?.absoluteString ?? "", "loading": loading]
    if let title = view.title, !title.isEmpty { event["title"] = title }
    tell(event)
  }

  /// The next thing that happened, as soon as there is one.
  func next(_ invoke: Invoke) {
    DispatchQueue.main.async {
      if !self.queue.isEmpty {
        invoke.resolve(self.queue.removeFirst())
      } else {
        self.waiting?.resolve(["kind": "none"])
        self.waiting = invoke
      }
    }
  }

  /// A tab's web view, made the first time it's asked for. A pop-up's view
  /// must be made from the configuration WebKit hands over.
  private func made(_ tab: String, configuration: WKWebViewConfiguration? = nil, incognito: Bool = false) -> WKWebView? {
    if let view = views[tab] { return view }
    guard let tbv = tbv, let host = tbv.superview else { return nil }
    let config = configuration ?? WKWebViewConfiguration()
    if configuration == nil && incognito {
      let store = privateStore ?? WKWebsiteDataStore.nonPersistent()
      privateStore = store
      config.websiteDataStore = store
    }
    config.allowsInlineMediaPlayback = true
    config.allowsPictureInPictureMediaPlayback = true
    // A site's full-screen button fills the screen (iPad; iPhone videos use Apple's player).
    if #available(iOS 16.4, *) { config.preferences.isElementFullscreenEnabled = true }
    if let rules = rules { config.userContentController.add(rules) }
    // Buttons that wait on a blocked tracker still work.
    if configuration == nil, let script = standIns {
      config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    // A pop-up's configuration already has these, from the tab that opened it.
    if configuration == nil, let script = pipScript {
      config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: false))
      config.userContentController.add(PipFrames(self), name: "tbvPipFrame")
      // Tab sound is on iPad only (iPhone browsers have no tab mute).
      if UIDevice.current.userInterfaceIdiom == .pad {
        config.userContentController.add(SoundTold(self), name: "tbvSound")
      }
    }
    let made = TbvWebView(frame: frame, configuration: config)
    made.textItems = { [weak self] in
      guard let self = self else { return [] }
      var items = [(self.searchName.isEmpty ? "Search" : "Search \(self.searchName)", "magnifyingglass", "search")]
      if !self.aiName.isEmpty { items.append(("Translate with \(self.aiName)", "character.bubble", "translate")) }
      return items
    }
    made.onTextItem = { [weak self, weak made] action in
      guard let self = self, let made = made, let tab = self.nameOf(made) else { return }
      made.evaluateJavaScript("String(window.getSelection() || '')") { result, _ in
        let text = ((result as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { self.tell(["kind": "menu", "tab": tab, "action": action, "url": text]) }
      }
    }
    made.navigationDelegate = self
    made.uiDelegate = self
    made.allowsBackForwardNavigationGestures = true
    made.isHidden = true
    let focus = UITapGestureRecognizer(target: self, action: #selector(focusTab(_:)))
    focus.cancelsTouchesInView = false
    focus.delegate = self
    made.addGestureRecognizer(focus)
    host.insertSubview(made, aboveSubview: tbv)
    views[tab] = made
    return made
  }

  @objc private func focusTab(_ gesture: UITapGestureRecognizer) {
    if let view = gesture.view as? WKWebView, let tab = nameOf(view) {
      tell(["kind": "focus", "tab": tab])
    }
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
    true
  }

  private func bringForward(_ tab: String) {
    front = tab
    for (name, view) in views {
      if name == tab {
        wake(view)
        view.frame = frame
      } else {
        rest(view)
      }
    }
  }

  /// A hidden tab is taken out of the window. WebKit on iPhone and iPad counts
  /// a page that's only hidden as still on screen, so its animations, timers
  /// and videos went on running under the reader and every other page
  /// (battery, 6 December). Out of the window it sleeps and keeps its page.
  /// A tab playing sound, or bringing a file down, stays where it is.
  private func rest(_ view: WKWebView) {
    view.isHidden = true
    guard view.superview != nil, let tab = nameOf(view) else { return }
    if saving.values.contains(where: { $0.tab == tab }) { return }
    let detach = {
      guard view.isHidden, view.superview != nil, self.views[tab] === view,
            !self.saving.values.contains(where: { $0.tab == tab }) else { return }
      view.removeFromSuperview()
    }
    if #available(iOS 15.0, *) {
      view.requestMediaPlaybackState { state in
        DispatchQueue.main.async {
          if state == .playing { return }
          detach()
        }
      }
    } else {
      detach()
    }
  }

  /// Puts a resting tab back in the window, beside TBV's own view, and shows it.
  private func wake(_ view: WKWebView) {
    if view.superview == nil, let tbv = tbv, let host = tbv.superview {
      host.insertSubview(view, aboveSubview: tbv)
    }
    view.isHidden = false
  }

  private func close(_ tab: String) {
    if saving.values.contains(where: { $0.tab == tab }) {
      closingAfterDownload.insert(tab)
      views[tab]?.isHidden = true
      return
    }
    closingAfterDownload.remove(tab)
    videoFrames[tab] = nil
    guard let view = views.removeValue(forKey: tab) else { return }
    view.stopLoading()
    view.removeFromSuperview()
    if front == tab { front = nil }
    // The last private tab closed: what they kept goes with them.
    if let store = privateStore, !views.values.contains(where: { $0.configuration.websiteDataStore === store }) {
      privateStore = nil
    }
  }

  /// Compiles the level's rules and puts them on every tab; Off takes them away.
  private func protect(_ protection: BrowserProtectionArgs, then done: @escaping () -> Void) {
    redirectMode = protection.redirects ?? "allow"
    redirectAllowlist = Set(protection.redirectAllowlist ?? [])
    let apply = { (list: WKContentRuleList?) in
      self.rules = list
      for view in self.views.values {
        view.configuration.userContentController.removeAllContentRuleLists()
        if let list = list { view.configuration.userContentController.add(list) }
      }
      done()
    }
    if protection.level == "off" {
      apply(nil)
      return
    }
    guard let id = protection.rulesId, let file = protection.rulesFile else {
      WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "tbv-protection", encodedContentRuleList: protection.rules) { list, _ in
        DispatchQueue.main.async { apply(list) }
      }
      return
    }
    // The shared lists: compiled once per version, then kept by WebKit.
    let store = WKContentRuleListStore.default()!
    let name = "tbv-lists-" + id
    store.lookUpContentRuleList(forIdentifier: name) { found, _ in
      if let found = found {
        DispatchQueue.main.async { apply(found) }
        return
      }
      DispatchQueue.global(qos: .utility).async {
        guard let text = try? String(contentsOfFile: file, encoding: .utf8) else {
          DispatchQueue.main.async { apply(self.rules) }
          return
        }
        store.compileContentRuleList(forIdentifier: name, encodedContentRuleList: text) { list, _ in
          DispatchQueue.main.async { apply(list ?? self.rules) }
          guard list != nil else { return }
          // Older versions of the lists aren't needed any more.
          store.getAvailableContentRuleListIdentifiers { names in
            for old in names ?? [] where old.hasPrefix("tbv-lists-") && old != name {
              store.removeContentRuleList(forIdentifier: old) { _ in }
            }
          }
        }
      }
    }
  }

  func act(_ args: BrowserArgs, _ invoke: Invoke) {
    DispatchQueue.main.async {
      if let f = args.frame {
        let corner = self.tbv?.frame.origin ?? .zero
        self.frame = CGRect(x: corner.x + f.x, y: corner.y + f.y, width: max(f.width, 1), height: max(f.height, 1))
      }
      if args.action == "show" || args.action == "hide" { self.turn += 1 }
      let mine = self.turn
      switch args.action {
      case "layout":
        self.turn += 1
        self.front = args.tab
        let corner = self.tbv?.frame.origin ?? .zero
        for (name, view) in self.views {
          if let pane = args.panes?.first(where: { $0.tab == name }) {
            let frame = pane.frame
            self.wake(view)
            view.frame = CGRect(x: corner.x + frame.x, y: corner.y + frame.y, width: frame.width, height: frame.height)
          } else {
            self.rest(view)
          }
        }
        invoke.resolve(["ok": true])
        return
      case "hide":
        for view in self.views.values { self.rest(view) }
        invoke.resolve(["ok": true])
        return
      case "place":
        if let front = self.front { self.views[front]?.frame = self.frame }
        invoke.resolve(["ok": true])
        return
      case "clear":
        // Clearing needs no tab open: the data lives in the shared store.
        WKWebsiteDataStore.default().removeData(
          ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast
        ) { invoke.resolve(["ok": true]) }
        return
      case "protect":
        if let protection = args.protection {
          self.protect(protection) { invoke.resolve(["ok": true]) }
        } else {
          invoke.resolve(["ok": true])
        }
        return
      case "textMenu":
        let parts = (args.text ?? "").components(separatedBy: "\n")
        self.searchName = parts.first ?? ""
        self.aiName = parts.count > 1 ? parts[1] : ""
        invoke.resolve(["ok": true])
        return
      case "desktopSites":
        self.desktopHosts = Set((args.text ?? "").split(separator: "\n").map { String($0).lowercased() })
        invoke.resolve(["ok": true])
        return
      case "clearSite":
        // One site's cookies and storage: the records WebKit keeps under its name.
        let host = (args.text ?? "").lowercased()
        let store = WKWebsiteDataStore.default()
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        store.fetchDataRecords(ofTypes: types) { records in
          let theirs = records.filter { record in
            let name = record.displayName.lowercased()
            return !host.isEmpty && (host == name || host.hasSuffix("." + name) || name.hasSuffix("." + host))
          }
          store.removeData(ofTypes: types, for: theirs) { invoke.resolve(["ok": true]) }
        }
        return
      case "openApp":
        if let address = args.url.flatMap({ URL(string: $0) }) {
          UIApplication.shared.open(address) { opened in
            if opened { invoke.resolve(["ok": true]) } else { invoke.reject("No app on this device opens that link.") }
          }
        } else {
          invoke.reject("That isn't a link TBV can open.")
        }
        return
      case "share":
        guard let address = args.url.flatMap({ URL(string: $0) }), let shown = self.shownController else {
          invoke.reject("TBV couldn't open the Share sheet.")
          return
        }
        let sheet = UIActivityViewController(activityItems: [address], applicationActivities: nil)
        // On iPad the sheet points at the button it came from.
        if let popover = sheet.popoverPresentationController, let tbv = self.tbv {
          popover.sourceView = tbv
          if let f = args.frame {
            popover.sourceRect = CGRect(x: f.x, y: f.y, width: max(f.width, 1), height: max(f.height, 1))
          } else {
            popover.sourceRect = CGRect(x: tbv.bounds.midX, y: tbv.bounds.minY + 60, width: 1, height: 1)
          }
        }
        shown.present(sheet, animated: true)
        invoke.resolve(["ok": true])
        return
      case "shareText":
        // Plain words, such as a Signet: the iPhone's own Share sheet, full size.
        guard let words = args.text, !words.isEmpty, let shown = self.shownController else {
          invoke.reject("TBV couldn't open the Share sheet.")
          return
        }
        let sheet = UIActivityViewController(activityItems: [words], applicationActivities: nil)
        if let popover = sheet.popoverPresentationController, let tbv = self.tbv {
          popover.sourceView = tbv
          popover.sourceRect = CGRect(x: tbv.bounds.midX, y: tbv.bounds.midY, width: 1, height: 1)
        }
        shown.present(sheet, animated: true)
        invoke.resolve(["ok": true])
        return
      case "shareFiles":
        // Books' own files (AirDrop, Messages, Mail…): one path per line.
        let files = (args.text ?? "").split(separator: "\n").map { URL(fileURLWithPath: String($0)) }
        guard !files.isEmpty, let shown = self.shownController else {
          invoke.reject("TBV couldn't open the Share sheet.")
          return
        }
        let sheet = UIActivityViewController(activityItems: files, applicationActivities: nil)
        if let popover = sheet.popoverPresentationController, let tbv = self.tbv {
          popover.sourceView = tbv
          if let f = args.frame {
            popover.sourceRect = CGRect(x: f.x, y: f.y, width: max(f.width, 1), height: max(f.height, 1))
          } else {
            popover.sourceRect = CGRect(x: tbv.bounds.midX, y: tbv.bounds.midY, width: 1, height: 1)
          }
        }
        shown.present(sheet, animated: true)
        invoke.resolve(["ok": true])
        return
      case "cancel":
        if let id = args.id, let download = self.downloads.removeValue(forKey: id) {
          if #available(iOS 14.5, *), let download = download as? WKDownload {
            download.cancel { _ in
              guard let saved = self.saving.removeValue(forKey: ObjectIdentifier(download)) else { return }
              self.recent.removeValue(forKey: saved.url)
              try? FileManager.default.removeItem(at: saved.target.deletingLastPathComponent())
              if self.closingAfterDownload.contains(saved.tab) { self.close(saved.tab) }
            }
          }
        }
        invoke.resolve(["ok": true])
        return
      default:
        break
      }
      if args.action == "keepPlaying" {
        self.setKeepPlaying(args.on ?? false, script: args.pip, now: args.script)
        invoke.resolve(["ok": true])
        return
      }
      guard let tab = args.tab else {
        invoke.reject("That isn't one of the browser's tabs.")
        return
      }
      if args.action == "close" {
        self.close(tab)
        invoke.resolve(["ok": true])
        return
      }
      let show = {
        if let script = args.standIns { self.standIns = script }
        if let script = args.pip { self.pipScript = script }
        guard let view = self.made(tab, incognito: args.incognito ?? false) else {
          invoke.reject("TBV couldn't show the browser.")
          return
        }
        let address = args.url.flatMap { URL(string: $0) }
        switch args.action {
        case "show":
          if mine == self.turn { self.bringForward(tab) } else { self.front = tab }
          if let address = address { self.load(address, in: view) }
        case "prepare", "go":
          if let address = address { self.load(address, in: view) }
        case "back":
          view.goBack()
        case "forward":
          view.goForward()
        case "reload":
          view.reload()
        case "stop":
          view.stopLoading()
        case "mute", "unmute":
          view.evaluateJavaScript("window.__tbvSound && window.__tbvSound.mute(\(args.action == "mute"))") { _, _ in }
        case "zoom":
          if #available(iOS 14.0, *) { view.pageZoom = CGFloat(args.zoom ?? 1) }
        case "history":
          // The pages behind and ahead, nearest first, for the Back and Forward buttons' menus.
          let entry = { (item: WKBackForwardListItem) -> [String: String] in
            ["title": item.title ?? "", "url": item.url.absoluteString]
          }
          invoke.resolve([
            "back": view.backForwardList.backList.reversed().map(entry),
            "forward": view.backForwardList.forwardList.map(entry),
          ])
          return
        case "find":
          let text = (try? JSONEncoder().encode(args.text ?? "")).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
          view.evaluateJavaScript("window.find(\(text), false, \(args.backwards ?? false), true)") { _, _ in }
        case "pip":
          self.pip(view, tab: tab) { answer in invoke.resolve(["result": answer]) }
          return
        case "run":
          // TBV's script answers with JSON text (the article, for reader mode).
          view.evaluateJavaScript(args.script ?? "null") { result, _ in
            invoke.resolve(["result": (result as? String) ?? "null"])
          }
          return
        default:
          invoke.reject("The browser can't do that.")
          return
        }
        invoke.resolve(["ok": true])
      }
      // A first show brings the protection level with it, set before the page loads.
      if (args.action == "show" || args.action == "prepare"), let protection = args.protection, self.views[tab] == nil {
        self.protect(protection, then: show)
      } else {
        show()
      }
    }
  }

  // MARK: Pages

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    tellPage(webView, loading: true)
  }

  func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
    guard let tab = nameOf(webView), let from = provisional[tab], let to = webView.url, from != to else { return }
    provisional[tab] = to
    if refuseRedirect(tab: tab, from: from, to: to) { webView.stopLoading() }
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    if let tab = nameOf(webView) { provisional.removeValue(forKey: tab) }
    tellPage(webView, loading: true)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    tellPage(webView, loading: false)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    tellPage(webView, loading: false)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    tellPage(webView, loading: false)
    // A page that couldn't open: TBV says why on a page of its own. Not for a
    // load that was stopped, or one that became a download.
    let failed = error as NSError
    if failed.domain == NSURLErrorDomain && failed.code == NSURLErrorCancelled { return }
    if failed.domain == "WebKitErrorDomain" && (failed.code == 102 || failed.code == 204) { return }
    guard let tab = nameOf(webView) else { return }
    let url = (failed.userInfo[NSURLErrorFailingURLStringErrorKey] as? String) ?? webView.url?.absoluteString ?? ""
    tell(["kind": "failed", "tab": tab, "url": url, "reason": reason(failed)])
  }

  /// Why a page couldn't open, in plain words.
  private func reason(_ error: NSError) -> String {
    guard error.domain == NSURLErrorDomain else { return error.localizedDescription }
    switch error.code {
    case NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorDataNotAllowed:
      return "You're not connected to the internet."
    case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
      return "TBV couldn't find this site. Check the address, or your internet connection."
    case NSURLErrorTimedOut:
      return "The site took too long to answer."
    case NSURLErrorCannotConnectToHost:
      return "TBV couldn't reach this site. It may be down, or your connection may have dropped."
    case NSURLErrorServerCertificateUntrusted, NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateNotYetValid,
      NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorSecureConnectionFailed:
      return "This site's security certificate isn't valid, so TBV didn't open it. Someone could be pretending to be the site."
    case NSURLErrorHTTPTooManyRedirects:
      return "The site kept sending TBV somewhere else, so it stopped."
    default:
      return error.localizedDescription
    }
  }

  /// A link or pop-up that opens a new window opens as a new tab, still joined
  /// to the page that opened it, so sign-ins in a pop-up can finish.
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    let tab = "p" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(12).lowercased()
    guard let view = made(tab, configuration: configuration) else {
      webView.load(navigationAction.request)
      return nil
    }
    let foreground = windowFeatures.width != nil || windowFeatures.height != nil
    tell(["kind": "newTab", "tab": tab, "url": navigationAction.request.url?.absoluteString ?? "", "from": nameOf(webView) ?? "", "foreground": foreground])
    return view
  }

  /// Holding a link: TBV's own items (a new tab, and the library for a book
  /// file) come first, then Apple's.
  @available(iOS 13.0, *)
  func webView(
    _ webView: WKWebView, contextMenuConfigurationForElement elementInfo: WKContextMenuElementInfo,
    completionHandler: @escaping (UIContextMenuConfiguration?) -> Void
  ) {
    let tab = nameOf(webView) ?? ""
    let link = elementInfo.linkURL
    let web = ["http", "https"].contains(link?.scheme?.lowercased() ?? "")
    completionHandler(
      UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { suggested in
        guard web, let link = link else { return UIMenu(title: "", children: suggested) }
        var ours: [UIMenuElement] = [
          UIAction(title: "Open in New Tab", image: UIImage(systemName: "plus.square.on.square")) { _ in
            self.tell(["kind": "menu", "tab": tab, "action": "newTab", "url": link.absoluteString])
          }
        ]
        let books = ["epub", "kepub", "pdf", "mobi", "azw", "azw3", "fb2", "cbz", "cbr", "djvu", "m4b", "mp3"]
        if books.contains(link.pathExtension.lowercased()) {
          ours.append(
            UIAction(title: "Add to TBV Library", image: UIImage(systemName: "books.vertical")) { _ in
              self.tell(["kind": "menu", "tab": tab, "action": "addBook", "url": link.absoluteString])
            })
        }
        // The whole address, as a computer shows it on hover (embre, 22 December).
        return UIMenu(title: link.absoluteString.removingPercentEncoding ?? link.absoluteString, children: [UIMenu(title: "", options: .displayInline, children: ours)] + suggested)
      })
  }

  /// A page that closes itself (a sign-in pop-up when it's done) closes its tab.
  func webViewDidClose(_ webView: WKWebView) {
    guard let tab = nameOf(webView) else { return }
    close(tab)
    tell(["kind": "closed", "tab": tab])
  }

  /// The view controller on top, to show a site's messages over.
  private var shownController: UIViewController? {
    var shown = tbv?.window?.rootViewController
    while let next = shown?.presentedViewController { shown = next }
    return shown
  }

  private func siteName(_ frame: WKFrameInfo) -> String {
    frame.request.url?.host ?? "This page"
  }

  func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) {
    guard let shown = shownController else { return completionHandler() }
    let alert = UIAlertController(title: siteName(frame), message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
    shown.present(alert, animated: true)
  }

  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    guard let shown = shownController else { return completionHandler(false) }
    let alert = UIAlertController(title: siteName(frame), message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
    alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
    shown.present(alert, animated: true)
  }

  func webView(
    _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void
  ) {
    guard let shown = shownController else { return completionHandler(nil) }
    let alert = UIAlertController(title: siteName(frame), message: prompt, preferredStyle: .alert)
    alert.addTextField { $0.text = defaultText }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
    alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(alert.textFields?.first?.text) })
    shown.present(alert, animated: true)
  }

  /// Whether `url` is already coming down, or just started: then it isn't brought down again.
  private func again(_ url: URL?) -> Bool {
    guard let address = url?.absoluteString else { return false }
    let now = Date()
    recent = recent.filter { now.timeIntervalSince($0.value) < 1 }
    if recent[address] != nil || saving.values.contains(where: { $0.url == address }) { return true }
    recent[address] = now
    return false
  }

  /// Mail and other links that aren't web pages go to the phone's own apps,
  /// once TBV's page has asked (if chosen). Sites chosen for their desktop
  /// version are asked for it.
  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, preferences: WKWebpagePreferences,
    decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
  ) {
    let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
    if !["http", "https", "about", "blob", "data"].contains(scheme), let url = navigationAction.request.url {
      if !["file", "javascript"].contains(scheme) {
        tell(["kind": "external", "tab": nameOf(webView) ?? "", "url": url.absoluteString])
      }
      decisionHandler(.cancel, preferences)
      return
    }
    if #available(iOS 14.5, *), navigationAction.shouldPerformDownload {
      decisionHandler(again(navigationAction.request.url) ? .cancel : .download, preferences)
      return
    }
    if navigationAction.targetFrame?.isMainFrame == true, let tab = nameOf(webView), let to = navigationAction.request.url {
      let explicit = requested.removeValue(forKey: tab) == to
      if !explicit, navigationAction.navigationType == .other, let from = provisional[tab] ?? webView.url,
         from != to, from.host != to.host, refuseRedirect(tab: tab, from: from, to: to) {
        decisionHandler(.cancel, preferences)
        return
      }
      provisional[tab] = to
    }
    if navigationAction.targetFrame?.isMainFrame ?? true, let host = navigationAction.request.url?.host?.lowercased() {
      preferences.preferredContentMode = desktopHosts.contains(host) ? .desktop : .recommended
    }
    decisionHandler(.allow, preferences)
  }

  /// A file the web view can't show, or one sent as a download, is brought down.
  func webView(
    _ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    let response = navigationResponse.response as? HTTPURLResponse
    let attachment = (response?.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased().hasPrefix("attachment")
    if #available(iOS 14.5, *), attachment || !navigationResponse.canShowMIMEType {
      decisionHandler(again(navigationResponse.response.url) ? .cancel : .download)
      return
    }
    decisionHandler(.allow)
  }
}

@available(iOS 14.5, *)
extension TbvBrowser: WKDownloadDelegate {
  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
  }

  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    download.delegate = self
  }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    let id = UUID().uuidString.lowercased()
    let folder = TbvBrowser.downloadsFolder.appendingPathComponent(id, isDirectory: true)
    let filename = URL(fileURLWithPath: suggestedFilename).lastPathComponent
    let name = filename.isEmpty || filename == "." || filename == ".." ? "download" : filename
    let target = folder.appendingPathComponent(name)
    let tab = download.webView.flatMap { nameOf($0) } ?? ""
    let address = download.originalRequest?.url?.absoluteString ?? response.url?.absoluteString ?? ""
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    } catch {
      tell(["kind": "downloadStart", "tab": tab, "id": id, "name": name, "url": address])
      tell(["kind": "download", "tab": tab, "id": id, "path": "", "name": name, "ok": false, "error": error.localizedDescription])
      completionHandler(nil)
      return
    }
    saving[ObjectIdentifier(download)] = (id: id, target: target, tab: tab, url: address)
    downloads[id] = download
    tell(["kind": "downloadStart", "tab": tab, "id": id, "name": name, "url": address])
    completionHandler(target)
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let saved = saving.removeValue(forKey: ObjectIdentifier(download)) else { return }
    defer { if closingAfterDownload.contains(saved.tab) { close(saved.tab) } }
    downloads.removeValue(forKey: saved.id)
    tell(["kind": "download", "tab": saved.tab, "id": saved.id, "path": saved.target.path, "name": saved.target.lastPathComponent, "ok": true])
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    guard let saved = saving.removeValue(forKey: ObjectIdentifier(download)) else { return }
    defer { if closingAfterDownload.contains(saved.tab) { close(saved.tab) } }
    // A failed one may be tried again straight away.
    recent.removeValue(forKey: saved.url)
    // Cancelled from TBV: nothing to tell, and nothing kept.
    if downloads.removeValue(forKey: saved.id) == nil {
      try? FileManager.default.removeItem(at: saved.target.deletingLastPathComponent())
      return
    }
    try? FileManager.default.removeItem(at: saved.target.deletingLastPathComponent())
    tell(["kind": "download", "tab": saved.tab, "id": saved.id, "path": "", "name": saved.target.lastPathComponent, "ok": false, "error": error.localizedDescription])
  }
}
