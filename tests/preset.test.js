import { test, assert } from './harness.js';
import {
  I18N, issueMessage, normalizeColor, validatePreset, presetFromState, applyPreset,
  saveLastPreset, loadLastPreset, presetApplies, PRESET_STORAGE_KEY, validateSession, sessionFromState,
  applySession, prepareSessionFcs, sessionMatchesFile, sessionMatchMessage, sha256, fileFingerprint, FINGERPRINT_EDGE, readJsonFile,
  presetFileName, sessionFileName, imageFileName, downloadJson, LEGEND_FONT_RANGE, LEGEND_ARRANGEMENTS,
  PANE_FONT_NAMES, GRID_DOTS_RANGE, DEFAULT_PANE_FONT, DEFAULT_GRID_DOTS, DECIMATION_NOTE,
} from '../js/preset.js';
import { paneFontOf, gridDotsOf, snapGridDots, DEFAULT_PANE_TEXTBOX } from '../js/display-options.js';

const MiB = 1024 * 1024;
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const roundTrip = (v) => JSON.parse(JSON.stringify(v));
const codes = (list) => list.map((i) => i.code);
const paths = (list) => list.map((i) => i.path);

// Scope view state as js/scope.js keeps it (colour from <input type="color"> is lower case).
function scopeState() {
  return {
    grid: { rows: 4, cols: 1 },
    paneOf: { C1: 0, C2: 1, F1: 3, TP01: 2 },
    visible: { C1: true, C2: true, F1: false, TP01: true },
    labels: {},
    color: { C1: '#00dbdb', C2: '#CCCC00', F1: '#FF0080', TP01: '#336699' },
    frame: { C1: { center: 0, perDiv: 0.5 }, C2: { center: -1.5, perDiv: 2 } },
    data: {},
    progress: {},
    view: { tStart: -5e-3, tEnd: 5e-3 },
    homeView: null,
    selected: null,
  };
}

// ---------------------------------------------------------------------------------------------
// Messages and colours

test('preset: I18N has the same keys in English and Korean, and every issue code has a message', () => {
  assert.deepEqual(Object.keys(I18N.ko).sort(), Object.keys(I18N.en).sort());
  for (const k of Object.keys(I18N.en)) assert.ok(I18N.en[k] && I18N.ko[k], k);
  for (const code of ['not-json', 'too-large', 'read-failed', 'not-object', 'no-schema', 'wrong-kind',
    'newer-version', 'unknown-schema', 'invalid-value', 'bad-annotations']) {
    assert.ok(I18N.en[`preset.issue.${code}`], code);
  }
});

test('preset: issueMessage fills variables and translates file kinds', () => {
  const wrong = validatePreset({ schema: 'oahu.session/1' }).errors[0];
  assert.equal(issueMessage(wrong), 'This is an O‘ahu LNB session file, not the expected display preset file.');
  const ko = (key, vars) => I18N.ko[key].replace(/\{(\w+)\}/g, (m, k) => vars?.[k] ?? m);
  assert.equal(issueMessage(wrong, ko), '이 파일은 O‘ahu LNB 세션 파일이며 표시 프리셋 파일이 아닙니다.');
  const bad = validatePreset({ schema: 'oahu.preset/1', language: 'fr' }).warnings[0];
  assert.equal(issueMessage(bad), 'Ignored an invalid value at language.');
  // Unreadable session annotations: a whole sentence in each language, with no internal
  // (English) error text in it.
  for (const tr of [undefined, ko]) {
    const text = issueMessage({ code: 'bad-annotations' }, tr);
    assert.ok(!/[{}]|annotate:/.test(text), text);
  }
  assert.ok(issueMessage({ code: 'bad-annotations' }, ko).startsWith('이 LNB 세션의 주석을 읽을 수 없어 세션을'));
});

test('preset: normalizeColor accepts #RGB and #RRGGBB in any case, with or without #', () => {
  assert.equal(normalizeColor('#abc'), '#AABBCC');
  assert.equal(normalizeColor('ff9122'), '#FF9122');
  assert.equal(normalizeColor(' #1d966b '), '#1D966B');
  assert.equal(normalizeColor('#5C5BFF'), '#5C5BFF');
  for (const bad of ['red', '#12345', '#1234567', '#GGGGGG', '', 0xff0000, null, undefined, ['#FF0000']]) {
    assert.equal(normalizeColor(bad), null, String(bad));
  }
});

// ---------------------------------------------------------------------------------------------
// Preset validation

const PLAN_EXAMPLE = {
  schema: 'oahu.preset/1',
  name: 'My lab default',
  language: 'en',
  traces: { C1: { color: '#00DBDB', lineWidth: 1.25 } },
  defaultLayout: '4x1',
};

test('preset: the plan example validates unchanged', () => {
  const r = validatePreset(roundTrip(PLAN_EXAMPLE));
  assert.ok(r.ok);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.value, PLAN_EXAMPLE);
});

test('preset: a partial file gets neutral defaults (null = keep the current setting)', () => {
  const r = validatePreset({ schema: 'oahu.preset/1' });
  assert.ok(r.ok);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.value,
    { schema: 'oahu.preset/1', name: '', language: null, traces: {}, defaultLayout: null });
  const colorsOnly = validatePreset({ schema: 'oahu.preset/1', traces: { C2: { color: 'cc0' } } });
  assert.deepEqual(colorsOnly.value.traces, { C2: { color: '#CCCC00' } });
});

test('preset: invalid fields are dropped with warnings, the rest is kept', () => {
  const r = validatePreset({
    schema: ' oahu.preset/1 ',
    name: 42,
    language: 'fr',
    traces: {
      C1: { color: '#zzzzzz', lineWidth: 2 },
      C2: { color: '#00ff00', lineWidth: -1 },
      C3: 'red',
      F1: { lineWidth: 100 },
    },
    defaultLayout: '5x0',
  });
  assert.ok(r.ok);
  assert.deepEqual(r.value.traces, { C1: { lineWidth: 2 }, C2: { color: '#00FF00' }, F1: {} });
  assert.equal(r.value.name, '');
  assert.equal(r.value.language, null);
  assert.equal(r.value.defaultLayout, null);
  assert.deepEqual(paths(r.warnings).sort(), ['defaultLayout', 'language', 'name', 'traces.C1.color',
    'traces.C2.lineWidth', 'traces.C3', 'traces.F1.lineWidth'].sort());
  assert.ok(r.warnings.every((w) => w.code === 'invalid-value'));
});

test('preset: an own "__proto__" trace name from JSON.parse is refused without touching prototypes', () => {
  const r = validatePreset(JSON.parse('{"schema":"oahu.preset/1","traces":{"__proto__":{"color":"#000000"},"C1":{"color":"#111111"}}}'));
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(r.value.traces), ['C1']);
  assert.equal(Object.getPrototypeOf(r.value.traces), Object.prototype);
  assert.deepEqual(r.warnings.map((w) => [w.path, w.value]), [['traces', '__proto__']]);
});

test('preset: layout names are normalised', () => {
  const layout = (v) => validatePreset({ schema: 'oahu.preset/1', defaultLayout: v }).value.defaultLayout;
  assert.equal(layout('4X1'), '4x1');
  assert.equal(layout(' 2×2 '), '2x2');
  assert.equal(layout('04x2'), '4x2');
  assert.equal(layout('6x2'), '6x2');
  for (const bad of ['0x1', '17x1', '4x', 'quad', 4, '4x1x1']) assert.equal(layout(bad), null, String(bad));
});

test('preset: fatal schema problems have clear codes and no value', () => {
  const fatal = (obj) => {
    const r = validatePreset(obj);
    assert.equal(r.ok, false);
    assert.equal(r.value, null);
    assert.equal(r.errors.length, 1);
    return r.errors[0];
  };
  assert.equal(fatal(null).code, 'not-object');
  assert.equal(fatal([]).code, 'not-object');
  assert.equal(fatal('oahu.preset/1').code, 'not-object');
  assert.equal(fatal({ name: 'x' }).code, 'no-schema');
  assert.equal(fatal({ schema: 1 }).code, 'no-schema');
  const kind = fatal({ schema: 'oahu.session/1' });
  assert.deepEqual([kind.code, kind.value, kind.expected], ['wrong-kind', 'session', 'preset']);
  const newer = fatal({ schema: 'oahu.preset/2' });
  assert.deepEqual([newer.code, newer.value], ['newer-version', 'oahu.preset/2']);
  assert.equal(fatal({ schema: 'oahu.preset/0' }).code, 'unknown-schema');
  assert.equal(fatal({ schema: 'oahu.constructor/1' }).code, 'unknown-schema');
  assert.equal(fatal({ schema: 'something/1' }).code, 'unknown-schema');
  assert.equal(validateSession({ schema: 'oahu.preset/1' }).errors[0].code, 'wrong-kind');
});

test('preset: validators never throw on odd input', () => {
  const odd = [undefined, 0, NaN, true, Symbol.iterator, () => 1, new Uint8Array(3),
    { schema: 'oahu.preset/1', traces: [1, 2] }, { schema: 'oahu.preset/1', traces: { C1: null } },
    { schema: 'oahu.preset/1', name: { toString: null } }, { schema: 'oahu.session/1', file: 'x' },
    { schema: 'oahu.session/1', grid: [], paneOf: 'x', frames: { C1: 3 }, view: [0, 1] },
    { schema: 'oahu.session/1', colors: { C1: {} }, file: { size: -1, fingerprint: 'zz' } }];
  for (const v of odd) {
    validatePreset(v);
    validateSession(v);
  }
  // A crafted file with an invalid value nested 100 000 deep: JSON.parse accepts it, and the
  // warning must not overflow the stack while printing the value.
  const deep = '['.repeat(100000) + ']'.repeat(100000);
  const p = validatePreset(JSON.parse(`{"schema":"oahu.preset/1","name":${deep}}`));
  assert.deepEqual([p.ok, paths(p.warnings)], [true, ['name']]);
  const s = validateSession(JSON.parse(`{"schema":"oahu.session/1","view":${deep},"grid":${deep}}`));
  assert.deepEqual([s.ok, paths(s.warnings)], [true, ['grid', 'view']]);
});

test('preset: unknown future fields survive a load and save round trip', () => {
  const file = {
    ...PLAN_EXAMPLE,
    traces: { C1: { color: '#00DBDB', lineWidth: 1.25, dash: 'dot' }, F9: { color: '#E080A0' } },
    markers: { size: 3 },
  };
  const loaded = validatePreset(roundTrip(file)).value;
  assert.deepEqual(loaded, file);
  assert.deepEqual(validatePreset(roundTrip(loaded)).value, loaded);
  // Saving again from the app keeps the unknown fields and the traces not in this notebook.
  const saved = presetFromState(scopeState(), 'ko', { base: loaded });
  assert.deepEqual(saved.markers, { size: 3 });
  assert.equal(saved.traces.C1.dash, 'dot');
  assert.deepEqual(saved.traces.F9, { color: '#E080A0' });
  assert.equal(saved.traces.C1.lineWidth, 1.25, 'base line width kept when the app has none');
  assert.equal(saved.name, 'My lab default');
});

// ---------------------------------------------------------------------------------------------
// Preset from and onto the scope state

test('preset: presetFromState records colours, line widths, layout and language', () => {
  const state = { ...scopeState(), lineWidth: { C2: 2.5 }, grid: { rows: 2, cols: 2 } };
  const p = presetFromState(state, 'ko', { name: 'Bench 3' });
  assert.deepEqual(p, {
    schema: 'oahu.preset/1',
    name: 'Bench 3',
    language: 'ko',
    traces: {
      C1: { color: '#00DBDB', lineWidth: 1, mode: 'line' },
      C2: { color: '#CCCC00', lineWidth: 2.5, mode: 'line' },
      F1: { color: '#FF0080', lineWidth: 1, mode: 'line' },
      TP01: { color: '#336699', lineWidth: 1, mode: 'line' },
    },
    defaultLayout: '2x2',
  });
  assert.deepEqual(validatePreset(roundTrip(p)), { ok: true, errors: [], warnings: [], value: p });
});

test('preset: applyPreset colours only the traces in the file and moves traces off lost panes', () => {
  const state = scopeState();
  const before = JSON.stringify(state);
  const preset = validatePreset({
    schema: 'oahu.preset/1',
    traces: { C1: { color: '#1D966B', lineWidth: 1.5 }, C2: { lineWidth: 3 }, C9: { color: '#008080' } },
    defaultLayout: '2x1',
  }).value;
  const patch = applyPreset(preset, state);
  assert.equal(JSON.stringify(state), before, 'state is not modified');
  assert.deepEqual(patch.color, { C1: '#1D966B', C2: '#CCCC00', F1: '#FF0080', TP01: '#336699' });
  assert.deepEqual(patch.lineWidth, { C1: 1.5, C2: 3 });
  assert.deepEqual(patch.grid, { rows: 2, cols: 1 });
  assert.deepEqual(patch.paneOf, { C1: 0, C2: 1, F1: 1, TP01: 1 });
  assert.equal('grid' in applyPreset(preset, state, { layout: false }), false);
  assert.equal('grid' in applyPreset({ ...preset, defaultLayout: null }, state), false);
});

test('preset: a preset saved on one computer gives the same colours and layout on another', () => {
  const a = { ...scopeState(), grid: { rows: 3, cols: 1 }, paneOf: { C1: 0, C2: 1, F1: 2, TP01: 2 } };
  a.color.C1 = '#5c5bff';
  const text = JSON.stringify(presetFromState(a, 'en', { name: 'lab' }));
  const b = scopeState();
  const loaded = validatePreset(JSON.parse(text));
  assert.ok(loaded.ok);
  const next = { ...b, ...applyPreset(loaded.value, b) };
  assert.deepEqual(next.grid, a.grid);
  assert.deepEqual(next.color, { C1: '#5C5BFF', C2: '#CCCC00', F1: '#FF0080', TP01: '#336699' });
});

