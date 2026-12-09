import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { ToastProvider } from "../components/Toast";
import { ReadingGoalControl } from "./ReadingGoal";

const save = vi.hoisted(() => vi.fn(async (_books: number, _period: string) => undefined));
vi.mock("../api", () => ({ api: { setReadingGoal: save } }));

test("the desktop editor leaves the goal indicator mounted, restores focus and saves", async () => {
  const onChanged = vi.fn();
  render(<ToastProvider><ReadingGoalControl goal={{ books: 10, period: "month" }} finishedDates={[]} popover onChanged={onChanged} /></ToastProvider>);
  const trigger = screen.getByRole("button", { name: /Reading goal/ });
  const indicator = screen.getByText("Monthly goal");
  fireEvent.click(trigger);
  const editor = screen.getByRole("form", { name: "Reading goal" });
  expect(editor.closest(".reading-goal-popover")).not.toBeNull();
  expect(indicator).toBeInTheDocument();
  fireEvent.keyDown(within(editor).getByRole("textbox", { name: "Books" }), { key: "Escape" });
  expect(editor).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  fireEvent.change(screen.getByRole("textbox", { name: "Books" }), { target: { value: "12" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(12, "month"));
  await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
  expect(trigger).toHaveFocus();
});
