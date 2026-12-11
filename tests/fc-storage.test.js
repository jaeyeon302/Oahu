// Tiled Fc traces behave like loaded traces that are not resident: bounded tile caches and reads,
// alignment and read-outs that settle on the pyramid, export, unequal segments. Synthetic data only.
import { assert, test } from './harness.js';
import { alignedSeries, xyPairs } from '../js/align.js';
import { datChunks, formatG, nominalInterval } from '../js/export.js';
import { createComputedTraceBuilder, createFcTrace, planFcMemory } from '../js/fc-trace.js';
import { valueAt } from '../js/scope.js';
import { computedSegmentTable, rawTileCount, segmentRanges, withinOneSegment } from '../js/segments.js';
import { createFloatTraceBuilder, TRACE_TILE_SAMPLES, TraceStore } from '../js/trace-store.js';
import { parseTrcHeader } from '../js/trc.js';
import { drawTrace } from '../js/view.js';
import { buildTrc } from './fixtures.js';

const MiB = 2 ** 20;
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await null; };
const idle = async () => {
  for (let i = 0; i < 4; i++) {
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

function sameValues(actual, expected, msg = '') {
  assert.equal(actual.length, expected.length, `${msg} length`);
  for (let i = 0; i < expected.length; i++) assert.equal(actual[i], expected[i], `${msg} sample ${i}`);
}

function source(raw, { sizes = [raw.length], times = [0], dt = 0.25, gain = 1, offset = 0, reads } = {}) {
  let first = 0;
  const segments = sizes.map((count, i) => {
    const part = { first, count, t0: times[i], triggerTime: i };
    first += count;
    return part;
  });
  const integer = raw instanceof Int8Array || raw instanceof Int16Array;
  return { count: raw.length, dt, t0: times[0], hUnit: 's', vUnit: 'V', gain, offset, segments,
    sampleBytes: raw.BYTES_PER_ELEMENT, header: integer ? { word: raw instanceof Int16Array } : null,
    rawRange(start, end) {
      reads?.push([start, end]);
      return raw.subarray(start, end);
    },
  };
}

/** A tiled computed trace (dt 1, t0 0) whose tile cache holds `tiles` tiles. */
function tiledTrace(samples, { tileSize, tiles = 5, segments, gain, offset, calls = [], onUpdate, onReadError } = {}) {
  const ArrayType = samples.constructor;
  const meta = { name: 'T', count: samples.length, dt: 1, t0: 0, segments };
  const plan = { keepFrom: 1, keepRaw: false, tileSize, cache: tiles * tileSize * ArrayType.BYTES_PER_ELEMENT };
  const builder = createComputedTraceBuilder(meta, plan, { ArrayType, gain, offset, onUpdate, onReadError,
    async computeTile(i) {
      calls.push(i);
      return samples.slice(i * tileSize, (i + 1) * tileSize);
    },
  });
  builder.push(samples);
  return builder.finish();
}

/** An Fc whose budget allows only its smallest (tiled) plan. */
async function smallestFc(def, sources, options) {
  const { need } = await createFcTrace(def, sources, { ...options, budget: 1 });
  return createFcTrace(def, sources, { ...options, budget: need });
}

test('Fc plan: a tile cache of at most five tiles, two where memory allows, idle tiles of other Fcs as free', () => {
  const tile = TRACE_TILE_SAMPLES * 8;
  const meta = { count: 1e8, dt: 1e-9, t0: 0 };
  const first = planFcMemory(meta, { budget: 512 * MiB });
  assert.equal(first.keepRaw, false);
  assert.equal(first.cache, 5 * tile, 'four tiles one drawing reads, one for awaited reads');
  // Free memory for the pyramid and one tile: a second one only from other Fcs' idle tiles.
  const base = first.bytes - first.cache;
  assert.equal(planFcMemory(meta, { budget: base + tile }).cache, tile);
  assert.equal(planFcMemory(meta, { budget: base + tile, reclaimable: tile }).cache, 2 * tile);
  assert.equal(planFcMemory(meta, { budget: base + 1.5 * tile, reclaimable: 4 * tile }).cache, 2 * tile,
    'tiles beyond two: free memory only');
  // The pyramid level and the refusal count idle tiles as free.
  const refused = planFcMemory(meta, { budget: 4 * MiB });
  assert.equal(refused.code, 'fc.memory');
  const taken = planFcMemory(meta, { budget: 0, reclaimable: base + tile });
  assert.equal(taken.keepFrom, first.keepFrom);
  assert.equal(taken.bytes, base + tile);
  assert.deepEqual(planFcMemory(meta, { budget: 0, reclaimable: 4 * MiB }), { ...refused, available: 4 * MiB });
  // A pool for two pyramids: the first Fc's idle cache is no reason to refuse the second.
  const small = { count: 6e6, dt: 1e-9, t0: 0 };
  const a = planFcMemory(small, { budget: 48 * MiB });
  assert.equal(a.cache, 4 * tile);
  const b = planFcMemory(small, { budget: 48 * MiB, used: a.bytes, reclaimable: a.cache - tile });
  assert.equal(b.cache, tile);
  assert.equal(b.keepFrom, a.keepFrom);
  const rest = a.bytes - a.cache + tile + b.bytes;
  assert.equal(planFcMemory(small, { budget: 48 * MiB, used: rest }).code, 'fc.memory');
  // A cacheBudget below one tile still plans one tile, and `need` is the budget that plans.
  const odd = { count: TRACE_TILE_SAMPLES + 5000, dt: 1e-9, t0: 0 };
  const options = { cacheBudget: 4 * MiB };
  const error = planFcMemory(odd, { ...options, budget: 8e6 });
  assert.equal(error.code, 'fc.memory');
  assert.equal(error.available, 8e6);
  const edge = planFcMemory(odd, { ...options, budget: error.need });
  assert.equal(edge.bytes, error.need);
  assert.equal(edge.cache, tile);
  assert.deepEqual(planFcMemory(odd, { ...options, budget: error.need - 1 }),
    { code: 'fc.memory', need: error.need, available: error.need - 1 });
});

test('Fc plan counts the objects an Fc keeps per sequence segment', () => {
  const S = 1000, P = 500;
  const segments = Array.from({ length: S }, (_, s) => ({ first: s * P, count: P, t0: s * 1e-12, triggerTime: s }));
  const meta = { count: S * P, dt: 1e-9, t0: 0 };
  const sequence = planFcMemory({ ...meta, segments }, { ArrayType: Float32Array });
  const single = planFcMemory(meta, { ArrayType: Float32Array });
  // About 600 B of tables and prepared parts per segment (measured), besides starts and overlay.
  assert.ok(sequence.bytes - single.bytes >= S * 600, `${sequence.bytes - single.bytes} B for ${S} segments`);
});

test('tiled Fc rawRange serves at most its tile limit and never computes or assembles wider ranges', async () => {
  const T = 16;
  const samples = Float64Array.from({ length: 12 * T }, (_, i) => Math.sin(i / 7));
  const calls = [];
  let updates = 0;
  const trace = tiledTrace(samples, { tileSize: T, calls, onUpdate: () => updates++ });
  assert.equal(trace.rawTiles.limit, 4);
  assert.equal(trace.rawTiles.cacheBytes, 5 * T * 8);
  for (let i = 0; i < 3; i++) assert.equal(trace.rawRange(0, 12 * T), null);
  assert.equal(trace.rawRange(T - 1, 4 * T + 1), null, 'five tiles');
  await idle();
  assert.deepEqual(calls, []);
  assert.equal(trace.rawRange(T + 3, 5 * T - 2), null);
  await idle();
  assert.deepEqual(calls, [1, 2, 3, 4]);
  assert.equal(updates, 4);
  for (let i = 0; i < 3; i++) sameValues(trace.rawRange(T + 3, 5 * T - 2), samples.subarray(T + 3, 5 * T - 2));
  const view = trace.rawRange(2 * T + 1, 2 * T + 5);
  assert.equal(view.buffer, trace.rawTiles.cache.get(2).values.buffer, 'a range in one tile is a view');
  await idle();
  assert.deepEqual(calls, [1, 2, 3, 4]);
  assert.equal(updates, 4);
});

test('tiled Fc readRawRange neither evicts nor reorders view tiles nor fires onUpdate', async () => {
  const T = 16;
  const samples = Float32Array.from({ length: 10 * T }, (_, i) => i);
  const calls = [];
  let updates = 0;
  const trace = tiledTrace(samples, { tileSize: T, calls, onUpdate: () => updates++ });
  trace.rawRange(0, 4 * T);
  await idle();
  assert.equal(updates, 4);
  const order = () => [...trace.rawTiles.cache.keys()];
  trace.rawRange(0, 1);
  assert.deepEqual(order(), [1, 2, 3, 0]);
  sameValues(await trace.readRawRange(T + 2, 10 * T), samples.subarray(T + 2));
  assert.deepEqual(order(), [1, 2, 3, 0]);
  assert.equal(updates, 4);
  assert.deepEqual(calls, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  // Block by block through one tile: computed once.
  for (let at = 5 * T; at < 6 * T; at += 4) sameValues(await trace.readRawRange(at, at + 4), samples.subarray(at, at + 4));
  assert.equal(calls.filter((i) => i === 5).length, 2);
  assert.deepEqual(order(), [1, 2, 3, 0]);

  // TraceStore: an awaited read keeps the LRU order of the tiles it uses.
  const codes = Int16Array.from({ length: 71 }, (_, i) => i - 30);
  const bytes = buildTrc({ raw: codes, dt: 0.25, gain: 0.5, offset: 1 });
  const file = { slice: (a, b) => ({ arrayBuffer: async () => bytes.slice(a, b).buffer }) };
  const worker = { postMessage({ id }) {
    this.onmessage({ data: { id, type: 'done', header: parseTrcHeader(bytes, bytes.length), pyramid: { levels: [] } } });
  }, terminate() {} };
  let storeUpdates = 0;
  const store = new TraceStore(file, { worker, onUpdate: () => storeUpdates++ });
  const loaded = await store.load({ offset: 0, size: bytes.length }, 'C1');
  assert.equal(loaded.rawRange(0, 5), null);
  await idle();
  assert.equal(storeUpdates, 1);
  store.tiles.set('X:0', new Int16Array(1));
  sameValues(await loaded.readRawRange(0, 5), codes.subarray(0, 5));
  assert.deepEqual([...store.tiles.keys()], ['C1:0', 'X:0']);
  assert.equal(storeUpdates, 1);
  loaded.rawRange(0, 5);
  assert.deepEqual([...store.tiles.keys()], ['X:0', 'C1:0']);
  store.dispose();
});

test('complex Fc channels share each tile: one computation, one onUpdate, one error report', async () => {
  const raw = Float64Array.from({ length: 400 }, (_, i) => Math.sin(i / 9));
  const reads = [];
  let gone = false, attempts = 0;
  const C1 = source(raw, { reads });
  const C2 = source(raw, { times: [0.05] });
  const failing = { ...C1, rawRange(a, b) {
    attempts++;
    if (gone) throw new Error('source gone');
    return raw.subarray(a, b);
  } };
  const def = { name: 'Fc1', op: 'phaseShift', sources: ['C1', 'C2'], params: { degrees: 30 } };
  let updates = 0;
  const options = { tileSize: 50, block: 50, onUpdate: () => updates++ };
  const reference = await createFcTrace(def, { C1: source(raw), C2 }, { tileSize: 50, block: 50 });
  const fc = await smallestFc(def, { C1, C2 }, options);
  assert.equal(fc.trace.resident, false);
  reads.length = 0;
  assert.equal(fc.channels.real.rawRange(100, 110), null);
  assert.equal(fc.channels.imaginary.rawRange(100, 110), null);
  await idle();
  assert.equal(reads.length, 1);
  assert.equal(updates, 1);
  for (const key of ['real', 'imaginary']) {
    sameValues(fc.channels[key].rawRange(100, 110), await reference.channels[key].readRawRange(100, 110), key);
  }
  reads.length = 0;
  const both = await Promise.all(['real', 'imaginary'].map((key) => fc.channels[key].readRawRange(300, 310)));
  assert.equal(reads.length, 1);
  sameValues(both[0], await reference.channels.real.readRawRange(300, 310));
  sameValues(both[1], await reference.channels.imaginary.readRawRange(300, 310));
  assert.equal(updates, 1);
  // A chained Fc reads both channels of a block together: one source tile computation.
  const magnitude = { name: 'Fc2', op: 'spack', sources: ['Fc1'], params: {} };
  const chained = await createFcTrace(magnitude, { Fc1: fc }, { tileSize: 50, block: 50 });
  const [real, imaginary] = await Promise.all(
    ['real', 'imaginary'].map((key) => reference.channels[key].readRawRange(200, 250)));
  reads.length = 0;
  sameValues(await chained.computeTile(4), Float64Array.from(real, (re, i) => Math.hypot(re, imaginary[i])));
  assert.equal(reads.length, 1);
  assert.equal(updates, 1);

  const errors = [];
  const broken = await smallestFc(def, { C1: failing, C2 }, { ...options, onReadError: (e) => errors.push(e.message) });
  gone = true;
  attempts = 0;
  for (let i = 0; i < 3; i++) {
    assert.equal(broken.channels.real.rawRange(100, 110), null);
    assert.equal(broken.channels.imaginary.rawRange(100, 110), null);
    await idle();
  }
  assert.equal(attempts, 1);
  assert.deepEqual(errors, ['source gone']);
  for (const result of [reference, chained, fc, broken]) result.dispose();
});

test('cancelling a source Fc does not drop a dependent Fc tile in flight', async () => {
  const raw = Float64Array.from({ length: 400 }, (_, i) => Math.sin(i / 9));
  let gate = null;
  const C1 = source(raw);
  C1.readRawRange = async (a, b) => {
    if (gate) await gate.promise;
    return raw.subarray(a, b);
  };
  const options = { tileSize: 50, block: 50 };
  const fc1 = await smallestFc({ name: 'Fc1', op: 'invert', sources: ['C1'], params: {} }, { C1 }, options);
  let updates = 0;
  const fc2 = await smallestFc({ name: 'Fc2', op: 'square', sources: ['Fc1'], params: {} }, { Fc1: fc1 },
    { ...options, onUpdate: () => updates++ });
  assert.equal(fc1.trace.resident, false);
  assert.equal(fc2.trace.resident, false);
  gate = deferred();
  assert.equal(fc2.trace.rawRange(100, 110), null);
  await settle();
  fc1.trace.cancelPending();
  assert.equal(fc2.trace.rawRange(100, 110), null);
  gate.resolve();
  gate = null;
  await idle();
  assert.equal(updates, 1);
  sameValues(fc2.trace.rawRange(100, 110, { fetch: false }), Float64Array.from(raw.subarray(100, 110), (v) => v * v));
  fc2.dispose();
  fc1.dispose();
});

test('XY/3D pairing over a tiled Fc settles: pyramid beyond the tile limit, one bounded fetch within it', async () => {
  const T = 64;
  const n = 40 * T;
  const samples = Float64Array.from({ length: n }, (_, i) => i >= 20 * T && i < 22 * T ? NaN : Math.sin(i / 300));
  const builder = createFloatTraceBuilder({ name: 'R', count: n, dt: 1, t0: 0 });
  builder.push(samples);
  const resident = builder.finish();
  const calls = [];
  let updates = 0;
  const fc = tiledTrace(samples, { tileSize: T, calls, onUpdate: () => updates++ });
  const whole = { tStart: 0, tEnd: n - 1 };
  for (let round = 0; round < 3; round++) {
    const s = alignedSeries(fc, [resident], whole, 200);
    await idle();
    assert.equal(s.approximate, true);
    assert.deepEqual(calls, [], 'wider than the tile limit: no tile is computed');
    for (let k = 0; k < s.t.length; k++) {
      const t = s.t[k], [got, exact] = [s.values[0][k], s.values[1][k]];
      if (t > 20 * T + 16 && t < 22 * T - 16) assert.ok(Number.isNaN(got), `gap at ${t}`);
      else if (t < 20 * T - 16 || t > 22 * T + 16) assert.ok(Math.abs(got - exact) < 0.03, `value at ${t}`);
    }
  }
  const codes = Int16Array.from({ length: n }, (_, i) => Math.round(1000 * Math.sin(i / 300)));
  const codeCalls = [];
  const coded = tiledTrace(codes, { tileSize: T, calls: codeCalls, gain: 0.001, offset: 0.5 });
  const xy = xyPairs(coded, fc, whole, 200);
  await idle();
  assert.equal(xy.approximate, true);
  assert.deepEqual(codeCalls, []);
  assert.ok(xy.xs.every(Number.isFinite));

  // Four tiles: fetched once, then exact, and later pairings compute nothing.
  const near = { tStart: 5 * T + 3, tEnd: 8 * T + 10 };
  assert.equal(alignedSeries(fc, [resident], near, 100).approximate, true);
  await idle();
  assert.deepEqual(calls, [5, 6, 7, 8]);
  for (let round = 0; round < 3; round++) {
    const s = alignedSeries(fc, [resident], near, 100);
    assert.equal(s.approximate, false);
    sameValues(s.values[0], s.values[1]);
    await idle();
  }
  assert.deepEqual(calls, [5, 6, 7, 8]);
  assert.equal(updates, 4);
});

test('read-out of a tiled float Fc: pyramid block middle until its tile is cached, none in a NaN block', async () => {
  const T = 64;
  const samples = Float64Array.from({ length: 4 * T }, (_, i) => i < T ? NaN : 2 + i / 1000);
  const calls = [];
  const fc = tiledTrace(samples, { tileSize: T, calls });
  assert.equal(valueAt(fc, 10), null);
  assert.equal(valueAt(fc, 2 * T + 3), (samples[2 * T] + samples[2 * T + 7]) / 2);
  await idle();
  assert.deepEqual(calls, []);
  fc.rawRange(2 * T, 2 * T + 1);
  await idle();
  assert.equal(valueAt(fc, 2 * T + 3), samples[2 * T + 3]);
});

test('unequal segments: tile count, one-segment test and a tiled Fc drawn without refetching', async () => {
  const counts = [70, 65, 72, 68, 66, 71];
  let first = 0;
  const parts = counts.map((count, s) => {
    const part = { first, count, t0: s * 0.1 };
    first += count;
    return part;
  });
  const table = computedSegmentTable(parts, first);
  assert.equal(table.P, null);
  assert.equal(withinOneSegment(table, 0, 8), true);
  assert.equal(withinOneSegment(table, 66, 74), false);
  assert.equal(withinOneSegment(table, 70, 135), true);
  assert.equal(withinOneSegment(table, 70, 136), false);
  assert.equal(withinOneSegment(table, first - 3, first), true);
  assert.equal(withinOneSegment(table, 5, 5), false);
  const tile = 32;
  for (const view of [{ tStart: 0, tEnd: 80 }, { tStart: 10.3, tEnd: 30.7 }, { tStart: 60, tEnd: 69.5 }]) {
    const { ranges } = segmentRanges(table, 1, view);
    const read = new Set();
    for (const { s, iA, iB } of ranges) {
      const lo = parts[s].first, hi = lo + parts[s].count;
      for (let i = Math.max(lo, Math.floor(iA) - 1); i < Math.min(hi, Math.ceil(iB) + 1); i++) read.add(Math.floor(i / tile));
    }
    const count = rawTileCount(ranges, table.P, tile);
    assert.ok(count >= read.size && count <= read.size + ranges.length, `${count} tiles for ${read.size} read`);
  }

  // Raw zoom over six segments in six tiles, a cache for two: the pyramid is drawn, nothing fetched.
  const samples = Float64Array.from({ length: first }, (_, i) => Math.sin(i / 5));
  const calls = [];
  let updates = 0;
  const fc = tiledTrace(samples, { tileSize: tile, tiles: 2, segments: parts, calls, onUpdate: () => updates++ });
  assert.equal(fc.rawTiles.limit, 2);
  const drawn = { raw: 0, envelope: 0 };
  const renderer = { paneColumns: (r) => r.w, drawRaw() { drawn.raw++; }, drawEnvelope() { drawn.envelope++; } };
  for (let i = 0; i < 5; i++) {
    drawTrace(renderer, { x: 0, y: 0, w: 2000, h: 100 }, fc, { tStart: 5, tEnd: 15 }, { center: 0, perDiv: 1 },
      [1, 0, 0, 1], null, new Map());
    await idle();
  }
  assert.deepEqual(calls, []);
  assert.equal(updates, 0);
  assert.equal(drawn.raw, 0);
  assert.equal(drawn.envelope, 5 * counts.length);

  // A read-out never takes a pyramid block that mixes two segments.
  const codes = Int16Array.from({ length: first }, (_, i) => i % 50);
  const coded = tiledTrace(codes, { tileSize: tile, segments: parts, gain: 0.5, offset: 1 });
  assert.equal(valueAt(coded, 66), null);
  assert.equal(valueAt(coded, 20), 0.5 * (16 + 23) / 2 - 1);
});

test('DAT export of Fc traces: tiled floats read tile by tile, ERES codes with gain and offset', async () => {
  const sizes = [23, 36, 18], times = [-2.17, 0.125, 7.28];
  const raw = Float64Array.from({ length: 77 }, (_, i) => i % 9 === 0 ? NaN : Math.sin(i));
  const sources = { C1: source(raw, { sizes, times, dt: 0.29 }) };
  const def = { name: 'Fc1', op: 'invert', sources: ['C1'], params: {} };
  const options = { tileSize: 7, block: 4 };
  const resident = await createFcTrace(def, sources, options);
  let updates = 0;
  const tiled = await smallestFc(def, sources, { ...options, onUpdate: () => updates++ });
  assert.equal(tiled.trace.resident, false);
  const expected = [...datChunks(resident.trace)].join('');
  assert.equal(expected.split('\r\n').length, 78);
  const chunks = datChunks(tiled.trace, { linesPerChunk: 10 });
  assert.equal(typeof chunks[Symbol.asyncIterator], 'function');
  let text = '';
  for await (const chunk of chunks) text += chunk;
  assert.equal(text, expected);
  assert.equal(updates, 0);
  assert.equal(tiled.trace.rawTiles.cache.size, 0);
  assert.throws(() => datChunks(tiled.trace, { first: 0 }), /single-segment/);

  const codes = Int16Array.from({ length: 77 }, (_, i) => (i * 349) % 2001 - 1000);
  const C2 = source(codes, { sizes, times, dt: 0.29, gain: -0.003, offset: 0.19 });
  const eres = { name: 'Fc2', op: 'eres', sources: ['C2'], params: { bits: 1.5 } };
  const { trace } = await createFcTrace(eres, { C2 }, options);
  assert.ok(trace.header && !trace.resident && trace.segments.sequence);
  const stored = await trace.readRawRange(0, trace.count);
  const dt = nominalInterval(trace.dt);
  let want = '';
  for (const part of trace.segments.parts) {
    let time = part.t0;
    for (let i = part.first; i < part.first + part.count; i++) {
      want += `${formatG(time, 10)} ${formatG(trace.gain * stored[i] - trace.offset, 6)}\r\n`;
      time += dt;
    }
  }
  text = '';
  for await (const chunk of datChunks(trace)) text += chunk;
  assert.equal(text, want);
  const lazy = await smallestFc(eres, { C2 }, options);
  assert.equal(lazy.trace.resident, false);
  text = '';
  for await (const chunk of datChunks(lazy.trace)) text += chunk;
  assert.equal(text, want);

  // A one-part segment table is a single sweep: a window applies.
  const one = createFloatTraceBuilder({ name: 'P', count: 10, dt: 1, segments: [{ first: 0, count: 10, t0: 0 }] });
  one.push(Float64Array.from({ length: 10 }, (_, i) => i));
  const single = one.finish();
  assert.equal([...datChunks(single, { first: 2, count: 3 })].join(''), '2 2\r\n3 3\r\n4 4\r\n');
  assert.equal([...datChunks(single, { first: 0, count: 3 })].join(''), '0 0\r\n1 1\r\n2 2\r\n');
});
