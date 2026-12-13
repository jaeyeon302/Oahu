// Presets and sessions: JSON files the user saves and loads. DOM-free except downloadJson and
// readJsonFile, which only touch browser APIs when called (the module imports in jsc).
//
// The UI calls them "display preset" and "LNB session".
// Preset  (name.preset.json, last one also in localStorage "oahu.preset"): look and feel that
//         travels between files and computers.
//   { schema: "oahu.preset/1", name, language: "en"|"ko"|null,
//     traces: { C1: { color: "#RRGGBB", lineWidth, mode? } }, defaultLayout: "4x1"|null,
//     legendFontSize?: 8..24, paneFont?: "sans"|"latex"|"times", gridDots?: 0..100,
//     paneTextbox?: {border, background, textBorder, textBorderWidth?}, decimationNote?: true|false }
//   lineWidth: CSS px (line-style.js LINE_WIDTH_RANGE); mode: "line" | "dots" (a trace without
//   one, as in presets saved before modes existed, keeps the app's). legendFontSize: font size
//   (px) of the pane legends; only written when set. paneFont and gridDots: the Display options
//   (display-options.js), the font of every text on the panes and the opacity (%, a multiple of 5)
//   of the dotted division lines; a preset without one (saved before they existed) or with an
//   invalid one gives the default ("times", 100). decimationNote: whether the legends of XY panes
//   note that their curve is decimated (layout.js DECIMATION_NOTE), for all panes; written like
//   paneFont and gridDots, and a preset without it, or with an invalid one, gives the default (true).
//   paneTextbox: pane text frames and fills (default off), and white glyph outlines (default on
//   at 1 CSS px).
//   measureTable?: {show?, stats?}; applied when a preset is opened explicitly. Setup.lss decides at notebook open.
// Session (name.oahu.json): how one notebook was arranged, plus who it belongs to.
//   { schema: "oahu.session/2", createdWith: "oahu <version>", file: {name, size, fingerprint},
//     grid: {rows, cols}, paneOf, visible, colors, lineWidths, lineModes?, frames: {name: {center, perDiv}},
//     view: {tStart, tEnd}, zeroLevels: [pane index...], legendCorners: {pane index: corner},
//     legendArrangements: {pane index: arrangement}, legendFontSize, decimationNote, paneFont, gridDots, paneTextbox,
//     annotations, plot3d, windows, zooms, aliases }
//   lineWidths, lineModes: {name: px}, {name: "line" | "dots"} of the traces that are not drawn as
//   the default 1 px line; lineModes is only written when some trace has one. Both are
//   authoritative for the file's traces: one not listed goes back to the default (sessions saved
//   before modes existed were all drawn as lines).
//   zeroLevels: the panes that show their traces' zero levels (ascending pane indices).
//   legendCorners: where each pane's legend is: "tl" | "tr" | "bl" | "br" (a pane not listed has
//   it top right); legendArrangements: how each pane's legend items are laid out: "1xN" one row |
//   "2xN" two rows | "Nx1" one column (a pane not listed has one column); legendFontSize: as in
//   the preset. Corners and arrangements are not in presets. decimationNote, paneFont, gridDots and paneTextbox:
//   as in the preset (missing or invalid: the default).
//   annotations and plot3d are opaque JSON owned by the annotation layer and the 3D panes.
//   measure?: {version: 1, show, stats, slots, profile?}, restored after annotations. A different notebook
//   keeps its slots and applies the visibility and statistics settings.
//   windows: {name: {tStart, tEnd}} own time windows of the notebook's non-channel traces; a trace
//   not listed follows the global view ({} = all follow), except one whose horizontal axis is not
//   time (an FFT in Hz), which shows its whole record. A window is in its trace's horizontal unit.
//   aliases: {name: string}.
//   units: {name: unit} the horizontal unit (TRC HORUNIT as zoom.js horizontalUnit gives it: "s",
//   "Hz", ...) of the notebook's traces whose unit was known when the session was saved: the unit
//   their windows and their zoom traces' windows and homes are in. Where the open file's trace has
//   another unit, those windows are dropped (scope.js settleAxis), so seconds and Hz never mix.
//   Written by sessions of this version (only when some unit was known); older ones have none. A
//   trace it does not list (all of them in an older session) has its windows in seconds. Units
//   compare as zoom.js sameUnit does (trimmed; "s" and "Hz" in any letter case). An entry that is
//   not a unit is ignored with a warning and becomes null in the validated session (null: no unit
//   said): that trace's windows are then taken to be in its own unit (kept), not in seconds.
//   Per-trace maps are written in the notebook's trace order (sessionFromState o.names), whatever
//   order the traces loaded in, so saving the same state again gives the same file.
//   zooms: the zoom traces made in O‘ahu (R15), [{name: "Zc1", source, window, home, visible,
//   frame?, pane?, color?, alias?, lineWidth?, mode?, follow?}]; they appear in no other per-trace map.
//   follow: true for one that follows the global view (window is then the view it showed when saved,
//   and so is home when it had no home window). Sessions saved before
//   R15 have none of the three (null after validation: keep what the app has).
//   panes: {pane index: {kind: "xy", x, y}} the panes that are not time panes (panes.js; "xyz"
//   with z is kept for the 3D panes); x, y, z are trace names or null. Unknown kinds are dropped
//   with a warning. Not in presets: like the legend corners, it belongs to one notebook.
//   What a smaller layout hides, so that a larger one brings it back after the session is opened
//   again (scope.js setGrid): chosenPanes: {name: pane index} of the file's traces whose chosen pane
//   is not the pane they are on now (written by every session of this version, {} when none
//   differs: a session that has it places every trace it lists by it, else by paneOf); a zoom
//   entry's chosen, when it differs from its pane; panesAside: {pane index: kind entry} like panes,
//   for the panes beyond the grid whose kind was set aside (only written when there is one).
//
// validatePreset/validateSession never throw on user data. They return
//   { ok, errors, warnings, value }
// errors are fatal (value is null): the file is not this kind of Oahu file. warnings are fields
// that were invalid and dropped; value is still usable. In both lists an issue is
//   { code, path, value, expected? }  (path and value are short strings for messages: at most
//   100 and 60 UTF-16 units; see issueMessage).
// null in a value means "not set: keep what the app has". Unknown fields (from newer versions of
// the same schema) are kept so that loading and saving again does not lose them.

import { fromFile } from './lnb.js';
import { dependencyOrder, isFcName, MAX_FC_DEFS, parseFcs, serializeFcs } from './fc-model.js';
import {
  parsePreset, reassignPanes, LEGEND_CORNERS, LEGEND_ARRANGEMENTS, LEGEND_FONT_RANGE, DECIMATION_NOTE, decimationNoteOf,
} from './layout.js';
import { isZoomName, canOwnWindow, zoomNumber, sameUnit, sameWindow } from './zoom.js';
import { measureOf, measureTableOf } from './measure-slots.js';
import {
  DEFAULT_LINE_WIDTH, DEFAULT_LINE_MODE, LINE_WIDTH_RANGE, LINE_MODES, lineWidthOf, lineModeOf,
} from './line-style.js';
import { paneKindsOf, keepPaneKinds, keepPaneTraces, MAX_PANES } from './panes.js';
import {
  PANE_FONT_NAMES, DEFAULT_PANE_FONT, GRID_DOTS_RANGE, DEFAULT_GRID_DOTS, paneFontOf, gridDotsOf,
  DEFAULT_PANE_TEXTBOX, paneTextboxOf,
} from './display-options.js';

export const PRESET_SCHEMA = 'oahu.preset/1';
export const SESSION_SCHEMA = 'oahu.session/2';
export const PRESET_STORAGE_KEY = 'oahu.preset';
export const LANGUAGES = ['en', 'ko'];
/** Trace line widths and modes (line-style.js). */
export { DEFAULT_LINE_WIDTH, LINE_WIDTH_RANGE, LINE_MODES };
/** Largest rows or cols accepted in a layout. */
export const MAX_GRID = 16;
/** readJsonFile refuses larger files (someone may pick a 1 GB notebook by mistake). */
export const MAX_JSON_BYTES = 16 * 1024 * 1024;
/** fileFingerprint hashes this many bytes at each end of the file. */
export const FINGERPRINT_EDGE = 1024 * 1024;

const SCHEMA_VERSION = { preset: 1, session: 2 };

