import { assert, run, test } from './harness.js';
import { createMeasurementAccumulator } from '../js/measure.js';

test('measure: exact sample metrics and signed area are independent of chunk boundaries', () => {
  const options = { step: 0.5, origin: -1 };
  const whole = createMeasurementAccumulator(options);
  whole.push(Float64Array.of(-2, 0, 2, 4));
  const chunks = createMeasurementAccumulator(options);
  chunks.push(Float32Array.of(-2));
  chunks.push(Float64Array.of());
  chunks.push(Float64Array.of(0, 2));
  chunks.push(Float32Array.of(4));

  const result = whole.result();
  assert.deepEqual(result, chunks.result());
  assert.equal(result.status, 'ok');
  assert.equal(result.finite, 4);
  assert.equal(result.thd, null);
  const { rms, sdev, ...values } = result.values;
  assert.close(rms, Math.sqrt(6));
  assert.close(sdev, Math.sqrt(5));
  assert.deepEqual(values, {
    numPoints: 4, min: -2, max: 4, peakToPeak: 6, mean: 1,
    area: 1.5,
    first: -2, last: 4, xMin: -1, xMax: 0.5,
  });
});

test('measure: counts invalid slots, skips their values and does not integrate across gaps', () => {
  const acc = createMeasurementAccumulator({ origin: -2 });
  acc.push(Float64Array.of(NaN, 1, Infinity));
  acc.push(Float64Array.of(3, 5, -Infinity));
  const { values, status, finite, flags } = acc.result();
  assert.equal(status, 'partial-data');
  assert.deepEqual(flags, ['partial-data']);
  assert.equal(values.numPoints, 6);
  assert.equal(finite, 3);
  assert.equal(values.mean, 3);
  assert.equal(values.area, 4);
  assert.equal(values.first, 1);
  assert.equal(values.last, 5);
  assert.equal(values.xMin, -1);
  assert.equal(values.xMax, 2);
});

test('measure: segments are independent and tied extrema use the earliest sample', () => {
  const first = createMeasurementAccumulator({ origin: -1 });
  const last = createMeasurementAccumulator({ origin: 3 });
  first.push(Float32Array.of(3, 3, 3));
  last.push(Float64Array.of(-3, -3));
  assert.equal(first.result().values.area, 6);
  assert.equal(last.result().values.area, -3);
  assert.equal(first.result().values.xMax, -1);
  assert.equal(last.result().values.xMin, 3);
  assert.equal(last.result().values.sdev, 0);
});

test('measure: empty, invalid and singleton inputs have explicit missing metrics', () => {
  const acc = createMeasurementAccumulator();
  assert.equal(acc.result().status, 'no-data');
  assert.equal(acc.result().values.numPoints, 0);
  acc.push(Float32Array.of(NaN));
  assert.equal(acc.result().status, 'no-data');
  assert.equal(acc.result().values.mean, null);
  acc.push(Float32Array.of(-5));
  const { values } = acc.result();
  assert.equal(values.numPoints, 2);
  assert.equal(values.peakToPeak, 0);
  assert.equal(values.rms, 5);
  assert.equal(values.sdev, 0);
  assert.equal(values.area, null);
  assert.equal(values.xMax, 1);
});

test('measure: compensated scaling handles cancellation and large or small samples', () => {
  const high = createMeasurementAccumulator({ step: 1e-308 });
  high.push(Float64Array.of(1e308, 1e308, 1e308));
  assert.close(high.result().values.area, 2);
  assert.equal(high.result().values.rms, 1e308);
  assert.equal(high.result().values.sdev, 0);
  const alternating = createMeasurementAccumulator();
  alternating.push(Float64Array.of(1e308, 3, -1e308));
  const { values, flags } = alternating.result();
  assert.close(values.mean, 1);
  assert.close(values.rms / 1e308, Math.sqrt(2 / 3));
  assert.close(values.sdev / 1e308, Math.sqrt(2 / 3));
  assert.equal(values.peakToPeak, null);
  assert.deepEqual(flags, ['numeric-overflow']);
  const tiny = createMeasurementAccumulator();
  tiny.push(Float64Array.of(-1e-300, 1e-300));
  assert.close(tiny.result().values.rms / 1e-300, 1);
  assert.close(tiny.result().values.sdev / 1e-300, 1);
});

test('measure: small variation on a large DC offset and known clipping', () => {
  const acc = createMeasurementAccumulator();
  acc.push(Float64Array.of(1e12 - 1, 1e12 + 1), { clipped: true });
  const result = acc.result();
  assert.close(result.values.sdev, 1);
  assert.close(result.values.mean - 1e12, 0);
  assert.equal(result.values.peakToPeak, 2);
  assert.deepEqual(result.flags, ['clipped']);
});

