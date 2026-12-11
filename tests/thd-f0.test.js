import { assert, test } from './harness.js';
import {
  F0_DEFAULTS, F0_STATUSES, F0_WARNINGS, createF0Detector, createF0WholePass,
  detectF0, f0Job, f0ThresholdDb, planF0,
} from '../js/thd-f0.js';
import { createMeasurementAccumulator } from '../js/measure.js';
import { BLOCK_SAMPLES, createAbort } from '../js/range-decode.js';

const L = 4096;
const N = 16 * L;
const OPTIONS = { blockLength: L };
const TAU = 2 * Math.PI;
const F = 0.0123456789;
const BENCH = typeof process !== 'undefined' && process.env?.OAHU_BENCH === '1';

function wave(count, f, sample = Math.sin) {
  return Float64Array.from({ length: count }, (_, i) => sample(TAU * f * i, i));
}

function harmonics(phase) {
  return Math.sin(phase) + 0.3 * Math.sin(2 * phase + 0.5)
    + 0.1 * Math.sin(3 * phase + 1) + 0.05 * Math.sin(5 * phase + 2);
}

function errorBins(result, expected, count, tolerance) {
  assert.equal(result.status, 'ok');
  assert.close((result.f0 - expected) * count, 0, tolerance, 'record-bin error');
}

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(seed) {
  const r = mulberry32(seed);
  return () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(TAU * r());
}

function measureTHD(samples, f0) {
  const measure = createMeasurementAccumulator({
    step: 1, thd: { frequency: f0, sampleCount: samples.length },
  });
  measure.push(samples);
  const { value, warnings } = measure.result().thd;
  assert.ok(!warnings.includes('f0-off-peak'));
  return value;
}

async function drain(job, progress = () => {}) {
  for (;;) {
    const { value, done } = await job.next();
    if (done) return value;
    progress(value);
  }
}

