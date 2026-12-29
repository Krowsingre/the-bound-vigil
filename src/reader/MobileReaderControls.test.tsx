import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ListeningBar, ListeningDock, ListeningSheet, type NarrationPlace } from "./ListeningSheet";
import { ReaderTopBar } from "./ReaderBars";
import { DEFAULT_SETTINGS } from "./settings";
import type { ReadAloud } from "./useReadAloud";
import type { ReadAlong } from "./useReadAlong";

vi.mock("../audio/player", async (importOriginal) => ({
  ...await importOriginal<typeof import("../audio/player")>(),
  usePlayer: () => ({ book: null }),
}));

const bar = {
  title: "Test book", focus: false, overlay: true, mobile: true,
  onHome: vi.fn(), contentsOpen: false, onToggleContents: vi.fn(),
  onToggleFocus: vi.fn(),
  textSettings: <button>Appearance</button>, readAloud: <button>Listening</button>,
  bookmarked: false, onToggleBookmark: vi.fn(), notesOpen: false, noteCount: 0,
  onToggleNotes: vi.fn(), menu: [],
};

const narration: NarrationPlace = {
  chapters: [], current: 0, elapsedMs: 0, totalMs: 20_000, seek: vi.fn(), goChapter: vi.fn(),
};

const readAlong: ReadAlong = {
  audiobookId: null, following: false, toggle: vi.fn(), lineUp: null,
  linesUp: false, manual: false, playing: false, follow: vi.fn(), playPause: vi.fn(),
};

function readingAloud(): ReadAloud {
  return {
    unavailable: null, status: "playing", voices: [], voice: null, error: null,
    play: vi.fn(), pause: vi.fn(), toggle: vi.fn(), stop: vi.fn(),
    prevSentence: vi.fn(), nextSentence: vi.fn(), skipSentences: vi.fn(),
  };
}

function ListeningExample({ docked, mobile, readAloud }: {
  docked?: boolean; mobile?: boolean; readAloud: ReadAloud;
}) {
  const [open, setOpen] = useState(false);
  return <div className="menu-root">
    <button onClick={() => setOpen(true)}>Show Listening</button>
    {open && <ListeningSheet docked={docked} mobile={mobile} mode="narration"
      onMode={() => {}} onClose={() => setOpen(false)} readAloud={readAloud} readAlong={readAlong}
      ebookId="test" narration={narration} settings={DEFAULT_SETTINGS} onSettings={() => {}}
      lang="en" timer={{ kind: "off" }} onTimer={() => {}} />}
    <ListeningDock mobile={mobile} sheetOpen={open} onOpen={() => setOpen(true)}
      title="Test book" readAloud={readAloud} readAlong={readAlong} narration={narration}
      bookLeftMs={20_000} settings={DEFAULT_SETTINGS} timer={{ kind: "off" }} onTimer={() => {}} raised={false} />
  </div>;
}

