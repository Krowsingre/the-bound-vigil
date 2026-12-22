// A link's address at the bottom left of the page while the pointer is on it,
// as in other browsers (embre, 22 December). The Mac's web view has none of its
// own; Windows shows Edge's. Its box lives in a closed shadow root, so the
// site's styles can't reach it. Only the top page shows it.
(() => {
  if (window.top !== window || window.__tbvLinkHover) return;
  window.__tbvLinkHover = true;
  let host = null;
  let box = null;
  let hideTimer = 0;
  const make = () => {
    if (host && host.isConnected) return;
    host = document.createElement('tbv-link-address');
    host.style.cssText = 'all:initial;position:fixed;left:0;bottom:0;z-index:2147483647;pointer-events:none';
    const root = host.attachShadow({ mode: 'closed' });
    box = document.createElement('div');
    box.style.cssText = 'display:none;max-width:min(60vw,720px);margin:0 0 2px 2px;padding:3px 8px;border:1px solid rgba(0,0,0,.25);border-radius:4px;background:#f1f3f4;color:#202124;font:12px -apple-system,system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 1px 3px rgba(0,0,0,.2)';
    root.appendChild(box);
    (document.body || document.documentElement).appendChild(host);
  };
  const shown = (href) => {
    try {
      const url = new URL(href, location.href);
      if (url.protocol === 'javascript:') return '';
      return decodeURI(url.href);
    } catch (_) { return href; }
  };
  document.addEventListener('mouseover', (event) => {
    const link = event.target && event.target.closest ? event.target.closest('a[href], area[href]') : null;
    if (!link) return;
    const text = shown(link.getAttribute('href') || '');
    if (!text) return;
    clearTimeout(hideTimer);
    make();
    box.textContent = text;
    box.style.display = 'block';
  }, true);
  document.addEventListener('mouseout', (event) => {
    const link = event.target && event.target.closest ? event.target.closest('a[href], area[href]') : null;
    if (!link || (event.relatedTarget && link.contains(event.relatedTarget))) return;
    hideTimer = setTimeout(() => { if (box) box.style.display = 'none'; }, 80);
  }, true);
})();