async function rejection(fn) {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

function thrown(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected an exception');
}

test('THD f0 plan bounds FFT and reads by block length', () => {
  const plan = planF0(1e8, 1e-9);
  assert.equal(F0_DEFAULTS.blockLength, BLOCK_SAMPLES);
  assert.ok([F0_DEFAULTS, F0_STATUSES, F0_WARNINGS].every(Object.isFrozen));
  assert.equal(plan.length, BLOCK_SAMPLES);
  assert.deepEqual(plan.blocks.map((b) => b.first), [0, 49868928, 99737856]);
  assert.ok(plan.blocks.every((b) => b.count === plan.length));
  assert.deepEqual(plan.whole, { first: 0, count: 99876864, factor: 381 });
  assert.equal(plan.bytes, 12713992);
  assert.equal(plan.total, 100663296);
  assert.equal(planF0(1e6, 1e-9).bytes, plan.bytes);
  assert.deepEqual(planF0(3000, 1), {
    count: 3000, dt: 1, length: 3000, blocks: [{ first: 0, count: 3000 }], whole: null,
    df: 1 / 3000, limits: { minF0: 4 * (1 / 3000), maxF0: 1496 * (1 / 3000) },
    bins: 1493, bytes: 473736, total: 3000,
  });
  assert.equal(planF0(L, 1).bytes, 263176);
  for (const [count, firsts, factor, wideCount] of [
    [5000, [452], null, null], [10240, [0, 6144], 2, 8192], [12293, [0, 4098, 8197], 3, 12288],
  ]) {
    const layout = planF0(count, 1, OPTIONS);
    assert.deepEqual(layout.blocks.map((b) => b.first), firsts);
    assert.equal(layout.whole?.factor ?? null, factor);
    assert.equal(layout.whole?.count ?? null, wideCount);
  }
  assert.deepEqual(planF0(1e8, 1e-9, { maxBlocks: 1 }).blocks, [{ first: 49868928, count: BLOCK_SAMPLES }]);
  assert.deepEqual(planF0(0, 1).blocks, []);
  assert.deepEqual(planF0(63, 1), {
    count: 63, dt: 1, length: 63, blocks: [], whole: null, df: null,
    limits: null, bins: 0, bytes: 65536, total: 0,
  });
  assert.deepEqual(planF0(64, 1).blocks, [{ first: 0, count: 64 }]);
  assert.deepEqual(plan.limits, { minF0: 4 * plan.df, maxF0: (plan.length / 2 - 4) * plan.df });
});

test('THD f0 rejects invalid plan, threshold and whole-pass arguments', () => {
  for (const args of [
    [-1, 1], [64.5, 1], [2 ** 53, 1], [NaN, 1], [64, 0], [64, -1], [64, Infinity],
    [64, NaN], [64, Number.MIN_VALUE], [64, 1, { blockLength: 63 }],
    [64, 1, { blockLength: 64.25 }], [64, 1, { blockLength: 2 ** 53 }],
    [64, 1, { maxBlocks: 0 }], [64, 1, { maxBlocks: 4 }], [64, 1, { maxBlocks: 1.5 }],
  ]) assert.ok(thrown(() => planF0(...args)) instanceof RangeError);
  assert.ok(thrown(() => f0ThresholdDb(0, 10)) instanceof RangeError);
  assert.ok(thrown(() => createF0WholePass(planF0(L, 1), { stage: 'blocks' })) instanceof RangeError);
  assert.ok(thrown(() => createF0WholePass(planF0(N, 1, OPTIONS), { stage: 'refined' })) instanceof RangeError);
});

test('THD f0 Gamma thresholds agree with the reference table', () => {
  const expected = [[14.8127, 13.8530], [11.5932, 10.7331], [10.0361, 10]];
  for (const [i, [large, small]] of expected.entries()) {
    assert.close(f0ThresholdDb(i + 1, 131065) - large, 0, 0.001);
    assert.close(f0ThresholdDb(i + 1, 2041) - small, 0, 0.001);
  }
});

test('THD f0 finds and interpolates a Hann-windowed sine', () => {
  const result = detectF0(wave(L, 100.37 / L, (t) => 2 + 0.7 * Math.sin(t + 0.4)), 1 / L);
  assert.equal(result.status, 'ok');
  assert.equal(result.stage, 'blocks');
  assert.equal(result.blocks, 1);
  assert.equal(result.suggestion, true);
  assert.close(result.f0, 100.37, 0.02 / 100.37);
  assert.equal(result.f0, result.coarseF0);
  assert.equal(result.cycles, result.f0);
  assert.equal(result.confidence, 1);
  assert.equal(result.marginDb, Infinity);
  assert.deepEqual(result.candidates[0].orders, [1]);
  assert.close(result.candidates[0].amplitude / 0.7, 1, 0.02);
  assert.deepEqual(result.limits, { minF0: 4, maxF0: 2044 });
  assert.deepEqual(result.warnings, []);
  for (const cycles of [4.5, 4.71, 10.25, 1000.5, 2040.3, 2043.9]) {
    const sine = wave(L, cycles / L);
    errorBins(detectF0(sine, 1), cycles / L, L, 0.02);
  }
  const odd = 3001;
  errorBins(detectF0(wave(odd, F), 1), F, odd, 0.02);
});

test('THD f0 refines a long sine to whole-range resolution', () => {
  const samples = wave(N, F, (t) => 0.5 + Math.sin(t + 1));
  const result = detectF0(samples, 1, OPTIONS);
  assert.equal(result.stage, 'refined');
  errorBins(result, F, N, 1e-5);
  assert.close((result.coarseF0 - F) * L, 0, 0.02);
});

test('THD f0 streamed chunks match the contiguous and Float32 analyses', () => {
  const samples = wave(N, F, (t) => 0.5 + Math.sin(t + 1));
  const plan = planF0(N, 1, OPTIONS);
  const selected = new Float64Array(plan.blocks.length * L);
  plan.blocks.forEach(({ first, count }, i) => selected.set(samples.subarray(first, first + count), i * L));
  function pushPieces(target, values) {
    const cuts = [0, 1, 8, 4103, values.length];
    for (let i = 0; i + 1 < cuts.length; i++) target.push(values.subarray(cuts[i], cuts[i + 1]));
  }
  const detector = createF0Detector(plan);
  pushPieces(detector, selected);
  const whole = createF0WholePass(plan, detector.result());
  pushPieces(whole, samples);
  assert.deepEqual(whole.result(), detectF0(samples, 1, OPTIONS));
  errorBins(detectF0(Float32Array.from(samples), 1, OPTIONS), F, N, 1e-4);
});

test('THD f0 suggestion passes the THD peak check and preserves the harmonic ratio', () => {
  const samples = wave(N, F, harmonics);
  const result = detectF0(samples, 1, OPTIONS);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.candidates[0].orders, [1, 2, 3, 5]);
  assert.equal(result.confidence, 1);
  const expected = 100 * Math.hypot(0.3, 0.1, 0.05);
  assert.close(measureTHD(samples, result.f0), expected, 1e-6);
});