// ---------------------------------------------------------------------------------------------
// localStorage

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
}

test('preset: last preset round-trips through storage under "oahu.preset"', () => {
  const s = memoryStorage();
  assert.equal(loadLastPreset(s), null);
  const p = validatePreset(PLAN_EXAMPLE).value;
  assert.equal(saveLastPreset(p, s), true);
  assert.ok(s.map.has(PRESET_STORAGE_KEY));
  assert.deepEqual(loadLastPreset(s), p);
});

test('preset: storage that is missing, blocked, full or corrupt never throws', () => {
  const p = validatePreset(PLAN_EXAMPLE).value;
  if (typeof localStorage === 'undefined') {   // jsc: no localStorage at all
    assert.equal(saveLastPreset(p), false);
    assert.equal(loadLastPreset(), null);
  }
  assert.equal(saveLastPreset(p, null), false);
  assert.equal(loadLastPreset(null), null);
  const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceededError'); } };
  assert.equal(saveLastPreset(p, blocked), false);
  assert.equal(loadLastPreset(blocked), null);
  const s = memoryStorage();
  s.setItem(PRESET_STORAGE_KEY, '{not json');
  assert.equal(loadLastPreset(s), null);
  s.setItem(PRESET_STORAGE_KEY, JSON.stringify({ schema: 'oahu.preset/2' }));
  assert.equal(loadLastPreset(s), null);
});

// ---------------------------------------------------------------------------------------------
// Sessions

const FP = 'a'.repeat(64);
const CAMERA = { 0: { v: 1, target: [0, 0, 0], azimuth: 0.5, polar: 1, viewHeight: 2,
  projection: 'perspective', equalAspect: false, drawMode: 'line' } };
const NOTES = [{ type: 'arrow', from: { t: 0, y: 1 }, to: { t: 1e-3, y: 0 } }, { type: 'text', value: '상 a $\\alpha$' }];

test('preset: sessionFromState and validateSession round-trip', () => {
  const state = { ...scopeState(), lineWidth: { C1: 2 } };
  const s = sessionFromState(state, {
    file: { name: 'run 12.lnb', size: 123456789, fingerprint: FP }, annotations: NOTES, plot3d: CAMERA, version: '0.1.0',
  });
  assert.deepEqual(s, {
    schema: 'oahu.session/2',
    createdWith: 'oahu 0.1.0',
    file: { name: 'run 12.lnb', size: 123456789, fingerprint: FP },
    grid: { rows: 4, cols: 1 },
    paneOf: { C1: 0, C2: 1, F1: 3, TP01: 2 },
    visible: { C1: true, C2: true, F1: false, TP01: true },
    colors: { C1: '#00DBDB', C2: '#CCCC00', F1: '#FF0080', TP01: '#336699' },
    lineWidths: { C1: 2 },
    frames: { C1: { center: 0, perDiv: 0.5 }, C2: { center: -1.5, perDiv: 2 } },
    view: { tStart: -5e-3, tEnd: 5e-3 },
    zeroLevels: null,
    legendCorners: null,
    legendArrangements: null,
    legendFontSize: null,
    decimationNote: null,
    paneFont: null,
    gridDots: null,
    paneTextbox: null,
    annotations: NOTES,
    plot3d: CAMERA,
    windows: null,
    zooms: null,
    aliases: {},
    panes: null,
  });
  assert.deepEqual(validateSession(roundTrip(s)), { ok: true, errors: [], warnings: [], value: s });
});

// ---------------------------------------------------------------------------------------------
// Sessions: R15 own time windows, zoom traces (Zc) and aliases

/** scopeState() with R15 fields: F1 has an own window, Zc1 and Zc2 zoom C2 and F1. */
function zoomState() {
  const s = scopeState();
  const w = (tStart, tEnd) => ({ tStart, tEnd });
  return {
    ...s,
    paneOf: { ...s.paneOf, Zc1: 2, Zc2: -1 },
    visible: { ...s.visible, Zc1: true, Zc2: false },
    color: { ...s.color, Zc1: '#CCCC00', Zc2: '#FF0080' },
    frame: { ...s.frame, Zc1: { center: 0.25, perDiv: 0.1 } },
    lineWidth: { C1: 2, Zc1: 3 },
    alias: { C1: 'Vin', C2: '', F1: '$\\alpha$', TP01: '', Zc1: 'Vin zoom', Zc2: '' },
    window: { F1: w(-1e-3, 1e-3), Zc1: w(1e-4, 2e-4), Zc2: w(-2e-4, 0) },
    homeWindow: { F1: w(-1e-3, 1e-3), Zc1: w(0, 3e-4) },
    zoom: { Zc1: { source: 'C2' }, Zc2: { source: 'F1' } },
  };
}

test('preset: sessions save own windows, zoom traces and aliases, and validate them unchanged', () => {
  const s = sessionFromState(zoomState());
  // Zoom traces appear in no per-trace map, only in zooms.
  for (const key of ['paneOf', 'visible', 'colors', 'lineWidths', 'frames', 'windows', 'aliases']) {
    assert.equal(Object.keys(s[key]).some((n) => n.startsWith('Zc')), false, key);
  }
  assert.deepEqual(s.windows, { F1: { tStart: -1e-3, tEnd: 1e-3 } });
  assert.deepEqual(s.aliases, { C1: 'Vin', C2: '', F1: '$\\alpha$', TP01: '' });
  assert.deepEqual(s.zooms, [
    { name: 'Zc1', source: 'C2', window: { tStart: 1e-4, tEnd: 2e-4 }, home: { tStart: 0, tEnd: 3e-4 }, visible: true,
      frame: { center: 0.25, perDiv: 0.1 }, pane: 2, color: '#CCCC00', alias: 'Vin zoom', lineWidth: 3 },
    // No home window: the window itself; no frame: none written (the source's is used).
    { name: 'Zc2', source: 'F1', window: { tStart: -2e-4, tEnd: 0 }, home: { tStart: -2e-4, tEnd: 0 }, visible: false,
      pane: -1, color: '#FF0080', alias: '' },
  ]);
  assert.deepEqual(validateSession(roundTrip(s)), { ok: true, errors: [], warnings: [], value: s });
  // Restored onto the same file (no zoom traces yet).
  const patch = applySession(validateSession(roundTrip(s)).value, scopeState());
  assert.deepEqual(patch.window, { F1: { tStart: -1e-3, tEnd: 1e-3 } });
  assert.deepEqual(patch.zooms, s.zooms);
  assert.deepEqual(patch.alias, { C1: 'Vin', C2: '', F1: '$\\alpha$', TP01: '' });
  assert.equal(Object.keys(patch.paneOf).some((n) => n.startsWith('Zc')), false);
  // A state from before per-trace windows (no window or zoom): no windows or zooms in the file,
  // so loading it later keeps the Setup.lss windows instead of making every trace follow.
  const plain = sessionFromState(scopeState());
  assert.deepEqual([plain.windows, plain.zooms, plain.aliases], [null, null, {}]);
  assert.equal(applySession(validateSession(roundTrip(plain)).value, scopeState()).window, undefined);
  // zooms are written in numeric order, whatever order the zoom traces were made in.
  const made = zoomState();
  made.zoom = { Zc10: { source: 'C1' }, Zc2: { source: 'F1' }, Zc1: { source: 'C2' } };
  made.window = { Zc10: { tStart: 0, tEnd: 1 }, Zc2: { tStart: 0, tEnd: 2 }, Zc1: { tStart: 0, tEnd: 3 } };
  assert.deepEqual(sessionFromState(made).zooms.map((z) => z.name), ['Zc1', 'Zc2', 'Zc10']);
});

test('preset: a preset entry named like a zoom trace never recolours the zoom trace made here', () => {
  // A notebook may hold a real Zc1.trc, so a preset may have a "Zc1" entry: not this view's Zc1.
  const state = zoomState();
  const preset = validatePreset({
    schema: 'oahu.preset/1', traces: { C1: { color: '#112233' }, Zc1: { color: '#778899', lineWidth: 2 } },
  }).value;
  assert.ok(Object.hasOwn(preset.traces, 'Zc1'));
  const patch = applyPreset(preset, state);
  assert.equal(patch.color.C1, '#112233');
  assert.equal(patch.color.Zc1, '#CCCC00');
  assert.equal(patch.lineWidth.Zc1, 3);
  const onlyZoom = validatePreset({ schema: 'oahu.preset/1', traces: { Zc1: { color: '#778899' } } }).value;
  assert.equal(presetApplies(onlyZoom, state), false);
  // Without a zoom trace of that name (a notebook's own Zc1), the entry applies.
  const own = { ...scopeState(), color: { ...scopeState().color, Zc1: '#00FF00' } };
  assert.equal(applyPreset(onlyZoom, own).color.Zc1, '#778899');
  assert.equal(presetApplies(onlyZoom, own), true);
});

test('preset: a session from before R15 changes no windows, zoom traces or aliases', () => {
  const old = validateSession({ schema: 'oahu.session/1', paneOf: { C1: 1 } });
  assert.deepEqual(old.warnings, []);
  assert.deepEqual([old.value.windows, old.value.zooms, old.value.aliases], [null, null, null]);
  const patch = applySession(old.value, zoomState());
  for (const key of ['window', 'zooms', 'alias', 'homeWindow', 'zoom']) assert.equal(Object.hasOwn(patch, key), false, key);
  // The current zoom traces keep their entries in the maps that are patched.
  assert.equal(patch.paneOf.Zc1, 2);
  assert.equal(patch.paneOf.C1, 1);
});

test('preset: session windows are authoritative for the file\'s non-channel traces only', () => {
  const v = validateSession({
    schema: 'oahu.session/1',
    grid: { rows: 2, cols: 1 },
    windows: { C1: { tStart: 0, tEnd: 1 }, TP01: { tStart: 0, tEnd: 2 }, F9: { tStart: 0, tEnd: 3 }, Zc1: { tStart: 0, tEnd: 4 } },
  }).value;
  const patch = applySession(v, zoomState());
  // C1: channels always follow; F9: not in the file; Zc1: zoom windows come from zooms; F1: not
  // listed, so it follows the global view now. The current zoom traces keep theirs.
  assert.deepEqual(patch.window, {
    Zc1: { tStart: 1e-4, tEnd: 2e-4 }, Zc2: { tStart: -2e-4, tEnd: 0 }, TP01: { tStart: 0, tEnd: 2 },
  });
  assert.deepEqual(applySession(validateSession({ schema: 'oahu.session/1', windows: {} }).value, scopeState()).window, {});
});

