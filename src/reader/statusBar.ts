import { useEffect } from "react";
import { api, isIOS } from "../api";

// iPhone and iPad: the strip at the top with the time and battery. Held
// sideways it took a tenth of the page's height (embre, 18 December), so the
// reader hides it then; held upright it stays, in the page's own colour
// rather than the app's.

let open = 0;

/** While a book is open on an iPhone or iPad: no status bar sideways, and the page colour under it upright. */
export function useReaderStatusBar(pageBackground: string) {
  useEffect(() => {
    if (!isIOS) return;
    const root = document.documentElement;
    root.style.setProperty("--reader-top-bg", pageBackground);
  }, [pageBackground]);

  useEffect(() => {
    if (!isIOS) return;
    const root = document.documentElement;
    open += 1;
    root.classList.add("is-reading");
    const sideways = matchMedia("(orientation: landscape)");
    const apply = () => void api.setStatusBarHidden?.(sideways.matches).catch(() => undefined);
    apply();
    sideways.addEventListener("change", apply);
    return () => {
      sideways.removeEventListener("change", apply);
      open -= 1;
      if (open > 0) return;
      root.classList.remove("is-reading");
      root.style.removeProperty("--reader-top-bg");
      void api.setStatusBarHidden?.(false).catch(() => undefined);
    };
  }, []);
}