test('THD f0 detects the odd harmonics of a square wave', () => {
  const f = 0.0091;
  const result = detectF0(wave(N, f, (t) => Math.sin(t + 0.2) >= 0 ? 1 : -1), 1, OPTIONS);
  assert.deepEqual(result.candidates[0].orders, [1, 3, 5, 7, 9]);
  errorBins(result, f, N, 1e-3);
});

test('THD f0 resolves related peaks when the lower fundamental carries enough power', () => {
  for (const [bin, duty] of [[20.3, 0.02], [5.3, 0.1]]) {
    const f = bin / L;
    const result = detectF0(wave(N, f, (_, i) => (f * i) % 1 < duty ? 1 : 0), 1, OPTIONS);
    errorBins(result, f, N, 1e-3);
  }
  const f = 30.3 / L;
  const second = (a) => detectF0(wave(3 * L, f, (t) => a * Math.sin(t) + Math.sin(2 * t + 1)), 1, OPTIONS);
  const ambiguous = second(0.5);
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.f0, null);
  assert.close(ambiguous.candidates[0].bin - 30.3, 0, 0.02);
  assert.close(ambiguous.candidates[1].bin - 60.6, 0, 0.02);
  errorBins(second(0.8), f, 3 * L, 0.02);
  const weak = wave(N, 0.01, (t) => Math.sin(2 * t) + 0.05 * Math.sin(t));
  assert.equal(detectF0(weak, 1, OPTIONS).status, 'ambiguous');
});

test('THD f0 asks for manual input when unrelated tones contend', () => {
  const f = 0.01;
  for (const [ratio, status, margin] of [
    [1, 'ambiguous', null], [0.75, 'ambiguous', 2.499], [0.6, 'ok', 4.437], [0.1, 'ok', 20],
  ]) {
    const samples = wave(N, f, (t, i) => Math.sin(t) + ratio * Math.sin(TAU * 0.013 * i + 1));
    const result = detectF0(samples, 1, OPTIONS);
    assert.equal(result.status, status);
    if (margin !== null) assert.close(result.marginDb - margin, 0, 0.15);
    if (status === 'ok') errorBins(result, f, N, 1e-3);
    else {
      assert.equal(result.f0, null);
      assert.ok(result.confidence < 0.5);
      const [first, second] = result.candidates.map((c) => c.bin).sort((a, b) => a - b);
      assert.close(first - f * L, 0, 0.02);
      assert.close(second - 0.013 * L, 0, 0.02);
    }
  }
});

