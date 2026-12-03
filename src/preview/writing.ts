// The browser preview's Writing page and Catalogs: a sample book being
// written, and a pretend catalog, kept in memory.

import { sampleEpub } from "./sampleEpub";
import { printInBrowser } from "../print/inBrowser";
import type { Api } from "../api";
import type { CatalogView, OpdsEntry, OpdsFeed, ProvenanceRecord, ReadingHistoryEntry, WritingDraft, WritingSource } from "../api/types";
import { writingCalls } from "../writing/records";

type Row = { [column: string]: unknown };

type Calls = Pick<
  Api,
  | "catalogs"
  | "saveCatalog"
  | "saveAbsServer"
  | "removeCatalog"
  | "signOutAbsServer"
  | "catalogFeed"
  | "catalogSearch"
  | "downloadFromCatalog"
  | "writingProjects"
  | "writingProject"
  | "createWritingProject"
  | "updateWritingDetails"
  | "setWritingExport"
  | "setWritingCover"
  | "setWritingCoverPicture"
  | "setWritingChapterRole"
  | "deleteWritingProject"
  | "addWritingChapter"
  | "saveWritingChapter"
  | "orderWritingChapters"
  | "deleteWritingChapter"
  | "restoreWritingChapter"
  | "writingCover"
  | "pickWritingCover"
  | "pickEpubSavePath"
  | "saveWritingEpub"
  | "pickExportPath"
  | "saveExportFile"
  | "printBook"
  | "copyCheck"
  | "copyCheckStop"
  | "onCopyCheckProgress"
  | "saveWritingDraft"
  | "writingDrafts"
  | "deleteWritingDraft"
  | "restoreWritingDraft"
  | "setWritingChapterPart"
  | "addWritingSection"
  | "setWritingChapterPage"
  | "setWritingCoverPage"
  | "recordWritingImport"
  | "keepWritingSource"
  | "keepWritingSound"
  | "writingSound"
  | "writingProvenance"
  | "deleteWritingSource"
  | "duplicateWritingProject"
  | "readingHistory"
  | "forgetReading"
  | "rateInHistory"
  | "markSuggestion"
>;

const CLASSICS: [string, string, string][] = [
  ["Pride and Prejudice", "Jane Austen", "A spirited young woman, a proud gentleman, and a great many misunderstandings."],
  ["Moby-Dick", "Herman Melville", "Captain Ahab hunts the white whale across every ocean."],
  ["Frankenstein", "Mary Shelley", "A young scientist builds a living creature, and regrets it."],
  ["The Time Machine", "H. G. Wells", "A traveller visits the far future of mankind."],
  ["Dracula", "Bram Stoker", "Letters and diaries tell of a count from Transylvania."],
  ["The Count of Monte Cristo", "Alexandre Dumas", "A man wrongly imprisoned plans his return."],
];

/** Who hears the sample copy check's progress. */
const progress = new Set<(p: { done: number; total: number }) => void>();

/** Poems' sounds added while trying the preview. */
const previewSounds = new Map<string, Uint8Array>();

