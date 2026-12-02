import { act, renderHook } from "@testing-library/react";
import { useHeldDraft } from "./heldDraft";

it("keeps a half-typed draft when the page goes away and comes back", () => {
  const first = renderHook(() => useHeldDraft("test.draft", ""));
  act(() => first.result.current[1]("Brandon"));
  first.unmount();
  const again = renderHook(() => useHeldDraft("test.draft", ""));
  expect(again.result.current[0]).toBe("Brandon");
});
