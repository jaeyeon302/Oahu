// Correlation of a copied template with complete windows on an aligned sample grid.
import { fftSteps } from './fft.js';

export const MAX_CORRELATION_LENGTH = 2 ** 24;
export const CORRELATE_DIRECT_MAX = 64;
export const CORRELATE_DIRECT_WORK = 2 ** 20;
export const CORRELATE_MIN_BLOCK = 4096;

const BATCH = 65536;
const FLAT_TOLERANCE = 64 * Number.EPSILON;
const finiteOrGap = (value) => Number.isFinite(value) ? value : NaN;

export function correlationGrid(count, { length = null, start = 0, templateStart = 0, lags = null } = {}) {
  const size = length ?? (count === 0 ? 0 : Math.max(1, Math.floor(count / 2)));
  if ((length !== null && (!Number.isInteger(length) || length < 1)) ||
      size > count || size > MAX_CORRELATION_LENGTH) return { error: 'length' };
  if (templateStart + size > count) return { error: 'templateStart' };
  if (start > count) return { error: 'start' };
  const windows = size ? Math.max(0, Math.min(lags ?? Infinity, count - size + 1 - start)) : 0;
  return { length: size, start, templateStart, count: windows, firstLag: start - templateStart };
}

export function correlationPlan(length, lags) {
  if (!Number.isInteger(length) || length < 1 || length > MAX_CORRELATION_LENGTH) throw new RangeError('length');
  if (!Number.isSafeInteger(lags) || lags < 0) throw new RangeError('lags');

  const direct = length <= CORRELATE_DIRECT_MAX || length * lags <= CORRELATE_DIRECT_WORK;
  let fftSize = 0;
  if (!direct) {
    const minimum = length - 1 + Math.min(lags, Math.max(length, CORRELATE_MIN_BLOCK));
    fftSize = 1;
    while (fftSize < minimum) fftSize *= 2;
  }
  const blockLags = direct ? CORRELATE_MIN_BLOCK : fftSize - length + 1;
  const capacity = inputCapacity(length, lags, blockLags, fftSize);
  // 8L for the template copy, 9 bytes per buffered sample (Float64 + gap flag),
  // and 48M for the template spectrum, forward/product spectrum and inverse FFT
  // copies (three complex pairs). Power-of-two FFTs need no Bluestein workspace.
  // Input arrays and returned output samples belong to the caller.
  const bytes = 8 * length + 9 * capacity + 48 * fftSize;
  return { method: direct ? 'direct' : 'fft', fftSize, blockLags, bytes };
}

function inputCapacity(length, lags, blockLags, fftSize) {
  return lags ? fftSize || length - 1 + Math.min(lags, blockLags) : 0;
}

export function correlatorBytes(length, lags) {
  return correlationPlan(length, lags).bytes;
}

function* templateVariance(template) {
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < template.length; i++) {
    const sample = template[i];
    sum += sample;
    squares += sample * sample;
    if ((i + 1) % BATCH === 0) yield;
  }
  const mean = sum / template.length;
  let sxx = 0;
  for (let i = 0; i < template.length; i++) {
    template[i] -= mean;
    sxx += template[i] * template[i];
    if ((i + 1) % BATCH === 0) yield;
  }
  return sxx > FLAT_TOLERANCE * squares && Number.isFinite(sxx) ? sxx : NaN;
}

function* conjugateTemplate(template, size) {
  const padded = new Float64Array(size);
  padded.set(template);
  const spectrum = yield* fftSteps(padded);
  for (let i = 0; i < size; i++) {
    spectrum.imaginary[i] = -spectrum.imaginary[i];
    if ((i + 1) % BATCH === 0) yield;
  }
  return spectrum;
}

function* correlateBlock(samples, templateSpectrum) {
  const { real, imaginary } = yield* fftSteps(samples);
  const { real: tr, imaginary: ti } = templateSpectrum;
  for (let i = 0; i < samples.length; i++) {
    const re = real[i] * tr[i] - imaginary[i] * ti[i];
    const im = real[i] * ti[i] + imaginary[i] * tr[i];
    // The inverse FFT requires finite inputs, even if the product has overflowed.
    if (!Number.isFinite(re) || !Number.isFinite(im)) return null;
    real[i] = re;
    imaginary[i] = -im;
    if ((i + 1) % BATCH === 0) yield;
  }
  // Inverse by conjugation. Only the real component is needed.
  return (yield* fftSteps(real, imaginary)).real;
}