test('preset: bad windows, zoom entries and aliases are dropped with warnings', () => {
  const ok = { tStart: 0, tEnd: 1 };
  const r = validateSession({
    schema: 'oahu.session/1',
    windows: { F1: ok, F2: { tStart: 1, tEnd: 1 }, F3: 'x' },
    aliases: { C1: 'a', C2: 5, C3: null, C4: 'x'.repeat(1001), C5: 'x'.repeat(1000) },
    zooms: [
      { name: 'Zc1', source: 'C1', window: ok },
      'Zc2',
      { name: 'Z1', source: 'C1', window: ok },
      { name: 'Zc0', source: 'C1', window: ok },
      { name: 'Zc01', source: 'C1', window: ok },
      { name: 'Zc1', source: 'C2', window: ok },
      { name: 'Zc3', source: 'Zc1', window: ok },
      { name: 'Zc4', source: '', window: ok },
      { name: 'Zc5', source: 'C1', window: { tStart: 2, tEnd: 1 } },
      { name: 'Zc6', source: 'C1', window: ok, home: 'x', visible: 'yes', pane: 256, color: 'red',
        alias: 7, frame: { center: 0, perDiv: -1 }, follow: 'yes', future: [1] },
    ],
  });
  assert.ok(r.ok);
  assert.deepEqual(r.value.windows, { F1: ok });
  assert.deepEqual(r.value.aliases, { C1: 'a', C5: 'x'.repeat(1000) });
  assert.deepEqual(r.value.zooms, [
    { name: 'Zc1', source: 'C1', window: ok, home: ok, visible: true },
    // A source named like a zoom trace may be a notebook trace (applySession checks the file).
    { name: 'Zc3', source: 'Zc1', window: ok, home: ok, visible: true },
    // Bad optional fields are dropped alone; unknown fields are kept for newer versions.
    { name: 'Zc6', source: 'C1', window: ok, home: ok, visible: true, future: [1] },
  ]);
  assert.deepEqual(paths(r.warnings).sort(), ['aliases.C2', 'aliases.C3', 'aliases.C4', 'windows.F2', 'windows.F3',
    'zooms.1', 'zooms.2.name', 'zooms.3.name', 'zooms.4.name', 'zooms.5.name', 'zooms.7.source',
    'zooms.8.window', 'zooms.9.alias', 'zooms.9.color', 'zooms.9.follow', 'zooms.9.frame', 'zooms.9.home', 'zooms.9.pane',
    'zooms.9.visible'].sort());
  // Whole fields of the wrong type.
  const wrong = validateSession({ schema: 'oahu.session/1', windows: [], zooms: {}, aliases: 'a' });
  assert.deepEqual([wrong.value.windows, wrong.value.zooms, wrong.value.aliases], [null, null, null]);
  assert.deepEqual(paths(wrong.warnings).sort(), ['aliases', 'windows', 'zooms']);
  // At most 1000 zoom traces.
  const many = Array.from({ length: 1001 }, (_, i) => ({ name: `Zc${i + 1}`, source: 'C1', window: ok }));
  const capped = validateSession({ schema: 'oahu.session/1', zooms: many });
  assert.equal(capped.value.zooms.length, 1000);
  assert.deepEqual(paths(capped.warnings), ['zooms']);
});
test('preset: sessions keep an FFT\'s own window in Hz exactly, with the units the windows are in', () => {
  // F1 is an FFT here: its own window in Hz (the whole record 0..50 kHz zoomed to 10..20 kHz), and
  // Zc2, a zoom of it, has a window in Hz too. units: the units of the traces known when saved.
  const state = zoomState();
  state.window.F1 = { tStart: 10000.000000000002, tEnd: 20000.5 };
  state.window.Zc2 = { tStart: 12345.678, tEnd: 13456.789 };
  const units = { C1: 's', C2: 's', F1: 'Hz', Zc2: 'Hz' };
  const s = sessionFromState(state, { units });
  assert.deepEqual(s.units, { C1: 's', C2: 's', F1: 'Hz' }, 'the file\'s traces only (a zoom trace has its source\'s)');
  assert.deepEqual(s.windows.F1, { tStart: 10000.000000000002, tEnd: 20000.5 });
  assert.deepEqual(validateSession(roundTrip(s)), { ok: true, errors: [], warnings: [], value: s });
  const patch = applySession(validateSession(roundTrip(s)).value, scopeState());
  assert.deepEqual(patch.window.F1, { tStart: 10000.000000000002, tEnd: 20000.5 }, 'exact');
  assert.deepEqual(patch.zooms.find((z) => z.name === 'Zc2').window, { tStart: 12345.678, tEnd: 13456.789 });
  assert.deepEqual(patch.units, { C1: 's', C2: 's', F1: 'Hz' });
  // Saved again from the restored state: the same session.
  const again = sessionFromState({ ...scopeState(), ...patch, zoom: { Zc1: { source: 'C2' }, Zc2: { source: 'F1' } },
    window: { ...patch.window, Zc1: patch.zooms[0].window, Zc2: patch.zooms[1].window },
    homeWindow: { Zc1: patch.zooms[0].home, Zc2: patch.zooms[1].home } }, { units: patch.units });
  assert.deepEqual([again.windows, again.units, again.zooms[1].window], [s.windows, s.units, s.zooms[1].window]);
  // No unit known, or none given: no units field (sessions of older versions have none either).
  assert.equal(Object.hasOwn(sessionFromState(state), 'units'), false);
  assert.equal(Object.hasOwn(sessionFromState(state, { units: {} }), 'units'), false);
  assert.equal(Object.hasOwn(applySession(validateSession({ schema: 'oahu.session/1' }).value, state), 'units'), false);
  // Only the open file's traces are patched. A bad unit is ignored with a warning and becomes null
  // (no unit said: the scope then takes the trace's windows to be in its own unit, not seconds);
  // null itself is that already (no warning, so the value validates again unchanged).
  const r = validateSession({ schema: 'oahu.session/1', windows: {},
    units: { C1: 'S', F1: ' Hz ', F9: 'Hz', C2: '', C3: 5, C4: 'x'.repeat(49), C5: 'a\u0000b', TP01: 'x'.repeat(48),
      TP02: null, '': 'Hz' } });
  assert.deepEqual(r.value.units, { C1: 'S', F1: ' Hz ', F9: 'Hz', C2: null, C3: null, C4: null, C5: null,
    TP01: 'x'.repeat(48), TP02: null });
  assert.deepEqual(paths(r.warnings).sort(), ['units', 'units.C2', 'units.C3', 'units.C4', 'units.C5']);
  assert.deepEqual(validateSession(roundTrip(r.value)), { ok: true, errors: [], warnings: [], value: r.value }, 'idempotent');
  assert.deepEqual(applySession(r.value, scopeState()).units, { C1: 'S', F1: ' Hz ', C2: null, TP01: 'x'.repeat(48) });
  // A units field that is not an object is ignored as a whole (as a session without units).
  for (const bad of [['Hz'], 'Hz', 5]) {
    const v = validateSession({ schema: 'oahu.session/1', units: bad });
    assert.deepEqual([paths(v.warnings), Object.hasOwn(v.value, 'units')], [['units'], false], JSON.stringify(bad));
  }
  // Saving writes only units (scope.units() gives no null): an entry without one is left out.
  assert.deepEqual(sessionFromState(zoomState(), { units: { C1: 's', C2: null, F1: 'Hz', TP01: 5 } }).units, { C1: 's', F1: 'Hz' });
});

test('preset: a session lists its traces in the notebook\'s order, whatever order they loaded in', () => {
  // Frames, windows and units filled in as the traces loaded (F1 first, then TP01, C2, C1).
  const loaded = { ...scopeState() };
  loaded.frame = { F1: { center: 0, perDiv: 1 }, TP01: { center: 1, perDiv: 2 }, C2: { center: -1.5, perDiv: 2 },
    C1: { center: 0, perDiv: 0.5 } };
  loaded.window = { TP01: { tStart: 0, tEnd: 1 }, F1: { tStart: -1e-3, tEnd: 1e-3 } };
  loaded.alias = { TP01: '', F1: '$\\alpha$', C2: '', C1: 'Vin' };
  loaded.lineWidth = { TP01: 2, C1: 3 };
  loaded.paneOf = { TP01: 2, F1: 3, C1: 0, C2: 1 };
  const names = ['C1', 'C2', 'F1', 'TP01'];
  const units = { TP01: 's', F1: 'Hz', C1: 's' };
  const a = sessionFromState(loaded, { names, units });
  for (const key of ['paneOf', 'frames', 'windows', 'aliases', 'lineWidths', 'units']) {
    const keys = Object.keys(a[key]);
    assert.deepEqual(keys, names.filter((n) => keys.includes(n)), key);
  }
  // The same state with its maps filled in another order: the same file.
  const other = { ...loaded, frame: { C1: loaded.frame.C1, C2: loaded.frame.C2, F1: loaded.frame.F1, TP01: loaded.frame.TP01 },
    window: { F1: loaded.window.F1, TP01: loaded.window.TP01 }, paneOf: { C1: 0, C2: 1, F1: 3, TP01: 2 } };
  assert.equal(JSON.stringify(sessionFromState(other, { names, units: { C1: 's', F1: 'Hz', TP01: 's' } })), JSON.stringify(a));
  // Without names: the order of state.color (the scope fills it in the notebook's order), then
  // other names sorted; zoom traces stay out of the maps.
  const b = sessionFromState({ ...zoomState(), frame: { Zc1: { center: 0, perDiv: 1 }, X9: { center: 0, perDiv: 1 },
    TP01: { center: 0, perDiv: 1 }, A0: { center: 0, perDiv: 1 }, C1: { center: 0, perDiv: 1 } } });
  assert.deepEqual(Object.keys(b.frames), ['C1', 'TP01', 'A0', 'X9']);
  assert.deepEqual(Object.keys(sessionFromState(loaded).frames), ['C1', 'C2', 'F1', 'TP01'], 'state.color order');
});

test('preset: a zoom trace that follows the global view still follows after a session round trip', () => {
  const state = zoomState();
  delete state.window.Zc2; // Zc2 follows state.view
  const s = sessionFromState(state);
  // It saves the view it shows (readers that ignore follow get a fixed window) and follow: true.
  assert.deepEqual(s.zooms.map((z) => [z.name, z.window, z.follow]),
    [['Zc1', { tStart: 1e-4, tEnd: 2e-4 }, undefined], ['Zc2', state.view, true]]);
  assert.equal(Object.hasOwn(s.zooms[0], 'follow'), false);
  const v = validateSession(roundTrip(s));
  assert.deepEqual(v, { ok: true, errors: [], warnings: [], value: s });
  // Restored: window null (no own window: it follows); home null: it had none (the saved home is
  // the view it showed), so a double-click after it gets its own window goes to homeView.
  const patch = applySession(v.value, scopeState());
  assert.deepEqual(patch.zooms.map((z) => [z.name, z.window, z.home]), [
    ['Zc1', { tStart: 1e-4, tEnd: 2e-4 }, { tStart: 0, tEnd: 3e-4 }],
    ['Zc2', null, null],
  ]);
  // One that follows with a home window of its own (Follow ticked after a zoom area) keeps it.
  state.homeWindow.Zc2 = { tStart: -3e-4, tEnd: 0 };
  const kept = applySession(validateSession(roundTrip(sessionFromState(state))).value, scopeState());
  assert.deepEqual(kept.zooms[1].home, { tStart: -3e-4, tEnd: 0 });
  // follow: false is the default and is not written back.
  const fixed = validateSession({ schema: 'oahu.session/1', zooms: [{ name: 'Zc1', source: 'C1', window: state.view, follow: false }] });
  assert.deepEqual([fixed.warnings, Object.hasOwn(fixed.value.zooms[0], 'follow')], [[], false]);
});

test('preset: with zooms, the patch keeps no entries of the current zoom traces (a reused name gets only its new values)', () => {
  const v = validateSession({
    schema: 'oahu.session/1',
    windows: { F1: { tStart: 0, tEnd: 0.5 } },
    aliases: { C1: 'Vin' },
    zooms: [{ name: 'Zc1', source: 'F1', window: { tStart: 0.3, tEnd: 0.4 }, pane: 0 }],
  }).value;
  const patch = applySession(v, zoomState());
  assert.deepEqual(patch.window, { F1: { tStart: 0, tEnd: 0.5 } });
  for (const key of ['paneOf', 'visible', 'color', 'lineWidth', 'frame', 'alias']) {
    assert.equal(Object.keys(patch[key]).some((n) => n.startsWith('Zc')), false, key);
  }
  assert.deepEqual(patch.zooms.map((z) => [z.name, z.source, z.window, z.pane]), [['Zc1', 'F1', { tStart: 0.3, tEnd: 0.4 }, 0]]);
  // The real traces keep theirs (line widths are the session's: none listed, so C1 is 1 px again).
  assert.equal(patch.color.C2, zoomState().color.C2);
  assert.deepEqual(patch.lineWidth, {});
});

test('preset: zoom traces keep their line width and mode through a session; without zooms the current ones keep theirs', () => {
  const state = { ...zoomState(), lineMode: { C2: 'dots', Zc2: 'dots' } };
  const s = validateSession(roundTrip(sessionFromState(state))).value;
  assert.deepEqual(s.lineModes, { C2: 'dots' });
  assert.deepEqual(s.zooms.map((z) => [z.name, z.lineWidth, z.mode]), [['Zc1', 3, undefined], ['Zc2', undefined, 'dots']]);
  const patch = applySession(s, zoomState());
  assert.deepEqual(patch.zooms.map((z) => [z.name, z.lineWidth, z.mode]), [['Zc1', 3, undefined], ['Zc2', undefined, 'dots']]);
  assert.deepEqual(patch.lineWidth, { C1: 2 }, 'zoom styles travel in their entries only');
  // Bad zoom styles are dropped with warnings, the entry is kept.
  const bad = validateSession({ schema: 'oahu.session/1', zooms: [
    { name: 'Zc1', source: 'C2', window: { tStart: 0, tEnd: 1 }, lineWidth: 99, mode: 'dashed' }] });
  assert.deepEqual(paths(bad.warnings).sort(), ['zooms.0.lineWidth', 'zooms.0.mode']);
  assert.equal(bad.value.zooms.length, 1);
  // A session without zooms: the current zoom traces keep their styles, the file's are the session's.
  const noZooms = applySession(validateSession({ schema: 'oahu.session/1', lineWidths: { C2: 2 } }).value, state);
  assert.deepEqual(noZooms.lineWidth, { Zc1: 3, C2: 2 });
  assert.deepEqual(noZooms.lineMode, { Zc2: 'dots' });
});


test('preset: a non-string alias in a session is refused (it used to be applied as is)', () => {
  const v = validateSession({ schema: 'oahu.session/1', aliases: { C1: { trim: 1 }, C2: 'Vout' } });
  assert.deepEqual(paths(v.warnings), ['aliases.C1']);
  const state = { ...scopeState(), alias: { C1: 'Vin', C2: '', F1: '', TP01: '' } };
  const patch = applySession(v.value, state);
  assert.deepEqual(patch.alias, { C1: 'Vin', C2: 'Vout', F1: '', TP01: '' });
  assert.ok(Object.values(patch.alias).every((a) => typeof a === 'string'));
  // Aliases of traces that are not in the file are not restored.
  const other = applySession(validateSession({ schema: 'oahu.session/1', aliases: { C9: 'x' } }).value, state);
  assert.equal(Object.hasOwn(other.alias, 'C9'), false);
  // The session written from a state replaces an alias passed in through base (main.js).
  const s = sessionFromState(state, { base: { aliases: { C1: 7 } } });
  assert.deepEqual(s.aliases, state.alias);
});

