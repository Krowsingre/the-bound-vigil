import { workspaceHost } from "../shell/workspaceFrame";
import { freshTabs, newTabId, readTabs, writeTabs, type BrowserTab, type TabsState } from "./browserTabs";
import { homeOf } from "./browserPrefs";

type SplitSource = { owner: Element | null; read: () => TabsState; ready: (id: string) => boolean; settle: () => Promise<boolean>; retiring: (id: string) => boolean; detach: (ids: ReadonlySet<string>) => void };
type Recipient = { read: () => TabsState; adopt: (state: TabsState, ready: ReadonlySet<string>) => void };
const host = workspaceHost as Window & { tbvSplitTabs?: { source?: SplitSource; recipient?: Recipient; pending?: { tabs: TabsState; ready: Set<string> } } };
const state = () => host.tbvSplitTabs ??= {};
export function registerSplitTabSource(source: SplitSource) { state().source = source; }
export function registerMainTabRecipient(recipient: Recipient) {
  state().recipient = recipient;
  return () => { if (state().recipient === recipient) delete state().recipient; };
}
export function pendingSplitTabs() { return state().pending; }
export function finishSplitTabReadiness() { delete state().pending; }

function canMove(tab: BrowserTab) {
  return !tab.private && (/^https?:\/\//i.test(tab.url) || (!!tab.pinned && tab.url === "tbv:start"));
}
export function mergeSplitTabs(primary: TabsState, secondary: BrowserTab[]): TabsState {
  const ids = new Set(primary.tabs.map((tab) => tab.id));
  const moved = secondary.filter((tab) => {
    if (ids.has(tab.id) || !canMove(tab)) return false;
    ids.add(tab.id);
    return true;
  });
  const tabs = [...primary.tabs, ...moved];
  return { active: primary.active, tabs: [...tabs.filter((tab) => tab.pinned), ...tabs.filter((tab) => !tab.pinned)] };
}

/** Called before the secondary document is disposed. A failed save leaves the split in place. */
export async function moveSplitTabs(owner: HTMLIFrameElement): Promise<number | null> {
  const session = state(), source = session.source;
  if (!source || source.owner !== owner) return 0;
  if (!(await source.settle())) return null;
  const secondary = source.read(), ids = new Set(secondary.tabs.filter(canMove).map((tab) => tab.id));
  if (!ids.size) { delete session.source; return 0; }
  const home = homeOf(), primary = session.recipient?.read() ?? session.pending?.tabs ?? readTabs(home, false);
  // A native view already closing must not later close the replacement.
  const replacements = new Map([...ids].filter((id) => source.retiring(id)).map((id) => [id, newTabId()]));
  const incoming = secondary.tabs.map((tab) => ({ ...tab, id: replacements.get(tab.id) ?? tab.id,
    opener: tab.opener ? replacements.get(tab.opener) ?? tab.opener : undefined }));
  const merged = mergeSplitTabs(primary, incoming), ready = new Set([...ids].filter((id) => source.ready(id)));
  if (!writeTabs(merged, false)) return null;
  if (!writeTabs(freshTabs(home), true)) { writeTabs(primary, false); return null; }
  source.detach(ids);
  delete session.source;
  if (session.recipient) session.recipient.adopt(merged, ready);
  else session.pending = { tabs: merged, ready: new Set([...(session.pending?.ready ?? []), ...ready]) };
  return ids.size;
}
