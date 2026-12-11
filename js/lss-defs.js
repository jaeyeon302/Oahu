// Definitions from parseLss(). Paths are already resolved through Set aliases.
// Mapping keys are lowercase. A manual citation identifies a documented Automation name,
// operator caption or IEEE mnemonic, even if the manual doesn't list the saved LSS enum.
const manual = (id) => Object.freeze({ id, confidence: 'manual' });
const guess = (id) => Object.freeze({ id, confidence: 'guess' });
const unknown = guess(null);
const empty = Object.freeze({ id: null, confidence: 'manual', empty: true });

export const MEASURE_ENGINES = Object.freeze({
  // MAUI pp. 3-27, 3-41, 4-22, 7-60 and 7-61.
  area: manual('area'),
  max: manual('max'),
  'maximum value': manual('max'),
  mean: manual('mean'),
  'mean value': manual('mean'),
  min: manual('min'),
  'minimum value': manual('min'),
  null: empty,
  halfperiod: manual('halfPeriod'),
  pkpk: manual('peakToPeak'),
  'peak to peak': manual('peakToPeak'),
  rms: manual('rms'),
  'root mean square': manual('rms'),
  sdev: manual('sdev'),
  'standard deviation': manual('sdev'),

  // MAUI pp. 7-62 and 7-63.
  frst: manual('first'),
  first: manual('first'),
  last: manual('last'),
  pnts: manual('numPoints'),
  'number of points': manual('numPoints'),
  xmax: manual('xMax'),
  'pos of max. data value': manual('xMax'),
  xmin: manual('xMin'),
  'pos of min. data value': manual('xMin'),

  // HDO4000 operator's manual pp. 51 and 52.
  maximum: manual('max'),
  minimum: manual('min'),
  none: manual(null),
  npoints: manual('numPoints'),
  'num points': manual('numPoints'),
  'std dev': manual('sdev'),
  'ac rms': manual('sdev'),

  // Two-source engines without a kernel in measure.js. MAUI p. 7-61 and HDO p. 51.
  phase: manual(null),
  'phase difference': manual(null),
  skew: manual(null),
  dtlev: manual(null),
  'delta time @ level': manual(null),
  'dtime@level': manual(null),
  'dt@lv': manual(null),

  numpoints: guess('numPoints'),
  peaktopeak: guess('peakToPeak'),
  stddev: guess('sdev'),
  thd: guess('thd'),
});

export const MATH_OPERATORS = Object.freeze({
  // MAUI p. 7-94 and HDO4000 operator's manual pp. 59 and 65–66.
  abs: manual('absolute'),
  absolute: manual('absolute'),
  'absolute value': manual('absolute'),
  avg: manual('average'),
  average: manual('average'),
  'summed average': manual('average'),
  'continuous average': manual('average'),
  deri: manual('derivative'),
  derivative: manual('derivative'),
  difference: manual('difference'),
  fft: manual('fft'),
  'fast fourier transform': manual('fft'),

  // MAUI pp. 3-30, 7-95 and HDO4000 operator's manual pp. 60 and 63.
  eres: manual('eres'),
  'enhanced resolution': manual('eres'),
  floor: manual('floor'),
  intg: manual('integral'),
  integral: manual('integral'),
  invert: manual('invert'),
  product: manual('product'),
  ratio: manual('ratio'),
  reciprocal: manual('reciprocal'),
  resc: manual('rescale'),
  rescale: manual('rescale'),
  roof: manual('roof'),
  sqr: manual('square'),
  square: manual('square'),
  sqrt: manual('sqrt'),
  'square root': manual('sqrt'),
  sum: manual('sum'),
  trend: manual('trend'),
  zoomonly: manual('zoom'),
  zoom: manual('zoom'),
  corr: manual('correlate'),
  correlate: manual('correlate'),
  deskew: manual('deskew'),

  // MAUI p. 7-96 and WaveSurfer 4000HD operator's manual p. 72.
  exp: manual('exp'),
  exp10: manual('exp10'),
  extr: manual('extrema'),
  extrema: manual('extrema'),
  envelope: manual('extrema'),
  hist: manual('histogram'),
  histogram: manual('histogram'),
  intrp: manual('interpolate'),
  interpolate: manual('interpolate'),
  interpolation: manual('interpolate'),
  ln: manual('ln'),
  log10: manual('log10'),
  phshift: manual('phaseShift'),
  'phase shift': manual('phaseShift'),
  seg: manual('segment'),
  segment: manual('segment'),
  sinx: manual('interpolate'),
  'sinx/x': manual('interpolate'),
  spack: manual('complexMagnitude'),
  sparse: manual('sparse'),
  track: manual('track'),

  // MAUI p. 7-98. Both map to the Fc filter kernel.
  filter: manual('filter'),
  fir: manual('filter'),

  phaseshift: guess('phaseShift'),
  squareroot: guess('sqrt'),
});