describe("mobile reader controls", () => {
  it("a sideways iPad gets the computer's bar: listening, bookmark and •••, the rest in side panels", () => {
    const { container } = render(<ReaderTopBar {...bar} overlay={false} translate={<button>Translate</button>} />);
    expect(container.querySelector(".reader-top-row-mobile")).toBeNull();
    for (const name of ["Back to Sanctum", "Focus Mode", "Listening", "Bookmark this page", "More"]) {
      expect(screen.getByRole("button", { name })).toBeVisible();
    }
    for (const name of ["Contents", "Appearance", "Translate", "Highlights & Notes"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(container.querySelector(".window-controls")).toBeNull();
  });

  it.each([true])("exposes every tool with no chevron (overlay: %s)", (overlay) => {
    const { container } = render(<ReaderTopBar {...bar} overlay={overlay} translate={<button>Translate</button>} />);
    const row = container.querySelector(".reader-top-row-mobile")!;
    expect(row).not.toBeNull();
    expect(row.children[0]).toBe(screen.getByRole("button", { name: "Back to Sanctum" }));
    const tools = within(row.children[1] as HTMLElement);
    for (const name of ["Contents", "Appearance", "Translate", "Listening", "Bookmark this page", "Highlights & Notes"]) {
      expect(tools.getByRole("button", { name })).toBeVisible();
    }
    expect(row.children[2]).toContainElement(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("button", { name: "Show tools" })).not.toBeInTheDocument();
  });

  it("preserves focus mode and compact desktop's existing fold", () => {
    const { container, rerender } = render(<ReaderTopBar {...bar} focus />);
    expect(container.querySelector(".reader-top")).toHaveAttribute("inert");
    rerender(<ReaderTopBar {...bar} mobile={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Show tools" }));
    expect(screen.getByRole("button", { name: "Contents" })).toBeVisible();
  });

  it.each([true, false])("closes the mobile panel without changing narration (docked: %s)", (docked) => {
    const ra = readingAloud();
    render(<ListeningExample docked={docked} mobile readAloud={ra} />);
    const open = screen.getByRole("button", { name: "Show Listening" });
    fireEvent.click(open);
    const dialog = screen.getByRole("dialog", { name: "Listening" });
    const close = within(dialog).getByRole("button", { name: "Close listening controls" });
    const scrolling = dialog.querySelector(".listen-scroll")!;
    expect(scrolling).toContainElement(within(dialog).getByRole("button", { name: "Pause" }));
    expect(scrolling).not.toContainElement(close);
    fireEvent.click(close);
    expect(dialog).not.toBeInTheDocument();
    expect(ra.pause).not.toHaveBeenCalled();
    expect(ra.stop).not.toHaveBeenCalled();
    expect(ra.toggle).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(screen.getByRole("button", { name: "Pause" })).toBeVisible();
  });

  it("leaves desktop's docked controls unchanged", () => {
    render(<ListeningExample docked readAloud={readingAloud()} />);
    fireEvent.click(screen.getByRole("button", { name: "Show Listening" }));
    expect(screen.queryByRole("button", { name: "Close listening controls" })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Listening" })).not.toBeInTheDocument();
  });

  it("dismisses only the narration mini bar and reopens through the listening control", () => {
    const ra = readingAloud();
    render(<ListeningExample mobile readAloud={ra} />);
    const mini = screen.getByRole("region", { name: "Listening" });
    const back = within(mini).getByRole("button", { name: "Back 30 seconds" });
    expect(back.querySelector("path")).toHaveAttribute("d", "M14.5 6.5 9 12l5.5 5.5");
    fireEvent.click(back);
    expect(ra.skipSentences).toHaveBeenLastCalledWith(-1, 4);
    fireEvent.click(within(mini).getByRole("button", { name: "Hide narration mini bar" }));
    expect(mini).not.toBeInTheDocument();
    expect(ra.pause).not.toHaveBeenCalled();
    expect(ra.stop).not.toHaveBeenCalled();
    expect(ra.toggle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show Listening" }));
    const dialog = within(screen.getByRole("dialog", { name: "Listening" }));
    expect(dialog.getByRole("button", { name: "Pause" })).toBeVisible();
    const rewind = dialog.getByRole("button", { name: "−30s" });
    const forward = dialog.getByRole("button", { name: "+30s" });
    expect(rewind.querySelector("path")).toHaveAttribute("d", "M14.5 6.5 9 12l5.5 5.5");
    expect(forward.querySelector("path")).toHaveAttribute("d", "M9.5 6.5 15 12l-5.5 5.5");
    fireEvent.click(forward);
    expect(ra.skipSentences).toHaveBeenLastCalledWith(1, 4);
    fireEvent.click(dialog.getByRole("button", { name: "Close listening controls" }));
    expect(screen.getByRole("region", { name: "Listening" })).toBeVisible();
  });

  it.each([["narration", false], ["immersion", true]] as const)("does not add the mini close button to %s (mobile: %s)", (mode, mobile) => {
    render(<ListeningBar mode={mode} mobile={mobile} title="Test book" left="2 min left"
      playing rate="1×" onPlay={() => {}} onBack={() => {}} onOpen={() => {}} />);
    expect(screen.queryByRole("button", { name: "Hide narration mini bar" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back 30 seconds" }).querySelector("path"))
      .not.toHaveAttribute("d", "M14.5 6.5 9 12l5.5 5.5");
  });
});


it.each([true, false])("keeps desktop Home and the focus toggle available (compact: %s)", (overlay) => {
  const onToggleFocus = vi.fn();
  const { container, rerender } = render(<ReaderTopBar {...bar} overlay={overlay} mobile={false} focus onToggleFocus={onToggleFocus} />);
  expect(container.querySelector(".reader-top")).not.toHaveAttribute("inert");
  expect(screen.getByRole("button", { name: "Back to Sanctum" })).toBeVisible();
  const focus = screen.getByRole("button", { name: "Focus Mode" });
  expect(focus).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(focus);
  expect(onToggleFocus).toHaveBeenCalledOnce();
  rerender(<ReaderTopBar {...bar} overlay={overlay} mobile={false} focus={false} onToggleFocus={onToggleFocus} />);
  expect(screen.getByRole("button", { name: "Focus Mode" })).toHaveAttribute("aria-pressed", "false");
});
