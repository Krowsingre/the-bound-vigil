import Foundation

// Send to Oathkin on the Mac: the same CloudKit work as on the iPhone
// (FriendShare.swift, shared with the iOS plugin), called from Rust in
// src-tauri/src/browser.rs off the main thread. Takes the same JSON the
// iPhone's friendShare takes, plus `inbox`; answers {"ok": …} or
// {"error": "…"}, which the caller frees with free().

private func reply(_ value: [String: Any]) -> UnsafeMutablePointer<CChar>? {
  let data = (try? JSONSerialization.data(withJSONObject: value)) ?? Data("{}".utf8)
  return strdup(String(decoding: data, as: UTF8.self))
}

@_cdecl("tbv_mac_friend_share")
public func friendShare(_ jsonPointer: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
  guard let args = try? JSONDecoder().decode(FriendShareArgs.self, from: Data(String(cString: jsonPointer).utf8)) else {
    return reply(["error": "Unknown action."])
  }
  if let inbox = args.inbox { TbvFriendShare.inboxRoot = URL(fileURLWithPath: inbox, isDirectory: true) }
  guard let from = args.from else { return reply(["error": "Your Signet is missing."]) }
  let share = TbvFriendShare.shared
  share.start()
  let finished = DispatchSemaphore(value: 0)
  var answer: [String: Any] = ["ok": [String: Any]()]
  let settle: (Result<[String: Any], Error>) -> Void = { result in
    switch result {
    case .success(let value): answer = ["ok": value]
    case .failure(let error): answer = ["error": TbvFriendShare.words(error)]
    }
    finished.signal()
  }
  switch args.action {
  case "send":
    guard let to = args.to else { return reply(["error": "Choose who to send to."]) }
    share.send(paths: args.paths ?? [], titles: args.titles ?? [], collection: args.collection, details: args.details, to: to, from: from) { settle($0.map { [:] }) }
  case "inbox":
    share.inbox(code: from, oathkin: args.oathkin ?? []) { settle($0.map { ["count": $0.count, "problems": $0.problems] }) }
  case "swear":
    guard let to = args.to else { return reply(["error": "Choose who to bind."]) }
    share.swear(from: from, to: to, moniker: args.moniker ?? "", answer: args.answer ?? "") { settle($0.map { [:] }) }
  case "oaths":
    share.oaths(code: from) { settle($0.map { ["oaths": $0] }) }
  case "seen":
    if let key = args.key { share.seen(key) }
    return reply(answer)
  default:
    return reply(["error": "Unknown action."])
  }
  // CloudKit always answers, but a stuck network shouldn't hold TBV forever.
  if finished.wait(timeout: .now() + 600) == .timedOut {
    return reply(["error": "iCloud couldn't be reached. Check the connection and try again."])
  }
  return reply(answer)
}