export const I18N = {
  en: {
    'preset.issue.not-json': 'The file is not valid JSON.',
    'preset.issue.too-large': 'The file is too large ({value} bytes) to be a display preset or an LNB session.',
    'preset.issue.read-failed': 'The file could not be read.',
    'preset.issue.not-object': 'The file does not contain an O‘ahu display preset or LNB session.',
    'preset.issue.no-schema': 'The file has no "schema" field, so it is not an O‘ahu display preset or LNB session.',
    'preset.issue.wrong-kind': 'This is an O‘ahu {value} file, not the expected {expected} file.',
    'preset.issue.newer-version': 'This file was saved by a newer version of O‘ahu ({value}). Reload the page to get the latest version.',
    'preset.issue.unknown-schema': 'Unknown file type ("{value}").',
    'preset.issue.invalid-value': 'Ignored an invalid value at {path}.',
    'preset.issue.bad-annotations': 'The annotations in this LNB session could not be read, so the session was not opened. If it was saved by a newer version of O‘ahu, reload the page to get the latest version.',
    'preset.kind.preset': 'display preset',
    'preset.kind.session': 'LNB session',
    'preset.session.different': 'This LNB session was saved for a different file. Only traces with the same names are restored.',
    'preset.session.unknown': 'Could not confirm that this LNB session belongs to the open file.',
    'preset.session.savedFor': 'It was saved for {name}.',
  },
  ko: {
    'preset.issue.not-json': '올바른 JSON 파일이 아닙니다.',
    'preset.issue.too-large': '파일이 너무 커서({value}바이트) 표시 프리셋이나 LNB 세션 파일일 수 없습니다.',
    'preset.issue.read-failed': '파일을 읽을 수 없습니다.',
    'preset.issue.not-object': 'O‘ahu 표시 프리셋이나 LNB 세션이 들어 있지 않은 파일입니다.',
    'preset.issue.no-schema': '"schema" 항목이 없어 O‘ahu 표시 프리셋이나 LNB 세션 파일이 아닙니다.',
    'preset.issue.wrong-kind': '이 파일은 O‘ahu {value} 파일이며 {expected} 파일이 아닙니다.',
    'preset.issue.newer-version': '더 새로운 버전의 O‘ahu에서 저장한 파일입니다({value}). 페이지를 새로 고쳐 최신 버전을 받으세요.',
    'preset.issue.unknown-schema': '알 수 없는 파일 형식입니다("{value}").',
    'preset.issue.invalid-value': '{path}의 잘못된 값을 무시했습니다.',
    'preset.issue.bad-annotations': '이 LNB 세션의 주석을 읽을 수 없어 세션을 열지 않았습니다. 더 새로운 버전의 O‘ahu에서 저장한 파일이면 페이지를 새로 고쳐 최신 버전을 받으세요.',
    'preset.kind.preset': '표시 프리셋',
    'preset.kind.session': 'LNB 세션',
    'preset.session.different': '이 LNB 세션은 다른 파일에서 저장되었습니다. 이름이 같은 트레이스만 복원합니다.',
    'preset.session.unknown': '이 LNB 세션이 지금 연 파일의 것인지 확인할 수 없습니다.',
    'preset.session.savedFor': '저장한 파일: {name}',
  },
};

const fill = (text, vars) =>
  text.replace(/\{(\w+)\}/g, (m, k) => (vars?.[k] === undefined ? m : String(vars[k])));
const englishT = (key, vars) => fill(I18N.en[key] ?? key, vars);

/** User-facing text for an issue from validate*() or readJsonFile(). */
export function issueMessage(issue, t = englishT) {
  if (issue.key) return t(issue.key, issue.vars);
  if (issue.code === 'wrong-kind') {
    return t('preset.issue.wrong-kind', {
      value: t(`preset.kind.${issue.value}`),
      expected: t(`preset.kind.${issue.expected}`),
    });
  }
  return t(`preset.issue.${issue.code}`, { path: issue.path, value: issue.value });
}

// ---------------------------------------------------------------------------------------------
// Small validators

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Short printable form of an offending value, for messages. Never throws: JSON.parse accepts
 * arrays nested 100 000 deep, which overflow the stack in JSON.stringify and String alike.
 */
function brief(v) {
  let s;
  try {
    s = typeof v === 'string' ? v : String(JSON.stringify(v) ?? v);
  } catch {
    s = Array.isArray(v) ? '[...]' : typeof v;
  }
  return shorten(s, 60);
}

/**
 * `s` cut to at most `max` UTF-16 units, the cut ending in "..."; never half a surrogate pair
 * (a message must not end in half an emoji).
 */
function shorten(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 3);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}...`;
}

/** The first `n` code points of `s` (never half a surrogate pair). */
function firstCodePoints(s, n) {
  if (s.length <= n) return s;
  let out = '';
  let count = 0;
  for (const c of s) {
    if (count++ === n) break;
    out += c;
  }
  return out;
}

// A path names a field; a bad key can be any length (a 100 000-character key in legendCorners),
// so it is shortened like a value, with room for the longest valid path ("traces.<64>.lineWidth").
function issue(code, path, value, expected) {
  const out = { code, path: shorten(path, 100), value: brief(value) };
  if (expected !== undefined) out.expected = expected;
  return out;
}

/** Trace names come from .trc file names (up to 255 characters); refuse control characters and "__proto__". */
function isTraceName(name) {
  return typeof name === 'string' && /^[^\x00-\x1f\x7f]{1,255}$/.test(name) && name !== '__proto__';
}


/** Zoom traces (R15) in a scope state: their names are the keys of state.zoom. */
const isZoomOf = (state) => (n) => Object.hasOwn(state?.zoom ?? {}, n);
const isFcOf = (state) => (n) => Object.hasOwn(state?.fc ?? {}, n);
const isOwnOf = (state) => {
  const zoom = isZoomOf(state), fc = isFcOf(state);
  return (n) => zoom(n) || fc(n);
};

/** A session without recipes must keep the zoom aliases the live recipes still use. */
export function keepFcSources(state) {
  const keep = new Set();
  const isZoom = isZoomOf(state);
  for (const { sources } of Object.values(state.fc ?? {})) {
    for (let name of sources ?? []) {
      while (isZoom(name) && !keep.has(name)) {
        keep.add(name);
        name = state.zoom[name].source;
      }
    }
  }
  return keep;
}

/** A frame or time window with only its known fields (what the scope state keeps); null stays null. */
const frameCopy = (f) => (f ? { center: f.center, perDiv: f.perDiv } : null);
const windowCopy = (w) => (w ? { tStart: w.tStart, tEnd: w.tEnd } : null);
const mapValues = (map, f) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, f(v)]));

/** Own fields of `src` that the validator does not know, kept for newer versions. */
function extras(src, known) {
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (!known.includes(k) && k !== '__proto__') out[k] = v;
  }
  return out;
}

/** "#abc", "AABBCC", " #1d966b " -> "#RRGGBB" (upper case); anything else -> null. */
export function normalizeColor(value) {
  if (typeof value !== 'string') return null;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return `#${hex.toUpperCase()}`;
}

function gridOf(v) {
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_GRID;
  return isObject(v) && ok(v.rows) && ok(v.cols) ? { rows: v.rows, cols: v.cols } : null;
}

/** "4x1", "4X1", "4×1", " 04x1 " -> "4x1"; null when not a grid within MAX_GRID. */
function layoutOf(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase().replace('×', 'x');
  if (!/^\d{1,2}x\d{1,2}$/.test(s)) return null;
  const g = gridOf(parsePreset(s));
  return g && `${g.rows}x${g.cols}`;
}

const isSize = (v) => Number.isSafeInteger(v) && v >= 0;

/** Pane legend font sizes (px), corners and arrangements, the decimation note's default (layout.js). */
export { LEGEND_CORNERS, LEGEND_ARRANGEMENTS, LEGEND_FONT_RANGE, DECIMATION_NOTE };
/** Display options of all panes: the font of their text, the grid dots' opacity (display-options.js). */
export { PANE_FONT_NAMES, DEFAULT_PANE_FONT, GRID_DOTS_RANGE, DEFAULT_GRID_DOTS };

function legendFontSizeOf(v) {
  return Number.isInteger(v) && v >= LEGEND_FONT_RANGE.min && v <= LEGEND_FONT_RANGE.max ? v : null;
}

/** 64 hex digits (SHA-256), lower case; null otherwise. */
function fingerprintOf(v) {
  return typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v.trim()) ? v.trim().toLowerCase() : null;
}

/**
 * Check the schema field. Returns null when `obj` is a `kind` file of the version this code
 * reads, otherwise the fatal result.
 */
