// Measure table: the editable P slots, laid out
// as on the instrument's screen (HDO4000 manual p. 53, WaveSurfer 4000HD manual p. 61): a label
// column (Measure, value, the statistics, status), then one right-aligned column per slot.
//
// Everything above createMeasureTable is DOM-free (tests run in Node and JavaScriptCore). The view
// reaches the document only through its host element. Read-only: nothing here edits Setup.lss.

import { formatSI, formatStep } from './descriptors.js';
import { BUDGET_KEY, EDGE_CAP_KEY, BIN_CAP_KEY } from './compute-jobs.js';
import { CompensatedSum, relativeTo, I18N as CORE_I18N } from './measure.js';
import { blockPlan, checkAborted, readBlocks, codesToValues, windowSampleBounds } from './range-decode.js';
import { isFcName } from './fc-model.js';
import { MEASURE_ENGINES } from './lss-defs.js';
import { combineUnits } from './functions.js';
import { horizontalUnit, sameUnit } from './zoom.js';
import { decimalBytes, withUnit } from './format.js';
import { PAIR_PARAMS, PAIR_SLOT, PAIR_CODES, pairInput, pairSummary, pairSummaryCache, pairSegmentMetrics, formatDegrees, timeSource,
  I18N as PAIRS_I18N } from './measure-pairs.js';
import { HISTOGRAM_PARAMS, HISTOGRAM_CODES, isHistogramSource, histogramParameter, histogramSummary as summarizeHistogram, histogramSummaryCache,
  I18N as HISTOGRAM_I18N } from './histogram-params.js';
import { AT_LEVEL, I18N as PARAMS_I18N } from './measure-params.js';
import { I18N as EVENTS_I18N } from './fc-events.js';
import { createMeasureMenus, eventMenuState } from './measure-menu.js';
import { bindMeasureDrag } from './measure-drag.js';
import { histiconPath } from './histicon.js';
import { calcInputs, calcText, evaluateCalcs, headerSummary, isCalc, sameAcquisition, segmentValues } from './measure-derived.js';
import { MNEMONIC, EDGE_PARAMS, MEASURE_PROFILES, MAX_COLUMNS, WINDOW, kindOf, emptySlot, createSlotState, columnsOf, nextFree, slotsUsing,
  writtenSources, serializeMeasure, slotFromEntry } from './measure-slots.js';

export { EDGE_PARAMS, MAX_COLUMNS };

export const I18N = {
  en: {
    'measure.button': 'Measure',
    'measure.turnOn': 'Turn the measure table on',
    'measure.turnOff': 'Turn the measure table off',
    'measure.table': 'Measurements',
    'measure.about': "P slots from Setup.lss, each measured over its source's current window unless the note gives the column other settings. Each column is one slot; its rows are the value, the statistics and the status.",
    'measure.aboutOwn': "Measurement slots, each measured over its source's current window unless the note gives the column other settings. Each column is one slot; its rows are the value, the statistics and the status.",
    'measure.settings': 'Column settings: {list}.',
    'measure.range.full': 'Full record',
    'measure.range.rectangular': 'Rectangular',
    'measure.range.fixedShort': '{start} to {end}',
    'measure.range.segmentShort': 'Segment {n}',
    'measure.setupTitle': 'Measure setup',
    'measure.emptyName': '{slot}: empty, add a measurement',
    'measure.live.computing': '{column}: computing…',
    'measure.live.removed': '{slot} removed',
    'measure.gateIgnored': 'The Setup.lss measure gate is not applied.',
    'measure.status.flat': 'No pulse: top and base cannot be found',
    'measure.status.no-edges': 'No edge in range',
    'measure.status.one-edge': 'Only one edge in range',
    'measure.status.too-few-cycles': 'No whole cycle in range',
    'measure.status.no-pulses': 'No whole pulse in range',
    'measure.status.incomplete-transition': 'No complete transition in range',
    'measure.status.whole-range': 'No whole cycle: computed over the whole range',
    'measure.rulesLabel': 'Measurement rules',
    'measure.profile.hdo': 'HDO',
    'measure.profile.wavesurfer': 'WaveSurfer',
    'measure.rules.hdo': "HDO rules: cycles and Width start on the first edge's slope. On a time axis, RMS and Sdev use up to 100 whole cycles from the first 50 % crossing.",
    'measure.rules.wavesurfer': 'WaveSurfer rules: cycles and Width start on a rising edge; Width, WidthN and Duty use a 22 % hysteresis band; RMS and Sdev use the whole range.',
    'measure.levelPct': '@level parameters use the {pct} % level between Base and Top (Setup.lss measure level).',
    'measure.histicon': '{slot} histicon: {num} values from {lo} to {hi}',
    'measure.histiconEmpty': '{slot} histicon: no values',
    'measure.segments': 'Sources with several segments: value is the last segment; mean, min, max, sdev and num cover all saved segments.',
    'measure.segmentsValue': 'Sources with several segments: value is the last segment.',
    'measure.guess': 'Unconfirmed measurement names: {slots}.',
    'measure.capped': 'Showing {shown} of {total} slots.',
    'measure.status.dur-zero': 'The file stores a zero duration. The instrument fills it only for sequence, RIS and averaged acquisitions.',
    'measure.status.header-bad': 'The file header has no valid {field}.',
    'measure.status.needs-sequence': 'Needs a sequence of two or more segments.',
    'measure.status.trigger-times': 'The segment trigger times in the file are incomplete.',
    'measure.status.no-header': 'Needs the file header of a saved waveform.',
    'measure.headerNote': 'dur and dtrig are read from the file header and ignore the range. O‘ahu interprets dtrig as the time between successive segment triggers (unconfirmed). Its statistics cover those intervals.',
    'measure.status.calc-cycle': 'Circular reference: {path}',
    'measure.status.calc-input': 'No value from {slot}',
    'measure.status.calc-input-warning': 'Uses {slot}, which has a warning',
    'measure.status.calc-unit-mismatch': 'Units differ: {a} and {b}',
    'measure.status.calc-div-zero': 'Division by zero: {slot} is zero',
    'measure.status.calc-unpaired': 'Statistics need both inputs from the same acquisition',
    'measure.calc.noUnit': 'no unit',
    'measure.calcNote': 'Math on parameters combines the values of two P slots. For sequences of one acquisition, the statistics combine them segment by segment.',
    'measure.status.ok': 'Valid value',
    'measure.status.not-computed': 'Not computed',
    'measure.status.last-segment-empty': 'The last segment has no samples in range',
    'measure.status.no-source': 'Choose a source',
    'measure.status.thd-f0': 'Enter the fundamental frequency',
    'measure.status.no-segment': '{name} has no segment {segment}',
    'measure.status.range-unit': "The fixed range is in {unit}, not in the source's unit",
    'measure.status.range-unitless': 'A unitless fixed range requires a unitless source',
    'measure.thd.status.time-axis': 'THD requires a time axis',
    'measure.thd.status.no-harmonics': 'No harmonic below Nyquist',
    'measure.thd.status.too-few-cycles': 'Less than one cycle of the fundamental in range',
    'measure.thd.status.no-fundamental': 'No fundamental at the entered frequency',
    'measure.thd.status.non-coherent': 'Rectangular needs a whole number of cycles in range',
    // Shared with the Fc boxes later (plan2-review §3).
    'compute.status.computing': 'Computing…',
    'compute.status.waiting': 'Reading {name}…',
    'compute.status.missing-source': 'Source not in this notebook: {name}',
    'compute.status.read-failed': 'Could not read {name}',
    'compute.status.no-range': 'No range to measure',
    'compute.status.no-data': 'No samples in range',
    'compute.status.insufficient-data': 'Not enough samples in range',
    'compute.status.partial-data': 'Some samples are not valid',
    'compute.status.clipped': 'Includes clipped samples',
    'compute.status.numeric-overflow': 'Result out of range',
    'compute.status.unit': 'Not defined for {unit}',
    'compute.status.failed': 'Could not compute: {detail}',
    'compute.status.failedGeneric': 'Could not compute the measurement',
    'compute.memory-budget': 'Not enough memory: needs {bytes}, {available} free',
  },
  ko: {
    'measure.button': '측정',
    'measure.turnOn': '측정 표 켜기',
    'measure.turnOff': '측정 표 끄기',
    'measure.table': '측정값',
    'measure.about': 'Setup.lss의 P 슬롯을 열마다 하나씩, 아래 설명에 다른 설정이 적힌 열이 아니면 각 소스의 현재 표시 범위에서 측정합니다. 행은 값·통계·상태입니다.',
    'measure.aboutOwn': '측정 슬롯을 열마다 하나씩, 아래 설명에 다른 설정이 적힌 열이 아니면 각 소스의 현재 표시 범위에서 측정합니다. 행은 값·통계·상태입니다.',
    'measure.settings': '열 설정: {list}.',
    'measure.range.full': '전체 기록',
    'measure.range.rectangular': '직사각',
    'measure.range.fixedShort': '{start}부터 {end}까지',
    'measure.range.segmentShort': '세그먼트 {n}',
    'measure.setupTitle': '측정 설정',
    'measure.emptyName': '{slot}: 비어 있음, 측정 추가',
    'measure.live.computing': '{column}: 계산 중…',
    'measure.live.removed': '{slot} 삭제됨',
    'measure.gateIgnored': 'Setup.lss의 측정 게이트는 적용하지 않습니다.',
    'measure.status.flat': '펄스 없음: Top과 Base를 찾을 수 없음',
    'measure.status.no-edges': '범위 안에 에지 없음',
    'measure.status.one-edge': '범위 안에 에지가 하나뿐임',
    'measure.status.too-few-cycles': '범위 안에 완전한 주기 없음',
    'measure.status.no-pulses': '범위 안에 완전한 펄스 없음',
    'measure.status.incomplete-transition': '범위 안에 완전한 전환 없음',
    'measure.status.whole-range': '완전한 주기 없음: 범위 전체로 계산함',
    'measure.rulesLabel': '측정 규칙',
    'measure.profile.hdo': 'HDO',
    'measure.profile.wavesurfer': 'WaveSurfer',
    'measure.rules.hdo': 'HDO 규칙: 주기와 Width는 첫 에지의 방향에서 시작합니다. 시간 축에서 RMS와 Sdev는 첫 50 % 교차부터 최대 100개의 완전한 주기로 계산합니다.',
    'measure.rules.wavesurfer': 'WaveSurfer 규칙: 주기와 Width는 상승 에지에서 시작하고, Width·WidthN·Duty는 22 % 히스테리시스 대역을 쓰며, RMS와 Sdev는 범위 전체로 계산합니다.',
    'measure.levelPct': '@level 파라미터는 Base와 Top 사이 {pct} % 레벨을 씁니다(Setup.lss 측정 레벨).',
    'measure.histicon': '{slot} 히스티콘: 값 {num}개, {lo}–{hi}',
    'measure.histiconEmpty': '{slot} 히스티콘: 값 없음',
    'measure.segments': '세그먼트가 여러 개인 소스: value는 마지막 세그먼트, mean·min·max·sdev·num은 저장된 세그먼트 전체입니다.',
    'measure.segmentsValue': '세그먼트가 여러 개인 소스: value는 마지막 세그먼트입니다.',
    'measure.guess': '추정한 측정 이름: {slots}.',
    'measure.capped': '슬롯 {total}개 중 {shown}개만 표시합니다.',
    'measure.status.dur-zero': '파일에 저장된 획득 길이가 0입니다. 장비는 시퀀스·RIS·평균 획득에서만 이 값을 기록합니다.',
    'measure.status.header-bad': '파일 헤더의 {field} 값이 올바르지 않습니다.',
    'measure.status.needs-sequence': '세그먼트가 두 개 이상인 시퀀스가 필요합니다.',
    'measure.status.trigger-times': '파일의 세그먼트 트리거 시각이 불완전합니다.',
    'measure.status.no-header': '저장된 파형의 파일 헤더가 필요합니다.',
    'measure.headerNote': 'dur와 dtrig는 파일 헤더에서 읽으며 범위와 관계없습니다. dtrig는 연속한 세그먼트 트리거 사이 시간으로 읽은 O‘ahu 추정이며, 통계는 그 간격들입니다.',
    'measure.status.calc-cycle': '순환 참조: {path}',
    'measure.status.calc-input': '{slot}에서 받은 값 없음',
    'measure.status.calc-input-warning': '경고가 있는 {slot} 값을 사용함',
    'measure.status.calc-unit-mismatch': '단위가 다름: {a}, {b}',
    'measure.status.calc-div-zero': '0으로 나눔: {slot} 값이 0',
    'measure.status.calc-unpaired': '통계는 두 입력이 같은 획득일 때만 계산함',
    'measure.calc.noUnit': '단위 없음',
    'measure.calcNote': '파라미터 연산은 두 P 슬롯의 값을 결합합니다. 같은 획득의 시퀀스는 통계를 세그먼트별로 결합합니다.',
    'measure.status.ok': '유효한 값',
    'measure.status.not-computed': '계산하지 않음',
    'measure.status.last-segment-empty': '마지막 세그먼트에는 범위 안 샘플 없음',
    'measure.status.no-source': '소스를 고르세요',
    'measure.status.thd-f0': '기본파 주파수를 입력하세요',
    'measure.status.no-segment': '{name}에 세그먼트 {segment}이(가) 없음',
    'measure.status.range-unit': '고정 범위의 단위({unit})가 소스와 다름',
    'measure.status.range-unitless': '단위 없는 고정 범위에는 단위 없는 소스가 필요함',
    'measure.thd.status.time-axis': 'THD에는 시간 축이 필요함',
    'measure.thd.status.no-harmonics': '나이퀴스트 아래에 고조파 없음',
    'measure.thd.status.too-few-cycles': '범위에 기본파가 한 주기도 없음',
    'measure.thd.status.no-fundamental': '입력한 주파수에 기본파 없음',
    'measure.thd.status.non-coherent': '직사각 창 함수는 범위에 정수 주기가 필요함',
    'compute.status.computing': '계산 중…',
    'compute.status.waiting': '{name} 읽는 중…',
    'compute.status.missing-source': '노트북에 없는 소스: {name}',
    'compute.status.read-failed': '{name} 읽기 실패',
    'compute.status.no-range': '측정할 범위 없음',
    'compute.status.no-data': '범위 안에 샘플 없음',
    'compute.status.insufficient-data': '범위 안 샘플이 부족함',
    'compute.status.partial-data': '일부 샘플이 유효하지 않음',
    'compute.status.clipped': '클리핑된 샘플 포함',
    'compute.status.numeric-overflow': '결과가 표현 범위를 넘음',
    'compute.status.unit': '{unit} 단위에는 정의되지 않음',
    'compute.status.failed': '계산 실패: {detail}',
    'compute.status.failedGeneric': '측정을 계산하지 못함',
    'compute.memory-budget': '메모리 부족: {bytes} 필요, {available} 남음',
  },
};

