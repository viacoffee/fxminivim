// node test.js
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
// The manifest loads settings.js first, into the same global scope as content.js.
const settingsSource = fs.readFileSync(require.resolve('./settings.js'), 'utf8');
vm.runInThisContext(settingsSource);
const { labelsFor, HINT_CHARS, lowerWithOffsets } = require('./content.js');

(async () => {

for (const n of [0, 1, 9, 10, 81, 82, 200]) {
  const l = labelsFor(n);
  assert.strictEqual(l.length, n, `count for ${n}`);
  assert.strictEqual(new Set(l).size, n, `unique for ${n}`);
  assert.ok(l.every((s) => [...s].every((c) => HINT_CHARS.includes(c))), `charset for ${n}`);
  assert.strictEqual(new Set(l.map((s) => s.length)).size <= 1, true, `uniform for ${n}`);
}

// no label is a prefix of another -> typing an exact label is unambiguous
const l = labelsFor(50);
assert.ok(!l.some((a) => l.some((b) => a !== b && b.startsWith(a))));

assert.deepStrictEqual(labelsFor(3), ['a', 's', 'd']);
assert.strictEqual(labelsFor(10)[9], 'sa');

// Existing hint appearance remains the storage fallback.
assert.deepStrictEqual({ ...HINT_DEFAULTS }, {
  fTextColor: '#000000', fBackgroundColor: '#ffe066',
  FCTextColor: '#000000', FBackgroundColor: '#8ecae6',
});
const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
assert.ok(manifest.permissions.includes('storage'));
assert.deepStrictEqual(manifest.content_scripts[0].js, ['settings.js', 'content.js']);
assert.strictEqual(manifest.options_ui.page, 'options.html');
const options = fs.readFileSync('options.html', 'utf8');
assert.strictEqual((options.match(/type="color"/g) || []).length, 4);
assert.deepStrictEqual([...options.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]),
  ['settings.js', 'options.js']);
for (const name of Object.keys(HINT_DEFAULTS)) {
  assert.ok(options.includes(`name="${name}"`), `options form field for ${name}`);
}

const folded = lowerWithOffsets('\u0130a');
assert.strictEqual(folded.lower, 'i\u0307a');
assert.deepStrictEqual(folded.starts, [0, 0, 1]);
assert.deepStrictEqual(folded.ends, [1, 1, 2]);

for (const text of ['ΟΣ', 'ΟΣΑ', 'ΟΣ\u0301', 'İΟΣ', '𐐀ΟΣ']) {
  const result = lowerWithOffsets(text);
  assert.strictEqual(result.lower, text.toLowerCase(), `whole-string lowercase for ${text}`);
  assert.strictEqual(result.starts.length, result.lower.length);
  assert.strictEqual(result.ends.length, result.lower.length);
}

function createHarness() {
  let keydown;
  const counters = { removed: 0, scrolled: 0, blurred: 0 };
  const context = vm.createContext({
    document: {
      activeElement: null,
      addEventListener(type, listener) {
        assert.strictEqual(type, 'keydown');
        keydown = listener;
      },
    },
    CSS: { highlights: new Map() },
    innerHeight: 800,
    scrollBy() { counters.scrolled++; },
    setTimeout() { return 0; },
    clearTimeout() {},
    overlayHost: { remove() { counters.removed++; } },
  });
  vm.runInContext(settingsSource, context);
  vm.runInContext(fs.readFileSync(require.resolve('./content.js'), 'utf8'), context);
  // Invoke the captured listener directly: dispatched DOM events are untrusted.
  function pressKey(key, isComposing) {
    const result = { prevented: false, stopped: false };
    keydown({
      key, isComposing, isTrusted: true,
      preventDefault() { result.prevented = true; },
      stopPropagation() { result.stopped = true; },
    });
    return result;
  }
  return { context, pressKey, counters };
}

function unicodeSearchScenario() {
  const { context } = createHarness();
  const node = { nodeValue: 'ΟΣ İa 𐐀', parentElement: { tagName: 'P' } };
  context.window = { CSS: context.CSS };
  context.NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 };
  context.document.body = {};
  context.document.getElementById = () => ({});
  context.document.createTreeWalker = (body, show, filter) => {
    let visited = false;
    return { nextNode() {
      if (visited) return null;
      visited = true;
      return filter.acceptNode(node) === context.NodeFilter.FILTER_ACCEPT ? node : null;
    } };
  };
  context.Range = class {
    setStart(n, offset) { assert.strictEqual(n, node); this.start = offset; }
    setEnd(n, offset) { assert.strictEqual(n, node); this.end = offset; }
    getBoundingClientRect() { return { top: 100, height: 20 }; }
  };
  context.Highlight = class {
    constructor(...ranges) { this.ranges = ranges; }
  };
  for (const [query, start, end] of [
    ['ΟΣ', 0, 2], ['ος', 0, 2], ['İ', 3, 4], ['a', 4, 5], ['𐐨', 6, 8],
  ]) {
    context.query = query;
    vm.runInContext('runSearch(query)', context);
    const ranges = context.CSS.highlights.get('fxmv')?.ranges;
    assert.ok(ranges, `search must match ${query}`);
    assert.deepStrictEqual(ranges.map((range) => [range.start, range.end]), [[start, end]]);
  }
}