function checkSchema(obj, kind) {
  const fatal = (i) => ({ ok: false, errors: [i], warnings: [], value: null });
  if (!isObject(obj)) return fatal(issue('not-object', '', obj));
  if (typeof obj.schema !== 'string') return fatal(issue('no-schema', 'schema', obj.schema));
  const m = /^oahu\.([a-z]+)\/(\d+)$/.exec(obj.schema.trim());
  const expected = `oahu.${kind}/${SCHEMA_VERSION[kind]}`;
  if (!m) return fatal(issue('unknown-schema', 'schema', obj.schema, expected));
  if (m[1] !== kind) {
    return fatal(Object.hasOwn(SCHEMA_VERSION, m[1]) ? issue('wrong-kind', 'schema', m[1], kind)
      : issue('unknown-schema', 'schema', obj.schema, expected));
  }
  const version = Number(m[2]);
  if (version > SCHEMA_VERSION[kind]) return fatal(issue('newer-version', 'schema', obj.schema, expected));
  if (version < 1) return fatal(issue('unknown-schema', 'schema', obj.schema, expected));
  return null;
}

/**
 * Normalise a {traceName: value} map. Missing -> {}; entries for which `of(value, name)` returns
 * null are dropped with a warning.
 */
function traceMap(src, path, warn, of) {
  const out = {};
  if (src === undefined || src === null) return out;
  if (!isObject(src)) {
    warn(path, src);
    return out;
  }
  for (const [name, v] of Object.entries(src)) {
    if (!isTraceName(name)) {
      warn(path, name);
      continue;
    }
    const value = of(v, name);
    if (value === null) warn(`${path}.${name}`, v);
    else out[name] = value;
  }
  return out;
}

/** Collects warnings; `optional(path, v, of)` keeps a missing field as null without a warning. */
function warner() {
  const warnings = [];
  const warn = (path, v) => warnings.push(issue('invalid-value', path, v));
  const optional = (path, v, of) => {
    if (v === undefined || v === null) return null;
    const out = of(v);
    if (out === null) warn(path, v);
    return out;
  };
  return { warnings, warn, optional };
}

// ---------------------------------------------------------------------------------------------
// Preset

const PRESET_KEYS = ['schema', 'name', 'language', 'traces', 'defaultLayout', 'legendFontSize', 'decimationNote',
  'paneFont', 'gridDots', 'paneTextbox', 'measureTable', 'fcs'];
const PRESET_TRACE_KEYS = ['color', 'lineWidth', 'mode'];

/**
 * Validate and normalise a parsed preset file.
 * @returns {{ok:boolean, errors:Object[], warnings:Object[], value:Object|null}}
 */
export function validatePreset(obj) {
  const fatal = checkSchema(obj, 'preset');
  if (fatal) return fatal;
  const { warnings, warn, optional } = warner();

  let name = '';
  // Trim, cut to 200 code points, trim the end again: the cut can end in a space, and a valid
  // name must load unchanged (validating a value again gives the same value).
  if (typeof obj.name === 'string') name = firstCodePoints(obj.name.trim(), 200).trimEnd();
  else if (obj.name !== undefined && obj.name !== null) warn('name', obj.name);

  const traces = traceMap(obj.traces, 'traces', warn, (entry, n) => {
    if (!isObject(entry)) return null;
    const out = {};
    const color = optional(`traces.${n}.color`, entry.color, normalizeColor);
    const lineWidth = optional(`traces.${n}.lineWidth`, entry.lineWidth, lineWidthOf);
    const mode = optional(`traces.${n}.mode`, entry.mode, lineModeOf);
    if (color) out.color = color;
    if (lineWidth) out.lineWidth = lineWidth;
    if (mode) out.mode = mode;
    return { ...out, ...extras(entry, PRESET_TRACE_KEYS) };
  });

  const legendFontSize = optional('legendFontSize', obj.legendFontSize, legendFontSizeOf);
  const decimationNote = optional('decimationNote', obj.decimationNote, decimationNoteOf);
  const paneFont = optional('paneFont', obj.paneFont, paneFontOf);
  const gridDots = optional('gridDots', obj.gridDots, gridDotsOf);
  const paneTextbox = optional('paneTextbox', obj.paneTextbox, paneTextboxOf);
  const measureTable = optional('measureTable', obj.measureTable, measureTableOf);
  const value = {
    schema: PRESET_SCHEMA,
    name,
    language: optional('language', obj.language, (v) => (LANGUAGES.includes(v) ? v : null)),
    traces,
    defaultLayout: optional('defaultLayout', obj.defaultLayout, layoutOf),
    ...(legendFontSize !== null ? { legendFontSize } : {}),
    ...(decimationNote !== null ? { decimationNote } : {}),
    ...(paneFont !== null ? { paneFont } : {}),
    ...(gridDots !== null ? { gridDots } : {}),
    ...(paneTextbox ? { paneTextbox } : {}),
    ...(measureTable ? { measureTable } : {}),
    ...extras(obj, PRESET_KEYS),
  };
  return { ok: true, errors: [], warnings, value };
}

/**
 * Build a preset from the scope view state (js/scope.js: state.color, optional state.lineWidth,
 * state.grid, state.legendFontSize, state.decimationNote, state.paneFont, state.gridDots: the last
 * three are written when the state has them). With `base` (a validated preset, e.g. the one loaded earlier), its traces that are
 * not in this file and its unknown fields are kept, so one lab preset can grow across notebooks.
 * @param {Object} state           scope state
 * @param {string} lang            UI language ('en' | 'ko')
 * @param {{name?: string, base?: Object, measureTable?: {show?: boolean, stats?: boolean}}} [o]
 */
export function presetFromState(state, lang, o = {}) {
  const base = o.base ?? null;
  const traces = {};
  for (const [n, entry] of Object.entries(base?.traces ?? {})) traces[n] = entry;
  const isOwn = isOwnOf(state);
  for (const [n, c] of Object.entries(state.color ?? {})) {
    if (!isTraceName(n) || isOwn(n)) continue;   // derived traces belong to one notebook
    const prev = traces[n] ?? {};
    traces[n] = {
      color: normalizeColor(c) ?? prev.color,
      lineWidth: lineWidthOf(state.lineWidth?.[n]) ?? prev.lineWidth ?? DEFAULT_LINE_WIDTH,
      mode: lineModeOf(state.lineMode?.[n]) ?? prev.mode ?? DEFAULT_LINE_MODE,
      ...extras(prev, PRESET_TRACE_KEYS),
    };
  }
  const grid = gridOf(state.grid);
  return validatePreset({
    ...(base ?? {}),
    schema: PRESET_SCHEMA,
    name: o.name ?? base?.name ?? '',
    language: lang,
    traces,
    defaultLayout: grid ? `${grid.rows}x${grid.cols}` : null,
    legendFontSize: legendFontSizeOf(state.legendFontSize) ?? base?.legendFontSize ?? null,
    // The state's, never the base's: a preset without them gives the defaults.
    decimationNote: decimationNoteOf(state.decimationNote),
    paneFont: paneFontOf(state.paneFont),
    gridDots: gridDotsOf(state.gridDots),
    paneTextbox: paneTextboxOf(state.paneTextbox),
    measureTable: measureTableOf(o.measureTable) ?? base?.measureTable ?? null,
  }).value;
}

/**
 * Patch for the scope state that applies a validated preset: colours, line widths and line modes
 * of the traces in the open file (not of zoom traces made in O‘ahu, even one called like a preset
 * entry), the pane legends' font size, the XY legends' decimation note, the font on the panes and
 * the grid dots' opacity (a preset without the last three gives the defaults), and (unless
 * o.layout is false) the default
 * layout, with traces moved off panes that no longer exist. Does not modify `state`.
 * preset.language (null = keep) is for the caller to pass to setLanguage.
 * Pass o.measure when opening a preset explicitly to apply its measure table settings too.
 * @returns {{color:Object, lineWidth:Object, lineMode:Object, legendFontSize?:number, decimationNote:boolean,
 *            paneFont:string, gridDots:number, grid?:{rows:number,cols:number}, paneOf?:Object}}
 */
