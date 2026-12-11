// FFT controls and a sample-free preview of transform work.
import { FC_OPERATORS, fftLengthMode } from './fc-model.js';
import { fftWorkBytes } from './compute-jobs.js';
import { formatBytes } from './export-dialog.js';
import { BLOCK_SAMPLES } from './range-decode.js';
import { sameUnits } from './functions.js';
import { parseQuantity } from './trace-editor.js';

export const fftLabels = {
  'group.frequency': ['Frequency', '주파수'],
  fftLength: ['Length', '길이'],
  fftScope: ['Up to 1,000,000 samples', '최대 1,000,000개 샘플'],
  fftFull: ['Full segment', '전체 세그먼트'],
  fftTruncate: ['Lower power of two', '이하의 2의 거듭제곱'],
  fftZeroFill: ['Next power of two', '이상의 2의 거듭제곱'],
  fftCustom: ['Custom', '직접 지정'],
  fftPoints: ['FFT points', 'FFT 점 수'],
  fftSweeps: ['Sweeps', '스윕 수'],
  fftWindow: ['Window', '창 함수'],
  fftOutput: ['Output', '출력'],
  fftDC: ['Suppress DC', 'DC 억제'],
  fftImpedance: ['Impedance (Ω)', '임피던스 (Ω)'],
  fftPlan: ['{used} input samples per segment · {length} FFT points · {need} work memory',
    '세그먼트당 입력 샘플 {used}개 · FFT {length}점 · 작업 메모리 {need}'],
  fftPeak: ['Magnitude is peak amplitude. Real and Imaginary use the same scaling.',
    '크기는 피크 진폭입니다. 실수부와 허수부에도 같은 배율을 적용합니다.'],
  fftCompare: ['FFT results for records longer than 1,000,000 samples may differ from the instrument.',
    '샘플이 1,000,000개를 넘는 레코드의 FFT 결과는 장비와 다를 수 있습니다.'],
  fftPositive: ['Enter a positive impedance in Ω.', '0보다 큰 임피던스를 Ω 단위로 입력하세요.'],
  fftChoice: ['Choose an option from the list.', '목록에서 항목을 고르세요.'],
  fftSequence: ['Choose a real source with a time axis and at least two saved segments.',
    '시간 축과 저장된 세그먼트가 두 개 이상인 실수 소스를 선택하세요.'],
};

const choices = { scope: 'fftScope', exact: 'fftFull', truncate: 'fftTruncate',
  zeroFill: 'fftZeroFill', custom: 'fftCustom' };
const labelKey = {
  segment: 'param.index', sweeps: 'fftSweeps', lengthMode: 'fftLength', length: 'fftPoints',
  window: 'fftWindow', output: 'fftOutput', suppressDC: 'fftDC', impedance: 'fftImpedance',
};

export const fftFieldLabel = (field) => 'fcEditor.' + labelKey[field];
function voltagePower(unit, output) {
  if (output !== 'powerSpectrum' && output !== 'powerDensity') return false;
  try { return sameUnits(unit, 'V'); }
  catch { return false; }
}

