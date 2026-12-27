import CloudKit
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Send to Oathkin (embre, 28 November): books go only to someone saved in
/// Oathkin, through Apple's CloudKit, with no server of TBV's own.
///
/// Three kinds of record take part (set up in the CloudKit Console):
///
/// - "SentBook", in the sender's own iCloud: one per book, holding its file.
///   Each send gets a zone of its own ("Sent-<seconds>-<id>"), shared
///   read-only with the one person it was sent to and nobody else. Fields:
///   `title` (the book's title), `fileName` (its file's name), `file` (the
///   book file itself) and `collection` (only when the books were sent as a
///   collection: its name, the same on every book of the send, so they arrive
///   as a new collection by that name; embre, 30 November).
///   One more SentBook may come with a send, named `detailsName` in
///   `fileName`: not a book but each book's series, edits and covers, so
///   they arrive as they were (embre, 3 December). Older TBVs see an odd
///   file they can't open and leave it out.
/// - "Signet", in the public database: how a Signet is found. Its record is
///   named "Signet-<code>"; fields `code` (the Signet, e.g. TBV-7K3Q-9F2M) and
///   `owner` (the iCloud account's id in TBV's container, which is neither a
///   name nor an email). The first account to publish a Signet keeps it, as
///   only a record's creator can change it.
/// - "Delivery", in the public database: tells the person a send is waiting.
///   Named "Delivery-<zone name>"; fields `to` (their `owner` id), `from` (the
///   sender's Signet) and `link` (the share's link, which only they can open).
///
/// - "Oath", in the public database: binding Oathkin (embre, 29 November).
///   Named "Oath-<from>-<to>"; fields `to` (the asked one's `owner` id),
///   `from` (the asker's Signet), `moniker` (what the asker is called) and
///   `answer` (empty while asking, then "accepted" or "declined", in a record
///   the asked one makes back). Both are bound when it's accepted.
///
/// Receiving: TBV looks for Deliveries addressed to this iCloud account and
/// opens only those whose `from` is in Oathkin, and only when the account
/// that made the Delivery and the account that owns the books both hold that
/// Signet (CloudKit records who made each record; nobody can fake it). Each send's books are brought
/// down into the shared inbox the share-sheet add-on uses, and TBV adds them
/// as it does shared books. Sends older than 30 days are deleted, with their
/// Deliveries, so the sender's iCloud doesn't fill up.
// Also built into the Mac app: src-tauri/mac/Sources/TbvMac/FriendShare.swift
// is a link to this file, and FriendShareMac.swift calls it from Rust.
@available(iOS 15.0, macOS 12.0, *)
final class TbvFriendShare: NSObject {
  static let shared = TbvFriendShare()
  static let arrived = Notification.Name("TBVFriendBooksArrived")
  private let container = CKContainer(identifier: "iCloud.com.krowsingre.theboundvigil")
  private let recordType = "SentBook"
  private let signetType = "Signet"
  private let deliveryType = "Delivery"
  private let oathType = "Oath"
  /// Oaths already taken care of, by record name and when it last changed.
  private let oathsSeenKey = "TBVOathsSeen"
  /// Deliveries already brought in (or gone), by record name, so each comes once.
  private let takenKey = "TBVDeliveriesTaken"
  private var checking = false
  private let gate = NSLock()
  private let keepDays: Double = 30
  private var started = false
  /// Mac: where sends are brought down to (set by FriendShareMac.swift).
  /// iPhone and iPad use the App Group the share-sheet add-on writes to.
  static var inboxRoot: URL?

  /// Sends older than 30 days go even for someone who never sends again.
  /// A tapped share link isn't answered: books come in only through
  /// Deliveries from Oathkin.
  func start() {
    DispatchQueue.main.async {
      guard !self.started else { return }
      self.started = true
      self.clearOld()
    }
  }

  // MARK: Sending

  /// This iCloud account's id in TBV's container: a Signet's `owner`.
  private func me(_ done: @escaping (Result<String, Error>) -> Void) {
    container.fetchUserRecordID { id, error in
      if let id = id { done(.success(id.recordName)) } else { done(.failure(error ?? Self.problem("iCloud didn't say who's signed in."))) }
    }
  }

  private static func signetID(_ code: String) -> CKRecord.ID { CKRecord.ID(recordName: "Signet-\(code)") }

