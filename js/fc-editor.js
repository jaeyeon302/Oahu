// Function editor. Field parsing and validation hints are independent of the DOM.
import { FC_OPERATORS, I18N as MODEL_I18N, dependents, fcSummary, isFftFc, isIndexedFc, isStreamFc, isSweepFc } from './fc-model.js';
import { FC_EDITOR_OPS, fcStatusText } from './fc-scope.js';
import { resultUnit, sameUnits } from './functions.js';
import { mountPopover, parseNumber, parseTime, showError } from './trace-editor.js';
import { sameUnit } from './zoom.js';
import { addChoiceDescriptions } from './editor-choices.js';
import { functionDescriptions, descriptionStrings } from './editor-descriptions.js';
import { ERES_MODELS, getEresFilter } from './eres.js';
import { EVENT_EDITOR_I18N, eventEditorFields, eventFieldsNeeded, isEventFc,
  readEventEditorFields } from './fc-event-ui.js';
import { defaultSavedSweepCount, readStreamParams, sectionMax, streamEditorInfo, streamLabels,
  streamParamFields } from './fc-stream-editor.js';

import { fftEditorNotices, fftFieldLabel, fftLabels, fftParamFields, fftPreview, readFftParams } from './fc-fft-editor.js';

export { FC_EDITOR_OPS, sameRecipe } from './fc-scope.js';
export { readCoefficients, streamEditorInfo } from './fc-stream-editor.js';