function fill(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (all, k) => (vars && vars[k] !== undefined ? String(vars[k]) : all));
}

/** Host t(key, vars) with a fallback to this module's English strings for unknown keys. */
function translator(t) {
  return (key, vars) => {
    const s = typeof t === 'function' ? t(key, vars) : undefined;
    return typeof s === 'string' && s !== key ? s : fill(I18N.en[key] ?? CORE_I18N.en[key] ?? PAIRS_I18N.en[key] ?? HISTOGRAM_I18N.en[key]
      ?? PARAMS_I18N.en[key] ?? EVENTS_I18N.en[key] ?? key, vars);
  };
}

// ---------------------------------------------------------------------------------------------
// Constants

/** In the source's vertical unit: shown at the readout resolution of its V/div. */
const VERTICAL = new Set(['max', 'min', 'peakToPeak', 'mean', 'rms', 'sdev', 'first', 'last']);
const CYCLE_PARAMS = new Set(['rms', 'sdev']);
export const CYCLE_LIMIT = 100; // HDO p. 52, RMS and Std Dev.
export function levelPercent(defs) {
  const p = defs?.levels?.pct;
  return Number.isFinite(p) && p >= 0 && p <= 100 ? p : 50;
}
/** Statistic rows with StatsOn, in the scope's order (HDO p. 53; MAUI p. 5-25). */
export const STAT_ROWS = Object.freeze(['mean', 'min', 'max', 'sdev', 'num']);
export const ROW_LABELS = Object.freeze({ corner: 'Measure', value: 'value', status: 'status', histicon: 'histicon' });
/** Tolerance in samples on a window edge, as Save ▸ Data (export-dialog.js). */
const NONE = '---';

/** Status glyphs on a 12 × 12 grid, shared by the table and the image export. */
export const ICON_SHAPES = Object.freeze({
  ok: [{ d: 'M2 6.4l2.6 2.6L10 3.2', fill: 'none', stroke: '#008A00', width: 2, lineCap: 'round', lineJoin: 'round' }],
  warn: [
    { d: 'M6 1.2L11.3 10.8H0.7Z', fill: '#FFD400', stroke: '#000', width: 1, lineJoin: 'round' },
    { d: 'M6 4.4v3.1', stroke: '#000', width: 1.4, lineCap: 'round' },
    { cx: 6, cy: 9.2, r: .75, fill: '#000' },
  ],
  busy: [2.2, 6, 9.8].map((cx) => ({ cx, cy: 6, r: 1.3, fill: '#666' })),
  off: [
    { cx: 6, cy: 6, r: 4.3, fill: 'none', stroke: '#666', width: 1.4 },
    { d: 'M3 9L9 3', stroke: '#666', width: 1.4 },
  ],
});
const attrOf = { width: 'stroke-width', lineCap: 'stroke-linecap', lineJoin: 'stroke-linejoin' };
const ICONS = Object.fromEntries(Object.entries(ICON_SHAPES).map(([key, shapes]) => {
  const body = shapes.map((shape) => {
    const attrs = Object.entries(shape).map(([name, value]) => `${attrOf[name] ?? name}="${value}"`).join(' ');
    return `<${shape.d ? 'path' : 'circle'} ${attrs}/>`;
  }).join('');
  return [key, `<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">${body}</svg>`];
}));

/** Status codes the model knows; any other maps to 'failed'. */
const MEASURE_STATUS = new Set(['ok', 'last-segment-empty', 'not-computed', 'no-source', 'thd-f0', 'no-segment', 'range-unit',
  'flat', 'no-edges', 'one-edge', 'too-few-cycles', 'no-pulses', 'incomplete-transition', 'whole-range',
  'dur-zero', 'header-bad', 'needs-sequence', 'trigger-times', 'no-header',
  'calc-cycle', 'calc-input', 'calc-input-warning', 'calc-unit-mismatch', 'calc-div-zero', 'calc-unpaired']);
const THD_STATUS = new Set(['no-harmonics', 'too-few-cycles', 'no-fundamental', 'non-coherent']);
const CODES = new Set([...MEASURE_STATUS, ...THD_STATUS, ...PAIR_CODES, ...HISTOGRAM_CODES, 'thd-warning', 'computing', 'waiting', 'missing-source',
  'read-failed', 'no-range', 'no-data', 'insufficient-data', 'partial-data', 'clipped', 'numeric-overflow', 'unit', 'memory', 'failed']);

// ---------------------------------------------------------------------------------------------
// Columns

/** A Setup.lss slot property by its key in any letter case. */
function rawValue(slot, key) {
  for (const [k, v] of Object.entries(slot?.raw ?? {})) if (k.toLowerCase() === key) return v;
  return undefined;
}
const rawText = (slot, key) => { const v = rawValue(slot, key); return typeof v === 'string' && v.trim() ? v.trim() : null; };
const rawNumber = (slot, key) => { const v = rawValue(slot, key); return Number.isFinite(v) ? v : null; };

function column(slot, s) {
  const engine = typeof s?.engine === 'string' ? s.engine.trim() : '';
  const calc = s?.param === 'calc' && isCalc(s.calc) ? s.calc : null;
  // Off (MAUI pp. 2-17, 4-22), cleared (Null, None), or no slot of this index.
  if (!s || s.empty === true || /^none$/i.test(engine) || (!engine && !calc)) return emptySlot(slot);
  const hidden = s.view === false ? { hidden: true } : {};
  if (calc) return { ...emptySlot(slot), kind: 'calc', param: 'calc', calc, ...hidden };
  const param = s.param === 'calc' ? null : s.param ?? null, kind = kindOf(param), source = rawText(s, 'source1');
  const written2 = ['edge', 'histogram', 'header'].includes(kind) ? null : rawText(s, 'source2');
  return {
    slot, kind, param, engine,
    ...hidden,
    mnemonic: Object.hasOwn(MNEMONIC, param) ? MNEMONIC[param] : engine.toLowerCase(),
    guess: ['scalar', 'edge', 'pair', 'histogram'].includes(kind) && s.engineConfidence === 'guess',
    source, source2: written2,
    sources: [source, written2].filter(Boolean),
    ...(kind === 'pair' && { levels: null, skewAtLevel: false, pairing: 'verified' }),
    gate: [rawNumber(s, 'gatestart'), rawNumber(s, 'gatestop')],
    range: WINDOW, segment: 'all', thd: null,
  };
}

/**
 * One column per slot index from P1 to the highest slot of measureDefs(lss).slots, at most
 * MAX_COLUMNS; a missing index is an empty column. total: the highest slot index.
 */
export function tableColumns(defs) {
  const bySlot = new Map();
  let total = 0;
  for (const s of Array.isArray(defs?.slots) ? defs.slots : []) {
    const digits = /^P(\d+)$/.exec(s?.slot ?? '')?.[1];
    const n = digits === undefined ? NaN : Number(digits);
    if (!(n >= 1)) continue;
    if (n > total) total = n;
    if (n <= MAX_COLUMNS) bySlot.set(n, s);
  }
  const columns = [];
  for (let i = 1; i <= Math.min(total, MAX_COLUMNS); i++) {
    const s = bySlot.get(i);
    columns.push(column(`P${i}`, s?.view === false ? null : s));
  }
  return { columns, total };
}

/** Imported operands include View False and slots above the display cap. */
export function operandColumns(defs) {
  const slots = Array.isArray(defs?.slots) ? defs.slots : [];
  return slots.filter((s) => /^P[1-9]\d*$/.test(s?.slot ?? '')).map((s) => column(s.slot, s));
}

/** Shown at open: Setup.lss ShowMeasure, else whether any slot is defined. */
export function initialShown(defs, columns) {
  return columns.length > 0 && (defs?.show === true || (defs?.show == null && columns.some((c) => c.kind !== 'empty')));
}