  /// Whose iCloud a Signet belongs to.
  private func owner(of code: String, done: @escaping (Result<String?, Error>) -> Void) {
    container.publicCloudDatabase.fetch(withRecordID: Self.signetID(code)) { record, error in
      if let record = record { done(.success(record["owner"] as? String)) }
      else if let ck = error as? CKError, ck.code == .unknownItem { done(.success(nil)) }
      else { done(.failure(error ?? Self.problem("iCloud couldn't be reached."))) }
    }
  }

  /// Puts this library's Signet in the public database, so Oathkin can send to it.
  func publish(code: String, done: @escaping (Result<String, Error>) -> Void) {
    me { result in
      guard case .success(let mine) = result else {
        if case .failure(let error) = result { done(.failure(error)) }
        return
      }
      self.owner(of: code) { found in
        switch found {
        case .failure(let error): done(.failure(error))
        case .success(.some(let owner)):
          if owner == mine { done(.success(mine)) }
          else { done(.failure(Self.problem("Another iCloud account holds your Signet, so books sent to it can't reach this one."))) }
        case .success(.none):
          let record = CKRecord(recordType: self.signetType, recordID: Self.signetID(code))
          record["code"] = code as CKRecordValue
          record["owner"] = mine as CKRecordValue
          self.container.publicCloudDatabase.save(record) { _, error in
            if let error = error { done(.failure(error)) } else { done(.success(mine)) }
          }
        }
      }
    }
  }

  /// Shares the files with the one person whose Signet is `to`, and leaves
  /// them a Delivery saying so. `from` is the sender's own Signet.
  /// `collection`: sent as a collection by that name, or nil for loose books.
  /// `details`: the file of the books' details (series, edits, covers), if any.
  func send(paths: [String], titles: [String], collection: String?, details: String? = nil, to: String, from: String, done: @escaping (Result<Void, Error>) -> Void) {
    publish(code: from) { mine in
      guard case .success(let me) = mine else {
        if case .failure(let error) = mine { done(.failure(error)) }
        return
      }
      self.owner(of: to) { found in
        switch found {
        case .failure(let error): done(.failure(error))
        case .success(.none):
          done(.failure(Self.problem("They haven't opened TBV on an iPhone, iPad or Mac yet, so books can't reach them.")))
        case .success(.some(let owner)):
          if owner == me {
            done(.failure(Self.problem("That Signet is on your own iCloud.")))
            return
          }
          self.person(owner) { person in
            switch person {
            case .failure(let error): done(.failure(error))
            case .success(let participant): self.share(paths: paths, titles: titles, collection: collection, details: details, with: participant, owner: owner, from: from, done: done)
            }
          }
        }
      }
    }
  }

  /// The person behind an `owner` id, ready to be added to a share.
  private func person(_ owner: String, done: @escaping (Result<CKShare.Participant, Error>) -> Void) {
    let lookup = CKUserIdentity.LookupInfo(userRecordID: CKRecord.ID(recordName: owner))
    let fetch = CKFetchShareParticipantsOperation(userIdentityLookupInfos: [lookup])
    fetch.qualityOfService = .userInitiated
    var found: CKShare.Participant?
    var trouble: Error?
    fetch.perShareParticipantResultBlock = { _, result in
      switch result {
      case .success(let participant): found = participant
      case .failure(let error): trouble = error
      }
    }
    fetch.fetchShareParticipantsResultBlock = { result in
      if let found = found { done(.success(found)); return }
      if case .failure(let error) = result { done(.failure(trouble ?? error)); return }
      done(.failure(trouble ?? Self.problem("iCloud couldn't find them.")))
    }
    container.add(fetch)
  }

