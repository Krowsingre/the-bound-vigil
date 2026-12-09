// Native narration owns the sentence queue: WebKit may stop executing
// JavaScript under screen lock, but speech completion stays native.
import AVFoundation
import Foundation
import MediaPlayer
import Tauri
import UIKit

struct ReadAloudRequest: Decodable {
  struct Sentence: Decodable {
    let text: String
    let cfi: String
    let section: Int
    let lang: String?
  }

  let action: String
  let session: String?
  let bookKey: String?
  let queue: [Sentence]?
  let voice: String?
  let rate: Float?
  let offset: Int?
  let until: Double?
  let stopAtChapter: Bool?
}

final class NativeReadAloud: NSObject, AVSpeechSynthesizerDelegate {
  private let speech = AVSpeechSynthesizer()
  private let audio = AVAudioSession.sharedInstance()
  private var queue: [ReadAloudRequest.Sentence] = []
  private var pending: [ObjectIdentifier: Int] = [:]
  private var nextToQueue = 0
  private var session = ""
  private var bookKey = ""
  private var selectedVoice: String?
  private var rate: Float = 1
  private var cursor = 0
  private var status = "stopped"
  private var spoken: String?
  private var error: String?
  private var timer: DispatchWorkItem?
  private var until: Double?
  private var endChapter: Int?
  private var ownsAudio = false
  private var speechHeld = false
  private let nowPlaying = MPNowPlayingInfoCenter.default()
  private var remoteTargets: [(MPRemoteCommand, Any, Bool)] = []
  private var remoteOwner: UUID?
  // MediaPlayer may call off-main. Admission is atomic, then rechecked on main.
  private let remoteLock = NSLock()
  private var publishedRemoteOwner: UUID?
  private enum RemoteCommand { case play, pause, toggle }
  private static let anchorKey = "tbv.narration.lastAnchor"
  private var recovery = UserDefaults.standard.dictionary(forKey: NativeReadAloud.anchorKey)

