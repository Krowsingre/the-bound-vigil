import { fireEvent, render, screen, within } from "@testing-library/react";
import { SearchBox } from "../components/SearchBox";
import { ReaderSearch } from "./ReaderSearch";
import type { SearchResult } from "../vendor/foliate-js/view.js";

test("Clear removes the query and results but keeps search open and focused", async () => {
  const clear = vi.fn();
  const run = vi.fn(async function* (): AsyncGenerator<SearchResult> {
    yield { label: "Chapter one", subitems: [{ cfi: "test", excerpt: { pre: "A ", match: "walkway", post: " continues" } }] };
    yield "done";
  });
  render(<ReaderSearch run={run} clear={clear} onGo={vi.fn()} />);
  const input = screen.getByRole("searchbox", { name: "Search in this book" });
  const search = screen.getByRole("search");
  fireEvent.change(input, { target: { value: "walkway" } });
  fireEvent.submit(search);
  await screen.findByRole("option");
  const button = within(search).getByRole("button", { name: "Clear search" });
  expect(button).toHaveTextContent("Clear");
  fireEvent.click(button);
  expect(input).toHaveValue("");
  expect(input).toHaveFocus();
  expect(search).toBeInTheDocument();
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(clear).toHaveBeenCalledTimes(2);
});

test("other searches retain their icon-only clear control", () => {
  render(<SearchBox aria-label="Find a book" value="title" onValue={vi.fn()} />);
  const clear = screen.getByRole("button", { name: "Clear search" });
  expect(clear).not.toHaveTextContent("Clear");
  expect(clear.querySelector("svg")).not.toBeNull();
});
