import { assert, test } from './harness.js';
import { DEFAULT_STYLE, drawMeasureImage, imageGrid, layoutMeasureImage, prepareMeasureImage } from '../js/measure-image.js';

const measure = (text, font) => Array.from(text).length * (font.includes('700') ? 7 : 6);
const col = (slot, name = 'mean', values = ['0.1250 V', '1.500 V'], icon = 'ok') =>
  ({ head: `P${slot}: ${name}(Synthetic)`, cells: values, icon });
const gridOf = (columns, note = '') => ({ labels: ['Measure', 'value', 'mean', 'status'], columns, note });

test('measurement image copies only current values and preserves both table notes', () => {
  const result = imageGrid({ stats: true, settingsNote: '설정 하나', statusNote: '측정 게이트를 적용하지 않습니다.', columns: [
    { head: 'P1: mean(C1)', empty: false, stale: false, cells: { value: '0.125 V', mean: '0.150 V' }, status: { icon: 'ok' } },
    { head: 'P2: rms(C1)', stale: true, cells: { value: '1 V' }, status: { icon: 'warn' } },
    { head: 'P3: - - -', empty: true, stale: false, cells: null, status: null },
  ]});
  assert.deepEqual(result.labels, ['Measure', 'value', 'mean', 'min', 'max', 'sdev', 'num', 'status']);
  assert.deepEqual(result.columns.map(({ icon }) => icon), ['ok', 'busy', null]);
  assert.deepEqual(result.columns[0].cells.slice(0, 2), ['0.125 V', '0.150 V']);
  assert.deepEqual(result.columns[1].cells, Array(6).fill('---'));
  assert.deepEqual(result.columns[2].cells, Array(6).fill(''));
  assert.equal(result.note, '설정 하나\n측정 게이트를 적용하지 않습니다.');
});

test('measurement image keeps narrow bands in slot order and wraps the entire note', () => {
  const columns = Array.from({ length: 12 }, (_, i) => col(i + 1, 'source with a longer synthetic display label'));
  const note = 'Long notice from a stored configuration.\n' + '측정'.repeat(42);
  const grid = gridOf(columns, note);
  const result = layoutMeasureImage(grid, 600, measure);
  assert.ok(result.bands.length > 1);
  assert.deepEqual(result.bands.flatMap(({ cols }) => cols), columns.map((_, i) => i));
  assert.ok(result.bands.every(({ cols }) => result.labelW + cols.length * result.colW <= 600 + 1e-9));
  assert.deepEqual(result.heads, columns.map(({ head }) => head));
  assert.equal(result.note.join('').replace(/\s+/g, ''), note.replace(/\s+/g, ''));
  assert.ok(result.note.every((line) => measure(line, DEFAULT_STYLE.noteFont) <= 600 - 2 * DEFAULT_STYLE.notePadX));
  assert.equal(result.height, result.noteY + result.note.length * DEFAULT_STYLE.noteLine + DEFAULT_STYLE.notePadBottom);
});

test('measurement image fills a wide band and fits an exceptionally long head without splitting a code point', () => {
  const wide = layoutMeasureImage(gridOf(Array.from({ length: 4 }, (_, i) => col(i + 1))), 900, measure);
  assert.equal(wide.bands.length, 1);
  assert.equal(wide.colW, (900 - wide.labelW) / 4);
  assert.equal(wide.height, 1 + 4 * wide.rowH);
  const narrow = layoutMeasureImage(gridOf([col(1, '가😀'.repeat(80)), col(2)]), 300, measure);
  assert.equal(narrow.bands.length, 2);
  assert.ok(narrow.heads[0].endsWith('…'));
  assert.ok(measure(narrow.heads[0], DEFAULT_STYLE.font) <= narrow.colW - 2 * DEFAULT_STYLE.padX);
  assert.ok(!Array.from(narrow.heads[0]).some((character) => /^[\ud800-\udfff]$/.test(character)));
});

test('measurement image draws numbered values and status icons separately in each band', () => {
  const grid = gridOf([col(1), col(2, 'period'.repeat(30), ['20 ms', '21 ms'], 'warn')], '측정 게이트는 적용하지 않습니다.');
  const layout = layoutMeasureImage(grid, 285, measure);
  const writes = [], rects = [], paths = [];
  let depth = 0;
  const ctx = { save: () => { depth++; }, restore: () => { depth--; }, scale() {}, translate() {},
    fillRect: (...rect) => rects.push(rect), fill: () => paths.push('fill'), stroke: () => paths.push('stroke'),
    measureText: () => ({ fontBoundingBoxAscent: 11, fontBoundingBoxDescent: 3 }),
    fillText(text, x, y) { writes.push([text, x, y, this.textAlign]); },
  };
  assert.equal(drawMeasureImage(ctx, grid, layout, DEFAULT_STYLE, { y: 100, scale: 2 }), layout.height);
  assert.equal(depth, 0);
  assert.equal(rects.length, 1 + layout.bands.length);
  assert.ok(writes.some(([text, , , align]) => text === 'Measure' && align === 'left'));
  assert.ok(writes.some(([text, , , align]) => text === '20 ms' && align === 'right'));
  assert.ok(writes.some(([text, , y]) => text.includes('측정') && y >= layout.noteY));
  if (typeof Path2D === 'function') assert.ok(paths.length >= 3);
  else {
    assert.ok(writes.some(([text]) => text === '✓'));
    assert.ok(writes.some(([text]) => text === '!'));
  }
});

test('preparing a measurement image allows timeout and skips styles after the table is hidden', async () => {
  let seen;
  const table = { settled: async (options) => { seen = options; return false; }, shown: () => false };
  assert.equal(await prepareMeasureImage(table, null, { wait: 700 }), null);
  assert.equal(seen.timeout, 700);
});
