import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import type { CollectionRef, HomeViewModel, SmartKind } from "../api/types";
import { startupStep } from "../splash/startup";
import { useToast } from "../components/Toast";
import { Icon } from "../components/Icon";
import { greeting } from "../lib/format";
import type { LibraryView } from "../library/libraryView";
import type { Route } from "../shell/routes";
import { useNarrow } from "../lib/useNarrow";
import { makeBookActions } from "./bookActions";
import { CompendiumRow } from "./CompendiumRow";
import { InProgress } from "./InProgress";
import { PersonalActivity } from "./PersonalActivity";
import { ReadingGoalControl } from "./ReadingGoal";
import { RecentlyAdded } from "./RecentlyAdded";
import { QuickLinks } from "./QuickLinks";
import { ResumeHero } from "./ResumeHero";
import { SuggestedReading } from "./SuggestedReading";
import { SeriesNewsRow } from "./SeriesNewsRow";
import { WatchNewsRow } from "./WatchNewsRow";
import { useLiveSeriesNews } from "../library/seriesCheck";
import { useWatch } from "../library/watchList";
import { openInDiscover } from "../browse/discoverQueue";
import { useAppSettings } from "../settings/appSettings";

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; home: HomeViewModel };

export function Home({
  refreshKey,
  onNavigate,
  onOpenLibrary,
  onOpenSeries,
  onImportBooks,
  onImportFolder,
  onLoaded,
  onOpenBook,
  onOpenCompendium,
  onOpenSeriesNews,
  onOpenWatchNews,
  onOpenCollection,
  onOpenRef,
}: {
  refreshKey: number;
  onNavigate: (route: Route) => void;
  onOpenSeries?: (name: string) => void;
  onOpenLibrary: (view?: Partial<LibraryView>) => void;
  onImportBooks: () => void;
  onImportFolder: () => void;
  onLoaded?: (home: HomeViewModel) => void;
  onOpenBook: (bookId: string) => void;
  /** Opens one of the smart compendiums, for "View all". */
  onOpenCompendium: (kind: SmartKind) => void;
  /** The New in your series smart compendium. */
  onOpenSeriesNews?: () => void;
  onOpenWatchNews?: () => void;
  /** Opens one of your collections. */
  onOpenCollection: (id: string) => void;
  /** Opens any compendium, such as another device's. */
  onOpenRef?: (ref: CollectionRef) => void;
}) {
  const narrow = useNarrow();
  // Privacy mode › Hide reading activity: what you are reading, how far, and the numbers (embre, 27 November).
  const activityHidden = useAppSettings().settings.privacy.hideActivity;
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reload, setReload] = useState(0);
  // For the folded rows' bars: how many books each half holds.
  const missingCount = useLiveSeriesNews().shown.length;
  const comingCount = useWatch().news.length;
  const toast = useToast();
  // A phone's top bar holds the reading goal in the search box's place.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setHeaderSlot(narrow ? document.getElementById("header-page-start") : null), [narrow]);

  useEffect(() => {
    let current = true;
    api.getHome().then(
      (home) => {
        if (!current) return;
        setLoad({ state: "ready", home });
        onLoaded?.(home);
      },
      (e: unknown) => current && setLoad({ state: "error", message: String(e) }),
    );
    return () => {
      current = false;
    };
  }, [refreshKey, reload, onLoaded]);

  // The first screen is drawn: the splash can go once covers and fonts are in.
  useEffect(() => {
    if (load.state === "loading") return;
    startupStep("library");
    startupStep("sanctum");
  }, [load.state]);

  const actions = makeBookActions(api, toast, () => setReload((n) => n + 1), onOpenBook);
  const openLibrary = useCallback(() => onOpenLibrary({ tab: "all" }), [onOpenLibrary]);
  // A watched author's new book: its page, in a new Discover tab.
  const openLink = (url: string) => {
    onNavigate("catalogs");
    openInDiscover(url);
  };

  if (load.state === "loading") return <div className="home home-loading" aria-busy="true" aria-label="Loading your library" />;
  if (load.state === "error")
    return (
      <div className="home home-error" role="alert">
        <h1>Your library couldn't be loaded</h1>
        <p className="muted">{load.message}</p>
        <button type="button" className="btn btn-primary" onClick={() => setReload((n) => n + 1)}>
          Try again
        </button>
      </div>
    );

  const { home } = load;
  if (home.libraryCounts.total === 0) {
    return (
      <div className="home">
        <section className="welcome" aria-labelledby="welcome-title">
          <p className="eyebrow">{greeting()}</p>
          <h1 id="welcome-title" className="hero-title">
            Your library is empty
          </h1>
          <p className="hero-synopsis">
            Add books you already have. TBV keeps its own copy in its library folder and never changes your original files.
          </p>
          <div className="hero-actions">
            <button type="button" className="btn btn-primary btn-large" onClick={onImportBooks}>
              <Icon name="importFile" size={16} /> Import books
            </button>
            <button type="button" className="btn btn-quiet btn-large" onClick={onImportFolder}>
              <Icon name="folder" size={16} /> Import a folder
            </button>
            <button type="button" className="btn btn-quiet btn-large" onClick={() => onNavigate("sync")}>
              <Icon name="link" size={16} /> Join an existing library
            </button>
          </div>
          <p className="muted welcome-hint">You can also drag book files anywhere into this window. EPUB, PDF, Kindle (MOBI, AZW3), comics (CBZ), FB2, TXT and Word (DOCX, DOC) are accepted.</p>
        </section>
      </div>
    );
  }

  const activity = !activityHidden && (
    <PersonalActivity archive={home.archiveCounts} resonance={home.resonanceCounts} refreshKey={refreshKey} foldable={narrow} />
  );
  const goal = !activityHidden && (
    <ReadingGoalControl goal={home.readingGoal ?? null} finishedDates={home.finishedDates ?? []} compact={narrow} onChanged={() => setReload((n) => n + 1)} />
  );
  const seriesNews = <SeriesNewsRow onOpenSeries={onOpenSeries ?? ((name) => onOpenLibrary({ tab: "all", series: [name] }))} onViewAll={onOpenSeriesNews} />;
  const recent = <RecentlyAdded books={home.recentlyAdded} actions={actions} onOpenSeries={onOpenSeries ?? openLibrary} onViewAll={() => onOpenCompendium("recently_added")} menus={!narrow} />;
  const inProgress = !activityHidden && <InProgress books={home.inProgress} actions={actions} onViewAll={() => onOpenCompendium("in_progress")} list />;
  const sigils = <QuickLinks refreshKey={refreshKey} onNavigate={onNavigate} onOpenBook={onOpenBook} onOpenCollection={onOpenCollection} />;

  // On a computer: cards in rows, as in embre's pictures; the reading goal is a strip
  // above Recently added, In progress and Sigils (30 November).
  if (!narrow)
    return (
      <div className="home home-desk">
        {!activityHidden && <ResumeHero book={home.resumeBook} actions={actions} onOpenLibrary={openLibrary} refresh={refreshKey + reload} />}
        {activity}
        {goal && <div className="home-goal">{goal}</div>}
        {recent}
        {inProgress}
        {sigils}
        {/* Suggested reading with the Compendium, one row that folds (embre, 4 December). */}
        <SanctumFold id="suggested" names={[{ name: "Suggested reading" }, { name: "Compendium" }]}>
          <SuggestedReading shelves={home.suggested ?? []} readAuthors={home.readAuthors ?? []} actions={actions} onNavigate={onNavigate} />
          <CompendiumRow refreshKey={refreshKey} onOpenCollection={onOpenCollection} onOpenCompendium={onOpenCompendium} onOpenRef={onOpenRef} onViewAll={() => onNavigate("collections")} />
        </SanctumFold>
        {/* A stripe under Suggested reading and Compendium (embre, 2 December), split
            with the watch news (embre, 3 December); either one alone takes it all.
            It folds as one row too (embre, 4 December). */}
        {(missingCount > 0 || comingCount > 0) && (
          <SanctumFold
            id="news"
            names={[
              ...(missingCount ? [{ name: "Missing from your library", count: missingCount }] : []),
              ...(comingCount ? [{ name: "Coming soon", count: comingCount }] : []),
            ]}
          >
            <div className="home-news-split">
              {seriesNews}
              <WatchNewsRow onOpenLink={openLink} onViewAll={onOpenWatchNews} />
            </div>
          </SanctumFold>
        )}
      </div>
    );

  // A phone (embre's picture, 30 November): the goal in the top bar, then cards, with
  // Recently added and In progress side by side, Sigils in a strip under them, and
  // Personal Activity last, folded (embre, 30 November).
  return (
    <div className="home home-phone">
      {goal && headerSlot && createPortal(goal, headerSlot)}
      {!activityHidden && <ResumeHero book={home.resumeBook} actions={actions} onOpenLibrary={openLibrary} refresh={refreshKey + reload} />}
      <div className="home-trio">
        {recent}
        {inProgress}
      </div>
      <div className="home-sigils">{sigils}</div>
      {seriesNews}
      <WatchNewsRow onOpenLink={openLink} onViewAll={onOpenWatchNews} />
      {activity}
    </div>
  );
}

