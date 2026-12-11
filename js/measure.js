// Measurements of one uniformly sampled segment. Input chunks contain calibrated vertical values
// within the selected range. The caller owns gate selection, units and segment boundaries.

import { fft, windowWeights } from './fft.js';

class CompensatedSum {
  sum = 0;
  correction = 0;

  add(value) {
    const next = this.sum + value;
    this.correction += Math.abs(this.sum) >= Math.abs(value)
      ? (this.sum - next) + value
      : (value - next) + this.sum;
    this.sum = next;
  }

  scale(ratio) {
    this.sum *= ratio;
    this.correction *= ratio;
  }

  value() {
    return this.sum + this.correction;
  }
}

// A subtraction in physical units preserves small differences around a large common offset.
// Subtract the scaled values if the physical difference overflows.
function relativeTo(value, reference, scale) {
  const difference = value - reference;
  return Number.isFinite(difference) ? difference / scale : value / scale - reference / scale;
}

function integralValue(normalizedArea, scale, step) {
  if (normalizedArea === 0) return 0;
  // Try another order if the first product overflows or rounds to zero.
  const physical = normalizedArea * scale;
  if (Number.isFinite(physical) && physical !== 0) return physical * step;
  const weighted = normalizedArea * step;
  if (Number.isFinite(weighted) && weighted !== 0) return weighted * scale;
  return (scale * step) * normalizedArea;
}

const TWO_PI = 2 * Math.PI;
const MIN_CYCLES = 4;
const LAST_HARMONIC = 10;
const COHERENCE_TOLERANCE = 1e-3;
const PEAK_TOLERANCE = 1e-8;

export const I18N = {
  en: { 'measure.thd.f0-off-peak': 'The spectral peak is more than one bin from the entered fundamental frequency.' },
  ko: { 'measure.thd.f0-off-peak': '스펙트럼 피크가 입력한 기본파 주파수에서 1빈보다 멀리 떨어져 있습니다.' },
};

function sinc(x) {
  return x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}

// Centered Dirichlet sums for the rectangular window and for the periodic Hann
// (its two zero-weight endpoints allow a symmetric grid of N+1 points).
function cosineSum(cycles, count, hann) {
  function dirichlet(f) {
    const length = hann ? count + 1 : count;
    const alias = Math.round(f / count);
    const reduced = f - alias * count;
    const sign = (length - 1) % 2 && alias % 2 ? -1 : 1;
    const ratio = length / count;
    return sign * ratio * sinc(reduced * ratio) / sinc(reduced / count);
  }
  return hann ? dirichlet(cycles) + (dirichlet(cycles - 1) + dirichlet(cycles + 1)) / 2
    : dirichlet(cycles);
}

function solvePositiveSystem(rhs, entry) {
  const lower = Array.from(rhs, (_, i) => new Float64Array(i + 1));
  const x = rhs.slice();
  for (let i = 0; i < rhs.length; i++) {
    for (let j = 0; j <= i; j++) {
      let v = entry(i, j);
      for (let k = 0; k < j; k++) v -= lower[i][k] * lower[j][k];
      if (i === j && !(v > 1e-10)) return null;
      lower[i][j] = i === j ? Math.sqrt(v) : v / lower[j][j];
    }
    for (let j = 0; j < i; j++) x[i] -= lower[i][j] * x[j];
    x[i] /= lower[i][i];
  }
  for (let i = rhs.length - 1; i >= 0; i--) {
    for (let j = i + 1; j < rhs.length; j++) x[i] -= lower[j][i] * x[j];
    x[i] /= lower[i][i];
  }
  return x;
}

