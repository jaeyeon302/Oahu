// Tile caches of tiled Fc traces: read sessions of chained Fcs and exports, one turn of drawings
// within the cache, two tiles for a raw view across a tile edge, idle tiles given back to later
// Fcs of a shared pool. Also: a ±Infinity HORIZ_OFFSET reserves no overlay. Synthetic data only.
import { assert, test } from './harness.js';
import { xyPairs } from '../js/align.js';
import { BUDGET_KEY, createBudget } from '../js/compute-jobs.js';
import { createAbort } from '../js/range-decode.js';
import { spectrum } from '../js/fft.js';
import { datChunks } from '../js/export.js';
import { createComputedTraceBuilder, createFcTrace, planFcMemory } from '../js/fc-trace.js';
import { prepareFcRange } from '../js/fc-range.js';
import { createFloatTraceBuilder, TraceStore } from '../js/trace-store.js';
import { parseTrcHeader } from '../js/trc.js';
import { drawTrace } from '../js/view.js';
import { buildTrc } from './fixtures.js';

const settle = async (n = 60) => { for (let i = 0; i < n; i++) await null; };
const idle = async () => {
  for (let i = 0; i < 4; i++) {
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function sameValues(actual, expected, msg = '') {
  assert.equal(actual.length, expected.length, `${msg} length`);
  for (let i = 0; i < expected.length; i++) assert.equal(actual[i], expected[i], `${msg} sample ${i}`);
}

function source(raw, { sizes = [raw.length], times = [0], dt = 0.25, reads } = {}) {
  let first = 0;
  const segments = sizes.map((count, i) => {
    const part = { first, count, t0: times[i], triggerTime: i };
    first += count;
    return part;
  });
  return { count: raw.length, dt, t0: times[0], hUnit: 's', vUnit: 'V', gain: 1, offset: 0, segments,
    sampleBytes: raw.BYTES_PER_ELEMENT, header: null,
    rawRange(start, end) {
      reads?.push([start, end]);
      return raw.subarray(start, end);
    },
  };
}

/** A tiled computed trace (dt 1, t0 0) whose tile cache holds `tiles` tiles. */
function tiledTrace(samples, { tileSize, tiles, calls = [], onUpdate } = {}) {
  const meta = { name: 'T', count: samples.length, dt: 1, t0: 0 };
  const plan = { keepFrom: 1, keepRaw: false, tileSize, cache: tiles * tileSize * samples.BYTES_PER_ELEMENT };
  const builder = createComputedTraceBuilder(meta, plan, { ArrayType: samples.constructor, onUpdate,
    async computeTile(i) {
      calls.push(i);
      return samples.slice(i * tileSize, (i + 1) * tileSize);
    },
  });
  builder.push(samples);
  return builder.finish();
}

/** An Fc whose budget allows only its smallest (tiled) plan: one tile. */
async function smallestFc(def, sources, options) {
  const { need } = await createFcTrace(def, sources, { ...options, budget: 1 });
  return createFcTrace(def, sources, { ...options, budget: need });
}

const counter = () => ({ raw: 0, envelope: 0, paneColumns: (r) => r.w,
  drawRaw() { this.raw++; }, drawEnvelope() { this.envelope++; } });
const rect = { x: 0, y: 0, w: 1000, h: 100 };
const vertical = { center: 0, perDiv: 1 };

test('Fc read sessions keep the two most recently used tiles', async () => {
  const tileSize = 8;
  const samples = Float64Array.from({ length: 64 }, (_, i) => i);
  const calls = [];
  const trace = tiledTrace(samples, { tileSize, tiles: 1, calls });
  trace.rawRange(7 * tileSize, 7 * tileSize + 1);
  await idle();
  calls.length = 0;
  const hold = new Map();
  for (const i of [0, 1, 0, 2, 0]) {
    const first = i * tileSize;
    sameValues(await trace.readRawRange(first, first + 1, { hold }), samples.subarray(first, first + 1));
  }
  assert.deepEqual(calls, [0, 1, 2]);
});

test('Fc tile recomputation reserves its work and retries after budget pressure', async () => {
  const tileSize = 8;
  const raw = Float64Array.from({ length: 64 }, (_, i) => i + 1);
  const C1 = source(raw);
  const def = { name: 'Fc1', op: 'invert', sources: ['C1'], params: {} };
  const sizing = { block: 4, tileSize };
  const range = await prepareFcRange(def, { C1 }, sizing);
  const workBytes = range.workBytes + tileSize * raw.BYTES_PER_ELEMENT;
  const workBudget = createBudget(workBytes);
  const fc = await smallestFc(def, { C1 }, { ...sizing, workBudget });
  const occupied = workBudget.reserve(workBytes);
  let failed;
  try {
    await fc.computeTile(0);
  } catch (error) {
    failed = error.key;
  }
  assert.equal(failed, BUDGET_KEY);
  assert.equal(fc.trace.rawRange(0, 1), null);
  await idle();
  workBudget.release(occupied);
  fc.trace.rawRange(0, 1);
  await idle();
  assert.equal(fc.trace.rawRange(0, 1, { fetch: false })[0], -1);
  assert.equal(workBudget.available, workBytes);
});

test('DAT export reserves the tile held across text chunks and releases it on close', async () => {
  const raw = new Float64Array(64).fill(1);
  const C1 = source(raw);
  const def = { name: 'Fc1', op: 'invert', sources: ['C1'], params: {} };
  const limit = 1 << 20;
  const workBudget = createBudget(limit);
  const { trace } = await smallestFc(def, { C1 }, { block: 4, tileSize: 8, workBudget });
  trace.rawRange(56, 57);
  await idle();
  const exporting = datChunks(trace, { linesPerChunk: 1 });
  assert.equal((await exporting.next()).value, '0 -1\r\n');
  assert.equal(workBudget.available, limit - trace.rawTiles.bytes);
  assert.equal(trace.rawRange(0, 1, { fetch: false }), null);
  assert.equal(trace.rawRange(56, 57, { fetch: false })[0], -1);
  await exporting.return();
  assert.equal(workBudget.available, limit);
});

test('Fc cache: chained Fcs and DAT export compute each tile once while a one-tile cache holds a view tile', async () => {
  // Many short segments per tile: each segment is a read of its own.
  const S = 40, P = 10, T = 64;
  const raw = Float64Array.from({ length: S * P }, (_, i) => (i % 13 === 0 ? NaN : Math.sin(i / 7)));
  const reads = [];
  const C1 = source(raw, { sizes: Array(S).fill(P), times: Array.from({ length: S }, (_, s) => s * 1e-3), reads });
  const options = { tileSize: T, block: 16 };
  const invert = { name: 'Fc1', op: 'invert', sources: ['C1'], params: {} };
  const resident = await createFcTrace(invert, { C1 }, options);
  const fc1 = await smallestFc(invert, { C1 }, options);
  assert.equal(fc1.trace.resident, false);
  assert.equal(fc1.trace.rawTiles.cacheBytes, fc1.trace.rawTiles.bytes);
  const tiles = Math.ceil(fc1.trace.count / T);
  const perTile = [];
  for (let i = 0; i < tiles; i++) {
    reads.length = 0;
    await fc1.computeTile(i);
    perTile.push(reads.length);
  }
  const once = perTile.reduce((a, b) => a + b, 0) - perTile[0]; // tile 0 is the view's
  assert.ok(perTile[1] > 4, `${perTile[1]} segment reads per tile`);
  fc1.trace.rawRange(0, 5);
  await idle();
  const viewTile = () => fc1.trace.rawRange(0, 1, { fetch: false }) !== null;
  assert.ok(viewTile());

  const square = { name: 'Fc2', op: 'square', sources: ['Fc1'], params: {} };
  reads.length = 0;
  const fc2 = await createFcTrace(square, { Fc1: fc1 }, options);
  assert.equal(reads.length, once, 'first pass of a chained Fc');
  const expected = await createFcTrace(square, { Fc1: resident }, options);
  sameValues(fc2.trace.rawRange(0, fc2.trace.count), expected.trace.rawRange(0, expected.trace.count));

  reads.length = 0;
  let text = '';
  for await (const chunk of datChunks(fc1.trace)) text += chunk;
  assert.equal(reads.length, once, 'DAT export');
  assert.equal(text, [...datChunks(resident.trace)].join(''));

  // Three levels, each tiled with a one-tile cache that holds a view tile.
  const lazy2 = await smallestFc(square, { Fc1: fc1 }, options);
  assert.equal(lazy2.trace.resident, false);
  lazy2.trace.rawRange(0, 5);
  await idle();
  reads.length = 0;
  const fc3 = await createFcTrace({ name: 'Fc3', op: 'absolute', sources: ['Fc2'], params: {} }, { Fc2: lazy2 }, options);
  assert.equal(reads.length, once, 'first pass over two tiled levels');
  sameValues(fc3.trace.rawRange(0, fc3.trace.count), expected.trace.rawRange(0, expected.trace.count));
  // A tile of a tiled chained Fc reads each source tile once.
  reads.length = 0;
  await lazy2.trace.readRawRange(2 * T, 3 * T);
  assert.equal(reads.length, perTile[2]);
  assert.ok(viewTile(), 'the view keeps its tile');
  // The pass holds up to two tiles of each tiled source in its work reservation.
  const range = await prepareFcRange(square, { Fc1: fc1 }, options);
  const plain = await prepareFcRange(square, { Fc1: resident }, options);
  assert.equal(range.workBytes - plain.workBytes, 2 * fc1.trace.rawTiles.bytes);
  for (const result of [resident, fc1, fc2, expected, lazy2, fc3]) result.dispose();
});

test('Fc cache: the drawings of one turn use at most the cached tiles; a refused turn settles', async () => {
  const T = 64;
  const samples = Float64Array.from({ length: 64 * T }, (_, i) => Math.sin(i / 100));
  const calls = [];
  let updates = 0;
  const fc = tiledTrace(samples, { tileSize: T, tiles: 3, calls, onUpdate: () => updates++ });
  const turn = () => [fc.rawRange(T - 2, T + 2), fc.rawRange(5 * T, 5 * T + 9), fc.rawRange(9 * T, 9 * T + 9)];
  assert.deepEqual(turn(), [null, null, null]);
  await idle();
  assert.deepEqual(calls, [0, 1, 5], 'the third drawing did not fit with the others');
  assert.equal(updates, 4, 'three tiles, then one more frame after the refusal');
  let drawn = turn();
  assert.ok(drawn[0] && drawn[1] && drawn[2] === null);
  await idle();
  assert.equal(updates, 5, 'this turn went differently (tiles cached): one more frame');
  turn();
  await idle();
  turn();
  await idle();
  assert.equal(updates, 5, 'settled');
  assert.deepEqual(calls, [0, 1, 5]);
  // Read-outs only use cached tiles and never take a turn's room.
  assert.equal(fc.rawRange(9 * T, 9 * T + 1, { fetch: false }), null);
  // A later turn with room fetches it.
  assert.equal(fc.rawRange(9 * T, 9 * T + 9), null);
  await idle();
  assert.deepEqual(calls, [0, 1, 5, 9]);
  sameValues(fc.rawRange(9 * T, 9 * T + 9), samples.subarray(9 * T, 9 * T + 9));
});

test('Fc cache: an XY pane drawn before a time pane settles when their tiles exceed the cache', async () => {
  const T = 64;
  const n = 64 * T;
  const samples = Float64Array.from({ length: n }, (_, i) => Math.sin(i / 97));
  const builder = createFloatTraceBuilder({ name: 'R', count: n, dt: 1, t0: 0 });
  builder.push(samples);
  const resident = builder.finish();
  for (const [keepPairs, timeAt] of [[true, 40 * T + 10], [true, 41 * T - 20], [false, 40 * T + 10]]) {
    const calls = [];
    let frames = 0, pending = false, live = true, kept = null, approximate = true;
    const renderer = counter();
    const xyWindow = { tStart: 0.5 * T, tEnd: 3.5 * T }; // tiles 0..3, the whole cache
    const timeView = { tStart: timeAt, tEnd: timeAt + 40 }; // raw zoom
    let fc;
    const frame = () => {
      frames++;
      renderer.raw = renderer.envelope = 0;
      // As xypane pairsOf: exact pairs are kept (keepPairs), approximate ones asked again.
      if (!(keepPairs && kept)) {
        const pair = xyPairs(fc, resident, xyWindow, 1e6);
        approximate = pair.approximate;
        if (!approximate) kept = pair;
      }
      drawTrace(renderer, rect, fc, timeView, vertical, [1, 0, 0, 1], null, new Map());
    };
    fc = tiledTrace(samples, { tileSize: T, tiles: 4, calls, onUpdate() {
      if (pending || !live) return;
      pending = true;
      setTimeout(() => { pending = false; frame(); }, 0);
    } });
    frame();
    for (let i = 0; i < 30; i++) await idle();
    live = false;
    assert.ok(frames <= 6, `${frames} frames`);
    assert.ok(calls.length <= 6, `${calls.length} tiles computed`);
    assert.equal(approximate, false, 'XY exact');
    if (keepPairs) {
      assert.equal(renderer.raw, 1, 'the time pane draws raw once XY keeps its pairs');
      sameValues(kept.xs, kept.ys);
    } else assert.equal(renderer.envelope, 1, 'XY takes the cache every frame: the time pane draws the pyramid');
  }
});

test('Fc cache: a tiled Fc with room for two tiles draws raw samples across a tile edge', async () => {
  const T = 256;
  const raw = Float64Array.from({ length: 24 * T }, (_, i) => Math.sin(i / 40));
  const C1 = source(raw, { dt: 1 });
  const invert = { name: 'Fc1', op: 'invert', sources: ['C1'], params: {} };
  const options = { tileSize: T, block: T };
  const { meta, ArrayType, checkpointBytes } = await prepareFcRange(invert, { C1 }, options);
  const slot = T * 8;
  const full = planFcMemory(meta, { budget: meta.count * 8, ArrayType, tileSize: T, checkpointBytes }); // tiled
  const base = full.bytes - full.cache;
  const view = { tStart: 5 * T - 30, tEnd: 5 * T + 30 }; // 60 samples on 1000 columns, tiles 4 and 5
  for (const [budget, tiles, drawsRaw] of [[base + slot, 1, false], [base + 2 * slot, 2, true], [base + 3 * slot, 3, true]]) {
    const plan = planFcMemory(meta, { budget, ArrayType, tileSize: T, checkpointBytes });
    assert.equal(plan.keepFrom, full.keepFrom);
    assert.equal(plan.cache, tiles * slot, `${tiles} tiles planned`);
    let fc = null;
    const renderer = counter();
    const draw = () => drawTrace(renderer, rect, fc.trace, view, vertical, [1, 0, 0, 1], null, new Map());
    fc = await createFcTrace(invert, { C1 }, { ...options, budget, onUpdate: () => setTimeout(draw, 0) });
    assert.equal(fc.trace.rawTiles.limit, tiles);
    draw();
    await idle();
    renderer.raw = renderer.envelope = 0;
    draw();
    assert.equal(renderer.raw, drawsRaw ? 1 : 0, `raw with ${tiles} tiles`);
    assert.equal(renderer.envelope, drawsRaw ? 0 : 1);
    fc.dispose();
  }
});

test('Fc cache: Fcs of a shared pool give idle tiles back, so only pyramids and one tile each limit them', async () => {
  const T = 1024; // a pyramid of two levels: one can be dropped
  const raw = Float64Array.from({ length: 30 * T }, (_, i) => Math.cos(i / 50));
  const C1 = source(raw, { dt: 1 });
  const options = { tileSize: T, block: T };
  const def = (n) => ({ name: `Fc${n}`, op: n % 2 ? 'invert' : 'square', sources: ['C1'], params: {} });
  const { meta, ArrayType, checkpointBytes } = await prepareFcRange(def(1), { C1 }, options);
  const slot = T * 8;
  const full = planFcMemory(meta, { budget: meta.count * 8, ArrayType, tileSize: T, checkpointBytes }); // tiled
  assert.equal(full.cache, 5 * slot);
  const base = full.bytes - full.cache;
  // Room for three pyramids with one tile each (no resident raw), and a little more.
  const limit = 3 * (base + slot) + slot / 2;
  async function fill(cacheBudget) {
    const pool = createBudget(limit);
    const fcs = [];
    for (let n = 1; ; n++) {
      const fc = await createFcTrace(def(n), { C1 }, { ...options, budget: pool, cacheBudget });
      if (fc.code) return { pool, fcs, refused: fc };
      assert.ok(pool.available >= 0);
      fcs.push(fc);
    }
  }
  const greedy = await fill(undefined);
  const lean = await fill(slot);
  assert.equal(greedy.fcs.length, 3);
  assert.equal(lean.fcs.length, 3);
  assert.ok(greedy.fcs.every((fc) => fc.plan.keepFrom === full.keepFrom), 'no coarser pyramid');
  assert.equal(greedy.fcs[0].plan.cache, 5 * slot);
  assert.ok(greedy.fcs.every((fc) => fc.trace.rawTiles.cacheBytes === slot), 'all down to one tile');
  assert.deepEqual(greedy.refused, lean.refused);
  for (const { pool, fcs } of [greedy, lean]) {
    for (const fc of fcs) fc.dispose();
    assert.equal(pool.available, limit);
  }

  // A cache in use keeps its tiles longer than an idle one as large; two tiles before one.
  const pool = createBudget(3 * base + 9 * slot);
  const a = await createFcTrace(def(1), { C1 }, { ...options, budget: pool });
  const b = await createFcTrace(def(2), { C1 }, { ...options, budget: pool });
  const tilesOf = (fc) => fc.trace.rawTiles.cacheBytes / slot;
  assert.deepEqual([tilesOf(a), tilesOf(b)], [5, 5]);
  b.trace.rawRange(0, 1);
  a.trace.rawRange(T, T + 1);
  await idle();
  const c = await createFcTrace(def(3), { C1 }, { ...options, budget: pool });
  assert.deepEqual([tilesOf(a), tilesOf(b), tilesOf(c)], [4, 3, 2]);
  assert.ok(a.trace.rawRange(T, T + 1, { fetch: false }), 'the tile used last stays');
  assert.equal(a.trace.rawTiles.limit, 4);
  for (const fc of [a, b, c]) fc.dispose();
  assert.equal(pool.available, 3 * base + 9 * slot);
});

test('Fc cache: a ±Infinity HORIZ_OFFSET reserves no overlay: no memory notice, finite totals', async () => {
  for (const t0 of [Infinity, -Infinity]) {
    for (const offset of [NaN, Infinity, -Infinity]) {
      const seq = buildTrc({ raw: Array.from({ length: 300 }, (_, i) => i % 50), segments: 3, t0, dt: 1e-6,
        trigTimes: [[0, -5e-4], [0.01, offset], [0.02, -4e-4]] });
      const plain = buildTrc({ raw: Array.from({ length: 300 }, (_, i) => i % 40), dt: 1e-6, t0: -5e-4 });
      const bytes = new Uint8Array(seq.length + plain.length);
      bytes.set(seq);
      bytes.set(plain, seq.length);
      const file = { slice: (a, b) => ({ arrayBuffer: async () => bytes.slice(a, b).buffer }) };
      const posted = [];
      const worker = { postMessage(m) {
        posted.push(m);
        const header = parseTrcHeader(bytes.subarray(m.offset, m.offset + m.size), m.size, { name: m.name });
        this.onmessage({ data: { id: m.id, type: 'done', header, pyramid: { levels: [], levelCount: 0, factor: 8 },
          raw: m.keepRaw ? new Int16Array(header.count) : null, segments: null, overlay: null } });
      }, terminate() {} };
      let notices = 0;
      const store = new TraceStore(file, { worker, onMemory: () => notices++ });
      await store.load({ offset: 0, size: seq.length }, 'C1');
      await store.load({ offset: seq.length, size: plain.length }, 'C2');
      assert.equal(notices, 0, `t0 ${t0}, offset ${offset}`);
      assert.deepEqual(posted.map((m) => m.keepRaw), [true, true]);
      assert.ok(Number.isFinite(store.pyramidUsed) && Number.isFinite(store.rawUsed));
      assert.equal(store.rawUsed, 1200);
      store.dispose();
    }
  }
});

test('FFT Average keeps a pyramid and replays cross-tile ranges and a short final tile', async () => {
  const size = 29;
  const sweep = Float64Array.from({ length: size }, (_, i) => Math.sin(i / 4));
  const raw = Float64Array.from({ length: 2 * size }, (_, i) => (i < size ? 1 : 3) * sweep[i % size]);
  const C1 = source(raw, { sizes: [size, size], times: [5, -3] });
  const def = { name: 'Fc1', op: 'fftAverage', sources: ['C1'], params: { window: 'hann' } };
  const budget = createBudget(2200);
  const result = await createFcTrace(def, { C1 }, { tileSize: 7, block: 4, budget });
  const { trace, plan } = result;
  assert.equal(trace.resident, false);
  assert.equal(plan.raw, 0);
  assert.equal(trace.count, 15);
  assert.equal(trace.rawRange(0, trace.count, { fetch: false }), null);
  const options = { window: 'hann', output: 'powerSpectrum' };
  const left = spectrum(raw.subarray(0, size), C1.dt, options).values;
  const right = spectrum(raw.subarray(size), C1.dt, options).values;
  const reference = left.map((sample, i) => 0.5 * sample + 0.5 * right[i]);
  sameValues(await trace.readRawRange(5, 10), reference.subarray(5, 10));
  sameValues(await trace.readRawRange(12, 15), reference.subarray(12, 15));
  sameValues(await result.computeTile(2), reference.subarray(14));
  const { factor, levels } = trace.pyramid;
  for (let level = trace.pyramid.keepFrom; level < levels.length; level++) {
    const span = factor ** level;
    for (let i = 0; i < levels[level].length / 2; i++) {
      const slice = reference.subarray(i * span, (i + 1) * span);
      assert.equal(levels[level][2 * i], Math.min(...slice));
      assert.equal(levels[level][2 * i + 1], Math.max(...slice));
    }
  }
  result.dispose();
  assert.equal(budget.available, 2200);
});

test('FFT tile readers share a producer, serialize distinct transforms and release work on abort', async () => {
  const raw = Float64Array.from({ length: 41 }, (_, i) => Math.sin(i));
  const base = source(raw);
  const reads = [];
  let gate = null;
  let active = 0, peak = 0;
  const C1 = { ...base, async readRawRange(first, end) {
    active++;
    peak = Math.max(active, peak);
    reads.push([first, end]);
    try {
      if (gate) await gate;
      return raw.subarray(first, end);
    } finally { active--; }
  } };
  const def = { name: 'Fc1', op: 'fft', sources: ['C1'], params: {} };
  const storage = createBudget(4096);
  const work = createBudget(1 << 20);
  const result = await createFcTrace(def, { C1 }, { tileSize: 7, block: 5, budget: storage, workBudget: work });
  const fullPassReads = reads.length;
  reads.length = 0;
  let release;
  gate = new Promise((resolve) => { release = resolve; });
  const ctl = createAbort();
  const a = result.trace.readRawRange(1, 3);
  const b = result.trace.readRawRange(2, 6);
  const c = result.trace.readRawRange(12, 13, { signal: ctl.signal });
  await settle();
  assert.equal(reads.length, 1);
  assert.ok(work.available < 1 << 20);
  release();
  gate = null;
  const expected = spectrum(raw, C1.dt).values;
  sameValues(await a, expected.subarray(1, 3));
  sameValues(await b, expected.subarray(2, 6));
  sameValues(await c, expected.subarray(12, 13));
  assert.equal(reads.length, fullPassReads * 2);
  assert.equal(peak, 1);
  assert.ok(reads.every(([first, end]) => end - first <= 5 && end <= raw.length));
  assert.equal(work.available, 1 << 20);

  gate = new Promise((resolve) => { release = resolve; });
  const cancelled = result.trace.readRawRange(16, 17);
  await settle();
  const wait = assert.rejects(() => cancelled, /aborted/);
  result.dispose();
  assert.ok(work.available < 1 << 20);
  release();
  await wait;
  assert.equal(work.available, 1 << 20);
  assert.equal(storage.available, 4096);
});

test('A cold FFT detail tile keeps the pyramid when work is held and retries once work frees', async () => {
  const raw = Float64Array.from({ length: 29 }, (_, i) => Math.sin(i));
  const C1 = source(raw);
  const budget = createBudget(1 << 20);
  const errors = [];
  const def = { name: 'Fc1', op: 'fft', sources: ['C1'], params: {} };
  const { trace, dispose } = await createFcTrace(def, { C1 }, { tileSize: 7, workBudget: budget,
    onReadError: (error) => errors.push(error.key) });
  const token = budget.reserve(budget.available);
  assert.equal(trace.rawRange(0, 2), null);
  await idle();
  assert.equal(trace.rawRange(0, 2), null);
  await idle();
  assert.deepEqual(errors, [BUDGET_KEY]);
  assert.ok(trace.pyramid.levelCount > 0);
  budget.release(token);
  assert.equal(trace.rawRange(0, 2), null);
  await idle();
  sameValues(trace.rawRange(0, 2), spectrum(raw, C1.dt).values.subarray(0, 2));
  dispose();
});

test('An FFT view joins an in-flight detail read when the view cache is full', async () => {
  const raw = Float64Array.from({ length: 41 }, (_, i) => Math.sin(i));
  const reads = [];
  const C1 = source(raw, { reads });
  const def = { name: 'Fc1', op: 'fft', sources: ['C1'] };
  const { trace, dispose } = await createFcTrace(def, { C1 }, { tileSize: 7, block: 5, cacheBudget: 56 });
  const readsPerTransform = reads.length;
  assert.equal(trace.rawTiles.limit, 1);
  trace.rawRange(0, 1);
  await idle();
  assert.ok(trace.rawRange(0, 1, { fetch: false }));
  reads.length = 0;
  const detail = trace.readRawRange(7, 8);
  trace.rawRange(7, 8);
  await idle();
  const values = spectrum(raw, C1.dt).values.subarray(7, 8);
  sameValues(await detail, values);
  sameValues(trace.rawRange(7, 8, { fetch: false }), values);
  assert.equal(reads.length, readsPerTransform);

  trace.rawRange(14, 15);
  const stillReading = trace.readRawRange(14, 15);
  trace.cancelPending();
  sameValues(await stillReading, spectrum(raw, C1.dt).values.subarray(14, 15));
  assert.ok(trace.rawRange(7, 8, { fetch: false }), 'the cancelled view did not replace its cache');
  dispose();
});