  private func share(paths: [String], titles: [String], collection: String?, details: String?, with participant: CKShare.Participant, owner: String, from: String,
                     done: @escaping (Result<Void, Error>) -> Void) {
    let db = container.privateCloudDatabase
    let stamp = Int(Date().timeIntervalSince1970)
    let zone = CKRecordZone(zoneName: "Sent-\(stamp)-\(UUID().uuidString)")
    var records: [CKRecord] = paths.enumerated().map { index, path in
      let file = URL(fileURLWithPath: path)
      let record = CKRecord(recordType: recordType, recordID: CKRecord.ID(recordName: UUID().uuidString, zoneID: zone.zoneID))
      record["title"] = (index < titles.count ? titles[index] : file.deletingPathExtension().lastPathComponent) as CKRecordValue
      record["fileName"] = file.lastPathComponent as CKRecordValue
      record["file"] = CKAsset(fileURL: file)
      // Set only when sent as a collection, so a plain send needs nothing new in the schema.
      if let collection { record["collection"] = collection as CKRecordValue }
      return record
    }
    // The books' details ride along as one more SentBook, so nothing new is
    // needed in the CloudKit schema.
    if let details, FileManager.default.fileExists(atPath: details) {
      let record = CKRecord(recordType: recordType, recordID: CKRecord.ID(recordName: UUID().uuidString, zoneID: zone.zoneID))
      record["title"] = "Book details" as CKRecordValue
      record["fileName"] = Self.detailsName as CKRecordValue
      record["file"] = CKAsset(fileURL: URL(fileURLWithPath: details))
      if let collection { record["collection"] = collection as CKRecordValue }
      records.append(record)
    }
    let share = CKShare(recordZoneID: zone.zoneID)
    share[CKShare.SystemFieldKey.title] = (collection ?? (titles.count == 1 ? titles[0] : "\(titles.count) books")) as CKRecordValue
    // Only the person it was sent to can open it.
    share.publicPermission = .none
    participant.permission = .readOnly
    share.addParticipant(participant)
    // Nothing half-sent is left behind.
    let undo = { db.add(CKModifyRecordZonesOperation(recordZonesToSave: nil, recordZoneIDsToDelete: [zone.zoneID])) }

    let makeZone = CKModifyRecordZonesOperation(recordZonesToSave: [zone], recordZoneIDsToDelete: nil)
    makeZone.qualityOfService = .userInitiated
    makeZone.modifyRecordZonesResultBlock = { result in
      if case .failure(let error) = result {
        done(.failure(error))
        return
      }
      // As Apple's sharing guide does (embre, 2 December): the books first,
      // then the share on its own. Saving both at once could report success
      // while iCloud never kept the share, so no link ever came.
      // A few books to a request: a collection can be dozens of books, more
      // than iCloud takes in one go (embre, 27 December).
      let books = records
      func saveBooks(from start: Int, then next: @escaping () -> Void) {
        guard start < books.count else { next(); return }
        let part = Array(books[start..<min(start + Self.booksPerSave, books.count)])
        var bookTrouble: Error?
        let save = CKModifyRecordsOperation(recordsToSave: part, recordIDsToDelete: nil)
        save.qualityOfService = .userInitiated
        save.perRecordSaveBlock = { _, result in
          if case .failure(let error) = result, bookTrouble == nil { bookTrouble = error }
        }
        save.modifyRecordsResultBlock = { result in
          var failure = bookTrouble
          if failure == nil, case .failure(let error) = result { failure = error }
          if let error = failure {
            undo()
            done(.failure(Self.problem("iCloud didn't keep the books: " + Self.exactly(error))))
            return
          }
          saveBooks(from: start + part.count, then: next)
        }
        db.add(save)
      }
      saveBooks(from: 0) {
        var saved: CKShare?
        var shareTrouble: Error?
        let saveShare = CKModifyRecordsOperation(recordsToSave: [share], recordIDsToDelete: nil)
        saveShare.qualityOfService = .userInitiated
        saveShare.perRecordSaveBlock = { _, result in
          switch result {
          case .success(let record): saved = record as? CKShare
          case .failure(let error): shareTrouble = error
          }
        }
        saveShare.modifyRecordsResultBlock = { result in
          var failure = shareTrouble
          if failure == nil, case .failure(let error) = result { failure = error }
          if let error = failure {
            undo()
            done(.failure(Self.problem("iCloud didn't keep the share: " + Self.exactly(error))))
            return
          }
          let deliver = { (url: URL) in
            let delivery = CKRecord(recordType: self.deliveryType, recordID: Self.deliveryID(zone.zoneID.zoneName))
            delivery["to"] = owner as CKRecordValue
            delivery["from"] = from as CKRecordValue
            delivery["link"] = url.absoluteString as CKRecordValue
            self.container.publicCloudDatabase.save(delivery) { _, error in
              if let error = error {
                undo()
                done(.failure(Self.problem("iCloud didn't keep the note telling them: " + Self.exactly(error))))
              } else {
                done(.success(()))
                self.clearOld()
              }
            }
          }
          if let url = saved?.url {
            deliver(url)
            return
          }
          // Kept, but no link on what came back: iCloud's own copy is asked.
          db.fetch(withRecordID: share.recordID) { record, error in
            let stored = record as? CKShare
            if let url = stored?.url {
              deliver(url)
              return
            }
            undo()
            var text = "iCloud kept the share but gave no link. " + Self.describe(stored ?? saved ?? share, error: nil)
            if let error = error { text += " Asking iCloud again: " + Self.exactly(error) }
            done(.failure(Self.problem(text)))
          }
        }
        db.add(saveShare)
      }
    }
    db.add(makeZone)
  }

