import { test, assert } from './harness.js';
import { buildTrc } from './fixtures.js';
import { parseTrc, parseTrcHeader, timeAt } from '../js/trc.js';
import { buildPyramid } from '../js/lod.js';
import { timeSpan, overlapWindow, alignedSeries, xyPairs } from '../js/align.js';
import { drawXY, axisLegendLines, xyCaption, I18N } from '../js/xyview.js';

/**
 * Synthetic TraceData: raw code of record index i is code(i), generated on demand (like a
 * TraceStore view). rawRange calls are logged; resident = false makes it return null.
 */
function trace({ count, dt, t0, gain = 1, offset = 0, code = (i) => i, resident = true, pyramid = false, keepFrom = 1, ...extra }) {
  const calls = [];
  let pyr = null;
  if (pyramid) {
    const all = new Int16Array(count);
    for (let i = 0; i < count; i++) all[i] = code(i);
    pyr = buildPyramid(all, { keepFrom });
  }
  return {
    count, dt, t0, gain, offset, pyramid: pyr, calls, ...extra,
    rawRange(start, end) {
      calls.push([start, end]);
      if (!resident) return null;
      const out = new Int16Array(end - start);
      for (let k = 0; k < out.length; k++) out[k] = code(start + k);
      return out;
    },
  };
}

// The two time bases of the plan's sample 2: 80 ns from -0.1 s and 17.36 µs from -0.05 s.
const fast = (o = {}) => trace({ count: 1_250_001, dt: 8e-8, t0: -0.1, gain: 0.002, offset: 1, code: (i) => (i % 2000) - 1000, ...o });
const slow = (o = {}) => trace({ count: 5762, dt: 17.36e-6, t0: -0.05, gain: 0.01, offset: -3, code: (j) => j - 2881, ...o });
const slowValue = (t) => 0.01 * ((t + 0.05) / 17.36e-6 - 2881) + 3; // the slow ramp as a function of time
const ALL = { tStart: -Infinity, tEnd: Infinity };          // no time limit beyond the common range

test('align: timeSpan is the first and last sample instant, each trace with its own dt and t0', () => {
  assert.deepEqual(timeSpan(trace({ count: 5, dt: 0.5, t0: -1 })), { tStart: -1, tEnd: 1 });
  assert.equal(timeSpan(trace({ count: 0, dt: 1, t0: 0 })), null);
  const s = timeSpan(slow());
  assert.equal(s.tStart, -0.05);
  assert.equal(s.tEnd, -0.05 + 5761 * 17.36e-6);
});

test('align: overlapWindow intersects 80 ns from -0.1 s with 17.36 µs from -0.05 s, and the view', () => {
  const a = fast(), b = slow();
  const w = overlapWindow([a, b]);
  assert.equal(w.tStart, -0.05);
  assert.equal(w.tEnd, -0.1 + 1_250_000 * 8e-8);
  assert.close(w.tEnd, 0, 1e-15);
  assert.deepEqual(overlapWindow([b, a]), w, 'order does not matter');
  assert.deepEqual(overlapWindow([a, b], { tStart: -0.01, tEnd: 0.2 }), { tStart: -0.01, tEnd: w.tEnd });
  assert.deepEqual(overlapWindow([a], { tStart: -0.2, tEnd: -0.09 }), { tStart: -0.1, tEnd: -0.09 });
  assert.equal(overlapWindow([a, b], { tStart: 0.5, tEnd: 0.6 }), null, 'view outside the overlap');
});

