import { assert, test } from './harness.js';
import { fft, prepareSpectrum, spectrum, spectrumBytes, spectrumPlan, spectrumWorkspace, windowWeights } from '../js/fft.js';
import { complexMagnitude } from '../js/functions.js';

function samplesEqual(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.close(actual[i], expected[i], 1e-10, `bin ${i}`);
  }
}

function dft(real, imaginary) {
  const n = real.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < n; i++) {
      const angle = -2 * Math.PI * (k * i % n) / n;
      re[k] += real[i] * Math.cos(angle) - imaginary[i] * Math.sin(angle);
      im[k] += real[i] * Math.sin(angle) + imaginary[i] * Math.cos(angle);
    }
  }
  return { real: re, imaginary: im };
}

test('Fc FFT matches a direct complex DFT for singleton, radix-2, odd and composite lengths', () => {
  for (const n of [1, 2, 3, 4, 5, 6, 8, 12, 17, 32, 63, 101, 128]) {
    const real = Float64Array.from({ length: n }, (_, i) => (i % 5) - 2);
    const imaginary = Float64Array.from({ length: n }, (_, i) => (i % 7) - 3);
    const expected = dft(real, imaginary);
    const result = fft(real, imaginary);
    samplesEqual(result.real, expected.real);
    samplesEqual(result.imaginary, expected.imaginary);
    assert.equal(real[0], -2);
    assert.equal(imaginary[0], -3);
  }
});

test('Fc FFT periods and coefficients match the specified windows', () => {
  samplesEqual(windowWeights('rectangular', 4), [1, 1, 1, 1]);
  samplesEqual(windowWeights('hann', 4), [0, 0.5, 1, 0.5]);
  samplesEqual(windowWeights('hanning', 4), [0, 0.5, 1, 0.5]);
  samplesEqual(windowWeights('vonHann', 4), [0, 0.5, 1, 0.5]);
  samplesEqual(windowWeights('hamming', 4), [0.08, 0.54, 1, 0.54]);
  samplesEqual(windowWeights('hann', 1), [1]);
  assert.throws(() => windowWeights('constructor', 3), /unknown/);
});

test('Fc FFT windows follow the HDO p. 68 table within its rounding and the Flat Top ENBW exception', () => {
  // Measure the fractional-bin response directly from the weights.
  const table = [
    ['rectangular', 1, -13, 3.92, 1, 0],
    ['hann', 2, -32, 1.42, 1.5, -6.02],
    ['hamming', 2, -43, 1.78, 1.37, -5.35],
    ['flatTop', 3, -44, 0.01, 2.97, -11.05],
    ['blackmanHarris', 3, -67, 1.13, 1.71, -7.53],
  ];
  const n = 512;
  for (const [name, firstNull, sidelobe, scallop, enbw, gain] of table) {
    const weights = windowWeights(name, n);
    const sum = weights.reduce((total, w) => total + w, 0);
    const squared = weights.reduce((total, w) => total + w * w, 0);
    const db = (bin) => {
      let re = 0;
      let im = 0;
      for (let i = 0; i < n; i++) {
        const phase = -2 * Math.PI * bin * i / n;
        re += weights[i] * Math.cos(phase);
        im += weights[i] * Math.sin(phase);
      }
      return 20 * Math.log10(Math.hypot(re, im) / sum);
    };
    let highest = -Infinity;
    for (let k = firstNull * 50; k <= n * 25; k++) highest = Math.max(highest, db(k / 50));
    assert.ok(Math.abs(highest - sidelobe) < 0.65, `${name} sidelobe ${highest}`);
    assert.ok(Math.abs(-db(0.5) - scallop) < 0.035, `${name} scallop loss`);
    assert.ok(Math.abs(n * squared / sum ** 2 - enbw) < 0.009, `${name} ENBW`);
    assert.ok(Math.abs(20 * Math.log10(sum / n) - gain) < 0.055, `${name} coherent gain`);
  }
});

test('Fc FFT window gain and zero fill match direct DFT on an invented signal', () => {
  const input = [2, 3, -1, 4, -5];
  for (const window of ['rectangular', 'hann', 'hamming', 'flatTop', 'blackmanHarris']) {
    const weights = windowWeights(window, input.length);
    const weighted = [...input.map((v, i) => v * weights[i]), 0, 0, 0];
    const reference = dft(weighted, new Float64Array(weighted.length));
    const gain = weights.reduce((sum, value) => sum + value, 0);
    const bins = [0, 1, 2, 3, 4].map((k) => {
      const d = k === 0 || k === 4 ? 1 : 2;
      return d * Math.hypot(reference.real[k], reference.imaginary[k]) / gain;
    });
    const result = spectrum(input, 0.25, { lengthMode: 'zeroFill', window });
    samplesEqual(result.values, bins);
    assert.equal(result.dt, 0.5);
    assert.equal(result.length, 8);
    assert.equal(result.used, 5);
  }
});

