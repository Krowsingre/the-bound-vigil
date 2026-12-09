import { createPositionSaver } from "./positionSaver";
import { prepareReaderExit } from "./prepareReaderExit";

test("reader stays in place until the running save and a later relocation both finish", async () => {
  let completeFirst!: () => void;
  let completeLast!: () => void;
  const save = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { completeFirst = resolve; }))
    .mockImplementationOnce(() => new Promise<void>((resolve) => { completeLast = resolve; }));
  const saver = createPositionSaver(save);
  saver.note({ cfi: "first" });
  void saver.flush();
  const enter = vi.fn();
  const leaving = prepareReaderExit(() => saver.flush(true)).then(enter);
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  saver.note({ cfi: "latest" });
  expect(enter).not.toHaveBeenCalled();
  completeFirst();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith({ cfi: "latest" });
  expect(enter).not.toHaveBeenCalled();
  completeLast();
  await leaving;
  expect(enter).toHaveBeenCalledOnce();
});

test("local save failure does not navigate and the next attempt retries; fullscreen errors don't block exit", async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error("storage unavailable")).mockResolvedValue(undefined);
  const release = vi.fn().mockRejectedValue(new Error("fullscreen unavailable"));
  const saver = createPositionSaver(save);
  saver.note({ cfi: "latest" });
  const enter = vi.fn();
  await expect(prepareReaderExit(() => saver.flush(true), release).then(enter)).rejects.toThrow("storage unavailable");
  expect(enter).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
  await prepareReaderExit(() => saver.flush(true), release).then(enter);
  expect(enter).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});