function editableScenario() {
  const { context } = createHarness();
  for (const [tagName, isContentEditable, editable] of [
    ['INPUT', false, true], ['TEXTAREA', false, true], ['SELECT', false, true],
    ['DIV', true, true], ['BUTTON', false, false],
  ]) {
    let focused = 0, clicked = 0;
    const element = {
      tagName, isContentEditable,
      focus() { focused++; },
      click() { clicked++; },
    };
    context.element = element;
    context.document.activeElement = element;
    assert.strictEqual(vm.runInContext('isEditable(element)', context), editable);
    assert.strictEqual(vm.runInContext('activeEditable()', context), editable ? element : null);
    vm.runInContext('activate(element, false)', context);
    assert.strictEqual(focused, editable ? 1 : 0);
    assert.strictEqual(clicked, editable ? 0 : 1);
  }
}

function customSelectScenario() {
  const { context, pressKey, counters } = createHarness();
  const messages = [];
  context.browser = { runtime: { sendMessage(message) { messages.push(message); } } };
  for (const attributes of [
    { role: 'combobox' }, { role: 'listbox' }, { role: 'option' },
    { 'aria-haspopup': 'listbox' },
  ]) {
    context.document.activeElement = {
      tagName: 'DIV',
      closest(selector) {
        return Object.entries(attributes).some(([name, value]) =>
          selector.includes(`[${name}~="${value}"]`)) ? this : null;
      },
      blur() { counters.blurred++; },
    };
    assert.deepStrictEqual(pressKey('t'), { prevented: false, stopped: false });
    assert.deepStrictEqual(pressKey('Escape'), { prevented: false, stopped: false });
    assert.strictEqual(messages.length, 0);
    assert.strictEqual(counters.blurred, 0);
  }
  for (const tagName of ['BUTTON', 'INPUT']) {
    const host = { closest() { return this; }, shadowRoot: { activeElement: {
      tagName, blur() { counters.blurred++; },
    } } };
    context.document.activeElement = host;
    assert.strictEqual(pressKey('t').prevented, false);
    pressKey('Escape');
    assert.strictEqual(counters.blurred, 0);
  }
  context.document.activeElement = { tagName: 'BUTTON', closest() { return null; } };
  assert.strictEqual(pressKey('t').prevented, true);
  assert.deepStrictEqual(messages, ['newtab']);
}

function inputActivationScenario() {
  const { context, pressKey } = createHarness();
  for (const type of [
    'checkbox', 'radio', 'button', 'submit', 'reset', 'image',
    'text', 'search', 'email', 'password', 'number', 'date',
  ]) {
    const shouldClick = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image'].includes(type);
    for (const openInBackground of [false, true]) {
      let focused = 0, clicked = 0;
      context.element = {
        tagName: 'INPUT', type,
        focus() { focused++; },
        click() { clicked++; },
      };
      context.document.activeElement = context.element;
      vm.runInContext(`activate(element, ${openInBackground})`, context);
      assert.strictEqual(clicked, shouldClick ? 1 : 0, `click ${type}`);
      assert.strictEqual(focused, shouldClick ? 0 : 1, `focus ${type}`);
      assert.deepStrictEqual(pressKey('j', false), { prevented: false, stopped: false });
    }
  }
}

