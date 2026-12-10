import { test, assert } from './harness.js';
import { buildTrc } from './fixtures.js';
import { parseTrcHeader, timeAt } from '../js/trc.js';
import { buildPyramid, chooseLevel, columnEnvelope } from '../js/lod.js';
import {
  segmentTable, overlayWindow, overlayLayout, OverlayBuilder, overlayPyramid, segmentRanges, segmentIndexAt,
  rawTileCount, withinOneSegment, overlayBytes,
} from '../js/segments.js';
import { drawTrace, traceExtent, sampleIndexAt } from '../js/view.js';

/** Seeded generator: integers in [0, 2^24). */
function generator(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 8;
  };
}

function header(P, starts, dt = 1, t0 = starts[0]) {
  return {
    count: P * starts.length, segmentCount: starts.length, pointsPerSegment: P, dt, t0,
    segments: starts.map((triggerOffset) => ({ triggerTime: 0, triggerOffset })),
  };
}

/** Overlay built by placing every sample at its rounded index (the definition). */
function bruteOverlay(raw, table, dt, layout) {
  const block = layout.factor ** layout.base;
  const pairs = new Int16Array(2 * Math.ceil(layout.length / block));
  for (let q = 0; q < pairs.length; q += 2) { pairs[q] = 32767; pairs[q + 1] = -32768; }
  for (let s = 0; s < table.S; s++) {
    const shift = Math.round((table.starts[s] - table.tMin) / dt);
    for (let j = 0; j < table.P; j++) {
      const v = raw[s * table.P + j], q = 2 * Math.floor((shift + j) / block);
      pairs[q] = Math.min(pairs[q], v);
      pairs[q + 1] = Math.max(pairs[q + 1], v);
    }
  }
  return pairs;
}

function streamOverlay(raw, table, layout, next) {
  const b = new OverlayBuilder(table, layout);
  for (let i = 0; i < raw.length;) {
    const n = Math.min(raw.length - i, 1 + (next() % (2 * table.P + 3)));
    b.push(raw.subarray(i, i + n), i);
    i += n;
  }
  return b.finish();
}

test('segments: table of starts, warnings and window', () => {
  const one = segmentTable({ count: 5, segmentCount: 1, pointsPerSegment: 5, dt: 0.5, t0: -3, segments: [{ triggerOffset: 42 }] });
  assert.deepEqual([...one.starts], [-3]);
  assert.equal(one.sequence, false);
  assert.equal(one.P, 5);
  assert.deepEqual(overlayWindow(one, 0.5), { tStart: -3, tEnd: -0.5 });

  const t = segmentTable(header(10, [-1, -1.5, 2, -1.25], 0.25));
  assert.equal(t.S, 4);
  assert.equal(t.sequence, true);
  assert.equal(t.tMin, -1.5);
  assert.equal(t.tMax, 2);
  assert.deepEqual(t.warnings, []);
  assert.deepEqual(overlayWindow(t, 0.25), { tStart: -1.5, tEnd: 4.5 });

  const bad = segmentTable({ ...header(4, [1, 2, 3], 1, -7), segments: [{ triggerOffset: 1 }, { triggerOffset: NaN }] });
  assert.deepEqual([...bad.starts], [1, -7, -7]);
  assert.equal(bad.warnings.length, 1);
  assert.ok(/segment 2, 3\b/.test(bad.warnings[0]), bad.warnings[0]);
});

test('segments: layout rounds each start to the overlay grid and coarsens huge overlays', () => {
  const t = segmentTable(header(10, [0.4, 0, 3.6, 2.5], 1));
  const l = overlayLayout(t, 1);
  assert.deepEqual([...l.shifts], [0, 0, 4, 3]);   // round half up: 2.5 -> 3
  assert.equal(l.length, 14);
  assert.equal(l.base, 0);
  assert.equal(overlayLayout(t, 1, { maxPairs: 13 }).base, 1);   // ceil(14/8) = 2 pairs
  assert.equal(overlayLayout(t, 1, { maxPairs: 1 }).base, 2);
  // Far apart segments: length grows, base keeps the pairs bounded.
  const far = overlayLayout(segmentTable(header(100, [0, 1e6], 1)), 1, { maxPairs: 1 << 12 });
  assert.equal(far.length, 1e6 + 100);
  assert.ok(Math.ceil(far.length / 8 ** far.base) <= 1 << 12);
});

