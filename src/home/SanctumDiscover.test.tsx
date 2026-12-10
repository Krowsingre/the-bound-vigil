import { fireEvent, render, screen, within } from "@testing-library/react";
import { ToastProvider } from "../components/Toast";
import { SANCTUM_DISCOVER_NAME, SanctumDiscover } from "./SanctumDiscover";

const fixture = vi.hoisted(() => ({ news: [] as { kind: string; title: string; key: string; authors: string[]; date: string | null; link: string | null }[] }));
vi.mock("../library/watchList", async (real) => ({ ...(await real<object>()), useWatch: () => fixture }));
const release = (title: string, date: string | null, link: string | null = null, kind = "announced") => ({
  kind, key: title, title, authors: ["A. Author"], date, link, coverUrl: null, foundAt: "2026-12-09",
});

test("Discover has three keyboard-navigable tabs and Sigils stay outside the changing panels", () => {
  const viewAll = vi.fn();
  const open = vi.fn();
  fixture.news = [
    release("Released", "2026-12-01", null, "released"),
    release("Next month", "2027-02"),
    release("Earliest", "2027-01-14", "https://www.audible.com/pd/Audiobook/example"),
    release("Unconfirmed", null, "https://audible.com.example.org/"), release("Another", null),
  ];
  render(<ToastProvider><SanctumDiscover random={() => <p>Random picks</p>} suggested={<p>Recommendations</p>}
    mobileSigils={<button type="button">Sigil shortcut</button>} onOpenLink={open} onViewAll={viewAll} /></ToastProvider>);
  const discover = screen.getByRole("region", { name: SANCTUM_DISCOVER_NAME });
  const random = within(discover).getByRole("tab", { name: "Random" });
  expect(random).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(random, { key: "ArrowRight" });
  const suggested = within(discover).getByRole("tab", { name: "Suggested Reading" });
  expect(suggested).toHaveFocus();
  expect(within(discover).getByRole("tabpanel", { name: "Suggested Reading" })).toHaveTextContent("Recommendations");
  fireEvent.keyDown(suggested, { key: "End" });
  const tab = within(discover).getByRole("tab", { name: "Coming Soon" });
  expect(tab).toHaveFocus();
  const panel = within(discover).getByRole("tabpanel", { name: "Coming Soon" });
  expect(within(panel).getAllByRole("listitem")).toHaveLength(3);
  expect(within(panel).getAllByRole("listitem")[0]).toHaveTextContent("Earliest");
  expect(within(panel).getAllByRole("listitem")[1]).toHaveTextContent("February 2027");
  expect(panel).not.toHaveTextContent("Released");
  expect(within(panel).getAllByText("Audiobook")).toHaveLength(1);
  expect(within(panel).queryByText("Ebook")).not.toBeInTheDocument();
  fireEvent.click(within(panel).getByRole("button", { name: /Earliest/ }));
  expect(open).toHaveBeenCalledWith("https://www.audible.com/pd/Audiobook/example");
  expect(panel).not.toContainElement(within(discover).getByRole("button", { name: "Sigil shortcut" }));
  const link = within(panel).getByRole("button", { name: "View all" });
  expect(link.closest(".room-tab-foot")).not.toBeNull();
  fireEvent.click(link);
  expect(viewAll).toHaveBeenCalledOnce();
});

test("desktop can hide Suggested Reading without breaking keyboard navigation", () => {
  fixture.news = [];
  render(<ToastProvider><SanctumDiscover random={() => <p>Random picks</p>} onOpenLink={vi.fn()} /></ToastProvider>);
  const random = screen.getByRole("tab", { name: "Random" });
  expect(screen.queryByRole("tab", { name: "Suggested Reading" })).not.toBeInTheDocument();
  fireEvent.keyDown(random, { key: "ArrowRight" });
  const coming = screen.getByRole("tab", { name: "Coming Soon" });
  expect(coming).toHaveFocus();
  expect(coming).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(coming, { key: "ArrowRight" });
  expect(random).toHaveFocus();
  expect(random).toHaveAttribute("aria-selected", "true");
});
