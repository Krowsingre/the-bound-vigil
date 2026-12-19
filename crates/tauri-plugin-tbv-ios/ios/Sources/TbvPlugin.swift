import AVFoundation
import AuthenticationServices
import CryptoKit
import DeviceCheck
import PhotosUI
import Security
import Tauri
import StoreKit
import UIKit
import UniformTypeIdentifiers
import WebKit

class PathArgs: Decodable {
  let path: String
}

class PathsArgs: Decodable {
  let paths: [String]
}

class PickArgs: Decodable {
  /// Kept for good (a key file a saved server reads at every sign-in),
  /// rather than only until it's imported.
  let keep: Bool?
}

class AttestArgs: Decodable {
  let publicKey: String
  let record: String
}

class UrlArgs: Decodable {
  let url: String
}

class ProductArgs: Decodable {
  let product: String
  /// The yearly plan, a subscription, asked about alongside the lifetime unlock.
  let yearly: String?
}

class AuthArgs: Decodable {
  let url: String
  let scheme: String
}

/// The iPhone app's own pieces: folders chosen in Files (iCloud Drive's
/// library folder), iCloud files brought down when TBV reads them, and
/// audiobooks that keep playing with the screen locked.
struct BackgroundWorkArgs: Decodable {
  let busy: Bool
  let needsPower: Bool
}

class TbvPlugin: Plugin, UIDocumentPickerDelegate, PHPickerViewControllerDelegate, ASWebAuthenticationPresentationContextProviding {
  /// Folders chosen in Files, by path, kept as bookmarks so TBV can open
  /// them again after a restart.
  private static let foldersKey = "tbv.folders"
  private var picking: Invoke?
  /// Whether the picker showing is for files (copied in) rather than a folder.
  private var pickingFiles = false
  private var keepingPicked = false
  private var signIn: ASWebAuthenticationSession?
  /// Waiting for the next cloud event (see cloudEvent), and what has happened
  /// since the last one was taken. Only touched on the main thread.
  private var cloudWaiting: Invoke?
  private var cameBack = false
  private var cloudPaths = Set<String>()
  private var cloudQuery: NSMetadataQuery?

