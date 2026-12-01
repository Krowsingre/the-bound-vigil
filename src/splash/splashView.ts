// The splash's look, shared by the iPhone's (over the page) and the
// computer's (a card in its own window). Plain DOM, so it shows before
// anything else of TBV has loaded.

// The name's font, before anything else, so the splash can wait for it.
import "@fontsource/gelasio/400.css";
import emblem from "../assets/emblem.svg?raw";
import "./splash.css";
import { version } from "../../package.json";

/** The square gallery paintings: one is picked each time TBV opens. */
const PAINTINGS = Object.values(
  import.meta.glob<string>("../assets/gallery/*-square.webp", { eager: true, query: "?url", import: "default" }),
);

export const SPLASH_ID = "tbv-splash";

const MARKUP = `
  <div class="splash-art"></div>
  <div class="splash-shade"></div>
  <div class="splash-body">
    <span class="splash-emblem">${emblem}</span>
    <h1 class="splash-title">The Bound Vigil</h1>
    <p class="splash-tagline">Guardians of the realms<br />of the imagination</p>
    <div class="splash-divider"><span></span><i></i><span></span></div>
    <div class="splash-bar" role="progressbar" aria-label="Opening" aria-valuemin="0" aria-valuemax="100"><b></b></div>
    <p class="splash-label">Loading…</p>
  </div>
  <p class="splash-version">${version}</p>`;

/** The splash, made if the page doesn't have it yet, with a painting chosen. */
export function showSplash(card = false): HTMLElement {
  let el = document.getElementById(SPLASH_ID);
  if (!el) {
    el = document.createElement("div");
    el.id = SPLASH_ID;
    el.className = "splash";
    document.body.prepend(el);
  }
  el.classList.toggle("is-card", card);
  el.setAttribute("aria-hidden", "true");
  el.innerHTML = MARKUP;
  const art = el.querySelector<HTMLElement>(".splash-art")!;
  const url = PAINTINGS[Math.floor(Math.random() * PAINTINGS.length)];
  if (url) {
    const img = new Image();
    img.onload = () => {
      art.style.backgroundImage = `url("${url}")`;
      art.classList.add("is-shown");
    };
    img.src = url;
    paintings.set(el, img);
  }
  // The name waits for its own font, so it never shows in a stand-in font first
  // and then grows when the real one arrives (but not for long).
  const body = el.querySelector<HTMLElement>(".splash-body");
  if (body && document.fonts?.load) {
    body.classList.add("is-waiting");
    const show = () => body.classList.remove("is-waiting");
    void Promise.race([document.fonts.load('400 34px Gelasio').catch(() => undefined), new Promise((ok) => setTimeout(ok, 800))]).then(show);
  }
  return el;
}

/** The painting each splash shows, for drawing it again as it breaks up. */
export const paintings = new WeakMap<HTMLElement, HTMLImageElement>();

/** Moves the bar (0 to 1) and, when given, changes the words under it. */
export function setSplash(el: HTMLElement, progress: number, label?: string) {
  const bar = el.querySelector<HTMLElement>(".splash-bar b");
  const pct = Math.round(Math.max(0.04, Math.min(1, progress)) * 100);
  if (bar) bar.style.width = `${pct}%`;
  el.querySelector(".splash-bar")?.setAttribute("aria-valuenow", String(pct));
  if (label) {
    const words = el.querySelector(".splash-label");
    if (words) words.textContent = label;
  }
}

/** How long the splash takes to pop (Attunement › Appearance › Splash screen), as in splash.css. */
export const POP_MS = 450;

/** How much longer the splash stays before it pops (embre, 1 December). */
export const POP_WAIT_MS = 1_000;
