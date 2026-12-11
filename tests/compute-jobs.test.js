import { assert, test } from './harness.js';
import { buildTrc } from './fixtures.js';
import { fromBytes } from '../js/lnb.js';
import { parseTrcHeader } from '../js/trc.js';
import { BIN_CAP_KEY, BUDGET_KEY, EDGE_CAP_KEY, createBudget, createRunner, reservation, sourceFromResult } from '../js/compute-jobs.js';
import { HISTICON_BYTES } from '../js/histicon.js';
import { createMeasurementAccumulator, thdBytes } from '../js/measure.js';
import { createEdgeAccumulator, createLevelAccumulator, measureEdgePair } from '../js/measure-edges.js';
import { createEresStream } from '../js/eres.js';
import { parseFcs, resultMeta } from '../js/fc-model.js';
import { spectrum, spectrumBytes } from '../js/fft.js';
import * as fn from '../js/functions.js';

const measureJob = (id, source, spec, generation = 1) => ({ id, generation, kind: 'measure', spec: { source, ...spec } });
const definition = (op, sources, params = {}, name = 'Fc1') => ({ name, op, sources, params });
const fcJob = (def, spec, generation = 1) =>
  ({ id: def.name, generation, kind: 'fc', spec: { definition: def, ...spec } });
const source = (values, meta) => {
  const samples = Float64Array.from(values);
  return { count: samples.length, dt: 1, t0: 0, hUnit: 's', vUnit: 'V', ...meta,
    read: (first, count) => samples.subarray(first, first + count) };
};
const flatten = (result, key = 'values') => result.blocks.flatMap((block) => [...block[key]]);
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

function exact(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) assert.equal(actual[i], expected[i], 'sample ' + i);
}

async function failure(promise, field, expected) {
  const error = await promise.then(() => null, (error) => error);
  assert.ok(error, 'expected rejection');
  assert.equal(error[field], expected);
  return error;
}

test('TRC measurement runs both passes on the valid gate and agrees with direct kernels', async () => {
  const raw = range(80, (i) => i % 12 < 6 ? -20 : 40);
  raw[55] = 127;
  const trc = buildTrc({ raw, word: false, gain: 0.25, offset: 0.125,
    dt: 0.25, segments: 2, trigTimes: [[1, -7], [3, 9]] });
  const desc = new DataView(trc.buffer, 11);
  desc.setInt32(124, 3, true);
  desc.setInt32(128, 32, true);
  const header = parseTrcHeader(trc, trc.length);
  const levels = { clipRange: { min: -128, max: 127 } };
  const edges = { profile: 'wavesurfer', aggregation: 'last', retainEvents: true };
  const thd = { frequency: 0.3, harmonics: 4, window: 'rectangular' };
  const codes = Int8Array.from(raw.slice(43, 68));
  const values = Float64Array.from(codes, (x) => header.gain * x - header.offset);
  const t0 = 9.75;
  const directStats = createMeasurementAccumulator({ step: 0.25, origin: t0,
    thd: { ...thd, sampleCount: codes.length } });
  directStats.push(values, { clipped: true });
  const directLevels = createLevelAccumulator(levels);
  directLevels.push(values, { codes });
  const levelResult = directLevels.result();
  const directEdges = createEdgeAccumulator(levelResult, { ...edges, dt: 0.25, t0 });
  directEdges.push(values, { codes });

  for (const block of [1, 7, 37]) {
    const trace = { source: fromBytes(trc), entry: { offset: 0 }, header };
    const runner = createRunner({ readSource: () => trace, block });
    const result = await runner.submit(measureJob('P1', 'C1',
      { range: { segment: 1, first: 0, count: 28 }, levels, edges, thd }));
    assert.deepEqual(result.segments, [{ segment: 1, first: 43, measurements: directStats.result(),
      levels: levelResult, edges: directEdges.result() }]);
  }
});

test('pointwise, causal streams and interpolation are independent of block size', async () => {
  const values = Float64Array.from(range(19, (i) => i === 8 ? NaN : Math.sin(i)));
  const trace = source(values, { dt: 0.2, t0: -1 });
  const sections = [{ b: [0.2, 0.3], a: [1, -0.25] }, { b: [1, -0.125], a: [1] }];
  const integral = { multiplier: 2, adder: 5, start: -0.6 };
  const cases = [
    [definition('rescale', ['C1'], { multiplier: 2, adder: 5 }),
      fn.pointwise('rescale', values, null, { multiplier: 2, adder: 5 })],
    [definition('integral', ['C1'], integral), fn.integralChunk(values.subarray(2), trace.dt, integral).values],
    [definition('derivative', ['C1']), fn.derivativeChunk(values, trace.dt).values],
    [definition('iir', ['C1'], { sections }),
      sections.reduce((v, s) => fn.filterChunk(v, s).values, values)],
    [definition('eres', ['C1'], { bits: 1 }), createEresStream(1).push(values)],
    [definition('sparse', ['C1'], { factor: 3, phase: 2 }),
      fn.sparseChunk({ ...trace, samples: values }, 3, 2).values],
    ...['linear', 'quadratic', 'sinc'].map((method) => [definition('interpolate', ['C1'], { method, factor: 3 }),
      fn.interpolateChunk({ ...trace, samples: values }, { method, factor: 3 }).values]),
  ];
  for (const block of [1, 5, 32]) {
    const runner = createRunner({ readSource: () => trace, block });
    for (const [def, expected] of cases) {
      const result = await runner.submit(fcJob(def));
      exact(flatten(result), expected);
      result.blocks.forEach((chunk, i) => {
        assert.equal(chunk.index, i);
        assert.ok(chunk.values.length <= block);
      });
    }
  }
});

