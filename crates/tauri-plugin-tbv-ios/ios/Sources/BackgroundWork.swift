import BackgroundTasks
import UIKit

/// TBV's own Rust: one sync, then `done` is told whether it finished in time.
@_silgen_name("tbv_background_sync")
func tbvBackgroundSync(_ done: @convention(c) (Bool) -> Void)

/// TBV's own Rust: a longer sync, for a background processing task.
@_silgen_name("tbv_background_sync_long")
func tbvBackgroundSyncLong(_ done: @convention(c) (Bool) -> Void)

/// TBV's own Rust: waits for a sync under way to finish, then `done` is told
/// whether nothing is left running.
@_silgen_name("tbv_finish_sync")
func tbvFinishSync(_ done: @convention(c) (Bool) -> Void)

/// TBV's own Rust: seconds before iOS should wake TBV to sync, by the chosen
/// schedule; 0 for "Only when I ask".
@_silgen_name("tbv_background_sync_after")
func tbvBackgroundSyncAfter() -> Int64

/// Two kinds of background work.
///
/// Syncing while TBV is closed: each time TBV leaves the screen it books a
/// background refresh, and iOS wakes TBV now and then to sync (how often is
/// iOS's choice, learnt from when TBV gets used), so the library is already
/// caught up when TBV opens.
///
/// Lining up read-along carrying on while TBV is away. When TBV goes into
/// the background with lining up under way, it asks iOS for a little time to
/// finish the piece it's on, and books a background task, which iOS runs
/// later (overnight while charging, say) to carry on. The work itself runs
/// in TBV's core; this only keeps TBV awake for it, until the core says
/// there's nothing left (see `backgroundWork` in TbvPlugin).
final class TbvBackgroundWork: NSObject {
  static let shared = TbvBackgroundWork()
  /// Listed under BGTaskSchedulerPermittedIdentifiers in Info.ios.plist.
  static let lineUpTask = "com.krowsingre.theboundvigil.lineup"
  static let syncTask = "com.krowsingre.theboundvigil.sync"
  /// A longer sync, booked when one was cut short as TBV left the screen.
  static let longSyncTask = "com.krowsingre.theboundvigil.longsync"
  /// The soonest iOS may wake TBV to sync after it leaves the screen.
  static let syncAfter: TimeInterval = 15 * 60

  private var syncRegistered = false
  private var longSyncRegistered = false
  /// The time asked of iOS to finish a sync under way as TBV leaves the screen.
  fileprivate var finishing: UIBackgroundTaskIdentifier = .invalid
  /// The longer sync under way, if any.
  fileprivate var longSync: BGProcessingTask?
  /// The background refresh under way, if any.
  fileprivate var refresh: BGAppRefreshTask?

  private var registered = false
  private var busy = false
  private var needsPower = true
  private var task: BGTask?
  private var shortTask: UIBackgroundTaskIdentifier = .invalid

