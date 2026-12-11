// Function-trace recipes and sample-free metadata. Names in ctx.traces, ctx.defs and
// ctx.zooms are the actual scope names. Zooms are {source} aliases for the full record.
// defs is an array of recipes, a Map or a name-keyed object. traces and zooms are maps
// or name-keyed objects. ctx.takenNames can include names reserved by annotations.
// Source names are exact, as in scope.js and preset.js.

import { combineUnits, resultUnit, sameUnits } from './functions.js';
import { spectrumPlan } from './fft.js';
import { ERES_MODELS, getEresFilter } from './eres.js';
import { sameUnit } from './zoom.js';
import { MAX_ALIAS_LENGTH, MAX_GRID, normalizeColor } from './preset.js';
import { lineModeOf, lineWidthOf } from './line-style.js';

const VERSION = 1;
const MAX_DEFS = 1000;
const MAX_TEXT = 255;
const MAX_COEFFICIENTS = 1024;
const MAX_BINS = 1_000_000;
const MAX_EVENT_TIMES = 16_384;
const MAX_SWEEPS = 1_000_000;
const MAX_INDEX = Number.MAX_SAFE_INTEGER;
const MAX_NUMBER = Number.MAX_VALUE;

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v, key) => v != null && Object.hasOwn(v, key) ? v[key] : undefined;
const entries = (v) => v instanceof Map ? [...v] : record(v) ? Object.entries(v) : [];
const nameKey = (name) => name.toLowerCase();
const safeText = (v) => typeof v === 'string' && v.length <= MAX_TEXT && !/[\x00-\x1f\x7f]/.test(v);
const traceName = (v) => safeText(v) && v.length > 0 && !['__proto__', 'constructor'].includes(nameKey(v));
const index = (v) => Number.isSafeInteger(v) && v >= 0;
const issue = (key, vars = {}) => ({ key: 'fc.' + key, vars });

export function isFcName(name) {
  return typeof name === 'string' && /^Fc[1-9]\d*$/.test(name);
}

export function nextFcName(taken = []) {
  const used = typeof taken?.[Symbol.iterator] === 'function'
    ? new Set(Array.from(taken, (name) => nameKey(String(name))))
    : allNames(contextOf(taken));
  let n = 1;
  while (used.has('fc' + n)) n++;
  return 'Fc' + n;
}

// Each schema entry is a parameter name and its descriptor. null denotes an automatic
// value where listed as the default. Absent fields use defaults without changing a recipe.
const numeric = (type, value, min, max) => Object.freeze({ type, default: value, min, max });
const number = (value, min = -MAX_NUMBER, max = MAX_NUMBER) => numeric('number', value, min, max);
const integer = (value, min = 0, max = MAX_INDEX) => numeric('integer', value, min, max);
const choice = (value, ...choices) => Object.freeze({ type: 'choice', default: value, choices: Object.freeze(choices) });
const boolean = (value) => Object.freeze({ type: 'boolean', default: value });
const list = (type, value, minLength, maxLength) =>
  Object.freeze({ type, default: Object.freeze(value), minLength, maxLength });
const coefficients = (value) => list('numbers', value, 1, MAX_COEFFICIENTS);

const affine = { multiplier: number(1, -1e15, 1e15), adder: number(0, -1e15, 1e15) };
const sweeps = { sweeps: integer(1, 1, MAX_SWEEPS) };
const measurement = { measurement: choice('mean', 'min', 'max', 'mean', 'rms') };
const pairing = {
  source1Segment: integer(null),
  source2Segment: integer(null),
  pairing: choice('verified', 'verified', 'byIndex'),
};
const powerOutputs = ['powerSpectrum', 'powerDensity'];
const fftCommon = {
  length: integer(null, 1, 2 ** 30),
  lengthMode: choice('scope', 'scope', 'exact', 'truncate', 'zeroFill'),
  window: choice('rectangular', 'rectangular', 'hann', 'hamming', 'flatTop', 'blackmanHarris'),
  suppressDC: boolean(false),
  impedance: number(50, Number.MIN_VALUE),
};

// The axes list applies to single records and sequences unless sequence is required.
// formats talks about sample buffers (real, complex, or an envelope's floor and roof),
// which share the same public grid metadata.
const input = (axes, sequence = 'allowed', formats = ['real']) =>
  Object.freeze({ axes: Object.freeze(axes), sequence, formats: Object.freeze(formats) });
const anyAxis = input(['time', 'frequency', 'other']);
const time = input(['time']);
const sequence = input(['time', 'frequency', 'other'], 'required');
const timeSequence = input(['time'], 'required');