  override init() {
    super.init()
    speech.delegate = self
    speech.usesApplicationAudioSession = true
    NotificationCenter.default.addObserver(
      self, selector: #selector(interruption(_:)), name: AVAudioSession.interruptionNotification, object: audio)
    NotificationCenter.default.addObserver(
      self, selector: #selector(routeChanged(_:)), name: AVAudioSession.routeChangeNotification, object: audio)
  }

  private var snapshot: [String: Any] {
    let foreground = UIApplication.shared.applicationState == .active
    var state: [String: Any] = ["session": session, "status": status, "foreground": foreground]
    // Even if WKWebView has not changed document.visibilityState yet, do
    // not send a location that could trigger a background reader/sync write.
    if foreground, let spoken = spoken { state["cfi"] = spoken }
    if let error = error { state["error"] = error }
    return state
  }

  func resolve(_ request: ReadAloudRequest, _ invoke: Invoke) {
    if request.action == "voices" {
      let defaultVoice = AVSpeechSynthesisVoice(language: nil)?.identifier
      let voices = AVSpeechSynthesisVoice.speechVoices().map { voice -> [String: Any] in
        ["voiceURI": voice.identifier, "name": voice.name, "lang": voice.language, "localService": true,
         "default": voice.identifier == defaultVoice]
      }
      invoke.resolve(["voices": voices])
      return
    }
    if request.action == "recovery" {
      // A process exit can leave a last spoken location no WebView saw. Read
      // once, and only for this exact book file. Explicit Stop clears it.
      if UIApplication.shared.applicationState == .active, status == "stopped",
         let record = recovery,
         record["bookKey"] as? String == request.bookKey,
         let cfi = record["cfi"] as? String {
        recovery = nil
        UserDefaults.standard.removeObject(forKey: Self.anchorKey)
        invoke.resolve(["cfi": cfi])
      } else {
        invoke.resolve([String: String]())
      }
      return
    }
    if request.action == "yieldToAudiobook" {
      yieldAudio()
      invoke.resolve(snapshot)
      return
    }
    if request.action == "start" {
      guard let id = request.session, let key = request.bookKey, let items = request.queue, !items.isEmpty else {
        invoke.reject("No text was prepared for narration.")
        return
      }
      stop(clearAnchor: true)
      session = id
      bookKey = key
      queue = items
      cursor = 0
      spoken = nil
      error = nil
      configure(request)
      setTimer(request)
      startSpeaking()
    } else if request.session == session {
      switch request.action {
      case "pause": pause()
      case "resume": resume()
      case "stop": stop(clearAnchor: true)
      case "handoff": yieldAudio()
      case "seek":
        if status != "stopped", !queue.isEmpty {
          let playing = status == "playing"
          cancelUtterance()
          let offset = max(-1000, min(1000, request.offset ?? 0))
          cursor = max(0, min(queue.count - 1, cursor + offset))
          if playing { startSpeaking() }
          // An explicit seek while paused is a requested reading position,
          // not a word reported as spoken. Don't persist it as narration.
          else { spoken = queue[cursor].cfi }
        }
      case "configure":
        if status != "stopped" {
          configure(request)
          if status == "playing" {
            cancelUtterance()
            startSpeaking()
          }
        }
      case "timer": if status != "stopped" { setTimer(request) }
      default: break // "state" only retrieves the last native snapshot.
      }
    }
    invoke.resolve(snapshot)
  }

  private func configure(_ request: ReadAloudRequest) {
    selectedVoice = request.voice
    rate = max(0.5, min(2, request.rate ?? 1))
  }

  private func setTimer(_ request: ReadAloudRequest) {
    timer?.cancel()
    timer = nil
    until = request.until
    endChapter = request.stopAtChapter == true && queue.indices.contains(cursor)
      ? queue[cursor].section : nil
    guard let deadline = until else { return }
    let owner = session
    let work = DispatchWorkItem { [weak self] in
      guard let self = self, self.session == owner, self.until == deadline else { return }
      self.stop(clearAnchor: false)
    }
    timer = work
    DispatchQueue.main.asyncAfter(deadline: .now() + max(0, (deadline / 1000) - Date().timeIntervalSince1970), execute: work)
  }

  private func resume() {
    guard status == "paused" else { return }
    startSpeaking()
  }

  private func startSpeaking() {
    guard queue.indices.contains(cursor),
          endChapter == nil || queue[cursor].section == endChapter,
          until == nil || Date().timeIntervalSince1970 < (until ?? 0) / 1000 else {
      stop(clearAnchor: false)
      return
    }
    do {
      if !ownsAudio { try audio.setCategory(.playback, mode: .spokenAudio) }
      // A paused session may have been suspended before iOS notified us.
      if !ownsAudio || status == "paused" { try audio.setActive(true) }
      ownsAudio = true
    } catch {
      self.error = "The iPhone couldn't start the narration audio session."
      stop(clearAnchor: false)
      return
    }
    status = "playing"
    claimRemoteCommands()
    publishNowPlaying()
    if speechHeld {
      speechHeld = false
      // Continue the utterance if iOS did not discard its paused state.
      if speech.continueSpeaking() {
        feedSpeech()
        return
      }
      cancelUtterance()
    }
    nextToQueue = cursor
    feedSpeech()
  }

  private func feedSpeech() {
    // didFinish can arrive after a pause, with no lookahead at a chapter edge.
    guard status == "playing" else { return }
    while status == "playing" && pending.count < 2 && queue.indices.contains(nextToQueue) {
      let section = queue[nextToQueue].section
      if let endChapter = endChapter, section != endChapter { break }
      // Keep a sentence queued ahead for smooth speech. Don't prequeue
      // another chapter, so setting a chapter timer doesn't let it leak.
      if !pending.isEmpty && nextToQueue > 0 && queue[nextToQueue - 1].section != section { break }
      if let deadline = until, Date().timeIntervalSince1970 >= deadline / 1000 { break }
      let utterance = makeUtterance(queue[nextToQueue])
      pending[ObjectIdentifier(utterance)] = nextToQueue
      nextToQueue += 1
      speech.speak(utterance)
    }
    if pending.isEmpty { stop(clearAnchor: false) }
  }

  private func makeUtterance(_ sentence: ReadAloudRequest.Sentence) -> AVSpeechUtterance {
    let utterance = AVSpeechUtterance(string: sentence.text)
    utterance.voice = selectedVoice.flatMap { AVSpeechSynthesisVoice(identifier: $0) }
      ?? sentence.lang.flatMap { AVSpeechSynthesisVoice(language: $0) }
    let normal = AVSpeechUtteranceDefaultSpeechRate
    utterance.rate = rate <= 1
      ? max(AVSpeechUtteranceMinimumSpeechRate, normal * rate)
      : normal + (AVSpeechUtteranceMaximumSpeechRate - normal) * (rate - 1)
    return utterance
  }

  private func cancelUtterance() {
    speechHeld = false
    pending.removeAll()
    speech.stopSpeaking(at: .immediate)
  }

  private func stop(clearAnchor: Bool) {
    cancelUtterance()
    timer?.cancel()
    timer = nil
    until = nil
    endChapter = nil
    status = "stopped"
    queue = []
    releaseRemoteCommands()
    if clearAnchor {
      recovery = nil
      UserDefaults.standard.removeObject(forKey: Self.anchorKey)
    }
    if ownsAudio {
      ownsAudio = false
      try? audio.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  private func pause() {
    guard status == "playing" else { return }
    status = "paused"
    speechHeld = speech.pauseSpeaking(at: .immediate)
    if !speechHeld { cancelUtterance() }
    // A deliberate pause stays resumable on the Lock Screen without audio.
    if ownsNowPlaying { publishNowPlaying() }
  }

  private func yieldAudio() {
    guard status != "stopped" else { return }
    status = "paused"
    cancelUtterance()
    releaseRemoteCommands()
    // Leave the shared AVAudioSession alone as the other playback takes over.
    ownsAudio = false
  }

  private func claimRemoteCommands() {
    guard remoteOwner == nil else { return }
    let center = MPRemoteCommandCenter.shared()
    let owner = UUID()
    remoteOwner = owner
    let commands: [(MPRemoteCommand, RemoteCommand)] = [
      (center.playCommand, .play), (center.pauseCommand, .pause), (center.togglePlayPauseCommand, .toggle),
    ]
    remoteTargets = commands.map { (command, action) in
      let wasEnabled = command.isEnabled
      command.isEnabled = true
      let token = command.addTarget { [weak self] _ in
        guard let self = self else { return .noActionableNowPlayingItem }
        if Thread.isMainThread { return self.handleRemote(action, owner: owner) }
        guard self.currentPublishedRemoteOwner() == owner else { return .noActionableNowPlayingItem }
        // Never block MediaPlayer waiting for main: publishing/removing
        // a target can reenter it. Main revalidates accepted commands.
        DispatchQueue.main.async { [weak self] in _ = self?.handleRemote(action, owner: owner) }
        return .success
      }
      return (command, token, wasEnabled)
    }
  }

  private func currentPublishedRemoteOwner() -> UUID? {
    remoteLock.lock()
    defer { remoteLock.unlock() }
    return publishedRemoteOwner
  }

  private func setPublishedRemoteOwner(_ owner: UUID?) {
    remoteLock.lock()
    publishedRemoteOwner = owner
    remoteLock.unlock()
  }

  private func handleRemote(_ command: RemoteCommand, owner: UUID) -> MPRemoteCommandHandlerStatus {
    guard remoteOwner == owner, ownsNowPlaying, status != "stopped" else { return .noActionableNowPlayingItem }
    switch command {
    case .play:
      resume()
      return status == "playing" ? .success : .commandFailed
    case .pause:
      pause()
      return status == "paused" ? .success : .commandFailed
    case .toggle:
      let wasPlaying = status == "playing"
      if wasPlaying { pause() } else { resume() }
      return status == (wasPlaying ? "paused" : "playing") ? .success : .commandFailed
    }
  }

  private var ownsNowPlaying: Bool {
    guard let owner = remoteOwner else { return false }
    return nowPlaying.nowPlayingInfo?[MPNowPlayingInfoPropertyExternalContentIdentifier] as? String == owner.uuidString
  }

  private func publishNowPlaying() {
    guard let owner = remoteOwner else { return }
    // Rate zero is iOS's paused state. Do not publish a fictitious timeline,
    // book name, passage, or reading position on the Lock Screen.
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: "Read Aloud",
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
      MPNowPlayingInfoPropertyPlaybackRate: status == "playing" ? rate : 0,
      MPNowPlayingInfoPropertyExternalContentIdentifier: owner.uuidString,
    ]
    if #available(iOS 17.2, *) { info[MPNowPlayingInfoPropertyExcludeFromSuggestions] = true }
    nowPlaying.nowPlayingInfo = info
    setPublishedRemoteOwner(owner)
  }

  private func releaseRemoteCommands() {
    setPublishedRemoteOwner(nil)
    let clearInfo = ownsNowPlaying
    remoteOwner = nil
    for (command, token, wasEnabled) in remoteTargets {
      command.removeTarget(token)
      if clearInfo { command.isEnabled = wasEnabled }
    }
    remoteTargets.removeAll()
    if clearInfo { nowPlaying.nowPlayingInfo = nil }
  }

  private func forCurrentAudio(_ action: @escaping (NativeReadAloud) -> Void) {
    if Thread.isMainThread {
      if remoteOwner != nil { action(self) }
      return
    }
    guard let owner = currentPublishedRemoteOwner() else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.remoteOwner == owner else { return }
      action(self)
    }
  }

  @objc private func interruption(_ notification: Notification) {
    guard (notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue else { return }
    var suspended = notification.userInfo?[AVAudioSessionInterruptionWasSuspendedKey] as? Bool ?? false
    if #available(iOS 14.5, *),
       let reason = notification.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt,
       reason == AVAudioSession.InterruptionReason.appWasSuspended.rawValue {
      suspended = true
    }
    // Never auto-resume after a call or other audio. Ordinary suspension of
    // an already paused app need not discard its remote resume.
    forCurrentAudio { reader in
      if suspended && reader.status == "paused" {
        reader.cancelUtterance()
        reader.ownsAudio = false
      } else {
        reader.yieldAudio()
      }
    }
  }

  @objc private func routeChanged(_ notification: Notification) {
    guard (notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
    forCurrentAudio { reader in
      let deactivate = reader.ownsAudio
      reader.yieldAudio()
      if deactivate { try? reader.audio.setActive(false, options: .notifyOthersOnDeactivation) }
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self, let index = self.pending[ObjectIdentifier(utterance)], self.queue.indices.contains(index) else { return }
      self.cursor = index
      let cfi = self.queue[index].cfi
      self.spoken = cfi
      UserDefaults.standard.set(["bookKey": self.bookKey, "cfi": cfi], forKey: Self.anchorKey)
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self, let finished = self.pending.removeValue(forKey: ObjectIdentifier(utterance)) else { return }
      self.cursor = max(self.cursor, finished + 1)
      self.feedSpeech()
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.pending[ObjectIdentifier(utterance)] != nil else { return }
      self.pause()
    }
  }
}
