// Function-trace recipes and sample-free metadata. Names in ctx.traces, ctx.defs and
// ctx.zooms are the actual scope names. Zooms are {source} aliases for the full record.
// defs is an array of recipes, a Map or a name-keyed object. traces and zooms are maps
// or name-keyed objects. ctx.takenNames can include names reserved by annotations.
// Source names are exact, as in scope.js and preset.js.

import { combineUnits, resultUnit, sameUnits } from './functions.js';
import { spectrumPlan } from './fft.js';
import { correlationGrid, MAX_CORRELATION_LENGTH } from './correlate.js';
import { ERES_MODELS, getEresFilter } from './eres.js';
import { sameUnit } from './zoom.js';
import { MAX_ALIAS_LENGTH, MAX_GRID, normalizeColor } from './preset.js';
import { lineModeOf, lineWidthOf } from './line-style.js';
import { detachTraceEdits } from './annotate.js';
import { EVENT_PARAMS, eventParamUnit } from './measure-params.js';
import { MAX_TREND, MAX_TRACK } from './fc-events.js';
import { isHistogramSource } from './histogram-params.js';
import { PANE_AXES } from './panes.js';

const VERSION = 1;
export const MAX_FC_DEFS = 1000;
const MAX_TEXT = 255;
const MAX_COEFFICIENTS = 1024;
const MAX_BINS = 1_000_000;
const MAX_SWEEPS = 1_000_000;
const MAX_INDEX = Number.MAX_SAFE_INTEGER;
const MAX_NUMBER = Number.MAX_VALUE;

export const isFftFc = (op) => op === 'fft' || op === 'fftAverage';
export const isSweepFc = (op) => op === 'average' || op === 'envelope' || op === 'floor' || op === 'roof';
export const isStreamFc = (op) => isSweepFc(op) || op === 'derivative' || op === 'integral' || op === 'fir' || op === 'iir';

export const isIndexedFc = (op) => ['interpolate', 'sinx', 'correlate', 'phaseShift', 'spack'].includes(op);

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v, key) => v != null && Object.hasOwn(v, key) ? v[key] : undefined;
const entries = (v) => v instanceof Map ? [...v] : record(v) ? Object.entries(v) : [];
const nameKey = (name) => name.toLowerCase();
const safeText = (v) => typeof v === 'string' && v.length <= MAX_TEXT && !/[\x00-\x1f\x7f]/.test(v);
const traceName = (v) => safeText(v) && v.length > 0 && !['__proto__', 'constructor'].includes(nameKey(v));
const index = (v) => Number.isSafeInteger(v) && v >= 0;
const issue = (key, vars = {}) => ({ key: `fc.${key}`, vars });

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
const pairing = {
  source1Segment: integer(null),
  source2Segment: integer(null),
  pairing: choice('verified', 'verified', 'byIndex'),
};
const eventParams = {
  param: choice('period', ...Object.keys(EVENT_PARAMS)), profile: choice('hdo', 'hdo', 'wavesurfer'),
  level: number(50), levelUnit: choice('percent', 'percent', 'absolute'),
  slope: choice('auto', 'auto', 'rising', 'falling'), hysteresis: number(0, 0, 100),
  tStart: number(null), tEnd: number(null),
};
const powerOutputs = ['powerSpectrum', 'powerDensity'];