function fftUnit(output, unit) {
  if (output === 'phase') return '°';
  if (!powerOutputs.includes(output)) return unit;
  const power = sameUnits(unit, 'V') ? 'W' : combineUnits(unit, unit);
  return output === 'powerDensity' ? combineUnits(power, 'Hz', -1) : power;
}

function horizontal(unit) {
  if (sameUnit(unit, 's')) return 's';
  if (sameUnit(unit, 'Hz')) return 'Hz';
  return unit.trim();
}

function operator(id, arity, kind, accepts, params = {}, format = 'real') {
  return Object.freeze({
    id, arity, kind, input: accepts, params: Object.freeze(params), format,
    nameKey: 'fc.op.' + id,
    // srcUnits is an array of {hUnit, vUnit}. Throws on incompatible units.
    unit(srcUnits, settings = {}) {
      const hUnit = horizontal(srcUnits[0].hUnit);
      const first = srcUnits[0].vUnit;
      const second = srcUnits[1]?.vUnit;
      if (arity === 2 && !sameUnit(hUnit, srcUnits[1].hUnit)) throw new RangeError('horizontal units differ');
      if (id === 'fft' || id === 'fftAverage') {
        return { hUnit: 'Hz', vUnit: fftUnit(settings.output ?? params.output.default, first) };
      }
      if (id === 'histogram') return { hUnit: resultUnit('rescale', first), vUnit: 'count' };
      if (id === 'trend') return { hUnit: 'measurement', vUnit: resultUnit(id, first) };
      if (id === 'track') return { hUnit: 's', vUnit: resultUnit(id, first) };
      const verticalOp = id === 'phaseShift' ? 'sum' : id;
      return { hUnit, vUnit: resultUnit(verticalOp, first, second,
        { horizontal: hUnit, override: settings.override ?? undefined }) };
    },
  });
}

// Keyed by recipe op. These are the saved-sample variants of the plan's feasible operators.
export const FC_OPERATORS = Object.freeze(Object.fromEntries([
  ...['sum', 'difference', 'product', 'ratio'].map((id) => operator(id, 2, 'pointwise', anyAxis, pairing)),
  ...['absolute', 'invert', 'reciprocal', 'square', 'sqrt', 'exp', 'exp10', 'ln', 'log10']
    .map((id) => operator(id, 1, 'pointwise', anyAxis)),
  operator('rescale', 1, 'pointwise', anyAxis, {
    ...affine, override: Object.freeze({ type: 'string', default: null, minLength: 0, maxLength: MAX_TEXT }),
  }),
  operator('derivative', 1, 'stream', time),
  operator('integral', 1, 'stream', time, { ...affine, printedFormula: boolean(false), start: number(null) }),
  operator('average', 1, 'stream', sequence, { ...sweeps, mode: choice('summed', 'summed', 'continuous') }),
  operator('floor', 1, 'stream', sequence, sweeps),
  operator('roof', 1, 'stream', sequence, sweeps),
  operator('envelope', 1, 'stream', sequence, sweeps, 'envelope'),
  operator('fft', 1, 'whole', time, {
    ...fftCommon, segment: integer(0), output: choice('magnitude', 'real', 'imaginary', 'magnitude', 'phase', ...powerOutputs),
  }),
  operator('fftAverage', 1, 'whole', timeSequence, {
    ...fftCommon, sweeps: integer(null, 1, MAX_SWEEPS), output: choice('powerSpectrum', ...powerOutputs),
  }),
  operator('fir', 1, 'stream', time, { b: coefficients([1]) }),
  operator('iir', 1, 'stream', time, {
    b: coefficients([1]), a: coefficients([1]), sections: list('sections', [], 0, 32),
  }),
  operator('eres', 1, 'stream', time, {
    bits: choice(0.5, 0.5, 1, 1.5, 2, 2.5, 3), model: choice(ERES_MODELS[0], ...ERES_MODELS),
  }),
  operator('zoom', 1, 'pointwise', input(['time', 'frequency', 'other'], 'allowed', ['real', 'complex', 'envelope']),
    { tStart: number(null), tEnd: number(null) }, 'source'),
  operator('deskew', 1, 'pointwise', time, { seconds: number(0) }),
  operator('segment', 1, 'pointwise', sequence, { index: integer(0) }),
  operator('sparse', 1, 'pointwise', anyAxis, { factor: integer(2, 1), phase: integer(0) }),
  operator('interpolate', 1, 'pointwise', anyAxis, {
    method: choice('linear', 'linear', 'quadratic', 'sinc'), factor: integer(2, 1),
  }),
  operator('sinx', 1, 'pointwise', anyAxis),
  operator('histogram', 1, 'stream', anyAxis, {
    min: number(0), max: number(1), bins: integer(100, 1, MAX_BINS), maxEvents: integer(null, 1),
    mode: choice('samples', 'samples', 'measurement'), ...measurement,
  }),
  operator('trend', 1, 'stream', sequence, measurement),
  operator('track', 1, 'whole', sequence, {
    ...measurement, eventTimes: list('numbers', [], 0, MAX_EVENT_TIMES),
    t0: number(0), dt: number(1, Number.MIN_VALUE), count: integer(1, 1),
  }),
  operator('correlate', 2, 'whole', time, { ...pairing, length: integer(null, 1), start: integer(0) }),
  operator('phaseShift', 2, 'pointwise', anyAxis, { ...pairing, degrees: number(0) }, 'complex'),
  operator('spack', 1, 'pointwise', input(['time', 'frequency', 'other'], 'allowed', ['complex'])),
].map((op) => [op.id, op])));

