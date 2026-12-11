// Export dialog (plan Phase 6; Save ▸ Data): choose traces, a range and a format, then save .mat,
// .dat, measurement CSV or the notebook's original files. Several files are joined into one ZIP. (A picture of the
// screen is Save ▸ Image, js/main.js, with downloadBlob and canvasBlob from here.)
//
// Memory: file and trace sizes are unbounded. Samples are read per trace and only for the chosen
// range, CHUNK_SAMPLES at a time, through the document's ByteSource (Blob.slice in the browser).
// One trace range may hold at most `budget` bytes of raw codes (RAW_BUDGET by default), and only
// one range is in memory at a time. Output parts go into a Blob that is rebuilt every FLUSH_BYTES,
// so the browser can keep the written bytes outside the JavaScript heap.
//
// Everything above openExportDialog is DOM-free and runs in JavaScriptCore (tests). fflate is
// imported only when a ZIP is written, from this site's own copy (vendor/fflate-0.8.4, see
// vendor/README.md): it is given every exported byte, so it is not loaded from a CDN.

import {
  accumulate, datChunks, exportFileName, exportInterval, formatG, matByteLength, matDataByteLength,
  matDataParts, matParts, matVariableName, nominalInterval, traceParts, WINDOW_EDGE as EDGE,
} from './export.js';
import { FC_OPERATORS, fcExportTitle, fcSummary } from './fc-model.js';
import { withUnit } from './format.js';
import { buildMeasureCsv, measureCsvFileName, MEASURE_CSV_MIME } from './measure-csv.js';
import { checkAborted, createAbort, decodeCodes } from './range-decode.js';
import { APP_VERSION } from './version.js';
import { hasOwnAxis, recordWindow, sameWindow } from './zoom.js';

/** @typedef {import('./types.js').LnbDocument} LnbDocument */
/** @typedef {import('./types.js').LnbEntry} LnbEntry */
/** @typedef {import('./types.js').ByteSource} ByteSource */
/** @typedef {import('./types.js').Trace} Trace */

/** Raw-code bytes one trace range may hold (256 MiB). */
export const RAW_BUDGET = 256 * 2 ** 20;
/** Outputs larger than this get a warning (1 GiB). */
export const LARGE_OUTPUT = 2 ** 30;
/** Format ids in dialog order. */
export const FORMATS = ['mat', 'dat', 'dat-amplitude', 'original', 'measurements'];