test('preset: restored zoom traces need their source in the file and panes of the grid', () => {
  const ok = { tStart: 0, tEnd: 1 };
  const v = validateSession({
    schema: 'oahu.session/1',
    grid: { rows: 2, cols: 1 },
    zooms: [
      { name: 'Zc1', source: 'C2', window: ok, pane: 3 },
      { name: 'Zc2', source: 'C9', window: ok, pane: 0 },       // source not in the file
      { name: 'Zc3', source: 'F1', window: ok, pane: -1 },
      { name: 'Zc4', source: 'C1', window: ok },
      { name: 'Zc5', source: 'C1', window: ok, pane: 1 },       // a real trace of the file is named zc5
    ],
  }).value;
  const state = { ...zoomState(), color: { ...zoomState().color, zc5: '#000000' } };
  const patch = applySession(v, state);
  assert.deepEqual(patch.zooms.map((z) => [z.name, z.pane]), [['Zc1', 1], ['Zc3', -1], ['Zc4', undefined]]);
  assert.equal(Object.hasOwn(patch.zooms[2], 'pane'), false);
  // A zoom trace is never the source of another one, even when the open state has it.
  const fromZoom = validateSession({ schema: 'oahu.session/1', zooms: [{ name: 'Zc9', source: 'Zc1', window: ok }] });
  assert.deepEqual(applySession(fromZoom.value, zoomState()).zooms, []);
  // A notebook trace that is named like a zoom trace (a real Zc1) can be one's source, and it
  // survives a round trip.
  const s0 = scopeState();
  const file = { ...s0, paneOf: { ...s0.paneOf, Zc1: 0 }, visible: { ...s0.visible, Zc1: true },
    color: { ...s0.color, Zc1: '#000000' }, window: {}, homeWindow: {}, zoom: {} };
  const withZoom = { ...file, paneOf: { ...file.paneOf, Zc2: 1 }, visible: { ...file.visible, Zc2: true },
    color: { ...file.color, Zc2: '#00FF00' }, window: { Zc2: { tStart: 0, tEnd: 0.5 } }, zoom: { Zc2: { source: 'Zc1' } } };
  const saved = sessionFromState(withZoom);
  assert.deepEqual(saved.zooms.map((z) => [z.name, z.source]), [['Zc2', 'Zc1']]);
  assert.deepEqual(validateSession(roundTrip(saved)).warnings, []);
  const restored = applySession(validateSession(roundTrip(saved)).value, file);
  assert.deepEqual(restored.zooms.map((z) => [z.name, z.source, z.window]), [['Zc2', 'Zc1', { tStart: 0, tEnd: 0.5 }]]);
  // The patch is a copy.
  patch.zooms[0].window.tStart = 5;
  assert.equal(v.zooms[0].window.tStart, 0);
  // An empty list removes the current zoom traces.
  assert.deepEqual(applySession(validateSession({ schema: 'oahu.session/1', zooms: [] }).value, zoomState()).zooms, []);
});

test('preset: session maps from a file never touch the open zoom traces; presets skip them', () => {
  const v = validateSession({
    schema: 'oahu.session/1', paneOf: { Zc1: 0 }, colors: { Zc1: '#000000' }, frames: { Zc1: { center: 9, perDiv: 9 } },
    aliases: { Zc1: 'x' },
  }).value;
  const state = { ...zoomState() };
  const patch = applySession(v, state);
  assert.equal(patch.paneOf.Zc1, 2);
  assert.equal(patch.color.Zc1, '#CCCC00');
  assert.deepEqual(patch.frame.Zc1, { center: 0.25, perDiv: 0.1 });
  assert.equal(patch.alias.Zc1, 'Vin zoom');
  const p = presetFromState(zoomState(), 'en');
  assert.deepEqual(Object.keys(p.traces).sort(), ['C1', 'C2', 'F1', 'TP01']);
  // A notebook trace that only looks like a zoom name is a real trace (membership is state.zoom).
  const real = { ...scopeState(), color: { ...scopeState().color, Zc7: '#123456' } };
  assert.equal(presetFromState(real, 'en').traces.Zc7.color, '#123456');
  assert.equal(sessionFromState(real).colors.Zc7, '#123456');
});

test('preset: applyPreset leaves zoom traces alone, even one named like a preset entry', () => {
  // A preset grown on a notebook that had a real trace "Zc1" must not recolour this file's zoom
  // trace Zc1 (membership is state.zoom, as in presetFromState).
  const state = zoomState();
  const preset = validatePreset({
    schema: 'oahu.preset/1',
    traces: { C1: { color: '#1D966B' }, Zc1: { color: '#123456', lineWidth: 4 }, Zc2: { lineWidth: 2 } },
  }).value;
  const patch = applyPreset(preset, state);
  assert.equal(patch.color.C1, '#1D966B');
  assert.equal(patch.color.Zc1, '#CCCC00', 'the zoom trace keeps its colour');
  assert.equal(patch.lineWidth.Zc1, 3, 'and its line width');
  assert.equal(Object.hasOwn(patch.lineWidth, 'Zc2'), false);
  // A notebook trace called Zc7 is a real trace: the preset applies to it.
  const real = { ...scopeState(), color: { ...scopeState().color, Zc7: '#000000' } };
  const p2 = validatePreset({ schema: 'oahu.preset/1', traces: { Zc7: { color: '#123456' } } }).value;
  assert.equal(applyPreset(p2, real).color.Zc7, '#123456');
});

test('preset: sessions keep the panes that show zero levels', () => {
  const s = sessionFromState({ ...scopeState(), zeroLevels: [2, 0] });
  assert.deepEqual(s.zeroLevels, [0, 2]);
  assert.deepEqual(validateSession(roundTrip(s)).value.zeroLevels, [0, 2]);
  // Invalid lists are dropped with a warning; duplicates are merged.
  const bad = validateSession({ schema: 'oahu.session/1', zeroLevels: [0, -1] });
  assert.equal(bad.value.zeroLevels, null);
  assert.equal(bad.warnings[0].path, 'zeroLevels');
  assert.deepEqual(validateSession({ schema: 'oahu.session/1', zeroLevels: [3, 1, 3] }).value.zeroLevels, [1, 3]);
  // Restored for the panes the grid has; a session without the field keeps the current ones.
  const v = validateSession({ schema: 'oahu.session/1', grid: { rows: 2, cols: 1 }, zeroLevels: [0, 1, 3] }).value;
  assert.deepEqual(applySession(v, scopeState()).zeroLevels, [0, 1]);
  const none = validateSession({ schema: 'oahu.session/1' }).value;
  assert.equal(Object.hasOwn(applySession(none, scopeState()), 'zeroLevels'), false);
});

test('preset: pane legends: sessions keep their corners and font size, presets their font size', () => {
  // Session: corners by pane index (panes not listed: top right) and the one font size.
  const s = sessionFromState({ ...scopeState(), legendCorners: { 0: 'tl', 2: 'br' }, legendFontSize: 15 });
  assert.deepEqual([s.legendCorners, s.legendFontSize], [{ 0: 'tl', 2: 'br' }, 15]);
  const back = validateSession(roundTrip(s));
  assert.deepEqual([back.value.legendCorners, back.value.legendFontSize, back.warnings], [{ 0: 'tl', 2: 'br' }, 15, []]);
  // Bad entries are dropped with a warning, the rest is kept.
  const bad = validateSession({ schema: 'oahu.session/1', legendCorners: { 0: 'bl', 1: 'middle', x: 'tl', '-1': 'tr' }, legendFontSize: 30 });
  assert.deepEqual(bad.value.legendCorners, { 0: 'bl' });
  assert.equal(bad.value.legendFontSize, null);
  assert.deepEqual(paths(bad.warnings).sort(), ['legendCorners.-1', 'legendCorners.1', 'legendCorners.x', 'legendFontSize']);
  assert.equal(validateSession({ schema: 'oahu.session/1', legendCorners: ['tl'] }).value.legendCorners, null);
  for (const size of [7, 25, 12.5, '12']) {
    assert.equal(validateSession({ schema: 'oahu.session/1', legendFontSize: size }).value.legendFontSize, null, String(size));
  }
  // Restored for the panes the grid has; a session without them keeps the current ones.
  const v = validateSession({ schema: 'oahu.session/1', grid: { rows: 2, cols: 1 }, legendCorners: { 0: 'tl', 3: 'bl' }, legendFontSize: 9 }).value;
  assert.deepEqual([applySession(v, scopeState()).legendCorners, applySession(v, scopeState()).legendFontSize], [{ 0: 'tl' }, 9]);
  const none = applySession(validateSession({ schema: 'oahu.session/1' }).value, scopeState());
  assert.equal(Object.hasOwn(none, 'legendCorners') || Object.hasOwn(none, 'legendFontSize'), false);
  // Preset: the font size only (positions belong to one notebook's panes); written when set.
  const p = presetFromState({ ...scopeState(), legendFontSize: 18 }, 'en');
  assert.equal(p.legendFontSize, 18);
  assert.deepEqual(validatePreset(roundTrip(p)).value, p);
  assert.equal(Object.hasOwn(presetFromState(scopeState(), 'en'), 'legendFontSize'), false);
  assert.equal(applyPreset(p, scopeState()).legendFontSize, 18);
  assert.equal(Object.hasOwn(applyPreset(validatePreset({ schema: 'oahu.preset/1' }).value, scopeState()), 'legendFontSize'), false);
  const odd = validatePreset({ schema: 'oahu.preset/1', legendFontSize: 100 });
  assert.deepEqual([Object.hasOwn(odd.value, 'legendFontSize'), paths(odd.warnings)], [false, ['legendFontSize']]);
  assert.deepEqual(LEGEND_FONT_RANGE, { min: 8, max: 24 });
});

// ---------------------------------------------------------------------------------------------
// Display options (Scope toolbar ▸ Display ▾): the font on the panes and the grid dots' opacity

test('preset: display options: pane font names and grid-dots opacities (display-options.js)', () => {
  assert.deepEqual([...PANE_FONT_NAMES], ['sans', 'latex', 'times']);
  assert.deepEqual([DEFAULT_PANE_FONT, DEFAULT_GRID_DOTS], ['times', 100]);
  assert.deepEqual({ ...GRID_DOTS_RANGE }, { min: 0, max: 100, step: 5 });
  for (const name of PANE_FONT_NAMES) assert.equal(paneFontOf(name), name);
  for (const bad of ['Sans', ' latex', 'serif', 'Times New Roman', '', 0, null, undefined, {}, ['sans'], 'toString']) {
    assert.equal(paneFontOf(bad), null, String(bad));
  }
  for (const ok of [0, 5, 35, 95, 100]) assert.equal(gridDotsOf(ok), ok);
  assert.ok(Object.is(gridDotsOf(-0), 0), '-0 is 0');
  for (const bad of [-5, 105, 3, 2.5, 99.99999, '50', NaN, Infinity, null, undefined, true, [50]]) {
    assert.equal(gridDotsOf(bad), null, String(bad));
  }
  // The scope's setter takes any number: kept within 0..100, rounded to a step of 5.
  assert.deepEqual([12, 12.5, 13, -40, 180, 97.4, 97.5].map(snapGridDots), [10, 15, 15, 0, 100, 95, 100]);
  assert.ok(Object.is(snapGridDots(-1), 0), 'never -0');
  for (const bad of [NaN, Infinity, '50', null, undefined]) assert.equal(snapGridDots(bad), null, String(bad));
});

test('preset: display options in display presets: saved, read back, applied; older presets give the defaults', () => {
  const state = { ...scopeState(), paneFont: 'latex', gridDots: 35 };
  const p = presetFromState(state, 'en', { name: 'lab' });
  assert.deepEqual([p.paneFont, p.gridDots], ['latex', 35]);
  assert.deepEqual(validatePreset(roundTrip(p)), { ok: true, errors: [], warnings: [], value: p });
  const patch = applyPreset(p, scopeState());
  assert.deepEqual([patch.paneFont, patch.gridDots], ['latex', 35]);
  // 0 % (hidden) is a value like any other.
  assert.equal(applyPreset(presetFromState({ ...state, gridDots: 0 }, 'en'), scopeState()).gridDots, 0);
  // Written from the state only: a state without them (a scope view without the font, say) leaves
  // them out, also when the preset in use had them, so that the file says what the panes show.
  const plain = presetFromState(scopeState(), 'en', { base: p });
  assert.equal(Object.hasOwn(plain, 'paneFont') || Object.hasOwn(plain, 'gridDots'), false);
  // A preset saved before they existed gives the defaults.
  const old = validatePreset({ schema: 'oahu.preset/1', traces: { C1: { color: '#1D966B' } } });
  assert.deepEqual(old.warnings, []);
  const reset = applyPreset(old.value, state);
  assert.deepEqual([reset.paneFont, reset.gridDots], ['times', 100]);
  // Invalid values are ignored (the usual note lists them), which gives the defaults too.
  const bad = validatePreset({ schema: 'oahu.preset/1', paneFont: 'Comic Sans', gridDots: 33 });
  assert.deepEqual([bad.ok, paths(bad.warnings), codes(bad.warnings)], [true, ['paneFont', 'gridDots'], ['invalid-value', 'invalid-value']]);
  assert.equal(Object.hasOwn(bad.value, 'paneFont') || Object.hasOwn(bad.value, 'gridDots'), false);
  assert.equal(issueMessage(bad.warnings[1]), 'Ignored an invalid value at gridDots.');
  assert.deepEqual([applyPreset(bad.value, state).paneFont, applyPreset(bad.value, state).gridDots], ['times', 100]);
  for (const v of [-5, 105, 2.5, '50', true, {}]) {
    assert.deepEqual(paths(validatePreset({ schema: 'oahu.preset/1', gridDots: v }).warnings), ['gridDots'], String(v));
  }
  for (const v of ['Times', 'serif', '', 0, ['latex']]) {
    assert.deepEqual(paths(validatePreset({ schema: 'oahu.preset/1', paneFont: v }).warnings), ['paneFont'], String(v));
  }
  // null is "not set": no warning.
  assert.deepEqual(validatePreset({ schema: 'oahu.preset/1', paneFont: null, gridDots: null }).warnings, []);
});