test('legacy ERES sessions use the Gaussian model across block boundaries', async () => {
  const values = Float64Array.from({ length: 61 }, (_, i) => i === 17 ? 1 : 0);
  const trace = source(values);
  const [recipe] = parseFcs({
    version: 1, defs: [definition('eres', ['C1'], { bits: 2 })],
  }, { traces: { C1: trace } }).defs;
  assert.equal(recipe.params.model, 'gaussian-v1');
  const runner = createRunner({ readSource: () => trace, block: 11 });
  exact(flatten(await runner.submit(fcJob(recipe))), createEresStream(2, recipe.params.model).push(values));
});

test('binary jobs align different sample grids and keep second-source reads bounded', async () => {
  const left = source(range(13, (i) => i * 2), { dt: 0.37, t0: -0.4 });
  const right = source(range(801, (i) => i / 13), { dt: 0.005, t0: -0.011 });
  const pair = fn.alignChunks({ ...left, samples: left.read(0, left.count) },
    { ...right, samples: right.read(0, right.count) });
  const expected = fn.pointwise('difference', pair.left, pair.right);
  for (const block of [1, 4, 17]) {
    const runner = createRunner({ block, readSource: (name) => name === 'C1' ? left : {
      ...right, read(first, count) {
        assert.ok(count <= block + 1, 'bounded interpolation halo');
        return right.read(first, count);
      },
    } });
    const result = await runner.submit(fcJob(definition('difference', ['C1', 'C2'])));
    assert.equal(result.t0, pair.t0);
    exact(flatten(result), expected);
  }
});

test('sequence Fc jobs reset state and can feed envelope and complex Fc results back to the runner', async () => {
  const a = source([1, 3, 5, 7, 9, 10, 6, 4, 2], {
    segments: [{ count: 5, t0: 0 }, { count: 4, t0: 1 }],
  });
  const b = source(range(9, (i) => (i + 1) / 2), { segments: a.segments });
  const cached = new Map();
  const runner = createRunner({ block: 2, readSource: (name) =>
    cached.has(name) ? sourceFromResult(cached.get(name)) : { A: a, B: b }[name] });
  const der = await runner.submit(fcJob(definition('derivative', ['A'])));
  assert.deepEqual(der.segments, [{ first: 0, count: 4, t0: 0 }, { first: 4, count: 3, t0: 1 }]);
  exact(flatten(der), [2, 2, 2, 2, -4, -2, -2]);
  assert.deepEqual(der.blocks.map(({ segment, first }) => [segment, first]), [[0, 0], [0, 2], [1, 4], [1, 6]]);

  const env = await runner.submit(fcJob(definition('envelope', ['A'], { sweeps: 2 })));
  cached.set('Fc1', env);
  const zoom = await runner.submit(fcJob(definition('zoom', ['Fc1'], {}, 'Fc2')));
  exact(flatten(zoom, 'low'), [3, 5, 4, 2]);
  exact(flatten(zoom, 'high'), [10, 6, 7, 9]);

  const phase = await runner.submit(fcJob(definition('phaseShift', ['A', 'B'],
    { degrees: 37, pairing: 'byIndex' }, 'Fc3')));
  cached.set('Fc3', phase);
  const mag = await runner.submit(fcJob(definition('spack', ['Fc3'], {}, 'Fc4')));
  exact(flatten(mag), fn.complexMagnitude(flatten(phase, 'real'), flatten(phase, 'imaginary')));
});

test('FFT, correlation and sequence reducers agree with prototype results', async () => {
  const values = Float64Array.from([1, 0, -1, 0, 4, 2, 1, 0]);
  const trace = source(values, { segments: [{ count: 4, t0: 0 }, { count: 4, t0: 1 }] });
  for (const block of [1, 3, 19]) {
    const runner = createRunner({ block, readSource: () => trace });
    const fft = await runner.submit(fcJob(definition('fft', ['C1'], { segment: 1, length: 7 })));
    const expected = spectrum(values.subarray(4), 1, { length: 7 });
    assert.equal(fft.dt, expected.dt);
    exact(flatten(fft), expected.values);
    const settings = { output: 'powerDensity', sweeps: 2 };
    const avg = await runner.submit(fcJob(definition('fftAverage', ['C1'], settings)));
    const first = fn.averageSweep(spectrum(values.subarray(0, 4), 1, settings).values, settings);
    exact(flatten(avg), fn.averageSweep(spectrum(values.subarray(4), 1, settings).values, settings, first).values);
    const hist = { min: -1, max: 4, bins: 5 };
    exact(flatten(await runner.submit(fcJob(definition('histogram', ['C1'], hist)))),
      fn.histogramChunk(values, hist).values);
    const trend = await runner.submit(fcJob(definition('trend', ['C1'], { param: 'max', values: 2 })));
    exact(flatten(trend), [1, 4]);
    const corr = await runner.submit(fcJob(definition('correlate', ['C1', 'C1'], { length: 2 })));
    exact(flatten(corr), [1, 0, -1, 20, 10, 4]);
  }
});