const MEASURE_PATH = /^(?:(?:XStreamDSO|app)\.)?Measure\.(?:(?:P(\d+)|Measure\("P(\d+)"\))\.)?(.+)$/i;
const MATH_PATH = /^(?:(?:XStreamDSO|app)\.)?Math\.(?:F(\d+)|Functions\("F(\d+)"\))\.(.+)$/i;
const SOURCE = /^source(\d+)$/;
const OPERATOR = /^operator(\d+)$/;
const SETUP = /^operator(\d+)setup\.(.+)$/i;

const indexOf = (digits) => digits.replace(/^0+/, '');
const nameValue = (value) => typeof value === 'string' && value.trim() ? value : null;

function mapping(table, name) {
  const key = name?.trim().toLowerCase();
  return Object.hasOwn(table, key) ? table[key] : unknown;
}

function valueEntries(lss) {
  try {
    const values = lss && Object.hasOwn(lss, 'values') ? lss.values : null;
    return values && typeof values === 'object' ? Object.entries(values) : [];
  } catch {
    return [];
  }
}

function groupProperties(lss, pattern) {
  const common = new Map();
  const slots = new Map();
  for (const [path, value] of valueEntries(lss)) {
    const match = pattern.exec(path);
    if (!match) continue;
    const [, direct, collection, property] = match;
    const digits = direct ?? collection;
    let fields = common;
    if (digits !== undefined) {
      const index = indexOf(digits);
      if (!index) continue;
      if (!slots.has(index)) slots.set(index, new Map());
      fields = slots.get(index);
    }
    const folded = property.toLowerCase();
    fields.set(folded, [fields.get(folded)?.[0] ?? property, value]);
  }
  return { common, slots };
}

// Numeric order for sparse, potentially very long decimal indices. Group by length first,
// then radix-sort each group by digit. Work is linear in the total digits, without Number rounding.
function* inIndexOrder(entries) {
  const lengths = [];
  for (const entry of entries) {
    const length = entry[0].length;
    (lengths[length] ??= []).push(entry);
  }
  for (let bucket of lengths) {
    if (!bucket) continue;
    if (bucket.length > 1) {
      for (let i = bucket[0][0].length - 1; i >= 0; i--) {
        const digits = Array.from({ length: 10 }, () => []);
        for (const entry of bucket) digits[entry[0][i]].push(entry);
        bucket = digits.flat();
      }
    }
    yield* bucket;
  }
}

function* numberedFields(fields, pattern) {
  const numbered = new Map();
  for (const [key, [, value]] of fields) {
    const match = pattern.exec(key);
    if (!match) continue;
    const index = indexOf(match[1]);
    if (index) numbered.set(index, value);
  }
  yield* inIndexOrder(numbered);
}

function sourcesOf(fields) {
  const sources = [];
  for (const [, value] of numberedFields(fields, SOURCE)) {
    const name = nameValue(value);
    if (name !== null) sources.push(name);
  }
  return sources;
}

const propertyOf = (fields, key) => fields.get(key)?.[1];

function booleanOf(fields, key) {
  const value = propertyOf(fields, key);
  return typeof value === 'boolean' ? value : null;
}

function numberOf(fields, key) {
  const value = propertyOf(fields, key);
  return Number.isFinite(value) ? value : null;
}

function rawOf(fields) {
  const raw = Object.create(null);
  for (const [spelling, value] of fields.values()) raw[spelling] = value;
  return raw;
}