// English label, Korean label and, where needed, an explicit file-name tag.
const operatorLabels = {
  sum: ['Sum', '합'], difference: ['Difference', '차'], product: ['Product', '곱'], ratio: ['Ratio', '비율'],
  absolute: ['Absolute', '절댓값'], invert: ['Invert', '부호 반전'], reciprocal: ['Reciprocal', '역수'],
  square: ['Square', '제곱'], sqrt: ['Square Root', '제곱근', 'Sqrt'], exp: ['Exp', '지수'],
  exp10: ['Exp10', '10의 거듭제곱'], ln: ['Ln', '자연로그'], log10: ['Log10', '상용로그'],
  rescale: ['Rescale', '스케일 조정'], derivative: ['Derivative', '미분'], integral: ['Integral', '적분'],
  average: ['Average', '평균'], floor: ['Floor', '하한'], roof: ['Roof', '상한'], envelope: ['Envelope', '포락선'],
  fft: ['FFT', 'FFT'], fftAverage: ['FFT Average', 'FFT 평균', 'FFTAverage'], fir: ['FIR', 'FIR'],
  iir: ['IIR', 'IIR'], eres: ['ERes', 'ERes'], zoom: ['Zoom', '확대'], deskew: ['Deskew', '시간 보정'],
  segment: ['Segment', '세그먼트'], sparse: ['Sparse', '샘플 간소화'], interpolate: ['Interpolate', '보간'],
  sinx: ['Sin(x)/x', 'Sin(x)/x', 'Sinx'], histogram: ['Histogram', '히스토그램'], trend: ['Trend', '추세'],
  track: ['Track', '트랙'], correlate: ['Correlate', '상관'], phaseShift: ['Phase Shift', '위상 이동', 'PhaseShift'],
  spack: ['SPACK', 'SPACK'],
};
const windowLabels = {
  rectangular: ['Rectangular', '직사각'], hann: ['Hann', 'Hann'], hamming: ['Hamming', 'Hamming'],
  flatTop: ['Flat Top', '플랫톱', 'FlatTop'], blackmanHarris: ['Blackman-Harris', 'Blackman-Harris'],
};
const outputLabels = {
  real: ['Real', '실수부'], imaginary: ['Imaginary', '허수부', 'Imag'], magnitude: ['Magnitude', '크기', 'Mag'],
  phase: ['Phase', '위상'], powerSpectrum: ['Power Spectrum', '전력 스펙트럼', 'Power'],
  powerDensity: ['Power Spectral Density', '전력 스펙트럼 밀도', 'PSD'],
};
const methodLabels = {
  linear: ['Linear', '선형'], quadratic: ['Quadratic', '2차'], sinc: ['Sin(x)/x', 'Sin(x)/x', 'Sinx'],
};
const normalizeLabels = {
  none: ['None', '없음'], mean: ['Mean', '평균'], coefficient: ['Coefficient', '상관계수', 'Coef'],
};
const summaryLabels = {
  integralPrinted: ['{operator} {source1} · 2×', '{operator} {source1} · 2배'],
  savedSweeps: ['{operator} {source1} · first {sweeps} segments', '{operator} {source1} · 처음 {sweeps}개 세그먼트'],
  continuous: ['{operator} {source1} · continuous', '{operator} {source1} · 연속'],
  segment: ['{operator} {index} of {source1}', '{source1} {operator} {index}'],
  event: ['{operator} {param}({source1})', '{operator} {param}({source1})'],
  unary: ['{operator} {source1}', '{operator} {source1}'],
  binary: ['{operator} {source1}, {source2}', '{operator} {source1}, {source2}'],
  infix: ['{source1} {symbol} {source2}', '{source1} {symbol} {source2}'],
  eres: ['{operator} +{bits} bit (approx.)', '{operator} +{bits} bit (근사)'],
  fft: ['{operator} {source1} · {window} · {output}', '{operator} {source1} · {window} · {output}'],
  interpolate: ['{operator} {source1} · {method} ×{factor}', '{operator} {source1} · {method} ×{factor}'],
  phaseShift: ['{operator} {source1}, {source2} · {degrees}°', '{operator} {source1}, {source2} · {degrees}°'],
  correlate: ['{operator} {source1}, {source2} · {normalize}', '{operator} {source1}, {source2} · {normalize}'],
};

