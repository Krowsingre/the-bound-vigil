const { addTime } = vi.hoisted(() => ({ addTime: vi.fn(async () => {}) }));
vi.mock("../api", async (original) => {
  const base = await original<typeof import("../api")>();
  return { ...base, api: { ...base.api, addTime } };
});
import { noteReading, recordReading, recordTime } from "./recordTime";

beforeEach(() => {
  vi.useFakeTimers();
  addTime.mockClear();
});
afterEach(() => vi.useRealTimers());

const seconds = () => addTime.mock.calls.reduce((sum, call) => sum + (call as unknown as [string, string, number])[2], 0);

test("an idle reader stops waking the page, and a tap starts the clock again", async () => {
  const stop = recordReading();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  const counted = seconds();
  expect(counted).toBeGreaterThanOrEqual(590);
  expect(counted).toBeLessThanOrEqual(600);
  // Idle: nothing counted, and no timer left running.
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(seconds()).toBe(counted);
  expect(vi.getTimerCount()).toBe(0);
  // A tap: counting carries on from now, not from when it rested.
  noteReading();
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(60_000);
  stop();
  expect(seconds() - counted).toBeGreaterThanOrEqual(55);
  expect(seconds() - counted).toBeLessThanOrEqual(60);
  expect(vi.getTimerCount()).toBe(0);
});

test("a clock with nothing to count rests until woken", async () => {
  let playing = false;
  const clock = recordTime("listen", () => playing, 90_000);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  playing = true;
  clock.wake();
  await vi.advanceTimersByTimeAsync(40_000);
  playing = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(vi.getTimerCount()).toBe(0);
  clock.stop();
  expect(seconds()).toBeGreaterThanOrEqual(40);
  expect(seconds()).toBeLessThanOrEqual(45);
  expect(addTime.mock.calls.every((call) => (call as unknown as string[])[1] === "listen")).toBe(true);
});