/** Read the table controls and explicitly defined P slots. Missing or mistyped controls are null. */
export function measureDefs(lss) {
  const { common, slots } = groupProperties(lss, MEASURE_PATH);
  const definitions = [];
  for (const [index, fields] of inIndexOrder(slots)) {
    const engine = nameValue(propertyOf(fields, 'paramengine'));
    const { id, confidence, empty } = mapping(MEASURE_ENGINES, engine);
    definitions.push({
      slot: `P${index}`, view: booleanOf(fields, 'view'), engine,
      sources: sourcesOf(fields), param: id, confidence, ...(empty && { empty }), raw: rawOf(fields),
    });
  }
  return {
    mode: nameValue(propertyOf(common, 'measuremode')),
    show: booleanOf(common, 'showmeasure'),
    statsOn: booleanOf(common, 'statson'),
    histoOn: booleanOf(common, 'histoon'),
    gate: { start: numberOf(common, 'stdgatestart'), stop: numberOf(common, 'stdgatestop') },
    levels: { pct: numberOf(common, 'stdlevelpercent'), pct2: numberOf(common, 'stdlevelpercent2') },
    slots: definitions,
  };
}

function setupOf(fields, active, mathMode) {
  const setup = Object.create(null);
  const byOperator = new Map();
  const operatorKey = (name) => mapping(MATH_OPERATORS, name).id ?? name.trim().toLowerCase();
  for (const [stage, name] of active) {
    if (name === null) continue;
    const key = operatorKey(name);
    if (!byOperator.has(key)) byOperator.set(key, []);
    byOperator.get(key).push(stage);
  }
  for (const [spelling, value] of fields.values()) {
    const match = SETUP.exec(spelling);
    if (match) {
      const stage = indexOf(match[1]);
      if (!stage || (mathMode !== null && !active.has(stage))) continue;
      (setup[`Operator${stage}Setup`] ??= Object.create(null))[match[2]] = value;
    } else {
      const dot = spelling.indexOf('.');
      if (dot < 0) continue;
      const stages = byOperator.get(operatorKey(spelling.slice(0, dot)));
      for (const stage of stages ?? []) {
        (setup[`Operator${stage}Setup`] ??= Object.create(null))[spelling.slice(dot + 1)] = value;
      }
    }
  }
  return setup;
}

/** Read the F traces. An Fc operator ID describes a single, mapped first stage. */
export function mathDefs(lss) {
  const { slots } = groupProperties(lss, MATH_PATH);
  const definitions = [];
  for (const [index, fields] of inIndexOrder(slots)) {
    const operators = [];
    const active = new Map();
    const mode = nameValue(propertyOf(fields, 'mathmode'))?.trim().toLowerCase();
    const mathMode = mode === 'oneoperator' ? 'OneOperator' : mode === 'twooperators' ? 'TwoOperators' : null;
    let op = null;
    let allDocumented = true;
    let stages = 0;
    for (const [stage, value] of numberedFields(fields, OPERATOR)) {
      if (mathMode !== null && stage !== '1' && !(mathMode === 'TwoOperators' && stage === '2')) continue;
      const name = nameValue(value);
      if (typeof value === 'string' && name === null) continue;
      stages++;
      const { id, confidence } = mapping(MATH_OPERATORS, name);
      if (stage === '1') op = id;
      if (confidence !== 'manual') allDocumented = false;
      if (name !== null) operators.push(name);
      active.set(stage, name);
    }
    definitions.push({
      name: `F${index}`, view: booleanOf(fields, 'view'), operators, sources: sourcesOf(fields),
      ...(mathMode !== null && { mathMode }), setup: setupOf(fields, active, mathMode),
      equation: nameValue(propertyOf(fields, 'equation')) ?? nameValue(propertyOf(fields, 'equationremote')),
      op: mathMode !== 'TwoOperators' && stages === 1 ? op : null,
      confidence: stages && allDocumented && (mathMode !== 'TwoOperators' || active.size === 2) ? 'manual' : 'guess',
      raw: rawOf(fields),
    });
  }
  return definitions;
}
