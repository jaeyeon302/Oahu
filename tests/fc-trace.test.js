import { assert, test } from './harness.js';
import { createBudget, createRunner } from '../js/compute-jobs.js';
import { ERES_MODELS, createEresStream, getEresFilter } from '../js/eres.js';
import { isIndexedFc, isStreamFc, resultMeta, validateFcDefinition } from '../js/fc-model.js';
import { prepareFcRange } from '../js/fc-range.js';
import { createComputedTraceBuilder, createFcTrace, planFcMemory } from '../js/fc-trace.js';
import { createAbort } from '../js/range-decode.js';
import { valueAt } from '../js/scope.js';
import { TRACE_TILE_SAMPLES, TraceStore } from '../js/trace-store.js';
import { buildTrc } from './fixtures.js';
import { parseTrcHeader } from '../js/trc.js';

const definition = (op, params = {}, sources = ['C1'], name = 'Fc1') => ({ name, op, sources, params });
const lengths = [23, 36, 18];
const starts = [-2.17, 0.125, 7.28];

function synthetic(raw, { sizes = [raw.length], times = [0], dt = 0.29, vUnit = '',
  gain = 1, offset = 0, reads } = {}) {
  let first = 0;
  const segments = sizes.map((count, i) => {
    const part = { first, count, t0: times[i], triggerTime: 1 + i };
    first += count;
    return part;
  });
  assert.equal(first, raw.length);
  return { count: raw.length, dt, t0: times[0], hUnit: 's', vUnit, gain, offset, segments,
    sampleBytes: raw.BYTES_PER_ELEMENT,
    rawRange(start, end) {
      reads?.push([start, end]);
      return raw.subarray(start, end);
    },
  };
}

