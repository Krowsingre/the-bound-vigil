import { useEffect } from "react";
import { isIOS } from "../api";

// iPhone and iPad: the strip under the clock at the top takes the open
// book's page colour rather than the app's. Held sideways, an iPhone hides
// the clock altogether (StatusBar.swift in the iOS plugin).

let open = 0;

/** While a book is open on an iPhone or iPad: the page colour under the clock. */
export function useReaderStatusBar(pageBackground: string) {
  useEffect(() => {
    if (!isIOS) return;
    document.documentElement.style.setProperty("--reader-top-bg", pageBackground);
  }, [pageBackground]);

  useEffect(() => {
    if (!isIOS) return;
    const root = document.documentElement;
    open += 1;
    root.classList.add("is-reading");
    return () => {
      open -= 1;
      if (open > 0) return;
      root.classList.remove("is-reading");
      root.style.removeProperty("--reader-top-bg");
    };
  }, []);
}
