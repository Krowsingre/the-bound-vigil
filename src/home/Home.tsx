import { libraryReadTicket } from "../lib/libraryRevision";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import type { CollectionRef, HomeViewModel, SmartKind } from "../api/types";
import { startupStep } from "../splash/startup";
import { useToast } from "../components/Toast";
import { Icon } from "../components/Icon";
import { SectionFold } from "./Section";
import { greeting } from "../lib/format";
import type { LibraryView } from "../library/libraryView";
import type { Route } from "../shell/routes";
import { useNarrow } from "../lib/useNarrow";
import { makeBookActions } from "./bookActions";
import { DesktopReadingRoom } from "./DesktopReadingRoom";
import { MobileReadingRoom } from "./MobileReadingRoom";
import { SanctumDiscover } from "./SanctumDiscover";
import { InProgress } from "./InProgress";
import { PersonalActivity } from "./PersonalActivity";
import { ReadingGoalControl } from "./ReadingGoal";
import { RandomReading } from "./RandomReading";
import { RecentlyAdded } from "./RecentlyAdded";
import { QuickLinks } from "./QuickLinks";
import { ResumeHero } from "./ResumeHero";
import { SuggestedReading } from "./SuggestedReading";
import { SeriesNewsRow } from "./SeriesNewsRow";
import { useLiveSeriesNews } from "../library/seriesCheck";
import { openInDiscover } from "../browse/discoverQueue";
import { useAppSettings } from "../settings/appSettings";

import { replaceBackupSlot, type BackupSwap } from "../reader/backupBook";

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
  backupSwap,
  onOpenCompendium,
  onOpenSeriesNews,
  onOpenWatchNews,
  onOpenCollection,
}: {
  refreshKey: number;
  onNavigate: (route: Route) => void;
  onOpenSeries?: (name: string) => void;
  onOpenLibrary: (view?: Partial<LibraryView>) => void;
  onImportBooks: () => void;
  onImportFolder: () => void;
  onLoaded?: (home: HomeViewModel) => void;
  onOpenBook: (bookId: string) => void;
  backupSwap?: BackupSwap | null;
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
  const toast = useToast();
  // A phone's top bar holds the reading goal in the search box's place.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setHeaderSlot(narrow ? document.getElementById("header-page-start") : null), [narrow]);

  useEffect(() => {
    let current = true;
    const fresh = libraryReadTicket();
    api.getHome().then(
      (home) => {
        if (!current || !fresh()) return;
        setLoad({ state: "ready", home });
        onLoaded?.(home);
      },
      (e: unknown) => current && fresh() && setLoad({ state: "error", message: String(e) }),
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
    <ReadingGoalControl goal={home.readingGoal ?? null} finishedDates={home.finishedDates ?? []} compact={narrow} popover={!narrow} onChanged={() => setReload((n) => n + 1)} />
  );
  const seriesNews = <SeriesNewsRow onOpenSeries={onOpenSeries ?? ((name) => onOpenLibrary({ tab: "all", series: [name], sort: "series" }))} onViewAll={onOpenSeriesNews} />;
  const recent = <RecentlyAdded books={home.recentlyAdded} limit={5} actions={actions} onOpenSeries={onOpenSeries ?? openLibrary} onViewAll={() => onOpenCompendium("recently_added")} menus={!narrow} />;
  const inProgress = !activityHidden && <InProgress books={replaceBackupSlot(home.inProgress, backupSwap).slice(0, narrow ? 4 : 3)} actions={actions} onViewAll={() => onOpenCompendium("in_progress")} list />;
  const hero = !activityHidden && <ResumeHero readingRoom subheading={!narrow} book={home.resumeBook} actions={actions} onOpenLibrary={openLibrary} refresh={refreshKey + reload} />;
  const sigils = <QuickLinks compact mobile={narrow} refreshKey={refreshKey} onNavigate={onNavigate} onOpenBook={onOpenBook} onOpenCollection={onOpenCollection} />;
  const discover = (
    <SanctumDiscover
      mobileSigils={narrow ? sigils : undefined}
      random={(toolbar) => <RandomReading desktop inDiscover toolbar={toolbar} refreshKey={refreshKey + reload} onOpenBook={onOpenBook} />}
      suggested={narrow ? <SuggestedReading inDiscover limit={5} shelves={home.suggested ?? []} readAuthors={home.readAuthors ?? []} actions={actions} onNavigate={onNavigate} /> : undefined}
      onOpenLink={openLink}
      onViewAll={onOpenWatchNews}
    />
  );
  if (!narrow) return <DesktopReadingRoom hero={hero} goal={goal} recent={recent} progress={inProgress} discover={discover} sigils={sigils} />;
  return (
    <>
      {goal && headerSlot && createPortal(goal, headerSlot)}
      <MobileReadingRoom
        hero={hero}
        progress={inProgress}
        recent={recent}
        discover={discover}
        activity={activity}
        missing={missingCount > 0 && <SanctumFold id="phone-missing">{seriesNews}</SanctumFold>}
      />
    </>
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
 * One of Sanctum's rows that folds (embre, 5 December: no bar
 * above it): the cards' own titles fold it, and the cards in the row fold and
 * open together. Open or closed is remembered on this device; closed at first.
 */
function SanctumFold({ id, children }: { id: string; children: ReactNode }) {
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
  return (
    <SectionFold.Provider value={{ open, toggle }}>
      <div className={`home-fold-body home-fold-${id}${open ? " is-open" : " is-folded"}`}>{children}</div>
    </SectionFold.Provider>
  );
}
