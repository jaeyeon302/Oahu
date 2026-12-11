// Measurements of one uniformly sampled segment. Input chunks contain calibrated vertical values
// within the selected range. The caller owns gate selection, units and segment boundaries.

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
const COHERENCE_TOLERANCE = 1e-3;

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

function harmonicLimit(cycles, count, requested, guard) {
  let highest = 0;
  while (highest < requested && 2 * (highest + 1) * cycles <= count - guard) highest++;
  return highest;
}

function refineCycles(samples, weights, entered, requested) {
  const count = samples.length;
  const low = Math.max(MIN_CYCLES - 1, entered - 1);
  const high = Math.min((count - 2) / 2, entered + 1);
  if (low >= high) return entered;
  const nominalOrder = harmonicLimit(entered, count, requested, 2);
  let nominalError;
  if (nominalOrder) {
    const fit = fitHarmonics(samples, weights, entered, nominalOrder, true);
    nominalError = fit?.error;
    if (nominalError <= 1e-26) return entered;
  }

  // Locate the fundamental first. Fitting all harmonics jointly in the resulting
  // bracket keeps their leakage from shifting the estimate of the fundamental.
  const trials = 8;
  let best = 0;
  let amplitude = -Infinity;
  for (let i = 0; i <= trials; i++) {
    const cycles = low + (high - low) * i / trials;
    const fit = fitHarmonics(samples, weights, cycles, 1);
    if (!fit) continue;
    const peak = Math.hypot(fit.cosine[1], fit.sine[0]);
    if (peak > amplitude) {
      best = i;
      amplitude = peak;
    }
  }
  let a = low + (high - low) * Math.max(0, best - 1) / trials;
  let b = low + (high - low) * Math.min(trials, best + 1) / trials;
  // Keep the number of fitted terms constant across the refinement bracket.
  const order = Math.max(1, harmonicLimit(b, count, requested, 2));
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
  const refined = Math.max(a, Math.min(b, vertex));
  // Keep the entered value if the apparent improvement is only rounding noise.
  return order === nominalOrder && nominalError <= error(refined) * (1 + 1e-12) ? entered : refined;
}

class HarmonicFit {
  constructor(step, { frequency, sampleCount, harmonics = 10, window = 'hann' }) {
    if (!(Number.isFinite(frequency) && frequency > 0)) {
      throw new RangeError('THD frequency must be positive and finite');
    }
    if (!Number.isSafeInteger(sampleCount) || sampleCount < 1) {
      throw new RangeError('THD sampleCount must be a positive safe integer');
    }
    if (!Number.isInteger(harmonics) || harmonics < 2 || harmonics > 32) {
      throw new RangeError('THD harmonics must be an integer from 2 to 32');
    }
    if (window !== 'hann' && window !== 'rectangular') {
      throw new RangeError('THD window must be hann or rectangular');
    }
    this.frequency = frequency;
    this.step = step;
    this.sampleCount = sampleCount;
    this.harmonics = harmonics;
    this.window = window;
    this.chunks = [];
  }

  push(samples, from) {
    const length = Math.min(samples.length, this.sampleCount - from);
    if (length > 0) this.chunks.push(samples.slice(0, length));
  }

  result(points, finite, clipped, { first, scale, span }) {
    const entered = (this.frequency * this.step) * this.sampleCount;
    const guard = this.window === 'hann' ? 2 : 1;
    const meta = (cycles) => {
      const highestHarmonic = harmonicLimit(cycles, this.sampleCount, this.harmonics, guard);
      const droppedOrders = Array.from({ length: this.harmonics - highestHarmonic },
        (_, i) => highestHarmonic + i + 1).filter((h) => h > 1);
      const frequencyOffsetBins = Number.isFinite(cycles) ? cycles - entered : null;
      return {
        enteredFrequency: this.frequency,
        frequency: frequencyOffsetBins ? this.frequency * (cycles / entered) : this.frequency,
        frequencyOffsetBins,
        frequencyAdjusted: Math.abs(frequencyOffsetBins) > 0.25,
        coherenceError: Number.isFinite(cycles) ? Math.abs(cycles - Math.round(cycles)) : null,
        highestHarmonic, droppedOrders, window: this.window,
      };
    };
    const unavailable = (status, cycles = entered) => ({ ...meta(cycles), value: null, status });
    if (points !== this.sampleCount) return unavailable('length-mismatch');
    if (clipped) return unavailable('clipped');
    if (finite !== points) return unavailable('partial-data');
    if (!(entered < points / 2)) return unavailable('no-harmonics');
    if (entered < MIN_CYCLES - 1) return unavailable('too-few-cycles');
    if (span === 0) return unavailable('no-fundamental');

    const samples = new Float64Array(points);
    let i = 0;
    for (const chunk of this.chunks) {
      for (const sample of chunk) samples[i++] = relativeTo(sample, first, scale) / span;
    }
    const weights = Float64Array.from(samples, (_, i) => 0.5 - 0.5 * Math.cos(TWO_PI * i / points));
    // Known higher harmonics still inform the fundamental fit when the caller
    // requests a smaller set for the THD numerator.
    const cycles = refineCycles(samples, weights, entered, Math.max(10, this.harmonics));
    const info = meta(cycles);
    if (info.highestHarmonic < 2) return unavailable('no-harmonics', cycles);
    if (cycles < MIN_CYCLES - 1e-9) return unavailable('too-few-cycles', cycles);
    if (this.window === 'rectangular' && info.coherenceError > COHERENCE_TOLERANCE) {
      return unavailable('non-coherent', cycles);
    }
    const fit = fitHarmonics(samples, this.window === 'hann' ? weights : null, cycles, info.highestHarmonic);
    if (!fit) return unavailable('ill-conditioned', cycles);
    const amplitude = (h) => Math.hypot(fit.cosine[h], fit.sine[h - 1]);
    const fundamental = amplitude(1);
    if (!(fundamental > 1e-10)) return unavailable('no-fundamental', cycles);
    const others = Array.from({ length: info.highestHarmonic - 1 }, (_, i) => amplitude(i + 2));
    return { ...info, value: 100 * Math.hypot(...others) / fundamental, status: 'ok' };
  }
}

/**
 * Stream Float32Array or Float64Array chunks in sample order. Use a new accumulator for every
 * segment. step and origin describe this range's first sample on the horizontal axis.
 * thd is optional, and requires a time-domain input, a known frequency in Hz and the exact
 * sampleCount of the range. THD retains a copy of the samples for frequency refinement and a
 * joint harmonic fit. Periodic Hann is the default. Rectangular requires a coherent record.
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
