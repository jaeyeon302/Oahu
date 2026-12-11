// Fc numerical kernels. Samples are physical values; callers own chunking, caching and segment
// boundaries. Stateful kernels return fresh state, which can be used again to replay a chunk.

import { sameUnit as sameHorizontalUnit } from './zoom.js';

const pointOperators = Object.freeze({
  sum: (a, b) => a + b,
  difference: (a, b) => a - b,
  product: (a, b) => a * b,
  ratio: (a, b) => a / b,
  invert: (a) => -a,
  absolute: Math.abs,
  square: (a) => a * a,
  sqrt: Math.sqrt,
  reciprocal: (a) => 1 / a,
  exp: Math.exp,
  exp10: (a) => 10 ** a,
  ln: Math.log,
  log10: Math.log10,
});

const binary = (op) => op === 'sum' || op === 'difference' || op === 'product' || op === 'ratio';
const dimensionless = (op) => op === 'exp' || op === 'exp10' || op === 'ln' || op === 'log10';
const finiteOrGap = (v) => Number.isFinite(v) ? v : NaN;

function affineOf({ multiplier = 1, adder = 0 } = {}) {
  if (!Number.isFinite(multiplier) || !Number.isFinite(adder)) throw new RangeError('invalid affine coefficients');
  return { multiplier, adder };
}

export function pointwise(op, first, second = null, settings = {}) {
  const fn = Object.hasOwn(pointOperators, op) ? pointOperators[op] : null;
  if (!fn && op !== 'rescale') throw new RangeError('unknown pointwise operator');
  const twoSources = binary(op);
  if (twoSources && second?.length !== first.length) throw new RangeError('source lengths differ');
  const { multiplier, adder } = op === 'rescale' ? affineOf(settings) : {};
  const out = new Float64Array(first.length);
  for (let i = 0; i < out.length; i++) {
    const a = first[i];
    const b = second?.[i];
    if (!Number.isFinite(a) || (twoSources && !Number.isFinite(b))) out[i] = NaN;
    else out[i] = finiteOrGap(fn ? fn(a, b) : multiplier * a + adder);
  }
  return out;
}

function checkStep(dt) {
  if (!Number.isFinite(dt) || !(dt > 0)) throw new RangeError('step must be positive and finite');
}

