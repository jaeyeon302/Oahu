// Float trace drawing (synthetic data): every covered column keeps a pixel, gaps stay gaps, Float64
// levels keep their small variations, far values stay finite on the GPU, and the auto frame
// ignores ±Infinity. Also the overlay layout of a sequence whose start falls back to a NaN
// HORIZ_OFFSET (opens as on the deployed app, no endless loop).
import { assert, test } from './harness.js';
import { buildTrc } from './fixtures.js';
import { floatClip, floatEnvelopeGeometry, floatRawGeometry } from '../js/plot.js';
import { buildPyramid, chooseLevel, columnEnvelope, pyramidBytes } from '../js/lod.js';
import { topLevelFrame } from '../js/scope.js';
import { overlayBytes, overlayLayout, segmentTable } from '../js/segments.js';
import { parseTrcHeader } from '../js/trc.js';
import { createFloatTraceBuilder } from '../js/trace-store.js';
import { drawTrace } from '../js/view.js';
import { recordingPlot } from './float-plot.test.js';

const HAIR = null, WIDE = { mode: 'line', width: 3 };

function floatTrace(samples) {
  const b = createFloatTraceBuilder({ count: samples.length, dt: 1, t0: 0, vUnit: 'V' });
  b.push(samples);
  return b.finish();
}

/** Segment pairs of a geometry as [xa, ya, xb, yb]. */
function pairs(g) {
  const out = [];
  for (let i = 0; i < g.segments; i += 2) out.push([g.x[i], g.y[i], g.x[i + 1], g.y[i + 1]]);
  return out;
}

/** One-pixel points of a geometry as [x, y]. */
function ends(g) {
  const out = [];
  for (let i = g.segments; i < g.segments + g.ends; i++) out.push([g.x[i], g.y[i]]);
  return out;
}

/** Envelope of a float trace over `cols` columns as view.js computes it, with column edges. */
function envelopeOf(samples, cols) {
  const pyr = buildPyramid(samples);
  const level = chooseLevel(pyr, samples.length / cols);
  const edges = new Uint8Array(cols);
  const env = columnEnvelope(pyr, level, 0, samples.length, cols, undefined, edges);
  return { env, edges, level };
}

/**
 * Columns a hairline geometry lights with certainty: a segment from one column centre to the next
 * leaves the first column's pixel (it lights it), a one-pixel point lights its own column.
 */
function litColumns(g, cols) {
  const col = (x) => Math.floor(x * cols);
  const lit = new Set();
  for (const [xa, , xb] of pairs(g)) if (col(xb) === col(xa) + 1) lit.add(col(xa));
  for (const [x] of ends(g)) lit.add(col(x));
  return lit;
}

test('float envelope: a near-flat or slow trace lights every column (joined like the code path)', () => {
  const cols = 400, N = 200000;
  const cases = {
    ramp: (i) => -0.1 + 0.2 * i / N,                                // 0.2 px per column at ±1
    ripple: (i) => 0.25 + 2.5e-4 * Math.sin(i / 7),                 // far below a pixel
    flat: () => 1,                                                   // no extent at all
  };
  for (const [name, f] of Object.entries(cases)) {
    for (const Type of [Float32Array, Float64Array]) {
      const samples = Type.from({ length: N }, (_, i) => f(i));
      const { env, edges } = envelopeOf(samples, cols);
      const g = floatEnvelopeGeometry(env, cols, 0, 1, { gain: 1, offset: 0, center: 0, perDiv: 0.25 }, HAIR, edges);
      assert.equal(litColumns(g, cols).size, cols, `${name} ${Type.name}`);
      assert.equal(g.ends, 1, `${name}: one run, one end point`);
    }
  }
});

