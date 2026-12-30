import { createElement } from "react";
import { StarRating } from "../components/StarRating";
import type { ShowToast } from "../components/Toast";
import { offerFinishedDownloadRemoval } from "../library/FinishedDownloadPrompt";
import { caseMenu } from "../components/menuCase";
import type { AudioType, BookPreview } from "../api/types";
import { askAddToCollection } from "../collections/AddToCollection";
import { holdForMenu, type BookMenuContent } from "../components/ContextMenu";
import type { MenuEntry, MenuItem } from "../components/Menu";
import { askAlbum, askEditDetails, askFetchDetails, canShowBeside, showBookDetails, showBookDetailsBeside, showInLibrary } from "../details/openDetails";
import { askSendToEreader } from "../ereaders/SendToEreader";
import { askOathkin } from "../library/SendToOathkin";
import { askSendWithLocalSend, canSendWithLocalSend } from "../localsend/SendWithLocalSend";
import { askDeleteBook, askDeleteIgnored } from "../library/BookDialogs";
import { cueAudiobook, playAudiobook } from "../audio/player";
import { askPair } from "../audio/LinkEbook";
import { isAudio, kindOf } from "../lib/queryBooks";
import { isIPhoneNow } from "../lib/useNarrow";
import { UP_NEXT_FULL } from "../library/shelfLimits";
import { bookTopKey, favouritesChanged, isTopFive, setTopFive } from "../library/favourites";
import { askUpNextReplacement } from "../library/UpNextReplacement";
import { NO_FILTERS } from "../library/libraryView";
import { isWeb } from "../api";
import { bookDownload, isDownloading, tracked, wasStopped } from "../library/cloudDownloads";
import { watchMenu } from "../library/watchList";
import { blockMenu } from "../library/blockedAuthors";
import { askHide } from "../library/hidden";
import { authorFilterOf } from "../library/AuthorPeople";
import { canTranslate, translateInBackground } from "../reader/translateInBackground";

/** The PWA transfer controls are hidden while the PWA is disabled. */
export const phoneChoiceShown = () => false;

export interface BookActions {
  open: (book: BookPreview) => void;
  setStatus: (book: BookPreview, status: BookPreview["status"]) => void;
  setFavorite: (book: BookPreview, favorite: boolean) => void;
  /** Marks a favourite as one of the Top five, or takes it out. */
  setTopFive?: (book: BookPreview, top: boolean) => void;
  setWantToRead: (book: BookPreview, want: boolean) => void;
  setAudioType?: (book: BookPreview, kind: AudioType | null) => void;
  setRating: (book: BookPreview, rating: number | null) => void;
  /** Pins it to the top of the Archive, or unpins it. */
  setPinned?: (book: BookPreview, pinned: boolean) => void;
  /** Fetches a cloud-only book onto this device. */
  download?: (book: BookPreview) => void;
  /** Translates the book in the background, so it opens translated. */
  translate?: (book: BookPreview) => void;
  /** Send to Oathkin: iCloud carries the books to the one chosen. */
  sendToFriend?: (books: BookPreview[]) => void;
  /** Stops the book's download while it's coming down. */
  stopDownload?: (book: BookPreview) => void;
  /** Removes the copy here, keeping the one in the cloud. */
  removeDownload?: (book: BookPreview) => void;
  /** On a computer: chooses books for the phone. On the phone: asks the computer to send them. */
  setPhoneWanted?: (books: BookPreview[], wanted: boolean) => void;
  /** Set when the books are shown inside one of the user's collections. */
  removeFromCollection?: { name: string; remove: (book: BookPreview) => void };
  /** Inside a compendium (embre, 11 December): Set as compendium cover › Cover 1, 2 or 3. */
  compendiumCover?: { place: (book: BookPreview, slot: number) => void; slotOf: (book: BookPreview) => number | null };
  /**
   * The books this one is edited among, when it's one of several chosen or in an
   * open series stack: Edit details then steps through them (embre, 2 December).
   * Read again at every step, so deleted or filtered-out books drop out (4 December).
   */
  editAround?: (book: BookPreview) => (() => BookPreview[]) | undefined;
  /** Hides the book: out of every list and count, into the locked Hidden collection. */
  hide?: (book: BookPreview) => void;
  /** Set inside the Hidden collection: brings the book back. */
  unhide?: (book: BookPreview) => void;
}

