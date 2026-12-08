import { stageNarration } from "./nativeReadAloud";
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
