// Correlation of a copied template with complete windows on an aligned sample grid.
import { fftSteps, fftTwiddleBytes } from './fft.js';

export const MAX_CORRELATION_LENGTH = 2 ** 24;
export const CORRELATE_DIRECT_MAX = 64;
export const CORRELATE_DIRECT_WORK = 2 ** 20;
export const CORRELATE_MIN_BLOCK = 4096;

const BATCH = 65536;
const FLAT_TOLERANCE = 64 * Number.EPSILON;
const finiteOrGap = (value) => Number.isFinite(value) ? value : NaN;
const index = (value) => Number.isSafeInteger(value) && value >= 0;

export function correlationGrid(count, { length = null, start = 0, templateStart = 0, lags = null } = {}) {
  if (!index(count)) return { error: 'length' };
  const size = length ?? (count === 0 ? 0 : Math.max(1, Math.floor(count / 2)));
  if ((length !== null && (!Number.isInteger(length) || length < 1)) ||
      size > count || size > MAX_CORRELATION_LENGTH) return { error: 'length' };
  if (!index(templateStart) || templateStart > count - size) return { error: 'templateStart' };
  if (!index(start) || start > count) return { error: 'start' };
  if (lags !== null && (!index(lags) || lags === 0)) return { error: 'lags' };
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
  // 8L for the template copy, 17 bytes per buffered sample (two Float64s + gap flag),
  // and 48M for the template spectrum, forward/product spectrum and inverse FFT
  // copies (three complex pairs), plus the FFT's factor tables.
  // Input arrays and returned output samples belong to the caller.
  const bytes = 8 * length + 17 * capacity + 48 * fftSize + fftTwiddleBytes(fftSize);
  return { method: direct ? 'direct' : 'fft', fftSize, blockLags, bytes };
}

function inputCapacity(length, lags, blockLags, fftSize) {
  return lags ? fftSize || length - 1 + Math.min(lags, blockLags) : 0;
}

export function correlatorBytes(length, lags) {
  return correlationPlan(length, lags).bytes;
}

function differenceScale(a, b) {
  const difference = Math.abs(a - b);
  return Number.isFinite(difference) ? difference : Math.max(Math.abs(a), Math.abs(b));
}

function relative(a, b, scale) {
  const difference = a - b;
  return Number.isFinite(difference) ? difference / scale : a / scale - b / scale;
}

function* templateVariance(template) {
  const reference = template[0];
  let scale = 0;
  for (let i = 0; i < template.length; i++) {
    scale = Math.max(scale, differenceScale(template[i], reference));
    if ((i + 1) % BATCH === 0) yield;
  }
  if (!scale) return NaN;
  let sum = 0;
  for (let i = 0; i < template.length; i++) {
    template[i] = relative(template[i], reference, scale);
    sum += template[i];
    if ((i + 1) % BATCH === 0) yield;
  }
  const mean = sum / template.length;
  let sxx = 0;
  for (let i = 0; i < template.length; i++) {
    template[i] -= mean;
    sxx += template[i] * template[i];
    if ((i + 1) % BATCH === 0) yield;
  }
  return sxx;
}

function* exponent(samples, length) {
  let peak = 0;
  for (let i = 0; i < length; i++) {
    peak = Math.max(peak, Math.abs(samples[i]));
    if ((i + 1) % BATCH === 0) yield;
  }
  return peak && (peak < 2 ** -400 || peak > 2 ** 400)
    ? Math.min(1023, Math.floor(Math.log2(peak))) : 0;
}

function restoreScale(value, power) {
  while (power > 1023) {
    value *= 2 ** 1023;
    power -= 1023;
  }
  while (power < -1022) {
    value *= 2 ** -1022;
    power += 1022;
  }
  return value * 2 ** power;
}