test('THD f0 rejects seeded white noise, constants and signals below the amplitude floor', () => {
  for (const [count, seeds] of [[L, 50], [3 * L, 20], [N, 20]]) {
    for (let seed = 1; seed <= seeds; seed++) {
      const samples = Float64Array.from({ length: count }, gaussian(seed));
      assert.equal(detectF0(samples, 1, OPTIONS).status, 'no-peak', `count ${count}, seed ${seed}`);
    }
  }
  const random = mulberry32(1);
  const uniform = Float64Array.from({ length: 3 * L }, () => Math.floor(9 * random()));
  const tiny = wave(L, 40.3 / L, (t) => 1 + 1e-13 * Math.sin(t));
  for (const samples of [uniform, new Float64Array(L).fill(3), new Float64Array(L), tiny]) {
    assert.equal(detectF0(samples, 1, OPTIONS).status, 'no-peak');
  }
  const noise = gaussian(3);
  errorBins(detectF0(wave(N, F, (t) => Math.sin(t) + 0.3 * noise()), 1, OPTIONS), F, N, 0.05);
});

test('THD f0 reports short ranges and too few cycles', () => {
  for (const samples of [
    ...[2.5, 3.5, 0.93].map((bin) => wave(L, bin / L)),
    wave(L, 2.5 / L, (t) => Math.sin(t) + 0.3 * Math.sin(3 * t)),
    Float64Array.from({ length: L }, (_, i) => i / L),
  ]) {
    const result = detectF0(samples, 1 / L, OPTIONS);
    assert.equal(result.status, 'too-few-cycles');
    assert.equal(result.f0, null);
    assert.deepEqual(result.candidates, []);
    assert.ok(result.strongest);
  }
  assert.equal(detectF0(wave(L, 4.5 / L), 1 / L).status, 'ok');
  const short = detectF0(new Float64Array(63), 1 / L);
  assert.equal(short.status, 'too-short');
  assert.equal(short.df, null);
  assert.equal(short.thresholdDb, null);
  assert.equal(short.blocks, 0);
  assert.equal(detectF0(wave(64, 0.2), 1 / L).status, 'ok');
});

test('THD f0 wide spectrum recovers the slow fundamental and passes the THD check', () => {
  const f = 2.53 / L;
  const samples = wave(N, f, (t) => Math.sin(t) + 0.1 * Math.sin(3 * t + 0.4));
  const result = detectF0(samples, 1, OPTIONS);
  assert.equal(result.stage, 'wide');
  assert.equal(result.blocks, 1);
  assert.equal(result.df, 1 / N);
  assert.equal(result.f0, result.coarseF0);
  assert.deepEqual(result.candidates[0].orders, [1, 3]);
  errorBins(result, f, N, 0.02);
  assert.close(measureTHD(samples, result.f0) - 10, 0, 0.01);
});

test('THD f0 wide spectrum sees slow tones behind a carrier and guards against aliases', () => {
  const f = 0.5 / L;
  const carrier = wave(N, f, (t, i) => Math.sin(t) + 0.3 * Math.sin(TAU * 300.3 * i / L));
  const pwm = wave(N, 0.75 / L, (t, i) => {
    const tri = 4 * Math.abs((50.5 * i / L) % 1 - 0.5) - 1;
    const a = 0.8 * Math.sin(t) > tri ? 1 : -1;
    const b = 0.8 * Math.sin(t - TAU / 3) > tri ? 1 : -1;
    return a - b;
  });
  for (const [samples, frequency] of [[carrier, f], [pwm, 0.75 / L]]) {
    const result = detectF0(samples, 1, OPTIONS);
    assert.equal(result.stage, 'wide');
    errorBins(result, frequency, N, 0.02);
  }
  const slow = detectF0(wave(N, 2.5 / N), 1, OPTIONS);
  assert.equal(slow.status, 'too-few-cycles');
  assert.equal(slow.stage, 'wide');
  assert.equal(slow.limits.minF0, 4 / N);

  const alias = 1 / 16 + 1e-4;
  const result = detectF0(wave(N, alias), 1, OPTIONS);
  assert.equal(result.stage, 'refined');
  errorBins(result, alias, N, 1e-5);
});

