// ERes approximation using the documented tap counts and -3 dB bandwidths.
// Cutoffs are expressed in cycles per input sample (Nyquist is 0.5).
const SETTINGS = [
  { bits: 0, length: 1, cutoff: null },
  { bits: 0.5, length: 2, cutoff: 0.25 },
  { bits: 1, length: 5, cutoff: 0.1205 },
  { bits: 1.5, length: 10, cutoff: 0.0605 },
  { bits: 2, length: 24, cutoff: 0.029 },
  { bits: 2.5, length: 51, cutoff: 0.0145 },
  { bits: 3, length: 117, cutoff: 0.008 },
];
export const ERES_MODELS = Object.freeze(['noise-matched-v2', 'gaussian-v1']);
const cache = new Map(ERES_MODELS.map((model) => [model, new Map()]));

function powerOf(taps) {
  return taps.reduce((sum, tap) => sum + tap * tap, 0);
}

function gaussianTaps(length, cutoff, exponent = 2) {
  const center = (length - 1) / 2;
  const taps = new Float64Array(length);
  const distances = Float64Array.from(taps, (_, k) => Math.abs(k - center) ** exponent - (center % 1) ** exponent);
  const cosines = Float64Array.from(taps, (_, k) => Math.cos(2 * Math.PI * cutoff * (k - center)));
  let low = 0;
  let high = length;
  let sum = 0;
  // Tune the Gaussian width until the centered response at the cutoff is 1/sqrt(2).
  for (let i = 0; i < 52; i++) {
    const sigma = (low + high) / 2;
    const denominator = 2 * sigma ** exponent;
    sum = 0;
    let response = 0;
    for (let k = 0; k < length; k++) {
      // Relative to the largest tap, so at least one tap stays nonzero at small widths.
      const weight = Math.exp(-distances[k] / denominator);
      taps[k] = weight;
      sum += weight;
      response += weight * cosines[k];
    }
    if (response > Math.SQRT1_2 * sum) low = sigma;
    else high = sigma;
  }
  for (let k = 0; k < length; k++) taps[k] /= sum;
  return taps;
}

// The nonnegative minimum-energy solution at fixed DC and cutoff is proportional
// to max(0, cos(2πfc(k-center)) - threshold), from the constrained L2 minimum.
function minimumNoiseTaps(length, cutoff) {
  const center = (length - 1) / 2;
  const cosines = Float64Array.from({ length }, (_, k) => Math.cos(2 * Math.PI * cutoff * (k - center)));
  let low = -16;
  let high = 1;
  let sum = 0;
  const taps = new Float64Array(length);
  for (let i = 0; i < 52; i++) {
    const threshold = (low + high) / 2;
    let response = 0;
    sum = 0;
    for (let k = 0; k < length; k++) {
      const weight = Math.max(0, cosines[k] - threshold);
      taps[k] = weight;
      sum += weight;
      response += weight * cosines[k];
    }
    if (response < Math.SQRT1_2 * sum) low = threshold;
    else high = threshold;
  }
  return taps.map((tap) => tap / sum);
}

function matchNoise(gaussian, cutoff, bits) {
  const target = 4 ** -bits;
  const start = powerOf(gaussian);
  const reduceNoise = start > target;
  const other = reduceNoise
    ? minimumNoiseTaps(gaussian.length, cutoff)
    : gaussianTaps(gaussian.length, cutoff, 1);
  // Keep a small Gaussian contribution if the optimum clips off some taps.
  if (other[0] === 0) {
    for (let i = 0; i < other.length; i++) other[i] = 0.99 * other[i] + 0.01 * gaussian[i];
  }
  const end = powerOf(other);
  if ((end > target) === reduceNoise) return other;
  let low = 0;
  let high = 1;
  const taps = new Float64Array(gaussian.length);
  for (let i = 0; i < 52; i++) {
    const fraction = (low + high) / 2;
    for (let k = 0; k < taps.length; k++) taps[k] = gaussian[k] + fraction * (other[k] - gaussian[k]);
    if ((powerOf(taps) > target) === reduceNoise) low = fraction;
    else high = fraction;
  }
  return taps;
}

