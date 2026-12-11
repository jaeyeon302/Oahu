// Real-input spectra on a uniform seconds grid. The FFT uses the negative-exponential
// convention, with an unnormalized forward transform. No power-of-two input restriction.

import { combineUnits, sameUnits } from './functions.js';
import { checkAborted } from './range-decode.js';

const BATCH = 65536;
export const FFT_GAP = 'FFT input has a gap';

function nextPowerOfTwo(n) {
  let m = 1;
  while (m < n) m *= 2;
  return m;
}

function checkLength(n) {
  // The radix-2 permutation below uses JavaScript's signed 32-bit bitwise operators.
  if (!Number.isSafeInteger(n) || n < 1 || n > 2 ** 30) throw new RangeError('FFT length out of range');
}

const TWIDDLE_TABLE = 32768; // factors of one small stage: 512 KiB for both tables
const STREAMS = 16; // a stage with at most this many blocks steps the factor instead

function twiddleCount(n) {
  return Math.min(Math.floor(n / (4 * STREAMS)), TWIDDLE_TABLE);
}

export function fftTwiddleBytes(radixLength) {
  const count = twiddleCount(radixLength);
  return count > 1 ? 16 * count : 0;
}

function twiddles(n) {
  const count = twiddleCount(n);
  return count > 1 ? [new Float64Array(count), new Float64Array(count)] : [null, null];
}

function tableBatch(real, imaginary, cosines, sines, half, at, end) {
  for (let start = at; start < end; start += 2 * half) {
    for (let i = 0; i < half; i++) {
      const left = start + i;
      const right = left + half;
      const c = cosines[i];
      const s = sines[i];
      const re = real[right] * c - imaginary[right] * s;
      const im = real[right] * s + imaginary[right] * c;
      real[right] = real[left] - re;
      imaginary[right] = imaginary[left] - im;
      real[left] += re;
      imaginary[left] += im;
    }
  }
}

function* radix2(real, imaginary, inverse, [cosines, sines]) {
  const n = real.length;
  let reverse = 0;
  const stages = 1 + Math.log2(n) + Number(inverse);
  let stage = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (reverse & bit) {
      reverse ^= bit;
      bit >>= 1;
    }
    reverse ^= bit;
    if (i < reverse) {
      const re = real[i];
      const im = imaginary[i];
      real[i] = real[reverse];
      imaginary[i] = imaginary[reverse];
      real[reverse] = re;
      imaginary[reverse] = im;
    }
    if (i % BATCH === 0) yield (i / n) / stages;
  }
  yield ++stage / stages;
  const tableSize = cosines?.length ?? 0;
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const angle = (inverse ? 2 : -2) * Math.PI / size;
    // Use the same factors in both loop orders. Small stages run over consecutive sample blocks.
    if (half > 1 && half <= tableSize && n / size > STREAMS) {
      for (let i = 0; i < half; i++) {
        cosines[i] = Math.cos(angle * i);
        sines[i] = Math.sin(angle * i);
      }
      // Both lengths are powers of two, and each group contains at most BATCH butterflies.
      for (let at = 0; at < n; at += 2 * BATCH) {
        const end = Math.min(n, at + 2 * BATCH);
        tableBatch(real, imaginary, cosines, sines, half, at, end);
        if (end < n) yield (stage + end / n) / stages;
      }
      yield ++stage / stages;
      continue;
    }
    let done = 0;
    for (let i = 0; i < half; i++) {
      const c = Math.cos(angle * i);
      const s = Math.sin(angle * i);
      for (let left = i; left < n; left += size) {
        const right = left + half;
        const re = real[right] * c - imaginary[right] * s;
        const im = real[right] * s + imaginary[right] * c;
        real[right] = real[left] - re;
        imaginary[right] = imaginary[left] - im;
        real[left] += re;
        imaginary[left] += im;
        if (++done % BATCH === 0) yield (stage + 2 * done / n) / stages;
      }
    }
    yield ++stage / stages;
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      real[i] /= n;
      imaginary[i] /= n;
      if ((i + 1) % BATCH === 0) yield (stage + (i + 1) / n) / stages;
    }
  }
}

// Bluestein expresses e^(-2πijk/n) as two negative chirps and a positive convolution
// chirp. The convolution is linear over the required indices, padded to >= 2n - 1.
function convolutionOf(n) {
  if ((n & (n - 1)) === 0) return null;
  const size = nextPowerOfTwo(2 * n - 1);
  checkLength(size);
  return Array.from({ length: 4 }, () => new Float64Array(size));
}

