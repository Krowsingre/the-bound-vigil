// Tab sound on the Mac and iPad (Windows uses Edge's own): Apple's web view
// has no mute and doesn't say when a page plays sound, so this runs in every
// frame of a page. It tells TBV (through the main frame) whether the page's
// video or audio players are playing with sound, and mutes them when the tab
// is muted, also players made later. Sound made another way (Web Audio, in
// some games) isn't covered.
(() => {
  if (window.__tbvSound) return;
  const top = window === window.top;
  const players = new Set();
  // Whether each frame inside this page is playing (the main frame adds them up).
  const frames = new Map();
  let muted = false;
  // Kept for the next page of the same site in this tab, so it starts muted;
  // TBV tells each page that loads whether the tab is muted, which settles it.
  try { muted = sessionStorage.getItem('tbvMuted') === '1'; } catch (_) {}
  let told = null;

  const audible = (media) => !media.paused && !media.ended && !media.muted && media.volume > 0 && media.readyState > 1;
  const playingHere = () => {
    for (const media of players) if (media.isConnected || !media.paused) { if (audible(media)) return true; } else players.delete(media);
    return false;
  };
  const report = () => {
    // This frame's players, and the frames inside it (each adds up its own first).
    let on = playingHere();
    for (const [frame, playing] of frames) {
      if (!frame || frame.closed) frames.delete(frame);
      else if (playing) on = true;
    }
    // Muted players aren't audible, so a muted tab still says it's trying to play.
    const playing = on || (muted && [...players].some((media) => !media.paused && !media.ended));
    if (playing === told) return;
    told = playing;
    if (!top) {
      try { window.parent.postMessage({ tbvSound: 'playing', on: playing }, '*'); } catch (_) {}
      return;
    }
    try {
      const to = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tbvSound;
      if (to) to.postMessage(playing ? 1 : 0);
    } catch (_) {}
  };
  let waiting = 0;
  const soon = () => {
    if (waiting) return;
    waiting = setTimeout(() => { waiting = 0; report(); }, 250);
  };
  const quiet = (media) => {
    if (muted && !media.muted) {
      media.__tbvMutedIt = true;
      media.muted = true;
    }
  };
  const watch = (media) => {
    if (!(media instanceof HTMLMediaElement) || players.has(media)) return;
    players.add(media);
    for (const kind of ['play', 'playing', 'pause', 'ended', 'volumechange', 'emptied']) media.addEventListener(kind, soon);
    // A muted tab stays muted when the site turns a player's sound back on.
    media.addEventListener('play', () => quiet(media));
    media.addEventListener('volumechange', () => quiet(media));
    quiet(media);
  };
  // Players in the page (their events reach the window first), and ones never put in it.
  for (const kind of ['play', 'playing', 'volumechange']) {
    window.addEventListener(kind, (e) => {
      watch(e.target);
      if (kind !== 'volumechange') quiet(e.target);
      else if (muted && e.target instanceof HTMLMediaElement && !e.target.muted) quiet(e.target);
      soon();
    }, true);
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    watch(this);
    quiet(this);
    soon();
    return play.apply(this, args);
  };

  const setMuted = (on) => {
    muted = !!on;
    try { if (muted) sessionStorage.setItem('tbvMuted', '1'); else sessionStorage.removeItem('tbvMuted'); } catch (_) {}
    document.querySelectorAll('video, audio').forEach(watch);
    for (const media of players) {
      if (muted) quiet(media);
      else if (media.__tbvMutedIt) {
        media.__tbvMutedIt = false;
        media.muted = false;
      }
    }
    for (let i = 0; i < window.frames.length; i++) {
      try { window.frames[i].postMessage({ tbvSound: 'mute', on: muted }, '*'); } catch (_) {}
    }
    soon();
  };
  window.addEventListener('message', (e) => {
    const data = e.data;
    if (!data || typeof data !== 'object' || typeof data.tbvSound !== 'string') return;
    if (data.tbvSound === 'mute' && e.source === window.parent && !top) setMuted(data.on);
    // A frame that has just loaded asks whether its page is muted.
    else if (data.tbvSound === 'hello' && e.source && muted) {
      try { e.source.postMessage({ tbvSound: 'mute', on: true }, '*'); } catch (_) {}
    }
    else if (data.tbvSound === 'playing' && e.source) {
      frames.set(e.source, !!data.on);
      soon();
    }
  });
  window.__tbvSound = { mute: (on) => { setMuted(on); return 'null'; } };
  if (!top) { try { window.parent.postMessage({ tbvSound: 'hello' }, '*'); } catch (_) {} }
  if (muted) document.addEventListener('DOMContentLoaded', () => setMuted(true));
})();