export function fftParamFields(op, params, { segments1 = 1, unit = '', lengthChoice, outputChoice } = {}) {
  const schema = FC_OPERATORS[op].params;
  const output = outputChoice ?? params.output ?? schema.output.default;
  const mode = lengthChoice ?? (params.length != null ? 'custom' : fftLengthMode(params));
  const fields = [];
  if (op === 'fft' && segments1 > 1) {
    const value = String((params.segment ?? 0) + 1);
    const field = { key: 'segment', label: fftFieldLabel('segment'), value };
    fields.push(segments1 <= 1000 ? { ...field, type: 'select',
      options: Array.from({ length: segments1 }, (_, i) => String(i + 1)) }
      : { ...field, type: 'text', hint: 'fcEditor.segmentOf', vars: { count: segments1 } });
  }
  if (op === 'fftAverage') {
    fields.push({ key: 'sweeps', label: fftFieldLabel('sweeps'), type: 'text',
      value: String(params.sweeps ?? ''), placeholder: 'fcEditor.allSegments',
      hint: 'fcEditor.segmentOf', vars: { count: segments1 } });
  }
  fields.push({ key: 'lengthMode', label: fftFieldLabel('lengthMode'), type: 'select',
    value: mode, options: Object.keys(choices), optionLabel: (value) => 'fcEditor.' + choices[value] });
  if (mode === 'custom') fields.push({ key: 'length', label: fftFieldLabel('length'),
    type: 'text', value: String(lengthChoice === undefined ? params.length ?? '' : '') });
  for (const [key, value] of [['window', params.window ?? schema.window.default], ['output', output]]) {
    fields.push({ key, label: fftFieldLabel(key), type: 'select', value, options: schema[key].choices,
      optionLabel: (value) => `fc.${key}.${value}` });
  }
  fields.push({ key: 'suppressDC', label: fftFieldLabel('suppressDC'), type: 'check', value: params.suppressDC ?? false });
  if (voltagePower(unit, output)) fields.push({ key: 'impedance', label: fftFieldLabel('impedance'),
    type: 'text', inputMode: 'decimal', value: String(params.impedance ?? schema.impedance.default) });
  return fields;
}

export function readFftParams(op, values, { segments1 = 1, unit = '' } = {}) {
  const schema = FC_OPERATORS[op].params;
  const mode = values.lengthMode ?? 'scope';
  const error = (field, key, vars = {}) => ({ field, key, vars });
  if (!Object.hasOwn(choices, mode)) return error('lengthMode', 'fcEditor.fftChoice');
  const params = { lengthMode: mode === 'custom' ? 'exact' : mode };
  for (const key of ['window', 'output']) {
    const value = values[key] ?? schema[key].default;
    if (!schema[key].choices.includes(value)) return error(key, 'fcEditor.fftChoice');
    if (value !== schema[key].default) params[key] = value;
  }
  for (const [field, max, needed] of [
    ['length', schema.length.max, mode === 'custom'],
    ['segment', segments1, op === 'fft' && typeof values.segment !== 'undefined'],
    ['sweeps', Math.min(segments1, schema.sweeps?.max ?? segments1),
      op === 'fftAverage' && String(values.sweeps ?? '').trim() !== ''],
  ]) {
    if (!needed) continue;
    const raw = String(values[field] ?? '').trim();
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      return error(field, 'fcEditor.range', { min: 1, max });
    }
    if (field !== 'segment' || value > 1) params[field] = field === 'segment' ? value - 1 : value;
  }
  if (values.suppressDC) params.suppressDC = true;
  if (Object.hasOwn(values, 'impedance') && voltagePower(unit, params.output ?? schema.output.default)) {
    const value = parseQuantity(values.impedance, 'Ω');
    if (!Number.isFinite(value) || value <= 0) return error('impedance', 'fcEditor.fftPositive');
    if (value !== schema.impedance.default) params.impedance = value;
  }
  return { params };
}

export function fftPreview(def, meta, available = Infinity) {
  if (!meta?.fft) return null;
  const { length, used, capped } = meta.fft;
  const tile = Math.min(BLOCK_SAMPLES, meta.count);
  const need = Math.max(fftWorkBytes(meta, def.op, BLOCK_SAMPLES),
    fftWorkBytes(meta, def.op, BLOCK_SAMPLES, tile) + 8 * tile);
  const notice = capped || length > 1_000_000;
  const issue = need > available ? { key: 'fc.memory', vars: { name: def.name, need, available } } : null;
  return { length, used, need, notice, issue };
}

export function fftEditorNotices(def, meta, preview, t) {
  const { need, used, length, notice } = preview;
  const notes = [t('fcEditor.fftPlan', { used: used.toLocaleString(), length: length.toLocaleString(),
    need: formatBytes(need) })];
  if (meta.fft.capped) notes.push(t('fc.fft-capped', { used: used.toLocaleString() }));
  if (notice) notes.push(t('fcEditor.fftCompare'));
  if (def.op === 'fft' && ['real', 'imaginary', 'magnitude', undefined].includes(def.params?.output)) {
    notes.push(t('fcEditor.fftPeak'));
  }
  return notes;
}
