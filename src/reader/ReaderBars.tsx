import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBackupHome } from "./backupBook";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry, type MenuItem } from "../components/Menu";
import { percent } from "../lib/format";
import { WindowControls } from "../shell/WindowControls";
import { formatNumber, formatPage, pageAtFraction, type Jump, type PagePosition } from "./pages";
import { useShortcuts } from "../lib/shortcuts";

/**
 * The reader's own title bar, in place of the app header. Computers: home and
 * the Focus Mode control on the left; Aa, listening, bookmark and ••• on
 * the right; the book's name under them. On mobile the tools sit between
 * Home and •••; the book's name on phones is in
 * the bottom row. On a phone it hides while reading (focus) and a tap on the
 * page brings it back.
 */
/** How long compact desktop tools take to slide open or shut (reader.css .reader-top-tools-slide). */
const FOLD_MS = 260;

export function ReaderTopBar({
  title,
  focus,
  overlay,
  mobile,
  onHome,
  onBackupHome,
  contentsOpen,
  onToggleContents,
  onToggleFocus,
  textSettings,
  translate,
  readAloud,
  bookmarked,
  onToggleBookmark,
  notesOpen,
  noteCount,
  onToggleNotes,
  menu,
  avatar,
  translateOn = false,
  moreOpen,
  onToggleMore,
}: {
  title: string;
  focus: boolean;
  /** Phones: the bar lies over the page and slides away in focus. */
  overlay: boolean;
  mobile: boolean;
  onHome: () => void;
  onBackupHome?: () => void;
  contentsOpen: boolean;
  onToggleContents: () => void;
  /** The desktop (i) control enters and leaves Focus Mode. */
  onToggleFocus: () => void;
  textSettings: ReactNode;
  /** Whole-book Translate, right after Aa; none when it's turned off. */
  translate?: ReactNode;
  readAloud: ReactNode;
  bookmarked: boolean;
  onToggleBookmark: () => void;
  notesOpen: boolean;
  noteCount: number;
  onToggleNotes: () => void;
  menu: MenuEntry[];
  /** Computers: the sync circle. */
  avatar?: ReactNode;
  /** Computers: a translation is showing (marked on •••, where Translate is). */
  translateOn?: boolean;
  /** Computers: ••• opens the More card in the right panel's place instead of a drop-down. */
  moreOpen?: boolean;
  onToggleMore?: () => void;
}) {
  const home = useBackupHome(onHome, mobile ? onBackupHome : undefined);
  const hidden = overlay && mobile && focus;
  const keys = useShortcuts();
  const bookmarkLabel = `${bookmarked ? "Remove bookmark" : "Bookmark this page"}${keys ? " (Ctrl+B)" : ""}`;
  // Compact desktop: the tools fold into a ‹ beside •••. Opening them slides the
  // chevron left with them until it's the leftmost tool, where it turns into
  // ›; closing slides it back beside •••, where it turns into ‹ again. A tap
  // on anything else in the bar (or the page) folds them too.
  const [unfolded, setUnfolded] = useState(false);
  // Whether the chevron has reached the end of its slide (it turns there).
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (hidden || !overlay || mobile) setUnfolded(false);
  }, [hidden, overlay, mobile]);
  useEffect(() => {
    if (!overlay || mobile) return;
    const t = window.setTimeout(() => setArrived(unfolded), FOLD_MS);
    return () => window.clearTimeout(t);
  }, [unfolded, overlay, mobile]);
  const tools = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!unfolded || mobile) return;
    const fold = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (tools.current?.contains(target)) return;
      // What the tools opened (a sheet, a panel, a menu) leaves them unfolded.
      if (target?.closest?.(".look-backdrop, .reader-left, .reader-right, .reader-scrim, [role='dialog'], .menu, .popover")) return;
      setUnfolded(false);
    };
    document.addEventListener("pointerdown", fold, true);
    return () => document.removeEventListener("pointerdown", fold, true);
  }, [unfolded, mobile]);
  const contents = (
    <button
      type="button"
      className={`icon-btn${contentsOpen ? " is-on" : ""}`}
      aria-label="Contents"
      title="Contents"
      aria-pressed={contentsOpen}
      onClick={onToggleContents}
    >
      <Icon name="listBullet" size={20} />
    </button>
  );
  const bookmark = (
    <button
      type="button"
      className={`icon-btn${bookmarked ? " is-on" : ""}`}
      aria-label={bookmarkLabel}
      title={bookmarkLabel}
      aria-pressed={bookmarked}
      onClick={onToggleBookmark}
    >
      <Icon name="bookmark" size={20} filled={bookmarked} />
    </button>
  );
  const notes = (
    <button
      type="button"
      className={`icon-btn reader-notes-btn${notesOpen ? " is-on" : ""}`}
      aria-label="Highlights & Notes"
      title="Highlights & Notes"
      aria-pressed={notesOpen}
      onClick={onToggleNotes}
    >
      <Icon name="notePen" size={20} />
      {noteCount > 0 && <span className="dot" aria-hidden />}
    </button>
  );
  const focusToggle = (
    <button
      type="button"
      className="icon-btn reader-focus-toggle"
      aria-label="Focus Mode"
      title={focus ? "Exit Focus Mode" : "Enter Focus Mode"}
      aria-pressed={focus}
      onClick={onToggleFocus}
    >
      <Icon name={overlay ? "info" : "fullscreen"} size={20} />
    </button>
  );
  const more = (
    <span className="reader-more">
      <Menu label="More" trigger={<Icon name="more" size={20} />} items={menu} menuClassName={overlay ? "menu-narrow" : "menu-narrow reader-more-menu"} />
      {/* Computers: Translate lives in •••, so a small mark says a translation is showing. */}
      {!overlay && translateOn && <span className="dot reader-more-dot" aria-label="Translation showing" />}
    </span>
  );
  const readingTools = <>{contents}{textSettings}{translate}{readAloud}{bookmark}{notes}</>;
  if (overlay) {
    return (
      <header
        className={`reader-top${focus ? " reader-top-focus" : ""}${overlay ? " is-overlay" : ""}${hidden ? " is-hidden" : ""}`}
        data-tauri-drag-region
        aria-hidden={hidden || undefined}
        inert={hidden || undefined}
      >
        <div className={`reader-top-row${mobile ? " reader-top-row-mobile" : ""}`} data-tauri-drag-region>
          <button type="button" className="icon-btn reader-home" aria-label="Back to Sanctum" title="Back to Sanctum" {...home}>
            <Icon name="home" size={22} filled />
          </button>
          {mobile ? <div className="reader-top-tools">{readingTools}</div> : <>
            {focusToggle}
            <span className="reader-top-spacer" data-tauri-drag-region />
            <div className="reader-top-fold" ref={tools}>
              <button
                type="button"
                className="icon-btn reader-fold-chevron"
                aria-label={unfolded ? "Hide tools" : "Show tools"}
                title={unfolded ? "Hide tools" : "Show tools"}
                aria-expanded={unfolded}
                onClick={() => setUnfolded((u) => !u)}
              >
                {/* Turns only once it has arrived: › while open (and on the way back), ‹ while closed (and on the way out). */}
                <Icon name={arrived ? "chevronRight" : "chevronLeft"} size={20} />
              </button>
              <div className={`reader-top-tools-slide${unfolded ? " is-open" : ""}`}>
                <div className="reader-top-tools" aria-hidden={!unfolded || undefined} inert={!unfolded || undefined}>
                  {readingTools}
                </div>
              </div>
            </div>
          </>}
          {more}
          {!mobile && <WindowControls />}
        </div>
        {!overlay && <div className="reader-top-name" title={title}>{title}</div>}
      </header>
    );
  }
  const sep = <span className="reader-top-sep" aria-hidden />;
  const keptSep = <span className="reader-top-sep is-kept" aria-hidden />;
  // Computers (embre, 30 December): Home | Focus | Listening, Bookmark … ••• | sync | window.
  // ••• opens the More card where Appearance | Info is; in Focus Mode it's gone.
  const moreCard = onToggleMore ? (
    <span className="reader-more">
      <button
        type="button"
        className={`icon-btn${moreOpen ? " is-on" : ""}`}
        aria-label="More"
        title="More"
        aria-expanded={!!moreOpen}
        onClick={onToggleMore}
      >
        <Icon name="more" size={20} />
      </button>
      {translateOn && <span className="dot reader-more-dot" aria-label="Translation showing" />}
    </span>
  ) : more;
  return (
    <header className={`reader-top${focus ? " reader-top-focus" : ""}`} data-tauri-drag-region>
      <div className="reader-top-row" data-tauri-drag-region>
        <button type="button" className="icon-btn reader-home" aria-label="Back to Sanctum" title="Back to Sanctum" {...home}>
          <Icon name="home" size={22} filled />
        </button>
        {keptSep}
        {focusToggle}
        {sep}
        {readAloud}
        {bookmark}
        <span className="reader-top-spacer" data-tauri-drag-region />
        {!(onToggleMore && focus) && <>{moreCard}{avatar && sep}</>}
        {avatar}
        {!mobile && avatar && keptSep}
        {!mobile && <WindowControls />}
      </div>
      <div className="reader-top-name" data-tauri-drag-region title={title}>{title}</div>
    </header>
  );
}

