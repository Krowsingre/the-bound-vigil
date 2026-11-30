// Kobo sign-in (0.188, embre): TBV opens kobo.com/activate in Nexus with the
// code after a #tbv-kobo-code= mark (never sent to Kobo), and this fills it
// into Kobo's code box (one box, or one box per digit) once the page shows
// it, even after signing in on the way. It runs in every frame of a page but
// does nothing away from kobo.com.
(() => {
  if (window.__tbvKoboCode) return;
  window.__tbvKoboCode = true;
  let host = '';
  try { host = location.hostname.toLowerCase(); } catch (_) { return; }
  if (!(host === 'kobo.com' || host.endsWith('.kobo.com'))) return;
  const KEY = 'tbv.koboCode';
  const store = (() => { try { return window.top.sessionStorage; } catch (_) { try { return sessionStorage; } catch (_) { return null; } } })();
  const mark = /#tbv-kobo-code=(\d{4,8})/.exec(location.hash || '');
  if (mark) {
    try { store && store.setItem(KEY, mark[1]); } catch (_) {}
    try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {}
  }
  let code = mark ? mark[1] : null;
  if (!code) { try { code = store && store.getItem(KEY); } catch (_) {} }
  if (!code) return;
  const shown = (el) => el.offsetParent !== null && !el.disabled && !el.readOnly;
  const boxes = () => [...document.querySelectorAll('input')].filter((el) => {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (!['text', 'tel', 'number', ''].includes(type) || !shown(el)) return false;
    const hint = `${el.name} ${el.id} ${el.getAttribute('autocomplete') || ''} ${el.getAttribute('aria-label') || ''} ${el.placeholder || ''}`.toLowerCase();
    return !/search|email|user|name|mail/.test(hint);
  });
  // Typed the way a person would, so the page's own scripts hear it.
  const put = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const fill = () => {
    // Only on the activate page itself, never on the sign-in on the way.
    if (!/activate/i.test(location.pathname)) return false;
    const found = boxes();
    const single = found.filter((el) => el.maxLength === 1);
    if (single.length >= code.length) {
      code.split('').forEach((digit, i) => put(single[i], digit));
    } else if (found.length === 1) {
      put(found[0], code);
    } else {
      return false;
    }
    try { store && store.removeItem(KEY); } catch (_) {}
    return true;
  };
  const start = () => {
    if (fill()) return;
    const watch = new MutationObserver(() => { if (fill()) watch.disconnect(); });
    watch.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => watch.disconnect(), 120000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