const labels = {
  ...streamLabels,
  ...fftLabels,
  'group.comparison': ['Comparison', '비교'],
  interpolateMethod: ['Method', '방식'],
  interpolateFactor: ['Factor', '배율'],
  templateStart: ['Template start', '템플릿 시작'],
  templateLength: ['Template length', '템플릿 길이'],
  searchStart: ['Search start', '검색 시작'],
  lags: ['Lags', '지연 점 수'],
  normalization: ['Normalization', '정규화'],
  correlationIndices: ['Start indices count from 0 after alignment.', '시작 인덱스는 정렬 후 0부터 셉니다.'],
  correlationPlan: ['{length} template samples · {lags} lags', '템플릿 샘플 {length}개 · 지연 점 {lags}개'],
  correlationPairs: ['Segment pairs with complete windows: {count}', '완전한 검색 구간이 있는 세그먼트 쌍 {count}개'],
  correlationPairError: ['Segment pair {pair} · {error}', '세그먼트 쌍 {pair} · {error}'],
  phaseReal: ['Source 1 (real)', '소스 1 (실수부)'],
  phaseImaginary: ['Source 2 (imaginary)', '소스 2 (허수부)'],
  phaseAngle: ['Angle (°)', '각도 (°)'],
  phaseRange: ['Enter an angle from −1,000,000° to 1,000,000°.', '−1,000,000°–1,000,000° 사이의 각도를 입력하세요.'],
  needComplex: ['Choose a complex function trace.', '복소수 함수 트레이스를 선택하세요.'],
  invalidChoice: ['Choose a value from the list.', '목록에서 값을 고르세요.'],
  deleteAxes: ['Axis assignments to clear: {count}', '해제할 축 할당 {count}개'],
  newTitle: ['New function trace {name}', '새 함수 트레이스 {name}'],
  editTitle: ['Function {name}', '{name} 함수'],
  operator: ['Operator', '연산'],
  'group.arithmetic': ['Arithmetic', '사칙 연산'],
  'group.functions': ['Functions', '함수'],
  'group.scale': ['Scale and time', '배율과 시간'],
  'group.samples': ['Segments and samples', '세그먼트와 샘플'],
  'group.filters': ['Filters', '필터'],
  source1: ['Source 1', '소스 1'],
  source2: ['Source 2', '소스 2'],
  settings: ['Settings', '설정'],
  'param.multiplier': ['Multiplier', '곱할 값'],
  'param.adder': ['Adder ({unit})', '더할 값 ({unit})'],
  'param.override': ['Change the unit', '단위 바꾸기'],
  'param.unit': ['Unit', '단위'],
  'param.seconds': ['Time shift', '시간 이동'],
  'param.index': ['Segment', '세그먼트'],
  'param.factor': ['Sparsing factor', '간소화 배수'],
  'param.phase': ['Sparsing phase', '시작 샘플'],
  'param.source1Segment': ['Source 1 segment', '소스 1 세그먼트'],
  'param.source2Segment': ['Source 2 segment', '소스 2 세그먼트'],
  'param.pairing': ['Pair segments by number', '세그먼트를 번호대로 짝짓기'],
  'param.bits': ['Added bits', '추가 비트'],
  'param.model': ['Filter model', '필터 모델'],
  'eres.apply': ['Apply ERes…', 'ERes 적용…'],
  'eres.current': ['Noise-matched approximation', '잡음 이득 근사 모델'],
  'eres.legacy': ['Legacy Gaussian approximation', '이전 가우시안 근사 모델'],
  'eres.gain': ['Estimated white-noise gain: +{gain} bit', '백색 잡음 기준 추정 개선량: +{gain} bit'],
  'eres.grid': ['{taps} taps, {trim} fewer samples per segment', '탭 {taps}개, 세그먼트마다 샘플 {trim}개 감소'],
  'eres.response': ['Cutoff: {cutoff} cycles/sample. Delay: {delay} samples.',
    '차단 주파수: 샘플당 {cutoff} 사이클. 지연: 샘플 {delay}개.'],
  'eres.help': ['Low-pass smoothing of saved samples. ERes already applied during acquisition cannot be removed.',
    '저장 샘플을 저역 통과 필터로 평활합니다. 획득 시 적용된 ERes는 제거할 수 없습니다.'],
  'eres.additional': ['Applies additional smoothing to filtered samples.', '이미 필터링된 샘플을 추가로 평활합니다.'],
  'eres.bitsChoice': ['Choose an added-bit setting from the list.', '목록에서 추가 비트 설정을 고르세요.'],
  allSegments: ['All', '전체'],
  segmentOf: ['of {count}', '/ {count}'],
  deskewHint: ['Positive values move the trace to the right (later).', '양수면 오른쪽(나중)으로 옮깁니다.'],
  unitHint: ['Leave the unit empty for a result without a unit.', '단위를 비워 두면 단위 없는 결과가 됩니다.'],
  create: ['Create', '만들기'],
  preparing: ['Preparing…', '준비 중…'],
  loading: ['Loading {names}…', '{names} 읽는 중…'],
  range: ['Enter a whole number from {min} to {max}.', '{min}–{max} 사이의 정수를 입력하세요.'],
  rescaleRange: ['Enter a value between −1e15 and 1e15.', '−1e15와 1e15 사이의 값을 입력하세요.'],
  needSequence: ['Segment needs a source with two or more segments ({source}).', '세그먼트 연산에는 세그먼트가 둘 이상인 소스가 필요합니다({source}).'],
  needTime: ['Deskew needs a source in seconds ({source}).', '시간 보정에는 시간(s) 축 소스가 필요합니다({source}).'],
  needUnitless: ['{operator} needs a source without a unit. Use Rescale, check “Change the unit” and leave the Unit field empty.',
    '{operator} 연산에는 단위 없는 소스가 필요합니다. 스케일 조정에서 “단위 바꾸기”를 켜고 단위 입력란을 비워 두세요.'],
  sameUnits: ['Both sources need the same unit ({unit1} and {unit2}).', '두 소스의 단위가 같아야 합니다({unit1}, {unit2}).'],
  axes: ['Both sources need the same horizontal unit ({unit1} and {unit2}).', '두 소스의 가로축 단위가 같아야 합니다({unit1}, {unit2}).'],
  badUnit: ['Enter a unit such as V, A, V/s or V·A. O‘ahu could not read “{unit}”.',
    'V, A, V/s, V·A와 같은 단위를 입력하세요. “{unit}”을 단위로 읽을 수 없습니다.'],
  pairingHint: ['Pick one segment from each sequence, or pair equal-length sequences by segment number.',
    '각 시퀀스에서 세그먼트를 하나씩 고르거나, 개수가 같은 시퀀스의 세그먼트를 번호대로 짝지으세요.'],
  empty: ['{name} would have no samples because the sources do not overlap.', '{name}: 두 소스의 범위가 겹치지 않아 샘플이 없습니다.'],
  breaksDependent: ['{dependent} uses {name} and would stop working. {reason}', '{dependent}에서 {name}을 사용하므로 이 변경을 적용할 수 없습니다. {reason}'],
  timePane: ['Choose a time Pane for the function trace.', '함수 트레이스를 표시할 시간 Pane을 선택하세요.'],
  cancelled: ['{name} was cancelled.', '{name} 계산을 취소했습니다.'],
  newFunction: ['New function…', '새 함수…'],
  editFunction: ['Edit function…', '함수 편집…'],
  delete: ['Delete function trace', '함수 트레이스 삭제'],
  deleteAlso: ['Also deletes {names}. Undo brings them back.', '{names}도 함께 지웁니다. 실행 취소로 되돌릴 수 있습니다.'],
  deleteAll: ['Delete all', '모두 삭제'],
};

export const I18N = Object.fromEntries(['en', 'ko'].map((lang, i) =>
  [lang, { ...EVENT_EDITOR_I18N[lang],
    ...descriptionStrings(functionDescriptions, 'fcEditor.description.', i),
    ...Object.fromEntries(Object.entries(labels).map(([key, label]) => ['fcEditor.' + key, label[i]])) }]));

export function operatorText(id, t, lang) {
  const key = FC_OPERATORS[id].nameKey;
  const label = t(key);
  const english = MODEL_I18N.en[key];
  return lang === 'ko' && label !== english ? `${label} (${english})` : label;
}

const choiceLimit = 1000;
const segmentFields = ['source1Segment', 'source2Segment'];
const wholeNumber = (raw) => /^\s*[+-]?\d+\s*$/.test(String(raw)) ? Number(raw) : NaN;
const inputIssue = (field, key, vars = {}) => ({ field, key, vars });

export const FIELD_TYPES = {
  number: 'text', integer: 'text', choice: 'select', boolean: 'check', string: 'text',
};

function resultVUnit(unit, override) {
  try { return resultUnit('rescale', unit, '', { override }); }
  catch { return override ?? unit; }
}

