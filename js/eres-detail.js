// Saved processing comes from WAVEDESC, independently of the acquisition setting.
import { canOwnWindow } from './zoom.js';
import { mountPopover } from './trace-editor.js';

const labels = {
  title: ['Saved sample processing', '저장 샘플 처리'],
  filterTitle: ['{name} ERes filter details', '{name} ERes 필터 세부정보'],
  setting: ['ERes setting (Setup.lss)', 'ERes 설정 (Setup.lss)'],
  off: ['Off', '꺼짐'],
  configured: ['Setup.lss records an acquisition ERes setting of {bits} bit.',
    'Setup.lss에 획득 ERes 설정 {bits}비트가 저장되어 있습니다.'],
  configuredOff: ['Setup.lss records acquisition ERes as off.', 'Setup.lss에 획득 ERes가 꺼진 상태로 저장되어 있습니다.'],
  headerUnavailable: ['Saved waveform header unavailable.', '저장된 파형 헤더를 읽을 수 없습니다.'],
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

export function eresDetail(entryName, traceInfo, t, missing = '—', setting = 'unknown') {
  const rows = [];
  const notes = [];
  if (setting !== 'unknown') {
    rows.push([t('eresDetail.setting'), setting === 'off' ? t('eresDetail.off') : t('eresDetail.bits', { bits: setting })]);
  }
  const header = traceInfo?.header;
  if (header) {
    const { PROCESSING_DONE: code, PROCESSING_DONE_NAME: name, NOMINAL_BITS: bits } = header;
    const label = t(`eresDetail.${processing.get(name) ?? 'unknown'}`);
    rows.push([t('eresDetail.processing'), Number.isInteger(code) ? t('eresDetail.code', { label, code }) : missing]);
    rows.push([t('eresDetail.nominalBits'), Number.isInteger(bits) ? t('eresDetail.bits', { bits }) : missing]);
  }
  if (setting === 'unknown' && isEresChannel(entryName)) notes.push(t('lss.acquisitionEres.unknown'), t('eresDetail.acquisition'));
  return { rows, notes };
}

/** Read-only details opened from a channel descriptor's filter badge. */
export function openEresDetails(o) {
  const { name, setting, t } = o;
  const doc = o.container.ownerDocument;
  const el = (tag, props) => Object.assign(doc.createElement(tag), props);
  const title = t('eresDetail.filterTitle', { name });
  const form = el('form', { className: 'trace-editor eres-editor' });
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-label', title);
  const rows = el('dl', { className: 'eres-detail-rows' });
  const status = el('p', { className: 'trace-editor-hint', textContent: t('cell.reading') });
  status.setAttribute('role', 'status');
  const actions = el('div', { className: 'trace-editor-actions' });
  const close = el('button', { type: 'button', textContent: t('trace.close') });
  close.dataset.act = 'cancel';
  actions.append(close);
  form.append(el('p', { className: 'trace-editor-title', textContent: title }), rows, status, actions);
  function render(info) {
    rows.replaceChildren(...eresDetail(name, info, t, '—', setting).rows.map(([key, value]) => {
      const row = el('div');
      row.append(el('dt', { textContent: key }), el('dd', { textContent: value }));
      return row;
    }));
  }
  render(null);
  const handle = mountPopover(o, form, close, { kind: 'eres-detail', name });
  void o.readHeader().then((info) => {
    if (!form.isConnected) return;
    render(info);
    status.textContent = info ? '' : t('eresDetail.headerUnavailable');
    status.hidden = Boolean(info);
  });
  return handle;
}