test('Fc chains can resolve an uncached job at concurrency one and reject cycles before lookups', async () => {
  const base = source([1, 2, -3, 4, -5]);
  const first = definition('square', ['C1'], {}, 'Fc1');
  const second = definition('derivative', ['Fc1'], {}, 'Fc2');
  const cache = new Map();
  let reads = 0;
  const runner = createRunner({ block: 2, concurrency: 1, async readSource(name, context) {
    reads++;
    if (name === 'C1') return base;
    if (!cache.has(name)) {
      assert.deepEqual(context.dependencyOrder.map(({ name }) => name), ['Fc1', 'Fc2']);
      const result = await runner.submit(fcJob(context.definition, { definitions: [first, second] }, context.job.generation));
      cache.set(name, sourceFromResult(result));
    }
    return cache.get(name);
  } });
  exact(flatten(await runner.submit(fcJob(second, { definitions: [second, first] }))), [3, 5, 7, 9]);
  exact(flatten(await runner.submit(fcJob(second, { definitions: [second, first] }))), [3, 5, 7, 9]);
  assert.equal(reads, 3);
  const cycle = definition('square', ['Fc2'], {}, 'Fc1');
  await failure(runner.submit(fcJob(second, { definitions: [cycle, second] })), 'key', 'fc.cycle');
  assert.equal(reads, 3);
});

test('block scheduling is fair and caps in-flight reads', async () => {
  const entered = deferred();
  const unlock = deferred();
  let inFlight = 0;
  let peak = 0;
  const progress = [];
  const runner = createRunner({ block: 2, concurrency: 1,
    onProgress: (p) => progress.push([p.id, p.done]), readSource(name) {
      return { ...source(range(name === 'long' ? 18 : 2, (i) => i)), async read(first, count) {
        peak = Math.max(peak, ++inFlight);
        if (name === 'long' && first === 0) {
          entered.resolve();
          await unlock.promise;
        }
        inFlight--;
        return new Float64Array(count);
      } };
    } });
  const long = runner.submit(measureJob('long', 'long', { edges: false }));
  await entered.promise;
  const short = runner.submit(measureJob('short', 'short', { edges: false }));
  unlock.resolve();
  await short;
  assert.deepEqual(progress.slice(0, 2), [['long', 2], ['short', 2]]);
  await long;
  assert.equal(peak, 1);
});

test('cancellation keeps the in-flight reservation and drops a late previous generation', async () => {
  const entered = deferred();
  const unlock = deferred();
  const progress = [];
  const budget = createBudget(500000);
  const runner = createRunner({ budget, block: 4, onProgress: (p) => progress.push(p.id),
    readSource(name) {
      if (name !== 'blocked') return source([5]);
      return { ...source([1, 2, 3]), async read(first, count) {
        entered.resolve();
        await unlock.promise;
        return new Float64Array(count);
      } };
    } });
  const old = failure(runner.submit(measureJob('same', 'blocked', { edges: false }, 3), {
    onProgress: () => { throw new Error('stale progress'); },
  }), 'name', 'AbortError');
  await entered.promise;
  const available = budget.available;
  const fresh = runner.submit(measureJob('same', 'new', { edges: false }, 4));
  await old;
  assert.equal(budget.available < 500000, true);
  await fresh;
  assert.equal(budget.available, available);
  unlock.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(budget.available, 500000);
  assert.deepEqual(progress, ['same']);
  await failure(runner.submit(measureJob('old', 'new', {}, 3)), 'name', 'AbortError');
  runner.cancelGeneration(4);
  await failure(runner.submit(measureJob('retired', 'new', {}, 4)), 'name', 'AbortError');
});

test('cancel between blocks stops a replay and forbids progress from the remaining blocks', async () => {
  let reads = 0;
  const runner = createRunner({ block: 2, readSource: () => ({ ...source([1, 2, 3, 4, 5]),
    read(first, count) {
      reads++;
      return new Float64Array(count);
    },
  }) });
  const promise = runner.submit(measureJob('P1', 'C1'), { onProgress(progress) {
    if (progress.phase === 'edges') assert.ok(runner.cancel(progress.id));
  } });
  await failure(promise, 'name', 'AbortError');
  assert.equal(reads, 4);
});

test('reservations refuse immediately before reads and FFT accounts for its input', async () => {
  const count = 8192;
  const budget = createBudget(spectrumBytes(count) + 8 * count - 1);
  let reads = 0;
  const runner = createRunner({ budget, block: 32, readSource: () => ({
    count, dt: 1, hUnit: 's', vUnit: 'V', read() { reads++; throw new Error('unexpected read'); },
  }) });
  const token = runner.reserve(budget.available - 10);
  await failure(runner.submit(measureJob('P1', 'C1', { edges: false })), 'key', BUDGET_KEY);
  assert.ok(runner.release(token));
  assert.equal(runner.release(token), false);
  await failure(runner.submit(fcJob(definition('fft', ['C1']))), 'key', BUDGET_KEY);
  assert.equal(reads, 0);
  assert.equal(budget.available, spectrumBytes(count) + 8 * count - 1);
});

