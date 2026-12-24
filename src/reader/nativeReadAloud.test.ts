import { keepInClearView, stageNarration } from "./nativeReadAloud";
import type { View } from "../vendor/foliate-js/view.js";

const doc = (text: string) => new DOMParser().parseFromString(`<html lang="en"><body><p>${text}</p></body></html>`, "text/html");

test("stages actual sentence ranges across chapters without changing the visible section", async () => {
  const current = doc("Earlier sentence. Start with this sentence.");
  const future = vi.fn(async () => doc("The next chapter starts here. There is another sentence."));
  const visible = current.createRange();
  visible.setStart(current.querySelector("p")!.firstChild!, "Earlier sentence. ".length);
  visible.setEnd(current.querySelector("p")!.firstChild!, current.querySelector("p")!.textContent!.length);
  const goTo = vi.fn();
  const view = {
    book: { sections: [
      {},
      { createDocument: vi.fn(), linear: "no" },
      { createDocument: future },
    ] },
    lastLocation: { section: { current: 0 }, range: visible },
    renderer: { goTo, getContents: () => [{ index: 0, doc: current }] },
    getCFI: (index: number, range: Range) => `${index}/${range.startOffset}`,
  } as unknown as View;
  const queue = await stageNarration(view, new AbortController().signal, "en");
  expect(queue.map(({ text, section }) => [text, section])).toEqual([
    ["Start with this sentence.", 0],
    ["The next chapter starts here.", 2],
    ["There is another sentence.", 2],
  ]);
  expect(queue[0].cfi).toBe("0/18");
  expect(queue[1].cfi).toBe("2/0");
  expect(future).toHaveBeenCalledOnce();
  expect(goTo).not.toHaveBeenCalled();
});

test("stopping while the chapters are loading does not return a partial queue", async () => {
  const controller = new AbortController();
  const view = {
    book: { sections: [{ createDocument: async () => {
      controller.abort();
      return doc("Never read this.");
    } }] },
    renderer: { getContents: () => [] },
  } as unknown as View;
  expect(await stageNarration(view, controller.signal, "en")).toEqual([]);
});

describe("keepInClearView", () => {
  const rect = (top: number, height: number) => ({ top, bottom: top + height, height, width: 300, left: 0, right: 300, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const setup = (sentenceTop: number, { flow = "scrolled", fade = "" } = {}) => {
    const reader = document.createElement("div");
    reader.className = fade ? "reader has-fade" : "reader";
    if (fade) reader.style.setProperty("--fade", fade);
    const scrollByPixels = vi.fn();
    const v = document.createElement("div") as unknown as View;
    reader.append(v as unknown as HTMLElement);
    document.body.append(reader);
    Object.assign(v, {
      isFixedLayout: false,
      renderer: { scrolled: flow === "scrolled", scrollByPixels },
      getBoundingClientRect: () => rect(0, 600),
    });
    const range = document.createRange();
    range.getBoundingClientRect = () => rect(sentenceTop, 40);
    return { v, range, scrollByPixels };
  };

  test("leaves a sentence alone in the clear part of the page", () => {
    const { v, range, scrollByPixels } = setup(300);
    expect(keepInClearView(v, range)).toBe(false);
    expect(scrollByPixels).not.toHaveBeenCalled();
  });

  test("brings a sentence past the page's bottom edge up a third of the way down", () => {
    const { v, range, scrollByPixels } = setup(580);
    expect(keepInClearView(v, range)).toBe(true);
    expect(scrollByPixels).toHaveBeenCalledWith(380);
  });

  test("a sentence in focus mode's faded edge counts as hidden", () => {
    const { v, range, scrollByPixels } = setup(520, { fade: "16%" });
    expect(keepInClearView(v, range)).toBe(true);
    expect(scrollByPixels).toHaveBeenCalledWith(320);
  });

  test("turned pages are left to turn", () => {
    const { v, range, scrollByPixels } = setup(580, { flow: "paginated" });
    expect(keepInClearView(v, range)).toBe(false);
    expect(scrollByPixels).not.toHaveBeenCalled();
  });
});

test("a chapter with no language label uses the book's language, then English", async () => {
  const bare = () => new DOMParser().parseFromString("<html><body><p>First sentence. Second sentence.</p></body></html>", "text/html");
  const viewOf = (chapter: Document) => ({
    book: { sections: [{}] },
    lastLocation: { section: { current: 0 } },
    renderer: { getContents: () => [{ index: 0, doc: chapter }] },
    getCFI: (index: number, range: Range) => `${index}/${range.startOffset}`,
  } as unknown as View);
  const french = await stageNarration(viewOf(bare()), new AbortController().signal, "fr");
  expect(french.map(({ text, lang }) => [text, lang])).toEqual([["First sentence.", "fr"], ["Second sentence.", "fr"]]);
  for (const book of [null, "not a language!"]) {
    const queue = await stageNarration(viewOf(bare()), new AbortController().signal, book);
    expect(queue.map(({ text }) => text)).toEqual(["First sentence.", "Second sentence."]);
  }
});
