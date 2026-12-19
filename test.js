// node test.js
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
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
const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
assert.ok(manifest.permissions.includes('storage'));
assert.strictEqual(manifest.options_ui.page, 'options.html');
const options = fs.readFileSync('options.html', 'utf8');
assert.strictEqual((options.match(/type="color"/g) || []).length, 4);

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
    overlayHost: { remove() { counters.removed++; } },
  });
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

async function defaultColorsScenario() {
  const { context } = createHarness();
  const defaults = [];
  const storage = {
    async get(settings) {
      defaults.push(Object.fromEntries(Object.entries(settings)));
      return settings;
    },
  };
  context.browser = { storage: { local: storage } };
  context.innerWidth = 1000;
  context.removeEventListener = () => {};
  context.document.querySelectorAll = () => [];
  await vm.runInContext('showHints()', context);

  vm.runInNewContext(fs.readFileSync('options.js', 'utf8'), {
    document: { querySelector() { return { elements: {}, addEventListener() {} }; } },
    browser: { storage: { local: storage } },
  });
  assert.strictEqual(defaults.length, 2);
  assert.deepStrictEqual(defaults[0], {
    fTextColor: '#000000', fBackgroundColor: '#ffe066',
    FCTextColor: '#000000', FBackgroundColor: '#8ecae6',
  });
  assert.deepStrictEqual(defaults[1], defaults[0], 'options and hint defaults must match');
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
  context.hintOverlay = {
    host: context.overlayHost,
    root: { append(tag) { hintTags.push(tag); } },
  };
  vm.runInContext('makeOverlay = () => hintOverlay;', context);
  await vm.runInContext('showHints(true);', context);
  assert.deepStrictEqual(measurements, [1, 1, 1, 1, 1]);
  assert.strictEqual(hintTags.length, 2);
  assert.strictEqual(hintTags[0].textContent, 'a');
  assert.strictEqual(hintTags[0].className, 'h');
  assert.deepStrictEqual(hintTags[0].style, {
    backgroundColor: '#8ecae6', color: '#000000', borderColor: '#287da1', left: '0px', top: '0px',
  });
  assert.strictEqual(vm.runInContext('hints[0].el', context), hintElements[0]);
  assert.strictEqual(hintTags[1].textContent, 's');
  assert.deepStrictEqual(hintTags[1].style, {
    backgroundColor: '#8ecae6', color: '#000000', borderColor: '#287da1', left: '80px', top: '90px',
  });
  assert.strictEqual(vm.runInContext('hints[1].el', context), hintElements[4]);

  // Saved colors apply independently to f and F.
  hintTags.length = 0;
  context.browser = { storage: { local: { get: async () => ({
    fTextColor: '#123456', fBackgroundColor: '#abcdef',
    FCTextColor: '#654321', FBackgroundColor: '#fedcba',
  }) } } };
  await vm.runInContext('exitHints(); showHints(false);', context);
  assert.strictEqual(hintTags[0].style.color, '#123456');
  assert.strictEqual(hintTags[0].style.backgroundColor, '#abcdef');
  assert.strictEqual(hintTags[0].style.borderColor, '#a80');
  hintTags.length = 0;
  await vm.runInContext('exitHints(); showHints(true);', context);
  assert.strictEqual(hintTags[0].style.color, '#654321');
  assert.strictEqual(hintTags[0].style.backgroundColor, '#fedcba');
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

async function hintCancellationScenario() {
  const { context, pressKey } = createHarness();
  context.removeEventListener = () => {};
  // A deferred storage response cannot resurrect a cancelled opening.
  let releaseStorage;
  context.browser = { storage: { local: {
    get: () => new Promise((resolve) => { releaseStorage = resolve; }),
  } } };
  const deferredOpen = vm.runInContext('showHints()', context);
  assert.strictEqual(vm.runInContext('hintLoading', context), true);
  pressKey('Escape', false);
  releaseStorage({});
  await deferredOpen;
  assert.strictEqual(vm.runInContext('hintUI', context), null);
  assert.strictEqual(vm.runInContext('mode', context), 'normal');

  // Moving focus into an editable during loading must not block typing or open hints.
  for (const custom of [false, true]) {
  for (const typeBeforeResolution of [true, false]) {
    context.document.activeElement = null;
    const opening = vm.runInContext('showHints()', context);
    context.document.activeElement = custom
      ? { tagName: 'BUTTON', closest() { return this; } }
      : { tagName: 'INPUT' };
    if (typeBeforeResolution) {
      assert.deepStrictEqual(pressKey('a', false), { prevented: false, stopped: false });
      assert.strictEqual(vm.runInContext('hintLoading', context), false);
    }
    releaseStorage({});
    await opening;
    assert.strictEqual(vm.runInContext('hintUI', context), null);
    assert.strictEqual(vm.runInContext('hintLoading', context), false);
    assert.strictEqual(vm.runInContext('mode', context), 'normal');
  }
  }
  context.document.activeElement = null;
}

async function optionsScenario() {
  // Options page loads and persists all four saved values.
  const optionSource = fs.readFileSync('options.js', 'utf8');
  const names = ['fTextColor', 'fBackgroundColor', 'FCTextColor', 'FBackgroundColor'];
  const values = Object.fromEntries(names.map((name, i) => [name, `#00000${i}`]));
  const fields = Object.fromEntries(names.map((name) => [name, { value: '' }]));
  let submit;
  const status = { textContent: '' };
  let persisted;
  vm.runInNewContext(optionSource, {
    document: { querySelector(selector) {
      return selector === '#settings'
        ? { elements: fields, addEventListener(type, handler) { submit = handler; } }
        : status;
    } },
    browser: { storage: { local: {
      get: async () => values,
      set: async (settings) => { persisted = settings; },
    } } },
    Object,
  });
  await Promise.resolve(); await Promise.resolve();
  assert.deepStrictEqual(Object.fromEntries(names.map((name) => [name, fields[name].value])), values);
  names.forEach((name, i) => { fields[name].value = `#11111${i}`; });
  submit({ preventDefault() {} });
  await Promise.resolve(); await Promise.resolve();
  assert.deepStrictEqual(persisted, Object.fromEntries(names.map((name, i) => [name, `#11111${i}`])));
  assert.strictEqual(status.textContent, ' Saved');
}

unicodeSearchScenario();
await defaultColorsScenario();
editableScenario();
customSelectScenario();
inputActivationScenario();
keyboardScenario();
hintEditableFocusScenario();
hintTypedPrefixScenario();
searchBlurScenario();
await hintScenario();
await hintCancellationScenario();
await optionsScenario();
console.log('ok');
})().catch((error) => { console.error(error); process.exitCode = 1; });