test('align: no common instant gives null windows and empty series', () => {
  const a = trace({ count: 11, dt: 1e-4, t0: 0 });          // 0 .. 1 ms
  const b = trace({ count: 11, dt: 1e-4, t0: 2e-3 });       // 2 .. 3 ms
  assert.equal(overlapWindow([a, b]), null);
  assert.equal(overlapWindow([]), null);
  assert.equal(overlapWindow([a, trace({ count: 0, dt: 1, t0: 0 })]), null);
  const s = alignedSeries(a, [b], ALL, 100);
  assert.equal(s.t.length, 0);
  assert.deepEqual(s.values.map((v) => v.length), [0, 0]);
  assert.equal(s.approximate, false);
  const p = xyPairs(a, b, ALL, 100);
  assert.deepEqual([p.xs.length, p.ys.length, p.t.length], [0, 0, 0]);
  // overlapWindow's null chains into an empty result, never into "everything".
  const left = trace({ count: 11, dt: 1e-4, t0: 0 });       // 0 .. 1 ms
  const near = trace({ count: 11, dt: 1e-4, t0: 5e-4 });    // 0.5 .. 1.5 ms
  assert.equal(xyPairs(left, near, overlapWindow([left, near], { tStart: 2, tEnd: 3 }), 100).xs.length, 0);
  assert.equal(near.calls.length, 0);
  assert.equal(xyPairs(left, near, overlapWindow([left, near]), 100).xs.length, 6);
  // A window strictly between two master samples holds no master instant.
  const c = trace({ count: 10, dt: 0.5, t0: 0 });
  assert.equal(alignedSeries(c, [], { tStart: 1.1, tEnd: 1.4 }, 10).t.length, 0);
  assert.equal(a.calls.length + b.calls.length + c.calls.length, 0, 'nothing is read for an empty result');
});

test('align: master keeps its own samples, a linear ramp is interpolated exactly (80 ns vs 17.36 µs)', () => {
  const a = fast(), b = slow();
  const s = alignedSeries(a, [b], ALL, 5000);
  let i0 = 624_990;                                         // first 80 ns sample at or after -0.05 s
  while (-0.1 + i0 * 8e-8 < -0.05) i0++;
  const total = 1_250_001 - i0;                             // up to the last 80 ns sample (t = 0)
  assert.equal(s.stride, Math.ceil(total / 5000));
  assert.equal(s.t.length, Math.floor((total - 1) / s.stride) + 1);
  assert.equal(s.approximate, false);
  for (let k = 0; k < s.t.length; k++) {
    const i = i0 + k * s.stride;
    assert.equal(s.t[k], -0.1 + i * 8e-8, `instant ${k} is the master's own sample time`);
    assert.equal(s.values[0][k], 0.002 * ((i % 2000) - 1000) - 1, `master value ${k} is exact`);
    assert.close(s.values[1][k], slowValue(s.t[k]), 1e-12, `interpolated value ${k}`);
  }
});

test('align: the slower trace as master interpolates the faster one between its samples', () => {
  const ramp = trace({ count: 1_250_001, dt: 8e-8, t0: -0.1, gain: 1e-3, offset: 0, code: (i) => (i >> 6) - 9766 });
  const b = slow();
  const s = alignedSeries(b, [ramp], { tStart: -0.02, tEnd: -0.01 }, 1000);
  assert.equal(s.stride, 1);
  assert.equal(s.t[0], -0.05 + 1729 * 17.36e-6);           // first 17.36 µs sample after -0.02 s
  for (let k = 0; k < s.t.length; k++) {
    const u = (s.t[k] + 0.1) / 8e-8;                        // fractional index on the 80 ns axis
    const j = Math.floor(u);
    const f = u - j;
    const expected = 1e-3 * ((1 - f) * ((j >> 6) - 9766) + f * (((j + 1) >> 6) - 9766));
    assert.close(s.values[1][k], expected, 1e-9, `value ${k}`);
  }
});

test('align: identical time axes pair sample for sample with no interpolation error', () => {
  const codeB = (i) => ((i * 7919) % 30000) - 15000;
  const a = trace({ count: 2000, dt: 1e-6, t0: -1e-3, code: (i) => i - 1000 });
  const b = trace({ count: 2000, dt: 1e-6, t0: -1e-3, gain: 0.37, offset: 0.11, code: codeB });
  const s = alignedSeries(a, [b], ALL, 4000);
  assert.equal(s.t.length, 2000);
  for (let i = 0; i < 2000; i++) assert.equal(s.values[1][i], 0.37 * codeB(i) - 0.11, `sample ${i}`);
});