/** The "…" menu for a book, and its right-click menu. */
/** The menu item that opens an item's page: a song isn't a book (embre, 20 November). */
/** Showing an audio item's series or author opens Resonance on that item's own tab. */
const audioTab = (book: BookPreview): { audioType?: AudioType } =>
  isAudio(book.format) ? { audioType: book.audioType ?? "audiobook" } : {};

export function detailsLabel(book: BookPreview): string {
  // Every item's page is View info (embre, 3 December).
  void book;
  return "View info";
}

/**
 * The "…" menu for a book, and its right-click menu, on every device (embre, 3 December):
 * open it, view or edit its info, rate it; organize it; look it up; then hide, ignore or
 * delete it. Select, Find alike and Tags aren't here.
 */
export function bookMenuParts(book: BookPreview, actions: BookActions, around?: BookPreview[] | (() => BookPreview[])) {
  // Edit info and Find info online step with Previous and Next through the list the book
  // is shown in, wherever that is: the page's own choice (the books selected, an open
  // stack) first, else the list itself (embre, 3 December: the same everywhere).
  // Read live where the page can (the Archive): a list kept up as books change.
  const among = () => actions.editAround?.(book) ?? around;
  const audio = isAudio(book.format);
  const types: [AudioType, string][] = [["audiobook", "Audiobook"], ["podcast", "Podcast"], ["music", "Music"], ["other", "Other"]];
  /** One of Add to's places: ticked when the book is there, and choosing it again takes it out. */
  const toggle = (label: string, on: boolean, set: (on: boolean) => void): MenuEntry =>
    ({ label, icon: on ? "check" : undefined, hint: on ? "Take out" : undefined, onSelect: () => set(!on) });
  const goTo: MenuEntry[] = [
    ...(book.series
      ? [{
          label: book.audioType === "music" ? "Album" : "Series",
          onSelect: () => showInLibrary(kindOf(book.format), { ...NO_FILTERS, ...audioTab(book), tab: "all", series: [book.series!], sort: "series" }),
        }]
      : []),
    ...(book.authors.length
      ? [{
          label: book.authors.length > 1 ? `Author (${book.authors[0]})` : "Author",
          // Only the person this book means, when people with the name are told apart (embre, 4 December).
          onSelect: () =>
            void authorFilterOf(book, book.authors[0]).then((author) =>
              showInLibrary(kindOf(book.format), { ...NO_FILTERS, ...audioTab(book), tab: "all", authors: [author] }),
            ),
        }]
      : []),
  ];
  const share: MenuEntry[] = [
    ...(audio ? [] : [{ label: "Send to e-reader…", icon: "ereader" as const, onSelect: () => askSendToEreader([book]) }]),
    ...(canSendWithLocalSend ? [{ label: "Share with Grimoire…", icon: "upload" as const, onSelect: () => askSendWithLocalSend([book]) }] : []),
    ...(actions.sendToFriend ? [{ label: "Share to Oathkin…", icon: "person" as const, onSelect: () => actions.sendToFriend?.([book]) }] : []),
    ...(!isWeb && actions.setPhoneWanted && phoneChoiceShown()
      ? [book.phoneWanted
          ? { label: "Stop sharing", icon: "cloudOff" as const, onSelect: () => actions.setPhoneWanted?.([book], false) }
          : { label: "Send to device", icon: "upload" as const, onSelect: () => actions.setPhoneWanted?.([book], true) }]
      : []),
  ];
  const ignore = isWeb ? null : blockMenu(book, (name) => askDeleteIgnored(book, name));
  const watching = watchMenu(book);
  const edit: MenuItem = { label: "Edit info", icon: "edit", onSelect: () => askEditDetails([book], undefined, among()) };
  const pair: MenuItem = {
    label: audio ? "Pair with an ebook or document…" : "Pair with audiobook…",
    icon: "headphones", onSelect: () => askPair(book),
  };
  const split: MenuItem | null = canShowBeside()
    ? { label: "Split screen", icon: "splitScreen", onSelect: () => showBookDetailsBeside(book.id) }
    : null;
  const translate: MenuItem | null = !audio && actions.translate && canTranslate(book)
    ? { label: "Translate", icon: "translate", onSelect: () => actions.translate?.(book) }
    : null;
  const ungroup: MenuItem | null = book.audioType === "music" && book.series
    ? { label: "Take out of its album", icon: "close", onSelect: () => askAlbum([book], true) }
    : null;
  const hideItem: MenuItem | null = actions.unhide
    ? { label: "Unhide", icon: "eye", onSelect: () => actions.unhide?.(book) }
    : actions.hide ? { label: "Hide", icon: "eyeOff", onSelect: () => actions.hide?.(book) } : null;
  // Hide sits inside Watch, at its foot (embre, 30 December); on its own only where
  // watching isn't offered.
  const watch = withHide(watching, hideItem);
  const hide = watch === watching ? hideItem : null;
  // Rate Book: at the foot of the menu, with Pin and Download (embre, 30 December).
  const rate = rateHeading("Rate Book", book.rating, (r) => actions.setRating(book, r));
  const audioType: MenuItem | null = audio && actions.setAudioType
    ? { label: "Audio type", submenu: types.map(([kind, label]) => ({
        label, icon: (book.audioType ?? "audiobook") === kind ? "check" : undefined, onSelect: () => actions.setAudioType?.(book, kind),
      })) }
    : null;
  const open: MenuItem = audio
    ? { label: "Listen", icon: "play", onSelect: () => playAudiobook(book.id) }
    : { label: "Read", icon: "bookOpen", onSelect: () => actions.open(book) };
  const info: MenuItem = { label: "View info", icon: "info", onSelect: () => showBookDetails(book.id, among()) };
  const organize: MenuEntry[] = [
    markAs(book, actions),
    { label: "Add to", icon: "collections", submenu: [
      toggle("Favourites", book.favorite, (on) => actions.setFavorite(book, on)),
      toggle("Queue Shelf", book.wantToRead, (on) => actions.setWantToRead(book, on)),
      ...(book.favorite && actions.setTopFive
        ? [toggle("Top five", isTopFive(bookTopKey(book.id)), (on) => actions.setTopFive!(book, on))]
        : []),
      { label: "Collection…", onSelect: () => askAddToCollection(book) },
      ...(actions.removeFromCollection
        ? [{ label: `Take out of ${actions.removeFromCollection.name}`, onSelect: () => actions.removeFromCollection?.remove(book) }]
        : []),
    ] },
    ...(actions.compendiumCover
      ? [{
          label: "Set as compendium cover",
          icon: "image" as const,
          // Cover 1 is the one Sanctum and the Bookshelf show.
          submenu: [0, 1, 2].map((slot): MenuItem => ({
            label: slot === 0 ? "Cover 1 (Sanctum)" : `Cover ${slot + 1}`,
            checked: actions.compendiumCover?.slotOf(book) === slot,
            onSelect: () => actions.compendiumCover?.place(book, slot),
          })),
        }]
      : []),
  ];
  const sharing: MenuItem | null = share.length ? { label: "Share", icon: "share", submenu: share } : null;
  // Called Search on an iPhone (embre's picture, 30 December).
  const go: MenuItem | null = goTo.length
    ? isIPhoneNow() ? { label: "Search", icon: "search", submenu: goTo } : { label: "Go to", icon: "arrowRight", submenu: goTo }
    : null;
  const download = downloadItem(book, actions);
  const remove: MenuItem = { label: "Delete…", icon: "trash", danger: true, onSelect: () => askDeleteBook(book) };
  // One item, right above Download and Delete (embre, 28 December).
  const pin: MenuItem | null = actions.setPinned
    ? { label: book.pinnedAt ? "Unpin Book" : "Pin Book", icon: "pin", onSelect: () => actions.setPinned?.(book, !book.pinnedAt) }
    : null;
  const fetch: MenuItem = { label: "Find info online…", icon: "search", onSelect: () => askFetchDetails(book, undefined, among()) };
  return { edit, fetch, pair, split, translate, ungroup, hide, hideItem, rate, audioType, open, info, organize, sharing, go, watch, ignore, pin, download, remove };
}

