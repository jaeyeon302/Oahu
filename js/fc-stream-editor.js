// Fields and notices for streamed calculations and saved-segment reductions.
import { FC_OPERATORS, isResampled, isSweepFc, prepareSweep } from './fc-model.js';
import { parseNumber, parseTime } from './trace-editor.js';
import { horizontalUnit } from './zoom.js';

export const streamLabels = {
  'group.calculus': ['Calculus', '미분·적분'],
  'group.savedSegments': ['Saved segments', '저장 세그먼트'],
  'stream.derivativeHelp': ['Uses forward differences at the earlier samples. Each segment loses its last point.',
    '앞쪽 샘플 위치에서 전진 차분을 계산합니다. 각 세그먼트의 마지막 점은 제외됩니다.'],
  'stream.start': ['Start time ({unit})', '시작 시간 ({unit})'],
  'stream.startHelp': ['Leave blank to start at the first sample of each segment.',
    '비워 두면 각 세그먼트의 첫 샘플에서 시작합니다.'],
  'stream.printed': ['Printed-formula compatibility (2×)', '인쇄식 호환 (2배)'],
  'stream.integralHelp': ['Uses trapezoidal integration. Compatibility mode doubles each step.',
    '사다리꼴 적분을 사용합니다. 호환 모드에서는 각 적분 증분을 두 배로 계산합니다.'],
  'stream.b': ['Numerator (b)', '분자 (b)'],
  'stream.a': ['Denominator (a)', '분모 (a)'],
  'stream.layout': ['Coefficient layout', '계수 구성'],
  'stream.direct': ['Direct', '직접형'],
  'stream.cascade': ['Cascade', '직렬 연결'],
  'stream.layoutChoice': ['Choose Direct or Cascade.', '직접형 또는 직렬 연결을 선택하세요.'],
  'stream.section': ['Section {number}', '필터 단계 {number}'],
  'stream.addSection': ['Add section', '필터 단계 추가'],
  'stream.removeSection': ['Remove section {number}', '필터 단계 {number} 제거'],
  'stream.coefficients': ['Enter 1 to {max} finite coefficients, separated by commas or spaces.',
    '유한한 계수 1~{max}개를 쉼표나 공백으로 구분해 입력하세요.'],
  'stream.denominator': ['The first denominator coefficient must be nonzero, and normalized coefficients must be finite.',
    '분모의 첫 계수는 0이 아니어야 하며 정규화한 계수는 유한해야 합니다.'],
  'stream.filterHelp': ['The filter starts with zero history in each segment.', '각 세그먼트에서 필터의 이전 상태를 0으로 초기화합니다.'],
  'stream.mode': ['Mode', '모드'],
  'stream.summed': ['Summed', '누적'],
  'stream.continuous': ['Continuous', '연속'],
  'stream.first': ['First segments to use', '처음부터 사용할 세그먼트 수'],
  'stream.weight': ['Weight limit (segments)', '가중치 계산에 사용할 최대 세그먼트 수'],
  'stream.axis': ['Horizontal unit: {unit}', '가로축 단위: {unit}'],
  'stream.savedHelp': ['Uses only the segments saved in this waveform, in acquisition order.',
    '이 파형에 저장된 세그먼트만 획득 순서대로 사용합니다.'],
  'stream.used': ['Using {used} of {total} saved segments.', '저장된 세그먼트 {total}개 중 {used}개를 사용합니다.'],
  'stream.overlap': ["The result uses the common range on the first segment's grid.", '첫 세그먼트의 격자에서 공통 범위를 사용합니다.'],
  'stream.interpolated': ['Off-grid segments were linearly interpolated.', '격자가 다른 세그먼트는 선형 보간했습니다.'],
  'stream.envelope': ['Shows the lowest and highest values across the selected segments.',
    '선택한 세그먼트 전체의 최솟값과 최댓값을 표시합니다.'],
  'stream.short': ['Derivative needs at least two samples in a segment.', '미분하려면 한 세그먼트에 샘플이 두 개 이상 있어야 합니다.'],
  'stream.noStart': ['No samples at or after the start time.', '시작 시간 이후에 샘플이 없습니다.'],
  'stream.noOverlap': ['No common sample grid for the selected segments.', '선택한 세그먼트에 공통 샘플 격자가 없습니다.'],
  'stream.needSequence': ['Choose a real source with at least two saved segments.', '저장된 세그먼트가 두 개 이상인 실수 소스를 선택하세요.'],
  'stream.needTime': ['Choose a real source with a time axis.', '시간 축이 있는 실수 소스를 선택하세요.'],
};