/** A thin line showing how far through the book, which can be dragged to go anywhere; the chapter, and "Page X of Y". */
export function ReaderBottomBar({
  position,
  fraction,
  chapter,
  title,
  onSeek,
  onLeft,
  onRight,
  rtl = false,
  focus,
  overlay,
  arrows,
  zoom,
  slider = true,
  spread = false,
}: {
  /** Two columns showing: each page's number is under its column, so the line keeps only the chapter. */
  spread?: boolean;
  position: PagePosition | null;
  fraction: number;
  chapter: string | null;
  /** Phones: the book's name, at the bottom left. */
  title: string;
  onSeek: (fraction: number) => void;
  /** The left and right arrows: in a right-to-left book the left one is the next page. */
  onLeft: () => void;
  onRight: () => void;
  /** Right-to-left books: the line fills from the right and the arrows swap names. */
  rtl?: boolean;
  focus: boolean;
  overlay: boolean;
  /** Page-turn arrows: only when pages turn, not when the book scrolls. */
  arrows: boolean;
  /** PDFs and comics: the zoom buttons. */
  zoom?: ReactNode;
  /** The line showing how far through: on phones and iPads, not on computers (embre, 20 November). */
  slider?: boolean;
}) {
  // While dragging, the label shows where you'd land; the book moves on release.
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? fraction;
  const total = position?.total ?? 0;
  const shownPage = dragging !== null && total ? { page: pageAtFraction(dragging, total), total } : position;
  const commit = () => {
    if (dragging !== null) onSeek(dragging);
    setDragging(null);
  };
  const hidden = overlay && focus;
  const leftName = rtl ? "Next page" : "Previous page";
  const rightName = rtl ? "Previous page" : "Next page";
  return (
    <footer
      className={`reader-bottom${focus ? " reader-bottom-focus" : ""}${overlay ? " is-overlay" : ""}${hidden ? " is-hidden" : ""}${zoom ? " has-zoom" : ""}`}
      aria-hidden={hidden || undefined}
      inert={hidden || undefined}
    >
      {slider && <input
        type="range"
        className={`reader-slider${rtl ? " is-rtl" : ""}`}
        dir={rtl ? "rtl" : undefined}
        min={0}
        max={1}
        step={0.0005}
        value={shown}
        style={{ ["--fill" as string]: `${shown * 100}%` }}
        aria-label="Position in book"
        aria-valuetext={shownPage ? `${formatPage(shownPage)}, ${percent(shown)}` : percent(shown)}
        title={percent(shown)}
        onChange={(e) => setDragging(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={() => setDragging(null)}
      />}
      <div className="reader-bottom-row">
        {arrows ? (
          <button type="button" className="icon-btn" aria-label={leftName} title={`${leftName} (←)`} onClick={onLeft}>
            <Icon name="chevronLeft" size={20} />
          </button>
        ) : <span className="reader-bottom-gap" />}
        {overlay ? (
          <>
            <SlidingName text={title} />
            {zoom}
            <ChapterOrPage chapter={chapter} page={shownPage ? formatPage(shownPage) : percent(shown)} />
          </>
        ) : (
          <>
            {/* Only "Page 5 of 622" (embre's pictures, 30 December); a spread has its numbers under its columns. */}
            <div className="reader-bottom-where is-one-line">
              {(!spread || dragging !== null) && <span className="reader-bottom-page">{shownPage ? formatPage(shownPage) : percent(shown)}</span>}
            </div>
            {zoom}
          </>
        )}
        {arrows ? (
          <button type="button" className="icon-btn" aria-label={rightName} title={`${rightName} (→)`} onClick={onRight}>
            <Icon name="chevronRight" size={20} />
          </button>
        ) : <span className="reader-bottom-gap" />}
      </div>
    </footer>
  );
}

const BOTTOM_SHOWS_KEY = "tbv.reader.bottomShows";

/** Phones: the chapter's name, or with a tap "Page X of Y" (remembered); the page when there's no chapter name. */
function ChapterOrPage({ chapter, page }: { chapter: string | null; page: string }) {
  const [showPage, setShowPage] = useState(() => {
    try {
      return localStorage.getItem(BOTTOM_SHOWS_KEY) === "page";
    } catch {
      return false;
    }
  });
  if (!chapter) return <span className="reader-bottom-end">{page}</span>;
  const swap = () =>
    setShowPage((now) => {
      try {
        localStorage.setItem(BOTTOM_SHOWS_KEY, now ? "chapter" : "page");
      } catch {
        /* not remembered */
      }
      return !now;
    });
  return (
    <button type="button" className="reader-bottom-end" aria-label={showPage ? `${page}. Show the chapter` : `${chapter}. Show the page`} onClick={swap}>
      {showPage ? page : chapter}
    </button>
  );
}

/** The book's name, cut short to fit; when it doesn't fit it slides along by itself now and then. */
function SlidingName({ text }: { text: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(0);
  useEffect(() => {
    const outer = box.current;
    const words = inner.current;
    if (!outer || !words || typeof ResizeObserver === "undefined") return;
    const measure = () => setOver(Math.max(0, Math.ceil(words.scrollWidth - outer.clientWidth)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    observer.observe(words);
    return () => observer.disconnect();
  }, [text]);
  return (
    <span ref={box} className={`reader-bottom-name${over > 0 ? " is-sliding" : ""}`} title={text}>
      <span
        ref={inner}
        className="reader-bottom-name-text"
        style={over > 0 ? { ["--slide" as string]: `-${over}px`, ["--slide-time" as string]: `${Math.max(8, 4 + over / 25)}s` } : undefined}
      >
        {text}
      </span>
    </span>
  );
}

/** "Return to previous location", shown after jumping somewhere. */
export function ReturnPill({ jump, onReturn, onDismiss }: { jump: Jump; onReturn: () => void; onDismiss: () => void }) {
  return (
    <div className="return-pill" role="status">
      <button type="button" className="return-pill-go" onClick={onReturn}>
        <Icon name="arrowLeft" size={16} />
        Return to previous location
        {jump.page !== null && <span className="return-pill-from">From page {formatNumber(jump.page)}</span>}
      </button>
      <button type="button" className="icon-btn icon-btn-s" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/** A small panel anchored to a button, closed by clicking elsewhere or Escape. */
export function Popover({
  label,
  trigger,
  children,
  className = "",
  title = label,
  on = false,
  muted = false,
}: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  className?: string;
  /** The button's tooltip, when it says more than the label. */
  title?: string;
  /** Shows the button as on while closed, e.g. while reading aloud. */
  on?: boolean;
  /** Greys the button out for something that can't be used; it still opens to say why. */
  muted?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="menu-root" ref={root}>
      <button
        type="button"
        className={`icon-btn${open || on ? " is-on" : ""}${muted ? " is-muted" : ""}`}
        aria-label={label}
        aria-description={title !== label ? title : undefined}
        title={title}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
      >
        {trigger}
      </button>
      {open && (
        <div className={`menu menu-end popover ${className}`} role="dialog" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

/*
 * iPhones and iPads (embre, 29 December). No bar across the top: in Focus
 * Mode only the book and its page number; a double tap brings the controls.
 * iPhone: a round Home button top left, the page number and slider at the
 * bottom, and a round menu button bottom right. iPad: two floating pills at
 * the top corners (Home and Contents; Appearance, Listening, Bookmark and
 * •••), and the slider along the bottom.
 */

/** Home, held down for the backup book on phones. */
function HomeButton({ onHome, onBackupHome, round = false }: { onHome: () => void; onBackupHome?: () => void; round?: boolean }) {
  const home = useBackupHome(onHome, onBackupHome);
  return (
    <button type="button" className={`icon-btn reader-home${round ? " reader-round" : ""}`} aria-label="Back to Sanctum" title="Back to Sanctum" {...home}>
      <Icon name="home" size={20} />
    </button>
  );
}

/** The top of the page on iPhones (Home) and iPads (two pills); gone in Focus Mode. */
export function TouchTopControls({
  tablet,
  focus,
  onHome,
  onBackupHome,
  contentsOn = false,
  onContents,
  appearanceOn = false,
  onAppearance,
  readAloud,
  bookmarked = false,
  onToggleBookmark,
  menu,
  translateOn = false,
}: {
  tablet: boolean;
  focus: boolean;
  onHome: () => void;
  onBackupHome?: () => void;
  contentsOn?: boolean;
  onContents?: () => void;
  appearanceOn?: boolean;
  onAppearance?: () => void;
  readAloud?: ReactNode;
  bookmarked?: boolean;
  onToggleBookmark?: () => void;
  menu?: MenuEntry[];
  translateOn?: boolean;
}) {
  const hidden = focus;
  return (
    <div className={`reader-touch-top${tablet ? " is-tablet" : ""}${hidden ? " is-hidden" : ""}`} aria-hidden={hidden || undefined} inert={hidden || undefined}>
      {tablet ? (
        <>
          <div className="reader-pill">
            <HomeButton onHome={onHome} onBackupHome={onBackupHome} />
            <button type="button" className={`icon-btn${contentsOn ? " is-on" : ""}`} aria-label="Contents" title="Contents" aria-pressed={contentsOn} onClick={onContents}>
              <Icon name="listBullet" size={20} />
            </button>
          </div>
          <div className="reader-pill">
            <button type="button" className={`icon-btn${appearanceOn ? " is-on" : ""}`} aria-label="Appearance" title="Appearance" aria-pressed={appearanceOn} onClick={onAppearance}>
              <Icon name="sliders" size={20} />
            </button>
            {readAloud}
            <button type="button" className={`icon-btn${bookmarked ? " is-on" : ""}`} aria-label={bookmarked ? "Remove bookmark" : "Bookmark this page"} title={bookmarked ? "Remove bookmark" : "Bookmark this page"} aria-pressed={bookmarked} onClick={onToggleBookmark}>
              <Icon name="bookmark" size={20} filled={bookmarked} />
            </button>
            <span className="reader-more">
              <Menu label="More" trigger={<Icon name="more" size={20} />} items={menu ?? []} menuClassName="menu-narrow reader-more-menu" />
              {translateOn && <span className="dot reader-more-dot" aria-label="Translation showing" />}
            </span>
          </div>
        </>
      ) : (
        <HomeButton onHome={onHome} onBackupHome={onBackupHome} round />
      )}
    </div>
  );
}

/** What's on each column of a two-page spread: its page number, and where the column's foot is on screen. */
export interface ColumnPage {
  page: number;
  /** The middle of the column, across, in the reader's own pixels. */
  x: number;
  /** The middle of the column's foot, down, in the reader's own pixels. */
  y: number;
  /** Nothing on this column (a chapter ended on the one before): no number. */
  empty?: boolean;
}

/**
 * A two-page spread: each page's number centred under its own column
 * (embre, 29 December), on computers, iPads and phones alike. Held a little
 * higher while the slider shows on iPhones and iPads.
 */
export function ColumnPageNumbers({ columns, total, lifted }: { columns: ColumnPage[]; total: number; lifted: boolean }) {
  if (columns.length < 2) return null;
  return (
    <div className={`reader-column-pages${lifted ? " is-lifted" : ""}`} aria-hidden>
      {columns.map((c, i) => c.empty ? null : (
        <span key={i} className="reader-column-page" style={lifted ? { left: `${c.x}px` } : { left: `${c.x}px`, top: `${c.y}px` }}>
          Page {formatNumber(c.page)} of {formatNumber(total)}
        </span>
      ))}
    </div>
  );
}

/**
 * The bottom of the page on iPhones and iPads. Focus Mode: the page number
 * alone, centred. Otherwise the slider along the bottom; on an iPad the
 * page turn buttons sit at its ends and the number moves to its right end,
 * on an iPhone the number stays centred over it beside the menu button.
 * A two-page spread has its numbers under its columns instead.
 */
export function TouchBottom({
  tablet,
  focus,
  position,
  fraction,
  onSeek,
  onLeft,
  onRight,
  rtl = false,
  arrows,
  spread,
  menuButton,
}: {
  tablet: boolean;
  focus: boolean;
  position: PagePosition | null;
  fraction: number;
  onSeek: (fraction: number) => void;
  onLeft: () => void;
  onRight: () => void;
  rtl?: boolean;
  /** Page turn buttons: iPads, only when pages turn. */
  arrows: boolean;
  /** Two columns showing: their numbers are under them, not here. */
  spread: boolean;
  /** iPhones: the round menu button, bottom right. */
  menuButton?: ReactNode;
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? fraction;
  const total = position?.total ?? 0;
  const shownPage = dragging !== null && total ? { page: pageAtFraction(dragging, total), total } : position;
  const commit = () => {
    if (dragging !== null) onSeek(dragging);
    setDragging(null);
  };
  const label = shownPage ? formatPage(shownPage) : percent(shown);
  // While dragging over a spread, where you'd land shows in place of the column numbers.
  const showNumber = !spread || dragging !== null;
  const leftName = rtl ? "Next page" : "Previous page";
  const rightName = rtl ? "Previous page" : "Next page";
  if (focus) {
    return showNumber ? <div className="reader-touch-focus-page" aria-live="off">{label}</div> : null;
  }
  const slider = (
    <input
      type="range"
      className={`reader-slider${rtl ? " is-rtl" : ""}`}
      dir={rtl ? "rtl" : undefined}
      min={0}
      max={1}
      step={0.0005}
      value={shown}
      style={{ ["--fill" as string]: `${shown * 100}%` }}
      aria-label="Position in book"
      aria-valuetext={shownPage ? `${formatPage(shownPage)}, ${percent(shown)}` : percent(shown)}
      onChange={(e) => setDragging(Number(e.target.value))}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={() => setDragging(null)}
    />
  );
  if (!tablet) {
    return (
      <footer className="reader-touch-bottom is-phone">
        <div className="reader-touch-row">
          <span className="reader-touch-page">{showNumber ? label : ""}</span>
          {menuButton}
        </div>
        {slider}
      </footer>
    );
  }
  return (
    <footer className="reader-touch-bottom is-tablet">
      {arrows && (
        <button type="button" className="icon-btn reader-round" aria-label={leftName} title={leftName} onClick={onLeft}>
          <Icon name="chevronLeft" size={18} />
        </button>
      )}
      {slider}
      {showNumber && <span className="reader-touch-page">{label}</span>}
      {arrows && (
        <button type="button" className="icon-btn reader-round" aria-label={rightName} title={rightName} onClick={onRight}>
          <Icon name="chevronRight" size={18} />
        </button>
      )}
    </footer>
  );
}

/** One row of the iPhone reader menu: icon, name, a small note, and an arrow. */
interface PhoneMenuRow {
  label: string;
  icon: ReactNode;
  note?: string;
  onSelect: () => void;
}

/**
 * The iPhone reader menu (embre, 29 December): a round button bottom right
 * that turns into an X, opening a small card. Contents, Search and Bookmark
 * along the top; Appearance, Listening, Translate, Info and More below. More
 * opens inside the card, with the things done less often.
 */
export function PhoneReaderMenu({
  open,
  onOpenChange,
  bookmarked,
  onContents,
  onSearch,
  onToggleBookmark,
  rows,
  more,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookmarked: boolean;
  onContents: () => void;
  onSearch: () => void;
  onToggleBookmark: () => void;
  rows: PhoneMenuRow[];
  more: MenuEntry[];
}) {
  const [inMore, setInMore] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) setInMore(false);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !root.current?.contains(e.target as Node)) onOpenChange(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open, onOpenChange]);
  const pick = (run: () => void) => () => {
    onOpenChange(false);
    run();
  };
  const moreItems = more.filter((m): m is MenuItem => typeof m === "object" && "label" in m);
  return (
    <div className="reader-phone-menu" ref={root}>
      {open && (
        <div className="reader-phone-card" role="menu" aria-label={inMore ? "More" : "Reader menu"}>
          {inMore ? (
            <>
              <button type="button" className="reader-phone-back" onClick={() => setInMore(false)}>
                <Icon name="chevronLeft" size={18} />
                More
              </button>
              {moreItems.map((m) => (
                <button key={m.label} type="button" role="menuitem" className="reader-phone-row" disabled={m.disabled} onClick={pick(() => m.onSelect?.())}>
                  <span className="reader-phone-row-icon" aria-hidden>{m.icon && <Icon name={m.icon} size={20} />}</span>
                  <span className="reader-phone-row-label">{m.label}</span>
                  {m.hint && <span className="reader-phone-row-note">{m.hint}</span>}
                </button>
              ))}
            </>
          ) : (
            <>
              <div className="reader-phone-tools">
                <button type="button" role="menuitem" onClick={pick(onContents)}>
                  <Icon name="listBullet" size={22} />
                  <span>Contents</span>
                </button>
                <button type="button" role="menuitem" onClick={pick(onSearch)}>
                  <Icon name="search" size={22} />
                  <span>Search</span>
                </button>
                <button type="button" role="menuitem" aria-pressed={bookmarked} className={bookmarked ? "is-on" : undefined} onClick={pick(onToggleBookmark)}>
                  <Icon name="bookmark" size={22} filled={bookmarked} />
                  <span>Bookmark</span>
                </button>
              </div>
              {rows.map((r) => (
                <button key={r.label} type="button" role="menuitem" className="reader-phone-row" onClick={pick(r.onSelect)}>
                  <span className="reader-phone-row-icon" aria-hidden>{r.icon}</span>
                  <span className="reader-phone-row-label">{r.label}</span>
                  {r.note && <span className="reader-phone-row-note">{r.note}</span>}
                  <Icon name="chevronRight" size={18} />
                </button>
              ))}
              <button type="button" role="menuitem" className="reader-phone-row" onClick={() => setInMore(true)}>
                <span className="reader-phone-row-icon" aria-hidden><Icon name="more" size={20} /></span>
                <span className="reader-phone-row-label">More</span>
                <Icon name="chevronRight" size={18} />
              </button>
            </>
          )}
        </div>
      )}
      <button
        type="button"
        className={`icon-btn reader-round reader-phone-menu-btn${open ? " is-open" : ""}`}
        aria-label={open ? "Close menu" : "Reader menu"}
        title={open ? "Close menu" : "Reader menu"}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => onOpenChange(!open)}
      >
        <Icon name={open ? "close" : "listBullet"} size={20} />
      </button>
    </div>
  );
}
