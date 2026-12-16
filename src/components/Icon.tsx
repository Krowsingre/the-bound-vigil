// Small line icons drawn to match the emblem's stroke weight.

const paths = {
  bell: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c.8-3.6 3.9-5.5 7.5-5.5s6.7 1.9 7.5 5.5",
  home: "M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z",
  library: "M5 4h3v16H5zM10 4h3v16h-3zM15.2 4.6l2.9-.8 3.6 15.4-2.9.8z",
  collections: "M4 7h16v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM6 4h12M8 7V5.5",
  notes: "M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M8.5 12h7M8.5 16h5",
  settings:
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.6-4.6",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  menu: "M4 6.5h16M4 12h16M4 17.5h16",
  cloud: "M7 18h10a4 4 0 0 0 .7-7.9A6 6 0 0 0 6.2 9.5 4.3 4.3 0 0 0 7 18z",
  cloudOff: "M7 18h10a4 4 0 0 0 .7-7.9A6 6 0 0 0 6.2 9.5 4.3 4.3 0 0 0 7 18zM4 4l16 16",
  sync: "M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.2h-4.2M5.5 21v-4.2h4.2",
  importFile: "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14",
  folder: "M3.5 6.5a1 1 0 0 1 1-1h5l2 2.5h8a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  play: "M8 5.5v13l10-6.5z",
  pause: "M8.5 5.5v13M15.5 5.5v13",
  stop: "M7 7h10v10H7z",
  skipBack: "M17 6.5v11L9 12zM6.5 6v12",
  skipForward: "M7 6.5v11l8-5.5zM17.5 6v12",
  headphones: "M4 15v-3a8 8 0 0 1 16 0v3M4 15h3v5H5a1 1 0 0 1-1-1zM20 15h-3v5h2a1 1 0 0 0 1-1z",
  /** Confluence: a book's page meeting the sound of its audiobook at the spine. */
  confluence: "M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5zM12 6.5v13M15.5 10v5M18.5 7.5v10M21 10.5v4",
  shuffle: "M4 7h3.5c2 0 3 1 4 2.5l2 3c1 1.5 2 2.5 4 2.5H20M4 17h3.5c1.4 0 2.3-.5 3-1.3M13.5 8.3c.7-.8 1.6-1.3 3-1.3H20M17.5 4.5 20 7l-2.5 2.5M17.5 14.5 20 17l-2.5 2.5",
  volume: "M4 9.5h3.5L12 6v12l-4.5-3.5H4zM15.5 9.5a3.5 3.5 0 0 1 0 5",
  volumeOff: "M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 10l4 4M20 10l-4 4",
  back30: "M5.5 8.5A7.5 7.5 0 1 1 4.5 13M5 4.5v4h4",
  forward30: "M18.5 8.5A7.5 7.5 0 1 0 19.5 13M19 4.5v4h-4",
  readAloud: "M4 9.5h3.5L12 6v12l-4.5-3.5H4zM15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10",
  warning: "M12 4 2.5 20h19zM12 10v4.5M12 17.5h.01",
  close: "M6 6l12 12M18 6 6 18",
  minimize: "M6 12h12",
  maximize: "M6.5 6.5h11v11h-11z",
  restore: "M8.5 8.5h9v9h-9zM6.5 15.5v-9h9",
  highlight: "M5 19h14M7 15l8.5-8.5 2.5 2.5L9.5 17.5H7z",
  note: "M5 5h14v10l-4 4H5zM15 19v-4h4",
  grid: "M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z",
  list: "M4 6h3v3H4zM10 7.5h10M4 15h3v3H4zM10 16.5h10",
  rows: "M4 6h16M4 10h16M4 14h16M4 18h16",
  filter: "M4 5h16l-6 7.5V19l-4-1.5v-5z",
  sort: "M8 19V5M8 5 4.5 8.5M8 5l3.5 3.5M16 5v14M16 19l-3.5-3.5M16 19l3.5-3.5",
  chevronDown: "M7 10l5 5 5-5",
  chevronUp: "M7 14l5-5 5 5",
  chevronLeft: "M14.5 6.5 9 12l5.5 5.5",
  chevronRight: "M9.5 6.5 15 12l-5.5 5.5",
  heart: "M12 19.5s-7.5-4.6-7.5-10A4.2 4.2 0 0 1 12 6.8a4.2 4.2 0 0 1 7.5 2.7c0 5.4-7.5 10-7.5 10z",
  star: "M12 4.5l2.3 4.7 5.2.8-3.8 3.6.9 5.1L12 16.3l-4.6 2.4.9-5.1L4.5 10l5.2-.8z",
  bookmark: "M7 4h10v16l-5-3.5L7 20z",
  pin: "M9 4h6M10 4l-.6 6L6.5 13h11l-2.9-3L14 4M12 13v7",
  check: "M5.5 12.5l4 4 9-9",
  image: "M4.5 5.5h15v13h-15zM4.5 15.5l4.5-4.5 4 4 2.5-2.5 4 4M15 9.5h.01",
  pageBreak: "M6.5 3.5v5h11v-5M6.5 20.5v-5h11v5M3.5 12h2.5M8.75 12h2.5M14 12h2.5M19.25 12h1.25",
  drafts: "M8 3.5h8.5l3 3v11h-11.5zM16.5 3.5v3h3M4.5 7v13.5h11M11 11h5.5M11 14h5.5",
  arrowLeft: "M19 12H5M11 6l-6 6 6 6",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  fullscreen: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  exitFullscreen: "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2",
  trash: "M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7",
  copy: "M9 9h10v11H9zM5 15V4h10",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  info: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11v5M12 8h.01",
  panelLeft: "M4 5h16v14H4zM9.5 5v14",
  panelRight: "M4 5h16v14H4zM14.5 5v14",
  focus: "M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  eye: "M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  eyeOff: "M3 12s3.5-6 9-6c1.6 0 3 .5 4.2 1.2M21 12s-3.5 6-9 6c-1.6 0-3-.5-4.2-1.2M9.9 9.9a3 3 0 0 0 4.2 4.2M4 4l16 16",
  textSize: "M3 19 8 6l5 13M4.8 15h6.4M14 19l3.5-9 3.5 9M15.2 16h4.6",
  palette:
    "M12 3.5a8.5 8.5 0 0 0 0 17c1.2 0 1.8-.8 1.8-1.7 0-1.3-1-1.6-1-2.6 0-.9.7-1.6 1.6-1.6h2.1a4 4 0 0 0 4-4c0-3.9-3.8-7.1-8.5-7.1zM7.5 12h.01M9.5 8h.01M14.5 8h.01",
  readingA: "M5 19 11 5h2l6 14M7.6 13.5h8.8",
  file: "M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v4h4",
  accessibility: "M12 3.5h.01M5 7.5l7 1.5 7-1.5M12 9v5M12 14l-3.5 6.5M12 14l3.5 6.5",
  keyboard: "M3.5 6.5h17v11h-17zM7 10h.01M10 10h.01M13 10h.01M16 10h.01M8 14h8",
  sliders: "M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1M15 5v4M9 10v4M17 15v4",
  database: "M5 6c0-1.4 3.1-2.5 7-2.5s7 1.1 7 2.5-3.1 2.5-7 2.5S5 7.4 5 6zM5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5",
  download: "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14",
  upload: "M12 15V4M7.5 8.5 12 4l4.5 4.5M5 19h14",
  share: "M12 14V3.5M8 7.5l4-4 4 4M8.5 10.5H6a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8.5a1 1 0 0 0-1-1h-2.5",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  ereader: "M6.5 3h11a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM9 7h6M9 10.5h6M9 14h4M11 18h2",
  email: "M3.5 6h17v12h-17zM3.5 6.5l8.5 6.5 8.5-6.5",
  phone: "M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5zM11 18.5h2",
  computer: "M4.5 5h15a1 1 0 0 1 1 1v9.5h-17V6a1 1 0 0 1 1-1zM2 18.5h20",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z",
  adaptive: "M9.5 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM14.5 6a6 6 0 1 1 0 12",
  tag: "M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1 1 0 0 1 0 1.4l-7.3 7.3a1 1 0 0 1-1.4 0zM8 8h.01",
  pen: "M15.5 4.5l4 4L9 19H5v-4zM13.5 6.5l4 4M5 21h14",
  // A letter and a written character: translation.
  translate: "M4 5.5h9M8.5 3.5v2M11 5.5c-.8 4-3.4 7-7 8.5M6.5 9c1.2 2.2 3 3.6 5 4.4M12.5 20.5l4-9 4 9M13.9 17.3h5.2",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z",
  globePlus:
    "M20.6 10.6A9 9 0 1 0 10.6 20.6M3 12h12.5M12 3c2.5 2.5 3.5 5.5 3.5 9M12 3c-2.5 2.5-3.5 5.5-3.5 9s1 6.5 3.5 9M18 14.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM18 16.3v3.4M16.3 18h3.4",
  /** Paged browsing: page numbers. */
  hash: "M10 4 8 20M16 4l-2 16M4.5 9h15.5M4 15h15.5",
  /** The reading goal: a target with an arrow in it. */
  target: "M20.5 11a8.5 8.5 0 1 1-7.5-7.44M16.6 12a4.6 4.6 0 1 1-4.6-4.6M12 12l7-7M16 4.5V8h3.5",
  bookOpen: "M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5v13",
  /** Libram: TBV's arch, with a cross above it. */
  chapel: "M5 21V11a7 7 0 0 1 14 0v10M8.5 21v-9.5a3.5 3.5 0 0 1 7 0V21M12 1v3.2M10.4 2.4h3.2",
  /** Grimoire: sending between nearby devices. */
  broadcast: "M12 11a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM12 14v6.5M8.5 9a5 5 0 0 0 0 7M15.5 9a5 5 0 0 1 0 7M5.5 6a9 9 0 0 0 0 13M18.5 6a9 9 0 0 1 0 13",
  /** Commune › Connections: several lines at once. */
  connections: "M12 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM5.5 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18.5 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM11 7.8 6.5 16.2M13 7.8l4.5 8.4M7.5 18h9",
  bookClosed: "M6 3.5h12.5v17H6a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 6 3.5zM4.5 17.5a1.5 1.5 0 0 1 1.5-1.5h12.5",
  // A page with lines: a note.
  noteLines: "M6 3.5h12a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1zM8.5 8h7M8.5 12h7M8.5 16h4",
  // A page with lines and a pen across its corner: a note about a book.
  notePen: "M15 20.5H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1V9M8.5 8h5M8.5 12h4M8.5 16h2.5M13.5 18.5l.5-2.5 5.5-5.5 2 2-5.5 5.5z",
  checkCircle: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8.3 12.3l2.6 2.6 5-5.2",
  // A ring with a gap: under way.
  circleProgress: "M12 3.5a8.5 8.5 0 1 1-7.4 4.3",
  circle: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z",
  // Two overlapping squares.
  squares: "M4.5 4.5h10v10h-10zM9.5 9.5h10v10h-10z",
  // The View sheet's three ways to arrange books (12 December update plan).
  booksApart: "M4 6.5h4v11H4zM10 6.5h4v11h-4zM16 6.5h4v11h-4z",
  stacksMixed: "M3.5 6.5h5v11h-5zM11 8.5h5v9h-5zM13.5 8.5V6h5v9H16",
  stacksFirst: "M3.5 8.5h5v9h-5zM6 8.5V6h5v9H8.5M15 6.5h5v11h-5z",
  layers: "M12 3.5 3 8.5l9 5 9-5zM3 12.5l9 5 9-5M3 16.5l9 5 9-5",
  pictureInPicture: "M4.5 5h15a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5zM12.5 12.5h5.5v4h-5.5z",
  mediaServer: "M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 21h8M12 17v4M10 8.5v5l4-2.5z",
  videoReader: "M4.5 5h15a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5zM10 9v6l5-3z",
  splitScreen: "M4.5 5h15a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5zM12 5v14",
  compass: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM15.8 8.2l-2.3 5.3-5.3 2.3 2.3-5.3z",
  quote: "M6 17c-1.5-1-2-2.5-2-4.5C4 9.5 6 7.5 8.5 7M14 17c-1.5-1-2-2.5-2-4.5 0-3 2-5 4.5-5.5M5 17h3v-3.5H5.2M13 17h3v-3.5h-2.8",
  listBullet: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  alignLeft: "M4 6h16M4 10h10M4 14h16M4 18h10",
  alignCenter: "M4 6h16M7 10h10M4 14h16M7 18h10",
  alignRight: "M4 6h16M10 10h10M4 14h16M10 18h10",
  alignJustify: "M4 6h16M4 10h16M4 14h16M4 18h16",
  indentMore: "M4 6h16M11 10h9M11 14h9M4 18h16M4 9.5l3 2.5-3 2.5",
  indentLess: "M4 6h16M11 10h9M11 14h9M4 18h16M7 9.5l-3 2.5 3 2.5",
  eraser: "M8.5 19.5h11M4.8 14.3l9-9a2 2 0 0 1 2.8 0l2.6 2.6a2 2 0 0 1 0 2.8l-8.2 8.2a2 2 0 0 1-1.4.6H8.3a2 2 0 0 1-1.4-.6l-2.1-2.1a2 2 0 0 1 0-2.5zM9 10l5.5 5.5",
  sceneBreak: "M4 12h16",
  listNumber: "M10 6h10M10 12h10M10 18h10M4 4.5h1.5V8M3.5 14.5c.3-.8 2.5-1 2.5.3 0 .9-2.5 2-2.5 3.2H6",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  lock: "M6.5 10.5h11a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1zM8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3",
  external: "M13.5 4.5H19.5V10.5M19.5 4.5 11 13M17.5 13.5v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1h5",
  moreVertical: "M12 5h.01M12 12h.01M12 19h.01",
  arrowUp: "M12 19V5M6 11l6-6 6 6",
  paste: "M9 4.5h6v2.5H9zM15 5.5h2.5a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1H9",
  /** Web Security. */
  shield: "M12 3 5 5.8v5.4c0 4.4 3 8.1 7 9.3 4-1.2 7-4.9 7-9.3V5.8L12 3z",
  /** Activity: a pulse. */
  activity: "M3 12h4l2.5-6 5 12 2.5-6h4",
} as const;

export type IconName = keyof typeof paths;

export function Icon({
  name,
  size = 18,
  label,
  filled = false,
  className,
}: {
  name: IconName;
  size?: number;
  label?: string;
  /** Fills the shape, e.g. a bookmark that is set. */
  filled?: boolean;
  className?: string;
}) {
  return (
    <svg
      className={name === "more" || name === "moreVertical" ? `icon-more${className ? ` ${className}` : ""}` : className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={name === "more" || name === "moreVertical" ? 2.6 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <path d={paths[name]} />
    </svg>
  );
}