test('preset: a preset applies when its display options differ from the panes\'', () => {
  const state = { color: { C1: '#ffff00' }, lineWidth: {}, paneFont: 'times', gridDots: 100 };
  const applies = (fields) => presetApplies(validatePreset({ schema: 'oahu.preset/1', ...fields }).value, state);
  assert.equal(applies({}), false, 'an older preset on panes with the defaults');
  assert.equal(applies({ paneFont: 'times', gridDots: 100 }), false);
  assert.equal(applies({ gridDots: 50 }), true);
  assert.equal(applies({ paneFont: 'sans' }), true);
  assert.equal(applies({ gridDots: 'x' }), false, 'an ignored value gives the default');
  // On panes that differ from the defaults, an older preset changes them back.
  assert.equal(presetApplies(validatePreset({ schema: 'oahu.preset/1' }).value, { ...state, gridDots: 0 }), true);
  assert.equal(presetApplies(validatePreset({ schema: 'oahu.preset/1' }).value, { ...state, paneFont: 'latex' }), true);
});

test('preset: display options in LNB sessions: saved, read back, restored; older sessions give the defaults', () => {
  const s = sessionFromState({ ...scopeState(), paneFont: 'times', gridDots: 0 }, { version: '0.1.0' });
  assert.deepEqual([s.paneFont, s.gridDots], ['times', 0]);
  const back = validateSession(roundTrip(s));
  assert.deepEqual([back.warnings, back.value], [[], s]);
  const patch = applySession(back.value, scopeState());
  assert.deepEqual([patch.paneFont, patch.gridDots], ['times', 0]);
  // Saved again from the restored state: the same.
  const again = sessionFromState({ ...scopeState(), ...patch }, { version: '0.1.0' });
  assert.deepEqual([again.paneFont, again.gridDots], ['times', 0]);
  // A session saved before they existed restores the defaults.
  const old = validateSession({ schema: 'oahu.session/1', grid: { rows: 2, cols: 1 } });
  assert.deepEqual([old.warnings, old.value.paneFont, old.value.gridDots], [[], null, null]);
  const reset = applySession(old.value, { ...scopeState(), paneFont: 'latex', gridDots: 45 });
  assert.deepEqual([reset.paneFont, reset.gridDots], ['times', 100]);
  // Invalid values: ignored with a warning (the note), the defaults restored.
  const bad = validateSession({ schema: 'oahu.session/1', paneFont: 'LaTeX', gridDots: 101 });
  assert.deepEqual([bad.ok, paths(bad.warnings), bad.value.paneFont, bad.value.gridDots], [true, ['paneFont', 'gridDots'], null, null]);
  const fixed = applySession(bad.value, scopeState());
  assert.deepEqual([fixed.paneFont, fixed.gridDots], ['times', 100]);
});

test('preset: pane textbox options round-trip in both file formats and default for older files', () => {
  assert.deepEqual(DEFAULT_PANE_TEXTBOX, { border: false, background: false, textBorder: true, textBorderWidth: 2 });
  const paneTextbox = { border: true, background: true, textBorder: false, textBorderWidth: 3 };
  const state = { ...scopeState(), paneTextbox };
  const formats = [
    ['oahu.preset/1', presetFromState(state, 'en'), validatePreset, applyPreset],
    ['oahu.session/1', sessionFromState(state), validateSession, applySession],
  ];
  for (const [schema, saved, validate, apply] of formats) {
    const loaded = validate(roundTrip(saved));
    assert.deepEqual(loaded.warnings, []);
    assert.deepEqual(loaded.value.paneTextbox, paneTextbox);
    assert.deepEqual(apply(loaded.value, scopeState()).paneTextbox, paneTextbox);
    assert.deepEqual(apply(validate({ schema }).value, state).paneTextbox, DEFAULT_PANE_TEXTBOX);

    const { textBorderWidth, ...previous } = paneTextbox;
    const older = validate({ schema, paneTextbox: previous });
    assert.deepEqual(older.warnings, []);
    assert.deepEqual(apply(older.value, state).paneTextbox, { ...previous, textBorderWidth: 2 });
    for (const invalidFields of [{ textBorder: 'off' }, { textBorderWidth: 0 }, { textBorderWidth: 5 }, { textBorderWidth: 1.5 }]) {
      const invalid = validate({ schema, paneTextbox: { ...paneTextbox, ...invalidFields } });
      assert.deepEqual(paths(invalid.warnings), ['paneTextbox']);
      assert.deepEqual(apply(invalid.value, state).paneTextbox, DEFAULT_PANE_TEXTBOX);
    }
  }
  const preset = validatePreset({ schema: 'oahu.preset/1', paneTextbox }).value;
  assert.equal(presetApplies(preset, state), false);
  for (const [key, value] of Object.entries(DEFAULT_PANE_TEXTBOX)) {
    assert.equal(presetApplies(preset, { ...state, paneTextbox: { ...paneTextbox, [key]: value } }), true);
  }
});

test('preset: the XY decimation note setting in display presets: saved, read back, applied; older presets show the note', () => {
  assert.equal(DECIMATION_NOTE, true, 'on by default');
  const p = presetFromState({ ...scopeState(), decimationNote: false }, 'en', { name: 'for images' });
  assert.equal(p.decimationNote, false);
  assert.deepEqual(validatePreset(roundTrip(p)), { ok: true, errors: [], warnings: [], value: p });
  assert.equal(applyPreset(p, { ...scopeState(), decimationNote: true }).decimationNote, false);
  assert.equal(applyPreset(presetFromState({ ...scopeState(), decimationNote: true }, 'en'), scopeState()).decimationNote, true);
  // Written from the state only (a state without it leaves it out, also over a base that had it).
  assert.equal(Object.hasOwn(presetFromState(scopeState(), 'en', { base: p }), 'decimationNote'), false);
  // A preset saved before it existed shows the note, as it was made with it.
  const old = validatePreset({ schema: 'oahu.preset/1', traces: { C1: { color: '#1D966B' } } });
  assert.deepEqual([old.warnings, Object.hasOwn(old.value, 'decimationNote')], [[], false]);
  assert.equal(applyPreset(old.value, { ...scopeState(), decimationNote: false }).decimationNote, true);
  // An invalid value is ignored with the usual note, which gives the default too; null is "not set".
  for (const v of ['false', 0, 1, 'off', {}, [false]]) {
    const bad = validatePreset({ schema: 'oahu.preset/1', decimationNote: v });
    assert.deepEqual([bad.ok, paths(bad.warnings), codes(bad.warnings)], [true, ['decimationNote'], ['invalid-value']], String(v));
    assert.equal(Object.hasOwn(bad.value, 'decimationNote'), false);
    assert.equal(applyPreset(bad.value, { ...scopeState(), decimationNote: false }).decimationNote, true);
  }
  assert.equal(issueMessage(validatePreset({ schema: 'oahu.preset/1', decimationNote: 'no' }).warnings[0]),
    'Ignored an invalid value at decimationNote.');
  assert.deepEqual(validatePreset({ schema: 'oahu.preset/1', decimationNote: null }).warnings, []);
  // Prototype-safe: a key named like it inside traces or a pane map is just a name.
  const proto = validatePreset(JSON.parse('{"schema":"oahu.preset/1","__proto__":{"decimationNote":false}}'));
  assert.equal(Object.hasOwn(proto.value, 'decimationNote'), false);
  assert.equal(applyPreset(proto.value, scopeState()).decimationNote, true);
  assert.equal({}.decimationNote, undefined, 'nothing polluted');
});

test('preset: a preset applies when its decimation note setting differs from the panes\'', () => {
  const state = { color: { C1: '#ffff00' }, lineWidth: {}, paneFont: 'times', gridDots: 100, decimationNote: true };
  const applies = (fields, s = state) => presetApplies(validatePreset({ schema: 'oahu.preset/1', ...fields }).value, s);
  assert.equal(applies({}), false, 'an older preset on panes that show the note');
  assert.equal(applies({ decimationNote: true }), false);
  assert.equal(applies({ decimationNote: false }), true);
  assert.equal(applies({ decimationNote: 'no' }), false, 'an ignored value gives the default');
  // On panes without the note, an older preset (or one that shows it) turns it back on.
  assert.equal(applies({}, { ...state, decimationNote: false }), true);
  assert.equal(applies({ decimationNote: true }, { ...state, decimationNote: false }), true);
  assert.equal(applies({ decimationNote: false }, { ...state, decimationNote: false }), false);
  // A state without the field is a state with the default.
  const { decimationNote, ...bare } = state;
  assert.equal(decimationNote, true);
  assert.equal(applies({}, bare), false);
  assert.equal(applies({ decimationNote: false }, bare), true);
});

test('preset: the XY decimation note setting in LNB sessions: saved, read back, restored; older sessions show the note', () => {
  const s = sessionFromState({ ...scopeState(), decimationNote: false }, { version: '0.1.0' });
  assert.equal(s.decimationNote, false);
  const back = validateSession(roundTrip(s));
  assert.deepEqual([back.warnings, back.value], [[], s]);
  const patch = applySession(back.value, { ...scopeState(), decimationNote: true });
  assert.equal(patch.decimationNote, false);
  // Saved again from the restored state: the same.
  assert.equal(sessionFromState({ ...scopeState(), ...patch }, { version: '0.1.0' }).decimationNote, false);
  assert.equal(sessionFromState({ ...scopeState(), decimationNote: true }).decimationNote, true);
  // A session saved before it existed shows the note, as it was drawn then.
  const old = validateSession({ schema: 'oahu.session/1', grid: { rows: 2, cols: 1 } });
  assert.deepEqual([old.warnings, old.value.decimationNote], [[], null]);
  assert.equal(applySession(old.value, { ...scopeState(), decimationNote: false }).decimationNote, true);
  // Invalid: ignored with a warning (the note), the default restored.
  const bad = validateSession({ schema: 'oahu.session/1', decimationNote: 'false' });
  assert.deepEqual([bad.ok, paths(bad.warnings), bad.value.decimationNote], [true, ['decimationNote'], null]);
  assert.equal(applySession(bad.value, { ...scopeState(), decimationNote: false }).decimationNote, true);
  // Prototype-safe.
  const proto = validateSession(JSON.parse('{"schema":"oahu.session/1","__proto__":{"decimationNote":false}}'));
  assert.equal(proto.value.decimationNote, null);
  assert.equal(applySession(proto.value, scopeState()).decimationNote, true);
});

test('preset: pane legend arrangements: in sessions per pane, validated, not in presets', () => {
  // Session: arrangement by pane index next to the corners (panes not listed: one column).
  const s = sessionFromState({ ...scopeState(), legendCorners: { 1: 'bl' }, legendArrangements: { 0: '1xN', 1: '2xN', 3: 'Nx1' } });
  assert.deepEqual([s.legendCorners, s.legendArrangements], [{ 1: 'bl' }, { 0: '1xN', 1: '2xN', 3: 'Nx1' }]);
  const back = validateSession(roundTrip(s));
  assert.deepEqual([back.value.legendArrangements, back.warnings], [{ 0: '1xN', 1: '2xN', 3: 'Nx1' }, []]);
  assert.equal(sessionFromState(scopeState()).legendArrangements, null);
  // Unknown values and bad pane indices are dropped with a warning: that pane gets the default.
  const bad = validateSession({ schema: 'oahu.session/1', legendArrangements: { 0: '2xN', 1: '3xN', 2: 'nx1', x: '1xN', '-1': 'Nx1', 3: 2 } });
  assert.deepEqual(bad.value.legendArrangements, { 0: '2xN' });
  assert.deepEqual(paths(bad.warnings).sort(),
    ['legendArrangements.-1', 'legendArrangements.1', 'legendArrangements.2', 'legendArrangements.3', 'legendArrangements.x']);
  assert.equal(validateSession({ schema: 'oahu.session/1', legendArrangements: ['1xN'] }).value.legendArrangements, null);
  assert.deepEqual(paths(validateSession({ schema: 'oahu.session/1', legendArrangements: 'row' }).warnings), ['legendArrangements']);
  // Restored for the panes the grid has; a session without them keeps the current ones.
  const v = validateSession({ schema: 'oahu.session/1', grid: { rows: 2, cols: 1 }, legendArrangements: { 0: '1xN', 1: '2xN', 3: '1xN' } }).value;
  assert.deepEqual(applySession(v, scopeState()).legendArrangements, { 0: '1xN', 1: '2xN' });
  const none = applySession(validateSession({ schema: 'oahu.session/1' }).value, scopeState());
  assert.equal(Object.hasOwn(none, 'legendArrangements'), false);
  // Not in the display preset.
  const p = presetFromState({ ...scopeState(), legendArrangements: { 0: '1xN' } }, 'en');
  assert.equal(Object.hasOwn(p, 'legendArrangements'), false);
  assert.equal(Object.hasOwn(applyPreset(p, scopeState()), 'legendArrangements'), false);
  assert.deepEqual(LEGEND_ARRANGEMENTS, ['1xN', '2xN', 'Nx1']);
});

test('preset: session unknown fields survive and the base keeps them when saving again', () => {
  const file = { schema: 'oahu.session/1', grid: { rows: 2, cols: 2, kinds: ['yt', 'xyz'] }, cursors: [1, 2],
    file: { name: 'a.lnb', size: 10, fingerprint: FP, mtime: 5 } };
  const v = validateSession(roundTrip(file)).value;
  assert.deepEqual(v.cursors, [1, 2]);
  assert.deepEqual(v.grid, { rows: 2, cols: 2, kinds: ['yt', 'xyz'] });
  assert.equal(v.file.mtime, 5);
  assert.deepEqual(validateSession(roundTrip(v)).value, v);
  const again = sessionFromState(scopeState(), { base: v });
  assert.deepEqual(again.cursors, [1, 2]);
  assert.equal(again.createdWith, 'oahu dev');
  assert.equal(again.file, null);
});