// Weighted least squares with a DC term. Centering the time grid makes cosine and
// sine orthogonal to one another even for a fractional number of cycles.
function fitHarmonics(samples, weights, cycles, order, residual = false) {
  const count = samples.length;
  const hann = weights !== null;
  const center = (count - (hann ? 0 : 1)) / 2;
  const angle = TWO_PI * (cycles / count);
  const normalization = (hann ? 2 : 1) / count;
  const re = new Float64Array(order + 1);
  const im = new Float64Array(order);
  for (let i = 0; i < count; i++) {
    const phase = (i - center) * angle;
    const c = Math.cos(phase);
    const s = Math.sin(phase);
    const value = samples[i] * (hann ? weights[i] : 1);
    re[0] += value;
    let cos = c;
    let sin = s;
    for (let h = 1; h <= order; h++) {
      re[h] += value * cos;
      im[h - 1] += value * sin;
      const next = cos * c - sin * s;
      sin = sin * c + cos * s;
      cos = next;
    }
  }
  const moments = Float64Array.from({ length: 2 * order + 1 },
    (_, h) => cosineSum(cycles * h, count, hann));
  const cosine = solvePositiveSystem(re.map((v) => v * normalization),
    (i, j) => (moments[i - j] + moments[i + j]) / 2);
  const sine = solvePositiveSystem(im.map((v) => v * normalization),
    (i, j) => (moments[i - j] - moments[i + j + 2]) / 2);
  if (!cosine || !sine) return null;
  let error = 0;
  if (residual) {
    for (let i = 0; i < count; i++) {
      const phase = (i - center) * angle;
      const c = Math.cos(phase);
      const s = Math.sin(phase);
      let cos = c;
      let sin = s;
      let predicted = cosine[0];
      for (let h = 1; h <= order; h++) {
        predicted += cosine[h] * cos + sine[h - 1] * sin;
        const next = cos * c - sin * s;
        sin = sin * c + cos * s;
        cos = next;
      }
      error += (samples[i] - predicted) ** 2 * (hann ? weights[i] : 1);
    }
    error *= normalization;
  }
  return { cosine, sine, error };
}

function harmonicLimit(cycles, count) {
  let highest = 0;
  while (highest < LAST_HARMONIC && 2 * (highest + 1) * cycles < count) highest++;
  return highest;
}

function peakBin(samples, weights) {
  let mean = 0;
  for (let i = 0; i < samples.length; i++) mean += samples[i] * weights[i];
  mean *= 2 / samples.length;
  const { real, imaginary } = fft(samples.map((sample, i) => (sample - mean) * weights[i]));
  let best = 1;
  let amplitude = 0;
  for (let k = 1; k <= samples.length / 2; k++) {
    const power = real[k] ** 2 + imaginary[k] ** 2;
    if (power > amplitude) {
      best = k;
      amplitude = power;
    }
  }
  return best;
}