test('FFT cancellation while collecting the input publishes no spectral blocks', async () => {
  let reads = 0;
  const budget = createBudget(2 ** 20);
  const runner = createRunner({ block: 25, budget, readSource: () => ({
    count: 200, dt: 1, hUnit: 's', vUnit: 'V', read(first, count) {
      reads++;
      return new Float64Array(count);
    },
  }) });
  const job = fcJob(definition('fft', ['C1']));
  const cancelled = runner.submit(job, {
    onProgress(update) {
      assert.equal(update.phase, 'input');
      if (reads === 2) runner.cancel(update.id);
    },
    onBlock() { throw new Error('unexpected spectrum block'); },
  });
  await failure(cancelled, 'name', 'AbortError');
  assert.equal(reads, 2);
  // Cancellation can settle before the suspended iterator has returned its reservation.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(budget.available, 2 ** 20);
});

test('an edge-heavy measurement stops at its specified event allowance', async () => {
  const budget = createBudget(4 * 2 ** 20);
  const samples = range(256, (i) => i % 2);
  const runner = createRunner({ budget, block: 16, readSource: () => source(samples) });
  await failure(runner.submit(measureJob('P1', 'C1', { edgeBytes: 1024 })), 'key', BUDGET_KEY);
  assert.equal(budget.available, 4 * 2 ** 20);
});

test('measurement summaries agree with retained events and combine sequence statistics', async () => {
  const values = [
    ...range(40, (i) => Number(i % 6 >= 3)),
    ...range(40, (i) => Number(i % 10 >= 4)),
  ];
  values[12] = NaN;
  const trace = source(values, { segments: [
    { first: 0, count: 40, t0: 0 }, { first: 40, count: 40, t0: 0 },
  ] });
  const runner = createRunner({ readSource: () => trace, block: 7 });
  const summary = await runner.submit(measureJob('summary', 'C1'));
  const detail = await runner.submit(measureJob('detail', 'C1', { edges: { retainEvents: true } }));
  for (const [i, segment] of summary.segments.entries()) {
    const retained = detail.segments[i].edges;
    assert.ok(retained.crossings.standard.length);
    assert.equal(segment.edges.crossings.standard.length, 0);
    for (const [name, { events, ...entry }] of Object.entries(retained.parameters)) {
      const { events: omitted, ...actual } = segment.edges.parameters[name];
      assert.equal(omitted.length, 0);
      assert.equal(entry.count, events.length);
      assert.deepEqual(actual, entry);
    }
  }
  const period = summary.parameters.period;
  const events = detail.segments.flatMap(({ edges }) => edges.parameters.period.events.map(({ value }) => value));
  const mean = events.reduce((sum, value) => sum + value, 0) / events.length;
  assert.equal(period.value, 10);
  assert.equal(period.last, 10);
  assert.equal(period.count, events.length);
  assert.equal(period.min, 6);
  assert.equal(period.max, 10);
  assert.close(period.mean, mean);
  assert.close(period.sdev, Math.sqrt(events.reduce((sum, value) => sum + (value - mean) ** 2, 0) / events.length));
  const [first, second] = detail.segments.map(({ edges }) => edges);
  assert.ok(measureEdgePair(first, second).phase.events.length);
});

test('a default measurement streams 100,000 cycles with a small shared reservation', async () => {
  const cycles = 100_000;
  const count = cycles * 8;
  const budget = createBudget(512 * 1024);
  const runner = createRunner({ budget, block: 8192, readSource: () => ({
    count, dt: 0.125, read: (first, length) =>
      Float64Array.from({ length }, (_, i) => Number((first + i) % 8 >= 4)),
  }) });
  const { segments: [{ edges }] } = await runner.submit(measureJob('P1', 'C1'));
  assert.equal(edges.parameters.period.count, cycles - 1);
  assert.equal(edges.parameters.period.value, 1);
  assert.equal(edges.parameters.period.mean, 1);
  assert.equal(edges.parameters.period.events.length, 0);
  assert.equal(budget.available, 512 * 1024);
});

test('edge event reservations grow beyond 8 MiB and release on success and budget failure', async () => {
  const count = 8000 * 8;
  const limit = 20 * 2 ** 20;
  const budget = createBudget(limit);
  let peak = 0;
  const runner = createRunner({ budget, block: 4096, readSource: () => ({
    count, dt: 1, read: (first, length) =>
      Float64Array.from({ length }, (_, i) => Number((first + i) % 8 >= 4)),
  }), onProgress() { peak = Math.max(peak, limit - budget.available); } });
  const job = measureJob('P1', 'C1', { edges: { retainEvents: true } });
  const { segments: [{ edges }] } = await runner.submit(job);
  assert.equal(edges.parameters.period.events.length, 7999);
  assert.ok(peak > 8 * 2 ** 20);
  assert.equal(budget.available, limit);

  const held = runner.reserve(16 * 2 ** 20);
  const error = await failure(runner.submit(job), 'key', BUDGET_KEY);
  assert.ok(error.vars.available < error.vars.bytes);
  assert.equal(budget.available, 4 * 2 ** 20);
  assert.ok(runner.release(held));
});