const sampleCount = 1024;
const step = 1 / sampleCount;
const frequency = 16;

function tones(harmonics, offset = 2) {
  return Float64Array.from({ length: sampleCount }, (_, i) => harmonics.reduce(
    (sample, [harmonic, amplitude]) => sample + amplitude * Math.sin(2 * Math.PI * frequency * harmonic * i * step),
    offset,
  ));
}

function thdMeter(options = {}) {
  return createMeasurementAccumulator({ step, thd: { frequency, sampleCount, ...options } });
}

test('measure: THD is the root-sum-square of the harmonics divided by the fundamental', () => {
  const samples = tones([[1, 1], [2, 0.03], [3, 0.04]]);
  for (const window of ['hann', 'rectangular']) {
    const acc = thdMeter({ window });
    acc.push(samples.subarray(0, 19));
    acc.push(samples.subarray(19, 257));
    acc.push(samples.subarray(257));
    const result = acc.result();
    assert.equal(result.thd.status, 'ok');
    assert.close(result.thd.value, 5, 1e-11);
    assert.equal(result.thd.highestHarmonic, 10);
    assert.equal(result.thd.frequency, 16);
    assert.equal(result.thd.window, window);
    const unchunked = thdMeter({ window });
    unchunked.push(samples);
    assert.deepEqual(result, unchunked.result());
  }

  const thirdHarmonic = thdMeter();
  thirdHarmonic.push(tones([[1, 1], [3, 0.1]]));
  assert.close(thirdHarmonic.result().thd.value, 10, 1e-11);
});

test('measure: THD includes order ten and ignores order eleven', () => {
  const pure = thdMeter();
  pure.push(tones([[1, 1]]));
  assert.close(pure.result().thd.value, 0, 1e-11);
  const limited = thdMeter({ window: 'rectangular' });
  limited.push(tones([[1, 1], [10, 0.08], [11, 0.2]]));
  assert.close(limited.result().thd.value, 8, 1e-11);
});

test('measure: THD removes a large DC offset and ignores harmonics at or above Nyquist', () => {
  const acc = thdMeter({ frequency: 128, window: 'rectangular' });
  acc.push(tones([[8, 1], [16, 0.1]], 1e10));
  assert.equal(acc.result().thd.highestHarmonic, 3);
  assert.deepEqual(acc.result().thd.droppedOrders, [4, 5, 6, 7, 8, 9, 10]);
  assert.close(acc.result().thd.value, 10, 1e-4);
  const noHarmonics = thdMeter({ frequency: 256 });
  noHarmonics.push(tones([[16, 1]]));
  assert.equal(noHarmonics.result().thd.status, 'no-harmonics');
});

function inventedRecord(count, cycles, strengths, offset = 0, noise = 0) {
  return Float64Array.from({ length: count }, (_, i) => {
    let value = offset + noise * Math.cos(i * 1.384 + 0.7);
    for (let h = 0; h < strengths.length; h++) {
      value += strengths[h] * Math.sin(2 * Math.PI * cycles * (h + 1) * i / count + 0.19 + h * 0.43);
    }
    return value;
  });
}

// Sample the weighted design matrix explicitly and solve with modified Gram-Schmidt QR.
// This reference uses neither the production Dirichlet sums nor its normal equations.
function referenceThd(samples, cycles, highest, hann = true) {
  const count = samples.length;
  const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const weights = Float64Array.from(samples, (_, i) => hann ? Math.sin(Math.PI * i / count) : 1);
  const signal = samples.map((x, i) => weights[i] * (x - samples[0]));
  const q = [];
  const upper = [];
  const coefficients = [];
  for (let j = 0; j <= 2 * highest; j++) {
    const col = weights.map((w, i) => {
      const angle = 2 * Math.PI * Math.ceil(j / 2) * cycles * i / count;
      return w * (j % 2 ? Math.sin(angle) : Math.cos(angle));
    });
    for (let k = 0; k < j; k++) {
      const r = upper[k][j] = dot(q[k], col);
      for (let i = 0; i < count; i++) col[i] -= r * q[k][i];
    }
    const norm = Math.sqrt(dot(col, col));
    q.push(col.map((v) => v / norm));
    upper.push({ [j]: norm });
    coefficients.push(dot(q[j], signal));
  }
  for (let j = coefficients.length - 1; j >= 0; j--) {
    for (let k = j + 1; k < coefficients.length; k++) coefficients[j] -= upper[j][k] * coefficients[k];
    coefficients[j] /= upper[j][j];
  }
  return 100 * Math.hypot(...coefficients.slice(3)) / Math.hypot(coefficients[1], coefficients[2]);
}