const MAT_HEADER_BYTES = 128;            // every MAT v5 file starts with this header
const CHUNK_SAMPLES = 1 << 22;           // samples per read (8 MiB of int16)
const CHUNK_BYTES = 8 * 2 ** 20;         // bytes per read when copying original files
// Between the rows of consecutive sequence segments, a gap up to this size is read and dropped
// rather than skipped with one more read (one Blob read costs about as much as ~100 KB of data).
const GAP_BYTES = 64 * 2 ** 10;
const FLUSH_BYTES = 32 * 2 ** 20;        // output gathered before it is handed to a Blob
const ESTIMATE_POINTS = 64;              // values formatted to estimate a .dat line
const COUNTER_MAX = 99999;
const DAT_SUBFORMAT = { dat: 'time+amplitude', 'dat-amplitude': 'amplitude' };
const UNSAFE_FILE_CHARS = /[\\/:*?"<>|\x00-\x1f\x7f]/g;

export const I18N = {
  en: {
    'export.title': 'Export',
    'export.traces': 'Traces',
    'export.points': '{points} points',
    'export.segments': '{points} points in {segments} segments',
    'export.unreadable': 'cannot be read: original file only',
    'export.fcNote': '{summary} · {points} points',
    'export.fcNoteSegments': '{summary} · {points} points in {segments} segments',
    'export.fcPending': 'Still computing: {names}. Reopen Export when they finish.',
    'export.fcUnavailable': 'No computed result: {names}.',
    'export.warn.padded': '{name}: shorter segments are padded with NaN in the MAT file.',
    'export.range': 'Range',
    'export.range.view': 'Current view, {start} to {end}',
    'export.range.viewEach': "Current view (each trace's own window)",
    'export.range.full': 'Full record',
    'export.format': 'Format',
    'export.format.mat': 'MATLAB .mat, all traces in one file',
    'export.format.dat': '.dat, time and amplitude (MAUI MATLAB format)',
    'export.format.dat-amplitude': '.dat, amplitude only',
    'export.format.original': 'Original files from the notebook (.trc, .lss, .png)',
    'export.format.measurements': 'Measurements (CSV), the values of the measure table',
    'export.measure.count': '{count} measurements',
    'export.measure.noScope': 'Open the Scope tab to export the measurement table (WebGL 2 required).',
    'export.measure.none': 'This notebook has no configured measurements.',
    'export.measure.hidden': 'Turn on the measurement table to export its values.',
    'export.measure.waiting': 'Waiting for the measurements: {done} of {total} done…',
    'export.naming': 'File name',
    'export.name.title': 'Title',
    'export.name.counter': 'Number',
    'export.file': 'File: {name}',
    'export.files': '{count} files in {name}',
    'export.size': 'Size: about {size}',
    'export.size.exact': 'Size: {size}',
    'export.size.zip': 'Size before ZIP compression: about {size}',
    'export.cancel': 'Cancel',
    'export.submit': 'Export',
    'export.progress': 'Writing {name}…',
    'export.error.noTraces': 'Select at least one trace.',
    'export.error.counter': 'The number must be a whole number from 0 to 99999.',
    'export.error.budget': '{name}: this range holds {size} of samples, but at most {budget} can be exported at once. Choose Current view and zoom in to a shorter range.',
    'export.error.matLimit': '{name}: too many points for one MATLAB variable. Choose a shorter range or .dat.',
    'export.error.empty': 'The selected traces have no samples in this range.',
    'export.error.failed': 'Export failed: {message}',
    'export.warn.emptyTrace': '{name} has no samples in this range and is left out.',
    'export.warn.large': 'This export is large (about {size}). Writing it can take minutes and needs that much free memory or disk space.',
  },
  ko: {
    'export.title': '내보내기',
    'export.traces': '트레이스',
    'export.points': '{points}점',
    'export.segments': '{segments}개 세그먼트, {points}점',
    'export.unreadable': '읽을 수 없음: 원본 파일로만 내보낼 수 있음',
    'export.fcNote': '{summary} · {points}점',
    'export.fcNoteSegments': '{summary} · {segments}개 세그먼트, {points}점',
    'export.fcPending': '계산 중: {names}. 완료 후 내보내기를 다시 여세요.',
    'export.fcUnavailable': '계산 결과 없음: {names}.',
    'export.warn.padded': '{name}: MAT 파일에서 짧은 세그먼트의 끝을 NaN으로 채웁니다.',
    'export.range': '범위',
    'export.range.view': '현재 화면, {start}부터 {end}까지',
    'export.range.viewEach': '현재 화면 (트레이스별 표시 범위)',
    'export.range.full': '전체 기록',
    'export.format': '형식',
    'export.format.mat': 'MATLAB .mat, 모든 트레이스를 파일 하나에',
    'export.format.dat': '.dat, 시간과 진폭(MAUI MATLAB 형식)',
    'export.format.dat-amplitude': '.dat, 진폭만',
    'export.format.original': '노트북 원본 파일(.trc, .lss, .png)',
    'export.format.measurements': '측정값(CSV), 측정 표의 값',
    'export.measure.count': '측정 {count}개',
    'export.measure.noScope': '측정값을 내보내려면 파형 탭을 여세요(WebGL 2 필요).',
    'export.measure.none': '이 노트북에 설정된 측정이 없습니다.',
    'export.measure.hidden': '측정 표를 켜면 값을 내보낼 수 있습니다.',
    'export.measure.waiting': '측정 계산을 기다리는 중: {total}개 중 {done}개 완료…',
    'export.naming': '파일 이름',
    'export.name.title': '제목',
    'export.name.counter': '번호',
    'export.file': '파일: {name}',
    'export.files': '{name}에 파일 {count}개',
    'export.size': '크기: 약 {size}',
    'export.size.exact': '크기: {size}',
    'export.size.zip': 'ZIP 압축 전 크기: 약 {size}',
    'export.cancel': '취소',
    'export.submit': '내보내기',
    'export.progress': '{name} 쓰는 중…',
    'export.error.noTraces': '트레이스를 하나 이상 고르세요.',
    'export.error.counter': '번호는 0부터 99999까지의 정수여야 합니다.',
    'export.error.budget': '{name}: 이 범위의 샘플은 {size}인데, 한 번에 {budget}까지만 내보낼 수 있습니다. "현재 화면"을 고르고 더 짧은 범위로 확대하세요.',
    'export.error.matLimit': '{name}: MATLAB 변수 하나에 담기에는 점이 너무 많습니다. 더 짧은 범위나 .dat을 고르세요.',
    'export.error.empty': '고른 트레이스에는 이 범위의 샘플이 없습니다.',
    'export.error.failed': '내보내기 실패: {message}',
    'export.warn.emptyTrace': '{name}에는 이 범위의 샘플이 없어 빠집니다.',
    'export.warn.large': '내보낼 크기가 큽니다(약 {size}). 쓰는 데 몇 분이 걸릴 수 있고, 그만큼의 메모리나 디스크 여유 공간이 필요합니다.',
  },
};

// ---------------------------------------------------------------------------------------------
// Pure helpers (DOM-free)

/** Trace name of a notebook entry ("C1.trc" -> "C1"), as the scope view names traces. */
function traceName(entry) {
  return entry.filename.replace(/\.trc$/i, '');
}

/** Time of the first point of segment s, by the export.js rule (TRIGGER_OFFSET, else t0). */
function segmentOrigin(h, s) {
  return h.segments.length === h.segmentCount ? h.segments[s].triggerOffset : h.t0;
}

/**
 * Rows of a trace that lie in a time window. Each trace has its own dt and t0, so one window
 * gives different indices per trace. Single sweep: samples first .. first+rows-1. Sequence: rows
 * first .. first+rows-1 of every segment, where t = TRIGGER_OFFSET[s] + row*dt; the rows inside
 * the window of any segment are taken from all segments, so the export keeps one column per
 * segment (trigger offsets differ by less than a sample in practice). Window edges are inclusive.
 * Without a window, or without a positive dt, the whole record.
 * @param {{count:number, segmentCount:number, dt:number, t0:number,
 *          segments:{triggerOffset:number}[]}} h   parseTrcHeader result (TraceData.header)
 * @param {{tStart:number, tEnd:number}|null} window
 * @returns {{first:number, rows:number}}
 */
export function rangeIndices(h, window) {
  const perSegment = h.count / h.segmentCount;
  if (!window || !(h.dt > 0)) return { first: 0, rows: perSegment };
  let lo = Infinity;
  let hi = -Infinity;
  for (let s = 0; s < h.segmentCount; s++) {
    const origin = segmentOrigin(h, s);
    lo = Math.min(lo, Math.ceil((window.tStart - origin) / h.dt - EDGE));
    hi = Math.max(hi, Math.floor((window.tEnd - origin) / h.dt + EDGE));
  }
  const first = Math.max(0, lo);
  const last = Math.min(perSegment - 1, hi);
  return last < first ? { first: 0, rows: 0 } : { first, rows: last - first + 1 };
}

/**
 * Time of row `steps` counted from `origin` the way export.js and the instrument write the time
 * column: the nominal interval added once per row (not origin + steps*dt, which differs in the
 * last digits). A range export starting at that row then has exactly the times of a full export.
 * (export.js accumulate: the same sum without a loop over the rows.)
 */
export function startTime(origin, dt, steps) {
  return accumulate(origin, nominalInterval(dt), steps);
}

/**
 * Estimated byte length of a .dat export of `rows` rows per segment from row `first`. A line is
 * as long as the mean of ESTIMATE_POINTS formatted values: times spread over the range and
 * amplitudes spread over `codeRange` (raw codes; the whole range of the sample type by default).
 * @param {Object} h   parseTrcHeader result
 * @param {number} first
 * @param {number} rows
 * @param {'time+amplitude'|'amplitude'} subformat
 * @param {[number, number]|null} [codeRange]
 */
export function estimateDatBytes(h, first, rows, subformat, codeRange = null) {
  const lines = rows * h.segmentCount;
  if (!lines) return 0;
  const [lo, hi] = codeRange ?? (h.word ? [-32768, 32767] : [-128, 127]);
  const n = ESTIMATE_POINTS;
  let chars = 0;
  for (let k = 0; k < n; k++) {
    const code = Math.round(lo + ((hi - lo) * k) / (n - 1));
    chars += formatG(h.gain * code - h.offset, 6, 2).length + 2;                // value, CRLF
  }
  if (subformat === 'time+amplitude') {
    // The times as written: added up row by row (export.js accumulate), so their last digits
    // drift and most take all 10 digits, not those of origin + row * dt.
    const dt = nominalInterval(h.dt);
    let time = segmentOrigin(h, 0);
    let at = 0;
    for (let k = 0; k < n; k++) {
      const row = first + Math.round(((rows - 1) * k) / (n - 1));
      time = accumulate(time, dt, row - at);
      at = row;
      chars += formatG(time, 10, 2).length + 1;                                 // time, space
    }
  }
  return Math.round((lines * chars) / n);
}

/** [min, max] raw code of the whole record from the coarsest kept pyramid level, or null. */
function pyramidRange(pyramid) {
  const levels = pyramid?.levels ?? [];
  for (let k = levels.length - 1; k >= 1; k--) {
    const pairs = levels[k];
    if (!pairs?.length) continue;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < pairs.length; i += 2) {
      if (pairs[i] < min) min = pairs[i];
      if (pairs[i + 1] > max) max = pairs[i + 1];
    }
    return [min, max];
  }
  return null;
}

/**
 * Notebook files the "original" format writes: the chosen traces' .trc entries (notebook order),
 * then Setup.lss and ScreenDump.png when present.
 * @param {LnbDocument} doc
 * @param {string[]} names  trace names ("C1")
 * @returns {LnbEntry[]}
 */