  override init() {
    super.init()
    reopenFolders()
    // Playback, not ambient: audio goes on with the screen locked or
    // another app open, and the silent switch doesn't mute an audiobook.
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
    NotificationCenter.default.addObserver(
      self, selector: #selector(appCameBack), name: UIApplication.didBecomeActiveNotification, object: nil)
    // Books from a friend have landed in the shared inbox: look, as on coming back.
    NotificationCenter.default.addObserver(
      self, selector: #selector(appCameBack), name: Notification.Name("TBVFriendBooksArrived"), object: nil)
    DispatchQueue.main.async { self.watchCloud() }
  }

  /// Asks iCloud to say when change files (TBV's are all .json) arrive in a
  /// folder chosen in Files, so another device's changes are read at once.
  private func watchCloud() {
    let query = NSMetadataQuery()
    query.searchScopes = [NSMetadataQueryAccessibleUbiquitousExternalDocumentsScope]
    query.predicate = NSPredicate(format: "%K LIKE %@", NSMetadataItemFSNameKey, "*.json")
    query.notificationBatchingInterval = 2
    NotificationCenter.default.addObserver(
      self, selector: #selector(cloudUpdated(_:)), name: .NSMetadataQueryDidUpdate, object: query)
    query.start()
    cloudQuery = query
  }

  @objc private func cloudUpdated(_ note: Notification) {
    for key in [NSMetadataQueryUpdateAddedItemsKey, NSMetadataQueryUpdateChangedItemsKey] {
      for item in (note.userInfo?[key] as? [NSMetadataItem]) ?? [] {
        if let path = item.value(forAttribute: NSMetadataItemPathKey) as? String {
          cloudPaths.insert(path)
        }
      }
    }
    handOver()
  }

  @objc private func appCameBack() {
    cameBack = true
    handOver()
  }

  private func handOver() {
    guard let invoke = cloudWaiting, cameBack || !cloudPaths.isEmpty else { return }
    cloudWaiting = nil
    invoke.resolve(["cameBack": cameBack, "paths": Array(cloudPaths)])
    cameBack = false
    cloudPaths.removeAll()
  }

  private lazy var readAloudSession = NativeReadAloud()

  @objc public func readAloudNative(_ invoke: Invoke) throws {
    let request = try invoke.parseArgs(ReadAloudRequest.self)
    DispatchQueue.main.async { self.readAloudSession.resolve(request, invoke) }
  }

  /// Apple Translate for whole books (BookTranslate.swift does the work).
  @objc public func bookTranslateReady(_ invoke: Invoke) throws {
    try bookTranslateReadyNow(invoke)
  }

  @objc public func bookTranslate(_ invoke: Invoke) throws {
    try bookTranslateNow(invoke)
  }

  /// The next cloud event, once there is one: TBV came back on screen, or
  /// iCloud changed files in a chosen folder (their paths).
  @objc public func cloudEvent(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      self.cloudWaiting?.resolve(["cameBack": false, "paths": [String]()])
      self.cloudWaiting = invoke
      self.handOver()
    }
  }

  private func reopenFolders() {
    let saved = TbvPlugin.savedFolders()
    var kept = [String: Data]()
    for (_, bookmark) in saved {
      var stale = false
      guard let url = try? URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale),
        url.startAccessingSecurityScopedResource()
      else { continue }
      kept[url.path] = stale ? ((try? url.bookmarkData()) ?? bookmark) : bookmark
    }
    TbvPlugin.keepFolders(kept)
  }

  /// The chosen folders' bookmarks. They're also kept in the Keychain, which
  /// outlives TBV being deleted, so a new install finds its folders again.
  private static func savedFolders() -> [String: Data] {
    if let saved = UserDefaults.standard.dictionary(forKey: foldersKey) as? [String: Data], !saved.isEmpty {
      return saved
    }
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.krowsingre.theboundvigil",
      kSecAttrAccount as String: foldersKey,
      kSecReturnData as String: true,
    ]
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data,
      let kept = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Data]
    else { return [:] }
    return kept
  }

  private static func keepFolders(_ kept: [String: Data]) {
    UserDefaults.standard.set(kept, forKey: foldersKey)
    guard let data = try? PropertyListSerialization.data(fromPropertyList: kept, format: .binary, options: 0) else { return }
    let item: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.krowsingre.theboundvigil",
      kSecAttrAccount as String: foldersKey,
    ]
    let update = [kSecValueData as String: data]
    if SecItemUpdate(item as CFDictionary, update as CFDictionary) == errSecItemNotFound {
      var add = item
      add[kSecValueData as String] = data
      add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
      SecItemAdd(add as CFDictionary, nil)
    }
  }

  /// Asks for a folder in Files. Answers its path, or no path if cancelled.
  @objc public func pickFolder(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      if let earlier = self.picking {
        earlier.resolve(["cancelled": true])
      }
      self.picking = invoke
      self.pickingFiles = false
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.folder])
      picker.delegate = self
      picker.allowsMultipleSelection = false
      guard let shown = self.manager.viewController else {
        self.picking = nil
        invoke.reject("TBV couldn't show the Files picker.")
        return
      }
      shown.present(picker, animated: true)
    }
  }

  /// Asks for files in Files (books, documents, audio). iCloud brings each
  /// one down and the picker copies it into TBV's own folder, so it's there
  /// to import however long the queue takes. Answers their paths.
  @objc public func pickFiles(_ invoke: Invoke) throws {
    let keep = (try? invoke.parseArgs(PickArgs.self))?.keep ?? false
    DispatchQueue.main.async {
      if let earlier = self.picking {
        earlier.resolve(["cancelled": true])
      }
      self.picking = invoke
      self.pickingFiles = true
      self.keepingPicked = keep
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.item], asCopy: true)
      picker.delegate = self
      picker.allowsMultipleSelection = true
      guard let shown = self.manager.viewController else {
        self.picking = nil
        invoke.reject("TBV couldn't show the Files picker.")
        return
      }
      shown.present(picker, animated: true)
    }
  }

  /// Moves picked copies out of the picker's inbox, which the system may
  /// empty, into a folder of TBV's own. Copies from earlier picks that are
  /// over a day old are cleared away first. Ones to keep go where nothing
  /// clears them.
  private func keepPicked(_ urls: [URL], forGood: Bool) -> [String] {
    let files = FileManager.default
    if forGood, let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
      let here = support.appendingPathComponent("Kept", isDirectory: true).appendingPathComponent(UUID().uuidString, isDirectory: true)
      try? files.createDirectory(at: here, withIntermediateDirectories: true)
      return urls.map { url in
        let target = here.appendingPathComponent(url.lastPathComponent)
        return (try? files.moveItem(at: url, to: target)) != nil ? target.path : url.path
      }
    }
    guard let caches = files.urls(for: .cachesDirectory, in: .userDomainMask).first else { return urls.map(\.path) }
    let picked = caches.appendingPathComponent("Picked", isDirectory: true)
    let dayAgo = Date().addingTimeInterval(-86_400)
    for old in (try? files.contentsOfDirectory(at: picked, includingPropertiesForKeys: [.creationDateKey])) ?? [] {
      let made = (try? old.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
      if made < dayAgo { try? files.removeItem(at: old) }
    }
    let here = picked.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try? files.createDirectory(at: here, withIntermediateDirectories: true)
    return urls.map { url in
      let target = here.appendingPathComponent(url.lastPathComponent)
      if (try? files.moveItem(at: url, to: target)) != nil { return target.path }
      if (try? files.copyItem(at: url, to: target)) != nil { return target.path }
      return url.path
    }
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let invoke = picking else { return }
    picking = nil
    if pickingFiles {
      pickingFiles = false
      invoke.resolve(["paths": keepPicked(urls, forGood: keepingPicked)])
      return
    }
    guard let url = urls.first, url.startAccessingSecurityScopedResource() else {
      invoke.reject("TBV wasn't allowed into that folder.")
      return
    }
    var saved = TbvPlugin.savedFolders()
    if let bookmark = try? url.bookmarkData() {
      saved[url.path] = bookmark
      TbvPlugin.keepFolders(saved)
    }
    invoke.resolve(["path": url.path])
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    guard let invoke = picking else { return }
    picking = nil
    pickingFiles = false
    invoke.resolve(["cancelled": true])
  }

  /// Returns only fully published share batches. Hidden directories are still
  /// being written by the Share Extension and must never be imported.
  @objc public func pendingShares(_ invoke: Invoke) throws {
    guard let root = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: "group.com.krowsingre.theboundvigil"
    ) else {
      invoke.reject("TBV's shared storage is unavailable.")
      return
    }
    let inbox = root.appendingPathComponent("IncomingShares", isDirectory: true)
    let batches = (try? FileManager.default.contentsOfDirectory(
      at: inbox, includingPropertiesForKeys: [.isDirectoryKey],
      options: [.skipsHiddenFiles]
    )) ?? []
    let paths = batches.filter { $0.hasDirectoryPath && UUID(uuidString: $0.lastPathComponent) != nil }
      .map(\.path)
    invoke.resolve(["paths": paths])
  }

  /// What kind of device this is: "iPhone" or "iPad".
  @objc public func deviceKind(_ invoke: Invoke) throws {
    invoke.resolve(["kind": UIDevice.current.model])
  }

  /// Asks for a picture from Photos (a profile picture). It's saved as a
  /// JPEG in TBV's own folder; answers its path, or no path if cancelled.
  @objc public func pickPhoto(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      if let earlier = self.picking {
        earlier.resolve(["cancelled": true])
      }
      var config = PHPickerConfiguration()
      config.filter = .images
      config.selectionLimit = 1
      let picker = PHPickerViewController(configuration: config)
      picker.delegate = self
      guard let shown = self.manager.viewController else {
        invoke.reject("TBV couldn't show your photos.")
        return
      }
      self.picking = invoke
      self.pickingFiles = false
      shown.present(picker, animated: true)
    }
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let invoke = picking else { return }
    picking = nil
    guard let item = results.first?.itemProvider, item.canLoadObject(ofClass: UIImage.self) else {
      invoke.resolve(["cancelled": true])
      return
    }
    item.loadObject(ofClass: UIImage.self) { object, _ in
      guard let image = object as? UIImage, let jpeg = image.jpegData(compressionQuality: 0.9) else {
        invoke.reject("That photo couldn't be read.")
        return
      }
      let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        .appendingPathComponent("Picked", isDirectory: true).appendingPathComponent(UUID().uuidString, isDirectory: true)
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let target = folder.appendingPathComponent("photo.jpg")
      do {
        try jpeg.write(to: target)
        invoke.resolve(["path": target.path])
      } catch {
        invoke.reject("That photo couldn't be saved.")
      }
    }
  }

  /// Scan QR code (ScanCode.swift): what the code says, or cancelled.
  @objc public func scanCode(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      var shown = self.manager.viewController
      while let next = shown?.presentedViewController { shown = next }
      guard let shown = shown else {
        invoke.reject("TBV couldn't show the camera.")
        return
      }
      TbvScanCode.scan(from: shown) { result in
        switch result {
        case .success(let code?): invoke.resolve(["code": code])
        case .success(nil): invoke.resolve(["cancelled": true])
        case .failure(let error): invoke.reject(error.localizedDescription)
        }
      }
    }
  }

  /// Browse › Browser: shows, moves, hides or steers the web view.
  @objc public func browser(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BrowserArgs.self)
    TbvBrowser.shared.act(args, invoke)
  }

  /// The browser's next event (a page, or a download), once there is one.
  @objc public func browserEvent(_ invoke: Invoke) throws {
    TbvBrowser.shared.next(invoke)
  }

  /// Whether lining up read-along has work to carry on with in the background.
  @objc public func backgroundWork(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BackgroundWorkArgs.self)
    TbvBackgroundWork.shared.set(busy: args.busy, needsPower: args.needsPower)
    invoke.resolve()
  }

  /// Send to Oathkin (FriendShare.swift): "send" shares files with the one
  /// person whose Signet is `to`; "inbox" brings in what Oathkin sent and
  /// answers how many books came.
  @objc public func friendShare(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(FriendShareArgs.self)
    guard #available(iOS 15.0, *) else {
      invoke.reject("Sending to Oathkin needs iOS 15 or later.")
      return
    }
    guard let from = args.from else {
      invoke.reject("Your Signet is missing.")
      return
    }
    switch args.action {
    case "send":
      guard let to = args.to else {
        invoke.reject("Choose who to send to.")
        return
      }
      TbvFriendShare.shared.send(paths: args.paths ?? [], titles: args.titles ?? [], collection: args.collection, details: args.details, to: to, from: from) { result in
        switch result {
        case .success: invoke.resolve()
        case .failure(let error): invoke.reject(TbvFriendShare.words(error))
        }
      }
    case "inbox":
      TbvFriendShare.shared.inbox(code: from, oathkin: args.oathkin ?? []) { result in
        switch result {
        case .success(let found): invoke.resolve(["count": found.count, "problems": found.problems])
        case .failure(let error): invoke.reject(TbvFriendShare.words(error))
        }
      }
    case "swear":
      guard let to = args.to else {
        invoke.reject("Choose who to bind.")
        return
      }
      TbvFriendShare.shared.swear(from: from, to: to, moniker: args.moniker ?? "", answer: args.answer ?? "") { result in
        switch result {
        case .success: invoke.resolve()
        case .failure(let error): invoke.reject(TbvFriendShare.words(error))
        }
      }
    case "oaths":
      TbvFriendShare.shared.oaths(code: from) { result in
        switch result {
        case .success(let found): invoke.resolve(["oaths": found])
        case .failure(let error): invoke.reject(TbvFriendShare.words(error))
        }
      }
    case "seen":
      if let key = args.key { TbvFriendShare.shared.seen(key) }
      invoke.resolve()
    default:
      invoke.reject("Unknown action.")
    }
  }

  /// Where the browser's downloads wait.
  @objc public func browserDownloads(_ invoke: Invoke) throws {
    invoke.resolve(["path": TbvBrowser.downloadsFolder.path, "active": TbvBrowser.shared.activeDownloads, "progress": TbvBrowser.shared.downloadProgress])
  }

  override func load(webview: WKWebView) {
    TbvBrowser.shared.tbv = webview
    // No clock strip on an iPhone held sideways (StatusBar.swift).
    DispatchQueue.main.async {
      TbvStatusBar.useUsualRule(for: self.manager.viewController ?? webview.window?.rootViewController)
    }
  }

  /// Brings down a file iCloud hasn't kept on the phone yet, waiting until
  /// it's here. Answers whether it arrived.
  @objc public func fetchFile(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PathArgs.self)
    let url = URL(fileURLWithPath: args.path)
    DispatchQueue.global(qos: .userInitiated).async {
      let files = FileManager.default
      try? files.startDownloadingUbiquitousItem(at: url)
      // Reading through a coordinator makes iCloud bring the file down first.
      var failed: NSError?
      NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: url, options: [], error: &failed) { _ in }
      let giveUp = Date().addingTimeInterval(600)
      while !files.fileExists(atPath: url.path) && Date() < giveUp {
        Thread.sleep(forTimeInterval: 0.5)
      }
      invoke.resolve(["ok": files.fileExists(atPath: url.path)])
    }
  }

  /// Asks iCloud for the latest of a folder or file: a coordinated read
  /// makes it catch up first, since on a phone it doesn't always notice new
  /// files another device made. Gives up waiting after 20 seconds.
  @objc public func refreshItem(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PathArgs.self)
    let url = URL(fileURLWithPath: args.path)
    DispatchQueue.global(qos: .userInitiated).async {
      let done = DispatchSemaphore(value: 0)
      DispatchQueue.global(qos: .userInitiated).async {
        try? FileManager.default.startDownloadingUbiquitousItem(at: url)
        var failed: NSError?
        NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: url, options: [], error: &failed) { _ in }
        done.signal()
      }
      _ = done.wait(timeout: .now() + 20)
      // A file iCloud on this phone hasn't listed yet (no file and no
      // stand-in): ask iCloud's own index for it by name, and bring it down.
      let files = FileManager.default
      let standIn = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).icloud")
      if !url.hasDirectoryPath && !files.fileExists(atPath: url.path) && !files.fileExists(atPath: standIn.path),
        let found = TbvPlugin.findInCloud(url, waiting: 20) {
        try? files.startDownloadingUbiquitousItem(at: found)
      }
      invoke.resolve(["ok": true])
    }
  }

  /// What this phone can see of one file: whether it's here, its iCloud
  /// stand-in, what iCloud says about it, its folder's listing, and iCloud's
  /// own index. For "Check this book's file", so a missing file can be
  /// explained from evidence rather than guessed at.
  /// Whether iCloud has uploaded each file (sync plan step 2): "uploaded",
  /// "waiting", "notCloud" (not in iCloud at all) or "unknown", in order.
  /// Only looks at what iCloud already knows; nothing is brought down.
  @objc public func uploadStates(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PathsArgs.self)
    DispatchQueue.global(qos: .utility).async {
      let keys: Set<URLResourceKey> = [.isUbiquitousItemKey, .ubiquitousItemIsUploadedKey]
      let states: [String] = args.paths.map { path in
        guard let values = try? URL(fileURLWithPath: path).resourceValues(forKeys: keys) else { return "unknown" }
        guard let ubiquitous = values.isUbiquitousItem else { return "unknown" }
        if !ubiquitous { return "notCloud" }
        guard let uploaded = values.ubiquitousItemIsUploaded else { return "unknown" }
        return uploaded ? "uploaded" : "waiting"
      }
      invoke.resolve(["states": states])
    }
  }

  /// Everything iOS says about each file TBV is waiting on, for the note
  /// the phone leaves in the sync folder (embre, 19 December: 7 files the
  /// phone never confirmed, with no log on the phone to say why).
  @objc public func uploadDetails(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PathsArgs.self)
    DispatchQueue.global(qos: .utility).async {
      let files = FileManager.default
      let keys: Set<URLResourceKey> = [
        .isUbiquitousItemKey, .ubiquitousItemIsUploadedKey, .ubiquitousItemIsUploadingKey,
        .ubiquitousItemUploadingErrorKey, .ubiquitousItemDownloadingStatusKey,
        .ubiquitousItemHasUnresolvedConflictsKey, .fileSizeKey, .contentModificationDateKey,
      ]
      let details: [[String: Any]] = args.paths.map { path in
        let url = URL(fileURLWithPath: path)
        let standIn = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).icloud")
        var d: [String: Any] = [
          "here": files.fileExists(atPath: url.path),
          "standIn": files.fileExists(atPath: standIn.path),
        ]
        do {
          let v = try url.resourceValues(forKeys: keys)
          if let x = v.isUbiquitousItem { d["ubiquitous"] = x }
          if let x = v.ubiquitousItemIsUploaded { d["uploaded"] = x }
          if let x = v.ubiquitousItemIsUploading { d["uploading"] = x }
          if let e = v.ubiquitousItemUploadingError {
            d["uploadError"] = "\(e.domain) \(e.code): \(e.localizedDescription)"
          }
          if let x = v.ubiquitousItemDownloadingStatus { d["downloadStatus"] = x.rawValue }
          if let x = v.ubiquitousItemHasUnresolvedConflicts { d["conflicts"] = x }
          if let x = v.fileSize { d["bytes"] = x }
          if let x = v.contentModificationDate { d["modified"] = ISO8601DateFormatter().string(from: x) }
        } catch {
          d["error"] = error.localizedDescription
        }
        return d
      }
      invoke.resolve(["details": details])
    }
  }

  @objc public func inspectItem(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PathArgs.self)
    let url = URL(fileURLWithPath: args.path)
    DispatchQueue.global(qos: .userInitiated).async {
      let files = FileManager.default
      let folder = url.deletingLastPathComponent()
      let name = url.lastPathComponent
      let standIn = folder.appendingPathComponent(".\(name).icloud")
      var answer: [String: Any] = [
        "here": files.fileExists(atPath: url.path),
        "standIn": files.fileExists(atPath: standIn.path),
        "folderHere": files.fileExists(atPath: folder.path),
      ]
      let keys: Set<URLResourceKey> = [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey, .ubiquitousItemDownloadingErrorKey]
      if let values = try? url.resourceValues(forKeys: keys) {
        answer["ubiquitous"] = values.isUbiquitousItem ?? false
        if let status = values.ubiquitousItemDownloadingStatus { answer["status"] = status.rawValue }
        if let error = values.ubiquitousItemDownloadingError { answer["downloadError"] = error.localizedDescription }
      }
      if let folderValues = try? folder.resourceValues(forKeys: [.isUbiquitousItemKey]) {
        answer["folderUbiquitous"] = folderValues.isUbiquitousItem ?? false
      }
      do {
        let names = try files.contentsOfDirectory(atPath: folder.path)
        answer["listed"] = names.count
        answer["standIns"] = names.filter { $0.hasPrefix(".") && $0.hasSuffix(".icloud") }.count
        answer["listedHas"] = names.contains(name) || names.contains(".\(name).icloud")
        let stem = (name as NSString).deletingPathExtension
        answer["sameBook"] = names.filter { $0.hasPrefix(stem) || $0.hasPrefix(".\(stem)") }
      } catch {
        answer["listError"] = error.localizedDescription
      }
      if let found = TbvPlugin.findInCloud(url, waiting: 20) {
        answer["index"] = found.path
      } else {
        answer["index"] = NSNull()
      }
      // Ask once, then look again, so the answer says whether asking helps.
      try? files.startDownloadingUbiquitousItem(at: url)
      var failed: NSError?
      let done = DispatchSemaphore(value: 0)
      DispatchQueue.global(qos: .userInitiated).async {
        NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: url, options: [], error: &failed) { _ in }
        done.signal()
      }
      _ = done.wait(timeout: .now() + 20)
      if let failed = failed { answer["readError"] = failed.localizedDescription }
      answer["hereAfter"] = files.fileExists(atPath: url.path)
      invoke.resolve(answer)
    }
  }

  /// Looks for a file in iCloud's index (folders chosen in Files) by its
  /// name, waiting up to `waiting` seconds. The file's address if iCloud
  /// knows it at that same place.
  static func findInCloud(_ url: URL, waiting: TimeInterval) -> URL? {
    let found = DispatchSemaphore(value: 0)
    var answer: URL?
    var observer: NSObjectProtocol?
    let query = NSMetadataQuery()
    DispatchQueue.main.async {
      query.searchScopes = [NSMetadataQueryAccessibleUbiquitousExternalDocumentsScope]
      query.predicate = NSPredicate(format: "%K == %@", NSMetadataItemFSNameKey, url.lastPathComponent)
      observer = NotificationCenter.default.addObserver(
        forName: .NSMetadataQueryDidFinishGathering, object: query, queue: .main
      ) { _ in
        query.disableUpdates()
        let want = url.standardizedFileURL.resolvingSymlinksInPath().path
        for case let item as NSMetadataItem in query.results {
          guard let itemURL = item.value(forAttribute: NSMetadataItemURLKey) as? URL else { continue }
          if itemURL.standardizedFileURL.resolvingSymlinksInPath().path == want {
            answer = itemURL
            break
          }
        }
        found.signal()
      }
      query.start()
    }
    _ = found.wait(timeout: .now() + waiting)
    DispatchQueue.main.async {
      query.stop()
      if let observer = observer { NotificationCenter.default.removeObserver(observer) }
    }
    return answer
  }

  /// Shows a sign-in page over TBV. Its answer goes to TBV's own listener on
  /// this phone, which only hears it while TBV stays in front, as it does here.
  @objc public func openSignIn(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(UrlArgs.self)
    guard let url = URL(string: args.url) else {
      invoke.reject("That sign-in address isn't valid.")
      return
    }
    DispatchQueue.main.async {
      self.signIn?.cancel()
      // The answer comes back to TBV's listener, never to this scheme.
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "tbv-signin") { _, _ in }
      session.presentationContextProvider = self
      self.signIn = session
      if session.start() {
        invoke.resolve(["ok": true])
      } else {
        invoke.reject("TBV couldn't open the sign-in page.")
      }
    }
  }

  /// Shows a sign-in page that answers to TBV's own address (Google's), and
  /// gives back that answer.
  @objc public func authenticate(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AuthArgs.self)
    guard let url = URL(string: args.url) else {
      invoke.reject("That sign-in address isn't valid.")
      return
    }
    DispatchQueue.main.async {
      self.signIn?.cancel()
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: args.scheme) { answer, error in
        if let answer = answer {
          invoke.resolve(["url": answer.absoluteString])
        } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
          invoke.reject("The sign-in was cancelled.")
        } else {
          invoke.reject(error?.localizedDescription ?? "The sign-in didn't finish.")
        }
      }
      session.presentationContextProvider = self
      self.signIn = session
      if !session.start() {
        invoke.reject("TBV couldn't open the sign-in page.")
      }
    }
  }

  private static var listening = false

  /// Finishes purchases that arrive outside the purchase sheet: renewals,
  /// Ask to Buy approvals, refunds, seats given or taken away. What they
  /// change shows the next time TBV asks the App Store (on opening, and
  /// whenever TBV comes back to the front).
  static func listenForUpdates() {
    if listening { return }
    listening = true
    Task.detached {
      for await update in Transaction.updates {
        if case .verified(let t) = update { await t.finish() }
      }
    }
  }

  /// Whether the lifetime unlock was bought and whether the yearly plan is
  /// running (verified, unrevoked), their prices, and whether this person
  /// would get the yearly plan's free first month.
  @objc public func storeStatus(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ProductArgs.self)
    Task {
      var lifetime = false
      var yearly = false
      var shared = false
      var lifetimeShared = false
      TbvPlugin.listenForUpdates()
      for await entitlement in Transaction.currentEntitlements {
        guard case .verified(let t) = entitlement, t.revocationDate == nil else { continue }
        // Bought by someone else (family, or a seat an organisation gave them).
        if t.productID == args.product {
          lifetime = true
          lifetimeShared = t.ownershipType != .purchased
        }
        if let y = args.yearly, t.productID == y, (t.expirationDate ?? .distantFuture) > Date() {
          yearly = true
          shared = t.ownershipType != .purchased
        }
      }
      let ids = [args.product] + (args.yearly.map { [$0] } ?? [])
      let products = (try? await Product.products(for: ids)) ?? []
      let price = products.first { $0.id == args.product }?.displayPrice
      let plan = products.first { $0.id == args.yearly }
      // A renewal that couldn't be charged keeps the plan through Apple's
      // billing grace period (16 days) while Apple tries again.
      if !yearly, let statuses = try? await plan?.subscription?.status {
        for s in statuses {
          if case .verified(let t) = s.transaction, t.productID == args.yearly, t.revocationDate == nil, s.state == .inGracePeriod {
          yearly = true
          shared = t.ownershipType != .purchased
        }
        }
      }
      var freeMonth = false
      if let sub = plan?.subscription, sub.introductoryOffer?.paymentMode == .freeTrial {
        freeMonth = await sub.isEligibleForIntroOffer
      }
      invoke.resolve([
        "lifetime": lifetime,
        "yearly": yearly,
        "price": price.map { $0 as Any } ?? NSNull(),
        "yearlyPrice": (plan?.displayPrice).map { $0 as Any } ?? NSNull(),
        "freeMonth": freeMonth,
        "shared": shared,
        "lifetimeShared": lifetimeShared,
      ])
    }
  }

  /// Whether this copy came from TestFlight (or Xcode) rather than the App
  /// Store. Testers get everything open there, since TestFlight's plans
  /// lapse after a few quick renewals (embre, 1 December).
  @objc public func storeIsTest(_ invoke: Invoke) throws {
    Task {
      invoke.resolve(["test": await TbvPlugin.testCopy()])
    }
  }

  static func testCopy() async -> Bool {
    if #available(iOS 16.0, *), let shared = try? await AppTransaction.shared, case .verified(let copy) = shared {
      return copy.environment != .production
    }
    return Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt"
  }

  /// The App Store's sheet for buying the unlock.
  @objc public func storeBuy(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ProductArgs.self)
    Task {
      do {
        guard let product = try await Product.products(for: [args.product]).first else {
          invoke.reject("The App Store isn't offering the unlock yet.")
          return
        }
        switch try await product.purchase() {
        case .success(let result):
          if case .verified(let t) = result {
            await t.finish()
            invoke.resolve(["ok": true])
          } else {
            invoke.reject("The App Store couldn't confirm the purchase.")
          }
        case .pending:
          // Ask to Buy, or the bank wants a check: it goes through later, and the listener finishes it.
          invoke.resolve(["ok": false, "pending": true])
        case .userCancelled:
          invoke.resolve(["ok": false])
        @unknown default:
          invoke.resolve(["ok": false])
        }
      } catch {
        invoke.reject(error.localizedDescription)
      }
    }
  }

  /// Asks the App Store for purchases made before (it may ask to sign in).
  @objc public func storeRestore(_ invoke: Invoke) throws {
    Task {
      do {
        try await AppStore.sync()
        invoke.resolve(["ok": true])
      } catch {
        invoke.reject(error.localizedDescription)
      }
    }
  }

  @objc public func closeSignIn(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      self.signIn?.cancel()
      self.signIn = nil
      invoke.resolve(["ok": true])
    }
  }

  /// Apple's App Attest vouching for a Scribe record (see tbv-core
  /// provenance.rs). The first time, a key in the Secure Enclave is made and
  /// Apple certifies it, tied to this device's signing key; each record then
  /// gets an assertion from that key. Answers the key's id, Apple's
  /// certificate (attestation) and the assertion, all as they came, or
  /// `unsupported` where App Attest can't be used.
  @objc public func appAttest(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AttestArgs.self)
    let service = DCAppAttestService.shared
    guard service.isSupported else {
      invoke.resolve(["unsupported": true])
      return
    }
    let defaults = UserDefaults.standard
    let keyName = "tbv.appAttest.keyId"
    let attestationName = "tbv.appAttest.attestation"
    let forName = "tbv.appAttest.publicKey"
    let recordHash = Data(SHA256.hash(data: Data(args.record.utf8)))
    func stamp(_ keyId: String, _ attestation: String) {
      service.generateAssertion(keyId, clientDataHash: recordHash) { assertion, error in
        guard let assertion = assertion, error == nil else {
          defaults.removeObject(forKey: keyName)
          invoke.resolve(["unsupported": true])
          return
        }
        invoke.resolve(["keyId": keyId, "attestation": attestation, "assertion": assertion.base64EncodedString()])
      }
    }
    if let keyId = defaults.string(forKey: keyName), let attestation = defaults.string(forKey: attestationName),
      defaults.string(forKey: forName) == args.publicKey
    {
      stamp(keyId, attestation)
      return
    }
    service.generateKey { keyId, error in
      guard let keyId = keyId, error == nil else {
        invoke.resolve(["unsupported": true])
        return
      }
      let keyHash = Data(SHA256.hash(data: Data(args.publicKey.utf8)))
      service.attestKey(keyId, clientDataHash: keyHash) { attestation, error in
        guard let attestation = attestation, error == nil else {
          invoke.resolve(["unsupported": true])
          return
        }
        let encoded = attestation.base64EncodedString()
        defaults.set(keyId, forKey: keyName)
        defaults.set(encoded, forKey: attestationName)
        defaults.set(args.publicKey, forKey: forName)
        stamp(keyId, encoded)
      }
    }
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    return manager.viewController?.view.window ?? ASPresentationAnchor()
  }
}

@_cdecl("init_plugin_tbv")
func initPlugin() -> Plugin {
  return TbvPlugin()
}
