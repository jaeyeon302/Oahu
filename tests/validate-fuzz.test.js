// Seeded fuzz tests for the validators of the JSON files users open: display presets and LNB
// sessions (js/preset.js) and the annotation lists inside sessions (js/annotate.js). Such files may
// be old, hand-edited, truncated or written by a newer version, so every generated input must
// either be refused cleanly or become values the app can apply, save and read back unchanged.
//
// Deterministic: a small PRNG (mulberry32) with a fixed seed per target and one PRNG stream per
// iteration, so fuzzInput(target, iteration) rebuilds the input of any failure on its own. No
// Math.random and no Date (the suite also runs in JavaScriptCore).
//
// Sessions also carry the R15 fields (own time windows, zoom traces Zc1..., aliases, and the
// horizontal units the windows are in, e.g. an FFT's Hz) and legend arrangements; the states
// include one with zoom traces, and the round trip plays the scope's part (applyPatch below: the
// patch's maps replace the state's, then the zoom traces are swapped; the units the scope knows
// are the session's, an entry that was not a unit (null) none).
//
// Bugs found are kept in KNOWN_FAILURES with a minimal reproduction, skipped (skip: true) while
// unfixed so the suite stays green; every entry is fixed and enforced now. The fuzz loops tolerate
// (and count in FUZZ_STATS) only the violation codes of skipped entries, and stop checking an
// input at its first such violation. After a fix, set `skip: false` and both the reproduction and
// the fuzz loop enforce it; runKnownFailures() runs every reproduction regardless.

import { test, assert } from './harness.js';
import {
  validatePreset, validateSession, applyPreset, applySession, presetFromState, sessionFromState,
  sessionMatchesFile, sessionMatchMessage, issueMessage, I18N, PRESET_SCHEMA, SESSION_SCHEMA, LANGUAGES,
  LINE_WIDTH_RANGE, MAX_GRID, LEGEND_CORNERS, LEGEND_ARRANGEMENTS, LEGEND_FONT_RANGE, MAX_SESSION_ZOOMS,
  MAX_ALIAS_LENGTH, MAX_UNIT_LENGTH,
} from '../js/preset.js';
import * as presetModule from '../js/preset.js';
import { createAnnotations, ARROW_HEADS } from '../js/annotate.js';
import { makeTextBox, serialize as serializeBox } from '../js/textbox.js';
import { zeroLevelMarkers } from '../js/layout.js';
import { isZoomName, zoomNumber, canOwnWindow } from '../js/zoom.js';

// Fields that other tracks add to presets and sessions; each is checked once the module has it,
// so this file works before and after those tracks are merged.
/** Trace line modes (presets traces.<n>.mode, sessions lineModes, patches lineMode), or null. */
const LINE_MODES = presetModule.LINE_MODES ?? null;
/**
 * The Display options (paneFont, gridDots in presets, sessions and patches: the font on the panes
 * and the grid dots' opacity, display-options.js), or null.
 */
const DISPLAY = presetModule.PANE_FONT_NAMES ? {
  fonts: presetModule.PANE_FONT_NAMES, font: presetModule.DEFAULT_PANE_FONT, dots: presetModule.DEFAULT_GRID_DOTS,
  isDots: (v) => Number.isInteger(v) && v >= 0 && v <= 100 && v % 5 === 0 && !Object.is(v, -0),
} : null;
/**
 * The XY legends' decimation note setting (decimationNote in presets, sessions and patches: true
 * or false, missing or invalid gives DECIMATION_NOTE), or null before it existed.
 */
const DECIMATION = typeof presetModule.DECIMATION_NOTE === 'boolean' ? { note: presetModule.DECIMATION_NOTE } : null;
/**
 * Whether the session validator knows zooms[i].follow (R15 stage 2: a zoom trace that follows the
 * global view). Before that it keeps follow as an unknown field, so a bad value stays.
 */
const FOLLOW = validateSession({ schema: SESSION_SCHEMA, zooms: [{ name: 'Zc1', source: 'C1',
  window: { tStart: 0, tEnd: 1 }, follow: 'yes' }] }).value?.zooms?.[0]?.follow === undefined;

/** Fixed seed of each target; change a seed only together with the coverage thresholds in the tests below. */
export const SEEDS = { preset: 0x5eed0001, session: 0x5eed0002, annotations: 0x5eed0003 };
/** Generated inputs per target (plus a few long-array inputs once per target). */
export const ITERATIONS = 2000;
/** Filled while the fuzz tests run: inputs, accepted/refused counts, tolerated known failures. */
export const FUZZ_STATS = {};