function copyList(value, minLength, maxLength, copy) {
  if (!Array.isArray(value) || value.length < minLength || value.length > maxLength) return undefined;
  const out = [];
  for (let i = 0; i < value.length; i++) {
    const item = copy(own(value, i));
    if (item === undefined) return undefined;
    out.push(item);
  }
  return out;
}

const finite = (value) => Number.isFinite(value) ? value || 0 : undefined;
function filterSection(value) {
  if (!record(value)) return undefined;
  const b = copyList(own(value, 'b'), 1, MAX_COEFFICIENTS, finite);
  const a = copyList(own(value, 'a'), 1, MAX_COEFFICIENTS, finite);
  return a && b ? { b, a } : undefined;
}

function copyParam(value, spec) {
  if (value === null && spec.default === null) return null;
  switch (spec.type) {
    case 'integer':
    case 'number':
      return Number.isFinite(value) && value >= spec.min && value <= spec.max &&
        (spec.type === 'number' || Number.isSafeInteger(value)) ? value || 0 : undefined;
    case 'choice': return spec.choices.includes(value) ? value : undefined;
    case 'boolean': return typeof value === 'boolean' ? value : undefined;
    case 'string': return safeText(value) ? value : undefined;
    case 'numbers': return copyList(value, spec.minLength, spec.maxLength, finite);
    case 'sections': return copyList(value, spec.minLength, spec.maxLength, filterSection);
  }
}

function readDefinition(raw, errors) {
  if (!record(raw)) {
    errors.push(issue('definition'));
    return null;
  }
  const name = own(raw, 'name');
  const shownName = traceName(name) ? name : '';
  if (!shownName || !isFcName(name)) errors.push(issue('name', { name: shownName }));
  const op = own(raw, 'op');
  const operator = safeText(op) ? own(FC_OPERATORS, op) : undefined;
  if (!operator) errors.push(issue('operator', { name: shownName, op: safeText(op) ? op : '' }));
  const sources = own(raw, 'sources');
  if (operator && (!Array.isArray(sources) || sources.length !== operator.arity)) {
    errors.push(issue('arity', { name: shownName, expected: operator.arity }));
  }
  const copiedSources = operator && copyList(sources, operator.arity, operator.arity, (source) =>
    traceName(source) ? source : undefined);
  if (operator && Array.isArray(sources) && sources.length === operator.arity && !copiedSources) {
    errors.push(issue('source-name', { name: shownName }));
  }
  const rawParams = own(raw, 'params');
  if (rawParams !== undefined && !record(rawParams)) errors.push(issue('params', { name: shownName }));
  const params = {};
  for (const [param, spec] of Object.entries(operator?.params ?? {})) {
    if (!record(rawParams) || !Object.hasOwn(rawParams, param)) continue;
    const value = copyParam(rawParams[param], spec);
    if (value === undefined) errors.push(issue('parameter', { name: shownName, param }));
    else params[param] = value;
  }
  return errors.length ? null : { name, op, sources: copiedSources, params };
}

const recipeValues = (defs) => Array.isArray(defs) ? defs : entries(defs).map(([, def]) => def);

function definitions(defs) {
  const byName = new Map();
  for (const def of recipeValues(defs)) {
    const name = own(def, 'name');
    if (traceName(name) && !byName.has(name)) byName.set(name, def);
  }
  return byName;
}

// Keep the alias path for invalidation and distinguish a missing target from a loop.
function sourcePath(source, zooms) {
  const path = new Set();
  while (traceName(source)) {
    if (path.has(source)) return { path, target: null, cycle: true };
    path.add(source);
    if (!zooms.has(source)) return { path, target: source };
    source = own(zooms.get(source), 'source');
  }
  return { path, target: null };
}

