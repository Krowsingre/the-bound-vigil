// A card with the translation of the words chosen on the page, just below
// them (embre, 22 December: Translate on a Nexus page, with the person's own
// AI). TBV calls window.__tbvTranslateCard({ state, by, text }) with state
// "loading", then "done" (text: the translation) or "error" (text: why). Its
// box lives in a closed shadow root, so the site's styles can't reach it, and
// the page itself is left as it was. Only the top page has it.
(() => {
  if (window.top !== window || window.__tbvTranslateCard) return;
  let host = null;
  let body = null;
  let head = null;
  let copy = null;
  let anchor = null;
  let shownText = '';

  const close = () => {
    if (host) host.remove();
    host = null;
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('touchstart', outside, true);
    document.removeEventListener('keydown', escape, true);
  };
  const outside = (event) => {
    if (host && !event.composedPath().includes(host)) close();
  };
  const escape = (event) => {
    if (event.key === 'Escape') close();
  };

  // Where the chosen words are, in the page's own coordinates.
  const where = () => {
    try {
      const chosen = window.getSelection();
      if (chosen && chosen.rangeCount) {
        const r = chosen.getRangeAt(0).getBoundingClientRect();
        if (r.width || r.height) return { left: r.left + scrollX, top: r.top + scrollY, bottom: r.bottom + scrollY };
      }
    } catch (_) { /* no selection to go by */ }
    return null;
  };

  const make = () => {
    close();
    anchor = where();
    host = document.createElement('tbv-translation');
    host.style.cssText = 'all:initial;position:absolute;z-index:2147483647;left:0;top:0';
    const root = host.attachShadow({ mode: 'closed' });
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const style = document.createElement('style');
    style.textContent = `
      .card { box-sizing: border-box; width: min(380px, calc(100vw - 16px)); max-height: 60vh; display: flex; flex-direction: column;
        border-radius: 10px; border: 1px solid ${dark ? '#3c4043' : '#dadce0'}; background: ${dark ? '#202124' : '#fff'};
        color: ${dark ? '#e8eaed' : '#202124'}; box-shadow: 0 6px 24px rgba(0,0,0,.35); font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
      .head { display: flex; align-items: center; gap: 8px; padding: 8px 8px 4px 14px; font-size: 12px; color: ${dark ? '#9aa0a6' : '#5f6368'}; }
      .head span { flex: 1; }
      .body { padding: 4px 14px 10px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
      .body.waiting { color: ${dark ? '#9aa0a6' : '#5f6368'}; }
      .foot { display: flex; justify-content: flex-end; padding: 0 8px 8px; }
      button { font: inherit; font-size: 13px; color: inherit; background: none; border: 0; border-radius: 6px; padding: 5px 10px; cursor: pointer; }
      button:hover { background: ${dark ? '#303134' : '#f1f3f4'}; }
      button.x { padding: 2px 8px; font-size: 16px; line-height: 1; }
    `;
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Translation');
    head = document.createElement('div');
    head.className = 'head';
    const by = document.createElement('span');
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '\u2715';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', close);
    head.append(by, x);
    body = document.createElement('div');
    body.className = 'body';
    const foot = document.createElement('div');
    foot.className = 'foot';
    copy = document.createElement('button');
    copy.textContent = 'Copy';
    copy.addEventListener('click', () => {
      const done = () => { copy.textContent = 'Copied'; setTimeout(() => { if (copy) copy.textContent = 'Copy'; }, 1500); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(shownText).then(done, () => {});
    });
    foot.append(copy);
    card.append(head, body, foot);
    root.append(style, card);
    (document.body || document.documentElement).appendChild(host);
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('touchstart', outside, true);
    document.addEventListener('keydown', escape, true);
  };

  // Below the words, or above them when there's no room below; kept on screen.
  const place = () => {
    if (!host) return;
    const width = host.firstElementChild ? host.getBoundingClientRect().width : 380;
    const height = host.getBoundingClientRect().height;
    if (!anchor) {
      host.style.position = 'fixed';
      host.style.left = Math.max(8, (innerWidth - width) / 2) + 'px';
      host.style.top = '16px';
      return;
    }
    const left = Math.min(Math.max(scrollX + 8, anchor.left), scrollX + innerWidth - width - 8);
    const below = anchor.bottom + 8;
    const above = anchor.top - height - 8;
    const top = below + height > scrollY + innerHeight && above > scrollY ? above : below;
    host.style.left = left + 'px';
    host.style.top = top + 'px';
  };

  window.__tbvTranslateCard = (o) => {
    const state = (o && o.state) || 'loading';
    if (state === 'close') { close(); return 'null'; }
    if (state === 'loading' || !host || !host.isConnected) make();
    head.firstChild.textContent = o && o.by ? `Translated by ${o.by}` : 'Translation';
    body.className = state === 'done' ? 'body' : 'body waiting';
    body.textContent = state === 'loading' ? 'Translating\u2026' : String((o && o.text) || '');
    shownText = state === 'done' ? body.textContent : '';
    copy.style.display = state === 'done' ? '' : 'none';
    place();
    return 'null';
  };
})();
