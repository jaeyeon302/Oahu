// Measure table (B1): the Setup.lss P slots measured over each source's current window, laid out
// as on the instrument's screen (HDO4000 manual p. 53, WaveSurfer 4000HD manual p. 61): a label
// column (Measure, value, the statistics, status), then one right-aligned column per slot.
//
// Everything above createMeasureTable is DOM-free (tests run in Node and JavaScriptCore). The view
// reaches the document only through its host element. Read-only: nothing here edits Setup.lss.

import { formatSI, formatStep } from './descriptors.js';
import { BUDGET_KEY } from './compute-jobs.js';
import { CompensatedSum, relativeTo } from './measure.js';
import { blockPlan, readBlocks, codesToValues } from './range-decode.js';
import { segmentTable } from './segments.js';
import { combineUnits } from './functions.js';
import { horizontalUnit } from './zoom.js';
import { decimalBytes } from './format.js';

export const I18N = {
  en: {
    'measure.button': 'Measure',
    'measure.turnOn': 'Turn the measure table on',
    'measure.turnOff': 'Turn the measure table off',
    'measure.table': 'Measurements',
    'measure.about': "P slots from Setup.lss, measured over each source's current window. Each column is one slot; its rows are the value, the statistics and the status.",
    'measure.gateIgnored': 'The Setup.lss measure gate is not applied.',
    'measure.wholeRange': "RMS and Sdev use every sample in the range; the instrument's cycle rule (HDO: up to 100 whole cycles) is not applied, so its screen can differ.",
    'measure.segments': 'Sources with several segments: value is the last segment; mean, min, max, sdev and num cover all saved segments.',
    'measure.segmentsValue': 'Sources with several segments: value is the last segment.',
    'measure.guess': 'Unconfirmed measurement names: {slots}.',
    'measure.capped': 'Showing {shown} of {total} slots.',
    'measure.status.ok': 'Valid value',
    'measure.status.not-computed': 'Not computed',
    'measure.status.last-segment-empty': 'The last segment has no samples in range',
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
    'compute.memory-budget': 'Not enough memory: needs {bytes}, {available} free',
  },
  ko: {
    'measure.button': '측정',
    'measure.turnOn': '측정 표 켜기',
    'measure.turnOff': '측정 표 끄기',
    'measure.table': '측정값',
    'measure.about': 'Setup.lss의 P 슬롯을 각 소스의 현재 표시 범위에서 측정합니다. 열마다 슬롯 하나이고, 행은 값·통계·상태입니다.',
    'measure.gateIgnored': 'Setup.lss의 측정 게이트는 적용하지 않습니다.',
    'measure.wholeRange': 'RMS와 Sdev는 범위 안의 모든 샘플로 계산합니다. 장비의 주기 규칙(HDO: 최대 100주기)은 적용하지 않으므로 장비 화면과 다를 수 있습니다.',
    'measure.segments': '세그먼트가 여러 개인 소스: value는 마지막 세그먼트, mean·min·max·sdev·num은 저장된 세그먼트 전체입니다.',
    'measure.segmentsValue': '세그먼트가 여러 개인 소스: value는 마지막 세그먼트입니다.',
    'measure.guess': '추정한 측정 이름: {slots}.',
    'measure.capped': '슬롯 {total}개 중 {shown}개만 표시합니다.',
    'measure.status.ok': '유효한 값',
    'measure.status.not-computed': '계산하지 않음',
    'measure.status.last-segment-empty': '마지막 세그먼트에는 범위 안 샘플 없음',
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
    return typeof s === 'string' && s !== key ? s : fill(I18N.en[key] ?? key, vars);
  };
}

// ---------------------------------------------------------------------------------------------
// Constants