export function applyPreset(preset, state, o = {}) {
  const color = { ...(state.color ?? {}) };
  const lineWidth = { ...(state.lineWidth ?? {}) };
  const isOwn = isOwnOf(state);
  const lineMode = { ...(state.lineMode ?? {}) };
  for (const [n, entry] of Object.entries(preset.traces ?? {})) {
    if (!Object.hasOwn(color, n)) continue;   // trace not in this file
    if (isOwn(n)) continue;                   // a zoom trace made here is no trace a preset knows
    if (entry.color) color[n] = entry.color;
    if (entry.lineWidth) lineWidth[n] = entry.lineWidth;
    if (lineModeOf(entry.mode)) lineMode[n] = entry.mode;
  }
  const patch = { color, lineWidth, lineMode };
  if (legendFontSizeOf(preset.legendFontSize) !== null) patch.legendFontSize = preset.legendFontSize;
  patch.decimationNote = decimationNoteOf(preset.decimationNote) ?? DECIMATION_NOTE;
  patch.paneFont = paneFontOf(preset.paneFont) ?? DEFAULT_PANE_FONT;
  patch.gridDots = gridDotsOf(preset.gridDots) ?? DEFAULT_GRID_DOTS;
  patch.paneTextbox = paneTextboxOf(preset.paneTextbox) ?? DEFAULT_PANE_TEXTBOX;
  if (o.layout !== false && preset.defaultLayout) {
    const grid = parsePreset(preset.defaultLayout);
    patch.grid = grid;
    patch.paneOf = reassignPanes(state.paneOf ?? {}, grid.rows * grid.cols);
  }
  if (o.measure && preset.measureTable) patch.measureTable = { ...preset.measureTable };
  return patch;
}

/**
 * Whether `preset` changes anything in `state` when applied: a layout, a legend font size, a
 * decimation note setting, a pane font, grid dots' opacity, textbox styling, or a colour or line
 * width for a trace in this file (not a zoom trace). Automatic presets ignore measureTable.
 */
export function presetApplies(preset, state) {
  if (preset.defaultLayout || legendFontSizeOf(preset.legendFontSize) !== null) return true;
  const note = (v) => decimationNoteOf(v) ?? DECIMATION_NOTE;
  if (note(preset.decimationNote) !== note(state.decimationNote)) return true;
  if ((paneFontOf(preset.paneFont) ?? DEFAULT_PANE_FONT) !== (paneFontOf(state.paneFont) ?? DEFAULT_PANE_FONT)) return true;
  if ((gridDotsOf(preset.gridDots) ?? DEFAULT_GRID_DOTS) !== (gridDotsOf(state.gridDots) ?? DEFAULT_GRID_DOTS)) return true;
  const nextText = paneTextboxOf(preset.paneTextbox) ?? DEFAULT_PANE_TEXTBOX;
  const currentText = paneTextboxOf(state.paneTextbox) ?? DEFAULT_PANE_TEXTBOX;
  if (Object.keys(DEFAULT_PANE_TEXTBOX).some(key => nextText[key] !== currentText[key])) return true;
  const isOwn = isOwnOf(state);
  return Object.entries(preset.traces ?? {}).some(([n, entry]) =>
    Object.hasOwn(state.color ?? {}, n) && !isOwn(n) && Boolean(entry?.color || entry?.lineWidth));
}

/** localStorage, or null where it is missing (jsc) or blocked (privacy settings throw on access). */
function storageOf(storage) {
  try {
    return storage === undefined ? globalThis.localStorage ?? null : storage;
  } catch {
    return null;
  }
}

/** Remember `preset` as the last one used. Returns false when storage is unavailable or full. */
export function saveLastPreset(preset, storage) {
  const s = storageOf(storage);
  if (!s) return false;
  try {
    s.setItem(PRESET_STORAGE_KEY, JSON.stringify(preset));
    return true;
  } catch {
    return false;
  }
}