export function bookMenu(book: BookPreview, actions: BookActions, around?: BookPreview[] | (() => BookPreview[]), extras: MenuEntry[] = []): BookMenuContent {
  const p = bookMenuParts(book, actions, around);
  const present = <T,>(entries: (T | null)[]): T[] => entries.filter((entry): entry is T => entry !== null);
  // Translate and Pair sit together under Reading tools, opened like Share (embre, 10 December).
  const tools = present<MenuEntry>([p.translate, p.pair]);
  const more: MenuItem | null = tools.length ? { label: "Reading tools", icon: "translate", submenu: tools } : null;
  const pinned = present<MenuItem>([p.pin]);
  // Every item capitalised (embre, 28 December), names in them kept as they are.
  // Phones and iPads show the same two tabs and items (embre, 30 December), in their own sheet.
  const bookTab = caseMenu(present<MenuEntry>([p.open, p.info, p.edit, p.fetch, ...extras, p.split, more, p.sharing]));
  const libraryTab = caseMenu(present<MenuEntry>([...p.organize, p.go, p.watch, p.hide, p.ignore, p.audioType, p.ungroup]));
  return {
    title: book.title,
    // Edit info right below View info (embre, 10 December).
    book: bookTab,
    library: libraryTab,
    // A note goes under the action, never beside it, where it squeezed the label
    // to a letter a line (embre, 18 December).
    // Rate Book sits with Pin, Download and Delete at the foot (embre, 30 December).
    desktopFooter: caseMenu([
      p.rate,
      ...pinned,
      p.download.hint
        ? { ...p.download, description: p.download.hint, hint: undefined }
        : p.download,
      p.remove,
    ]),
    mobileBook: bookTab,
    mobileLibrary: libraryTab,
    file: [],
    footer: caseMenu([p.rate, ...pinned, p.download, p.remove]),
  };
}

