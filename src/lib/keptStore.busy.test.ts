import { vi } from "vitest";

const key = "tbv.bible.translation";
let library: [string, string][] = [];

vi.mock("../api", () => ({
  isApp: true,
  api: {
    getSetting: async () => null,
    setSetting: async () => undefined,
    onSync: () => () => undefined,
    keptLists: async () => library,
    setKeptList: async (name: string, items: string) => {
      // Someone picks another translation while this is being saved.
      localStorage.setItem(key, "web");
      library = [[name, items]];
    },
  },
}));

test("an edit made while the library is busy isn't overwritten", async () => {
  localStorage.setItem(key, "kjv");
  const { restoreKept } = await import("./keptStore");
  await restoreKept();
  expect(localStorage.getItem(key)).toBe("web");
  expect(JSON.parse(library[0][1])[key]["="].v).toBe("kjv");
  localStorage.clear();
});