export function previewWriting(): Calls & { readDraftFile: (id: string) => Blob | undefined } {
  const draftFiles = new Map<string, Blob>();
  const pictures = new Map<string, string>();
  const tables = { writing_projects: new Map<string, Row>(), writing_chapters: new Map<string, Row>() };
  const store = {
    rows: (table: keyof typeof tables) => [...tables[table].values()],
    write: async (kind: "writing_project" | "writing_chapter", row: Row) => {
      tables[kind === "writing_project" ? "writing_projects" : "writing_chapters"].set(String(row.id), row);
    },
    pictureUrl: (picture: string) => pictures.get(picture) ?? null,
    newId: () => crypto.randomUUID(),
  };
  const calls = writingCalls(store);
  const at = "2026-10-20T19:00:00.000Z";
  store.write("writing_project", {
    id: "sample-book",
    title: "The Ash Road",
    author: "Embre",
    series: "Roads",
    series_index: 1,
    language: "en",
    description: "A courier crosses a burned country with a letter no one should read.",
    cover: null,
    export: "{}",
    created_at: at,
    updated_at: at,
    deleted_at: null,
  });
  const chapters = [
    ["Arrival", "<h2>The gate</h2><p>Rain came down on the <em>ash road</em> the night Wren reached the gate.</p><p>The guard did not look up.</p><hr><p>By morning the letter was gone.</p>"],
    ["The burned mile", "<p>Nothing grew along the burned mile, but people still lived there.</p><blockquote><p>Keep to the stones, they told her.</p></blockquote>"],
    ["Leaving", "<p>She left before anyone could ask her name.</p>"],
  ];
  chapters.forEach(([title, body], i) =>
    store.write("writing_chapter", { id: `sample-${i}`, project_id: "sample-book", title, body, position: i + 1, created_at: at, updated_at: at, deleted_at: null }),
  );

  let catalogs: CatalogView[] = [
    { id: "gutenberg", name: "Project Gutenberg", url: "https://www.gutenberg.org/ebooks.opds/", username: null, hasPassword: false, kind: "opds" },
  ];
  const book = ([title, author, summary]: [string, string, string], i: number): OpdsEntry => ({
    id: `book-${i}`,
    title,
    authors: [author],
    summary,
    language: "en",
    published: null,
    cover: null,
    navigation: null,
    files: [
      { url: `https://example.invalid/${i}.epub`, mime: "application/epub+zip", format: "epub", label: "EPUB (with images)" },
      { url: `https://example.invalid/${i}.mobi`, mime: "application/x-mobipocket-ebook", format: "mobi", label: "Kindle" },
    ],
    notFree: false,
  });
  const shelf = (title: string, url: string): OpdsEntry => ({
    id: url,
    title,
    authors: [],
    summary: null,
    language: null,
    published: null,
    cover: null,
    navigation: url,
    files: [],
    notFree: false,
  });
  const feed = (url: string | null): OpdsFeed =>
    url === null
      ? {
          url: "start",
          title: "Project Gutenberg",
          entries: [shelf("Popular", "popular"), shelf("Latest", "latest"), shelf("Random", "random")],
          next: null,
          previous: null,
          search: "search?q={searchTerms}",
        }
      : { url, title: url === "popular" ? "Popular" : "Latest", entries: CLASSICS.map(book), next: "page-2", previous: null, search: "search?q={searchTerms}" };

  draftFiles.set("b1", sampleEpub("The Ash Road", "Embre"));
  let drafts: WritingDraft[] = [
    { id: "draft-1", projectId: "sample-book", number: 1, bookId: "b1", words: 1840, createdAt: "2026-10-12T18:20:00.000Z", here: true },
  ];
  let history: ReadingHistoryEntry[] = [
    { bookId: "b2", title: "Wuthering Heights", authors: ["Emily Brontë"], status: "read", stars: 4.75, finishedAt: "2026-10-26T21:00:00.000Z", inLibrary: true },
    { bookId: "gone-1", title: "The Monk", authors: ["Matthew Lewis"], status: "dropped", stars: 1.5, finishedAt: "2026-10-18T20:00:00.000Z", inLibrary: false },
    { bookId: "gone-2", title: "Vathek", authors: ["William Beckford"], status: null, stars: 3.25, finishedAt: null, inLibrary: false },
  ];

  // Where books came from, as the app keeps it. The preview can't sign, so
  // its records show as checked to look at the screen.
  let records: ProvenanceRecord[] = [];
  let sources: (WritingSource & { projectId: string })[] = [];
  const stamp = new URLSearchParams(location.search).has("apple");
  const record = (projectId: string, event: ProvenanceRecord["event"], fields: Record<string, unknown>): ProvenanceRecord => {
    const made: ProvenanceRecord = {
      id: crypto.randomUUID(),
      projectId,
      event,
      createdAt: new Date().toISOString(),
      record: { schema: 1, event, projectId, at: new Date().toISOString(), installation: "preview", algorithm: "Ed25519", keyId: "0f3a9c51d2e87b44", ...fields },
      signature: "valid",
      keyId: "0f3a9c51d2e87b44",
      appleStamp: stamp,
      appleCheck: stamp ? "valid" : null,
      device: "This computer",
    };
    records = [...records, made];
    return made;
  };

  return {
    ...calls,
    recordWritingImport: async (projectId, ack) => {
      const wording = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ack.wording)));
      return record(projectId, "import", {
        policyVersion: ack.policyVersion,
        wordingSha256: [...wording].map((b) => b.toString(16).padStart(2, "0")).join(""),
        method: ack.method,
        source: { name: ack.sourceName, sha256: ack.sourceSha256, bytes: ack.sourceBytes, format: ack.sourceFormat },
      });
    },
    keepWritingSource: async (projectId, fileName, bytes) => {
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
      const kept = { projectId, sha256: [...hash].map((b) => b.toString(16).padStart(2, "0")).join(""), name: fileName, bytes: bytes.length, keptAt: new Date().toISOString(), path: fileName };
      sources = [...sources, kept];
      return kept;
    },
    keepWritingSound: async (fileName, bytes) => {
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
      const extension = (fileName.split(".").pop() ?? "mp3").toLowerCase();
      const file = `${[...hash].map((b) => b.toString(16).padStart(2, "0")).join("")}.${extension}`;
      previewSounds.set(file, bytes);
      return { file, bytes: bytes.length, path: file };
    },
    writingSound: async (file) => previewSounds.get(file) ?? null,
    writingProvenance: async (projectId) => {
      const own = records.filter((r) => r.projectId === projectId);
      const from = own.map((r) => r.record.duplicatedFrom).filter((id): id is string => typeof id === "string");
      return {
        records: [...own, ...records.filter((r) => from.includes(r.projectId))],
        sources: sources.filter((s) => s.projectId === projectId),
        history: own.map((r) => ({ at: r.createdAt, event: r.event, detail: r.appleStamp ? "Signed on this device, with Apple's stamp" : "Signed on this device" })),
      };
    },
    deleteWritingSource: async (projectId, sha256) => {
      sources = sources.filter((s) => !(s.projectId === projectId && s.sha256 === sha256));
    },
    duplicateWritingProject: async (id) => {
      const original = await calls.writingProject(id);
      const copy = await calls.createWritingProject(`${original.project.title} (copy)`, original.project.author);
      await calls.updateWritingDetails(copy.project.id, { ...original.project, title: copy.project.title });
      // The book's export settings come along, as in the app.
      await calls.setWritingExport(copy.project.id, original.project.export);
      for (const c of copy.chapters) await calls.deleteWritingChapter(c.id);
      const parts = new Map<string, string>();
      for (const c of original.chapters) {
        const added = await calls.addWritingSection(copy.project.id, { title: c.title, body: c.body, role: c.role, page: c.page, part: c.part ? (parts.get(c.part) ?? null) : null });
        parts.set(c.id, added.id);
      }
      record(copy.project.id, "duplicate", { duplicatedFrom: id, duplicatedRecords: records.filter((r) => r.projectId === id).map((r) => r.id) });
      sources = [...sources, ...sources.filter((s) => s.projectId === id).map((s) => ({ ...s, projectId: copy.project.id }))];
      return calls.writingProject(copy.project.id);
    },
    readDraftFile: (id) => draftFiles.get(id),
    saveWritingDraft: async (projectId, bytes) => {
      const project = await calls.writingProject(projectId);
      const number = drafts.filter((d) => d.projectId === projectId).reduce((n, d) => Math.max(n, d.number), 0) + 1;
      const bookId = `draft-${crypto.randomUUID()}`;
      draftFiles.set(bookId, new Blob([new Uint8Array(bytes)], { type: "application/epub+zip" }));
      const draft = { id: crypto.randomUUID(), projectId, number, bookId, words: project.project.words, createdAt: new Date().toISOString(), here: true };
      drafts = [...drafts, draft];
      return draft;
    },
    writingDrafts: async (projectId) => drafts.filter((d) => d.projectId === projectId),
    restoreWritingDraft: async (projectId, draftId, revision, sections) => {
      const before = await calls.writingProject(projectId);
      if (before.project.updatedAt !== revision || !drafts.some((draft) => draft.id === draftId && draft.projectId === projectId)) {
        throw new Error("The book or its draft changed.");
      }
      const added: string[] = [];
      for (const { section, partIndex } of sections) {
        const item = await calls.addWritingSection(projectId, {
          ...section, after: added.at(-1), part: partIndex === undefined ? null : added[partIndex],
        });
        added.push(item.id);
      }
      for (const item of before.chapters) await calls.deleteWritingChapter(item.id);
    },
    deleteWritingDraft: async (id) => {
      const draft = drafts.find((item) => item.id === id);
      if (draft) draftFiles.delete(draft.bookId);
      drafts = drafts.filter((d) => d.id !== id);
    },
    readingHistory: async () => history,
    forgetReading: async (bookId) => {
      history = history.filter((h) => h.bookId !== bookId);
    },
    rateInHistory: async (bookId, stars) => {
      history = history.flatMap((h) => (h.bookId !== bookId ? [h] : !h.status && stars == null ? [] : [{ ...h, stars }]));
    },
    markSuggestion: async (key, title, authors, status, stars) => {
      const bookId = `suggested:${key}`;
      const was = history.find((h) => h.bookId === bookId);
      history = history.filter((h) => h.bookId !== bookId);
      if (!status && stars == null) return;
      const finishedAt = status ? (was?.status === status ? was.finishedAt : new Date().toISOString()) : null;
      history = [{ bookId, title, authors, status, stars, finishedAt, inLibrary: false }, ...history];
    },
    catalogs: async () => catalogs,
    saveCatalog: async ({ password, ...input }) => {
      const saved: CatalogView = {
        id: input.id ?? crypto.randomUUID(),
        name: input.name.trim() || new URL(input.url).host,
        url: input.url,
        username: input.username || null,
        hasPassword: !!password || !!catalogs.find((c) => c.id === input.id)?.hasPassword,
        kind: "opds",
      };
      catalogs = [...catalogs.filter((c) => c.id !== saved.id), saved];
      return saved;
    },
    saveAbsServer: async ({ password, ...input }) => {
      if (!input.id && !password) throw new Error("Enter the password to sign in to that server.");
      const saved: CatalogView = {
        id: input.id ?? crypto.randomUUID(),
        name: input.name.trim() || "Audiobookshelf",
        url: input.url,
        username: input.username || null,
        hasPassword: true,
        kind: "audiobookshelf",
      };
      catalogs = [...catalogs.filter((c) => c.id !== saved.id), saved];
      return saved;
    },
    removeCatalog: async (id) => {
      catalogs = catalogs.filter((c) => c.id !== id);
    },
    signOutAbsServer: async (id) => {
      catalogs = catalogs.map((c) => (c.id === id ? { ...c, hasPassword: false } : c));
    },
    catalogFeed: async (_id, url) => {
      await new Promise((r) => setTimeout(r, 300));
      return feed(url);
    },
    catalogSearch: async (_id, _search, words) => {
      await new Promise((r) => setTimeout(r, 300));
      const found = CLASSICS.map(book).filter((b) => `${b.title} ${b.authors}`.toLowerCase().includes(words.toLowerCase()));
      return { url: "search", title: `Results for “${words}”`, entries: found, next: null, previous: null, search: "search?q={searchTerms}" };
    },
    downloadFromCatalog: async () => {
      await new Promise((r) => setTimeout(r, 600));
    },
    setWritingCover: async (id) => (await calls.writingProjects()).find((p) => p.id === id)!,
    setWritingCoverPicture: async (id, bytes, extension) => {
      const picture = `picture:made-${crypto.randomUUID()}.${extension}`;
      pictures.set(picture, URL.createObjectURL(new Blob([bytes as BlobPart], { type: extension === "png" ? "image/png" : "image/jpeg" })));
      const row = tables.writing_projects.get(id)!;
      await store.write("writing_project", { ...row, cover: picture, updated_at: new Date().toISOString() });
      return (await calls.writingProjects()).find((p) => p.id === id)!;
    },
    pickWritingCover: async () => null,
    pickEpubSavePath: async (fileName) => fileName,
    saveWritingEpub: async () => {},
    pickExportPath: async (fileName) => fileName,
    saveExportFile: async () => {},
    printBook: (html) => printInBrowser(html),
    copyCheck: async (sections) => {
      // The sample: the first chapter's opening seems to be in a library book.
      const words = (sections[0]?.text ?? "").split(/\s+/).filter(Boolean).slice(0, 16);
      for (let done = 0; done <= 40; done += 10) {
        progress.forEach((l) => l({ done, total: 40 }));
        await new Promise((r) => setTimeout(r, 120));
      }
      return words.length >= 12 ? [{ bookId: "sample", title: "The Harbour Lamps", author: "M. Calloway", words: words.length, passages: [{ section: 0, words: words.length, text: words.join(" ") }] }] : [];
    },
    copyCheckStop: async () => undefined,
    onCopyCheckProgress: (listener) => {
      progress.add(listener);
      return () => void progress.delete(listener);
    },
  };
}
