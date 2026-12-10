import { test, assert } from './harness.js';
import {
  LINE_WIDTH_RANGE, DEFAULT_LINE_WIDTH, LINE_MODES, DEFAULT_LINE_MODE, lineWidthOf, lineModeOf, lineStyleOf,
  isHairline, dotSize, quadSize, parseLineWidth, stepLineWidth, formatLineWidth, EDITOR_LINE_WIDTH_RANGE,
} from '../js/line-style.js';
import { drawTrace } from '../js/view.js';
import { buildPyramid } from '../js/lod.js';
import {
  validatePreset, presetFromState, applyPreset, validateSession, sessionFromState, applySession,
} from '../js/preset.js';

test('line style: widths and modes from files are checked, defaults for the rest', () => {
  assert.deepEqual(LINE_WIDTH_RANGE, { min: 0.25, max: 16 });
  assert.equal(DEFAULT_LINE_WIDTH, 1);
  assert.deepEqual(LINE_MODES, ['line', 'dots']);
  assert.equal(DEFAULT_LINE_MODE, 'line');
  for (const ok of [0.25, 1, 1.25, 16]) assert.equal(lineWidthOf(ok), ok);
  for (const bad of [0, 0.2, 16.5, -1, NaN, Infinity, '2', null, undefined, {}]) assert.equal(lineWidthOf(bad), null);
  assert.equal(lineModeOf('line'), 'line');
  assert.equal(lineModeOf('dots'), 'dots');
  for (const bad of ['Dots', 'dot', 'points', '', null, undefined, 1, {}]) assert.equal(lineModeOf(bad), null);
});

test('line style: lineStyleOf reads the scope state maps, any of them may be missing', () => {
  const state = { lineWidth: { C1: 3, C3: 99 }, lineMode: { C2: 'dots', C3: 'zigzag' } };
  assert.deepEqual(lineStyleOf(state, 'C1'), { width: 3, mode: 'line' });
  assert.deepEqual(lineStyleOf(state, 'C2'), { width: 1, mode: 'dots' });
  assert.deepEqual(lineStyleOf(state, 'C3'), { width: 1, mode: 'line' }, 'invalid values: defaults');
  assert.deepEqual(lineStyleOf({}, 'C1'), { width: 1, mode: 'line' });
  assert.deepEqual(lineStyleOf(null, 'C1'), { width: 1, mode: 'line' });
  assert.deepEqual(lineStyleOf({ lineWidth: { __proto__: null } }, 'toString'), { width: 1, mode: 'line' });
});

test('line style: the hairline path is kept for lines up to 1 px; dots and wider lines are quads', () => {
  assert.equal(isHairline(undefined), true);
  assert.equal(isHairline(null), true);
  assert.equal(isHairline({ width: 1, mode: 'line' }), true);
  assert.equal(isHairline({ width: 0.25, mode: 'line' }), true);
  assert.equal(isHairline({ width: 1.25, mode: 'line' }), false);
  assert.equal(isHairline({ width: 1, mode: 'dots' }), false);
  assert.equal(isHairline({ width: 0.5, mode: 'dots' }), false);
});

test('line style: dot sizes are max(2, width + 1) px, quads are sized in whole device pixels for dots', () => {
  assert.equal(dotSize(1), 2);
  assert.equal(dotSize(0.25), 2);
  assert.equal(dotSize(3), 4);
  assert.equal(dotSize(NaN), 2);
  assert.equal(quadSize({ width: 3, mode: 'line' }, 1), 3);
  assert.equal(quadSize({ width: 3, mode: 'line' }, 2), 6, 'CSS px x devicePixelRatio (2x PNG export)');
  assert.equal(quadSize({ width: 1.25, mode: 'line' }, 1.5), 1.875);
  assert.equal(quadSize({ width: 0.25, mode: 'line' }, 1), 1, 'never below one device pixel');
  assert.equal(quadSize({ width: 1, mode: 'dots' }, 1), 2);
  assert.equal(quadSize({ width: 1, mode: 'dots' }, 2), 4);
  assert.equal(quadSize({ width: 1.25, mode: 'dots' }, 1.5), 3, '2.25 px x 1.5 = 3.375 -> 3');
  assert.equal(quadSize({ width: 3, mode: 'dots' }, 2), 8);
});

