// Collections for the browser preview, mirroring the core closely enough to
// look at the Collections page while designing. Never used in the app.

import { groupPlaces, placeIn, placesOf } from "../lib/details";

/** Where a book sorts in a series: its number, or just after the book a side story follows. */
const order = (b: BookPreview, name: string) => {
  const p = placeIn(b, name);
  return p?.number ?? (p?.after != null ? p.after + 0.001 : 1e9);
};
import type { Api } from "../api";
import { matches } from "../collections/rules";
import type {
  BookPreview,
  CollectionInput,
  CollectionKind,
  CollectionPreview,
  CollectionRef,
  CollectionRules,
  CollectionSummary,
  SmartKind,
} from "../api/types";

interface Stored {
  id: string;
  name: string;
  description: string | null;
  kind: CollectionKind;
  badge: string | null;
  picture: string | null;
  pinned: boolean;
  rules?: CollectionRules | null;
  createdAt: string;
  updatedAt: string;
  members: { bookId: string; addedAt: string }[];
}

const day = 86_400_000;
const stamp = () => new Date().toISOString();
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
const coverOf = ({ id, title, authors, coverPath }: BookPreview) => ({ id, title, authors, coverPath });
const SMART: SmartKind[] = ["in_progress", "up_next", "favorites", "read"];

type CollectionsApi = Pick<
  Api,
  | "getCollectionsOverview"
  | "getCollection"
  | "createCollection"
  | "countRuleMatches"
  | "updateCollection"
  | "deleteCollection"
  | "setCollectionPicture"
  | "pickCollectionPicture"
  | "setCollectionPictureFile"
  | "addToCollection"
  | "mergeCollections"
  | "removeFromCollection"
  | "moveCollection"
  | "moveInCollection"
  | "collectionsForBook"
>;

const PREVIEW_PHONE = { id: "preview-phone", name: "iPhone", kind: "phone" };

