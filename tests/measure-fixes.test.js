// Regression tests for the plan2 measure review: comb-shaped Top/Base histograms, sequence Value,
// THD on empty clipped chunks, few cycles and the one-bin peak check on long records.
import { assert, run, test } from './harness.js';
import { createLevelAccumulator, createEdgeAccumulator, sequenceEdgeStatistics } from '../js/measure-edges.js';
import { createMeasurementAccumulator, thdBytes } from '../js/measure.js';

function levelsOf(samples) {
  const accumulator = createLevelAccumulator();
  accumulator.push(samples);
  return accumulator.result();
}

function noise(seed) {
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 0.5) / 2 ** 32;
  return () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
}

test('levels: combs from coherent sampling or few codes are not two neighbouring levels', () => {
  for (const sigma of [0, 0.01]) {
    const gauss = noise(5);
    const sine = Float64Array.from({ length: 50_000 }, (_, i) => Math.sin(2 * Math.PI * i / 20 + 0.3) + sigma * gauss());
    const levels = levelsOf(sine);
    assert.equal(levels.method, 'min-max');
    assert.equal(levels.top, levels.max);
    assert.equal(levels.base, levels.min);
  }
  for (const codes of [3, 4, 6, 8, 12]) {
    const families = {
      triangle: (u) => (u < 0.5 ? 2 * u : 2 - 2 * u),
      sawtooth: (u) => u,
      sine: (u) => (Math.sin(2 * Math.PI * u) + 1) / 2,
    };
    for (const [name, shape] of Object.entries(families)) {
      const samples = Float64Array.from({ length: 60_000 }, (_, i) => Math.round(shape((i / 333.37) % 1) * codes) / codes);
      const levels = levelsOf(samples);
      assert.ok(levels.top === 1 && levels.base === 0, `${name} over ${codes} codes: ${levels.base}..${levels.top}`);
    }
  }
  const sawtooth = levelsOf(Float64Array.from({ length: 20_000 }, (_, i) => (i % 10) / 10));
  assert.equal(sawtooth.method, 'min-max');
});

test('levels: few-code and long-ramp signals keep their two levels', () => {
  const gauss = noise(9);
  const square = Float64Array.from({ length: 100_000 }, (_, i) => Math.round(6 * Number(i % 200 < 100) + 0.5 * gauss()));
  const few = levelsOf(square);
  assert.equal(few.method, 'bimodal');
  assert.ok(Math.abs(few.top - 6) < 0.1 && Math.abs(few.base) < 0.1, `${few.base}..${few.top}`);

  const pulse = [0, 0, 0, 1, 2, 3, 4, 4, 4, 4, 3, 2, 1, 0, 0, 0];
  const trapezoid = levelsOf(Float64Array.from({ length: 4800 }, (_, i) => pulse[i % pulse.length]));
  assert.equal(trapezoid.method, 'bimodal');
  assert.equal(trapezoid.top, 4);
  assert.equal(trapezoid.base, 0);

  const ring = [-2, -1, ...Array(25).fill(0), 13, 11, ...Array(24).fill(10)];
  const ringing = levelsOf(Float64Array.from({ length: ring.length * 300 }, (_, i) => ring[i % ring.length]));
  assert.equal(ringing.method, 'bimodal');
  assert.equal(ringing.top, 10);
  assert.equal(ringing.base, 0);

  // Continuous ramps between flat levels are not a comb.
  for (const [make, base] of [
    [(i) => Math.max(-1, Math.min(1, 1.2 * Math.sin(2 * Math.PI * i / 333.7))), -1],
    [(i) => { const u = (i % 1000) / 1000; return u < 0.3 ? u / 0.3 : u < 0.5 ? 1 : u < 0.8 ? 1 - (u - 0.5) / 0.3 : 0; }, 0],
  ]) {
    const gaussian = noise(17);
    const levels = levelsOf(Float64Array.from({ length: 100_000 }, (_, i) => make(i) + 0.01 * gaussian()));
    assert.equal(levels.method, 'bimodal');
    assert.ok(Math.abs(levels.top - 1) < 0.02 && Math.abs(levels.base - base) < 0.02, `${levels.base}..${levels.top}`);
  }
});

test('sequence Value is the last segment Value under mean aggregation', () => {
  const segment = (periods, aggregation) => {
    const samples = Float64Array.from(periods.flatMap((p) => Array.from({ length: p }, (_, j) => Number(j < p / 2))));
    const levels = createLevelAccumulator();
    levels.push(samples);
    const edges = createEdgeAccumulator(levels.result(), { aggregation });
    edges.push(samples);
    return { edges: edges.result() };
  };
  for (const aggregation of ['last', 'mean']) {
    const segments = [segment(Array(20).fill(10), aggregation), segment([10, 14, 10, 14, 6, 6], aggregation)];
    const last = segments[1].edges.parameters.period;
    const sequence = sequenceEdgeStatistics(segments).period;
    assert.equal(sequence.value, last.value);
    assert.equal(sequence.last, last.last);
    assert.equal(sequence.count, segments[0].edges.parameters.period.count + last.count);
    if (aggregation === 'mean') assert.ok(last.value !== last.last);
  }
});

