import { goalProgress, periodPassed } from "./ReadingGoal";

const now = new Date(2026, 6, 2, 12); // 2 July 2026, midday: about half the year gone.

test("a goal counts what was finished in its own period and says how it stands", () => {
  const dates = [new Date(2026, 6, 1).toISOString(), new Date(2026, 2, 3).toISOString(), new Date(2025, 11, 30).toISOString()];
  expect(periodPassed("year", now)).toBeCloseTo(0.5, 1);
  expect(goalProgress({ books: 4, period: "year" }, dates, now)).toMatchObject({ done: 2, pace: "on" });
  expect(goalProgress({ books: 10, period: "year" }, dates, now)).toMatchObject({ done: 2, pace: "behind", far: true });
  expect(goalProgress({ books: 7, period: "year" }, dates, now)).toMatchObject({ done: 2, pace: "behind", far: false });
  expect(goalProgress({ books: 2, period: "year" }, dates, now)).toMatchObject({ done: 2, pace: "met" });
  expect(goalProgress({ books: 1, period: "week" }, dates, now).done).toBe(1);
  expect(goalProgress({ books: 1, period: "day" }, dates, now)).toMatchObject({ done: 0, pace: "on" });
});