function* bluestein(real, imaginary, [ar, ai, br, bi], tables) {
  const n = real.length;
  const size = ar.length;
  for (let i = 0; i < size; i += BATCH) {
    const end = Math.min(i + BATCH, size);
    ar.fill(0, i, end);
    ai.fill(0, i, end);
    br.fill(0, i, end);
    bi.fill(0, i, end);
    yield end / size / 7;
  }
  // Reduce i² modulo 2n by summing successive odd integers, preserving the phase even
  // when i² itself would no longer be an exact double.
  let square = 0;
  for (let i = 0; i < n; i++) {
    const angle = Math.PI * square / n;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    ar[i] = real[i] * c + imaginary[i] * s;
    ai[i] = imaginary[i] * c - real[i] * s;
    br[i] = c;
    bi[i] = s;
    if (i) {
      br[size - i] = c;
      bi[size - i] = s;
    }
    square = (square + 2 * i + 1) % (2 * n);
    if ((i + 1) % BATCH === 0) yield (1 + (i + 1) / n) / 7;
  }
  for (const done of radix2(ar, ai, false, tables)) yield (2 + done) / 7;
  for (const done of radix2(br, bi, false, tables)) yield (3 + done) / 7;
  for (let i = 0; i < size; i++) {
    const re = ar[i] * br[i] - ai[i] * bi[i];
    ai[i] = ar[i] * bi[i] + ai[i] * br[i];
    ar[i] = re;
    if ((i + 1) % BATCH === 0) yield (4 + (i + 1) / size) / 7;
  }
  for (const done of radix2(ar, ai, true, tables)) yield (5 + done) / 7;
  square = 0;
  for (let i = 0; i < n; i++) {
    const angle = Math.PI * square / n;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    real[i] = ar[i] * c + ai[i] * s;
    imaginary[i] = ai[i] * c - ar[i] * s;
    square = (square + 2 * i + 1) % (2 * n);
    if ((i + 1) % BATCH === 0) yield (6 + (i + 1) / n) / 7;
  }
  yield 1;
}

function transform(real, imaginary, convolution, tables = twiddles(convolution?.[0].length ?? real.length)) {
  return convolution ? bluestein(real, imaginary, convolution, tables) : radix2(real, imaginary, false, tables);
}

export function fft(real, imaginary = null) {
  const job = fftSteps(real, imaginary);
  for (;;) {
    const step = job.next();
    if (step.done) return step.value;
  }
}

/** Same complex FFT, with checkpoints between bounded stages. */
export function* fftSteps(real, imaginary = null) {
  checkLength(real.length);
  if (imaginary && imaginary.length !== real.length) throw new RangeError('FFT input lengths differ');
  const re = Float64Array.from(real);
  const im = imaginary ? Float64Array.from(imaginary) : new Float64Array(re.length);
  let peak = 0;
  for (let i = 0; i < re.length; i++) {
    peak = Math.max(peak, Math.abs(re[i]), Math.abs(im[i]));
    if ((i + 1) % BATCH === 0) yield;
  }
  if (!Number.isFinite(peak)) throw new RangeError(FFT_GAP);
  // A power-of-two scale leaves normal inputs of either sign exact. Bluestein's largest
  // intermediate grows quadratically in the input length, which is bounded by checkLength.
  const scale = peak > 2 ** 950 ? 2 ** 512 : 1;
  if (scale !== 1) {
    for (let i = 0; i < re.length; i++) {
      re[i] /= scale;
      im[i] /= scale;
      if ((i + 1) % BATCH === 0) yield;
    }
  }
  yield* transform(re, im, convolutionOf(re.length));
  if (scale !== 1) {
    for (let i = 0; i < re.length; i++) {
      re[i] *= scale;
      im[i] *= scale;
      if ((i + 1) % BATCH === 0) yield;
    }
  }
  return { real: re, imaginary: im };
}

// FFT Window Filter Parameters (HDO4000A Operator's Manual p. 68,
// WaveSurfer 4000HD Operator's Manual p. 77).
// Window Type       Highest Side Lobe (dB)  Scallop Loss (dB)  ENBW (bins)  Coherent Gain (dB)
// Rectangular       -13                    3.92               1.0          0.0
// Von Hann          -32                    1.42               1.5         -6.02
// Hamming           -43                    1.78               1.37        -5.35
// Flat Top          -44                    0.01               3.43       -11.05
// Blackman-Harris   -67                    1.13               1.71        -7.53
// The three-term flat top approximates the printed sidelobe and gain, with ENBW 2.97.
const windows = Object.freeze({
  rectangular: Object.freeze([1]),
  hann: Object.freeze([0.5, -0.5]),
  hamming: Object.freeze([0.54, -0.46]),
  flatTop: Object.freeze([0.2810639, -0.5208972, 0.1980399]),
  blackmanHarris: Object.freeze([0.42242, -0.49724, 0.08034]),
});

