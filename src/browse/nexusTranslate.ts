// Translate on a Nexus page (embre, 22 December): the words chosen go to the
// person's own AI (set up in Attunement), shown in a card right on the page;
// without one, the computer shows Google Translate in a panel beside the page.
import { api } from "../api";
import { baseLanguage, batches, languageName } from "../reader/translation";

/** The panel's own page, apart from the tabs. */
export const TRANSLATE_TAB = "nexus-translate";

const WIDTH_KEY = "tbv.nexus.translateWidth";
/** About a quarter of the page area on a computer screen. */
export const TRANSLATE_WIDTH = 420;
/** Below this, Google's page cuts off its own buttons. */
export const TRANSLATE_MIN = 360;

/** The panel's width, kept between uses, within its limits for `room` (the space for page and panel). */
export function translateWidth(room: number, wanted = readWidth()): number {
  const most = Math.max(TRANSLATE_MIN, Math.floor(room / 2));
  return Math.round(Math.min(most, Math.max(TRANSLATE_MIN, wanted)));
}

function readWidth(): number {
  try {
    const kept = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(kept) && kept > 0 ? kept : TRANSLATE_WIDTH;
  } catch {
    return TRANSLATE_WIDTH;
  }
}

export function keepTranslateWidth(width: number) {
  try {
    localStorage.setItem(WIDTH_KEY, String(Math.round(width)));
  } catch { /* kept for this time only */ }
}

/** The AI set up here, by the name it's shown with ("Claude"), or null. */
export async function aiName(): Promise<string | null> {
  try {
    return (await api.aiSetup?.())?.name ?? null;
  } catch {
    return null;
  }
}

const card = (tab: string, state: Record<string, string>) =>
  api.browserRead(tab, `window.__tbvTranslateCard ? window.__tbvTranslateCard(${JSON.stringify(state)}) : 'null'`).catch(() => undefined);

/**
 * Translates `words` with the AI in a card on the tab's page. False when no AI
 * is set up, so the caller shows Google instead.
 */
export async function translateOnPage(tab: string, words: string): Promise<boolean> {
  const by = await aiName();
  if (!by || !api.aiTranslate) return false;
  await card(tab, { state: "loading", by });
  const into = languageName(baseLanguage(typeof navigator !== "undefined" ? navigator.language : "en")) ?? "English";
  try {
    const [text] = await api.aiTranslate([words], "whatever language it is written in", into);
    await card(tab, { state: "done", by, text: text ?? "" });
  } catch (e) {
    await card(tab, { state: "error", by, text: `${by} couldn't translate this: ${e instanceof Error ? e.message : String(e)}` });
  }
  return true;
}

const bar = (tab: string, state: Record<string, string>) =>
  api.browserRead(tab, `window.__tbvPageBar ? window.__tbvPageBar(${JSON.stringify(state)}) : 'null'`).catch(() => undefined);

/**
 * Translate page (iPhone and iPad, Apple Translate): the page's words are read,
 * translated a batch at a time and put back in place, so the page stays loaded
 * (sign-in, links, downloads). The bar on the page switches back to the original.
 */
export async function translatePage(tab: string): Promise<void> {
  if (!api.appleTranslate) return;
  const page = (await api.browserRead(tab, "window.__tbvPageText ? window.__tbvPageText() : 'null'").catch(() => null)) as { lang?: string; texts?: string[] } | null;
  const texts = page?.texts ?? [];
  if (!texts.length) {
    await bar(tab, { state: "error", text: "There are no words on this page to translate." });
    return;
  }
  const into = baseLanguage(typeof navigator !== "undefined" ? navigator.language : "en") || "en";
  const from = languageName(baseLanguage(page?.lang));
  await bar(tab, { state: "loading", text: "Translating this page\u2026" });
  try {
    let at = 0;
    for (const batch of batches(texts, "apple")) {
      const done = await api.appleTranslate(batch, "", into);
      await api.browserRead(tab, `window.__tbvPageApply ? window.__tbvPageApply(${JSON.stringify({ at, texts: done })}) : 'null'`);
      at += batch.length;
    }
    await bar(tab, { state: "done", text: from ? `Translated from ${from}` : "Translated" });
  } catch (e) {
    await bar(tab, { state: "error", text: `Apple Translate couldn't translate this page: ${e instanceof Error ? e.message : String(e)}` });
  }
}
