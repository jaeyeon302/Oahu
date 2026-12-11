// Editors for the measurement slots and table settings.
import { mountPopover, showError, parseQuantity, fieldValue, formatSINumber } from './trace-editor.js';
import { EDIT_PARAM_GROUPS, EDIT_PARAMS, MNEMONIC, THD_WINDOWS, WINDOW, f0From } from './measure-slots.js';
import { headText, resolveSource } from './measure-table.js';
import { CALC_OPS, HEADER_PARAMS, isCalc, calcWouldCycle } from './measure-derived.js';
import { bindF0Suggestion } from './measure-f0-editor.js';
import { settingsPatch, settingsMarkup, bindMeasureSettings } from './measure-settings.js';
import { sameUnit } from './zoom.js';
import { addChoiceDescriptions } from './editor-choices.js';
import { measureDescriptions, descriptionStrings } from './editor-descriptions.js';

export const I18N = {
  en: {
    ...descriptionStrings(measureDescriptions, 'measure.description.', 0),
    'measure.group.samples': 'Samples',
    'measure.group.edges': 'Levels and timing',
    'measure.group.pairs': 'Two sources',
    'measure.group.histogram': 'Histogram',
    'measure.group.other': 'Other measurements',
    'measure.calc.param': 'Math on parameters',
    'measure.calc.first': 'First parameter',
    'measure.calc.operator': 'Operation',
    'measure.calc.second': 'Second parameter',
    'measure.calc.op.add': 'Add (+)',
    'measure.calc.op.sub': 'Subtract (−)',
    'measure.calc.op.mul': 'Multiply (×)',
    'measure.calc.op.div': 'Divide (÷)',
    'measure.calc.choose': 'Choose two parameter slots.',
    'measure.calc.chooseOperand': 'Choose a parameter slot',
    'measure.calc.wouldCycle': '{slot} would depend on itself.',
    'measure.param.dur': 'Duration of acquisition',
    'measure.param.dtrig': 'Delta trigger time',
    'measure.thd.suggest': 'Suggest f0',
    'measure.thd.stop': 'Stop',
    'measure.thd.suggesting': 'Looking for the fundamental…',
    'measure.thd.suggested': 'Suggested f0: {f0}',
    'measure.thd.use': 'Use',
    'measure.thd.useHint': 'Put the suggestion in the f0 field. Apply saves the change.',
    'measure.thd.suggest.ambiguous': 'No clear fundamental. Enter f0 yourself.',
    'measure.thd.suggest.too-few-cycles': 'The range is too short to find the fundamental.',
    'measure.thd.suggest.no-peak': 'No tone stands out of the noise.',
    'measure.thd.suggest.near-nyquist': 'The strongest tone is too close to the Nyquist frequency. Enter f0 yourself.',
    'measure.thd.suggest.too-short': 'The range has too few samples to search.',
    'measure.thd.suggest.partial-data': 'The range has samples that are not valid. Enter f0 yourself.',
    'measure.thd.suggest.unavailable': 'No suggestion for this source.',
    'measure.thd.other': 'No suggestion: {detail}',
    'measure.stats': 'Statistics (mean, min, max, sdev, num)',
    'measure.add': 'Add measurement',
    'measure.addFull': 'All {max} slots are in use.',
    'measure.editTitle': 'Measurement {slot}',
    'measure.param': 'Parameter',
    'measure.chooseParam': 'Choose a parameter',
    'measure.keepImported': '{engine} (not computed)',
    'measure.source': 'Source',
    'measure.chooseSource': 'Choose a source',
    'measure.notInNotebook': '{name} (not in this notebook)',
    'measure.range.window': 'Current window of the source',
    'measure.range.fixed': 'Fixed range',
    'measure.range.start': 'Start',
    'measure.range.end': 'End',
    'measure.segment': 'Segments',
    'measure.segment.all': 'All saved segments (value: last segment)',
    'measure.segment.one': 'One segment',
    'measure.segment.number': 'Segment number',
    'measure.segment.of': 'of {count}',
    'measure.thd.legend': 'Harmonic distortion (THD)',
    'measure.thd.f0': 'Fundamental frequency',
    'measure.thd.window': 'Window function',
    'measure.thd.window.hann': 'Hann',
    'measure.thd.window.rectangular': 'Rectangular (whole cycles only)',
    'measure.thd.hint': 'The frequency is used as entered. A warning appears when the spectral peak is more than one bin away or the range holds fewer than four cycles.',
    'measure.remove': 'Remove',
    'measure.invalidParam': 'Choose a parameter.',
    'measure.invalidSource': 'Choose a source.',
    'measure.invalidRange': 'Enter a start before the end, e.g. -1m and 1m.',
    'measure.unitWait': 'Reading {name}… Apply again in a moment.',
    'measure.invalidFrequency': 'Enter a frequency above zero, e.g. 50 or 1.2k.',
    'measure.invalidSegment': 'Enter a segment number from 1 to {count}.',
    'measure.invalidSegmentAny': 'Enter a segment number of 1 or more.',
    'measure.param.max': 'Maximum',
    'measure.param.min': 'Minimum',
    'measure.param.peakToPeak': 'Peak to peak',
    'measure.param.mean': 'Mean',
    'measure.param.rms': 'Root mean square',
    'measure.param.sdev': 'Standard deviation',
    'measure.param.area': 'Area',
    'measure.param.numPoints': 'Number of points',
    'measure.param.first': 'First value',
    'measure.param.last': 'Last value',
    'measure.param.xMax': 'Position of the maximum',
    'measure.param.xMin': 'Position of the minimum',
    'measure.param.top': 'Top',
    'measure.param.base': 'Base',
    'measure.param.amplitude': 'Amplitude',
    'measure.param.overshootPlus': 'Positive overshoot',
    'measure.param.overshootMinus': 'Negative overshoot',
    'measure.param.period': 'Period',
    'measure.param.frequency': 'Frequency',
    'measure.param.halfPeriod': 'Half period',
    'measure.param.width': 'Width',
    'measure.param.widthN': 'Negative pulse width',
    'measure.param.duty': 'Duty cycle',
    'measure.param.rise': 'Rise time (10–90 %)',
    'measure.param.fall': 'Fall time (90–10 %)',
    'measure.param.rise20To80': 'Rise time (20–80 %)',
    'measure.param.fall80To20': 'Fall time (80–20 %)',
    'measure.param.delay': 'Delay',
    'measure.param.timeAtLevel': 'Time at level',
    'measure.param.edgeAtLevel': 'Edges at level',
    'measure.param.cycles': 'Cycles',
    'measure.param.periodAtLevel': 'Period at level',
    'measure.param.freqAtLevel': 'Frequency at level',
    'measure.param.dutyAtLevel': 'Duty cycle at level',
    'measure.param.widthAtLevel': 'Width at level',
    'measure.param.skew': "Skew",
    'measure.param.phase': "Phase difference",
    'measure.param.dtimeAtLevel': "Time difference at level",
    'measure.param.setup': "Setup time",
    'measure.param.hold': "Hold time",
    'measure.param.hmean': "Histogram mean",
    'measure.param.hmedian': "Histogram median",
    'measure.param.hrms': "Histogram RMS",
    'measure.param.sigma': "Histogram standard deviation",
    'measure.param.low': "Lowest occupied bin edge",
    'measure.param.high': "Highest occupied bin edge",
    'measure.param.range': "Histogram range",
    'measure.param.totp': "Total population",
    'measure.param.maxp': "Maximum bin population",
    'measure.param.mode': "Histogram mode",
    'measure.param.popatx': "Population at position",
    'measure.param.pctl': "Percentile",
    'measure.param.pks': "Number of peaks",
    'measure.param.xapk': "Position of ranked peak",
    'measure.param.fwhm': "Full width at half maximum",
    'measure.param.fwxx': "Full width at percentage of peak",
    'measure.param.hbase': "Histogram base level",
    'measure.param.htop': "Histogram top level",
    'measure.param.hampl': "Histogram amplitude",
    'measure.param.thd': 'Total harmonic distortion',
  },
  ko: {
    ...descriptionStrings(measureDescriptions, 'measure.description.', 1),
    'measure.group.samples': '샘플',
    'measure.group.edges': '레벨과 타이밍',
    'measure.group.pairs': '두 소스',
    'measure.group.histogram': '히스토그램',
    'measure.group.other': '기타 측정',
    'measure.calc.param': '파라미터 연산',
    'measure.calc.first': '첫째 파라미터',
    'measure.calc.operator': '연산',
    'measure.calc.second': '둘째 파라미터',
    'measure.calc.op.add': '더하기(+)',
    'measure.calc.op.sub': '빼기(−)',
    'measure.calc.op.mul': '곱하기(×)',
    'measure.calc.op.div': '나누기(÷)',
    'measure.calc.choose': '파라미터 슬롯 두 개를 선택하세요.',
    'measure.calc.chooseOperand': '파라미터 슬롯 선택',
    'measure.calc.wouldCycle': '{slot} 값이 자기 자신을 참조하게 됩니다.',
    'measure.param.dur': '획득 길이',
    'measure.param.dtrig': '트리거 시간 간격',
    'measure.thd.suggest': 'f0 제안',
    'measure.thd.stop': '중지',
    'measure.thd.suggesting': '기본파를 찾는 중…',
    'measure.thd.suggested': '제안 f0: {f0}',
    'measure.thd.use': '사용',
    'measure.thd.useHint': '제안값을 f0 입력란에 넣습니다. 적용해야 바뀝니다.',
    'measure.thd.suggest.ambiguous': '기본파가 분명하지 않습니다. f0를 직접 입력하세요.',
    'measure.thd.suggest.too-few-cycles': '범위가 짧아 기본파를 찾을 수 없습니다.',
    'measure.thd.suggest.no-peak': '잡음보다 뚜렷한 성분이 없습니다.',
    'measure.thd.suggest.near-nyquist': '가장 강한 성분이 나이퀴스트 주파수에 너무 가깝습니다. f0를 직접 입력하세요.',
    'measure.thd.suggest.too-short': '범위의 샘플이 너무 적어 찾을 수 없습니다.',
    'measure.thd.suggest.partial-data': '범위에 유효하지 않은 샘플이 있습니다. f0를 직접 입력하세요.',
    'measure.thd.suggest.unavailable': '이 소스에서는 제안할 수 없습니다.',
    'measure.thd.other': '제안 없음: {detail}',
    'measure.stats': '통계(평균, 최솟값, 최댓값, 표준편차, 개수)',
    'measure.add': '측정 추가',
    'measure.addFull': '슬롯 {max}개를 모두 쓰고 있습니다.',
    'measure.editTitle': '측정 {slot}',
    'measure.param': '파라미터',
    'measure.chooseParam': '파라미터 선택',
    'measure.keepImported': '{engine}(계산하지 않음)',
    'measure.source': '소스',
    'measure.chooseSource': '소스 선택',
    'measure.notInNotebook': '{name}(이 노트북에 없음)',
    'measure.range.window': '소스의 현재 표시 범위',
    'measure.range.fixed': '고정 범위',
    'measure.range.start': '시작',
    'measure.range.end': '끝',
    'measure.segment': '세그먼트',
    'measure.segment.all': '저장된 세그먼트 전체(value: 마지막 세그먼트)',
    'measure.segment.one': '세그먼트 하나',
    'measure.segment.number': '세그먼트 번호',
    'measure.segment.of': '(전체 {count}개)',
    'measure.thd.legend': '고조파 왜곡(THD)',
    'measure.thd.f0': '기본파 주파수',
    'measure.thd.window': '창 함수',
    'measure.thd.window.hann': 'Hann',
    'measure.thd.window.rectangular': '직사각(정수 주기만)',
    'measure.thd.hint': '입력한 주파수를 그대로 씁니다. 스펙트럼 피크가 1빈보다 멀리 있거나 범위의 주기가 네 개보다 적으면 경고합니다.',
    'measure.remove': '삭제',
    'measure.invalidParam': '파라미터를 고르세요.',
    'measure.invalidSource': '소스를 고르세요.',
    'measure.invalidRange': '끝보다 앞선 시작을 입력하세요. 예: -1m, 1m',
    'measure.unitWait': '{name} 읽는 중… 잠시 뒤 다시 적용하세요.',
    'measure.invalidFrequency': '0보다 큰 주파수를 입력하세요. 예: 50, 1.2k',
    'measure.invalidSegment': '1부터 {count}까지의 세그먼트 번호를 입력하세요.',
    'measure.invalidSegmentAny': '1 이상의 세그먼트 번호를 입력하세요.',
    'measure.param.max': '최댓값',
    'measure.param.min': '최솟값',
    'measure.param.peakToPeak': '피크 간',
    'measure.param.mean': '평균',
    'measure.param.rms': '제곱평균제곱근',
    'measure.param.sdev': '표준편차',
    'measure.param.area': '면적',
    'measure.param.numPoints': '샘플 수',
    'measure.param.first': '첫 값',
    'measure.param.last': '마지막 값',
    'measure.param.xMax': '최댓값 위치',
    'measure.param.xMin': '최솟값 위치',
    'measure.param.top': 'Top',
    'measure.param.base': 'Base',
    'measure.param.amplitude': '진폭',
    'measure.param.overshootPlus': '양의 오버슈트',
    'measure.param.overshootMinus': '음의 오버슈트',
    'measure.param.period': '주기',
    'measure.param.frequency': '주파수',
    'measure.param.halfPeriod': '반주기',
    'measure.param.width': '펄스 폭',
    'measure.param.widthN': '음의 펄스 폭',
    'measure.param.duty': '듀티 사이클',
    'measure.param.rise': '상승 시간(10–90 %)',
    'measure.param.fall': '하강 시간(90–10 %)',
    'measure.param.rise20To80': '상승 시간(20–80 %)',
    'measure.param.fall80To20': '하강 시간(80–20 %)',
    'measure.param.delay': '지연',
    'measure.param.timeAtLevel': '레벨 교차 시간',
    'measure.param.edgeAtLevel': '레벨 교차 에지 수',
    'measure.param.cycles': '주기 수',
    'measure.param.periodAtLevel': '레벨 기준 주기',
    'measure.param.freqAtLevel': '레벨 기준 주파수',
    'measure.param.dutyAtLevel': '레벨 기준 듀티 사이클',
    'measure.param.widthAtLevel': '레벨 기준 펄스 폭',
    'measure.param.skew': "스큐",
    'measure.param.phase': "위상차",
    'measure.param.dtimeAtLevel': "레벨 기준 시간차",
    'measure.param.setup': "셋업 시간",
    'measure.param.hold': "홀드 시간",
    'measure.param.hmean': "히스토그램 평균",
    'measure.param.hmedian': "히스토그램 중앙값",
    'measure.param.hrms': "히스토그램 제곱평균제곱근",
    'measure.param.sigma': "히스토그램 표준편차",
    'measure.param.low': "값이 있는 최저 빈의 경계",
    'measure.param.high': "값이 있는 최고 빈의 경계",
    'measure.param.range': "히스토그램 범위",
    'measure.param.totp': "전체 빈도",
    'measure.param.maxp': "최대 빈도",
    'measure.param.mode': "히스토그램 최빈값",
    'measure.param.popatx': "지정 위치의 빈도",
    'measure.param.pctl': "백분위수",
    'measure.param.pks': "봉우리 수",
    'measure.param.xapk': "순위로 고른 봉우리 위치",
    'measure.param.fwhm': "반치폭",
    'measure.param.fwxx': "최댓값 대비 퍼센트 기준 폭",
    'measure.param.hbase': "히스토그램 Base 레벨",
    'measure.param.htop': "히스토그램 Top 레벨",
    'measure.param.hampl': "히스토그램 진폭",
    'measure.param.thd': '총 고조파 왜곡',
  },
};