test('align: decimation keeps at most maxPoints instants with a uniform stride', () => {
  const a = trace({ count: 1001, dt: 0.25, t0: -2, code: (i) => i * 3 - 1500 });
  for (const maxPoints of [1, 2, 3, 7, 10, 500, 1000, 1001, 5000]) {
    const s = alignedSeries(a, [], ALL, maxPoints);
    const stride = maxPoints >= 1001 ? 1 : Math.ceil(1001 / maxPoints);
    assert.equal(s.stride, stride, `stride for ${maxPoints}`);
    assert.equal(s.t.length, Math.floor(1000 / stride) + 1, `count for ${maxPoints}`);
    assert.ok(s.t.length <= maxPoints, `count <= ${maxPoints}`);
    for (let k = 0; k < s.t.length; k++) {
      assert.equal(s.t[k], -2 + k * stride * 0.25);
      assert.equal(s.values[0][k], (k * stride) * 3 - 1500);
    }
  }
  for (const bad of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => alignedSeries(a, [], ALL, bad), /maxPoints/);
});

/** Neighbouring double of x toward +Infinity (dir > 0) or -Infinity (x != 0). */
function nextDouble(x, dir) {
  const f = new Float64Array([x]);
  const u = new Uint32Array(f.buffer);
  const lo = new Uint8Array(new Uint16Array([1]).buffer)[0] ? 0 : 1; // low word index
  const step = (x > 0) === (dir > 0) ? 1 : -1;                         // magnitude up or down
  if (step > 0) { if (u[lo] === 0xffffffff) { u[lo] = 0; u[1 - lo]++; } else u[lo]++; }
  else if (u[lo] === 0) { u[lo] = 0xffffffff; u[1 - lo]--; } else u[lo]--;
  return f[0];
}

test('align: every sample instant is found exactly although (t - t0) / dt rounds across integers', () => {
  // On this axis (t - t0) / dt lands above or below i for about one sample in five.
  const a = trace({ count: 5762, dt: 17.36e-6, t0: -0.05 });
  const at = (i) => -0.05 + i * 17.36e-6;
  for (let i = 0; i < a.count; i++) {
    const one = alignedSeries(a, [], { tStart: at(i), tEnd: at(i) }, 1);
    assert.equal(one.t.length, 1, `window [t${i}, t${i}]`);
    assert.equal(one.values[0][0], i);
    if (i + 1 < a.count) {
      const gap = alignedSeries(a, [], { tStart: nextDouble(at(i), 1), tEnd: nextDouble(at(i + 1), -1) }, 1);
      assert.equal(gap.t.length, 0, `open gap after sample ${i}`);
    }
  }
});

test('align: the window is closed and clipped to every trace, so nothing is extrapolated', () => {
  const a = trace({ count: 10, dt: 0.5, t0: 0 });           // 0 .. 4.5
  let s = alignedSeries(a, [], { tStart: 1.2, tEnd: 3.5 }, 100);
  assert.deepEqual(Array.from(s.t), [1.5, 2, 2.5, 3, 3.5]);
  const b = trace({ count: 3, dt: 1, t0: 2 });              // 2 .. 4
  s = alignedSeries(a, [b], { tStart: -10, tEnd: 10 }, 100);
  assert.deepEqual(Array.from(s.t), [2, 2.5, 3, 3.5, 4]);
  assert.deepEqual(Array.from(s.values[1]), [0, 0.5, 1, 1.5, 2]);
});