test('float envelope: no join across an empty column or a gap at a column edge; a gap inside a block joins', () => {
  // 8 columns of 64 samples, level 1 (blocks of 8).
  const samples = Float64Array.from({ length: 512 }, (_, i) => Math.sin(i / 40));
  samples.fill(NaN, 120, 136);   // blocks 15 and 16: the edge between columns 1 and 2
  samples[191] = NaN;            // inside block 23: the edge between columns 2 and 3 still has data
  samples.fill(NaN, 320, 384);   // column 5 empty
  const { env, edges, level } = envelopeOf(samples, 8);
  assert.equal(level, 1);
  assert.deepEqual([...edges], [3, 1, 2, 3, 3, 0, 3, 3]);
  const g = floatEnvelopeGeometry(env, 8, 0, 1, { gain: 1, offset: 0, center: 0, perDiv: 0.25 }, HAIR, edges);
  const col = (x) => Math.floor(x * 8);
  const joins = pairs(g).filter(([xa, , xb]) => xa !== xb).map(([xa, , xb]) => `${col(xa)}-${col(xb)}`);
  assert.deepEqual(joins, ['0-1', '2-3', '3-4', '6-7']);
  // Runs 0-1, 2-4 and 6-7 each end with a one-pixel point.
  assert.deepEqual(ends(g).map(([x]) => col(x)), [1, 4, 7]);
  // Wide lines join the same columns.
  const wide = floatEnvelopeGeometry(env, 8, 0, 1, { gain: 1, offset: 0, center: 0, perDiv: 0.25 }, WIDE, edges);
  assert.deepEqual(pairs(wide).filter(([xa, , xb]) => xa !== xb).map(([xa, , xb]) => `${col(xa)}-${col(xb)}`), joins);
});

test('float envelope: a step on a column edge that is also a block edge is drawn', () => {
  // 64000 samples on 100 columns (640 each, level 2: blocks of 64); a step every 3200 samples.
  const N = 64000, cols = 100;
  const samples = Float32Array.from({ length: N }, (_, i) => (Math.floor(i / 3200) % 2 ? 0.8 : -0.8));
  const { env, edges, level } = envelopeOf(samples, cols);
  assert.equal(level, 2);
  for (const style of [HAIR, WIDE]) {
    const g = floatEnvelopeGeometry(env, cols, 0, 1, { gain: 1, offset: 0, center: 0, perDiv: 0.25 }, style, edges);
    const steps = pairs(g).filter(([xa, ya, xb, yb]) => xa !== xb && Math.abs(yb - ya) > 1.5);
    assert.equal(steps.length, 19, 'every one of the 19 steps joins its two columns');
  }
});

test('float raw: a run shorter than a pixel gets a point at its end; lone samples get points', () => {
  const xs = Float32Array.from({ length: 30 }, (_, i) => i / 300);   // 10 samples per column of 1/30
  const samples = Float64Array.from({ length: 30 }, (_, i) => (i % 3 === 2 ? NaN : 0.3));
  const scale = { gain: 1, offset: 0, center: 0, perDiv: 0.25 };
  const g = floatRawGeometry(xs, samples, 30, scale, HAIR);
  assert.equal(g.segments, 20);   // ten two-sample runs, one segment each
  assert.equal(g.ends, 10);
  assert.deepEqual(ends(g).map(([x]) => x), [...xs].filter((_, i) => i % 3 === 1));
  const lone = floatRawGeometry(xs, Float64Array.from({ length: 30 }, (_, i) => (i % 2 ? NaN : 0.3)), 30, scale, HAIR);
  assert.deepEqual([lone.segments, lone.ends, lone.singles], [0, 0, 15]);
  const wide = floatRawGeometry(xs, samples, 30, scale, WIDE);
  assert.deepEqual([wide.segments, wide.ends, wide.singles], [20, 0, 0]);
});

