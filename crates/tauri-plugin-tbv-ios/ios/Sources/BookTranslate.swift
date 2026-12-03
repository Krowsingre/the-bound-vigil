import SwiftUI
import Tauri
import UIKit
#if canImport(Translation)
import Translation
#endif

// Whole-book translation on iPhone and iPad (iOS 18 and newer): Apple
// Translate, on the device, a batch of a book's text blocks at a time. A
// hidden spot over TBV runs the translation, so Apple can offer to download a
// language when it isn't on the device yet.

struct BookTranslateArgs: Decodable {
  let texts: [String]
  /// Empty: Apple works the language out.
  let from: String
  let into: String
}

#if canImport(Translation)
@available(iOS 18.0, *)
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

// The commands themselves sit in TbvPlugin.swift's class body and call these,
// so the iPhone app always includes this file (0.188: "No command
// bookTranslate found" on iOS 27.2 when they lived only out here).
extension TbvPlugin {
  /// Whether this device can translate whole books.
  func bookTranslateReadyNow(_ invoke: Invoke) throws {
    #if canImport(Translation)
    if #available(iOS 18.0, *) {
      invoke.resolve(["ready": true])
      return
    }
    invoke.resolve(["ready": false, "why": "iOS \(ProcessInfo.processInfo.operatingSystemVersionString) is older than 18."])
    #else
    invoke.resolve(["ready": false, "why": "This build has no Translation framework."])
    #endif
  }

  /// Translates a batch of texts, keeping their order.
  func bookTranslateNow(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BookTranslateArgs.self)
    #if canImport(Translation)
    guard #available(iOS 18.0, *) else {
      invoke.reject("Apple Translate needs iOS 18 or newer.")
      return
    }
    DispatchQueue.main.async {
      guard let shown = self.manager.viewController else {
        invoke.reject("TBV isn't ready.")
        return
      }
      let config = TranslationSession.Configuration(
        source: args.from.isEmpty ? nil : Locale.Language(identifier: args.from),
        target: Locale.Language(identifier: args.into))
      var host: UIViewController?
      let spot = UIHostingController(rootView: BatchTranslator(config: config, texts: args.texts) { out, error in
        DispatchQueue.main.async {
          host?.willMove(toParent: nil)
          host?.view.removeFromSuperview()
          host?.removeFromParent()
        }
        if let out = out {
          invoke.resolve(["texts": out])
        } else {
          invoke.reject(error ?? "Apple Translate couldn't translate this.")
        }
      })
      spot.view.backgroundColor = .clear
      spot.view.isUserInteractionEnabled = false
      spot.view.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
      host = spot
      shown.addChild(spot)
      shown.view.addSubview(spot.view)
      spot.didMove(toParent: shown)
    }
    #else
    invoke.reject("Apple Translate isn't on this device.")
    #endif
  }
}