const issueLabels = {
  definition: ['The function trace definition is not valid.', '함수 트레이스 정의가 올바르지 않습니다.'],
  name: ['Invalid function trace name “{name}” (Fc1, Fc2, …).', '함수 트레이스 이름이 올바르지 않습니다 “{name}” (Fc1, Fc2, …).'],
  operator: ['{name}: unknown operator “{op}”.', '{name}: 알 수 없는 연산 “{op}”'],
  arity: ['{name} needs {expected} sources.', '{name}: 소스가 {expected}개 필요합니다.'],
  'source-name': ['{name}: a source name is not valid.', '{name}: 소스 이름이 올바르지 않습니다.'],
  params: ['{name}: the settings are not valid.', '{name}: 설정이 올바르지 않습니다.'],
  parameter: ['{name}: “{param}” is not valid.', '{name}: “{param}” 값이 올바르지 않습니다.'],
  collision: ['The name {name} is already in use.', '이미 쓰고 있는 이름입니다 {name}'],
  cycle: ['{name} would depend on itself.', '{name}: 자기 자신에 의존하게 됩니다.'],
  source: ['{name}: source {source} is not available.', '{name}: 소스 {source} 사용 불가'],
  'source-read': ['{name}: source {source} could not be read.', '{name}: 소스 {source} 읽기 실패'],
  'source-grid': ['{name}: source {source} has no valid sample grid.', '{name}: 소스 {source}의 샘플 격자가 올바르지 않습니다.'],
  domain: ['{name}: this operator cannot use source {source}.', '{name}: 이 연산에 쓸 수 없는 소스 {source}'],
  units: ['{name}: the units of the sources do not fit this operator.', '{name}: 소스 단위가 이 연산에 맞지 않습니다.'],
  pairing: ['{name}: choose which segments to pair.', '{name}: 짝지을 세그먼트를 고르세요.'],
  empty: ['{name} has no samples to compute.', '{name}: 계산할 샘플이 없습니다.'],
  grid: ['{name}: the result has no valid sample grid.', '{name}: 결과의 샘플 격자가 올바르지 않습니다.'],
  'short-segment': ['{name}: Every segment needs more than {trim} samples for this ERes setting.',
    '{name}: 이 ERes 설정을 사용하려면 세그먼트마다 샘플이 {trim}개보다 많아야 합니다.'],
  'session-axis': ['{name}: saved windows use a different horizontal unit.', '{name}: 저장된 창의 가로축 단위가 다릅니다.'],
  'fft-capped': ['FFT used the first {used} samples per segment.', 'FFT에 세그먼트마다 처음 {used}개 샘플을 사용했습니다.'],
  'fft-gap': ['FFT found a non-finite sample in segment {segment}.', 'FFT 입력 세그먼트 {segment}에 유한하지 않은 샘플이 있습니다.'],
  'fft-segments': ['FFT Average needs selected segments of equal length.', 'FFT 평균에는 길이가 같은 세그먼트가 필요합니다.'],
  'session-display': ['{name}: a saved display setting was ignored ({field}).', '{name}: 저장된 표시 설정을 무시했습니다({field}).'],
  'session-operator': ['{name}: This operator is unavailable in the function editor.',
    '{name}: 함수 편집기에서 이 연산을 사용할 수 없습니다.'],
  'session-shape': ['The function traces in the session could not be read.', '세션의 함수 트레이스를 읽을 수 없습니다.'],
  'session-version': ['Unsupported function trace version {version}.', '지원하지 않는 함수 트레이스 버전 {version}'],
  'session-limit': ['Only the first {limit} function traces were read.', '함수 트레이스는 처음 {limit}개만 읽었습니다.'],
  memory: ['{name}: not enough memory ({need} needed, {available} free). Delete function traces you no longer need, then try again.',
    '{name}: 메모리 부족({need} 필요, {available} 남음). 필요 없는 함수 트레이스를 지운 뒤 다시 시도하세요.'],
  'memory-size': ['{name} is too large to keep in memory.', '{name}: 메모리에 둘 수 없을 만큼 큽니다.'],
  failed: ['{name} could not be computed.', '{name}: 계산하지 못했습니다.'],
  worker: ['{name}: The compute worker stopped. Turn the trace off and on to retry.',
    '{name}: 계산 작업이 중단되었습니다. 트레이스를 껐다 켜서 다시 시도하세요.'],
  'read-result': ['{name}: Could not read detail samples.', '{name}: 상세 샘플을 읽지 못했습니다.'],
  'waiting': ['Computing {name}.', '{name} 계산 중.'],
  ready: ['{name} is ready.', '{name} 계산 완료.'],
  'sinc-approx': ['Uses a 16-tap windowed sinc approximation.', '16탭 창 적용 sinc 근사를 사용합니다.'],
  'primary-real': ['Displays the real component.', '실수부를 표시합니다.'],
  'eres-source': ['Source: {source}.', '소스: {source}.'],
};