test('segments: streamed overlays match brute force (S 1–7, P 1–50, int8/int16, any chunks, base 0–2)', () => {
  const next = generator(8);
  for (let round = 0; round < 300; round++) {
    const S = 1 + (next() % 7), P = 1 + (next() % 50);
    const word = round % 2 === 0;
    const dt = 0.5;
    const starts = Array.from({ length: S }, () => ((next() % 200) - 100) * dt / 7);
    const raw = word ? new Int16Array(S * P) : new Int8Array(S * P);
    for (let i = 0; i < raw.length; i++) raw[i] = word ? (next() % 65536) - 32768 : (next() % 256) - 128;
    const table = segmentTable(header(P, starts, dt));
    const maxPairs = [Infinity, 1 + (next() % 20), 2][round % 3];
    const layout = overlayLayout(table, dt, { maxPairs });
    const got = streamOverlay(raw, table, layout, next);
    assert.deepEqual([...got.pairs], [...bruteOverlay(raw, table, dt, layout)], `round ${round}`);
    assert.equal(got.length, layout.length);
  }
});

test('segments: the builder rejects gaps, overlaps, extra and missing samples', () => {
  const table = segmentTable(header(3, [0, 1], 1));
  const b = new OverlayBuilder(table, overlayLayout(table, 1));
  b.push(new Int16Array(2), 0);
  assert.throws(() => b.push(new Int16Array(1), 1), /expected sample 2/);
  assert.throws(() => b.push(new Int16Array(1), 3), /expected sample 2/);
  assert.throws(() => b.push(new Int16Array(5), 2), /more than 6/);
  assert.throws(() => b.finish(), /got 2 of 6/);
  b.push(new Int16Array(0), 2);
  b.push(new Int16Array(4), 2);
  assert.equal(b.finish().length, 4);
});

test('segments: overlay pyramid has the PyramidBuilder shape and works with chooseLevel/columnEnvelope', () => {
  // Identical segments at the same start: the overlay equals one segment's own pyramid.
  const next = generator(3);
  for (const P of [1, 7, 8, 9, 64, 1000, 9000]) {
    const seg = new Int16Array(P).map(() => (next() % 2000) - 1000);
    const raw = new Int16Array(3 * P);
    for (let s = 0; s < 3; s++) raw.set(seg, s * P);
    const table = segmentTable(header(P, [2, 2, 2], 1e-3));
    for (const base of [0, 1, 2]) {
      const layout = { ...overlayLayout(table, 1e-3), base };
      const pyr = overlayPyramid(streamOverlay(raw, table, layout, next), { topPairs: 16 });
      const ref = buildPyramid(seg, { keepFrom: Math.max(1, base), topPairs: 16 });
      assert.equal(pyr.count, ref.count);
      assert.equal(pyr.factor, ref.factor);
      assert.equal(pyr.levelCount, Math.max(ref.levelCount, base), `P ${P} base ${base}`);
      for (let k = Math.max(1, base); k <= ref.levelCount; k++) {
        assert.deepEqual([...pyr.levels[k]], [...ref.levels[k]], `P ${P} base ${base} level ${k}`);
      }
      if (base === 0) {
        assert.equal(pyr.levels[0].length, 2 * P);
        assert.equal(pyr.levels[0][0], seg[0]);
      }
      const level = chooseLevel(pyr, P / 4) || base;
      const env = columnEnvelope(pyr, level, 0, P, 4);
      let mn = 32767, mx = -32768;
      for (const v of seg) { mn = Math.min(mn, v); mx = Math.max(mx, v); }
      assert.equal(Math.min(env[0], env[2], env[4], env[6]), mn);
      assert.equal(Math.max(env[1], env[3], env[5], env[7]), mx);
    }
  }
});

test('segments: overlayBytes bounds what the overlay pyramid keeps (reserved before reading)', () => {
  for (const [P, starts, maxPairs] of [[10, [0, 0], Infinity], [1000, [0, 3.5, 900], Infinity], [5000, [0, 1e4], 64], [3, [0, 1], 1]]) {
    const table = segmentTable(header(P, starts, 1));
    const layout = overlayLayout(table, 1, { maxPairs });
    const ov = new OverlayBuilder(table, layout);
    ov.push(new Int16Array(table.S * P), 0);
    const kept = overlayPyramid(ov.finish()).levels.reduce((sum, l) => sum + (l?.byteLength ?? 0), 0);
    const bound = overlayBytes(layout);
    assert.ok(bound >= kept && bound <= kept * 1.2 + 64, `P ${P}: reserved ${bound}, kept ${kept}`);
  }
});