/** Parameters measure.js computes (createMeasurementAccumulator values). */
const SCALAR = new Set(['max', 'min', 'peakToPeak', 'mean', 'rms', 'sdev', 'area', 'numPoints', 'first', 'last', 'xMax', 'xMin']);
/** In the source's vertical unit: shown at the readout resolution of its V/div. */
const VERTICAL = new Set(['max', 'min', 'peakToPeak', 'mean', 'rms', 'sdev', 'first', 'last']);
const TWO_SOURCE = new Set(['skew', 'phase', 'dtimeAtLevel', 'setup', 'hold']);
// Header text: the HDO manual's screen abbreviation where it gives one (pp. 51-52), else the MAUI
// remote mnemonic in lower case (pp. 7-60 to 7-63). Screen texts: not translated.
const MNEMONIC = Object.freeze({
  max: 'max', min: 'min', peakToPeak: 'pkpk', mean: 'mean', rms: 'rms', sdev: 'sdev', area: 'area',
  numPoints: 'npoints', first: 'frst', last: 'last', xMax: 'xmax', xMin: 'xmin', halfPeriod: 'hper', thd: 'thd',
});
/** Statistic rows with StatsOn, in the scope's order (HDO p. 53; MAUI p. 5-25). */
export const STAT_ROWS = Object.freeze(['mean', 'min', 'max', 'sdev', 'num']);
const ROW_LABELS = Object.freeze({ corner: 'Measure', value: 'value', status: 'status' });
export const MAX_COLUMNS = 64;
/** Tolerance in samples on a window edge, as Save ▸ Data (export-dialog.js). */
const EDGE = 1e-6;
const NONE = '---';