  /// How many books go to iCloud in one request.
  private static let booksPerSave = 20

  /// What iCloud says about a share without a link, in words for the Sync activity page.
  private static func describe(_ share: CKShare, error: Error?) -> String {
    let people = share.participants.filter { $0.role != .owner }
    let status: (CKShare.ParticipantAcceptanceStatus) -> String = {
      switch $0 {
      case .pending: return "pending"
      case .accepted: return "accepted"
      case .removed: return "removed"
      default: return "unknown"
      }
    }
    var text = "People on the share: \(people.count)"
    if !people.isEmpty {
      text += " (" + people.map { status($0.acceptanceStatus) + ($0.userIdentity.hasiCloudAccount ? ", has iCloud" : ", no iCloud account found") }.joined(separator: "; ") + ")"
    }
    text += share.publicPermission == .none ? ". Open to: only them." : ". Open to: anyone with the link."
    if let error = error { text += " Asking iCloud again: \(Self.words(error))." }
    return text
  }

  private static func deliveryID(_ zoneName: String) -> CKRecord.ID { CKRecord.ID(recordName: "Delivery-\(zoneName)") }

  /// Deletes sends older than 30 days: their links stop working.
  private func clearOld() {
    let db = container.privateCloudDatabase
    let oldest = Date().timeIntervalSince1970 - keepDays * 24 * 3600
    db.fetchAllRecordZones { zones, _ in
      let old = (zones ?? []).map(\.zoneID).filter { id in
        guard let at = Self.sentAt(id.zoneName) else { return false }
        return at < oldest
      }
      guard !old.isEmpty else { return }
      db.add(CKModifyRecordZonesOperation(recordZonesToSave: nil, recordZoneIDsToDelete: old))
      // Their Deliveries go too.
      self.container.publicCloudDatabase.add(
        CKModifyRecordsOperation(recordsToSave: nil, recordIDsToDelete: old.map { Self.deliveryID($0.zoneName) }))
    }
  }

  /// When a send was made, from its zone's name ("Sent-<seconds>-<id>").
  private static func sentAt(_ zoneName: String) -> Double? {
    let parts = zoneName.split(separator: "-")
    guard parts.count > 2, parts[0] == "Sent" else { return nil }
    return Double(parts[1])
  }

  // MARK: Receiving

  /// Publishes this library's Signet (`code`), then brings in every send
  /// waiting for this iCloud account from someone in Oathkin. Answers how
  /// many books came.
  /// What a look for sends found: how many books came, and what went wrong, in words.
  typealias Inbox = (count: Int, problems: [String])

  func inbox(code: String, oathkin: [String], done: @escaping (Result<Inbox, Error>) -> Void) {
    gate.lock()
    let already = checking
    checking = true
    gate.unlock()
    guard !already else { done(.success((0, []))); return }
    let finish: (Result<Inbox, Error>) -> Void = { result in
      self.gate.lock()
      self.checking = false
      self.gate.unlock()
      done(result)
    }
    publish(code: code) { mine in
      switch mine {
      case .failure(let error): finish(.failure(error))
      case .success(let me):
        #if os(iOS)
        self.subscribe(me)
        #endif
        let query = CKQuery(recordType: self.deliveryType, predicate: NSPredicate(format: "%K == %@", "to", me))
        self.records(query: query, cursor: nil, found: []) { result in
          switch result {
          case .failure(let error): finish(.failure(error))
          case .success(let records):
            let taken = Set(UserDefaults.standard.stringArray(forKey: self.takenKey) ?? [])
            let oldest = Date().timeIntervalSince1970 - self.keepDays * 24 * 3600
            let waiting: [Waiting] = records.compactMap { record -> Waiting? in
              guard !taken.contains(record.recordID.recordName),
                    let from = record["from"] as? String, oathkin.contains(from),
                    let link = (record["link"] as? String).flatMap(URL.init(string:)),
                    let creator = record.creatorUserRecordID?.recordName else { return nil }
              let zoneName = String(record.recordID.recordName.dropFirst("Delivery-".count))
              if let at = Self.sentAt(zoneName), at < oldest { return nil }
              return Waiting(name: record.recordID.recordName, from: from, creator: creator, link: link)
            }
            var start: Inbox = (0, [])
            if let trouble = self.takeSubscribeTrouble() { start.problems.append(trouble) }
            self.bringIn(waiting, found: start, done: finish)
          }
        }
      }
    }
  }