test('FFT input reads and reservations follow the model for long traces and sequences', async () => {
  const count = 100_000_000;
  const reads = [0, 0];
  const trace = { count: 2 * count, dt: 1 / 4096, hUnit: 's', vUnit: 'V',
    segments: [{ count, t0: 0 }, { count, t0: 0 }],
    read(first, length) {
      const segment = Math.floor(first / count);
      assert.equal(first, segment * count + reads[segment]);
      reads[segment] += length;
      return new Float64Array(length).fill(segment + 1);
    },
  };
  const short = 4096;
  for (const [op, params, limit, expectedReads] of [
    ['fft', {}, 128 * 2 ** 20, [1_000_000, 0]],
    ['fft', { length: short, segment: 1 }, 2 ** 20, [0, short]],
    ['fftAverage', { length: short }, 2 ** 20, [short, short]],
  ]) {
    reads.fill(0);
    const recipe = definition(op, ['C1'], params);
    const fft = resultMeta(recipe, { traces: { C1: trace } }).fft;
    const budget = createBudget(limit);
    let reserved = 0;
    let dc;
    const result = await createRunner({ budget, block: 4096, readSource: () => trace }).submit(fcJob(recipe), {
      onProgress(update) {
        if (update.phase === 'input') reserved = limit - budget.available;
      },
      onBlock({ first, values }) { if (first === 0) dc = values[0]; },
    });
    assert.deepEqual(reads, expectedReads);
    assert.deepEqual(result.fft, fft);
    assert.ok(reserved >= fft.bytes);
    assert.equal(budget.available, limit);
    assert.close(dc, op === 'fftAverage' ? 2.5 / 50 : params.segment === 1 ? 2 : 1);
  }
});

test('THD reserves bounded workspace separately from the read block', async () => {
  const count = 750_000;
  const dt = 1 / 1024;
  const frequency = 32;
  const block = 8192;
  const fitBytes = thdBytes(count, frequency, dt);
  // Only the whole-record peak scan grows with the record, by about 0.01 byte per sample.
  assert.ok(thdBytes(16_000_000, frequency, dt) - fitBytes < 0.02 * 16_000_000);
  let reads = 0;
  const trace = { count, dt, read(first, length) {
    reads++;
    return Float64Array.from({ length }, (_, i) => {
      const phase = Math.PI * ((first + i) % 32) / 16;
      return Math.sin(phase) + 0.05 * Math.sin(2 * phase);
    });
  } };
  const spec = { edges: false, thd: { frequency } };
  const small = createRunner({ budget: fitBytes - 1, block, readSource: () => trace });
  await failure(small.submit(measureJob('THD', 'C1', spec)), 'key', BUDGET_KEY);
  assert.equal(reads, 0);
  const limit = fitBytes + 512 * 1024;
  const budget = createBudget(limit);
  const runner = createRunner({ budget, block, readSource: () => trace });
  const { segments: [{ measurements }] } = await runner.submit(measureJob('THD', 'C1', spec));
  assert.equal(measurements.thd.status, 'ok');
  assert.close(measurements.thd.value, 5, 1e-9);
  assert.equal(budget.available, limit);
});

test('Fc sink receives transferable blocks with backpressure under a bounded budget', async () => {
  const count = 12000;
  const result = [];
  let reads = 0;
  const runner = createRunner({ block: 256, budget: 40000, readSource: () => ({
    count, dt: 1, hUnit: 's', vUnit: 'V',
    read(first, length) {
      reads++;
      return Float64Array.from({ length }, (_, i) => first + i);
    },
  }) });
  const job = fcJob(definition('invert', ['C1']));
  await failure(runner.submit(job), 'key', BUDGET_KEY);
  assert.equal(reads, 0);
  let next = 0;
  const info = await runner.submit(job, { async onBlock(chunk) {
    assert.equal(chunk.first, next);
    assert.equal(chunk.generation, 1);
    const seen = reads;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(reads, seen);
    // As a Worker would post it (the buffer transferred); the JavaScriptCore shell has no
    // structuredClone, so there the block is copied.
    const values = typeof structuredClone === 'function'
      ? structuredClone(chunk.values, { transfer: [chunk.values.buffer] }) : chunk.values.slice();
    next += values.length;
    result.push(...values);
  } });
  assert.equal(info.count, count);
  assert.equal(info.blocks, undefined);
  exact(result, range(count, (i) => -i));
});

// The full 10^8-sample run takes several seconds, so tests/all.js runs it only when asked:
// OAHU_BENCH=1 node tests/all.js (elsewhere, and in JavaScriptCore, it streams 10^6 samples).
const BENCH = typeof process !== 'undefined' && process.env?.OAHU_BENCH === '1';

