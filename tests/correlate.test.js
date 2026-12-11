import { assert, test } from './harness.js';
import { correlationGrid, correlationPlan, correlatorBytes, correlatorSteps, createCorrelator } from '../js/correlate.js';
import { alignChunks, correlateChunk } from '../js/functions.js';
import {
  I18N, deletePlan, dependents, fcExportTitle, fcSummary, parseFcs, resultMeta, serializeFcs, validateFcDefinition,
} from '../js/fc-model.js';
import { BLOCK_SAMPLES } from '../js/range-decode.js';
import { createRunner } from '../js/compute-jobs.js';
import { createFcTrace } from '../js/fc-trace.js';

function noise(length, seed) {
  const samples = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    samples[i] = seed / 2 ** 31 - 1;
  }
  return samples;
}

function collect(template, samples, options, chunk = samples.length) {
  const correlator = createCorrelator(template, options);
  const values = new Float64Array(options.lags - (options.from ?? 0));
  let written = 0;
  for (let at = 0; at < samples.length; at += chunk) {
    const part = correlator.push(samples.subarray(at, at + chunk));
    values.set(part, written);
    written += part.length;
  }
  const tail = correlator.finish();
  values.set(tail, written);
  assert.equal(written + tail.length, values.length);
  return values;
}

function sameSamples(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) {
    if (!Object.is(actual[i], expected[i])) assert.equal(actual[i], expected[i], `lag index ${i}`);
  }
}

const trace = (count, dt = 1, t0 = 0, segments = []) => ({ count, dt, t0, segments, vUnit: 'V', hUnit: 's' });
const recipe = (params = {}, sources = ['C1', 'C2']) => ({ name: 'Fc1', op: 'correlate', sources, params });

test('Correlate peaks at positive and negative delays on the aligned grid', () => {
  const samples = noise(3000, 12);
  const dt = 0.25;
  for (const [delay, params, length, count] of [[9.25, {}, 1481, 2963], [-5, { templateStart: 100, length: 500 }, 500, 2980]]) {
    const C1 = trace(samples.length, dt);
    const C2 = trace(samples.length, dt, delay);
    const aligned = alignChunks({ ...C1, samples }, { ...C2, samples });
    assert.equal(aligned.count, count);
    const grid = correlationGrid(aligned.count, params);
    assert.equal(grid.length, length);
    const template = aligned.left.subarray(grid.templateStart, grid.templateStart + grid.length);
    for (const normalize of ['none', 'mean', 'coefficient']) {
      const values = collect(template, aligned.right.subarray(grid.start), { lags: grid.count, normalize }, BLOCK_SAMPLES);
      const meta = resultMeta(recipe({ ...params, normalize }), { traces: { C1, C2 } });
      assert.equal(meta.t0, grid.firstLag * dt);
      assert.equal(meta.count, values.length);
      let peak = 0;
      for (let i = 1; i < values.length; i++) if (values[i] > values[peak]) peak = i;
      assert.equal((grid.firstLag + peak) * dt, delay, normalize);
      if (normalize === 'coefficient') assert.close(values[peak], 1, 1e-12);
    }
  }
});

test('Correlate matches direct sums and means across push sizes and block restarts', () => {
  const cases = [
    [1, 10, 'direct'], [64, 5000, 'direct'], [65, 10, 'direct'], [65, 20000, 'fft'],
    [1000, 1, 'direct'], [1000, 9000, 'fft'], [2000, 600, 'fft'], [4097, 3, 'direct'], [5000, 20000, 'fft'],
  ];
  for (const [length, lags, method] of cases) {
    const x = noise(length, 7);
    const y = noise(length + lags - 1, 35);
    const { values: reference } = correlateChunk(x, y);
    const plan = correlationPlan(length, lags);
    assert.equal(plan.method, method);
    const tolerance = 1e-11 * x.reduce((sum, v) => sum + Math.abs(v), 0) *
      y.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
    for (const normalize of ['none', 'mean']) {
      const options = { lags, normalize };
      const values = collect(x, y, options);
      const expected = normalize === 'mean' ? reference.map((v) => v / length) : reference;
      if (method === 'direct') sameSamples(values, expected);
      else {
        for (let i = 0; i < lags; i++) {
          if (!(Math.abs(values[i] - expected[i]) <= tolerance)) {
            throw new Error(`L=${length}, K=${lags}, ${normalize}, lag ${i}: ${values[i]} vs ${expected[i]}`);
          }
        }
      }
      for (const chunk of y.length < 2000 ? [1, 7, 4096] : [7, 4096]) {
        sameSamples(collect(x, y, options, chunk), values);
      }
      for (const from of [plan.blockLags, 2 * plan.blockLags]) {
        if (from < lags) sameSamples(collect(x, y.subarray(from), { ...options, from }, 7), values.subarray(from));
      }
    }
  }
});