  /// Must be called before TBV finishes opening (iOS's rule for background tasks).
  func register() {
    guard !registered else { return }
    registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.lineUpTask, using: DispatchQueue.main) { task in
      self.run(task)
    }
    syncRegistered = BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.syncTask, using: DispatchQueue.main) { task in
      if let task = task as? BGAppRefreshTask { self.sync(task) } else { task.setTaskCompleted(success: false) }
    }
    longSyncRegistered = BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.longSyncTask, using: DispatchQueue.main) { task in
      if let task = task as? BGProcessingTask { self.syncLonger(task) } else { task.setTaskCompleted(success: false) }
    }
    NotificationCenter.default.addObserver(
      self, selector: #selector(wentAway), name: UIApplication.didEnterBackgroundNotification, object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(cameBack), name: UIApplication.willEnterForegroundNotification, object: nil)
  }

  /// Whether there's lining up to carry on with, and whether it should wait for a charger.
  func set(busy: Bool, needsPower: Bool) {
    DispatchQueue.main.async {
      self.busy = busy
      self.needsPower = needsPower
      if !busy { self.finish() }
    }
  }

  @objc private func wentAway() {
    scheduleSync()
    finishSync()
    guard busy else { return }
    // A little time to finish the piece under way, so it's kept.
    shortTask = UIApplication.shared.beginBackgroundTask(withName: "Lining up read-along") { [weak self] in
      self?.endShortTask()
    }
    schedule()
  }

  @objc private func cameBack() {
    endShortTask()
    // On screen again, TBV carries on by itself.
    task?.setTaskCompleted(success: true)
    task = nil
  }

  /// A sync under way as TBV leaves the screen: iOS is asked for time to
  /// finish it. Cut short, a longer sync is booked for later.
  private func finishSync() {
    guard finishing == .invalid else { return }
    finishing = UIApplication.shared.beginBackgroundTask(withName: "Finishing sync") {
      TbvBackgroundWork.shared.endFinishing(finished: false)
    }
    // One wait in TBV's core at a time: a wait still going from an earlier
    // leaving (its time already over) answers for this one too, since both
    // wait for the same sync to end.
    guard !waitingForSync else { return }
    waitingForSync = true
    tbvFinishSync { finished in
      DispatchQueue.main.async {
        TbvBackgroundWork.shared.waitingForSync = false
        TbvBackgroundWork.shared.endFinishing(finished: finished)
      }
    }
  }

  /// Whether TBV's core is still waiting for a sync to end.
  fileprivate var waitingForSync = false

  fileprivate func endFinishing(finished: Bool) {
    guard finishing != .invalid else { return }
    if finished { syncFinished() } else { scheduleLongSync() }
    UIApplication.shared.endBackgroundTask(finishing)
    finishing = .invalid
  }

  /// How many longer syncs in a row have run out of time. After a few, no
  /// more are booked until a sync finishes (battery, 6 December).
  static let longSyncTriesKey = "tbv.longSyncTries"
  static let longSyncMostTries = 3

  private func scheduleLongSync() {
    guard longSyncRegistered, tbvBackgroundSyncAfter() > 0 else { return }
    let tries = UserDefaults.standard.integer(forKey: Self.longSyncTriesKey)
    guard tries < Self.longSyncMostTries else { return }
    let request = BGProcessingTaskRequest(identifier: Self.longSyncTask)
    request.requiresNetworkConnectivity = true
    // The first goes whenever iOS likes; one that ran out of time waits for a charger.
    request.requiresExternalPower = tries > 0
    try? BGTaskScheduler.shared.submit(request)
  }

  /// A sync finished: longer syncs may be booked afresh.
  fileprivate func syncFinished() {
    UserDefaults.standard.removeObject(forKey: Self.longSyncTriesKey)
  }

  /// A longer sync ran out of time.
  fileprivate func longSyncRanOut() {
    let tries = UserDefaults.standard.integer(forKey: Self.longSyncTriesKey)
    UserDefaults.standard.set(tries + 1, forKey: Self.longSyncTriesKey)
  }

  private func syncLonger(_ task: BGProcessingTask) {
    longSync = task
    task.expirationHandler = {
      // Out of time: what was exchanged is kept; another longer sync is
      // booked, up to a few in a row, waiting for a charger.
      guard TbvBackgroundWork.shared.longSync === task else { return }
      TbvBackgroundWork.shared.longSyncRanOut()
      TbvBackgroundWork.shared.scheduleLongSync()
      TbvBackgroundWork.shared.endLongSync(success: false)
    }
    // A C callback can't hold `task`; the one still running is the one in longSync.
    tbvBackgroundSyncLong { finished in
      DispatchQueue.main.async {
        guard TbvBackgroundWork.shared.longSync != nil else { return }
        if finished {
          TbvBackgroundWork.shared.syncFinished()
        } else {
          TbvBackgroundWork.shared.longSyncRanOut()
          TbvBackgroundWork.shared.scheduleLongSync()
        }
        TbvBackgroundWork.shared.endLongSync(success: finished)
      }
    }
  }

  fileprivate func endLongSync(success: Bool) {
    longSync?.setTaskCompleted(success: success)
    longSync = nil
  }

  /// Books the next background refresh by the schedule chosen in Attune ›
  /// Sync, or takes away one already booked when sync is "Only when I ask".
  private func scheduleSync() {
    guard syncRegistered else { return }
    let after = TimeInterval(tbvBackgroundSyncAfter())
    guard after > 0 else {
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.syncTask)
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.longSyncTask)
      return
    }
    let request = BGAppRefreshTaskRequest(identifier: Self.syncTask)
    request.earliestBeginDate = Date(timeIntervalSinceNow: max(Self.syncAfter, after))
    try? BGTaskScheduler.shared.submit(request)
  }

  private func sync(_ task: BGAppRefreshTask) {
    // The next one is booked first, so syncing carries on even if this one runs out of time.
    scheduleSync()
    refresh = task
    task.expirationHandler = {
      // Out of time: what was exchanged is kept, and the rest waits for next time.
      TbvBackgroundWork.shared.endRefresh(success: false)
    }
    tbvBackgroundSync { finished in
      DispatchQueue.main.async {
        if finished { TbvBackgroundWork.shared.syncFinished() }
        TbvBackgroundWork.shared.endRefresh(success: finished)
      }
    }
  }

  fileprivate func endRefresh(success: Bool) {
    refresh?.setTaskCompleted(success: success)
    refresh = nil
  }

  private func schedule() {
    guard registered else { return }
    let request = BGProcessingTaskRequest(identifier: Self.lineUpTask)
    request.requiresExternalPower = needsPower
    request.requiresNetworkConnectivity = false
    try? BGTaskScheduler.shared.submit(request)
  }

  private func run(_ task: BGTask) {
    self.task = task
    task.expirationHandler = { [weak self] in
      // Out of time: the pieces done are kept, and the rest waits for another go.
      self?.schedule()
      self?.task?.setTaskCompleted(success: false)
      self?.task = nil
    }
    // Opened just for this, TBV's core takes a moment to start and say it's busy.
    DispatchQueue.main.asyncAfter(deadline: .now() + 90) { [weak self] in
      guard let self = self, self.task === task, !self.busy else { return }
      self.finish()
    }
  }

  private func finish() {
    endShortTask()
    task?.setTaskCompleted(success: true)
    task = nil
  }

  private func endShortTask() {
    guard shortTask != .invalid else { return }
    UIApplication.shared.endBackgroundTask(shortTask)
    shortTask = .invalid
  }
}