test('line style: the width field reads numbers in the range, with px or a decimal comma', () => {
  assert.equal(parseLineWidth('2'), 2);
  assert.equal(parseLineWidth(' 1.25 '), 1.25);
  assert.equal(parseLineWidth('1,5'), 1.5);
  assert.equal(parseLineWidth('.5'), 0.5);
  assert.equal(parseLineWidth('3px'), 3);
  assert.equal(parseLineWidth('3 PX'), 3);
  assert.equal(parseLineWidth('16'), 16);
  for (const bad of ['', 'abc', '0', '0.2', '17', '-1', '1e1', '2 pt', '1.2.3', '500m']) {
    assert.ok(Number.isNaN(parseLineWidth(bad)), bad);
  }
});

test('line style: -/+ steps go to the next half pixel and stay in the range', () => {
  assert.equal(stepLineWidth(1, 1), 1.5);
  assert.equal(stepLineWidth(1, -1), 0.5);
  assert.equal(stepLineWidth(1.25, 1), 1.5);
  assert.equal(stepLineWidth(1.25, -1), 1);
  assert.equal(stepLineWidth(0.5, -1), 0.25, 'clamped to the minimum');
  assert.equal(stepLineWidth(0.25, -1), 0.25);
  assert.equal(stepLineWidth(15.75, 1), 16);
  assert.equal(stepLineWidth(16, 1), 16);
  assert.equal(stepLineWidth(NaN, 1), 1.5, 'an invalid value steps from the default');
  assert.equal(formatLineWidth(1.5), '1.5');
  assert.equal(formatLineWidth(2), '2');
  assert.equal(formatLineWidth(0.1 + 0.2), '0.3');
  assert.equal(formatLineWidth(NaN), '');
});

test('line style: the trace editor offers 1 to 16 px (thinner widths all draw as the hairline)', () => {
  const r = EDITOR_LINE_WIDTH_RANGE;
  assert.deepEqual(r, { min: 1, max: LINE_WIDTH_RANGE.max });
  assert.ok(isHairline({ width: 0.5, mode: 'line' }) && isHairline({ width: r.min, mode: 'line' }));
  assert.equal(stepLineWidth(1.5, -1, r), 1);
  assert.equal(stepLineWidth(1, -1, r), 1, 'no step below 1 px');
  assert.equal(stepLineWidth(0.5, -1, r), 1, 'a thinner width from a file steps to 1 px');
  assert.equal(stepLineWidth(0.25, 1, r), 1);
  assert.equal(stepLineWidth(16, 1, r), 16);
  assert.equal(parseLineWidth('1', r), 1);
  assert.equal(parseLineWidth('16 px', r), 16);
  for (const bad of ['0.5', '.25', '0,75', '17']) assert.ok(Number.isNaN(parseLineWidth(bad, r)), bad);
  assert.equal(parseLineWidth('0.5'), 0.5, 'files and the default range still take 0.25 to 1');
});

/** Renderer stand-in for view.js: records the draw calls with their style. */
function recorder(columns) {
  const calls = [];
  return {
    calls,
    paneColumns: () => columns,
    drawRaw: (rect, xs, raw, count, scale, color, style) => calls.push({ kind: 'raw', count, style }),
    drawEnvelope: (rect, env, cols, scale, color, x0, x1, style) => calls.push({ kind: 'envelope', cols, style }),
  };
}

test('line style: drawTrace hands the style to the raw and the envelope drawing', () => {
  const n = 100000;
  const raw = new Int16Array(n);
  for (let i = 0; i < n; i++) raw[i] = Math.round(1000 * Math.sin(i / 50));
  const trace = {
    count: n, dt: 1e-6, t0: 0, gain: 1e-3, offset: 0, pyramid: buildPyramid(raw),
    rawRange: (s, e) => raw.subarray(s, e),
  };
  const rect = { x: 0, y: 0, w: 500, h: 200 };
  const vertical = { center: 0, perDiv: 0.5 };
  const style = { width: 3, mode: 'dots' };
  const zoomedOut = recorder(500);
  drawTrace(zoomedOut, rect, trace, { tStart: 0, tEnd: n * 1e-6 }, vertical, [0, 0, 0, 1], style);
  assert.equal(zoomedOut.calls.length, 1);
  assert.equal(zoomedOut.calls[0].kind, 'envelope');
  assert.deepEqual(zoomedOut.calls[0].style, style);
  const zoomedIn = recorder(500);
  drawTrace(zoomedIn, rect, trace, { tStart: 0, tEnd: 1000e-6 }, vertical, [0, 0, 0, 1], style);
  assert.equal(zoomedIn.calls[0].kind, 'raw');
  assert.deepEqual(zoomedIn.calls[0].style, style);
  const plain = recorder(500);
  drawTrace(plain, rect, trace, { tStart: 0, tEnd: 1000e-6 }, vertical, [0, 0, 0, 1]);
  assert.equal(plain.calls[0].style, undefined, 'no style: the renderer draws its 1 px line');
});