export const KEEP = '__keep';

export function bindCalcValidation(form, t, slot) {
  const { calcA, calcB } = form.elements;
  const apply = form.querySelector('[data-act="apply"]');
  const errorLine = form.querySelector('.trace-editor-error');
  let shown = false;
  return (cycle) => {
    apply.disabled = cycle;
    if (cycle) {
      if (!shown) showError(form, calcA, t('measure.calc.wouldCycle', { slot }));
      for (const field of [calcA, calcB]) {
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-describedby', errorLine.id);
      }
    } else if (shown) {
      errorLine.hidden = true;
      for (const field of [calcA, calcB]) {
        field.removeAttribute('aria-invalid');
        field.removeAttribute('aria-describedby');
      }
    }
    shown = cycle;
    return cycle;
  };
}

export function editorPatch(f, ctx) {
  const error = (key, field, vars) => ({ error: { field, key, vars } });
  const { param, source } = f;
  if (param === KEEP) return { patch: null };
  if (!EDIT_PARAMS.includes(param)) return error('measure.invalidParam', 'param');
  if (param === 'calc') {
    const calc = { op: f.calcOp, a: f.calcA, b: f.calcB };
    if (!isCalc(calc)) return error('measure.calc.choose', 'calcA');
    if (calcWouldCycle(ctx.operands ?? [], ctx.slot, calc)) return error('measure.calc.wouldCycle', 'calcA', { slot: ctx.slot });
    return { patch: { param, source: null, calc } };
  }
  if (!source) return error('measure.invalidSource', 'source');
  if (Object.hasOwn(HEADER_PARAMS, param)) return { patch: { param, source } };

  const quantity = (key, unit) => fieldValue(f[key], ctx.shown?.[key], ctx.exact?.[key], (s) => parseQuantity(s, unit));
  let range = f.range === 'record' ? { mode: 'record' } : WINDOW;
  if (f.range === 'fixed') {
    if (ctx.sourceError) return error(ctx.sourceError, 'source', { name: source });
    if (ctx.unit == null) return error('measure.unitWait', 'start', { name: source });
    const tStart = quantity('start', ctx.unit), tEnd = quantity('end', ctx.unit);
    if (!Number.isFinite(tStart) || !Number.isFinite(tEnd) || tEnd <= tStart) return error('measure.invalidRange', 'start');
    range = { mode: 'fixed', tStart, tEnd, unit: ctx.unit };
  }

  let segment = 'all';
  if (ctx.segments !== 1 && f.segmentMode === 'one') {
    const n = Number(f.segment.trim());
    if (!Number.isSafeInteger(n) || n < 1 || (ctx.segments != null && n > ctx.segments)) {
      return ctx.segments == null ? error('measure.invalidSegmentAny', 'segment')
        : error('measure.invalidSegment', 'segment', { count: ctx.segments });
    }
    segment = n - 1;
  }

  let thd = null;
  if (param === 'thd') {
    const frequency = quantity('f0', 'Hz');
    if (!Number.isFinite(frequency) || frequency <= 0) return error('measure.invalidFrequency', 'f0');
    thd = { frequency, window: THD_WINDOWS.includes(f.thdWindow) ? f.thdWindow : 'hann', f0From: f0From(f.f0From) };
  }
  const extra = settingsPatch(f, ctx);
  return extra.error ? extra : { patch: { param, source, range, segment, thd, ...extra.patch } };
}