  #if os(iOS)
  /// The prefix of the subscription that wakes TBV when a send arrives (Push.swift).
  static let deliveriesSubscription = "Deliveries-"
  private var subscribed = false
  private var subscribeTrouble: String?

  /// Asks iCloud for a silent notice the moment a Delivery addressed to
  /// this account is made, so a send comes in at once, even while TBV is
  /// in the background (embre, 27 December). Saved once each time TBV
  /// opens; saving it again only replaces it.
  private func subscribe(_ me: String) {
    gate.lock()
    let already = subscribed
    subscribed = true
    gate.unlock()
    guard !already else { return }
    let subscription = CKQuerySubscription(
      recordType: deliveryType, predicate: NSPredicate(format: "%K == %@", "to", me),
      subscriptionID: Self.deliveriesSubscription + me, options: [.firesOnRecordCreation])
    let info = CKSubscription.NotificationInfo()
    // Silent: nothing is shown, iOS only wakes TBV.
    info.shouldSendContentAvailable = true
    subscription.notificationInfo = info
    let save = CKModifySubscriptionsOperation(subscriptionsToSave: [subscription], subscriptionIDsToDelete: nil)
    save.qualityOfService = .utility
    save.modifySubscriptionsResultBlock = { result in
      guard case .failure(let error) = result else { return }
      self.gate.lock()
      self.subscribed = false
      self.subscribeTrouble = "iCloud didn't set up the notice for new sends, so they come in when TBV syncs: " + Self.exactly(error)
      self.gate.unlock()
    }
    container.publicCloudDatabase.add(save)
  }

  /// Why the notice for new sends couldn't be set up, once, for the Sync activity page.
  private func takeSubscribeTrouble() -> String? {
    gate.lock()
    defer { gate.unlock() }
    let trouble = subscribeTrouble
    subscribeTrouble = nil
    return trouble
  }
  #else
  private func takeSubscribeTrouble() -> String? { nil }
  #endif

  /// A send waiting for this account.
  private struct Waiting {
    let name: String
    /// The Signet it says it's from.
    let from: String
    /// The iCloud account that made the Delivery, as CloudKit records it.
    let creator: String
    let link: URL
  }

  /// Every record the query finds in the public database, page after page.
  private func records(query: CKQuery?, cursor: CKQueryOperation.Cursor?, found: [CKRecord],
                          done: @escaping (Result<[CKRecord], Error>) -> Void) {
    let db = container.publicCloudDatabase
    let handle: (Result<(matchResults: [(CKRecord.ID, Result<CKRecord, Error>)], queryCursor: CKQueryOperation.Cursor?), Error>) -> Void = { result in
      switch result {
      case .failure(let error): done(.failure(error))
      case .success(let page):
        let more = found + page.matchResults.compactMap { _, result in try? result.get() }
        if let next = page.queryCursor {
          self.records(query: nil, cursor: next, found: more, done: done)
        } else {
          done(.success(more))
        }
      }
    }
    if let cursor = cursor {
      db.fetch(withCursor: cursor, desiredKeys: nil, resultsLimit: CKQueryOperation.maximumResults, completionHandler: handle)
    } else if let query = query {
      db.fetch(withQuery: query, inZoneWith: nil, desiredKeys: nil, resultsLimit: CKQueryOperation.maximumResults, completionHandler: handle)
    }
  }

  /// One send after another; each is marked taken once its books are in, or
  /// once it's gone for good. A send is brought in only when the account that
  /// made it, and the account that owns its books, are both the one that
  /// holds the Signet it says it's from; anything else is set aside.
  private func bringIn(_ waiting: [Waiting], found: Inbox, done: @escaping (Result<Inbox, Error>) -> Void) {
    guard let next = waiting.first else {
      done(.success(found))
      return
    }
    let rest = Array(waiting.dropFirst())
    owner(of: next.from) { owned in
      guard case .success(.some(let owner)) = owned else {
        // Unknown Signet, or iCloud couldn't say: tried again next time.
        var more = found
        if case .failure(let error) = owned { more.problems.append("A send from \(next.from): \(Self.words(error))") }
        else { more.problems.append("A send from \(next.from): that Signet isn't in iCloud.") }
        self.bringIn(rest, found: more, done: done)
        return
      }
      guard owner == next.creator else {
        self.markTaken(next.name)
        var more = found
        more.problems.append("A send said it was from \(next.from), but another iCloud account made it. It was set aside.")
        self.bringIn(rest, found: more, done: done)
        return
      }
      self.receive(link: next.link, from: owner) { result in
        var more = found
        switch result {
        case .success(let books):
          more.count += books
          self.markTaken(next.name)
        case .failure(let error):
          if let ck = error as? CKError, [.unknownItem, .zoneNotFound, .userDeletedZone].contains(ck.code) { self.markTaken(next.name) }
          if (error as NSError).code == Self.notTheirs { self.markTaken(next.name) }
          more.problems.append("A send from \(next.from): \(Self.words(error))")
        }
        self.bringIn(rest, found: more, done: done)
      }
    }
  }