function referenceCoefficient(x, y, lag, xMean) {
  const length = x.length;
  let ySum = 0;
  for (let i = 0; i < length; i++) ySum += y[lag + i];
  const yMean = ySum / length;
  let cross = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < length; i++) {
    const dx = x[i] - xMean;
    const dy = y[lag + i] - yMean;
    cross += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return cross / Math.sqrt(sxx * syy);
}

test('Correlation coefficients match a two-pass reference and handle constant windows', () => {
  const length = 256;
  const x = noise(length, 5);
  const mean = x.reduce((sum, v) => sum + v, 0) / length;
  for (const lags of [300, 9500]) {
    const y = noise(length + lags - 1, 73).map((v) => v + 3);
    const matchingLag = 42;
    y.set(x.map((v) => -2 * v + 3), matchingLag);
    const options = { lags, normalize: 'coefficient' };
    const values = collect(x, y, options, 7);
    assert.close(values[matchingLag], -1, 1e-12);
    for (let i = 0; i < values.length; i++) {
      assert.ok(values[i] >= -1 && values[i] <= 1);
      assert.close(values[i], referenceCoefficient(x, y, i, mean), 1e-9);
    }
    const from = correlationPlan(length, lags).blockLags;
    if (from < lags) sameSamples(collect(x, y.subarray(from), { ...options, from }), values.subarray(from));
    assert.ok(collect(x, y.fill(2.5), options, 4096).every(Number.isNaN));
    assert.ok(collect(new Float64Array(length).fill(2.5), noise(y.length, 25), options).every(Number.isNaN));
  }
});

test('Correlation gaps affect exactly the windows that contain them', () => {
  const length = 100;
  for (const [lags, method] of [[800, 'direct'], [12000, 'fft']]) {
    const x = noise(length, 23);
    const y = noise(length + lags - 1, 66);
    assert.equal(correlationPlan(length, lags).method, method);
    for (const normalize of ['none', 'mean', 'coefficient']) {
      const options = { lags, normalize };
      y[500] = 0;
      const expected = collect(x, y, options, 7);
      expected.fill(NaN, 401, 501);
      for (const gap of [NaN, Infinity]) {
        y[500] = gap;
        sameSamples(collect(x, y, options, 4096), expected);
      }
      const badTemplate = x.slice();
      badTemplate[90] = NaN;
      assert.ok(collect(badTemplate, y, options).every(Number.isNaN));
    }
  }
});

test('Correlation grid defaults, caps, and diagnoses fields in order', () => {
  assert.deepEqual(correlationGrid(10), { length: 5, start: 0, templateStart: 0, count: 6, firstLag: 0 });
  assert.deepEqual(correlationGrid(10, { length: 3, start: 2 }),
    { length: 3, start: 2, templateStart: 0, count: 6, firstLag: 2 });
  assert.deepEqual(correlationGrid(10, { templateStart: 4, length: 6 }),
    { length: 6, start: 0, templateStart: 4, count: 5, firstLag: -4 });
  assert.deepEqual(correlationGrid(10, { templateStart: 5, length: 6, start: 11 }), { error: 'templateStart' });
  assert.deepEqual(correlationGrid(10, { length: 11, start: 11 }), { error: 'length' });
  for (const length of [0, 1.5, NaN, Infinity, '5']) {
    assert.deepEqual(correlationGrid(10, { length }), { error: 'length' });
  }
  assert.deepEqual(correlationGrid(10, { start: 11 }), { error: 'start' });
  assert.equal(correlationGrid(10, { lags: 2 }).count, 2);
  assert.equal(correlationGrid(10, { start: 10 }).count, 0);
  assert.deepEqual(correlationGrid(1), { length: 1, start: 0, templateStart: 0, count: 1, firstLag: 0 });
  assert.deepEqual(correlationGrid(0), { length: 0, start: 0, templateStart: 0, count: 0, firstLag: 0 });
  assert.deepEqual(correlationGrid(2 ** 25 + 2), { error: 'length' });
});

