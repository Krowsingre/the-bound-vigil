import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CoverPreviewHost, previewCover } from "./CoverPreview";

describe("CoverPreview", () => {
  it("shows a cover large and closes it when shown again or clicked", () => {
    render(<CoverPreviewHost />);
    act(() => previewCover("cover.jpg", "Salt Roads"));
    expect(screen.getByRole("dialog", { name: "Cover for Salt Roads" })).toBeTruthy();
    act(() => previewCover("cover.jpg", "Salt Roads"));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => previewCover("cover.jpg", "Salt Roads"));
    fireEvent.click(screen.getByRole("button", { name: "Close cover preview" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does nothing without a cover", () => {
    render(<CoverPreviewHost />);
    act(() => previewCover(null, "Salt Roads"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
