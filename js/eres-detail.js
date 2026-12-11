// Saved processing comes from WAVEDESC, independently of the acquisition setting.
import { canOwnWindow } from './zoom.js';

const labels = {
  title: ['Saved sample processing', '저장 샘플 처리'],
  processing: ['Recorded processing (PROCESSING_DONE)', '기록된 처리 (PROCESSING_DONE)'],
  nominalBits: ['Recorded nominal bits (NOMINAL_BITS)', '기록된 공칭 비트 (NOMINAL_BITS)'],
  bits: ['{bits} bit', '{bits}비트'],
  code: ['{label} ({code})', '{label} ({code})'],
  acquisition: ['The saved header does not establish the acquisition ERes setting. Nominal bits can also reflect averaging.',
    '저장 헤더만으로는 획득 ERes 설정을 확인할 수 없습니다. 공칭 비트에는 평균 처리도 반영될 수 있습니다.'],
  none: ['No processing', '처리 없음'],
  fir: ['FIR filter', 'FIR 필터'],
  interpolated: ['Interpolated', '보간'],
  sparsed: ['Subsampled', '간격 추출'],
  autoscaled: ['Autoscaled', '자동 스케일 조정'],
  noResult: ['No result', '결과 없음'],
  rolling: ['Rolling', '롤링'],
  cumulative: ['Cumulative', '누적'],
  unknown: ['Unknown', '알 수 없음'],
};

export const I18N = Object.fromEntries(['en', 'ko'].map((lang, i) => [lang,
  Object.fromEntries(Object.entries(labels).map(([key, texts]) => [`eresDetail.${key}`, texts[i]]))]));

const processing = new Map([
  ['no_processing', 'none'], ['fir_filter', 'fir'], ['interpolated', 'interpolated'],
  ['sparsed', 'sparsed'], ['autoscaled', 'autoscaled'], ['no_result', 'noResult'],
  ['rolling', 'rolling'], ['cumulative', 'cumulative'],
]);

export const isEresChannel = (name) => typeof name === 'string' && name !== '' && !canOwnWindow(name);

export function eresDetail(entryName, traceInfo, t, missing = '—') {
  const rows = [];
  const notes = [];
  const header = traceInfo?.header;
  if (header) {
    const { PROCESSING_DONE: code, PROCESSING_DONE_NAME: name, NOMINAL_BITS: bits } = header;
    const label = t(`eresDetail.${processing.get(name) ?? 'unknown'}`);
    rows.push([t('eresDetail.processing'), Number.isInteger(code) ? t('eresDetail.code', { label, code }) : missing]);
    rows.push([t('eresDetail.nominalBits'), Number.isInteger(bits) ? t('eresDetail.bits', { bits }) : missing]);
  }
  if (isEresChannel(entryName)) notes.push(t('lss.acquisitionEres.unknown'), t('eresDetail.acquisition'));
  return { rows, notes };
}