@_cdecl("tbv_register_background_tasks")
public func registerBackgroundTasks() {
  TbvBackgroundWork.shared.register()
  TbvPush.shared.start()
  if #available(iOS 15.0, *) { TbvFriendShare.shared.start() }
}

/// Runs on the main thread (UIKit's readings), waiting for it.
private func onMain<T>(_ read: () -> T) -> T {
  if Thread.isMainThread { return read() }
  return DispatchQueue.main.sync(execute: read)
}

/// Battery left, 0 to 100, or -1 when iOS doesn't say (heat note, 24 December).
@_cdecl("tbv_battery_percent")
public func batteryPercent() -> Int32 {
  onMain { () -> Int32 in
    UIDevice.current.isBatteryMonitoringEnabled = true
    let level = UIDevice.current.batteryLevel
    return level < 0 ? -1 : Int32((level * 100).rounded())
  }
}

/// 0 unknown, 1 on battery, 2 charging, 3 full and plugged in.
@_cdecl("tbv_battery_state")
public func batteryState() -> Int32 {
  onMain { () -> Int32 in
    UIDevice.current.isBatteryMonitoringEnabled = true
    switch UIDevice.current.batteryState {
    case .unplugged: return 1
    case .charging: return 2
    case .full: return 3
    default: return 0
    }
  }
}

/// 1 when Low Power Mode is on.
@_cdecl("tbv_low_power")
public func lowPower() -> Int32 {
  ProcessInfo.processInfo.isLowPowerModeEnabled ? 1 : 0
}

/// Screen brightness, 0 to 100.
@_cdecl("tbv_brightness")
public func brightness() -> Int32 {
  onMain { () -> Int32 in Int32((UIScreen.main.brightness * 100).rounded()) }
}

/// How warm the phone is: 0 normal, 1 fair, 2 serious, 3 critical.
@_cdecl("tbv_thermal_state")
public func thermalState() -> Int32 {
  switch ProcessInfo.processInfo.thermalState {
  case .nominal: return 0
  case .fair: return 1
  case .serious: return 2
  case .critical: return 3
  @unknown default: return 0
  }
}