test('preset: saving again with the opened session as base adds its unknown fields and nothing else', () => {
  // main.js saveSession passes the whole session opened on this notebook as base: every field this
  // version knows must come from the state (and the save's own file, annotations, cameras), even
  // when the opened session holds another value or the state writes none (lineModes).
  const w = (tStart, tEnd) => ({ tStart, tEnd });
  const opened = validateSession(roundTrip({
    schema: 'oahu.session/1', createdWith: 'oahu 9.9.9', file: { name: 'other.lnb', size: 5, fingerprint: FP },
    grid: { rows: 2, cols: 2 }, paneOf: { C1: 3 }, visible: { C1: false }, colors: { C1: '#123456' },
    lineWidths: { C1: 3 }, lineModes: { C1: 'dots' }, frames: { C1: { center: 9, perDiv: 9 } }, view: w(1, 2),
    zeroLevels: [1], legendCorners: { 0: 'bl' }, legendArrangements: { 0: '2xN' }, legendFontSize: 20,
    annotations: { schema: 'oahu.annotations/1', items: [] }, plot3d: CAMERA, windows: { F1: w(3, 4) },
    zooms: [{ name: 'Zc1', source: 'C1', window: w(0, 1) }], aliases: { C1: 'old name' }, panes: { 1: { kind: 'xy' } },
    cursors: [{ t: 1e-3 }], futureFlag: true,
  })).value;
  const plainState = { ...scopeState(), window: {}, zoom: {}, paneKind: {} };
  const o = { file: { name: 'run.lnb', size: 10, fingerprint: FP }, annotations: NOTES, plot3d: null };
  const plain = sessionFromState(plainState, o);
  for (const k of Object.keys(plain)) assert.ok(Object.hasOwn(opened, k), `the opened session has ${k}`);
  assert.ok(Object.hasOwn(opened, 'lineModes') && !Object.hasOwn(plain, 'lineModes'), 'a field the state writes none of');
  const again = sessionFromState(plainState, { ...o, base: opened });
  assert.deepEqual(again, { ...plain, cursors: [{ t: 1e-3 }], futureFlag: true });
  // Without an opened session (a new notebook) nothing is added.
  assert.deepEqual(sessionFromState(plainState, { ...o, base: null }), plain);
});

test('preset: a partial or damaged session keeps what is usable', () => {
  const r = validateSession({
    schema: 'oahu.session/1',
    file: { name: 'x.lnb', size: 1.5, fingerprint: 'ABCDEF'.padEnd(64, '0') },
    grid: { rows: 0, cols: 1 },
    paneOf: { C1: 2, C2: -1, C3: 'a', C4: 1.5 },
    visible: { C1: 1, C2: false },
    colors: { C1: '#ABC', C2: 'blue' },
    frames: { C1: { center: 0, perDiv: 0 }, C2: { center: 1, perDiv: 0.2 } },
    view: { tStart: 1, tEnd: 1 },
  });
  assert.ok(r.ok);
  const v = r.value;
  assert.deepEqual(v.file, { name: 'x.lnb', size: null, fingerprint: 'abcdef'.padEnd(64, '0') });
  assert.equal(v.grid, null);
  assert.deepEqual(v.paneOf, { C1: 2, C2: -1 });
  assert.deepEqual(v.visible, { C2: false });
  assert.deepEqual(v.colors, { C1: '#AABBCC' });
  assert.deepEqual(v.frames, { C2: { center: 1, perDiv: 0.2 } });
  assert.equal(v.view, null);
  assert.deepEqual([v.annotations, v.plot3d, v.createdWith], [null, null, null]);
  assert.deepEqual(paths(r.warnings).sort(), ['colors.C2', 'file.size', 'frames.C1', 'grid', 'paneOf.C3',
    'paneOf.C4', 'view', 'visible.C1'].sort());
  const empty = validateSession({ schema: 'oahu.session/1' });
  assert.deepEqual(empty.warnings, []);
  assert.deepEqual([empty.value.file, empty.value.grid, empty.value.paneOf], [null, null, {}]);
});

test('preset: applySession restores onto the open file only and respects the grid', () => {
  const state = scopeState();
  const before = JSON.stringify(state);
  const session = validateSession({
    schema: 'oahu.session/1',
    grid: { rows: 2, cols: 1 },
    paneOf: { C1: 1, F1: 3, Z9: 0 },
    visible: { F1: true, Z9: true },
    colors: { C2: '#000000', Z9: '#111111' },
    frames: { F1: { center: 2, perDiv: 1 } },
    view: { tStart: 0, tEnd: 1e-6 },
  }).value;
  const patch = applySession(session, state);
  assert.equal(JSON.stringify(state), before, 'state is not modified');
  assert.deepEqual(patch.grid, { rows: 2, cols: 1 });
  assert.deepEqual(patch.paneOf, { C1: 1, C2: 1, F1: 1, TP01: 1 });
  assert.deepEqual(patch.visible, { C1: true, C2: true, F1: true, TP01: true });
  assert.equal(patch.color.C2, '#000000');
  assert.equal('Z9' in patch.color || 'Z9' in patch.paneOf || 'Z9' in patch.visible, false);
  assert.deepEqual(patch.frame.F1, { center: 2, perDiv: 1 });
  assert.deepEqual(patch.frame.C1, { center: 0, perDiv: 0.5 });
  assert.deepEqual(patch.view, { tStart: 0, tEnd: 1e-6 });
  const bare = applySession(validateSession({ schema: 'oahu.session/1' }).value, state);
  assert.equal('grid' in bare || 'view' in bare, false);
  assert.deepEqual(bare.paneOf, state.paneOf);
});

test('preset: a session keeps the chosen panes and pane types a smaller layout hid', () => {
  // A 4x1 layout made 2x1: C2 and F1 were moved from panes 2 and 3, the XY type of pane 3 set
  // aside; the zoom trace Zc1 on pane 0 was chosen for pane 2.
  const state = { ...scopeState(), grid: { rows: 2, cols: 1 }, paneOf: { C1: 0, C2: 1, F1: 1, TP01: 1, Zc1: 0 },
    color: { ...scopeState().color, Zc1: '#000000' }, window: { Zc1: { tStart: 0, tEnd: 1e-3 } }, homeWindow: {},
    zoom: { Zc1: { source: 'C1' } }, paneKind: {} };
  const chosen = { C1: 0, C2: 2, F1: 3, TP01: 1, Zc1: 2 };
  const aside = { 3: { kind: 'xy', x: 'C1', y: 'C2' } };
  const saved = sessionFromState(state, { chosen, aside });
  assert.deepEqual(saved.chosenPanes, { C2: 2, F1: 3 }, 'only those not on their chosen pane');
  assert.equal(saved.zooms[0].chosen, 2);
  assert.deepEqual(saved.panesAside, aside);
  const v = validateSession(roundTrip(saved));
  assert.equal(v.warnings.length, 0);
  assert.deepEqual(v.value.chosenPanes, { C2: 2, F1: 3 });
  assert.deepEqual(v.value.panesAside, aside);
  const patch = applySession(v.value, state);
  assert.deepEqual(patch.chosenPane, { C1: 0, C2: 2, F1: 3, TP01: 1 }, 'its pane where none was chosen');
  assert.equal(patch.zooms[0].chosen, 2);
  assert.deepEqual(patch.paneKindsAside, aside);
  // Kinds set aside for panes the grid has are no longer aside; names not in the file go.
  const in4 = applySession(validateSession({ ...roundTrip(saved), grid: { rows: 4, cols: 1 },
    panesAside: { 3: aside[3], 5: { kind: 'xy', x: 'C9', y: 'F1' } } }).value, state);
  assert.deepEqual(in4.paneKindsAside, { 5: { kind: 'xy', x: null, y: 'F1' } });
  // Every trace on its chosen pane: an empty chosenPanes, still written (it places by paneOf).
  const same = sessionFromState(state, { chosen: { ...state.paneOf } });
  assert.deepEqual(same.chosenPanes, {});
  assert.equal('panesAside' in same, false);
  assert.deepEqual(applySession(validateSession(roundTrip(same)).value, state).chosenPane,
    { C1: 0, C2: 1, F1: 1, TP01: 1 });
  // A session saved before them has neither: the scope keeps the choices it has.
  const old = sessionFromState(state);
  assert.equal('chosenPanes' in old || 'panesAside' in old || 'chosen' in old.zooms[0], false);
  const oldPatch = applySession(validateSession(roundTrip(old)).value, state);
  assert.equal('chosenPane' in oldPatch || 'paneKindsAside' in oldPatch, false);
  // Bad entries are dropped with a warning, the rest kept.
  const bad = validateSession({ schema: 'oahu.session/1', chosenPanes: { C1: 1.5, C2: 300, F1: -1, TP01: '2' },
    panesAside: { 2: { kind: 'polar' }, 4: { kind: 'xyz', x: 't', y: 't', z: 'C1' } } });
  assert.deepEqual(bad.value.chosenPanes, { F1: -1 });
  assert.deepEqual(bad.value.panesAside, { 4: { kind: 'xyz', x: 't', y: null, z: 'C1' } });
  assert.deepEqual(paths(bad.warnings).sort(), ['chosenPanes.C1', 'chosenPanes.C2', 'chosenPanes.TP01',
    'panesAside.2.kind', 'panesAside.4.y']);
});

test('preset: sessionMatchesFile decides by fingerprint, then size', () => {
  const s = (file) => validateSession({ schema: 'oahu.session/1', file }).value;
  const saved = s({ name: 'a.lnb', size: 100, fingerprint: FP });
  assert.equal(sessionMatchesFile(saved, { name: 'a.lnb', size: 100, fingerprint: FP }), 'match');
  assert.equal(sessionMatchesFile(saved, { name: 'renamed.lnb', size: 100, fingerprint: FP.toUpperCase() }), 'match');
  assert.equal(sessionMatchesFile(saved, { name: 'a.lnb', size: 100, fingerprint: 'b'.repeat(64) }), 'different');
  assert.equal(sessionMatchesFile(saved, { name: 'a.lnb', size: 101 }), 'different');
  assert.equal(sessionMatchesFile(saved, { name: 'a.lnb', size: 100 }), 'unknown');
  assert.equal(sessionMatchesFile(saved, null), 'unknown');
  assert.equal(sessionMatchesFile(s(undefined), { name: 'a.lnb', size: 100, fingerprint: FP }), 'unknown');
  assert.equal(sessionMatchesFile(s({ name: 'a.lnb', size: 100 }), { size: 100, fingerprint: FP }), 'unknown');
});

test('preset: sessionMatchMessage names the saved file only when the session records one', () => {
  const s = (file) => validateSession({ schema: 'oahu.session/1', file }).value;
  assert.equal(sessionMatchMessage('match', s({ name: 'a.lnb' })), null);
  assert.equal(sessionMatchMessage('different', s({ name: 'run 12.lnb', size: 5 })),
    'This LNB session was saved for a different file. Only traces with the same names are restored. It was saved for run 12.lnb.');
  // A session of loose .trc files saved by an earlier version, or of files that could not be read,
  // has no file, and a damaged one may have no valid name:
  // no "{name}" or "null" may reach the user.
  for (const session of [s(undefined), s({ name: 7, size: 5 })]) {
    for (const match of ['different', 'unknown']) {
      const text = sessionMatchMessage(match, session);
      assert.ok(text && !/\{name\}|null|undefined/.test(text), text);
    }
  }
  const ko = (key, vars) => I18N.ko[key].replace(/\{(\w+)\}/g, (m, k) => vars?.[k] ?? m);
  assert.equal(sessionMatchMessage('unknown', s({ name: '실험 1.lnb' }), ko),
    '이 LNB 세션이 지금 연 파일의 것인지 확인할 수 없습니다. 저장한 파일: 실험 1.lnb');
});

// ---------------------------------------------------------------------------------------------
// SHA-256 and fingerprints

