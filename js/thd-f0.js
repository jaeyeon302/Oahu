// Spectral fundamental-frequency suggestions for a single, uniformly sampled THD range.
import { fftSteps, fftTwiddleBytes, windowWeights } from './fft.js';
import { BLOCK_SAMPLES, checkAborted } from './range-decode.js';

export const F0_DEFAULTS = Object.freeze({
  blockLength: BLOCK_SAMPLES,
  maxBlocks: 3,
  minSamples: 64,
  minCycles: 4,
  nyquistGuard: 4,
  floorHalfWidth: 64,
  floorGuard: 3,
  floorMinBins: 8,
  topPeaks: 8,
  maxOrder: 10,
  harmonicDb: 10,
  falseAlarm: 1e-4,
  ambiguousDb: 3,
  lowerFundamentalRatio: 0.5,
  amplitudeFloor: 1e-12,
  acceptRatio: 0.25,
  wideOverrideRatio: 0.5,
});
export const F0_STATUSES = Object.freeze(['ok', 'ambiguous', 'no-peak', 'too-few-cycles',
  'near-nyquist', 'too-short', 'partial-data']);
export const F0_WARNINGS = Object.freeze(['clipped', 'partial-data', 'refine-failed']);

const {
  minSamples, minCycles, nyquistGuard, floorHalfWidth, floorGuard, floorMinBins,
  topPeaks, maxOrder, harmonicDb, ambiguousDb, lowerFundamentalRatio, amplitudeFloor,
  acceptRatio, wideOverrideRatio,
} = F0_DEFAULTS;
const TAU = 2 * Math.PI;
const SAMPLE_BATCH = 16384;
const PEAK_BATCH = 1024;

