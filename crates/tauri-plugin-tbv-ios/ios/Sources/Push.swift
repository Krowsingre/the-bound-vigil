import CloudKit
import UIKit

/// TBV's own Rust: looks for books from Oathkin, telling `done` whether any came.
@_silgen_name("tbv_check_deliveries")
func tbvCheckDeliveries(_ done: @convention(c) (Bool) -> Void)

/// TBV's own Rust: this phone's push address, and whether it's for Apple's test service.
@_silgen_name("tbv_push_token")
func tbvPushToken(_ token: UnsafePointer<CChar>, _ sandbox: Bool)

/// Silent pushes from TBV's push server, sent when another device of the
/// library has sent changes: iOS wakes TBV, which syncs once (the same
/// sync as the background refresh in BackgroundWork.swift). Nothing is
/// shown and nothing needs the person's permission.
///
/// iOS hands push addresses and pushes only to the app's delegate, which
/// Tauri owns, so the two answers are added to the delegate's class here.
final class TbvPush: NSObject {
  static let shared = TbvPush()
  private var started = false

  func start() {
    NotificationCenter.default.addObserver(
      self, selector: #selector(launched), name: UIApplication.didFinishLaunchingNotification, object: nil)
    // Already open (started late): carry on now.
    DispatchQueue.main.async { self.launched() }
  }

  @objc private func launched() {
    guard !started, let delegate = UIApplication.shared.delegate else { return }
    started = true
    let target: AnyClass = type(of: delegate)

    let gotAddress: @convention(block) (AnyObject, UIApplication, Data) -> Void = { _, _, token in
      let hex = token.map { String(format: "%02x", $0) }.joined()
      #if DEBUG
        let sandbox = true
      #else
        let sandbox = false
      #endif
      hex.withCString { tbvPushToken($0, sandbox) }
    }
    Self.answer(
      target, "application:didRegisterForRemoteNotificationsWithDeviceToken:",
      imp_implementationWithBlock(unsafeBitCast(gotAddress, to: AnyObject.self)), "v@:@@")

    let woken: @convention(block) (AnyObject, UIApplication, NSDictionary, @escaping @convention(block) (UIBackgroundFetchResult) -> Void) -> Void = { _, _, info, done in
      // iCloud's silent notice of a send from Oathkin (FriendShare.swift):
      // only that is looked at, not a whole sync.
      if #available(iOS 15.0, *),
         let notice = CKNotification(fromRemoteNotificationDictionary: info as? [AnyHashable: Any] ?? [:]),
         notice.subscriptionID?.hasPrefix(TbvFriendShare.deliveriesSubscription) == true {
        TbvPush.shared.deliveries(then: done)
        return
      }
      TbvPush.shared.sync(then: done)
    }
    Self.answer(
      target, "application:didReceiveRemoteNotification:fetchCompletionHandler:",
      imp_implementationWithBlock(unsafeBitCast(woken, to: AnyObject.self)), "v@:@@@?")

    UIApplication.shared.registerForRemoteNotifications()
  }

  /// iOS's "done" for each push that arrived while this sync runs.
  private var waiting: [(UIBackgroundFetchResult) -> Void] = []

  /// One sync for any number of pushes; each is told when it's over.
  private func sync(then done: @escaping (UIBackgroundFetchResult) -> Void) {
    waiting.append(done)
    guard waiting.count == 1 else { return }
    tbvBackgroundSync { finished in
      DispatchQueue.main.async { TbvPush.shared.synced(finished) }
    }
  }

  /// iOS's "done" for each notice of a send while a look for them runs.
  private var looking: [(UIBackgroundFetchResult) -> Void] = []

  /// One look for books from Oathkin for any number of notices.
  private func deliveries(then done: @escaping (UIBackgroundFetchResult) -> Void) {
    looking.append(done)
    guard looking.count == 1 else { return }
    tbvCheckDeliveries { came in
      DispatchQueue.main.async {
        let all = TbvPush.shared.looking
        TbvPush.shared.looking = []
        for done in all { done(came ? .newData : .noData) }
      }
    }
  }

  private func synced(_ finished: Bool) {
    let all = waiting
    waiting = []
    for done in all { done(finished ? .newData : .failed) }
  }

  /// Gives the delegate's class an answer to `selector`. Tauri's delegate
  /// has none of its own for these; were one ever there, TBV's replaces it.
  private static func answer(_ target: AnyClass, _ selector: String, _ imp: IMP, _ types: String) {
    let name = NSSelectorFromString(selector)
    if !class_addMethod(target, name, imp, types), let method = class_getInstanceMethod(target, name) {
      method_setImplementation(method, imp)
    }
  }
}
