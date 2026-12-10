import { test, assert } from './harness.js';
import {
  normalizeHex, paletteGroups, gridMove, addRecentColor, loadRecentColors, saveRecentColors, RECENT_KEY,
} from '../js/color-picker.js';
import { defaultColor } from '../js/colors.js';

test('color picker hex: accepts short and long RGB with or without a hash', () => {
  assert.equal(normalizeHex('#aB3'), '#AABB33');
  assert.equal(normalizeHex('aBc'), '#AABBCC');
  assert.equal(normalizeHex('#aabbCC'), '#AABBCC');
  assert.equal(normalizeHex(' \taAbBcC\n'), '#AABBCC');
  assert.equal(normalizeHex('  #000  '), '#000000');
});

test('color picker hex: rejects malformed RGB, alpha, named colors and non-strings', () => {
  for (const input of ['', '  ', '#', '12', '#abcd', '12345', '#12345678', '#1234567',
    '##abc', 'ab g', '# abc', '#12345g', 'red', 'rgb(0 0 0)', 'ＡＢＣ', 123, null, undefined, ['abc']]) {
    assert.equal(normalizeHex(input), null);
  }
});

test('color picker palette: orders all named swatches and uses defaultColor', () => {
  const groups = paletteGroups();
  assert.deepEqual(groups.map(({ id, labelKey }) => [id, labelKey]), [
    ['channels', 'channels'], ['dark-channels', 'darkChannels'], ['functions', 'functions'],
  ]);
  const names = [
    ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'],
    ['C9', 'C10', 'C11', 'C12', 'C13', 'C14', 'C15', 'C16'],
    ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
  ];
  assert.deepEqual(groups.map(group => group.colors),
    names.map(row => row.map(name => ({ name, hex: defaultColor(name) }))));
  assert.ok(groups.every(group => group.colors.every(({ hex }) => /^#[0-9A-F]{6}$/.test(hex))));
});

const rows = [
  ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'],
  ['C9', 'C10', 'C11', 'C12', 'C13', 'C14', 'C15', 'C16'],
  ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8'],
  ['F9', 'F10', 'F11', 'F12'],
  ['#123456', '#654321'],
];

test('color picker grid: horizontal movement stays within the rendered row', () => {
  assert.deepEqual(gridMove(rows, { row: 0, col: 2 }, 'ArrowLeft'), { row: 0, col: 1 });
  assert.deepEqual(gridMove(rows, { row: 0, col: 2 }, 'ArrowRight'), { row: 0, col: 3 });
  assert.deepEqual(gridMove(rows, { row: 1, col: 0 }, 'ArrowLeft'), { row: 1, col: 0 });
  assert.deepEqual(gridMove(rows, { row: 3, col: 3 }, 'ArrowRight'), { row: 3, col: 3 });
});

test('color picker grid: vertical movement crosses groups and clamps to shorter rows', () => {
  assert.deepEqual(gridMove(rows, { row: 0, col: 7 }, 'ArrowDown'), { row: 1, col: 7 });
  assert.deepEqual(gridMove(rows, { row: 1, col: 7 }, 'ArrowDown'), { row: 2, col: 7 });
  assert.deepEqual(gridMove(rows, { row: 2, col: 7 }, 'ArrowDown'), { row: 3, col: 3 });
  assert.deepEqual(gridMove(rows, { row: 3, col: 3 }, 'ArrowDown'), { row: 4, col: 1 });
  assert.deepEqual(gridMove(rows, { row: 4, col: 1 }, 'ArrowUp'), { row: 3, col: 1 });
  assert.deepEqual(gridMove(rows, { row: 0, col: 0 }, 'ArrowUp'), { row: 0, col: 0 });
  assert.deepEqual(gridMove(rows, { row: 4, col: 1 }, 'ArrowDown'), { row: 4, col: 1 });
});

test('color picker grid: Home and End reach the first and last displayed swatches', () => {
  const current = { row: 1, col: 4 };
  assert.deepEqual(gridMove(rows, current, 'Home'), { row: 0, col: 0 });
  assert.deepEqual(gridMove(rows, current, 'End'), { row: 4, col: 1 });
  assert.deepEqual(gridMove(rows.slice(0, -1), current, 'End'), { row: 3, col: 3 });
});

test('color picker grid: skips empty rows at boundaries and between groups', () => {
  const sparseRows = [[], ['a', 'b'], [], ['c'], []];
  assert.deepEqual(gridMove(sparseRows, { row: 1, col: 1 }, 'ArrowDown'), { row: 3, col: 0 });
  assert.deepEqual(gridMove(sparseRows, { row: 3, col: 0 }, 'ArrowUp'), { row: 1, col: 0 });
  assert.deepEqual(gridMove(sparseRows, { row: 3, col: 0 }, 'Home'), { row: 1, col: 0 });
  assert.deepEqual(gridMove(sparseRows, { row: 1, col: 1 }, 'End'), { row: 3, col: 0 });
});

test('color picker grid: leaves Escape and Tab alone and rejects invalid positions', () => {
  assert.equal(gridMove(rows, { row: 1, col: 0 }, 'Escape'), null);
  assert.equal(gridMove(rows, { row: 1, col: 0 }, 'Tab'), null);
  assert.equal(gridMove([], { row: 0, col: 0 }, 'Home'), null);
  assert.equal(gridMove(rows, null, 'End'), null);
  assert.equal(gridMove(rows, { row: 3, col: 4 }, 'ArrowLeft'), null);
  assert.equal(gridMove(rows, { row: 1, col: 0.5 }, 'ArrowDown'), null);
});

/** A Map-backed stand-in for localStorage. */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, map };
}

test('color picker recent: newest first, distinct, upper case, at most 8', () => {
  assert.deepEqual(addRecentColor([], '#abc'), ['#AABBCC']);
  assert.deepEqual(addRecentColor(['#111111', '#AABBCC', '#222222'], 'aabbcc'), ['#AABBCC', '#111111', '#222222']);
  const nine = ['#000001', '#000002', '#000003', '#000004', '#000005', '#000006', '#000007', '#000008'];
  assert.deepEqual(addRecentColor(nine, '#000009'), ['#000009', ...nine.slice(0, 7)]);
  assert.deepEqual(addRecentColor(['#111111', 'red', null, '#111'], 'nope'), ['#111111']);
  assert.deepEqual(addRecentColor('not a list', '#123456'), ['#123456']);
  assert.deepEqual(addRecentColor(['#aaaaaa', '#AAAAAA']), ['#AAAAAA']);
});

test('color picker recent: stored under oahu.recentColors; bad or blocked storage reads as empty', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadRecentColors(storage), []);
  saveRecentColors(addRecentColor(loadRecentColors(storage), '#1d966b'), storage);
  saveRecentColors(addRecentColor(loadRecentColors(storage), '#FF0000'), storage);
  assert.equal(storage.map.get(RECENT_KEY), '["#FF0000","#1D966B"]');
  assert.deepEqual(loadRecentColors(storage), ['#FF0000', '#1D966B']);
  assert.deepEqual(loadRecentColors(memoryStorage({ [RECENT_KEY]: '{oops' })), []);
  assert.deepEqual(loadRecentColors(memoryStorage({ [RECENT_KEY]: '{"a":1}' })), []);
  assert.deepEqual(loadRecentColors(memoryStorage({ [RECENT_KEY]: '["#abc", 5, "x"]' })), ['#AABBCC']);
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('full'); } };
  assert.deepEqual(loadRecentColors(blocked), []);
  saveRecentColors(['#123456'], blocked); // no throw
  assert.deepEqual(loadRecentColors(null), []);
  saveRecentColors(['#123456'], null);
});