// ---------------------------------------------------------------------------------------------
// PRNG and helpers

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The PRNG stream of one iteration: independent of the others, so one input can be rebuilt. */
function rngFor(seed, iteration) {
  const next = mulberry32((seed ^ Math.imul(iteration + 1, 0x9e3779b9)) >>> 0);
  const int = (n) => Math.floor(next() * n);
  return { next, int, chance: (p) => next() < p, pick: (list) => list[int(list.length)] };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isContainer = (v) => v !== null && typeof v === 'object';
const json = (v) => JSON.stringify(v);
const roundTrip = (v) => JSON.parse(JSON.stringify(v));
const sameKeys = (o, keys) => json(Object.keys(o)) === json(keys);

// An own "__proto__" key like JSON.parse makes it: plain assignment would set the prototype.
const define = (o, k, v) =>
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
const set = (parent, key, v) => (Array.isArray(parent) ? (parent[key] = v) : define(parent, key, v));

function clone(v) {
  if (Array.isArray(v)) return Array.from(v, clone);
  if (isContainer(v)) {
    const out = {};
    for (const k of Object.keys(v)) define(out, k, clone(v[k]));
    return out;
  }
  return v;
}

/**
 * Exact printable form of a value. Unlike JSON it tells undefined, NaN, Infinity and -0 apart and
 * marks objects whose prototype is not Object.prototype, so it detects any change to an input.
 */
function snap(v, depth = 0, readable = false) {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  // Length-prefixed instead of JSON-escaped: as exact, and far cheaper for 100 000-character strings.
  // Messages (readable) show JSON.
  if (typeof v === 'string') return readable ? JSON.stringify(v) : `'${v.length}:${v}`;
  if (typeof v === 'boolean') return String(v);
  if (typeof v !== 'object') return `${typeof v}:${String(v)}`;
  if (depth > 300) return '...';
  if (Array.isArray(v)) return `[${Array.from(v, (x) => snap(x, depth + 1, readable)).join(',')}]`;
  const proto = Object.getPrototypeOf(v) === Object.prototype ? '' : '@';
  const key = (k) => (readable ? JSON.stringify(k) : `${k.length}:${k}`);
  return `${proto}{${Object.keys(v).map((k) => `${key(k)}:${snap(v[k], depth + 1, readable)}`).join(',')}}`;
}

function brief(v, max = 240) {
  const s = snap(v, 0, true);
  return s.length > max ? `${s.slice(0, max)}... (${s.length} characters)` : s;
}

/** A property violation: `code` names the property, so known failures can be told apart. */
const violations = new WeakSet();
function violation(code, detail) {
  const e = new Error(`[${code}] ${detail}`);
  e.code = code;
  violations.add(e);
  return e;
}

function expect(condition, code, detail) {
  if (!condition) throw violation(code, typeof detail === 'function' ? detail() : detail);
}

/** Run code under test; an exception it throws is a violation of the "never throws" property. */
function call(code, fn) {
  try {
    return fn();
  } catch (e) {
    if (violations.has(e)) throw e;
    throw violation(code, `threw ${e?.name}: ${e?.message}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Value pools

const LONG = 'x '.repeat(50000);     // 100 000 characters, so a cut can land on a space
const LONG_PLAIN = 'a'.repeat(100000);

function nest(depth, leaf) {
  let v = leaf;
  for (let i = 0; i < depth; i++) v = i % 2 ? { a: v } : [v];
  return v;
}

const pollution = () =>
  JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}');

/** Replacement values named in the task; functions, so no two inputs share an object. */
const SPECIALS = [
  () => null, () => undefined, () => true, () => false, () => 0, () => -0, () => NaN, () => Infinity,
  () => -Infinity, () => -1, () => 1, () => 1e308, () => -1e308, () => 5e-324, () => 0.5, () => 2 ** 53,
  () => '', () => ' ', () => LONG, () => LONG_PLAIN, () => [], () => ({}), () => [[[]], {}],
  () => ({ a: { b: { c: [] } } }), () => nest(50, 'x'), () => '__proto__', () => 'constructor',
  () => 'toString', pollution, () => [1, 2, 3],
];

const NUMBERS = [0, -0, 1, -1, 2, 3, 0.1, 0.24, 0.25, 1.5, 7, 8, 12.5, 15, 16, 16.01, 17, 24, 25, 72, 73,
  255, 256, 257, 1e6, -2, 1e-12, 5e-324, 1e308, -1e308, Infinity, -Infinity, NaN, 2 ** 53, 2 ** 53 + 2, -5e-3];

const COLORS = ['#12345', 'red', '#GGGGGG', '#abc', 'ABC', 'abc', '#00dbdb', ' #1d966b ', '#1D966B80',
  '#1D966B1F', '#33669980', '#1234567', '', 'transparent', 'none', '#FFF', '#fff ', 'rgb(0, 0, 0)', '#１２３４５６',
  '#00DBDB'];

const STRINGS = ['', ' ', 'C1', ' C1 ', 'c1', 'C2', 'TP01', 'Z9', '전압', 'a\u0000b', '﻿', 'x'.repeat(64),
  'x'.repeat(65), '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'en', 'ko', 'EN', 'fr', ' ko ', '4x1',
  '4X1', ' 2×2 ', '04x2', '0x1', '17x1', '16x16', '4x', 'quad', 'tl', 'tr', 'bl', 'br', 'TL', 'middle',
  'oahu.preset/1', 'oahu.session/1', 'oahu.annotations/1', 'oahu.textbox/1', 'end', 'both', 'none', 'start', 'pane',
  'data', 'time', 'x', 'y', 'arrow', 'rect', 'ellipse', 'text', 'divlabel', 'scopelabel', 'line', '\u{1F600}', '{path}',
  'null', '0', '-1', '1e3', 'NaN', 'Infinity', LONG, `${' '.repeat(300)}x`, `${'x'.repeat(199)}\u{1F600}z`,
  'run 12.lnb', 'a'.repeat(64).toUpperCase(), 'Zc1', 'Zc2', 'Zc10', 'zc1', 'ZC1', 'Zc0', 'Zc01', '1xN', '2xN',
  'Nx1', '1xn'];

// (Also the pane kinds of a session's panes: 'yt' is no stored kind, 'XY' none at all.)
const KINDS = ['arrow', 'rect', 'ellipse', 'text', 'divlabel', 'scopelabel', 'line', 'circle', 'Arrow', '',
  'unknown', 'toString', '__proto__', 'constructor', 7, null, 'xy', 'xyz', 'yt', 'XY'];

/** Keys a mutation may add: prototype names, trace and pane names, and every known field name. */
const KEYS = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'polluted', 'C1', 'C2', 'F1',
  'TP01', 'Z9', '0', '1', '3', '255', '256', '-1', '007', 'x', '', ' ', 'a\u0000b', 'x'.repeat(65), 'schema', 'name',
  'language', 'traces', 'defaultLayout', 'legendFontSize', 'color', 'lineWidth', 'createdWith', 'file', 'size',
  'fingerprint', 'grid', 'rows', 'cols', 'paneOf', 'visible', 'colors', 'lineWidths', 'frames', 'center', 'perDiv',
  'view', 'tStart', 'tEnd', 'zeroLevels', 'legendCorners', 'annotations', 'plot3d', 'aliases', 'items', 'id', 'kind',
  'from', 'to', 'at', 'box', 'space', 'pane', 'trace', 't', 'v', 'width', 'heads', 'fill', 'axis', 'text',
  'fontSize', 'hidden', 'boxed', 'stacked', 'dash', 'unit', 'legendArrangements', 'windows', 'zooms', 'source',
  'window', 'home', 'frame', 'alias', 'Zc1', 'Zc2', 'zc2', 'C16', 'C17', 'k'.repeat(200), 'panes', 'z', 'mode',
  'range', 'chosenPanes', 'panesAside', 'chosen', 'paneFont', 'gridDots', 'units', 'decimationNote'];

const PRESET_SCHEMAS = ['oahu.preset/1', ' oahu.preset/1 ', 'oahu.preset/01', 'oahu.preset/2', 'oahu.preset/0',
  'oahu.preset/99999999999999999999', 'OAHU.preset/1', 'oahu.Preset/1', 'oahu.preset/1x', 'oahu.preset/-1',
  'oahu.preset/1.0', 'oahu.preset/', 'oahu.preset', '﻿oahu.preset/1', 'oahu.preset/1\n'];
const SESSION_SCHEMAS = PRESET_SCHEMAS.map((s) => s.replace(/preset/i,
  (m) => (m === 'Preset' ? 'Session' : m === 'PRESET' ? 'SESSION' : 'session')));
const OTHER_SCHEMAS = ['oahu.annotations/1', 'oahu.constructor/1', 'oahu.__proto__/1', 'oahu.toString/1', '', ' ',
  'something/1', 'oahu.textbox/1'];

const CHARS = ['a', 'x', 'X', 'C', '1', '0', '9', '#', 'f', 'F', 'g', ' ', '\t', '\n', '\u0000', '\u007f', '×',
  '.', '/', '전', '\uD83D', '\uDE00', '\u{1F600}', '"', '\\', '{', '}', '$', '-', 'e'];

function randomString(rng) {
  let s = '';
  for (let n = rng.int(12); n > 0; n--) s += rng.pick(CHARS);
  return s;
}

/** Any JSON-like value (plus the special values), nested up to `depth`. */
function randomValue(rng, depth) {
  switch (rng.int(depth > 0 ? 10 : 7)) {
    case 0: return null;
    case 1: return rng.chance(0.5);
    case 2: return rng.pick(NUMBERS);
    case 3: return (rng.next() - 0.5) * 10 ** (rng.int(40) - 20);
    case 4: return rng.pick(STRINGS);
    case 5: return randomString(rng);
    case 6: return rng.pick(SPECIALS)();
    case 7:
    case 8: return Array.from({ length: rng.int(5) }, () => randomValue(rng, depth - 1));
    default: return randomObject(rng, depth - 1);
  }
}

function randomObject(rng, depth) {
  const out = {};
  for (let n = rng.int(6); n > 0; n--) {
    define(out, rng.chance(0.7) ? rng.pick(KEYS) : randomString(rng), randomValue(rng, depth));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Mutations

const VIEWS = [null, {}, [0, 1], { tStart: 0, tEnd: 0 }, { tStart: 1, tEnd: 0 }, { tStart: -1e308, tEnd: 1e308 },
  { tStart: -1e308, tEnd: 1e307 }, { tStart: 0, tEnd: 5e-324 }, { tStart: 0, tEnd: 1, unit: 's' }, { tStart: NaN, tEnd: 1 }];
const ALIASES = ['', ' ', 'V_{in}', '$v_{out}$', 'x'.repeat(MAX_ALIAS_LENGTH), 'x'.repeat(MAX_ALIAS_LENGTH + 1),
  '\u{1F600}'.repeat(MAX_ALIAS_LENGTH / 2), 5, true, null, {}, ['a']];

/** Values at and just past the limits of known fields, by field name (random values rarely land there). */
const BOUNDARIES = {
  schema: ['oahu.preset/1', 'oahu.preset/2', 'oahu.session/1', 'oahu.session/2', 'oahu.annotations/1',
    'oahu.textbox/1', ' oahu.session/1 ', 'oahu.session/01', 'oahu.annotations/2', '', null],
  // Preset and file names, and zoom trace names (zooms[i].name).
  name: ['', ' ', `${'a'.repeat(199)} b`, 'x'.repeat(200), 'x'.repeat(201), `${'x'.repeat(199)}\u{1F600}`,
    `${'x'.repeat(199)}\u{1F600}z`, 7, null, 'Zc1', 'Zc2', 'Zc0', 'Zc01', 'zc1', 'ZC1', 'Zc', `Zc${2 ** 53}`, 'C1'],
  language: ['en', 'ko', 'EN', ' ko', 'fr', '', null],
  defaultLayout: ['1x1', '4x1', '16x16', '17x1', '0x1', '4X1', ' 2×2 ', '04x02', '1x1x1', '100x1', null],
  legendFontSize: [7, 8, 24, 25, 12.5, '12', -0, null],
  paneFont: ['sans', 'latex', 'times', 'Times', ' latex', 'serif', '', 0, null, '__proto__'],
  gridDots: [0, -0, 5, 50, 95, 100, 105, -5, 3, 2.5, 100.0000001, '50', Infinity, NaN, null],
  decimationNote: [true, false, 'true', 'false', 0, 1, -0, '', null, {}, [false]],
  fontSize: [5, 6, 7, 8, 72, 73, 96, 97, 8.5, '8'],
  lineWidth: [0.24, 0.25, 16, 16.01, -0, '1'],
  width: [0, -0, 5e-324, -1, 1e308, '2'],
  x: [-0, 0, 1, 1.0000001, -1e-9, '0.5'],
  y: [-0, 0, 1, 1.0000001, -1e-9, '0.5'],
  pane: [-1, -0, 0, 255, 256, 0.5, 2 ** 53, '0'],
  rows: [0, 1, 16, 17, 1.5, '2'],
  cols: [0, 1, 16, 17, 1.5, '2'],
  size: [-1, 0, 2 ** 53 - 1, 2 ** 53, 1.5, '10'],
  perDiv: [0, -0, 5e-324, -1, Infinity, '1'],
  center: [1e308, -1e308, -0, NaN, '0'],
  tStart: [1e308, -1e308, 0, -0, 5e-324, 1e-6, '0'],
  tEnd: [1e308, -1e308, 0, -0, 5e-324, 1e-6, '0'],
  t: [null, NaN, 1e308, -0, '0.01'],
  v: [NaN, 1e308, -0, '1'],
  heads: [...ARROW_HEADS, 'start', 'None', '', null],
  axis: ['x', 'y', 'X', 'z', null],
  space: ['pane', 'data', 'time', 'Pane', 'Time', '', null],
  fill: [null, '#33669980', '#336699', '#3366998', 'transparent', ''],
  color: ['#212121', 'red', '', ' ', '#12345', 0, null],
  createdWith: ['', 'x'.repeat(200), 'x'.repeat(201), 0],
  fingerprint: ['a'.repeat(64), 'A'.repeat(64), ` ${'a'.repeat(64)} `, 'a'.repeat(63), 'g'.repeat(64), 0],
  hidden: [true, false, 'true', 0, 1, null],
  boxed: [true, false, 'true', 0, 1, null],
  stacked: [true, false, 'true', 0, 1, null],
  id: ['', ' ', 'annotation-1', 'line-1', 'scope-label-C1', 0, null],
  trace: ['', ' ', 'C1', 'C9', 'toString', null, 0],
  text: ['', ' ', null, 0, LONG],
  kind: KINDS,
  // Whole fields (cloned when used, so no two inputs share an object).
  file: [null, {}, [], 'run 12.lnb', { name: '', size: 0, fingerprint: null }],
  grid: [null, {}, [4, 1], '4x1', { rows: 1, cols: 1 }, { rows: 16, cols: 16 }, { rows: 17, cols: 1 }],
  view: VIEWS,
  // R15: own windows (entries of windows), zoom traces (entries of zooms and their fields), aliases.
  windows: VIEWS,
  window: VIEWS,
  home: VIEWS,
  frame: [null, {}, [], { center: 0, perDiv: 0 }, { center: 0, perDiv: 1, name: 'C2' }, { center: NaN, perDiv: 1 },
    { center: 1e308, perDiv: 5e-324 }, { center: -0, perDiv: Infinity }],
  source: ['C1', 'C2', 'F1', 'zc2', 'Zc1', 'Z1', '', ' ', '__proto__', 'x'.repeat(64), 'x'.repeat(65), 'a\u0000b', 0, null],
  zooms: [null, {}, [], 'Zc1', { name: 'Zc1' }, { name: 'Zc1', source: 'C1' },
    { name: 'Zc1', source: 'C1', window: { tStart: 0, tEnd: 1 } },
    { name: 'Zc3', source: 'F1', window: { tStart: -1e308, tEnd: 1e308 } },
    { name: 'Zc2', source: 'TP01', window: { tStart: 0, tEnd: 1, unit: 's' }, home: { tStart: 1, tEnd: 0 },
      visible: 'no', frame: { center: 0, perDiv: 1, name: 'C2' }, pane: 256, color: 'red', alias: 5, note: 'x' }],
  follow: [true, false, 'yes', 'true', 1, null],
  // Horizontal units of the windows (session units entries): seconds, an FFT's Hz, at the length
  // limit and past it, blank, control characters, other types.
  units: ['s', 'S', ' s ', 'Hz', ' Hz ', 'hz', 'V', '', ' ', 'x'.repeat(MAX_UNIT_LENGTH), 'x'.repeat(MAX_UNIT_LENGTH + 1),
    'a\u0000b', 'Hz\n', 5, true, null, {}, ['Hz']],
  alias: ALIASES,
  aliases: ALIASES,
  // Line modes (preset traces.<n>.mode, session lineModes entries).
  mode: ['line', 'dots', 'Line', 'dot', ' dots', '', 0, null],
  lineModes: ['line', 'dots', 'DOTS', '', 1, null],
  legendArrangements: [...LEGEND_ARRANGEMENTS, '1xn', 'Nx2', 'tl', '', null],
  annotations: [null, false, 0, '', [], {}, { schema: 'oahu.annotations/1' },
    { schema: 'oahu.annotations/1', items: {} }, { schema: 'oahu.annotations/1', items: [] },
    { schema: 'oahu.annotations/1', items: [null] }],
  plot3d: [null, 0, [], {}],
  // Pane kinds (session panes, and their entries): time on an XY axis or twice, unknown kinds and
  // modes, indices past the 256 panes, prototype names.
  panes: [null, {}, [], 'xy', { kind: 'xy', x: 'C1', y: 't' }, { kind: 'xyz', x: 't', y: 't', z: 'C1' },
    { kind: 'xyz', x: 'C1', y: 'C2', z: 'F1', range: 'all', note: 'newer' }, { kind: 'xy', x: 'Zc1', y: 'C2', mode: 'dots' },
    { kind: 'xy', x: '__proto__', y: 'toString' }, { kind: 'polar' }, { kind: 'yt', x: 'C1' },
    { 256: { kind: 'xy', x: 'C1', y: 'C2' } }, { '007': { kind: 'xy', x: 'C1', y: 'C2' } },
    { constructor: { kind: 'xy', x: 'C1', y: 'C2' } }],
  range: ['view', 'all', 'All', '', null],
  // Chosen panes (session chosenPanes entries, a zoom entry's chosen) and kinds set aside.
  chosenPanes: [-2, -1, 0, 3, 255, 256, 1.5, '2', null],
  chosen: [-2, -1, 0, 3, 255, 256, 1.5, '2', null],
  panesAside: [null, {}, [], { 9: { kind: 'xy', x: 'C1', y: 'C2' } }, { 0: { kind: 'xyz', x: 't', y: 't', z: 'C1' } },
    { 300: { kind: 'xy', x: 'C1', y: 'C2' } }],
  z: ['C1', 't', 'T', '', 'Zc1', null, 0],
  items: [null, {}, '', [], [null], [{}], [[]]],
  box: [null, {}, { schema: 'oahu.textbox/1' }, { schema: 'oahu.textbox/1', id: 'b', x: 0, y: 0 }],
  at: [null, {}, [], { space: 'pane', pane: 0 }, { space: 'data', pane: 0, trace: 'C1' }],
  from: [null, {}, [], { space: 'pane', pane: 0, x: 0, y: 0 }],
  to: [null, {}, [], { space: 'pane', pane: 0, x: 1, y: 1 }],
  // Entries of maps and lists, by the name of the map or list.
  paneOf: [-2, -1, -0, 0, 15, 16, 255, 256, 1.5, '0', true, null],
  visible: [true, false, 0, 1, 'true', null],
  colors: COLORS,
  lineWidths: [0.24, 0.25, 16, 16.01, -0, '1', null],
  zeroLevels: [-1, -0, 0, 255, 256, 1.5, '0', null],
  legendCorners: ['tl', 'tr', 'bl', 'br', 'TL', 'middle', '', null],
};

const numberTweaks = (n) => [n + 1, n - 1, -n, n * 1e6, n / 1e6, n + 0.5, n * 16, Math.trunc(n) - 2,
  n === 0 ? -0 : 0, MAX_GRID, MAX_GRID + 1, 255, 256];

const stringTweaks = (s) => [s.toUpperCase(), s.toLowerCase(), ` ${s} `, `${s} `, s.slice(0, -1), s + s,
  s.replace('x', '×'), `#${s}`, s.slice(1), `${s}\u0000`];

/** Same content, other type: "1" for 1, [v] for v, {0: ...} for an array, and so on. */
function convert(rng, v) {
  if (typeof v === 'number') return rng.chance(0.5) ? String(v) : [v];
  if (typeof v === 'string') return rng.chance(0.5) ? Number(v) : [v];
  if (typeof v === 'boolean') return rng.chance(0.5) ? Number(v) : String(v);
  if (v === null || v === undefined) return rng.chance(0.5) ? 'null' : 0;
  if (Array.isArray(v)) return rng.chance(0.5) ? Object.assign({}, v) : v[0];
  return rng.chance(0.5) ? Object.values(v) : [v];
}

/**
 * Every value position below `root`, at most 400: {parent, key, field}, where field is the name
 * of the object or list the value is in ("paneOf" for paneOf.C1, "zeroLevels" for zeroLevels[2]).
 */
function slotsOf(root) {
  const slots = [];
  const walk = (node, depth, field) => {
    if (depth > 12) return;
    const array = Array.isArray(node);
    const keys = array ? Array.from(node.keys()).slice(0, 60) : Object.keys(node);
    for (const k of keys) {
      if (slots.length >= 400) return;
      slots.push({ parent: node, key: k, field });
      if (isContainer(node[k])) walk(node[k], depth + 1, array ? field : k);
    }
  };
  if (isContainer(root)) walk(root, 0, '');
  return slots;
}

/** Values at the limits of the field at `slot`, or null when the field has none. */
function boundariesOf(slot) {
  if (Object.hasOwn(BOUNDARIES, slot.key)) return BOUNDARIES[slot.key];
  return Object.hasOwn(BOUNDARIES, slot.field) ? BOUNDARIES[slot.field] : null;
}

/** One random mutation of `root` (changed in place; a clone of a base document). */
function mutate(rng, root, boundaryOnly = false) {
  const slots = slotsOf(root);
  const containers = [root, ...slots.map((s) => s.parent[s.key]).filter(isContainer)].filter(isContainer);
  const slot = slots.length ? rng.pick(slots) : null;
  const node = containers.length ? rng.pick(containers) : null;
  const value = slot && slot.parent[slot.key];
  // A quarter of the mutations put a field at its limits, where most validator bugs hide.
  switch (boundaryOnly ? 15 : rng.int(20)) {
    case 0:   // delete a key or an array entry
      if (slot) Array.isArray(slot.parent) ? slot.parent.splice(slot.key, 1) : delete slot.parent[slot.key];
      break;
    case 1:
    case 2:   // a special value
      if (slot) set(slot.parent, slot.key, rng.pick(SPECIALS)());
      break;
    case 3:   // an extra key (unknown, known elsewhere, or a prototype name)
      if (isObject(node)) define(node, rng.pick(KEYS), randomValue(rng, 2));
      else if (node) node.push(randomValue(rng, 2));
      break;
    case 4:   // duplicate an entry
      if (Array.isArray(node) && node.length) node.push(clone(node[rng.int(node.length)]));
      else if (isObject(node) && Object.keys(node).length) {
        define(node, rng.pick(KEYS), clone(node[rng.pick(Object.keys(node))]));
      }
      break;
    case 5: { // swap the values (and so the types) of two neighbouring fields
      const keys = node ? (Array.isArray(node) ? Array.from(node.keys()) : Object.keys(node)) : [];
      if (keys.length >= 2) {
        const i = rng.int(keys.length - 1);
        const a = node[keys[i]];
        set(node, keys[i], node[keys[i + 1]]);
        set(node, keys[i + 1], a);
      }
      break;
    }
    case 6:   // an unknown or wrong kind
      if (isObject(node)) define(node, 'kind', rng.pick(KINDS));
      break;
    case 7:   // numbers: neighbours, out-of-range panes and sizes, sign changes
      if (slot) {
        set(slot.parent, slot.key,
          typeof value === 'number' && rng.chance(0.7) ? rng.pick(numberTweaks(value)) : rng.pick(NUMBERS));
      }
      break;
    case 8:   // colours and other strings
      if (slot) set(slot.parent, slot.key, rng.pick(rng.chance(0.5) ? COLORS : STRINGS));
      break;
    case 9:   // the same value as another type
      if (slot) set(slot.parent, slot.key, convert(rng, value));
      break;
    case 10:  // deep nesting
      if (slot) set(slot.parent, slot.key, nest(50, value));
      break;
    case 11:  // random JSON
      if (slot) set(slot.parent, slot.key, randomValue(rng, 3));
      break;
    case 12:  // an own "__proto__" key, as JSON.parse makes it
      if (isObject(node)) define(node, '__proto__', rng.chance(0.5) ? { polluted: 'yes' } : pollution());
      break;
    case 13:  // string edits: case, spaces, cuts
      if (slot) {
        set(slot.parent, slot.key, typeof value === 'string' ? rng.pick(stringTweaks(value)) : rng.pick(STRINGS));
      }
      break;
    case 14:  // a pane number out of range, wherever a pane is
      if (slot) set(slot.parent, slot.key, rng.pick([-2, -1, 0, 3, 15, 16, 255, 256, 1e6, 0.5, -0, '0', null]));
      break;
    default: { // a value at the limits of this field
      const fielded = boundaryOnly ? slots.filter(boundariesOf) : [];
      const at = fielded.length ? rng.pick(fielded) : slot;
      if (at) set(at.parent, at.key, clone(rng.pick(boundariesOf(at) ?? NUMBERS)));
    }
  }
  return root;
}

/** 1 to `max` mutations; a fifth of the documents get exactly one boundary value instead. */
function mutated(rng, doc, max = 4) {
  if (rng.chance(0.2)) return mutate(rng, doc, true);
  for (let n = 1 + rng.int(max); n > 0; n--) mutate(rng, doc);
  return doc;
}

// ---------------------------------------------------------------------------------------------
// Valid documents and realistic scope states (from tests/preset.test.js and tests/annotate.test.js)

const FP = 'a'.repeat(64);
// Pane 3's camera is framed (plot3d.js getState `framed`: an untouched view, framed again for the
// window it is opened in).
const CAMERA = { 0: { v: 1, target: [0, 0, 0], azimuth: 0.5, polar: 1, viewHeight: 2, projection: 'perspective',
  equalAspect: false, drawMode: 'line' }, 3: { v: 1, target: [0.1, 0, -0.2], azimuth: -0.785, polar: 0.955, viewHeight: 5.1,
  projection: 'orthographic', equalAspect: false, drawMode: 'points', framed: 'iso' } };
const paneAt = (x, y, pane = 0) => ({ space: 'pane', pane, x, y });
const dataAt = (t, v, trace = 'C1', pane = 0) => ({ space: 'data', pane, trace, t, v });
// Points not on a waveform in a time pane: a time and a height, in the timebase or a trace's own window.
const timeAt = (t, y, window = null, pane = 0) => ({ space: 'time', pane, window, t, y });
const TEXT_BOX = serializeBox(makeTextBox({ id: 'box', x: 0, y: 0, text: '전압 $v(t)$', fontSize: 28, border: null }));

function annotationItems() {
  return [
    { kind: 'arrow', from: paneAt(0.2, 0.3), to: dataAt(0, 0) },
    { id: 'line-1', kind: 'arrow', heads: 'none', from: paneAt(0.1, 0.5), to: dataAt(0.02, 3), color: '#CD521D',
      width: 3 },
    { kind: 'arrow', heads: 'both', from: dataAt(-0.02, 8), to: dataAt(0.017, -4) },
    { kind: 'rect', from: paneAt(0.1, 0.15), to: paneAt(0.4, 0.8), fill: '#33669980' },
    { id: 'annotation-1', kind: 'ellipse', from: paneAt(0, 0, 1), to: paneAt(1, 1, 1), fill: null,
      color: '#1D966B', width: 2 },
    { kind: 'text', at: dataAt(0.01, 2), box: clone(TEXT_BOX) },
    { kind: 'rect', from: timeAt(-0.0123, 0.1), to: timeAt(0.0049, 0.9, 'F1'), fill: null },
    { kind: 'arrow', heads: 'none', from: timeAt(-1e-9, 0, 'Zc1', 1), to: dataAt(0.002, -1) },
    { kind: 'text', at: timeAt(0.3, 1, '__proto__', 2), box: clone(TEXT_BOX) },
    { kind: 'ellipse', from: timeAt(0, 0.5), to: paneAt(0.4, 0.6), fill: '#1D966B1F' },
    { kind: 'divlabel', pane: 0, axis: 'x', trace: null, at: paneAt(0.05, 0.9), text: null },
    { kind: 'divlabel', pane: 1, axis: 'y', trace: 'C1', at: paneAt(0.05, 0.5, 1), text: ' 0.5 pu/div ',
      fontSize: 8, color: '#FF0000' },
    { id: 'scope-label-C1', kind: 'scopelabel', pane: 0, trace: 'C1', t: 0.01, text: 'Synthetic',
      at: paneAt(0.02, 0.04), color: '#00DBDB', stacked: true },
    { kind: 'scopelabel', pane: 0, trace: 'C2', t: null, text: '', at: paneAt(0.02, 0.1), hidden: true,
      boxed: true, fontSize: 72 },
  ];
}

const annotationDoc = (items = annotationItems()) => ({ schema: 'oahu.annotations/1', items });

const PRESET_DOCS = [
  () => ({ schema: 'oahu.preset/1', name: 'My lab default', language: 'en',
    traces: { C1: { color: '#00DBDB', lineWidth: 1.25 } }, defaultLayout: '4x1' }),
  () => ({ schema: 'oahu.preset/1', name: 'Bench 3', language: 'ko', defaultLayout: '2x2', legendFontSize: 18,
    paneFont: 'latex', gridDots: 35, decimationNote: false,
    traces: { C1: { color: '#00DBDB', lineWidth: 1 }, C2: { color: '#CCCC00', lineWidth: 2.5, mode: 'dots' },
      F1: { color: '#FF0080', lineWidth: 1 }, TP01: { color: '#336699', lineWidth: 16 } } }),
  () => ({ schema: ' oahu.preset/1 ', name: ' 실험실 기본 ', defaultLayout: ' 2×2 ', markers: { size: 3 }, traces: {
    C2: { color: 'cc0' }, C1: { color: '#00DBDB', lineWidth: 1.25, dash: 'dot' }, F9: { color: '#E080A0' },
    constructor: { color: '#123456' }, toString: { lineWidth: 3 }, 0: { lineWidth: 0.25 } } }),
  () => ({ schema: 'oahu.preset/1' }),
];

const SESSION_DOCS = [
  () => ({
    schema: 'oahu.session/1', createdWith: 'oahu 0.1.0',
    file: { name: 'run 12.lnb', size: 123456789, fingerprint: FP }, grid: { rows: 4, cols: 1 },
    paneOf: { C1: 0, C2: 1, F1: 3, TP01: 2 }, visible: { C1: true, C2: true, F1: false, TP01: true },
    colors: { C1: '#00DBDB', C2: '#CCCC00', F1: '#FF0080', TP01: '#336699' }, lineWidths: { C1: 2 },
    frames: { C1: { center: 0, perDiv: 0.5 }, C2: { center: -1.5, perDiv: 2 } }, view: { tStart: -5e-3, tEnd: 5e-3 },
    zeroLevels: [0, 2], legendCorners: { 0: 'tl', 2: 'br' }, legendFontSize: 15, annotations: annotationDoc(),
    paneFont: 'times', gridDots: 0, decimationNote: false,
    plot3d: clone(CAMERA), aliases: { C1: 'V_{in}' }, legendArrangements: { 0: '2xN', 3: '1xN' },
    lineModes: { C1: 'dots', F1: 'line' },
    panes: { 1: { kind: 'xy', x: 'C1', y: 'C2', mode: 'points' }, 3: { kind: 'xyz', x: 't', y: 'C1', z: 'F1', range: 'all' } },
    units: { C1: 'S', C2: 's', F1: 'Hz', TP01: ' s ' },
    // What a smaller layout hid: the pane each trace goes back to, the kinds of the panes beyond.
    chosenPanes: { C2: 5, TP01: -1, F1: 3, Zc1: 2 },
    panesAside: { 5: { kind: 'xy', x: 'C2', y: 'F1' }, 7: { kind: 'xyz', x: 'Zc1', y: 't', z: 'C1' }, 2: { kind: 'xy', x: 'C1', y: null } },
  }),
  // R15: own windows, zoom traces and aliases (some entries bad, one from a newer version, one that
  // follows the global view).
  () => ({
    schema: 'oahu.session/1', createdWith: 'oahu 0.2.0', grid: { rows: 2, cols: 2 },
    paneOf: { C1: 0, C2: 1, F1: 2, zc2: 3 }, visible: { C1: true, C2: false, F1: true },
    colors: { C1: '#00DBDB', F1: '#FF0080' }, frames: { C1: { center: 0, perDiv: 1 } }, view: { tStart: -1e-3, tEnd: 1e-3 },
    windows: { F1: { tStart: 0, tEnd: 1e-4 }, C2: { tStart: 0, tEnd: 1 }, zc2: { tStart: -1, tEnd: 1, unit: 's' },
      Zc1: { tStart: 0, tEnd: 2 }, TP01: { tStart: 1000.0000000000001, tEnd: 51000 } },
    units: { C1: 's', TP01: 'Hz', zc2: 'S', Zc1: 'Hz', C2: '', F9: 'Hz' },
    aliases: { C1: 'V_{in}', C2: '', F1: '$\\alpha$', zc2: 'x'.repeat(MAX_ALIAS_LENGTH), Zc1: 'not here' },
    zooms: [
      { name: 'Zc1', source: 'C1', window: { tStart: 0, tEnd: 1e-6 }, home: { tStart: -1e-6, tEnd: 1e-6 }, visible: true,
        frame: { center: 0.5, perDiv: 0.25 }, pane: 1, color: '#FF9122', alias: 'Vin zoom' },
      { name: 'Zc2', source: 'F1', window: { tStart: -1e-4, tEnd: 0 }, visible: false, pane: 7 },
      { name: 'Zc7', source: 'C2', window: { tStart: 1, tEnd: 2, unit: 's' }, pane: -1, note: 'from a newer version',
        frame: { center: 0, perDiv: 2, name: 'C2' } },
      { name: 'Zc4', source: 'zc2', window: { tStart: 0, tEnd: 1 }, alias: '' },
      { name: 'Zc3', source: 'Zc1', window: { tStart: 0, tEnd: 1 } },
      { name: 'Zc5', source: 'F1', window: { tStart: -1e-3, tEnd: 1e-3 }, follow: true, pane: 3, chosen: 6 },
    ],
    chosenPanes: {},
    legendArrangements: { 0: 'Nx1', 1: '2xN', 255: '1xN' },
    panes: { 0: { kind: 'xy', x: 'Zc1', y: 'C1' }, 2: { kind: 'xyz', x: 'Zc3', y: 'zc2', z: 't' } },
  }),
  () => ({ schema: 'oahu.session/1', grid: { rows: 2, cols: 2, kinds: ['yt', 'xyz'] }, cursors: [1, 2],
    file: { name: 'a.lnb', size: 10, fingerprint: FP, mtime: 5 }, view: { tStart: 0, tEnd: 1e-6, unit: 's' } }),
  () => ({
    schema: 'oahu.session/1', file: { name: 'x.lnb', size: 1.5, fingerprint: 'ABCDEF'.padEnd(64, '0') },
    grid: { rows: 0, cols: 1 }, paneOf: { C1: 2, C2: -1, C3: 'a', C4: 1.5 }, visible: { C1: 1, C2: false },
    colors: { C1: '#ABC', C2: 'blue' }, frames: { C1: { center: 0, perDiv: 0 }, C2: { center: 1, perDiv: 0.2 } },
    view: { tStart: 1, tEnd: 1 },
  }),
  () => ({ schema: 'oahu.session/1' }),
  () => ({
    schema: 'oahu.session/1', grid: { rows: 16, cols: 16 },
    paneOf: { constructor: 255, toString: 17, 0: -1, 'TP 01': 2, '전압': 3, C1: 1 },
    visible: { constructor: true, toString: false, 0: true, 'TP 01': true, '전압': true, C1: false },
    colors: { constructor: '#abc', toString: ' #1d966b ', 0: 'FF9122', '전압': '#5C5BFF' },
    lineWidths: { constructor: 0.25, toString: 16, 'TP 01': 1.5 },
    frames: { toString: { center: 1e300, perDiv: 1e-300 }, 0: { center: -0, perDiv: 5e-324 } },
    view: { tStart: -1e308, tEnd: 1e307 }, zeroLevels: [255, 0, 0, 17], legendCorners: { 255: 'bl', '007': 'tr' },
    legendFontSize: 24, annotations: annotationDoc([]), windows: {}, zooms: [], aliases: {},
  }),
];

// Scope view state as js/scope.js keeps it (colours from <input type="color"> are lower case).
function scopeState() {
  return {
    grid: { rows: 4, cols: 1 }, paneOf: { C1: 0, C2: 1, F1: 3, TP01: 2 },
    visible: { C1: true, C2: true, F1: false, TP01: true }, labels: {},
    color: { C1: '#00dbdb', C2: '#CCCC00', F1: '#FF0080', TP01: '#336699' },
    frame: { C1: { center: 0, perDiv: 0.5 }, C2: { center: -1.5, perDiv: 2 } }, data: {}, progress: {},
    view: { tStart: -5e-3, tEnd: 5e-3 }, homeView: null, selected: null,
  };
}

// Every field scope.js creates, after the user changed some of them.
function fullState() {
  return {
    grid: { rows: 2, cols: 2 }, paneOf: { C1: 0, C2: 1, C3: 2, C4: 3, F1: -1 },
    visible: { C1: true, C2: true, C3: false, C4: true, F1: false }, labels: {},
    color: { C1: '#ff9122', C2: '#5c5bff', C3: '#1d966b', C4: '#cd521d', F1: '#008080' }, lineWidth: { C1: 2 },
    frame: { C1: { center: 0, perDiv: 1 } }, data: {}, progress: {}, view: null, homeView: null, selected: null,
    alias: { C1: 'V_{in}', C2: '', C3: '', C4: '', F1: '' }, dropTarget: -1, zeroLevels: [1],
    legendCorners: { 3: 'bl' }, legendArrangements: { 0: '1xN' }, legendFontSize: 12, window: {}, homeWindow: {},
    decimationNote: true,
  };
}

// R15: own windows, two zoom traces (keys of state.zoom) and a real trace "zc2" whose name a zoom
// trace "Zc2" must not take (names compare case-insensitively).
function zoomState() {
  const w = (tStart, tEnd) => ({ tStart, tEnd });
  return {
    grid: { rows: 2, cols: 2 }, paneOf: { C1: 0, C2: 1, F1: 2, zc2: 3, Zc1: 1, Zc4: -1 },
    visible: { C1: true, C2: false, F1: true, zc2: true, Zc1: true, Zc4: false }, labels: {},
    color: { C1: '#00dbdb', C2: '#cccc00', F1: '#ff0080', zc2: '#336699', Zc1: '#ff9122', Zc4: '#5c5bff' },
    lineWidth: { C1: 2, Zc1: 3 }, lineMode: { C1: 'dots', Zc1: 'dots' },
    frame: { C1: { center: 0, perDiv: 1 }, Zc1: { center: 0.25, perDiv: 0.1 } },
    data: {}, progress: {}, view: w(-1e-3, 1e-3), homeView: null,
    window: { F1: w(0, 1e-4), Zc1: w(1e-4, 2e-4), Zc4: w(-2e-4, 0) }, homeWindow: { F1: w(0, 1e-4), Zc1: w(0, 3e-4) },
    zoom: { Zc1: { source: 'C1' }, Zc4: { source: 'F1' } }, selected: null,
    alias: { C1: 'Vin', C2: '', F1: '$\\alpha$', zc2: '', Zc1: 'Vin zoom', Zc4: '' }, dropTarget: -1,
    zeroLevels: [0], legendCorners: { 1: 'bl' }, legendArrangements: { 0: '2xN' }, legendFontSize: 12,
    paneKind: { 3: { kind: 'xy', x: 'C1', y: 'Zc1' } }, decimationNote: false,
  };
}

// Valid but unusual trace names (from .trc file names) and the largest grid.
function oddState() {
  return {
    grid: { rows: 16, cols: 16 }, paneOf: { constructor: 255, toString: 0, 0: 17, 'TP 01': -1, '전압': 3 },
    visible: { constructor: true, toString: true, 0: false, 'TP 01': true, '전압': true }, labels: {},
    color: { constructor: '#000000', toString: '#ffffff', 0: '#123abc', 'TP 01': '#336699', '전압': '#ABCDEF' },
    lineWidth: { toString: 16 }, frame: { '전압': { center: 3, perDiv: 0.25 } }, data: {}, progress: {},
    view: { tStart: 0, tEnd: 1e-9 }, homeView: null, selected: null, zeroLevels: [0, 255],
    legendCorners: { 255: 'br' }, legendFontSize: 24,
  };
}

// One trace on a single pane.
function singleState() {
  return {
    grid: { rows: 1, cols: 1 }, paneOf: { C1: 0 }, visible: { C1: true }, labels: {}, color: { C1: '#00dbdb' },
    frame: {}, data: {}, progress: {}, view: { tStart: -1, tEnd: 1 }, homeView: null, selected: null,
  };
}

const STATES = [scopeState, fullState, oddState, singleState, zoomState];

// ---------------------------------------------------------------------------------------------
// Input generators (exported through fuzzInput so a failing iteration can be rebuilt)

function documentInput(rng, docs, schemas) {
  const r = rng.next();
  if (r < 0.08) return randomValue(rng, 4);                                         // anything at all
  if (r < 0.16) return define(randomObject(rng, 3), 'schema', rng.pick(schemas));   // right kind, random fields
  const doc = rng.pick(docs)();
  if (rng.chance(0.1)) define(doc, 'schema', rng.pick(rng.chance(0.5) ? schemas : OTHER_SCHEMAS));
  return mutated(rng, doc);
}

function sessionInput(rng) {
  const doc = documentInput(rng, SESSION_DOCS, SESSION_SCHEMAS);
  if (!isObject(doc) || !rng.chance(0.4)) return doc;
  const slots = Array.from({ length: rng.int(12) }, () => {
    const slot = rng.pick(['P1', 'P2', 'P3', 'P10', 'P64', 'P65', 'p1', null]);
    const source = rng.pick(BOUNDARIES.source);
    return rng.pick([
      { slot, empty: true }, { slot, param: 'mean', source, segment: rng.pick([0, 2, 'all', -1, 1.5, null]) },
      { slot, param: 'area', range: { mode: 'fixed', tStart: rng.pick(NUMBERS), tEnd: 1, unit: rng.pick(BOUNDARIES.units) } },
      { slot, param: 'thd', source, range: { mode: 'record' }, thd: { frequency: rng.pick([50, 60, 0, '1k']), window: rng.pick(['hann', 'rectangular', 'bad']) } },
      { slot, param: null, engine: 'Skew', sources: [source, 'C2'], gate: [rng.pick(NUMBERS), null] },
      randomValue(rng, 2),
    ]);
  });
  return define(doc, 'measure', { version: rng.pick([1, 1, 2]), show: rng.pick([true, false, 'yes']),
    stats: rng.pick([true, false, null]), slots: rng.pick([slots, slots, 'bad']) });
}

function annotationsInput(rng) {
  const r = rng.next();
  if (r < 0.08) return randomValue(rng, 4);
  // A subset of the valid items in their order, sometimes all of them.
  const all = annotationItems();
  const items = rng.chance(0.3) ? all : all.filter(() => rng.chance(0.5));
  // A quarter stays valid apart from harmless edits, so the round trip is exercised often.
  if (rng.chance(0.25)) {
    for (const item of items) {
      if (rng.chance(0.2)) item.color = rng.pick(COLORS.filter((c) => c.trim()));
      if (rng.chance(0.2)) delete item.id;
      if (rng.chance(0.1) && item.kind === 'arrow') item.heads = rng.pick(ARROW_HEADS);
    }
    return annotationDoc(items);
  }
  const doc = annotationDoc(items);
  if (rng.chance(0.05)) doc.schema = rng.pick(STRINGS);
  return mutated(rng, doc);
}

const GENERATORS = {
  preset: (rng) => documentInput(rng, PRESET_DOCS, PRESET_SCHEMAS),
  session: sessionInput,
  annotations: annotationsInput,
};

/** Rebuild the generated input of `iteration` (as printed by a failure). */
export function fuzzInput(target, iteration, seed = SEEDS[target]) {
  return GENERATORS[target](rngFor(seed, iteration));
}

const many = (f) => Array.from({ length: 10000 }, (_, i) => f(i));

/** Very long arrays and maps, once per target. */
export const LONG_INPUTS = {
  preset: () => [
    { schema: 'oahu.preset/1', name: Array(10000).fill('x'),
      traces: Object.fromEntries(many((i) => [`T${i}`, { color: '#00ff00', lineWidth: 1 + (i % 15) }])) },
    { schema: 'oahu.preset/1', traces: many((i) => ({ color: `#${i}` })) },
  ],
  session: () => [
    { schema: 'oahu.session/1', zeroLevels: many((i) => i % 256),
      paneOf: Object.fromEntries(many((i) => [i % 2 ? `T${i}` : `C${i % 5}`, i % 300])),
      legendCorners: Object.fromEntries(many((i) => [String(i), LEGEND_CORNERS[i % 4]])),
      annotations: annotationDoc(many((i) => ({ kind: 'arrow', from: paneAt(0, i / 9999), to: paneAt(1, 0) }))) },
    { schema: 'oahu.session/1', zeroLevels: many((i) => i % 300), colors: many(() => '#000000'),
      cursors: many((i) => i) },
    // R15: more zoom traces than a session may hold, and 10 000 windows and aliases.
    { schema: 'oahu.session/1',
      zooms: many((i) => ({ name: `Zc${i + 1}`, source: ['C1', 'F1', 'zc2'][i % 3], window: { tStart: i, tEnd: i + 1 },
        pane: i % 300 })),
      windows: Object.fromEntries(many((i) => [`F${i}`, { tStart: -i, tEnd: i + 1 }])),
      aliases: Object.fromEntries(many((i) => [i % 2 ? `T${i}` : `C${i % 5}`, i % 7 ? `a${i}` : i])),
      legendArrangements: Object.fromEntries(many((i) => [String(i), LEGEND_ARRANGEMENTS[i % 3]])) },
  ],
  annotations: () => {
    const arrows = many((i) => ({ kind: 'arrow', from: paneAt(0, i / 9999, i % 4), to: dataAt(i, -i) }));
    const tail = (item) => annotationDoc([...clone(arrows), item]);
    return [annotationDoc(arrows), tail({ kind: 'arrow', from: paneAt(0, 2), to: paneAt(1, 1) }),
      tail({ ...clone(arrows[0]), id: 'annotation-1' }), annotationDoc(Array(10000))];
  },
};

// ---------------------------------------------------------------------------------------------
// Properties of the validators' results

const HEX = /^#[0-9a-f]{6}$/i;
const HEX_UPPER = /^#[0-9A-F]{6}$/;
const isLineWidth = (v) => typeof v === 'number' && v >= LINE_WIDTH_RANGE.min && v <= LINE_WIDTH_RANGE.max;
const isFontSize = (v) => Number.isInteger(v) && v >= LEGEND_FONT_RANGE.min && v <= LEGEND_FONT_RANGE.max;
const isGridSize = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_GRID;
const isTraceName = (n) => typeof n === 'string' && n.length >= 1 && n.length <= 255 && !/[\x00-\x1f\x7f]/.test(n) &&
  n !== '__proto__';
const plainObject = (v) => isObject(v) && Object.getPrototypeOf(v) === Object.prototype &&
  !Object.hasOwn(v, '__proto__');
const FATAL_CODES = ['not-object', 'no-schema', 'wrong-kind', 'newer-version', 'unknown-schema'];

/** Property 1: {ok, errors, warnings, value} as documented, issues with a message. */
function checkResult(r, kind) {
  const code = `${kind}.result-shape`;
  expect(isObject(r) && sameKeys(r, ['ok', 'errors', 'warnings', 'value']), code, () => `keys of ${brief(r)}`);
  expect(typeof r.ok === 'boolean' && Array.isArray(r.errors) && Array.isArray(r.warnings), code, () => brief(r));
  for (const i of [...r.errors, ...r.warnings]) {
    // Paths are shortened like values (a bad key can be 100 000 characters long), but never a
    // valid one: the longest is "traces.<64-character name>.lineWidth".
    const shaped = isObject(i) && typeof i.code === 'string' && typeof i.path === 'string' && i.path.length <= 100 &&
      typeof i.value === 'string' && i.value.length <= 60 &&
      (i.expected === undefined || typeof i.expected === 'string');
    expect(shaped, `${kind}.issue-shape`, () => brief(i));
    expect(typeof I18N.en[`preset.issue.${i.code}`] === 'string', `${kind}.issue-code`, i.code);
    const text = call(`${kind}.issue-message-throws`, () => issueMessage(i));
    expect(typeof text === 'string' && text.length > 0, `${kind}.issue-message`, () => brief(i));
  }
  if (r.ok) {
    expect(r.errors.length === 0 && plainObject(r.value), code, () => `ok with errors or no value: ${brief(r)}`);
    expect(r.warnings.every((w) => w.code === 'invalid-value'), code, () => `warning codes ${brief(r.warnings)}`);
  } else {
    expect(r.value === null && r.errors.length === 1 && r.warnings.length === 0 &&
      FATAL_CODES.includes(r.errors[0].code), code, () => `refusal ${brief(r)}`);
  }
}

function checkTraceMap(map, code, field, ok) {
  expect(plainObject(map), code, `${field} is not a plain object`);
  for (const [n, v] of Object.entries(map)) {
    expect(isTraceName(n), code, () => `${field}: trace name ${brief(n)}`);
    expect(ok(v), code, () => `${field}.${n} = ${brief(v)}`);
  }
}

const isLayout = (s) => {
  const m = typeof s === 'string' && /^(\d+)x(\d+)$/.exec(s);
  return !!m && [m[1], m[2]].every((d) => isGridSize(Number(d)) && String(Number(d)) === d);
};

function checkPresetValue(v) {
  const code = 'preset.value-shape';
  expect(plainObject(v) && v.schema === PRESET_SCHEMA, code, 'schema or prototype');
  // At most 200 code points, cut without splitting a surrogate pair.
  expect(typeof v.name === 'string' && Array.from(v.name).length <= 200, code, () => `name ${brief(v.name)}`);
  // The validator trims names, so a valid name has no spaces around it (and loads unchanged).
  expect(v.name === v.name.trim(), 'preset.value-name-untrimmed',
    () => `name of ${v.name.length} characters ends in ${json(v.name.slice(-3))}`);
  expect(v.language === null || LANGUAGES.includes(v.language), code, () => `language ${brief(v.language)}`);
  checkTraceMap(v.traces, code, 'traces', (e) => plainObject(e) &&
    (e.color === undefined || HEX_UPPER.test(e.color)) && (e.lineWidth === undefined || isLineWidth(e.lineWidth)) &&
    (!LINE_MODES || e.mode === undefined || LINE_MODES.includes(e.mode)));
  expect(v.defaultLayout === null || isLayout(v.defaultLayout), code, () => `defaultLayout ${brief(v.defaultLayout)}`);
  expect(!Object.hasOwn(v, 'legendFontSize') || isFontSize(v.legendFontSize), code,
    () => `legendFontSize ${brief(v.legendFontSize)}`);
  if (DISPLAY) {
    expect(!Object.hasOwn(v, 'paneFont') || DISPLAY.fonts.includes(v.paneFont), code, () => `paneFont ${brief(v.paneFont)}`);
    expect(!Object.hasOwn(v, 'gridDots') || DISPLAY.isDots(v.gridDots), code, () => `gridDots ${brief(v.gridDots)}`);
  }
  if (DECIMATION) {
    expect(!Object.hasOwn(v, 'decimationNote') || typeof v.decimationNote === 'boolean', code,
      () => `decimationNote ${brief(v.decimationNote)}`);
  }
}

const isPaneList = (v, count) => Array.isArray(v) &&
  v.every((p, i) => Number.isInteger(p) && p >= 0 && p < count && (i === 0 || p > v[i - 1]));

function checkCorners(v, count, code, field = 'legendCorners', allowed = LEGEND_CORNERS) {
  expect(plainObject(v), code, () => `${field} ${brief(v)}`);
  for (const [k, value] of Object.entries(v)) {
    expect(/^\d+$/.test(k) && Number(k) < count && allowed.includes(value), code,
      () => `${field}.${k} = ${brief(value)}`);
  }
}

/** A time window the app can show: finite ends, tEnd > tStart, and a finite span. */
const isWindow = (w) => plainObject(w) && Number.isFinite(w.tStart) && Number.isFinite(w.tEnd) && w.tEnd > w.tStart;
const finiteSpan = (w) => Number.isFinite(w.tEnd - w.tStart);
const isFrame = (fr) => plainObject(fr) && Number.isFinite(fr.center) && Number.isFinite(fr.perDiv) && fr.perDiv > 0;
const isAlias = (a) => typeof a === 'string' && a.length <= MAX_ALIAS_LENGTH;
const isPane = (p, count) => Number.isInteger(p) && p >= -1 && p < count;
const ZOOM_FIELDS = ['name', 'source', 'window', 'home', 'visible', 'frame', 'pane', 'chosen', 'color', 'alias',
  'follow'];

/** A horizontal unit of the session field units: not blank, no control characters, not too long. */
const isUnit = (u) => typeof u === 'string' && u.trim() !== '' && u.length <= MAX_UNIT_LENGTH && !/[\x00-\x1f\x7f]/.test(u);

/** Property 1 for windows and zooms of a session value (R15). */
function checkR15Value(v, code) {
  const panes = MAX_GRID * MAX_GRID;
  // Only when the file had them (sessions saved before, or before any unit was known, have none).
  // null: an entry that was not a unit (warned; its windows are judged by the trace's own unit).
  if (Object.hasOwn(v, 'units')) checkTraceMap(v.units, code, 'units', (u) => u === null || isUnit(u));
  if (v.windows !== null) {
    checkTraceMap(v.windows, code, 'windows', isWindow);
    for (const [n, w] of Object.entries(v.windows)) {
      expect(finiteSpan(w), 'session.value-view-span', () => `windows.${n} = ${brief(w)}`);
    }
  }
  if (v.aliases !== null) checkTraceMap(v.aliases, code, 'aliases', isAlias);
  if (LINE_MODES && v.lineModes != null) checkTraceMap(v.lineModes, code, 'lineModes', (m) => LINE_MODES.includes(m));
  if (v.zooms === null) return;
  expect(Array.isArray(v.zooms) && v.zooms.length <= MAX_SESSION_ZOOMS, code, () => `zooms ${brief(v.zooms)}`);
  const names = new Set();
  for (const z of v.zooms) {
    // The source may be named like a zoom trace: a notebook can have a trace "Zc1" (applySession
    // keeps only zooms whose source is a trace of the file).
    const ok = plainObject(z) && isZoomName(z.name) && !names.has(z.name) && isTraceName(z.source) &&
      isWindow(z.window) && isWindow(z.home) && typeof z.visible === 'boolean' &&
      (!Object.hasOwn(z, 'frame') || isFrame(z.frame)) && (!Object.hasOwn(z, 'pane') || isPane(z.pane, panes)) &&
      (!Object.hasOwn(z, 'chosen') || isPane(z.chosen, panes)) && (!Object.hasOwn(z, 'color') || HEX_UPPER.test(z.color)) && (!Object.hasOwn(z, 'alias') || isAlias(z.alias)) &&
      (!FOLLOW || !Object.hasOwn(z, 'follow') || z.follow === true);
    expect(ok, code, () => `zoom ${brief(z)}`);
    expect(finiteSpan(z.window) && finiteSpan(z.home), 'session.value-view-span', () => `zoom ${brief(z)}`);
    names.add(z.name);
  }
}

function checkSessionValue(v) {
  const code = 'session.value-shape';
  const panes = MAX_GRID * MAX_GRID;
  expect(plainObject(v) && v.schema === SESSION_SCHEMA, code, 'schema or prototype');
  expect(v.createdWith === null || (typeof v.createdWith === 'string' && v.createdWith.length <= 200), code,
    'createdWith');
  const f = v.file;
  expect(f === null || (plainObject(f) && (f.name === null || typeof f.name === 'string') &&
    (f.size === null || (Number.isSafeInteger(f.size) && f.size >= 0)) &&
    (f.fingerprint === null || /^[0-9a-f]{64}$/.test(f.fingerprint))), code, () => `file ${brief(f)}`);
  expect(v.grid === null || (plainObject(v.grid) && isGridSize(v.grid.rows) && isGridSize(v.grid.cols)), code,
    () => `grid ${brief(v.grid)}`);
  checkTraceMap(v.paneOf, code, 'paneOf', (p) => Number.isInteger(p) && p >= -1 && p < panes);
  checkTraceMap(v.visible, code, 'visible', (b) => typeof b === 'boolean');
  checkTraceMap(v.colors, code, 'colors', (c) => typeof c === 'string' && HEX_UPPER.test(c));
  checkTraceMap(v.lineWidths, code, 'lineWidths', isLineWidth);
  checkTraceMap(v.frames, code, 'frames', (fr) => plainObject(fr) && Number.isFinite(fr.center) &&
    Number.isFinite(fr.perDiv) && fr.perDiv > 0);
  expect(v.view === null || (plainObject(v.view) && Number.isFinite(v.view.tStart) && Number.isFinite(v.view.tEnd) &&
    v.view.tEnd > v.view.tStart), code, () => `view ${brief(v.view)}`);
  // The app needs a finite time span (layout.js horizontalDelay, view.js formatPerDiv, zoom, pan).
  expect(v.view === null || Number.isFinite(v.view.tEnd - v.view.tStart), 'session.value-view-span',
    () => `view ${brief(v.view)} spans ${v.view.tEnd - v.view.tStart} s`);
  expect(v.zeroLevels === null || isPaneList(v.zeroLevels, panes), code, () => `zeroLevels ${brief(v.zeroLevels)}`);
  if (v.legendCorners !== null) checkCorners(v.legendCorners, panes, code);
  expect(v.legendFontSize === null || isFontSize(v.legendFontSize), code,
    () => `legendFontSize ${brief(v.legendFontSize)}`);
  if (DISPLAY) {
    expect(v.paneFont === null || DISPLAY.fonts.includes(v.paneFont), code, () => `paneFont ${brief(v.paneFont)}`);
    expect(v.gridDots === null || DISPLAY.isDots(v.gridDots), code, () => `gridDots ${brief(v.gridDots)}`);
  }
  if (DECIMATION) {
    expect(v.decimationNote === null || typeof v.decimationNote === 'boolean', code,
      () => `decimationNote ${brief(v.decimationNote)}`);
  }
  expect(v.annotations !== undefined && v.plot3d !== undefined, code, 'annotations or plot3d undefined');
  if (v.legendArrangements !== null) checkCorners(v.legendArrangements, panes, code, 'legendArrangements', LEGEND_ARRANGEMENTS);
  expect(v.panes === null || paneKindsOk(v.panes, panes, isTraceName), code, () => `panes ${brief(v.panes)}`);
  // Only when the file had them (sessions saved before them have neither); panesAside never empty.
  if (Object.hasOwn(v, 'chosenPanes')) checkTraceMap(v.chosenPanes, code, 'chosenPanes', (p) => isPane(p, panes));
  expect(!Object.hasOwn(v, 'panesAside') || (paneKindsOk(v.panesAside, panes, isTraceName) &&
    Object.keys(v.panesAside).length > 0), code, () => `panesAside ${brief(v.panesAside)}`);
  checkR15Value(v, code);
}

/**
 * Pane kinds as panes.js paneKindsOf keeps them: {pane: {kind: 'xy'|'xyz', x, y[, z]...}} for
 * panes below `count`, each axis null, a name `isName` accepts, or (3D only, once) time; an XY
 * pane's mode 'line' or 'points', a 3D pane's range 'view' or 'all'; no "__proto__" anywhere.
 */
function paneKindsOk(map, count, isName) {
  if (!plainObject(map)) return false;
  return Object.entries(map).every(([k, e]) => {
    if (!/^\d+$/.test(k) || String(Number(k)) !== k || !(Number(k) < count)) return false;
    if (!plainObject(e) || !['xy', 'xyz'].includes(e.kind)) return false;
    let time = 0;
    for (const a of e.kind === 'xy' ? ['x', 'y'] : ['x', 'y', 'z']) {
      if (e[a] === 't' && e.kind === 'xyz') time++;
      else if (e[a] !== null && !isName(e[a])) return false;
    }
    return time <= 1 && (e.kind === 'xyz' || !Object.hasOwn(e, 'z')) &&
      (!Object.hasOwn(e, 'mode') || (e.kind === 'xy' && ['line', 'points'].includes(e.mode))) &&
      (!Object.hasOwn(e, 'range') || (e.kind === 'xyz' && ['view', 'all'].includes(e.range)));
  });
}

// ---------------------------------------------------------------------------------------------
// Properties of applyPreset / applySession patches (property 2) and of the round trip (property 3)

// lineMode: line modes (lines track); paneKind: the session's pane kinds (panes track); paneFont
// and gridDots: the Display options; decimationNote: the XY legends' decimation note.
const PRESET_PATCH_KEYS = ['color', 'lineWidth', 'lineMode', 'legendFontSize', 'grid', 'paneOf', 'paneFont', 'gridDots',
  'paneTextbox', 'decimationNote'];
const SESSION_PATCH_KEYS = ['paneOf', 'visible', 'color', 'lineWidth', 'lineMode', 'frame', 'grid', 'view',
  'zeroLevels', 'legendCorners', 'legendArrangements', 'legendFontSize', 'alias', 'window', 'zooms', 'paneKind',
  'chosenPane', 'paneKindsAside', 'paneFont', 'gridDots', 'paneTextbox', 'units', 'decimationNote'];

/**
 * The Display options and the decimation note of a patch: always there, the file's (validated) or
 * the defaults (a file saved before they existed).
 */
function checkDisplayPatch(patch, file, code) {
  if (DECIMATION) {
    expect(patch.decimationNote === (file.decimationNote ?? DECIMATION.note) && typeof patch.decimationNote === 'boolean',
      code, () => `decimationNote ${brief(patch.decimationNote)} for ${brief(file.decimationNote)}`);
  }
  if (!DISPLAY) return;
  expect(patch.paneFont === (file.paneFont ?? DISPLAY.font) && DISPLAY.fonts.includes(patch.paneFont), code,
    () => `paneFont ${brief(patch.paneFont)} for ${brief(file.paneFont)}`);
  expect(patch.gridDots === (file.gridDots ?? DISPLAY.dots) && DISPLAY.isDots(patch.gridDots), code,
    () => `gridDots ${brief(patch.gridDots)} for ${brief(file.gridDots)}`);
}

const isZoomOf = (state) => (n) => Object.hasOwn(state.zoom ?? {}, n);
/** The file's own traces: keys of state.color that are not zoom traces. */
const realNames = (state) => Object.keys(state.color).filter((n) => !isZoomOf(state)(n));

/** Only known state keys in a patch, each map a plain object. */
function checkPatchKeys(patch, keys, code) {
  expect(plainObject(patch) && Object.keys(patch).every((k) => keys.includes(k)), code,
    () => `keys ${brief(Object.keys(patch))}`);
}

/** Every trace in a patch map is in the open file or was already in the state's map. */
function checkPatchMap(map, state, field, code, ok) {
  expect(plainObject(map), code, `${field} is not a plain object`);
  for (const [n, v] of Object.entries(map)) {
    expect(Object.hasOwn(state.color, n) || Object.hasOwn(state[field] ?? {}, n), `${code}-foreign-trace`,
      () => `${field}.${n}`);
    expect(ok(v, n), code, () => `${field}.${n} = ${brief(v)}`);
  }
}

function checkGridPatch(grid, wanted, code) {
  expect(plainObject(grid) && sameKeys(grid, ['rows', 'cols']) && isGridSize(grid.rows) && isGridSize(grid.cols) &&
    grid.rows === wanted.rows && grid.cols === wanted.cols, code, () => `grid ${brief(grid)} for ${brief(wanted)}`);
}

function checkPresetPatch(patch, preset, state) {
  const code = 'preset.patch';
  checkPatchKeys(patch, PRESET_PATCH_KEYS, code);
  // A zoom trace made in O‘ahu (a key of state.zoom) is no trace a preset knows: it keeps its own
  // colour and width, whatever the state holds.
  const zoom = (n) => Object.hasOwn(state.zoom ?? {}, n);
  checkPatchMap(patch.color, state, 'color', code, (c, n) => (zoom(n) ? c === state.color[n]
    : HEX.test(c) && c === (preset.traces[n]?.color ?? state.color[n])));
  expect(sameKeys(patch.color, Object.keys(state.color)), code, 'color: traces added or lost');
  checkPatchMap(patch.lineWidth, state, 'lineWidth', code, (w, n) => (zoom(n) ? w === state.lineWidth?.[n]
    : isLineWidth(w) && w === (Object.hasOwn(state.color, n) && preset.traces[n]?.lineWidth || state.lineWidth?.[n])));
  if (Object.hasOwn(patch, 'lineMode')) {
    checkPatchMap(patch.lineMode, state, 'lineMode', code, (m, n) => (zoom(n) ? m === state.lineMode?.[n]
      : LINE_MODES?.includes(m) && m === (Object.hasOwn(state.color, n) && preset.traces[n]?.mode || state.lineMode?.[n])));
  }
  const font = Object.hasOwn(patch, 'legendFontSize');
  expect(font === Object.hasOwn(preset, 'legendFontSize') && (!font || patch.legendFontSize === preset.legendFontSize),
    code, 'legendFontSize');
  checkDisplayPatch(patch, preset, code);
  const layout = !!preset.defaultLayout;
  expect(Object.hasOwn(patch, 'grid') === layout && Object.hasOwn(patch, 'paneOf') === layout, code, 'layout');
  if (patch.grid) {
    const [rows, cols] = preset.defaultLayout.split('x').map(Number);
    checkGridPatch(patch.grid, { rows, cols }, code);
    const count = rows * cols;
    checkPatchMap(patch.paneOf, state, 'paneOf', `${code}-pane`, (p) => Number.isInteger(p) && p >= -1 && p < count);
    expect(sameKeys(patch.paneOf, Object.keys(state.paneOf)), code, 'paneOf: traces added or lost');
  }
}

function checkSessionPatch(patch, session, state) {
  const code = 'session.patch';
  checkPatchKeys(patch, SESSION_PATCH_KEYS, code);
  const grid = patch.grid ?? state.grid;
  const count = grid.rows * grid.cols;
  expect(Object.hasOwn(patch, 'grid') === !!session.grid, code, 'grid without session grid or the other way round');
  if (patch.grid) checkGridPatch(patch.grid, session.grid, code);
  checkPatchMap(patch.paneOf, state, 'paneOf', `${code}-pane`, (p) => Number.isInteger(p) && p >= -1 && p < count);
  checkPatchMap(patch.visible, state, 'visible', code, (b) => typeof b === 'boolean');
  checkPatchMap(patch.color, state, 'color', code, (c) => typeof c === 'string' && HEX.test(c));
  checkPatchMap(patch.lineWidth, state, 'lineWidth', code, isLineWidth);
  if (Object.hasOwn(patch, 'lineMode')) checkPatchMap(patch.lineMode, state, 'lineMode', code, (m) => LINE_MODES?.includes(m));
  expect(Object.hasOwn(patch, 'paneKind') === !!session.panes, code, 'paneKind without session panes or the other way');
  if (patch.paneKind) {
    // Panes of the grid; axes: the file's traces or the zoom traces there will be (else null).
    const zoomNames = session.zooms ? (patch.zooms ?? []).map((z) => z.name) : Object.keys(state.zoom ?? {});
    const known = new Set([...realNames(state), ...zoomNames]);
    expect(paneKindsOk(patch.paneKind, Math.min(count, 256), (n) => known.has(n)), code,
      () => `paneKind ${brief(patch.paneKind)} for ${count} panes`);
  }
  // Kinds set aside: with panes only, of panes beyond the grid, axes as for paneKind; never empty.
  expect(!Object.hasOwn(patch, 'paneKindsAside') || !!patch.paneKind, code, 'paneKindsAside without paneKind');
  if (patch.paneKindsAside) {
    const zoomNames = session.zooms ? (patch.zooms ?? []).map((z) => z.name) : Object.keys(state.zoom ?? {});
    const known = new Set([...realNames(state), ...zoomNames]);
    const aside = patch.paneKindsAside;
    expect(paneKindsOk(aside, 256, (n) => known.has(n)) && Object.keys(aside).length > 0 &&
      Object.keys(aside).every((p) => Number(p) >= count), code, () => `paneKindsAside ${brief(aside)} for ${count} panes`);
  }
  // Chosen panes: with the session's chosenPanes only, every one of the file's traces it places.
  expect(Object.hasOwn(patch, 'chosenPane') === !!session.chosenPanes, code, 'chosenPane without chosenPanes or the other way');
  if (patch.chosenPane) {
    const real = new Set(realNames(state));
    expect(plainObject(patch.chosenPane), code, 'chosenPane');
    for (const [n, p] of Object.entries(patch.chosenPane)) {
      expect(real.has(n) && isPane(p, MAX_GRID * MAX_GRID), `${code}-chosen`, () => `chosenPane.${n} = ${brief(p)}`);
    }
  }
  // A frame in the state is {center, perDiv}: scope.js spreads it into objects that already have
  // a name (zero-level markers) and a unit, colour and alias (pane info for the annotations).
  checkPatchMap(patch.frame, state, 'frame', `${code}-frame`, (fr) => plainObject(fr) &&
    Number.isFinite(fr.center) && Number.isFinite(fr.perDiv) && fr.perDiv > 0);
  for (const [n, fr] of Object.entries(patch.frame)) {
    expect(sameKeys(fr, ['center', 'perDiv']), 'session.patch-frame-keys', () => `frame.${n} = ${brief(fr)}`);
  }
  expect(Object.hasOwn(patch, 'view') === !!session.view, code, 'view');
  if (patch.view) {
    const { tStart, tEnd } = patch.view;
    expect(plainObject(patch.view) && sameKeys(patch.view, ['tStart', 'tEnd']) && Number.isFinite(tStart) &&
      Number.isFinite(tEnd) && tEnd > tStart, code, () => `view ${brief(patch.view)}`);
  }
  expect(Object.hasOwn(patch, 'zeroLevels') === !!session.zeroLevels, code, 'zeroLevels');
  if (patch.zeroLevels) {
    expect(isPaneList(patch.zeroLevels, count), code, () => `zeroLevels ${brief(patch.zeroLevels)} for ${count} panes`);
  }
  expect(Object.hasOwn(patch, 'legendCorners') === !!session.legendCorners, code, 'legendCorners');
  if (patch.legendCorners) checkCorners(patch.legendCorners, count, code);
  expect(Object.hasOwn(patch, 'legendFontSize') === !!session.legendFontSize &&
    (!patch.legendFontSize || isFontSize(patch.legendFontSize)), code, 'legendFontSize');
  checkDisplayPatch(patch, session, code);
  expect(Object.hasOwn(patch, 'legendArrangements') === !!session.legendArrangements, code, 'legendArrangements');
  if (patch.legendArrangements) {
    checkCorners(patch.legendArrangements, count, code, 'legendArrangements', LEGEND_ARRANGEMENTS);
  }
  checkR15Patch(patch, session, state, count);
}

/** Property 2 for aliases, own windows and zoom traces (R15). */
function checkR15Patch(patch, session, state, count) {
  const code = 'session.patch';
  const isZoom = isZoomOf(state);
  const real = new Set(realNames(state));
  // With zooms the current zoom traces are replaced: no map of the patch keeps their entries.
  if (session.zooms) {
    for (const key of ['paneOf', 'visible', 'color', 'lineWidth', 'lineMode', 'frame', 'alias', 'window']) {
      const left = Object.keys(patch[key] ?? {}).filter(isZoom);
      expect(left.length === 0, `${code}-zoom-left`, () => `${key} keeps ${brief(left)}`);
    }
  }
  // Units of the windows: with the session's units only, those of the file's traces, unchanged.
  expect(Object.hasOwn(patch, 'units') === !!session.units, code, 'units without session units or the other way');
  if (patch.units) {
    expect(plainObject(patch.units), code, 'units');
    for (const [n, u] of Object.entries(patch.units)) {
      expect(real.has(n) && u === session.units[n], `${code}-units`, () => `units.${n} = ${brief(u)}`);
    }
    for (const n of Object.keys(session.units)) {
      expect(!real.has(n) || Object.hasOwn(patch.units, n), `${code}-units`, () => `units.${n} lost`);
    }
  }
  // Aliases: strings only (scope.js calls state.alias[n].trim()), of the file's traces.
  expect(Object.hasOwn(patch, 'alias') === !!session.aliases, code, 'alias without session aliases or the other way');
  if (patch.alias) checkPatchMap(patch.alias, state, 'alias', code, (a) => typeof a === 'string');
  // Own windows: the session's, of the file's traces that may have one, plus the current zoom
  // traces' when the session has no zooms; each {tStart, tEnd} with a finite span.
  expect(Object.hasOwn(patch, 'window') === !!session.windows, code, 'window without session windows or the other way');
  if (patch.window) {
    expect(plainObject(patch.window), code, 'window');
    for (const [n, w] of Object.entries(patch.window)) {
      const fromSession = real.has(n) && canOwnWindow(n) && Object.hasOwn(session.windows, n);
      const kept = !session.zooms && isZoom(n) && Object.hasOwn(state.window ?? {}, n);
      expect(fromSession || kept, `${code}-window-trace`, () => `window.${n}`);
      expect(isWindow(w) && sameKeys(w, ['tStart', 'tEnd']) && finiteSpan(w), `${code}-window`,
        () => `window.${n} = ${brief(w)}`);
    }
  }
  // Zoom traces: the session's whose source is in the file and whose name is no (case-insensitive)
  // name of the file's traces, in order; known fields only, windows and frames as the state keeps them.
  expect(Object.hasOwn(patch, 'zooms') === !!session.zooms, code, 'zooms without session zooms or the other way');
  if (!patch.zooms) return;
  const lower = new Set([...real].map((n) => n.toLowerCase()));
  const wanted = session.zooms.filter((z) => real.has(z.source) && !lower.has(z.name.toLowerCase()));
  expect(Array.isArray(patch.zooms) && json(patch.zooms.map((z) => z.name)) === json(wanted.map((z) => z.name)),
    `${code}-zooms`, () => `zooms ${brief(patch.zooms?.map?.((z) => z.name))}`);
  patch.zooms.forEach((z, i) => {
    const from = wanted[i];
    const shaped = plainObject(z) && Object.keys(z).every((k) => ZOOM_FIELDS.includes(k)) && z.source === from.source &&
      typeof z.visible === 'boolean' && (z.color === undefined || HEX.test(z.color)) &&
      (z.alias === undefined || typeof z.alias === 'string') && (z.pane === undefined || isPane(z.pane, count));
    expect(shaped, `${code}-zoom-keys`, () => `zoom ${brief(z)}`);
    // One that follows the global view (follow, R15 stage 2) has no window of its own: null.
    const follows = FOLLOW && from.follow === true;
    expect(!follows || z.window === null, `${code}-zoom-follow`, () => `zoom ${z.name} window = ${brief(z.window)}`);
    for (const k of follows ? ['home'] : ['window', 'home']) {
      // A following one whose saved home is the view it saved had no home window: home null.
      if (k === 'home' && follows && z.home === null) continue;
      expect(sameKeys(z[k], ['tStart', 'tEnd']) && isWindow(z[k]) && finiteSpan(z[k]), `${code}-zoom-keys`,
        () => `zoom ${z.name} ${k} = ${brief(z[k])}`);
    }
    expect(z.frame === undefined || (sameKeys(z.frame, ['center', 'perDiv']) && isFrame(z.frame)), `${code}-zoom-keys`,
      () => `zoom ${z.name} frame = ${brief(z.frame)}`);
  });
}

/**
 * The state after the scope applied a session patch (scope.js applyState, R15 stage 2): maps and
 * window replace the state's, aliases are merged, then the current zoom traces are replaced by
 * the patch's (scope.js addZoom). Does not modify its arguments.
 */
function applyPatch(state, patch) {
  // chosenPane, paneKindsAside and units are no state fields (the scope keeps them; sessionFromState o).
  const { alias, window, zooms, chosenPane, paneKindsAside, units, ...rest } = patch;
  const next = { ...state, ...rest };
  if (alias) next.alias = { ...(state.alias ?? {}), ...alias };
  if (window) next.window = { ...window };
  if (!zooms) return next;
  const isZoom = isZoomOf(state);
  const maps = ['paneOf', 'visible', 'color', 'lineWidth', 'lineMode', 'frame', 'alias', 'window', 'homeWindow'];
  for (const key of maps) {
    next[key] = Object.fromEntries(Object.entries(next[key] ?? {}).filter(([n]) => !isZoom(n)));
  }
  next.zoom = {};
  const last = next.grid.rows * next.grid.cols - 1;
  for (const z of zooms) {
    next.zoom[z.name] = { source: z.source };
    // No window: it follows the global view.
    if (z.window) next.window[z.name] = { ...z.window };
    if (z.home) next.homeWindow[z.name] = { ...z.home };
    next.visible[z.name] = z.visible;
    next.color[z.name] = z.color ?? next.color[z.source];
    const frame = z.frame ?? next.frame[z.source];
    if (frame) next.frame[z.name] = { center: frame.center, perDiv: frame.perDiv };
    // Always on a pane of the grid (also for -1, "on no pane"); by default its source's.
    const pane = Number.isInteger(z.pane) ? z.pane : next.paneOf[z.source] ?? 0;
    next.paneOf[z.name] = Math.max(0, Math.min(last, pane));
    if (z.alias !== undefined) next.alias[z.name] = z.alias;
  }
  return next;
}

/** Validating the value again, also after JSON (what a download or localStorage keeps), changes nothing. */
function checkIdempotent(validate, v, kind) {
  const again = call(`${kind}.validate-throws`, () => validate(v));
  expect(again.ok && again.warnings.length === 0 && snap(again.value) === snap(v), `${kind}.not-idempotent`,
    () => `validating the value again gave ${brief(again)}`);
  const text = json(v);
  const reread = validate(JSON.parse(text));
  expect(reread.ok && reread.warnings.length === 0 && json(reread.value) === text, `${kind}.json-round-trip`,
    () => brief(reread));
}

/** What the app saves after applying a value validates without warnings and unchanged. */
function checkSaved(validate, saved, kind) {
  const back = validate(roundTrip(saved));
  expect(back.ok && back.warnings.length === 0 && json(back.value) === json(saved), `${kind}.round-trip-changed`,
    () => `saved ${brief(saved)}, read back ${brief(back)}`);
}

/** Both validators on one input: the documented result, the input unchanged, never both kinds. */
function checkBothValidators(input, kind, stats, before = snap(input)) {
  const preset = call('preset.validate-throws', () => validatePreset(input));
  checkResult(preset, 'preset');
  const session = call('session.validate-throws', () => validateSession(input));
  checkResult(session, 'session');
  expect(!(preset.ok && session.ok), `${kind}.both-kinds`, 'accepted as a preset and as a session');
  expect(snap(input) === before, `${kind}.validate-mutates-input`, 'the input changed');
  const r = kind === 'preset' ? preset : session;
  stats[r.ok ? 'accepted' : 'refused']++;
  stats.warnings += r.warnings.length;
  return r;
}

const FILES = [undefined, { name: 'run 12.lnb', size: 123456789, fingerprint: FP }, { name: 'C1.trc', size: 5 }];
const PRESET_FIELDS = ['name', 'language', 'traces', 'defaultLayout', 'legendFontSize', 'paneFont', 'gridDots',
  'decimationNote'];

function checkPreset(input, rng, stats) {
  const before = snap(input);
  const r = checkBothValidators(input, 'preset', stats, before);
  if (!r.ok) return;
  const v = r.value;
  checkPresetValue(v);
  checkIdempotent(validatePreset, v, 'preset');
  const vSnap = snap(v);
  for (const makeState of STATES) {
    const state = makeState();
    const sSnap = snap(state);
    const patch = call('preset.apply-throws', () => applyPreset(v, state));
    expect(snap(state) === sSnap, 'preset.apply-mutates', `applyPreset(${makeState.name}) changed the state`);
    checkPresetPatch(patch, v, state);
    const kept = call('preset.apply-throws', () => applyPreset(v, state, { layout: false }));
    expect(!Object.hasOwn(kept, 'grid') && !Object.hasOwn(kept, 'paneOf'), 'preset.patch',
      'layout: false still sets the layout');
    // Property 3: the state after the preset, saved again (mostly with the preset as base, as
    // one lab preset grows across notebooks), validates unchanged.
    const next = { ...state, ...patch };
    const nSnap = snap(next);
    const lang = v.language ?? rng.pick(LANGUAGES);
    const base = rng.chance(0.75) ? v : undefined;
    const saved = call('preset.from-state-throws', () => presetFromState(next, lang, { base }));
    expect(snap(next) === nSnap, 'preset.from-state-mutates', 'presetFromState changed the state');
    expect(saved !== null, 'preset.from-state-invalid', 'presetFromState returned null');
    checkPresetValue(saved);
    checkSaved(validatePreset, saved, 'preset');
    // What the preset set is what gets saved again.
    const lost = (what) => violation('preset.round-trip-lost', `${what} (state ${makeState.name})`);
    if (saved.name !== (base ? v.name : '') || saved.language !== lang) throw lost('name or language');
    if (v.defaultLayout && saved.defaultLayout !== v.defaultLayout) throw lost('defaultLayout');
    if (Object.hasOwn(v, 'legendFontSize') && saved.legendFontSize !== v.legendFontSize) throw lost('legendFontSize');
    // The Display options: the preset's, or the defaults it gave.
    if (DISPLAY && (saved.paneFont !== (v.paneFont ?? DISPLAY.font) || saved.gridDots !== (v.gridDots ?? DISPLAY.dots))) {
      throw lost('paneFont or gridDots');
    }
    // The decimation note: the file's, or the default it gave.
    if (DECIMATION && saved.decimationNote !== (v.decimationNote ?? DECIMATION.note)) throw lost('decimationNote');
    for (const [n, e] of Object.entries(v.traces)) {
      const s = saved.traces[n];
      if (Object.hasOwn(state.color, n)) {
        if ((e.color && s.color !== e.color) || (e.lineWidth && s.lineWidth !== e.lineWidth) ||
          (LINE_MODES && e.mode && s.mode !== e.mode)) throw lost(`traces.${n}`);
      } else if (base && json(s) !== json(e)) {
        throw lost(`traces.${n} (not in the file)`);
      }
    }
    for (const k of Object.keys(base ?? {})) {
      if (!PRESET_FIELDS.includes(k) && json(saved[k]) !== json(v[k])) throw lost(`unknown field ${k}`);
    }
    stats.applied++;
  }
  // The value is compared once, after every state (a snapshot of a 10 000-entry value is slow).
  expect(snap(v) === vSnap, 'preset.apply-mutates', 'applyPreset or presetFromState changed the preset');
  expect(snap(input) === before, 'preset.mutates-input', 'the input changed');
}

function checkSession(input, rng, stats) {
  const before = snap(input);
  const r = checkBothValidators(input, 'session', stats, before);
  if (!r.ok) return;
  const v = r.value;
  checkSessionValue(v);
  checkIdempotent(validateSession, v, 'session');
  const vSnap = snap(v);
  // main.js compares the session with the open file and may show which file it was saved for.
  for (const file of FILES) {
    const match = call('session.match-throws', () => sessionMatchesFile(v, file ?? null));
    const message = call('session.match-throws', () => sessionMatchMessage(match, v));
    expect(['match', 'different', 'unknown'].includes(match) && (message === null) === (match === 'match') &&
      (message === null || typeof message === 'string'), 'session.match', () => `${match}: ${brief(message)}`);
  }
  // main.js reads the annotations on a scratch model before it applies anything (property 4).
  if (v.annotations) {
    stats.annotations++;
    checkAnnotationsLoad(v.annotations, stats);
  }
  for (const makeState of STATES) {
    const state = makeState();
    const sSnap = snap(state);
    const patch = call('session.apply-throws', () => applySession(v, state));
    expect(snap(state) === sSnap, 'session.apply-mutates', `applySession(${makeState.name}) changed the state`);
    checkSessionPatch(patch, v, state);
    // How often the R15 fields reach the scope (asserted below, so the mix stays useful).
    if (patch.zooms?.length) stats.zoomPatches++;
    if (Object.keys(patch.window ?? {}).some((n) => !isZoomOf(state)(n))) stats.windowPatches++;
    if (Object.values(patch.alias ?? {}).some((a) => a !== '')) stats.aliasPatches++;
    // Property 3: the state after the session, saved again, validates unchanged.
    const next = applyPatch(state, patch);
    const nSnap = snap(next);
    const file = rng.pick(FILES);
    // The scope's chosen panes and set-aside kinds after the patch (scope.js applyState).
    const chosen = patch.chosenPane ? { ...(state.paneOf ?? {}), ...patch.chosenPane } : undefined;
    // The units the scope knows: the session's (a file whose traces have them).
    const o = { file, annotations: v.annotations, plot3d: v.plot3d, version: rng.pick([undefined, '0.1.0']),
      ...(rng.chance(0.5) ? { base: v } : {}), ...(chosen ? { chosen } : {}),
      ...(patch.paneKindsAside ? { aside: patch.paneKindsAside } : {}), ...(patch.units ? { units: patch.units } : {}) };
    const saved = call('session.from-state-throws', () => sessionFromState(next, o));
    expect(snap(next) === nSnap, 'session.from-state-mutates', 'sessionFromState changed the state');
    expect(saved !== null, 'session.from-state-invalid', 'sessionFromState returned null');
    checkSessionValue(saved);
    checkSaved(validateSession, saved, 'session');
    // What the session restored is what gets saved again.
    const lost = (what) => violation('session.round-trip-lost', `${what} (state ${makeState.name})`);
    if (o.base && snap(saved.measure) !== snap(v.measure)) lost('measure');
    const grid = patch.grid ?? state.grid;
    const count = grid.rows * grid.cols;
    const has = (map, n) => Object.hasOwn(map, n);
    for (const n of Object.keys(state.color)) {
      if (has(v.colors, n) && saved.colors[n] !== v.colors[n]) throw lost(`colors.${n}`);
      if (has(v.lineWidths, n) && saved.lineWidths[n] !== v.lineWidths[n]) throw lost(`lineWidths.${n}`);
      if (LINE_MODES && v.lineModes && has(v.lineModes, n) && saved.lineModes?.[n] !== v.lineModes[n]) {
        throw lost(`lineModes.${n}`);
      }
      if (has(v.visible, n) && saved.visible[n] !== v.visible[n]) throw lost(`visible.${n}`);
      const f = v.frames[n];
      if (has(v.frames, n) && (saved.frames[n]?.center !== f.center || saved.frames[n]?.perDiv !== f.perDiv)) {
        throw lost(`frames.${n}`);
      }
      const p = v.paneOf[n];
      if (has(v.paneOf, n) && saved.paneOf[n] !== (p < 0 ? p : Math.min(p, count - 1))) throw lost(`paneOf.${n}`);
    }
    if (v.grid && (saved.grid?.rows !== v.grid.rows || saved.grid?.cols !== v.grid.cols)) throw lost('grid');
    if (v.view && (saved.view?.tStart !== v.view.tStart || saved.view?.tEnd !== v.view.tEnd)) throw lost('view');
    if (v.legendFontSize && saved.legendFontSize !== v.legendFontSize) throw lost('legendFontSize');
    if (DISPLAY && (saved.paneFont !== (v.paneFont ?? DISPLAY.font) || saved.gridDots !== (v.gridDots ?? DISPLAY.dots))) {
      throw lost('paneFont or gridDots');
    }
    // The decimation note: the file's, or the default it gave.
    if (DECIMATION && saved.decimationNote !== (v.decimationNote ?? DECIMATION.note)) throw lost('decimationNote');
    if (v.zeroLevels && json(saved.zeroLevels) !== json(v.zeroLevels.filter((p) => p < count))) {
      throw lost('zeroLevels');
    }
    const corners = v.legendCorners &&
      Object.fromEntries(Object.entries(v.legendCorners).filter(([p]) => Number(p) < count));
    if (corners && json(saved.legendCorners) !== json(corners)) throw lost('legendCorners');
    if (json(saved.annotations) !== json(v.annotations) || json(saved.plot3d) !== json(v.plot3d)) {
      throw lost('annotations or plot3d');
    }
    const arrangements = v.legendArrangements &&
      Object.fromEntries(Object.entries(v.legendArrangements).filter(([p]) => Number(p) < count));
    if (arrangements && json(saved.legendArrangements) !== json(arrangements)) throw lost('legendArrangements');
    if (patch.paneKind && json(saved.panes) !== json(patch.paneKind)) throw lost('panes');
    if (Object.keys(patch.paneKind ?? {}).length) stats.panePatches++;
    if (patch.chosenPane) stats.chosenPatches++;
    if (patch.paneKindsAside) stats.asidePatches++;
    if (Object.keys(patch.units ?? {}).length) stats.unitPatches++;
    // A chosen pane that is not the pane now is saved; one that is, is not.
    if (chosen) {
      for (const n of realNames(state)) {
        const want = Object.hasOwn(chosen, n) && chosen[n] !== next.paneOf[n] ? chosen[n] : undefined;
        const got = Object.hasOwn(saved.chosenPanes ?? {}, n) ? saved.chosenPanes[n] : undefined;
        if (got !== want) throw lost(`chosenPanes.${n}`);
      }
    }
    if (patch.paneKindsAside && json(saved.panesAside) !== json(patch.paneKindsAside)) throw lost('panesAside');
    checkR15RoundTrip(v, patch, saved, state, next, lost);
    stats.applied++;
  }
  expect(snap(v) === vSnap, 'session.apply-mutates',
    'sessionMatchesFile, applySession or sessionFromState changed the session');
  expect(snap(input) === before, 'session.mutates-input', 'the input changed');
}

/** What a session restored of the R15 fields (`next`: the state after it) is what gets saved again. */
function checkR15RoundTrip(v, patch, saved, state, next, lost) {
  const real = realNames(state);
  for (const n of real) {
    if (v.aliases && Object.hasOwn(v.aliases, n) && saved.aliases[n] !== v.aliases[n]) throw lost(`aliases.${n}`);
    // The unit a window is in (an FFT's Hz) is saved again with it; an entry that was not a unit
    // (null) claims none, and the scope knows no unit of it here: none is saved.
    if (v.units && Object.hasOwn(v.units, n) && saved.units?.[n] !== (v.units[n] ?? undefined)) throw lost(`units.${n}`);
    const w = v.windows?.[n];
    if (w && canOwnWindow(n) && Object.hasOwn(v.windows, n) &&
      (saved.windows?.[n]?.tStart !== w.tStart || saved.windows?.[n]?.tEnd !== w.tEnd)) throw lost(`windows.${n}`);
    // Channels always follow the global view: a saved session never gives them a window.
    if (!canOwnWindow(n) && Object.hasOwn(saved.windows ?? {}, n)) throw lost(`windows.${n} (a channel)`);
  }
  if (!patch.zooms) return;
  // Compared in number order (Zc2 before Zc10): the app may save them in that order.
  const byNumber = (list) => [...list].sort((a, b) => zoomNumber(a.name) - zoomNumber(b.name));
  const savedZooms = byNumber(saved.zooms ?? []);
  // One that follows the global view is saved with that view as its window (and follow: true), so
  // it cannot be saved while the state has no view yet (before a trace has loaded).
  const zooms = byNumber(patch.zooms.filter((z) => z.window || next.view));
  if (json(savedZooms.map((z) => z.name)) !== json(zooms.map((z) => z.name))) throw lost('zooms (names)');
  zooms.forEach((z, i) => {
    const s = savedZooms[i];
    const follows = z.window === null;
    const window = follows ? { tStart: next.view.tStart, tEnd: next.view.tEnd } : z.window;
    // A following one restored without a home (it had none) is saved with the view as its home.
    // Panes as the scope keeps them: always one of the grid's (a zoom trace on "no pane" moves to 0).
    const same = s.source === z.source && json(s.window) === json(window) && (s.follow === true) === follows &&
      json(s.home) === json(z.home ?? window) && s.visible === z.visible && (z.frame === undefined || json(s.frame) === json(z.frame)) &&
      s.pane === next.paneOf[z.name] && (z.color === undefined || s.color === z.color) &&
      (z.alias === undefined || s.alias === z.alias);
    if (!same) throw lost(`zooms.${z.name}`);
  });
}

// ---------------------------------------------------------------------------------------------
// Annotation lists (property 4)

const isFraction = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
const isAnnotateError = (e) => e instanceof Error && typeof e.message === 'string' && /^annotate: \S/.test(e.message);

function anchorOk(a, paneOnly = false) {
  if (!plainObject(a) || !Number.isInteger(a.pane) || a.pane < 0) return false;
  if (a.space === 'pane') return sameKeys(a, ['space', 'pane', 'x', 'y']) && isFraction(a.x) && isFraction(a.y);
  if (a.space === 'time') {
    return !paneOnly && sameKeys(a, ['space', 'pane', 'window', 't', 'y']) && Number.isFinite(a.t) && isFraction(a.y) &&
      (a.window === null || nonEmpty(a.window));
  }
  return !paneOnly && a.space === 'data' && sameKeys(a, ['space', 'pane', 'trace', 't', 'v']) && nonEmpty(a.trace) &&
    Number.isFinite(a.t) && Number.isFinite(a.v);
}

/** An item as load() keeps it: the fields of its kind, each valid. */
function itemOk(item) {
  if (!plainObject(item) || !nonEmpty(item.id)) return false;
  const size = item.fontSize;
  const font = size === undefined || (Number.isInteger(size) && size >= 8 && size <= 72);
  const flag = (k) => item[k] === undefined || item[k] === true;
  const line = () => anchorOk(item.from) && anchorOk(item.to) && nonEmpty(item.color) &&
    Number.isFinite(item.width) && item.width > 0;
  const label = () => anchorOk(item.at, true) && item.pane === item.at.pane && nonEmpty(item.color) && font;
  switch (item.kind) {
    case 'arrow':
      return line() && ARROW_HEADS.includes(item.heads);
    case 'rect':
    case 'ellipse':
      return line() && (item.fill === null || /^#[0-9a-f]{8}$/i.test(item.fill));
    case 'text':
      return anchorOk(item.at) && plainObject(item.box) && item.box.schema === 'oahu.textbox/1' &&
        typeof item.box.text === 'string';
    case 'divlabel':
      return label() && (item.axis === 'x' || item.axis === 'y') && (item.trace === null || nonEmpty(item.trace)) &&
        (item.text === null || typeof item.text === 'string');
    case 'scopelabel':
      return label() && nonEmpty(item.trace) && typeof item.text === 'string' &&
        (item.t === null || Number.isFinite(item.t)) && flag('hidden') && flag('boxed') && flag('stacked');
    default:
      return false;
  }
}

// A refused load must leave the model as it was: start from a valid list.
const START = annotationDoc(annotationItems().slice(0, 3));

/** Load `doc`; true when it loaded. Either loads or throws "annotate: ...", never anything else. */
function checkAnnotationsLoad(doc, stats) {
  const before = snap(doc);
  const model = createAnnotations();
  model.load(START);
  const start = json(model.serialize());
  let loaded = true;
  try {
    model.load(doc);
  } catch (e) {
    loaded = false;
    expect(isAnnotateError(e), 'annotations.internal-error', () => `threw ${e?.name}: ${e?.message}`);
    expect(json(model.serialize()) === start, 'annotations.refused-load-changed', 'a refused load changed the list');
  }
  expect(snap(doc) === before, 'annotations.load-mutates-input', 'load changed its input');
  stats[loaded ? 'loaded' : 'refusedLoads']++;
  if (!loaded) return false;
  const saved = model.serialize();
  if (saved.items.some((item) => ['at', 'from', 'to'].some((k) => item[k]?.space === 'time'))) stats.timeAnchors++;
  expect(isObject(saved) && saved.schema === 'oahu.annotations/1' && Array.isArray(saved.items),
    'annotations.item-shape', 'serialize');
  const ids = new Set();
  for (const item of saved.items) {
    expect(itemOk(item), 'annotations.item-shape', () => brief(item));
    expect(!ids.has(item.id), 'annotations.item-shape', () => `duplicate id ${item.id}`);
    ids.add(item.id);
  }
  // Save and load again: the same items (what a session saved after this load contains).
  const text = json(saved);
  const again = createAnnotations();
  call('annotations.reload-throws', () => again.load(JSON.parse(text)));
  expect(json(again.serialize()) === text, 'annotations.round-trip-changed',
    () => `${text.slice(0, 200)} -> ${json(again.serialize()).slice(0, 200)}`);
  // The constructor reads a list exactly like load (fresh models number new ids alike).
  const fresh = createAnnotations();
  fresh.load(doc);
  const direct = call('annotations.create-throws', () => createAnnotations(doc.items));
  expect(json(direct.serialize()) === json(fresh.serialize()), 'annotations.constructor-differs',
    'createAnnotations(items) differs from load');
  return true;
}

function checkAnnotations(input, rng, stats) {
  const before = snap(input);
  checkAnnotationsLoad(input, stats);
  // Also as a bare list given to the constructor (importScopeLabels output, older callers).
  try {
    createAnnotations(isObject(input) ? input.items : input);
  } catch (e) {
    expect(isAnnotateError(e), 'annotations.internal-error', () => `constructor threw ${e?.name}: ${e?.message}`);
  }
  // The same list inside a session: passed through untouched for the annotation layer.
  const session = validateSession({ schema: SESSION_SCHEMA, annotations: input });
  expect(session.ok && Object.is(session.value.annotations, input ?? null), 'session.annotations-changed',
    'not passed through');
  expect(snap(input) === before, 'annotations.mutates-input', 'the input changed');
}

// ---------------------------------------------------------------------------------------------
// Known failures: minimal reproductions, skipped while unfixed

export const KNOWN_FAILURES = [
  {
    code: 'preset.value-name-untrimmed',
    skip: false,   // fixed in js/preset.js validatePreset
    summary: 'validatePreset trims a name and then cuts it to 200 characters, so the kept name can end in a ' +
      'space: the value is not trimmed and validating it again changes it.',
    input: { schema: 'oahu.preset/1', name: `${'a'.repeat(199)} b` },
    run(input) {
      const v = validatePreset(input).value;
      assert.equal(v.name, 'a'.repeat(199), 'name');
      assert.deepEqual(validatePreset(v).value, v, 'validated again');
    },
  },
  {
    code: 'session.patch-frame-keys',
    skip: false,   // fixed in js/preset.js applySession
    summary: 'applySession copies frames with their unknown fields into state.frame, and scope.js spreads a ' +
      'frame over the trace name of its zero-level marker: a "name" field relabels the marker.',
    input: { schema: 'oahu.session/1', frames: { C1: { center: 0, perDiv: 1, name: 'C2' } } },
    run(input) {
      const patch = applySession(validateSession(input).value, scopeState());
      assert.deepEqual(patch.frame.C1, { center: 0, perDiv: 1 }, 'frame.C1');
      // What pane 0 draws (scope.js drawZeroLevels): the marker of C1 must say C1.
      const [marker] = zeroLevelMarkers({ x: 0, y: 0, w: 100, h: 80 }, [{ name: 'C1', ...patch.frame.C1 }]);
      assert.equal(marker.name, 'C1', 'zero-level marker name');
    },
  },
  {
    code: 'session.value-view-span',
    skip: false,   // fixed in js/preset.js viewOf (also checks windows and zoom windows)
    summary: 'validateSession keeps a view whose ends are finite but whose span is not (tEnd - tStart = ' +
      'Infinity), which the app cannot show: the time/div reads "Infinity Gs/div" and zooming or panning makes ' +
      'the view NaN.',
    input: { schema: 'oahu.session/1', view: { tStart: -1e308, tEnd: 1e308 } },
    run(input) {
      const r = validateSession(input);
      assert.deepEqual([r.value.view, r.warnings.map((w) => w.path)], [null, ['view']], 'view dropped with a warning');
      assert.equal(Object.hasOwn(applySession(r.value, scopeState()), 'view'), false, 'view applied');
    },
  },
  {
    // Found by this fuzz on the R15 fields (the base of the integration copied zoom entries whole).
    code: 'session.patch-zoom-keys',
    skip: false,   // fixed in js/preset.js applySession
    summary: 'applySession copied zoom entries with their unknown fields, and their windows and frame with ' +
      'theirs, into patch.zooms, the same leak as session.patch-frame-keys for zoom traces.',
    input: { schema: 'oahu.session/1', zooms: [{ name: 'Zc1', source: 'C1', window: { tStart: 0, tEnd: 1, unit: 's' },
      frame: { center: 0, perDiv: 1, name: 'C2' }, note: 'from a newer version' }] },
    run(input) {
      const v = validateSession(input).value;
      assert.equal(v.zooms[0].note, 'from a newer version', 'the session value keeps unknown fields');
      const [z] = applySession(v, scopeState()).zooms;
      assert.deepEqual(z, { name: 'Zc1', source: 'C1', window: { tStart: 0, tEnd: 1 }, home: { tStart: 0, tEnd: 1 },
        visible: true, frame: { center: 0, perDiv: 1 } }, 'patch.zooms[0]');
    },
  },
  {
    // The crash of the earlier review: main.js applied session.aliases unchecked and scope.js
    // aliasOf called state.alias[n].trim() on a number. Now validateSession keeps strings only
    // and applySession only the file's traces; this keeps it that way.
    code: 'session.aliases-not-strings',
    skip: false,
    summary: 'A session alias that is not a string reached state.alias, where scope.js aliasOf calls trim() on it.',
    input: { schema: 'oahu.session/1', aliases: { C1: 5, C2: { text: 'x' }, F1: ['a'], TP01: 'ok', F9: 'not in file' } },
    run(input) {
      const r = validateSession(input);
      assert.deepEqual(r.value.aliases, { TP01: 'ok', F9: 'not in file' }, 'aliases');
      assert.deepEqual(r.warnings.map((w) => w.path), ['aliases.C1', 'aliases.C2', 'aliases.F1'], 'warnings');
      // What main.js openJson -> scope.applyState does with the patch, then aliasOf for every trace.
      const state = { ...scopeState(), alias: { C1: '', C2: 'V_{out}', F1: '', TP01: '' } };
      const patch = applySession(r.value, state);
      assert.deepEqual(patch.alias, { ...state.alias, TP01: 'ok' }, 'patch.alias: only traces of the file');
      const alias = Object.assign({ ...state.alias }, patch.alias);
      for (const n of Object.keys(state.color)) assert.equal(typeof alias[n].trim(), 'string', n);
    },
  },
];

const SKIPPED = new Set(KNOWN_FAILURES.filter((k) => k.skip).map((k) => k.code));

/**
 * Run every reproduction, skipped or not, e.g. after a fix (from the folder root, in Node):
 *   node --input-type=module -e \
 *     "const m = await import(process.cwd() + '/tests/validate-fuzz.test.js'); console.log(m.runKnownFailures())"
 * @returns {{code:string, ok:boolean, message?:string}[]}
 */
export function runKnownFailures() {
  return KNOWN_FAILURES.map((k) => {
    try {
      k.run(clone(k.input));
      return { code: k.code, ok: true };
    } catch (e) {
      return { code: k.code, ok: false, message: e.message };
    }
  });
}

// ---------------------------------------------------------------------------------------------
// The fuzz loops

const protoNames = () => [Object.prototype, Array.prototype, Function.prototype, String.prototype]
  .map((p) => Object.getOwnPropertyNames(p).length).join(',');

function fuzz(target, check) {
  const seed = SEEDS[target];
  const stats = FUZZ_STATS[target] = { seed, inputs: 0, accepted: 0, refused: 0, warnings: 0, applied: 0,
    annotations: 0, loaded: 0, refusedLoads: 0, timeAnchors: 0, zoomPatches: 0, windowPatches: 0, aliasPatches: 0,
    panePatches: 0, chosenPatches: 0, asidePatches: 0, unitPatches: 0, known: {} };
  const protos = protoNames();
  const run = (label, rebuild, input, rng) => {
    stats.inputs++;
    try {
      check(input, rng, stats);
      // Property 5: no global prototype polluted by "__proto__" or "constructor" keys.
      expect(({}).polluted === undefined && [].polluted === undefined && protoNames() === protos,
        'prototype-polluted', 'a global prototype changed');
    } catch (e) {
      const code = violations.has(e) ? e.code : `${target}.test-crashed`;
      if (SKIPPED.has(code)) {
        stats.known[code] = (stats.known[code] ?? 0) + 1;
        return;
      }
      throw new Error(`${target} fuzz, seed 0x${seed.toString(16)}, ${label}: ${e?.message}\n` +
        `     input: ${brief(input)}\n     rebuild: ${rebuild}${violations.has(e) ? '' : `\n     ${e?.stack}`}`);
    }
  };
  LONG_INPUTS[target]().forEach((input, i) =>
    run(`long input ${i}`, `LONG_INPUTS.${target}()[${i}]`, input, rngFor(seed, -1 - i)));
  for (let i = 0; i < ITERATIONS; i++) {
    const rng = rngFor(seed, i);
    run(`iteration ${i}`, `fuzzInput('${target}', ${i})`, GENERATORS[target](rng), rng);
  }
  return stats;
}

test(`validate-fuzz: presets: ${ITERATIONS} seeded inputs through validate, apply and save again`, () => {
  const stats = fuzz('preset', checkPreset);
  assert.ok(stats.accepted > ITERATIONS / 2 && stats.refused > 50 && stats.applied > 0,
    `too few accepted or refused: ${json(stats)}`);
});

test(`validate-fuzz: sessions: ${ITERATIONS} seeded inputs through validate, apply and save again`, () => {
  const stats = fuzz('session', checkSession);
  assert.ok(stats.accepted > ITERATIONS / 2 && stats.refused > 50 && stats.annotations > 100,
    `too few accepted or refused: ${json(stats)}`);
  assert.ok(stats.zoomPatches > 300 && stats.windowPatches > 300 && stats.aliasPatches > 300 && stats.panePatches > 300,
    `too few patches with zoom traces, own windows, aliases or pane kinds: ${json(stats)}`);
  assert.ok(stats.chosenPatches > 300 && stats.asidePatches > 100,
    `too few patches with chosen panes or pane kinds set aside: ${json(stats)}`);
  assert.ok(stats.unitPatches > 300, `too few patches with the units of the windows: ${json(stats)}`);
});

test(`validate-fuzz: annotation lists: ${ITERATIONS} seeded inputs through load, save and load`, () => {
  const stats = fuzz('annotations', checkAnnotations);
  assert.ok(stats.loaded > ITERATIONS / 5 && stats.refusedLoads > ITERATIONS / 5,
    `too few loaded or refused: ${json(stats)}`);
  // Lists with time anchors (points not on a waveform that follow the time axis) load and round-trip.
  assert.ok(stats.timeAnchors > ITERATIONS / 10, `too few lists with time anchors: ${json(stats)}`);
});

test('validate-fuzz: the generators are deterministic', () => {
  for (const target of Object.keys(SEEDS)) {
    for (const i of [0, 1, 999]) assert.equal(snap(fuzzInput(target, i)), snap(fuzzInput(target, i)), `${target} ${i}`);
  }
  assert.ok(snap(fuzzInput('preset', 1)) !== snap(fuzzInput('preset', 2)));
});

test('validate-fuzz: cuts keep surrogate pairs whole, and long paths are shortened like values', () => {
  const emoji = '\u{1F600}';
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  // Preset names: 200 code points, so a name of 199 + an emoji stays whole and one more is cut.
  const name = (s) => validatePreset({ schema: PRESET_SCHEMA, name: s }).value.name;
  assert.equal(name(`${'x'.repeat(199)}${emoji}`), `${'x'.repeat(199)}${emoji}`);
  assert.equal(name(`${'x'.repeat(199)}${emoji}z`), `${'x'.repeat(199)}${emoji}`);
  assert.equal(name(emoji.repeat(300)), emoji.repeat(200));
  assert.equal(name(`  ${'a'.repeat(199)} ${emoji}`), 'a'.repeat(199));
  // Shown values: at most 60 UTF-16 units, never ending in half a pair.
  for (let pad = 50; pad < 60; pad++) {
    const r = validateSession({ schema: SESSION_SCHEMA, createdWith: `${'x'.repeat(pad)}${emoji.repeat(100)}` });
    const shown = r.warnings[0].value;
    assert.ok(shown.length <= 60 && shown.endsWith('...') && !lone.test(shown), `value after ${pad}: ${shown}`);
  }
  // A key of 100 000 characters names the path of its warning: shortened, the same way.
  const key = emoji.repeat(50000);
  const r = validateSession({ schema: SESSION_SCHEMA, legendCorners: { [key]: 'tl' }, legendArrangements: { 0: 'x' } });
  assert.deepEqual(r.warnings.map((w) => w.path.length <= 100 && !lone.test(w.path)), [true, true]);
  assert.ok(r.warnings[0].path.startsWith('legendCorners.\u{1F600}') && r.warnings[0].path.endsWith('...'));
  assert.equal(r.warnings[1].path, 'legendArrangements.0', 'short paths are kept');
  // The longest valid path is never cut.
  const long = 'T'.repeat(64);
  const p = validatePreset({ schema: PRESET_SCHEMA, traces: { [long]: { lineWidth: 99 } } }).warnings[0].path;
  assert.equal(p, `traces.${long}.lineWidth`);
});

const skipped = KNOWN_FAILURES.filter((k) => k.skip);
test(`validate-fuzz: known failures: ${KNOWN_FAILURES.length - skipped.length} checked, ${skipped.length} skipped` +
  `${skipped.length ? ` (${skipped.map((k) => k.code).join(', ')})` : ''}`, () => {
  for (const k of KNOWN_FAILURES) {
    assert.ok(k.code && k.summary && k.input !== undefined && typeof k.run === 'function', `entry ${k.code}`);
    if (!k.skip) k.run(clone(k.input));
  }
});