test('Correlation plans have stable block sizes and byte bounds', () => {
  for (const [length, lags, method, fftSize, blockLags, bytes] of [
    [64, 10 ** 6, 'direct', 0, 4096, 71215],
    [65, 10, 'direct', 0, 4096, 1778],
    [5000, 3, 'direct', 0, 4096, 125034],
    [65, 2 ** 20, 'fft', 8192, 8128, 535048],
    [300000, 300001, 'fft', 1048576, 748577, 70819584],
  ]) {
    assert.deepEqual(correlationPlan(length, lags), { method, fftSize, blockLags, bytes });
    assert.equal(correlatorBytes(length, lags), bytes);
  }
});

test('Correlate validates public grid offsets and lag limits', () => {
  assert.deepEqual(correlationGrid(4, { start: -1 }), { error: 'start' });
  assert.deepEqual(correlationGrid(4, { templateStart: 0.5 }), { error: 'templateStart' });
  assert.deepEqual(correlationGrid(4, { lags: NaN }), { error: 'lags' });
});

test('Correlate coefficients handle extreme scales, large DC and changing block scale', () => {
  for (const [length, lags] of [[3, 6], [2000, 600]]) {
    for (const [scale, dc] of [[1e200, 0], [1e-200, 0], [1, 1e12]]) {
      const x = Float64Array.from({ length }, (_, i) => dc + scale * (i % 2 ? 1 : -1));
      const y = Float64Array.from({ length: length + lags - 1 }, (_, i) => -2 * x[i % 2]);
      const values = collect(x, y, { lags, normalize: 'coefficient' }, 23);
      values.forEach((value, i) => assert.close(value, i % 2 ? 1 : -1, 1e-10));
    }
  }
  const max = Number.MAX_VALUE;
  assert.close(collect([max, -max], Float64Array.of(max, -max), { lags: 1, normalize: 'coefficient' })[0], 1, 1e-12);
  const x = Float64Array.from({ length: 2000 }, (_, i) => i % 2 ? 1 : -1);
  const y = Float64Array.from({ length: 2599 }, (_, i) => i === 0 ? 1e200 : x[i % 2] * 1e-200);
  assert.close(collect(x, y, { lags: 600, normalize: 'coefficient' }, 13)[1], -1, 1e-12);
});

test('Correlate sums and means avoid intermediate overflows', () => {
  const max = Number.MAX_VALUE;
  assert.equal(collect([max, max], Float64Array.of(1, 1), { lags: 1, normalize: 'mean' })[0], max);
  assert.equal(collect([max, max], Float64Array.of(2, -2), { lags: 1 })[0], 0);
  const x = new Float64Array(2000).fill(1e307);
  const y = new Float64Array(2599).fill(1);
  for (const mean of collect(x, y, { lags: 600, normalize: 'mean' }, 23)) {
    assert.close(mean / 1e307, 1, 1e-12);
  }
});

test('Correlate Fc reads bounded ranges and runs the grid, lag and normalization settings', async () => {
  const signals = { C1: [0, 2, 4, 100], C2: [1, 2, 3, 4] };
  for (const block of [1, 3, 10]) {
    const runner = createRunner({ block, readSource: (name) => ({
      ...trace(4), read: (first, count) => Float64Array.from(signals[name].slice(first, first + count)),
    }) });
    for (const [params, expected, t0] of [
      [{}, [4, 6, 8], 0],
      [{ length: 2, templateStart: 2, start: 1, lags: 1, normalize: 'mean' }, [154], -1],
      [{ length: 2, normalize: 'coefficient' }, [1, 1, 1], 0],
      [{ length: 2, start: 4 }, [], null],
    ]) {
      const out = await runner.submit({ id: 'Fc1', generation: 1, kind: 'fc', spec: { definition: recipe(params) } });
      assert.equal(out.count, expected.length);
      assert.equal(out.t0, t0);
      const values = out.blocks.flatMap((entry) => [...entry.values]);
      expected.forEach((v, i) => assert.close(values[i], v, 1e-12));
    }
  }
  const reads = { C1: [], C2: [] };
  const runner = createRunner({ block: 2, budget: 16_384, readSource: (name) => ({
    ...trace(1_000_000), read(first, count) {
      reads[name].push([first, count]);
      return Float64Array.from({ length: count }, (_, i) => (first + i) % 11);
    },
  }) });
  const definition = recipe({ length: 3, templateStart: 19, start: 400_000, lags: 4 });
  const out = await runner.submit({ id: 'Fc1', generation: 1, kind: 'fc', spec: { definition } });
  assert.deepEqual(reads.C1, [[19, 2], [21, 1]]);
  assert.ok(reads.C2.every(([first, count]) => first >= 400_000 && first + count <= 400_007 && count <= 3));
  const expected = Array.from({ length: 4 }, (_, i) => [8, 9, 10].reduce((sum, x, j) =>
    sum + x * ((400_000 + i + j) % 11), 0));
  assert.deepEqual(out.blocks.flatMap((entry) => [...entry.values]), expected);
});