export function previewCollections(books: () => BookPreview[], empty: boolean) {
  const shelf = (id: string, name: string, badge: string, picture: string): Stored => ({
    id: `shelf:${id}`,
    name,
    description: null,
    kind: "shelf",
    badge,
    picture,
    pinned: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    members: [],
  });
  const byTitle = (...titles: string[]) =>
    titles
      .map((t) => books().find((b) => b.title === t))
      .filter((b): b is BookPreview => !!b)
      .map((b, i) => ({ bookId: b.id, addedAt: ago(20 - i) }));
  const own = (
    id: string,
    name: string,
    extra: Partial<Stored>,
    titles: string[],
    createdDaysAgo: number,
  ): Stored => ({
    id,
    name,
    description: null,
    kind: "collection",
    badge: null,
    picture: null,
    pinned: false,
    createdAt: ago(createdDaysAgo),
    updatedAt: ago(createdDaysAgo),
    members: byTitle(...titles),
    ...extra,
  });

  let stored: Stored[] = [
    shelf("want_to_read", "Queue Shelf", "bookmark", "gallery:forest-shrine"),
    shelf("send_to_device", "Sent to device", "phone", "gallery:stormlight-beacon"),
    ...(empty
      ? []
      : [
          own(
            "c1",
            "Gothic",
            {
              badge: "moon",
              picture: "gallery:moonlit-towers",
              pinned: true,
              description: "Old houses, long shadows and letters that arrive too late.",
            },
            ["Dracula", "Frankenstein", "Wuthering Heights", "The Turn of the Screw", "The Woman in White", "The Moonstone"],
            40,
          ),
          own(
            "c2",
            "Long Victorians",
            { kind: "reading_list", badge: "hourglass", description: "The big ones, one per winter." },
            ["Middlemarch", "Bleak House", "North and South", "Anna Karenina", "The Brothers Karamazov"],
            30,
          ),
          own(
            "c3",
            "Adventure",
            { badge: "compass", picture: "gallery:stormbound-harbor", description: "Voyages, escapes and maps with edges." },
            [
              "Twenty Thousand Leagues Under the Seas",
              "Around the World in Eighty Days",
              "The Time Machine",
              "The War of the Worlds",
              "The Count of Monte Cristo",
            ],
            22,
          ),
          own("c4", "Austen & the Brontës", { badge: "feather" }, ["Persuasion", "Emma", "Jane Eyre", "Wuthering Heights"], 12),
          own("c5", "Russian winters", { badge: "tower", picture: "gallery:winter-valley" }, ["Anna Karenina", "Crime and Punishment", "The Brothers Karamazov"], 6),
          own("c6", "Comfort reads", { badge: "lantern", kind: "reading_list" }, ["Little Women", "The Secret Garden"], 2),
        ]),
  ];

  const live = () => new Map<string, BookPreview>(books().map((b) => [b.id, b]));

  const shelfBooks: Record<string, (b: BookPreview) => boolean> = {
    "shelf:want_to_read": (b) => b.wantToRead,
    "shelf:send_to_device": (b) => !!b.phoneWanted,
  };
  const smartBooks: Record<SmartKind, (b: BookPreview) => boolean> = {
    recently_added: (b) => Date.now() - Date.parse(b.addedAt) < 7 * day,
    unread: (b) => b.status === "unread",
    read: (b) => b.status === "read" || b.status === "dropped",
    in_progress: (b) => b.status === "in_progress",
    favorites: (b) => b.favorite,
    up_next: (b) => b.wantToRead,
    send_to_device: (b) => !!b.phoneWanted,
  };

  function membersOf(c: Stored): BookPreview[] {
    if (c.kind === "shelf") return books().filter(shelfBooks[c.id] ?? (() => false));
    if (c.rules) return books().filter((b) => matches(b, c.rules!)).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    const map = live();
    const list = c.members.map((m) => map.get(m.bookId)).filter((b): b is BookPreview => !!b);
    return c.kind === "reading_list" ? list : list.reverse();
  }

  function averageRating(list: BookPreview[]): number | null {
    const rated = list.map((b) => b.rating).filter((r): r is number => r !== null);
    return rated.length ? rated.reduce((a, b) => a + b, 0) / rated.length : null;
  }

  function summary(c: Stored): CollectionSummary {
    const members = membersOf(c);
    const coverBook = c.picture?.startsWith("cover:") ? live().get(c.picture.slice(6)) : undefined;
    return {
      id: c.id,
      name: c.name,
      description: c.description,
      kind: c.kind,
      badge: c.badge,
      picture: c.picture,
      picturePath: coverBook?.coverPath ?? null,
      pinned: c.pinned,
      rules: c.rules ?? null,
      count: members.length,
      rating: averageRating(members),
      covers: members.slice(0, 3).map(coverOf),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  const find = (id: string) => {
    const c = stored.find((x) => x.id === id);
    if (!c) throw new Error("that collection no longer exists");
    return c;
  };
  const change = (id: string, edit: (c: Stored) => Stored) => {
    stored = stored.map((c) => (c.id === id ? { ...edit(c), updatedAt: stamp() } : c));
    return summary(find(id));
  };

  function booksFor(ref: CollectionRef): BookPreview[] {
    if (ref.kind === "collection") return membersOf(find(ref.id));
    if (ref.kind === "series")
      return books()
        .filter((b) => placeIn(b, ref.name))
        .sort((a, b) => order(a, ref.name) - order(b, ref.name));
    if (ref.kind === "device") return ref.id === PREVIEW_PHONE.id ? onPhone() : [];
    return books().filter(smartBooks[ref.smart]);
  }
  /** The preview's pretend phone holds every third book. */
  const onPhone = () => books().filter((_, i) => i % 3 === 0);

  const api: CollectionsApi = {
    getCollectionsOverview: async () => {
      const series = new Map<string, BookPreview[]>();
      // A song's album isn't a series of books (series_summaries in the core).
      for (const b of books().filter((x) => x.audioType !== "music")) for (const { name } of groupPlaces(placesOf(b))) series.set(name, [...(series.get(name) ?? []), b]);
      return {
        pinned: stored.filter((c) => c.pinned && c.kind !== "shelf").map(summary),
        smart: SMART.map((kind) => {
          const list = books().filter(smartBooks[kind]);
          return { kind, count: list.length, rating: averageRating(list), covers: list.slice(0, 3).map(coverOf) };
        }),
        collections: stored.filter((c) => c.kind !== "shelf").map(summary),
        devices: onPhone().length ? [{ ...PREVIEW_PHONE, count: onPhone().length, rating: averageRating(onPhone()), covers: onPhone().slice(0, 3).map(coverOf) }] : [],
        series: [...series.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, list]) => ({
            name,
            count: list.length,
            authors: [...new Set(list.map((b) => b.authors[0]).filter(Boolean))],
            covers: list.slice(0, 3).map(coverOf),
          })),
      };
    },
    getCollection: async (ref) => ({
      collection: ref.kind === "collection" ? summary(find(ref.id)) : null,
      books: booksFor(ref),
    }),
    createCollection: async (input: CollectionInput) => {
      const name = input.name.trim();
      if (!name) throw new Error("give the collection a name");
      const c: Stored = {
        id: `c${Math.random().toString(36).slice(2)}`,
        name,
        description: input.description?.trim() || null,
        kind: input.kind,
        badge: input.badge ?? null,
        picture: null,
        pinned: input.pinned,
        rules: input.rules ?? null,
        createdAt: stamp(),
        updatedAt: stamp(),
        members: [],
      };
      stored = [...stored, c];
      return summary(c);
    },
    updateCollection: async (id, input) =>
      change(id, (c) =>
        c.kind === "shelf"
          ? { ...c, badge: input.badge ?? null, pinned: input.pinned }
          : {
              ...c,
              name: input.name.trim() || c.name,
              description: input.description?.trim() || null,
              kind: input.kind,
              badge: input.badge ?? null,
              pinned: input.pinned,
              rules: input.rules ?? null,
            },
      ),
    countRuleMatches: async (rules) => books().filter((b) => matches(b, rules)).length,
    deleteCollection: async (id) => {
      if (find(id).kind === "shelf") throw new Error("the built-in shelves can't be deleted");
      stored = stored.filter((c) => c.id !== id);
    },
    setCollectionPicture: async (id, picture) => change(id, (c) => ({ ...c, picture })),
    pickCollectionPicture: async () => {
      throw new Error("Choosing a picture from your computer works in the desktop app.");
    },
    setCollectionPictureFile: async () => {
      throw new Error("Choosing a picture from your computer works in the desktop app.");
    },
    addToCollection: async (id, bookIds) => {
      if (find(id).rules) throw new Error("this collection fills itself from its rules");
      change(id, (c) => ({
        ...c,
        members: [
          ...c.members,
          ...bookIds.filter((b) => !c.members.some((m) => m.bookId === b)).map((bookId) => ({ bookId, addedAt: stamp() })),
        ],
      }));
    },
    mergeCollections: async (keep, other) => {
      const [k, o] = [find(keep), find(other)];
      if (keep === other) throw new Error("choose a different collection to merge into");
      if (k.kind === "shelf" || o.kind === "shelf" || k.rules || o.rules) throw new Error("only collections you made by hand can be merged");
      const merged = change(keep, (c) => ({
        ...c,
        members: [...c.members, ...o.members.filter((m) => !c.members.some((n) => n.bookId === m.bookId)).map((m) => ({ bookId: m.bookId, addedAt: stamp() }))],
      }));
      stored = stored.filter((c) => c.id !== other);
      return merged;
    },
    removeFromCollection: async (id, bookId) => {
      change(id, (c) => ({ ...c, members: c.members.filter((m) => m.bookId !== bookId) }));
    },
    moveCollection: async (id, toIndex) => {
      const own = stored.filter((c) => c.kind !== "shelf");
      const from = own.findIndex((c) => c.id === id);
      if (from < 0) throw new Error("that collection no longer exists");
      const [c] = own.splice(from, 1);
      own.splice(Math.min(toIndex, own.length), 0, c);
      stored = [...stored.filter((x) => x.kind === "shelf"), ...own];
    },
    moveInCollection: async (id, bookId, toIndex) => {
      change(id, (c) => {
        const members = [...c.members];
        const from = members.findIndex((m) => m.bookId === bookId);
        if (from < 0) return c;
        const [m] = members.splice(from, 1);
        members.splice(Math.min(toIndex, members.length), 0, m);
        return { ...c, members };
      });
    },
    collectionsForBook: async (bookId) =>
      stored.filter((c) => c.kind !== "shelf" && c.members.some((m) => m.bookId === bookId)).map((c) => c.id),
  };

  /** The user's collections in the shape Home and the Library tab use. */
  const previews = (): CollectionPreview[] =>
    stored
      .filter((c) => c.kind !== "shelf")
      .map(summary)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ id, name, count, covers }) => ({
        id,
        name,
        count,
        coverPaths: covers.map((c) => c.coverPath).filter((p): p is string => !!p),
      }));

  return { api, previews };
}