test('measure: THD fits the entered frequency and reports the detuned peak separately', () => {
  const n = 1301;
  const dt = 0.0001;
  const actualCycles = 13.837;
  const enteredCycles = 13.4;
  const samples = inventedRecord(n, actualCycles, [1, 0.03, 0.04], 5000, 0.0003);
  const acc = createMeasurementAccumulator({ step: dt, thd: {
    frequency: enteredCycles / (n * dt), sampleCount: n,
  } });
  const first = samples.slice(0, 200);
  acc.push(first);
  first.fill(0);
  acc.push(samples.subarray(200));
  const r = acc.result().thd;
  assert.equal(r.status, 'ok');
  assert.equal(r.enteredFrequency, enteredCycles / (n * dt));
  assert.equal(r.frequency, enteredCycles / (n * dt));
  assert.equal(r.warning, null);
  assert.close(r.offsetBins, actualCycles - enteredCycles, 2e-6);
  assert.close(r.f0Estimate, actualCycles / (n * dt), 2e-5);
  assert.close(r.value, referenceThd(samples, enteredCycles, 10), 1e-10);
});

test('measure: spectral warning begins beyond one bin on either side', () => {
  const samples = inventedRecord(sampleCount, 16, [1, 0.06]);
  for (const [frequency, status] of [[14.75, 'f0-off-peak'], [15, 'ok'], [17, 'ok'], [17.25, 'f0-off-peak'],
    [22.25, 'f0-off-peak']]) {
    const acc = thdMeter({ frequency });
    acc.push(samples);
    const r = acc.result().thd;
    assert.equal(r.status, status);
    assert.equal(r.warning, status === 'ok' ? null : status);
    assert.equal(r.frequency, frequency);
    assert.close(r.f0Estimate, 16, 1e-8);
    assert.close(r.offsetBins, 16 - frequency, 1e-8);
    assert.close(r.value, referenceThd(samples, frequency, 10), 1e-9);
  }
});

test('measure: joint fit avoids short-record leakage and rectangular refuses fractional cycles', () => {
  const n = 4096;
  for (const cycles of [4.25, 4.5, 6.5]) {
    const samples = inventedRecord(n, cycles, [1]);
    const run = (window, frequency = cycles) => {
      const acc = createMeasurementAccumulator({ step: 1 / n, thd: { frequency, window, sampleCount: n } });
      acc.push(samples);
      return acc.result().thd;
    };
    const hann = run('hann');
    assert.equal(hann.status, 'ok');
    assert.close(hann.value, referenceThd(samples, cycles, 10), 1e-10);
    const rectangular = run('rectangular');
    assert.equal(rectangular.status, 'non-coherent');
    assert.equal(rectangular.value, null);
    assert.equal(rectangular.coherenceError, Math.abs(cycles - Math.round(cycles)));
  }
  const samples = inventedRecord(sampleCount, 16, [1, 0.06]);
  const rect = thdMeter({ frequency: 15.6, window: 'rectangular' });
  rect.push(samples);
  assert.equal(rect.result().thd.status, 'non-coherent');
  assert.equal(rect.result().thd.frequency, 15.6);
  assert.close(rect.result().thd.f0Estimate, 16, 1e-10);
  assert.equal(rect.result().thd.value, null);
  const coherent = thdMeter({ frequency: 15, window: 'rectangular' });
  const detuned = inventedRecord(sampleCount, 15.25, [1]);
  coherent.push(detuned);
  assert.equal(coherent.result().thd.status, 'ok');
  assert.equal(coherent.result().thd.coherenceError, 0);
  assert.close(coherent.result().thd.value, referenceThd(detuned, 15, 10, false), 1e-10);
  const short = thdMeter({ frequency: 3.75 });
  short.push(inventedRecord(sampleCount, 4.25, [1]));
  assert.equal(short.result().thd.status, 'too-few-cycles');
});

test('measure: THD retains all orders strictly below Nyquist at the entered frequency', () => {
  const n = 1000;
  for (const [cycles, highest] of [[166.5, 3], [167, 2], [250, 1]]) {
    const samples = inventedRecord(n, cycles, highest === 3 ? [1, 0.07, 0.02] : [1, 0.07]);
    const acc = createMeasurementAccumulator({ step: 1 / n, thd: {
      frequency: cycles, sampleCount: n,
    } });
    acc.push(samples);
    const r = acc.result().thd;
    assert.equal(r.highestHarmonic, highest);
    assert.deepEqual(r.droppedOrders, [2, 3, 4, 5, 6, 7, 8, 9, 10].filter((h) => h > highest));
    if (highest === 1) {
      assert.equal(r.status, 'no-harmonics');
      assert.equal(r.value, null);
    } else {
      assert.equal(r.status, 'ok');
      assert.close(r.value, referenceThd(samples, r.frequency, highest), 1e-10);
      assert.close(r.value, highest === 2 ? 7 : Math.sqrt(53), 1e-5);
    }
  }
  const detuned = createMeasurementAccumulator({ step: 1 / n, thd: { frequency: 166.5, sampleCount: n } });
  detuned.push(inventedRecord(n, 168, [1, 0.07]));
  const r = detuned.result().thd;
  assert.equal(r.status, 'f0-off-peak');
  assert.equal(r.highestHarmonic, 3);
  assert.deepEqual(r.droppedOrders, [4, 5, 6, 7, 8, 9, 10]);
  assert.close(r.f0Estimate, 168, 1e-8);
});

