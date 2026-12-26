import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { CLEAR_FIND, findLabel, findScript, readFindResult, type FindResult } from "./findOnPage";

interface Props {
  /** The tab being searched. */
  tab: string;
  /** False on TBV's start page and pages that aren't websites: nothing to search. */
  searchable: boolean;
  /** False while the tab's page is loading: once it has, a new page (a link, Reload) is searched afresh. */
  loaded: boolean;
  onClose: () => void;
}

/** Find on page: matches marked as you type, "3 of 17" or "No matches", Enter for the next. */
export function FindBar({ tab, searchable, loaded, onClose }: Props) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<FindResult | null>(null);
  const asked = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  const find = (step: 0 | 1 | -1, words = text) => {
    const ask = ++asked.current;
    if (!words || !searchable) {
      setResult(null);
      if (searchable) void api.browserRead(tab, CLEAR_FIND).catch(() => undefined);
      return;
    }
    void api.browserRead(tab, findScript(words, step)).then(
      (answer) => ask === asked.current && setResult(readFindResult(answer) ?? { count: 0, at: 0 }),
      () => ask === asked.current && setResult({ count: 0, at: 0 }),
    );
  };

  // As you type (a moment after the last key), and again on another tab or once a new page has loaded.
  useEffect(() => {
    if (!loaded) return;
    const wait = window.setTimeout(() => find(0), text ? 150 : 0);
    return () => window.clearTimeout(wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, tab, searchable, loaded]);

  // The marks go when Find closes or moves to another tab.
  useEffect(() => () => {
    ++asked.current;
    if (searchable) void api.browserRead(tab, CLEAR_FIND).catch(() => undefined);
  }, [tab, searchable]);

  const label = findLabel(text, searchable ? result : text ? { count: 0, at: 0 } : null);
  const none = !!text && (!searchable || result?.count === 0);
  const go = (step: 1 | -1) => {
    if (text) find(step);
    input.current?.focus();
  };
  const button = (name: string, icon: Parameters<typeof Icon>[0]["name"], onClick: () => void, disabled = false) => (
    <button type="button" className="toolbar-button" aria-label={name} title={name} onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={17} />
    </button>
  );
  return (
    <form className="browser-find" role="search" onSubmit={(e) => e.preventDefault()}>
      <Icon name="search" size={15} />
      <input
        ref={input}
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            go(e.shiftKey ? -1 : 1);
          }
        }}
        placeholder="Find on page"
        aria-label="Find on page"
        aria-describedby="browser-find-count"
      />
      <span id="browser-find-count" className={`browser-find-count${none ? " is-none" : ""}`} role="status" aria-live="polite">{label}</span>
      {button("Previous match", "chevronUp", () => go(-1), !result?.count)}
      {button("Next match", "chevronDown", () => go(1), !result?.count)}
      {button("Close find", "close", onClose)}
    </form>
  );
}