test('float precision: a small variation on a large Float64 level keeps its place (mapped in double)', () => {
  for (const [level, amp] of [[1e8, 2], [1e6, 0.05], [1000, 1e-4], [1, 1e-7]]) {
    const samples = Float64Array.from([level + amp, level, level - amp, level + amp / 2]);
    const scale = { gain: 1, offset: 0, center: level, perDiv: amp / 4 };   // ±amp fills the pane
    const g = floatRawGeometry(new Float32Array([0, 0.25, 0.5, 0.75]), samples, 4, scale, { mode: 'dots', width: 1 });
    const ys = [...g.y.subarray(0, g.segments)].filter((_, i) => i % 2 === 0);
    ys.forEach((y, i) => assert.close(y / g.half, [1, 0, -1, 0.5][i], 1e-6, `${level} ± ${amp}`));
    // Uploading the values themselves as float32 would move them by over a tenth of the variation.
    assert.ok(Math.abs(Math.fround(level + amp) - level - amp) > amp / 10);
    const env = floatEnvelopeGeometry(new Float64Array([level - amp, level + amp]), 1, 0, 1, scale, HAIR);
    [...env.y.subarray(0, 2)].forEach((y, i) => assert.close(y / env.half, [-1, 1][i], 1e-6));
  }
});

test('float raw: dense gaps draw with one upload and at most three draws (one for wide lines)', () => {
  const { plot, calls } = recordingPlot();
  const N = 6000;
  const xs = Float32Array.from({ length: N }, (_, i) => i / N);
  const pattern = [0.5, 0.25, NaN, -0.25, NaN];
  const samples = Float64Array.from({ length: N }, (_, i) => pattern[i % 5]);
  const rect = { x: 0, y: 0, w: 80, h: 60 }, scale = { gain: 1, offset: 0, center: 0, perDiv: 0.25 };
  plot.drawRaw(rect, xs, samples, N, scale, []);
  assert.equal(calls.filter(([kind]) => kind === 'upload').length, 2);
  assert.deepEqual(calls.filter(([kind]) => kind === 'draw').map(([, mode]) => mode), ['LINES', 'POINTS', 'POINTS']);
  calls.length = 0;
  plot.drawRaw(rect, xs, samples, N, scale, [], WIDE);
  assert.equal(calls.filter(([kind]) => kind === 'instances').length, 1);
});

test('float values far off the pane are clamped so the quad maths stays finite in float32', () => {
  const clip = floatClip({ gain: 1, offset: 0, center: 0, perDiv: 0.25 });
  for (const big of [1e17, 1e30, Infinity]) {
    assert.equal(clip(big), 1e6);
    assert.equal(clip(-big), -1e6);
  }
  assert.ok(Number.isNaN(clip(NaN)));
  // VS_QUAD: toPx = (y*0.5+0.5)*size, then length(b - a), all in float32.
  const f = Math.fround, size = 4000;
  const toPx = (y) => f(f(f(y * 0.5) + 0.5) * size);
  for (const big of [1e17, 1e30]) {
    const g = floatRawGeometry(new Float32Array([0.25, 0.5]), new Float64Array([0.5, big]), 2, { gain: 1, offset: 0, center: 0, perDiv: 0.25 }, WIDE);
    const dy = f(toPx(g.y[1]) - toPx(g.y[0])), dx = f(f(g.x[1] - g.x[0]) * size);
    const len = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
    assert.ok(Number.isFinite(len) && len > 0, `segment length for ${big}`);
    // The part inside the pane still points the same way: within a pixel over the pane's height.
    assert.ok(Math.abs(f(dx / len) * size) / Math.abs(f(dy / len)) < 1, `direction for ${big}`);
  }
});