/** "P1:mean(Ia)", "P5:skew(Ia,C2)", "P9:- - -". display(written) gives a written source's shown name. */
export function headText(col, display = (w) => w) {
  if (col.kind === 'empty') return `${col.slot}:- - -`;
  if (col.kind === 'calc') return `${col.slot}:${calcText(col.calc)}`;
  const label = `${col.slot}:${col.mnemonic}`;
  if (col.kind === 'pair') return `${label}(${[col.source, col.source2].map((w) => w ? display(w) : '—').join(',')})`;
  return col.source ? `${label}(${display(col.source)})` : label;
}

/** The trace a written source names: exact, else one case-insensitive match; never a prefix. */
export function resolveSource(written, names) {
  if (typeof written !== 'string' || !written || !Array.isArray(names)) return null;
  if (names.includes(written)) return written;
  const w = written.trim();
  if (!w) return null;
  if (names.includes(w)) return w;
  const folded = w.toLowerCase();
  const found = names.filter((n) => typeof n === 'string' && n.toLowerCase() === folded);
  return found.length === 1 ? found[0] : null;
}

/** What a column's numbers depend on (plan2-review §3); columns with one key share a job. */
export function rangeKey({ source, unit, window, segment = 'all', gate = null, revision = 0, thd = null }) {
  return JSON.stringify([source, unit, window ? [window.tStart, window.tEnd] : 'record', segment,
    gate && [gate.start, gate.stop], revision, thd && [thd.frequency, thd.window]]);
}

/**
 * Resolve a source without depending on a plot window. ctx: {names(), sourceOf(n), header(src), failed(src), unitOf(n),
 * revision(src)}; header(src) is the parsed TRC header, undefined while read, null if unreadable.
 */
export function sourceInput(written, ctx, headerOnly = false) {
  if (written == null) return { status: 'no-source' };
  const name = resolveSource(written, ctx.names());
  if (!name) return { status: 'missing-source', vars: { name: written } };
  const src = ctx.sourceOf(name);
  if (headerOnly && isFcName(src)) return { name, status: 'no-header' };
  const h = ctx.failed?.(src) ? null : ctx.header(src);
  if (h === null) return { name, status: 'read-failed', vars: { name } };
  if (headerOnly && h) return { name, header: h, segmentCount: 1 };
  if (!h) return { name, status: 'waiting', vars: { name } };
  const unit = ctx.unitOf(name);
  if (typeof unit !== 'string') return { name, status: 'waiting', vars: { name } };
  const vUnit = typeof h.vUnit === 'string' ? h.vUnit.trim() : '';
  return { name, src, h, unit, vUnit, segmentCount: Math.max(1, h.segmentCount | 0),
    revision: ctx.revision?.(src), fcOp: ctx.fcOp?.(src) };
}

function sourceRange(source, ctx, range, segment = 'all', useRecord = false) {
  const { name, segmentCount, unit } = source;
  if (segment !== 'all' && segment >= segmentCount) return { name, status: 'no-segment', vars: { name, segment: segment + 1 } };
  let window = null;
  if (range.mode === 'window' && !useRecord) {
    const w = ctx.windowOf(name);
    if (!w || !Number.isFinite(w.tStart) || !Number.isFinite(w.tEnd) || !(w.tEnd > w.tStart)) return { name, status: 'no-range' };
    window = { tStart: w.tStart, tEnd: w.tEnd };
  } else if (range.mode === 'fixed') {
    if (!sameUnit(range.unit, unit)) return { name, status: 'range-unit', vars: { unit: range.unit } };
    window = { tStart: range.tStart, tEnd: range.tEnd };
  }
  return { ...source, window };
}

export const menuState = (col, ctx, busy = null) => eventMenuState(col,
  () => sourceInput(col.source, ctx), ctx, busy);

export function columnInput(col, ctx) {
  if (col.kind === 'empty') return { status: null };
  if (col.kind === 'calc') return {};
  if (col.kind === 'header') return sourceInput(col.source, ctx, true);
  if (col.kind === 'other') return { status: 'not-computed' };
  if (col.source == null) return { status: 'no-source' };
  const thd = col.kind === 'thd' ? col.thd : null;
  if (col.kind === 'thd' && !thd) return { status: 'thd-f0' };
  const segment = col.segment ?? 'all', range = col.range ?? WINDOW;
  const one = sourceInput(col.source, ctx);
  if (one.status) return one;
  const { name, src, h, unit, vUnit, segmentCount, revision, fcOp } = one;
  if (col.kind === 'pair') {
    const two = sourceInput(col.source2, ctx);
    if (two.status) return two;
    if (!timeSource(one, ctx) || !timeSource(two, ctx)) return { status: 'needs-time' };
    const a = sourceRange(one, ctx, range), b = sourceRange(two, ctx, range);
    if (a.status || b.status) return a.status ? a : b;
    const input = pairInput(col, a, b, ctx.profile ?? 'hdo');
    for (const job of input.jobs ?? []) job.key = rangeKey(job.range) + '|' + job.tag;
    return { ...input, header: h, secondHeader: two.h };
  }
  const hu = horizontalUnit(unit);
  if (col.param === 'area' && /^dB/i.test(vUnit)) return { name, status: 'unit', vars: { unit: vUnit } };
  if (thd && hu !== 's') return { name, status: 'unit', vars: { unit: hu } };
  const histogram = col.kind === 'histogram';
  if (histogram) {
    if (!isHistogramSource({ header: h, mathOp: ctx.mathOp?.(src), fcOp })) return { name, status: 'not-histogram' };
    if (col.param === 'popatx' && !Number.isFinite(col.args?.x)) return { name, status: 'needs-setting' };
  }
  const ranged = sourceRange(one, ctx, range, segment, histogram && ((!fcOp && hu === 's') || h.count === 0));
  if (ranged.status) return ranged;
  const { window } = ranged;
  const key = rangeKey({ source: src, unit, window, segment, revision, thd });
  const spec = { source: src, edges: false, window, ...(segment !== 'all' && { range: { segment } }), ...(thd && { thd }) };
  const input = { name, header: h, unit, vUnit, segmentCount, segment, last: segment === 'all' ? segmentCount - 1 : segment, key, spec };
  if (!histogram) return input;
  return { ...input, key: key + '|hist', stable: window === null || range.mode === 'fixed', savedHistogram: !fcOp,
    spec: { ...spec, histogram: true } };
}

// ---------------------------------------------------------------------------------------------
// Reading (compute-jobs.js readSource)

/**
 * A runner source from a parsed TRC header: one part per segment, each cut by the closed window
 * [tStart, tEnd] on its own trigger-relative axis (null: its whole valid record). read(first, n)
 * gives the values of stored samples first..first+n-1.
 */
export function measureSource(h, window, read) {
  if (!h) return null;
  // An empty TRC need not declare a sample interval or a usable segment grid.
  if (h.count === 0) return { count: 0, dt: 1, t0: 0, hUnit: h.hUnit, vUnit: h.vUnit, segments: [], read };
  const count = Math.max(1, h.segmentCount | 0);
  const segments = Array.from({ length: count }, (_, s) => measurePart(h, window, s));
  return { count: h.count, dt: h.dt, t0: h.t0, hUnit: h.hUnit, vUnit: h.vUnit, segments, read };
}

/** The bounds of one segment, shared by the runner and the THD suggestion. */
export function measurePart(h, window, segment = null) {
  const count = Math.max(1, h.segmentCount | 0), s = segment ?? count - 1;
  if (s < 0 || s >= count || !h.count) return null;
  const desc = h.header ?? {}, n = count > 1 ? h.pointsPerSegment : h.count;
  const v0 = Math.min(n, Math.max(0, desc.FIRST_VALID_PNT ?? 0)); // per segment, as blockPlan
  const v1 = Math.max(v0, Math.min(n, (desc.LAST_VALID_PNT ?? n - 1) + 1));
  const offset = count > 1 ? h.segments?.[s]?.triggerOffset : h.t0;
  const t0 = Number.isFinite(offset) ? offset : h.t0, base = s * n;
  const [start, end] = window ? windowSampleBounds(t0, h.dt, window) : [0, n];
  const lo = Math.min(v1, Math.max(v0, start));
  const hi = Math.max(lo, Math.min(v1, end));
  return { first: base + lo, base, count: hi - lo, t0 };
}

/** read(first, n, {signal}) of a trace: through its TraceData when loaded, else from the file (#49). */
export function traceReader(h, { data, source, entry } = {}) {
  return async (first, n, { signal } = {}) => {
    if (data) {
      const codes = await data.readRawRange(first, first + n, { signal }); // never rawRange: null while tiles load
      return { values: codesToValues(codes, h), codes };
    }
    let out = null;
    await readBlocks(source, entry, h, blockPlan(h, { first, count: n, block: Math.max(1, n) }), (b) => { out = b; }, { signal });
    return out; // one block: a part stays inside one segment's valid points
  };
}

// ---------------------------------------------------------------------------------------------
// Results

function paramStatus(m, param) {
  const v = m.values?.[param];
  const flags = Array.isArray(m.flags) ? m.flags : [];
  if (Number.isFinite(v)) return flags.includes('partial-data') ? 'partial-data' : flags.includes('clipped') ? 'clipped' : 'ok';
  if (m.overflow?.includes(param) ?? flags.includes('numeric-overflow')) return 'numeric-overflow';
  return m.finite > 0 ? 'insufficient-data' : 'no-data';
}

/**
 * A column's numbers from a runner result (#43): value of the last acquired segment; mean, min,
 * max, population sdev and count over the finite per-segment values; one status for `param`.
 */
function thdStatus(r) {
  if (Number.isFinite(r?.value)) return r.warnings?.length ? 'thd-warning' : 'ok';
  return typeof r?.status === 'string' && r.status !== 'ok' ? r.status : 'failed';
}