test('Correlate stores unequal segments with their own lag axes and gaps', async () => {
  const segments = [{ count: 5, first: 0, t0: 8, triggerTime: 1 },
    { count: 4, first: 5, t0: 12, triggerTime: 2 }];
  function input(samples) {
    return { ...trace(samples.length, 0.5, 8, segments), header: null, gain: 1, offset: 0,
      rawRange: (first, end) => samples.subarray(first, end) };
  }
  const C1 = input(Float64Array.of(1, 4, 9, 16, 25, 4, 3, 2, 1));
  const C2 = input(Float64Array.of(1, 2, 3, 4, 5, 1, -Infinity, 1, 2));
  const def = recipe({ length: 2, templateStart: 1, normalize: 'mean' });
  const { trace: stored, dispose } = await createFcTrace(def, { C1, C2 }, { block: 2, tileSize: 3 });
  assert.equal(stored.resident, false);
  assert.equal(stored.t0, -0.5);
  assert.equal(stored.segments.parts[1].t0, -0.5);
  sameSamples(await stored.readRawRange(0, 7), Float64Array.of(11, 17.5, 24, 30.5, NaN, NaN, 3.5));
  dispose();
});

function throwsType(action, kind) {
  try {
    action();
  } catch (error) {
    assert.ok(error instanceof kind);
    return;
  }
  throw new Error(`expected ${kind.name}`);
}

test('Correlator validates streaming inputs and accepts empty or overlong pushes', () => {
  const empty = createCorrelator([1, 2], { lags: 0 });
  assert.equal(empty.needed, 0);
  sameSamples(empty.push(Float64Array.of(5)), new Float64Array(0));
  assert.ok(empty.finish() instanceof Float64Array);
  assert.equal(empty.finish().length, 0);
  throwsType(() => empty.push(Float64Array.of(5)), RangeError);

  const template = { length: 2, 0: 1, 1: 2 };
  const corr = createCorrelator(template, { lags: 2 });
  template[0] = 7;
  assert.equal(corr.needed, 3);
  throwsType(() => corr.push([2]), TypeError);
  assert.equal(corr.push(new Float64Array(0)).length, 0);
  assert.equal(corr.push(Float32Array.of(3, 4)).length, 0);
  assert.throws(() => corr.finish(), /short/);
  throwsType(() => corr.finish(), RangeError);
  sameSamples(corr.push(Float32Array.of(5, 6, 7)), Float64Array.of(11, 14));
  assert.equal(corr.finish().length, 0);
  throwsType(() => corr.push(Float32Array.of(8)), RangeError);

  for (const action of [
    () => correlationPlan(0, 5), () => createCorrelator([], { lags: 5 }),
    () => correlationPlan(2 ** 24 + 1, 1), () => correlationPlan(1, 2 ** 53),
    () => correlationPlan(1, 0.5), () => createCorrelator([1], { lags: -1 }),
    () => createCorrelator([1], { lags: 20, from: 1 }),
    () => createCorrelator([1], { lags: 4096, from: 4096 }),
    () => createCorrelator([1], { lags: 1, normalize: 'peak' }),
  ]) throwsType(action, RangeError);
  assert.ok(Number.isNaN(collect([Number.MAX_VALUE], Float64Array.of(2), { lags: 1 })[0]));
});