test('100 million synthetic TRC samples stream through both measurement passes (10^6 unless OAHU_BENCH=1)', async () => {
  const count = BENCH ? 100_000_000 : 1_000_000;
  const prefix = buildTrc({ raw: [7], word: false, gain: 0.125, offset: 0.5, dt: 1, blockHeader: false });
  const desc = new DataView(prefix.buffer);
  desc.setInt32(60, count, true);
  desc.setInt32(116, count, true);
  desc.setInt32(128, count - 1, true);
  const header = parseTrcHeader(prefix, prefix.length - 1 + count);
  let maxRead = 0;
  let bytesRead = 0;
  const trace = { header, entry: { offset: 0 }, source: { read(offset, length) {
    assert.ok(offset >= header.dataStart && offset + length <= header.dataStart + count);
    maxRead = Math.max(maxRead, length);
    bytesRead += length;
    return new Uint8Array(length).fill(7);
  } } };
  const budget = createBudget(16 * 2 ** 20);
  let peakReserved = 0;
  let peakBuffers = 0;
  let peakRss = 0;
  const before = typeof process !== 'undefined' ? process.memoryUsage() : null;
  const start = performance.now();
  const runner = createRunner({ budget, readSource: () => trace, onProgress() {
    peakReserved = Math.max(peakReserved, 16 * 2 ** 20 - budget.available);
    if (before) {
      const usage = process.memoryUsage();
      peakBuffers = Math.max(peakBuffers, usage.arrayBuffers);
      peakRss = Math.max(peakRss, usage.rss);
    }
  } });
  const result = await runner.submit(measureJob('P1', 'C1'));
  const [part] = result.segments;
  assert.equal(part.measurements.values.numPoints, count);
  assert.equal(part.measurements.values.mean, 0.375);
  assert.equal(part.levels.status, 'flat');
  assert.equal(part.edges.crossings.standard.length, 0);
  assert.equal(bytesRead, 2 * count);
  assert.equal(maxRead, 262144);
  assert.equal(budget.available, 16 * 2 ** 20);
  const mib = (value) => (value / 2 ** 20).toFixed(2);
  if (before) {
    console.log(`     benchmark: ${((performance.now() - start) / 1000).toFixed(2)} s, ` +
      `${mib(peakReserved)} MiB reserved, ${mib(before.arrayBuffers)} → ${mib(peakBuffers)} MiB sampled ArrayBuffers, ` +
      `${mib(before.rss)} → ${mib(peakRss)} MiB sampled RSS`);
  }
});

const sine = (n) => range(n, (i) => Math.round(1e4 * (0.5 + Math.sin(2 * Math.PI * i / 1000))) * 1e-4);
const cycles = { edges: { profile: 'hdo', aggregation: 'last', retainEvents: false }, cyclic: 100, histicons: true };

test('HDO measurement rereads only the whole-cycle samples and reports cumulative progress', async () => {
  const trace = source(sine(2250));
  const progress = [];
  const runner = createRunner({ readSource: () => trace, block: 300, onProgress: (p) => progress.push(p) });
  const result = await runner.submit(measureJob('cycles', 'C1', cycles));
  const [{ measurements, cyclic, edges }] = result.segments;
  const { measurements: cycleStats, ...span } = cyclic;
  assert.deepEqual(span, { cycles: 1, first: 500, count: 1000 });
  assert.close(cycleStats.values.rms, 0.86602543, 1e-7);
  assert.close(measurements.values.rms, 0.90569909, 1e-7);
  assert.close(cycleStats.values.sdev, 0.70710681, 1e-7);
  assert.ok(progress.every((p, i) => p.done >= (progress[i - 1]?.done ?? 0) && p.done <= p.total));
  const last = progress.at(-1);
  assert.deepEqual([last.phase, last.done, last.total], ['cycles', 5500, 5500]);
  assert.equal(Object.keys(result.histicons).length, 37);
  assert.equal(result.histicons.period.count, edges.parameters.period.count);
  assert.equal(result.histicons.top.count, 1);
  const split = await createRunner({ readSource: () => trace, block: 7 }).submit(measureJob('split', 'C1', cycles));
  assert.deepEqual(split.segments[0].cyclic, cyclic);
  assert.deepEqual(split.histicons, result.histicons);
});

test('measurement cycle fallback and Histicon fields follow the job options', async () => {
  const runner = createRunner({ readSource: () => source(new Array(500).fill(0.25)), block: 300 });
  const dc = await runner.submit(measureJob('dc', 'C1', cycles));
  assert.equal(dc.segments[0].cyclic, null);
  assert.equal(dc.segments[0].edges.parameters.period.status, 'flat');
  assert.equal(dc.histicons.cyclicRms.lo, 0.25);
  const ordinary = await runner.submit(measureJob('ordinary', 'C1', { edges: cycles.edges }));
  assert.ok(!Object.hasOwn(ordinary, 'histicons'));
  assert.ok(!Object.hasOwn(ordinary.segments[0], 'cyclic'));
  const scalar = await runner.submit(measureJob('scalar', 'C1', { edges: false, histicons: true }));
  assert.deepEqual(Object.keys(scalar.histicons).sort(),
    ['area', 'first', 'last', 'max', 'mean', 'min', 'numPoints', 'peakToPeak', 'rms', 'sdev', 'xMax', 'xMin']);
});

