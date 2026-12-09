import { afterEach, expect, test, vi } from "vitest";
import { freshTabs, readTabs, writeTabs, type BrowserTab } from "./browserTabs";
import { finishSplitTabReadiness, mergeSplitTabs, moveSplitTabs, pendingSplitTabs, registerMainTabRecipient, registerSplitTabSource } from "./splitTabHandoff";

const tab = (id: string, opts: Partial<BrowserTab> = {}) => ({ id, url: `https://example.test/${id}`, title: id, ...opts });
const home = "tbv:start";
afterEach(() => { finishSplitTabReadiness(); localStorage.clear(); vi.restoreAllMocks(); });
function fixture(tabs = [tab("live"), tab("second"), tab("private",{private:true})]) {
  const owner = document.createElement("iframe"), secondary = {active:tabs[0].id,tabs};
  const primary = { active: "main", tabs: [tab("main")] }; const detach = vi.fn();
  writeTabs(primary,false); writeTabs(secondary,true);
  registerSplitTabSource({owner,read:()=>secondary,ready:(id)=>id==="live",retiring:()=>false,settle:async()=>true,detach});
  return { owner,secondary,primary,detach };
}
test("preserves order and selection and excludes blank and private tabs", () => {
  const initial={active:"main",tabs:[tab("main-pin",{pinned:true}),tab("main")]};
  const result=mergeSplitTabs(initial,[tab("sub-pin",{pinned:true}),tab("main"),tab("sub"),tab("hidden",{private:true}),...freshTabs(home).tabs]);
  expect(result.active).toBe("main");
  expect(result.tabs.map((it)=>it.id)).toEqual(["main-pin","sub-pin","main","sub"]);
});
test("handoff persists once and preserves the live native ID for later adoption", async () => {
  const {owner,detach}=fixture();
  expect(await moveSplitTabs(document.createElement("iframe"))).toBe(0);
  expect(await moveSplitTabs(owner)).toBe(2);
  expect(detach).toHaveBeenCalledWith(new Set(["live","second"]));
  expect(pendingSplitTabs()?.ready).toEqual(new Set(["live"]));
  expect(readTabs(home,false).tabs.map(t=>t.id)).toEqual(["main","live","second"]);
  expect(readTabs(home,true).tabs.map(t=>t.url)).toEqual([home]);
  expect(await moveSplitTabs(owner)).toBe(0);
});
test("mounted primary retains its current private tab in memory only", async () => {
  const {owner,primary}=fixture([tab("live"),tab("private",{private:true})]);
  const read=()=>({active:"main-private",tabs:[...primary.tabs,tab("main-private",{private:true})]});
  const adopt=vi.fn(), done=registerMainTabRecipient({read,adopt});
  try {
    expect(await moveSplitTabs(owner)).toBe(1);
    expect(adopt.mock.calls[0][0].active).toBe("main-private");
    expect(adopt.mock.calls[0][1]).toEqual(new Set(["live"]));
    expect(readTabs(home,false).tabs.map(t=>t.id)).toEqual(["main","live"]);
  } finally { done(); }
});
test("if clearing secondary storage fails, restore the primary and do not detach", async () => {
  const {owner,primary,secondary,detach}=fixture([tab("live")]);
  const set=Storage.prototype.setItem;
  vi.spyOn(Storage.prototype,"setItem").mockImplementation(function (this:Storage,name,value) {
    if(name.endsWith(".secondary")) throw Error("No space");
    set.call(this,name,value);
  });
  expect(await moveSplitTabs(owner)).toBeNull();
  expect(readTabs(home,false)).toEqual(primary);
  expect(readTabs(home,true)).toEqual(secondary);
  expect(detach).not.toHaveBeenCalled();
});