export function eresEditorFields(def, t, source = {}) {
  const { bits, model } = FC_OPERATORS.eres.params;
  const selected = Number(def.params?.bits ?? bits.default);
  const id = def.params?.model ?? model.default;
  const filter = getEresFilter(selected, id);
  const notes = [
    t('fcEditor.eres.gain', { gain: filter.noiseGainBits.toFixed(3) }),
    t('fcEditor.eres.grid', { taps: filter.taps.length, trim: filter.trimSamples }),
    t('fcEditor.eres.response', {
      cutoff: String(Number(filter.cutoff.toPrecision(5))), delay: filter.delaySamples,
    }),
    t('fcEditor.eres.help'),
  ];
  if (source.channel) {
    const setting = source.acquisitionEres;
    if (typeof setting === 'number') notes.push(t('eresDetail.configured', { bits: setting }));
    else if (setting === 'off') notes.push(t('eresDetail.configuredOff'));
    else notes.push(t('lss.acquisitionEres.unknown'), t('eresDetail.acquisition'));
  }
  if (source.filtered) notes.push(t('fcEditor.eres.additional'));
  return [
    { key: 'bits', type: 'select', options: bits.choices.map(String), value: String(selected) },
    { key: 'model', type: 'output', value: id, notes,
      text: `${t(id === ERES_MODELS[0] ? 'fcEditor.eres.current' : 'fcEditor.eres.legacy')} (${id})` },
  ];
}

const indexedLabels = {
  interpolate: { method: 'fcEditor.interpolateMethod', factor: 'fcEditor.interpolateFactor' },
  correlate: { templateStart: 'fcEditor.templateStart', length: 'fcEditor.templateLength',
    start: 'fcEditor.searchStart', lags: 'fcEditor.lags', normalize: 'fcEditor.normalization' },
  phaseShift: { degrees: 'fcEditor.phaseAngle' },
};
const fieldLabel = (op, key) => indexedLabels[op]?.[key] ?? `fcEditor.param.${key}`;

export function paramFields(op, def, info = {}) {
  const { segments1 = 1, segments2 = 1, sequence1 = segments1 > 1, sequence2 = segments2 > 1, unit = '' } = info;
  const params = def.params ?? {};
  if (isFftFc(op)) return fftParamFields(op, params, info);
  if (isStreamFc(op)) return streamParamFields(op, params, info);
  if (isEventFc(op)) return eventEditorFields(op, params, info.eventProfile);
  if (op === 'sinx') return [{ key: 'fixedFactor', type: 'output', text: '10', label: 'fcEditor.interpolateFactor' }];
  const fields = [];
  for (const [key, schema] of Object.entries(FC_OPERATORS[op].params)) {
    const value = params[key] ?? schema.default;
    const field = { key, type: FIELD_TYPES[schema.type], value: String(value ?? ''),
      label: fieldLabel(op, key) };
    if (key === 'method' || key === 'normalize') {
      Object.assign(field, { options: schema.choices, optionLabel: (choice) => `fc.${key}.${choice}` });
    }
    if (key === 'templateStart') field.hint = 'fcEditor.correlationIndices';
    if (key === 'degrees') field.inputMode = 'decimal';
    if (segmentFields.includes(key)) {
      const count = key === 'source1Segment' ? segments1 : segments2;
      if (!(key === 'source1Segment' ? sequence1 : sequence2)) continue;
      field.value = value === null ? '' : String(value + 1);
      if (count <= choiceLimit) {
        field.type = 'select';
        field.options = ['', ...Array.from({ length: count }, (_, i) => String(i + 1))];
      } else field.placeholder = 'fcEditor.allSegments';
    }
    if (key === 'pairing') {
      if (!sequence1 || !sequence2 || segmentFields.some((name) => params[name] != null)) continue;
      Object.assign(field, { type: 'check', value: value === 'byIndex' });
    }
    if (key === 'override') Object.assign(field, { type: 'unit', value, hint: 'fcEditor.unitHint' });
    if (key === 'index') Object.assign(field, { value: String(value + 1), hint: 'fcEditor.segmentOf', vars: { count: segments1 } });
    if (key === 'seconds') field.hint = 'fcEditor.deskewHint';
    if (key === 'adder') field.labelVars = { unit: resultVUnit(unit, params.override ?? undefined) || '1' };
    fields.push(field);
  }
  return fields;
}