test('align: sequence traces use segment 0 unless opts.segment chooses another', () => {
  const segments = [{ triggerTime: 0, triggerOffset: -50e-6 }, { triggerTime: 1, triggerOffset: -40e-6 }, { triggerTime: 2, triggerOffset: -30e-6 }];
  // parseTrc shape (segments on the trace) and TraceStore shape (on the parseTrcHeader result).
  const top = trace({ count: 300, dt: 1e-6, t0: -5, segmentCount: 3, segments });
  const viaHeader = trace({ count: 300, dt: 1e-6, t0: -5, header: { segmentCount: 3, segments } });
  for (const seq of [top, viaHeader]) {
    assert.deepEqual(timeSpan(seq), { tStart: -50e-6, tEnd: -50e-6 + 99 * 1e-6 });
    assert.deepEqual(timeSpan(seq, 2), { tStart: -30e-6, tEnd: -30e-6 + 99 * 1e-6 });
    const single = trace({ count: 100, dt: 1e-6, t0: 0 });
    assert.deepEqual(overlapWindow([seq, single]), { tStart: 0, tEnd: -50e-6 + 99 * 1e-6 });
    assert.deepEqual(overlapWindow([seq, single], null, { segment: [1, 0] }), { tStart: 0, tEnd: -40e-6 + 99 * 1e-6 });
    seq.calls.length = 0;
    const s = alignedSeries(seq, [], ALL, 1000, { segment: 2 });
    assert.equal(s.t.length, 100);
    assert.equal(s.t[0], -30e-6);
    assert.equal(s.values[0][0], 200, 'segment 2 starts at record index 200');
    assert.equal(s.values[0][99], 299);
    assert.deepEqual(seq.calls, [[200, 300]]);
    assert.throws(() => timeSpan(seq, 3), /segment 3/);
    assert.throws(() => alignedSeries(seq, [], ALL, 10, { segment: -1 }), /segment -1/);
  }
  // Without the trigger-time block every segment starts at t0 (as trc.js timeAt).
  assert.deepEqual(timeSpan(trace({ count: 30, dt: 1, t0: 7, segmentCount: 3, segments: [] }), 1), { tStart: 7, tEnd: 16 });
  assert.throws(() => timeSpan(trace({ count: 10, dt: 1, t0: 0, segmentCount: 3 })), /segment count/);
  assert.throws(() => timeSpan(trace({ count: 10, dt: 0, t0: 0 })), /dt/);
  assert.throws(() => timeSpan(trace({ count: 10, dt: 1, t0: NaN })), /t0/);
});

test('align: sample instants of parsed .trc files are trc.js timeAt, per segment', () => {
  const ramp = (n) => Array.from({ length: n }, (_, i) => 3 * i - 50);
  const files = {
    single: buildTrc({ raw: ramp(40), dt: 1e-6, t0: -2e-5 }),
    'one segment with a trigger time': buildTrc({ raw: ramp(40), dt: 1e-6, t0: -2e-5, segments: 1, trigTimes: [[0, -1.5e-5]] }),
    sequence: buildTrc({ raw: ramp(60), dt: 1e-6, t0: -2e-5, segments: 3, trigTimes: [[0, -1e-5], [1, -9e-6], [2, -8e-6]] }),
    'SUBARRAY_COUNT not dividing': buildTrc({ raw: ramp(5), dt: 1e-6, t0: 0, segments: 2, trigTimes: [[0, 3e-6], [1, 4e-6]] }),
  };
  for (const [name, bytes] of Object.entries(files)) {
    const tr = parseTrc(bytes);
    const h = parseTrcHeader(bytes, bytes.length);
    const rawRange = (a, b) => tr.raw.subarray(a, b);
    const shapes = {
      parseTrc: { ...tr, pyramid: null, rawRange },
      TraceStore: { header: h, count: h.count, dt: h.dt, t0: h.t0, gain: h.gain, offset: h.offset, pyramid: null, rawRange },
    };
    const n = tr.pointsPerSegment;
    for (const [shape, d] of Object.entries(shapes)) {
      for (let seg = 0; seg < tr.segmentCount; seg++) {
        const msg = `${name}, ${shape} shape, segment ${seg}`;
        assert.deepEqual(timeSpan(d, seg), { tStart: timeAt(tr, seg * n), tEnd: timeAt(tr, seg * n + n - 1) }, msg);
        const s = alignedSeries(d, [], ALL, n, { segment: seg });
        assert.equal(s.t.length, n, msg);
        for (let i = 0; i < n; i++) {
          assert.equal(s.t[i], timeAt(tr, seg * n + i), `${msg}, instant ${i}`);
          assert.equal(s.values[0][i], tr.gain * tr.raw[seg * n + i] - tr.offset, `${msg}, value ${i}`);
        }
      }
    }
  }
});