function unsignedInteger(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

function addUnit(powers, name, power) {
  const total = (powers.get(name) ?? 0) + power;
  if (total === 0) powers.delete(name);
  else if (Number.isFinite(total)) powers.set(name, total);
  else throw new RangeError('unit exponent overflow');
}

function unitName(name) {
  switch (name) {
    case 'S': case 'sec': case 'second': case 'seconds': return 's';
    case 'HZ': case 'hz': return 'Hz';
    case 'OHM': return 'Ω';
    case 'DEG': return '°';
    default: return name;
  }
}

// Products, quotients and parenthesized groups, with decimal powers. LeCroy spellings such
// as V.A, V:/S and V2 are also accepted. Symbols retain their scale (mV and V are distinct).
function unitPowers(unit) {
  if (typeof unit !== 'string') throw new TypeError('unit must be text');
  const source = unit.trim().replaceAll(':/', '/');
  if (!source) return new Map();
  const tokens = source.match(/\^[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?|[·.*\/()]|[^\s·.*\/()^]+/gu) ?? [];
  if (tokens.join('') !== source.replace(/\s+/gu, '')) throw new RangeError('invalid unit expression');
  let pos = 0;
  function expression(depth) {
    if (depth > 32) throw new RangeError('unit expression too deeply nested');
    const powers = new Map();
    let sign = 1;
    while (pos < tokens.length) {
      const token = tokens[pos++];
      let factor = new Map();
      if (token === '(') {
        factor = expression(depth + 1);
        if (tokens[pos++] !== ')') throw new RangeError('unclosed unit group');
      } else {
        const atom = /^([^\d·.*\/()^]+?)(\d+)?$/u.exec(token);
        if (token !== '1' && !atom) throw new RangeError('invalid unit symbol');
        if (atom) addUnit(factor, unitName(atom[1]), atom[2] === undefined ? 1 : Number(atom[2]));
      }
      let power = 1;
      if (tokens[pos]?.startsWith('^')) power = Number(tokens[pos++].slice(1));
      for (const [name, value] of factor) addUnit(powers, name, sign * power * value);
      const next = tokens[pos];
      if (next === undefined || next === ')') return powers;
      if (!['·', '.', '*', '/'].includes(next)) throw new RangeError('invalid unit operator');
      sign = next === '/' ? -1 : 1;
      pos++;
    }
    throw new RangeError('missing unit factor');
  }
  const result = expression(0);
  if (pos !== tokens.length) throw new RangeError('unexpected end of unit');
  return result;
}

function spellUnit(powers) {
  const top = [];
  const bottom = [];
  for (const [name, power] of powers) {
    const n = Math.abs(power);
    (power > 0 ? top : bottom).push(n === 1 ? name : `${name}^${n}`);
  }
  const numerator = top.join('·');
  if (!bottom.length) return numerator;
  const divisor = bottom.join('·');
  return `${numerator || '1'}/${bottom.length > 1 ? '(' + divisor + ')' : divisor}`;
}

export function sameUnits(a, b) {
  const left = unitPowers(a);
  const right = unitPowers(b);
  return left.size === right.size && [...left].every(([name, value]) => right.get(name) === value);
}

export function combineUnits(a, b, exponent = 1) {
  if (!Number.isFinite(exponent)) throw new RangeError('invalid unit exponent');
  const powers = unitPowers(a);
  for (const [name, n] of unitPowers(b)) addUnit(powers, name, exponent * n);
  return spellUnit(powers);
}

export function resultUnit(op, first = '', second = '', { horizontal = 's', override } = {}) {
  if (op === 'rescale' && override !== undefined) return spellUnit(unitPowers(override));
  if (op === 'sum' || op === 'difference') {
    if (!sameUnits(first, second)) throw new RangeError('vertical units differ');
  } else if (dimensionless(op)) {
    if (!sameUnits(first, '')) throw new RangeError('operator requires dimensionless input');
    return '';
  } else if (op === 'product' || op === 'correlate') return combineUnits(first, second);
  else if (op === 'ratio') return combineUnits(first, second, -1);
  else if (op === 'derivative') return combineUnits(first, horizontal, -1);
  else if (op === 'integral') return combineUnits(first, horizontal);
  else if (op === 'square') return combineUnits('', first, 2);
  else if (op === 'sqrt') return combineUnits('', first, 0.5);
  else if (op === 'reciprocal') return combineUnits('', first, -1);
  else if (op === 'histogram') return 'count';
  return spellUnit(unitPowers(first));
}

/** Local view into one uniform segment. Keep the original grid origin across chunks. */
function axis({ samples, dt, t0, first = 0, hUnit = 's' }) {
  checkStep(dt);
  if (!Number.isFinite(t0) || !unsignedInteger(first) || !unsignedInteger(samples?.length) ||
      !unsignedInteger(first + samples.length)) throw new RangeError('invalid sample axis');
  const time = (i) => t0 + (first + i) * dt;
  const n = samples.length;
  if (n && (!Number.isFinite(time(0)) || !Number.isFinite(time(n - 1)) ||
      (n > 1 && (time(1) <= time(0) || time(n - 1) <= time(n - 2))))) {
    throw new RangeError('sample positions must be finite and distinguishable');
  }
  return { samples, dt, hUnit, first, time, n };
}

// Integer search over the actual double-valued sample coordinates. The same test handles
// a sample exactly on the intersection boundary and avoids off-by-one from division rounding.
function boundary(ax, t, afterEqual = false) {
  let lo = 0;
  let hi = ax.n;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const at = ax.time(mid);
    if (at < t || (afterEqual && at === t)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function linear(a, b, f) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  if (a === b) return a;
  const peak = Math.max(Math.abs(a), Math.abs(b));
  if (peak < 2 ** -970 || peak > 2 ** 1021) {
    return ((1 - f) * (a / peak) + f * (b / peak)) * peak;
  }
  return (1 - f) * a + f * b;
}

function linearAt(ax, j, t) {
  const at = ax.time(j);
  const a = ax.samples[j];
  if (at === t) return finiteOrGap(a);
  return linear(a, ax.samples[j + 1], (t - at) / (ax.time(j + 1) - at));
}

/** Align one segment pair. Supply Source2 through the last required interpolation neighbour. */
export function alignChunks(first, second, { tStart = -Infinity, tEnd = Infinity } = {}) {
  const a = axis(first);
  const b = axis(second);
  if (!sameHorizontalUnit(a.hUnit, b.hUnit)) throw new RangeError('horizontal units differ');
  if (!(tStart <= tEnd)) throw new RangeError('invalid alignment window');
  const from = a.n && b.n ? boundary(a, Math.max(b.time(0), tStart)) : 0;
  const end = a.n && b.n ? boundary(a, Math.min(b.time(b.n - 1), tEnd), true) : 0;
  const count = Math.max(0, end - from);
  const left = new Float64Array(count);
  const right = new Float64Array(count);
  let source2Resampled = false;
  let j = count ? boundary(b, a.time(from), true) - 1 : 0;
  for (let i = 0; i < count; i++) {
    const t = a.time(from + i);
    while (j + 1 < b.n && b.time(j + 1) <= t) j++;
    if (b.time(j) !== t) source2Resampled = true;
    left[i] = finiteOrGap(a.samples[from + i]);
    right[i] = linearAt(b, j, t);
  }
  return { first: count ? a.first + from : null, count, t0: count ? a.time(from) : null,
    dt: a.dt, hUnit: a.hUnit, left, right, source2Resampled };
}

/** Output belongs to the left sample of each pair. Hold the last input for the next chunk. */
export function derivativeChunk(samples, dt, state = null) {
  checkStep(dt);
  const out = new Float64Array(Math.max(0, samples.length - (state ? 0 : 1)));
  let previous = state?.previous;
  for (let i = 0, at = 0; i < samples.length; i++) {
    const value = finiteOrGap(samples[i]);
    if (i > 0 || state) out[at++] = finiteOrGap((value - previous) / dt);
    previous = value;
  }
  return { values: out, state: samples.length ? { previous } : state };
}

/** Integrate from the first supplied sample. A gap resets the next contiguous run to zero. */
export function integralChunk(samples, dt, settings = {}, state = null) {
  checkStep(dt);
  const { multiplier, adder } = affineOf(settings);
  const scale = settings.printedFormula ? dt : dt / 2;
  const out = new Float64Array(samples.length);
  let previous = state?.previous ?? NaN;
  let total = state?.total ?? 0;
  for (let i = 0; i < samples.length; i++) {
    const value = finiteOrGap(multiplier * samples[i] + adder);
    if (Number.isFinite(value) && Number.isFinite(previous)) {
      total += scale * previous + scale * value;
    } else {
      total = Number.isFinite(value) ? 0 : NaN;
    }
    out[i] = finiteOrGap(total);
    previous = Number.isFinite(total) ? value : NaN;
  }
  return { values: out, state: samples.length ? { previous, total } : state };
}

/** Causal difference equation, normalized by a[0]. Delay state uses transposed direct form II.
 * For multiple IIR sections, feed each chunk and its own state through the sections in order.
 */
export function filterChunk(samples, { b, a = [1] }, state = null) {
  if (!b?.length || !a.length || a[0] === 0 || !Array.from(b).every(Number.isFinite) ||
      !Array.from(a).every(Number.isFinite)) throw new RangeError('invalid filter coefficients');
  const order = Math.max(a.length, b.length) - 1;
  if (state && state.length !== order) throw new RangeError('filter state length differs');
  const input = Float64Array.from(b, (v) => v / a[0]);
  const feedback = Float64Array.from(a, (v) => v / a[0]);
  if (!input.every(Number.isFinite) || !feedback.every(Number.isFinite)) {
    throw new RangeError('filter coefficient normalization overflow');
  }
  const delay = state ? Float64Array.from(state) : new Float64Array(order);
  // With zero history, equal polynomials cancel even when separate products would overflow.
  if (delay.every((v) => v === 0) && delay.every((_, i) =>
    (b[i + 1] ?? 0) === (a[i + 1] ?? 0)) && b[0] === a[0]) {
    return { values: Float64Array.from(samples, finiteOrGap), state: delay };
  }
  const out = new Float64Array(samples.length);
  for (let i = 0; i < out.length; i++) {
    const x = samples[i];
    const y = input[0] * x + (delay[0] ?? 0);
    out[i] = Number.isFinite(x) ? finiteOrGap(y) : NaN;
    if (!Number.isFinite(out[i])) {
      delay.fill(0);
      continue;
    }
    for (let k = 0; k < order; k++) {
      delay[k] = (delay[k + 1] ?? 0) + (input[k + 1] ?? 0) * x - (feedback[k + 1] ?? 0) * y;
    }
  }
  return { values: out, state: delay };
}

/** Fold one already-aligned sweep (or the same tile of each sweep) into an average. */
export function averageSweep(samples, { mode = 'summed', sweeps = 1 } = {}, state = null) {
  if (!['summed', 'continuous'].includes(mode) || !unsignedInteger(sweeps) || !sweeps) {
    throw new RangeError('invalid averaging settings');
  }
  if (state && state.values.length !== samples.length) throw new RangeError('source lengths differ');
  const count = state?.count ?? 0;
  if (mode === 'summed' && count >= sweeps) return state;
  if (!count) return { count: 1, values: Float64Array.from(samples, finiteOrGap) };
  const weight = Math.min(count, sweeps);
  const values = new Float64Array(samples.length);
  for (let i = 0; i < values.length; i++) {
    values[i] = linear(state.values[i], samples[i], 1 / (weight + 1));
  }
  return { count: count + 1, values };
}

/** Accumulate the floor and roof of up to sweeps aligned acquisitions. */
export function extremaSweep(samples, { sweeps = 1 } = {}, state = null) {
  if (!unsignedInteger(sweeps) || !sweeps) throw new RangeError('invalid sweep limit');
  if (state && state.low.length !== samples.length) throw new RangeError('source lengths differ');
  if (state?.count >= sweeps) return state;
  const low = Float64Array.from(samples, finiteOrGap);
  const high = low.slice();
  if (state) {
    for (let i = 0; i < low.length; i++) {
      low[i] = Math.min(state.low[i], low[i]);
      high[i] = Math.max(state.high[i], high[i]);
    }
  }
  return { count: (state?.count ?? 0) + 1, low, high };
}

/** Accumulate event counts in [min,max], with the right endpoint included in the last bin. */
export function histogramChunk(samples, { min, max, bins, maxEvents = Infinity }, state = null) {
  const span = max - min;
  if (!(span > 0) || !Number.isFinite(span) || !unsignedInteger(bins) || !bins ||
      !(maxEvents === Infinity || (unsignedInteger(maxEvents) && maxEvents > 0))) {
    throw new RangeError('invalid histogram settings');
  }
  const dt = span / bins;
  checkStep(dt);
  if (state && state.values.length !== bins) throw new RangeError('histogram bin count differs');
  const values = state ? state.values.slice() : new Float64Array(bins);
  let { events = 0, under = 0, over = 0 } = state ?? {};
  for (let i = 0; i < samples.length && events < maxEvents; i++) {
    const value = samples[i];
    if (!Number.isFinite(value)) continue;
    events++;
    if (value < min) under++;
    else if (value > max) over++;
    else values[Math.min(bins - 1, Math.floor((value - min) / dt))]++;
  }
  return { values, events, under, over, dt, t0: min + dt / 2 };
}

/** Streaming sample statistics. Rescale the sum of squares to avoid gratuitous overflow. */
export function measureChunk(samples, state = null) {
  let { min = Infinity, max = -Infinity, count = 0, mean = 0, scale = 0, squares = 0 } = state ?? {};
  for (const x of samples) {
    if (!Number.isFinite(x)) continue;
    min = Math.min(min, x);
    max = Math.max(max, x);
    count++;
    mean = mean * ((count - 1) / count) + x / count;
    const magnitude = Math.abs(x);
    if (magnitude > scale) {
      squares = 1 + squares * (scale / magnitude) ** 2;
      scale = magnitude;
    } else if (scale) {
      squares += (magnitude / scale) ** 2;
    }
  }
  const values = count
    ? { min, max, mean, rms: scale * Math.sqrt(squares / count) }
    : { min: NaN, max: NaN, mean: NaN, rms: NaN };
  return { values, state: { min, max, count, mean, scale, squares } };
}

export function trendChunk(measurements, first = 0) {
  if (!unsignedInteger(first) || !unsignedInteger(first + measurements.length + 1)) {
    throw new RangeError('invalid first measurement index');
  }
  return { t0: first + 1, dt: 1, hUnit: 'measurement', values: Float64Array.from(measurements, finiteOrGap) };
}

/** Interpolate measurements at explicit increasing event times onto a chosen seconds grid. */
export function trackChunk(events, { t0, dt, count }) {
  checkStep(dt);
  if (!Number.isFinite(t0) || !unsignedInteger(count)) throw new RangeError('invalid track grid');
  for (let i = 0; i < events.length; i++) {
    if (!Number.isFinite(events[i].time) || (i > 0 && events[i - 1].time >= events[i].time)) {
      throw new RangeError('event times must be finite and strictly increasing');
    }
  }
  const values = new Float64Array(count);
  let j = 0;
  for (let i = 0; i < count; i++) {
    const t = t0 + i * dt;
    while (j + 1 < events.length && events[j + 1].time <= t) j++;
    const a = events[j];
    const b = events[j + 1];
    if (a?.time === t) values[i] = finiteOrGap(a.value);
    else if (a && b && a.time < t) values[i] = linear(a.value, b.value, (t - a.time) / (b.time - a.time));
    else values[i] = NaN;
  }
  return { t0, dt, hUnit: 's', values };
}

export function deskew(trace, seconds) {
  const ax = axis(trace);
  const t0 = trace.t0 + seconds;
  if (!sameHorizontalUnit(ax.hUnit, 's') || !Number.isFinite(seconds) || !Number.isFinite(t0)) {
    throw new RangeError('deskew requires a finite time shift on a seconds axis');
  }
  return { ...trace, t0 };
}

/** A zoom is a view of the source grid and preserves the source samples. */
export function zoomSegment(trace, tStart, tEnd) {
  axis(trace);
  if (!Number.isFinite(tStart) || !Number.isFinite(tEnd) || tStart >= tEnd) {
    throw new RangeError('invalid zoom window');
  }
  return { ...trace, window: { tStart, tEnd } };
}

/** Zero-based segment selection from explicitly separate segment views. */
export function selectSegment(segments, index) {
  if (!unsignedInteger(index) || index >= segments.length) throw new RangeError('segment index out of range');
  return segments[index];
}

/** Keep samples whose original segment index is phase modulo factor. */
export function sparseChunk(trace, factor, phase = 0) {
  const ax = axis(trace);
  if (!unsignedInteger(factor) || !factor || !unsignedInteger(phase) || phase >= factor) {
    throw new RangeError('invalid sparsing factor or phase');
  }
  const delta = phase - ax.first % factor;
  const start = delta < 0 ? delta + factor : delta;
  const count = Math.max(0, Math.ceil((ax.n - start) / factor));
  const values = new Float64Array(count);
  for (let i = 0; i < count; i++) values[i] = finiteOrGap(ax.samples[start + i * factor]);
  const dt = ax.dt * factor;
  checkStep(dt);
  return { values, dt, hUnit: ax.hUnit, t0: count ? ax.time(start) : null };
}

function quadraticAt(samples, offset, length, j, f) {
  if (length < 3) return linear(samples[j - offset], samples[j + 1 - offset], f);
  const center = Math.max(1, j);
  const u = j - center + f;
  const a = samples[center - 1 - offset];
  const b = samples[center - offset];
  const c = samples[center + 1 - offset];
  const peak = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
  if (!Number.isFinite(peak)) return NaN;
  if (!peak) return b;
  const scale = peak < 2 ** -970 || peak > 2 ** 1021 ? peak : 1;
  const middle = b / scale;
  const lower = (u - 1) * u / 2;
  const upper = (u + 1) * u / 2;
  return finiteOrGap((middle + lower * (a / scale - middle) + upper * (c / scale - middle)) * scale);
}

export const SINC_KAISER_BETA = 8.4;
const SINC_RADIUS = 8;
const SINC_TAPS = 2 * SINC_RADIUS;
const sincWeightCache = new Map();

function sinc(x) {
  return x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}

function besselI0(x) {
  const squaredHalf = (x / 2) ** 2;
  let sum = 1;
  let term = 1;
  for (let k = 1; ; k++) {
    term *= squaredHalf / (k * k);
    sum += term;
    if (term < 1e-17 * sum) return sum;
  }
}

function sincWeights(factor) {
  const cached = sincWeightCache.get(factor);
  if (cached) return cached;
  const weights = new Float64Array((factor - 1) * SINC_TAPS);
  for (let m = 1; m < factor; m++) {
    sincRow(weights, (m - 1) * SINC_TAPS, m / factor);
  }
  sincWeightCache.set(factor, weights);
  return weights;
}

const SINC_NORMALIZATION = besselI0(SINC_KAISER_BETA);

function sincRow(weights, start, fraction) {
  for (let tap = 0; tap < SINC_TAPS; tap++) {
    const u = fraction - (tap - SINC_RADIUS + 1);
    const window = besselI0(SINC_KAISER_BETA * Math.sqrt(1 - (u / SINC_RADIUS) ** 2));
    weights[start + tap] = sinc(u) * window / SINC_NORMALIZATION;
  }
}

function sincAt(samples, offset, length, j, weights, row) {
  const left = j - SINC_RADIUS + 1;
  const right = Math.min(length - 1, j + SINC_RADIUS);
  let sum = 0;
  let weight = 0;
  let peak = 0;
  const first = Math.max(0, left);
  for (let k = first; k <= right; k++) {
    const w = weights[row + k - left];
    const sample = samples[k - offset];
    sum += w * sample;
    weight += w;
    peak = Math.max(peak, Math.abs(sample));
  }
  if (!Number.isFinite(peak)) return NaN;
  if (peak && (peak < 2 ** -970 || peak > 2 ** 1019)) {
    const reference = samples[j - offset] / peak;
    sum = 0;
    for (let k = first; k <= right; k++) {
      sum += weights[row + k - left] * (samples[k - offset] / peak - reference);
    }
    return finiteOrGap((reference + sum / weight) * peak);
  }
  return finiteOrGap(sum / weight);
}

export function interpolationHalo(method) {
  switch (method) {
    case 'linear': return { before: 0, after: 1 };
    case 'quadratic': return { before: 1, after: 2 };
    case 'sinc':
    case 'sinx': return { before: SINC_RADIUS - 1, after: SINC_RADIUS };
    default: throw new RangeError('invalid interpolation settings');
  }
}

function interpolationBounds(length, { method = 'linear', factor = method === 'sinx' ? 10 : 2,
  first = 0, end } = {}) {
  const halo = interpolationHalo(method);
  if (!unsignedInteger(factor) || !factor || (method === 'sinx' && factor !== 10)) {
    throw new RangeError('invalid interpolation settings');
  }
  if (!unsignedInteger(length)) throw new RangeError('invalid interpolation range');
  const total = length ? (length - 1) * factor + 1 : 0;
  const stop = end ?? total;
  if (!unsignedInteger(total) || !unsignedInteger(first) || !unsignedInteger(stop) ||
      stop < first || stop > total) {
    throw new RangeError('invalid interpolation range');
  }
  return { method, factor, first, end: stop, halo };
}

function inputRange(length, { factor, first, end, halo: { before, after } }) {
  if (first === end) return { first: 0, end: 0 };
  return {
    first: Math.max(0, Math.floor(first / factor) - before),
    end: Math.min(length, Math.floor((end - 1) / factor) + after + 1),
  };
}

/** Segment-relative source indices needed for a half-open range on the enlarged grid. */
export function interpolationInputRange(length, options) {
  return inputRange(length, interpolationBounds(length, options));
}

function interpolateValues(samples, offset, length, { method, factor, first, end }) {
  const values = new Float64Array(end - first);
  let weights;
  for (let i = first; i < end; i++) {
    const j = Math.floor(i / factor);
    const m = i % factor;
    let value;
    if (m === 0) value = samples[j - offset];
    else if (method === 'linear') value = linear(samples[j - offset], samples[j + 1 - offset], m / factor);
    else if (method === 'quadratic') value = quadraticAt(samples, offset, length, j, m / factor);
    else if (factor <= 100) {
      value = sincAt(samples, offset, length, j, weights ??= sincWeights(factor), (m - 1) * SINC_TAPS);
    } else {
      // The block API accepts larger factors. Keep one phase even for a very large grid.
      weights ??= new Float64Array(SINC_TAPS);
      sincRow(weights, 0, m / factor);
      value = sincAt(samples, offset, length, j, weights, 0);
    }
    values[i - first] = value;
  }
  return values;
}

/** Upsample a segment range using a window starting at segment-relative offset. */
export function interpolateBlock({ samples, offset, length }, options) {
  const bounds = interpolationBounds(length, options);
  const required = inputRange(length, bounds);
  const windowLength = samples?.length;
  if (!unsignedInteger(offset) || !unsignedInteger(windowLength) || offset + windowLength > length ||
      (bounds.first !== bounds.end && (offset > required.first || offset + windowLength < required.end))) {
    throw new RangeError('invalid interpolation input window');
  }
  return interpolateValues(samples, offset, length, bounds);
}

/** Upsample on the source grid. Bounds index the enlarged grid relative to this input buffer. */
export function interpolateChunk(trace, options = {}) {
  const ax = axis(trace);
  const bounds = interpolationBounds(ax.n, options);
  const { factor, first } = bounds;
  const dt = ax.dt / factor;
  checkStep(dt);
  const values = interpolateValues(ax.samples, 0, ax.n, bounds);
  return { values, dt, hUnit: ax.hUnit, t0: values.length ? ax.time(0) + first * dt : null };
}

/** Unnormalized dot products for complete overlaps. Bounds and lags are in sample indices. */
export function correlateChunk(first, second, { length = first.length, start = 0, end } = {}) {
  const stop = end ?? Math.max(start, second.length - length + 1);
  if (!unsignedInteger(length) || !length || length > first.length ||
      !unsignedInteger(start) || start > second.length || !unsignedInteger(stop) || stop < start ||
      (stop > start && stop - 1 + length > second.length)) throw new RangeError('invalid correlation range');
  const values = new Float64Array(stop - start);
  for (let lag = start; lag < stop; lag++) {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += first[i] * second[lag + i];
    values[lag - start] = finiteOrGap(sum);
  }
  return { firstLag: start, values };
}

function checkComplex(re, im) {
  if (re.length !== im.length) throw new RangeError('complex array lengths differ');
}

const negateOrGap = (v) => finiteOrGap(-v);

export function phaseShift(re, im, degrees) {
  checkComplex(re, im);
  if (!Number.isFinite(degrees)) throw new RangeError('invalid phase');
  const remainder = degrees % 360;
  switch (remainder) {
    case 0: return { real: Float64Array.from(re, finiteOrGap), imaginary: Float64Array.from(im, finiteOrGap) };
    case 90:
    case -270: return { real: Float64Array.from(im, negateOrGap), imaginary: Float64Array.from(re, finiteOrGap) };
    case 180:
    case -180: return { real: Float64Array.from(re, negateOrGap), imaginary: Float64Array.from(im, negateOrGap) };
    case 270:
    case -90: return { real: Float64Array.from(im, finiteOrGap), imaginary: Float64Array.from(re, negateOrGap) };
  }
  const angle = remainder * Math.PI / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const real = new Float64Array(re.length);
  const imaginary = new Float64Array(re.length);
  for (let i = 0; i < re.length; i++) {
    real[i] = finiteOrGap(re[i] * c - im[i] * s);
    imaginary[i] = finiteOrGap(re[i] * s + im[i] * c);
  }
  return { real, imaginary };
}

/** Positive seconds put the same samples later on a seconds axis. */
export function phaseDelaySeconds(degrees, hertz) {
  if (!Number.isFinite(degrees) || !Number.isFinite(hertz) || !(hertz > 0)) {
    throw new RangeError('invalid phase or frequency');
  }
  const denominator = 360 * hertz;
  const seconds = Number.isFinite(denominator) ? degrees / denominator : (degrees / hertz) / 360;
  if (!Number.isFinite(seconds)) throw new RangeError('invalid phase delay');
  return seconds;
}

export function complexMagnitude(re, im) {
  checkComplex(re, im);
  return Float64Array.from(re, (value, i) => finiteOrGap(Math.hypot(value, im[i])));
}