export const I18N = Object.fromEntries(['en', 'ko'].map((lang, i) => [lang, {
  ...Object.fromEntries(Object.entries({ op: operatorLabels, window: windowLabels, output: outputLabels,
    method: methodLabels, normalize: normalizeLabels, summary: summaryLabels }).flatMap(([group, labels]) => Object.entries(labels).map(([id, label]) =>
    [`fc.${group}.${id}`, label[i]]))),
  ...Object.fromEntries(Object.entries(issueLabels).map(([id, label]) => ['fc.' + id, label[i]])),
  'fc.session-notebook': ['Function traces were skipped because the session could not be matched to the open notebook.',
    '세션이 열린 노트북과 일치하는지 확인할 수 없어 함수 트레이스를 복원하지 않았습니다.'][i],
  'fc.resolve': ['Set when the trace is made: {param}.', '트레이스를 만들 때 정합니다: {param}.'][i],
  'fc.resolveManual': ['Enter {param}. It cannot be found from an Fc source yet.',
    '{param} 값을 입력하세요. Fc 소스에서는 아직 데이터에서 찾을 수 없습니다.'][i],
  'fc.source2-resampled': ['Source 2 was linearly interpolated.', '소스 2를 선형 보간했습니다.'][i],
}]));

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
    nameKey: `fc.op.${id}`,
    // srcUnits is an array of {hUnit, vUnit}. Throws on incompatible units.
    unit(srcUnits, settings = {}) {
      const hUnit = horizontal(srcUnits[0].hUnit);
      const first = srcUnits[0].vUnit;
      const second = srcUnits[1]?.vUnit;
      if (arity === 2 && !sameUnit(hUnit, srcUnits[1].hUnit)) throw new RangeError('horizontal units differ');
      if (id === 'fft' || id === 'fftAverage') {
        return { hUnit: 'Hz', vUnit: fftUnit(settings.output ?? params.output.default, first) };
      }
      const eventUnit = () => eventParamUnit(settings.param ?? 'period', first, hUnit);
      if (id === 'histogram') return { hUnit: settings.mode === 'measurement' ? eventUnit() : resultUnit('rescale', first), vUnit: 'count' };
      if (id === 'trend') return { hUnit: 'measurement', vUnit: eventUnit() };
      if (id === 'track') return { hUnit: 's', vUnit: eventUnit() };
      if (id === 'correlate' && settings.normalize === 'coefficient') return { hUnit, vUnit: '' };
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
    method: choice('linear', 'linear', 'quadratic', 'sinc'), factor: integer(2, 1, 100),
  }),
  operator('sinx', 1, 'pointwise', anyAxis),
  operator('histogram', 1, 'stream', anyAxis, {
    min: number(null), max: number(null), bins: integer(100, 1, MAX_BINS), maxEvents: integer(null, 1),
    mode: choice('samples', 'samples', 'measurement'), ...eventParams,
  }),
  operator('trend', 1, 'whole', anyAxis, { ...eventParams, values: integer(null, 1, MAX_TREND) }),
  operator('track', 1, 'whole', time, eventParams),
  operator('correlate', 2, 'stream', time, {
    ...pairing, templateStart: integer(0), length: integer(null, 1, MAX_CORRELATION_LENGTH),
    start: integer(0), lags: integer(null, 1), normalize: choice('none', 'none', 'mean', 'coefficient'),
  }),
  operator('phaseShift', 2, 'pointwise', anyAxis, { ...pairing, degrees: number(0, -1e6, 1e6) }, 'complex'),
  operator('spack', 1, 'pointwise', input(['time', 'frequency', 'other'], 'allowed', ['complex'])),
].map((op) => [op.id, op])));

const infix = { sum: '+', difference: '−', product: '×', ratio: '÷' };
const paramOf = (def, op, param) => own(def.params, param) ?? op.params[param].default;
const isEvent = (def) => def.op === 'trend' || def.op === 'track' ||
  (def.op === 'histogram' && def.params?.mode === 'measurement');
const isSpectrum = (op) => isFftFc(op.id);

function english(key, vars = {}) {
  return (I18N.en[key] ?? key).replace(/\{(\w+)\}/g, (match, name) => vars[name] ?? match);
}

/** Localized processing text for a valid recipe. The caller adds the Fc name where needed. */
export function fcSummary(def, t = english) {
  const op = FC_OPERATORS[def.op];
  const [source1, source2] = def.sources;
  if (Object.hasOwn(infix, op.id)) return t('fc.summary.infix', { source1, source2, symbol: infix[op.id] });
  const operator = t(op.nameKey);
  if (op.id === 'integral' && paramOf(def, op, 'printedFormula')) {
    return t('fc.summary.integralPrinted', { operator, source1 });
  }
  if (op.id === 'average' && paramOf(def, op, 'mode') === 'continuous') {
    return t('fc.summary.continuous', { operator, source1 });
  }
  if (op.id === 'average' || op.id === 'envelope') {
    return t('fc.summary.savedSweeps', { operator, source1, sweeps: paramOf(def, op, 'sweeps') });
  }
  if (op.id === 'segment') return t('fc.summary.segment', { operator, source1, index: paramOf(def, op, 'index') + 1 });
  if (op.id === 'eres') return t('fc.summary.eres', { operator, bits: paramOf(def, op, 'bits') });
  if (isSpectrum(op)) return t('fc.summary.fft', {
    operator, source1, window: t(`fc.window.${paramOf(def, op, 'window')}`),
    output: t(`fc.output.${paramOf(def, op, 'output')}`),
  });
  if (op.id === 'interpolate') return t('fc.summary.interpolate', {
    operator, source1, method: t(`fc.method.${paramOf(def, op, 'method')}`),
    factor: String(paramOf(def, op, 'factor')),
  });
  if (op.id === 'phaseShift') return t('fc.summary.phaseShift', {
    operator, source1, source2, degrees: String(paramOf(def, op, 'degrees')).replace(/^-/, '−'),
  });
  if (isEvent(def)) return t('fc.summary.event', {
    operator, source1, param: EVENT_PARAMS[paramOf(def, op, 'param')].label,
  });
  if (op.id === 'correlate') {
    const normalize = paramOf(def, op, 'normalize');
    if (normalize !== 'none') return t('fc.summary.correlate', {
      operator, source1, source2, normalize: t(`fc.normalize.${normalize}`),
    });
  }
  return op.arity === 2 ? t('fc.summary.binary', { operator, source1, source2 })
    : t('fc.summary.unary', { operator, source1 });
}