/** A Watch submenu with Hide (or Unhide) at its foot; Watch unchanged when there's nothing to hide. */
export function withHide(watch: MenuEntry | null, hide: MenuItem | null): MenuEntry | null {
  if (!hide || !watch || typeof watch !== "object" || !("submenu" in watch) || !watch.submenu) return watch;
  return { ...watch, submenu: [...watch.submenu, "divider", hide] };
}

/** The stars row of a book or series menu: "Rate Book", "Rate Series". */
export function rateHeading(label: string, value: number | null, onChange: (rating: number | null) => void): MenuEntry {
  return {
    heading: createElement("span", { className: "menu-rating" }, label,
      createElement(StarRating, { value, size: 18, onChange })),
  };
}

/** "Mark as" (embre, 3 December): the statuses; the one it has now is greyed. */
function markAs(book: BookPreview, actions: BookActions): MenuEntry {
  const audio = isAudio(book.format);
  const item = (label: string, status: BookPreview["status"]): MenuEntry =>
    ({ label, disabled: book.status === status, onSelect: () => actions.setStatus(book, status) });
  return { label: "Mark as", icon: "checkCircle", submenu: [
    item(audio ? "Listened" : "Finished", "read"),
    item(audio ? "Unplayed" : "Unread", "unread"),
    item("Dropped", "dropped"),
  ] };
}

