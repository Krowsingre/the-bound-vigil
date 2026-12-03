import AppKit
import Foundation
import SwiftUI
#if canImport(Translation)
import Translation
#endif

// Whole-book translation on the Mac (macOS 15 and newer): Apple Translate,
// on the Mac itself, a batch of a book's text blocks at a time. A hidden
// spot in TBV's window runs the translation, so Apple can offer to download
// a language when it isn't on the Mac yet. Called from src-tauri/src/look_up.rs,
// off the main thread; answers JSON the caller frees with free().

private func reply(_ value: [String: Any]) -> UnsafeMutablePointer<CChar>? {
  let data = (try? JSONSerialization.data(withJSONObject: value)) ?? Data("{}".utf8)
  return strdup(String(decoding: data, as: UTF8.self))
}

#if canImport(Translation)
@available(macOS 15.0, *)
private struct BatchTranslator: View {
  let config: TranslationSession.Configuration
  let texts: [String]
  let done: ([String]?, String?) -> Void

  var body: some View {
    Color.clear
      .frame(width: 1, height: 1)
      .translationTask(config) { session in
        do {
          let requests = texts.enumerated().map { TranslationSession.Request(sourceText: $0.element, clientIdentifier: String($0.offset)) }
          let responses = try await session.translations(from: requests)
          // A text can come back in more than one response; every part is
          // kept, in order, so nothing at the end of a long one is lost.
          var parts = [[String]](repeating: [], count: texts.count)
          for response in responses {
            if let id = response.clientIdentifier, let at = Int(id), at < parts.count { parts[at].append(response.targetText) }
          }
          let out = texts.enumerated().map { parts[$0.offset].isEmpty ? $0.element : parts[$0.offset].joined(separator: " ") }
          done(out, nil)
        } catch {
          done(nil, error.localizedDescription)
        }
      }
  }
}
#endif

/// Whether this Mac can translate whole books.
@_cdecl("tbv_mac_book_translate_ready")
public func bookTranslateReady() -> Bool {
  #if canImport(Translation)
  if #available(macOS 15.0, *) { return true }
  #endif
  return false
}

/// Translates a JSON list of texts from one language (empty: Apple works it
/// out) into another. Answers {"texts": [...]} or {"error": "..."}.
@_cdecl("tbv_mac_book_translate")
public func bookTranslate(_ textsPointer: UnsafePointer<CChar>, _ fromPointer: UnsafePointer<CChar>, _ intoPointer: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
  #if canImport(Translation)
  guard #available(macOS 15.0, *) else { return reply(["error": "Apple Translate needs macOS 15 or newer."]) }
  let data = Data(String(cString: textsPointer).utf8)
  guard let texts = (try? JSONSerialization.jsonObject(with: data)) as? [String] else { return reply(["error": "Nothing to translate."]) }
  let from = String(cString: fromPointer)
  let into = String(cString: intoPointer)
  let finished = DispatchSemaphore(value: 0)
  var answer: [String: Any] = [:]
  DispatchQueue.main.async {
    guard let window = NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first(where: { $0.isVisible }),
      let view = window.contentView
    else {
      answer = ["error": "TBV's window isn't open."]
      finished.signal()
      return
    }
    let config = TranslationSession.Configuration(
      source: from.isEmpty ? nil : Locale.Language(identifier: from),
      target: Locale.Language(identifier: into))
    var host: NSView?
    let spot = NSHostingView(rootView: BatchTranslator(config: config, texts: texts) { out, error in
      DispatchQueue.main.async { host?.removeFromSuperview() }
      answer = out.map { ["texts": $0] } ?? ["error": error ?? "Apple Translate couldn't translate this."]
      finished.signal()
    })
    spot.frame = NSRect(x: 0, y: 0, width: 1, height: 1)
    host = spot
    view.addSubview(spot)
  }
  finished.wait()
  return reply(answer)
  #else
  return reply(["error": "Apple Translate isn't on this Mac."])
  #endif
}