const svg = (body) => `<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">${body}</svg>`;
/** Status icons: a shape each, so colour is never the only signal. */
const ICONS = Object.freeze({
  ok: svg('<path d="M2 6.4l2.6 2.6L10 3.2" fill="none" stroke="#008A00" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
  warn: svg('<path d="M6 1.2L11.3 10.8H0.7Z" fill="#FFD400" stroke="#000" stroke-width="1" stroke-linejoin="round"/>' +
    '<path d="M6 4.4v3.1" stroke="#000" stroke-width="1.4" stroke-linecap="round"/><circle cx="6" cy="9.2" r="0.75" fill="#000"/>'),
  busy: svg('<circle cx="2.2" cy="6" r="1.3" fill="#666"/><circle cx="6" cy="6" r="1.3" fill="#666"/><circle cx="9.8" cy="6" r="1.3" fill="#666"/>'),
  off: svg('<circle cx="6" cy="6" r="4.3" fill="none" stroke="#666" stroke-width="1.4"/><path d="M3 9L9 3" stroke="#666" stroke-width="1.4"/>'),
});

/** Status codes the model knows; any other maps to 'failed'. */
const CODES = new Set(['ok', 'computing', 'waiting', 'missing-source', 'read-failed', 'no-range', 'no-data',
  'insufficient-data', 'partial-data', 'clipped', 'numeric-overflow', 'unit', 'memory', 'failed', 'last-segment-empty', 'not-computed']);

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
  // Off (MAUI pp. 2-17, 4-22), cleared (Null, None), or no slot of this index.
  const off = !s || s.empty === true || /^none$/i.test(engine) || s.view === false || !engine;
  const kind = off ? 'empty' : SCALAR.has(s.param) ? 'scalar' : 'other';
  const source = rawText(s, 'source1');
  return {
    slot, kind, param: off ? null : s.param ?? null, engine: engine || null,
    mnemonic: off ? null : Object.hasOwn(MNEMONIC, s.param ?? '') ? MNEMONIC[s.param] : engine.toLowerCase(),
    guess: kind === 'scalar' && s.engineConfidence === 'guess',
    source,
    sources: [source, rawText(s, 'source2')].filter(Boolean),
    gate: [rawNumber(s, 'gatestart'), rawNumber(s, 'gatestop')],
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
  for (let i = 1; i <= Math.min(total, MAX_COLUMNS); i++) columns.push(column(`P${i}`, bySlot.get(i)));
  return { columns, total };
}

/** Shown at open: Setup.lss ShowMeasure, else whether any slot is defined. */
export function initialShown(defs, columns) {
  return columns.length > 0 && (defs?.show === true || (defs?.show == null && columns.some((c) => c.kind !== 'empty')));
}

/** "P1:mean(Ia)", "P5:skew(Ia,C2)", "P9:- - -". display(written) gives a written source's shown name. */
export function headText(col, display = (w) => w) {
  if (col.kind === 'empty') return `${col.slot}:- - -`;
  const sources = TWO_SOURCE.has(col.param) ? col.sources : col.source ? [col.source] : [];
  return sources.length ? `${col.slot}:${col.mnemonic}(${sources.map(display).join(',')})` : `${col.slot}:${col.mnemonic}`;
}

/** The trace a written source names: exact, else one case-insensitive match; never a prefix. */
export function resolveSource(written, names) {
  if (typeof written !== 'string' || !written.trim() || !Array.isArray(names)) return null;
  const w = written.trim();
  if (names.includes(w)) return w;
  const folded = w.toLowerCase();
  const found = names.filter((n) => typeof n === 'string' && n.toLowerCase() === folded);
  return found.length === 1 ? found[0] : null;
}

/** What a column's numbers depend on (plan2-review §3); columns with one key share a job. */
export function rangeKey({ source, unit, window, segment = 'all', gate = null, revision = 0 }) {
  return JSON.stringify([source, unit, window ? [window.tStart, window.tEnd] : 'record', segment,
    gate && [gate.start, gate.stop], revision]);
}

/**
 * One column's input for this frame: a status when it cannot be computed, else its range key and
 * job spec. ctx: {names(), sourceOf(n), header(src), failed(src), unitOf(n), windowOf(n),
 * revision(src)}; header(src) is the parsed TRC header, undefined while read, null if unreadable.
 */
export function columnInput(col, ctx) {
  if (col.kind === 'empty') return { status: null };
  if (col.kind !== 'scalar') return { status: 'not-computed' };
  const name = resolveSource(col.source, ctx.names());
  if (!name) return { status: 'missing-source', vars: { name: col.source ?? '—' } };
  const src = ctx.sourceOf(name);
  const h = ctx.failed(src) ? null : ctx.header(src); // starts reading the header once
  if (h === null) return { name, status: 'read-failed', vars: { name } };
  const unit = ctx.unitOf(name); // settled in the same task as the header
  if (!h || typeof unit !== 'string') return { name, status: 'waiting', vars: { name } };
  const vUnit = typeof h.vUnit === 'string' ? h.vUnit.trim() : '';
  if (col.param === 'area' && /^dB/i.test(vUnit)) return { name, status: 'unit', vars: { unit: vUnit } };
  const w = ctx.windowOf(name);
  if (!w || !Number.isFinite(w.tStart) || !Number.isFinite(w.tEnd) || !(w.tEnd > w.tStart)) return { name, status: 'no-range' };
  const window = { tStart: w.tStart, tEnd: w.tEnd };
  return {
    name, unit, vUnit, segmentCount: Math.max(1, h.segmentCount | 0),
    key: rangeKey({ source: src, unit, window, revision: ctx.revision(src) }),
    spec: { source: src, edges: false, window },
  };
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
  const table = segmentTable(h), desc = h.header ?? {}, n = table.P, segments = [];
  const v0 = Math.min(n, Math.max(0, desc.FIRST_VALID_PNT ?? 0)); // per segment, as blockPlan
  const v1 = Math.max(v0, Math.min(n, (desc.LAST_VALID_PNT ?? n - 1) + 1));
  for (let s = 0; s < table.S; s++) {
    const t0 = table.starts[s], base = s * n; // t0: time of stored index `base`
    const lo = Math.min(v1, Math.max(v0, window ? Math.ceil((window.tStart - t0) / h.dt - EDGE) : 0));
    const hi = Math.max(lo, Math.min(v1, window ? Math.floor((window.tEnd - t0) / h.dt + EDGE) + 1 : n));
    segments.push({ first: base + lo, base, count: hi - lo, t0 });
  }
  return { count: h.count, dt: h.dt, t0: h.t0, hUnit: h.hUnit, vUnit: h.vUnit, segments, read };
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
export function summarize(result, param, segmentCount = 1) {
  const segs = result?.segments ?? [];
  const last = segs.at(-1);
  const lastIn = last?.segment === segmentCount - 1;
  const lastValue = lastIn ? last.measurements.values[param] : null;
  const value = Number.isFinite(lastValue) ? lastValue : null;
  const sum = new CompensatedSum();
  let n = 0, scale = 0, reference = 0, mean = 0, m2 = 0, min = Infinity, max = -Infinity;
  let warning = 'ok';
  for (const s of segs) {
    const m = s.measurements, v = m.values[param];
    if (warning === 'ok') {
      const code = paramStatus(m, param);
      if (code !== 'no-data' && code !== 'insufficient-data') warning = code;
      else if (m.flags?.includes('partial-data')) warning = 'partial-data';
      else if (m.flags?.includes('clipped')) warning = 'clipped';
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
  const lastStatus = lastIn ? paramStatus(last.measurements, param) : null;
  const status = !segs.length ? 'no-data' : !lastIn ? 'last-segment-empty'
    : lastStatus !== 'ok' ? lastStatus : warning;
  return { value, mean: n ? Math.max(-1, Math.min(1, sum.value() / n)) * scale : null, min: n ? min : null, max: n ? max : null,
    sdev: n > 1 ? Math.min(1, Math.sqrt(Math.max(0, m2 / n))) * scale : null, count: n, status };
}

/** summarize, kept per result and parameter (the model asks every frame). */
export function summaryCache(fn = summarize) {
  const cache = new WeakMap();
  return (result, param, segmentCount) => {
    if (!result || typeof result !== 'object') return fn(result, param, segmentCount);
    let byParam = cache.get(result);
    if (!byParam) cache.set(result, byParam = new Map());
    const key = `${param}/${segmentCount}`;
    if (!byParam.has(key)) byParam.set(key, fn(result, param, segmentCount));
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
  if (param === 'numPoints') return null;
  const h = horizontalUnit(hUnit);
  if (param === 'xMin' || param === 'xMax') return h;
  if (param === 'area') {
    try { return combineUnits(vUnit, h); } catch { return vUnit ? `${vUnit}·${h}` : h; }
  }
  return vUnit;
}

/** (v) => text of a column's numbers: vertical and area at display resolution, others to 4 digits. */
export function formatter(param, input, perDiv) {
  if (param === 'numPoints') return (v) => (Number.isInteger(v) ? String(v) : formatSI(v, '', { digits: 4 }));
  const unit = paramUnit(param, input.vUnit ?? '', input.unit) ?? '';
  const window = input.spec?.window;
  const hPerDiv = window ? (window.tEnd - window.tStart) / 10 : NaN;
  const p = VERTICAL.has(param) ? stepPower(perDiv) : param === 'area' ? stepPower(perDiv * hPerDiv) : null;
  if (p !== null) return (v) => formatStep(v, unit, p);
  return (v) => formatSI(v, unit, { digits: 4 });
}

// ---------------------------------------------------------------------------------------------
// Jobs

/**
 * Runs one runner job per range key the columns want. sync(columns, {continuous}) with columns
 * [{slot, key|null, spec}]: a continuous frame (wheel, pan) cancels running jobs and starts them
 * `delay` ms after the last one; other frames start new ranges at once. view(slot): {result,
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
      for (const c of columns) {
        if (!c.key) shown.delete(c.slot);
        else if (!entries.has(c.key)) entries.set(c.key, { spec: c.spec, id: null, done: false, result: null, error: null });
        else if (entries.get(c.key).done) shown.set(c.slot, c.key);
      }
      prune();
      if (continuous) for (const e of entries.values()) stop(e); // nothing runs during a gesture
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

function statusCode(input, view, s) {
  if (input?.status) return { code: input.status, vars: input.vars };
  if (view.pending) return { code: 'computing' };
  if (view.error) {
    const err = view.error;
    if (err.key === BUDGET_KEY) {
      return { code: 'memory', vars: { bytes: decimalBytes(err.vars?.bytes ?? 0), available: decimalBytes(err.vars?.available ?? 0) } };
    }
    return { code: 'failed', vars: { detail: err.message ?? String(err) } };
  }
  if (!s) return { code: 'computing' };
  return { code: s.status };
}

function statusOf(code, vars, tx) {
  if (!CODES.has(code)) return statusOf('failed', { detail: code }, tx);
  const icon = code === 'ok' ? 'ok' : code === 'computing' || code === 'waiting' ? 'busy' : code === 'not-computed' ? 'off' : 'warn';
  const text = code === 'ok' || code === 'not-computed' || code === 'last-segment-empty' ? tx(`measure.status.${code}`)
    : code === 'memory' ? tx('compute.memory-budget', vars) : tx(`compute.status.${code}`, vars);
  return { code, icon, text };
}

/**
 * The table's texts for one frame: {label, about, statusNote, stats, columns: [{slot, head,
 * empty, stale, cells: {value, mean, min, max, sdev, num} | null, status: {code, icon, text} | null}]}.
 */
export function buildMeasureModel({ columns, inputs = [], views = [], defs = null, profile = 'hdo', t, display = (w) => w,
  perDivOf = () => null, total = columns.length, summaryOf = summarize }) {
  const tx = translator(t);
  const stats = defs?.statsOn !== false;
  const out = columns.map((c, i) => {
    const head = headText(c, display);
    if (c.kind === 'empty') return { slot: c.slot, head, empty: true, stale: false, cells: null, status: null };
    const input = inputs[i] ?? { status: 'waiting', vars: { name: c.source ?? '—' } };
    const view = views[i] ?? { result: null, error: null, pending: false };
    const s = c.kind === 'scalar' && view.result && !input.status ? summaryOf(view.result, c.param, input.segmentCount ?? 1) : null;
    const fmt = s ? formatter(c.param, input, perDivOf(input.name)) : null;
    const text = (v) => (fmt && typeof v === 'number' && Number.isFinite(v) ? fmt(v) : NONE);
    const cells = {
      value: text(s?.value), mean: text(s?.mean), min: text(s?.min), max: text(s?.max),
      sdev: s && s.count > 1 ? text(s.sdev) : NONE, num: s ? String(s.count) : NONE,
    };
    const { code, vars } = statusCode(input, view, s);
    return { slot: c.slot, head, empty: false, stale: Boolean(view.pending && s), cells, status: statusOf(code, vars, tx) };
  });

  const shownCols = columns.filter((c) => c.kind !== 'empty');
  const notes = [];
  if (movedGate(defs?.gate?.start ?? null, defs?.gate?.stop ?? null) || shownCols.some((c) => movedGate(c.gate[0], c.gate[1]))) {
    notes.push(tx('measure.gateIgnored'));
  }
  if (profile === 'hdo' && shownCols.some((c) => c.kind === 'scalar' && (c.param === 'rms' || c.param === 'sdev'))) {
    notes.push(tx('measure.wholeRange'));
  }
  if (columns.some((c, i) => c.kind !== 'empty' && inputs[i]?.segmentCount > 1)) {
    notes.push(tx(stats ? 'measure.segments' : 'measure.segmentsValue'));
  }
  const guessed = shownCols.filter((c) => c.guess).map((c) => c.slot);
  if (guessed.length) notes.push(tx('measure.guess', { slots: guessed.join(', ') }));
  if (total > MAX_COLUMNS) notes.push(tx('measure.capped', { shown: columns.length, total }));
  return { label: tx('measure.table'), about: tx('measure.about'), statusNote: notes.join(' '), stats, columns: out };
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
 * (the header's name of trace n) and perDivOf(n) (its V/div, or null). onLayout(): the table was
 * shown or hidden. Returns {available, shown(), toggle(on?), sync({continuous}), dispose()}.
 */
export function createMeasureTable(host, { t, defs, profile = 'hdo', runner, context, onLayout = () => {}, setTimer, clearTimer } = {}) {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const { columns, total } = tableColumns(defs);
  const available = columns.length > 0;
  const summaryOf = summaryCache();
  const display = (w) => { const n = resolveSource(w, context.names()); return n ? context.sourceName(n) : w; };
  const perDivOf = (n) => (n ? context.perDivOf?.(n) ?? null : null);
  const jobs = createMeasureJobs({ runner, setTimer, clearTimer, onChange: () => paint() });
  let inputs = columns.map(() => ({ status: null }));
  let shown = false, disposed = false, tipFor = null;

  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  host.hidden = true;
  host.setAttribute('role', 'region');
  host.tabIndex = 0;
  host.style.setProperty('--measure-cols', String(Math.max(1, columns.length)));
  const about = make('p', 'visually-hidden');
  about.id = 'scope-measure-about';
  const table = make('table', 'measure-table');
  table.setAttribute('aria-describedby', 'scope-measure-about');
  const caption = make('caption', 'visually-hidden');
  const colgroup = make('colgroup');
  colgroup.append(make('col', 'measure-label-col'));
  if (columns.length) { const col = make('col'); col.span = columns.length; colgroup.append(col); }
  const headRow = make('tr');
  const corner = make('th', 'measure-corner', ROW_LABELS.corner);
  corner.scope = 'col';
  const heads = columns.map(() => { const th = make('th'); th.scope = 'col'; return th; });
  headRow.append(corner, ...heads);
  const thead = make('thead');
  thead.append(headRow);
  const tbody = make('tbody');
  const rows = {}, cells = {};
  for (const r of ['value', ...STAT_ROWS, 'status']) {
    const tr = make('tr');
    tr.dataset.row = r;
    const th = make('th', null, ROW_LABELS[r] ?? r);
    th.scope = 'row';
    cells[r] = columns.map(() => make('td'));
    tr.append(th, ...cells[r]);
    if (STAT_ROWS.includes(r)) tr.hidden = true;
    rows[r] = tr;
    tbody.append(tr);
  }
  const statusLabel = rows.status.firstElementChild;
  statusLabel.classList.add('measure-status-label');
  // One icon per non-empty column, updated in place (a focused icon keeps its node).
  const icons = columns.map((c, i) => {
    if (c.kind === 'empty') return null;
    const icon = make('span', 'measure-icon');
    icon.setAttribute('role', 'img');
    cells.status[i].append(icon);
    return icon;
  });
  table.append(caption, colgroup, thead, tbody);
  const note = make('span');
  note.id = 'scope-measure-status-note';
  note.hidden = true;
  const tip = make('div', 'scope-measure-tip');
  tip.setAttribute('aria-hidden', 'true');
  tip.hidden = true;
  const probe = make('div', 'measure-probe');
  probe.setAttribute('aria-hidden', 'true');
  host.replaceChildren(about, table, note, tip, probe);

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
    setText(note, model.statusNote);
    setAttr(statusLabel, 'tabindex', model.statusNote ? '0' : doc.activeElement === statusLabel ? '-1' : null);
    setAttr(statusLabel, 'aria-describedby', model.statusNote ? note.id : null);
    const shownRows = model.stats ? ['value', ...STAT_ROWS] : ['value'];
    measure(model.columns.flatMap((m) => (m.cells ? shownRows.map((r) => m.cells[r]) : [])));
    for (const r of STAT_ROWS) rows[r].hidden = !model.stats;
    model.columns.forEach((m, i) => {
      setText(heads[i], m.head);
      setAttr(heads[i], 'title', m.head);
      for (const r of ['value', ...STAT_ROWS]) {
        const td = cells[r][i];
        setText(td, m.cells ? m.cells[r] : '');
        if (td.classList.contains('is-stale') !== m.stale) td.classList.toggle('is-stale', m.stale);
      }
      if (icons[i] && m.status) setIcon(icons[i], m.status);
    });
    if (tipFor) {
      if (!targetOf(tipFor)) hideTip();
      else if (tip.textContent !== tipText(tipFor)) showTip(tipFor);
    }
  }

  function paint() {
    if (disposed || !shown) return;
    const views = columns.map((c) => jobs.view(c.slot));
    update(buildMeasureModel({ columns, inputs, views, defs, profile, t, display, perDivOf, total, summaryOf }));
  }

  function toggle(on = !shown) {
    on = Boolean(on) && available && !disposed;
    if (on === shown) return shown;
    shown = on;
    host.hidden = !on;
    if (!on) { hideTip(); jobs.pause(); }
    onLayout();
    return shown;
  }

  toggle(initialShown(defs, columns));

  return {
    available,
    shown: () => shown,
    toggle,
    /** Once per scope frame: compares each column's range key, starts or cancels jobs, repaints. */
    sync({ continuous = false } = {}) {
      if (disposed || !shown) return;
      inputs = columns.map((c) => columnInput(c, context));
      jobs.sync(columns.map((c, i) => ({ slot: c.slot, key: inputs[i].key ?? null, spec: inputs[i].spec })), { continuous });
      paint();
    },
    dispose() {
      disposed = true;
      jobs.dispose();
      for (const [type, fn] of Object.entries(listeners)) host.removeEventListener(type, fn);
      win?.removeEventListener('scroll', hideTip, true);
      win?.removeEventListener('resize', hideTip);
      win?.removeEventListener('keydown', escapeTip);
      hideTip();
    },
  };
}