function keyboardScenario() {
  const { context, pressKey, counters } = createHarness();

  for (const key of ['Enter', 'Escape']) {
    const removedBefore = counters.removed;
    vm.runInContext(`
      mode = 'search';
      searchUI = {
        host: overlayHost,
        root: { querySelector() { return { value: '' }; } },
      };
    `, context);
    assert.deepStrictEqual(pressKey(key, true), { prevented: false, stopped: true });
    assert.strictEqual(vm.runInContext('mode', context), 'search');
    assert.strictEqual(counters.removed, removedBefore);
    assert.deepStrictEqual(pressKey(key, false), { prevented: true, stopped: true });
    assert.strictEqual(vm.runInContext('mode', context), 'normal');
  }
  assert.strictEqual(counters.removed, 2);

  assert.deepStrictEqual(pressKey('j', true), { prevented: false, stopped: false });
  assert.strictEqual(counters.scrolled, 0);
  assert.deepStrictEqual(pressKey('j', false), { prevented: true, stopped: false });
  assert.strictEqual(counters.scrolled, 1);

  context.document.activeElement = { tagName: 'INPUT', blur() { counters.blurred++; } };
  pressKey('Escape', true);
  assert.strictEqual(counters.blurred, 0);
  pressKey('Escape', false);
  assert.strictEqual(counters.blurred, 1);
}