export function originalEntries(doc, names) {
  const chosen = doc.traces.filter((entry) => names.includes(traceName(entry)));
  return [...chosen, doc.setup, doc.screenDump].filter(Boolean);
}

/**
 * The traces Save ▸ Data offers: every trace of the notebook in notebook order, hidden and not yet
 * loaded ones too (zoom traces made in O‘ahu are no notebook entries). A trace in `loaded` (e.g.
 * the scope view's TraceData) brings its header and pyramid; for any other only the header is
 * read, with readHeader(entry): the export reads the samples it writes. A trace whose header
 * cannot be read is {name, error}, which the dialog offers as an original file only. Two entries
 * of one name give one trace, that of traceEntry.
 * @param {LnbDocument} doc
 * @param {Object<string, {header:Object}>} loaded   by trace name
 * @param {(entry:LnbEntry) => Promise<Object>} readHeader   parseTrcHeader result of the entry
 * @returns {Promise<({header:Object, pyramid?:Object}|{name:string, error:string})[]>}
 */
export function exportTraceList(doc, loaded, readHeader) {
  const listed = doc.traces.filter((entry) => traceEntry(doc, traceName(entry)) === entry);
  return Promise.all(listed.map(async (entry) => {
    const name = traceName(entry);
    if (Object.hasOwn(loaded, name) && loaded[name]) return loaded[name];
    try {
      return { header: await readHeader(entry) };
    } catch (e) {
      return { name, error: e?.message ?? String(e) };
    }
  }));
}

/** Locale-independent MAT provenance, with the defaults of this version recorded. */
export function fcProvenance(def, defOf, sourceOf = (name) => name) {
  const recipes = [], seen = new Set(), queue = [def];
  for (let i = 0; i < queue.length; i++) {
    const { name, op, sources, params } = queue[i];
    if (seen.has(name)) continue;
    seen.add(name);
    const spec = FC_OPERATORS[op].params;
    recipes.push({ name, op, sources: [...sources], params: Object.fromEntries(
      Object.entries(spec).map(([key, { default: fallback }]) => [key, params?.[key] ?? fallback])) });
    for (const source of sources) {
      const upstream = defOf(sourceOf(source));
      if (upstream) queue.push(upstream);
    }
  }
  return [['source', def.sources.join(', ')], ['processing', fcSummary(def)],
    ['recipe', JSON.stringify(recipes)], ['software', `oahu ${APP_VERSION}`]];
}

/** Export channels of completed calculations in the same order as the scope results. */
export function fcExportEntries(fcs) {
  const entries = [];
  for (const { name, def, result } of fcs?.items ?? []) {
    const channels = Object.entries(result.channels);
    const extra = fcProvenance(def, fcs.defOf, fcs.sourceOf);
    for (const [key, trace] of channels) {
      const label = channels.length === 1 ? name : `${name}_${key}`;
      const runs = traceParts(trace);
      const header = {
        name: label, base: name, count: trace.count, segmentCount: runs.length, dt: trace.dt, t0: trace.t0,
        pointsPerSegment: runs.reduce((max, r) => Math.max(max, r.count), 0),
        hUnit: trace.hUnit, vUnit: trace.vUnit, segments: runs.map((r) => ({ triggerOffset: r.origin })),
      };
      entries.push({ header, pyramid: trace.pyramid, fc: { trace, def, tag: fcExportTitle(def), extra } });
    }
  }
  return { entries, pending: fcs?.pending ?? [], unavailable: fcs?.unavailable ?? [] };
}

export function fcFileTitle(title, tag) {
  const name = title.trim();
  return name && name !== 'Trace' ? `${name}-${tag}` : tag;
}

export function estimateFcDatBytes(trace, parts, subformat) {
  const lines = parts.reduce((total, part) => total + part.count, 0);
  if (!lines) return 0;
  const first = parts.find((part) => part.count);
  const extent = pyramidRange(trace.pyramid);
  const floating = trace.header === null;
  const [lo, hi] = extent?.every(Number.isFinite) ? extent : [-1, 1];
  const dt = exportInterval(trace);
  let time = first.origin, row = 0, chars = 0;
  for (let k = 0; k < ESTIMATE_POINTS; k++) {
    const frac = k / (ESTIMATE_POINTS - 1);
    const sample = (1 - frac) * lo + frac * hi;
    const value = floating ? sample : trace.gain * Math.round(sample) - trace.offset;
    chars += formatG(value, floating ? 9 : 6).length + 2;
    if (subformat === 'time+amplitude') {
      const next = first.steps + Math.round(frac * (first.count - 1));
      time = accumulate(time, dt, next - row);
      row = next;
      chars += formatG(time, 10).length + 1;
    }
  }
  return Math.round(lines * chars / ESTIMATE_POINTS);
}

/**
 * The notebook entry of trace `name` ("C1"). When two entries have that name (loose .trc files of
 * one name from two folders, a damaged notebook) the last one, as in the scope view (its entryOf)
 * and main.js readAllTraces: a trace's header, pyramid and exported samples come from one file.
 * @param {LnbDocument} doc
 * @param {string} name
 * @returns {LnbEntry|undefined}
 */
export function traceEntry(doc, name) {
  // (No findLast: Chrome and Edge 93 to 96, which the app supports, lack it.)
  for (let i = doc.traces.length - 1; i >= 0; i--) if (traceName(doc.traces[i]) === name) return doc.traces[i];
  return undefined;
}

/**
 * Own windows for the export's "Current view" (decision #30): the scope's (`own`, by trace name:
 * the Setup.lss windows are in it from the start, scope.js lssWindows, unless the user or a
 * session removed them). A trace whose header says its horizontal axis is not time (zoom.js
 * hasOwnAxis: an FFT in Hz) exports its own window in that unit, never the timebase's: it loses
 * its Setup.lss window (`lss`, lssTraceWindows), and without a window of its own it exports its
 * whole record (zoom.js recordWindow). The scope does the same once it knows the unit (settleAxis),
 * which may be after this export read the header.
 * @param {Object<string, {tStart:number, tEnd:number}>} own   scope state.window
 * @param {Object<string, {tStart:number, tEnd:number}>} lss   scope lssWindows
 * @param {Object[]} traces   exportTraceList result
 * @returns {Object<string, {tStart:number, tEnd:number}>}  a new object
 */
export function exportWindows(own, lss, traces) {
  const out = Object.assign(Object.create(null), own);
  for (const { header: h } of traces) {
    if (!h || !hasOwnAxis(h.hUnit)) continue;
    const name = h.base ?? h.name;
    if (Object.hasOwn(out, name) && Object.hasOwn(lss, name) && sameWindow(out[name], lss[name])) delete out[name];
    if (!out[name]) {
      const whole = recordWindow(h);
      if (whole) out[name] = whole;
    }
  }
  return out;
}