test('align: missing raw samples fall back to the finest pyramid level and report approximate', () => {
  // Block midpoints of a linear ramp sit exactly on the ramp, so between the first and last block
  // centres the fallback is exact; outside them it holds the edge block's midpoint.
  for (const keepFrom of [1, 2]) {
    const count = 10_000, block = 8 ** keepFrom;
    const ramp = trace({ count, dt: 1e-6, t0: 0, gain: 0.5, offset: 2, code: (i) => i - 5000, resident: false, pyramid: true, keepFrom });
    const lastCentre = (Math.floor((count - 1) / block) * block + count - 1) / 2;
    const check = (got, u, msg) => {
      const exact = 0.5 * (u - 5000) - 2;
      if (u >= (block - 1) / 2 && u <= lastCentre) assert.close(got, exact, 1e-9, msg);
      else assert.ok(Math.abs(got - exact) <= 0.5 * block / 2, `${msg}: ${got} vs ${exact}`);
    };
    const s = alignedSeries(ramp, [], ALL, 97);
    assert.equal(s.approximate, true);
    for (let k = 0; k < s.t.length; k++) check(s.values[0][k], k * s.stride, `master ${k}`);
    const master = trace({ count: 7000, dt: 1.3e-6, t0: 3e-7 });
    const p = xyPairs(master, ramp, ALL, 500);
    assert.equal(p.approximate, true);
    for (let k = 0; k < p.t.length; k++) check(p.ys[k], p.t[k] / 1e-6, `interpolated ${k}`);
  }
  // A non-linear signal stays within its block's min/max envelope.
  const sine = (i) => Math.round(8000 * Math.sin(i / 300));
  const wave = trace({ count: 20_000, dt: 1, t0: 0, code: sine, resident: false, pyramid: true });
  const s = alignedSeries(wave, [], ALL, 333);
  for (let k = 0; k < s.t.length; k++) assert.ok(Math.abs(s.values[0][k] - sine(k * s.stride)) <= 8000 * 16 / 300, `sample ${k}`);
  // Neither raw samples nor a pyramid: NaN, still flagged.
  const bare = trace({ count: 100, dt: 1, t0: 0, resident: false });
  const e = alignedSeries(bare, [], ALL, 10);
  assert.ok(e.approximate && e.values[0].every(Number.isNaN));
});

test('align: each trace is read with one rawRange call bounded by the window', () => {
  const a = trace({ count: 1_000_000, dt: 1, t0: 0 });
  const b = trace({ count: 400_000, dt: 2.5, t0: 0.3 });
  const s = alignedSeries(a, [b], { tStart: 1000, tEnd: 300_000 }, 1000);
  assert.equal(a.calls.length, 1);
  assert.equal(b.calls.length, 1);
  const last = 1000 + (s.t.length - 1) * s.stride;
  assert.deepEqual(a.calls[0], [1000, last + 2], 'master: its first to last kept sample (+1 neighbour)');
  const [bs, be] = b.calls[0];
  assert.ok(bs === Math.floor((1000 - 0.3) / 2.5) && be === Math.floor((last - 0.3) / 2.5) + 2, `other: bracketing samples, got ${bs}..${be}`);
});

test('align: xyPairs pairs the X instants with Y interpolated at them', () => {
  const x = trace({ count: 100_001, dt: 2e-8, t0: -1e-3, gain: 1e-4, code: (i) => (i % 5000) - 2500 });
  const y = trace({ count: 3000, dt: 1.736e-6, t0: -0.5e-3, gain: 0.02, offset: 1, code: (j) => 3 * j - 4000 });
  const p = xyPairs(x, y, ALL, 2048);
  const ref = alignedSeries(x, [y], ALL, 2048);
  assert.deepEqual(Array.from(p.t), Array.from(ref.t));
  let i0 = 24_990;                                          // first X sample at or after Y's start
  while (-1e-3 + i0 * 2e-8 < -0.5e-3) i0++;
  assert.equal(p.t[0], -1e-3 + i0 * 2e-8);
  for (let k = 0; k < p.t.length; k++) {
    const i = Math.round((p.t[k] + 1e-3) / 2e-8);
    assert.equal(p.xs[k], 1e-4 * ((i % 5000) - 2500));
    assert.close(p.ys[k], 0.02 * (3 * ((p.t[k] + 0.5e-3) / 1.736e-6) - 4000) - 1, 1e-9);
  }
});