const FOLDS_KEY = "tbv.sanctum.folds";

function foldsOpen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(FOLDS_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

/**
 * One of Sanctum's rows on a computer, folded to a bar that names what's in it
 * until opened (embre, 4 December: closed at first). Open or closed is kept on
 * this computer.
 */
function SanctumFold({ id, names, children }: { id: string; names: { name: string; count?: number }[]; children: ReactNode }) {
  const [open, setOpen] = useState(() => foldsOpen()[id] ?? false);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(FOLDS_KEY, JSON.stringify({ ...foldsOpen(), [id]: next }));
    } catch {
      // Not kept: it opens closed next time.
    }
  };
  const bodyId = `sanctum-fold-${id}`;
  return (
    <div className={`home-fold${open ? " is-open" : ""}`}>
      <button type="button" className="home-fold-head" aria-expanded={open} aria-controls={bodyId} onClick={toggle} title={open ? "Fold this row" : "Show this row"}>
        <Icon name="chevronRight" size={16} />
        <span className="home-fold-names">
          {names.map((n) => (
            <span key={n.name} className="section-title">
              {n.name}
              {n.count !== undefined && <span className="home-fold-count">{n.count}</span>}
            </span>
          ))}
        </span>
      </button>
      {open && (
        <div id={bodyId} className="home-fold-body">
          {children}
        </div>
      )}
    </div>
  );
}