const wholeMeasurements = (s) => s.measurements;
const cycleMeasurements = (s) => s.cyclic?.measurements ?? s.measurements;
export function summarize(result, param, segmentCount = 1, valueSegment = segmentCount - 1, measurementsOf = wholeMeasurements) {
  const segs = result?.segments ?? [];
  const thd = param === 'thd', warnings = new Set();
  const valueOf = (m) => thd ? m.thd?.value : m.values?.[param];
  const codeOf = (m) => thd ? thdStatus(m.thd) : paramStatus(m, param);
  const last = segs.at(-1);
  const lastIn = last?.segment === valueSegment;
  const lastValue = lastIn ? valueOf(measurementsOf(last)) : null;
  const value = Number.isFinite(lastValue) ? lastValue : null;
  const sum = new CompensatedSum();
  let n = 0, scale = 0, reference = 0, mean = 0, m2 = 0, min = Infinity, max = -Infinity;
  let warning = 'ok';
  for (const s of segs) {
    const m = measurementsOf(s), v = valueOf(m);
    if (thd) for (const w of m.thd?.warnings ?? []) warnings.add(w);
    if (warning === 'ok') {
      const code = codeOf(m);
      if (code !== 'no-data' && code !== 'insufficient-data') warning = code;
      else if (!thd && m.flags?.includes('partial-data')) warning = 'partial-data';
      else if (!thd && m.flags?.includes('clipped')) warning = 'clipped';
    }
    if (!Number.isFinite(v)) continue;
    // Center and scale Welford's moments to preserve small and large deviations.
    if (n === 0) reference = v;
    const magnitude = Math.abs(v);
    if (magnitude > scale) {
      const ratio = scale / magnitude;
      sum.scale(ratio);
      mean *= ratio;
      m2 *= ratio * ratio;
      scale = magnitude;
    }
    sum.add(scale ? v / scale : 0);
    const x = scale ? relativeTo(v, reference, scale) : 0;
    n++;
    const d = x - mean;
    mean += d / n;
    m2 += d * (x - mean);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const lastStatus = lastIn ? codeOf(measurementsOf(last)) : null;
  const status = !segs.length ? 'no-data' : !lastIn ? 'last-segment-empty'
    : lastStatus !== 'ok' ? lastStatus : warning;
  return { value, mean: n ? Math.max(-1, Math.min(1, sum.value() / n)) * scale : null, min: n ? min : null, max: n ? max : null,
    sdev: n > 1 ? Math.min(1, Math.sqrt(Math.max(0, m2 / n))) * scale : null, count: n, status, warnings: [...warnings] };
}

const QUALITY = new Set(['partial-data', 'clipped', 'numeric-overflow']);
export function edgeSummary(result, param, segmentCount = 1, valueSegment = segmentCount - 1) {
  const segments = result?.segments ?? [], last = segments.at(-1);
  const lastIn = last?.segment === valueSegment;
  const own = last?.edges?.parameters?.[param];
  const all = segments.length > 1 ? result.parameters?.[param] : own;
  if (!own || !all) return { value: null, mean: null, min: null, max: null, sdev: null, count: 0, status: 'no-data' };
  const count = all.count ?? 0;
  const status = !lastIn ? 'last-segment-empty' : own.status !== 'ok' ? own.status
    : segments.find((s) => QUALITY.has(s.edges?.parameters?.[param]?.status))?.edges.parameters[param].status ?? 'ok';
  return { value: lastIn ? own.value ?? null : null, mean: count ? all.mean : null,
    min: count ? all.min : null, max: count ? all.max : null, sdev: count > 1 ? all.sdev : null, count, status };
}

export function cyclicSummary(result, param, segmentCount = 1, valueSegment = segmentCount - 1) {
  const summary = summarize(result, param, segmentCount, valueSegment, cycleMeasurements);
  return summary.status === 'ok' && result.segments.some((s) => !s.cyclic)
    ? { ...summary, status: 'whole-range' } : summary;
}

export const histogramSummary = (result, param, args, segmentCount = 1, last = segmentCount - 1) =>
  summarizeHistogram(result, param, args, segmentCount, last, summarize);

const SUMMARIES = { scalar: summarize, cyclic: cyclicSummary, edge: edgeSummary };
const summarizeKind = (kind, ...args) => SUMMARIES[kind](...args);

/** Keep summaries per result, mode, parameter and acquisition segment. */
export function summaryCache(fn = summarizeKind) {
  const cache = new WeakMap();
  return (kind, result, param, segmentCount = 1, valueSegment = segmentCount - 1) => {
    if (!result || typeof result !== 'object') return fn(kind, result, param, segmentCount, valueSegment);
    let byParam = cache.get(result);
    if (!byParam) cache.set(result, byParam = new Map());
    const key = `${kind}:${param}/${segmentCount}/${valueSegment}`;
    if (!byParam.has(key)) byParam.set(key, fn(kind, result, param, segmentCount, valueSegment));
    return byParam.get(key);
  };
}

// ---------------------------------------------------------------------------------------------
// Value text

/** Readout resolution 10^p: the largest power of ten not above 1/1000 of a division; null if unknown. */
export function stepPower(perDiv) {
  return typeof perDiv === 'number' && Number.isFinite(perDiv) && perDiv > 0 ? Math.floor(Math.log10(perDiv) - 3 + 1e-9) : null;
}

/** Unit of a parameter's value; null for a count. */
export function paramUnit(param, vUnit = '', hUnit) {
  if (param === 'dur' || param === 'dtrig') return 's';
  if (param === 'thd') return '%';
  if (param === 'numPoints') return null;
  const h = horizontalUnit(hUnit);
  const edgeUnit = Object.hasOwn(EDGE_PARAMS, param) ? EDGE_PARAMS[param].unit : null;
  if (edgeUnit === 'h') return h;
  if (edgeUnit === '%') return '%';
  if (edgeUnit === 'n') return null;
  if (edgeUnit === 'inv') {
    if (h === 's') return 'Hz';
    if (sameUnit(h, 'Hz')) return 's';
    try { return combineUnits('', h, -1); } catch { return `1/${h}`; }
  }
  if (param === 'xMin' || param === 'xMax') return h;
  if (param === 'area') {
    try { return combineUnits(vUnit, h); } catch { return vUnit ? `${vUnit}·${h}` : h; }
  }
  return vUnit;
}

export function percentText(v) {
  if (v === 0) return '0';
  if (Math.abs(v) < 1e-3) return v.toExponential(2);
  const rounded = Number(v.toPrecision(4));
  return v.toFixed(Math.max(0, 3 - Math.floor(Math.log10(Math.abs(rounded)))));
}

/** (v) => text of a column's numbers: vertical and area at display resolution, others to 4 digits. */
export function formatter(param, input, perDiv) {
  if (param === 'phase') return formatDegrees;
  if (Object.hasOwn(PAIR_PARAMS, param)) return (v) => formatSI(v, 's', { digits: 4 });
  if (Object.hasOwn(HISTOGRAM_PARAMS, param)) return HISTOGRAM_PARAMS[param].count
    ? (v) => Number.isInteger(v) ? String(v) : formatSI(v, '', { digits: 4 })
    : (v) => formatSI(v, horizontalUnit(input.unit), { digits: 4 });
  if (param === 'thd') return (v) => withUnit(percentText(v), '%');
  if (param === 'numPoints' || param === 'edgeAtLevel' || param === 'cycles') {
    return (v) => Number.isInteger(v) ? String(v) : formatSI(v, '', { digits: 4 });
  }
  const unit = paramUnit(param, input.vUnit ?? '', input.unit) ?? '';
  const edgeUnit = Object.hasOwn(EDGE_PARAMS, param) ? EDGE_PARAMS[param].unit : null;
  if (edgeUnit === '%') return (v) => {
    const magnitude = Math.abs(v);
    if (magnitude >= 1e4) return formatSI(v, '%', { digits: 4 });
    // Round decimal half steps like the fixed-resolution readouts.
    const scale = 10 ** (3 - Math.floor(Math.log10(magnitude)));
    const rounded = Number.isFinite(scale) ? Math.sign(v) * (Math.round(magnitude * scale) / scale) : v;
    return `${rounded.toPrecision(4)} %`;
  };
  const window = input.spec?.window;
  const hPerDiv = window ? (window.tEnd - window.tStart) / 10 : NaN;
  const p = VERTICAL.has(param) || edgeUnit === 'v' ? stepPower(perDiv) : param === 'area' ? stepPower(perDiv * hPerDiv) : null;
  if (p !== null) return (v) => formatStep(v, unit, p);
  return (v) => formatSI(v, unit, { digits: 4 });
}

// ---------------------------------------------------------------------------------------------
// Jobs

const cycleRule = (col, input, profile) => profile === 'hdo' && CYCLE_PARAMS.has(col.param)
  && horizontalUnit(input?.unit) === 's';

export function jobPlan(columns, inputs, { profile, level, histo }) {
  const edgeKeys = new Set(), cyclicKeys = new Set();
  columns.forEach((c, i) => {
    const key = inputs[i]?.key;
    if (!key) return;
    const cyclic = c.kind === 'scalar' && cycleRule(c, inputs[i], profile);
    if (cyclic) cyclicKeys.add(key);
    if (c.kind === 'edge' || cyclic) edgeKeys.add(key);
  });
  return columns.flatMap((c, i) => {
    const input = inputs[i] ?? {}, { key, spec } = input;
    if (input.jobs) return input.jobs.map((j, k) => ({
      slot: k ? c.slot + PAIR_SLOT : c.slot, key: j.key, spec: j.spec, stable: input.stable,
    }));
    if (!key) return [{ slot: c.slot, key: null }];
    if (c.kind === 'histogram') return [{ slot: c.slot, key, spec, stable: input.stable }];
    const edges = edgeKeys.has(key), cyclic = cyclicKeys.has(key) ? CYCLE_LIMIT : 0;
    const mode = edges ? ['edges', profile, level, cyclic] : ['scalar'];
    const histicons = Boolean(histo && c.kind !== 'thd'); // THD uses its own job and has no Histicon values.
    return [{ slot: c.slot, key: JSON.stringify([key, mode, histicons]), stable: (c.range ?? WINDOW).mode !== 'window',
      spec: { ...spec, edges: edges && { profile, aggregation: 'last', retainEvents: false,
        atLevel: { level: { value: level, unit: 'percent' } } },
        ...(cyclic > 0 && { cyclic }), ...(histicons && { histicons }) } }];
  });
}

/**
 * Runs one runner job per range key the columns want. sync(columns, {continuous}) with columns
 * [{slot, key|null, spec, stable}]: a continuous frame (wheel, pan) restarts window jobs
 * `delay` ms after the last one. Fixed and whole-record jobs can keep running. view(slot): {result,
 * error, pending}; a column waiting for a new range keeps its last result (pending: true).
 */
export function createMeasureJobs({ runner, generation = 0, delay = 180, setTimer = setTimeout, clearTimer = clearTimeout,
  onChange = () => {} }) {
  const entries = new Map(); // range key -> {spec, id: null|string, done, result, error}
  let want = new Map();      // slot -> key it wants now
  const shown = new Map();   // slot -> key of the settled entry it still shows meanwhile
  let timer = null, seq = 0;
  function start(e) {
    const id = `m${++seq}`;
    e.id = id;
    runner.submit({ id, generation, kind: 'measure', spec: e.spec })
      .then((r) => settle(e, id, r, null), (err) => settle(e, id, null, err));
  }
  function stop(e) { if (e.id) { runner.cancel(e.id); e.id = null; } }
  function settle(e, id, result, error) {
    if (e.id !== id) return; // cancelled or superseded
    e.id = null;
    if (error?.name === 'AbortError') return; // started again while still wanted
    Object.assign(e, { done: true, result, error });
    for (const [slot, key] of want) if (entries.get(key) === e) shown.set(slot, key);
    prune();
    onChange();
  }
  function flush() { timer = null; for (const e of entries.values()) if (!e.done && !e.id) start(e); }
  function prune() {
    const used = new Set([...want.values(), ...shown.values()]);
    for (const [key, e] of entries) if (!used.has(key)) { stop(e); entries.delete(key); }
  }
  function pause() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    for (const [key, e] of entries) { stop(e); if (e.error) entries.delete(key); }
  }
  return {
    sync(columns, { continuous = false } = {}) {
      const previous = want;
      want = new Map(columns.filter((c) => c.key).map((c) => [c.slot, c.key]));
      for (const slot of shown.keys()) if (!want.has(slot)) shown.delete(slot);
      for (const c of columns) {
        if (!c.key) continue;
        if (!entries.has(c.key)) entries.set(c.key, { spec: c.spec, id: null, done: false, result: null, error: null });
        else if (entries.get(c.key).done) shown.set(c.slot, c.key);
      }
      prune();
      if (continuous) {
        const stable = new Set(columns.filter((c) => c.stable && c.key).map((c) => c.key));
        for (const [key, e] of entries) {
          if (!stable.has(key)) stop(e);
          else if (!e.done && !e.id) start(e);
        }
      }
      if (![...entries.values()].some((e) => !e.done && !e.id)) return;
      if (continuous) {
        if (timer !== null) clearTimer(timer);
        timer = setTimer(flush, delay);
      } else if (timer === null) flush();
      else for (const [slot, key] of want) {
        // A discrete change starts immediately, even while another column is debounced.
        const e = entries.get(key);
        if (key !== previous.get(slot) && !e.done && !e.id) start(e);
      }
    },
    view(slot) {
      const e = entries.get(want.get(slot));
      if (e?.done) return { result: e.result, error: e.error, pending: false };
      const old = e ? entries.get(shown.get(slot)) : null;
      return { result: old?.result ?? null, error: null, pending: Boolean(e) };
    },
    forget(slot) {
      // A job can settle before the next frame. It must not set this slot's stale result again.
      shown.delete(slot);
      want.delete(slot);
    },
    pause,
    dispose() { pause(); runner.cancelGeneration(generation); },
  };
}