export function thdSuggestionRange(fields, ctx, boundsUnit) {
  // A saved fixed range can be parsed while the source header is still loading.
  const { patch } = editorPatch({ ...fields, f0: '1' }, { ...ctx, unit: ctx.unit ?? boundsUnit });
  if (!patch?.range) return null;
  const { range, segment } = patch;
  const window = range.mode === 'record' ? null : range.mode === 'fixed' ? range : undefined;
  return { window, segment };
}

export function openMeasureEditor(o) {
  const { t, record } = o, doc = o.container.ownerDocument;
  const form = doc.createElement('form');
  form.className = 'trace-editor measure-editor';
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-label', t('measure.editTitle', { slot: o.slot }));
  form.noValidate = true;
  const radio = (name, value, label) =>
    `<label class="trace-editor-check"><input type="radio" name="${name}" value="${value}"><span>${label}</span></label>`;
  const textField = (name, label) =>
    `<label><span>${label}</span><input name="${name}" type="text" inputmode="decimal" autocomplete="off"><span class="measure-unit"></span></label>`;
  form.innerHTML = `
    <p class="trace-editor-title"></p>
    <label><span>${t('measure.param')}</span><select name="param"></select></label>
    <label><span>${t('measure.source')}</span><select name="source"></select></label>
    <fieldset class="measure-calc" hidden><legend>${t('measure.calc.param')}</legend>
      <label><span>${t('measure.calc.first')}</span><select name="calcA" data-calc="a"></select></label>
      <label><span>${t('measure.calc.operator')}</span><select name="calcOp" data-calc="op"></select></label>
      <label><span>${t('measure.calc.second')}</span><select name="calcB" data-calc="b"></select></label>
    </fieldset>
    ${settingsMarkup(t, textField)}
    <fieldset class="measure-range"><legend>${t('export.range')}</legend>
      ${radio('range', 'window', t('measure.range.window'))}
      ${radio('range', 'record', t('measure.range.full'))}
      ${radio('range', 'fixed', t('measure.range.fixed'))}
      <div class="measure-fixed">
        ${textField('start', t('measure.range.start'))}
        ${textField('end', t('measure.range.end'))}
      </div>
    </fieldset>
    <fieldset class="measure-segment"><legend>${t('measure.segment')}</legend>
      ${radio('segmentMode', 'all', t('measure.segment.all'))}
      <div class="measure-one">
        ${radio('segmentMode', 'one', t('measure.segment.one'))}
        <input name="segment" type="text" inputmode="numeric" autocomplete="off">
        <span class="measure-of"></span>
      </div>
    </fieldset>
    <fieldset class="measure-thd"><legend>${t('measure.thd.legend')}</legend>
      <label><span>${t('measure.thd.f0')}</span>
        <input name="f0" type="text" inputmode="decimal" autocomplete="off" list="measure-f0-list">
        <span class="measure-unit">Hz</span>
      </label>
      <button type="button" data-act="suggest-f0">${t('measure.thd.suggest')}</button>
      <output class="measure-f0-suggestion" aria-live="polite"></output>
      <button type="button" data-act="use-f0" title="${t('measure.thd.useHint')}" hidden>${t('measure.thd.use')}</button>
      <datalist id="measure-f0-list"><option value="50"></option><option value="60"></option></datalist>
      <label><span>${t('measure.thd.window')}</span><select name="thdWindow"></select></label>
      <p class="trace-editor-hint">${t('measure.thd.hint')}</p>
    </fieldset>
    <p class="trace-editor-error" role="alert" hidden></p>
    <div class="trace-editor-actions">
      <button type="button" class="trace-editor-delete" data-act="delete" hidden>${t('measure.remove')}</button>
      <button type="button" data-act="cancel">${t('trace.cancel')}</button>
      <button type="submit" class="primary" data-act="apply">${t('trace.apply')}</button>
    </div>`;
  form.querySelector('.trace-editor-title').textContent = o.slot;
  const f = form.elements, names = o.sources.map((s) => s.name);
  const addOption = (select, value, label) => {
    const opt = doc.createElement('option');
    opt.value = value;
    opt.textContent = label;
    select.append(opt);
  };
  const empty = !record || record.kind === 'empty', imported = record?.kind === 'other';
  if (empty) addOption(f.param, '', t('measure.chooseParam'));
  if (imported) addOption(f.param, KEEP, t('measure.keepImported', { engine: record.engine ?? record.mnemonic }));
  for (const [id, params] of Object.entries(EDIT_PARAM_GROUPS)) {
    const group = doc.createElement('optgroup');
    group.label = t(`measure.group.${id}`);
    for (const param of params) addOption(group, param,
      param === 'calc' ? t('measure.calc.param') : `${MNEMONIC[param]} — ${t(`measure.param.${param}`)}`);
    f.param.append(group);
  }
  const initialCalc = Object.hasOwn(CALC_OPS, o.initialCalcOp) ? o.initialCalcOp : null;
  f.param.value = initialCalc ? 'calc' : imported ? KEEP : record?.param ?? '';
  const operands = o.operands ?? [], choices = operands.filter((c) => c.slot !== o.slot && c.kind !== 'empty');
  for (const option of f.param.options) if (option.value === 'calc') option.disabled = !choices.length && !record?.calc;
  addChoiceDescriptions(f.param, {
    browse: t('trace.browseDescriptions'),
    describe(param, disabled) {
      const description = t(`measure.description.${param === KEEP ? 'imported' : param}`);
      return param === 'calc' && disabled ? `${description} ${t('measure.description.calcUnavailable')}` : description;
    },
  });
  for (const [select, operand] of [[f.calcA, record?.calc?.a], [f.calcB, record?.calc?.b]]) {
    if (initialCalc) addOption(select, '', t('measure.calc.chooseOperand'));
    for (const c of choices) addOption(select, c.slot, headText(c, o.display));
    if (operand && !choices.some((c) => c.slot === operand)) addOption(select, operand, operand);
  }
  for (const op of Object.keys(CALC_OPS)) addOption(f.calcOp, op, t(`measure.calc.op.${op}`));
  f.calcA.value = initialCalc ? '' : record?.calc?.a ?? choices[0]?.slot ?? '';
  f.calcOp.value = initialCalc ?? record?.calc?.op ?? 'add';
  f.calcB.value = initialCalc ? '' : record?.calc?.b ?? choices[1]?.slot ?? f.calcA.value;

  const resolved = resolveSource(record?.source, names);
  if (record?.source && !resolved) addOption(f.source, record.source, t('measure.notInNotebook', { name: record.source }));
  else if (!record?.source) addOption(f.source, '', t('measure.chooseSource'));
  for (const { name, label } of o.sources) addOption(f.source, name, label);
  const initialSource = empty && names.includes(o.initialSource) ? o.initialSource : null;
  f.source.value = initialSource ?? resolved ?? record?.source ?? (empty ? names[0] : '') ?? '';

  const resolved2 = resolveSource(record?.source2, names);
  const extra = bindMeasureSettings(form, o, resolved2, addOption);
  const fixed = form.querySelector('.measure-fixed');
  const range = form.querySelector('.measure-range'), segments = form.querySelector('.measure-segment');
  const thd = form.querySelector('.measure-thd'), of = form.querySelector('.measure-of');
  const calc = form.querySelector('.measure-calc'), validateCalc = bindCalcValidation(form, t, o.slot);
  const unitLabels = fixed.querySelectorAll('.measure-unit');
  f.range.value = record?.range.mode ?? 'window';
  f.segment.setAttribute('aria-label', t('measure.segment.number'));
  f.segmentMode.value = Number.isInteger(record?.segment) ? 'one' : 'all';
  f.segment.value = f.segmentMode.value === 'one' ? String(record.segment + 1) : '';
  for (const id of THD_WINDOWS) addOption(f.thdWindow, id, t(`measure.thd.window.${id}`));
  f.thdWindow.value = record?.thd?.window ?? 'hann';

  const shown = {}, exact = {};
  const showNumber = (field, value) => {
    exact[field] = value;
    f[field].value = shown[field] = formatSINumber(value);
  };
  const showBounds = (w) => { showNumber('start', w?.tStart); showNumber('end', w?.tEnd); };
  let boundsUnit = record?.range.mode === 'fixed' ? record.range.unit : null;
  let prefillBounds = false;
  if (boundsUnit !== null) showBounds(record.range);
  showNumber('f0', record?.thd?.frequency);
  const fields = () => Object.fromEntries(['param', 'source', 'range', 'start', 'end', 'segmentMode', 'segment', 'f0', 'thdWindow',
    'calcA', 'calcOp', 'calcB'].map((key) => [key, f[key].value]));
  const formula = () => ({ a: f.calcA.value, b: f.calcB.value, op: f.calcOp.value });
  let cycleError = false;

  function refresh() {
    const source = f.source.value, known = names.includes(source);
    const unit = known ? o.unitOf(source) : null, count = known ? o.segmentsOf(source) : null;
    const param = f.param.value, keep = param === KEEP, header = Object.hasOwn(HEADER_PARAMS, param);
    const arithmetic = param === 'calc';
    f.source.closest('label').hidden = arithmetic;
    f.source.disabled = keep || arithmetic;
    range.hidden = arithmetic || header;
    range.disabled = segments.disabled = keep || range.hidden;
    calc.hidden = !arithmetic;
    calc.disabled = !arithmetic;
    fixed.hidden = f.range.value !== 'fixed';
    segments.hidden = range.hidden || count === 1;
    thd.hidden = param !== 'thd';
    thd.disabled = thd.hidden;
    const draft = formula();
    cycleError = validateCalc(arithmetic && isCalc(draft) && calcWouldCycle(operands, o.slot, draft));
    for (const el of unitLabels) if (el.textContent !== (unit ?? '…')) el.textContent = unit ?? '…';
    const countText = count == null ? '' : t('measure.segment.of', { count });
    if (of.textContent !== countText) of.textContent = countText;
    if (unit !== null) {
      if (boundsUnit !== null && !sameUnit(boundsUnit, unit)) showBounds(null);
      boundsUnit = unit;
      if (prefillBounds && !fixed.hidden && !f.start.value && !f.end.value) showBounds(o.windowOf(source));
      prefillBounds = false;
    }
    const sourceError = !known ? 'compute.status.missing-source'
      : unit === null && o.headerFailed(source) ? 'compute.status.read-failed' : null;
    return { unit, segments: count, shown, exact, sourceError, operands, slot: o.slot, ...extra.refresh(source, count) };
  }
  const suggestion = bindF0Suggestion(form, { t, record, onUse() { delete shown.f0; delete exact.f0; }, async request(options) {
    if (f.param.value !== 'thd' || !names.includes(f.source.value) || !o.suggestF0) return { status: 'unavailable' };
    const range = thdSuggestionRange(fields(), refresh(), boundsUnit);
    return range ? o.suggestF0(f.source.value, { ...options, ...range }) : { status: 'unavailable' };
  } });
  function autoSuggest() {
    if (f.param.value === 'thd' && names.includes(f.source.value)) void suggestion.start(true);
  }
  form.addEventListener('change', (e) => {
    const name = e.target.name;
    if (name === 'range') prefillBounds = f.range.value === 'fixed' && !f.start.value && !f.end.value;
    refresh();
    if (name === 'source') { suggestion.sourceChanged(); suggestion.stop(); autoSuggest(); }
    if (name === 'param') {
      suggestion.stop();
      if (!f.f0.value.trim()) autoSuggest();
    }
    if (name === 'range' || name === 'segmentMode') suggestion.stop();
  });
  f.segment.addEventListener('input', () => { f.segmentMode.value = 'one'; suggestion.stop(); });
  for (const field of [f.start, f.end]) field.addEventListener('input', suggestion.stop);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const ctx = refresh();
    if (cycleError) return;
    const { patch, error } = editorPatch({ ...fields(), ...extra.fields(), f0From: suggestion.from() }, ctx);
    if (error) { showError(form, f[error.field], t(error.key, error.vars)); return; }
    if (patch && resolved && patch.source === resolved) {
      patch.source = record.source;
      if (patch.range?.mode === 'fixed' && record.range.mode === 'fixed' && sameUnit(patch.range.unit, record.range.unit)) {
        patch.range.unit = record.range.unit;
      }
    }
    if (patch && patch.source2 === resolved2 && resolved2) patch.source2 = record.source2;
    handle.close();
    if (patch) o.onApply(patch);
  });
  const remove = form.querySelector('[data-act="delete"]');
  if (o.onRemove) {
    remove.hidden = false;
    remove.addEventListener('click', () => { handle.close(); o.onRemove(); });
  }
  refresh();
  const handle = mountPopover({ ...o, onClosed() { suggestion.stop(); o.onClosed?.(); } },
    form, f.param, { kind: 'measure', slot: o.slot, refresh });
  if (!f.f0.value.trim()) autoSuggest();
  return handle;
}

export function openMeasureSetup(o) {
  const { t } = o, form = o.container.ownerDocument.createElement('form');
  form.className = 'trace-editor measure-setup';
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-label', t('measure.setupTitle'));
  form.innerHTML = `
    <p class="trace-editor-title">Measure</p>
    <label class="trace-editor-check"><input type="checkbox" name="stats"><span>${t('measure.stats')}</span></label>
    <button type="button" data-act="add">${t('measure.add')}</button>
    <p class="trace-editor-hint" hidden>${t('measure.addFull', { max: o.max })}</p>`;
  const stats = form.elements.stats, add = form.querySelector('[data-act="add"]');
  stats.checked = o.stats;
  add.disabled = !o.canAdd;
  form.querySelector('.trace-editor-hint').hidden = o.canAdd;
  stats.addEventListener('change', () => o.onStats(stats.checked));
  form.addEventListener('submit', (e) => e.preventDefault());
  add.addEventListener('click', () => { handle.close({ restoreFocus: false }); o.onAdd(); });
  const handle = mountPopover(o, form, stats, { kind: 'measureSetup' });
  return handle;
}