test('sequence cycle fallback and event histograms respect saved segment boundaries', async () => {
  const segments = [{ first: 0, count: 2000, t0: 0 }, { first: 2000, count: 1500, t0: 0 }];
  const trace = source(sine(3500), { segments });
  for (const block of [7, 300]) {
    const runner = createRunner({ readSource: () => trace, block });
    const result = await runner.submit(measureJob('sequence', 'C1', cycles));
    const [a, b] = result.segments;
    assert.deepEqual([a.cyclic.cycles, a.cyclic.first, a.cyclic.count], [1, 500, 1000]);
    assert.equal(b.cyclic, null);
    assert.equal(result.parameters.period.count, 1);
    assert.equal(result.histicons.period.count, 1);
    assert.equal(result.histicons.top.count, 2);
    assert.equal(result.histicons.cyclicRms.count, 2);
  }
});

test('the measure reservation covers cyclic results and bounded Histicon bins', () => {
  const prepared = { views: [{ meta: { count: 1000 }, parts: [{}, {}] }] };
  const base = reservation(measureJob('base', 'C1', { edges: {} }), prepared, 256);
  const extra = reservation(measureJob('extra', 'C1', cycles), prepared, 256);
  assert.equal(extra - base, 2 * 1024 + HISTICON_BYTES * 37);
});

test('empty, single-sample and invalid sequences produce only finite Histicon observations', async () => {
  const trace = source([2, NaN, Infinity, -Infinity], { segments: [
    { first: 0, count: 0 }, { first: 0, count: 1 }, { first: 1, count: 3 },
  ] });
  const runner = createRunner({ readSource: () => trace, block: 2 });
  const result = await runner.submit(measureJob('short', 'C1', cycles));
  assert.deepEqual(result.segments.map(({ segment, cyclic, edges }) =>
    [segment, cyclic, edges.parameters.period.status]), [[1, null, 'flat'], [2, null, 'no-data']]);
  assert.equal(result.parameters.period.count, 0);
  assert.equal(result.histicons.period, undefined);
  assert.deepEqual([result.histicons.cyclicRms.count, result.histicons.cyclicRms.lo], [1, 2]);
});

test('cancelling the cycle pass releases the reservation and skips the remaining replay', async () => {
  const budget = createBudget(1024 ** 2);
  const trace = source(sine(2250)), block = 300;
  let reads = 0, replay = 0;
  const runner = createRunner({ budget, block, readSource: () => ({ ...trace, read(first, count) {
    reads++;
    return trace.read(first, count);
  } }) });
  await failure(runner.submit(measureJob('cycle', 'C1', cycles), {
    onProgress({ id, phase }) {
      if (phase === 'cycles') {
        replay++;
        assert.ok(runner.cancel(id));
      }
    },
  }), 'name', 'AbortError');
  await runner.submit(measureJob('next', 'C1', { edges: false, range: { count: 1 } }));
  assert.equal(reads, 2 * Math.ceil(trace.count / block) + 2);
  assert.equal(replay, 1);
  assert.equal(budget.available, 1024 ** 2);
});

test('period events drive Trend, Track and Pn-Histogram on any block size', async () => {
  const samples = range(40, (i) => i >= 3 && i < 23 && (i - 3) % 6 < 2 ? 1 : -1);
  for (const block of [7, 64]) {
    const runner = createRunner({ block, readSource: () => source(samples) });
    const submit = (op, params) => runner.submit(fcJob(definition(op, ['C1'], params)));
    const trend = await submit('trend', { values: 3 });
    exact(flatten(trend), [6, 6, 6]);
    assert.deepEqual(trend.info, { kind: 'exact', total: 3, shown: 3 });
    exact(flatten(await submit('histogram', { mode: 'measurement', min: 5, max: 7, bins: 2 })), [0, 3]);
    exact(flatten(await submit('track', {})), range(40, (i) => i >= 3 && i <= 14 ? 6 : NaN));
    exact(flatten(await submit('trend', { values: 2, tStart: 8, tEnd: 40 })), [6, 6]);
  }
});

test('Track maps nonempty output parts to their source segments and gates stay separate', async () => {
  const wave = range(16, (i) => i >= 2 && (i - 2) % 4 < 2 ? 1 : -1);
  const trace = source([...wave, ...wave], { segments: [
    { first: 0, count: 16, t0: -30 }, { first: 16, count: 0, t0: 0 }, { first: 16, count: 16, t0: 0 },
  ] });
  const runner = createRunner({ block: 4, readSource: () => trace });
  const result = await runner.submit(fcJob(definition('track', ['C1'], { tStart: 0, tEnd: 15 })));
  assert.equal(result.count, 32);
  assert.ok(flatten(result).slice(0, 16).every(Number.isNaN));
  assert.equal(flatten(result)[18], 4);
  assert.equal(result.segments[1].first, 16);
});