// ---------------------------------------------------------------------------------------------
// Render model

/** A gate pair that is set and is neither the default -5..5 div nor the dialog's 0..10. */
function movedGate(start, stop) {
  if (start === null && stop === null) return false;
  return !((start === -5 && stop === 5) || (start === 0 && stop === 10));
}

function ignoredGate(c, defs) {
  return movedGate(defs?.gate?.start ?? null, defs?.gate?.stop ?? null) ||
    movedGate(c.gate?.[0] ?? null, c.gate?.[1] ?? null);
}

function statusCode(input, view, s) {
  if (input?.status) return { code: input.status, vars: input.vars };
  if (view.pending) return { code: 'computing' };
  if (view.error) {
    const err = view.error;
    if (err.key === EDGE_CAP_KEY) return { code: 'too-many-edges' };
    if (err.key === BIN_CAP_KEY) return { code: 'too-many-bins' };
    if (err.key === BUDGET_KEY) {
      return { code: 'memory', vars: { bytes: err.vars?.bytes ?? 0, available: err.vars?.available ?? 0 } };
    }
    return { code: 'failed', vars: { detail: err.message ?? String(err) } };
  }
  if (!s) return { code: 'computing' };
  return { code: s.status, vars: s.vars };
}

function statusOf(code, vars, tx, warnings = [], thd = false) {
  if (!CODES.has(code)) return statusOf('failed', { detail: code }, tx, warnings, thd);
  const icon = code === 'ok' ? 'ok' : code === 'computing' || code === 'waiting' ? 'busy' : code === 'not-computed' ? 'off' : 'warn';
  const text = code === 'range-unit' && vars?.unit === '' ? tx('measure.status.range-unitless')
    : code === 'unit' && vars?.unit === '' ? tx('measure.thd.status.time-axis')
    : code === 'calc-unit-mismatch' ? tx('measure.status.calc-unit-mismatch', {
      a: vars?.a || tx('measure.calc.noUnit'), b: vars?.b || tx('measure.calc.noUnit'),
    })
    : thd && THD_STATUS.has(code) ? tx(`measure.thd.status.${code}`)
    : MEASURE_STATUS.has(code) ? tx(`measure.status.${code}`, vars)
    : code === 'thd-warning' ? ''
    : code === 'failed' && vars?.detail == null ? tx('compute.status.failedGeneric')
    : code === 'memory' ? tx('compute.memory-budget', {
      bytes: decimalBytes(vars?.bytes ?? 0), available: decimalBytes(vars?.available ?? 0),
    }) : tx(`compute.status.${code}`, vars);
  const warningText = warnings.map((w) => {
    const message = tx(`measure.thd.${w}`);
    return message === `measure.thd.${w}` ? w : message;
  }).join(' ');
  return { code, icon, text: text && warningText ? `${text}. ${warningText}` : text || warningText };
}

export function settingsText(c, tx = translator()) {
  if (c.kind === 'calc' || c.kind === 'header') return '';
  const si = (v, u) => formatSI(v, u, { digits: 4, trim: true }), out = [];
  if (c.kind === 'thd' && c.thd) {
    out.push(si(c.thd.frequency, 'Hz'));
    if (c.thd.window === 'rectangular') out.push(tx('measure.range.rectangular'));
  }
  if (c.range?.mode === 'record') out.push(tx('measure.range.full'));
  if (c.range?.mode === 'fixed') {
    const { tStart, tEnd, unit } = c.range;
    out.push(tx('measure.range.fixedShort', { start: si(tStart, unit), end: si(tEnd, unit) }));
  }
  if (Number.isInteger(c.segment)) out.push(tx('measure.range.segmentShort', { n: c.segment + 1 }));
  return out.join(', ');
}

function summaryKind(c, input, view, profile) {
  if (c.kind === 'edge') return 'edge';
  const cyclic = view.pending && view.result ? Boolean(view.result.segments?.[0] && 'cyclic' in view.result.segments[0])
    : cycleRule(c, input, profile);
  return cyclic && CYCLE_PARAMS.has(c.param) ? 'cyclic' : 'scalar';
}

function resultSummary(c, input, view, profile, kind, summaryOf, pairSummaryOf, histogramSummaryOf) {
  if (!view.result || input.status || c.kind === 'other') return null;
  if (c.kind === 'pair') return pairSummaryOf(c, view.input ?? input, ...view.result, view.profile ?? profile);
  if (c.kind === 'histogram') return histogramSummaryOf(view.result, c.param, c.args, input.segmentCount, input.last);
  return summaryOf(kind, view.result, c.param, input.segmentCount ?? 1, input.last);
}

function readColumn(c, input, view, { profile, calcs, summaryOf, pairSummaryOf, histogramSummaryOf, headerSummaryOf }) {
  const kind = summaryKind(c, input, view, profile);
  const calc = c.kind === 'calc' ? calcs.get(c.slot) : null;
  const summary = c.kind === 'calc' ? (calc?.state === 'ok' ? calc : null)
    : c.kind === 'header' ? (!input.status ? headerSummaryOf(input.header, c.param) : null)
    : resultSummary(c, input, view, profile, kind, summaryOf, pairSummaryOf, histogramSummaryOf);
  const pending = c.kind === 'calc' ? !calc || calc.state === 'pending' || calc.stale : view.pending;
  const status = c.kind === 'calc' ? (pending ? { code: 'computing' } : { code: calc.status, vars: calc.vars })
    : statusCode(input, view, summary);
  return { kind, calc, summary, pending, ...(CODES.has(status.code) ? status
    : { code: 'failed', vars: { detail: status.code } }) };
}

/** Unformatted current values and the settings used to obtain them. */
export function buildMeasureSnapshot({ columns, inputs = [], views = [], defs, profile = 'hdo',
  resolve = () => null, signalName = () => null, calcs = new Map(), summaryOf = summarizeKind,
  pairSummaryOf = pairSummary, histogramSummaryOf = histogramSummary, headerSummaryOf = headerSummary }) {
  const summaries = { profile, calcs, summaryOf, pairSummaryOf, histogramSummaryOf, headerSummaryOf };
  const source = (written, known) => {
    const name = known ?? (written ? resolve(written) : null);
    const label = name ? signalName(name) : null;
    return [name ?? written ?? null, label && label !== name ? label : null];
  };
  const rows = [];
  columns.forEach((c, i) => {
    if (c.kind === 'empty') return;
    const input = inputs[i] ?? {};
    const view = views[i] ?? { pending: false };
    const { kind, calc, summary, pending, code, vars } = readColumn(c, input, view, summaries);
    const s = pending || code === 'waiting' || code === 'computing' ? null : summary;
    const pair = c.kind === 'pair', header = c.kind === 'header', math = c.kind === 'calc';
    const [source1, source1Signal] = math ? [c.calc.a, null] : source(c.source, pair ? input.names?.[0] : input.name);
    const [source2, source2Signal] = math ? [c.calc.b, null]
      : pair || c.kind === 'other' ? source(c.source2, input.names?.[1]) : [null, null];
    const window = input.spec?.window ?? input.window;
    const hUnit = input.unit == null ? null : horizontalUnit(input.unit);
    const range = input.key || input.jobs?.length ? {
      mode: window ? (c.range?.mode === 'fixed' ? 'fixed' : 'window') : 'record',
      unit: hUnit, start: window?.tStart ?? null, end: window?.tEnd ?? null,
    } : null;
    const index = Number.isInteger(c.segment) ? c.segment : null;
    const segments = range ? { mode: index === null ? 'all' : 'one', index,
      count: input.header?.segmentCount || input.segmentCount || null } : null;
    const unit = math ? calc?.unit : header ? 's' : pair ? (c.param === 'phase' ? '°' : 's')
      : c.kind === 'histogram' ? (HISTOGRAM_PARAMS[c.param].count ? null : hUnit)
        : input.vUnit == null ? null : paramUnit(c.param, input.vUnit, input.unit);
    const engine = math ? c.calc.op.toUpperCase() : c.engine ?? null;
    const engineKey = engine?.toLowerCase();
    const engineMapping = math || !Object.hasOwn(MEASURE_ENGINES, engineKey) ? null
      : c.guess ? 'guess' : MEASURE_ENGINES[engineKey].confidence;
    const notes = [];
    if (ignoredGate(c, defs)) notes.push('gate-ignored');
    if (profile === 'hdo' && CYCLE_PARAMS.has(c.param) && s && (kind !== 'cyclic' || s.status === 'whole-range')) {
      notes.push('cycle-rule-not-applied');
    }
    if (pair && range) notes.push('source1-range');
    if (c.param === 'dtrig') notes.push('estimated');
    let thd = null;
    if (c.kind === 'thd' && c.thd) {
      const last = !pending && view.result?.segments?.at(-1);
      const estimate = last && last.segment === input.last ? last.measurements?.thd : null;
      thd = { f0: c.thd.frequency, window: c.thd.window, f0Mode: c.thd.f0From === 'suggested' ? 'auto' : 'manual',
        highestHarmonic: estimate?.highestHarmonic ?? null, f0Estimate: estimate?.f0Estimate ?? null, warnings: s?.warnings ?? [] };
    }
    // The schema permits only nullable finite raw variables; an infinite request is not a number in CSV.
    const statusVars = vars ? Object.fromEntries(Object.entries(vars).map(([k, v]) =>
      [k, typeof v === 'number' && !Number.isFinite(v) ? null : v ?? null])) : null;
    rows.push({
      slot: c.slot, parameter: math ? 'calc' : c.kind === 'other' ? null : c.mnemonic, engine, engineMapping,
      source1, source1Signal, source2, source2Signal, origin: math ? 'calc' : header ? 'header' : 'recomputed',
      range, gate: null, segments, unit: unit || null, status: code, statusVars, notes, thd,
      value: s?.value ?? null, mean: s?.mean ?? null, min: s?.min ?? null, max: s?.max ?? null,
      sdev: s?.sdev ?? null, num: s?.count ?? null,
    });
  });
  return { version: 1, profile, rows };
}

/**
 * The table's texts for one frame: {label, about, statusNote, stats, columns: [{slot, head,
 * empty, stale, cells: {value, mean, min, max, sdev, num} | null, status: {code, icon, text} | null}]}.
 */
