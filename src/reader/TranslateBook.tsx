// The reader's Translate (embre, 28 November): right after Aa, a drop-down on
// computers and a sheet on phones. Show picks what the pages are in: the
// book's own language, Apple (iPhone, iPad, Mac) or the reader's own AI (or
// Set up, on a computer with neither). A side not translated yet starts
// translating when picked, a section at a time, with a bar and Pause.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { api } from "../api";
import type { AiShown, TranslateEngine } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import type { ReaderEngine } from "./useReaderEngine";
import { INTO_LANGUAGES, firstInto, languageName, translateBook } from "./translation";
import { INTO_KEY, SECTION_TRANSLATED, handOverToReader, showKey, type SectionTranslated } from "./translateInBackground";

export type TranslateSide = "book" | TranslateEngine;

/** Opens Attunement at Reading (the reader's own AI), leaving the book. */
export const OPEN_ATTUNEMENT = "tbv:open-attunement";


const readLocal = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const writeLocal = (key: string, value: string | null) => {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Only remembered for next time.
  }
};

interface Job {
  engine: TranslateEngine;
  into: string;
  done: number;
  total: number;
  running: boolean;
}

export interface BookTranslation {
  /** Whether a translation is on the pages now. */
  showing: boolean;
  show: TranslateSide;
  sides: { side: TranslateSide | "setup"; label: string }[];
  choose: (side: TranslateSide | "setup") => void;
  into: string;
  setInto: (into: string) => void;
  job: Job | null;
  pause: () => void;
  resume: () => void;
  /** A section's translated blocks while a translation is shown. */
  translated: (index: number) => string[] | null;
}

export function useBookTranslation({
  bookId,
  fileId,
  bookLang,
  engineRef,
  ready,
}: {
  bookId: string;
  /** The file open now (copies kept together each have their own); translations are kept per file. */
  fileId: string | null;
  bookLang: string | null;
  engineRef: RefObject<ReaderEngine | null>;
  /** The book is open and laid out. */
  ready: boolean;
}): BookTranslation {
  const toast = useToast();
  const keptAs = fileId ?? bookId;
  const [apple, setApple] = useState<boolean | null>(null);
  const [ai, setAi] = useState<AiShown | null | undefined>(undefined);
  const [show, setShow] = useState<TranslateSide>(() => {
    const saved = readLocal(showKey(bookId));
    return saved === "apple" || saved === "ai" ? saved : "book";
  });
  const [chosenInto, setIntoState] = useState(() => readLocal(INTO_KEY));
  const into = chosenInto || firstInto(bookLang);
  const [job, setJob] = useState<Job | null>(null);
  const jobRef = useRef(job);
  jobRef.current = job;
  const cache = useRef(new Map<number, string[]>());
  const shownRef = useRef<{ show: TranslateSide; into: string; file: string }>({ show, into, file: keptAs });
  shownRef.current = { show, into, file: keptAs };
  // The running job's stop switch; a new job replaces it.
  const stopRef = useRef<{ stop: boolean } | null>(null);

  useEffect(() => {
    void api.appleTranslateReady?.().then(setApple, () => setApple(false));
    const loadAi = () => void api.aiSetup?.().then(setAi, () => setAi(null));
    loadAi();
    window.addEventListener("focus", loadAi);
    return () => window.removeEventListener("focus", loadAi);
  }, []);

  const start = useCallback(
    (engine: TranslateEngine, lang: string) => {
      const view = engineRef.current?.getView();
      if (!view || !api.translatedSections) return;
      stopRef.current && (stopRef.current.stop = true);
      const flag = { stop: false };
      stopRef.current = flag;
      const total = view.book.sections.length;
      setJob({ engine, into: lang, done: 0, total, running: true });
      // Begun from the book's menu: the reader carries on once that has finished
      // the section it's on, so no section is translated twice.
      void handOverToReader(keptAs).then(() => flag.stop ? undefined : translateBook({
        sections: view.book.sections,
        bookId: keptAs,
        engine,
        from: bookLang ?? "",
        into: lang,
        name: engine === "apple" ? "Apple" : ai?.name ?? "AI",
        stopped: () => flag.stop,
        onSection: (index, blocks, done) => {
          setJob((j) => (j && j.engine === engine && j.into === lang ? { ...j, done } : j));
          const now = shownRef.current;
          if (now.show === engine && now.into === lang && now.file === keptAs) {
            cache.current.set(index, blocks);
            engineRef.current?.retranslate();
          }
        },
      }))
        .then(() => {
          if (flag.stop) return;
          setJob(null);
        })
        .catch((e: unknown) => {
          setJob((j) => (j ? { ...j, running: false } : j));
          toast(String(e).replace(/^Error: /, ""));
        });
    },
    [ai, keptAs, bookLang, engineRef, toast],
  );

  // A side remembered here that's no longer offered (an AI forgotten): the book's own text.
  useEffect(() => {
    if ((show === "ai" && ai === null) || (show === "apple" && apple === false)) setShow("book");
  }, [show, ai, apple]);

  // Another copy opened: what was translating belongs to the other file.
  const lastFile = useRef(keptAs);
  useEffect(() => {
    if (lastFile.current === keptAs) return;
    lastFile.current = keptAs;
    if (stopRef.current) stopRef.current.stop = true;
    jobRef.current = null;
    setJob(null);
  }, [keptAs]);

  // What's shown: its kept sections first, then whatever is left gets translated.
  const loaded = useRef("");
  useEffect(() => {
    // Waits to know what this device offers.
    if (!ready || (show === "ai" && !ai) || (show === "apple" && !apple)) return;
    const key = `${keptAs}|${show}|${into}`;
    if (loaded.current === key) return;
    loaded.current = key;
    cache.current = new Map();
    if (show === "book") {
      engineRef.current?.retranslate();
      return;
    }
    if (!api.translatedSections || !api.translationSection) return;
    let gone = false;
    void (async () => {
      const done = await api.translatedSections!(keptAs, show, into);
      for (const index of done) {
        const blocks = await api.translationSection!(keptAs, show, into, index);
        if (gone) return;
        if (blocks) cache.current.set(index, blocks);
      }
      if (gone) return;
      engineRef.current?.retranslate();
      const total = engineRef.current?.getView()?.book.sections.length ?? 0;
      const going = jobRef.current;
      if (done.length < total && !(going?.running && going.engine === show && going.into === into)) start(show, into);
    })().catch((e: unknown) => toast(String(e).replace(/^Error: /, "")));
    return () => {
      gone = true;
    };
  }, [ready, show, into, keptAs, engineRef, start, toast, ai, apple]);

  // Sections translated from the book's menu while the book is open show as they're done.
  useEffect(() => {
    const heard = (e: Event) => {
      const { bookId: id, engine, into: lang, index, blocks } = (e as CustomEvent<SectionTranslated>).detail;
      const now = shownRef.current;
      if (id !== now.file || engine !== now.show || lang !== now.into) return;
      cache.current.set(index, blocks);
      engineRef.current?.retranslate();
    };
    window.addEventListener(SECTION_TRANSLATED, heard);
    return () => window.removeEventListener(SECTION_TRANSLATED, heard);
  }, [engineRef]);

  // Leaving the book stops translating; what's done is kept.
  useEffect(() => () => {
    if (stopRef.current) stopRef.current.stop = true;
  }, []);

  const choose = (side: TranslateSide | "setup") => {
    if (side === "setup") {
      window.dispatchEvent(new CustomEvent(OPEN_ATTUNEMENT, { detail: "reading" }));
      return;
    }
    setShow(side);
    writeLocal(showKey(bookId), side === "book" ? null : side);
  };
  const setInto = (next: string) => {
    setIntoState(next);
    writeLocal(INTO_KEY, next);
  };

  const sides: BookTranslation["sides"] = [{ side: "book", label: languageName(bookLang) ?? "Book" }];
  if (apple) sides.push({ side: "apple", label: "Apple" });
  if (ai) sides.push({ side: "ai", label: ai.name });
  else if (apple === false && ai === null) sides.push({ side: "setup", label: "Set up" });

  return {
    showing: show !== "book",
    show,
    sides,
    choose,
    into,
    setInto,
    job,
    pause: () => {
      if (stopRef.current) stopRef.current.stop = true;
      setJob((j) => (j ? { ...j, running: false } : j));
    },
    resume: () => job && start(job.engine, job.into),
    translated: (index) => (shownRef.current.show === "book" ? null : cache.current.get(index) ?? null),
  };
}

