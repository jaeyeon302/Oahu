import { test, assert } from './harness.js';
import { drawEnvelope, formatPerDiv } from '../js/view.js';
import { createFcTrace } from '../js/fc-trace.js';
import { topLevelFrame } from '../js/scope.js';
import { anchored } from '../js/annotate-layer.js';
import { watchPixelRatio, dotsPerDivision, gridGeometry, gridDotColor, hexToRgba } from '../js/plot.js';

test('view: Envelope uses one tile admission and draws both bounds in a union frame', async () => {
  const raw = Float64Array.from({ length: 24 }, (_, i) => i < 12 ? i - 12 : i * 3);
  const C1 = { count: 24, dt: 1, t0: 0, hUnit: 's', vUnit: 'V', gain: 1, offset: 0,
    segments: [{ first: 0, count: 12, t0: 0 }, { first: 12, count: 12, t0: 0 }],
    rawRange: (first, end) => raw.subarray(first, end),
  };
  let update;
  const ready = new Promise((resolve) => { update = resolve; });
  const result = await createFcTrace({ name: 'Fc1', op: 'envelope', sources: ['C1'], params: { sweeps: 2 } },
    { C1 }, { tileSize: 4, cacheBudget: 64, onUpdate: update });
  const { low, high } = result.channels;
  assert.equal(low.rawTiles.cache, high.rawTiles.cache);
  assert.equal(low.rawTiles.cacheBytes, 64);
  const vertical = topLevelFrame(low, high);
  assert.ok(vertical.center - 4 * vertical.perDiv <= -12 && vertical.center + 4 * vertical.perDiv >= 69);
  const draws = [];
  const renderer = { paneColumns: () => 60, drawEnvelope() { draws.push('summary'); },
    drawRaw(_rect, x, y, n) { draws.push([[...x.subarray(0, n)], [...y]]); },
  };
  const rect = { x: 0, y: 0, w: 60, h: 60 };
  const view = { tStart: 0, tEnd: 2 };
  const color = [0, 0, 0, 1];
  const frame = new Map();
  drawEnvelope(renderer, rect, result.channels, view, vertical, color, undefined, frame);
  assert.deepEqual(draws, ['summary', 'summary']);
  assert.equal(frame.get(low.rawTiles.cache), 0);
  await ready;
  draws.length = 0;
  drawEnvelope(renderer, rect, result.channels, view, vertical, color, undefined, new Map());
  assert.deepEqual(draws, [[[0, 0.5, 1], [-12, -11, -10]], [[0, 0.5, 1], [36, 39, 42]]]);
  result.dispose();
});

test('view: a geometry anchor can snap to either Envelope bound', () => {
  const view = { tStart: 0, tEnd: 10 };
  const pane = { index: 0, time: true, view, rect: { x: 0, y: 0, w: 100, h: 80 },
    traces: { Zc1: { view, center: 0, perDiv: 1 } },
  };
  assert.deepEqual(anchored({ x: 50, y: 20 }, pane, () => [-2, 2]),
    { space: 'data', pane: 0, trace: 'Zc1', t: 5, v: 2 });
});

test('view: per-division labels use SI prefixes like MAUI ("400 ns/div", "100 V/div")', () => {
  assert.equal(formatPerDiv(400e-9, 'S'), '400\u202fns/div');
  assert.equal(formatPerDiv(0.02, 'S'), '20\u202fms/div');
  assert.equal(formatPerDiv(20e-6, 'S'), '20\u202fµs/div');
  assert.equal(formatPerDiv(1, 'S'), '1\u202fs/div');
  assert.equal(formatPerDiv(100, 'V'), '100\u202fV/div');
  assert.equal(formatPerDiv(7.5, 'A'), '7.5\u202fA/div');
  assert.equal(formatPerDiv(0.5, 'V'), '500\u202fmV/div');
  assert.equal(formatPerDiv(100, 'rpm'), '100\u202frpm/div');
  assert.equal(formatPerDiv(2500, 'rpm'), '2.5\u202fkrpm/div');
  assert.equal(formatPerDiv(1e-3, 'V'), '1\u202fmV/div');
});

