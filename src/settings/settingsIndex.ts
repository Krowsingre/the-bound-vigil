import { searchTerms } from "../lib/searchWords";
// The pages inside Settings, and what the settings search can find.

import type { IconName } from "../components/Icon";

export type SettingsTab =
  | "account"
  | "plan"
  | "appearance"
  | "reading"
  | "library"
  | "collections"
  | "notes"
  | "browser"
  | "security"
  | "sync"
  | "storage"
  | "activity"
  | "files"
  | "ereaders"
  | "accessibility"
  | "shortcuts"
  | "advanced"
  | "about"
  | "profile"
  // Management's own pages on a computer, under it in the list (embre, 10 December).
  | "duplicates"
  | "watching"
  | "ignored";

export const SETTINGS_TABS: {
  tab: SettingsTab;
  label: string;
  icon: IconName;
  lede: string;
}[] = [
  {
    // The computer's first page in the new layout (embre, 27 November). Phones keep Visage for now.
    tab: "account",
    label: "Account",
    icon: "person",
    lede: "Your picture, your name, this device's name and your friends.",
  },
  {
    tab: "plan",
    label: "Your plan",
    icon: "tag",
    lede: "Your plan, TBV Publisher, and buying, switching or restoring.",
  },
  {
    tab: "about",
    label: "About",
    icon: "info",
    lede: "The Bound Vigil, and the work it is built on.",
  },
  {
    // Its own page, below About (embre, 19 November), named Visage, with Oathkin
    // (friends) beside it on a switch at the top (20 November).
    tab: "profile",
    label: "Visage",
    icon: "person",
    lede: "Your picture, your name, this device's name and your friends.",
  },
  {
    tab: "duplicates",
    label: "Duplicates",
    icon: "copy",
    lede: "Copies of the same book, side by side, to pick which to keep.",
  },
  {
    tab: "watching",
    label: "Watched",
    icon: "eye",
    lede: "Authors, series and books you watch for news.",
  },
  {
    tab: "ignored",
    label: "Ignored",
    icon: "eyeOff",
    lede: "Authors whose new books imports leave out.",
  },
  {
    tab: "appearance",
    label: "Appearance",
    icon: "palette",
    lede: "Choose how The Bound Vigil looks and feels.",
  },
  {
    tab: "reading",
    label: "Reading",
    icon: "readingA",
    lede: "How the text of your books looks when you open them.",
  },
  {
    tab: "library",
    label: "Archive",
    icon: "library",
    lede: "How your books and documents are shown, and where their files live.",
  },
  {
    tab: "collections",
    label: "Compendium",
    icon: "layers",
    lede: "What the Compendium shows.",
  },
  {
    tab: "notes",
    label: "Scribe",
    icon: "pen",
    lede: "How your notes are shown, taking them with you, and designing in Canva.",
  },
  {
    tab: "browser",
    label: "Discover",
    icon: "compass",
    lede: "Discover's start page, search engine, bar, downloads and site data.",
  },
  {
    // Computer pages only (embre, 28 November): Discover's settings split in two, and Sync & Backup in three.
    tab: "security",
    label: "Web Security",
    icon: "shield",
    lede: "What Nexus blocks, the sites you've made choices for, site data and history.",
  },
  {
    tab: "storage",
    label: "Storage & Backup",
    icon: "database",
    lede: "Supabase's room, moving your library, and backing it up.",
  },
  {
    tab: "sync",
    label: "Sync & Backup",
    icon: "cloud",
    lede: "Keep your library, reading progress and notes in step and safe.",
  },
  {
    tab: "activity",
    label: "Activity",
    icon: "list",
    lede: "What TBV is doing in the background: imports, sync and Confluence.",
  },
  {
    tab: "files",
    label: "File Handling",
    icon: "file",
    lede: "Which books TBV opens, and how it treats your files.",
  },
  {
    tab: "ereaders",
    label: "E-readers",
    icon: "ereader",
    lede: "Send books to your Kindle, Kobo or other e-reader.",
  },
  {
    tab: "accessibility",
    label: "Accessibility",
    icon: "accessibility",
    lede: "Make TBV easier to see and use.",
  },
  {
    tab: "shortcuts",
    label: "Shortcuts",
    icon: "keyboard",
    lede: "Keys that save a trip to the mouse.",
  },
  {
    tab: "advanced",
    label: "Advanced",
    icon: "sliders",
    lede: "Where TBV keeps its data, and starting settings afresh.",
  },
];