function finish(work) {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

function synchronous(target) {
  return {
    push: (...args) => finish(target.push(...args)),
    result: () => finish(target.result()),
  };
}

async function runSteps(work, signal, pause) {
  let start = Date.now();
  let steps = 0;
  for (;;) {
    checkAborted(signal);
    const step = work.next();
    if (step.done) return step.value;
    if (++steps === 8 || Date.now() - start >= 12) {
      await pause();
      start = Date.now();
      steps = 0;
    }
  }
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

function gammaUpperQuantile(blocks, logTail) {
  // Work in logarithms so even a very small false-alarm probability stays representable.
  function logGammaTail(x) {
    let term = 1;
    let sum = 1;
    for (let j = 1; j < blocks; j++) {
      term *= x / j;
      sum += term;
    }
    return Math.log(sum) - x;
  }
  let low = 0;
  let high = blocks;
  while (logGammaTail(high) > logTail) high *= 2;
  while (high - low > high * 1e-12) {
    const mid = (low + high) / 2;
    if (logGammaTail(mid) > logTail) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

export function f0ThresholdDb(blocks, bins, falseAlarm = F0_DEFAULTS.falseAlarm) {
  if (![1, 2, 3].includes(blocks) || !Number.isSafeInteger(bins) || bins < 1
      || !(falseAlarm > 0 && falseAlarm < 1)) throw new RangeError('invalid f0 threshold arguments');
  const level = gammaUpperQuantile(blocks, Math.log(falseAlarm) - Math.log(bins));
  const median = gammaUpperQuantile(blocks, Math.log(0.5));
  return Math.max(harmonicDb, 10 * Math.log10(level / median));
}

function frequencyLimits(length, df) {
  return { minF0: minCycles * df, maxF0: (Math.floor(length / 2) - nyquistGuard) * df };
}

export function planF0(count, dt, {
  blockLength = F0_DEFAULTS.blockLength, maxBlocks = F0_DEFAULTS.maxBlocks,
} = {}) {
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(dt) || dt <= 0
      || !Number.isSafeInteger(blockLength) || blockLength < minSamples
      || ![1, 2, 3].includes(maxBlocks)) throw new RangeError('invalid f0 plan arguments');
  const length = Math.min(count, blockLength);
  if (count < minSamples) {
    return { count, dt, length, blocks: [], whole: null, df: null, limits: null,
      bins: 0, bytes: 65536, total: 0 };
  }
  const df = (1 / length) / dt;
  const limits = frequencyLimits(length, df);
  if (!(df > 0) || !Number.isFinite(limits.maxF0)) throw new RangeError('f0 bin spacing is out of range');

  const half = Math.floor(length / 2);
  const factor = Math.floor(count / length);
  const middle = Math.floor((count - length) / 2);
  const last = count - length;
  const blockCount = Math.min(maxBlocks, factor);
  const starts = blockCount === 1 ? [middle] : blockCount === 2 ? [0, last] : [0, middle, last];
  const blocks = starts.map((first) => ({ first, count: length }));
  const whole = factor >= 2 ? { first: 0, count: factor * length, factor } : null;
  let powerOfTwo = 1;
  while (powerOfTwo < length) powerOfTwo *= 2;
  let conv = 0;
  if (powerOfTwo !== length) {
    conv = powerOfTwo;
    while (conv < 2 * length - 1) conv *= 2;
  }
  const bytes = 8 * (4 * length + half + 1 + 4 * conv) + 12 * length + 65536 + fftTwiddleBytes(conv || length);
  return { count, dt, length, blocks, whole, df, limits,
    bins: half - nyquistGuard - minCycles + 1, bytes, total: blockCount * length + (whole?.count ?? 0) };
}

function isSamples(samples) {
  return samples instanceof Float32Array || samples instanceof Float64Array;
}

function checkSamples(samples) {
  if (!isSamples(samples)) throw new TypeError('f0 samples must be Float32Array or Float64Array');
}

function fail(key, vars = {}) {
  throw Object.assign(new Error(key), { key, vars });
}

function resultFor(plan, blocks, stage, warnings) {
  return {
    status: blocks ? 'no-peak' : plan.length < minSamples ? 'too-short' : 'partial-data',
    f0: null, confidence: null, marginDb: null, candidates: [], strongest: null, stage,
    coarseF0: null, cycles: null, blocks, length: plan.length, df: plan.df, limits: plan.limits,
    thresholdDb: blocks ? f0ThresholdDb(blocks, plan.bins) : null,
    warnings: [...warnings], suggestion: true,
  };
}

function hann(length) {
  const weights = windowWeights('hann', length);
  let sum = 0;
  let energy = 0;
  for (const weight of weights) {
    sum += weight;
    energy += weight * weight;
  }
  return { weights, sum, energy };
}

// Use smaller internal units only when subtraction could overflow.
function difference(value, reference, unit) {
  return unit === 1 ? value - reference : value / unit - reference / unit;
}

function blockSpectra(length, window) {
  const { weights, sum, energy } = window;
  const power = new Float64Array(Math.floor(length / 2) + 1);
  let blocks = 0;
  let scale = 0;
  let unit = 1;
  let peak = 0;
  return {
    // The assembly buffer doubles as the FFT input and is overwritten here.
    *add(buffer, inputUnit = 1) {
      const reference = buffer[0];
      let inputPeak = 0;
      let span = 0;
      for (let i = 0; i < length; i++) {
        const value = buffer[i];
        if (!Number.isFinite(value)) return false;
        inputPeak = Math.max(inputPeak, Math.abs(value));
        span = Math.max(span, Math.abs(value - reference));
        if ((i + 1) % SAMPLE_BATCH === 0) yield;
      }
      blocks++;
      peak = Math.max(peak, inputPeak);
      if (span === 0) return true;

      let differenceUnit = 1;
      if (!Number.isFinite(span)) {
        differenceUnit = 2;
        span = 0;
        for (let i = 0; i < length; i++) {
          span = Math.max(span, Math.abs(difference(buffer[i], reference, 2)));
          if ((i + 1) % SAMPLE_BATCH === 0) yield;
        }
      }
      const blockUnit = inputUnit * differenceUnit;
      if (blockUnit > unit) {
        scale *= unit / blockUnit;
        unit = blockUnit;
      }
      const blockScale = span * (blockUnit / unit);
      if (blockScale > scale) {
        const factor = (scale / blockScale) ** 2;
        for (let k = 1; k < power.length; k++) {
          power[k] *= factor;
          if (k % SAMPLE_BATCH === 0) yield;
        }
        scale = blockScale;
      }
      if (!blockScale) return true;

      let weighted = 0;
      for (let i = 0; i < length; i++) {
        const normalized = difference(buffer[i], reference, differenceUnit) / span;
        buffer[i] = normalized;
        weighted += weights[i] * normalized;
        if ((i + 1) % SAMPLE_BATCH === 0) yield;
      }
      const mean = weighted / sum;
      for (let i = 0; i < length; i++) {
        buffer[i] = (buffer[i] - mean) * weights[i];
        if ((i + 1) % SAMPLE_BATCH === 0) yield;
      }
      const { real, imaginary } = yield* fftSteps(buffer);
      const factor = 2 / (length * energy) * (blockScale / scale) ** 2;
      for (let k = 1; k < power.length; k++) {
        power[k] += (real[k] ** 2 + imaginary[k] ** 2) * factor;
        if (k % SAMPLE_BATCH === 0) yield;
      }
      return true;
    },
    *decide(plan, stage, warnings, rawPeak = peak) {
      for (let k = 1; k < power.length; k++) {
        power[k] /= blocks || 1;
        if (k % SAMPLE_BATCH === 0) yield;
      }
      return yield* decideSpectrum(plan, stage, warnings, blocks, power, scale, unit, rawPeak);
    },
  };
}

// Select in place. After selection the lower half lies before the selected index.
function select(values, size, k) {
  let left = 0;
  let right = size - 1;
  while (left < right) {
    const pivot = values[k];
    let i = left;
    let j = right;
    do {
      while (values[i] < pivot) i++;
      while (values[j] > pivot) j--;
      if (i <= j) {
        const value = values[i];
        values[i++] = values[j];
        values[j--] = value;
      }
    } while (i <= j);
    if (j < k) left = i;
    if (k < i) right = j;
  }
  return values[k];
}

function peakAnalysis(power, scale, unit, rawPeak) {
  const half = power.length - 1;
  const scratch = new Float64Array(2 * (floorHalfWidth - floorGuard));
  // Divide the floor by the internal unit before rescaling, including for extreme inputs.
  const minimum = (rawPeak * amplitudeFloor) / unit;
  function tonePower(k) {
    return power[k - 1] + power[k] + (k < half ? power[k + 1] : 0);
  }
  function floor(k) {
    let size = 0;
    for (let j = Math.max(1, k - floorHalfWidth); j < k - floorGuard; j++) scratch[size++] = power[j];
    for (let j = k + floorGuard + 1; j <= Math.min(half, k + floorHalfWidth); j++) scratch[size++] = power[j];
    if (size < floorMinBins) return undefined;
    const mid = size >> 1;
    const high = select(scratch, size, mid);
    if (size % 2) return high;
    let low = 0;
    for (let i = 0; i < mid; i++) low = Math.max(low, scratch[i]);
    return (low + high) / 2;
  }
  function position(k) {
    if (k === 1 || k === half || power[k - 1] <= 0 || power[k + 1] <= 0) return k;
    const a = Math.log(power[k - 1]);
    const b = Math.log(power[k]);
    const c = Math.log(power[k + 1]);
    const curvature = a - 2 * b + c;
    if (!Number.isFinite(curvature) || curvature >= 0) return k;
    const offset = 0.5 * (a - c) / curvature;
    // Exact bin tones can differ by a few ulps after log interpolation.
    if (Math.abs(offset) <= 4 * Number.EPSILON * k) return k;
    return k + Math.max(-0.5, Math.min(0.5, offset));
  }
  function snr(k, pp) {
    if (k < 1 || k > half || power[k] <= power[k - 1]
        || (k < half && power[k] < power[k + 1])
        || Math.sqrt(2 * pp) * scale < minimum) return -Infinity;
    const noise = floor(k);
    return noise === undefined ? -Infinity : 10 * Math.log10(power[k] / noise);
  }
  return { tonePower, position, snr, amplitude: (pp) => Math.sqrt(2 * pp) * scale * unit };
}

function related(low, high) {
  const order = Math.round(high / low);
  return order >= 2 && order <= maxOrder && Math.abs(order * low - high) <= 1;
}

function byPower(a, b) {
  return b.pp - a.pp || a.k - b.k;
}

function byScore(a, b) {
  return Math.abs(a.score - b.score) <= 1e-9 * Math.max(a.score, b.score)
    ? a.bin - b.bin : b.score - a.score;
}

function* decideSpectrum(plan, stage, warnings, blocks, power, scale, unit, rawPeak) {
  const result = resultFor(plan, blocks, stage, warnings);
  if (!blocks || !scale) return result;
  const { df, thresholdDb } = result;
  const half = power.length - 1;
  const maxBin = half - nyquistGuard;
  const { tonePower, position, snr, amplitude } = peakAnalysis(power, scale, unit, rawPeak);
  function peak(k) {
    const pp = tonePower(k);
    const snrDb = snr(k, pp);
    return snrDb >= thresholdDb ? { k, pp, snrDb, bin: position(k) } : null;
  }

  let strongest = null;
  const top = [];
  for (let k = 1; k <= half; k++) {
    if (k % PEAK_BATCH === 0) yield;
    const candidate = peak(k);
    if (!candidate) continue;
    if (!strongest || byPower(candidate, strongest) < 0) strongest = candidate;
    if (candidate.bin < minCycles || candidate.bin > maxBin) continue;
    if (top.length < topPeaks || byPower(candidate, top.at(-1)) < 0) {
      top.push(candidate);
      top.sort(byPower);
      if (top.length > topPeaks) top.pop();
    }
  }
  if (!strongest) return result;
  result.strongest = { f: strongest.bin * df, amplitude: amplitude(strongest.pp) };
  if (strongest.bin < minCycles || strongest.bin > maxBin) {
    result.status = strongest.bin < minCycles ? 'too-few-cycles' : 'near-nyquist';
    return result;
  }

  // Interpolation moves an integer bin by at most half a bin. Probe only the
  // bins that could be divisors, without retaining the list of all detected maxima.
  const candidates = new Map(top.map((p) => [p.k, p]));
  for (const p of top) {
    for (let order = 2; order <= maxOrder; order++) {
      const first = Math.max(minCycles, Math.ceil((p.bin - 1) / order - 0.5));
      const last = Math.min(maxBin, Math.floor((p.bin + 1) / order + 0.5));
      for (let k = first; k <= last; k++) {
        if (candidates.has(k)) continue;
        const q = peak(k);
        if (q && q.bin >= minCycles && q.bin <= maxBin && related(q.bin, p.bin)) candidates.set(k, q);
      }
    }
  }
  for (const candidate of candidates.values()) {
    candidate.orders = [1];
    candidate.score = candidate.pp;
    for (let order = 2; order <= maxOrder && order * candidate.bin <= maxBin; order++) {
      const center = Math.round(order * candidate.bin);
      let best = 0;
      for (let k = center - 1; k <= center + 1; k++) {
        if (power[k] > power[best] && snr(k, tonePower(k)) >= harmonicDb) best = k;
      }
      if (best) {
        candidate.score += tonePower(best);
        candidate.orders.push(order);
      }
    }
  }

  const ranked = [...candidates.values()].sort(byScore);
  const firstScore = ranked[0].score;
  const contenders = ranked.filter((p) => 10 * Math.log10(firstScore / p.score) < ambiguousDb);
  const low = contenders.reduce((a, b) => b.bin < a.bin ? b : a);
  const largestPower = Math.max(...contenders.map((p) => p.pp));
  const isRelated = (p) => p === low || related(low.bin, p.bin);
  if (contenders.every(isRelated) && low.pp >= lowerFundamentalRatio * largestPower) {
    result.status = 'ok';
    result.f0 = result.coarseF0 = low.bin * df;
    result.cycles = result.f0 * plan.dt * plan.count;
    const rival = ranked.find((p) => !isRelated(p));
    result.marginDb = rival ? 10 * Math.log10(firstScore / rival.score) : Infinity;
    result.confidence = 1 - 10 ** (-result.marginDb / 10);
    ranked.splice(ranked.indexOf(low), 1);
    ranked.unshift(low);
  } else {
    result.status = 'ambiguous';
    const ratio = Math.min(1, ranked[1].score / firstScore);
    result.marginDb = ratio === 1 ? 0 : -10 * Math.log10(ratio);
    result.confidence = 1 - ratio;
  }
  result.candidates = ranked.slice(0, topPeaks).map(({ bin, pp, score, snrDb, orders }) => ({
    f0: bin * df, relativeDb: 10 * Math.log10(score / firstScore),
    amplitude: amplitude(pp), snrDb, orders, bin,
  }));
  return result;
}

export function createF0Detector(plan) {
  return synchronous(detectorSteps(plan));
}

function detectorSteps(plan) {
  const { length, blocks } = plan;
  const expected = length * blocks.length;
  const warnings = new Set();
  let received = 0;
  let offset = 0;
  let buffer = expected ? new Float64Array(length) : null;
  let spectra = expected ? blockSpectra(length, hann(length)) : null;
  let output;
  return {
    *push(samples, { clipped = false } = {}) {
      checkSamples(samples);
      if (samples.length > expected - received) fail('f0.overrun');
      if (samples.length && clipped) warnings.add('clipped');
      for (let first = 0; first < samples.length;) {
        const count = Math.min(length - offset, samples.length - first);
        buffer.set(samples.subarray(first, first + count), offset);
        first += count;
        offset += count;
        if (offset === length) {
          if (!(yield* spectra.add(buffer))) warnings.add('partial-data');
          offset = 0;
        }
      }
      received += samples.length;
    },
    *result() {
      if (received !== expected) fail('f0.incomplete');
      if (!output) {
        output = spectra ? (yield* spectra.decide(plan, 'blocks', warnings)) : resultFor(plan, 0, 'blocks', warnings);
        buffer = spectra = null;
      }
      return output;
    },
  };
}

function phaseFit(capacity) {
  // Centered sums remain stable when the accepted blocks start far into the range.
  const indices = new Float64Array(capacity);
  const phases = new Float64Array(capacity);
  let count = 0;
  let weightSum = 0;
  let meanIndex = 0;
  let meanPhase = 0;
  let indexVariance = 0;
  let covariance = 0;
  let previousPhase = 0;
  let phase = 0;
  let tailSlope;
  let tailIntercept;
  let tailFirst;
  let tailLast;
  let tailLow = Infinity;
  let tailHigh = -Infinity;

  return {
    get count() { return count; },
    reset() {
      count = weightSum = meanIndex = meanPhase = indexVariance = covariance = 0;
      previousPhase = phase = 0;
      tailFirst = undefined;
      tailLow = Infinity;
      tailHigh = -Infinity;
    },
    add(index, angle, weight) {
      let change = angle - previousPhase;
      if (change > Math.PI) change -= TAU;
      if (change <= -Math.PI) change += TAU;
      phase = count ? phase + change : angle;
      previousPhase = angle;
      if (count < capacity) {
        indices[count] = index;
        phases[count] = phase;
      } else {
        // Bound the residuals for very long ranges with an envelope about a fixed
        // line. This keeps memory bounded and may reject a marginal refinement.
        if (count === capacity) {
          tailSlope = covariance / indexVariance;
          tailIntercept = meanPhase - tailSlope * meanIndex;
          tailFirst = index;
        }
        tailLast = index;
        const residual = phase - (tailIntercept + tailSlope * index);
        tailLow = Math.min(tailLow, residual);
        tailHigh = Math.max(tailHigh, residual);
      }
      count++;
      weightSum += weight;
      const fraction = weight / weightSum;
      const distance = index - meanIndex;
      const phaseDifference = phase - meanPhase;
      meanIndex += fraction * distance;
      meanPhase += fraction * phaseDifference;
      indexVariance += weight * distance * (index - meanIndex);
      covariance += weight * distance * (phase - meanPhase);
    },
    offsetBins() {
      if (count < 2 || ![weightSum, indexVariance, covariance, meanIndex, meanPhase].every(Number.isFinite)) {
        return null;
      }
      const slope = covariance / indexVariance;
      if (!Number.isFinite(slope) || Math.abs(slope) > Math.PI) return null;
      const limit = Math.PI / 2;
      for (let i = 0; i < Math.min(count, capacity); i++) {
        if (Math.abs(phases[i] - (meanPhase + slope * (indices[i] - meanIndex))) > limit) return null;
      }
      if (tailFirst !== undefined) {
        const interceptDifference = tailIntercept - (meanPhase - slope * meanIndex);
        const first = interceptDifference + (tailSlope - slope) * tailFirst;
        const last = interceptDifference + (tailSlope - slope) * tailLast;
        if (!(tailLow + Math.min(first, last) >= -limit && tailHigh + Math.max(first, last) <= limit)) {
          return null;
        }
      }
      return slope / TAU;
    },
  };
}

function createRefiner(plan, coarse, { weights, sum }) {
  const { length, dt, df } = plan;
  const cyclesPerSample = coarse.f0 * dt;
  const phaseStep = TAU * cyclesPerSample;
  const stepCos = Math.cos(phaseStep);
  const stepSin = Math.sin(phaseStep);
  const amplitude = coarse.candidates[0].amplitude;
  const validAmplitude = amplitude > 0 && Number.isFinite(amplitude);
  const fit = phaseFit(length);
  const minimum = acceptRatio * sum / 2;
  let cos = 0;
  let sin = 0;
  let dc = 0;
  let real = 0;
  let imaginary = 0;
  let realWindow = 0;
  let imaginaryWindow = 0;
  let invalid = !validAmplitude;
  let gap = false;
  let lastBlock = -1;
  let bestCount = 0;
  let bestOffset = null;

  function closeRun() {
    if (fit.count > bestCount) {
      const offset = fit.offsetBins();
      if (offset !== null) {
        bestCount = fit.count;
        bestOffset = offset;
      }
    }
    fit.reset();
  }

  return {
    push(value, reference, n, i) {
      if (!Number.isFinite(value)) gap = true;
      if (!gap && !invalid) {
        if (i === 0 || n % 1024 === 0) {
          const phase = cyclesPerSample * n;
          const radians = TAU * (phase - Math.floor(phase));
          cos = Math.cos(radians);
          sin = Math.sin(radians);
        }
        const weight = weights[i];
        const diff = value - reference;
        const normalized = Number.isFinite(diff) ? diff / amplitude : value / amplitude - reference / amplitude;
        const weighted = weight * normalized;
        const weightedCos = weight * cos;
        const weightedSin = weight * sin;
        dc += weighted;
        real += normalized * weightedCos;
        imaginary += normalized * weightedSin;
        realWindow += weightedCos;
        imaginaryWindow += weightedSin;
        const nextCos = cos * stepCos - sin * stepSin;
        sin = sin * stepCos + cos * stepSin;
        cos = nextCos;
      }
      if (i + 1 === length) {
        if (!gap && !invalid) {
          const mean = dc / sum;
          const re = real - mean * realWindow;
          const im = mean * imaginaryWindow - imaginary;
          const magnitude = Math.hypot(re, im);
          if (!Number.isFinite(magnitude)) invalid = true;
          else if (magnitude >= minimum) {
            const block = Math.floor(n / length);
            // Across skipped blocks, the number of phase wraps is unknown.
            if (block !== lastBlock + 1) closeRun();
            fit.add(block, Math.atan2(im, re), magnitude ** 2);
            lastBlock = block;
          }
        }
        gap = false;
        dc = real = imaginary = realWindow = imaginaryWindow = 0;
      }
    },
    result() {
      closeRun();
      const refined = invalid || bestOffset === null ? NaN : coarse.f0 + bestOffset * df;
      return Number.isFinite(refined) ? refined : null;
    },
  };
}

export function createF0WholePass(plan, coarse) {
  return synchronous(wholeSteps(plan, coarse));
}

function wholeSteps(plan, coarse) {
  if (!plan.whole || coarse?.stage !== 'blocks') throw new RangeError('invalid f0 whole pass');
  const { length, whole } = plan;
  const { count, factor } = whole;
  const warnings = new Set(coarse.warnings);
  let window = hann(length);
  let refiner = coarse.status === 'ok' ? createRefiner(plan, coarse, window) : null;
  let decimated = new Float64Array(length);
  let received = 0;
  let local = 0;
  let group = 0;
  let groupOffset = 0;
  let reference;
  let rawPeak = 0;
  let unit = 1;
  let output;

  return {
    *push(samples, { clipped = false } = {}) {
      checkSamples(samples);
      if (samples.length > count - received) fail('f0.overrun');
      if (samples.length && clipped) warnings.add('clipped');
      for (const value of samples) {
        if (!Number.isFinite(value)) {
          warnings.add('partial-data');
          decimated = null;
        } else if (reference === undefined) {
          reference = value;
        }
        if (decimated) {
          rawPeak = Math.max(rawPeak, Math.abs(value));
          let diff = difference(value, reference, unit);
          let sum = decimated[group] + diff / factor;
          if (!Number.isFinite(sum)) {
            // Preserve the contributions already accumulated when extreme finite
            // samples require more headroom for the mean.
            unit = 4;
            for (let i = 0; i <= group; i++) {
              decimated[i] /= unit;
              if ((i + 1) % SAMPLE_BATCH === 0) yield;
            }
            diff = difference(value, reference, unit);
            sum = decimated[group] + diff / factor;
          }
          decimated[group] = sum;
          groupOffset++;
          if (groupOffset === factor) {
            group++;
            groupOffset = 0;
          }
        }
        if (refiner) refiner.push(value, reference, received, local);
        received++;
        if (received % SAMPLE_BATCH === 0) yield;
        local++;
        if (local === length) local = 0;
      }
    },
    *result() {
      if (received !== count) fail('f0.incomplete');
      if (output) return output;
      let final = coarse;
      if (refiner) {
        const f0 = refiner.result();
        if (f0 === null) warnings.add('refine-failed');
        else final = { ...coarse, f0, cycles: f0 * plan.dt * plan.count, stage: 'refined' };
        refiner = null;
      }

      if (decimated) {
        const df = (1 / count) / plan.dt;
        // Keep the original dt and count for calculating cycles over the full gate.
        const widePlan = { ...plan, df, limits: frequencyLimits(length, df) };
        const spectra = blockSpectra(length, window);
        yield* spectra.add(decimated, unit);
        const wide = yield* spectra.decide(widePlan, 'wide', warnings, rawPeak);
        if (wide.strongest && wide.strongest.f < coarse.limits.minF0
            && (!coarse.strongest || wide.strongest.amplitude >= wideOverrideRatio * coarse.strongest.amplitude)) {
          final = wide;
        }
      }
      window = decimated = null;
      output = { ...final, warnings: [...warnings] };
      return output;
    },
  };
}

function anyClipped(flags) {
  if (typeof flags === 'boolean') return flags;
  for (let i = 0; i < flags?.length; i++) {
    if (flags[i]) return true;
  }
  return false;
}

export async function* f0Job(read, plan, { signal, chunk = Math.max(1, plan.length), pause = nextTask } = {}) {
  if (!Number.isSafeInteger(chunk) || chunk < 1 || chunk > Math.max(1, plan.length)) {
    throw new RangeError('invalid f0 chunk size');
  }
  let done = 0;
  async function* readRange(range, target, phase) {
    for (let offset = 0; offset < range.count;) {
      const first = range.first + offset;
      const count = Math.min(chunk, range.count - offset);
      checkAborted(signal);
      const data = await read(first, count, { signal });
      checkAborted(signal);
      const values = isSamples(data) ? data : data?.values;
      checkSamples(values);
      if (values.length !== count) fail('f0.short-read', { first, count });
      await runSteps(target.push(values, { clipped: anyClipped(data.clipped) }), signal, pause);
      checkAborted(signal);
      offset += count;
      done += count;
      yield { phase, done, total: plan.total };
    }
  }

  const detector = detectorSteps(plan);
  if (!plan.blocks.length) return await runSteps(detector.result(), signal, pause);
  for (const block of plan.blocks) yield* readRange(block, detector, 'f0-blocks');
  checkAborted(signal);
  const coarse = await runSteps(detector.result(), signal, pause);
  if (!plan.whole) return coarse;

  const whole = wholeSteps(plan, coarse);
  yield* readRange(plan.whole, whole, 'f0-whole');
  return await runSteps(whole.result(), signal, pause);
}

export function detectF0(samples, dt, options) {
  checkSamples(samples);
  const plan = planF0(samples.length, dt, options);
  const detector = createF0Detector(plan);
  for (const { first, count } of plan.blocks) detector.push(samples.subarray(first, first + count));
  const coarse = detector.result();
  if (!plan.whole) return coarse;

  const whole = createF0WholePass(plan, coarse);
  whole.push(samples.subarray(0, plan.whole.count));
  return whole.result();
}