test('segments: visible ranges, clamped fractional indices, truncation', () => {
  const t = segmentTable(header(10, [0, 5, 20], 1));
  const r = (a, b, max) => segmentRanges(t, 1, { tStart: a, tEnd: b }, max);
  assert.deepEqual(r(2, 4), { ranges: [{ s: 0, iA: 2, iB: 4, xA: 0, xB: 1 }], truncated: false });
  assert.deepEqual(r(6, 8).ranges.map((x) => [x.s, x.iA, x.iB]), [[0, 6, 8], [1, 11, 13]]);
  assert.deepEqual(r(-10, 40).ranges.map((x) => [x.s, x.iA, x.iB, x.xA, x.xB]),
    [[0, 0, 10, 0.2, 0.4], [1, 10, 20, 0.3, 0.5], [2, 20, 30, 0.6, 0.8]]);
  assert.deepEqual(r(-10, 0).ranges, []);
  assert.deepEqual(r(30, 40).ranges, []);
  assert.deepEqual(r(15, 20).ranges, []);          // between segments (ends are exclusive)
  assert.deepEqual(r(3, 3).ranges, []);
  assert.deepEqual(r(-10, 40, 2), { ranges: r(-10, 40).ranges.slice(0, 2), truncated: true });
  assert.equal(r(2, 4, 1).truncated, false);
});

test('segments: read-out index is the first segment with a point at that time', () => {
  const t = segmentTable(header(10, [0, 5, 20], 1));
  assert.equal(segmentIndexAt(t, 1, 3), 3);
  assert.equal(segmentIndexAt(t, 1, 7.2), 7);          // segments 0 and 1 overlap: segment 0
  assert.equal(segmentIndexAt(t, 1, 12), 17);          // only segment 1
  assert.equal(segmentIndexAt(t, 1, 22.6), 23);
  assert.equal(segmentIndexAt(t, 1, 16), -1);
  assert.equal(segmentIndexAt(t, 1, -0.6), -1);
  assert.ok(segmentIndexAt(t, 1, -0.4) === 0);
});

test('segments: a buildTrc sequence trace lands within half a sample of timeAt()', () => {
  const S = 4, P = 25, dt = 1e-9;
  const offsets = [-10.3e-9, -2.2e-9, -10.6e-9, 7.9e-9];
  const raw = new Int16Array(S * P).map((_, i) => ((i * 37) % 200) - 100);
  const bytes = buildTrc({ raw, segments: S, dt, t0: -10e-9, trigTimes: offsets.map((o, s) => [s * 1e-3, o]) });
  const h = parseTrcHeader(bytes, bytes.length);
  const table = segmentTable(h);
  assert.deepEqual([...table.starts], offsets);
  const layout = overlayLayout(table, h.dt);
  const ov = new OverlayBuilder(table, layout);
  ov.push(raw.subarray(0, 37), 0);
  ov.push(raw.subarray(37), 37);
  const { pairs } = ov.finish();
  for (let i = 0; i < S * P; i++) {
    const s = Math.floor(i / P), p = layout.shifts[s] + (i - s * P);
    assert.ok(Math.abs(table.tMin + p * h.dt - timeAt(h, i)) <= h.dt / 2 + 1e-21, `sample ${i}`);
    assert.ok(pairs[2 * p] <= raw[i] && raw[i] <= pairs[2 * p + 1]);
    assert.equal(segmentIndexAt(table, h.dt, timeAt(h, i)) >= 0, true);
  }
  const w = overlayWindow(table, h.dt);
  assert.ok(Math.abs(w.tStart - -10.6e-9) < 1e-21 && Math.abs(w.tEnd - (7.9e-9 + 25e-9)) < 1e-21);
});

// ---- view.js: the drawing branch for sequence traces, with a recording renderer ----------------

function fakeRenderer(columns = 100) {
  const calls = [];
  return {
    calls,
    paneColumns: () => columns,
    drawRaw: (rect, xs, raw, n) => calls.push({ kind: 'raw', xs: [...xs.subarray(0, n)], raw: [...raw.subarray(0, n)] }),
    drawEnvelope: (rect, env, cols, scale, color, xA = 0, xB = 1) =>
      calls.push({ kind: 'env', env: [...env.subarray(0, 2 * cols)], cols, xA, xB }),
  };
}

