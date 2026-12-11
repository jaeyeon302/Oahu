// Measurements of one uniformly sampled segment. Input chunks contain calibrated vertical values
// within the selected range. The caller owns gate selection, units and segment boundaries.

import { fft, spectrumPlan, windowWeights } from './fft.js';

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
// Below one cycle the harmonic columns are nearly collinear and THD has no meaning.
const MIN_FIT_CYCLES = 1;
const MIN_CYCLES = 4;
const LAST_HARMONIC = 10;
const COHERENCE_TOLERANCE = 1e-3;
const PEAK_TOLERANCE = 1e-8;
const PEAK_SAMPLES = 2 ** 17;
const NYQUIST_TOLERANCE = 8 * Number.EPSILON;
const MIN_HARMONIC_ENERGY = 1e-4;

function peakGeometry(count, cycles) {
  const stride = cycles * PEAK_SAMPLES < 8 * count ? Math.ceil(count / PEAK_SAMPLES) : 1;
  return { stride, length: Math.min(PEAK_SAMPLES, Math.ceil(count / stride)) };
}

export function thdBytes(sampleCount, frequency, step) {
  const cycles = (frequency * step) * sampleCount;
  if (cycles < MIN_FIT_CYCLES || !(cycles < sampleCount / 2)) return 0;
  const { length } = peakGeometry(sampleCount, cycles);
  // Raw, normalized and tapered input, plus the Hann/FFT work and small fit state.
  return 24 * length + spectrumPlan(length, { length }).bytes + 16 * 1024;
}