const n = 10_000;
function record(cycles, { count = n, second = 0.05, offset = 0, sigma = 0, seed = 1 } = {}) {
  const gauss = noise(seed);
  return Float64Array.from({ length: count }, (_, i) => {
    const phase = 2 * Math.PI * (cycles + offset) * (i / count);
    return Math.sin(phase + 0.4) + second * Math.sin(2 * phase + 1) + sigma * gauss();
  });
}

function thd(samples, cycles, chunks = [samples.length], options = {}) {
  const count = samples.length;
  const accumulator = createMeasurementAccumulator({ step: 1 / count, thd: { frequency: cycles, sampleCount: count, ...options } });
  let start = 0;
  for (const end of chunks) {
    accumulator.push(samples.subarray(start, end), end === start ? { clipped: true } : {});
    start = end;
  }
  return accumulator.result();
}

test('THD: an empty chunk marked clipped changes nothing', () => {
  const samples = record(50);
  const plain = thd(samples, 50);
  const split = thd(samples, 50, [5000, 5000, n]);
  assert.deepEqual(split, plain);
  assert.equal(split.thd.status, 'ok');
  assert.close(split.thd.value, 5, 1e-9);
});

test('THD: too few cycles keeps the value and warns', () => {
  for (const cycles of [1, 1.5, 2, 3, 3.99]) {
    const { thd: result } = thd(record(cycles), cycles);
    assert.equal(result.status, 'too-few-cycles');
    assert.equal(result.warning, 'too-few-cycles');
    assert.deepEqual(result.warnings, ['too-few-cycles']);
    assert.close(result.value, 5, 1e-8);
  }
  const enough = thd(record(4), 4).thd;
  assert.equal(enough.status, 'ok');
  assert.deepEqual(enough.warnings, []);
  const noisy = thd(record(2, { sigma: 0.01 }), 2).thd;
  assert.equal(noisy.status, 'too-few-cycles');
  assert.close(noisy.value, 5, 0.01);
  const offPeak = thd(record(3, { offset: 1.5 }), 3).thd;
  assert.deepEqual(offPeak.warnings, ['too-few-cycles', 'f0-off-peak']);
  assert.equal(offPeak.status, 'too-few-cycles');
  assert.equal(typeof offPeak.value, 'number');
  // Under one cycle the columns are nearly collinear: no value.
  const subCycle = thd(record(0.5), 0.5).thd;
  assert.equal(subCycle.status, 'too-few-cycles');
  assert.equal(subCycle.value, null);
  assert.ok(thdBytes(n, 2, 1 / n) > 0);
  assert.equal(thdBytes(n, 0.5, 1 / n), 0);
});

test('THD: the one-bin check uses the whole record beyond the 131,072-sample excerpt', () => {
  // Strong noise moves the excerpt estimate by several hundredths of a bin: for these records it
  // crossed the one-bin line both ways.
  const count = 600_000;
  for (const [offset, status] of [[0.97, 'ok'], [-1.03, 'f0-off-peak']]) {
    const samples = record(1500.25, { count, offset, sigma: 3, seed: 2, second: 0.02 });
    const result = thd(samples, 1500.25).thd;
    assert.ok(Math.abs(result.offsetBins - offset) < 0.02, `offsetBins ${result.offsetBins}, true ${offset}`);
    assert.equal(result.status, status);
  }
  const long = 150_001;
  const tone = (offset, other = 0, window = 'hann') => {
    const samples = record(1000, { count: long, offset });
    for (let i = 0; i < long; i++) samples[i] += other * Math.sin(2 * Math.PI * 5000.5 * i / long);
    return thd(samples, 1000, [long], { window }).thd;
  };
  // Noise-free: exact within two bins, the excerpt estimate beyond them. A weaker tone elsewhere
  // changes nothing, a stronger one is the spectral peak.
  for (const [offset, other, window] of [[-0.999, 0.5], [1.001, 0, 'rectangular'], [-2.6]]) {
    const result = tone(offset, other, window);
    assert.close(result.offsetBins, offset, 1e-7);
    assert.equal(result.status, Math.abs(offset) > 1 ? 'f0-off-peak' : 'ok');
  }
  const strong = tone(0, 2);
  assert.equal(strong.status, 'f0-off-peak');
  assert.close(strong.offsetBins, 4000.5, 1e-6);
  // A slow tone uses a strided excerpt.
  const slow = thd(record(12.5, { count: 300_000, offset: 0.6 }), 12.5).thd;
  assert.equal(slow.status, 'ok');
  assert.close(slow.offsetBins, 0.6, 1e-4);
});

if (typeof process !== 'undefined' && process.versions?.node && process.argv[1]) {
  const { pathToFileURL } = await import('node:url');
  if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const result = await run((line) => console.log(line));
    process.exitCode = result.fail ? 1 : 0;
  }
}