function* conjugateTemplate(template, size, power) {
  const padded = new Float64Array(size);
  const scale = 2 ** power;
  for (let i = 0; i < template.length; i++) {
    padded[i] = template[i] / scale;
    if ((i + 1) % BATCH === 0) yield;
  }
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

function* dot(template, samples, lag, scale = 1) {
  let sum = 0;
  for (let i = 0; i < template.length; i++) {
    sum += (template[i] / scale) * samples[lag + i];
    if ((i + 1) % BATCH === 0) yield;
  }
  return sum;
}

function coefficient(value, syy, sxx) {
  const rho = value / (Math.sqrt(sxx) * Math.sqrt(syy));
  return Number.isFinite(rho) ? Math.max(-1, Math.min(1, rho)) : NaN;
}

function* windowCoefficient(x, y, lag, sxx) {
  const reference = y[lag];
  let scale = 0;
  for (let i = 1; i < x.length; i++) {
    scale = Math.max(scale, differenceScale(y[lag + i], reference));
    if (i % BATCH === 0) yield;
  }
  if (!scale) return NaN;
  let sum = 0;
  for (let i = 1; i < x.length; i++) {
    sum += relative(y[lag + i], reference, scale);
    if (i % BATCH === 0) yield;
  }
  const mean = sum / x.length;
  let syy = 0;
  let cross = 0;
  for (let i = 0; i < x.length; i++) {
    const value = relative(y[lag + i], reference, scale) - mean;
    syy += value * value;
    cross += x[i] * value;
    if ((i + 1) % BATCH === 0) yield;
  }
  return coefficient(cross, syy, sxx);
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
  let validTemplate = true;
  for (let i = 0; i < length; i++) {
    x[i] = template[i];
    if (!Number.isFinite(x[i])) validTemplate = false;
    if ((i + 1) % BATCH === 0) yield;
  }
  const sxx = centered && validTemplate ? (yield* templateVariance(x)) : NaN;
  const invalid = !validTemplate || (centered && !(sxx > 0));
  const xPower = !centered && !invalid ? (yield* exponent(x, length)) : 0;
  const xScale = 2 ** xPower;
  let xSum = 0;
  if (centered && fftSize && !invalid) {
    for (let i = 0; i < length; i++) {
      xSum += x[i];
      if ((i + 1) % BATCH === 0) yield;
    }
  }

  let remaining = lags - from;
  const needed = remaining ? remaining + (length - 1) : 0;
  const size = inputCapacity(length, remaining, blockLags, fftSize);
  const y = new Float64Array(size);
  const work = new Float64Array(size);
  const gaps = new Uint8Array(size);
  const spectrum = fftSize && !invalid ? (yield* conjugateTemplate(x, fftSize, xPower)) : null;
  let filled = 0;
  let finished = false;

  function* writeBlock(out, offset, count) {
    if (invalid) {
      out.fill(NaN, offset, offset + count);
      return;
    }
    const yPower = centered ? 0 : (yield* exponent(y, filled));
    let samples = y;
    if (centered && spectrum) {
      const reference = y[0];
      let scale = 0;
      for (let i = 0; i < filled; i++) {
        scale = Math.max(scale, differenceScale(y[i], reference));
        if ((i + 1) % BATCH === 0) yield;
      }
      for (let i = 0; i < filled; i++) {
        work[i] = scale ? relative(y[i], reference, scale) : 0;
        if ((i + 1) % BATCH === 0) yield;
      }
      samples = work;
    } else if (yPower) {
      const scale = 2 ** yPower;
      for (let i = 0; i < filled; i++) {
        work[i] = y[i] / scale;
        if ((i + 1) % BATCH === 0) yield;
      }
      samples = work;
    }
    if (spectrum) samples.fill(0, filled);
    const transformed = spectrum ? (yield* correlateBlock(samples, spectrum)) : null;
    if (spectrum && !transformed) {
      out.fill(NaN, offset, offset + count);
      return;
    }

    let missing = 0;
    let sum = 0;
    let squares = 0;
    let changes = 0;
    const rolling = centered && transformed !== null;
    for (let i = 0; i < length; i++) {
      missing += gaps[i];
      if (rolling) {
        sum += samples[i];
        squares += samples[i] * samples[i];
        if (i && y[i] !== y[i - 1]) changes++;
      }
      if ((i + 1) % BATCH === 0) yield;
    }
    let operations = 0;
    for (let lag = 0; lag < count; lag++) {
      if (lag) {
        const entering = lag + length - 1;
        const leaving = lag - 1;
        missing += gaps[entering] - gaps[leaving];
        if (rolling) {
          sum += samples[entering] - samples[leaving];
          squares += samples[entering] ** 2 - samples[leaving] ** 2;
          changes += Number(y[entering] !== y[entering - 1]) - Number(y[leaving] !== y[leaving + 1]);
        }
      }
      let value = NaN;
      if (!missing) {
        if (centered) {
          if (!rolling) {
            value = yield* windowCoefficient(x, y, lag, sxx);
            operations += 3 * length;
          } else if (changes) {
            const syy = squares - sum * sum / length;
            if (syy > FLAT_TOLERANCE * Math.max(length, squares)) {
              value = coefficient(transformed[lag] / fftSize - xSum * (sum / length), syy, sxx);
            } else {
              value = yield* windowCoefficient(x, y, lag, sxx);
              operations += 3 * length;
            }
          }
        } else {
          const divisor = normalize === 'mean' ? length : 1;
          if (transformed) value = restoreScale(transformed[lag] / fftSize / divisor, xPower + yPower);
          else {
            const raw = yield* dot(x, y, lag);
            operations += length;
            value = raw / divisor;
            if ((xPower || yPower) && (!raw || !Number.isFinite(raw))) {
              value = restoreScale((yield* dot(x, samples, lag, xScale)) / divisor, xPower + yPower);
              operations += length;
            }
          }
        }
      }
      out[offset + lag] = finiteOrGap(value);
      if (operations >= BATCH || (lag + 1) % BATCH === 0) {
        operations = 0;
        yield;
      }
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
          if ((i + 1) % BATCH === 0) yield;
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