  private func markTaken(_ name: String) {
    var taken = UserDefaults.standard.stringArray(forKey: takenKey) ?? []
    taken.append(name)
    UserDefaults.standard.set(Array(taken.suffix(500)), forKey: takenKey)
  }

  // MARK: Oaths

  /// Asks the holder of `to` to bind oaths (`answer` empty), or answers their
  /// asking ("accepted" or "declined"). One record per pair, from `from` to
  /// `to`, saved over the last; only its maker can change it.
  func swear(from: String, to: String, moniker: String, answer: String, done: @escaping (Result<Void, Error>) -> Void) {
    publish(code: from) { mine in
      guard case .success(let me) = mine else {
        if case .failure(let error) = mine { done(.failure(error)) }
        return
      }
      self.owner(of: to) { found in
        switch found {
        case .failure(let error): done(.failure(error))
        case .success(.none):
          done(.failure(Self.problem("They haven't opened TBV on an iPhone, iPad or Mac yet, so the oath can't reach them.")))
        case .success(.some(let owner)):
          if owner == me {
            done(.failure(Self.problem("That Signet is on your own iCloud.")))
            return
          }
          let record = CKRecord(recordType: self.oathType, recordID: CKRecord.ID(recordName: "Oath-\(from)-\(to)"))
          record["to"] = owner as CKRecordValue
          record["from"] = from as CKRecordValue
          record["moniker"] = moniker as CKRecordValue
          record["answer"] = answer as CKRecordValue
          let save = CKModifyRecordsOperation(recordsToSave: [record], recordIDsToDelete: nil)
          save.savePolicy = .allKeys
          save.qualityOfService = .userInitiated
          save.modifyRecordsResultBlock = { result in
            switch result {
            case .success: done(.success(()))
            case .failure(let error): done(.failure(error))
            }
          }
          self.container.publicCloudDatabase.add(save)
        }
      }
    }
  }

  /// Oaths addressed to this account not seen before, each only when the
  /// account that made it holds the Signet it names.
  func oaths(code: String, done: @escaping (Result<[[String: String]], Error>) -> Void) {
    publish(code: code) { mine in
      switch mine {
      case .failure(let error): done(.failure(error))
      case .success(let me):
        let query = CKQuery(recordType: self.oathType, predicate: NSPredicate(format: "%K == %@", "to", me))
        self.records(query: query, cursor: nil, found: []) { result in
          switch result {
          case .failure(let error): done(.failure(error))
          case .success(let records):
            let seen = Set(UserDefaults.standard.stringArray(forKey: self.oathsSeenKey) ?? [])
            self.checkOaths(records.filter { !seen.contains(Self.seenKey($0)) }, found: [], done: done)
          }
        }
      }
    }
  }

  private static func seenKey(_ record: CKRecord) -> String {
    "\(record.recordID.recordName)@\(Int(record.modificationDate?.timeIntervalSince1970 ?? 0))"
  }

  private func checkOaths(_ left: [CKRecord], found: [[String: String]], done: @escaping (Result<[[String: String]], Error>) -> Void) {
    guard let next = left.first else {
      done(.success(found))
      return
    }
    let rest = Array(left.dropFirst())
    guard let from = next["from"] as? String, let creator = next.creatorUserRecordID?.recordName else {
      checkOaths(rest, found: found, done: done)
      return
    }
    owner(of: from) { owned in
      var more = found
      if case .success(.some(let owner)) = owned, owner == creator {
        more.append([
          "key": Self.seenKey(next),
          "from": from,
          "moniker": next["moniker"] as? String ?? "",
          "answer": next["answer"] as? String ?? "",
        ])
      } else if case .success = owned {
        // Not made by the Signet's holder: never brought up.
        self.seen(Self.seenKey(next))
      }
      self.checkOaths(rest, found: more, done: done)
    }
  }

