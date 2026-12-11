// Definitions from parseLss(). Paths are already resolved through Set aliases.
// Mapping keys are lowercase. A manual citation identifies a documented Automation name,
// operator caption or IEEE mnemonic, even if the manual doesn't list the saved LSS enum.
import { FC_OPERATORS, eresFc, nextFcName, serializeFcs } from './fc-model.js';

export const I18N = {
  en: {
    'lss.confidence.guess': 'Unconfirmed',
    'lss.acquisitionEres.unknown': 'Acquisition ERes unknown',
    'lss.fc-operator': 'The saved math stage has no supported function trace operator.',
    'lss.fc-stages': 'The saved math trace is missing an operator or has an unsupported stage layout.',
    'lss.fc-sources': 'The saved math trace is missing a source.',
    'lss.fc-settings': 'The saved math trace has unsupported operator settings.',
  },
  ko: {
    'lss.confidence.guess': '추정',
    'lss.acquisitionEres.unknown': '획득 ERes 알 수 없음',
    'lss.fc-operator': '저장된 수학 단계에 대응하는 함수 트레이스 연산이 없습니다.',
    'lss.fc-stages': '저장된 수학 트레이스에 연산이 누락되었거나 지원하지 않는 단계 구성입니다.',
    'lss.fc-sources': '저장된 수학 트레이스에 소스가 누락되었습니다.',
    'lss.fc-settings': '저장된 수학 트레이스에 지원하지 않는 연산 설정이 있습니다.',
  },
};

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
  dur: manual('dur'),
  'duration of acquisition': manual('dur'),
  dtrig: manual('dtrig'),
  'delta trigger time': manual('dtrig'),

  // HDO4000 operator's manual pp. 51 and 52.
  maximum: manual('max'),
  minimum: manual('min'),
  none: empty,
  npoints: manual('numPoints'),
  'num points': manual('numPoints'),
  'std dev': manual('sdev'),
  'ac rms': manual('sdev'),

  // Level and edge engines: ids are the keys of createEdgeAccumulator(...).result().parameters
  // in measure-edges.js. Keys are MAUI PACU mnemonics and captions (MAUI pp. 7-60 to 7-63),
  // HDO4000 captions and their short names in brackets (HDO pp. 51-53) and WaveSurfer 4000HD
  // captions (WS pp. 64-66). The page list on each line is MAUI, then HDO, then WS.
  ampl: manual('amplitude'), amplitude: manual('amplitude'), // 7-60; 51; 64
  base: manual('base'), // 7-60; 51; 64
  top: manual('top'), // 7-61; 52; 66
  dly: manual('delay'), delay: manual('delay'), // 7-60; 51; 64
  duty: manual('duty'), 'duty cycle': manual('duty'), // 7-60; 51; 64
  fall: manual('fall'), 'fall time': manual('fall'), 'fall time 90% to 10%': manual('fall'), // 7-60; 51; 64
  fall82: manual('fall80To20'), 'fall time 80% to 20%': manual('fall80To20'), // 7-60
  'fall 80-20%': manual('fall80To20'), fall8020: manual('fall80To20'), // -; 51; 64
  freq: manual('frequency'), frequency: manual('frequency'), // 7-60; 51; 65
  ovsn: manual('overshootMinus'), 'overshoot negative': manual('overshootMinus'), // 7-60
  'overshoot-': manual('overshootMinus'), // -; 52; 65
  ovsp: manual('overshootPlus'), 'overshoot positive': manual('overshootPlus'), // 7-60
  'overshoot+': manual('overshootPlus'), // -; 52; 65
  per: manual('period'), period: manual('period'), // 7-61; 52; 65
  rise: manual('rise'), 'rise time': manual('rise'), 'rise time 10% to 90%': manual('rise'), // 7-61; 52; 66
  rise28: manual('rise20To80'), 'rise time 20% to 80%': manual('rise20To80'), // 7-61
  'rise 20-80%': manual('rise20To80'), rise2080: manual('rise20To80'), // -; 52; 65
  wid: manual('width'), width: manual('width'), 'width 50% positive slope': manual('width'), // 7-61; 53; 66
  widn: manual('widthN'), widthn: manual('widthN'), 'width 50% negative slope': manual('widthN'), // 7-61; 53; 66
  hper: manual('halfPeriod'), 'half period': manual('halfPeriod'), // 7-62
  cycl: manual('cycles'), 'cycles on screen': manual('cycles'), // 7-62
  tlev: manual('timeAtLevel'), 'time @ level': manual('timeAtLevel'), // 7-61
  'time@level': manual('timeAtLevel'), 'time@lv': manual('timeAtLevel'), // -; 52
  edlev: manual('edgeAtLevel'), 'edge @ level': manual('edgeAtLevel'), // 7-61
  'edge@level': manual('edgeAtLevel'), 'edge@lv': manual('edgeAtLevel'), // -; 51
  plev: manual('periodAtLevel'), 'period @ level': manual('periodAtLevel'), // 7-61
  'period@level': manual('periodAtLevel'), 'per@lv': manual('periodAtLevel'), // -; 52
  freqlev: manual('freqAtLevel'), 'frequency @ level': manual('freqAtLevel'), // 7-61
  'freq@level': manual('freqAtLevel'), 'freq@lv': manual('freqAtLevel'), // -; 51
  dulev: manual('dutyAtLevel'), 'duty cycle @ level': manual('dutyAtLevel'), // 7-61
  'duty@level': manual('dutyAtLevel'), 'duty@lv': manual('dutyAtLevel'), // -; 51
  widlv: manual('widthAtLevel'), 'width @ level': manual('widthAtLevel'), // 7-63

  // Two-source engines: ids are the keys of measureEdgePair()'s result in measure-edges.js.
  phase: manual('phase'), 'phase difference': manual('phase'), // 7-61; 52; 65
  skew: manual('skew'), 'time clock to clock edge': manual('skew'), // 7-61; 52; 66
  dtlev: manual('dtimeAtLevel'), 'delta time @ level': manual('dtimeAtLevel'), // 7-61
  'dtime@level': manual('dtimeAtLevel'), 'dt@lv': manual('dtimeAtLevel'), // -; 51
  setup: manual('setup'), 'data edge to clock edge': manual('setup'), // 7-63
  holdlev: manual('hold'), holdtime: manual('hold'), 'time clock edge to data edge @ level': manual('hold'), // 7-62

  // Histogram mnemonics and captions (MAUI pp. 7-60 and 7-62–7-63).
  avg: manual('hmean'), hmean: manual('hmean'), 'histogram mean': manual('hmean'),
  hmedi: manual('hmedian'), 'histogram median': manual('hmedian'),
  hrms: manual('hrms'), 'histogram rms': manual('hrms'),
  sigma: manual('sigma'), 'histogram standard deviation': manual('sigma'),
  high: manual('high'), 'histogram right bin': manual('high'), 'histogram maximum': manual('high'),
  low: manual('low'), 'histogram left bin': manual('low'), 'histogram minimum': manual('low'),
  range: manual('range'), 'histogram range': manual('range'),
  totp: manual('totp'), 'histogram total population': manual('totp'),
  maxp: manual('maxp'), 'histogram maximum population': manual('maxp'),
  mode: manual('mode'), 'histogram mode': manual('mode'),
  popatx: manual('popatx'),
  pctl: manual('pctl'), 'histogram percentile': manual('pctl'),
  pks: manual('pks'), 'number of peaks': manual('pks'),
  xapk: manual('xapk'), 'histogram nth highest peak': manual('xapk'),
  fwhm: manual('fwhm'), 'histogram fwhm': manual('fwhm'),
  fwxx: manual('fwxx'),
  hbase: manual('hbase'), 'histogram base level': manual('hbase'),
  htop: manual('htop'), 'histogram top level': manual('htop'),
  hampl: manual('hampl'), 'histogram amplitude': manual('hampl'),

  // Documented level, edge and two-source engines without a kernel in measure-edges.js.
  dplev: manual(null), 'delta period @ level': manual(null), // 7-61
  'dperiod@level': manual(null), 'dper@lv': manual(null), // -; 51
  ddly: manual(null), 'delta delay': manual(null), // 7-62
  dwidlev: manual(null), 'delta width @ level': manual(null), // 7-62
  flev: manual(null), 'fall @ level': manual(null), // 7-62
  rlev: manual(null), 'rise time @ level': manual(null), // 7-63

  numpoints: guess('numPoints'),
  peaktopeak: guess('peakToPeak'),
  stddev: guess('sdev'),
  thd: guess('thd'),

  // Joined Automation-style spellings that no manual lists. Kept as guesses until a saved
  // Setup.lss confirms them.
  overshootpositive: guess('overshootPlus'),
  overshootnegative: guess('overshootMinus'),
  risetime: guess('rise'),
  falltime: guess('fall'),
  dutycycle: guess('duty'),
  widthnegative: guess('widthN'),
  cycles: guess('cycles'),
  timeatlevel: guess('timeAtLevel'),
  edgeatlevel: guess('edgeAtLevel'),
  periodatlevel: guess('periodAtLevel'),
  frequencyatlevel: guess('freqAtLevel'),
  freqatlevel: guess('freqAtLevel'),
  dutyatlevel: guess('dutyAtLevel'),
  widthatlevel: guess('widthAtLevel'),
  deltatimeatlevel: guess('dtimeAtLevel'),
  hold: guess('hold'),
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