export function readParams(op, values, { segments1 = 1, segments2 = 1,
  sequence1 = segments1 > 1, sequence2 = segments2 > 1, unit } = {}) {
  if (isFftFc(op)) return readFftParams(op, values, { segments1, unit });
  if (isStreamFc(op)) return readStreamParams(op, values);
  if (isEventFc(op)) return readEventEditorFields(op, values, FC_OPERATORS[op].params);
  const params = {};
  for (const [key, schema] of Object.entries(FC_OPERATORS[op].params)) {
    if (!Object.hasOwn(values, key)) continue;
    const raw = values[key];
    let value;
    if (key === 'override') {
      if (!raw.enabled) continue;
      value = raw.text.trim();
    } else if (key === 'pairing') {
      if (!sequence1 || !sequence2 || segmentFields.some((n) => params[n] != null)) continue;
      value = raw ? 'byIndex' : 'verified';
    } else if (schema.type === 'choice') {
      value = key === 'bits' ? Number(raw) : raw;
      if (!schema.choices.includes(value)) {
        return inputIssue(key, key === 'bits' ? 'fcEditor.eres.bitsChoice' : 'fcEditor.invalidChoice');
      }
    } else if (schema.type === 'integer') {
      const isChoice = segmentFields.includes(key);
      if (schema.default === null && !String(raw).trim()) continue;
      const numbered = isChoice || key === 'index';
      const min = numbered ? 1 : schema.min;
      const max = key === 'phase' ? (params.factor ?? FC_OPERATORS[op].params.factor.default) - 1
        : numbered ? (key === 'source2Segment' ? segments2 : segments1) : schema.max;
      value = wholeNumber(raw);
      if (!Number.isSafeInteger(value) || value < min || value > max) {
        return inputIssue(key, 'fcEditor.range', { min, max });
      }
      if (numbered) value--;
    } else {
      value = key === 'seconds' ? parseTime(raw)
        : parseNumber(key === 'degrees' ? String(raw).replace(/\s*°\s*$/, '').replace('−', '-') : raw);
      if (!Number.isFinite(value)) return inputIssue(key, 'trace.invalidNumber');
      if (value < schema.min || value > schema.max) return inputIssue(key, key === 'degrees' ? 'fcEditor.phaseRange' : 'fcEditor.rescaleRange');
    }
    if (value !== schema.default || op === 'eres') params[key] = value;
  }
  return { params };
}

export function editorSources(names, { isZoom, defs, zooms, edit }) {
  const excluded = edit ? new Set([edit, ...dependents(defs, edit, zooms)]) : new Set();
  return names.filter((n) => !isZoom(n) && !excluded.has(n));
}

export function defaultSources(names, { source, selected, visible, def }) {
  const firstVisible = names.find((n) => visible[n]);
  const first = def?.sources[0] ?? [source, selected].find((n) => names.includes(n)) ?? firstVisible ?? names[0];
  const second = names.find((n) => n !== first && visible[n]) ?? first;
  return [first, second];
}

export function issueText(issue, def, info, t) {
  const { key, vars } = issue;
  const { unit = '', secondUnit = '', hUnit, secondHUnit, segments1, segments2,
    sequence1 = segments1 > 1, sequence2 = segments2 > 1 } = info;
  const message = (key, vars, field = null) => ({ text: t(key, vars), field });
  const [source1, source2] = def.sources;
  if (key === 'fc.fft-segments') return message(key, vars, 'sweeps');
  if (key === 'fc.domain' && def.op === 'fftAverage') return message('fcEditor.fftSequence', {}, 'source1');
  if (key === 'fc.domain' && (isFftFc(def.op) || isStreamFc(def.op))) {
    return message(isSweepFc(def.op) ? 'fcEditor.stream.needSequence' : 'fcEditor.stream.needTime', {}, 'source1');
  }
  if (key === 'fc.empty' && isFftFc(def.op)) return message(key, vars, 'source1');
  if (key === 'fcEditor.stream.short') return message(key, vars, 'source1');
  if (key === 'fcEditor.stream.noStart') return message(key, vars, 'start');
  if (key === 'fc.domain' && def.op === 'segment' && segments1 < 2) {
    return message('fcEditor.needSequence', { source: source1 }, 'source1');
  }
  if (key === 'fc.domain' && def.op === 'deskew' && !sameUnit(hUnit, 's')) {
    return message('fcEditor.needTime', { source: source1 }, 'source1');
  }
  if (key === 'fc.domain' && def.op === 'spack') return message('fcEditor.needComplex', {}, 'source1');
  if (key === 'fc.units') {
    if (source2 && !sameUnit(hUnit, secondHUnit)) {
      return message('fcEditor.axes', { unit1: hUnit || '1', unit2: secondHUnit || '1' }, 'source2');
    }
    if (['exp', 'exp10', 'ln', 'log10'].includes(def.op)) {
      return message('fcEditor.needUnitless', { operator: t(FC_OPERATORS[def.op].nameKey) }, 'source1');
    }
    if (['sum', 'difference', 'phaseShift'].includes(def.op)) {
      return message('fcEditor.sameUnits', { unit1: unit || '1', unit2: secondUnit || '1' }, 'source2');
    }
    if (def.op === 'rescale' && def.params?.override != null) {
      try { sameUnits(def.params.override, ''); }
      catch { return message('fcEditor.badUnit', { unit: def.params.override }, 'override'); }
    }
  }
  if (key === 'fc.parameter') {
    const param = vars.param;
    if (isFftFc(def.op)) {
      const field = param === 'length' && def.params?.length == null ? 'lengthMode' : param;
      return message(key, { ...vars, param: t(fftFieldLabel(field)) }, field);
    }
    if (def.op === 'iir' && ['a', 'b', 'sections'].includes(param)) {
      return message('fcEditor.stream.denominator', {}, param === 'sections' ? 'layout' : param);
    }
    const text = t(key, { ...vars, param: t(fieldLabel(def.op, param),
      param === 'adder' ? { unit: resultVUnit(unit, def.params.override) || '1' } : undefined) });
    return { field: param, text: vars.pair ? t('fcEditor.correlationPairError', { pair: vars.pair, error: text }) : text };
  }
  if (key === 'fc.pairing') {
    return { text: `${t(key, vars)} ${t('fcEditor.pairingHint')}`,
      field: sequence1 ? 'source1Segment' : sequence2 ? 'source2Segment' : null };
  }
  if (key === 'fc.empty' && isIndexedFc(def.op)) return message(key, vars);
  if (key === 'fc.empty' && source2) return message('fcEditor.empty', vars);
  const field = ['fc.source', 'fc.source-grid', 'fc.source-read', 'fc.domain'].includes(key)
    ? (source2 === vars.source && source1 !== source2 ? 'source2' : 'source1') : issue.field ?? null;
  return { text: fcStatusText(issue, t), field };
}