const fileTag = ([label, , tag]) => tag ?? label;

/** Filename-safe, locale-independent processing tag for a valid recipe. */
export function fcExportTitle(def) {
  const op = FC_OPERATORS[def.op];
  const tag = fileTag(operatorLabels[op.id]);
  if (isEvent(def)) return `${tag}-${EVENT_PARAMS[paramOf(def, op, 'param')].label.replace(/[^A-Za-z0-9]+/g, '')}`;
  if (op.id === 'eres') return `${tag}-${String(paramOf(def, op, 'bits')).replace('.', 'p')}bit`;
  if (isSpectrum(op)) return [tag, fileTag(windowLabels[paramOf(def, op, 'window')]),
    fileTag(outputLabels[paramOf(def, op, 'output')])].join('-');
  if (op.id === 'interpolate') {
    const method = fileTag(methodLabels[paramOf(def, op, 'method')]);
    return `${tag}-${method}-x${paramOf(def, op, 'factor')}`;
  }
  if (op.id === 'phaseShift') {
    const angle = String(paramOf(def, op, 'degrees')).replace(/^-/, 'm').replace('.', 'p');
    return `${tag}-${angle}deg`;
  }
  if (op.id === 'correlate') {
    const normalize = paramOf(def, op, 'normalize');
    if (normalize !== 'none') return `${tag}-${fileTag(normalizeLabels[normalize])}`;
  }
  return tag;
}

/** Create a separate recipe. The editor can assign it to the channel's Pane. */
export function eresFc(source, bits, taken) {
  return { name: nextFcName(taken), op: 'eres', sources: [source], params: { bits, model: ERES_MODELS[0] } };
}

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

/** Plan one delete/undo transaction. Pane axes use the scope pane-kind map. Measurement slots
 * are a list of {slot, sources} or a map keyed by slot. Apply trace removals in deleteOrder and
 * restore in restoreOrder before restoring the cleared references from the caller's state.
 */
export function deletePlan(defs, name, { zooms, measureSlots, paneAxes, annotations = [] } = {}) {
  const recipes = definitions(defs);
  const aliases = new Map(entries(zooms));
  const nodes = new Map(recipes);
  for (const [alias, spec] of aliases) nodes.set(alias, { name: alias, sources: [spec.source] });
  const derivedRoot = nodes.has(name);
  if (!derivedRoot) nodes.set(name, { name, sources: [] });
  const graph = graphOf(nodes, new Map());
  const removed = ancestors(graph.outgoing, [name]);
  const restoreOrder = ordered(graph).filter((trace) => removed.has(trace) && (trace !== name || derivedRoot));
  const slots = Array.isArray(measureSlots) ? measureSlots.map((entry) => [entry.slot, entry]) : entries(measureSlots);
  // Scope uses its live windows, frames and panes when detaching anchors.
  const annotationEdits = new Map();
  for (const trace of removed) {
    const spec = aliases.get(trace) ?? recipes.get(trace);
    for (const edit of detachTraceEdits(annotations, trace, spec ?? {})) {
      if (edit.remove !== undefined) annotationEdits.set(edit.remove, edit);
      else {
        const patch = { ...annotationEdits.get(edit.id)?.patch, ...edit.patch };
        annotationEdits.set(edit.id, { id: edit.id, patch });
      }
    }
  }
  return {
    fcNames: restoreOrder.filter((trace) => recipes.has(trace)),
    zoomNames: restoreOrder.filter((trace) => aliases.has(trace)),
    deleteOrder: restoreOrder.slice().reverse(), restoreOrder,
    measureSlots: slots.filter(([, slot]) => slot.sources?.some((source) => removed.has(source))).map(([slot]) => slot),
    paneAxes: entries(paneAxes).flatMap(([pane, spec]) =>
      (PANE_AXES[spec.kind] ?? []).filter((axis) => removed.has(spec[axis])).map((axis) => [Number(pane), axis])),
    annotationEdits: [...annotationEdits.values()],
  };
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
  const sequence = parts.length > 1;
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
      origin: traceName(part.origin) ? part.origin : name, index: index(part.index) ? part.index : i,
      triggerTime: finite(part.triggerTime), sequence: part.sequence ?? sequence,
    });
  }
  if (total !== raw.count || !validGrid(raw.dt, segments)) return null;
  // A missing TRC trigger table can supply zero placeholders. Require a complete,
  // strictly increasing series before using timestamps to match separate sequence sources.
  if (sequence && !segments.every((s, i) => Number.isFinite(s.triggerTime) &&
      (i === 0 || s.triggerTime > segments[i - 1].triggerTime))) {
    for (const segment of segments) segment.triggerTime = undefined;
  }
  const domain = raw.domain === 'other' || isHistogramSource({ header: raw }) ? 'other' : axisOf(hUnit);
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