function keymapScenario() {
  const { context, pressKey } = createHarness();
  const calls = [];
  let expire = null;
  Object.assign(context, {
    scrollBy: ({ left, top }) => calls.push(['scrollBy', left, top]),
    scrollTo: ({ top }) => calls.push(['scrollTo', top]),
    history: { back: () => calls.push(['back']), forward: () => calls.push(['forward']) },
    location: { reload: () => calls.push(['reload']) },
    browser: { runtime: { sendMessage: (message) => calls.push(['send', message]) } },
    setTimeout: (callback) => { expire = callback; return 1; },
    clearTimeout: () => { expire = null; },
    record: (...call) => calls.push(call),
  });
  context.document.documentElement = { scrollHeight: 5000 };
  vm.runInContext(`
    openSearch = () => record('search');
    showHints = (background = false) => record('hints', background);
    gotoMatch = (delta) => record('match', delta);
    clearMatches = () => record('clear');
  `, context);
  // Presses keys in order; returns what ran and which presses were prevented.
  const press = (...keys) => {
    calls.length = 0;
    const prevented = keys.map((key) => pressKey(key, false).prevented);
    return { calls: calls.map((call) => call.join(' ')), prevented };
  };

  for (const [key, call] of [
    ['j', 'scrollBy 0 60'], ['k', 'scrollBy 0 -60'], ['h', 'scrollBy -60 0'], ['l', 'scrollBy 60 0'],
    ['d', 'scrollBy 0 400'], ['u', 'scrollBy 0 -400'], ['G', 'scrollTo 5000'],
    ['H', 'back'], ['L', 'forward'], ['r', 'reload'], ['x', 'send close'], ['t', 'send newtab'],
    ['/', 'search'], ['f', 'hints false'], ['F', 'hints true'], ['n', 'match 1'], ['N', 'match -1'],
  ]) {
    assert.deepStrictEqual(press(key), { calls: [call], prevented: [true] }, key);
  }
  assert.deepStrictEqual(press('z'), { calls: [], prevented: [false] }, 'unbound keys pass through');
  // Esc still reaches the browser, which uses it to stop a page load.
  assert.deepStrictEqual(press('Escape'), { calls: ['clear'], prevented: [false] });

  assert.deepStrictEqual(press('g', 'g'), { calls: ['scrollTo 0'], prevented: [true, true] });
  assert.deepStrictEqual(press('g', 'j'), { calls: ['scrollBy 0 60'], prevented: [true, true] },
    'a key that does not continue the sequence runs on its own');
  assert.deepStrictEqual(press('g', 'z'), { calls: [], prevented: [true, false] });
  assert.deepStrictEqual(press('g', 'g', 'g', 'g'), {
    calls: ['scrollTo 0', 'scrollTo 0'], prevented: [true, true, true, true],
  });
  assert.deepStrictEqual(press('g', 'Escape', 'g'), {
    calls: ['clear'], prevented: [true, false, true],
  }, 'Esc cancels a pending sequence');
  press('Escape');

  // The README key table documents exactly the bound keys.
  const readme = fs.readFileSync('README.md', 'utf8');
  const keySection = readme.slice(readme.indexOf('## Keys'), readme.indexOf('\n## ', readme.indexOf('## Keys')));
  const documented = [...keySection.matchAll(/^\| (.+?) \|/gm)]
    .flatMap(([, cell]) => [...cell.matchAll(/`([^`]+)`/g)].map(([, key]) => key));
  const bound = Object.keys(vm.runInContext('KEYS', context))
    .map((key) => (key === 'Escape' ? 'Esc' : key));
  assert.deepStrictEqual(documented.sort(), bound.sort());

  press('g');
  assert.ok(expire, 'a pending sequence expires');
  expire();
  assert.deepStrictEqual(press('g'), { calls: [], prevented: [true] }, 'an expired g starts over');
  press('Escape');
}

function hintEditableFocusScenario() {
  const { context, pressKey, counters } = createHarness();
  context.removeEventListener = () => {};
  let clicked = 0;
  context.hintTarget = { tagName: 'A', click() { clicked++; } };
  function openHints() {
    vm.runInContext(`
      mode = 'hint';
      hintUI = { host: overlayHost };
      hints = [{ label: 'a', el: hintTarget, tag: { style: {} } }];
      hintInput = '';
    `, context);
  }

  for (const element of [
    { tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' },
    { tagName: 'DIV', isContentEditable: true },
    { tagName: 'DIV', shadowRoot: { activeElement: { tagName: 'INPUT' } } },
  ]) {
    openHints();
    context.document.activeElement = element;
    const removedBefore = counters.removed;
    assert.deepStrictEqual(pressKey('a', false), { prevented: false, stopped: false });
    assert.strictEqual(clicked, 0, 'typing must not activate a hint');
    assert.strictEqual(counters.removed, removedBefore + 1);
    assert.strictEqual(vm.runInContext('mode', context), 'normal');
    assert.strictEqual(vm.runInContext('hintUI', context), null);
    assert.strictEqual(vm.runInContext('hints.length', context), 0);
    assert.deepStrictEqual(pressKey('j', false), { prevented: false, stopped: false });
  }

  openHints();
  context.document.activeElement = { tagName: 'INPUT', blur() { counters.blurred++; } };
  assert.deepStrictEqual(pressKey('Escape', false), { prevented: false, stopped: false });
  assert.strictEqual(counters.blurred, 1);
  assert.strictEqual(vm.runInContext('mode', context), 'normal');

  openHints();
  context.document.activeElement = null;
  assert.deepStrictEqual(pressKey('a', false), { prevented: true, stopped: true });
  assert.strictEqual(clicked, 1, 'hints still activate outside editables');
}

function searchBlurScenario() {
  const { context, pressKey, counters } = createHarness();
  // Losing search-input focus must restore page keyboard handling.
  let searchBlur;
  const searchInput = {
    tagName: 'INPUT',
    value: '',
    addEventListener(type, listener, options) {
      assert.strictEqual(type, 'blur');
      assert.strictEqual(options.once, true);
      searchBlur = listener;
    },
    focus() { context.document.activeElement = searchInput; },
  };
  context.searchOverlay = {
    host: context.overlayHost,
    root: { querySelector() { return searchInput; } },
  };
  vm.runInContext('makeOverlay = () => searchOverlay; openSearch();', context);
  assert.strictEqual(vm.runInContext('mode', context), 'search');
  assert.strictEqual(context.document.activeElement, searchInput);
  assert.deepStrictEqual(pressKey('a', false), { prevented: false, stopped: true });

  const removedBeforeBlur = counters.removed;
  context.document.activeElement = { tagName: 'INPUT' };
  searchBlur();
  assert.strictEqual(counters.removed, removedBeforeBlur + 1);
  assert.strictEqual(vm.runInContext('searchUI', context), null);
  assert.strictEqual(vm.runInContext('mode', context), 'normal');
  for (const key of ['a', 'Enter']) {
    assert.deepStrictEqual(pressKey(key, false), { prevented: false, stopped: false });
  }

  // Reopening search restores its normal Enter handling.
  vm.runInContext('openSearch();', context);
  assert.deepStrictEqual(pressKey('Enter', false), { prevented: true, stopped: true });
  assert.strictEqual(vm.runInContext('mode', context), 'normal');
}

async function hintScenario() {
  const { context } = createHarness();
  // Hint rendering reuses one geometry snapshot per candidate.
  context.document.activeElement = null;
  const hintTags = [];
  const measurements = [0, 0, 0, 0, 0];
  const rectangles = [
    { width: 30, height: 20, left: -5, top: -2, right: 25, bottom: 18 },
    { width: 30, height: 20, left: 40, top: 50, right: 70, bottom: 70 },
    { width: 30, height: 20, left: 1100, top: 50, right: 1130, bottom: 70 },
    { width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 },
    { width: 30, height: 20, left: 80, top: 90, right: 110, bottom: 110 },
  ];
  const hintElements = rectangles.map((rect, index) => ({
    getBoundingClientRect() {
      assert.strictEqual(hintTags.length, 0, 'measure before rendering labels');
      measurements[index]++;
      return rect;
    },
    checkVisibility() { return index !== 1; },
  }));
  context.innerWidth = 1000;
  context.addEventListener = () => {};
  context.removeEventListener = () => {};
  context.document.querySelectorAll = () => hintElements;
  context.document.createElement = (name) => {
    assert.strictEqual(name, 'span');
    return { style: {} };
  };
  const hintVars = {};
  context.hintOverlay = {
    host: { remove() {}, style: { setProperty(name, value) { hintVars[name] = value; } } },
    root: { append(tag) { hintTags.push(tag); } },
  };
  vm.runInContext('makeOverlay = () => hintOverlay;', context);
  // Hints open at once with the defaults while the first storage read is pending.
  let saved;
  let changed;
  context.browser = { storage: { local: {
    get: () => new Promise(() => {}),
    onChanged: { addListener(listener) { changed = listener; } },
  } } };
  vm.runInContext('loadHintColors(); showHints(true);', context);
  assert.strictEqual(vm.runInContext('mode', context), 'hint');
  assert.deepStrictEqual(measurements, [1, 1, 1, 1, 1]);
  assert.strictEqual(hintTags.length, 2);
  assert.strictEqual(hintTags[0].textContent, 'a');
  assert.strictEqual(hintTags[0].className, 'h');
  assert.deepStrictEqual(hintTags[0].style, { left: '0px', top: '0px' });
  assert.strictEqual(vm.runInContext('hints[0].el', context), hintElements[0]);
  assert.strictEqual(hintTags[1].textContent, 's');
  assert.deepStrictEqual(hintTags[1].style, { left: '80px', top: '90px' });
  assert.strictEqual(vm.runInContext('hints[1].el', context), hintElements[4]);
  // Colors are set once on the overlay; the border derives from the background.
  assert.deepStrictEqual(hintVars, { '--fg': '#000000', '--bg': '#8ecae6' });
  assert.match(context.hintOverlay.root.innerHTML, /border:1px solid oklch\(from var\(--bg\) /);

  // Saved colors apply independently to f and F.
  saved = {
    fTextColor: '#123456', fBackgroundColor: '#abcdef',
    FCTextColor: '#654321', FBackgroundColor: '#fedcba',
  };
  context.browser.storage.local.get = async (defaults) => ({ ...defaults, ...saved });
  await changed();
  hintTags.length = 0;
  vm.runInContext('exitHints(); showHints(false);', context);
  assert.deepStrictEqual(hintVars, { '--fg': '#123456', '--bg': '#abcdef' });
  hintTags.length = 0;
  vm.runInContext('exitHints(); showHints(true);', context);
  assert.deepStrictEqual(hintVars, { '--fg': '#654321', '--bg': '#fedcba' });

  // A later settings change reaches the next opening; a cleared key falls back.
  saved = { fTextColor: '#0000ff' };
  await changed();
  hintTags.length = 0;
  vm.runInContext('exitHints(); showHints(false);', context);
  assert.deepStrictEqual(hintVars, { '--fg': '#0000ff', '--bg': '#ffe066' });
}

function hintTypedPrefixScenario() {
  const { context, pressKey } = createHarness();
  context.removeEventListener = () => {};
  context.document.createElement = (name) => {
    assert.strictEqual(name, 'span');
    return { style: {} };
  };
  context.labels = ['asf', 'asd', 'ads', 'sad'];
  vm.runInContext(`
    mode = 'hint';
    hintUI = { host: overlayHost };
    hints = labels.map((label) => ({
      label, el: { tagName: 'A', click() {} },
      tag: { style: {}, nodes: [label], replaceChildren(...nodes) { this.nodes = nodes; } },
    }));
    hintInput = '';
  `, context);
  // Typed letters render as [x]; hidden hints render as null.
  const shown = () => vm.runInContext('hints', context).map(({ tag }) =>
    tag.style.display === 'none' ? null : tag.nodes.map((node) =>
      typeof node === 'string' ? node : node.textContent && `[${node.textContent}]`).join(''));

  pressKey('a', false);
  assert.deepStrictEqual(shown(), ['[a]sf', '[a]sd', '[a]ds', null]);
  pressKey('s', false);
  assert.deepStrictEqual(shown(), ['[as]f', '[as]d', null, null]);
  pressKey('Backspace', false);
  assert.deepStrictEqual(shown(), ['[a]sf', '[a]sd', '[a]ds', null]);
  pressKey('Backspace', false);
  assert.deepStrictEqual(shown(), ['asf', 'asd', 'ads', 'sad']);
}

async function optionsScenario() {
  // Options page loads and persists all four saved values.
  const optionSource = fs.readFileSync('options.js', 'utf8');
  const names = ['fTextColor', 'fBackgroundColor', 'FCTextColor', 'FBackgroundColor'];
  const values = Object.fromEntries(names.map((name, i) => [name, `#00000${i}`]));
  const fields = Object.fromEntries(names.map((name) => [name, { value: '' }]));
  let submit;
  const status = { textContent: '' };
  let persisted, requested;
  const context = vm.createContext({
    document: { querySelector(selector) {
      return selector === '#settings'
        ? { elements: fields, addEventListener(type, handler) { submit = handler; } }
        : status;
    } },
    browser: { storage: { local: {
      get: async (defaults) => { requested = { ...defaults }; return values; },
      set: async (settings) => { persisted = settings; },
    } } },
    Object,
  });
  vm.runInContext(settingsSource, context);
  vm.runInContext(optionSource, context);
  assert.deepStrictEqual(requested, { ...HINT_DEFAULTS }, 'options fall back to the shared defaults');
  await Promise.resolve(); await Promise.resolve();
  assert.deepStrictEqual(Object.fromEntries(names.map((name) => [name, fields[name].value])), values);
  names.forEach((name, i) => { fields[name].value = `#11111${i}`; });
  submit({ preventDefault() {} });
  await Promise.resolve(); await Promise.resolve();
  assert.deepStrictEqual(persisted, Object.fromEntries(names.map((name, i) => [name, `#11111${i}`])));
  assert.strictEqual(status.textContent, ' Saved');
}

unicodeSearchScenario();
editableScenario();
customSelectScenario();
inputActivationScenario();
keyboardScenario();
keymapScenario();
hintEditableFocusScenario();
hintTypedPrefixScenario();
searchBlurScenario();
await hintScenario();
await optionsScenario();
console.log('ok');
})().catch((error) => { console.error(error); process.exitCode = 1; });
