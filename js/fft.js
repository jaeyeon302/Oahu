// Real-input spectra on a uniform seconds grid. The FFT uses the negative-exponential
// convention, with an unnormalized forward transform. No power-of-two input restriction.

import { combineUnits, sameUnits } from './functions.js';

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

function radix2(real, imaginary, inverse = false, [cosines, sines] = twiddles(real.length)) {
  const n = real.length;
  let reverse = 0;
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
  }
  // Small stages have many blocks: walk the blocks in order with a table of the stage's factors
  // (the same values as the loop below computes, so results do not depend on the path). Large
  // stages have few blocks, where stepping the factor keeps a few sequential streams.
  const tableSize = cosines?.length ?? 0;
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const angle = (inverse ? 2 : -2) * Math.PI / size;
    if (half > 1 && half <= tableSize && n / size > STREAMS) {
      for (let i = 0; i < half; i++) {
        cosines[i] = Math.cos(angle * i);
        sines[i] = Math.sin(angle * i);
      }
      for (let start = 0; start < n; start += size) {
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
      continue;
    }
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
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      real[i] /= n;
      imaginary[i] /= n;
    }
  }
}

// Bluestein expresses e^(-2πijk/n) as two negative chirps and a positive convolution
// chirp. The convolution is linear over the required indices, padded to >= 2n - 1.
function bluestein(real, imaginary) {
  const n = real.length;
  const size = nextPowerOfTwo(2 * n - 1);
  checkLength(size);
  const ar = new Float64Array(size);
  const ai = new Float64Array(size);
  const br = new Float64Array(size);
  const bi = new Float64Array(size);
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
  }
  const tables = twiddles(size);
  radix2(ar, ai, false, tables);
  radix2(br, bi, false, tables);
  for (let i = 0; i < size; i++) {
    const re = ar[i] * br[i] - ai[i] * bi[i];
    ai[i] = ar[i] * bi[i] + ai[i] * br[i];
    ar[i] = re;
  }
  radix2(ar, ai, true, tables);
  square = 0;
  for (let i = 0; i < n; i++) {
    const angle = Math.PI * square / n;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    real[i] = ar[i] * c + ai[i] * s;
    imaginary[i] = ai[i] * c - ar[i] * s;
    square = (square + 2 * i + 1) % (2 * n);
  }
}

function transform(real, imaginary) {
  if ((real.length & (real.length - 1)) === 0) radix2(real, imaginary);
  else bluestein(real, imaginary);
}

export function fft(real, imaginary = null) {
  checkLength(real.length);
  if (imaginary && imaginary.length !== real.length) throw new RangeError('FFT input lengths differ');
  const re = Float64Array.from(real);
  const im = imaginary ? Float64Array.from(imaginary) : new Float64Array(re.length);
  let peak = 0;
  for (let i = 0; i < re.length; i++) peak = Math.max(peak, Math.abs(re[i]), Math.abs(im[i]));
  if (!Number.isFinite(peak)) throw new RangeError('FFT input has a gap');
  // A power-of-two scale leaves normal inputs of either sign exact. Bluestein's largest
  // intermediate grows quadratically in the input length, which is bounded by checkLength.
  const scale = peak > 2 ** 950 ? 2 ** 512 : 1;
  if (scale !== 1) {
    for (let i = 0; i < re.length; i++) {
      re[i] /= scale;
      im[i] /= scale;
    }
  }
  transform(re, im);
  if (scale !== 1) {
    for (let i = 0; i < re.length; i++) {
      re[i] *= scale;
      im[i] *= scale;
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

export function windowWeights(name, length) {
  checkLength(length);
  const key = name === 'hanning' || name === 'vonHann' ? 'hann' : name;
  if (!Object.hasOwn(windows, key)) throw new RangeError('unknown FFT window');
  const coefficients = windows[key];
  const weights = new Float64Array(length);
  if (length === 1 || coefficients.length === 1) return weights.fill(1);
  for (let i = 0; i < length; i++) {
    const angle = 2 * Math.PI * i / length;
    let weight = coefficients[0];
    for (let j = 1; j < coefficients.length; j++) weight += coefficients[j] * Math.cos(j * angle);
    weights[i] = weight;
  }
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
export function spectrum(samples, dt, {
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
  const { length: n, used } = spectrumPlan(samples.length, { length, lengthMode });
  const df = (1 / n) / dt;
  if (!Number.isFinite(1 / dt) || !Number.isFinite(df) || !(df > 0)) {
    throw new RangeError('FFT frequencies out of range');
  }
  const weights = windowWeights(window, used);
  let peak = 0;
  for (let i = 0; i < used; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (!Number.isFinite(peak)) throw new RangeError('FFT input has a gap');
  const inputScale = peak || 1;
  let sum = 0;
  let energy = 0;
  let dc = 0;
  let nyquist = 0;
  const real = new Float64Array(n);
  const imaginary = new Float64Array(n);
  for (let i = 0; i < used; i++) {
    const weight = weights[i];
    const sample = samples[i] / inputScale * weight;
    real[i] = sample;
    sum += weight;
    energy += weight * weight;
    dc += sample;
    nyquist += i % 2 ? -sample : sample;
  }
  transform(real, imaginary);
  const values = new Float64Array(Math.floor(n / 2) + 1);
  for (let k = 0; k < values.length; k++) {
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
    values[k] = Number.isFinite(value) ? value : NaN;
  }
  return { values, t0: 0, dt: df, hUnit: 'Hz', unit: outputUnit(output, unit), length: n, used };
}