export function commonGrid(first, dt, others, otherDt) {
  if (!first.count) return { count: 0, t0: null, from: 0 };
  let lo = first.t0;
  let hi = sampleAt(first, dt, first.count - 1);
  for (const segment of others) {
    if (!segment.count) return { count: 0, t0: null, from: 0 };
    lo = Math.max(lo, segment.t0);
    hi = Math.min(hi, sampleAt(segment, otherDt, segment.count - 1));
  }
  const from = boundary(first, dt, lo);
  const count = Math.max(0, boundary(first, dt, hi, true) - from);
  return { ...first, count, t0: count ? sampleAt(first, dt, from) : null, from };
}

export function prepareSweep(parts, dt, { mode, sweeps }) {
  const first = parts[0];
  const used = mode === 'continuous' ? parts.length : Math.min(sweeps, parts.length);
  function* others() {
    for (let i = 1; i < used; i++) yield parts[i];
  }
  const grid = commonGrid(first, dt, others(), dt);
  return { part: { count: grid.count, t0: grid.t0, first: (first.first ?? 0) + grid.from,
    grid: first, from: grid.from }, used };
}

function verifiedPair(a, b) {
  if (a.origin !== undefined && a.origin === b.origin && a.index === b.index) return true;
  return Number.isFinite(a.triggerTime) && a.triggerTime === b.triggerTime;
}

class MetadataError extends Error {
  constructor(key, param, vars = {}) {
    super(key);
    this.param = param;
    this.vars = vars;
  }
}

function requireParam(condition, param) {
  if (!condition) throw new MetadataError('parameter', param);
}

function exactGridArithmetic(left, dt, leftEnd, right, otherDt, rightEnd) {
  const magnitude = Math.max(Math.abs(left.t0), Math.abs(right.t0), dt, otherDt, leftEnd * dt, rightEnd * otherDt);
  const quantum = 2 ** Math.max(-1074, Math.floor(Math.log2(magnitude)) - 52);
  return [[left, dt, leftEnd], [right, otherDt, rightEnd]].every(([segment, step, end]) => {
    const origin = segment.t0 / quantum;
    const interval = step / quantum;
    const offset = end * interval;
    return [origin, interval, offset, origin + offset].every(Number.isSafeInteger);
  });
}

function alignPair(left, dt, right, otherDt) {
  const aligned = commonGrid(left, dt, [right], otherDt);
  return { ...aligned, resampled: isResampled(left, dt, right, otherDt, aligned) };
}