test('float frame and drawing: ±Infinity is left out of the auto frame and drawn at the edge; huge values keep their column', () => {
  const N = 20000;
  const wave = (i) => 100 + 5 * Math.sin(2 * Math.PI * i / 5000);
  const make = (Type, special) => floatTrace(Type.from({ length: N }, (_, i) => (i === 5000 ? special : wave(i))));
  const plain = topLevelFrame(make(Float64Array, wave(5000)));
  assert.deepEqual(plain, { center: 100, perDiv: 2 });
  assert.deepEqual(topLevelFrame(make(Float64Array, Infinity)), plain);
  assert.deepEqual(topLevelFrame(make(Float32Array, -Infinity)), plain);
  // A finite outlier is framed; the rest of the trace is still drawn in that frame.
  const huge = make(Float64Array, 1e39);
  const frame = topLevelFrame(huge);
  assert.ok(frame.center > 1e38 && frame.perDiv > 1e37);
  for (const [trace, vertical] of [[huge, frame], [make(Float64Array, Infinity), plain], [make(Float32Array, -Infinity), plain]]) {
    const envs = [];
    drawTrace({ paneColumns: () => 100, drawEnvelope: (rect, env, cols, scale, color, x0, x1, style, edges) =>
      envs.push(floatEnvelopeGeometry(env, cols, x0, x1, scale, style, edges)) }, {}, trace, { tStart: 0, tEnd: N }, vertical, []);
    assert.equal(envs.length, 1);
    const g = envs[0];
    assert.equal(litColumns(g, 100).size, 100);
    for (let i = 0; i < g.segments + g.ends; i++) assert.ok(Number.isFinite(g.y[i]) && Math.abs(g.y[i]) <= Math.fround(1e6 * g.half));
  }
});

test('view: float envelopes get column edges, code envelopes are drawn as before', () => {
  const calls = [];
  const renderer = { paneColumns: () => 50, drawEnvelope: (...args) => calls.push(args) };
  const codes = Int16Array.from({ length: 10000 }, (_, i) => i % 300);
  const code = { count: codes.length, dt: 1, t0: 0, gain: 1, offset: 0, header: {}, segments: null,
    pyramid: buildPyramid(codes), rawRange: () => null };
  drawTrace(renderer, {}, code, { tStart: 0, tEnd: 10000 }, { center: 0, perDiv: 50 }, []);
  drawTrace(renderer, {}, floatTrace(Float32Array.from(codes)), { tStart: 0, tEnd: 10000 }, { center: 0, perDiv: 50 }, []);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].length, 8);
  assert.ok(calls[0][1] instanceof Int16Array);
  assert.ok(calls[1][8] instanceof Uint8Array);
  assert.ok([...calls[1][8].subarray(0, 50)].every((e) => e === 3));
});

test('overlay layout: a start that falls back to a NaN HORIZ_OFFSET is ignored as on the deployed app', () => {
  const trc = (t0, trigTimes) => {
    const bytes = buildTrc({ raw: [1, 2, 3, 4, 5, 6], segments: 3, t0, dt: 1e-6, trigTimes });
    return parseTrcHeader(bytes, bytes.length, { name: 'C1' });
  };
  const some = trc(NaN, [[0, -5e-4], [0.01, NaN], [0.02, -4e-4]]);
  assert.deepEqual(some.issues.map((i) => i.code), ['trc.trigBad', 'trc.badStart']);
  const layout = overlayLayout(segmentTable(some), some.dt);
  assert.equal(layout.length, 102);   // P + the largest finite shift (100 samples)
  assert.equal(overlayBytes(layout), 472);
  // Every segment falls back: P, for a NaN or an infinite HORIZ_OFFSET.
  for (const t0 of [NaN, Infinity, -Infinity]) {
    assert.equal(overlayLayout(segmentTable(trc(t0, [[0, NaN], [0.01, NaN], [0.02, NaN]])), 1e-6).length, 2);
  }
  // ±Infinity for some segments gives no finite overlay length (as before); its size is Infinity,
  // not a level loop that never ends.
  for (const t0 of [Infinity, -Infinity]) {
    const h = trc(t0, [[0, -5e-4], [0.01, NaN], [0.02, -4e-4]]);
    assert.equal(overlayBytes(overlayLayout(segmentTable(h), h.dt)), Infinity);
  }
  assert.equal(pyramidBytes(NaN), Infinity);
  assert.equal(pyramidBytes(Infinity, 2, 8, 8), Infinity);
  assert.equal(pyramidBytes(64, 1), 4 * (8 + 1));
});