test('THD f0 guards Nyquist and refines high in-band frequencies', () => {
  const nyquist = (_, i) => i % 2 ? -1 : 1;
  for (const samples of [wave(L, (2048 - 2.3) / L), wave(L, 0, nyquist)]) {
    assert.equal(detectF0(samples, 1).status, 'near-nyquist');
  }
  errorBins(detectF0(wave(L, 0.45), 1), 0.45, L, 0.02);
  const f = 40.3 / L;
  errorBins(detectF0(wave(L, f, (t, i) => 0.1 * nyquist(t, i) + Math.sin(t)), 1), f, L, 0.02);
  const high = 0.4501234;
  const result = detectF0(wave(N, high), 1, OPTIONS);
  assert.equal(result.stage, 'refined');
  errorBins(result, high, N, 1e-5);
});

test('THD f0 keeps an exact upper guard bin in band and a huge finite dt usable', () => {
  const n = 64;
  const upper = (n / 2 - 4) / n;
  const result = detectF0(wave(n, upper, (t) => Math.sin(t + 0.3)), 1, { blockLength: n });
  assert.equal(result.status, 'ok');
  assert.equal(result.f0, upper);
  const dt = Number.MAX_VALUE;
  const plan = planF0(n, dt, { blockLength: n });
  assert.ok(plan.df > 0);
  for (const count of [n, 2 * n]) {
    const slow = detectF0(wave(count, 8 / n), dt, { blockLength: n });
    assert.equal(slow.status, 'ok');
    assert.close(slow.f0 * dt, 8 / n, 1e-12);
  }
});

test('THD f0 keeps its coarse value when isolated blocks cannot resolve phase wraps', () => {
  const blockLength = 128;
  const count = 101 * blockLength;
  const f = 20.27 / blockLength;
  const samples = wave(count, f, (t, i) => i >= blockLength && i < count - blockLength ? NaN : Math.sin(t));
  const result = detectF0(samples, 1, { blockLength });
  assert.equal(result.status, 'ok');
  assert.equal(result.stage, 'blocks');
  assert.equal(result.f0, result.coarseF0);
  assert.deepEqual(result.warnings, ['partial-data', 'refine-failed']);
});

test('THD f0 normalization tolerates extreme amplitude and offset scales', () => {
  const f = 0.0123;
  const results = [1e-150, 1, 1e150, 1e299].map((a) =>
    detectF0(wave(N, f, (t) => a * (3 + Math.sin(t))), 1, OPTIONS));
  for (const result of results) {
    assert.equal(result.status, results[1].status);
    assert.close(result.f0 / results[1].f0, 1, 1e-9);
  }
  errorBins(detectF0(wave(N, f, (t) => 1.7e308 * Math.cos(t)), 1, OPTIONS), f, N, 0.1);
});

test('THD f0 skips gaps without losing clean phase blocks', () => {
  const samples = wave(N, F, (t) => 0.5 + Math.sin(t + 1));
  for (const index of [30000, 31000]) {
    samples[index] = NaN;
    const result = detectF0(samples, 1, OPTIONS);
    assert.equal(result.stage, 'refined');
    assert.equal(result.blocks, index === 30000 ? 3 : 2);
    assert.deepEqual(result.warnings, ['partial-data']);
    errorBins(result, F, N, 1e-5);
  }
  samples[100] = NaN;
  samples[62000] = Infinity;
  const result = detectF0(samples, 1, OPTIONS);
  assert.equal(result.status, 'partial-data');
  assert.equal(result.f0, null);
  assert.equal(result.blocks, 0);
  assert.deepEqual(result.warnings, ['partial-data']);
});

test('THD f0 refines a burst and reports a failed refinement when too few blocks qualify', () => {
  const f = 0.0123;
  const burst = detectF0(wave(N, f, (t, i) => i < N / 2 ? Math.sin(t) : 0), 1, OPTIONS);
  assert.equal(burst.stage, 'refined');
  errorBins(burst, f, N, 1e-5);

  const samples = wave(3 * L, f, (t, i) => i >= L && i < 2 * L ? Math.sin(t) : 0);
  const result = detectF0(samples, 1, { ...OPTIONS, maxBlocks: 1 });
  assert.equal(result.status, 'ok');
  assert.equal(result.stage, 'blocks');
  assert.equal(result.f0, result.coarseF0);
  assert.deepEqual(result.warnings, ['refine-failed']);
});