/**
 * Return the model taps and metadata for a setting, with 0 meaning bypass.
 * Output j belongs at source sample j + delaySamples. The model returns
 * max(0, input length - trimSamples) samples. noiseGainBits is the
 * equivalent resolution gain for independent white noise.
 */
function cachedFilter(bits, model) {
  const filters = cache.get(model);
  if (!filters) throw new RangeError('unknown ERes model');
  if (filters.has(bits)) return filters.get(bits);
  const setting = SETTINGS.find((entry) => entry.bits === bits);
  if (!setting) throw new RangeError('ERes bits must be 0, 0.5, 1, 1.5, 2, 2.5 or 3');
  const { length, cutoff } = setting;
  let taps;
  if (bits === 0) taps = new Float64Array([1]);
  else if (bits === 0.5) taps = new Float64Array([0.5, 0.5]);
  else {
    taps = gaussianTaps(length, cutoff);
    if (model === ERES_MODELS[0]) taps = matchNoise(taps, cutoff, bits);
  }
  const noisePower = powerOf(taps);
  const filter = {
    taps,
    cutoff,
    delaySamples: (length - 1) / 2,
    trimSamples: bits === 0 ? 0 : length,
    noiseGainBits: noisePower === 1 ? 0 : -Math.log2(noisePower) / 2,
  };
  filters.set(bits, filter);
  return filter;
}

export function getEresFilter(bits, model = ERES_MODELS[0]) {
  const filter = cachedFilter(bits, model);
  return { ...filter, taps: filter.taps.slice() };
}

/**
 * Create one FIR stream per record or sequence segment. Push takes a
 * Float32Array or Float64Array and returns a newly allocated Float64Array.
 * Concatenate outputs in order. Each L-tap window is emitted when its next
 * input sample arrives, leaving the final window out without a flush.
 */
export function createEresStream(bits, model = ERES_MODELS[0]) {
  const { taps, trimSamples } = cachedFilter(bits, model);
  const length = taps.length;
  const pairCount = Math.floor(length / 2);
  // Mirror the ring so the current window is contiguous even when it wraps.
  const ring = new Float64Array(2 * length);
  let oldest = 0;
  let filled = 0;

  return {
    push(chunk) {
      if (!(chunk instanceof Float32Array || chunk instanceof Float64Array)) {
        throw new TypeError('ERes input must be a Float32Array or Float64Array');
      }
      if (trimSamples === 0) return new Float64Array(chunk);

      const out = new Float64Array(Math.max(0, chunk.length - (length - filled)));
      let next = 0;
      for (let i = 0; i < chunk.length; i++) {
        if (filled === length) {
          let sum = 0;
          const right = oldest + length - 1;
          for (let k = 0; k < pairCount; k++) {
            const weight = taps[k];
            sum += weight * ring[oldest + k] + weight * ring[right - k];
          }
          if (length % 2) sum += taps[pairCount] * ring[oldest + pairCount];
          if (!Number.isFinite(sum)) {
            let peak = 0;
            for (let k = 0; k < length; k++) peak = Math.max(peak, Math.abs(ring[oldest + k]));
            if (Number.isFinite(peak)) {
              sum = 0;
              for (let k = 0; k < length; k++) sum += taps[k] * (ring[oldest + k] / peak);
              // Positive unity-gain taps form a convex combination of the input samples.
              sum = Math.max(-1, Math.min(1, sum)) * peak;
            }
          }
          out[next++] = sum;
        } else {
          filled++;
        }
        ring[oldest] = chunk[i];
        ring[oldest + length] = chunk[i];
        oldest++;
        if (oldest === length) oldest = 0;
      }
      return out;
    },
  };
}