test('Correlate Fc grids use each verified overlap and retain the resampling status', () => {
  const context = { traces: {
    C1: trace(20, 0.5, 0, [{ count: 10, t0: 0, triggerTime: 1 }, { count: 10, t0: 0, triggerTime: 2 }]),
    C2: trace(16, 0.5, 0, [{ count: 8, t0: 0, triggerTime: 1 }, { count: 8, t0: 2.5, triggerTime: 2 }]),
  } };
  assert.deepEqual(resultMeta(recipe(), context).segments, [
    { first: 0, count: 5, t0: 0 }, { first: 5, count: 4, t0: 0 },
  ]);
  assert.deepEqual(resultMeta(recipe({ templateStart: 1, lags: 2 }), context).segments, [
    { first: 0, count: 2, t0: -0.5 }, { first: 2, count: 2, t0: -0.5 },
  ]);
  assert.equal(resultMeta(recipe({ normalize: 'coefficient' }), context).vUnit, '');
  assert.equal(resultMeta(recipe({ normalize: 'mean' }), context).vUnit, 'V^2');
  const getMeta = (dt) => resultMeta(recipe(), { traces: { C1: trace(10, 0.5), C2: trace(20, dt) } });
  assert.equal(getMeta(0.3).source2Resampled, true);
  assert.equal(getMeta(0.25).source2Resampled, false);
  const empty = resultMeta(recipe(), { traces: { C1: trace(5), C2: trace(5, 1, 50) } });
  assert.equal(empty.count, 0);
  assert.equal(empty.t0, null);
});

test('Correlate Fc summaries and titles show the selected normalization', () => {
  const korean = (key, vars = {}) => I18N.ko[key].replace(/\{(\w+)\}/g, (_, field) => vars[field]);
  for (const [params, en, ko, title] of [
    [{}, 'Correlate C1, C2', '상관 C1, C2', 'Correlate'],
    [{ normalize: 'coefficient' }, 'Correlate C1, C2 · Coefficient', '상관 C1, C2 · 상관계수', 'Correlate-Coef'],
    [{ normalize: 'mean' }, 'Correlate C1, C2 · Mean', '상관 C1, C2 · 평균', 'Correlate-Mean'],
  ]) {
    assert.equal(fcSummary(recipe(params)), en);
    assert.equal(fcSummary(recipe(params), korean), ko);
    assert.equal(fcExportTitle(recipe(params)), title);
  }
});

test('Correlate Fc validation and sessions preserve parameter names and values', () => {
  const context = { traces: { C1: trace(10), C2: trace(10) } };
  const def = recipe({ length: 5, start: 1, templateStart: 3, lags: 2, normalize: 'coefficient' });
  const json = JSON.parse(JSON.stringify(serializeFcs([def])));
  const restored = parseFcs(json, context);
  assert.deepEqual(restored.warnings, []);
  assert.equal(restored.defs.length, 1);
  const [{ name, op, sources, params }] = restored.defs;
  assert.deepEqual({ name, op, sources }, { name: def.name, op: def.op, sources: def.sources });
  assert.deepEqual(Object.entries(params).sort(), Object.entries(def.params).sort());
  for (const [params, param] of [
    [{ templateStart: 5, length: 6 }, 'templateStart'], [{ length: 11 }, 'length'],
    [{ start: 11 }, 'start'], [{ normalize: 'peak' }, 'normalize'],
    [{ templateStart: -1 }, 'templateStart'], [{ lags: 0 }, 'lags'],
  ]) {
    const invalid = recipe(params);
    const errors = [{ key: 'fc.parameter', vars: { name: 'Fc1', param } }];
    assert.deepEqual(validateFcDefinition(invalid, context), { ok: false, errors });
    assert.deepEqual(parseFcs({ version: 1, defs: [invalid] }, context), { defs: [], warnings: errors });
  }
});

test('Autocorrelation is a single dependent of its source', () => {
  const defs = [recipe({}, ['C1', 'C1'])];
  assert.deepEqual(dependents(defs, 'C1'), ['Fc1']);
  const { fcNames, deleteOrder, restoreOrder } = deletePlan(defs, 'C1');
  assert.deepEqual({ fcNames, deleteOrder, restoreOrder }, { fcNames: ['Fc1'], deleteOrder: ['Fc1'], restoreOrder: ['Fc1'] });
});


test('staged correlation yields during template and input transforms with bit-identical output', () => {
  const length = 2000, lags = 600;
  const template = noise(length, 29);
  const samples = noise(length + lags - 1, 31);
  const options = { lags, normalize: 'coefficient' };
  const expected = collect(template, samples, options);
  const staged = correlatorSteps(template, options);
  let step = staged.next();
  assert.equal(step.done, false, 'template transform has a checkpoint');
  while (!step.done) step = staged.next();
  const job = step.value;
  const pending = job.push(samples);
  step = pending.next();
  assert.equal(step.done, false, 'input transform has a checkpoint');
  while (!step.done) step = pending.next();
  sameSamples(step.value, expected);
  job.finish();
});
