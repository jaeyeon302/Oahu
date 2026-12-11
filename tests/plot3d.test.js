import { test, assert } from './harness.js';
import {
  I18N,
  backPlaneSides,
  decimateXYZ,
  distanceFromViewHeight,
  extentOf,
  fitViewHeight,
  formatSI,
  readoutFit,
  readoutLayout,
  shiftInto,
  formatTick,
  nearestPoint,
  niceTicks,
  siScale,
  viewHeightFromDistance,
} from '../js/plot3d.js';

test('plot3d: imports without a renderer and exposes matching locale keys', () => {
  const english = Object.keys(I18N.en).sort();
  assert.ok(english.length > 0);
  assert.ok(english.every((key) => key.startsWith('plot3d.')));
  assert.deepEqual(Object.keys(I18N.ko).sort(), english);
});

test('plot3d: returns every index inside the vertex budget', () => {
  const axis = new Float32Array(100);
  const result = decimateXYZ(axis, axis, axis, 1000);
  assert.ok(result instanceof Uint32Array);
  assert.deepEqual([...result], Array.from({ length: 100 }, (_, i) => i));
});

test('plot3d: decimates a million points while keeping first global extrema and endpoints', () => {
  const n = 1000000;
  const spike = 777777;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const z = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = Math.sin(i * 0.001);
    y[i] = Math.cos(i * 0.001);
    z[i] = i === spike ? 100 : 0;
  }
  const result = decimateXYZ(x, y, z, 10000);
  assert.ok(result.length <= 10000);
  assert.equal(result[0], 0);
  assert.equal(result.at(-1), n - 1);
  for (let i = 1; i < result.length; i++) assert.ok(result[i - 1] < result[i]);

  for (const channel of [x, y, z]) {
    let minimum = 0;
    let maximum = 0;
    for (let i = 1; i < n; i++) {
      if (channel[i] < channel[minimum]) minimum = i;
      if (channel[i] > channel[maximum]) maximum = i;
    }
    assert.ok(result.includes(minimum));
    assert.ok(result.includes(maximum));
  }
  assert.ok(result.includes(spike));
});

test('plot3d: respects bucket boundaries and keeps the first of tied extrema', () => {
  const x = Float64Array.of(0, 6, 6, -4, 0, -7, 9, -7, 9, 0, 0, 0, 11, 11, -9);
  const flat = new Float32Array(x.length);
  // For 15 samples and two buckets the right-hand bucket starts at index 7.
  assert.deepEqual([...decimateXYZ(x, flat, flat, 14)], [0, 5, 6, 7, 12, 14]);
});

test('plot3d: rejects vertex budgets below eight', () => {
  const axis = Float32Array.of(0, 1);
  assert.throws(() => {
    try {
      decimateXYZ(axis, axis, axis, 7);
    } catch (error) {
      assert.ok(error instanceof RangeError);
      throw error;
    }
  }, /maxVertices/);
});

test('plot3d: returns the smallest allowed tick steps', () => {
  assert.deepEqual(niceTicks(0, 1), {
    lo: 0, hi: 1, step: 0.2, values: [0, 0.2, 0.4, 0.6, 0.8, 1],
  });
  assert.deepEqual(niceTicks(-0.1, 0.1), {
    lo: -0.1, hi: 0.1, step: 0.05, values: [-0.1, -0.05, 0, 0.05, 0.1],
  });
  assert.deepEqual(niceTicks(-3.7, 12.2), {
    lo: -5, hi: 15, step: 5, values: [-5, 0, 5, 10, 15],
  });
  assert.deepEqual(niceTicks(0, 0.3).values, [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3]);
});

test('plot3d: expands constant and nearly constant axes', () => {
  const { lo, hi, values } = niceTicks(5, 5);
  assert.ok(lo < 5 && hi > 5);
  assert.ok(values.length >= 2 && values.length <= 7);
  const tiny = niceTicks(1e-14, 3e-14);
  assert.ok(tiny.lo <= 1e-14 && tiny.hi >= 3e-14);
});

test('plot3d: uses the tick step for fixed precision and normalizes negative zero', () => {
  assert.equal(formatTick(0.15, 0.05), '0.15');
  assert.equal(formatTick(-0, 1), '0');
  assert.equal(formatTick(10, 5), '10');
  assert.equal(formatTick(0.30000000000000004, 0.1), '0.3');
  assert.equal(formatTick(-1e-10, 0.1), '0.0');
});

test('plot3d: selects International System of Units prefixes', () => {
  assert.deepEqual(siScale(0.004), { factor: 1000, prefix: 'm' });
  assert.equal(siScale(250e-9).prefix, 'n');
  assert.equal(siScale(1e-6).prefix, 'µ');
  assert.equal(siScale(12).prefix, '');
  assert.equal(siScale(1500).prefix, 'k');
  assert.deepEqual(siScale(0), { factor: 1, prefix: '' });
  assert.equal(siScale(1e-15).prefix, 'p');
  assert.equal(siScale(1e12).prefix, 'G');
});