test('measure: THD excludes rounded and unobservable Nyquist orders', () => {
  const n = 1000;
  const sample = (frequency, dt, noise = 0) => {
    const acc = createMeasurementAccumulator({ step: dt, thd: { frequency, sampleCount: n } });
    acc.push(inventedRecord(n, (frequency * dt) * n, [1, 0.05], 0, noise));
    return acc.result().thd;
  };
  const dt = 0.000004;
  for (const [frequency, order] of [[25000, 5], [12500, 10]]) {
    assert.ok(2 * order * ((frequency * dt) * n) < n);
    const r = sample(frequency, dt);
    assert.equal(r.status, 'ok');
    assert.equal(r.highestHarmonic, order - 1);
    assert.close(r.value, 5, 1e-12);
  }
  const r = sample((n / 2 - 0.001) / 10, 1 / n, 0.0001);
  assert.equal(r.warning, 'harmonic-unobservable');
  assert.equal(r.highestHarmonic, 9);
  assert.deepEqual(r.droppedOrders, [10]);
  assert.close(r.value, 5, 0.0002);
});

test('measure: THD keeps warnings in full-record bins when the peak excerpt is capped', () => {
  const n = 150_001;
  const actual = 1000.25;
  const samples = inventedRecord(n, actual, [1, 0.05]);
  for (const [frequency, status] of [[actual, 'ok'], [actual + 1.001, 'f0-off-peak']]) {
    const acc = createMeasurementAccumulator({ step: 1 / n, thd: { frequency, sampleCount: n } });
    for (let start = 0; start < n; start += 6353) acc.push(samples.subarray(start, start + 6353));
    const { thd } = acc.result();
    assert.equal(thd.status, status);
    assert.close(thd.offsetBins, actual - frequency, 1e-8);
    if (frequency === actual) assert.close(thd.value, 5, 1e-10);
  }
});

test('measure: THD diagnoses missing fundamental, missing data, short records and clipping', () => {
  const noFundamental = thdMeter();
  noFundamental.push(tones([[2, 1]]));
  assert.equal(noFundamental.result().thd.status, 'no-fundamental');
  const constant = thdMeter();
  constant.push(tones([]));
  assert.equal(constant.result().thd.status, 'no-fundamental');

  const samples = tones([[1, 1]]);
  // Decision #42: too few cycles is a warning. Here 2 cycles also hold no fundamental.
  const tooShort = thdMeter({ frequency: 2 });
  tooShort.push(samples);
  assert.equal(tooShort.result().thd.status, 'no-fundamental');
  assert.equal(tooShort.result().thd.warning, 'too-few-cycles');
  assert.deepEqual(tooShort.result().thd.warnings, ['too-few-cycles', 'f0-off-peak']);
  const clipped = thdMeter();
  clipped.push(samples, { clipped: true });
  assert.equal(clipped.result().thd.status, 'clipped');
  const missing = thdMeter();
  missing.push(samples.subarray(0, sampleCount - 1));
  assert.equal(missing.result().thd.status, 'length-mismatch');
  missing.push(Float64Array.of(NaN));
  assert.equal(missing.result().thd.status, 'partial-data');
  missing.push(Float64Array.of(0));
  assert.equal(missing.result().thd.status, 'length-mismatch');
});

test('measure: validates shape, time axis and spectrum options', () => {
  assert.throws(() => createMeasurementAccumulator({ step: 0 }), /step/);
  assert.throws(() => createMeasurementAccumulator({ origin: NaN }), /origin/);
  assert.throws(() => thdMeter({ window: 'triangle' }), /window/);
  assert.throws(() => thdMeter({ frequency: NaN }), /frequency/);
  assert.throws(() => thdMeter({ sampleCount: 1.5 }), /sampleCount/);
  assert.throws(() => thdMeter().push([1]), /Float32Array/);
});

if (typeof process !== 'undefined' && process.versions?.node && process.argv[1]) {
  const { pathToFileURL } = await import('node:url');
  if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    const result = await run((line) => console.log(line));
    process.exitCode = result.fail ? 1 : 0;
  }
}