export const I18N = {
  en: {
    'measure.thd.f0-off-peak': 'The spectral peak is more than one bin from the entered fundamental frequency.',
    'measure.thd.harmonic-unobservable': 'A harmonic is too close to Nyquist to measure reliably.',
    'measure.thd.too-few-cycles': 'The range holds fewer than four cycles of the entered fundamental, so THD is less reliable.',
  },
  ko: {
    'measure.thd.f0-off-peak': '스펙트럼 피크가 입력한 기본파 주파수에서 1빈보다 멀리 떨어져 있습니다.',
    'measure.thd.harmonic-unobservable': '나이퀴스트 주파수에 너무 가까운 고조파는 정확히 측정할 수 없습니다.',
    'measure.thd.too-few-cycles': '범위에 입력한 기본파가 네 주기보다 적어 THD의 신뢰도가 낮습니다.',
  },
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

function harmonicMoments(count, cycles, order, hann) {
  return Float64Array.from({ length: 2 * order + 1 }, (_, h) => cosineSum(cycles * h, count, hann));
}

function solveHarmonics(re, im, moments) {
  const cosine = solvePositiveSystem(re, (i, j) => (moments[i - j] + moments[i + j]) / 2);
  const sine = solvePositiveSystem(im, (i, j) => (moments[i - j] - moments[i + j + 2]) / 2);
  return cosine && sine ? { cosine, sine } : null;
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
  const fit = solveHarmonics(re.map((v) => v * normalization), im.map((v) => v * normalization),
    harmonicMoments(count, cycles, order, hann));
  if (!fit) return null;
  const { cosine, sine } = fit;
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
  while (highest < LAST_HARMONIC && 2 * (highest + 1) * cycles < count * (1 - NYQUIST_TOLERANCE)) highest++;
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

// Hann-weighted fit of DC plus one tone within LOCAL_SPAN bins of the entered frequency, at the
// resolution of the whole record. Blocks keep moments in their own time offset; each finished
// block is shifted into Taylor coefficients of the frequency offset, so memory stays constant.
// Harmonics are not in this fit: below about three cycles, strong harmonics move it by up to
// a tenth of a bin (20% second harmonic at 1.5 cycles).
const LOCAL_SPAN = 2;
const LOCAL_BLOCK = 1024;
const BLOCK_ORDER = 6;
const SPAN_ORDER = 40;
const BINOMIAL = Array.from({ length: SPAN_ORDER + 1 }, (_, m) => {
  const row = new Float64Array(BLOCK_ORDER + 1);
  for (let k = 0; k <= Math.min(m, BLOCK_ORDER); k++) row[k] = k ? row[k - 1] * (m - k + 1) / k : 1;
  return row;
});

class LocalSpectrum {
  constructor(count, cycles) {
    this.count = count;
    this.cycles = cycles;
    this.dc = 0;
    this.end = 0;
    this.middle = 0;
    this.blockRe = new Float64Array(BLOCK_ORDER + 1);
    this.blockIm = new Float64Array(BLOCK_ORDER + 1);
    this.re = new Float64Array(SPAN_ORDER + 1);
    this.im = new Float64Array(SPAN_ORDER + 1);
    this.powers = new Float64Array(SPAN_ORDER + 1);
  }

  // value is Hann-weighted; c and s give the entered tone's phase at time (index - count/2)/count.
  add(index, value, c, s) {
    if (index >= this.end) {
      this.flush();
      const start = index - index % LOCAL_BLOCK;
      this.end = start + LOCAL_BLOCK;
      this.middle = start + (LOCAL_BLOCK - 1) / 2;
    }
    const offset = (index - this.middle) / this.count;
    const re = value * c;
    const im = value * s;
    this.dc += value;
    let power = 1;
    for (let k = 0; k <= BLOCK_ORDER; k++) {
      this.blockRe[k] += re * power;
      this.blockIm[k] += im * power;
      power *= offset;
    }
  }

  scale(ratio) {
    this.dc *= ratio;
    for (const sums of [this.blockRe, this.blockIm, this.re, this.im]) {
      for (let i = 0; i < sums.length; i++) sums[i] *= ratio;
    }
  }

  flush() {
    const { powers, blockRe, blockIm } = this;
    const time = (this.middle - this.count / 2) / this.count;
    powers[0] = 1;
    for (let j = 1; j <= SPAN_ORDER; j++) powers[j] = powers[j - 1] * time;
    for (let m = 0; m <= SPAN_ORDER; m++) {
      for (let k = 0; k <= Math.min(m, BLOCK_ORDER); k++) {
        const weight = BINOMIAL[m][k] * powers[m - k];
        this.re[m] += weight * blockRe[k];
        this.im[m] += weight * blockIm[k];
      }
    }
    blockRe.fill(0);
    blockIm.fill(0);
  }

  // Weighted least squares for DC plus a tone `offset` bins from the entered frequency.
  fit(offset, terms) {
    const cycles = this.cycles + offset;
    if (!(cycles >= 0.5 && cycles <= this.count / 2 - 0.25)) return null;
    const y = TWO_PI * offset;
    let re = terms.re[SPAN_ORDER];
    let im = terms.im[SPAN_ORDER];
    for (let m = SPAN_ORDER - 1; m >= 0; m--) {
      const next = terms.re[m] - im * y;
      im = terms.im[m] + re * y;
      re = next;
    }
    const n = 2 / this.count;
    const rhs = [this.dc * n, re * n, im * n];
    const fit = solveHarmonics(rhs.slice(0, 2), rhs.slice(2), harmonicMoments(this.count, cycles, 1, true));
    if (!fit) return null;
    const { cosine: [a0, a1], sine: [b1] } = fit;
    return { energy: a0 * rhs[0] + a1 * rhs[1] + b1 * rhs[2], amplitude: Math.hypot(a1, b1) };
  }

  // Strongest tone within the span: {offset, amplitude, interior}, or null.
  peak() {
    this.flush();
    let factorial = 1;
    const terms = { re: new Float64Array(SPAN_ORDER + 1), im: new Float64Array(SPAN_ORDER + 1) };
    for (let m = 0; m <= SPAN_ORDER; m++) {
      if (m) factorial *= m;
      terms.re[m] = this.re[m] / factorial;
      terms.im[m] = this.im[m] / factorial;
    }
    const energy = (offset) => this.fit(offset, terms)?.energy ?? -Infinity;
    const step = 1 / 16;
    const last = 2 * LOCAL_SPAN / step;
    let best = -1;
    let bestEnergy = -Infinity;
    for (let i = 0; i <= last; i++) {
      const value = energy(i * step - LOCAL_SPAN);
      if (value > bestEnergy) {
        best = i;
        bestEnergy = value;
      }
    }
    if (best < 0) return null;
    let offset = best * step - LOCAL_SPAN;
    const interior = best > 0 && best < last;
    if (interior) {
      // Golden section, then two parabola vertices: E is flat at the top.
      const ratio = (Math.sqrt(5) - 1) / 2;
      let a = offset - step;
      let b = offset + step;
      for (let i = 0; i < 12; i++) {
        const c = b - ratio * (b - a);
        const d = a + ratio * (b - a);
        if (energy(c) >= energy(d)) b = d;
        else a = c;
      }
      offset = (a + b) / 2;
      for (const delta of [2e-4, 1e-4]) {
        const left = energy(offset - delta);
        const middle = energy(offset);
        const right = energy(offset + delta);
        const curvature = left + right - 2 * middle;
        if (curvature < 0 && Number.isFinite(curvature)) {
          offset += Math.max(-delta, Math.min(delta, delta * (left - right) / (2 * curvature)));
        }
      }
    }
    const fit = this.fit(offset, terms);
    return fit ? { offset, amplitude: fit.amplitude, interior } : null;
  }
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
    this.sampleCount = sampleCount;
    this.window = window;
    this.cycles = (frequency * step) * sampleCount;
    this.hann = window === 'hann';
    this.center = (sampleCount - (this.hann ? 0 : 1)) / 2;
    this.angle = TWO_PI * (this.cycles / sampleCount);
    this.order = harmonicLimit(this.cycles, sampleCount);
    this.scale = 0;
    this.first = null;
    this.invalid = false;
    if (this.cycles < MIN_FIT_CYCLES || !(this.cycles < sampleCount / 2)) return;

    this.moments = harmonicMoments(sampleCount, this.cycles, this.order, this.hann);
    this.re = Array.from({ length: this.order + 1 }, () => new CompensatedSum());
    this.im = Array.from({ length: this.order }, () => new CompensatedSum());

    // Use a centered excerpt for the peak. Very slow tones need a longer time span.
    const { stride, length } = peakGeometry(sampleCount, this.cycles);
    this.peakStride = stride;
    this.peakStart = Math.floor((sampleCount - 1 - (length - 1) * stride) / 2);
    this.peakEnd = this.peakStart + (length - 1) * stride;
    this.peakSamples = new Float64Array(length);
    // A capped or strided excerpt cannot resolve one bin of the record. Check near f0 exactly.
    if (stride > 1 || length < sampleCount) this.local = new LocalSpectrum(sampleCount, this.cycles);
  }

  push(samples, from, clipped) {
    if (clipped || from + samples.length > this.sampleCount) this.invalid = true;
    if (this.invalid || !this.re) return;
    const { local } = this;
    // The local spectrum uses Hann weights and phases centered at sampleCount/2.
    const shiftCos = this.hann ? 1 : Math.cos(this.angle / 2);
    const shiftSin = this.hann ? 0 : Math.sin(this.angle / 2);
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      if (!Number.isFinite(sample)) {
        this.invalid = true;
        return;
      }
      const index = from + i;
      if (index >= this.peakStart && index <= this.peakEnd && (index - this.peakStart) % this.peakStride === 0) {
        this.peakSamples[(index - this.peakStart) / this.peakStride] = sample;
      }

      this.first ??= sample;
      const difference = sample - this.first;
      const magnitude = Number.isFinite(difference) ? Math.abs(difference)
        : Math.max(Math.abs(sample), Math.abs(this.first));
      if (magnitude > this.scale) {
        const ratio = this.scale / magnitude;
        for (const sum of this.re) sum.scale(ratio);
        for (const sum of this.im) sum.scale(ratio);
        local?.scale(ratio);
        this.scale = magnitude;
      }
      if (!magnitude) continue;
      const hann = this.hann || local ? 0.5 - 0.5 * Math.cos(TWO_PI * index / this.sampleCount) : 1;
      const relative = relativeTo(sample, this.first, this.scale);
      const value = this.hann ? relative * hann : relative;
      const phase = (index - this.center) * this.angle;
      const c = Math.cos(phase);
      const s = Math.sin(phase);
      if (local) {
        local.add(index, relative * hann, c * shiftCos + s * shiftSin, s * shiftCos - c * shiftSin);
      }
      this.re[0].add(value);
      let cos = c;
      let sin = s;
      for (let h = 0; h < this.order; h++) {
        this.re[h + 1].add(value * cos);
        this.im[h].add(value * sin);
        const next = cos * c - sin * s;
        sin = sin * c + cos * s;
        cos = next;
      }
    }
  }

  // Spectral peak minus the entered frequency, in bins of the whole record.
  peakOffset(first, scale, span) {
    const entered = this.cycles;
    const samples = this.peakSamples.map((sample) => relativeTo(sample, first, scale) / span);
    const weights = windowWeights('hann', samples.length);
    const fraction = this.peakStride * (samples.length / this.sampleCount);
    const coarse = estimateCycles(samples, weights, entered * fraction);
    const offset = coarse / fraction - entered;
    const local = this.local?.peak();
    if (!local) return offset;
    // The excerpt finds the strongest tone. The local spectrum refines it if it is the same tone.
    const excerpt = fitHarmonics(samples, weights, coarse, 1);
    const strongest = excerpt ? Math.hypot(excerpt.cosine[1], excerpt.sine[0]) : 0;
    const amplitude = local.amplitude * (this.scale / scale) / span;
    const same = amplitude >= 0.1 * strongest && Math.abs(offset - local.offset) <= 2 / fraction + LOCAL_SPAN;
    if (same && local.interior) return local.offset;
    // Otherwise the peak lies beyond the span. Report the coarse offset, or the span edge as a bound.
    if (Math.abs(offset) > LOCAL_SPAN && !(same && offset * local.offset < 0)) return offset;
    return local.offset < 0 ? -LOCAL_SPAN : LOCAL_SPAN;
  }

  result(points, finite, clipped, { first, scale, span }) {
    const entered = this.cycles;
    let highestHarmonic = this.order;
    const warnings = [];
    const info = {
      enteredFrequency: this.frequency, frequency: this.frequency, f0Estimate: null, offsetBins: null,
      warning: null, warnings, highestHarmonic, window: this.window,
      coherenceError: Number.isFinite(entered) ? Math.abs(entered - Math.round(entered)) : null,
      droppedOrders: [],
    };
    const warn = (warning) => {
      warnings.push(warning);
      info.warning ??= warning;
    };
    function updateOrder(order) {
      info.highestHarmonic = order;
      const firstDropped = Math.max(2, order + 1);
      info.droppedOrders = Array.from({ length: LAST_HARMONIC - firstDropped + 1 }, (_, i) => firstDropped + i);
    }
    updateOrder(highestHarmonic);
    const unavailable = (status) => ({ ...info, value: null, status });
    if (points !== this.sampleCount) return unavailable('length-mismatch');
    if (clipped) return unavailable('clipped');
    if (finite !== points) return unavailable('partial-data');
    if (!(entered < points / 2)) return unavailable('no-harmonics');
    if (this.invalid) return unavailable('partial-data');
    if (entered < MIN_FIT_CYCLES) return unavailable('too-few-cycles');
    // Decision #42: a short record keeps its value and gets a warning.
    if (entered < MIN_CYCLES) warn('too-few-cycles');
    if (span === 0) return unavailable('no-fundamental');

    info.offsetBins = this.peakOffset(first, scale, span);
    info.f0Estimate = this.frequency * ((entered + info.offsetBins) / entered);
    if (Math.abs(info.offsetBins) > 1 + PEAK_TOLERANCE) warn('f0-off-peak');
    if (highestHarmonic < 2) return unavailable('no-harmonics');
    if (this.window === 'rectangular' && info.coherenceError > COHERENCE_TOLERANCE) {
      return unavailable('non-coherent');
    }

    // One quadrature collapses near Nyquist. Exclude that order before it amplifies noise.
    const { moments } = this;
    while (highestHarmonic >= 2 &&
           (moments[0] - Math.abs(moments[2 * highestHarmonic])) / 2 < MIN_HARMONIC_ENERGY) {
      highestHarmonic--;
    }
    const normalization = (this.scale / scale) / span * (this.hann ? 2 : 1) / points;
    const re = Float64Array.from(this.re, (sum) => sum.value() * normalization);
    const im = Float64Array.from(this.im, (sum) => sum.value() * normalization);
    let fit;
    while (highestHarmonic >= 2) {
      fit = solveHarmonics(re.subarray(0, highestHarmonic + 1), im.subarray(0, highestHarmonic), moments);
      if (fit) break;
      highestHarmonic--;
    }
    if (highestHarmonic !== this.order) {
      updateOrder(highestHarmonic);
      warn('harmonic-unobservable');
    }
    if (!fit) return unavailable('no-harmonics');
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
 * It retains a bounded excerpt for the peak diagnostic. Periodic Hann is the default.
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
      // An empty chunk holds no clipped sample.
      const chunkClipped = samples.length > 0 && Boolean(options.clipped);
      if (chunkClipped) clipped = true;
      harmonicFit?.push(samples, points, chunkClipped);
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