test('Saved histogram bins are decoded by segment and budgeted before the first read', async () => {
  const trace = source([1, 2, 4, 8], { segments: [{ count: 2, t0: 1 }, { count: 2, t0: -2 }] });
  const runner = createRunner({ readSource: () => trace, block: 1 });
  const spec = { histogram: true, edges: false };
  const result = await runner.submit(measureJob('bins', 'F1', spec));
  assert.deepEqual(result.segments.map(({ histogram: h }) => [[...h.counts], h.x0, h.width]),
    [[[1, 2], 1, 1], [[4, 8], -2, 1]]);
  const prepared = { views: [{ ...trace, meta: { count: 4 }, parts: trace.segments }] };
  assert.equal(reservation(measureJob('bins', 'F1', spec), prepared, 1) -
    reservation(measureJob('bins', 'F1', { edges: false }), prepared, 1), 32);
  let reads = 0;
  const huge = createRunner({ readSource: () => ({ count: 2 ** 22 + 1, dt: 1, t0: 0, read() { reads++; } }) });
  await failure(huge.submit(measureJob('huge', 'F1', spec)), 'key', BIN_CAP_KEY);
  assert.equal(reads, 0);
});

test('crossing retention cap differs from an exhausted memory pool', async () => {
  const wave = source(range(32, (i) => i % 4 < 2 ? -1 : 1));
  const runner = createRunner({ readSource: () => wave });
  await failure(runner.submit(measureJob('pair', 'C1', {
    edges: { retainEvents: false, retainCrossings: true }, edgeBytes: 88,
  })), 'key', EDGE_CAP_KEY);
});

test('FFT Average folds linear power and reports monotonic progress through all three phases', async () => {
  const trace = source([0, 1, 0, -1, 0, 3, 0, -3], { dt: 0.25,
    segments: [{ first: 0, count: 4, t0: 20 }, { first: 4, count: 4, t0: -2 }] });
  const reads = [];
  const runner = createRunner({ block: 2, readSource: () => ({
    ...trace, read(first, count) { reads.push([first, count]); return trace.read(first, count); },
  }) });
  const progress = [];
  const avg = await runner.submit(fcJob(definition('fftAverage', ['C1'])), {
    onProgress(update) { progress.push(update); },
  });
  assert.deepEqual(reads, [[0, 2], [2, 2], [4, 2], [6, 2]]);
  assert.close(flatten(avg)[1], 0.05, 1e-12);
  assert.equal(avg.dt, 1);
  assert.equal(avg.t0, 0);
  assert.deepEqual([...new Set(progress.map(({ phase }) => phase))], ['input', 'transform', 'output']);
  const fractions = progress.map(({ done, total }) => done / total);
  assert.ok(fractions.every((value, i) => i === 0 || value >= fractions[i - 1]));
  assert.equal(fractions.at(-1), 1);
  const first = await runner.submit(fcJob(definition('fftAverage', ['C1'], { sweeps: 1 })));
  assert.close(flatten(first)[1], 0.01, 1e-12);
});

test('FFT ignores samples beyond the chosen prefix and identifies a gap in the selected segment', async () => {
  let gap = 8;
  let invalid = NaN;
  const runner = createRunner({ block: 2, readSource: () => {
    const raw = [0, 0, 0, 0, 0, 0, 1, 0, -1, 8];
    raw[gap] = invalid;
    return source(raw, { dt: 0.25, segments: [{ count: 5, t0: 0 }, { count: 5, t0: 1 }] });
  } });
  const job = fcJob(definition('fft', ['C1'], { segment: 1, length: 3 }));
  const result = await runner.submit(job);
  assert.equal(result.count, 2);
  gap = 7;
  for (invalid of [NaN, Infinity, -Infinity]) {
    const error = await failure(runner.submit(job), 'key', 'fc.fft-gap');
    assert.equal(error.vars.segment, 2);
  }
});

test('FFT recipes use stored segments even when a compute range is supplied', async () => {
  const samples = [0, 1, 0, -1, 0, 2, 0, -2, 0, 3, 0, -3];
  const segments = [0, -2, 1].map((t0) => ({ count: 4, t0 }));
  const runner = createRunner({ readSource: (_, { range }) => {
    assert.equal(range, undefined);
    return source(samples, { dt: 0.25, segments });
  } });
  const ranges = [{ segment: 0, first: 0, count: 1 }];
  const fft = await runner.submit(fcJob(definition('fft', ['C1'], { segment: 2 }), { ranges }));
  assert.close(flatten(fft)[1], 3);
  const average = await runner.submit(fcJob(definition('fftAverage', ['C1']), { ranges }));
  assert.close(flatten(average)[1], (1 + 4 + 9) / 300);
});

test('FFT runner can cancel in the transform before publishing a single bin', async () => {
  const budget = createBudget(2 ** 20);
  const runner = createRunner({ budget, readSource: () => source(range(131, (i) => i % 9)) });
  const job = fcJob(definition('fft', ['C1']));
  const result = runner.submit(job, {
    onProgress(update) { if (update.phase === 'transform') runner.cancel(update.id); },
    onBlock() { throw new Error('unexpected spectrum block'); },
  });
  await failure(result, 'name', 'AbortError');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(budget.available, 2 ** 20);
});
