import { render, screen } from "@testing-library/react";
import { StarRating, Stars } from "./StarRating";

const fills = (element: HTMLElement) =>
  Array.from(element.querySelectorAll("svg path"), path => path.getAttribute("fill"));

test("Reader and Archive show the same solid and empty stars, including after clearing", () => {
  const ratings = (value: number | null) => <>
    <StarRating value={value} onChange={vi.fn()} label="Reader rating" />
    <StarRating value={value} onChange={vi.fn()} label="Archive rating" />
  </>;
  const { rerender } = render(ratings(3));
  const reader = screen.getByRole("slider", { name: "Reader rating" });
  const archive = screen.getByRole("slider", { name: "Archive rating" });
  expect(reader).toHaveAttribute("aria-valuetext", "3 of 5 stars");
  expect(fills(reader)).toEqual(["currentColor", "currentColor", "currentColor", "none", "none"]);
  expect(fills(archive)).toEqual(fills(reader));
  rerender(ratings(null));
  expect(reader).toHaveAttribute("aria-valuetext", "Not rated");
  expect(fills(reader)).toEqual(Array(5).fill("none"));
});

test("quarter-star fills resolve to their own SVG even when both views are mounted", () => {
  const { container } = render(<>
    <StarRating value={3.25} onChange={vi.fn()} />
    <Stars value={3.25} />
    <Stars value={3.75} />
  </>);
  const gradients = [...container.querySelectorAll("linearGradient")];
  expect(gradients).toHaveLength(3);
  expect(new Set(gradients.map(gradient => gradient.id)).size).toBe(3);
  expect(gradients.map(gradient => gradient.firstElementChild?.getAttribute("offset"))).toEqual(["25%", "25%", "75%"]);
  for (const gradient of gradients) {
    expect(gradient.closest("svg")?.querySelector("path")).toHaveAttribute("fill", `url(#${gradient.id})`);
  }
});