export function isResampled(left, dt, right, otherDt, aligned) {
  if (!aligned.count || (left.t0 === right.t0 && dt === otherDt)) return false;
  const exactIndex = (t) => {
    const at = boundary(right, otherDt, t);
    return at < right.count && sampleAt(right, otherDt, at) === t ? at : -1;
  };
  const first = exactIndex(aligned.t0);
  if (first < 0 || aligned.count === 1) return first < 0;
  const stride = Math.round(dt / otherDt);
  if (left.t0 === right.t0 && Number.isSafeInteger(stride) && stride >= 1 && dt === stride * otherDt) {
    // Test the product on the fine step's binary quantum. A rounded product can land off-grid.
    const quantum = 2 ** Math.max(-1074, Math.floor(Math.log2(otherDt)) - 53);
    if (BigInt(dt / quantum) === BigInt(otherDt / quantum) * BigInt(stride)) {
      return false;
    }
  }
  const { from } = aligned;
  const end = from + aligned.count - 1;
  const last = exactIndex(sampleAt(left, dt, end));
  if (last < 0) return true;
  // Coincident endpoints prove that the interior is coincident when positions are
  // exact multiples of a common binary quantum. For rounded grids check the actual coordinates.
  if (exactGridArithmetic(left, dt, end, right, otherDt, last)) {
    return (last - first) % (aligned.count - 1) !== 0;
  }
  for (let i = from + 1; i < end; i++) {
    if (exactIndex(sampleAt(left, dt, i)) < 0) return true;
  }
  return false;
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
  const sequence = left.length > 1 || left[0].sequence || right[0].sequence;
  if (sequence && p.pairing !== 'byIndex' && !left.every((segment, i) => verifiedPair(segment, right[i]))) {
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
  const { length, used, bytes } = plan;
  const df = (1 / length) / dt;
  const bins = Math.floor(length / 2) + 1;
  if (!Number.isFinite(1 / dt) || !Number.isFinite(bins * df) || !(df > 0)) throw new MetadataError('grid');
  return {
    ...singleGrid(df, bins, 0, 'frequency'),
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

function checkEventRange(p) {
  requireParam((p.tStart === null) === (p.tEnd === null) &&
    (p.tStart === null || (p.tEnd > p.tStart && Number.isFinite(p.tEnd - p.tStart))), 'tEnd');
}

function eventChecks(p, source) {
  if (EVENT_PARAMS[p.param].kind !== 'scalar' && source.domain !== 'time') throw new MetadataError('domain');
  requireParam(p.levelUnit !== 'percent' || (p.level >= 0 && p.level <= 100), 'level');
  checkEventRange(p);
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
      if (!segments.some((s) => s.count > 0)) throw new MetadataError('grid');
      if (segments.some((s) => s.count <= trimSamples)) throw new MetadataError('short-segment', null, { trim: trimSamples });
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
      const { part: { count, t0 }, used } = prepareSweep(segments, dt, p);
      return { dt, segments: [{ count, t0 }], sweep: { used, total: segments.length } };
    }
    case 'fft': {
      requireParam(!!segments[p.segment], 'segment');
      return fftGrid(dt, segments[p.segment].count, p);
    }
    case 'fftAverage': {
      const count = segments[0].count;
      const sweeps = p.sweeps ?? segments.length;
      requireParam(sweeps <= segments.length, 'sweeps');
      for (let i = 1; i < sweeps; i++) {
        if (segments[i].count !== count) throw new MetadataError('fft-segments');
      }
      return fftGrid(dt, count, p);
    }
    case 'deskew':
      return { dt, segments: segments.map((s) => ({ ...s, t0: s.t0 + p.seconds })) };
    case 'segment':
      requireParam(!!segments[p.index], 'index');
      return { dt, segments: [{ ...segments[p.index], sequence: false }] };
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
      if (p.mode === 'measurement') eventChecks(p, a);
      else checkEventRange(p);
      if (p.min === null || p.max === null) throw new MetadataError('resolve', 'max');
      const span = p.max - p.min;
      requireParam(Number.isFinite(span) && span > 0, 'max');
      const step = span / p.bins;
      return singleGrid(step, p.bins, p.min + step / 2, 'other');
    }
    case 'trend':
      eventChecks(p, a);
      if (p.values === null) throw new MetadataError('resolve', 'values');
      return singleGrid(1, p.values, 1, 'other');
    case 'track': {
      eventChecks(p, a);
      requireParam(EVENT_PARAMS[p.param].kind === 'event', 'param');
      const k = Math.max(1, Math.ceil(segments.reduce((n, s) => n + s.count, 0) / MAX_TRACK));
      return { dt: dt * k, segments: segments.map((s) => ({ ...s, count: Math.ceil(s.count / k) })), domain: 'time' };
    }
    case 'correlate': {
      const aligned = alignedSegments(a, b, p);
      const correlation = [];
      const segments = [];
      for (const [i, part] of aligned.entries()) {
        if (!part.count) continue;
        const grid = correlationGrid(part.count, p);
        if (grid.error) throw new MetadataError('parameter', grid.error,
          aligned.length > 1 ? { pair: i + 1 } : {});
        if (!grid.count) continue;
        correlation.push(grid);
        segments.push({ ...part, count: grid.count, t0: grid.firstLag * dt });
      }
      return { dt, segments, correlation };
    }
    default:
      return { dt, segments: b ? alignedSegments(a, b, p) : segments };
  }
}

export function fftLengthMode(params, legacy = false) {
  return own(params, 'lengthMode') ?? (legacy || own(params, 'length') != null ? 'exact' : 'scope');
}