function estimateCycles(samples, weights, entered) {
  const count = samples.length;
  const peak = peakBin(samples, weights);
  if (peak === count / 2) return peak;
  let a = Math.max(0.5, peak - 0.75);
  let b = Math.min(count / 2 - 0.25, peak + 0.75);
  if (entered >= a && entered <= b) {
    const nominal = fitHarmonics(samples, weights, entered, harmonicLimit(entered, count), true);
    if (nominal?.error <= 1e-26) return entered;
  }

  // Fit the same terms throughout the bracket to keep the residuals comparable.
  const order = Math.max(1, harmonicLimit(b, count));
  const error = (cycles) => fitHarmonics(samples, weights, cycles, order, true)?.error ?? Infinity;
  const ratio = (Math.sqrt(5) - 1) / 2;
  let c = b - ratio * (b - a);
  let d = a + ratio * (b - a);
  let fc = error(c);
  let fd = error(d);
  for (let i = 0; i < 24; i++) {
    if (fc <= fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - ratio * (b - a);
      fc = error(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + ratio * (b - a);
      fd = error(d);
    }
  }
  const middle = (a + b) / 2;
  const fa = error(a);
  const fm = error(middle);
  const fb = error(b);
  const curvature = fa + fb - 2 * fm;
  const vertex = curvature > 0 ? middle + (b - a) * (fa - fb) / (4 * curvature) : fa < fb ? a : b;
  return Number.isFinite(fm) ? Math.max(a, Math.min(b, vertex)) : peak;
}

class HarmonicFit {
  constructor(step, { frequency, sampleCount, window = 'hann' }) {
    if (!(Number.isFinite(frequency) && frequency > 0)) {
      throw new RangeError('THD frequency must be positive and finite');
    }
    if (!Number.isSafeInteger(sampleCount) || sampleCount < 1) {
      throw new RangeError('THD sampleCount must be a positive safe integer');
    }
    if (window !== 'hann' && window !== 'rectangular') {
      throw new RangeError('THD window must be hann or rectangular');
    }
    this.frequency = frequency;
    this.step = step;
    this.sampleCount = sampleCount;
    this.window = window;
    this.chunks = [];
  }

  push(samples, from) {
    const length = Math.min(samples.length, this.sampleCount - from);
    if (length > 0) this.chunks.push(samples.slice(0, length));
  }

  result(points, finite, clipped, { first, scale, span }) {
    const entered = (this.frequency * this.step) * this.sampleCount;
    const highestHarmonic = harmonicLimit(entered, this.sampleCount);
    const firstDropped = Math.max(2, highestHarmonic + 1);
    const info = {
      enteredFrequency: this.frequency, frequency: this.frequency, f0Estimate: null, offsetBins: null,
      warning: null, highestHarmonic, window: this.window,
      coherenceError: Number.isFinite(entered) ? Math.abs(entered - Math.round(entered)) : null,
      droppedOrders: Array.from({ length: LAST_HARMONIC - firstDropped + 1 }, (_, i) => firstDropped + i),
    };
    const unavailable = (status) => ({ ...info, value: null, status });
    if (points !== this.sampleCount) return unavailable('length-mismatch');
    if (clipped) return unavailable('clipped');
    if (finite !== points) return unavailable('partial-data');
    if (!(entered < points / 2)) return unavailable('no-harmonics');
    if (entered < MIN_CYCLES) return unavailable('too-few-cycles');
    if (span === 0) return unavailable('no-fundamental');

    const samples = new Float64Array(points);
    let i = 0;
    for (const chunk of this.chunks) {
      for (const sample of chunk) samples[i++] = relativeTo(sample, first, scale) / span;
    }
    const weights = windowWeights('hann', points);
    const estimated = estimateCycles(samples, weights, entered);
    info.offsetBins = estimated - entered;
    info.f0Estimate = this.frequency * (estimated / entered);
    if (Math.abs(info.offsetBins) > 1 + PEAK_TOLERANCE) info.warning = 'f0-off-peak';
    if (highestHarmonic < 2) return unavailable('no-harmonics');
    if (this.window === 'rectangular' && info.coherenceError > COHERENCE_TOLERANCE) {
      return unavailable('non-coherent');
    }
    const fit = fitHarmonics(samples, this.window === 'hann' ? weights : null, entered, highestHarmonic);
    if (!fit) return unavailable('ill-conditioned');
    const amplitude = (h) => Math.hypot(fit.cosine[h], fit.sine[h - 1]);
    const fundamental = amplitude(1);
    if (!(fundamental > 1e-10)) return unavailable('no-fundamental');
    const others = Array.from({ length: highestHarmonic - 1 }, (_, i) => amplitude(i + 2));
    return { ...info, value: 100 * Math.hypot(...others) / fundamental, status: info.warning ?? 'ok' };
  }
}

/**
 * Stream Float32Array or Float64Array chunks in sample order. Use a new accumulator for every
 * segment. step and origin describe this range's first sample on the horizontal axis.
 * thd is optional, and requires a time-domain input, a known frequency in Hz and the exact
 * sampleCount of the range. THD fits orders 1–10 below Nyquist at the entered frequency.
 * It retains samples to estimate the spectral peak for reporting. Periodic Hann is the default.
 * Rectangular requires a coherent record at the entered frequency.
 *
 * push(samples, {clipped}) marks a chunk with known clipping. Non-finite values count as slots
 * in numPoints and break integration, and neither kind of warning allows a THD result.
 * result() returns a snapshot. Null metrics have no available finite value.
 */
export function createMeasurementAccumulator({ step = 1, origin = 0, thd = null } = {}) {
  if (!(Number.isFinite(step) && step > 0) || !Number.isFinite(origin)) {
    throw new RangeError('step must be positive and finite, and origin must be finite');
  }
  const harmonicFit = thd === null ? null : new HarmonicFit(step, thd);
  const sum = new CompensatedSum();
  const area = new CompensatedSum();
  let points = 0;
  let finite = 0;
  let clipped = false;
  let scale = 0;
  let centeredMean = 0;
  let centeredM2 = 0;
  let first = null;
  let previous = null;
  let last = null;
  let min = Infinity;
  let max = -Infinity;
  let minIndex = 0;
  let maxIndex = 0;
  let pairs = 0;

  return {
    push(samples, options = {}) {
      if (!(samples instanceof Float32Array || samples instanceof Float64Array)) {
        throw new TypeError('samples must be a Float32Array or Float64Array');
      }
      if (!Number.isSafeInteger(points + samples.length)) {
        throw new RangeError('sample count exceeds safe integer range');
      }
      if (samples.length && options.clipped) clipped = true;
      harmonicFit?.push(samples, points);
      for (let i = 0; i < samples.length; i++) {
        const index = points++;
        const sample = samples[i];
        if (!Number.isFinite(sample)) {
          previous = null;
          continue;
        }
        if (sample < min) {
          min = sample;
          minIndex = index;
        }
        if (sample > max) {
          max = sample;
          maxIndex = index;
        }
        if (finite === 0) first = sample;
        finite++;

        // Work in units of the largest absolute sample seen so far. Rescaling by a ratio
        // of at most one keeps moments finite for both tiny and very large physical values.
        const magnitude = Math.abs(sample);
        if (magnitude > scale) {
          const ratio = scale / magnitude;
          sum.scale(ratio);
          area.scale(ratio);
          centeredMean *= ratio;
          centeredM2 *= ratio * ratio;
          scale = magnitude;
        }
        const normalized = scale ? sample / scale : 0;
        const centered = scale ? relativeTo(sample, first, scale) : 0;
        sum.add(normalized);
        const delta = centered - centeredMean;
        centeredMean += delta / finite;
        centeredM2 += delta * (centered - centeredMean);
        if (previous !== null) {
          // Average the endpoints before dividing by the scale. This keeps cancellation
          // between opposite signs and avoids overflowing when adding equal large values.
          const endpoints = previous + sample;
          const average = Number.isFinite(endpoints)
            ? (scale ? endpoints / scale / 2 : 0)
            : (previous / scale + normalized) / 2;
          area.add(average);
          pairs++;
        }
        previous = last = sample;
      }
    },

    result() {
      const flags = [];
      if (finite !== points) flags.push('partial-data');
      if (clipped) flags.push('clipped');
      const valueOrNull = (value) => {
        if (Number.isFinite(value)) return value;
        if (!flags.includes('numeric-overflow')) flags.push('numeric-overflow');
        return null;
      };
      const normalizedMean = finite ? sum.value() / finite : 0;
      const normalizedSdev = finite ? Math.sqrt(Math.max(0, centeredM2 / finite)) : 0;
      const absRms = Math.min(1, Math.hypot(normalizedMean, normalizedSdev));
      const span = scale ? relativeTo(max, min, scale) : 0;
      const values = {
        numPoints: points,
        min: finite ? min : null,
        max: finite ? max : null,
        peakToPeak: finite ? valueOrNull(max - min) : null,
        mean: finite ? scale * normalizedMean : null,
        rms: finite ? scale * absRms : null,
        sdev: finite ? scale * Math.min(1, normalizedSdev) : null,
        area: pairs ? valueOrNull(integralValue(area.value(), scale, step)) : null,
        first,
        last,
        xMin: finite ? valueOrNull(origin + minIndex * step) : null,
        xMax: finite ? valueOrNull(origin + maxIndex * step) : null,
      };
      return {
        values,
        finite,
        flags,
        status: finite ? (flags[0] ?? 'ok') : 'no-data',
        thd: harmonicFit?.result(points, finite, clipped, { first, scale, span }) ?? null,
      };
    },
  };
}
