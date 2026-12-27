import { repairMarkedDates } from "./library/watchList";
import { workspaceFrame, workspaceHost } from "./shell/workspaceFrame";
// First, so the splash is up before anything else is drawn.
import "./splash/startup";
import { StrictMode } from "react";
import { sendOutsideLinksOut } from "./lib/outsideLinks";
import { createRoot } from "react-dom/client";
import { Workspace } from "./shell/Workspace";
import { ToastProvider } from "./components/Toast";
import { AppSettingsProvider } from "./settings/AppSettingsProvider";
// Bundled so titles look the same on machines without Georgia.
import "@fontsource/gelasio/400.css";
import "@fontsource/gelasio/400-italic.css";
// The reader's default font, also used to preview it in the text settings.
import "@fontsource/lora/400.css";
// Scribe's other book font, shown in the editor and Preview.
import "@fontsource/crimson-pro/400.css";
import "@fontsource/crimson-pro/400-italic.css";
import "@fontsource/crimson-pro/700.css";
// Krowsingre Publishing's own typeface, offered for reading and the interface.
import "./styles/echolume.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/home.css";
import "./styles/library.css";
import "./styles/reader.css";
import "./styles/collections.css";
import "./styles/notes.css";
import "./styles/settings.css";
import "./styles/imports.css";
import "./styles/details.css";
import "./styles/audio.css";
import "./styles/ereaders.css";
import "./styles/web.css";
import "./styles/privacy.css";
import "./styles/writing.css";
import "./styles/catalogs.css";
import "./styles/browse.css";
import "./styles/scribe.css";
import { isAndroid, isApp, isHome, isIOS, isMac, isWeb } from "./api";
import { HomePair } from "./web/HomePair";
import { WebGate } from "./web/WebConnect";
import { runBeforeQuit } from "./lib/beforeQuit";
import { PlayerProvider } from "./audio/player";
import { LicenseProvider } from "./license/License";
import { PublisherProvider } from "./license/Publisher";
import { restorePrivacy } from "./settings/appSettings";
import { keepKept, restoreKept } from "./lib/keptStore";
import { keepLegacySearches, moveLegacySetup, noteOwnerDevice } from "./lib/providers";
import { logError, logScreenError, recordErrors } from "./lib/errorLog";
import { watchScreen } from "./lib/timingLog";

// What goes wrong is written to TBV's error log (embre, 2 December).
recordErrors();
// The freeze watch was for the computer's slowdown: on a phone or tablet it
// would wake the page twice a second for a log nobody there can open
// (battery, 20 December).
if (!isIOS && !isAndroid) watchScreen();

// Covers stay hidden from the very first moment if privacy mode was on.
restorePrivacy();

// Closing the window another way (Alt+F4, the taskbar) asks the page to
// finish saving, then quit.
if (isApp && !workspaceFrame) {
  void import("@tauri-apps/api/event").then(({ listen }) =>
    listen("tbv://quit-requested", async () => {
      logError("close", `the page is saving before TBV closes (showing ${location.pathname}${location.search}${location.hash})`);
      await Promise.allSettled([runBeforeQuit(), workspaceHost.tbvWorkspace?.flush?.()]);
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("quit_app");
    }),
  );
  // Updating asks for the same saving first, then the installer takes over.
  void import("@tauri-apps/api/event").then(({ listen }) =>
    listen("tbv://update-saving", async () => {
      logError("update", `the page is saving before updating (showing ${location.pathname}${location.search}${location.hash})`);
      await Promise.allSettled([runBeforeQuit(), workspaceHost.tbvWorkspace?.flush?.()]);
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("update_saved");
    }),
  );
}

// On the Mac, the window's own red, yellow and green buttons sit at the top of the sidebar.
if (isMac) document.documentElement.classList.add("is-mac-app");

// The iPhone app keeps clear of the notch, and doesn't zoom in when a box is tapped.
if (isIOS) {
  document.documentElement.classList.add("is-ios-app");
  document.querySelector('meta[name="viewport"]')?.setAttribute("content", "width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover");
}

// The Android app doesn't zoom in when a box is tapped either.
if (isAndroid) {
  document.documentElement.classList.add("is-android-app");
  document.querySelector('meta[name="viewport"]')?.setAttribute("content", "width=device-width, initial-scale=1, maximum-scale=1");
}

// The web version keeps working offline once it has been opened (public/sw.js).
if (isWeb && import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .then(() => navigator.serviceWorker.ready)
    .then((ready) => {
      const loaded = performance.getEntriesByType("resource").map((e) => e.name);
      ready.active?.postMessage({ cache: [location.href.split("#")[0], ...loaded] });
    })
    .catch(() => undefined);
}

sendOutsideLinksOut();
const root = createRoot(document.getElementById("root")!, {
  // An error that empties the window is written down before anything else happens.
  onUncaughtError: (error, info) => {
    logScreenError("screen error", error, info);
    console.error(error);
  },
  onCaughtError: (error, info) => {
    logScreenError("caught screen error", error, info);
    console.error(error);
  },
  onRecoverableError: (error, info) => logScreenError("recovered screen error", error, info),
});
if (workspaceFrame && workspaceHost.tbvWorkspace) workspaceHost.tbvWorkspace.dispose = () => {
  root.unmount();
  if (workspaceHost.tbvWorkspace) delete workspaceHost.tbvWorkspace.dispose;
};
// Lists kept in the library are put back before anything reads them (embre, 1 December).
void (workspaceFrame ? Promise.resolve() : restoreKept()).finally(() => {
  if (!workspaceFrame) {
    keepKept();
    // This device's searches from before the providers list are put aside
    // before anything else can save the Nexus choices, then moved in.
    keepLegacySearches();
    void moveLegacySetup();
    void noteOwnerDevice();
    // Once: books marked "It's out" lose the day they were marked as a release date.
    repairMarkedDates();
  }
  render();
});

function render() {
  root.render(
    <StrictMode>
      <ToastProvider>
        <AppSettingsProvider>
          <PlayerProvider>
            {isWeb ? (
              <WebGate>
                <Workspace />
              </WebGate>
            ) : isHome ? (
              <HomePair>
                <Workspace />
              </HomePair>
            ) : (
              <LicenseProvider>
                <PublisherProvider>
                  <Workspace />
                </PublisherProvider>
              </LicenseProvider>
            )}
          </PlayerProvider>
        </AppSettingsProvider>
      </ToastProvider>
    </StrictMode>,
  );
}