// ---- presets and sessions (js/preset.js) --------------------------------------------------

const roundTrip = (v) => JSON.parse(JSON.stringify(v));
const paths = (list) => list.map((i) => i.path);

/** Scope view state as js/scope.js keeps it, with line widths and modes. */
function lineState() {
  return {
    grid: { rows: 2, cols: 1 },
    paneOf: { C1: 0, C2: 1, F1: 1 },
    visible: { C1: true, C2: true, F1: false },
    color: { C1: '#00DBDB', C2: '#CCCC00', F1: '#FF0080' },
    frame: {},
    lineWidth: { C1: 3 },
    lineMode: { C2: 'dots' },
    view: { tStart: 0, tEnd: 1e-3 },
  };
}

test('line style: presets save traces.C1.mode and load it back; unknown modes are dropped with a warning', () => {
  const p = presetFromState(lineState(), 'en', { name: 'lab' });
  assert.deepEqual(p.traces, {
    C1: { color: '#00DBDB', lineWidth: 3, mode: 'line' },
    C2: { color: '#CCCC00', lineWidth: 1, mode: 'dots' },
    F1: { color: '#FF0080', lineWidth: 1, mode: 'line' },
  });
  assert.deepEqual(validatePreset(roundTrip(p)), { ok: true, errors: [], warnings: [], value: p });
  const bad = validatePreset({
    schema: 'oahu.preset/1',
    traces: { C1: { mode: 'zigzag', lineWidth: 2 }, C2: { mode: 'line' }, C3: { mode: 7 } },
  });
  assert.ok(bad.ok);
  assert.deepEqual(bad.value.traces, { C1: { lineWidth: 2 }, C2: { mode: 'line' }, C3: {} });
  assert.deepEqual(paths(bad.warnings).sort(), ['traces.C1.mode', 'traces.C3.mode']);
  // A preset without modes (all files before this field) loads unchanged and changes no mode.
  const old = validatePreset({ schema: 'oahu.preset/1', traces: { C1: { color: '#00DBDB', lineWidth: 1.25 } } });
  assert.deepEqual(old.warnings, []);
  assert.deepEqual(old.value.traces, { C1: { color: '#00DBDB', lineWidth: 1.25 } });
  assert.deepEqual(applyPreset(old.value, lineState()).lineMode, { C2: 'dots' });
});

test('line style: a preset saved at the defaults puts widths and modes back to them', () => {
  const plain = { ...lineState(), lineWidth: {}, lineMode: {} };
  const p = validatePreset(roundTrip(presetFromState(plain, 'en'))).value;
  assert.deepEqual(p.traces.C2, { color: '#CCCC00', lineWidth: 1, mode: 'line' });
  const patch = applyPreset(p, lineState());   // C1 3 px, C2 dots meanwhile
  assert.deepEqual(patch.lineWidth, { C1: 1, C2: 1, F1: 1 });
  assert.deepEqual(patch.lineMode, { C2: 'line', C1: 'line', F1: 'line' });
  const next = { ...lineState(), ...patch };
  for (const n of ['C1', 'C2', 'F1']) assert.deepEqual(lineStyleOf(next, n), { width: 1, mode: 'line' }, n);
});