test('THD f0 refinement handles more sub-blocks than its phase buffer can store', () => {
  const blockLength = 64;
  const count = 130 * blockLength;
  const f = 0.16;
  const result = detectF0(wave(count, f), 1, { blockLength });
  assert.equal(result.stage, 'refined');
  errorBins(result, f, count, 1e-5);
});

test('THD f0 job streams clipped flags and monotone progress through both passes', async () => {
  const samples = wave(N, F, harmonics);
  const plan = planF0(N, 1, OPTIONS);
  const expected = detectF0(samples, 1, OPTIONS);
  const controller = createAbort();
  let phase = 'f0-blocks';
  let used = 0;
  const read = async (first, count, { signal }) => {
    await null;
    assert.equal(signal, controller.signal);
    assert.ok(count <= 1000);
    return samples.subarray(first, first + count);
  };
  const result = await drain(f0Job(read, plan, { chunk: 1000, signal: controller.signal }), (p) => {
    assert.ok(p.done > used);
    used = p.done;
    assert.equal(p.total, plan.total);
    if (p.phase === 'f0-whole') phase = p.phase;
    assert.equal(p.phase, phase);
    assert.equal(p.phase, used <= 3 * L ? 'f0-blocks' : 'f0-whole');
  });
  assert.equal(phase, 'f0-whole');
  assert.equal(used, plan.total);
  assert.deepEqual(result, expected);
  for (const clipped of [true, Uint8Array.of(0, 1, 0)]) {
    let reads = 0;
    const marked = await drain(f0Job(async (first, count, options) => ({
      values: await read(first, count, options), clipped: ++reads === 2 ? clipped : [0, 0], codes: [],
    }), plan, { chunk: 1000, signal: controller.signal }));
    assert.deepEqual(marked.warnings, ['clipped']);
    assert.equal(marked.f0, expected.f0);
  }
});

test('THD f0 job honors cancellation, closure and read failures', async () => {
  const plan = planF0(N, 1, OPTIONS);
  const controller = createAbort();
  let reads = 0;
  const read = async (_, count) => {
    reads++;
    return new Float64Array(count);
  };
  const cancelled = f0Job(read, plan, { signal: controller.signal, chunk: 1000 });
  assert.equal((await cancelled.next()).done, false);
  controller.abort();
  assert.equal((await rejection(() => cancelled.next())).name, 'AbortError');
  assert.equal(reads, 1);

  const late = createAbort();
  const duringRead = f0Job(async (_, count) => {
    late.abort();
    return new Float32Array(count);
  }, plan, { signal: late.signal });
  assert.equal((await rejection(() => duringRead.next())).name, 'AbortError');

  const final = createAbort();
  const finalProgress = f0Job(async (_, count) => new Float64Array(count),
    planF0(L, 1), { signal: final.signal });
  assert.equal((await finalProgress.next()).value.done, L);
  final.abort();
  assert.equal((await rejection(() => finalProgress.next())).name, 'AbortError');

  const closed = f0Job(read, plan);
  assert.equal((await closed.next()).done, false);
  assert.equal((await closed.return()).done, true);
  assert.equal((await closed.next()).done, true);
  assert.equal(reads, 2);

  const short = f0Job(async (_, count) => new Float32Array(count - 1), plan, { chunk: 1000 });
  const error = await rejection(() => short.next());
  assert.equal(error.key, 'f0.short-read');
  assert.deepEqual(error.vars, { first: 0, count: 1000 });
  const readerError = new Error('invented read error');
  const broken = f0Job(async () => { throw readerError; }, plan);
  assert.equal(await rejection(() => broken.next()), readerError);

  assert.equal((await drain(f0Job(read, planF0(0, 1)))).status, 'too-short');
  for (const chunk of [0, 1.5, plan.length + 1]) {
    const invalid = f0Job(read, plan, { chunk });
    assert.ok((await rejection(() => invalid.next())) instanceof RangeError);
  }
  assert.equal(reads, 2);
});

