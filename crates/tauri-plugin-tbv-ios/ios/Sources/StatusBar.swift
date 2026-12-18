import ObjectiveC
import Tauri
import UIKit

// The reader hides the clock strip at the top while the phone is held
// sideways, where it would cover a tenth of the page (embre, 18 December).
// TBV's window controller comes from Tauri, so its answer to "hide the
// status bar?" is swapped for one that reads this flag.

private var statusBarHidden = false
private var answeringClasses = Set<ObjectIdentifier>()

private func answerStatusBarHidden(for controller: UIViewController) {
  let type: AnyClass = Swift.type(of: controller)
  guard !answeringClasses.contains(ObjectIdentifier(type)) else { return }
  answeringClasses.insert(ObjectIdentifier(type))
  let selector = #selector(getter: UIViewController.prefersStatusBarHidden)
  let answer: @convention(block) (AnyObject) -> Bool = { _ in statusBarHidden }
  let types = method_getTypeEncoding(class_getInstanceMethod(UIViewController.self, selector)!)
  class_replaceMethod(type, selector, imp_implementationWithBlock(answer), types)
}

struct StatusBarArgs: Decodable {
  let hidden: Bool
}

extension TbvPlugin {
  /// Hides or shows the status bar (the time and battery at the top).
  @objc public func statusBar(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(StatusBarArgs.self)
    DispatchQueue.main.async {
      statusBarHidden = args.hidden
      var controllers: [UIViewController] = []
      if let shown = self.manager.viewController { controllers.append(shown) }
      if let root = self.manager.viewController?.view.window?.rootViewController { controllers.append(root) }
      for controller in controllers {
        answerStatusBarHidden(for: controller)
        UIView.animate(withDuration: 0.2) { controller.setNeedsStatusBarAppearanceUpdate() }
      }
      invoke.resolve()
    }
  }
}