/** The last preset saved with saveLastPreset, validated; null when absent, unreadable or invalid. */
export function loadLastPreset(storage) {
  const s = storageOf(storage);
  if (!s) return null;
  try {
    const text = s.getItem(PRESET_STORAGE_KEY);
    return text ? validatePreset(JSON.parse(text)).value : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Session

const SESSION_KEYS = ['schema', 'createdWith', 'file', 'grid', 'paneOf', 'visible', 'colors',
  'lineWidths', 'lineModes', 'frames', 'view', 'zeroLevels', 'legendCorners', 'legendArrangements', 'legendFontSize',
  'decimationNote', 'paneFont', 'gridDots', 'paneTextbox', 'annotations', 'plot3d', 'windows', 'zooms', 'aliases', 'panes', 'chosenPanes', 'panesAside', 'units', 'measure', 'fcs'];
/** Most zoom traces a session may hold; later entries are dropped with a warning. */
export const MAX_SESSION_ZOOMS = 1000;
/** Longest alias (characters) a session may hold. */
export const MAX_ALIAS_LENGTH = 1000;
const ZOOM_KEYS = ['name', 'source', 'window', 'home', 'frame', 'pane', 'visible', 'color', 'alias', 'lineWidth', 'mode',
  'follow', 'chosen'];
const FILE_KEYS = ['name', 'size', 'fingerprint'];

function fileOf(v, optional) {
  if (!isObject(v)) return null;
  return {
    name: optional('file.name', v.name, (x) => (typeof x === 'string' ? x : null)),
    size: optional('file.size', v.size, (x) => (isSize(x) ? x : null)),
    fingerprint: optional('file.fingerprint', v.fingerprint, fingerprintOf),
    ...extras(v, FILE_KEYS),
  };
}

function sessionGridOf(v) {
  const g = gridOf(v);
  return g && { ...g, ...extras(v, ['rows', 'cols']) };
}

function frameOf(v) {
  if (!isObject(v) || !Number.isFinite(v.center) || !(Number.isFinite(v.perDiv) && v.perDiv > 0)) return null;
  return { center: v.center, perDiv: v.perDiv, ...extras(v, ['center', 'perDiv']) };
}

/** Pane indices, ascending and without duplicates; null when not an array of valid indices. */
function panesOf(v) {
  if (!Array.isArray(v) || !v.every((p) => Number.isInteger(p) && p >= 0 && p < MAX_GRID * MAX_GRID)) return null;
  return [...new Set(v)].sort((a, b) => a - b);
}

/**
 * {pane index: value} of the pane legends (`field`: legendCorners, legendArrangements), values
 * from `allowed`; entries with a bad index or value are dropped with a warning (that pane gets
 * the default). null when not an object.
 */
function perPaneOf(v, field, allowed, warn) {
  if (!isObject(v)) return null;
  const out = {};
  for (const [k, value] of Object.entries(v)) {
    const p = /^\d{1,3}$/.test(k) ? Number(k) : NaN;
    if (p < MAX_GRID * MAX_GRID && allowed.includes(value)) out[p] = value;
    else warn(`${field}.${k}`, value);
  }
  return out;
}

function viewOf(v) {
  if (!isObject(v) || !Number.isFinite(v.tStart) || !Number.isFinite(v.tEnd)) return null;
  // A positive and finite span: [-1e308, 1e308] has finite ends but spans Infinity s, which the app
  // cannot show (time/div "Infinity", every sample at the pane's left edge, NaN after a zoom step).
  if (!(v.tEnd > v.tStart && Number.isFinite(v.tEnd - v.tStart))) return null;
  return { tStart: v.tStart, tEnd: v.tEnd, ...extras(v, ['tStart', 'tEnd']) };
}

const paneIndexOf = (v) => (Number.isInteger(v) && v >= -1 && v < MAX_GRID * MAX_GRID ? v : null);
const aliasOf = (v) => (typeof v === 'string' && v.length <= MAX_ALIAS_LENGTH ? v : null);
/** Longest horizontal unit (characters) a session may hold (a TRC HORUNIT has 48 bytes). */
export const MAX_UNIT_LENGTH = 48;
/** A horizontal unit of the session field units: "s", "Hz", ...; not blank, no control characters. */
const unitOf = (v) => (typeof v === 'string' && v.trim() !== '' && v.length <= MAX_UNIT_LENGTH &&
  !/[\x00-\x1f\x7f]/.test(v) ? v : null);

/**
 * The units field of a session: like traceMap, but an entry of a trace name whose value is not a
 * unit (unitOf) is kept as null after its warning (null itself, "no unit", without one, so the
 * value validates again unchanged): its windows are then judged by the trace's own unit instead of
 * being taken for seconds (scope.js applyState).
 */
function unitsOf(src, warn) {
  const out = {};
  for (const [name, v] of Object.entries(src)) {
    if (!isTraceName(name)) {
      warn('units', name);
      continue;
    }
    const unit = unitOf(v);
    if (unit === null && v !== null) warn(`units.${name}`, v);
    out[name] = unit;
  }
  return out;
}

/** A trace map (traceMap) that may be missing: null when missing or not an object (warned). */
const optionalMap = (path, v, { optional, warn }, of) =>
  optional(path, v, (x) => (isObject(x) ? traceMap(x, path, warn, of) : null));

/**
 * The zooms list of a session: at most MAX_SESSION_ZOOMS entries with a unique Zc name, a source
 * that is a trace name, and a valid window. An entry missing one of those is dropped with a
 * warning; a bad optional field is dropped alone (home falls back to window, visible to true,
 * follow to false). null when not an array. A source named like a zoom trace may be a notebook
 * trace (a real "Zc1"): applySession keeps only sources that are the file's own traces.
 */
function zoomsOf(v, { warn, optional }) {
  if (!Array.isArray(v)) return null;
  if (v.length > MAX_SESSION_ZOOMS) warn('zooms', `${v.length} entries`);
  const out = [];
  const taken = new Set();
  v.slice(0, MAX_SESSION_ZOOMS).forEach((z, i) => {
    const path = `zooms.${i}`;
    if (!isObject(z)) return warn(path, z);
    const window = viewOf(z.window);
    if (!isZoomName(z.name) || taken.has(z.name)) return warn(`${path}.name`, z.name);
    if (!isTraceName(z.source)) return warn(`${path}.source`, z.source);
    if (!window) return warn(`${path}.window`, z.window);
    taken.add(z.name);
    const entry = {
      name: z.name,
      source: z.source,
      window,
      home: optional(`${path}.home`, z.home, viewOf) ?? window,
      visible: optional(`${path}.visible`, z.visible, (x) => (typeof x === 'boolean' ? x : null)) ?? true,
    };
    const frame = optional(`${path}.frame`, z.frame, frameOf);
    const pane = optional(`${path}.pane`, z.pane, paneIndexOf);
    const chosen = optional(`${path}.chosen`, z.chosen, paneIndexOf);
    const color = optional(`${path}.color`, z.color, normalizeColor);
    const alias = optional(`${path}.alias`, z.alias, aliasOf);
    const follow = optional(`${path}.follow`, z.follow, (x) => (typeof x === 'boolean' ? x : null));
    const lineWidth = optional(`${path}.lineWidth`, z.lineWidth, lineWidthOf);
    const mode = optional(`${path}.mode`, z.mode, lineModeOf);
    if (frame) entry.frame = frame;
    if (pane !== null) entry.pane = pane;
    if (chosen !== null) entry.chosen = chosen;
    if (color) entry.color = color;
    if (alias !== null) entry.alias = alias;
    if (follow) entry.follow = true;
    if (lineWidth !== null) entry.lineWidth = lineWidth;
    if (mode !== null) entry.mode = mode;
    out.push({ ...entry, ...extras(z, ZOOM_KEYS) });
  });
  return out;
}

/**
 * Validate and normalise a parsed session file. The annotation and camera owners validate their
 * sections. prepareSessionFcs validates recipes once the notebook's source metadata is available.
 * @returns {{ok:boolean, errors:Object[], warnings:Object[], value:Object|null}}
 */
export function validateSession(obj) {
  const fatal = checkSchema(obj, 'session');
  if (fatal) return fatal;
  const w = warner();
  const { warnings, warn, optional } = w;
  const lineModes = optionalMap('lineModes', obj.lineModes, w, lineModeOf);
  const chosenPanes = optionalMap('chosenPanes', obj.chosenPanes, w, paneIndexOf);
  const panesAside = optional('panesAside', obj.panesAside,
    (v) => paneKindsOf(v, { warn, isName: isTraceName, path: 'panesAside' }));
  // Not an object: ignored with a warning, as a session without units (its windows in seconds).
  const units = optional('units', obj.units, (v) => (isObject(v) ? unitsOf(v, warn) : null));
  const measure = optional('measure', obj.measure, (v) => measureOf(v, { warn, isName: isTraceName }));
  const value = {
    schema: SESSION_SCHEMA,
    createdWith: optional('createdWith', obj.createdWith,
      (v) => (typeof v === 'string' && v.length <= 200 ? v : null)),
    file: optional('file', obj.file, (v) => fileOf(v, optional)),
    grid: optional('grid', obj.grid, sessionGridOf),
    // -1 = not on a grid (layout.js reassignPanes keeps negative panes).
    paneOf: traceMap(obj.paneOf, 'paneOf', warn, paneIndexOf),
    visible: traceMap(obj.visible, 'visible', warn, (v) => (typeof v === 'boolean' ? v : null)),
    colors: traceMap(obj.colors, 'colors', warn, normalizeColor),
    lineWidths: traceMap(obj.lineWidths, 'lineWidths', warn, lineWidthOf),
    ...(lineModes ? { lineModes } : {}),
    frames: traceMap(obj.frames, 'frames', warn, frameOf),
    view: optional('view', obj.view, viewOf),
    zeroLevels: optional('zeroLevels', obj.zeroLevels, panesOf),
    legendCorners: optional('legendCorners', obj.legendCorners,
      (v) => perPaneOf(v, 'legendCorners', LEGEND_CORNERS, warn)),
    legendArrangements: optional('legendArrangements', obj.legendArrangements,
      (v) => perPaneOf(v, 'legendArrangements', LEGEND_ARRANGEMENTS, warn)),
    legendFontSize: optional('legendFontSize', obj.legendFontSize, legendFontSizeOf),
    decimationNote: optional('decimationNote', obj.decimationNote, decimationNoteOf),
    paneFont: optional('paneFont', obj.paneFont, paneFontOf),
    gridDots: optional('gridDots', obj.gridDots, gridDotsOf),
    paneTextbox: optional('paneTextbox', obj.paneTextbox, paneTextboxOf),
    annotations: obj.annotations ?? null,
    plot3d: obj.plot3d ?? null,
    windows: optionalMap('windows', obj.windows, w, viewOf),
    zooms: optional('zooms', obj.zooms, (v) => zoomsOf(v, w)),
    ...(Object.hasOwn(obj, 'fcs') && { fcs: obj.fcs }),
    aliases: optionalMap('aliases', obj.aliases, w, aliasOf),
    panes: optional('panes', obj.panes, (v) => paneKindsOf(v, { warn, isName: isTraceName })),
    // Only when present: sessions saved before this version have neither (applySession keeps
    // the choices then).
    ...(chosenPanes ? { chosenPanes } : {}),
    ...(panesAside && Object.keys(panesAside).length ? { panesAside } : {}),
    // Only when present: sessions saved before, or before any unit was known, have none.
    ...(units ? { units } : {}),
    ...(measure ? { measure } : {}),
    ...extras(obj, SESSION_KEYS),
  };
  return { ok: true, errors: [], warnings, value };
}

/**
 * Build a session from the scope view state (js/scope.js: grid, paneOf, visible, color,
 * optional lineWidth, lineMode, frame, view, zeroLevels, legendCorners, legendArrangements, legendFontSize,
 * alias, and from R15 window, homeWindow, zoom; decimationNote, paneFont, gridDots). Zoom traces
 * (keys of state.zoom) are left out of every per-trace map and written as full entries of `zooms` instead. windows and zooms are
 * written only by a state that has them (R15: state.window, state.zoom), so a session saved
 * before per-trace windows existed never says "every trace follows the global view".
 * @param {Object} state
 * @param {Object} [o]
 * @param {{name:string, size:number, fingerprint?:string|null}} [o.file]  the open notebook
 * @param {*} [o.annotations]  JSON from the annotation layer
 * @param {*} [o.plot3d]       JSON camera states of the 3D panes
 * @param {Object} [o.measure] serialized measurement slots and table settings
 * @param {string} [o.version] app version for createdWith
 * @param {Object} [o.base]    a validated session loaded earlier: its unknown fields are kept
 * @param {Object<string, number>} [o.chosen]  the scope's chosen panes (scope.chosenPanes()):
 *        written as chosenPanes and zoom entries' chosen where they differ from the pane now
 * @param {Object} [o.aside]   pane kinds set aside by a smaller layout (scope.panesAside())
 * @param {Object<string, string>} [o.units]  horizontal units of the notebook's traces known so
 *        far (scope.units()): written as units for the file's traces (none known: not written)
 * @param {string[]} [o.names]  the notebook's traces in order (scope.traceNames()): the order of
 *        the per-trace maps written (without it, the order of state.color; names in neither come
 *        last, sorted), so it does not depend on the order the traces loaded in
 */
export function sessionFromState(state, o = {}) {
  const isOwn = isOwnOf(state);
  const rank = new Map();
  for (const n of [...(Array.isArray(o.names) ? o.names : []), ...Object.keys(state.color ?? {})]) {
    if (!rank.has(n)) rank.set(n, rank.size);
  }
  const byRank = ([a], [b]) => (rank.get(a) ?? rank.size) - (rank.get(b) ?? rank.size) || (a < b ? -1 : a > b ? 1 : 0);
  // The file's traces of a per-trace map, in the notebook's order.
  const real = (map) => Object.fromEntries(Object.entries(map ?? {}).filter(([n]) => !isOwn(n)).sort(byRank));
  const frames = {};
  for (const [n, f] of Object.entries(real(state.frame))) {
    if (f) frames[n] = frameCopy(f);
  }
  const windows = {};
  for (const [n, w] of Object.entries(real(state.window))) {
    if (w) windows[n] = windowCopy(w);
  }
  const lineModes = real(state.lineMode);
  const unitsKnown = Object.fromEntries(Object.entries(isObject(o.units) ? o.units : {})
    .filter(([n, u]) => typeof u === 'string' && (!isOwn(n) || Object.hasOwn(state.fc ?? {}, n))).sort(byRank));
  // The pane a trace goes back to in a larger layout, when it is not the one it is on now.
  const chosenOf = (n) => {
    const p = isObject(o.chosen) && Object.hasOwn(o.chosen, n) ? o.chosen[n] : null;
    return Number.isInteger(p) && p >= -1 && p !== state.paneOf?.[n] ? p : null;
  };
  const chosenPanes = isObject(o.chosen)
    ? Object.fromEntries(Object.keys(real(state.paneOf)).filter((n) => chosenOf(n) !== null).map((n) => [n, chosenOf(n)]))
    : null;
  // In numeric order (Zc2 before Zc10), whatever order they were made in.
  const zoomEntries = Object.entries(state.zoom ?? {}).sort(([a], [b]) => zoomNumber(a) - zoomNumber(b));
  const zooms = zoomEntries.map(([n, z]) => {
    // One that follows the global view saves the view it shows, and follow: true.
    const follow = !state.window?.[n];
    const window = windowCopy(state.window?.[n] ?? state.view);
    const entry = {
      name: n,
      source: z?.source,
      window,
      home: windowCopy(state.homeWindow?.[n]) ?? window,
      visible: state.visible?.[n] ?? true,
    };
    const frame = frameCopy(state.frame?.[n]);
    if (frame) entry.frame = frame;
    if (Number.isInteger(state.paneOf?.[n])) entry.pane = state.paneOf[n];
    if (chosenOf(n) !== null) entry.chosen = chosenOf(n);
    if (state.color?.[n]) entry.color = state.color[n];
    if (typeof state.alias?.[n] === 'string') entry.alias = state.alias[n];
    if (follow) entry.follow = true;
    const lineWidth = lineWidthOf(state.lineWidth?.[n]);
    const mode = lineModeOf(state.lineMode?.[n]);
    if (lineWidth !== null) entry.lineWidth = lineWidth;
    if (mode !== null) entry.mode = mode;
    return entry;
  });
  const fcs = Object.entries(state.fc ?? {}).map(([n, def]) => ({
    ...def, name: n, pane: state.paneOf?.[n], chosen: chosenOf(n) ?? undefined,
    visible: state.visible?.[n], frame: frameCopy(state.frame?.[n]) ?? undefined,
    window: windowCopy(state.window?.[n]) ?? undefined, home: windowCopy(state.homeWindow?.[n]) ?? undefined,
    color: state.color?.[n], alias: state.alias?.[n], lineWidth: state.lineWidth?.[n], mode: state.lineMode?.[n],
  })).map((def) => Object.fromEntries(Object.entries(def).filter(([, value]) => value !== undefined)));
  return validateSession({
    ...(o.base ?? {}),
    schema: SESSION_SCHEMA,
    createdWith: `oahu ${o.version || 'dev'}`,
    file: o.file ? { name: o.file.name, size: o.file.size, fingerprint: o.file.fingerprint ?? null } : null,
    grid: state.grid ?? null,
    paneOf: real(state.paneOf),
    visible: real(state.visible),
    colors: real(state.color),
    lineWidths: real(state.lineWidth),
    lineModes: Object.keys(lineModes).length ? lineModes : undefined,
    frames,
    view: state.view ? { tStart: state.view.tStart, tEnd: state.view.tEnd } : null,
    zeroLevels: Array.isArray(state.zeroLevels) ? [...state.zeroLevels] : null,
    legendCorners: isObject(state.legendCorners) ? { ...state.legendCorners } : null,
    legendArrangements: isObject(state.legendArrangements) ? { ...state.legendArrangements } : null,
    legendFontSize: legendFontSizeOf(state.legendFontSize),
    decimationNote: decimationNoteOf(state.decimationNote),
    paneFont: paneFontOf(state.paneFont),
    gridDots: gridDotsOf(state.gridDots),
    paneTextbox: paneTextboxOf(state.paneTextbox),
    annotations: o.annotations ?? null,
    plot3d: o.plot3d ?? null,
    measure: o.measure ?? o.base?.measure ?? null,
    windows: isObject(state.window) ? windows : null,
    zooms: isObject(state.zoom) ? zooms : null,
    ...(isObject(state.fc) && { fcs: serializeFcs(fcs) }),
    aliases: real(state.alias),
    panes: isObject(state.paneKind) ? state.paneKind : null,
    chosenPanes,
    panesAside: isObject(state.paneKind) && isObject(o.aside) && Object.keys(o.aside).length ? o.aside : null,
    units: Object.keys(unitsKnown).length ? unitsKnown : null,
  }).value;
}

/** Verify recorded recipes against saved-trace metadata before selecting their dependents. */
export async function prepareSessionFcs(session, state, { match, readMeta, operators }) {
  const isOwn = isOwnOf(state);
  const real = new Set(Object.keys(state.color ?? {}).filter((n) => !isOwn(n)));
  const taken = new Set([...real].map((n) => n.toLowerCase()));
  // Keep a blocked alias in the graph so a recipe cannot bind to its notebook namesake.
  const zooms = new Map((session.zooms ?? []).map((z) => [
    z.name, taken.has(z.name.toLowerCase()) ? { source: null } : z,
  ]));
  const candidates = Array.isArray(session.fcs?.defs) ? session.fcs.defs.slice(0, MAX_FC_DEFS) : [];
  const recorded = new Set(candidates.map((def) => def?.name).filter(isFcName));
  const traces = new Map();
  if (match === 'match') {
    const roots = new Set();
    for (const def of candidates) {
      for (const source of Array.isArray(def?.sources) ? def.sources.slice(0, 2) : []) {
        const root = zoomRoot(source, zooms);
        if (real.has(root)) roots.add(root);
      }
    }
    for (const n of roots) traces.set(n, await readMeta(n));
  }
  const meta = new Map();
  const parsed = parseFcs(session.fcs, { traces, zooms, takenNames: real,
    sameNotebook: match === 'match' || !candidates.length }, {
    requireStreamSamples: true, onMeta: (name, info) => meta.set(name, info),
  });
  const wrongAxis = new Set();
  const checkWindowUnit = (spec, root) => {
    const units = session.units ?? {};
    const claims = [units[root], units[spec.name]];
    if (!claims.some((unit) => typeof unit === 'string' && !sameUnit(unit, meta.get(root)?.hUnit))) return spec;
    const { window, home, follow, ...display } = spec;
    if (window || home) parsed.warnings.push({ key: 'fc.session-axis', vars: { name: spec.name } });
    wrongAxis.add(spec.name);
    return display;
  };
  const defs = [];
  const restored = new Set();
  const unavailable = new Set();
  for (const def of parsed.defs) {
    const source = def.sources.find((name) => unavailable.has(zoomRoot(name, zooms)));
    if (source || (operators && !operators.has(def.op))) {
      parsed.warnings.push(source ? { key: 'fc.source', vars: { name: def.name, source } }
        : { key: 'fc.session-operator', vars: { name: def.name } });
      unavailable.add(def.name);
    } else {
      defs.push(checkWindowUnit(def, def.name));
      restored.add(def.name);
    }
  }
  const derived = new Set(restored);
  const skipped = new Set([...recorded].filter((name) => !restored.has(name)));
  const allowedZooms = (session.zooms ?? []).flatMap((z) => {
    const root = zoomRoot(z.name, zooms);
    if (restored.has(root)) {
      derived.add(z.name);
      return [checkWindowUnit(z, root)];
    }
    if (real.has(root) && !skipped.has(root)) return [z];
    skipped.add(z.name);
    return [];
  });
  const order = dependencyOrder([...defs, ...allowedZooms.map((z) => ({ name: z.name, sources: [z.source] }))])
    .map(({ name }) => name);
  return { defs, warnings: parsed.warnings, zooms: allowedZooms, order, skipped, derived, meta, wrongAxis };
}

function zoomRoot(name, zooms) {
  const seen = new Set();
  while (zooms.has(name)) {
    if (seen.has(name)) return null;
    seen.add(name);
    name = zooms.get(name).source;
  }
  return name;
}

/**
 * Patch for the scope state that restores a validated session onto the open file. Only the
 * file's own traces (keys of state.color that are not zoom traces) are touched; traces on panes
 * beyond the grid move to the last pane. Does not modify `state`. session.annotations and
 * session.plot3d are for their owners. Newly visible traces still have to be loaded by the
 * caller (scope setVisible).
 * lineWidth and lineMode are the session's for the file's traces (a trace not listed, or a
 * session without lineModes, gives the default 1 px line), plus the kept zoom traces' own.
 * Zoom entries carry their own lineWidth and mode for the scope to apply.
 * paneFont and gridDots (the Display options) and decimationNote are always in the patch: the
 * session's, else the defaults (Times New Roman, 100 %; a session saved before they existed was
 * drawn in sans-serif, the default font until 2026-12-11).
 * A session field that is missing (null) gives no patch key, so pre-R15 sessions change nothing
 * of the following:
 *   alias   {...state.alias, ...the session's aliases of the file's traces}
 *   window  own time windows: the session's are authoritative for the file's non-channel traces
 *           (one not listed follows the global view; channels C1–C16 always follow); the
 *           current zoom traces' windows are kept when the session has no zooms
 *   zooms   zoom traces that replace the current ones: the session's entries whose source is a
 *           trace of the file and whose name is not (case-insensitively) one of the file's own
 *           trace names, panes moved into the grid like paneOf; one that follows the global
 *           view (follow) has window null, like a zoom trace without its own window in the scope,
 *           and home null when its home is the view it saved (it had no home window: a copy of a
 *           trace that follows; sessionFromState writes the view then)
 *   paneKind  the session's panes (kinds of panes the grid has, moved like paneOf; axes naming
 *           no trace of the file or zoom trace become null); without panes, the current kinds stay
 *   paneKindsAside  with panes: its panesAside beyond the grid (axes as for paneKind)
 *   chosenPane  with chosenPanes: the chosen pane of each of the file's traces in its paneOf (its
 *           chosenPanes entry, else its pane there); zoom entries carry their own chosen
 *   units   with units: the session's units of the file's traces, the units its windows (and its
 *           zoom traces' windows and homes) are in (a trace not listed, or a session without
 *           units: seconds; null, an entry that was not a unit: the trace's own unit); the scope
 *           drops those of a trace whose unit turns out to be another (zoom.js sameUnit; no state
 *           field, like chosenPane)
 * With zooms, no map of the patch (paneOf, visible, color, lineWidth, lineMode, frame, alias, window) has
 * entries of the current zoom traces, so a restored zoom trace that reuses a name (Zc1) never
 * meets its old values. The scope applies zooms last: after the maps and window replace the
 * state's, it removes the current zoom traces and adds these (zooms is no key of the state).
 */
export function applySession(session, state, { fcRestore } = {}) {
  const isZoom = isZoomOf(state);
  const isOwn = isOwnOf(state);
  const isFc = isFcOf(state);
  const liveSources = fcRestore ? new Set() : keepFcSources(state);
  const realNames = Object.keys(state.color ?? {}).filter((n) => !isOwn(n));
  const real = new Set(realNames);
  const inFile = (map) => Object.fromEntries(Object.entries(map ?? {}).filter(([n]) => real.has(n)));
  const grid = session.grid ? { rows: session.grid.rows, cols: session.grid.cols } : state.grid;
  const panes = (paneOf) => (grid ? reassignPanes(paneOf, grid.rows * grid.cols) : paneOf);
  // With zooms the current zoom traces are replaced, so no map of the patch keeps their entries
  // (patch.zooms alone describes the zoom traces); without zooms they are kept as they are.
  const liveZooms = new Map(Object.entries(state.zoom ?? {}));
  const kept = (map) => Object.fromEntries(Object.entries(map ?? {}).filter(([n]) => {
    if (fcRestore && (isFc(n) || isFc(zoomRoot(n, liveZooms)))) return false;
    return !session.zooms || !isZoom(n) || liveSources.has(n);
  }));
  // Line widths and modes: the session's are authoritative for the file's traces (one not listed
  // goes back to the default 1 px line); carry over the styles of retained Zc and Fc traces.
  const keptOwn = (map) => Object.fromEntries(Object.entries(kept(map)).filter(([n]) => isOwn(n)));
  const patch = {
    paneOf: panes({ ...kept(state.paneOf), ...inFile(session.paneOf) }),
    visible: { ...kept(state.visible), ...inFile(session.visible) },
    color: { ...kept(state.color), ...inFile(session.colors) },
    lineWidth: { ...keptOwn(state.lineWidth), ...inFile(session.lineWidths) },
    lineMode: { ...keptOwn(state.lineMode), ...inFile(session.lineModes) },
    // Frames as {center, perDiv}, like grid and view: their unknown fields stay in the session
    // file (scope.js spreads a frame over the trace name of its zero-level marker).
    frame: { ...kept(state.frame), ...mapValues(inFile(session.frames), frameCopy) },
  };
  if (fcRestore) {
    patch.fcs = fcRestore.defs;
    patch.fcMeta = fcRestore.meta;
    patch.restoreOrder = fcRestore.order;
  }
  if (session.aliases) patch.alias = { ...kept(state.alias), ...inFile(session.aliases) };
  if (session.units) patch.units = inFile(session.units);
  if (session.windows) {
    const ownWindows = Object.entries(kept(state.window)).filter(([n]) => isOwn(n));
    const own = Object.entries(inFile(session.windows)).filter(([n]) => canOwnWindow(n)); // channels follow the global view
    patch.window = Object.fromEntries([...ownWindows, ...own].map(([n, w]) => [n, windowCopy(w)]));
  }
  if (session.zooms) {
    const lower = new Set([...realNames, ...liveSources].map((n) => n.toLowerCase()));
    const zooms = fcRestore?.zooms ?? session.zooms.filter((z) => real.has(z.source) && !lower.has(z.name.toLowerCase()));
    const moved = panes(Object.fromEntries(zooms.filter((z) => Object.hasOwn(z, 'pane')).map((z) => [z.name, z.pane])));
    // Known fields only, windows as {tStart, tEnd} and frames as {center, perDiv}, as for the
    // maps above: unknown fields stay in the session file.
    patch.zooms = zooms.map((z) => {
      const noHome = z.follow && sameWindow(z.home, z.window);
      const out = { name: z.name, source: z.source, window: z.follow ? null : windowCopy(z.window),
        home: noHome ? null : windowCopy(z.home), visible: z.visible };
      if (z.frame) out.frame = frameCopy(z.frame);
      if (Object.hasOwn(moved, z.name)) out.pane = moved[z.name];
      if (Number.isInteger(z.chosen) && z.chosen >= 0) out.chosen = z.chosen;
      if (z.color) out.color = z.color;
      if (Object.hasOwn(z, 'alias')) out.alias = z.alias;
      if (z.lineWidth) out.lineWidth = z.lineWidth;
      if (z.mode) out.mode = z.mode;
      return out;
    });
  }
  if (session.grid) patch.grid = grid;
  if (session.view) patch.view = { tStart: session.view.tStart, tEnd: session.view.tEnd };
  // Zero levels of panes the grid has (a session without them keeps the current ones).
  const count = grid ? grid.rows * grid.cols : Infinity;
  if (session.zeroLevels) patch.zeroLevels = session.zeroLevels.filter((p) => p < count);
  // Legend corners and arrangements of panes the grid has; the panes not listed have theirs top
  // right and in one column. A session without them keeps the current ones.
  if (session.legendCorners) {
    patch.legendCorners = Object.fromEntries(Object.entries(session.legendCorners).filter(([p]) => Number(p) < count));
  }
  if (session.legendArrangements) {
    patch.legendArrangements = Object.fromEntries(
      Object.entries(session.legendArrangements).filter(([p]) => Number(p) < count));
  }
  if (session.legendFontSize) patch.legendFontSize = session.legendFontSize;
  // The decimation note and the Display options: the session's, or the defaults (sessions saved
  // before they existed).
  patch.decimationNote = decimationNoteOf(session.decimationNote) ?? DECIMATION_NOTE;
  patch.paneFont = paneFontOf(session.paneFont) ?? DEFAULT_PANE_FONT;
  patch.gridDots = gridDotsOf(session.gridDots) ?? DEFAULT_GRID_DOTS;
  patch.paneTextbox = paneTextboxOf(session.paneTextbox) ?? DEFAULT_PANE_TEXTBOX;
  // A saved axis binds only to a notebook trace or a derived name accepted for this session.
  if (session.panes) {
    const existing = session.zooms ? [...liveSources] : Object.keys(state.zoom ?? {});
    const zoomNames = existing.filter((n) => !isFc(zoomRoot(n, liveZooms)));
    const has = new Set([...realNames, ...zoomNames, ...(patch.zooms ?? []).map((z) => z.name),
      ...(fcRestore?.defs ?? []).map(({ name }) => name)]);
    const allowed = (n) => has.has(n) && !fcRestore?.skipped.has(n);
    const kinds = keepPaneTraces(keepPaneKinds(session.panes, Math.min(count, MAX_PANES)), allowed);
    patch.paneKind = Object.fromEntries(Object.entries(kinds).map(([p, e]) => [p, { ...e }]));
    // The kinds a smaller layout set aside: of panes beyond the grid only.
    const beyond = Object.fromEntries(Object.entries(session.panesAside ?? {}).filter(([p]) => Number(p) >= count));
    const aside = keepPaneTraces(beyond, allowed);
    if (Object.keys(aside).length) {
      patch.paneKindsAside = Object.fromEntries(Object.entries(aside).map(([p, e]) => [p, { ...e }]));
    }
  }
  // Chosen panes: the session's for the file's traces it places.
  if (session.chosenPanes) patch.chosenPane = { ...inFile(session.paneOf), ...inFile(session.chosenPanes) };
  return patch;
}

/**
 * Does a session belong to the open file? The fingerprint decides (a renamed copy still matches);
 * a size difference alone proves "different"; without both fingerprints the answer is "unknown".
 * @param {Object} session         validated session
 * @param {{name?:string, size?:number, fingerprint?:string|null}|null} fileInfo  the open file
 * @returns {'match'|'different'|'unknown'}
 */
export function sessionMatchesFile(session, fileInfo) {
  const a = session?.file;
  const b = fileInfo;
  if (!a || !b) return 'unknown';
  if (isSize(a.size) && isSize(b.size) && a.size !== b.size) return 'different';
  const fa = fingerprintOf(a.fingerprint);
  const fb = fingerprintOf(b.fingerprint);
  if (fa && fb) return fa === fb ? 'match' : 'different';
  return 'unknown';
}

/**
 * Warning for the result of sessionMatchesFile, or null for 'match'. Names the file the session
 * was saved for when it records one (sessions of loose .trc files saved by earlier versions, or of
 * files that could not be read, have none). Plain text: show it with textContent, since the name
 * comes from the session file.
 * @param {'match'|'different'|'unknown'} match
 * @param {Object} session  validated session
 * @param {(key:string, vars?:Object) => string} [t]
 */
export function sessionMatchMessage(match, session, t = englishT) {
  if (match !== 'different' && match !== 'unknown') return null;
  const text = t(`preset.session.${match}`);
  const name = session?.file?.name;
  return name ? `${text} ${t('preset.session.savedFor', { name })}` : text;
}

// ---------------------------------------------------------------------------------------------
// File fingerprint (SHA-256 over the size and both ends of the file)

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const ror = (x, n) => (x >>> n) | (x << (32 - n));

/** One 64-byte block at `off` of `view` into the state H (FIPS 180-4, 6.2.2). */
function compress(H, W, view, off) {
  for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + 4 * i);
  for (let i = 16; i < 64; i++) {
    const a = W[i - 15], b = W[i - 2];
    W[i] = W[i - 16] + (ror(a, 7) ^ ror(a, 18) ^ (a >>> 3)) + W[i - 7] + (ror(b, 17) ^ ror(b, 19) ^ (b >>> 10));
  }
  let [a, b, c, d, e, f, g, h] = H;
  for (let i = 0; i < 64; i++) {
    const t1 = (h + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
    const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0;
    d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
}

/**
 * SHA-256 in plain JavaScript (used where crypto.subtle is missing: jsc, plain-http pages).
 * @param {Uint8Array} bytes
 * @returns {Uint8Array} 32-byte digest
 */
export function sha256(bytes) {
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  const n = bytes.length;
  const full = n - (n % 64);
  const view = new DataView(bytes.buffer, bytes.byteOffset, n);
  for (let off = 0; off < full; off += 64) compress(H, W, view, off);
  // Padding: 0x80, zeros, then the bit length as a big-endian u64, in one or two blocks.
  const tail = new Uint8Array(n % 64 < 56 ? 64 : 128);
  tail.set(bytes.subarray(full));
  tail[n - full] = 0x80;
  const tv = new DataView(tail.buffer);
  tv.setUint32(tail.length - 8, Math.floor(n / 0x20000000));   // n * 8 / 2^32
  tv.setUint32(tail.length - 4, (n * 8) >>> 0);
  for (let off = 0; off < tail.length; off += 64) compress(H, W, tv, off);
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(4 * i, H[i]);
  return out;
}

const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

async function digest(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    try {
      return new Uint8Array(await subtle.digest('SHA-256', bytes));
    } catch {
      // Some contexts expose subtle but refuse to use it; the JS version gives the same digest.
    }
  }
  return sha256(bytes);
}

/**
 * Identify a file without reading all of it (notebooks reach 1 GB+): lower-case hex SHA-256 of
 *   size as u64 little-endian || first min(size, 1 MiB) bytes || the remaining bytes of the last 1 MiB
 * (head and tail never overlap, so a file up to 2 MiB is hashed whole). At most 2 MiB is read.
 * @param {Blob|import('./types.js').ByteSource} src  a File/Blob, or a {size, read(offset, length)} source
 * @returns {Promise<string>}
 */
export async function fileFingerprint(src) {
  const source = typeof src?.read === 'function' ? src : fromFile(src);
  const size = source.size;
  if (!isSize(size)) throw new TypeError(`fileFingerprint: invalid size ${size}`);
  const headLength = Math.min(size, FINGERPRINT_EDGE);
  const tailStart = Math.max(headLength, size - FINGERPRINT_EDGE);
  const msg = new Uint8Array(8 + size - tailStart + headLength);
  const mv = new DataView(msg.buffer);
  mv.setUint32(0, size % 0x100000000, true);
  mv.setUint32(4, Math.floor(size / 0x100000000), true);
  const put = async (offset, length, at) => {
    if (!length) return;
    const bytes = await source.read(offset, length);
    if (bytes.length !== length) throw new Error(`fileFingerprint: short read at ${offset}`);
    msg.set(bytes, at);
  };
  await put(0, headLength, 8);
  await put(tailStart, size - tailStart, 8 + headLength);
  return toHex(await digest(msg));
}

// ---------------------------------------------------------------------------------------------
// Files

const UNSAFE_FILE_CHARS = /[\\/:*?"<>|\x00-\x1f\x7f-\x9f]/g;
// Cut to 100 code points (never half a surrogate pair), then trim, so the cut cannot leave a
// trailing dot or space.
const cleanBase = (s) => Array.from(String(s ?? '').replace(UNSAFE_FILE_CHARS, '_')).slice(0, 100).join('')
  .replace(/^[ .]+|[ .]+$/g, '');

/** "My lab default" -> "My lab default.preset.json". */
export function presetFileName(name) {
  return `${cleanBase(name) || 'oahu'}.preset.json`;
}

/** "run 12.lnb" -> "run 12.oahu.json". */
export function sessionFileName(fileName) {
  return `${cleanBase(String(fileName ?? '').replace(/\.(lnb|trc)$/i, '')) || 'oahu'}.oahu.json`;
}

/** Save ▸ Image: "Run--00007.lnb" -> "Run--00007.png" (the notebook's, or first .trc file's, name). */
export function imageFileName(fileName) {
  return `${cleanBase(String(fileName ?? '').replace(/\.(lnb|trc)$/i, '')) || 'oahu'}.png`;
}

/** Save `obj` as a pretty-printed JSON download. Browser only. */
export function downloadJson(obj, filename) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') {
    throw new Error('downloadJson needs a browser page');
  }
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(obj, null, 2)}\n`], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  // Safari may start the download after click() returns, so keep the URL alive for a while.
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/**
 * Read a user-chosen JSON file. Never rejects: resolves to {ok, errors, value} with error codes
 * too-large, read-failed or not-json. A leading byte order mark (Windows Notepad) is ignored.
 * @param {Blob} file  anything with size and text()
 * @param {{maxBytes?: number}} [o]
 */
export async function readJsonFile(file, o = {}) {
  const fail = (i) => ({ ok: false, errors: [i], value: null });
  const maxBytes = o.maxBytes ?? MAX_JSON_BYTES;
  if (!isSize(file?.size)) return fail(issue('read-failed', '', ''));
  if (file.size > maxBytes) return fail(issue('too-large', '', file.size));
  let text;
  try {
    text = await file.text();
  } catch {
    return fail(issue('read-failed', '', ''));
  }
  try {
    return { ok: true, errors: [], value: JSON.parse(text.replace(/^\uFEFF/, '')) };
  } catch {
    return fail(issue('not-json', '', ''));
  }
}