function sequenceData(raw, P, starts, dt, { resident = true, keepFrom = 1, rawTiles = null, onRaw = null } = {}) {
  const h = header(P, starts, dt);
  const segments = segmentTable(h);
  const ov = new OverlayBuilder(segments, overlayLayout(segments, dt));
  ov.push(raw, 0);
  return {
    count: raw.length, dt, t0: starts[0], gain: 1, offset: 0,
    pyramid: buildPyramid(raw, { keepFrom }), segments, overlay: overlayPyramid(ov.finish()), rawTiles,
    rawRange: (a, b) => { onRaw?.(a, b); return resident ? raw.subarray(a, b) : null; },
  };
}

const RECT = { x: 0, y: 0, w: 100, h: 100 };
const V = { center: 0, perDiv: 1 };

test('view: a sequence trace is drawn per segment at its own start when zoomed in', () => {
  // Segment 0 is a ramp 0..9 starting at t = 100, segment 1 the ramp 100..109 starting at t = 103.
  const raw = new Int16Array(20).map((_, i) => (i < 10 ? i : 90 + i));
  const d = sequenceData(raw, 10, [100, 103], 1);
  assert.deepEqual(traceExtent(d), { tStart: 100, tEnd: 113 });
  const r = fakeRenderer(100);
  drawTrace(r, RECT, d, { tStart: 100, tEnd: 113 }, V, [1, 1, 1, 1]);
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.calls.map((c) => c.kind), ['raw', 'raw']);
  assert.deepEqual(r.calls[0].raw, [...raw.subarray(0, 10)]);   // never joined to segment 1
  assert.deepEqual(r.calls[1].raw, [...raw.subarray(10, 20)]);
  for (let j = 0; j < 10; j++) {
    assert.ok(Math.abs(r.calls[0].xs[j] - j / 13) < 1e-6);
    assert.ok(Math.abs(r.calls[1].xs[j] - (3 + j) / 13) < 1e-6);
  }
  // Read-out: the first segment that has a point at that time.
  assert.equal(sampleIndexAt(d, 104), 4);
  assert.equal(sampleIndexAt(d, 111), 18);
  assert.equal(sampleIndexAt(d, 99), -1);
});

test('view: zoomed out, each segment is its own envelope and never shows a neighbour', () => {
  // 3 segments of 4000 points: flat levels 10, 20, 30 starting at t = 0, 1000, 500.
  const S = 3, P = 4000;
  const raw = new Int16Array(S * P).map((_, i) => 10 * (1 + Math.floor(i / P)));
  for (const resident of [true, false]) {
    const d = sequenceData(raw, P, [0, 1000, 500], 1, { resident });
    const r = fakeRenderer(100);
    drawTrace(r, RECT, d, traceExtent(d), V, [1, 1, 1, 1]);   // 5000 samples over 100 columns
    assert.deepEqual(r.calls.map((c) => c.kind), ['env', 'env', 'env']);
    const want = [[10, 0, 0.8], [20, 0.2, 1], [30, 0.1, 0.9]];
    r.calls.forEach((c, s) => {
      const [level, xA, xB] = want[s];
      for (let k = 0; k < c.cols; k++) assert.deepEqual([c.env[2 * k], c.env[2 * k + 1]], [level, level], `segment ${s}`);
      assert.ok(Math.abs(c.xA - xA) < 0.005 && Math.abs(c.xB - xB) < 0.005, `segment ${s}: ${c.xA} ${c.xB}`);
    });
  }
});

test('view: with many segments visible the overlay band is drawn', () => {
  const S = 80, P = 10;
  const raw = new Int16Array(S * P).map((_, i) => (i % P) * 10 + Math.floor(i / P));
  const starts = Array.from({ length: S }, (_, s) => 50 + (s % 2) * 2);  // two groups, 2 samples apart
  const d = sequenceData(raw, P, starts, 1);
  let r = fakeRenderer(100);
  drawTrace(r, RECT, d, { tStart: 50, tEnd: 62 }, V, [1, 1, 1, 1]);
  assert.deepEqual(r.calls.map((c) => c.kind), ['env']);
  const { env, cols, xA, xB } = r.calls[0];
  assert.equal(xA, 0);
  assert.equal(xB, 1);
  // Every sample of every segment is inside the band of the column at its time.
  for (let i = 0; i < S * P; i++) {
    const s = Math.floor(i / P), t = starts[s] + (i % P);
    const c = Math.min(cols - 1, Math.floor(((t - 50) / 12) * cols));
    assert.ok(env[2 * c] <= raw[i] && raw[i] <= env[2 * c + 1], `sample ${i}`);
  }
  // Nothing drawn where no segment has points.
  r = fakeRenderer(100);
  drawTrace(r, RECT, d, { tStart: 0, tEnd: 40 }, V, [1, 1, 1, 1]);
  assert.equal(r.calls.length, 0);
});