function coefficient(value, sum, squares, length, sxx) {
  const syy = squares - sum * sum / length;
  if (!(syy > FLAT_TOLERANCE * squares) || !Number.isFinite(syy)) return NaN;
  const rho = value / (Math.sqrt(sxx) * Math.sqrt(syy));
  return Number.isFinite(rho) ? Math.max(-1, Math.min(1, rho)) : NaN;
}

/** Push only Source 2 samples at and after the restart position. Output arrays are owned by the caller. */
export function createCorrelator(template, options) {
  const engine = drain(correlatorSteps(template, options));
  return { ...engine, push: (samples) => drain(engine.push(samples)) };
}

function drain(steps) {
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function* correlatorSteps(template, { lags, normalize = 'none', from = 0 }) {
  const length = template?.length;
  const plan = correlationPlan(length, lags);
  const { blockLags, fftSize } = plan;
  if (from !== 0 && (!Number.isSafeInteger(from) || from < 0 || from >= lags || from % blockLags)) {
    throw new RangeError('from');
  }
  if (normalize !== 'none' && normalize !== 'mean' && normalize !== 'coefficient') throw new RangeError('normalize');
  const centered = normalize === 'coefficient';
  const x = new Float64Array(length);
  x.set(template);
  const sxx = centered ? yield* templateVariance(x) : 0;
  let invalid = centered && !Number.isFinite(sxx);
  for (let i = 0; !invalid && i < length; i++) {
    invalid = !Number.isFinite(x[i]);
    if ((i + 1) % BATCH === 0) yield;
  }

  let remaining = lags - from;
  const needed = remaining ? remaining + (length - 1) : 0;
  const size = inputCapacity(length, remaining, blockLags, fftSize);
  const y = new Float64Array(size);
  const gaps = new Uint8Array(size);
  const spectrum = fftSize && !invalid ? yield* conjugateTemplate(x, fftSize) : null;
  let filled = 0;
  let finished = false;

  function* writeBlock(out, offset, count) {
    if (invalid) {
      out.fill(NaN, offset, offset + count);
      return;
    }
    if (spectrum) y.fill(0, filled);
    const transformed = spectrum ? yield* correlateBlock(y, spectrum) : null;
    if (spectrum && !transformed) {
      out.fill(NaN, offset, offset + count);
      return;
    }

    let missing = 0;
    let sum = 0;
    let squares = 0;
    for (let i = 0; i < length; i++) {
      missing += gaps[i];
      if (centered) {
        sum += y[i];
        squares += y[i] * y[i];
      }
      if ((i + 1) % BATCH === 0) yield;
    }
    let work = 0;
    for (let lag = 0; lag < count; lag++) {
      if (lag) {
        const entering = lag + length - 1;
        const leaving = lag - 1;
        missing += gaps[entering] - gaps[leaving];
        if (centered) {
          sum += y[entering];
          sum -= y[leaving];
          squares += y[entering] * y[entering];
          squares -= y[leaving] * y[leaving];
        }
      }
      let value = NaN;
      if (!missing) {
        if (transformed) value = transformed[lag] / fftSize;
        else {
          value = 0;
          for (let i = 0; i < length; i++) {
            value += x[i] * y[lag + i];
            if (++work % BATCH === 0) yield;
          }
        }
        if (centered) value = coefficient(value, sum, squares, length, sxx);
        else if (normalize === 'mean') value /= length;
      }
      out[offset + lag] = finiteOrGap(value);
      if ((lag + 1) % BATCH === 0) yield;
    }
  }

  return {
    plan,
    needed,
    *push(samples) {
      if (finished) throw new RangeError('finished');
      if (!(samples instanceof Float32Array || samples instanceof Float64Array)) throw new TypeError('samples');
      const available = Math.max(0, filled + samples.length - (length - 1));
      const complete = available >= remaining ? remaining : Math.floor(available / blockLags) * blockLags;
      const out = new Float64Array(complete);
      let read = 0;
      let written = 0;
      while (remaining && read < samples.length) {
        const count = Math.min(remaining, blockLags);
        const end = count + length - 1;
        const take = Math.min(end - filled, samples.length - read);
        for (let i = 0; i < take; i++) {
          const sample = samples[read++];
          const gap = !Number.isFinite(sample);
          y[filled] = gap ? 0 : sample;
          gaps[filled++] = gap;
        }
        if (filled === end) {
          yield* writeBlock(out, written, count);
          written += count;
          remaining -= count;
          filled = 0;
          if (remaining) {
            // Retain the L − 1 samples shared with the next block.
            y.copyWithin(0, count, end);
            gaps.copyWithin(0, count, end);
            filled = length - 1;
          }
        }
      }
      return out;
    },
    finish() {
      if (remaining) throw new RangeError('short');
      finished = true;
      return new Float64Array(0);
    },
  };
}
