// Native narration owns the sentence queue: WebKit may stop executing
// JavaScript under screen lock, but speech completion stays native.
import AVFoundation
import Foundation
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
      case "resume": if status == "paused" { startSpeaking() }
      case "stop": stop(clearAnchor: true)
      case "handoff": stop(clearAnchor: true, releaseAudio: false)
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

  private func startSpeaking() {
    guard queue.indices.contains(cursor),
          endChapter == nil || queue[cursor].section == endChapter,
          until == nil || Date().timeIntervalSince1970 < (until ?? 0) / 1000 else {
      stop(clearAnchor: false)
      return
    }
    do {
      if !ownsAudio {
        try audio.setCategory(.playback, mode: .spokenAudio)
        try audio.setActive(true)
        ownsAudio = true
      }
    } catch {
      self.error = "The iPhone couldn't start the narration audio session."
      stop(clearAnchor: false)
      return
    }
    status = "playing"
    nextToQueue = cursor
    feedSpeech()
  }

  private func feedSpeech() {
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
    pending.removeAll()
    speech.stopSpeaking(at: .immediate)
  }

  private func stop(clearAnchor: Bool, releaseAudio: Bool = true) {
    cancelUtterance()
    timer?.cancel()
    timer = nil
    until = nil
    endChapter = nil
    status = "stopped"
    queue = []
    if clearAnchor {
      recovery = nil
      UserDefaults.standard.removeObject(forKey: Self.anchorKey)
    }
    if ownsAudio {
      ownsAudio = false
      if releaseAudio { try? audio.setActive(false, options: .notifyOthersOnDeactivation) }
    }
  }

  private func pause() {
    guard status == "playing" else { return }
    cancelUtterance()
    status = "paused"
    if ownsAudio {
      ownsAudio = false
      try? audio.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  @objc private func interruption(_ notification: Notification) {
    guard (notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue else { return }
    // A call or Siri should not make TBV begin talking again when dismissed.
    DispatchQueue.main.async { [weak self] in self?.pause() }
  }

  @objc private func routeChanged(_ notification: Notification) {
    guard (notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
    // Don't read out loud on the phone speaker after headphones disconnect.
    DispatchQueue.main.async { [weak self] in self?.pause() }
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
      if self.pending.isEmpty { self.cursor = finished + 1 }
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