test('view: a single sweep keeps its own path (raw at t0 + i*dt, else its pyramid)', () => {
  const raw = new Int16Array(1000).map((_, i) => i % 50);
  const d = {
    count: raw.length, dt: 2, t0: -10, gain: 1, offset: 0, pyramid: buildPyramid(raw),
    segments: null, overlay: null, rawRange: (a, b) => raw.subarray(a, b),
  };
  assert.deepEqual(traceExtent(d), { tStart: -10, tEnd: 1990 });
  assert.ok(sampleIndexAt(d, -10.9) === 0);
  assert.equal(sampleIndexAt(d, 1990), -1);
  let r = fakeRenderer(100);
  drawTrace(r, RECT, d, { tStart: -10, tEnd: 90 }, V, [1, 1, 1, 1]);
  assert.equal(r.calls[0].kind, 'raw');
  assert.ok(Math.abs(r.calls[0].xs[1] - 0.02) < 1e-6);
  r = fakeRenderer(10);
  drawTrace(r, RECT, d, traceExtent(d), V, [1, 1, 1, 1]);
  assert.equal(r.calls[0].kind, 'env');
  assert.equal(r.calls[0].cols, 10);
});

test('segments: raw tiles read for visible segments, shared tiles counted once', () => {
  const T = 100;
  // One sample beyond each edge: [9, 21) touches tile 0 only; [99, 101) crosses into tile 1.
  assert.equal(rawTileCount([{ s: 0, iA: 10, iB: 20 }], 1000, T), 1);
  assert.equal(rawTileCount([{ s: 0, iA: 100, iB: 100.5 }], 1000, T), 2);
  // Clamped to the segment: segment 1 = [50, 100) reads [50, 100), not sample 49 or 100.
  assert.equal(rawTileCount([{ s: 1, iA: 50, iB: 100 }], 50, T), 1);
  // Segments of 50 in tiles of 100 share tiles: segments 0–3 read tiles 0 and 1.
  const ranges = [0, 1, 2, 3].map((s) => ({ s, iA: s * 50, iB: s * 50 + 50 }));
  assert.equal(rawTileCount(ranges, 50, T), 2);
  // Segments of 1000, every one crossing a tile edge: two tiles each.
  const crossing = [0, 1, 2].map((s) => ({ s, iA: s * 1000 + 95, iB: s * 1000 + 105 }));
  assert.equal(rawTileCount(crossing, 1000, T), 6);
  assert.equal(rawTileCount([], 1000, T), 0);
});

test('segments: a pyramid block lies in one segment or not', () => {
  const table = segmentTable(header(10, [0, 20, 40]));
  assert.equal(withinOneSegment(table, 0, 8), true);
  assert.equal(withinOneSegment(table, 8, 16), false);   // samples 8, 9 of segment 0 and 0–5 of segment 1
  assert.equal(withinOneSegment(table, 24, 30), true);
  assert.equal(withinOneSegment(table, 24, 24), false);
  assert.equal(withinOneSegment(null, 8, 16), true);      // a single sweep
  assert.equal(withinOneSegment(segmentTable({ count: 100, t0: 0, segmentCount: 1 }), 8, 16), true);
});

test('view: not resident, segments needing more tiles than the limit are drawn from the pyramid', () => {
  // 8 segments of 1000 points with distinct starts; zoomed so each shows 20 samples (raw zoom).
  const S = 8, P = 1000;
  const raw = new Int16Array(S * P).map((_, i) => Math.floor(i / P) * 10 + (i % 3));
  const starts = Array.from({ length: S }, (_, s) => s * 5);
  const view = { tStart: 490, tEnd: 510 };
  for (const [limit, want] of [[16, 'raw'], [7, 'env']]) {
    const reads = [];
    const d = sequenceData(raw, P, starts, 1, { resident: false, rawTiles: { size: 100, limit }, onRaw: (a, b) => reads.push([a, b]) });
    const r = fakeRenderer(100);
    drawTrace(r, RECT, d, view, V, [1, 1, 1, 1]);
    // 8 segments each touching one or two tiles of 100: over 7 tiles, under 16.
    if (want === 'raw') assert.equal(reads.length, S, 'each segment asks for its raw samples');
    else {
      assert.equal(reads.length, 0, 'no tile fetch over the limit');
      assert.deepEqual(r.calls.map((c) => c.kind), Array(S).fill('env'));
      r.calls.forEach((c, s) => {
        for (let k = 0; k < c.cols; k++) if (c.env[2 * k] <= c.env[2 * k + 1]) {
          assert.ok(c.env[2 * k] >= s * 10 && c.env[2 * k + 1] <= s * 10 + 2, `segment ${s} only`);
        }
      });
    }
  }
});