  /// An oath taken care of, so it isn't brought up again.
  func seen(_ key: String) {
    var all = UserDefaults.standard.stringArray(forKey: oathsSeenKey) ?? []
    all.append(key)
    UserDefaults.standard.set(Array(all.suffix(500)), forKey: oathsSeenKey)
  }

  /// Marks a send whose books aren't owned by the one it says it's from.
  private static let notTheirs = 3

  /// A send's link: answers how many books came. `from` is the iCloud
  /// account the books must belong to.
  private func receive(link: URL, from: String, done: @escaping (Result<Int, Error>) -> Void) {
    let fetch = CKFetchShareMetadataOperation(shareURLs: [link])
    fetch.qualityOfService = .userInitiated
    var found: CKShare.Metadata?
    var trouble: Error?
    fetch.perShareMetadataResultBlock = { _, result in
      switch result {
      case .success(let metadata): found = metadata
      case .failure(let error): trouble = error
      }
    }
    fetch.fetchShareMetadataResultBlock = { result in
      if case .failure(let error) = result {
        done(.failure(trouble ?? error))
        return
      }
      guard let metadata = found else {
        done(.failure(trouble ?? Self.problem("Those books couldn't be found.")))
        return
      }
      guard metadata.ownerIdentity.userRecordID?.recordName == from else {
        done(.failure(NSError(domain: "TBV", code: Self.notTheirs, userInfo: [NSLocalizedDescriptionKey: "Those books aren't from your Oathkin."])))
        return
      }
      self.accept(metadata, done: done)
    }
    container.add(fetch)
  }

  private func accept(_ metadata: CKShare.Metadata, done: @escaping (Result<Int, Error>) -> Void) {
    if metadata.participantRole == .owner {
      done(.failure(Self.problem("Those are books you sent.")))
      return
    }
    let zone = metadata.share.recordID.zoneID
    // Past 30 days the link has ended, even if the sender's device hasn't
    // cleared it away yet.
    if let at = Self.sentAt(zone.zoneName), at < Date().timeIntervalSince1970 - keepDays * 24 * 3600 {
      done(.failure(Self.problem("Those books aren't there any more. Sends last 30 days; ask them to send the book again.")))
      return
    }
    // Opened before: the books are just brought down again.
    if metadata.participantStatus == .accepted {
      bringDown(zone, done: done)
      return
    }
    let accept = CKAcceptSharesOperation(shareMetadatas: [metadata])
    accept.qualityOfService = .userInitiated
    accept.acceptSharesResultBlock = { result in
      if case .failure(let error) = result {
        done(.failure(error))
        return
      }
      self.bringDown(zone, done: done)
    }
    container.add(accept)
  }