/** A book clicked a moment ago, waiting to see whether a second click opens it. */
let clicked: { id: string; timer: number } | null = null;
const DOUBLE_CLICK_MS = 260;
const touchFirst = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/**
 * Clicking a book's cover or row. With a mouse, one click shows its details
 * and a double click opens it; on a touch screen a tap shows its details,
 * which have an Open button. Audiobooks keep their own taps (see `open`).
 */
export function clickBook(book: BookPreview, actions: BookActions) {
  if (isAudio(book.format)) return actions.open(book);
  if (touchFirst()) return showBookDetails(book.id);
  if (clicked) window.clearTimeout(clicked.timer);
  if (clicked?.id === book.id) {
    clicked = null;
    return actions.open(book);
  }
  const id = book.id;
  clicked = {
    id,
    timer: window.setTimeout(() => {
      clicked = null;
      showBookDetails(id);
    }, DOUBLE_CLICK_MS),
  };
}

/** The audiobook tapped last, to tell a double tap (iPhone has no double-click). */
const lastTap = { id: "", at: 0 };
const DOUBLE_TAP_MS = 400;
/** The Audiobooks page shows a tapped audiobook in its own panel, on a phone
 *  only: on a computer the side bar is the filter, so details open instead. */
const onAudiobooksPage = () => !!document.querySelector(".audiobooks:not(.is-filtered)");

/** Right-clicking a book, or holding a finger on it, opens its menu. Spread onto the book's card or row. */
export function bookContextMenu(book: BookPreview, actions: BookActions, around?: BookPreview[]) {
  return holdForMenu(`More for ${book.title}`, () => [], () => bookMenu(book, actions, around));
}

/** Download, Stop download or Remove download, as the book is now. Also View info's button. */
export function downloadItem(book: BookPreview, actions: BookActions): MenuItem {
  if (actions.stopDownload && isDownloading(book.id))
    return { label: "Stop download", icon: "close", hint: "Downloading now", onSelect: () => actions.stopDownload?.(book) };
  if (book.fileUnavailable) return { label: "Download", icon: "download", hint: "Upload pending", disabled: true };
  if (book.availability === "cloud")
    return { label: "Download", icon: "download", disabled: !actions.download, onSelect: () => actions.download?.(book) };
  // Gone from this device, but the cloud may still have it.
  if (book.availability === "missing")
    return { label: "Download again", icon: "download", hint: "File missing here", disabled: !actions.download, onSelect: () => actions.download?.(book) };
  if (!book.inCloud) return { label: "Remove download", icon: "cloudOff", hint: "Upload pending", disabled: true };
  return { label: "Remove download", icon: "cloudOff", disabled: !actions.removeDownload, onSelect: () => actions.removeDownload?.(book) };
}



/** Why a book can't be opened here, or null when it can. */
export function cannotOpen(book: BookPreview): string | null {
  if (book.fileUnavailable) return `“${book.title}” isn't in the cloud yet, so it can't be opened here. Send its file from the computer that has it.`;
  // A cloud book, or one whose file has gone from here, downloads as it opens.
  return null;
}