function describe(def, found) {
  const { name } = def;
  const errors = [];
  const op = FC_OPERATORS[def.op];
  const settings = Object.fromEntries(Object.entries(op.params).map(([param, spec]) =>
    [param, own(def.params, param) ?? spec.default]));
  if (isFftFc(def.op)) settings.lengthMode = fftLengthMode(def.params);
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
    const segments = grid.segments.filter((s) => s.count > 0);
    return {
      errors,
      meta: { ...units, dt: grid.dt, segments,
        domain: grid.domain ?? a.domain, format: op.format === 'source' ? a.format : op.format,
        ...(b && { source2Resampled: grid.segments.some((s) => s.resampled) }),
        ...(grid.sweep && { sweep: grid.sweep }),
        ...(grid.fft && { fft: grid.fft }),
        ...(grid.correlation && { correlation: grid.correlation }) },
    };
  } catch (error) {
    if (!(error instanceof MetadataError)) throw error;
    const vars = error.param ? { name, param: error.param, ...error.vars } : { name, ...error.vars };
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

function evaluate(context, names, { requireStreamSamples = false } = {}) {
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
    const result = def ? describe(def, found) : { errors };
    results.set(name, requireStreamSamples && (isStreamFc(def?.op) || isIndexedFc(def?.op)) && result.meta?.segments.length === 0
      ? { errors: [issue('empty', { name })] } : result);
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

/** Check and describe a recipe in one metadata pass. */
export function inspectFcDefinition(def, ctx, { provenance = false } = {}) {
  const { meta, errors } = inspect(def, ctx);
  return { errors, meta: meta ? publicMeta(meta, provenance) : null };
}

function publicMeta(meta, provenance) {
  let count = 0;
  const segments = meta.segments.map((segment) => {
    const first = count;
    count += segment.count;
    const { t0, origin, index, triggerTime, sequence } = segment;
    return { first, count: segment.count, t0, ...(provenance && { origin, index, triggerTime, sequence }) };
  });
  return {
    hUnit: meta.hUnit, vUnit: meta.vUnit, dt: meta.dt, t0: segments[0]?.t0 ?? null,
    count, segments: segments.length > 1 ? segments : [],
    ...(provenance && { format: meta.format }),
    ...(provenance && segments.length === 1 && segments[0].origin !== undefined && { sequencePart: segments[0] }),
    ...(meta.domain === 'other' && { domain: 'other' }),
    ...(meta.source2Resampled !== undefined && { source2Resampled: meta.source2Resampled }),
    ...(provenance && meta.sweep && { sweep: meta.sweep }),
    ...(meta.fft && { fft: meta.fft }),
    ...(provenance && meta.correlation && { correlation: meta.correlation }),
  };
}

/** Preview lag grids from the same metadata used to validate a recipe. */
export function correlationPreview(def, traces) {
  const { meta, errors } = inspectFcDefinition({ name: 'Fc1', ...def }, { traces }, { provenance: true });
  return { pairs: meta?.correlation ?? [], issue: errors[0] ?? (!meta?.count ? issue('empty', { name: def.name ?? 'Fc1' }) : null) };
}

/** Null means the definition is invalid. An empty result has count 0 and t0 null. */
export function resultMeta(def, ctx) {
  return inspectFcDefinition(def, ctx).meta;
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
  if (op === 'eres') {
    params.bits ??= FC_OPERATORS.eres.params.bits.default;
    params.model ??= legacy ? ERES_MODELS[1] : ERES_MODELS[0];
  }
  if (isFftFc(op)) params.lengthMode = fftLengthMode(params, legacy);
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
  for (const def of recipeValues(defs).slice(0, MAX_FC_DEFS)) {
    const recipe = readDefinition(def, []);
    if (recipe && !seen.has(nameKey(recipe.name))) {
      seen.add(nameKey(recipe.name));
      clean.push(sessionEntry(recipe, def, []));
    }
  }
  return { version: VERSION, defs: clean };
}

/** Load a decoded JSON value. Missing sections in older sessions represent an empty list. */
export function parseFcs(json, ctx, options) {
  const warnings = [];
  const defs = [];
  if (ctx?.sameNotebook === false) return { defs, warnings: [issue('session-notebook')] };
  if (json == null) return { defs, warnings };
  if (!record(json)) return { defs, warnings: [issue('session-shape')] };
  const version = own(json, 'version');
  if (version !== VERSION) {
    return { defs, warnings: [issue('session-version', { version: Number.isFinite(version) ? version : '' })] };
  }
  const list = own(json, 'defs');
  if (!Array.isArray(list)) return { defs, warnings: [issue('session-shape')] };
  if (list.length > MAX_FC_DEFS) warnings.push(issue('session-limit', { limit: MAX_FC_DEFS }));

  const context = contextOf(ctx);
  const wanted = new Map();
  const seen = new Set();
  for (let i = 0; i < Math.min(list.length, MAX_FC_DEFS); i++) {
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
  for (const [name, { errors, meta }] of evaluate(context, wanted.keys(), options)) {
    if (!wanted.has(name)) continue;
    warnings.push(...errors);
    if (!errors.length) {
      defs.push(wanted.get(name));
      options?.onMeta?.(name, publicMeta(meta, true));
    }
  }
  return { defs, warnings };
}