function bytesOf(array) {
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

test('Fc validation and computation agree that saved seconds-bin histograms are not time traces', async () => {
  const trace = synthetic(Float64Array.of(0, 2, 3, 0));
  trace.header = { header: { RECORD_TYPE_NAME: 'histogram' } };
  const def = definition('track', {}, ['F1']);
  const validation = validateFcDefinition(def, { traces: { F1: trace } });
  assert.equal(validation.errors[0]?.key, 'fc.domain');
  const error = await createFcTrace(def, { F1: trace }).then(() => null, (err) => err);
  assert.equal(error?.key, 'fc.domain');
});

function sameBits(actual, expected) {
  assert.equal(actual.constructor, expected.constructor);
  const left = bytesOf(actual), right = bytesOf(expected);
  assert.equal(left.length, right.length);
  for (let i = 0; i < left.length; i++) assert.equal(left[i], right[i], `byte ${i}`);
}

function tiledBudget(range, slots = 2, metadata = 0) {
  const { meta, ArrayType, tileSize, checkpointBytes, fields } = range;
  const channels = fields.length;
  const cacheBudget = slots * tileSize * ArrayType.BYTES_PER_ELEMENT * channels;
  const room = planFcMemory(meta, { ArrayType, tileSize, checkpointBytes, channels });
  return { budget: room.pyramid + checkpointBytes + cacheBudget + metadata, cacheBudget };
}

async function comparePassAndTiles(def, sources, options) {
  const range = await prepareFcRange(def, sources, options);
  let ready;
  const viewUpdated = new Promise((resolve) => { ready = resolve; });
  const firstPass = await createFcTrace(def, sources, { ...options, onUpdate: ready });
  const lazy = await createFcTrace(def, sources, { ...options, ...tiledBudget(range, 2, firstPass.plan.metadata) });
  let expected = firstPass.trace.rawRange(0, firstPass.trace.count, { fetch: false });
  const forced = def.op === 'eres' || isStreamFc(def.op) || isIndexedFc(def.op);
  if (forced) {
    expected = new range.ArrayType(range.meta.count);
    const checkpoints = new Float64Array(range.checkpointBytes / 8);
    for await (const { first, data } of range.firstPass(checkpoints)) expected.set(data.values, first);
    assert.equal(firstPass.plan.raw, 0);
    firstPass.trace.rawRange(0, 1);
    await viewUpdated;
  }
  assert.equal(firstPass.trace.resident, !forced);
  assert.equal(lazy.trace.resident, false);
  assert.equal(lazy.plan.checkpoints, range.checkpointBytes);
  // Out of order, ending with a repeated tile to catch checkpoint mutation.
  for (let i = Math.ceil(expected.length / range.tileSize) - 1; i >= 0; i--) {
    sameBits(await lazy.computeTile(i), expected.subarray(i * range.tileSize, (i + 1) * range.tileSize));
  }
  sameBits(await lazy.trace.readRawRange(0, expected.length), expected);
  return { firstPass, lazy, expected };
}

test('Fc tile replay matches packed first-pass samples for arithmetic, two-source interpolation and streams', async () => {
  const sequence = { sizes: lengths, times: starts };
  const values = Array.from({ length: 77 }, (_, i) =>
    i % 9 === 0 ? NaN : i % 7 === 0 ? -0 : Math.sin(i) + i / 137);
  const codes = Array.from({ length: 77 }, (_, i) => (i * 37) % 251 - 125);
  const settings = [
    ...['absolute', 'invert', 'reciprocal', 'square', 'sqrt', 'exp', 'exp10', 'ln', 'log10']
      .map((op) => [op, {}]),
    ['rescale', { multiplier: -1.47, adder: 0.21 }],
    ['derivative', {}],
    ['integral', { multiplier: -0.375, adder: 0.625, start: -0.257, printedFormula: true }],
    ['fir', { b: [0.4, 0.25, -0.5, 0.17] }],
    ['iir', { b: [0.6, -0.2, 0.3], a: [2, 0.1, -0.5] }],
    ['iir', { sections: [{ b: [1.1, 0.2], a: [1, 0.34] }, { b: [0.9], a: [1, -0.4, 0.1] }] }],
    ...ERES_MODELS.map((model) => ['eres', { bits: 1.5, model }]),
    ['zoom', {}], ['deskew', { seconds: 1.2 }], ['segment', { index: 1 }],
    ['sparse', { factor: 2, phase: 1 }], ['interpolate', { factor: 3, method: 'quadratic' }],
    ['interpolate', { factor: 2, method: 'sinc' }], ['sinx', {}],
  ];
  for (const Type of [Float32Array, Float64Array, Int8Array, Int16Array]) {
    const integer = Type === Int8Array || Type === Int16Array;
    const input = Type.from(integer ? codes : values);
    const C1 = synthetic(input, { ...sequence, gain: integer ? -0.125 : 1, offset: integer ? 0.375 : 0 });
    const C2 = synthetic(Float32Array.from(values, (v) => v * 1.54), {
      sizes: lengths, dt: 0.24, times: starts.map((t) => t + 0.07),
    });
    const floatType = Type === Float32Array ? Float32Array : Float64Array;
    const cases = settings.concat(['sum', 'difference', 'product', 'ratio'].map((op) => [op, { pairing: 'byIndex' }, ['C1', 'C2']]));
    const reference = createRunner({ block: 13, readSource: (name) => {
      const trace = { C1, C2 }[name];
      return { ...trace, read(first, count) {
        return Float64Array.from(trace.rawRange(first, first + count), (v) => trace.gain * v - trace.offset);
      } };
    } });
    for (const [op, params, sources] of cases) {
      const def = definition(op, params, sources);
      const { firstPass, lazy, expected } = await comparePassAndTiles(def, { C1, C2 }, { tileSize: 7, block: 4, floatType });
      if (op === 'eres' && !integer) {
        const want = floatType.from(C1.segments.flatMap(({ first, count }) =>
          [...createEresStream(params.bits, params.model).push(input.subarray(first, first + count))]));
        for (let i = 0; i < want.length; i++) assert.equal(expected[i], want[i], `ERES sample ${i}`);
      } else if (op !== 'eres') {
        const standard = await reference.submit({ id: def.name, generation: 1, kind: 'fc', spec: { definition: def } });
        const want = expected.constructor.from(standard.blocks.flatMap((b) => [...b.values]));
        // Some kernels produce different NaN payloads in JIT code. Compare those as gaps;
        // the byte-for-byte comparison above applies to Fc storage and replay.
        for (let i = 0; i < want.length; i++) assert.equal(expected[i], want[i], `${op} sample ${i}`);
      }
      firstPass.dispose();
      lazy.dispose();
    }
  }
});

test('Fc tile reads only its required range and causal history', async () => {
  const samples = Float64Array.from({ length: 77 }, (_, i) => Math.sin(i));
  const reads = [];
  const C1 = synthetic(samples, { reads });
  const cases = [
    ['rescale', {}, [21, 28]],
    ['derivative', {}, [21, 29]],
    ['eres', { bits: 1, model: 'gaussian-v1' }, [21, 32]],
    ['fir', { b: [0.27, 0.21, 0.3, 0.22] }, [21, 28]],
    ['integral', {}, [21, 28]],
    ['iir', { b: [1, 0.5], a: [1, -0.4] }, [21, 28]],
  ];
  for (const [op, params, bounds] of cases) {
    const result = await createFcTrace(definition(op, params), { C1 }, { tileSize: 7, block: 7 });
    reads.length = 0;
    await result.computeTile(3);
    assert.deepEqual(reads, [bounds], op);
  }

  const left = [], right = [];
  const def = definition('sum', {}, ['C1', 'C2']);
  const result = await createFcTrace(def, {
    C1: synthetic(samples, { dt: 0.5, reads: left }),
    C2: synthetic(samples, { dt: 0.25, times: [0.125], reads: right }),
  }, { tileSize: 3, block: 3 });
  left.length = right.length = 0;
  await result.computeTile(2);
  assert.deepEqual(left, [[7, 10]]);
  assert.deepEqual(right, [[13, 17], [17, 19]]);
});

test('Fc FIR replay preserves delay when a previous input caused an overflow reset', async () => {
  const input = Float64Array.from({ length: 35 }, (_, i) => i === 4 || i === 5 ? 1 : 0);
  const C1 = synthetic(input);
  const def = definition('fir', { b: [1e308, 1e308, 2] });
  const { expected } = await comparePassAndTiles(def, { C1 }, { tileSize: 7, block: 4 });
  assert.equal(expected[5], NaN);
  assert.equal(expected[7], 0);
});

test('Fc Int16 ERES honours segment grids, model taps, calibration and half-code accuracy', async () => {
  for (const Type of [Int8Array, Int16Array]) {
    const min = Type === Int8Array ? -128 : -32768;
    const max = -min - 1;
    const scale = Type === Int8Array ? 256 : 1;
    const raw = Type.from({ length: 77 }, (_, i) => i < 10 ? max : i > 66 ? min : min + (i * 349) % (max - min + 1));
    const source = synthetic(raw, { sizes: lengths, times: starts, gain: -0.003, offset: 0.19 });
    for (const model of ERES_MODELS) {
      const bits = 1.5;
      const def = definition('eres', { bits, model });
      const { firstPass: { trace }, expected } = await comparePassAndTiles(def, { C1: source }, { tileSize: 7, block: 3 });
      const reference = resultMeta(def, { traces: { C1: source } });
      assert.equal(trace.count, reference.count);
      assert.equal(trace.t0, reference.t0);
      assert.deepEqual(trace.segments.parts.map(({ first, count, t0 }) => ({ first, count, t0 })), reference.segments);
      assert.equal(trace.gain, source.gain / scale);
      assert.equal(trace.offset, source.offset);
      assert.ok(expected instanceof Int16Array);
      const { trimSamples } = getEresFilter(bits, model);
      for (const [s, part] of source.segments.entries()) {
        const codes = raw.subarray(part.first, part.first + part.count);
        const floats = createEresStream(bits, model).push(Float64Array.from(codes, (v) => v * scale));
        const physical = createEresStream(bits, model).push(Float64Array.from(codes, (v) => source.gain * v - source.offset));
        const start = reference.segments[s].first;
        assert.equal(floats.length, part.count - trimSamples);
        for (let i = 0; i < floats.length; i++) {
          const code = expected[start + i];
          assert.ok(Math.abs(code - floats[i]) <= 0.5);
          assert.ok(code >= Math.min(...codes) * scale && code <= Math.max(...codes) * scale);
          assert.ok(Math.abs(trace.gain * code - trace.offset - physical[i]) <= Math.abs(trace.gain) / 2 + 2e-12);
        }
      }
      assert.equal(expected[0], scale * max);
      assert.equal(valueAt(trace, trace.t0), trace.gain * expected[0] - trace.offset);
    }
  }
});

test('Fc chained stateful traces replay across differently sized source and output tiles', async () => {
  const first = definition('integral');
  const second = definition('iir', { sections: [{ b: [0.5, 0.8], a: [1, -0.4] }] }, ['Fc1'], 'Fc2');
  const raw = Float64Array.from({ length: 77 }, (_, i) => i % 17 === 0 ? NaN : Math.sin(i));
  const sources = { C1: synthetic(raw, { sizes: lengths, times: starts }) };
  const a = await comparePassAndTiles(first, sources, { tileSize: 7, block: 4 });
  const b = await comparePassAndTiles(second, { Fc1: a.lazy }, { tileSize: 11, block: 5 });
  const reference = await createFcTrace(second, { Fc1: a.firstPass }, { tileSize: 9, block: 6 });
  sameBits(b.expected, await reference.trace.readRawRange(0, reference.trace.count));
  assert.ok(a.lazy.plan.checkpoints > 0 && b.lazy.plan.checkpoints > 0);
});

test('Fc default million-sample tiles bridge a real cache boundary in Int16', async () => {
  const size = TRACE_TILE_SAMPLES;
  const raw = Int8Array.from({ length: size + 35 }, (_, i) => i % 71 - 34);
  const def = definition('eres', { bits: 0.5 });
  const resident = planFcMemory({ count: size + 33 }, { ArrayType: Int16Array });
  const result = await createFcTrace(def, { C1: synthetic(raw) }, { budget: resident.bytes - 1 });
  const { trace } = result;
  assert.equal(trace.rawTiles.size, size);
  assert.equal(trace.rawRange(size - 2, size + 2, { fetch: false }), null);
  const samples = await trace.readRawRange(size - 2, size + 2);
  sameBits(samples, Int16Array.from(samples, (_, i) => (raw[size - 2 + i] + raw[size - 1 + i]) * 128));
  assert.ok(trace.rawTiles.cache.size <= 2);
  result.dispose();
});

test('Fc pyramids agree with brute-force min/max including NaNs and discarded raw', async () => {
  const raw = Float32Array.from({ length: 9009 }, (_, i) =>
    i < 1024 || i % 13 === 0 ? NaN : 1 + Math.sin(i));
  const def = definition('invert');
  const sources = { C1: synthetic(raw) };
  const options = { tileSize: 17, block: 5, floatType: Float32Array };
  const range = await prepareFcRange(def, sources, options);
  const { trace, plan } = await createFcTrace(def, sources, { ...options, ...tiledBudget(range) });
  assert.equal(trace.rawRange(0, 1, { fetch: false }), null);
  assert.equal(plan.raw, 0);
  const { levels, levelCount, factor, keepFrom } = trace.pyramid;
  assert.ok(levelCount > 1);
  for (let k = keepFrom; k <= levelCount; k++) {
    const level = levels[k];
    for (let q = 0; q < level.length / 2; q++) {
      const values = Array.from(raw.subarray(q * factor ** k, (q + 1) * factor ** k), (v) => -v)
        .filter(Number.isFinite);
      assert.equal(level[2 * q], Math.min(...values));
      assert.equal(level[2 * q + 1], Math.max(...values));
    }
  }
});

test('Fc non-local outputs use the existing kernels and FFT replays tiles', async () => {
  const raw = Float64Array.from({ length: 96 }, (_, i) => Math.sin(i / 5));
  const C1 = synthetic(raw, { sizes: [32, 32, 32], times: [0, 0, 0] });
  const cases = [
    ['fft', {}], ['fftAverage', {}],
    ['track', { param: 'period' }], ['trend', { param: 'max', values: 2 }],
  ];
  const runner = createRunner({ block: 7, readSource: () => ({ ...C1,
    read: (first, count) => C1.rawRange(first, first + count) }) });
  for (const [op, params, sources] of cases) {
    const def = definition(op, params, sources);
    const result = await createFcTrace(def, { C1 }, { tileSize: 9, block: 5 });
    const fft = op === 'fft' || op === 'fftAverage';
    assert.equal(Boolean(result.computeTile), fft);
    assert.equal(result.plan.cache > 0, fft);
    if (op === 'trend') assert.deepEqual(result.info, { kind: 'truncated', total: 3, shown: 2 });
    const reference = await runner.submit({ id: def.name, generation: 1, kind: 'fc', spec: { definition: def } });
    for (const [key, trace] of Object.entries(result.channels)) {
      assert.equal(trace.resident, !fft);
      const expected = reference.blocks.flatMap((b) => [...b[key]]);
      const actual = await trace.readRawRange(0, trace.count);
      assert.equal(actual.length, expected.length);
      for (let i = 0; i < expected.length; i++) assert.equal(actual[i], expected[i], `${op} sample ${i}`);
    }
    const rejected = await createFcTrace(def, { C1 }, { budget: 1, tileSize: 9 });
    assert.equal(rejected.code, 'fc.memory');
    result.dispose();
  }
});

test('Fc complex pointwise tiles and a downstream magnitude match the first pass', async () => {
  const raw = Float64Array.from({ length: 77 }, (_, i) => i % 9 === 0 ? NaN : Math.sin(i));
  const C1 = synthetic(raw, { sizes: lengths, times: starts });
  const C2 = synthetic(raw, { sizes: lengths, times: starts.map((t) => t - 0.1) });
  const def = definition('phaseShift', { degrees: 35 }, ['C1', 'C2']);
  const sources = { C1, C2 };
  const options = { tileSize: 7, block: 3 };
  const range = await prepareFcRange(def, sources, options);
  const base = await createFcTrace(def, sources, options);
  const tiled = await createFcTrace(def, sources, { ...options, ...tiledBudget(range, 2, base.plan.metadata) });
  assert.equal(base.trace.resident, false);
  assert.equal(tiled.trace.resident, false);
  const expected = { real: new Float64Array(range.meta.count), imaginary: new Float64Array(range.meta.count) };
  for await (const { first, data } of range.firstPass()) {
    for (const key of range.fields) expected[key].set(data[key], first);
  }
  const tile = await tiled.computeTile(2);
  for (const [key, channel] of Object.entries(tiled.channels)) {
    sameBits(tile[key], expected[key].subarray(14, 21));
    sameBits(await channel.readRawRange(0, channel.count), expected[key]);
  }
  const magnitude = definition('spack', {}, ['Fc1'], 'Fc2');
  const { firstPass, lazy, expected: magnitudes } =
    await comparePassAndTiles(magnitude, { Fc1: tiled }, { tileSize: 9, block: 4 });
  sameBits(magnitudes, Float64Array.from(expected.real, (re, i) => {
    const value = Math.hypot(re, expected.imaginary[i]);
    return Number.isFinite(value) ? value : NaN;
  }));
  for (const result of [firstPass, lazy, base, tiled]) result.dispose();
});

test('Fc plans enforce retained memory and release shared storage after failure or disposal', async () => {
  const raw = Float32Array.from({ length: 203 }, (_, i) => i % 11);
  const C1 = synthetic(raw);
  const def = definition('integral');
  const options = { tileSize: 7, floatType: Float32Array };
  const range = await prepareFcRange(def, { C1 }, options);
  const { meta, checkpointBytes, tileSize, ArrayType } = range;
  const planOptions = { checkpointBytes, tileSize, ArrayType, cacheBudget: 56 };
  const error = planFcMemory(meta, { ...planOptions, budget: 0 });
  assert.deepEqual(error, { code: 'fc.memory', need: checkpointBytes + 26 * 16 + 56, available: 0 });
  const edge = planFcMemory(meta, { ...planOptions, budget: error.need });
  assert.equal(edge.bytes, error.need);
  assert.equal(edge.cache, 56);
  assert.equal(edge.keepRaw, false);
  assert.deepEqual(planFcMemory(meta, { ...planOptions, budget: edge.bytes - 1 }),
    { code: 'fc.memory', need: edge.bytes, available: edge.bytes - 1 });
  assert.equal(planFcMemory(meta).tileSize, TRACE_TILE_SAMPLES);
  const pool = createBudget(edge.bytes);
  const first = await createFcTrace(def, { C1 }, { ...options, budget: pool });
  assert.equal(pool.available, 0);
  assert.equal(first.plan.pyramid, first.trace.pyramid.levels[1].byteLength);
  assert.equal((await createFcTrace(def, { C1 }, { ...options, budget: pool })).code, 'fc.memory');
  first.dispose();
  first.dispose();
  assert.equal(pool.available, edge.bytes);
  await assert.rejects(() => createFcTrace(def, { C1: { ...C1, rawRange() { throw new Error('read failed'); } } },
    { ...options, budget: pool }), /read failed/);
  assert.equal(pool.available, edge.bytes);
});

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

const settle = async (n = 50) => { for (let i = 0; i < n; i++) await null; };

test('Fc tile LRU deduplicates requests, refreshes hits and bounds cache bytes', async () => {
  const raw = Float32Array.from({ length: 29 }, (_, i) => i);
  const meta = { count: raw.length, dt: 1, t0: 0 };
  // Two tiles of 20 bytes for the view.
  const plan = { keepFrom: 1, keepRaw: false, tileSize: 5, cache: 40 };
  const calls = [];
  let updates = 0;
  const builder = createComputedTraceBuilder(meta, plan, { ArrayType: Float32Array,
    onUpdate() { updates++; },
    async computeTile(i) { calls.push(i); return raw.subarray(i * 5, (i + 1) * 5); },
  });
  builder.push(raw.subarray(0, 11));
  builder.push(raw.subarray(11));
  const trace = builder.finish();
  assert.equal(trace.rawTiles.limit, 2);
  assert.equal(trace.rawTiles.cacheBytes, 40);
  assert.equal(trace.rawRange(0, 2, { fetch: false }), null);
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(trace.rawRange(0, 2), null);
  assert.equal(trace.rawRange(1, 3), null);
  await settle();
  assert.deepEqual(calls, [0]);
  assert.equal(updates, 1);
  assert.equal(trace.rawRange(4, 6), null);
  await settle();
  sameBits(trace.rawRange(3, 8, { fetch: false }), raw.subarray(3, 8));
  assert.equal(trace.rawRange(0, 11), null, 'three tiles: more than one drawing reads');
  trace.rawRange(0, 1, { fetch: false });
  assert.deepEqual([...trace.rawTiles.cache.keys()], [1, 0]);
  trace.rawRange(10, 11);
  await settle();
  assert.deepEqual([...trace.rawTiles.cache.keys()], [0, 2]);
  assert.equal(updates, 3);
  assert.equal([...trace.rawTiles.cache.values()].reduce((n, tile) => n + tile.values.buffer.byteLength, 0), 40);
  // Awaited reads use cached tiles as they are and compute the others without caching them.
  sameBits(await trace.readRawRange(4, 29), raw.subarray(4));
  assert.deepEqual(calls, [0, 1, 2, 1, 3, 4, 5]);
  assert.deepEqual([...trace.rawTiles.cache.keys()], [0, 2]);
  assert.equal(updates, 3);
  sameBits(await trace.readRawRange(26, 28), raw.subarray(26, 28));
  assert.equal(calls.length, 8, 'no room left by the view: not kept');
  // A read session (hold) keeps the tiles it used last, whatever the view holds.
  const hold = new Map();
  sameBits(await trace.readRawRange(22, 27, { hold }), raw.subarray(22, 27));
  sameBits(await trace.readRawRange(20, 29, { hold }), raw.subarray(20, 29));
  sameBits(await trace.readRawRange(10, 12, { hold }), raw.subarray(10, 12));
  assert.deepEqual(calls.slice(8), [4, 5]);
  assert.deepEqual([...trace.rawTiles.cache.keys()], [0, 2]);
  assert.equal(updates, 3);
});

test('Fc tile cancellation suppresses delivery and a read error is reported once without retry', async () => {
  const raw = new Float32Array(29);
  const meta = { count: raw.length, dt: 1, t0: 0 };
  const plan = { keepFrom: 1, keepRaw: false, tileSize: 5, cache: 60 };
  const ready = deferred();
  const release = deferred();
  const errors = [];
  const calls = [];
  let updates = 0;
  const builder = createComputedTraceBuilder(meta, plan, { ArrayType: Float32Array,
    onReadError: (error) => errors.push(error.message), onUpdate() { updates++; },
    async computeTile(i, signal) {
      calls.push(i);
      if (i === 0 && calls.length === 1) {
        ready.resolve(signal);
        await release.promise;
      }
      if (i === 1 || i === 2) throw new Error(`tile ${i} failed`);
      return raw.slice(i * 5, (i + 1) * 5);
    },
  });
  builder.push(raw);
  const trace = builder.finish();
  const controller = createAbort();
  assert.equal(trace.rawRange(0, 1, { signal: controller.signal }), null);
  const tileSignal = await ready.promise;
  controller.abort();
  release.resolve();
  await settle();
  assert.equal(tileSignal.aborted, true);
  assert.equal(updates, 0);
  assert.equal(trace.rawRange(0, 1, { fetch: false }), null);
  assert.equal(errors.length, 0);
  trace.rawRange(0, 1);
  await settle();
  assert.equal(updates, 1);
  for (let i = 0; i < 5; i++) assert.equal(trace.rawRange(5, 15), null);
  await settle();
  assert.deepEqual(calls, [0, 0, 1, 2]);
  assert.deepEqual(errors, ['tile 1 failed']);
  assert.equal(updates, 1);
  // An awaited read reports its failure to its caller only, and its abort ends it.
  await assert.rejects(() => trace.readRawRange(5, 11), /tile 1 failed/);
  const stop = createAbort();
  stop.abort();
  await assert.rejects(() => trace.readRawRange(20, 21, { signal: stop.signal }), /aborted/);
  assert.deepEqual(errors, ['tile 1 failed']);
  assert.equal(updates, 1);
});

test('Fc consumes exact stored-code ranges from a nonresident loaded trace', async () => {
  const codes = Int16Array.from({ length: 71 }, (_, i) => i % 41 - 20);
  const bytes = buildTrc({ raw: codes, dt: 0.25, gain: 0.5, offset: 1 });
  const reads = [];
  const file = { slice(start, end) { return { async arrayBuffer() {
    reads.push([start, end]);
    return bytes.slice(start, end).buffer;
  } }; } };
  const worker = { postMessage({ id }) {
    const header = parseTrcHeader(bytes, bytes.length);
    this.onmessage({ data: { id, type: 'done', header, pyramid: { levels: [] } } });
  }, terminate() {} };
  const store = new TraceStore(file, { worker });
  const trace = await store.load({ offset: 0, size: bytes.length }, 'C1');
  assert.equal(trace.resident, false);
  const result = await createFcTrace(definition('invert'), { C1: trace }, { tileSize: 7, block: 7 });
  reads.length = 0;
  const tile = await result.computeTile(3);
  const a = trace.header.dataStart + 21 * 2;
  assert.deepEqual(reads, [[a, a + 14]]);
  sameBits(tile, Float64Array.from(codes.subarray(21, 28), (v) => -(v * 0.5 - 1)));
  store.dispose();
});