test('Fc FFT one-sided spectra have expected DC, Nyquist and interior scaling', () => {
  const tone = [1, 0, -1, 0];
  const a = spectrum(tone, 0.25);
  samplesEqual(a.values, [0, 1, 0]);
  assert.equal(a.t0, 0);
  assert.equal(a.dt, 1);
  assert.equal(a.hUnit, 'Hz');
  assert.equal(a.unit, 'V');
  samplesEqual(spectrum([2, 2, 2], 0.25).values, [2, 0]);
  samplesEqual(spectrum([1, -1, 1, -1], 0.25).values, [0, 0, 1]);
  samplesEqual(spectrum([1, 0, 0], 1).values, [1 / 3, 2 / 3]);
  samplesEqual(spectrum([1, 2, 3, 4], 0.25, { suppressDC: true }).values,
    [0, Math.sqrt(2), 0.5]);
});

test('Fc FFT has complex, phase, power and PSD outputs with declared units', () => {
  const sine = [0, 1, 0, -1];
  samplesEqual(spectrum(sine, 0.5, { output: 'real' }).values, [0, 0, 0]);
  samplesEqual(spectrum(sine, 0.5, { output: 'imaginary' }).values, [0, -1, 0]);
  const phase = spectrum(sine, 0.5, { output: 'phase' });
  assert.close(phase.values[1], -90);
  assert.equal(phase.unit, '°');
  const power = spectrum(sine, 0.5, { output: 'powerSpectrum' });
  samplesEqual(power.values, [0, 0.01, 0]);
  assert.equal(power.unit, 'W');
  const defaultDensity = spectrum(sine, 0.5, { output: 'powerDensity' });
  samplesEqual(defaultDensity.values, [0, 0.02, 0]);
  assert.equal(defaultDensity.unit, 'W/Hz');
  const density = spectrum(sine, 0.5, { output: 'powerDensity', impedance: 100 });
  samplesEqual(density.values, [0, 0.01, 0]);
  assert.equal(density.unit, 'W/Hz');
  assert.equal(spectrum(sine, 0.5, { output: 'powerDensity', unit: 'A' }).unit, 'A^2/Hz');
  const ampPower = spectrum(sine, 0.5, { output: 'powerSpectrum', unit: 'A' });
  samplesEqual(ampPower.values, [0, 0.5, 0]);
});

test('Fc spectrum defaults to one million points, with an explicit full-record policy', () => {
  assert.deepEqual(spectrumPlan(1_048_576), { length: 1_000_000, used: 1_000_000, bytes: 95_633_160 });
  assert.deepEqual(spectrumPlan(1_048_576, { lengthMode: 'exact' }),
    { length: 1_048_576, used: 1_048_576, bytes: 29_622_280 });
  const signal = new Float64Array(1_048_576);
  signal[1_000_000] = 1_048_576;
  const capped = spectrum(signal, 1);
  const full = spectrum(signal, 1, { lengthMode: 'exact' });
  assert.equal(capped.length, 1_000_000);
  assert.equal(capped.used, 1_000_000);
  assert.equal(capped.values[0], 0);
  assert.equal(full.length, 1_048_576);
  assert.equal(full.used, 1_048_576);
  assert.equal(full.values[0], 1);
});

test('Fc FFT complex components match a direct DFT and SPACK equals Magnitude', () => {
  for (const input of [[5, -2, 3, 1, 0], [5, -2, 3, 1, 0, -1]]) {
    const expected = dft(input, new Float64Array(input.length));
    const real = spectrum(input, 0.2, { output: 'real' }).values;
    const imaginary = spectrum(input, 0.2, { output: 'imaginary' }).values;
    for (let k = 0; k < real.length; k++) {
      const factor = (k === 0 || 2 * k === input.length ? 1 : 2) / input.length;
      assert.close(real[k], factor * expected.real[k]);
      assert.close(imaginary[k], factor * expected.imaginary[k]);
    }
    assert.deepEqual(complexMagnitude(real, imaginary), spectrum(input, 0.2).values);
  }
});