/** Show, Into, and the bar while translating. */
export function TranslateChoices({ t }: { t: BookTranslation }) {
  return (
    <div className="translate-choices">
      <fieldset className="choice">
        <legend>Show</legend>
        <div className="choice-row" role="radiogroup" aria-label="Show">
          {t.sides.map((s) => (
            <button key={s.side} type="button" role="radio" aria-checked={t.show === s.side} className={t.show === s.side ? "is-active" : undefined} onClick={() => t.choose(s.side)}>
              {s.label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="choice">
        <legend>Into</legend>
        <select className="translate-into" aria-label="Into" value={t.into} onChange={(e) => t.setInto(e.target.value)}>
          {INTO_LANGUAGES.map((code) => (
            <option key={code} value={code}>
              {languageName(code) ?? code}
            </option>
          ))}
        </select>
      </fieldset>
      {t.job && (
        <div className="translate-progress">
          <span className="translate-count">
            {t.job.done} of {t.job.total}
            <span className="translate-bar" aria-hidden>
              <i style={{ width: `${t.job.total ? Math.round((t.job.done / t.job.total) * 100) : 0}%` }} />
            </span>
          </span>
          <button type="button" className="btn btn-quiet" onClick={t.job.running ? t.pause : t.resume}>
            {t.job.running ? "Pause" : "Resume"}
          </button>
        </div>
      )}
    </div>
  );
}

/** Phones: Translate as a sheet from the bottom, like Aa's. */
export function TranslateSheet({ t, onClose }: { t: BookTranslation; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sheet.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="look-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={sheet} className="look-sheet translate-sheet" role="dialog" aria-label="Translate" tabIndex={-1}>
        <span className="look-handle" aria-hidden />
        <header className="look-head">
          <span className="look-head-aa" aria-hidden>
            <Icon name="translate" size={22} />
          </span>
          <h2>Translate</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </header>
        <TranslateChoices t={t} />
      </div>
    </div>
  );
}
