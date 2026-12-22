// Translate page (embre, 22 December; iPhone and iPad, with Apple Translate):
// the page stays loaded and only its words change, so sign-in, links,
// downloads and forms keep working. TBV reads the words with
// window.__tbvPageText(), translates them, and puts them back in batches with
// window.__tbvPageApply({ at, texts }). A thin bar at the top shows how it's
// going and switches between the translation and the original right here on
// the page. Only the top page has it.
(() => {
  if (window.top !== window || window.__tbvPageText) return;
  const MOST = 3000;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'PRE', 'SVG', 'MATH', 'TBV-TRANSLATION', 'TBV-PAGE-TRANSLATE', 'TBV-LINK-ADDRESS']);
  let nodes = [];
  let originals = [];
  let translated = [];
  let showing = 'original';
  let bar = null;
  let label = null;
  let swap = null;

  const usable = (node) => {
    const text = node.nodeValue;
    if (!text || !/[^\s\d\p{P}\p{S}]/u.test(text)) return false;
    for (let el = node.parentElement; el; el = el.parentElement) {
      if (SKIP.has(el.tagName.toUpperCase()) || el.isContentEditable || el.getAttribute('translate') === 'no' || el.classList.contains('notranslate')) return false;
    }
    return true;
  };

  window.__tbvPageText = () => {
    if (nodes.length) restore();
    nodes = [];
    const walk = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    while (walk.nextNode() && nodes.length < MOST) {
      if (usable(walk.currentNode)) nodes.push(walk.currentNode);
    }
    originals = nodes.map((n) => n.nodeValue);
    translated = originals.slice();
    return JSON.stringify({ lang: document.documentElement.lang || '', texts: originals.map((t) => t.trim()) });
  };

  // Keeps the spaces around each piece, so words don't run together.
  const put = (i, text) => {
    const was = originals[i];
    const lead = was.match(/^\s*/)[0];
    const tail = was.match(/\s*$/)[0];
    translated[i] = lead + text.trim() + tail;
    if (showing === 'translation' && nodes[i]) nodes[i].nodeValue = translated[i];
  };

  window.__tbvPageApply = (o) => {
    showing = 'translation';
    (o.texts || []).forEach((t, k) => { if (typeof t === 'string' && t.trim()) put(o.at + k, t); });
    return 'null';
  };

  const restore = () => {
    nodes.forEach((n, i) => { if (n.isConnected) n.nodeValue = originals[i]; });
  };
  const reapply = () => {
    nodes.forEach((n, i) => { if (n.isConnected) n.nodeValue = translated[i]; });
  };

  const close = () => {
    restore();
    showing = 'original';
    nodes = [];
    if (bar) bar.remove();
    bar = null;
  };

  const makeBar = () => {
    if (bar && bar.isConnected) return;
    bar = document.createElement('tbv-page-translate');
    bar.style.cssText = 'all:initial;position:fixed;left:0;right:0;top:0;z-index:2147483646';
    const root = bar.attachShadow({ mode: 'closed' });
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const style = document.createElement('style');
    style.textContent = `
      .bar { display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 14px; padding-top: max(6px, env(safe-area-inset-top));
        background: ${dark ? 'rgba(32,33,36,.96)' : 'rgba(248,249,250,.96)'}; color: ${dark ? '#e8eaed' : '#202124'};
        border-bottom: 1px solid ${dark ? '#3c4043' : '#dadce0'}; font: 14px/1.3 system-ui, -apple-system, sans-serif; }
      span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      button { font: inherit; color: ${dark ? '#8ab4f8' : '#1a73e8'}; background: none; border: 0; padding: 6px 8px; border-radius: 6px; }
      button.x { color: inherit; font-size: 16px; line-height: 1; }
    `;
    const row = document.createElement('div');
    row.className = 'bar';
    label = document.createElement('span');
    swap = document.createElement('button');
    swap.addEventListener('click', () => {
      if (showing === 'translation') { restore(); showing = 'original'; } else { reapply(); showing = 'translation'; }
      swap.textContent = showing === 'translation' ? 'Show original' : 'Show translation';
    });
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '\u2715';
    x.setAttribute('aria-label', 'Close and show the original');
    x.addEventListener('click', close);
    row.append(label, swap, x);
    root.append(style, row);
    (document.body || document.documentElement).appendChild(bar);
  };

  // state: "loading" (text: what it says), "done" (text: "Translated from Japanese"), "error" (text: why).
  window.__tbvPageBar = (o) => {
    if (o.state === 'close') { close(); return 'null'; }
    makeBar();
    label.textContent = o.text || '';
    swap.style.display = o.state === 'done' ? '' : 'none';
    swap.textContent = showing === 'translation' ? 'Show original' : 'Show translation';
    return 'null';
  };
})();
