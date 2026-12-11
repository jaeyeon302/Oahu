import { assert, test } from './harness.js';
import { HISTICON_BINS, createHisticon, histiconPath } from '../js/histicon.js';

function hist(values) {
  const h = createHisticon();
  for (const value of values) h.add(value);
  return h.result();
}

function uniform(n) {
  let seed = 123;
  return Array.from({ length: n }, () => {
    let t = seed = (seed + 0x6D2B79F5) >>> 0;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 2 ** 32;
  });
}

test('Histicon bins span exactly the observed data and keep early copies', () => {
  assert.equal(hist([NaN, Infinity]), null);
  const values = Array.from({ length: HISTICON_BINS }, (_, i) => i);
  assert.deepEqual(hist(values), { lo: 0, hi: 31, count: 32, counts: values.map(() => 1) });
  const single = hist([3, 3, 3, 3, 3, NaN]);
  assert.deepEqual([single.lo, single.hi, single.count, single.counts[16]], [3, 3, 5, 5]);
  const repl = hist([2, 2, 2, 5]);
  assert.deepEqual([repl.counts[0], repl.counts[31]], [3, 1]);
  assert.equal(hist([1e15, -1.2]).lo, -1.2);
  const grown = hist([1e-9, 1, -1]);
  assert.deepEqual([grown.counts[0], grown.counts[16], grown.counts[31]], [1, 1, 1]);
});

test('Histicon regridding preserves counts for uniform, offset and descending data', () => {
  const even = hist(uniform(100000));
  assert.equal(even.counts.reduce((a, b) => a + b), 100000);
  assert.ok(even.counts.every((n) => Math.abs(n - 3125) <= 3125 * 0.08));
  const offset = hist(Array.from({ length: 1000 }, (_, i) => 1e6 + i * 1e-3));
  assert.ok(offset.counts.every((n) => n >= 31 && n <= 32));
  const down = hist(Array.from({ length: 1000 }, (_, i) => -i * 1e-12));
  assert.ok(down.counts.every((n) => n >= 30 && n <= 33));
  const data = uniform(5000);
  const forward = hist(data), reverse = hist(data.reverse());
  assert.ok(forward.counts.every((n, i) => Math.abs(n - reverse.counts[i]) <= 0.1 * 5000 / HISTICON_BINS));
});

test('Histicon handles extreme and subnormal spreads without unbounded loops', () => {
  for (const data of [[-1e308, 1e308], [1e308, -1e308], [0, -1.7e308, 1.7e308], [-0.8988e308, 0.8988e308]]) {
    assert.equal(hist(data), null);
  }
  assert.equal(hist([1e300, -1e300, 0]).count, 3);
  const tiny = hist([0, Number.MIN_VALUE, -Number.MIN_VALUE, 1e-310]);
  assert.equal(tiny.counts.reduce((a, b) => a + b), 4);
});

test('Histicon SVG paths scale bars to the peak and leave empty bins blank', () => {
  assert.equal(histiconPath([0, 2, 1, 0]), 'M2 16h2v-16h-2zM4 16h2v-8h-2z');
  assert.equal(histiconPath(new Array(HISTICON_BINS).fill(0)), '');
  assert.equal(histiconPath([]), '');
});

test('Histicon subnormal bins keep their position through regridding', () => {
  const u = Number.MIN_VALUE;
  const expected = new Array(HISTICON_BINS).fill(0);
  expected[0] = expected[1] = expected[31] = 1;
  for (const data of [[0, 63 * u, 1022 * u], [0, 63 * u, 1024 * u], [0, 1024 * u, 63 * u]]) {
    assert.deepEqual(hist(data).counts, expected);
  }
});