export interface SettingsEntry {
  tab: SettingsTab;
  /** The section's id on its page. */
  section: string;
  label: string;
  /** Other words people might search for. */
  words: string;
  /** Only on a computer's pages. */
  desk?: boolean;
}

export const SETTINGS_ENTRIES: SettingsEntry[] = [
  {
    tab: "account",
    section: "account-profile",
    label: "Account: Visage, Moniker, Conduit and Signet",
    words: "profile visage avatar photo picture name device friend code",
  },
  {
    tab: "account",
    section: "account-friends",
    label: "Account: Oathkin",
    words: "oathkin friends friend code add remove",
  },
  {
    tab: "activity",
    section: "activity",
    label: "Imports, sync activity and Confluence",
    words: "imports importing adding progress sync activity files uploads downloads recent changes clear confluence convergence converging immersion read along aligning alignment audiobook pairs",
  },
  {
    tab: "reading",
    section: "read-along",
    label: "Read Aloud & Confluence",
    words: "text to speech tts read aloud voice voices speed rate scroll with the voice narration audio sync read along listen along confluence convergence converging immersion align alignment audiobook narrator speech model whisper accuracy background charging processor",
  },
  {
    tab: "appearance",
    section: "theme",
    label: "Application theme",
    words: "light dark system adaptive colour color mode night",
  },
  {
    tab: "appearance",
    section: "splash",
    label: "Splash screen",
    words: "splash screen disintegrate pop fade opening start loading",
  },
  {
    tab: "appearance",
    section: "adaptive",
    label: "Adaptive theme",
    words: "adaptive cover accent strength auto apply reset colour color book",
  },
  {
    tab: "appearance",
    section: "custom-theme",
    label: "Custom theme",
    words: "custom theme colours colors page surface accent highlight save name edit own palette",
  },
  {
    tab: "appearance",
    section: "preview",
    label: "Theme preview",
    words: "preview swatches colours colors page surface accent highlight",
  },
  {
    tab: "appearance",
    section: "density",
    label: "Interface density",
    words: "density compact spacious spacing room tight",
  },
  {
    tab: "appearance",
    section: "text",
    label: "Interface text",
    words: "scale scaling size zoom bigger smaller interface font typeface typography echolume serif georgia segoe",
  },
  {
    tab: "appearance",
    section: "sanctum",
    label: "Sanctum",
    words: "sanctum home suggested reading suggestions online open library krowsingre publishing",
  },
  {
    tab: "appearance",
    section: "sidebar",
    label: "Sidebar",
    words: "sidebar menu full screen phone fold collapse",
  },
  {
    tab: "appearance",
    section: "privacy",
    label: "Privacy mode",
    words: "privacy private hide covers blank discreet shortcut profile picture avatar reading activity progress statistics",
  },
  {
    tab: "appearance",
    section: "touches",
    label: "Surface style and progress bars",
    words: "colour color surface paper matte clean progress bars",
  },
  {
    tab: "reading",
    section: "text",
    label: "Text and page",
    words: "font size line spacing width margins justify page turn scroll paging page colour",
  },
  {
    tab: "library",
    section: "view",
    label: "Archive view",
    words: "library archive default layout grid list compact covers cover display sort order pages page numbers scroll continuous endless",
  },
  {
    tab: "library",
    section: "folder",
    label: "Archive folder",
    words: "library folder location storage files explorer size",
  },
  {
    tab: "library",
    section: "tags",
    label: "Tags",
    words: "tags labels remove rename filter",
  },
  {
    tab: "duplicates",
    section: "duplicates",
    label: "Duplicates",
    words: "duplicate duplicates copies same book twice isbn find delete",
  },
  {
    tab: "library",
    section: "deleted",
    label: "Deleted books",
    words: "deleted removed books come back again import previously skip",
  },
  {
    tab: "ignored",
    section: "blocked",
    label: "Ignored authors",
    words: "ignore ignored block blocked authors writer import skip leave out ban hide",
  },
  {
    tab: "library",
    section: "undated-finished",
    label: "Finished with no date",
    words: "finished read marked wrong unmark undo status no date goodreads kindle imported cleanup tidy",
  },
  {
    tab: "library",
    section: "history",
    label: "Reading history",
    words: "reading history finished dropped rated ratings stars books read past deleted record forget remove privacy",
  },
  {
    tab: "library",
    section: "goodreads",
    label: "Goodreads",
    words: "goodreads import export csv file upload ratings stars shelves read dates",
  },
  {
    tab: "collections",
    section: "show",
    label: "What the Compendium shows",
    words: "collections smart series layout cards list",
  },
  {
    tab: "collections",
    section: "series-check",
    label: "Check for new in series",
    words: "series new books missing check online schedule daily weekly monthly yearly custom days check now",
  },
  {
    tab: "watching",
    section: "watching",
    label: "Watching authors and books",
    words: "watch follow author authors book books new announced release released coming out alerts news bell",
  },
  {
    tab: "notes",
    section: "view",
    label: "Notes view",
    words: "notes layout cards list compact sort",
  },
  {
    tab: "notes",
    section: "view",
    label: "Export notes",
    words: "markdown plain text export highlights annotations archive zip",
  },
  {
    tab: "browser",
    section: "search",
    label: "Search engine",
    words: "nexus discover browser search engine duckduckgo google bing brave startpage ecosia web suggestions suggest autocomplete typing",
  },
  {
    tab: "browser",
    section: "search",
    label: "Metadata / services providers",
    words: "metadata services providers sources find info online details covers series missing book search on hardcover google books audible open library apple isfdb wikidata musicbrainz api key",
  },
  {
    tab: "browser",
    section: "home",
    label: "Discover home page",
    words: "nexus discover browser home page start page startpage quick links sigils recent sites gutenberg website address coming back tabs close reset last page",
  },
  {
    tab: "browser",
    section: "history",
    label: "Discover history",
    words: "nexus discover browser history pages visited searches searched clear delete keep days privacy sync synced every device",
  },
  {
    tab: "browser",
    section: "downloads",
    label: "Discover downloads",
    words: "nexus discover browser download downloads ebook add library automatically without asking",
  },
  {
    tab: "browser",
    section: "playing",
    label: "Discover videos and sound",
    words: "nexus discover browser video videos sound music audio youtube background playing keep pause leave",
  },
  {
    tab: "browser",
    section: "typing",
    label: "Typing on sites",
    words: "nexus discover scry browser tab key autocomplete autofill suggestions fill in search box typing form forms remember saved entries clear",
  },
  {
    tab: "browser",
    section: "protection",
    label: "Discover protection",
    words: "nexus discover browser protection trackers ads advertising block blocking strict balanced off privacy cookies lowered sites easylist easyprivacy malware scam pop-ups popups block lists",
  },
  {
    tab: "browser",
    section: "sitedata",
    label: "Discover site data",
    words: "nexus discover browser cookies site data clear logins signed in privacy start starting each time",
  },
  {
    tab: "browser",
    section: "sites",
    label: "Discover sites with their own settings",
    words: "nexus discover browser site sites settings zoom size text larger smaller desktop version mobile reset per-site",
  },
  {
    tab: "browser",
    section: "apps",
    label: "Discover links for other apps",
    words: "nexus discover browser other apps mail email phone call links open ask before external",
  },
  {
    tab: "profile",
    section: "profile",
    label: "Visage: picture, your name and this device's name",
    words: "visage name account profile picture photo avatar image remove person user device computer phone ipad iphone called rename grimoire friend code",
  },
  {
    tab: "profile",
    section: "oathkin",
    label: "Oathkin: your friends' codes",
    words: "oathkin friends friend code codes add save share people",
  },
  {
    tab: "sync",
    section: "provider",
    label: "Sync provider",
    words:
      "supabase dropbox google drive onedrive icloud mega webdav nextcloud owncloud pcloud box folder other custom cloud account connect sign in sign out email password setup script sync now join device",
  },
  {
    tab: "sync",
    section: "also",
    label: "Second sync",
    words: "dual two both second also another place at once icloud supabase phone audiobooks storage room",
  },
  {
    tab: "sync",
    section: "move",
    label: "Move or back up your library",
    words: "move migrate switch transfer copy backup another cloud service provider dropbox google drive onedrive icloud mega webdav supabase audio text",
  },
  {
    tab: "sync",
    section: "phone",
    label: "Books for your phone",
    words: "phone iphone mobile choose chosen send which books audiobooks supabase download",
  },
  {
    tab: "sync",
    section: "contents",
    label: "What's in Supabase",
    words: "supabase files contents storage space remove delete covers pictures ebooks documents audiobooks free plan full",
  },
  {
    tab: "sync",
    section: "options",
    label: "Sync options",
    words: "progress notes highlights collections metadata book files audiobook audio stream streaming play without downloading split pieces big files 50 mb free plan supabase books opened on this phone remove keep storage room",
  },
  {
    tab: "sync",
    section: "home",
    label: "Stream to your phone at home",
    words: "streaming stream audiobooks phone iphone wifi wi-fi home network qr code pair pairing serve local stream icloud",
  },
  {
    tab: "sync",
    section: "behaviour",
    label: "Sync behaviour",
    words: "frequency automatic startup close conflict resolution recent",
  },
  {
    tab: "notes",
    section: "canva",
    label: "Canva",
    words: "canva design cover covers pictures pages layout connect account publisher",
  },
  {
    tab: "library",
    section: "hardcover",
    label: "Hardcover",
    words: "hardcover goodreads ratings stars rate send account sign in reading tracker",
  },
  {
    tab: "sync",
    section: "backup",
    label: "Backup & restore",
    words: "backup restore export json data safe copy",
  },
  {
    tab: "files",
    section: "formats",
    label: "Book formats",
    words: "epub pdf mobi azw azw3 cbz cbr comics fb2 fbz txt text docx doc word formats supported",
  },
  {
    tab: "files",
    section: "files",
    label: "Your book files",
    words: "import copy original modify metadata files",
  },
  {
    tab: "ereaders",
    section: "connected",
    label: "Connected e-readers",
    words: "kindle kobo pocketbook nook sony ereader e-reader device usb cable drive send copy eject unplug file explorer",
  },
  {
    tab: "ereaders",
    section: "kindle",
    label: "Kindle by email",
    words: "kindle send to kindle email smtp server port password app password gmail yahoo icloud amazon approved address test",
  },
  {
    tab: "accessibility",
    section: "vision",
    label: "Seeing and motion",
    words: "contrast focus ring underline links reduce motion animation transitions accessibility",
  },
  {
    tab: "accessibility",
    section: "windows",
    label: "Start with Windows and close to system tray",
    words: "windows start startup sign in login minimized tray system tray notification area close hide background quit",
    desk: true,
  },
  {
    tab: "browser",
    section: "navigation",
    label: "Nexus navigation",
    words: "nexus discover browser previous tabs restore open sigils quick links new tab existing tab default browser external links ask",
    desk: true,
  },
  {
    tab: "browser",
    section: "redirects",
    label: "Trusted redirects",
    words: "nexus discover browser redirect redirects trusted links tracking bounce",
    desk: true,
  },
  {
    tab: "sync",
    section: "usage",
    label: "Supabase storage",
    words: "supabase storage space room usage files database free plan full check",
    desk: true,
  },
  {
    tab: "sync",
    section: "tidy",
    label: "Tidy up Supabase",
    words: "supabase tidy clean remove copies cloud management",
    desk: true,
  },
  {
    tab: "about",
    section: "updates",
    label: "Updates",
    words: "update updates check install automatically version new",
    desk: true,
  },
  {
    tab: "shortcuts",
    section: "everywhere",
    label: "Shortcuts everywhere",
    words: "keyboard keys ctrl",
  },
  {
    tab: "shortcuts",
    section: "reader",
    label: "Shortcuts while reading",
    words: "keyboard keys page turn bookmark focus fullscreen",
  },
  {
    tab: "advanced",
    section: "data",
    label: "Data on this device",
    words: "database data folder schema version size",
  },
  {
    tab: "advanced",
    section: "reset",
    label: "Reset settings",
    words: "reset defaults start over",
  },
  {
    tab: "plan",
    section: "licence",
    label: "Your copy",
    words: "plan subscription buy purchase lifetime restore manage cancel upgrade price trial",
  },
  {
    tab: "plan",
    section: "publisher",
    label: "TBV Publisher",
    words: "publisher upgrade print kdp ingramspark",
  },
  {
    tab: "about",
    section: "about",
    label: "About The Bound Vigil",
    words: "version",
  },
  {
    tab: "about",
    section: "licences",
    label: "Licences",
    words: "licenses open source credits fonts",
  },
];

/** Entries whose names or words contain every word searched for. */
export function searchSettings(query: string): SettingsEntry[] {
  const words = searchTerms(query);
  if (!words.length) return [];
  return SETTINGS_ENTRIES.filter((e) => {
    const page = SETTINGS_TABS.find((t) => t.tab === e.tab)?.label ?? "";
    const text = `${e.label} ${e.words} ${page}`.toLocaleLowerCase();
    return words.every((w) => text.includes(w));
  });
}