export function buildMeasureModel({ columns, inputs = [], views = [], defs = null, profile = 'hdo', t, display = (w) => w,
  stats = true, level = 50, histo = false, perDivOf = () => null, total = columns.length, summaryOf = summarizeKind,
  pairSummaryOf = pairSummary, histogramSummaryOf = histogramSummary, headerSummaryOf = headerSummary,
  calcs = new Map(), busy = null, flash = '' }) {
  const tx = translator(t);
  const settingsList = [];
  const summaries = { profile, calcs, summaryOf, pairSummaryOf, histogramSummaryOf, headerSummaryOf };
  const out = columns.map((c, i) => {
    const head = headText(c, display);
    if (c.kind === 'empty') return { slot: c.slot, head, title: head, say: null, empty: true, stale: false, cells: null, status: null, histicon: null };
    const settings = settingsText(c, tx);
    if (settings) settingsList.push(`${c.slot}: ${settings}`);
    const title = settings ? `${head} — ${settings}` : head;
    const input = inputs[i] ?? { status: 'waiting', vars: { name: c.source ?? '—' } };
    const view = views[i] ?? { result: null, error: null, pending: false };
    // A stale range keeps the same values and histogram it displayed before the rules change.
    const derived = c.kind === 'calc' || c.kind === 'header';
    const { kind, calc, summary: s, pending, code, vars } = readColumn(c, input, view, summaries);
    const fmt = !s ? null : derived ? (v) => formatSI(v, calc?.unit ?? 's', { digits: 4 })
      : formatter(c.param, input, perDivOf(input.name));
    const text = (v) => (fmt && typeof v === 'number' && Number.isFinite(v) ? fmt(v) : NONE);
    const cells = {
      value: text(s?.value), mean: text(s?.mean), min: text(s?.min), max: text(s?.max),
      sdev: s && s.count > 1 ? text(s.sdev) : NONE, num: s && (!derived || s.count) ? String(s.count) : NONE,
    };
    const status = statusOf(code, vars, tx, pending ? undefined : s?.warnings, c.kind === 'thd');
    const say = status.icon === 'busy' ? null : cells.value === NONE ? status.text
      : status.icon === 'ok' ? cells.value : `${cells.value}, ${status.text}`;
    let histicon = null;
    if (histo && !derived && c.kind !== 'pair' && c.kind !== 'histogram') {
      const name = kind === 'cyclic' ? (c.param === 'rms' ? 'cyclicRms' : 'cyclicSdev') : c.param;
      const h = view.result?.histicons?.[name];
      histicon = h && fmt ? { d: histiconPath(h.counts),
        label: tx('measure.histicon', { slot: c.slot, num: String(h.count), lo: fmt(h.lo), hi: fmt(h.hi) }) }
        : { d: '', label: tx('measure.histiconEmpty', { slot: c.slot }) };
    }
    return { slot: c.slot, head, title, say, empty: false, stale: Boolean(pending && s), cells, status, histicon };
  });

  const shownCols = columns.filter((c) => c.kind !== 'empty');
  const settingsNote = settingsList.length ? tx('measure.settings', { list: settingsList.join('; ') }) : '';
  const notes = settingsNote ? [settingsNote] : [];
  if (shownCols.some((c) => ignoredGate(c, defs))) {
    notes.push(tx('measure.gateIgnored'));
  }
  const rules = { shown: shownCols.some((c) => c.kind === 'edge' || (c.kind === 'scalar' && CYCLE_PARAMS.has(c.param)) || c.param === 'skew'),
    value: profile };
  if (shownCols.some((c) => c.kind === 'edge' || CYCLE_PARAMS.has(c.param))) notes.push(tx(`measure.rules.${profile}`));
  const pairs = shownCols.filter((c) => c.kind === 'pair');
  if (pairs.length) notes.push(tx('measure.pairs'));
  if (pairs.some((c) => c.param === 'skew')) notes.push(tx(`measure.skew.${profile}`));
  if (pairs.some((c) => c.param === 'phase')) notes.push(tx('measure.phase'));
  if (pairs.some((c) => !c.levels && (PAIR_PARAMS[c.param].atLevel || c.skewAtLevel))) notes.push(tx('measure.pairLevels'));
  if (inputs.some((input) => input?.savedHistogram)) notes.push(tx('measure.histogramBins'));
  if (shownCols.some((c) => ['pctl', 'fwxx', 'xapk'].includes(c.param) && !c.args)) notes.push(tx('measure.histogramArgs'));
  if (level !== 50 && shownCols.some((c) => c.kind === 'edge' && AT_LEVEL.has(c.param))) {
    notes.push(tx('measure.levelPct', { pct: String(level) }));
  }
  if (columns.some((c, i) => c.kind !== 'empty' && !Number.isInteger(c.segment) && inputs[i]?.segmentCount > 1)) {
    notes.push(tx(stats ? 'measure.segments' : 'measure.segmentsValue'));
  }
  if (shownCols.some((c) => c.kind === 'header')) notes.push(tx('measure.headerNote'));
  if (shownCols.some((c) => c.kind === 'calc')) notes.push(tx('measure.calcNote'));
  const guessed = shownCols.filter((c) => c.guess).map((c) => c.slot);
  if (guessed.length) notes.push(tx('measure.guess', { slots: guessed.join(', ') }));
  if (total > MAX_COLUMNS) notes.push(tx('measure.capped', { shown: columns.length, total }));
  if (busy) notes.push(tx('fc.events.counting', busy));
  if (flash) notes.push(flash);
  const about = tx(defs?.slots?.length ? 'measure.about' : 'measure.aboutOwn');
  return { label: tx('measure.table'), about, settingsNote, statusNote: notes.join(' '), stats, histo, rules, columns: out };
}

export function createAnnouncer({ write, t }) {
  const tx = translator(t), expected = new Map();
  return {
    expect(slots) { for (const slot of slots) expected.set(slot, false); },
    forget(slots) { for (const slot of slots) expected.delete(slot); },
    reset() { expected.clear(); },
    paint(columns) {
      const out = [];
      for (const [slot, told] of expected) {
        const c = columns.find((x) => x.slot === slot);
        if (!c) expected.delete(slot);
        else if (c.empty) {
          out.push(tx('measure.live.removed', { slot }));
          expected.delete(slot);
        } else if (c.say !== null) {
          out.push(`${c.head}: ${c.say}`);
          expected.delete(slot);
        } else if (!told) {
          out.push(tx('measure.live.computing', { column: c.head }));
          expected.set(slot, true);
        }
      }
      if (out.length) write(out.join(' '));
    },
  };
}

/** Wait for the live table without owning any of its compute jobs. */
export function createMeasureWaiters({ progress, unavailable, setTimer, clearTimer }) {
  const waiters = new Set();
  return {
    settled({ signal, timeout = Infinity, onProgress } = {}) {
      return new Promise((resolve, reject) => {
        const error = unavailable();
        if (error) { reject(error); return; }
        checkAborted(signal);
        let timer = null, previous;
        const finish = (value, failure) => {
          if (!waiters.delete(waiter)) return;
          if (timer !== null) clearTimer(timer);
          signal?.removeEventListener?.('abort', abort);
          if (failure) reject(failure);
          else resolve(value);
        };
        const abort = () => {
          try { checkAborted(signal); } catch (failure) { finish(false, failure); }
        };
        const waiter = {
          fail: (failure) => finish(false, failure),
          notify({ done, total }) {
            if (previous?.done !== done || previous?.total !== total) {
              previous = { done, total };
              try { onProgress?.({ done, total }); } catch (failure) { finish(false, failure); }
            }
            if (done === total) finish(true);
          },
        };
        waiters.add(waiter);
        signal?.addEventListener?.('abort', abort, { once: true });
        if (Number.isFinite(timeout)) timer = setTimer(() => finish(false), Math.max(0, timeout));
        waiter.notify(progress());
      });
    },
    notify() {
      if (!waiters.size) return;
      const value = progress();
      for (const waiter of waiters) waiter.notify(value);
    },
    rejectAll(error) { for (const waiter of waiters) waiter.fail(error); },
  };
}

// ---------------------------------------------------------------------------------------------
// DOM view