function graphOf(defs, zooms) {
  const dependencies = new Map();
  const outgoing = new Map();
  for (const [name, def] of defs) {
    const sources = own(def, 'sources');
    const parents = new Set();
    for (const source of Array.isArray(sources) ? sources : []) {
      const { target } = sourcePath(source, zooms);
      if (defs.has(target)) parents.add(target);
    }
    dependencies.set(name, parents);
    for (const parent of parents) {
      if (!outgoing.has(parent)) outgoing.set(parent, []);
      outgoing.get(parent).push(name);
    }
  }
  return { dependencies, outgoing };
}

// Break ties in favour of the earlier recipe in the input. Unorderable branches are omitted.
function ordered({ dependencies, outgoing }) {
  const names = [...dependencies.keys()];
  const position = new Map(names.map((name, i) => [name, i]));
  const counts = new Map(names.map((name) => [name, dependencies.get(name).size]));
  const ready = names.filter((name) => counts.get(name) === 0).reverse();
  const out = [];
  while (ready.length) {
    const name = ready.pop();
    out.push(name);
    for (const child of outgoing.get(name) ?? []) {
      const count = counts.get(child) - 1;
      counts.set(child, count);
      if (count !== 0) continue;
      let i = ready.length;
      while (i > 0 && position.get(ready[i - 1]) < position.get(child)) i--;
      ready.splice(i, 0, child);
    }
  }
  return out;
}

/** The original recipes in stable topological order. The optional zoom map adds alias edges. */
export function dependencyOrder(defs, zooms) {
  const recipes = definitions(defs);
  return ordered(graphOf(recipes, new Map(entries(zooms)))).map((name) => recipes.get(name));
}

function ancestors(dependencies, names) {
  const pending = [...names];
  const visited = new Set();
  while (pending.length) {
    const name = pending.pop();
    if (visited.has(name)) continue;
    visited.add(name);
    for (const parent of dependencies.get(name) ?? []) pending.push(parent);
  }
  return visited;
}

/** Test a proposed creation or edit, replacing the current recipe with the same name. */
export function wouldCycle(defs, name, sources, zooms) {
  const recipes = definitions(defs);
  const aliases = new Map(entries(zooms));
  recipes.set(name, { name, sources });
  const { dependencies } = graphOf(recipes, aliases);
  return ancestors(dependencies, dependencies.get(name)).has(name);
}

/** Names of transitive Fc dependents, in input order. A Zc depending on one of these or
 * on name is also invalidated by the caller. Passing that Zc as name finds its Fc users.
 */
export function dependents(defs, name, zooms) {
  const recipes = definitions(defs);
  const aliases = new Map(entries(zooms));
  const consumers = new Map();
  for (const [child, def] of recipes) {
    const sources = own(def, 'sources');
    for (const source of Array.isArray(sources) ? sources : []) {
      for (const parent of sourcePath(source, aliases).path) {
        if (!consumers.has(parent)) consumers.set(parent, new Set());
        consumers.get(parent).add(child);
      }
    }
  }
  const reached = ancestors(consumers, [name]);
  return [...recipes.keys()].filter((child) => child !== name && reached.has(child));
}

// A public grid has a total count and the first surviving segment's t0. A multi-segment
// grid lists packed offsets {first, count, t0}. Internally retain acquisition identity
// to verify pairing across chains. A source can supply verified triggerTime per segment.
const axisOf = (hUnit) => sameUnit(hUnit, 's') ? 'time' : sameUnit(hUnit, 'Hz') ? 'frequency' : 'other';
const sampleAt = (segment, dt, i) => segment.t0 + i * dt;

function validGrid(dt, segments) {
  if (!Number.isFinite(dt) || dt <= 0) return false;
  let total = 0;
  for (const segment of segments) {
    const { count, t0 } = segment;
    total += count;
    if (!index(count) || !index(total)) return false;
    if (!count) continue;
    if (!Number.isFinite(t0) || !Number.isFinite(sampleAt(segment, dt, count - 1))) return false;
    if (count > 1 && (sampleAt(segment, dt, 1) <= t0 ||
        sampleAt(segment, dt, count - 1) <= sampleAt(segment, dt, count - 2))) return false;
  }
  return true;
}

