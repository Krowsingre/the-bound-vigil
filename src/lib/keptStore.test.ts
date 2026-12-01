import { changesOf, itemsOf, KEPT_LISTS, valueOf } from "./keptStore";

const watch = KEPT_LISTS.watch["tbv.watch.list"];
const directions = KEPT_LISTS.directions["reader.directions"];
const bible = KEPT_LISTS.languages["tbv.bible.translation"];

test("each kind of stored value is told apart item by item", () => {
  const list = JSON.stringify([
    { kind: "author", name: " Le Guin " },
    { kind: "book", key: "dune" },
  ]);
  expect([...itemsOf(watch, list)!.keys()]).toEqual(["a:le guin", "b:dune"]);
  expect([
    ...itemsOf(directions, JSON.stringify({ "sha256:a": "rtl" }))!.entries(),
  ]).toEqual([["sha256:a", '"rtl"']]);
  expect([...itemsOf(bible, "kjv")!.entries()]).toEqual([["=", '"kjv"']]);
  expect(itemsOf(bible, null)).toBeNull();
});

test("only what changed here since the last match is sent, removals included", () => {
  const seen = {
    "a:le guin": JSON.stringify({ kind: "author", name: "Le Guin" }),
    "b:dune": JSON.stringify({ kind: "book", key: "dune" }),
  };
  const now = JSON.stringify([
    { kind: "author", name: "Le Guin" },
    { kind: "author", name: "Jemisin" },
  ]);
  expect(changesOf(watch, now, seen, {}, 9)).toEqual({
    "a:jemisin": { at: 9, v: { kind: "author", name: "Jemisin" } },
    "b:dune": { at: 9, v: null },
  });
});

test("the first time, what's here joins the library's list and nothing is taken away", () => {
  const library = {
    "a:le guin": { at: 1, v: { kind: "author", name: "Le Guin" } },
    "a:pratchett": { at: 1, v: { kind: "author", name: "Pratchett" } },
  };
  const here = JSON.stringify([
    { kind: "author", name: "Le Guin" },
    { kind: "author", name: "Jemisin" },
  ]);
  expect(changesOf(watch, here, undefined, library, 5)).toEqual({
    "a:jemisin": { at: 5, v: { kind: "author", name: "Jemisin" } },
  });
});

test("the library's list goes back into storage keeping this device's order", () => {
  const items = {
    "b:dune": { at: 1, v: { kind: "book", key: "dune" } },
    "a:le guin": { at: 1, v: { kind: "author", name: "Le Guin" } },
    "a:gone": { at: 2, v: null },
  };
  const here = JSON.stringify([
    { kind: "author", name: "Le Guin" },
    { kind: "author", name: "Gone" },
  ]);
  expect(JSON.parse(valueOf(watch, items, here)!)).toEqual([
    { kind: "author", name: "Le Guin" },
    { kind: "book", key: "dune" },
  ]);
  expect(valueOf(bible, { "=": { at: 1, v: "web" } }, null)).toBe("web");
  expect(valueOf(bible, { "=": { at: 1, v: null } }, "kjv")).toBeNull();
  expect(valueOf(directions, {}, null)).toBeNull();
});