/** The parsed notebook model selects the edge rules. HDO is the fallback. */
export function profileForModel(lss) {
  return typeof lss?.model === 'string' && /(?:^\s*WS\d|\bwave[\s-]*surfer)/i.test(lss.model)
    ? 'wavesurfer' : 'hdo';
}

// WaveRunner Automation Command Reference, p. 1-16: EnhanceResType is the acquisition Noise Filter.
const CHANNEL_ERES = /^(?:(?:XStreamDSO|app)\.)?(?:Acquisition|RemoteSlaveDSO)\.(C[1-9]\d*)\.EnhanceResType$/i;
const ERES_BITS = /^(0\.5|1(?:\.5)?|2(?:\.5)?|3)\s*bits?$/i;

export function channelDefs(lss) {
  const settings = new Map();
  for (const [path, value] of valueEntries(lss)) {
    const channel = CHANNEL_ERES.exec(path)?.[1];
    if (!channel) continue;
    const text = typeof value === 'string' ? value.trim() : '';
    const bits = ERES_BITS.exec(text)?.[1];
    settings.set(channel.toUpperCase(), bits ? Number(bits) : /^none$/i.test(text) ? 'off' : 'unknown');
  }
  const names = new Set([...Object.keys(lss?.traces ?? {}).filter((name) => /^C[1-9]\d*$/.test(name)), ...settings.keys()]);
  return [...names].map((name) => ({ name, acquisitionEres: settings.get(name) ?? 'unknown' }));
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
      sources: sourcesOf(fields), param: id, confidence: 'guess', engineConfidence: confidence,
      ...(empty && { empty }), raw: rawOf(fields),
    });
  }
  return {
    mode: nameValue(propertyOf(common, 'measuremode')),
    show: booleanOf(common, 'showmeasure'),
    statsOn: booleanOf(common, 'statson'),
    histoOn: booleanOf(common, 'histoon'),
    gate: { start: numberOf(common, 'stdgatestart'), stop: numberOf(common, 'stdgatestop') },
    levels: { pct: numberOf(common, 'stdlevelpercent') ?? numberOf(common, 'stdpercentlevel'),
      pct2: numberOf(common, 'stdlevelpercent2') ?? numberOf(common, 'stdpercentlevel2') },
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

const foldedFields = (fields) => new Map(Object.entries(fields ?? {}).map(([key, value]) =>
  [key.toLowerCase().replace(/^(source|operator)0+(?=\d+$)/, '$1'), value]));
const enumKey = (value) => typeof value === 'string' ? value.toLowerCase().replace(/[\s_-]+/g, '') : value;

function recipeOperator(name) {
  const key = name?.trim().toLowerCase();
  const id = mapping(MATH_OPERATORS, name).id;
  if (id === 'extrema') return 'envelope';
  if (id === 'complexMagnitude') return 'spack';
  if (key === 'fir') return 'fir';
  if (key === 'sinx' || key === 'sinx/x') return 'sinx';
  return id;
}

function recipeParams(op, name, setup) {
  const params = {};
  for (const [param, spec] of Object.entries(FC_OPERATORS[op].params)) {
    const key = param.toLowerCase();
    let value = setup.has(key) ? setup.get(key) : param === 'output' ? setup.get('outputtype') : undefined;
    if (value === undefined) continue;
    if (param === 'window' && ['vonhann', 'hanning'].includes(enumKey(value))) value = 'hann';
    if (spec.type === 'choice') value = spec.choices.find((choice) => enumKey(choice) === enumKey(value)) ?? value;
    params[param] = value;
  }
  if (op === 'rescale' && !Object.hasOwn(params, 'override')) {
    const unit = nameValue(setup.get('unit'));
    if (enumKey(unit) === 'custom') {
      if (typeof setup.get('customunit') === 'string') params.override = setup.get('customunit');
    } else if (unit !== null) params.override = unit;
  }
  if (op === 'average' && enumKey(name) === 'continuousaverage') params.mode ??= 'continuous';
  return params;
}

/** Translate a parsed F trace into ordered Fc recipes, or report a reason with defs: null.
 * The second stage takes the first result as Source1. A binary stage consumes the next
 * top-level source for Source2, unless its own Source2 is given explicitly.
 */
export function fcRecipes(mathDef, taken = []) {
  const fail = (reasonKey) => ({ defs: null, reasonKey: 'lss.fc-' + reasonKey });
  const operators = mathDef?.operators;
  const stages = mathDef?.mathMode === 'TwoOperators' ? 2 : 1;
  if (!Array.isArray(operators) || operators.length !== stages || operators.some((name) => !nameValue(name))) {
    return fail('stages');
  }
  const raw = foldedFields(mathDef.raw);
  const opAt = (stage) => raw.size ? nameValue(raw.get(`operator${stage}`)) : operators[stage - 1];
  const names = Array.from({ length: stages }, (_, i) => opAt(i + 1));
  if (names.some((name) => name === null)) return fail('stages');
  const setups = names.map((_, i) => foldedFields(mathDef.setup?.[`Operator${i + 1}Setup`]));

  // Accept the same name collections and context as nextFcName, and also reserve the saved inputs.
  const sources = mathDef.sources ?? [];
  const context = typeof taken?.[Symbol.iterator] === 'function' ? { takenNames: taken } : taken;
  const extraSources = setups.map((settings) => settings.get('source2')).filter(nameValue);
  const namesTaken = { ...context, takenNames: [...(context?.takenNames ?? []), ...sources, ...extraSources] };
  const defs = [];
  let nextSource = 1;
  for (const [i, name] of names.entries()) {
    const op = recipeOperator(name);
    if (!Object.hasOwn(FC_OPERATORS, op)) return fail('operator');
    const settings = setups[i];
    const input = () => {
      const index = nextSource++;
      return raw.size ? raw.get(`source${index}`) : sources[index - 1];
    };
    const inputs = [i === 0 ? input() : defs[i - 1].name];
    if (FC_OPERATORS[op].arity === 2) inputs.push(settings.has('source2') ? settings.get('source2') : input());
    if (inputs.some((source) => !nameValue(source))) return fail('sources');
    const params = recipeParams(op, name, settings);
    if ((op === 'fir' && !Object.hasOwn(params, 'b')) ||
        (op === 'rescale' && enumKey(settings.get('unit')) === 'custom' && !Object.hasOwn(params, 'override'))) {
      return fail('settings');
    }
    const recipe = op === 'eres' ? eresFc(inputs[0], params.bits ?? FC_OPERATORS.eres.params.bits.default, namesTaken)
      : { name: nextFcName(namesTaken), op, sources: inputs, params: {} };
    Object.assign(recipe.params, params);
    if (i < stages - 1) recipe.visible = false;
    else if (typeof mathDef.view === 'boolean') recipe.visible = mathDef.view;
    defs.push(recipe);
    namesTaken.takenNames.push(recipe.name);
  }
  const clean = serializeFcs(defs).defs;
  return clean.length === defs.length ? { defs: clean, reasonKey: null } : fail('settings');
}