test('view: drawings of one frame never read more raw tiles than the cache holds', () => {
  // A source and its zoom traces share one TraceData and tile cache (R15 + sequences): 4 segments
  // of 3000 points, all starting at t = 0, tiles of 1000; a window of 20 samples reads one tile of
  // every segment (4 tiles). The cache holds 8 tiles; one drawing may read up to 16.
  const S = 4, P = 3000, T = 1000;
  const raw = new Int16Array(S * P).map((_, i) => Math.floor(i / P) * 10 + (i % 3));
  const cache = new Map();
  const reads = [];
  const d = sequenceData(raw, P, Array(S).fill(0), 1, {
    rawTiles: { size: T, bytes: 2 * T, limit: 16, cache, cacheBytes: 8 * 2 * T }, onRaw: (a, b) => reads.push([a, b]),
  });
  const at = (k) => ({ tStart: k * T + 400, tEnd: k * T + 420 });   // tile k of every segment
  const frame = (windows) => {
    reads.length = 0;
    const frameTiles = new Map();
    const kinds = windows.map((w) => {
      const r = fakeRenderer(100);
      drawTrace(r, RECT, d, w, V, [1, 1, 1, 1], null, frameTiles);
      return [...new Set(r.calls.map((c) => c.kind))].join();
    });
    const tiles = new Set();
    for (const [a, b] of reads) for (let t = Math.floor(a / T); t <= Math.floor((b - 1) / T); t++) tiles.add(t);
    return { kinds, tiles: tiles.size };
  };
  // Zoomed out (pyramid) first: it reads no raw and takes nothing; then three raw windows, of
  // which two fit (8 tiles) and the third is drawn from the pyramid, the same every frame.
  for (let f = 0; f < 3; f++) {
    assert.deepEqual(frame([traceExtent(d), at(0), at(1), at(2)]), { kinds: ['env', 'raw', 'raw', 'env'], tiles: 8 });
  }
  // Without a frame allowance (one drawing alone) each drawing only has its own limit.
  reads.length = 0;
  for (const k of [0, 1, 2]) drawTrace(fakeRenderer(100), RECT, d, at(k), V, [1, 1, 1, 1]);
  assert.equal(reads.length, 3 * S);
  // A single sweep counts the tiles of its one read.
  const sweep = new Int16Array(10 * T).map((_, i) => i % 7);
  const one = {
    count: sweep.length, dt: 1, t0: 0, gain: 1, offset: 0, pyramid: buildPyramid(sweep), segments: null, overlay: null,
    rawTiles: { size: T, bytes: 2 * T, limit: 4, cache, cacheBytes: 3 * 2 * T }, rawRange: (a, b) => sweep.subarray(a, b),
  };
  const frameTiles = new Map();
  const kinds = [0, 1, 2, 3, 4].map((k) => {
    const r = fakeRenderer(100);
    drawTrace(r, RECT, one, at(k), V, [1, 1, 1, 1], null, frameTiles);
    return r.calls[0].kind;
  });
  assert.deepEqual(kinds, ['raw', 'raw', 'raw', 'env', 'env']);
});

test('view: raw missing, a segment shorter than a pyramid block is still drawn', () => {
  // 5 segments of 10 points (blocks of 8 at the finest kept level), raw never arrives.
  const S = 5, P = 10;
  const raw = new Int16Array(S * P).map((_, i) => Math.floor(i / P) * 10);
  const d = sequenceData(raw, P, [0, 20, 40, 60, 80], 1, { resident: false });
  const r = fakeRenderer(100);
  drawTrace(r, RECT, d, { tStart: 0, tEnd: 100 }, V, [1, 1, 1, 1]);
  assert.equal(r.calls.length, S);
  assert.ok(r.calls.every((c) => c.kind === 'env'));
  r.calls.forEach((c, s) => assert.ok(c.xA >= s * 0.2 - 1e-9 && c.xB <= s * 0.2 + 0.1 + 1e-9, `segment ${s} at its own time`));
});