function windowFor(name, length) {
  const key = name === 'hanning' || name === 'vonHann' ? 'hann' : name;
  if (!Object.hasOwn(windows, key)) throw new RangeError('unknown FFT window');
  const coefficients = windows[key];
  if (length === 1 || coefficients.length === 1) return () => 1;
  return (i) => {
    const angle = 2 * Math.PI * i / length;
    let weight = coefficients[0];
    for (let j = 1; j < coefficients.length; j++) weight += coefficients[j] * Math.cos(j * angle);
    return weight;
  };
}

export function windowWeights(name, length) {
  checkLength(length);
  const weight = windowFor(name, length);
  const weights = new Float64Array(length);
  for (let i = 0; i < length; i++) weights[i] = weight(i);
  return weights;
}

function lengthOf(count, length, mode) {
  if (mode === 'exact') {
    const n = length ?? count;
    checkLength(n);
    return n;
  }
  if (length !== undefined) throw new RangeError('choose either an explicit length or a length mode');
  if (mode === 'scope') return Math.min(count, 1_000_000);
  const upper = nextPowerOfTwo(count);
  if (mode === 'zeroFill') return upper;
  if (mode === 'truncate') return upper === count ? count : upper / 2;
  throw new RangeError('unknown FFT length mode');
}

/** FFT length, consumed input and upper bound for large arrays, exclusive of the input.
 * With no length policy the plan takes at most one million samples from the start of the segment.
 */
export function spectrumPlan(count, { length, lengthMode = length === undefined ? 'scope' : 'exact' } = {}) {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('FFT length out of range');
  const n = lengthOf(count, length, lengthMode);
  checkLength(n);
  const convolution = (n & (n - 1)) === 0 ? 0 : nextPowerOfTwo(2 * n - 1);
  if (convolution) checkLength(convolution);
  const used = Math.min(n, count);
  const bytes = 8 * (used + 2 * n + 4 * convolution + Math.floor(n / 2) + 1)
    + fftTwiddleBytes(convolution || n);
  return { length: n, used, bytes };
}

export function spectrumBytes(count, options) {
  return spectrumPlan(count, options).bytes;
}

function outputUnit(output, unit) {
  if (output === 'phase') return '°';
  if (output === 'powerSpectrum' || output === 'powerDensity') {
    const power = sameUnits(unit, 'V') ? 'W' : combineUnits(unit, unit);
    return output === 'powerDensity' ? combineUnits(power, 'Hz', -1) : power;
  }
  return unit;
}

// When multiplying positive factors with opposing exponents, keep intermediate products
// away from overflow and subnormal rounding. The common case needs no decomposition.
function product(a, b, c, d = 1) {
  if (a === 0) return 0;
  const value = a * b * c * d;
  if (Number.isFinite(value) && value >= 2 ** -1022) return value;
  let mantissa = 1;
  let exponent = 0;
  for (const factor of [a, b, c, d]) {
    const e = Math.min(1023, Math.floor(Math.log2(factor)));
    exponent += e;
    mantissa *= factor / 2 ** e;
  }
  if (exponent < -1022) return (mantissa * 2 ** (exponent + 1022)) * 2 ** -1022;
  return mantissa * 2 ** exponent;
}

/** One-sided linear spectrum. Real, Imaginary and Magnitude are peak-scaled with d=2
 * on interior bins and d=1 at DC and Nyquist. Power uses RMS squared (peak squared / d),
 * divided by resistance for voltage. PSD uses the window's sum of squared weights.
 * Suppression sets bin 0 to zero. Unrepresentable outputs are gaps.
 */
export function spectrum(samples, dt, options) {
  const workspace = spectrumWorkspace(samples.length, dt, options);
  workspace.load(samples, 0, workspace.used);
  for (const _ of workspace.transform()) { /* synchronous caller */ }
  const { readBins, count, dt: df, hUnit, unit, length, used } = workspace;
  return { values: readBins(0, count), t0: 0, dt: df, hUnit, unit, length, used };
}