  /// Copies each book into a new batch of the shared inbox, hidden until all
  /// are there, then tells TBV to look.
  private func bringDown(_ zone: CKRecordZone.ID, done: @escaping (Result<Int, Error>) -> Void) {
    #if os(iOS)
    let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.com.krowsingre.theboundvigil")
    #else
    let root = Self.inboxRoot
    #endif
    guard let root = root else {
      done(.failure(Self.problem("TBV's shared storage is unavailable.")))
      return
    }
    let inbox = root.appendingPathComponent("IncomingShares", isDirectory: true)
    let batchID = UUID().uuidString
    let batch = inbox.appendingPathComponent("." + batchID, isDirectory: true)
    let published = inbox.appendingPathComponent(batchID, isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: batch, withIntermediateDirectories: true)
    } catch {
      done(.failure(error))
      return
    }
    var count = 0
    // Sent as a collection: its name, for shared.rs to make the collection.
    var collection: String?
    // A book that couldn't be copied (a full phone, say) fails the whole
    // receive, so nothing arrives half done; the link can be opened again.
    var staging: Error?
    let changes = CKFetchRecordZoneChangesOperation(recordZoneIDs: [zone], configurationsByRecordZoneID: nil)
    changes.qualityOfService = .userInitiated
    changes.recordWasChangedBlock = { _, result in
      guard case .success(let record) = result, record.recordType == self.recordType,
            let asset = record["file"] as? CKAsset, let from = asset.fileURL else { return }
      if let named = (record["collection"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !named.isEmpty {
        collection = named
      }
      // The books' details: kept beside them, hidden, for shared.rs (DETAILS_FILE).
      if (record["fileName"] as? String) == Self.detailsName {
        do {
          let kept = batch.appendingPathComponent(".details.json")
          try? FileManager.default.removeItem(at: kept)
          try FileManager.default.copyItem(at: from, to: kept)
        } catch {
          // The books still come, with only what their files say.
        }
        return
      }
      let name = (record["fileName"] as? String).map(Self.safeName) ?? "Book \(count + 1)"
      // The asset's file goes when this block ends, so it's copied now.
      let folder = batch.appendingPathComponent(String(count), isDirectory: true)
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: from, to: folder.appendingPathComponent(name))
        count += 1
      } catch {
        if staging == nil { staging = error }
      }
    }
    changes.fetchRecordZoneChangesResultBlock = { result in
      if case .failure(let error) = result {
        try? FileManager.default.removeItem(at: batch)
        done(.failure(error))
        return
      }
      if let error = staging {
        try? FileManager.default.removeItem(at: batch)
        done(.failure(Self.problem("Not every book could be saved on this device (\(error.localizedDescription)). Free up some space; TBV tries again next time it opens.")))
        return
      }
      guard count > 0 else {
        try? FileManager.default.removeItem(at: batch)
        done(.failure(Self.problem("There were no books in that send. The sender may have taken them back.")))
        return
      }
      do {
        // Hidden, so it's never taken for a book (shared.rs COLLECTION_FILE).
        if let collection {
          try collection.write(to: batch.appendingPathComponent(".collection"), atomically: true, encoding: .utf8)
        }
        try FileManager.default.moveItem(at: batch, to: published)
      } catch {
        done(.failure(error))
        return
      }
      DispatchQueue.main.async { NotificationCenter.default.post(name: Self.arrived, object: nil) }
      done(.success(count))
    }
    container.sharedCloudDatabase.add(changes)
  }

  /// The `fileName` of the SentBook that holds a send's details, not a book
  /// (browser.rs SENT_DETAILS).
  static let detailsName = "tbv-sent-details.json"

  private static func safeName(_ name: String) -> String {
    let cleaned = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
    return cleaned.isEmpty || cleaned.hasPrefix(".") ? "Book" : cleaned
  }

  static func problem(_ text: String) -> Error {
    NSError(domain: "TBV", code: 2, userInfo: [NSLocalizedDescriptionKey: text])
  }

  /// What went wrong, in words.
  /// iCloud's own words for what went wrong, with its error number, for the
  /// Sync activity page (embre, 2 December): never a guess at what it means.
  static func exactly(_ error: Error) -> String {
    guard let ck = error as? CKError else { return error.localizedDescription }
    if ck.code == .partialFailure, let first = ck.partialErrorsByItemID?.values.first { return exactly(first) }
    var text = "\(ck.localizedDescription) (CloudKit error \(ck.code.rawValue))"
    if let server = ck.userInfo[NSLocalizedFailureReasonErrorKey] as? String, !server.isEmpty, server != ck.localizedDescription { text += ": \(server)" }
    return text
  }

  static func words(_ error: Error) -> String {
    guard let ck = error as? CKError else { return error.localizedDescription }
    switch ck.code {
    case .notAuthenticated:
      #if os(iOS)
      return "Sign in to iCloud in the Settings app first. TBV uses it to pass books between Oathkin."
      #else
      return "Sign in to iCloud in System Settings first. TBV uses it to pass books between Oathkin."
      #endif
    case .quotaExceeded:
      return "Your iCloud storage is full, so the books couldn't be sent."
    case .networkUnavailable, .networkFailure, .serviceUnavailable, .requestRateLimited, .zoneBusy:
      return "iCloud couldn't be reached. Check the connection and try again."
    case .unknownItem, .zoneNotFound, .userDeletedZone:
      return "Those books aren't there any more. Sends last 30 days; ask them to send the book again."
    case .limitExceeded:
      return "That's too much to send at once. Try fewer books."
    case .partialFailure:
      if let first = ck.partialErrorsByItemID?.values.first { return words(first) }
      return ck.localizedDescription
    default:
      return ck.localizedDescription
    }
  }
}

class FriendShareArgs: Decodable {
  /// Oaths: what to call the one asking, their answer, and an oath's key.
  let moniker: String?
  let answer: String?
  let key: String?
  let action: String
  let paths: [String]?
  let titles: [String]?
  /// Send: the collection's name, when the books go as a collection.
  let collection: String?
  /// Send: the file of the books' details (series, edits, covers).
  let details: String?
  /// Send: their Signet. Inbox: unused.
  let to: String?
  /// This library's own Signet.
  let from: String?
  /// Inbox: the Signets saved in Oathkin.
  let oathkin: [String]?
  /// Mac: the folder sends are brought down into.
  let inbox: String?
}