const coefficientMax = FC_OPERATORS.iir.params.b.maxLength;
export const sectionMax = FC_OPERATORS.iir.params.sections.maxLength;
const streamKey = (key) => `fcEditor.stream.${key}`;
const notice = (key, vars) => ({ key: streamKey(key), vars });
const fieldIssue = (field, key, vars = {}) => ({ field, key, vars });

export function defaultSavedSweepCount(op, segments, previousOp) {
  if (isSweepFc(op) && op !== previousOp && segments > 1) {
    return Math.min(segments, FC_OPERATORS[op].params.sweeps.max);
  }
}

export function readCoefficients(text, max = coefficientMax) {
  const values = [];
  const error = notice('coefficients', { max });
  for (const item of String(text ?? '').split(',')) {
    const words = item.trim().split(/\s+/);
    if (values.length + words.length > max) return error;
    for (const word of words) {
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(word)) return error;
      const value = Number(word);
      if (!Number.isFinite(value)) return error;
      values.push(value);
    }
  }
  return { values };
}

const coefficientText = (values) => values.map((value) => Object.is(value, -0) ? '-0' : String(value)).join(', ');
const coefficientField = (key, term, values) => ({
  key, label: streamKey(term), type: 'text', value: coefficientText(values), inputMode: 'text',
});
const selectField = (key, value, options) => ({
  key, type: 'select', label: streamKey(key), value, options, optionLabel: streamKey,
});

export function streamParamFields(op, params, { unit = '', hUnit = 's', newSweepCount, layout, sectionCount } = {}) {
  if (op === 'derivative') return [];
  if (op === 'integral') return [
    { key: 'multiplier', type: 'text', value: String(params.multiplier ?? 1) },
    { key: 'adder', type: 'text', value: String(params.adder ?? 0), labelVars: { unit: unit || '1' } },
    { key: 'start', type: 'text', label: streamKey('start'), labelVars: { unit: horizontalUnit(hUnit) || 's' },
      inputMode: 'text', value: String(params.start ?? ''), hint: streamKey('startHelp') },
    { key: 'printedFormula', type: 'check', label: streamKey('printed'), value: params.printedFormula ?? false },
  ];
  if (op === 'fir') return [coefficientField('b', 'b', params.b ?? [1])];
  if (op === 'iir') {
    const selected = layout ?? (params.sections?.length ? 'cascade' : 'direct');
    const fields = [selectField('layout', selected, ['direct', 'cascade'])];
    if (selected === 'direct') return fields.concat(coefficientField('b', 'b', params.b ?? [1]),
      coefficientField('a', 'a', params.a ?? [1]));
    const length = sectionCount ?? Math.max(1, params.sections?.length ?? 0);
    for (let i = 0; i < length; i++) {
      const { b = [1], a = [1] } = params.sections?.[i] ?? {};
      fields.push({ key: `section-${i}`, type: 'section', number: i + 1, removable: length > 1 },
        coefficientField(`section-${i}-b`, 'b', b), coefficientField(`section-${i}-a`, 'a', a));
    }
    fields.push({ key: 'addSection', type: 'addSection', disabled: length >= sectionMax });
    return fields;
  }
  const mode = params.mode ?? 'summed';
  const fields = op === 'average' ? [selectField('mode', mode, ['summed', 'continuous'])] : [];
  const weight = mode === 'continuous';
  const value = params.sweeps ?? (weight ? 1 : newSweepCount ?? 1);
  fields.push({ key: weight ? 'weightSweeps' : 'firstSweeps', type: 'text',
    label: streamKey(weight ? 'weight' : 'first'), value: String(value) });
  return fields;
}