/** The shared actions, refreshing the current view after each change. */
export function makeBookActions(
  api: Pick<import("../api").Api, "setBookStatus" | "setFavorite" | "setWantToRead" | "setRating"> &
    Partial<Pick<import("../api").Api, "downloadBook" | "stopDownload" | "removeDownload" | "sendToFriend" | "setPhoneWanted" | "setPinned" | "setAudioType">>,
  toast: ShowToast,
  refresh: () => void,
  openBook: (bookId: string) => void,
): BookActions {
  const run = (book: BookPreview, work: Promise<void>) =>
    work.then(refresh, (e: unknown) => toast(`Couldn't update “${book.title}”: ${String(e)}`));
  return {
    open: (book) => {
      // Audiobooks never start on a tap. One tap puts it in the player bar,
      // ready to play (or, while another plays, shows its details); a second
      // tap soon after opens its details page.
      if (isAudio(book.format)) {
        const now = Date.now();
        if (lastTap.id === book.id && now - lastTap.at < DOUBLE_TAP_MS) {
          lastTap.id = "";
          showBookDetails(book.id);
          return;
        }
        lastTap.id = book.id;
        lastTap.at = now;
        if (!cueAudiobook(book.id) && !onAudiobooksPage()) showBookDetails(book.id);
        return;
      }
      const reason = cannotOpen(book);
      if (reason) toast(reason);
      else openBook(book.id);
    },
    setStatus: (book, status) => void run(book, api.setBookStatus(book.id, status).then(() => {
      if (status !== book.status && (status === "read" || status === "dropped")) {
        const undo = () => toast(status === "read" ? "Marked as Finished." : "Marked as Dropped.", {
          label: "Undo",
          run: () => void run(book, api.setBookStatus(book.id, book.status)),
        });
        if (!api.removeDownload || !offerFinishedDownloadRemoval(book, status, refresh, undo)) undo();
      }
    })),
    setFavorite: (book, favorite) => void run(book, api.setFavorite(book.id, favorite).then(favouritesChanged)),
    setTopFive: (book, top) => void run(book, setTopFive(bookTopKey(book.id), book.title, top)),
    setWantToRead: (book, want) => {
      void run(book, api.setWantToRead(book.id, want).then(() => {
        if (!want && book.wantToRead) toast("Removed from the Queue Shelf.", { label: "Undo", run: () => void run(book, api.setWantToRead(book.id, true)) });
      }).catch((error: unknown) => {
        if (!want || !String(error).includes(UP_NEXT_FULL)) throw error;
        askUpNextReplacement(book);
      }));
    },
    setAudioType: api.setAudioType && ((book, kind) => void run(book, api.setAudioType!(book.id, kind))),
    setRating: (book, rating) => void run(book, api.setRating(book.id, rating)),
    hide: (book) => askHide([book], refresh),
    setPinned: api.setPinned && ((book, pinned) => void run(book, api.setPinned!(book.id, pinned).then(() => {
      if (!pinned && book.pinnedAt) toast("Unpinned.", { label: "Undo", run: () => void run(book, api.setPinned!(book.id, true)) });
    }))),
    download: api.downloadBook && ((book) => {
      const stop = api.stopDownload && { label: "Stop", run: () => void api.stopDownload!(bookDownload(book.id)) };
      toast(`Downloading “${book.title}”…`, stop || undefined);
      void tracked(book.id, api.downloadBook!(book.id)).then(
        () => (toast(`“${book.title}” is on this device.`), refresh()),
        (e: unknown) => toast(wasStopped(e) ? `Stopped downloading “${book.title}”. Nothing of it was kept.` : `Couldn't update “${book.title}”: ${String(e)}`),
      );
    }),
    stopDownload: api.stopDownload && ((book) => void api.stopDownload!(bookDownload(book.id))),
    removeDownload: api.removeDownload && ((book) =>
      void run(book, api.removeDownload!(book.id).then(() => toast(`Removed the copy of “${book.title}” here. It's still in the cloud.`)))),
    sendToFriend: api.sendToFriend ? (books) => askOathkin(books) : undefined,
    translate: isWeb ? undefined : (book) => void translateInBackground(book, toast),
    setPhoneWanted: api.setPhoneWanted && ((books, wanted) => {
      const what = books.length === 1 ? `“${books[0].title}”` : `${books.length} books`;
      void api.setPhoneWanted!(books.map((b) => b.id), wanted).then(
        () => {
          toast(
            isWeb
              ? wanted ? `Asked the computer for ${what}. It sends it at its next sync.` : `Stopped asking for ${what}.`
              : wanted ? `${what} will go to your phone at the next sync.` : `${what} won't be sent to your phone.`,
          );
          refresh();
        },
        (e: unknown) => toast(`Couldn't change ${what}: ${String(e)}`),
      );
    }),
  };
}