function setText(el, value) {
  if (el.textContent !== value) el.textContent = value;
}
function setAttr(el, name, value) {
  if (value === null) { if (el.hasAttribute(name)) el.removeAttribute(name); } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/**
 * Mount the table in `host` (hidden until shown). context: columnInput's ctx plus sourceName(n)
 * (the header's name of trace n) and perDivOf(n) (its V/div, or null). onLayout(shown) runs when
 * visibility changes. Returns {available, shown(), toggle(on?), sync({continuous}), dispose()}.
 */
export function createMeasureTable(host, { t, defs, profile = 'hdo', runner, context, history, onLayout = () => {},
  onEditSlot = () => {}, onMakeFc, onSetup = () => {}, onSlotsChanged = () => {}, onProfileChanged = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const defaultProfile = profile, level = levelPercent(defs), histo = defs?.histoOn === true;
  const imported = tableColumns(defs);
  const operands = new Map(operandColumns(defs).map((c) => [c.slot, c]));
  const initial = imported.columns.map((c) => {
    const record = operands.get(c.slot) ?? c;
    operands.delete(c.slot);
    return record;
  }).concat([...operands.values()]);
  const state = createSlotState({ slots: initial, history, onChange: slotsChanged });
  const tx = translator(t);
  const summaryOf = summaryCache(), pairSummaryOf = pairSummaryCache();
  const histogramSummaryOf = histogramSummaryCache(histogramSummary);
  const headerSummaryOf = summaryCache((_, h, param) => headerSummary(h, param)).bind(null, 'header');
  const pairsShown = new Map();
  let menus = null, busy = null, flashText = '', flashTimer = null;
  const display = (w) => { const n = resolveSource(w, context.names()); return n ? context.sourceName(n) : w; };
  const perDivOf = (n) => (n ? context.perDivOf?.(n) ?? null : null);
  const jobs = createMeasureJobs({ runner, setTimer, clearTimer, onChange: () => paint() });
  let columns = [], inputs = [], signature = null, slotsDirty = false;
  let computeRows = [], calcRows = [], inputBySlot = new Map(), calcMemo;
  let shown = false, stats = defs?.statsOn !== false, disposed = false, tipFor = null;
  let lastFrame = null;

  function count() { return columnsOf(state.slots()).filter((c) => c.kind !== 'empty').length; }

  function progress() {
    if (!shown || disposed) return { done: 0, total: 0 };
    if (!lastFrame || slotsDirty) return { done: 0, total: count() };
    const { bySlot, calcs } = lastFrame;
    let done = 0, total = 0;
    for (const { slot } of computeRows) {
      const input = inputBySlot.get(slot);
      if (input?.status === 'waiting') total++;
      else if (input?.key || input?.jobs?.length) {
        total++;
        if (!bySlot.get(slot)?.pending) done++;
      }
    }
    for (const { slot, kind } of columns) {
      if (kind !== 'calc') continue;
      total++;
      const calc = calcs?.get(slot);
      if (calc && calc.state !== 'pending' && !calc.stale) done++;
    }
    return { done, total };
  }

  const unavailable = () => disposed ? new Error('measure table disposed') : shown ? null : new Error('measure table hidden');
  const waits = createMeasureWaiters({ progress, unavailable, setTimer, clearTimer });

  function snapshot() {
    const frame = shown && !disposed && !slotsDirty ? lastFrame : null;
    const current = frame ? columns : columnsOf(state.slots());
    return buildMeasureSnapshot({
      columns: current, defs, profile, resolve, signalName: context.sourceName,
      inputs: frame ? inputs : current.map(() => ({ status: 'computing' })),
      views: frame?.views, calcs: frame?.calcs, summaryOf, pairSummaryOf, histogramSummaryOf, headerSummaryOf,
    });
  }

  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  host.hidden = true;
  host.setAttribute('role', 'region');
  host.tabIndex = 0;
  const about = make('p', 'visually-hidden');
  about.id = 'scope-measure-about';
  const table = make('table', 'measure-table');
  table.setAttribute('aria-describedby', 'scope-measure-about');
  const caption = make('caption', 'visually-hidden');
  const colgroup = make('colgroup');
  colgroup.append(make('col', 'measure-label-col'));
  const slotCol = make('col');
  colgroup.append(slotCol);
  const headRow = make('tr');
  const button = (cls, label) => {
    const b = make('button', cls, label);
    b.type = 'button';
    b.setAttribute('aria-haspopup', 'dialog');
    b.setAttribute('aria-expanded', 'false');
    return b;
  };
  const corner = make('th', 'measure-corner');
  corner.scope = 'col';
  const setup = button('measure-setup', ROW_LABELS.corner);
  corner.append(setup);
  headRow.append(corner);
  const heads = [];
  const thead = make('thead');
  thead.append(headRow);
  const tbody = make('tbody');
  const rows = {}, cells = {};
  for (const r of ['value', ...STAT_ROWS, 'status', 'histicon']) {
    const tr = make('tr');
    tr.dataset.row = r;
    const th = make('th', null, ROW_LABELS[r] ?? r);
    th.scope = 'row';
    tr.append(th);
    if (STAT_ROWS.includes(r) || r === 'histicon') tr.hidden = true;
    rows[r] = tr;
    tbody.append(tr);
  }
  const statusLabel = rows.status.firstElementChild;
  statusLabel.classList.add('measure-status-label');
  let icons = [], histicons = [];
  function headerOf(name) {
    return heads.find((th) => th.dataset.slot === name)?.firstElementChild ?? null;
  }
  const measureDrag = bindMeasureDrag(table, {
    canCopy(from, to) {
      const source = state.slots().find((s) => s.slot === from);
      return from !== to && source && source.kind !== 'empty' && !source.hidden;
    },
    onCopy(from, to) {
      const records = state.slots();
      const source = records.find((s) => s.slot === from);
      const target = records.find((s) => s.slot === to);
      if (source?.kind !== 'calc' || (target?.calc?.a && target.calc.b)) return state.copy(from, to);
      const button = headerOf(to);
      if (!button) return false;
      onEditSlot(to, button, { calcOp: source.calc.op });
      return true;
    },
  });
  function canDropTrace(slot, trace) {
    if (!shown || disposed || !headerOf(slot) || !context.names().includes(trace)) return false;
    const target = state.slots().find((s) => s.slot === slot);
    return target?.kind !== 'calc' && resolve(target?.source) !== trace;
  }
  function dropTrace(slot, trace) {
    if (!canDropTrace(slot, trace)) return false;
    const target = state.slots().find((s) => s.slot === slot);
    if (target && target.kind !== 'empty') return state.assignSource(slot, trace);
    onEditSlot(slot, headerOf(slot), { source: trace });
    return true;
  }
  function build(cols) {
    measureDrag.setDropTarget(null);
    hideTip();
    const active = doc.activeElement;
    const focused = active?.closest?.('[data-slot]')?.dataset.slot
      ?? doc.getElementById?.(active?.closest?.('.measure-head-menu')?.getAttribute('aria-labelledby'))?.dataset.slot;
    menus?.dispose();
    host.style.setProperty('--measure-cols', String(cols.length));
    slotCol.span = cols.length;
    // Slot indices are contiguous. Keep each surviving button as the popover's anchor.
    while (heads.length > cols.length) heads.pop().remove();
    for (const { slot } of cols.slice(heads.length)) {
      const th = make('th'), b = button();
      th.scope = 'col';
      th.dataset.slot = b.dataset.slot = slot;
      th.append(b);
      heads.push(th);
      headRow.append(th);
    }
    const menuHeaders = [];
    for (const [i, c] of cols.entries()) {
      const b = heads[i].firstElementChild;
      b.className = c.kind === 'empty' ? '' : 'measure-head';
      b.id = `measure-head-${c.slot}`;
      b.setAttribute('aria-haspopup', c.kind === 'empty' ? 'dialog' : 'menu');
      if (c.kind !== 'empty') menuHeaders.push({ button: b, slot: c.slot });
    }
    const colOf = (slot) => columns.find((c) => c.slot === slot);
    menus = createMeasureMenus(host, menuHeaders, {
      t: tx, state: (slot) => menuState(colOf(slot), context, busy), onEdit: onEditSlot,
      onMakeFc: onMakeFc && ((op, slot) => onMakeFc({ op, col: colOf(slot), profile, level })),
    });
    for (const [r, tr] of Object.entries(rows)) {
      cells[r] = cols.map(({ slot }) => {
        const cell = make('td');
        cell.dataset.slot = slot;
        return cell;
      });
      tr.replaceChildren(tr.firstElementChild, ...cells[r]);
    }
    icons = cols.map((c, i) => {
      if (c.kind === 'empty') return null;
      const icon = make('span', 'measure-icon');
      icon.dataset.slot = c.slot;
      icon.setAttribute('role', 'img');
      cells.status[i].append(icon);
      return icon;
    });
    histicons = histo ? cols.map((c, i) => {
      if (['empty', 'pair', 'histogram', 'header', 'calc'].includes(c.kind)) return null;
      const ns = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS(ns, 'svg'), path = doc.createElementNS(ns, 'path');
      svg.setAttribute('class', 'measure-histicon');
      svg.setAttribute('viewBox', '0 0 64 16');
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('role', 'img');
      svg.append(path);
      cells.histicon[i].append(svg);
      return { svg, path };
    }) : [];
    if (focused && (!active.isConnected || active.closest('.measure-head-menu'))) (headerOf(focused) ?? setup).focus();
  }
  const clickHead = (e) => {
    const b = e.target.closest('button');
    if (b === setup) onSetup(b);
    else if (b?.dataset.slot && b.getAttribute('aria-haspopup') === 'dialog') onEditSlot(b.dataset.slot, b);
  };
  thead.addEventListener('click', clickHead);
  table.append(caption, colgroup, thead, tbody);
  const bar = make('div', 'scope-measure-bar');
  bar.hidden = true;
  const label = make('label'), ruleText = make('span');
  const select = make('select', 'scope-measure-profile');
  const options = MEASURE_PROFILES.map((p) => {
    const option = make('option');
    option.value = p;
    select.append(option);
    return option;
  });
  label.append(ruleText, select);
  bar.append(label);
  const onRules = () => {
    const before = profile, after = select.value;
    if (!MEASURE_PROFILES.includes(after) || before === after) return;
    const apply = (p) => {
      profile = p;
      sync();
      onProfileChanged();
    };
    if (history) history.perform({ undo: () => apply(before), redo: () => apply(after) });
    else apply(after);
  };
  select.addEventListener('change', onRules);

  const settings = make('p', 'measure-settings');
  settings.hidden = true;
  const note = make('span');
  note.id = 'scope-measure-status-note';
  note.hidden = true;
  const tip = make('div', 'scope-measure-tip');
  tip.setAttribute('aria-hidden', 'true');
  tip.hidden = true;
  const eventNote = make('p', 'measure-event-note');
  eventNote.setAttribute('role', 'status');
  eventNote.hidden = true;
  const probe = make('div', 'measure-probe');
  probe.setAttribute('aria-hidden', 'true');
  host.replaceChildren(about, table, bar, settings, note, tip, probe, eventNote);
  const live = make('p', 'visually-hidden');
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');
  host.after(live);
  let liveTimer = null;
  function clearLive() {
    if (liveTimer !== null) clearTimer(liveTimer);
    liveTimer = null;
    setText(live, '');
  }
  const announcer = createAnnouncer({ t, write(text) {
    clearLive();
    liveTimer = setTimer(() => { liveTimer = null; setText(live, text); }, 50);
  } });

  function slotsChanged(changed, reason) {
    slotsDirty = true;
    for (const slot of changed) {
      jobs.forget(slot);
      jobs.forget(slot + PAIR_SLOT);
      pairsShown.delete(slot);
    }
    clearLive();
    if (shown && (reason === 'edit' || reason === 'undo' || reason === 'redo')) announcer.expect(changed);
    else announcer.forget(changed);
    onSlotsChanged(changed, reason);
  }

  // Column floor: the widest value or statistic text shown so far, measured in the table's font
  // (a probe with the cells' font), so values are never cut. It only grows: no jitter. A text is
  // measured once; only a new text costs a layout, so panning (old values stay) costs none.
  const widths = new Map(); // text -> CSS px
  let floor = 0, fontStatus = null;
  function measure(texts) {
    const status = doc.fonts?.status ?? 'loaded';
    if (status !== fontStatus) { fontStatus = status; widths.clear(); } // a web font arrived: measure again
    if (widths.size > 4096) widths.clear();
    const fresh = [...new Set(texts.filter((s) => s && !widths.has(s)))];
    if (fresh.length) {
      if (!host.getClientRects().length) return; // not rendered (another tab): later
      const spans = fresh.map((s) => make('span', null, s));
      probe.replaceChildren(...spans);
      spans.forEach((span, i) => widths.set(fresh[i], span.getBoundingClientRect().width));
      probe.replaceChildren();
    }
    let max = floor;
    for (const s of texts) max = Math.max(max, widths.get(s) ?? 0);
    if (max > floor) {
      floor = max;
      host.style.setProperty('--measure-floor', `${Math.ceil(floor)}px`);
    }
  }

  // The scope's message bar: explanations on hover or focus (WS p. 61).
  const tipText = (target) => target === statusLabel ? note.textContent : target.getAttribute('aria-label') ?? '';
  function showTip(target) {
    tipFor = target;
    tip.textContent = tipText(target);
    tip.hidden = false;
    tip.style.left = '4px'; // Measure the full tip before anchoring it near the right edge.
    const r = target.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const vw = doc.documentElement.clientWidth, vh = doc.documentElement.clientHeight;
    const x = Math.max(4, Math.min(r.right - w, vw - w - 4));
    let y = r.top - 4 - h;
    if (y < 4) y = r.bottom + 4;
    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(Math.max(4, Math.min(y, vh - h - 4)))}px`;
  }
  function hideTip() {
    tipFor = null;
    tip.hidden = true;
  }
  const iconOf = (target) => target?.closest?.('.measure-icon[tabindex="0"]') ?? null;
  const targetOf = (target) => (target === statusLabel && statusLabel.tabIndex === 0 ? statusLabel : iconOf(target));
  const escapeTip = (e) => { if (e.key === 'Escape' && tipFor) hideTip(); };
  const listeners = {
    pointerover: (e) => { const target = targetOf(e.target); if (target && target !== tipFor) showTip(target); },
    pointerout: (e) => { if (tipFor && targetOf(e.target) === tipFor && !tipFor.contains(e.relatedTarget)) hideTip(); },
    focusin: (e) => { const target = targetOf(e.target); if (target) showTip(target); else hideTip(); },
    focusout: () => hideTip(),
    keydown: (e) => { if (e.key === 'Escape' && tipFor) { e.preventDefault(); hideTip(); } },
  };
  for (const [type, fn] of Object.entries(listeners)) host.addEventListener(type, fn);
  win?.addEventListener('scroll', hideTip, { capture: true, passive: true });
  win?.addEventListener('resize', hideTip);
  win?.addEventListener('keydown', escapeTip);

  function setIcon(icon, status) {
    const cls = `measure-icon is-${status.icon}`;
    if (icon.className !== cls) {
      icon.className = cls;
      icon.innerHTML = ICONS[status.icon];
    }
    setAttr(icon, 'aria-label', status.text);
    setAttr(icon, 'tabindex', status.icon === 'ok' ? '-1' : '0');
  }

  function update(model) {
    setAttr(host, 'aria-label', model.label);
    setText(caption, model.label);
    setText(about, model.about);
    setText(settings, model.settingsNote);
    settings.hidden = !model.settingsNote;
    setText(note, model.statusNote);
    setAttr(statusLabel, 'tabindex', model.statusNote ? '0' : doc.activeElement === statusLabel ? '-1' : null);
    setAttr(statusLabel, 'aria-describedby', model.statusNote ? note.id : null);
    const shownRows = model.stats ? ['value', ...STAT_ROWS] : ['value'];
    measure(model.columns.flatMap((m) => (m.cells ? shownRows.map((r) => m.cells[r]) : [])));
    for (const r of STAT_ROWS) rows[r].hidden = !model.stats;
    rows.histicon.hidden = !model.histo;
    bar.hidden = !model.rules.shown;
    if (select.value !== model.rules.value) select.value = model.rules.value;
    setText(ruleText, tx('measure.rulesLabel'));
    options.forEach((option) => setText(option, tx(`measure.profile.${option.value}`)));
    setAttr(setup, 'title', tx('measure.setupTitle'));
    model.columns.forEach((m, i) => {
      const b = heads[i].firstElementChild;
      setText(b, m.head);
      setAttr(heads[i], 'title', m.title);
      setAttr(b, 'title', m.title);
      setAttr(b, 'aria-label', m.empty ? tx('measure.emptyName', { slot: m.slot }) : null);
      for (const r of ['value', ...STAT_ROWS]) {
        const td = cells[r][i];
        setText(td, m.cells ? m.cells[r] : '');
        if (td.classList.contains('is-stale') !== m.stale) td.classList.toggle('is-stale', m.stale);
      }
      if (icons[i] && m.status) setIcon(icons[i], m.status);
      if (histicons[i] && m.histicon) {
        const { svg, path } = histicons[i];
        setAttr(path, 'd', m.histicon.d);
        setAttr(svg, 'aria-label', m.histicon.label);
      }
    });
    const message = [busy && tx('fc.events.counting', busy), flashText].filter(Boolean).join(' ');
    setText(eventNote, message);
    eventNote.hidden = !message;
    menus?.refresh();
    if (tipFor) {
      if (!targetOf(tipFor)) hideTip();
      else if (tip.textContent !== tipText(tipFor)) showTip(tipFor);
    }
  }

  function jobViews() {
    return new Map(computeRows.map((c) => {
      const slot = c.slot;
      const first = jobs.view(c.slot);
      if (c.kind !== 'pair') return [slot, first];
      const second = jobs.view(c.slot + PAIR_SLOT);
      const pending = first.pending || second.pending;
      const error = first.error ?? second.error;
      if (!pending && first.result && second.result) {
        pairsShown.set(slot, { result: [first.result, second.result], input: inputBySlot.get(slot), profile });
      } else if (!pending) pairsShown.delete(c.slot);
      return [slot, { pending, error, ...pairsShown.get(slot) }];
    }));
  }

  function calcResults(views) {
    if (!calcRows.length) { calcMemo = null; return undefined; }
    const deps = [profile], bySlot = new Map();
    for (const c of calcRows) {
      bySlot.set(c.slot, c);
      const input = inputBySlot.get(c.slot), view = views.get(c.slot);
      deps.push(c, input.status, input.header, input.secondHeader, input.unit, input.vUnit, input.last, view?.pending);
      if (c.kind === 'pair') deps.push(view?.result?.[0], view?.result?.[1]);
      else deps.push(view?.result);
    }
    if (calcMemo?.deps.length === deps.length && deps.every((d, i) => Object.is(d, calcMemo.deps[i]))) return calcMemo.results;
    const operandOf = (slot) => {
      const c = bySlot.get(slot), input = inputBySlot.get(slot), view = views.get(slot);
      if (input?.status === 'waiting') return { state: 'pending' };
      if (!c || input.status) return { state: 'none' };
      const kind = summaryKind(c, input, view, profile);
      const s = c.kind === 'header' ? headerSummaryOf(input.header, c.param)
        : resultSummary(c, input, view, profile, kind, summaryOf, pairSummaryOf, histogramSummaryOf);
      if (!Number.isFinite(s?.value)) return { state: view.pending ? 'pending' : 'none' };
      const series = input.segmentCount > 1 && !Number.isInteger(c.segment);
      const acq = (view.input ?? input).header;
      let source = view.result, valueOf;
      if (kind === 'cyclic') valueOf = (g) => cycleMeasurements(g).values?.[c.param];
      if (c.kind === 'thd') valueOf = (g) => g.measurements?.thd?.value;
      if (c.kind === 'edge') valueOf = (g) => g.edges?.parameters?.[c.param]?.value;
      if (c.kind === 'histogram') valueOf = (g) => g.histogram && histogramParameter(c.param, g.histogram, c.args).value;
      if (c.kind === 'pair' && series) {
        source = { segments: {
          [Symbol.iterator]: () => pairSegmentMetrics(c, view.input ?? input, ...view.result, view.profile ?? profile),
        } };
        valueOf = (g) => g.metric.value;
      }
      const unit = c.kind === 'pair' ? (c.param === 'phase' ? '°' : 's')
        : c.kind === 'histogram' ? (HISTOGRAM_PARAMS[c.param].count ? '' : horizontalUnit(input.unit))
        : paramUnit(c.param, input.vUnit, input.unit) ?? '';
      return { state: 'ok', value: s.value, unit, status: s.status, acq, stale: view.pending,
        unpaired: series && c.kind === 'pair' && !sameAcquisition(acq, (view.input ?? input).secondHeader),
        segments: series ? segmentValues(source, c.param, input.segmentCount, valueOf) : null };
    };
    const tokens = [];
    let memoryLimited = false;
    try {
      const results = evaluateCalcs(calcRows, operandOf, {
        keepSeries: false,
        allocate(length) {
          tokens.push(runner.reserve(length * Float64Array.BYTES_PER_ELEMENT));
          return new Float64Array(length);
        },
        onError(error) {
          if (error?.key !== BUDGET_KEY) throw error;
          memoryLimited = true;
          return { status: 'memory', vars: { bytes: error.vars.bytes, available: error.vars.available } };
        },
      });
      // A competing job can free memory without changing any operand.
      calcMemo = memoryLimited ? null : { deps, results };
      return results;
    } finally {
      for (const token of tokens) runner.release(token);
    }
  }

  function paint() {
    if (disposed || !shown || slotsDirty) return;
    const bySlot = jobViews(), views = columns.map((c) => bySlot.get(c.slot));
    const calcs = calcResults(bySlot);
    const model = buildMeasureModel({ columns, inputs, views, defs, profile, level, histo, stats, t, display, perDivOf,
      total: Math.max(imported.total, columns.length), summaryOf, pairSummaryOf, histogramSummaryOf, headerSummaryOf,
      calcs, busy, flash: flashText });
    lastFrame = { bySlot, views, calcs, model };
    update(model);
    announcer.paint(model.columns);
    waits.notify();
  }

  function toggle(on = !shown) {
    on = Boolean(on) && !disposed;
    if (on === shown) return shown;
    shown = on;
    host.hidden = !on;
    if (!on) {
      lastFrame = null;
      waits.rejectAll(unavailable());
      measureDrag.reset();
      hideTip();
      menus?.close();
      jobs.pause();
      announcer.reset();
      clearLive();
    }
    onLayout(shown);
    return shown;
  }

  function setView(v) {
    if (typeof v?.stats === 'boolean') stats = v.stats;
    if (typeof v?.show === 'boolean') toggle(v.show);
    paint();
  }

  /** Once per scope frame: compares each column's range key, starts or cancels jobs, repaints. */
  function sync({ continuous = false } = {}) {
    if (disposed || !shown) return;
    columns = columnsOf(state.slots());
    const sig = columns.map((c) => c.slot + c.kind).join();
    if (sig !== signature) { signature = sig; build(columns); }
    const frameContext = { ...context, profile };
    const visible = columns.filter((c) => c.kind !== 'empty'), formulas = visible.filter((c) => c.kind === 'calc');
    computeRows = formulas.length ? calcInputs(state.slots(), visible) : visible;
    calcRows = formulas.length ? calcInputs(computeRows, formulas) : [];
    const jobInputs = computeRows.map((c) => columnInput(c, frameContext));
    inputBySlot = new Map(computeRows.map((c, i) => [c.slot, jobInputs[i]]));
    inputs = columns.map((c) => inputBySlot.get(c.slot));
    jobs.sync(jobPlan(computeRows, jobInputs, { profile, level, histo }), { continuous: continuous && !slotsDirty });
    slotsDirty = false;
    paint();
  }

  const resolve = (w) => resolveSource(w, context.names());
  toggle(initialShown(defs, imported.columns));

  return {
    available: true,
    shown: () => shown,
    count,
    snapshot,
    progress,
    settled: waits.settled,
    model: () => (slotsDirty ? null : lastFrame?.model ?? null),
    setBusy(vars) { busy = vars; paint(); },
    flash(text) {
      if (flashTimer !== null) clearTimer(flashTimer);
      flashText = text;
      flashTimer = setTimer(() => { flashTimer = null; flashText = ''; paint(); }, 10000);
      paint();
    },
    toggle,
    canDropTrace,
    dropTrace,
    slotAt: measureDrag.slotAt,
    setDropTarget: measureDrag.setDropTarget,
    slot: (name) => state.slots().find((s) => s.slot === name) ?? null,
    slots: state.slots,
    edit: state.edit,
    remove: state.remove,
    nextFree: () => nextFree(state.slots()),
    headerOf,
    focusSlot: (name) => headerOf(name)?.focus(),
    stats: () => stats,
    setStats(on) { setView({ stats: Boolean(on) }); },
    view: () => ({ show: shown, stats }),
    setView,
    serialize: () => serializeMeasure({ show: shown, stats, slots: state.slots(), profile }),
    load(v, { slots: withSlots = true } = {}) {
      announcer.reset();
      clearLive();
      const previousProfile = profile;
      if (withSlots) {
        profile = MEASURE_PROFILES.includes(v?.profile) ? v.profile : defaultProfile;
        if (Array.isArray(v?.slots)) state.replace(v.slots.map(slotFromEntry));
      }
      if (v) setView(v);
      if (profile !== previousProfile) sync();
    },
    slotSources: () => state.slots().map((s) => ({ slot: s.slot, sources: writtenSources(s).map((w) => resolve(w) ?? w) }))
      .filter((e) => e.sources.length),
    clearSources: (traces) => state.clear(slotsUsing(state.slots(), traces, resolve)),
    clearSlots: state.clear,
    restoreSlots: state.restore,
    unresolved: () => [...new Set(state.slots().flatMap(writtenSources).filter((w) => !resolve(w)))],
    sync,
    dispose() {
      disposed = true;
      lastFrame = null;
      waits.rejectAll(unavailable());
      measureDrag.dispose();
      menus?.dispose();
      pairsShown.clear();
      if (flashTimer !== null) clearTimer(flashTimer);
      jobs.dispose();
      clearLive();
      live.remove();
      thead.removeEventListener('click', clickHead);
      select.removeEventListener('change', onRules);
      for (const [type, fn] of Object.entries(listeners)) host.removeEventListener(type, fn);
      win?.removeEventListener('scroll', hideTip, true);
      win?.removeEventListener('resize', hideTip);
      win?.removeEventListener('keydown', escapeTip);
      hideTip();
    },
  };
}
