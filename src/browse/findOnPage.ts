/**
 * Find on page: TBV's own search inside a Nexus page, the same on every device.
 * Every match is marked, the current one more strongly, and the page answers how
 * many there are and which one is current ("3 of 17"), or that there are none.
 *
 * Text is searched across the page's words as they read, so a match can run
 * over a bold or linked word. Upper and lower case are treated alike. Frames
 * from other sites inside the page aren't searched (the page can't reach them).
 */

/** What the page answered: how many matches, and which one (from 1) is current. */
export interface FindResult {
  count: number;
  at: number;
}

/** Most matches marked at once; past this the count shows as "1,000+". */
export const FIND_LIMIT = 1000;

/**
 * `step` 0 searches afresh (as you type) and goes to the first match from where
 * you're looking; 1 and -1 go to the next or previous match, round the page.
 */
export function findScript(text: string, step: 0 | 1 | -1): string {
  return `(() => {
  const query = ${JSON.stringify(text)}.toLowerCase();
  const step = ${step};
  const limit = ${FIND_LIMIT};
  const marks = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';
  if (marks && !document.getElementById('tbv-find-style')) {
    const style = document.createElement('style');
    style.id = 'tbv-find-style';
    style.textContent = '::highlight(tbv-find){background-color:#ffe066;color:#000}::highlight(tbv-find-now){background-color:#ff9632;color:#000}';
    (document.head || document.documentElement).appendChild(style);
  }
  let state = window.__tbvFind;
  const stale = !state || state.query !== query || step === 0 || !state.ranges.every(r => r.startContainer.isConnected && r.endContainer.isConnected);
  if (stale) {
    const ranges = [];
    if (query && document.body) {
      const skip = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SELECT|OPTION|SVG|svg)$/;
      const shown = new Map();
      const visible = el => {
        if (shown.has(el)) return shown.get(el);
        const yes = el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : !!(el.offsetParent || el.getClientRects().length);
        shown.set(el, yes);
        return yes;
      };
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: node => {
          const el = node.parentElement;
          if (!el || !node.nodeValue || skip.test(el.tagName) || el.closest('#tbv-youtube-pip')) return NodeFilter.FILTER_REJECT;
          return visible(el) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        },
      });
      const nodes = [];
      const starts = [];
      // Lower case can change a text's length (İ becomes two letters): where that
      // happens, each place in the lower-case text maps back to the page's own.
      const maps = [];
      let whole = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const own = node.nodeValue;
        let lower = own.toLowerCase();
        let map = null;
        if (lower.length !== own.length) {
          map = [];
          lower = '';
          let at = 0;
          for (const letter of own) {
            const low = letter.toLowerCase();
            for (let i = 0; i < low.length; i++) map.push(at);
            lower += low;
            at += letter.length;
          }
          map.push(own.length);
        }
        starts.push(whole.length);
        nodes.push(node);
        maps.push(map);
        whole += lower;
      }
      const ownPlace = (piece, place) => (maps[piece] ? maps[piece][place] : place);
      // Which text piece holds a place in the whole text (the last start at or before it).
      const pieceAt = place => {
        let low = 0, high = starts.length - 1;
        while (low < high) {
          const mid = (low + high + 1) >> 1;
          if (starts[mid] <= place) low = mid; else high = mid - 1;
        }
        return low;
      };
      for (let from = whole.indexOf(query); from >= 0 && ranges.length <= limit; from = whole.indexOf(query, from + query.length)) {
        const first = pieceAt(from), last = pieceAt(from + query.length - 1);
        const range = document.createRange();
        try {
          range.setStart(nodes[first], ownPlace(first, from - starts[first]));
          range.setEnd(nodes[last], ownPlace(last, from + query.length - starts[last]));
          ranges.push(range);
        } catch (e) {}
      }
    }
    state = window.__tbvFind = { query, ranges, at: -1 };
  }
  const ranges = state.ranges;
  const count = ranges.length;
  if (!count) state.at = -1;
  else if (state.at < 0) {
    // The first match from where you're looking, as in other browsers.
    const found = ranges.findIndex(r => r.getBoundingClientRect().bottom >= 0);
    state.at = found >= 0 ? found : 0;
  } else state.at = (state.at + step + count) % count;
  const now = ranges[state.at];
  if (marks) {
    CSS.highlights.set('tbv-find', new Highlight(...ranges.slice(0, limit)));
    if (now) CSS.highlights.set('tbv-find-now', new Highlight(now)); else CSS.highlights.delete('tbv-find-now');
  } else if (now) {
    // Older web views mark only the current match, as a selection.
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(now);
  }
  if (now) {
    // The match itself comes into view, also inside a long paragraph or a box
    // that scrolls on its own: each scrolling box around it, then the page.
    const held = now.startContainer.parentElement;
    for (let box = held; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
      const style = getComputedStyle(box);
      if (box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth) continue;
      if (!/(auto|scroll|overlay)/.test(style.overflowY + style.overflowX)) continue;
      const match = now.getBoundingClientRect(), frame = box.getBoundingClientRect();
      if (match.top < frame.top || match.bottom > frame.bottom) box.scrollTop += match.top - frame.top - (frame.height - match.height) / 2;
      if (match.left < frame.left || match.right > frame.right) box.scrollLeft += match.left - frame.left - (frame.width - match.width) / 2;
    }
    const match = now.getBoundingClientRect();
    if (match.top < 60 || match.bottom > window.innerHeight - 60 || match.left < 0 || match.right > window.innerWidth) {
      window.scrollBy({
        top: match.top < 60 || match.bottom > window.innerHeight - 60 ? match.top - (window.innerHeight - match.height) / 2 : 0,
        left: match.left < 0 || match.right > window.innerWidth ? match.left - (window.innerWidth - match.width) / 2 : 0,
      });
    }
  }
  return JSON.stringify({ count, at: state.at + 1 });
})()`;
}

/** Takes the marks away when Find closes. */
export const CLEAR_FIND = `(() => {
  if (typeof CSS !== 'undefined' && CSS.highlights) {
    CSS.highlights.delete('tbv-find');
    CSS.highlights.delete('tbv-find-now');
  } else if (window.__tbvFind && window.__tbvFind.at >= 0) {
    window.getSelection().removeAllRanges();
  }
  window.__tbvFind = null;
  return 'null';
})()`;

/** What the find bar says: "3 of 17", "No matches", or nothing before you type. */
export function findLabel(text: string, result: FindResult | null): string {
  if (!text || !result) return "";
  if (!result.count) return "No matches";
  const total = result.count > FIND_LIMIT ? `${FIND_LIMIT.toLocaleString()}+` : result.count.toLocaleString();
  return `${result.at.toLocaleString()} of ${total}`;
}

/** The page's answer, or null when it gave none (a page still loading, or TBV's own start page). */
export function readFindResult(value: unknown): FindResult | null {
  if (!value || typeof value !== "object") return null;
  const { count, at } = value as Partial<FindResult>;
  return typeof count === "number" && typeof at === "number" ? { count, at } : null;
}