// ---- xyview.js: the clipping and quantisation in front of plot.js drawRaw --------------------

/** Renderer stand-in recording drawRaw calls (arrays copied: drawXY reuses its scratch). */
function mockRenderer() {
  const calls = [];
  return {
    calls,
    drawRaw(rect, xs, raw, count, scale, color) {
      calls.push({ rect, xs: Array.from(xs).slice(0, count), codes: Array.from(raw).slice(0, count), count, scale, color });
    },
  };
}

/** Emitted points back in divisions from the centre: X from the normalised x, Y from the codes. */
const divs = (call) => call.xs.map((x, k) => [Math.round((x * 10 - 5) * 1e6) / 1e6, call.codes[k] / 4000]);

test('xyview: points map to x over 10 divisions and y codes for drawRaw', () => {
  const r = mockRenderer();
  const rect = { x: 0, y: 0, w: 400, h: 320 };
  drawXY(r, rect, { xs: [1, 2, 0], ys: [-2, 2, -6] }, { center: 1, perDiv: 0.5 }, { center: -2, perDiv: 2 }, [1, 0, 0, 1]);
  assert.equal(r.calls.length, 1);
  const c = r.calls[0];
  assert.deepEqual(c.xs, [0.5, 0.7, 0.3].map(Math.fround));
  assert.deepEqual(c.codes, [0, 8000, -8000]);
  assert.deepEqual(c.scale, { gain: 1, offset: 0, center: 0, perDiv: 4000 });
  // plot.js vertex shader: y_clip = (gain*code - offset - center) / (4 * perDiv) = Y / 4 divisions.
  assert.equal((8000 - 0) / (4 * c.scale.perDiv), 0.5);
  drawXY(r, rect, { xs: [], ys: [] }, { center: 0, perDiv: 1 }, { center: 0, perDiv: 1 }, [0, 0, 0, 1]);
  drawXY(r, rect, { xs: [1], ys: [1] }, { center: 0, perDiv: 0 }, { center: 0, perDiv: 1 }, [0, 0, 0, 1]);
  assert.equal(r.calls.length, 1, 'nothing drawn for no points or a zero scale');
});

test('xyview: far values are clipped on their true line and rejoined outside the pane', () => {
  const r = mockRenderer();
  const unit = { center: 0, perDiv: 1 };
  // Up through the top of the box, across outside, back down; then out right, back in from the left.
  drawXY(r, { x: 0, y: 0, w: 1, h: 1 }, { xs: [0, 0, 3, 3, 100, -100, -100, 0], ys: [0, 100, 100, 0, 0, 50, 0, 0] }, unit, unit, [0, 0, 0, 1]);
  assert.equal(r.calls.length, 1, 'one draw call');
  assert.deepEqual(divs(r.calls[0]), [
    [0, 0], [0, 8],                   // exit at the top edge, on the line x = 0
    [3, 8], [3, 0],                   // re-entry on the top edge (same edge: no corner), on x = 3
    [10, 0],                          // exit at the right edge
    [10, 8], [-10, 8],                // bridge round the top corners (outside the pane)
    [-10, 0], [0, 0],                 // re-entry at the left edge
  ]);
  for (const code of r.calls[0].codes) assert.ok(Math.abs(code) <= 32000);
  // Out through the bottom, back in from the left: the short way is one corner (bottom-left).
  drawXY(r, { x: 0, y: 0, w: 1, h: 1 }, { xs: [0, 0, -100, -100, 0], ys: [0, -100, -100, 0, 0] }, unit, unit, [0, 0, 0, 1]);
  assert.deepEqual(divs(r.calls[1]), [[0, 0], [0, -8], [-10, -8], [-10, 0], [0, 0]]);
});