let statusId = 0;

export function openFunctionEditor(o) {
  const { t } = o;
  const doc = o.container.ownerDocument;
  const el = (tag, props) => Object.assign(doc.createElement(tag), props);
  const option = (textContent, value) => el('option', { textContent, value });
  const form = el('form', { className: 'trace-editor fc-editor' });
  form.setAttribute('role', 'dialog');
  const title = t(o.edit ? 'fcEditor.editTitle' : 'fcEditor.newTitle', { name: o.name });
  form.setAttribute('aria-label', title);
  form.append(el('p', { className: 'trace-editor-title', textContent: title }));
  function label(text, input) {
    const row = el('label');
    row.append(el('span', { textContent: text }), input);
    return row;
  }

  const operator = el('select', { name: 'operator' });
  for (const { group, ops } of FC_EDITOR_OPS) {
    const choices = el('optgroup', { label: t(`fcEditor.group.${group}`) });
    choices.append(...ops.map((id) => option(operatorText(id, t, o.lang), id)));
    operator.append(choices);
  }
  if (o.edit && (o.def.op === 'floor' || o.def.op === 'roof')) {
    operator.append(option(operatorText(o.def.op, t, o.lang), o.def.op));
  }
  operator.value = o.def.op;
  form.append(label(t('fcEditor.operator'), operator));
  addChoiceDescriptions(operator, {
    browse: t('trace.browseDescriptions'),
    describe: (op) => t(`fcEditor.description.${op}`),
  });

  const availableSources = new Set(o.sources.map(({ name }) => name));
  const source = (name, i, text) => {
    const select = el('select', { name });
    for (const { name, text } of o.sources) select.append(option(text, name));
    const initial = o.def.sources[i] ?? o.defaultSource2 ?? o.def.sources[0];
    if (initial && !availableSources.has(initial)) {
      select.append(el('option', { textContent: initial, value: initial, disabled: true }));
    }
    if (initial) select.value = initial;
    const row = label(text, select);
    form.append(row);
    return { select, row };
  };
  const first = source('source1', 0, t('fcEditor.source1'));
  const second = source('source2', 1, t('fcEditor.source2'));
  const settings = el('fieldset');
  settings.append(el('legend', { textContent: t('fcEditor.settings') }));
  const summary = el('p', { className: 'fc-editor-summary' });
  const help = el('p', { className: 'fc-editor-status', hidden: true });
  const status = el('p', { className: 'fc-editor-status', id: `fc-editor-status-${++statusId}` });
  status.setAttribute('role', 'status');
  form.append(settings, summary, help, status);

  const pane = el('select', { name: 'pane' });
  if (o.pane) {
    for (let p = 0; p < o.pane.count; p++) {
      const kind = o.pane.disabled[p];
      const text = t('zoom.pane', { pane: p + 1 });
      pane.append(el('option', { value: String(p), disabled: Boolean(kind), textContent: kind ? `${text} (${kind})` : text }));
    }
    form.append(label(t('zoom.showIn'), pane));
  }
  const actions = el('div', { className: 'trace-editor-actions' });
  const error = el('p', { className: 'trace-editor-error', hidden: true });
  error.setAttribute('role', 'alert');
  const cancel = el('button', { type: 'button', textContent: t('trace.cancel') });
  cancel.dataset.act = 'cancel';
  const apply = el('button', { type: 'submit', className: 'primary',
    textContent: t(o.edit ? 'trace.apply' : 'fcEditor.create') });
  const findEvent = el('button', { type: 'button', hidden: true, textContent: t('fcEditor.eventFind') });
  const useEventWindow = el('button', { type: 'button', hidden: true, textContent: t('fcEditor.eventUseWindow') });
  actions.append(useEventWindow, findEvent, cancel, apply);
  form.append(error, actions);

  const rows = new Map();
  let draft = o.def.params ?? {};
  let activeOp = o.def.op;
  let sectionCount = Math.max(1, draft.sections?.length ?? 0);
  let newSweepCount, touchedSweep = false;
  const savedFields = new Map();
  let touchedPane = false, busy = false, closed = false, loading = null, current = null;
  let marked = null, finding = null, eventWindow = null;

  function mark(field) {
    marked?.removeAttribute('aria-invalid');
    marked?.removeAttribute('aria-describedby');
    marked = field ? form.elements.namedItem(field === 'override' ? 'unit' : field) : null;
    if (marked) {
      marked.setAttribute('aria-invalid', 'true');
      marked.setAttribute('aria-describedby', status.id);
    }
  }

  function readFields() {
    return Object.fromEntries([...rows].filter(([, row]) => row.read).map(([key, row]) => [key, row.read()]));
  }

  function makeRow(field) {
    const { key, type, value } = field;
    if (type === 'section' || type === 'addSection') {
      const row = el(type === 'section' ? 'fieldset' : 'div', { className: 'fc-editor-field' });
      const button = el('button', { type: 'button' });
      if (type === 'section') row.append(el('legend', { textContent: t('fcEditor.stream.section', { number: field.number }) }));
      row.append(button);
      button.addEventListener('click', () => {
        for (const [name, entry] of rows) if (entry.read) savedFields.set(name, entry.read());
        if (type === 'section') {
          for (let i = field.number - 1; i < sectionCount; i++) {
            for (const term of ['a', 'b']) {
              const name = `section-${i}-${term}`;
              if (i + 1 < sectionCount) savedFields.set(name, savedFields.get(`section-${i + 1}-${term}`));
              else savedFields.set(name, '1');
              rows.get(name)?.row.remove();
              rows.delete(name);
            }
          }
          sectionCount--;
        } else sectionCount++;
        refresh();
        form.elements.namedItem(`section-${Math.min((field.number ?? sectionCount) - 1, sectionCount - 1)}-b`)?.focus();
      });
      return { row, button, type };
    }
    const caption = el('span');
    const input = el(type === 'select' || type === 'output' ? type : 'input', { name: key });
    const row = el('div', { className: 'fc-editor-field' });
    const fieldLabel = el('label');
    fieldLabel.append(caption, input);
    row.append(fieldLabel);
    const hint = el('small', { className: 'trace-editor-hint', hidden: !field.hint });
    row.append(hint);
    let read;
    if (type === 'output') {
      input.textContent = field.text;
      read = () => value;
    } else if (type === 'unit') {
      input.type = 'checkbox';
      input.checked = value !== null;
      fieldLabel.className = 'trace-editor-check';
      fieldLabel.prepend(input);
      const unit = el('input', { name: 'unit', type: 'text', value: value ?? '', spellcheck: false });
      const unitLabel = label(t('fcEditor.param.unit'), unit);
      row.insertBefore(unitLabel, hint);
      const toggle = () => { unitLabel.hidden = hint.hidden = !input.checked; };
      input.addEventListener('input', toggle);
      toggle();
      read = () => ({ enabled: input.checked, text: unit.value });
    } else if (type === 'check') {
      input.type = 'checkbox';
      input.checked = value;
      fieldLabel.className = 'trace-editor-check';
      fieldLabel.prepend(input);
      read = () => input.checked;
    } else {
      if (type === 'select') {
        input.append(...field.options.map((value) => option(field.choiceText ? field.choiceText(value)
          : isEventFc(activeOp) ? t(`fcEditor.choice.${key}.${value}`)
          : field.optionLabel ? t(field.optionLabel(value)) : value || t('fcEditor.allSegments'), value)));
      } else {
        input.type = 'text';
        input.inputMode = field.inputMode ?? (field.decimal || key === 'seconds' || key === 'multiplier' || key === 'adder' ? 'decimal' : 'numeric');
        input.autocomplete = 'off';
        if (field.placeholder) input.placeholder = t(field.placeholder);
      }
      input.value = savedFields.get(key) ?? value;
      if (type === 'select' && input.selectedIndex < 0) input.selectedIndex = 0;
      read = () => input.value;
    }
    return { row, caption, hint, input, read, type, options: field.options?.length };
  }

  function drawFields(fields) {
    for (const [key, row] of rows) {
      if (!fields.some((field) => field.key === key && field.type === row.type && field.options?.length === row.options)) {
        row.row.remove();
        rows.delete(key);
      }
    }
    let at = settings.firstElementChild.nextElementSibling;
    let section, inside;
    for (const field of fields) {
      const entry = rows.get(field.key) ?? makeRow(field);
      rows.set(field.key, entry);
      if (entry.button) {
        entry.button.textContent = field.type === 'section' ? t('fcEditor.stream.removeSection', { number: field.number })
          : t('fcEditor.stream.addSection');
        entry.button.disabled = field.type === 'section' ? !field.removable : field.disabled;
      } else entry.caption.textContent = t(field.label ?? `fcEditor.param.${field.key}`, field.labelVars);
      if (field.hint) entry.hint.textContent = t(field.hint, field.vars);
      if (field.notes) {
        entry.hint.hidden = false;
        entry.hint.replaceChildren(...field.notes.flatMap((note, i) => i ? [el('br'), note] : [note]));
      }
      if (section && field.key.startsWith(section.row.dataset.section + '-')) {
        if (entry.row !== inside) section.row.insertBefore(entry.row, inside ?? section.button);
        inside = entry.row.nextElementSibling;
      } else {
        if (entry.row !== at) settings.insertBefore(entry.row, at);
        at = entry.row.nextElementSibling;
        if (field.type === 'section') {
          section = entry;
          section.row.dataset.section = field.key;
          inside = section.row.firstElementChild.nextElementSibling;
        } else section = null;
      }
    }
    settings.hidden = fields.length === 0;
  }

  function refresh() {
    if (busy || closed) return;
    error.hidden = true;
    const op = operator.value;
    if (op !== activeOp) {
      draft = op === o.def.op ? o.def.params ?? {} : {};
      drawFields([]);
      savedFields.clear();
      sectionCount = Math.max(1, draft.sections?.length ?? 0);
      touchedSweep = false;
      newSweepCount = undefined;
      activeOp = op;
    }
    if (isStreamFc(op) || isEventFc(op)) for (const [key, row] of rows) if (row.read) savedFields.set(key, row.read());
    const eres = op === 'eres';
    const fft = isFftFc(op);
    const indexed = isIndexedFc(op);
    const caption = (source, key) => { source.row.firstElementChild.textContent = t(key); };
    caption(first, op === 'phaseShift' ? 'fcEditor.phaseReal' : 'fcEditor.source1');
    caption(second, op === 'phaseShift' ? 'fcEditor.phaseImaginary' : 'fcEditor.source2');
    for (const candidate of indexed && FC_OPERATORS[op].arity === 2 ? [first, second] : [first]) {
      for (const item of candidate.select.options) {
        const info = eres || fft || indexed ? o.info(item.value) : null;
        const format = info?.format;
        const incompatible = info && ((format != null && !FC_OPERATORS[op].input.formats.includes(format)) ||
          ((eres || fft || op === 'correlate') && info.hUnit != null && !sameUnit(info.hUnit, 's')) ||
          (op === 'fftAverage' && info.count != null && (info.segments?.length ?? 0) < 2));
        item.disabled = !availableSources.has(item.value) || (incompatible && (!(fft || indexed) || !item.selected));
      }
    }
    if (!o.edit && !indexed && first.select.selectedOptions[0]?.disabled) {
      first.select.value = [...first.select.options].find((item) => !item.disabled)?.value ?? '';
    }
    const sources = [first.select.value, second.select.value].slice(0, FC_OPERATORS[op].arity);
    second.row.hidden = sources.length === 1;
    const a = o.info(sources[0]);
    const b = sources.length === 2 ? o.info(sources[1]) : null;
    const info = { segments1: a?.segments?.length || 1, segments2: b?.segments?.length || 1,
      sequence1: a?.segments?.length > 1 || Boolean(a?.sequencePart?.sequence),
      sequence2: b?.segments?.length > 1 || Boolean(b?.sequencePart?.sequence),
      unit: a?.vUnit, secondUnit: b?.vUnit, hUnit: a?.hUnit, secondHUnit: b?.hUnit, eventProfile: o.eventProfile };
    if (!touchedSweep && newSweepCount === undefined) {
      newSweepCount = defaultSavedSweepCount(op, info.segments1, o.edit ? o.def.op : undefined);
      if (newSweepCount !== undefined) {
        savedFields.set('firstSweeps', String(newSweepCount));
        const count = rows.get('firstSweeps')?.input;
        if (count) count.value = String(newSweepCount);
      }
    }
    if (o.pane && !touchedPane) {
      const preferred = pane.options[a?.pane];
      pane.value = preferred && !preferred.disabled ? preferred.value
        : [...pane.options].find((item) => !item.disabled)?.value ?? '';
    }
    const selectedSegment = (key, count) => {
      const index = rows.has(key) ? Number(rows.get(key).read() || 0) - 1 : draft[key];
      return index >= 0 && index < count ? index : null;
    };
    const unit = rows.get('override')?.read();
    const shown = { ...draft, source1Segment: selectedSegment('source1Segment', info.segments1),
      source2Segment: selectedSegment('source2Segment', info.segments2),
      override: unit ? (unit.enabled ? unit.text.trim() : null) : draft.override };
    if (eres) {
      shown.bits = rows.get('bits')?.read() ?? shown.bits;
      drawFields(eresEditorFields({ params: shown }, t, a));
    } else if (isEventFc(op)) {
      drawFields(paramFields(op, { params: { ...shown, ...Object.fromEntries(savedFields) } }, info));
    } else {
      const mode = savedFields.get('mode') ?? shown.mode;
      const params = isSweepFc(op) && mode !== (draft.mode ?? 'summed') ? { ...shown, mode, sweeps: undefined } : shown;
      const lengthChoice = rows.get('lengthMode')?.read();
      const outputChoice = rows.get('output')?.read();
      drawFields(paramFields(op, { params }, { ...info, layout: savedFields.get('layout'), sectionCount,
        newSweepCount, lengthChoice, outputChoice }));
    }
    apply.textContent = t(o.edit || eres ? 'trace.apply' : 'fcEditor.create');
    const parsed = readParams(op, { ...readFields(), sectionCount }, info);
    const def = { op, sources, params: parsed.params ?? {} };
    const validated = o.check(def);
    const sweepGridKnown = validated.meta || validated.issues[0]?.key === 'fcEditor.stream.noOverlap';
    const stream = isStreamFc(op) ? streamEditorInfo(def, sweepGridKnown ? a : { hUnit: a?.hUnit }) : null;
    const preview = fft && parsed.params ? fftPreview({ ...def, name: o.name }, validated.meta, o.workAvailable?.()) : null;
    const notices = preview ? fftEditorNotices(def, validated.meta, preview, t)
      : stream?.notices.map(({ key, vars }) => t(key, vars)) ?? [];
    if (preview?.issue) notices.push(fcStatusText(preview.issue, t));
    const grids = validated.meta?.correlation ?? [];
    if (grids.length === 1) {
      notices.push(t('fcEditor.correlationPlan', { length: grids[0].length, lags: grids[0].count }));
    } else if (grids.length) notices.push(t('fcEditor.correlationPairs', { count: grids.length }));
    if (op === 'sinx' || (op === 'interpolate' && def.params.method === 'sinc')) notices.push(t('fc.sinc-approx'));
    if (op === 'phaseShift') notices.push(t('fc.primary-real'));
    help.textContent = notices.join(' ');
    help.hidden = !help.textContent;
    const event = isEventFc(op);
    const mayResolve = event && Boolean(o.resolveEvent) && (o.canResolveEvent?.(sources[0]) ?? true);
    const automatic = mayResolve && validated.issues.length && validated.issues.every(({ key }) => key === 'fc.resolve');
    const problem = validated.loading ? null : (parsed.params ? (automatic ? null : validated.issues[0] ?? stream?.fieldError) : parsed);
    const issue = problem ? issueText(problem, def, info, t) : null;
    let message = issue?.text ?? [...validated.infos, ...(automatic ? validated.issues : [])]
      .map(({ key, vars }) => t(key, vars)).join(' ');
    finding = mayResolve && !problem && !validated.loading && eventFieldsNeeded(def) && parsed.params ? def : null;
    findEvent.hidden = !event || !eventFieldsNeeded(def);
    findEvent.disabled = !finding;
    eventWindow = event ? o.windowOf?.(sources[0]) ?? null : null;
    useEventWindow.hidden = !event || !o.windowOf;
    useEventWindow.disabled = !eventWindow;
    if (validated.loading) {
      message = t('fcEditor.loading', { names: validated.loadingNames.join(', ') });
      const key = validated.loadingNames.join('\u0000');
      if (loading !== key) {
        loading = key;
        validated.loading.then(() => {
          if (loading === key) { loading = null; refresh(); }
        });
      }
    }
    const noPane = o.pane && pane.value === '';
    if (noPane && !message) message = t('fcEditor.timePane');
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle('is-issue', Boolean(issue) || Boolean(noPane));
    mark(issue?.field ?? (noPane ? 'pane' : null));
    summary.textContent = `${o.name} · ${fcSummary(def, t)}`;
    apply.disabled = Boolean(issue || validated.loading || noPane);
    current = apply.disabled ? null : def;
  }

  form.addEventListener('input', (e) => {
    if (e.target.name === 'firstSweeps') touchedSweep = true;
    if (e.target.tagName !== 'SELECT') refresh();
  });
  form.addEventListener('change', (e) => {
    if (e.target === pane) touchedPane = true;
    if (e.target.tagName === 'SELECT') refresh();
  });
  function setEventField(key, value) {
    savedFields.set(key, String(value));
    const input = rows.get(key)?.input;
    if (input) input.value = String(value);
  }

  useEventWindow.addEventListener('click', () => {
    if (!eventWindow || busy) return;
    setEventField('eventRange', 'fixed');
    setEventField('tStart', eventWindow.tStart);
    setEventField('tEnd', eventWindow.tEnd);
    refresh();
  });
  findEvent.addEventListener('click', async () => {
    if (!finding || busy) return;
    const def = finding;
    const controls = [...form.elements].filter((control) => control !== cancel && !control.disabled);
    busy = true;
    for (const control of controls) control.disabled = true;
    status.hidden = false;
    status.textContent = t('fcEditor.preparing');
    let failure;
    try {
      const resolved = await o.resolveEvent(def);
      for (const key of ['values', 'bins', 'min', 'max']) {
        if (resolved.params[key] != null) setEventField(key, resolved.params[key]);
      }
    } catch (err) { failure = err; }
    if (closed) return;
    busy = false;
    for (const control of controls) control.disabled = false;
    refresh();
    if (failure && failure.name !== 'AbortError') {
      error.hidden = false;
      error.textContent = o.eventError?.(failure) ?? failure.message;
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    refresh();
    if (!current) return;
    const def = current;
    const target = o.pane ? Number(pane.value) : undefined;
    const fields = [...form.elements].filter((control) => control !== cancel && !control.disabled);
    busy = true;
    form.focus({ preventScroll: true });
    for (const control of fields) control.disabled = true;
    status.hidden = false;
    status.textContent = t('fcEditor.preparing');
    let result;
    try {
      const resolved = isEventFc(def.op) && eventFieldsNeeded(def) && o.resolveEvent ? await o.resolveEvent(def) : def;
      if (closed) return;
      result = await o.onApply(resolved, { pane: target });
    } catch (err) {
      if (closed) return;
      result = { issue: { key: err.key ?? 'compute.status.failed', vars: err.vars }, text: o.eventError?.(err) ?? err.message };
    }
    if (closed) return;
    if (result.issue) {
      for (const control of fields) control.disabled = false;
      busy = false;
      refresh();
      const field = result.issue.key === 'fcEditor.timePane' ? 'pane' : issueText(result.issue, def, {}, t).field;
      const target = field ? form.elements.namedItem(field === 'override' ? 'unit' : field) : null;
      if (target) showError(form, target, result.text);
      else { error.textContent = result.text; error.hidden = false; }
      return;
    }
    handle.close({ restoreFocus: false });
    o.onSuccess(result.name ?? o.name);
  });

  const handle = mountPopover({ ...o, onClosed: () => { closed = true; o.onClosed?.(); } },
    form, operator, { kind: 'function', name: o.name });
  refresh();
  return handle;
}
