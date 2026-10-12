// node test.js
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const { labelsFor, HINT_CHARS, lowerWithOffsets } = require('./content.js');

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

const folded = lowerWithOffsets('\u0130a');
assert.strictEqual(folded.lower, 'i\u0307a');
assert.deepStrictEqual(folded.starts, [0, 0, 1]);
assert.deepStrictEqual(folded.ends, [1, 1, 2]);

// Invoke the captured listener directly: dispatched DOM events are untrusted.
let keydown;
let removed = 0;
let scrolled = 0;
let blurred = 0;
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
  scrollBy() { scrolled++; },
  searchHost: { remove() { removed++; } },
});
vm.runInContext(fs.readFileSync(require.resolve('./content.js'), 'utf8'), context);

function pressKey(key, isComposing) {
  const result = { prevented: false, stopped: false };
  keydown({
    key, isComposing, isTrusted: true,
    preventDefault() { result.prevented = true; },
    stopPropagation() { result.stopped = true; },
  });
  return result;
}

for (const key of ['Enter', 'Escape']) {
  const removedBefore = removed;
  vm.runInContext(`
    mode = 'search';
    searchUI = {
      host: searchHost,
      root: { querySelector() { return { value: '' }; } },
    };
  `, context);
  assert.deepStrictEqual(pressKey(key, true), { prevented: false, stopped: true });
  assert.strictEqual(vm.runInContext('mode', context), 'search');
  assert.strictEqual(removed, removedBefore);
  assert.deepStrictEqual(pressKey(key, false), { prevented: true, stopped: true });
  assert.strictEqual(vm.runInContext('mode', context), 'normal');
}
assert.strictEqual(removed, 2);

assert.deepStrictEqual(pressKey('j', true), { prevented: false, stopped: false });
assert.strictEqual(scrolled, 0);
assert.deepStrictEqual(pressKey('j', false), { prevented: true, stopped: false });
assert.strictEqual(scrolled, 1);

context.document.activeElement = { tagName: 'INPUT', blur() { blurred++; } };
pressKey('Escape', true);
assert.strictEqual(blurred, 0);
pressKey('Escape', false);
assert.strictEqual(blurred, 1);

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
  host: context.searchHost,
  root: { querySelector() { return searchInput; } },
};
vm.runInContext('makeOverlay = () => searchOverlay; openSearch();', context);
assert.strictEqual(vm.runInContext('mode', context), 'search');
assert.strictEqual(context.document.activeElement, searchInput);
assert.deepStrictEqual(pressKey('a', false), { prevented: false, stopped: true });

const removedBeforeBlur = removed;
context.document.activeElement = { tagName: 'INPUT' };
searchBlur();
assert.strictEqual(removed, removedBeforeBlur + 1);
assert.strictEqual(vm.runInContext('searchUI', context), null);
assert.strictEqual(vm.runInContext('mode', context), 'normal');
for (const key of ['a', 'Enter']) {
  assert.deepStrictEqual(pressKey(key, false), { prevented: false, stopped: false });
}

// Reopening search restores its normal Enter handling.
vm.runInContext('openSearch();', context);
assert.deepStrictEqual(pressKey('Enter', false), { prevented: true, stopped: true });
assert.strictEqual(vm.runInContext('mode', context), 'normal');

// Hint rendering reuses one geometry snapshot per candidate.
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
context.searchOverlay = {
  host: context.searchHost,
  root: { append(tag) { hintTags.push(tag); } },
};
vm.runInContext('showHints(true);', context);
assert.deepStrictEqual(measurements, [1, 1, 1, 1, 1]);
assert.strictEqual(hintTags.length, 2);
assert.strictEqual(hintTags[0].textContent, 'a');
assert.strictEqual(hintTags[0].className, 'h background');
assert.deepStrictEqual(hintTags[0].style, { left: '0px', top: '0px' });
assert.strictEqual(vm.runInContext('hints[0].el', context), hintElements[0]);
assert.strictEqual(hintTags[1].textContent, 's');
assert.deepStrictEqual(hintTags[1].style, { left: '80px', top: '90px' });
assert.strictEqual(vm.runInContext('hints[1].el', context), hintElements[4]);

console.log('ok');