/**
 * The first of make(''), make('(2)'), make('(3)'), ... that is not in `taken` (lower-case names
 * already in one ZIP), which it joins. Letter case does not count, as on macOS and Windows; removing
 * unsafe characters can also make names equal ('C1?' and 'C1*' both give 'C1_').
 * @param {(suffix:string) => string} make
 * @param {Set<string>} taken
 */
export function uniqueFileName(make, taken) {
  for (let k = 1; ; k++) {
    const name = make(k > 1 ? `(${k})` : '');
    if (!taken.has(name.toLowerCase())) {
      taken.add(name.toLowerCase());
      return name;
    }
  }
}

function utf8Length(str) {
  let bytes = 0;
  for (const char of str) {
    const code = char.codePointAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * Bytes a ZIP adds around files with these names, as fflate's streaming Zip writes them: local
 * header (30 + name), data descriptor (16), central directory entry (46 + name), end record (22).
 * Exact for stored (uncompressed) files under 4 GiB.
 * @param {string[]} names
 */
export function zipOverhead(names) {
  let bytes = 22;
  for (const name of names) bytes += 30 + 16 + 46 + 2 * utf8Length(name);
  return bytes;
}

/** "512 B", "12.3 MiB", "256 MiB", "1.5 GiB" (binary units, as the budget is defined; narrow gap). */
export function formatBytes(n) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const shown = (v) => (v >= 100 ? Math.round(v) : Number(v.toFixed(1)));
  let u = 0;
  // Compare the rounded value, so 1023.96 KiB reads "1 MiB" rather than "1024 KiB".
  while (shown(n) >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return withUnit(u ? shown(n) : n, units[u]);
}

/** Seconds with an SI prefix and four significant digits: "-2.5 µs", "100 ms", "0 s" (narrow gap). */
export function formatSeconds(seconds) {
  if (seconds === 0 || !Number.isFinite(seconds)) return withUnit(seconds, 's');
  const prefixes = [[1e-15, 'f'], [1e-12, 'p'], [1e-9, 'n'], [1e-6, 'µ'], [1e-3, 'm'], [1, '']];
  let best = prefixes[0];
  for (const p of prefixes) if (Math.abs(seconds) >= p[0] * (1 - 1e-12)) best = p;
  return withUnit(Number((seconds / best[0]).toPrecision(4)), `${best[1]}s`);
}

/**
 * Everything the dialog shows and the export needs, without reading any samples: the rows of
 * each trace, output file names and sizes, and the reasons an export cannot run.
 *
 * items (formats mat, dat, dat-amplitude): {name, header, first, rows, count, rawBytes, variable?}
 *   for the traces that have samples in the range (variable: MAT struct name).
 * files: {name, size, item?, entry?}; size is exact for mat and original files, an estimate for
 *   .dat.
 * archive: ZIP file name when there are several files, else null.
 * size: total bytes (files + ZIP overhead); exact: whether size is exact.
 * errors / warnings: {key, vars} for I18N (an export with errors must not run).
 *
 * @param {Object} o
 * @param {{header:Object, pyramid?:Object}[]} o.traces  chosen traces (TraceData from TraceStore,
 *                                                       or {header}); 'original' uses originals
 * @param {string} o.format                              one of FORMATS
 * @param {{tStart:number, tEnd:number}|null|((name:string) => ({tStart:number, tEnd:number}|null))} [o.window]
 *   one window for every trace, or a function of the trace name giving each trace its own (R15
 *   per-trace windows); null = full record
 * @param {string} [o.title]                             MAUI file title ('' = "Trace")
 * @param {number} [o.counter]                           MAUI file number, 0..99999
 * @param {number} [o.budget]                            raw-code bytes one trace range may hold
 * @param {LnbEntry[]} [o.originals]                     files for 'original' (see originalEntries)
 */
export function planExport({
  traces, format, window = null, title = '', counter = 0, budget = RAW_BUDGET, originals = [],
  measurements = null,
}) {
  const plan = { format, items: [], files: [], archive: null, size: 0, exact: true, errors: [], warnings: [] };
  const error = (key, vars) => plan.errors.push({ key, vars });
  if (!FORMATS.includes(format)) throw new RangeError(`export: unknown format ${format}`);
  if (!Number.isInteger(counter) || counter < 0 || counter > COUNTER_MAX) {
    error('export.error.counter');
    return plan;
  }
  if (format === 'measurements') {
    const { status, count } = measurements ?? {};
    if (status !== 'ok' || !count) {
      const messages = { 'no-scope': 'export.measure.noScope', none: 'export.measure.none', hidden: 'export.measure.hidden' };
      error(Object.hasOwn(messages, status) ? messages[status] : 'export.measure.noScope');
      return plan;
    }
    plan.files.push({ name: measureCsvFileName({ title, counter }), size: 0 });
    plan.exact = false;
    plan.count = count;
    return plan;
  }
  const fileName = (source, ext) => exportFileName({ source, title, counter, ext });

  // Original files need no trace: Setup.lss and ScreenDump.png can be saved on their own.
  if (format === 'original' ? !originals.length : !traces.length) {
    error('export.error.noTraces');
    return plan;
  }
  if (format === 'original') {
    // A trace renamed because another has its name (main.js: "C1 (2).trc") keeps its own file name
    // unless an earlier file of this export has it; then its trace's name, else a numbered one.
    const taken = new Set();
    for (const entry of originals) {
      const own = (entry.originalFilename ?? entry.filename).replace(UNSAFE_FILE_CHARS, '_');
      const safe = taken.has(own.toLowerCase()) ? entry.filename.replace(UNSAFE_FILE_CHARS, '_') : own;
      const dot = safe.lastIndexOf('.');
      const [stem, ext] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, ''];
      plan.files.push({ name: uniqueFileName((suffix) => stem + suffix + ext, taken), size: entry.size, entry });
    }
  } else {
    planTraces(plan, traces, window, budget, title, counter);
    if (plan.errors.length) return plan;
  }

  plan.size = plan.files.reduce((sum, file) => sum + file.size, 0);
  if (plan.files.length > 1) {
    plan.archive = fileName('', 'zip');
    plan.size += zipOverhead(plan.files.map((file) => file.name));
  }
  if (plan.size > LARGE_OUTPUT) plan.warnings.push({ key: 'export.warn.large', vars: { size: formatBytes(plan.size) } });
  return plan;
}

function fcMatItem(item) {
  return { trace: item.fc.trace, name: item.variable, label: item.name, parts: item.parts, extra: item.fc.extra };
}

function planTraces(plan, traces, window, budget, title, counter) {
  const fileName = (source, ext, name = title) => exportFileName({ source, title: name, counter, ext });
  const taken = new Set();
  const datNames = new Set(); // .dat files in one ZIP, lower case (uniqueFileName)
  const windowOf = typeof window === 'function' ? (name) => window(name) ?? null : () => window;
  let matBytes = MAT_HEADER_BYTES;
  for (const { header: h, pyramid, fc } of traces) {
    const window = windowOf(h.base ?? h.name);
    const parts = fc && traceParts(fc.trace, window);
    const { first, rows } = fc ? { rows: parts.reduce((max, p) => Math.max(max, p.count), 0) } : rangeIndices(h, window);
    if (!rows) {
      plan.warnings.push({ key: 'export.warn.emptyTrace', vars: { name: h.name } });
      continue;
    }
    const count = fc ? parts.reduce((total, part) => total + part.count, 0) : rows * h.segmentCount;
    const rawBytes = fc ? 0 : count * (h.word ? 2 : 1);
    if (rawBytes > budget) {
      plan.errors.push({
        key: 'export.error.budget', vars: { name: h.name, size: formatBytes(rawBytes), budget: formatBytes(budget) },
      });
      continue;
    }
    const item = { name: h.name, header: h, first, rows, count, rawBytes,
      ...(fc && { fc, parts, title: fcFileTitle(title, fc.tag) }) };
    if (plan.format === 'mat') {
      item.variable = matVariableName(h.name, taken);
      const shape = { name: h.name, count, segmentCount: h.segmentCount, hUnit: h.hUnit, vUnit: h.vUnit };
      try {
        const length = fc ? matDataByteLength([fcMatItem(item)]) : matByteLength([{ trace: shape, name: item.variable }]);
        matBytes += length - MAT_HEADER_BYTES;
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        plan.errors.push({ key: 'export.error.matLimit', vars: { name: h.name } });
        continue;
      }
      if (fc && rows * parts.length !== count) plan.warnings.push({ key: 'export.warn.padded', vars: { name: h.name } });
    } else {
      const subformat = DAT_SUBFORMAT[plan.format];
      const size = fc ? estimateFcDatBytes(fc.trace, parts, subformat)
        : estimateDatBytes(h, first, rows, subformat, pyramidRange(pyramid));
      plan.files.push({ name: uniqueFileName((suffix) => fileName(h.name + suffix, 'dat', item.title), datNames), size, item });
      plan.exact = false;
    }
    plan.items.push(item);
  }
  if (!plan.items.length && !plan.errors.length) {
    plan.warnings = [];               // the error below says it for every trace
    plan.errors.push({ key: 'export.error.empty' });
  }
  if (plan.format === 'mat' && plan.items.length) {
    const single = plan.items.length === 1 ? plan.items[0] : null;
    plan.files.push({ name: fileName(single?.name ?? '', 'mat', single?.title), size: matBytes });
  }
}

/**
 * Raw codes of rows first .. first+rows-1 of every segment, read at most CHUNK_SAMPLES at a time.
 * Only rows * segmentCount codes are allocated; callers check that against the budget first.
 * Segments lie back to back, so the rows of several short segments are read together when the
 * gaps between them are small (a sequence can have tens of thousands of segments).
 * @param {ByteSource} source   the document's source (fromFile reads with Blob.slice)
 * @param {{offset:number}} entry  the .trc entry (absolute offset in the source)
 * @param {Object} h            parseTrcHeader result (dataStart, word, littleEndian, ...)
 * @param {number} first
 * @param {number} rows
 * @returns {Promise<Int8Array|Int16Array>} host byte order, segment after segment
 */
export async function readRows(source, entry, h, first, rows) {
  const perSegment = h.count / h.segmentCount;
  const bytesPer = h.word ? 2 : 1;
  const out = h.word ? new Int16Array(rows * h.segmentCount) : new Int8Array(rows * h.segmentCount);
  const base = entry.offset + h.dataStart;
  let pos = 0;
  // Segments per read: the run from the first wanted row of one segment to the last wanted row
  // `group - 1` segments later must fit CHUNK_SAMPLES.
  const group = rows < CHUNK_SAMPLES && (perSegment - rows) * bytesPer <= GAP_BYTES
    ? Math.floor((CHUNK_SAMPLES - rows) / perSegment) + 1
    : 1;
  if (group > 1) {
    for (let s = 0; s < h.segmentCount; s += group) {
      const n = Math.min(group, h.segmentCount - s);
      const bytes = await source.read(base + (s * perSegment + first) * bytesPer, ((n - 1) * perSegment + rows) * bytesPer);
      for (let k = 0; k < n; k++, pos += rows) {
        const at = k * perSegment * bytesPer;
        decodeCodes(bytes.subarray(at, at + rows * bytesPer), h, out.subarray(pos, pos + rows));
      }
    }
    return out;
  }
  for (let s = 0; s < h.segmentCount; s++) {
    for (let i = 0; i < rows; i += CHUNK_SAMPLES) {
      const n = Math.min(CHUNK_SAMPLES, rows - i);
      const bytes = await source.read(base + (s * perSegment + first + i) * bytesPer, n * bytesPer);
      decodeCodes(bytes, h, out.subarray(pos, pos + n));
      pos += n;
    }
  }
  return out;
}

/**
 * A Trace (types.js) holding only the rows of a plan item, for export.js. Its time origins are
 * moved to the first exported row with startTime, so .dat and .mat times equal those of a full
 * export; for .mat, t0 is the time of the first exported point.
 * @param {ByteSource} source
 * @param {{offset:number}} entry
 * @param {{header:Object, first:number, rows:number}} item   from planExport
 * @returns {Promise<Trace>}
 */
export async function loadExportTrace(source, entry, item) {
  const { header: h, first, rows } = item;
  const raw = await readRows(source, entry, h, first, rows);
  const segments = h.segments.length === h.segmentCount
    ? h.segments.map((s) => ({ triggerTime: s.triggerTime, triggerOffset: startTime(s.triggerOffset, h.dt, first) }))
    : [];
  return {
    name: h.name, template: h.template, raw, count: raw.length, segmentCount: h.segmentCount,
    pointsPerSegment: rows, gain: h.gain, offset: h.offset, dt: h.dt, t0: startTime(h.t0, h.dt, first),
    vUnit: h.vUnit, hUnit: h.hUnit, nominalBits: h.nominalBits, segments, header: h.header, warnings: h.warnings,
  };
}

/**
 * The parts of one .mat file holding every item, loading one trace at a time: each trace is
 * written with matParts on its own and the 128-byte file header is kept only once (a MAT v5 file
 * is that header followed by its variables).
 * @param {{name:string, variable?:string}[]} items
 * @param {(item:Object) => Promise<Trace>} load
 * @param {{now?: Date, signal?: AbortSignal}} [options]
 * @returns {AsyncGenerator<Uint8Array>}
 */
export async function* matFileParts(items, load, { now = new Date(), signal } = {}) {
  for (const [i, item] of items.entries()) {
    checkAborted(signal);
    let parts;
    if (item.fc) parts = matDataParts([fcMatItem(item)], { now, signal });
    else {
      const trace = await load(item);
      parts = matParts([{ trace, name: item.variable ?? trace.name }], { now });
    }
    let skip = i ? MAT_HEADER_BYTES : 0;
    for await (const part of parts) {
      checkAborted(signal);
      if (skip >= part.length) {
        skip -= part.length;
        continue;
      }
      yield skip ? part.subarray(skip) : part;
      skip = 0;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Dialog (DOM)

const STYLE_ID = 'oahu-export-style';
const STYLE = `
.oahu-export { width: min(36rem, calc(100vw - 32px)); max-height: calc(100vh - 32px); padding: 0;
  border: 1px solid #212121; border-radius: 0; color: #212121; background: #FFFFFF;
  font: 13px/1.45 var(--font-ui, "Helvetica Neue", Arial, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif); }
.oahu-export::backdrop { background: rgba(255, 255, 255, 0.75); }
.oahu-export form { display: flex; flex-direction: column; max-height: calc(100vh - 34px); }
.oahu-export h2 { margin: 0; padding: 16px 20px 12px; font-size: 16px; font-weight: 700; border-bottom: 1px solid #E6E6E6; }
.oahu-export-body { overflow: auto; padding: 0 20px; }
.oahu-export fieldset { margin: 0; padding: 12px 0; min-width: 0; border: 0; border-bottom: 1px solid #E6E6E6; }
.oahu-export fieldset:disabled { opacity: 0.4; }
.oahu-export legend { float: left; width: 100%; margin: 0 0 6px; padding: 0; font-weight: 700; }
.oahu-export legend + * { clear: both; }
.oahu-export-list { max-height: 10.5rem; overflow: auto; }
.oahu-export-option { display: flex; gap: 8px; align-items: baseline; padding: 3px 0; cursor: pointer; }
.oahu-export-option input { margin: 0; accent-color: #212121; flex: none; transform: translateY(1px); }
.oahu-export-option.is-disabled { opacity: 0.4; cursor: default; }
.oahu-export-muted { color: #666666; }
.oahu-export-fields { display: flex; gap: 16px; flex-wrap: wrap; }
.oahu-export-fields label { display: flex; flex-direction: column; gap: 4px; }
.oahu-export-fields input { font: inherit; color: inherit; padding: 5px 7px; border: 1px solid #212121;
  border-radius: 0; background: #FFFFFF; }
.oahu-export-fields input[type="text"] { width: 16rem; }
.oahu-export-fields input[type="number"] { width: 7rem; }
.oahu-export-name { margin: 8px 0 0; overflow-wrap: anywhere; }
.oahu-export-summary { padding: 12px 0; }
.oahu-export-summary p { margin: 0; }
.oahu-export-messages { margin: 6px 0 0; padding: 0; list-style: none; }
.oahu-export-messages li { margin: 4px 0 0; }
.oahu-export-messages .is-error { color: #D00000; } /* 5.7:1 on white; #FF0000 is 4.0:1 */
.oahu-export-progress { margin-top: 8px; }
.oahu-export-bar { height: 2px; background: #E6E6E6; }
.oahu-export-bar > div { height: 100%; width: 0; background: #212121; }
.oahu-export-actions { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 20px 16px; border-top: 1px solid #E6E6E6; }
.oahu-export button { padding: 7px 14px; font: inherit; line-height: 1.2; color: #212121; background: #FFFFFF;
  border: 1px solid #212121; border-radius: 0; cursor: pointer; }
.oahu-export button:hover { background: #212121; color: #FFFFFF; }
.oahu-export .oahu-export-primary { background: #212121; color: #FFFFFF; font-weight: 700; }
.oahu-export .oahu-export-primary:hover { background: #000000; }
.oahu-export button:disabled { opacity: 0.4; cursor: default; }
.oahu-export :focus-visible { outline: 2px solid #FF0000; outline-offset: 2px; }
`;

// MAUI counts the file number up after each save; the title and next number last for the session.
let naming = { title: 'Trace', counter: 0 };
let dialogCount = 0;
const CANCELLED = new Error('export cancelled');
let active = null;      // the open dialog: {busy: () => boolean, close: () => void}

/** The export dialog: null when none is open, else 'open', or 'busy' while it writes a file. */
export function exportDialogStatus() {
  return active ? (active.busy() ? 'busy' : 'open') : null;
}

/**
 * Close the open export dialog, if any (one that is writing stops at its next chunk and saves
 * nothing). For another notebook opening: the dialog exports the one it was opened for.
 */
export function closeExportDialog() {
  active?.close();
}

function fill(text, vars) {
  return vars ? text.replace(/\{(\w+)\}/g, (match, k) => (vars[k] === undefined ? match : String(vars[k]))) : text;
}

const englishT = (key, vars) => fill(I18N.en[key] ?? key, vars);

function injectStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = Object.assign(document.createElement('style'), { id: STYLE_ID, textContent: STYLE });
  document.head.append(style);
}

function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function option(type, name, value, text, note) {
  const label = make('label', { className: 'oahu-export-option' },
    make('input', { type, name, value }), make('span', { textContent: text }));
  if (note) label.append(make('span', { className: 'oahu-export-muted', textContent: note }));
  return label;
}

function group(legend, ...children) {
  return make('fieldset', {}, make('legend', { textContent: legend }), ...children);
}

/** Save a Blob as a download named `name` (also Save ▸ Image in js/main.js). */
export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = make('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  // Large downloads read the Blob for a while after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Collects output parts into a Blob, handing them to the browser every FLUSH_BYTES. */
function blobSink(type) {
  let blob = new Blob([], { type });
  let parts = [];
  let pending = 0;
  const flush = () => {
    blob = new Blob([blob, ...parts], { type });
    parts = [];
    pending = 0;
  };
  return {
    push(part) {
      parts.push(part);
      pending += part.length;
      if (pending >= FLUSH_BYTES) flush();
    },
    finish() {
      flush();
      return blob;
    },
  };
}

/** A canvas as a PNG Blob (Save ▸ Image). */
export function canvasBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => (blob ? resolve(blob) : reject(new Error('the picture could not be encoded'))), 'image/png'));
}

/** Whether the user can export the current measurement table. */
export function measurementStatus(measure) {
  if (!measure) return { status: 'no-scope', count: 0 };
  if (!measure.available) return { status: 'none', count: 0 };
  if (!measure.shown()) return { status: 'hidden', count: 0 };
  const count = measure.count?.() ?? 0;
  return { status: count ? 'ok' : 'none', count };
}

/** Wait for the displayed jobs without changing or cancelling the table's own work. */
export async function* measurementParts(measure, { signal, onProgress } = {}) {
  checkAborted(signal);
  await measure.settled({ signal, onProgress });
  checkAborted(signal);
  const csv = buildMeasureCsv(measure.snapshot());
  if (!csv.ok) {
    const first = csv.errors[0];
    throw new Error(`measurement CSV: ${first.code} at ${first.path || 'snapshot'}`);
  }
  yield csv.text;
}

const BLOB_TYPE = { mat: 'application/octet-stream', dat: 'text/plain', 'dat-amplitude': 'text/plain',
  original: 'application/octet-stream', measurements: MEASURE_CSV_MIME };

/**
 * Open the export dialog (modal). Resolves with the saved file name, or null when cancelled.
 * @param {Object} o
 * @param {LnbDocument} o.doc
 * @param {Object[]} o.traces       the notebook's traces in notebook order (exportTraceList): TraceData
 *                                  (header, pyramid) or {header}; {name, error} when unreadable
 * @param {string[]} [o.fcPending] Fc names whose calculation is still in progress
 * @param {string[]} [o.fcUnavailable] Fc names with no computed result
 * @param {{visible?:Object<string,boolean>, view?:{tStart:number,tEnd:number}|null,
 *          window?:Object<string,{tStart:number,tEnd:number}>}} [o.scopeState]
 *                                  scope state: visible traces are checked first; view is the
 *                                  "Current view" range, window the own windows of traces that
 *                                  have one (R15: they export their own on-screen range; an FFT
 *                                  its own window in Hz, exportWindows)
 * @param {{file?: Blob}} [o.store] TraceStore: with its file, one original file is saved as a
 *                                  Blob slice without being read
 * @param {(key:string, vars?:Object) => string} [o.t]  translation (keys of I18N)
 * @param {number} [o.budget=RAW_BUDGET]  raw-code bytes one trace range may hold
 * @param {(blob:Blob, name:string) => void} [o.save]  default: download the file
 * @returns {Promise<string|null>}
 */
export function openExportDialog(o) {
  const t = o.t ?? englishT;
  const save = o.save ?? downloadBlob;
  const budget = o.budget ?? RAW_BUDGET;
  const visible = o.scopeState?.visible;
  const view = o.scopeState?.view ?? null;
  const windows = o.scopeState?.window ?? {};
  const ownWindow = (name) => (Object.hasOwn(windows, name) && windows[name]) || null;
  const viewOf = (name) => ownWindow(name) ?? view;
  const nameOf = (td) => td.header?.name ?? td.name;
  const eachOwn = o.traces.some(({ header }) => header && ownWindow(header.base ?? header.name));
  const id = `oahu-export-${++dialogCount}`;
  injectStyle();

  // ---- form ----
  const heading = make('h2', { id: `${id}-title`, textContent: t('export.title') });
  const traceBoxes = o.traces.map(({ header: h, name, error, fc }) => {
    if (!h) {
      // Its header cannot be read: only its original file can be saved (update() enables it).
      const label = option('checkbox', 'trace', name, name, t('export.unreadable'));
      label.title = error;
      return label;
    }
    const vars = { points: h.count.toLocaleString('en-US'), segments: h.segmentCount };
    if (fc) vars.summary = fcSummary(fc.def, t);
    const note = fc
      ? h.segmentCount > 1 ? t('export.fcNoteSegments', vars) : t('export.fcNote', vars)
      : h.segmentCount > 1 ? t('export.segments', vars) : t('export.points', vars);
    const label = option('checkbox', 'trace', h.name, h.name, note);
    label.firstChild.checked = visible ? !!visible[h.base ?? h.name] : true;
    return label;
  });
  const traceNotes = [];
  if (o.fcPending?.length) traceNotes.push(t('export.fcPending', { names: o.fcPending.join(', ') }));
  if (o.fcUnavailable?.length) traceNotes.push(t('export.fcUnavailable', { names: o.fcUnavailable.join(', ') }));
  const traceSet = group(t('export.traces'), make('div', { className: 'oahu-export-list' }, ...traceBoxes),
    ...traceNotes.map((textContent) => make('p', { className: 'oahu-export-muted', textContent })));

  const rangeOptions = [option('radio', 'range', 'full', t('export.range.full'))];
  if (eachOwn) {
    rangeOptions.unshift(option('radio', 'range', 'view', t('export.range.viewEach')));
  } else if (view) {
    rangeOptions.unshift(option('radio', 'range', 'view',
      t('export.range.view', { start: formatSeconds(view.tStart), end: formatSeconds(view.tEnd) })));
  }
  rangeOptions[0].firstChild.checked = true;
  const rangeSet = group(t('export.range'), ...rangeOptions);

  const formatOptions = FORMATS.map((format) => option('radio', 'format', format, t(`export.format.${format}`)));
  formatOptions[0].firstChild.checked = true;
  const formatSet = group(t('export.format'), ...formatOptions);

  const titleInput = make('input', { type: 'text', name: 'title', value: naming.title, autocomplete: 'off' });
  const counterInput = make('input', {
    type: 'number', name: 'counter', min: 0, max: COUNTER_MAX, step: 1, value: naming.counter,
  });
  const preview = make('p', { className: 'oahu-export-name' });
  const namingSet = group(t('export.naming'),
    make('div', { className: 'oahu-export-fields' },
      make('label', {}, make('span', { textContent: t('export.name.title') }), titleInput),
      make('label', {}, make('span', { textContent: t('export.name.counter') }), counterInput)),
    preview);

  const sizeLine = make('p');
  const messages = make('ul', { className: 'oahu-export-messages' });
  const progressText = make('p', { id: `${id}-progress` });
  const bar = make('div');
  const barTrack = make('div', { className: 'oahu-export-bar' }, bar);
  barTrack.setAttribute('role', 'progressbar');
  barTrack.setAttribute('aria-labelledby', progressText.id);
  barTrack.setAttribute('aria-valuemin', '0');
  barTrack.setAttribute('aria-valuemax', '100');
  const progress = make('div', { className: 'oahu-export-progress', hidden: true }, progressText, barTrack);
  const summary = make('div', { className: 'oahu-export-summary' }, sizeLine, messages, progress);
  summary.setAttribute('aria-live', 'polite');

  const cancelButton = make('button', { type: 'button', textContent: t('export.cancel') });
  const submitButton = make('button', { type: 'submit', className: 'oahu-export-primary', textContent: t('export.submit') });
  const form = make('form', { noValidate: true },
    heading,
    make('div', { className: 'oahu-export-body' }, traceSet, rangeSet, formatSet, namingSet, summary),
    make('div', { className: 'oahu-export-actions' }, cancelButton, submitButton));
  const dialog = make('dialog', { className: 'oahu-export' }, form);
  dialog.setAttribute('aria-labelledby', heading.id);

  // ---- state ----
  let busy = false;
  let cancelled = false;
  let abort;
  let failure = null;     // message of the last failed export, shown until the next change
  let result = null;

  const checked = (name) => form.querySelector(`input[name="${name}"]:checked`)?.value;

  function counterValue() {
    const text = counterInput.value.trim();
    return /^\d+$/.test(text) ? Number(text) : NaN;
  }

  function currentPlan() {
    const format = checked('format');
    const chosen = o.traces.filter((_, i) => traceBoxes[i].firstChild.checked);
    return planExport({
      traces: format === 'original' ? chosen : chosen.filter((td) => td.header),
      format,
      window: checked('range') === 'view' ? viewOf : null,
      title: titleInput.value,
      counter: counterValue(),
      budget,
      measurements: measurementStatus(o.measurements),
      originals: format === 'original' ? originalEntries(o.doc, chosen.filter((td) => !td.fc).map(nameOf)) : [],
    });
  }

  function sizeText(plan) {
    if (!plan.files.length) return '';
    if (plan.format === 'measurements') return t('export.measure.count', { count: plan.count });
    const size = formatBytes(plan.size);
    if (plan.exact) return t('export.size.exact', { size });
    return t(plan.archive ? 'export.size.zip' : 'export.size', { size });
  }

  function update() {
    const notOriginal = checked('format') !== 'original';
    traceBoxes.forEach((label, i) => {
      const { header, fc } = o.traces[i];
      const input = label.firstChild;
      input.disabled = fc ? !notOriginal : !header && notOriginal;
      if (input.disabled && !header) input.checked = false;
      label.classList.toggle('is-disabled', input.disabled);
    });
    const plan = currentPlan();
    traceSet.disabled = busy || plan.format === 'measurements';
    rangeSet.disabled = busy || plan.format === 'original' || plan.format === 'measurements';
    formatSet.disabled = namingSet.disabled = busy;
    const ok = !plan.errors.length;
    preview.textContent = !ok || !plan.files.length ? ''
      : plan.archive ? t('export.files', { count: plan.files.length, name: plan.archive })
        : t('export.file', { name: plan.files[0].name });
    sizeLine.textContent = ok ? sizeText(plan) : '';
    messages.textContent = '';
    const lines = [...plan.errors.map((m) => [m, true]), ...plan.warnings.map((m) => [m, false])];
    for (const [m, isError] of lines) messages.append(make('li', { className: isError ? 'is-error' : '', textContent: t(m.key, m.vars) }));
    if (failure) messages.append(make('li', { className: 'is-error', textContent: t('export.error.failed', { message: failure }) }));
    submitButton.disabled = busy || !ok;
    return plan;
  }

  // ---- writing ----
  const encoder = new TextEncoder();
  let written = 0;
  let total = null;
  let lastBreath = 0;

  function setProgress(name) {
    progressText.textContent = t('export.progress', { name });
  }

  /** Count written bytes, update the bar, and let the page repaint now and then. */
  async function advance(bytes) {
    if (cancelled) throw CANCELLED;
    written += bytes;
    if (performance.now() - lastBreath < 40) return;
    const percent = total ? Math.min(100, Math.round((100 * written) / total)) : 0;
    bar.style.width = `${percent}%`;
    barTrack.setAttribute('aria-valuenow', String(percent));
    await new Promise((resolve) => setTimeout(resolve));
    lastBreath = performance.now();
    if (cancelled) throw CANCELLED;
  }

  const entryOf = (name) => traceEntry(o.doc, name);
  const load = (item) => loadExportTrace(o.doc.source, entryOf(item.name), item);

  async function* entryParts(entry) {
    for (let at = 0; at < entry.size; at += CHUNK_BYTES) {
      yield await o.doc.source.read(entry.offset + at, Math.min(CHUNK_BYTES, entry.size - at));
    }
  }

  /** Output files of a plan: name, whether to deflate in a ZIP, and a part generator. */
  function outputs(plan) {
    if (plan.format === 'measurements') {
      const waiting = ({ done, total }) => {
        progressText.textContent = t('export.measure.waiting', { done, total });
        const percent = total ? Math.min(100, Math.round(100 * done / total)) : 0;
        bar.style.width = `${percent}%`;
        barTrack.setAttribute('aria-valuenow', String(percent));
      };
      return [{ name: plan.files[0].name, deflate: true,
        parts: () => measurementParts(o.measurements, { signal: abort.signal, onProgress: waiting }) }];
    }
    if (plan.format === 'mat') {
      return [{ name: plan.files[0].name, deflate: false, parts: () => matFileParts(plan.items, load, { signal: abort.signal }) }];
    }
    if (plan.format === 'original') {
      return plan.files.map((file) => ({ name: file.name, deflate: false, parts: () => entryParts(file.entry) }));
    }
    const subformat = DAT_SUBFORMAT[plan.format];
    return plan.files.map((file) => ({
      name: file.name,
      deflate: true,
      async* parts() {
        const { item } = file;
        if (item.fc) yield* datChunks(item.fc.trace, { subformat, parts: item.parts, signal: abort.signal });
        else yield* datChunks(await load(item), { subformat });
      },
    }));
  }

  async function writeFile(out, type) {
    const sink = blobSink(type);
    setProgress(out.name);
    for await (const part of out.parts()) {
      sink.push(part);
      await advance(part.length);
    }
    return sink.finish();
  }

  async function writeZip(outs) {
    const { Zip, ZipDeflate, ZipPassThrough } = await import('../vendor/fflate-0.8.4/browser.js');
    const sink = blobSink('application/zip');
    let zipError = null;
    const zip = new Zip((err, chunk) => {
      if (err) zipError = err;
      else sink.push(chunk);
    });
    for (const out of outs) {
      const file = out.deflate ? new ZipDeflate(out.name, { level: 1 }) : new ZipPassThrough(out.name);
      zip.add(file);
      setProgress(out.name);
      for await (const part of out.parts()) {
        file.push(typeof part === 'string' ? encoder.encode(part) : part, false);
        if (zipError) throw zipError;
        await advance(part.length);
      }
      file.push(new Uint8Array(0), true);
    }
    zip.end();
    if (zipError) throw zipError;
    return sink.finish();
  }

  async function produce(plan) {
    const name = plan.archive ?? plan.files[0].name;
    const file = o.store?.file;
    if (plan.format === 'original' && !plan.archive && file) {
      const { entry } = plan.files[0];
      return { name, blob: file.slice(entry.offset, entry.offset + entry.size, 'application/octet-stream') };
    }
    written = 0;
    total = plan.size;
    const outs = outputs(plan);
    const blob = plan.archive ? await writeZip(outs) : await writeFile(outs[0], BLOB_TYPE[plan.format]);
    return { name, blob };
  }

  function setBusy(on) {
    busy = on;
    progress.hidden = !on;
    bar.style.width = '0%';
    progressText.textContent = '';
    update();
  }

  // ---- events ----
  form.addEventListener('input', () => {
    failure = null;
    update();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const plan = update();
    if (plan.errors.length) return;
    abort = createAbort();
    setBusy(true);
    try {
      const { name, blob } = await produce(plan);
      // Cancelled after the last chunk: save nothing.
      if (cancelled) throw CANCELLED;
      save(blob, name);
      naming = { title: titleInput.value, counter: Math.min(counterValue() + 1, COUNTER_MAX) };
      result = name;
      dialog.close();
    } catch (error) {
      if (error === CANCELLED || cancelled) {
        dialog.close();
        return;
      }
      failure = error?.message ?? String(error);
      setBusy(false);
    }
  });
  cancelButton.addEventListener('click', () => {
    if (busy) {
      cancelled = true;
      abort?.abort();
    } else dialog.close();
  });
  dialog.addEventListener('cancel', (event) => {
    if (!busy) return;
    event.preventDefault();
    cancelled = true;
    abort?.abort();
  });

  const opener = document.activeElement;
  const handle = { busy: () => busy, close: () => dialog.close() };
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      cancelled = true;   // closed by any means while writing: the writer stops and saves nothing
      abort?.abort();
      if (active === handle) active = null;
      dialog.remove();
      opener?.focus?.();
      resolve(result);
    }, { once: true });
    document.body.append(dialog);
    update();
    dialog.showModal();
    active = handle;
  });
}