function sourceMeta(raw, name) {
  if (!record(raw) || typeof raw.hUnit !== 'string' || typeof raw.vUnit !== 'string' || !index(raw.count)) return null;
  const hUnit = horizontal(raw.hUnit);
  const sourceSegments = raw.segments;
  const parts = Array.isArray(sourceSegments) && sourceSegments.length ? sourceSegments : [{ t0: raw.t0 }];
  const segments = [];
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!record(part)) return null;
    const count = part.count ?? raw.count / parts.length;
    if (!index(count) || (part.first !== undefined && part.first !== total)) return null;
    total += count;
    segments.push({
      count, t0: part.t0 ?? (parts.length > 1 ? part.triggerOffset : raw.t0) ?? raw.t0,
      origin: name, index: i, triggerTime: finite(part.triggerTime),
    });
  }
  if (total !== raw.count || !validGrid(raw.dt, segments)) return null;
  const domain = raw.domain === 'other' ? 'other' : axisOf(hUnit);
  return { hUnit, vUnit: raw.vUnit, dt: raw.dt, segments, domain, format: raw.format ?? 'real' };
}

// Binary search on the double-valued Source1 coordinates, as in alignChunks. The
// upper search goes past an exact hit, so both endpoints of the intersection are included.
function boundary(segment, dt, time, afterEqual = false) {
  let lo = 0;
  let hi = segment.count;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const at = sampleAt(segment, dt, mid);
    if (at < time || (afterEqual && at === time)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function commonGrid(first, dt, others, otherDt) {
  if (!first.count) return first;
  let lo = first.t0;
  let hi = sampleAt(first, dt, first.count - 1);
  for (const segment of others) {
    if (!segment.count) return { ...first, count: 0 };
    lo = Math.max(lo, segment.t0);
    hi = Math.min(hi, sampleAt(segment, otherDt, segment.count - 1));
  }
  const from = boundary(first, dt, lo);
  const count = Math.max(0, boundary(first, dt, hi, true) - from);
  return { ...first, count, t0: count ? sampleAt(first, dt, from) : null };
}

function verifiedPair(a, b) {
  if (a.origin !== undefined && a.origin === b.origin && a.index === b.index) return true;
  return Number.isFinite(a.triggerTime) && a.triggerTime === b.triggerTime;
}

class MetadataError extends Error {
  constructor(key, param) {
    super(key);
    this.param = param;
  }
}

function requireParam(condition, param) {
  if (!condition) throw new MetadataError('parameter', param);
}

function alignPair(left, dt, right, otherDt) {
  const aligned = commonGrid(left, dt, [right], otherDt);
  if (!aligned.count) return { ...aligned, resampled: false };
  if (left.t0 === right.t0 && dt === otherDt) return { ...aligned, resampled: false };
  const exact = (t) => {
    const at = boundary(right, otherDt, t);
    return at < right.count && sampleAt(right, otherDt, at) === t;
  };
  // A single overlap can sit on the grid even when the intervals differ. When
  // Source1 takes an integer stride on Source2, only check the endpoints.
  const stride = dt / otherDt;
  const last = sampleAt(left, dt, boundary(left, dt, aligned.t0) + aligned.count - 1);
  const resampled = !exact(aligned.t0) || (aligned.count > 1 &&
    (!Number.isInteger(stride) || !exact(last)));
  return { ...aligned, resampled };
}

function alignedSegments(a, b, p) {
  const left = a.segments;
  const right = b.segments;
  if (p.source1Segment !== null || p.source2Segment !== null) {
    const i = p.source1Segment ?? (left.length <= 1 ? 0 : -1);
    const j = p.source2Segment ?? (right.length <= 1 ? 0 : -1);
    requireParam(!!left[i], 'source1Segment');
    requireParam(!!right[j], 'source2Segment');
    return [alignPair(left[i], a.dt, right[j], b.dt)];
  }
  if (!left.length || !right.length) return [];
  if (left.length !== right.length) throw new MetadataError('pairing');
  if (left.length > 1 && p.pairing !== 'byIndex' && !left.every((segment, i) => verifiedPair(segment, right[i]))) {
    throw new MetadataError('pairing');
  }
  return left.map((segment, i) => alignPair(segment, a.dt, right[i], b.dt));
}

function fftGrid(dt, count, p) {
  if (!count) throw new MetadataError('empty');
  let plan;
  try {
    plan = spectrumPlan(count, { length: p.length ?? undefined, lengthMode: p.lengthMode });
  } catch {
    throw new MetadataError('parameter', 'length');
  }
  if (!Number.isFinite(1 / dt)) throw new MetadataError('grid');
  const { length, used, bytes } = plan;
  return {
    ...singleGrid((1 / length) / dt, Math.floor(length / 2) + 1, 0, 'frequency'),
    fft: { length, used, bytes: bytes + 8 * used, capped: p.lengthMode === 'scope' && used < count },
  };
}

function validateIir(p, rawParams) {
  requireParam(!p.sections.length || (!Object.hasOwn(rawParams, 'a') && !Object.hasOwn(rawParams, 'b')), 'sections');
  for (const { b, a } of p.sections.length ? p.sections : [p]) {
    const param = p.sections.length ? 'sections' : 'a';
    requireParam(a[0] !== 0 && a.every((v) => Number.isFinite(v / a[0])), param);
    requireParam(b.every((v) => Number.isFinite(v / a[0])), p.sections.length ? 'sections' : 'b');
  }
}

const singleGrid = (dt, count, t0, domain) => ({ dt, segments: [{ count, t0 }], domain });

function operationGrid(def, p, a, b) {
  const { dt, segments } = a;
  switch (def.op) {
    case 'zoom':
      requireParam((p.tStart === null && p.tEnd === null) ||
        (p.tStart !== null && p.tEnd !== null && p.tEnd > p.tStart && Number.isFinite(p.tEnd - p.tStart)), 'tEnd');
      return { dt, segments };
    case 'derivative':
      return { dt, segments: segments.map((s) => ({ ...s, count: Math.max(0, s.count - 1) })) };
    case 'integral':
      if (p.start === null) return { dt, segments };
      return { dt, segments: segments.map((s) => {
        const i = boundary(s, dt, p.start);
        return { ...s, t0: sampleAt(s, dt, i), count: s.count - i };
      }) };
    case 'eres': {
      const { trimSamples, delaySamples } = getEresFilter(p.bits, p.model);
      if (segments.length === 0 || segments.some((s) => s.count <= trimSamples)) throw new MetadataError('short-segment');
      return { dt, segments: segments.map((s) => ({
        ...s, count: s.count - trimSamples, t0: sampleAt(s, dt, delaySamples),
      })) };
    }
    case 'iir':
      validateIir(p, def.params);
      return { dt, segments };
    case 'average':
    case 'floor':
    case 'roof':
    case 'envelope': {
      const n = p.mode === 'continuous' ? segments.length : p.sweeps;
      return { dt, segments: [commonGrid(segments[0], dt, segments.slice(1, n), dt)] };
    }
    case 'fft': {
      requireParam(!!segments[p.segment], 'segment');
      return fftGrid(dt, segments[p.segment].count, p);
    }
    case 'fftAverage': {
      const count = segments[0].count;
      if (segments.slice(1, p.sweeps ?? segments.length).some((s) => s.count !== count)) {
        throw new MetadataError('fft-segments');
      }
      return fftGrid(dt, count, p);
    }
    case 'deskew':
      return { dt, segments: segments.map((s) => ({ ...s, t0: s.t0 + p.seconds })) };
    case 'segment':
      requireParam(!!segments[p.index], 'index');
      return { dt, segments: [segments[p.index]] };
    case 'sparse':
      requireParam(p.phase < p.factor, 'phase');
      return { dt: dt * p.factor, segments: segments.map((s) => ({
        ...s, count: Math.max(0, Math.ceil((s.count - p.phase) / p.factor)), t0: sampleAt(s, dt, p.phase),
      })) };
    case 'interpolate':
    case 'sinx': {
      const factor = def.op === 'sinx' ? 10 : p.factor;
      return { dt: dt / factor, segments: segments.map((s) => ({
        ...s, count: s.count ? (s.count - 1) * factor + 1 : 0,
      })) };
    }
    case 'histogram': {
      const span = p.max - p.min;
      requireParam(Number.isFinite(span) && span > 0, 'max');
      const step = span / p.bins;
      return singleGrid(step, p.bins, p.min + step / 2, 'other');
    }
    case 'trend':
      return singleGrid(1, segments.length, 1, 'other');
    case 'track':
      requireParam(p.eventTimes.length === segments.length &&
        p.eventTimes.every((t, i) => i === 0 || p.eventTimes[i - 1] < t), 'eventTimes');
      return singleGrid(p.dt, p.count, p.t0, 'time');
    case 'correlate': {
      const aligned = alignedSegments(a, b, p);
      return { dt, segments: aligned.map((s) => {
        const length = p.length ?? s.count;
        requireParam(length <= s.count, 'length');
        requireParam(p.start <= s.count, 'start');
        const count = length ? Math.max(0, s.count - length + 1 - p.start) : 0;
        return { count, t0: p.start * dt, resampled: s.resampled };
      }) };
    }
    default:
      return { dt, segments: b ? alignedSegments(a, b, p) : segments };
  }
}

function describe(def, found) {
  const { name } = def;
  const errors = [];
  const op = FC_OPERATORS[def.op];
  const settings = Object.fromEntries(Object.entries(op.params).map(([param, spec]) =>
    [param, own(def.params, param) ?? spec.default]));
  if (Object.hasOwn(op.params, 'lengthMode') && settings.length !== null &&
      !Object.hasOwn(def.params, 'lengthMode')) settings.lengthMode = 'exact';
  const sources = def.sources.map((source) => {
    const result = found(source);
    const vars = { name, source };
    if (!result.meta) errors.push(issue(result.key, vars));
    else {
      const meta = result.meta;
      if (!op.input.axes.includes(meta.domain) || !op.input.formats.includes(meta.format) ||
          (op.input.sequence === 'required' && meta.segments.length < 2)) errors.push(issue('domain', vars));
    }
    return result.meta;
  });
  if (errors.length) return { errors };
  const [a, b] = sources;
  if (b && a.domain !== b.domain) return { errors: [issue('units', { name })] };
  let units;
  try {
    units = op.unit(sources, settings);
  } catch {
    return { errors: [issue('units', { name })] };
  }
  try {
    const grid = operationGrid(def, settings, a, b);
    if (!validGrid(grid.dt, grid.segments)) throw new MetadataError('grid');
    return {
      errors,
      meta: { ...units, dt: grid.dt, segments: grid.segments.filter((s) => s.count > 0),
        domain: grid.domain ?? a.domain, format: op.format === 'source' ? a.format : op.format,
        ...(b && { source2Resampled: grid.segments.some((s) => s.resampled) }),
        ...(grid.fft && { fft: grid.fft }) },
    };
  } catch (error) {
    if (!(error instanceof MetadataError)) throw error;
    const vars = error.param ? { name, param: error.param } : { name };
    return { errors: [issue(error.message, vars)] };
  }
}

function contextOf(ctx) {
  const defs = definitions(own(ctx, 'defs'));
  const zooms = new Map(entries(own(ctx, 'zooms')));
  const traces = new Map(entries(own(ctx, 'traces')));
  const taken = new Set();
  for (const name of traces.keys()) {
    if (traceName(name) && !defs.has(name)) taken.add(nameKey(name));
  }
  for (const name of zooms.keys()) {
    if (traceName(name)) taken.add(nameKey(name));
  }
  const existing = new Map([...defs.keys()].map((name) => [nameKey(name), name]));
  const reserved = new Set();
  const takenNames = own(ctx, 'takenNames');
  if (typeof takenNames?.[Symbol.iterator] === 'function') {
    for (const name of takenNames) if (traceName(name)) reserved.add(nameKey(name));
  }
  return { defs, zooms, traces, taken, existing, reserved };
}

function allNames({ taken, existing, reserved }) {
  return new Set([...taken, ...existing.keys(), ...reserved]);
}

function collides({ taken, existing, reserved }, name) {
  const folded = nameKey(name);
  return taken.has(folded) || (existing.get(folded) !== name && (existing.has(folded) || reserved.has(folded)));
}

function evaluate(context, names) {
  const { defs, zooms, traces } = context;
  const graph = graphOf(defs, zooms);
  const wanted = [...names];
  const required = ancestors(graph.dependencies, wanted);
  const results = new Map();
  const records = new Map();
  function found(source) {
    const { target, cycle } = sourcePath(source, zooms);
    if (target === null) return { key: cycle ? 'cycle' : 'source' };
    if (defs.has(target)) {
      const meta = results.get(target)?.meta;
      return meta ? { meta } : { key: 'source' };
    }
    if (!traces.has(target)) return { key: 'source' };
    if (!records.has(target)) records.set(target, sourceMeta(traces.get(target), target));
    const meta = records.get(target);
    return meta ? { meta } : { key: 'source-grid' };
  }

  for (const name of ordered(graph)) {
    if (!required.has(name)) continue;
    const errors = [];
    const def = readDefinition(defs.get(name), errors);
    results.set(name, def ? describe(def, found) : { errors });
  }
  for (const name of wanted) {
    if (results.has(name)) continue;
    const deps = graph.dependencies.get(name);
    const circular = ancestors(graph.dependencies, deps).has(name);
    const source = circular ? undefined : own(defs.get(name), 'sources').find((source) => {
      const { target } = sourcePath(source, zooms);
      return deps.has(target) && !results.get(target)?.meta;
    });
    const vars = circular ? { name } : { name, source };
    results.set(name, { errors: [issue(circular ? 'cycle' : 'source', vars)] });
  }
  return results;
}

function inspect(def, ctx) {
  const errors = [];
  const recipe = readDefinition(def, errors);
  if (!recipe) return { errors };
  const context = contextOf(ctx);
  const { name } = recipe;
  if (collides(context, name)) return { errors: [issue('collision', { name })] };
  context.defs.set(name, recipe);
  return evaluate(context, [name]).get(name);
}

export function validateFcDefinition(def, ctx) {
  const { errors } = inspect(def, ctx);
  return { ok: errors.length === 0, errors };
}

/** Null means the definition is invalid. An empty result has count 0 and t0 null. */
export function resultMeta(def, ctx) {
  const { meta } = inspect(def, ctx);
  if (!meta) return null;
  let count = 0;
  const segments = meta.segments.map((segment) => {
    const first = count;
    count += segment.count;
    return { first, count: segment.count, t0: segment.t0 };
  });
  return {
    hUnit: meta.hUnit, vUnit: meta.vUnit, dt: meta.dt, t0: segments[0]?.t0 ?? null,
    count, segments: segments.length > 1 ? segments : [],
    ...(meta.source2Resampled !== undefined && { source2Resampled: meta.source2Resampled }),
    ...(meta.fft && { fft: meta.fft }),
  };
}

const boolOf = (value) => typeof value === 'boolean' ? value : null;
const paneOf = (value) => Number.isInteger(value) && value >= -1 && value < MAX_GRID ** 2 ? value : null;

function windowOf(value) {
  const tStart = own(value, 'tStart');
  const tEnd = own(value, 'tEnd');
  return tEnd > tStart && Number.isFinite(tStart) && Number.isFinite(tEnd - tStart) ? { tStart, tEnd } : null;
}

function frameOf(value) {
  const center = own(value, 'center');
  const perDiv = own(value, 'perDiv');
  return Number.isFinite(center) && Number.isFinite(perDiv) && perDiv > 0 ? { center, perDiv } : null;
}

const displayFields = {
  window: windowOf, home: windowOf, frame: frameOf, pane: paneOf, chosen: paneOf, visible: boolOf,
  color: normalizeColor, alias: (v) => typeof v === 'string' && v.length <= MAX_ALIAS_LENGTH ? v : null,
  lineWidth: lineWidthOf, mode: lineModeOf, follow: boolOf,
};

function sessionEntry(recipe, raw, warnings, legacy = false) {
  const { name, op, params } = recipe;
  if (op === 'eres') params.model ??= legacy ? ERES_MODELS[1] : ERES_MODELS[0];
  if (op === 'fft' || op === 'fftAverage') {
    params.lengthMode ??= legacy || params.length != null ? 'exact' : 'scope';
  }
  for (const [field, normalize] of Object.entries(displayFields)) {
    if (!Object.hasOwn(raw, field)) continue;
    const value = normalize(raw[field]);
    if (value === null) warnings.push(issue('session-display', { name, field }));
    else recipe[field] = value;
  }
  return recipe;
}

/** Session entries carry their display fields alongside their recipes, like zoom entries. */
export function serializeFcs(defs) {
  const clean = [];
  const seen = new Set();
  for (const def of recipeValues(defs).slice(0, MAX_DEFS)) {
    const recipe = readDefinition(def, []);
    if (recipe && !seen.has(nameKey(recipe.name))) {
      seen.add(nameKey(recipe.name));
      clean.push(sessionEntry(recipe, def, []));
    }
  }
  return { version: VERSION, defs: clean };
}

/** Load a decoded JSON value. Missing sections in older sessions represent an empty list. */
export function parseFcs(json, ctx) {
  const warnings = [];
  const defs = [];
  if (json == null) return { defs, warnings };
  if (!record(json)) return { defs, warnings: [issue('session-shape')] };
  const version = own(json, 'version');
  if (version !== VERSION) {
    return { defs, warnings: [issue('session-version', { version: Number.isFinite(version) ? version : '' })] };
  }
  const list = own(json, 'defs');
  if (!Array.isArray(list)) return { defs, warnings: [issue('session-shape')] };
  if (list.length > MAX_DEFS) warnings.push(issue('session-limit', { limit: MAX_DEFS }));

  const context = contextOf(ctx);
  const wanted = new Map();
  const seen = new Set();
  for (let i = 0; i < Math.min(list.length, MAX_DEFS); i++) {
    const errors = [];
    const raw = own(list, i);
    const recipe = readDefinition(raw, errors);
    if (!recipe) {
      warnings.push(...errors);
      continue;
    }
    const { name } = recipe;
    const folded = nameKey(name);
    if (seen.has(folded) || collides(context, name)) {
      warnings.push(issue('collision', { name }));
      continue;
    }
    const def = sessionEntry(recipe, raw, warnings, true);
    seen.add(folded);
    wanted.set(name, def);
    context.defs.set(name, def);
  }
  for (const [name, { errors }] of evaluate(context, wanted.keys())) {
    if (!wanted.has(name)) continue;
    warnings.push(...errors);
    if (!errors.length) defs.push(wanted.get(name));
  }
  return { defs, warnings };
}
