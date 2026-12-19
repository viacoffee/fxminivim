// fxminivim — minimal vim keybindings for Firefox.

const HINT_CHARS = 'asdfghjkl';
const HINT_SEL =
  'a[href],button,input:not([type=hidden]),select,textarea,summary,' +
  '[role=button],[role=link],[onclick],[tabindex]:not([tabindex="-1"])';
const SCROLL_STEP = 60;
const MAX_MATCHES = 2000;
const HINT_DEFAULTS = {
  fTextColor: '#000000', fBackgroundColor: '#ffe066',
  FCTextColor: '#000000', FBackgroundColor: '#8ecae6',
};
// checkVisibility() defaults every one of these to false, so a bare call only
// catches display:none -- collapsed menus are visibility:hidden and slip past.
const VIS = { visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true };

// --- pure ---

// Uniform-length labels (all 1 char, or all 2, ...).
function labelsFor(n) {
  const base = HINT_CHARS.length;
  let len = 1;
  while (base ** len < n) len++;
  const out = [];
  for (let i = 0; i < n; i++) {
    let s = '', x = i;
    for (let d = 0; d < len; d++) {
      s = HINT_CHARS[x % base] + s;
      x = Math.floor(x / base);
    }
    out.push(s);
  }
  return out;
}

// Lowercasing can expand a character (for example, \u0130 becomes i\u0307). Keep the
// original range boundaries for every lowered UTF-16 code unit.
function lowerWithOffsets(text) {
  const lower = text.toLowerCase();
  const starts = [], ends = [];
  for (let i = 0; i < text.length; ) {
    const char = String.fromCodePoint(text.codePointAt(i));
    // Default lowercase's contextual mapping (final sigma) preserves length.
    const folded = char.toLowerCase();
    for (let j = 0; j < folded.length; j++) {
      starts.push(i);
      ends.push(i + char.length);
    }
    i += char.length;
  }
  return { lower, starts, ends };
}

// --- state ---

let mode = 'normal'; // 'normal' | 'hint' | 'search'
let pending = null, pendingTimer = 0;
let hintUI = null, hints = [], hintInput = '', hintOpenInBackground = false;
let hintOpening = 0, hintLoading = false;
let searchUI = null, matches = [], matchIdx = 0;

// --- shared overlay ---

// Shadow root so page CSS can't break our labels and ours can't touch theirs.
function makeOverlay() {
  const host = document.createElement('div');
  host.style.cssText =
    'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  const root = host.attachShadow({ mode: 'open' });
  document.documentElement.append(host);
  return { host, root };
}

// --- scrolling ---

// 'instant', not 'auto': auto inherits from the page css.
// ...no silly smooth scrolling
function scroll(x, y) {
  scrollBy({ left: x, top: y, behavior: 'instant' });
}

// --- search ---

// ::highlight() rules must live in the document that owns the ranges, so this
// one <style> is the single node we leave behind. Created at most once.
function ensureHighlightStyle() {
  if (document.getElementById('fxmv-hl')) return;
  const s = document.createElement('style');
  s.id = 'fxmv-hl';
  s.textContent =
    '::highlight(fxmv){background:#ffe066;color:#000}' +
    '::highlight(fxmv-cur){background:#ff9500;color:#000}';
  (document.head || document.documentElement).append(s);
}

function openSearch() {
  cancelHintOpening();
  closeSearchBar();
  mode = 'search';
  searchUI = makeOverlay();
  searchUI.root.innerHTML =
    '<style>.bar{position:absolute;left:0;bottom:0;display:flex;gap:4px;' +
    'align-items:center;background:#1c1c1c;color:#eee;font:14px monospace;' +
    'padding:4px 8px;pointer-events:auto}' +
    'input{all:unset;width:40ch;color:#eee;font:inherit}</style>' +
    '<div class="bar">/<input></div>';
  const input = searchUI.root.querySelector('input');
  input.addEventListener('blur', closeSearchBar, { once: true });
  input.focus();
}

function closeSearchBar() {
  searchUI?.host.remove();
  searchUI = null;
  if (mode === 'search') mode = 'normal';
}

function clearMatches() {
  CSS.highlights?.delete('fxmv');
  CSS.highlights?.delete('fxmv-cur');
  matches = [];
  matchIdx = 0;
}