/** One caller-owned workspace, reused for each sweep under a single reservation. */
export function spectrumWorkspace(count, dt, {
  length, lengthMode, window = 'rectangular', output = 'magnitude',
  suppressDC = false, unit = 'V', impedance = 50,
} = {}) {
  if (!Number.isFinite(dt) || !(dt > 0)) throw new RangeError('FFT interval must be positive and finite');
  if (!['real', 'imaginary', 'magnitude', 'phase', 'powerSpectrum', 'powerDensity'].includes(output)) {
    throw new RangeError('unknown FFT output');
  }
  const isPower = output === 'powerSpectrum' || output === 'powerDensity';
  const resistance = isPower && sameUnits(unit, 'V') ? impedance : 1;
  if (!Number.isFinite(resistance) || !(resistance > 0)) throw new RangeError('invalid FFT impedance');
  const { length: n, used } = spectrumPlan(count, { length, lengthMode });
  const df = (1 / n) / dt;
  const bins = Math.floor(n / 2) + 1;
  if (!Number.isFinite(1 / dt) || !Number.isFinite(bins * df) || !(df > 0)) {
    throw new RangeError('FFT frequencies out of range');
  }
  const weightAt = windowFor(window, used);
  const real = new Float64Array(n);
  const imaginary = new Float64Array(n);
  const convolution = convolutionOf(n);
  const tables = twiddles(convolution?.[0].length ?? n);
  let peak = 0;
  let inputScale, sum, energy, dc, nyquist;

  function load(samples, first, length = samples.length) {
    for (let i = 0; i < length; i++) {
      const sample = samples[i];
      if (!Number.isFinite(sample)) throw new RangeError(FFT_GAP);
      peak = Math.max(peak, Math.abs(sample));
      real[first + i] = sample;
    }
  }

  function* run() {
    inputScale = peak || 1;
    peak = sum = energy = dc = nyquist = 0;
    for (let first = 0; first < n; first += BATCH) {
      const end = Math.min(first + BATCH, n);
      imaginary.fill(0, first, end);
      real.fill(0, Math.max(first, used), end);
      for (let i = first; i < Math.min(end, used); i++) {
        const weight = weightAt(i);
        const sample = real[i] / inputScale * weight;
        real[i] = sample;
        sum += weight;
        energy += weight * weight;
        dc += sample;
        nyquist += i % 2 ? -sample : sample;
      }
      yield end / n / 2;
    }
    for (const done of transform(real, imaginary, convolution, tables)) yield (1 + done) / 2;
  }

  function readBins(first, end) {
    const values = new Float64Array(end - first);
    for (let k = first; k < end; k++) {
      if (k === 0 && suppressDC) continue;
      const endpoint = k === 0 || 2 * k === n;
      const re = k === 0 ? dc : endpoint ? nyquist : real[k];
      const im = endpoint ? 0 : imaginary[k];
      const scale = endpoint ? 1 : 2;
      let value;
      switch (output) {
        case 'real': value = (scale * re / sum) * inputScale; break;
        case 'imaginary': value = (scale * im / sum) * inputScale; break;
        case 'phase': value = re === 0 && im === 0 ? 0 : Math.atan2(im, re) * 180 / Math.PI; break;
        case 'powerDensity': {
          const rms = product(Math.hypot(re, im) * Math.sqrt(scale / energy), inputScale,
            Math.sqrt(dt), 1 / Math.sqrt(resistance));
          value = rms * rms;
          break;
        }
        case 'powerSpectrum': {
          const rms = product(Math.hypot(re, im) * Math.sqrt(scale) / sum, inputScale,
            1 / Math.sqrt(resistance));
          value = rms * rms;
          break;
        }
        default: value = Math.hypot((scale * re / sum) * inputScale, (scale * im / sum) * inputScale);
      }
      values[k - first] = Number.isFinite(value) ? value : NaN;
    }
    return values;
  }
  return { count: bins, dt: df, hUnit: 'Hz', unit: outputUnit(output, unit), length: n, used,
    load, transform: run, readBins };
}

/** Drive a reserved workspace in bounded steps, reporting input and transform progress. */
export async function* prepareSpectrum(workspace, read, { block, signal }) {
  for (let first = 0; first < workspace.used; first += block) {
    checkAborted(signal);
    const samples = await read(first, Math.min(block, workspace.used - first));
    checkAborted(signal);
    workspace.load(samples, first);
    yield { phase: 'input', fraction: (first + samples.length) / workspace.used };
  }
  checkAborted(signal);
  for (const fraction of workspace.transform()) {
    yield { phase: 'transform', fraction };
    checkAborted(signal);
  }
}