test('preset: sha256 matches the FIPS 180-2 vectors and padding boundaries', () => {
  const d = (s) => hex(sha256(typeof s === 'string' ? ascii(s) : s));
  assert.equal(d(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(d('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(d('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  assert.equal(d('abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu'),
    'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1');
  assert.equal(d(new Uint8Array(1000000).fill(0x61)),
    'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  // Lengths around the 56-byte padding boundary (expected values from Python hashlib).
  const vectors = {
    55: '9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318',
    56: 'b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a',
    63: '7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34',
    64: 'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb',
    65: '635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0',
    119: '31eba51c313a5c08226adf18d4a359cfdfd8d2e816b13f4af952f7ea6584dcfb',
    120: '2f3d335432c70b580af0e8e1b3674a7c020d683aa5f73aaaedfdc55af904c21c',
  };
  for (const [n, want] of Object.entries(vectors)) assert.equal(d(new Uint8Array(Number(n)).fill(0x61)), want, `a*${n}`);
  // A view with an odd byteOffset into a larger buffer.
  const big = new Uint8Array(200).fill(0x7a);
  big.set(ascii('abc'), 77);
  assert.equal(d(big.subarray(77, 80)), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

// Synthetic file content, computable at any offset (also above 4 GiB) without storing the file.
const byteAt = (off) => (off % 251 + Math.floor(off / 65536)) & 255;

/** ByteSource over virtual content that logs every read. */
function virtualSource(size) {
  const reads = [];
  return {
    size,
    reads,
    async read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > size) throw new RangeError('out of range');
      reads.push([offset, length]);
      const out = new Uint8Array(length);
      for (let i = 0; i < length; i++) out[i] = byteAt(offset + i);
      return out;
    },
  };
}

// Expected digests from Python: sha256(size as <Q || head || tail), same synthetic content.
const FINGERPRINTS = {
  0: 'af5570f5a1810b7af78caf4bc70a660f0df51e42baf91d4de5b2328de0e83dfc',
  10: '77d4328a3ec8f13a0f5ec1a3b3eab55c7bbd6664ae2ee597b366d287b8b8212e',
  1048576: '02c6dfc551b39ca7123ed87b14ec15091b616490b7289939f4bd1615e6fa73c3',
  1048577: 'b336fcb26b23867e61004aa72da2f27bcc5094278da76f92112279c99132cb52',
  1572864: '6fa50c3f4fb527d56fc9b9839a87fc09850023b772ca64c9cf76c37505f1e19d',
  2097152: '35e5f0f5ea0fb18bd212213b4282c9e3134a570b3342b1661e844fa946169e4a',
  3145733: '97b47e1cd66e07811822cd2ae9eb96920413d9ac1145e588045ba77ede0b6287',
};

test('preset: fileFingerprint over a ByteSource matches independent digests at size boundaries', async () => {
  assert.equal(FINGERPRINT_EDGE, MiB);
  for (const [size, want] of Object.entries(FINGERPRINTS)) {
    const src = virtualSource(Number(size));
    assert.equal(await fileFingerprint(src), want, `size ${size}`);
    const total = src.reads.reduce((a, [, n]) => a + n, 0);
    assert.equal(total, Math.min(Number(size), 2 * MiB), `bytes read for size ${size}`);
  }
});

test('preset: fileFingerprint of a 5 GiB file reads only its two 1 MiB ends', async () => {
  const size = 5 * 1024 ** 3 + 3;
  const src = virtualSource(size);
  assert.equal(await fileFingerprint(src), '1f1e6e624a9771cf02a90bc82ace052503496949392b8deaa1956a1b7da8f45c');
  assert.deepEqual(src.reads, [[0, MiB], [size - MiB, MiB]]);
});

test('preset: fileFingerprint accepts a Blob (sliced reads) and rejects short reads', async () => {
  const size = 3 * MiB + 5;
  const slices = [];
  const blob = {
    size,
    slice(start, end) {
      slices.push([start, end]);
      return { async arrayBuffer() { return (await virtualSource(size).read(start, end - start)).buffer; } };
    },
  };
  assert.equal(await fileFingerprint(blob), FINGERPRINTS[size]);
  assert.deepEqual(slices, [[0, MiB], [size - MiB, size]]);
  const short = { size: 100, async read(o, n) { return new Uint8Array(n - 1); } };
  await assert.rejects(() => fileFingerprint(short), /short read/);
  await assert.rejects(() => fileFingerprint({ size: -1, read: async () => new Uint8Array(0) }), /invalid size/);
});

// ---------------------------------------------------------------------------------------------
// Files

const fakeFile = (text, size = text.length) => ({ name: 'x.json', size, text: async () => text });

test('preset: readJsonFile parses JSON (with a BOM) and reports too-large, read-failed, not-json', async () => {
  const good = await readJsonFile(fakeFile('\uFEFF{"schema":"oahu.preset/1"}'));
  assert.deepEqual(good, { ok: true, errors: [], value: { schema: 'oahu.preset/1' } });
  let called = false;
  const huge = { size: 1.2e9, text: async () => { called = true; return ''; } };
  const big = await readJsonFile(huge);
  assert.deepEqual([big.ok, codes(big.errors), big.errors[0].value, called], [false, ['too-large'], '1200000000', false]);
  assert.deepEqual(codes((await readJsonFile(fakeFile('{}'), { maxBytes: 1 })).errors), ['too-large']);
  const broken = { size: 10, text: async () => { throw new Error('NotReadableError'); } };
  assert.deepEqual(codes((await readJsonFile(broken)).errors), ['read-failed']);
  const notJson = await readJsonFile(fakeFile('{"schema": oahu}'));
  assert.deepEqual([notJson.ok, codes(notJson.errors), notJson.value], [false, ['not-json'], null]);
  // Not a file at all: a read failure, not "too large (undefined bytes)".
  for (const bad of [null, undefined, {}, { size: NaN, text: async () => '{}' }]) {
    assert.deepEqual(codes((await readJsonFile(bad)).errors), ['read-failed']);
  }
});

test('preset: download file names follow name.preset.json and name.oahu.json', () => {
  assert.equal(presetFileName('My lab default'), 'My lab default.preset.json');
  assert.equal(presetFileName('a/b:c?'), 'a_b_c_.preset.json');
  assert.equal(presetFileName(''), 'oahu.preset.json');
  assert.equal(presetFileName('실험실 기본'), '실험실 기본.preset.json');
  assert.equal(sessionFileName('run 12.lnb'), 'run 12.oahu.json');
  assert.equal(sessionFileName('C1.TRC'), 'C1.oahu.json');
  assert.equal(sessionFileName(null), 'oahu.oahu.json');
  // Save ▸ Image: named after the notebook (or the first .trc file).
  assert.equal(imageFileName('Run--00007.lnb'), 'Run--00007.png');
  assert.equal(imageFileName('C1.TRC'), 'C1.png');
  assert.equal(imageFileName('a:b.lnb'), 'a_b.png');
  assert.equal(imageFileName(''), 'oahu.png');
  // Long names are cut to 100 code points before trimming: no half emoji, no "..preset.json".
  const a99 = 'a'.repeat(99);
  assert.equal(presetFileName(`${a99}. b`), `${a99}.preset.json`);
  assert.equal(presetFileName(`${a99}\u{1F600}x`), `${a99}\u{1F600}.preset.json`);
});

test('preset: downloadJson refuses to run without a page (jsc)', () => {
  if (typeof document !== 'undefined') return;   // in a browser it would start a real download
  assert.throws(() => downloadJson({}, 'x.json'), /browser page/);
});

test('preset: a stored preset whose fields all fail validation applies nothing', () => {
  const state = { color: { C1: '#ffff00', C2: '#ff00ff' }, lineWidth: {} };
  const broken = validatePreset({ schema: 'oahu.preset/1', language: 'xx', defaultLayout: '99x99', traces: 5 }).value;
  assert.equal(presetApplies(broken, state), false);
  // Traces of another file only: nothing to apply here either.
  const other = validatePreset({ schema: 'oahu.preset/1', traces: { F9: { color: '#00ff00' } } }).value;
  assert.equal(presetApplies(other, state), false);
  assert.equal(presetApplies(validatePreset({ schema: 'oahu.preset/1', traces: { C2: { lineWidth: 2 } } }).value, state), true);
  assert.equal(presetApplies(validatePreset({ schema: 'oahu.preset/1', defaultLayout: '2x2' }).value, state), true);
  assert.equal(presetApplies(validatePreset({ schema: 'oahu.preset/1', legendFontSize: 14 }).value, state), true);
});

test('sessions accept version 1 and write version 2 for measurement and Fc state', () => {
  const old = validateSession({ schema: 'oahu.session/1', measure: { version: 1, show: false, slots: [] } });
  assert.equal(old.ok, true);
  assert.equal(old.value.measure.show, false);
  assert.equal(old.value.schema, 'oahu.session/2');
  const saved = sessionFromState({ ...scopeState(), fc: {} }, { base: old.value });
  assert.equal(saved.schema, 'oahu.session/2');
  const restored = validateSession(roundTrip(saved)).value;
  assert.equal(restored.measure.show, false);
  assert.deepEqual(restored.fcs.defs, []);
  assert.equal(validateSession({ schema: 'oahu.session/3' }).errors[0].code, 'newer-version');
});

test('session validates and saves the optional measurement field, including a base round trip', () => {
  const schema = 'oahu.session/1';
  const measure = { version: 1, show: true, stats: false, profile: 'wavesurfer', slots: [
    { slot: 'P4', param: 'thd', source: 'C4', range: { mode: 'record' }, thd: { frequency: 50 } },
    { slot: 'P2', param: 'peakToPeak', source: 'Zc1', range: { mode: 'fixed', tStart: -0.001, tEnd: 0.001, unit: ' s ' } },
    { slot: 'P3', param: 'mean', engine: 'Mean', source: 'c2', segment: 1, guess: true },
  ] };
  const good = validateSession({ schema, measure });
  assert.ok(good.ok && !good.warnings.length);
  const saved = good.value.measure;
  assert.deepEqual(saved.slots.map((s) => s.slot), ['P2', 'P3', 'P4']);
  assert.equal(saved.slots[0].range.unit, 's');
  assert.equal(saved.slots[2].thd.window, 'hann');
  assert.equal(saved.profile, 'wavesurfer');
  const invalid = validateSession({ schema, measure: { ...measure, profile: 'unknown' } });
  assert.ok(!Object.hasOwn(invalid.value.measure, 'profile'));
  assert.deepEqual(paths(invalid.warnings), ['measure.profile']);
  assert.ok(!Object.hasOwn(validateSession({ schema }).value, 'measure'));
  const bad = validateSession({ schema, measure: 5 });
  assert.deepEqual(paths(bad.warnings), ['measure']);
  assert.ok(!Object.hasOwn(bad.value, 'measure'));
  assert.deepEqual(validateSession(roundTrip(sessionFromState(scopeState(), { measure }))).value.measure, saved);
  assert.deepEqual(sessionFromState(scopeState(), { base: good.value }).measure, saved);
  assert.ok(!Object.hasOwn(applySession(good.value, scopeState()), 'measure'));
});

test('preset measures only visibility and statistics, and applies them only when opened explicitly', () => {
  const state = scopeState();
  const measureTable = { show: false, stats: true };
  const p = validatePreset({ schema: 'oahu.preset/1', measureTable: { ...measureTable, slots: [], profile: 'hdo' } }).value;
  assert.deepEqual(p.measureTable, measureTable);
  assert.equal(presetApplies(p, state), false);
  assert.ok(!Object.hasOwn(applyPreset(p, state), 'measureTable'));
  assert.deepEqual(applyPreset(p, state, { measure: true }).measureTable, measureTable);
  const next = { show: true, stats: false };
  assert.deepEqual(presetFromState(state, 'en', { base: p, measureTable: next }).measureTable, next);
  assert.deepEqual(presetFromState(state, 'en', { base: p }).measureTable, measureTable);
});

test('preset and session notebook maps omit live functions while preserving real Fc-shaped names', () => {
  const window = { tStart: 0, tEnd: 1 };
  const frame = { center: 2, perDiv: 0.5 };
  const state = { ...scopeState(), fc: { Fc1: { name: 'Fc1', op: 'absolute', sources: ['C1'], params: {} } },
    zoom: { Zc1: { source: 'Fc1' } }, window: { Fc1: window, Zc1: window },
    alias: { Fc1: 'Computed', Fc2: 'Saved' }, lineWidth: { Fc1: 3 }, lineMode: { Fc1: 'dots' } };
  Object.assign(state.color, { Fc1: '#112233', Fc2: '#223344', Zc1: '#112233' });
  Object.assign(state.paneOf, { Fc1: 3, Fc2: 1, Zc1: 2 });
  Object.assign(state.visible, { Fc1: false, Fc2: true, Zc1: true });
  state.frame.Fc1 = frame;
  const remembered = { schema: 'oahu.preset/1', traces: { Fc1: { color: '#FFFFFF', lineWidth: 2 } } };
  const preset = presetFromState(state, 'en');
  assert.equal(preset.traces.Fc1, undefined);
  assert.equal(preset.traces.Zc1, undefined);
  assert.equal(preset.traces.Fc2.color, '#223344');
  assert.equal(presetApplies(remembered, state), false);
  assert.equal(applyPreset(remembered, state).color.Fc1, '#112233');
  assert.equal(applyPreset(remembered, state).lineWidth.Fc1, 3);

  const session = sessionFromState(state, { units: { Fc1: 'Hz', Fc2: 's' } });
  for (const map of ['aliases', 'colors', 'frames', 'paneOf', 'visible', 'lineWidths', 'lineModes', 'windows']) {
    assert.equal(Object.hasOwn(session[map] ?? {}, 'Fc1'), false, map);
  }
  assert.deepEqual(session.units, { Fc1: 'Hz', Fc2: 's' });
  assert.equal(session.colors.Fc2, '#223344');
  assert.equal(session.zooms[0].source, 'Fc1');
  for (const zooms of [session.zooms, null]) {
    const patch = applySession({ ...session, grid: { rows: 2, cols: 1 }, zooms,
      colors: { Fc1: '#888888' }, panes: { 0: { kind: 'xy', x: 'Fc1', y: 'Zc1' } },
    }, state);
    assert.equal(patch.color.Fc1, '#112233');
    assert.equal(patch.paneOf.Fc1, 1);
    assert.equal(patch.visible.Fc1, false);
    assert.equal(patch.alias.Fc1, 'Computed');
    assert.equal(patch.lineWidth.Fc1, 3);
    assert.equal(patch.lineMode.Fc1, 'dots');
    assert.deepEqual(patch.frame.Fc1, frame);
    assert.deepEqual(patch.window.Fc1, window);
    assert.deepEqual(patch.paneKind[0], { kind: 'xy', x: null, y: null });
    if (zooms) assert.deepEqual(patch.zooms, []);
  }
});

test('preset keeps notebook trace styles from its base when live traces reuse their names', () => {
  const base = { schema: 'oahu.preset/1', traces: { Fc1: { color: '#AB1234' }, Zc1: { color: '#CD1234' } } };
  const state = { ...scopeState(), fc: { Fc1: { op: 'absolute', sources: ['C1'] } },
    zoom: { Zc1: { source: 'C1' } } };
  Object.assign(state.color, { Fc1: '#112233', Zc1: '#223344' });
  const saved = presetFromState(state, 'en', { base });
  assert.deepEqual(saved.traces.Fc1, base.traces.Fc1);
  assert.deepEqual(saved.traces.Zc1, base.traces.Zc1);
  const next = scopeState();
  Object.assign(next.color, { Fc1: '#334455', Zc1: '#445566' });
  assert.equal(applyPreset(saved, next).color.Fc1, '#AB1234');
  assert.equal(applyPreset(saved, next).color.Zc1, '#CD1234');
});

test('session application keeps a live Fc zoom source when saved zooms replace the other zooms', () => {
  const state = scopeState();
  const window = { tStart: 0, tEnd: 2 };
  state.fc = { Fc1: { name: 'Fc1', op: 'absolute', sources: ['Zc1'], params: {} } };
  state.zoom = { Zc1: { source: 'C1' }, Zc2: { source: 'C2' } };
  state.window = { Zc1: window, Zc2: window };
  state.color.Zc1 = '#112233';
  state.color.Zc2 = '#223344';
  const replacement = { ...state, zoom: { Zc1: { source: 'C2' } } };
  const patch = applySession(sessionFromState(replacement), state);
  assert.deepEqual(patch.zooms, []);
  assert.equal(patch.color.Zc1, '#112233');
  assert.equal(patch.color.Zc2, undefined);
  assert.deepEqual(patch.window.Zc1, window);
});

test('ERes sessions restore recipes, display fields and Fc-backed zooms on the matching notebook', async () => {
  const state = scopeState();
  const window = { tStart: -1, tEnd: 3 };
  state.fc = {
    Fc2: { name: 'Fc2', op: 'eres', sources: ['Zc1'], params: { bits: 1, model: 'gaussian-v1' } },
    Fc1: { name: 'Fc1', op: 'eres', sources: ['C1'], params: {} },
  };
  state.zoom = { Zc1: { source: 'Fc1' } };
  Object.assign(state.color, { Fc1: '#112233', Fc2: '#223344', Zc1: '#334455' });
  Object.assign(state.paneOf, { Fc1: 1, Fc2: 0, Zc1: 0 });
  state.window = { Fc1: window, Zc1: window };
  state.alias = { Fc1: 'Invented filter' };
  state.lineWidth = { Fc1: 3 };
  state.lineMode = { Fc1: 'dots' };
  state.paneKind = { 0: { kind: 'xy', x: 'C1', y: 'Zc1' } };
  const file = { name: 'Synthetic-ERes.lnb', size: 200, fingerprint: 'a'.repeat(64) };
  const saved = sessionFromState(state, { file, chosen: { Fc1: 3 } });
  assert.equal(saved.schema, 'oahu.session/2');
  assert.equal(saved.fcs.defs[1].params.model, 'noise-matched-v2');
  assert.equal(saved.fcs.defs[1].params.bits, 0.5);
  assert.equal(saved.fcs.defs[0].params.model, 'gaussian-v1');
  assert.equal(saved.colors.Fc1, undefined);
  assert.equal(presetFromState(state).traces.Fc1, undefined);
  assert.equal(presetFromState(state).fcs, undefined);
  assert.equal(presetFromState(state, 'en', { base: { fcs: saved.fcs } }).fcs, undefined);

  const legacy = roundTrip(saved);
  delete legacy.fcs.defs[1].params.model;
  const session = validateSession(legacy).value;
  const received = [];
  const readMeta = (name) => {
    received.push(name);
    return { count: 200, dt: 1, t0: -2, hUnit: 's', vUnit: 'V' };
  };
  const notebook = scopeState();
  const same = await prepareSessionFcs(session, notebook, { match: sessionMatchesFile(session, file), readMeta });
  assert.deepEqual(received, ['C1']);
  assert.deepEqual(same.warnings, []);
  assert.deepEqual(same.order, ['Fc1', 'Zc1', 'Fc2']);
  const patch = applySession(session, notebook, { fcRestore: same });
  const [first, second] = patch.fcs;
  assert.deepEqual(first.params, { bits: 0.5, model: 'gaussian-v1' });
  assert.deepEqual(second.params, { bits: 1, model: 'gaussian-v1' });
  assert.equal(first.color, '#112233');
  assert.deepEqual(first.window, window);
  assert.equal(first.lineWidth, 3);
  assert.equal(first.mode, 'dots');
  assert.equal(first.alias, 'Invented filter');
  assert.equal(first.chosen, 3);
  assert.equal(patch.zooms[0].source, 'Fc1');
  assert.equal(patch.paneKind[0].y, 'Zc1');

  const different = await prepareSessionFcs(session, state, { match: 'different', readMeta });
  const differentPatch = applySession(session, state, { fcRestore: different });
  assert.deepEqual(received, ['C1']);
  assert.deepEqual(different.warnings.map(({ key }) => key), ['fc.session-notebook']);
  assert.deepEqual([...different.skipped].sort(), ['Fc1', 'Fc2', 'Zc1']);
  assert.deepEqual(differentPatch.fcs, []);
  assert.deepEqual(differentPatch.zooms, []);
  assert.equal(differentPatch.color.Fc1, undefined);
  const old = validateSession({ schema: 'oahu.session/1' }).value;
  const without = await prepareSessionFcs(old, state, { match: 'match', readMeta });
  assert.deepEqual(applySession(old, state, { fcRestore: without }).fcs, []);
  assert.deepEqual(without.warnings, []);
});

test('ERes session recipes never bind a colliding zoom alias to a notebook trace', async () => {
  const notebook = scopeState();
  notebook.color.Zc1 = '#112233';
  const window = { tStart: 0, tEnd: 4 };
  const recipes = [
    { name: 'Fc1', op: 'eres', sources: ['Zc1'] },
    { name: 'Fc2', op: 'eres', sources: ['Zc2'] },
  ];
  const readMeta = (name) => {
    assert.ok(['C1', 'Zc1'].includes(name));
    return { count: 8, dt: 1, t0: 0, hUnit: 's', vUnit: 'V' };
  };
  const session = validateSession({
    schema: 'oahu.session/1',
    fcs: { version: 1, defs: recipes },
    zooms: [
      { name: 'Zc1', source: 'C1', window },
      { name: 'Zc2', source: 'Zc1', window },
      { name: 'Zc3', source: 'Fc1', window },
    ],
  }).value;
  const restored = await prepareSessionFcs(session, notebook, { match: 'match', readMeta });
  assert.deepEqual(restored.order, []);
  assert.deepEqual(restored.warnings.map(({ key }) => key), ['fc.source', 'fc.source']);
  assert.deepEqual([...restored.skipped].sort(), ['Fc1', 'Fc2', 'Zc1', 'Zc2', 'Zc3']);
  const native = await prepareSessionFcs({ fcs: { version: 1, defs: [recipes[0]] } }, notebook,
    { match: 'match', readMeta });
  assert.deepEqual(native.order, ['Fc1']);
});

test('B5 sessions restore cascade order, printed Integral and Envelope zoom display', async () => {
  const state = scopeState();
  const make = (name, op, params, source = 'C1') => ({ name, op, sources: [source], params });
  const params = { sections: [{ b: [0.125, 1 / 3], a: [1, -0.5] }, { b: [2], a: [1] }] };
  state.fc = {
    Fc1: make('Fc1', 'iir', params),
    Fc2: make('Fc2', 'integral', { start: 0, printedFormula: true }, 'Fc1'),
    Fc3: make('Fc3', 'envelope', { sweeps: 3 }, 'C2'),
  };
  state.zoom = { Zc1: { source: 'Fc3' } };
  Object.assign(state.paneOf, { Fc1: 0, Fc2: 1, Fc3: 2, Zc1: 3 });
  Object.assign(state.color, { Fc1: '#112233', Fc2: '#223344', Fc3: '#334455', Zc1: '#445566' });
  state.window = { Zc1: { tStart: 1, tEnd: 3 } };
  state.frame.Fc3 = { center: 8, perDiv: 4 };
  state.lineMode = { Fc3: 'dots' };
  const saved = validateSession(roundTrip(sessionFromState(state))).value;
  const readMeta = (name) => ({ count: 9, dt: 1, t0: 0, hUnit: 's', vUnit: 'V',
    ...(name === 'C2' && { segments: [{ first: 0, count: 5, t0: 0 }, { first: 5, count: 4, t0: 0.5 }] }),
  });
  const notebook = scopeState();
  const restore = await prepareSessionFcs(saved, notebook, { match: 'match', readMeta });
  assert.deepEqual(restore.warnings, []);
  assert.deepEqual(restore.order, ['Fc1', 'Fc2', 'Fc3', 'Zc1']);
  const { fcs, zooms } = applySession(saved, notebook, { fcRestore: restore });
  assert.deepEqual(fcs[0].params, params);
  assert.deepEqual(fcs[1].params, { printedFormula: true, start: 0 });
  assert.deepEqual(fcs[2].params, { sweeps: 3 });
  assert.deepEqual(fcs[2].frame, state.frame.Fc3);
  assert.equal(fcs[2].mode, 'dots');
  assert.equal(zooms[0].source, 'Fc3');
  assert.deepEqual(zooms[0].window, state.window.Zc1);
  const preset = presetFromState(state);
  assert.equal(preset.fcs, undefined);
  for (const name of ['Fc1', 'Fc2', 'Fc3', 'Zc1']) assert.equal(preset.traces[name], undefined);
});

test('B5 session restore skips empty stream recipes and their dependents', async () => {
  const window = { tStart: 0, tEnd: 4 };
  const session = validateSession({
    schema: 'oahu.session/1',
    fcs: { version: 1, defs: [
      { name: 'Fc2', op: 'absolute', sources: ['Zc1'] },
      { name: 'Fc1', op: 'integral', sources: ['C1'], params: { start: 5 } },
      { name: 'Fc3', op: 'integral', sources: ['C1'], params: { start: 3 } },
    ] },
    zooms: [{ name: 'Zc1', source: 'Fc1', window }, { name: 'Zc2', source: 'Fc3', window }],
  }).value;
  const restored = await prepareSessionFcs(session, scopeState(), { match: 'match',
    readMeta: () => ({ count: 4, dt: 1, t0: 0, hUnit: 's', vUnit: 'V' }) });
  assert.deepEqual(restored.order, ['Fc3', 'Zc2']);
  assert.deepEqual([...restored.skipped].sort(), ['Fc1', 'Fc2', 'Zc1']);
  assert.deepEqual(restored.warnings.map(({ key }) => key), ['fc.empty', 'fc.source']);
});

test('FFT session restores canonical settings and Hz homes and filters incompatible units or notebooks', async () => {
  const state = scopeState();
  const exact = { window: 'hann', output: 'powerDensity', lengthMode: 'exact', length: 8, suppressDC: true,
    impedance: 100, segment: 1 };
  state.fc = {
    Fc1: { name: 'Fc1', op: 'fft', sources: ['C1'], params: exact },
    Fc2: { name: 'Fc2', op: 'fftAverage', sources: ['C1'], params: { sweeps: 1 } },
  };
  state.zoom = { Zc1: { source: 'Fc1' } };
  state.window = { Fc1: { tStart: 1, tEnd: 2 }, Zc1: { tStart: 1, tEnd: 1.5 } };
  state.homeWindow = { Fc1: { tStart: 0, tEnd: 2.5 }, Zc1: { tStart: 1, tEnd: 1.5 } };
  state.alias = { Fc1: 'Tone detail' };
  Object.assign(state.color, { Fc1: '#112233', Fc2: '#445566', Zc1: '#112233' });
  state.data.Fc1 = { values: new Float64Array(5) };
  const saved = sessionFromState(state, { units: { Fc1: 'Hz', Fc2: 'Hz' } });
  const session = validateSession(roundTrip(saved)).value;
  const readMeta = () => ({ count: 8, dt: 0.25, t0: 0, hUnit: 's', vUnit: 'V',
    segments: [{ first: 0, count: 4, t0: 0 }, { first: 4, count: 4, t0: 1 }] });
  const notebook = scopeState();
  const matching = await prepareSessionFcs(session, notebook, { match: 'match', readMeta });
  const patch = applySession(session, notebook, { fcRestore: matching });
  assert.deepEqual(matching.warnings, []);
  assert.deepEqual(matching.order, ['Fc1', 'Fc2', 'Zc1']);
  assert.deepEqual(patch.fcs[0].params, { length: 8, lengthMode: 'exact', window: 'hann',
    suppressDC: true, impedance: 100, segment: 1, output: 'powerDensity' });
  assert.equal(patch.fcs[1].params.lengthMode, 'scope');
  assert.deepEqual(patch.fcs[0].window, state.window.Fc1);
  assert.deepEqual(patch.fcs[0].home, state.homeWindow.Fc1);
  assert.deepEqual(patch.zooms[0].home, state.homeWindow.Zc1);
  assert.equal(patch.zooms[0].source, 'Fc1');
  assert.equal(patch.fcs[0].alias, state.alias.Fc1);
  assert.equal(patch.fcMeta.get('Fc1').hUnit, 'Hz');
  assert.equal(patch.fcs[0].values, undefined);
  assert.equal(presetFromState(state).traces.Fc1, undefined);
  const legacy = roundTrip(session);
  delete legacy.fcs.defs[1].params.lengthMode;
  assert.equal((await prepareSessionFcs(legacy, notebook, { match: 'match', readMeta })).defs[1].params.lengthMode, 'exact');
  const wrong = { ...session, units: { ...session.units, Fc1: 's' } };
  const incompatible = await prepareSessionFcs(wrong, notebook, { match: 'match', readMeta });
  assert.deepEqual([...incompatible.wrongAxis], ['Fc1', 'Zc1']);
  assert.equal(incompatible.defs[0].home, undefined);
  assert.equal(incompatible.zooms[0].window, undefined);
  const other = await prepareSessionFcs(session, notebook, { match: 'different', readMeta });
  assert.deepEqual([...other.skipped].sort(), ['Fc1', 'Fc2', 'Zc1']);
  const otherPatch = applySession(session, notebook, { fcRestore: other });
  assert.deepEqual(otherPatch.fcs, []);
  assert.deepEqual(otherPatch.zooms, []);
});