test('THD f0 warnings are unique and ordered across both passes', async () => {
  const plan = planF0(2 * L, 1, OPTIONS);
  const samples = wave(plan.count, F);
  samples[100] = NaN;
  const result = await drain(f0Job(async (first, count) => ({
    values: samples.subarray(first, first + count), clipped: first === L,
  }), plan));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.warnings, ['partial-data', 'clipped', 'refine-failed']);
});

test('THD f0 push validates data type, overruns and incomplete reads', () => {
  const plan = planF0(2 * L, 1, OPTIONS);
  const detector = createF0Detector(plan);
  function checkErrors(target, count) {
    assert.ok(thrown(() => target.push([1, 2])) instanceof TypeError);
    assert.equal(thrown(() => target.push(new Float64Array(count + 1))).key, 'f0.overrun');
    assert.equal(thrown(() => target.result()).key, 'f0.incomplete');
  }
  checkErrors(detector, 2 * L);
  detector.push(new Float64Array(2 * L));
  const whole = createF0WholePass(plan, detector.result());
  checkErrors(whole, plan.whole.count);
  whole.push(new Float64Array(), { clipped: true });
  whole.push(new Float64Array(plan.whole.count));
  assert.deepEqual(whole.result().warnings, []);
});

test('THD f0 refines a signal at the default block length', () => {
  const count = 3 * BLOCK_SAMPLES + 1000;
  const dt = 1e-6;
  const f = 50.1234 * dt;
  const plan = planF0(count, dt);
  assert.equal(plan.blocks.length, 3);
  assert.equal(plan.whole.factor, 3);
  const result = detectF0(wave(count, f, (t) => 1 + Math.sin(t) + 0.05 * Math.sin(3 * t)), dt);
  assert.equal(result.stage, 'refined');
  assert.equal(result.blocks, 3);
  assert.equal(result.status, 'ok');
  assert.close((result.f0 * dt - f) * count, 0, 1e-3);
});

test('THD f0 job benchmarks bounded synthetic reads (10^6 unless OAHU_BENCH=1)', async () => {
  const count = BENCH ? 1e8 : 1e6;
  const dt = 1e-9;
  const frequency = 1_234_567.89;
  const plan = planF0(count, dt);
  const step = TAU * frequency * dt;
  let maxRead = 0;
  let samplesRead = 0;
  const start = performance.now();
  const result = await drain(f0Job(async (first, length) => {
    maxRead = Math.max(maxRead, length);
    samplesRead += length;
    const block = new Float64Array(length);
    for (let i = 0; i < length; i++) block[i] = Math.sin(step * (first + i));
    return block;
  }, plan));
  assert.equal(maxRead, plan.length);
  assert.equal(samplesRead, plan.total);
  assert.equal(plan.bytes, 12713992);
  assert.equal(result.stage, 'refined');
  assert.equal(result.status, 'ok');
  assert.close((result.f0 - frequency) * count * dt, 0, 1e-4);
  if (BENCH) console.log(`THD f0 benchmark: ${(performance.now() - start).toFixed(1)} ms, ${plan.bytes} reserved bytes`);
});


test('THD f0 job can abort between compute batches before reporting a read as complete', async () => {
  const length = 32768;
  const input = Float64Array.from({ length }, (_, i) => Math.sin(i / 91));
  const plan = planF0(length, 1 / 32768);
  const controller = createAbort();
  let reads = 0, turns = 0;
  const job = f0Job(async () => { reads++; return input; }, plan, {
    signal: controller.signal,
    async pause() { turns++; controller.abort(); },
  });
  await assert.rejects(() => job.next(), /aborted/);
  assert.equal(turns, 1);
  assert.equal(reads, 1);
  assert.equal((await job.next()).done, true);
});