test('plot3d: formats values to significant digits with optional units', () => {
  assert.equal(formatSI(0.00125, 'A'), '1.25\u202fmA');
  assert.equal(formatSI(-2.5e-8, 's'), '-25\u202fns');
  assert.equal(formatSI(12, 'V'), '12\u202fV');
  assert.equal(formatSI(3, ''), '3');
  assert.equal(formatSI(1.23e18, 'A'), '1.23e+9\u202fGA');
});

test('plot3d: picks the nearest visible point and breaks a distance tie by depth', () => {
  const points = Float32Array.of(10, 10, 0, 20, 20, 0.5, 20, 20, -0.5, 12, 10, 2);
  assert.equal(nearestPoint(points, 4, 20, 21, 8), 2);
  assert.equal(nearestPoint(points, 4, 12, 10, 8), 0);
  assert.equal(nearestPoint(points, 4, 100, 100, 8), -1);
  assert.equal(nearestPoint(points, 4, 2, 10, 8), 0);
});

test('plot3d: chooses the back sides from the camera direction', () => {
  assert.deepEqual(backPlaneSides({ x: 0.577, y: -0.577, z: -0.577 }), { x: 1, y: -1, z: -1 });
  assert.deepEqual(backPlaneSides({ x: 0, y: 0, z: 0 }), { x: 1, y: 1, z: 1 });
});

test('plot3d: converts between view height and distance', () => {
  assert.close(distanceFromViewHeight(viewHeightFromDistance(7, 35), 35), 7, 1e-12);
  assert.close(viewHeightFromDistance(1, 90), 2, 1e-12);
});

test('plot3d: the framing height: the base when it fits, else the smallest that fits, at most twice', () => {
  // 'over' below `need`, then 'fit'.
  const fit = (need) => (h) => (h < need ? 'over' : 'fit');
  assert.equal(fitViewHeight(5, fit(3)), 5, 'a large view keeps the base framing');
  const h = fitViewHeight(5, fit(7.3));
  assert.ok(h >= 7.3 && h - 7.3 < 1e-3, String(h));
  assert.equal(fitViewHeight(5, fit(30)), 5, 'too small a view for the labels: the box keeps its size');
  assert.equal(fitViewHeight(5, fit(3), { most: 4 }), 5);
  // The labels would go (from 9) before anything fits: the box keeps its size too.
  assert.equal(fitViewHeight(5, (v) => (v >= 9 ? 'lost' : 'over')), 5);
  // ... but a fit between 'over' and 'lost' is found.
  const between = fitViewHeight(5, (v) => (v < 6 ? 'over' : v < 6.5 ? 'fit' : 'lost'));
  assert.ok(between >= 6 && between - 6 < 1e-3, String(between));
  const asked = [];
  fitViewHeight(1, (v) => { asked.push(v); return v < 1.5 ? 'over' : 'fit'; });
  assert.ok(asked.length <= 2 + 16, `${asked.length} tries`);
});

