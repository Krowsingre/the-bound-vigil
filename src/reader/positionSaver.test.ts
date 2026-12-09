import { describe, expect, it, vi } from "vitest";
import { createPositionSaver, positionKey } from "./positionSaver";

const at = (cfi: string, fraction = 0.5) => ({ cfi, totalProgression: fraction, format: "epub" });

describe("positionSaver", () => {
  it("doesn't write a place the page reports again without moving", async () => {
    const save = vi.fn(() => Promise.resolve());
    const saver = createPositionSaver(save);
    expect(saver.note(at("a"))).toBe(true);
    expect(await saver.flush()).toBe(true);
    expect(saver.note(at("a"))).toBe(false);
    expect(await saver.flush()).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("doesn't write the place the book opened at", async () => {
    const save = vi.fn(() => Promise.resolve());
    const saver = createPositionSaver(save);
    saver.seed(at("start", 0.1));
    expect(saver.note(at("start", 0.1))).toBe(false);
    expect(await saver.flush()).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("writes only the latest of several moves", async () => {
    const save = vi.fn((_: unknown) => Promise.resolve());
    const saver = createPositionSaver(save);
    saver.note(at("a", 0.1));
    saver.note(at("b", 0.2));
    saver.note(at("c", 0.3));
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toMatchObject({ cfi: "c" });
  });

  it("moving away and back to the saved place leaves nothing to write", async () => {
    const save = vi.fn(() => Promise.resolve());
    const saver = createPositionSaver(save);
    saver.note(at("a"));
    await saver.flush();
    saver.note(at("b"));
    saver.note(at("a"));
    expect(await saver.flush()).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("asks for a sync on leaving only after a new place was written", async () => {
    const saver = createPositionSaver(() => Promise.resolve());
    expect(saver.takeUnsent()).toBe(false);
    saver.note(at("a"));
    await saver.flush();
    expect(saver.takeUnsent()).toBe(true);
    expect(saver.takeUnsent()).toBe(false);
    // Locking the phone again without turning a page sends nothing.
    await saver.flush();
    expect(saver.takeUnsent()).toBe(false);
  });

  it("waits for a position already being written before allowing a private switch", async () => {
    let complete!: () => void;
    const saver = createPositionSaver(() => new Promise<void>((resolve) => { complete = resolve; }));
    saver.note(at("a"));
    const automatic = saver.flush();
    const finished = vi.fn();
    const handoff = saver.flush(true).then(finished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    complete();
    expect(await automatic).toBe(true);
    await handoff;
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it("serializes timer writes so an older completion cannot overwrite the latest place", async () => {
    let firstDone!: () => void;
    const save = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { firstDone = resolve; }))
      .mockResolvedValue(undefined);
    const saver = createPositionSaver(save);
    saver.note(at("first"));
    const first = saver.flush();
    await Promise.resolve();
    saver.note(at("intermediate"));
    const timer = saver.flush();
    saver.note(at("latest"));
    const exit = saver.flush(true);
    await Promise.resolve();
    expect(save).toHaveBeenCalledTimes(1);
    firstDone();
    await Promise.all([first, timer, exit]);
    expect(save.mock.calls.map(([a]) => a.cfi)).toEqual(["first", "latest"]);
  });

  it("can report a failed private switch save while preserving the spot to retry", async () => {
    const save = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce(undefined);
    const saver = createPositionSaver(save);
    saver.note(at("a"));
    await expect(saver.flush(true)).rejects.toThrow("busy");
    expect(await saver.flush()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("keeps a place that couldn't be written, for the next try", async () => {
    let fail = true;
    const save = vi.fn(() => (fail ? Promise.reject(new Error("busy")) : Promise.resolve()));
    const saver = createPositionSaver(save);
    saver.note(at("a"));
    expect(await saver.flush()).toBe(false);
    fail = false;
    expect(await saver.flush()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("tells places apart by file and how far through", () => {
    expect(positionKey(at("a", 0.5))).not.toBe(positionKey(at("a", 0.6)));
    expect(positionKey({ ...at("a"), format: "pdf" })).not.toBe(positionKey(at("a")));
    expect(positionKey(at("a", 0.500001))).toBe(positionKey(at("a", 0.500002)));
  });
});

describe("pendingChapter", () => {
  it("names the chapter of the place waiting to be written", async () => {
    const saver = createPositionSaver(() => Promise.resolve());
    expect(saver.pendingChapter()).toBeUndefined();
    saver.note({ cfi: "a", totalProgression: 0.1, chapter: "Two" });
    expect(saver.pendingChapter()).toBe("Two");
    await saver.flush();
    expect(saver.pendingChapter()).toBeUndefined();
  });
});
