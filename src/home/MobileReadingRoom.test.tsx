import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MobileReadingRoom } from "./MobileReadingRoom";

describe("mobile Reading Room", () => {
  it("places the real sections under the resume card in the approved order", () => {
    const openBook = vi.fn();
    const { container } = render(<MobileReadingRoom
      hero={<section aria-label="Continue reading"><button onClick={openBook}>Resume reading</button></section>}
      progress={<section aria-label="In Progress" />}
      recent={<section aria-label="Recently Added" />}
      discover={<section aria-label="Discover" />}
      activity={<section aria-label="Personal Activity" />}
      missing={<section aria-label="Missing from Your Library" />}
    />);
    const room = container.querySelector(".home-reading-room")!;
    expect(within(room as HTMLElement).getAllByRole("region").map(section => section.getAttribute("aria-label")))
      .toEqual(["Continue reading", "In Progress", "Recently Added", "Discover", "Personal Activity", "Missing from Your Library"]);
    fireEvent.click(screen.getByRole("button", { name: "Resume reading" }));
    expect(openBook).toHaveBeenCalledOnce();
    expect(screen.queryByRole("heading", { name: "Sanctum" })).not.toBeInTheDocument();
  });

  it("does not create blank progress or utility bands when the caller hides them", () => {
    const { container } = render(<MobileReadingRoom hero={false} progress={null} recent={<p>Recent</p>}
      discover={<p>Discover</p>} activity={false} missing={null} />);
    expect(container.querySelector(".reading-room-progress")).toBeNull();
    expect(container.querySelector(".reading-room-utility")).toBeNull();
  });
});
