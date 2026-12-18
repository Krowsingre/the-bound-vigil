import ObjectiveC
import UIKit

// The clock strip at the top of an iPhone held sideways covered a tenth of
// the page (embre, 18 December). iPhone apps normally lose it sideways:
// UIKit's own window controller hides it whenever the screen is short.
// Tauri's window controller (TaoUIViewController) answers "never hide" in
// its place, so TBV swaps that answer back to the usual one: hidden while
// the screen is short (an iPhone held sideways), shown otherwise, and never
// hidden on an iPad, whose screen is never short.

enum TbvStatusBar {
  private static var done = Set<ObjectIdentifier>()

  /// Gives the controller's class (and Tauri's own) the usual answer.
  static func useUsualRule(for controller: UIViewController?) {
    var types: [AnyClass] = []
    if let tao = NSClassFromString("TaoUIViewController") { types.append(tao) }
    if let controller { types.append(object_getClass(controller)!) }
    let selector = #selector(getter: UIViewController.prefersStatusBarHidden)
    guard let base = class_getInstanceMethod(UIViewController.self, selector) else { return }
    let answer: @convention(block) (UIViewController) -> Bool = { shown in
      shown.traitCollection.verticalSizeClass == .compact
    }
    for type in types where !done.contains(ObjectIdentifier(type)) {
      done.insert(ObjectIdentifier(type))
      class_replaceMethod(type, selector, imp_implementationWithBlock(answer), method_getTypeEncoding(base))
    }
    controller?.setNeedsStatusBarAppearanceUpdate()
  }
}