function runSearch(q) {
  clearMatches();
  if (!q || !document.body) return; // no body on XML docs -- TreeWalker would throw
  if (!window.CSS?.highlights) {
    console.warn('fxminivim: this Firefox lacks the CSS Custom Highlight API');
    return;
  }
  ensureHighlightStyle();
  const needle = q.toLowerCase();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      const p = n.parentElement;
      if (!p || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      if (/^(SCRIPT|STYLE|NOSCRIPT)$/.test(p.tagName)) return NodeFilter.FILTER_REJECT;
      if (p.checkVisibility && !p.checkVisibility(VIS)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  // matches within a single text node only, so a phrase split
  // across <b>...</b> won't hit.
  for (let n; (n = walker.nextNode()); ) {
    const { lower: hay, starts, ends } = lowerWithOffsets(n.nodeValue);
    for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
      if (matches.length === MAX_MATCHES) break;
      const r = new Range();
      r.setStart(n, starts[i]);
      r.setEnd(n, ends[i + needle.length - 1]);
      matches.push(r);
    }
    if (matches.length >= MAX_MATCHES) break;
  }
  if (!matches.length) return;
  CSS.highlights.set('fxmv', new Highlight(...matches));
  // start from the first match at or below the current viewport top.
  matchIdx = matches.findIndex((r) => r.getBoundingClientRect().top > 0);
  if (matchIdx < 0) matchIdx = 0;
  gotoMatch(0);
}

// ranges go stale if the page rewrites itself (SPA nav) -- the
// highlight just drifts. Esc clears it. Re-searching is cheap.
function gotoMatch(delta) {
  if (!matches.length) return;
  matchIdx = (matchIdx + delta + matches.length) % matches.length;
  const r = matches[matchIdx];
  CSS.highlights.set('fxmv-cur', new Highlight(r));
  // the range's own rect, not the parent's: centering a long <p> can still
  // leave the match itself off-screen.
  const rc = r.getBoundingClientRect();
  scrollBy({ top: rc.top + rc.height / 2 - innerHeight / 2, behavior: 'instant' });
}

// --- hints ---

async function showHints(openInBackground = false) {
  exitHints();
  const opening = ++hintOpening;
  hintLoading = true;
  let colors = HINT_DEFAULTS;
  try {
    colors = { ...HINT_DEFAULTS, ...await browser.storage.local.get(HINT_DEFAULTS) };
  } catch { /* Storage may be unavailable; keep the original appearance. */ }
  if (opening !== hintOpening || mode !== 'normal') return;
  if (activeEditable() || activeCustomSelect()) {
    cancelHintOpening();
    return;
  }
  hintLoading = false;
  const w = innerWidth, h = innerHeight;
  const targets = [];
  for (const el of document.querySelectorAll(HINT_SEL)) {
    const rect = el.getBoundingClientRect();
    if (
      rect.width > 0 && rect.height > 0 &&
      rect.bottom > 0 && rect.top < h && rect.right > 0 && rect.left < w &&
      (el.checkVisibility?.(VIS) ?? true)
    ) {
      targets.push({ el, rect });
    }
  }
  if (!targets.length) return;

  mode = 'hint';
  hintInput = '';
  hintOpenInBackground = openInBackground;
  const labels = labelsFor(targets.length);
  hintUI = makeOverlay();
  const background = openInBackground ? colors.FBackgroundColor : colors.fBackgroundColor;
  const color = openInBackground ? colors.FCTextColor : colors.fTextColor;
  const border = openInBackground ? '#287da1' : '#a80';
  hintUI.root.innerHTML =
    '<style>.h{position:absolute;font:bold 11px/1.2 monospace;padding:1px 3px;' +
    'border:1px solid;border-radius:2px;text-transform:uppercase}.t{opacity:.4}</style>';
  hints = targets.map(({ el, rect }, i) => {
    const tag = document.createElement('span');
    tag.className = 'h';
    tag.style.backgroundColor = background;
    tag.style.color = color;
    tag.style.borderColor = border;
    tag.textContent = labels[i];
    tag.style.left = Math.max(0, rect.left) + 'px';
    tag.style.top = Math.max(0, rect.top) + 'px';
    hintUI.root.append(tag);
    return { label: labels[i], el, tag };
  });
  // Rects are a snapshot; if the page scrolls under us the labels lie.
  addEventListener('scroll', exitHints, { once: true, passive: true, capture: true });
}

function cancelHintOpening() {
  hintOpening++;
  hintLoading = false;
}

function exitHints() {
  cancelHintOpening();
  removeEventListener('scroll', exitHints, { capture: true });
  hintUI?.host.remove();
  hintUI = null;
  hints = [];
  hintInput = '';
  hintOpenInBackground = false;
  if (mode === 'hint') mode = 'normal';
}

function backgroundTabUrl(el) {
  if (!el.href) return null;
  try {
    const url = new URL(el.href, location.href);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function activate(el, openInBackground) {
  // A button or [role=link] div has no URL to hand off, so F activates it in place.
  const url = openInBackground && backgroundTabUrl(el);
  if (url) {
    browser.runtime.sendMessage({ type: 'open-background-tab', url });
    return;
  }
  const clickableInput = el.tagName === 'INPUT' && /^(button|checkbox|image|radio|reset|submit)$/.test(el.type);
  if (isEditable(el) && !clickableInput) {
    el.focus();
  } else {
    // No focus() first: programmatic focus inside a keydown handler matches
    // :focus-visible, so the link keeps a focus ring -- which bfcache then
    // restores when you navigate back. click() alone doesn't move focus.
    el.click(); // not location.href = -- click keeps JS handlers and SPA routers working
  }
}

function onHintKey(e) {
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') return exitHints();
  if (e.key === 'Backspace') hintInput = hintInput.slice(0, -1);
  else if (HINT_CHARS.includes(e.key)) hintInput += e.key;
  else return exitHints();

  let hit = null, any = false;
  for (const hn of hints) {
    const m = hn.label.startsWith(hintInput);
    hn.tag.style.display = m ? '' : 'none';
    if (m) {
      any = true;
      if (hn.label === hintInput) {
        hit = hn;
      } else {
        const typed = document.createElement('span');
        typed.className = 't';
        typed.textContent = hintInput;
        hn.tag.replaceChildren(typed, hn.label.slice(hintInput.length));
      }
    }
  }
  if (hit) {
    const el = hit.el, openInBackground = hintOpenInBackground;
    exitHints();
    activate(el, openInBackground);
  } else if (!any) {
    exitHints();
  }
}

// --- key handling ---

function isEditable(el) {
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

// Returns the focused editable, or null. activeElement stops at a shadow host,
// so on a web-component page the real <input> is one or more roots down --
// miss it and we preventDefault the keystrokes the user is trying to type.
// Returning the element (not a bool) also means Esc blurs the input rather
// than the host, which would leave focus inside it.
function activeFocus() {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function activeEditable() {
  const el = activeFocus();
  return el && isEditable(el) ? el : null;
}

function activeCustomSelect() {
  // Check each focused shadow host as closest() stops at shadow boundaries.
  let el = document.activeElement;
  while (el) {
    if (el.closest?.(
      '[role~="combobox"], [role~="listbox"], [role~="option"], [aria-haspopup~="listbox"]'
    )) return true;
    el = el.shadowRoot?.activeElement;
  }
  return false;
}

function onSearchKey(e) {
  // Shadow DOM retargets but still propagates: without this the page's own
  // document-level handlers see every character typed into our bar and fire
  // their shortcuts. preventDefault is separate -- the input needs the default.
  e.stopPropagation();
  // Enter/Escape belong to the IME while a candidate is being composed.
  if (e.isComposing) return;
  if (e.key === 'Enter') {
    const q = searchUI.root.querySelector('input').value;
    e.preventDefault();
    closeSearchBar();
    runSearch(q);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeSearchBar();
    clearMatches();
  }
  // everything else falls through to the input
}

function onKey(e) {
  if (!e.isTrusted) return;
  // Search first: our input wants Ctrl+A/C/V, and onSearchKey has to shield
  // them from the page too. It never preventDefaults them, so browser-level
  // combos (Ctrl+F, Ctrl+T) still work.
  if (mode === 'search') return onSearchKey(e);
  if (e.isComposing) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const edit = activeEditable();
  if (activeCustomSelect()) {
    cancelHintOpening();
    if (mode === 'hint') exitHints();
    return;
  }
  if (hintLoading && edit) cancelHintOpening();
  if (hintLoading && mode === 'normal') {
    e.preventDefault();
    if (e.key === 'Escape') cancelHintOpening();
    else if (e.key === '/') openSearch();
    else if (e.key === 'f' || e.key === 'F') showHints(e.key === 'F');
    return;
  }
  if (edit) {
    if (mode === 'hint') exitHints();
    if (e.key === 'Escape') edit.blur();
    return;
  }
  if (mode === 'hint') return onHintKey(e);

  if (pending === 'g') {
    clearTimeout(pendingTimer);
    pending = null;
    if (e.key === 'g') {
      e.preventDefault();
      scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
  }

  const half = innerHeight / 2;
  switch (e.key) {
    case 'j': scroll(0, SCROLL_STEP); break;
    case 'k': scroll(0, -SCROLL_STEP); break;
    case 'h': scroll(-SCROLL_STEP, 0); break;
    case 'l': scroll(SCROLL_STEP, 0); break;
    case 'H': history.back(); break;
    case 'L': history.forward(); break;
    case 'd': scroll(0, half); break;
    case 'u': scroll(0, -half); break;
    // documentElement, not body: body's height is short whenever the page
    // scrolls a wrapper instead. Overscroll is clamped for us.
    case 'G': scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }); break;
    case 'g':
      pending = 'g';
      pendingTimer = setTimeout(() => (pending = null), 800);
      break;
    case 'r': location.reload(); break;
    case 'x': browser.runtime.sendMessage('close'); break;
    case 't': browser.runtime.sendMessage('newtab'); break;
    case '/': openSearch(); break;
    case 'f': showHints(); break;
    case 'F': showHints(true); break;
    case 'n': gotoMatch(1); break;
    case 'N': gotoMatch(-1); break;
    case 'Escape': cancelHintOpening(); clearMatches(); return; // no preventDefault; Esc still stops page load
    default: return;
  }
  e.preventDefault();
}

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', onKey, true);
}
if (typeof module !== 'undefined') module.exports = { labelsFor, HINT_CHARS, lowerWithOffsets };