test('xyview: a segment crossing the box between two outside points is drawn exactly', () => {
  const r = mockRenderer();
  const unit = { center: 0, perDiv: 1 };
  drawXY(r, { x: 0, y: 0, w: 1, h: 1 }, { xs: [-1e9, 1e9], ys: [-2e8, 2e8] }, unit, unit, [0, 0, 0, 1]);
  const pts = divs(r.calls[0]);
  assert.equal(pts.length, 2);
  for (const [X, Y] of pts) {
    assert.close(Math.abs(X), 10, 1e-6, 'on the left and right box edges');
    assert.close(Y, X / 5, 1e-4, 'on the line y = x/5 (within 1/8000 division of y quantisation)');
  }
});

test('xyview: non-finite points break the line into separate draw calls', () => {
  const r = mockRenderer();
  const unit = { center: 0, perDiv: 1 };
  drawXY(r, { x: 0, y: 0, w: 1, h: 1 }, { xs: [0, 1, NaN, 2, 3, 4], ys: [0, 1, 0, 2, Infinity, 1] }, unit, unit, [0, 0, 0, 1]);
  assert.deepEqual(r.calls.map(divs), [[[0, 0], [1, 1]], [[2, 2]], [[4, 1]]]);
});

test('xyview: legend lines per axis and I18N keys', () => {
  const t = (key, vars) => I18N.en[key].replace(/\{(\w+)\}/g, (_, k) => vars[k]);
  assert.deepEqual(axisLegendLines(t, [
    { axis: 'x', name: 'C1', perDiv: 0.5, unit: 'V', color: '#00DBDB' },
    { axis: 'y', name: '$i_{a}$', perDiv: 2, unit: 'A', color: '#FF0000' },
  ]), [
    { text: 'X C1', tail: ' 500\u202fmV/div', color: '#00DBDB', math: true },
    { text: 'Y $i_{a}$', tail: ' 2\u202fA/div', color: '#FF0000', math: true },
  ]);
  // 3D axes: no scale (the plot has its own ticks)
  assert.deepEqual(axisLegendLines(t, [{ axis: 'z', name: 'Time', color: '#212121' }]),
    [{ text: 'Z Time', tail: '', color: '#212121', math: true }]);
  // Both on one line, where a line each does not fit (a short pane).
  assert.equal(xyCaption(t, { name: 'C1', perDiv: 0.5, unit: 'V' }, { name: 'C2', perDiv: 2, unit: 'A' }), 'X C1 500\u202fmV/div · Y C2 2\u202fA/div');
  assert.deepEqual(Object.keys(I18N.ko).sort(), Object.keys(I18N.en).sort());
});

test('xyview: dots mode draws the in-box points unconnected in one call', () => {
  const calls = [];
  const r = { drawRaw: (rect, xs, raw, count, scale, color, dots) => calls.push({ count, dots, codes: Array.from(raw).slice(0, count) }) };
  const unit = { center: 0, perDiv: 1 };
  drawXY(r, { x: 0, y: 0, w: 10, h: 8 }, { xs: [0, 100, NaN, 1, -2], ys: [0, 0, 1, 2, -3] }, unit, unit, [0, 0, 0, 1], { dots: 2 });
  assert.equal(calls.length, 1, 'one draw call, no break at NaN or far points');
  assert.deepEqual(calls[0].dots, { width: 1, mode: 'dots' }, 'a dot of 2 px: the dot mode of a 1 px line');
  assert.deepEqual(calls[0].codes, [0, 8000, -12000], 'far and non-finite points left out');
});

test('align: xyPairs reports its decimation stride', () => {
  const x = trace({ count: 1000, dt: 1, t0: 0 });
  assert.equal(xyPairs(x, x, ALL, 1000).stride, 1);
  const p = xyPairs(x, x, ALL, 100);
  assert.equal(p.stride, 10);
  assert.equal(p.xs.length, 100);
});