test('line style: applyPreset sets widths and modes of the traces in the file only', () => {
  const state = lineState();
  const before = JSON.stringify(state);
  const preset = validatePreset({
    schema: 'oahu.preset/1',
    traces: { C1: { mode: 'dots', lineWidth: 2 }, C2: { mode: 'line' }, C9: { mode: 'dots', lineWidth: 4 } },
  }).value;
  const patch = applyPreset(preset, state);
  assert.equal(JSON.stringify(state), before, 'state is not modified');
  assert.deepEqual(patch.lineWidth, { C1: 2 });
  assert.deepEqual(patch.lineMode, { C2: 'line', C1: 'dots' });
  const next = { ...state, ...patch };
  assert.deepEqual(lineStyleOf(next, 'C1'), { width: 2, mode: 'dots' });
  assert.deepEqual(lineStyleOf(next, 'C2'), { width: 1, mode: 'line' });
  // Saved again on top of the loaded preset: the app's modes win, the base's other traces stay.
  const again = presetFromState(next, 'en', { base: preset });
  assert.equal(again.traces.C1.mode, 'dots');
  assert.equal(again.traces.C2.mode, 'line');
  assert.deepEqual(again.traces.C9, { lineWidth: 4, mode: 'dots' });
});

test('line style: sessions save lineModes and lineWidths and restore them onto the file', () => {
  const s = sessionFromState(lineState());
  assert.deepEqual(s.lineWidths, { C1: 3 });
  assert.deepEqual(s.lineModes, { C2: 'dots' });
  assert.deepEqual(validateSession(roundTrip(s)), { ok: true, errors: [], warnings: [], value: s });
  const fresh = { ...lineState(), lineWidth: {}, lineMode: {} };
  const patch = applySession(validateSession(roundTrip(s)).value, fresh);
  assert.deepEqual(patch.lineWidth, { C1: 3 });
  assert.deepEqual(patch.lineMode, { C2: 'dots' });
  // No trace with a mode: no lineModes key, so sessions saved by older versions look the same.
  const plain = sessionFromState({ ...lineState(), lineMode: {} });
  assert.equal(Object.hasOwn(plain, 'lineModes'), false);
  assert.equal(Object.hasOwn(sessionFromState({ ...lineState(), lineMode: undefined }), 'lineModes'), false);
  // A base session's lineModes do not come back when the app has none.
  const rebased = sessionFromState({ ...lineState(), lineMode: {} }, { base: s });
  assert.equal(Object.hasOwn(rebased, 'lineModes'), false);
});

test('line style: a session saved at the defaults puts widths and modes back to them', () => {
  const plain = { ...lineState(), lineWidth: {}, lineMode: {} };
  const s = validateSession(roundTrip(sessionFromState(plain))).value;
  assert.deepEqual(s.lineWidths, {});
  const patch = applySession(s, lineState());   // C1 3 px, C2 dots meanwhile
  assert.deepEqual(patch.lineWidth, {});
  assert.deepEqual(patch.lineMode, {});
  const next = { ...lineState(), ...patch };
  for (const n of ['C1', 'C2', 'F1']) assert.deepEqual(lineStyleOf(next, n), { width: 1, mode: 'line' }, n);
});

test('line style: a session without lineModes draws every trace as a line; bad entries are dropped with warnings', () => {
  // Sessions saved before modes existed: every trace was a line.
  const old = validateSession({ schema: 'oahu.session/1', lineWidths: { C1: 2 } });
  assert.deepEqual(old.warnings, []);
  assert.equal(Object.hasOwn(old.value, 'lineModes'), false);
  const patch = applySession(old.value, lineState());
  assert.deepEqual(patch.lineMode, {});
  assert.deepEqual(patch.lineWidth, { C1: 2 });
  const bad = validateSession({
    schema: 'oahu.session/1', lineModes: { C1: 'dots', C2: 'Dots', F1: null },
  });
  assert.ok(bad.ok);
  assert.deepEqual(bad.value.lineModes, { C1: 'dots' });
  assert.deepEqual(paths(bad.warnings).sort(), ['lineModes.C2', 'lineModes.F1']);
  const notMap = validateSession({ schema: 'oahu.session/1', lineModes: ['dots'] });
  assert.equal(Object.hasOwn(notMap.value, 'lineModes'), false);
  assert.deepEqual(paths(notMap.warnings), ['lineModes']);
  // Only the file's traces get a mode.
  const other = applySession(validateSession({ schema: 'oahu.session/1', lineModes: { C7: 'dots' } }).value, lineState());
  assert.deepEqual(other.lineMode, {});
});