test('plot3d: the extent of box corners and centred labels, and the least move into the view', () => {
  assert.deepEqual(extentOf([{ x: 10, y: 10 }, { x: 90, y: 50 }], [{ x: 50, y: 56, w: 120 }], 12),
    { x0: -10, y0: 10, x1: 110, y1: 62 });
  assert.deepEqual(extentOf([], []), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  assert.equal(shiftInto(10, 50, 100, 4), 0, 'inside: no move');
  assert.equal(shiftInto(-6, 50, 100, 4), 10, 'past the start');
  assert.equal(shiftInto(40, 120, 100, 4), -24, 'past the end');
  assert.equal(shiftInto(-30, 110, 100, 4), 10, 'longer than the room: centred');
  assert.equal(shiftInto(Infinity, -Infinity, 100, 4), 0, 'nothing');
  // The box (keep) stays inside: labels hanging past the start would push it out at the end.
  assert.equal(shiftInto(-60, 80, 100, 4, [20, 80]), 16, 'centring would move the box 10 px too far');
  assert.equal(shiftInto(-60, 80, 100, 4, [-10, 60]), 36, 'centred as far as the box stays inside');
  assert.equal(shiftInto(-6, 50, 100, 4, [10, 50]), 10, 'room for both: as without keep');
  assert.equal(shiftInto(-60, 200, 100, 4, [-40, 120]), 10, 'a box longer than the room: centred');
  for (const [lo, hi, k0, k1] of [[-80, 90, 0, 60], [-5, 160, 30, 96], [-200, 300, -10, 50]]) {
    const m = shiftInto(lo, hi, 100, 4, [k0, k1]);
    assert.ok(k0 + m >= 4 - 1e-9 && k1 + m <= 96 + 1e-9, JSON.stringify([lo, hi, k0, k1, m]));
  }
});

test('plot3d: the read-out goes into columns when its lines do not fit the view one under another', () => {
  const widths = [40, 90, 120, 110];
  // Tall enough: one column (4 x 15 px and 5 px above and below).
  assert.deepEqual(readoutLayout(widths, 70), { rows: 4, cols: 1, colWidths: [120], w: 120, h: 60 });
  // 41 px: two lines fit, so two columns, top to bottom then left to right.
  assert.deepEqual(readoutLayout(widths, 41), { rows: 2, cols: 2, colWidths: [90, 120], w: 90 + 12 + 120, h: 30 });
  // 3 lines fit: still two columns of two.
  assert.equal(readoutLayout(widths, 56).cols, 2);
  // Too low for one line: one row, side by side.
  assert.deepEqual(readoutLayout(widths, 12), { rows: 1, cols: 4, colWidths: widths, w: 360 + 36, h: 15 });
  assert.deepEqual(readoutLayout([30], 200), { rows: 1, cols: 1, colWidths: [30], w: 30, h: 15 });
});

test('plot3d: the read-out of a small view keeps every value whole and inside it', () => {
  const measure = (text) => 6 * Array.from(text).length;
  const series = (axis, label, value) => ({ label, axis, make: (l) => `${l} = ${value}` });
  const fits = (r, width, height) => r.layout.w <= width - 2 - 2 * r.side && r.layout.h + 2 * r.pad <= height - 2;
  const items = ['#12345', 't = -2.481 ms', series('X', 'Motor phase U', '-2.109 V'), series('Y', 'Motor phase V', '438 mV')];
  // Tall and wide: one column, whole.
  const roomy = readoutFit(items, 300, 120, measure);
  assert.deepEqual([roomy.layout.cols, roomy.pad, roomy.side, roomy.lineHeight], [1, 5, 6, 15]);
  assert.equal(roomy.lines[2], 'Motor phase U = -2.109 V');
  // 222 x 41 (4 x 4 at 150 %): one row of four would be 426 px; with less padding two rows fit,
  // and the names are cut so that two columns fit the 208 px inside the box. Cut, both names
  // would read "Motor p…": their axis letters instead (as in the legend).
  const small = readoutFit(items, 222, 41, measure);
  assert.equal(small.pad, 2);
  assert.equal(small.layout.rows, 2);
  assert.ok(fits(small, 222, 41), JSON.stringify(small));
  assert.deepEqual(small.lines, ['#12345', 't = -2.481 ms', 'X = -2.109 V', 'Y = 438 mV']);
  // Names that differ in their first characters are cut with "…".
  const other = readoutFit(['#12345', 't = -2.481 ms', series('X', 'Inverter current', '-2.109 V'), series('Y', 'DC link voltage', '438 mV')], 222, 41, measure);
  assert.ok(fits(other, 222, 41), JSON.stringify(other));
  assert.deepEqual(other.lines.slice(2), ['Inverte… = -2.109 V', 'DC link v… = 438 mV']);
  // 118 x 61 with three signal axes (4 x 4 at 150 %): no two columns fit, with the point's number
  // or without it; with the lines closer together and less padding, one column of four.
  const three = [...items.slice(0, 2), series('X', 'Motor phase U', '297 mV'), series('Y', 'Motor phase V', '1.782 V'), series('Z', 'C3', '841 mV')];
  const narrow = readoutFit(three, 118, 61, measure);
  assert.ok(fits(narrow, 118, 61), JSON.stringify(narrow));
  assert.deepEqual(narrow.lines, ['t = -2.481 ms', 'X = 297 mV', 'Y = 1.782 V', 'C3 = 841 mV']);
  assert.deepEqual([narrow.layout.cols, narrow.lineHeight, narrow.pad, narrow.side], [1, 12, 1, 3]);
  // 78 x 61 (4 x 4 on an 800 x 600 screen), its time line 65 px: 1 px too wide for the usual padding.
  const tight = readoutFit(items, 78, 61, (text) => 5 * Array.from(text).length);
  assert.ok(fits(tight, 78, 61), JSON.stringify(tight));
  assert.deepEqual(tight.lines, ['t = -2.481 ms', 'X = -2.109 V', 'Y = 438 mV']);
  // 128 x 41: three lines fit only with the lines closer together.
  const low = readoutFit(items, 128, 41, (text) => 5 * Array.from(text).length);
  assert.ok(fits(low, 128, 41), JSON.stringify(low));
  assert.deepEqual([low.layout.rows, low.layout.cols], [3, 1]);
  // No room for its widest line at all: the least too wide layout (drawn squeezed).
  const none = readoutFit(items, 40, 41, measure);
  assert.ok(none.layout.w > 40 - 2 - 2 * none.side);
  assert.equal(none.lines.length, 3);
});
