import AppKit

// The Mac's own Share menu, for a page's link in Nexus or a few words such
// as a Signet. Called from src-tauri/src/browser.rs, off the main thread.
// The menu opens near the top middle of TBV's window.

private var picker: NSSharingServicePicker?

@_cdecl("tbv_mac_share")
public func share(_ textPointer: UnsafePointer<CChar>, _ isLink: Bool) -> Bool {
  let text = String(cString: textPointer)
  let item: Any
  if isLink, let url = URL(string: text) { item = url } else { item = text }
  var shown = false
  let work = {
    guard let window = NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first(where: { $0.isVisible }),
      let view = window.contentView
    else { return }
    let top = view.isFlipped ? 60 : view.bounds.height - 60
    let spot = NSRect(x: view.bounds.midX - 1, y: top, width: 2, height: 2)
    let menu = NSSharingServicePicker(items: [item])
    picker = menu
    menu.show(relativeTo: spot, of: view, preferredEdge: .minY)
    shown = true
  }
  if Thread.isMainThread { work() } else { DispatchQueue.main.sync(execute: work) }
  return shown
}