function filterParams(op, values) {
  if (op === 'iir' && values.layout != null && !['direct', 'cascade'].includes(values.layout)) {
    return fieldIssue('layout', streamKey('layoutChoice'));
  }
  const read = (prefix, denominator) => {
    const out = {};
    for (const key of denominator ? ['b', 'a'] : ['b']) {
      const field = prefix + key;
      const parsed = readCoefficients(values[field] ?? '1');
      if (!parsed.values) return { ...parsed, field };
      out[key] = parsed.values;
    }
    if (denominator) {
      if (!out.a[0] || !out.a.every((v) => Number.isFinite(v / out.a[0]))) {
        return fieldIssue(prefix + 'a', streamKey('denominator'));
      }
      if (!out.b.every((v) => Number.isFinite(v / out.a[0]))) {
        return fieldIssue(prefix + 'b', streamKey('denominator'));
      }
    }
    return { params: out };
  };
  if (op === 'fir' || values.layout !== 'cascade') return read('', op === 'iir');
  const sections = [];
  const length = values.sectionCount;
  if (!Number.isInteger(length) || length < 1 || length > sectionMax) {
    return fieldIssue('layout', 'fcEditor.range', { min: 1, max: sectionMax });
  }
  for (let i = 0; i < length; i++) {
    const result = read(`section-${i}-`, true);
    if (!result.params) return result;
    sections.push(result.params);
  }
  return { params: { sections } };
}

export function readStreamParams(op, values) {
  const params = {};
  if (op === 'derivative') return { params };
  if (op === 'fir' || op === 'iir') return filterParams(op, values);
  if (op === 'integral') {
    const schema = FC_OPERATORS.integral.params;
    for (const key of ['multiplier', 'adder', 'start']) {
      const raw = values[key];
      if (raw == null || (key === 'start' && !String(raw).trim())) continue;
      const value = key === 'start' ? parseTime(raw) : parseNumber(raw);
      if (!Number.isFinite(value)) return fieldIssue(key, 'trace.invalidNumber');
      if (value < schema[key].min || value > schema[key].max) return fieldIssue(key, 'fcEditor.rescaleRange');
      if (value !== schema[key].default) params[key] = value;
    }
    if (values.printedFormula) params.printedFormula = true;
    return { params };
  }
  const { min, max } = FC_OPERATORS[op].params.sweeps;
  const continuous = op === 'average' && values.mode === 'continuous';
  const field = continuous ? 'weightSweeps' : 'firstSweeps';
  const raw = String(values[field] ?? values.sweeps ?? '1').trim();
  const sweeps = /^[+-]?\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(sweeps) || sweeps < min || sweeps > max) {
    return fieldIssue(field, 'fcEditor.range', { min, max });
  }
  if (sweeps !== 1) params.sweeps = sweeps;
  if (continuous) params.mode = 'continuous';
  return { params };
}

export function streamEditorInfo(def, sourceMeta) {
  const { op, params = {} } = def;
  const { segments, dt, hUnit } = sourceMeta ?? {};
  const notices = [];
  let fieldError;
  if (op === 'derivative') notices.push(notice('derivativeHelp'));
  if (op === 'integral') notices.push(notice('integralHelp'));
  if (op === 'fir' || op === 'iir') {
    notices.push(notice('filterHelp'), notice('coefficients', { max: coefficientMax }));
  }
  if (isSweepFc(op)) {
    notices.push(notice('savedHelp'));
    if (hUnit != null) notices.push(notice('axis', { unit: horizontalUnit(hUnit) || '1' }));
    if (op === 'envelope') notices.push(notice('envelope'));
    if (segments && segments.length < 2) {
      fieldError = fieldIssue('source1', streamKey('needSequence'));
    } else if (segments?.length && dt > 0) {
      const { part, used } = prepareSweep(segments, dt, { sweeps: params.sweeps ?? 1, mode: params.mode });
      notices.push(notice('used', { used, total: segments.length }));
      if (!part.count) fieldError = fieldIssue(null, streamKey('noOverlap'));
      else {
        if (part.count < part.grid.count) notices.push(notice('overlap'));
        for (let i = 1; i < used; i++) {
          if (!isResampled(part.grid, dt, segments[i], dt, part)) continue;
          notices.push(notice('interpolated'));
          break;
        }
      }
    }
  }
  return { notices, fieldError };
}