test('Fc FFT avoids intermediate overflow on radix-2 and Bluestein paths', () => {
  const max = Number.MAX_VALUE;
  for (const n of [2, 5, 8, 17]) {
    const values = spectrum(Array(n).fill(max), 1).values;
    assert.equal(values[0], max);
    for (const v of values.slice(1)) assert.close(v / max, 0);
    assert.equal(spectrum(Array(n).fill(-max), 1, { output: 'real' }).values[0], -max);
  }
  assert.equal(spectrum([max, -max], 1).values[1], max);
  assert.equal(fft([max, max, -max, -max]).real[0], 0);
  assert.ok(Number.isNaN(spectrum([max, max, -max, -max], 1).values[1]), 'an unrepresentable magnitude is a gap');
  assert.close(spectrum([1e200], 1, { output: 'powerSpectrum', impedance: 1e200 }).values[0], 1e200);
  assert.close(spectrum([1e180], 1e-200, { output: 'powerDensity', impedance: 1 }).values[0], 1e160);
});

test('Fc FFT truncation, explicit lengths, budget estimates and invalid options', () => {
  const truncated = spectrum([2, 2, 2, 2, 99], 1, { lengthMode: 'truncate' });
  assert.equal(truncated.used, 4);
  assert.equal(truncated.length, 4);
  samplesEqual(truncated.values, [2, 0, 0]);
  const explicit = spectrum([2, 2, 2], 1, { length: 6 });
  assert.equal(explicit.used, 3);
  assert.equal(explicit.length, 6);
  assert.close(explicit.values[0], 2);
  assert.ok(spectrumBytes(5) > spectrumBytes(5, { lengthMode: 'zeroFill' }));
  assert.throws(() => spectrum([], 1), /length/);
  assert.throws(() => spectrum([1, NaN], 1), /gap/);
  assert.throws(() => spectrum([1], 0), /interval/);
  assert.throws(() => spectrum([1], 1, { length: 3, lengthMode: 'truncate' }), /explicit length/);
  assert.throws(() => spectrum([1], 1, { output: 'powerSpectrum', impedance: 0 }), /impedance/);
});

test('FFT split bin spans match the synchronous spectrum across outputs and windows', async () => {
  const samples = Float64Array.of(0, 2, 0, -2, 1);
  const windows = ['rectangular', 'hann', 'hamming', 'blackmanHarris', 'flatTop'];
  const outputs = ['real', 'imaginary', 'magnitude', 'phase', 'powerSpectrum', 'powerDensity'];
  for (const window of windows) for (const output of outputs) for (const length of [1, 4, 5, 8]) {
    const options = { length, window, output, suppressDC: true };
    const workspace = spectrumWorkspace(samples.length, 0.25, options);
    for (const scale of [1, -2]) {
      const sweep = samples.map((sample) => sample * scale);
      const expected = spectrum(sweep, 0.25, options);
      for await (const _ of prepareSpectrum(workspace,
        (first, count) => Promise.resolve(sweep.subarray(first, first + count)), { block: 2 })) { /* consume steps */ }
      const actual = [...workspace.readBins(0, 1), ...workspace.readBins(1, workspace.count)];
      assert.equal(workspace.dt, expected.dt);
      assert.equal(actual.length, expected.values.length);
      actual.forEach((value, k) => assert.close(value, expected.values[k], 1e-12));
    }
  }
});

test('FFT miniature voltage tone has the expected Hz grid and one-sided scales', () => {
  const samples = [0, 2, 0, -2];
  const outputs = { magnitude: [0, 2, 0], real: [0, 0, 0], imaginary: [0, -2, 0],
    phase: [0, -90, 0], powerSpectrum: [0, 0.04, 0], powerDensity: [0, 0.04, 0] };
  for (const [output, expected] of Object.entries(outputs)) {
    const result = spectrum(samples, 0.25, { output });
    assert.equal(result.t0, 0);
    assert.equal(result.dt, 1);
    assert.equal(result.hUnit, 'Hz');
    result.values.forEach((value, i) => assert.close(value, expected[i], 1e-12));
  }
  assert.close(spectrum(samples, 0.25, { output: 'powerSpectrum', impedance: 100 }).values[1], 0.02, 1e-12);
  const suppressed = spectrum([2, 2, 2, 2], 0.25, { suppressDC: true });
  assert.deepEqual([...suppressed.values], [0, 0, 0]);
  assert.equal(suppressed.dt, 1);
});