test('view: per-division labels round before choosing the prefix (no "1000 mV/div" just below a decade)', () => {
  assert.equal(formatPerDiv(0.99961, 'V'), '1 V/div');
  assert.equal(formatPerDiv(0.9995, 'V'), '1 V/div');
  assert.equal(formatPerDiv(0.00099996, 'V'), '1 mV/div');
  assert.equal(formatPerDiv(0.0009996, 'S'), '1 ms/div');
  assert.equal(formatPerDiv(999.6, 'V'), '1 kV/div');
  assert.equal(formatPerDiv(0.99949, 'V'), '999 mV/div');
  assert.equal(formatPerDiv(0.0009994, 'S'), '999 µs/div');
});

test('plot: watchPixelRatio reports a device pixel ratio change and watches the new ratio', () => {
  const queries = [];
  const win = {
    devicePixelRatio: 1,
    matchMedia(query) {
      const listeners = new Set();
      const q = {
        query,
        listeners,
        addEventListener: (type, fn) => { if (type === 'change') listeners.add(fn); },
        removeEventListener: (type, fn) => { if (type === 'change') listeners.delete(fn); },
        fire: () => { for (const fn of [...listeners]) fn(); },
      };
      queries.push(q);
      return q;
    },
  };
  let changes = 0;
  const stop = watchPixelRatio(win, () => { changes++; });
  assert.equal(queries.length, 1);
  assert.equal(queries[0].query, '(resolution: 1dppx)');
  win.devicePixelRatio = 2; // the window moved to a Retina screen
  queries[0].fire();
  assert.equal(changes, 1);
  assert.equal(queries.length, 2);
  assert.equal(queries[1].query, '(resolution: 2dppx)');
  assert.equal(queries[0].listeners.size, 0, 'the old query is no longer watched');
  win.devicePixelRatio = 1;
  queries[1].fire();
  assert.equal(changes, 2);
  stop();
  assert.equal(queries[2].listeners.size, 0, 'stopped');
  assert.equal(typeof watchPixelRatio({}, () => {}), 'function', 'no matchMedia: nothing to watch');
});

test('plot: the grid dots\' opacity mixes their colour with the panes\' white', () => {
  assert.deepEqual(gridDotColor(1), hexToRgba('#444444'), '100 %: as before');
  assert.deepEqual(gridDotColor(0), [1, 1, 1, 1], '0 %: white (drawGrid then leaves them out)');
  const half = gridDotColor(0.5);
  const dark = 0x44 / 255;
  for (const c of half.slice(0, 3)) assert.ok(Math.abs(c - (1 + dark) / 2) < 1e-12, String(c));
  assert.equal(half[3], 1, 'opaque: the renderer does not blend');
  assert.deepEqual(gridDotColor(2), gridDotColor(1), 'kept within 0..1');
  assert.deepEqual(gridDotColor(-1), gridDotColor(0));
  assert.deepEqual(gridDotColor(NaN), gridDotColor(1), 'not a number: the full look');
});

test('plot: dotted division lines keep their dots at least 6 CSS px apart, on tenths, fifths or halves', () => {
  assert.equal(dotsPerDivision(80), 10);
  assert.equal(dotsPerDivision(60), 10);
  assert.equal(dotsPerDivision(59), 5);
  assert.equal(dotsPerDivision(30), 5);
  assert.equal(dotsPerDivision(29), 2);
  assert.equal(dotsPerDivision(11), 1, 'a very small pane: one dot per division');
  assert.equal(dotsPerDivision(80, 5), 5, 'at most max');
  // 800 x 640 CSS px at dpr 2: 80 CSS px per division both ways -> 10 dots per division.
  const g = gridGeometry(10, 8, 10, 1600, 1280, 2, 3);
  // 8 vertical and 6 horizontal division lines (the centre axes are solid).
  assert.equal(g.dots.length / 2, 8 * (8 * 10 + 1) + 6 * (10 * 10 + 1));
  // A dot of 3 device px is centred on the line's pixel: its centre is the pixel's centre.
  const x = g.dots[0];
  const px = ((x + 1) / 2) * 1600;
  assert.ok(Math.abs(px - (Math.floor(0.1 * 1600) + 0.5)) < 1e-3, `dot centre ${px}`);
});
