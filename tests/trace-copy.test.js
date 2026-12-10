// Alt/Option + drop of a descriptor box on a pane: a copy of the trace (a zoom trace of factor 1).
// DOM-free parts: what a drop does (zoom.js boxDropAction), the copy's spec (traceCopySpec) and
// name, that a copy of a Setup.lss window loses it with its source when the unit is not seconds
// (staleLssWindows), and that a copy which follows the global view still follows after a session
// round trip.
import { test, assert } from './harness.js';
import { boxDropAction, traceCopySpec, nextZoomName, staleLssWindows } from '../js/zoom.js';
import { annotationTraces } from '../js/annotate.js';
import { sessionFromState, validateSession, applySession } from '../js/preset.js';
import { I18N } from '../js/descriptors.js';

const W = (tStart, tEnd) => ({ tStart, tEnd });

test('box drop: another box copies the scale (Alt or not); a pane moves, or with Alt copies', () => {
  assert.deepEqual(boxDropAction({ box: 'C2', pane: -1 }), { kind: 'scale', target: 'C2' });
  assert.deepEqual(boxDropAction({ box: 'C2', pane: -1, altKey: true }), { kind: 'scale', target: 'C2' },
    'Alt over a box: still the scale and center');
  assert.deepEqual(boxDropAction({ box: null, pane: 2 }), { kind: 'move', pane: 2 });
  assert.deepEqual(boxDropAction({ pane: 0, altKey: true }), { kind: 'copy', pane: 0 });
  assert.deepEqual(boxDropAction({ box: 'Zc1', pane: 3, altKey: true }), { kind: 'scale', target: 'Zc1' },
    'a box wins over a pane');
  for (const at of [{}, { pane: -1 }, { pane: -1, altKey: true }, { box: '', pane: -1 }, { pane: 1.5 }, { pane: NaN }]) {
    assert.equal(boxDropAction(at), null, JSON.stringify(at));
  }
  assert.equal(boxDropAction(), null);
});

test('copy spec: a trace that follows the global view gives a copy that follows it too', () => {
  const frame = { center: -0.5, perDiv: 2 };
  const spec = traceCopySpec('Zc1', { source: 'C1', window: null, home: W(0, 1), frame, color: '#00DBDB', alias: 'Vin' }, 2);
  assert.deepEqual(spec, {
    name: 'Zc1', source: 'C1', window: null, home: null, frame: { center: -0.5, perDiv: 2 }, pane: 2, visible: true,
    color: '#00DBDB', alias: 'Vin',
  });
  assert.ok(spec.frame !== frame, 'the frame is a copy');
});

test('copy spec: a trace with its own window gives the copy that window and its home window', () => {
  const window = W(-1e-3, 1e-3);
  const home = W(-2e-3, 2e-3);
  const spec = traceCopySpec('Zc3', { source: 'F1', window, home, frame: null, color: '#FF0080', alias: '$i_a$' }, 0);
  assert.deepEqual([spec.window, spec.home, spec.frame], [window, home, null]);
  assert.ok(spec.window !== window && spec.home !== home, 'copies');
  // No home window (Follow unticked in the editor): none for the copy either (double-click: homeView).
  assert.equal(traceCopySpec('Zc3', { source: 'F1', window, home: null }, 0).home, null);
  // A copy of a zoom trace: the caller passes its source; its window, frame, colour and name.
  const ofZoom = traceCopySpec('Zc2', { source: 'C2', window: W(1e-4, 2e-4), home: W(0, 3e-4), frame: { center: 0.25, perDiv: 0.1 },
    color: '#CCCC00', alias: 'Vin zoom' }, 1);
  assert.deepEqual([ofZoom.source, ofZoom.window, ofZoom.home, ofZoom.frame, ofZoom.pane],
    ['C2', W(1e-4, 2e-4), W(0, 3e-4), { center: 0.25, perDiv: 0.1 }, 1]);
  // Not a window, not a frame: none (follow; the source's frame when it loads).
  const bad = traceCopySpec('Zc4', { source: 'F1', window: W(1, 1), home: W(0, 1), frame: { center: NaN, perDiv: 1 } }, 0);
  assert.deepEqual([bad.window, bad.home, bad.frame], [null, null, null]);
});

test('copy name: like createZooms, names annotations still point at are taken too', () => {
  // A session dropped Zc1 (its source is not in the file) but kept an arrow on it: a new copy must
  // not be Zc1, or it would show that arrow (scope.js takenNames).
  const names = ['C1', 'F1'];
  const arrow = { id: 'a', kind: 'arrow', from: { space: 'data', pane: 1, trace: 'Zc1', t: 0, v: 0 },
    to: { space: 'pane', pane: 1, x: 0.5, y: 0.5 }, heads: 'end' };
  assert.equal(nextZoomName(names), 'Zc1', 'without the annotations');
  assert.equal(nextZoomName([...names, ...annotationTraces([arrow])]), 'Zc2');
});

test('copy of a Setup.lss window made before the unit is known: it goes with the source\'s if not seconds', () => {
  // F2 and F3 open with their Setup.lss windows (lssTraceWindows: HorZoom 4, HorPos -0.1 of a
  // 200 ms timebase). F2 is copied (Alt+drop) while its header is not read yet: the copy (and a copy
  // of it) take that window and its home. F3's window is an edit's, its home still the Setup.lss one.
  const w = W(-0.045, 0.005);
  const lssWindows = { F2: w, F3: { ...w } };
  const state = {
    window: { F2: { ...w }, F3: W(-0.01, 0.01) },
    homeWindow: { F2: { ...w }, F3: { ...w } },
    zoom: {},
  };
  const add = (spec) => {
    state.zoom[spec.name] = { source: spec.source };
    if (spec.window) state.window[spec.name] = spec.window;
    if (spec.home) state.homeWindow[spec.name] = spec.home;
  };
  const of = (n) => ({
    source: state.zoom[n]?.source ?? n, window: state.window[n] ?? null, home: state.homeWindow[n] ?? null,
  });
  add(traceCopySpec('Zc1', of('F2'), 0));
  add(traceCopySpec('Zc2', of('Zc1'), 1));
  add({ name: 'Zc3', source: 'F2', window: W(-0.04, -0.03), home: W(-0.04, -0.03) }); // a zoom area on F2
  add(traceCopySpec('Zc4', of('F3'), 2));
  assert.deepEqual([state.window.Zc1, state.homeWindow.Zc1, state.window.Zc2], [w, w, w]);
  // Unknown or seconds: nothing goes.
  const none = { window: [], home: [] };
  assert.deepEqual(staleLssWindows('F2', undefined, w, state), none);
  assert.deepEqual(staleLssWindows('F2', 'S', w, state), none);
  assert.deepEqual(staleLssWindows('F2', 'Hz', undefined, state), none, 'no Setup.lss window');
  // Hz: F2 and its copies lose that window (scope.js axisWindows gives them F2's whole record
  // instead); the zoom area's Zc3 and F3 (another trace) keep theirs.
  assert.deepEqual(staleLssWindows('F2', 'Hz', w, state), { window: ['F2', 'Zc1', 'Zc2'], home: ['F2', 'Zc1', 'Zc2'] });
  // F3 (an edit gave it its own window): only its home goes, with its copy's.
  assert.deepEqual(staleLssWindows('F3', 'Hz', lssWindows.F3, state), { window: [], home: ['F3', 'Zc4'] });
  assert.deepEqual(staleLssWindows('F2', 'Hz', w), none, 'no state');
});

/** A scope state with C1 (follows), F1 (own window) and copies of both added like scope.js addZoom. */
function stateWithCopies() {
  const state = {
    grid: { rows: 2, cols: 2 },
    paneOf: { C1: 0, F1: 1 },
    visible: { C1: true, F1: true },
    color: { C1: '#00DBDB', F1: '#FF0080' },
    frame: { C1: { center: 0, perDiv: 0.5 }, F1: { center: 1, perDiv: 2 } },
    alias: { C1: 'Vin', F1: '' },
    view: W(-5e-3, 5e-3),
    window: { F1: W(-1e-3, 1e-3) },
    homeWindow: { F1: W(-2e-3, 2e-3) },
    zoom: {},
    data: {},
    progress: {},
    selected: null,
  };
  const add = (spec) => {
    state.zoom[spec.name] = { source: spec.source };
    state.paneOf[spec.name] = spec.pane;
    state.visible[spec.name] = spec.visible;
    state.color[spec.name] = spec.color;
    state.alias[spec.name] = spec.alias;
    if (spec.window) state.window[spec.name] = spec.window;
    if (spec.home) state.homeWindow[spec.name] = spec.home;
    if (spec.frame) state.frame[spec.name] = spec.frame;
  };
  const of = (n) => ({
    source: state.zoom[n]?.source ?? n, window: state.window[n] ?? null, home: state.homeWindow[n] ?? null,
    frame: state.frame[n], color: state.color[n], alias: state.alias[n],
  });
  const names = () => [...Object.keys(state.color)];
  add(traceCopySpec(nextZoomName(names()), of('C1'), 3)); // Zc1: follows
  add(traceCopySpec(nextZoomName(names()), of('F1'), 2)); // Zc2: F1's window
  add(traceCopySpec(nextZoomName(names()), of('Zc2'), 0)); // Zc3: a copy of a copy
  return state;
}

test('copy: a copy that follows still follows after a session round trip; own windows are kept', () => {
  const state = stateWithCopies();
  assert.deepEqual(Object.keys(state.zoom), ['Zc1', 'Zc2', 'Zc3']);
  assert.deepEqual(state.zoom.Zc3, { source: 'F1' }, 'a copy of a zoom trace shows its source');
  const saved = sessionFromState(state);
  assert.deepEqual(saved.zooms.map((z) => [z.name, z.source, z.follow === true, z.pane]),
    [['Zc1', 'C1', true, 3], ['Zc2', 'F1', false, 2], ['Zc3', 'F1', false, 0]]);
  const v = validateSession(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(v.warnings, []);
  const fresh = stateWithCopies();
  for (const n of ['Zc1', 'Zc2', 'Zc3']) {
    for (const map of [fresh.zoom, fresh.paneOf, fresh.visible, fresh.color, fresh.alias, fresh.window, fresh.homeWindow, fresh.frame]) {
      delete map[n];
    }
  }
  const patch = applySession(v.value, fresh);
  const byName = Object.fromEntries(patch.zooms.map((z) => [z.name, z]));
  assert.equal(byName.Zc1.window, null, 'no own window: it follows the global view');
  assert.equal(byName.Zc1.home, null, 'no home window, as before (not the view it saved)');
  assert.deepEqual([byName.Zc1.frame, byName.Zc1.color, byName.Zc1.alias], [{ center: 0, perDiv: 0.5 }, '#00DBDB', 'Vin']);
  assert.deepEqual([byName.Zc2.window, byName.Zc2.home], [W(-1e-3, 1e-3), W(-2e-3, 2e-3)]);
  assert.deepEqual([byName.Zc3.window, byName.Zc3.frame], [W(-1e-3, 1e-3), { center: 1, perDiv: 2 }]);
});

test('i18n: the copy cue and the box hint in English and Korean', () => {
  const { en, ko } = I18N;
  assert.deepEqual([en['descriptors.copyCue'], ko['descriptors.copyCue']], ['Copy', '복제']);
  assert.ok(/Alt/.test(en['descriptors.traceHint']) && /Option/.test(en['descriptors.traceHint']));
  assert.ok(/Alt/.test(ko['descriptors.traceHint']) && /Option/.test(ko['descriptors.traceHint']));
  assert.ok(/Pane/.test(ko['descriptors.traceHint']) && !/칸/.test(ko['descriptors.traceHint']), 'Korean term: Pane');
  assert.deepEqual(Object.keys(ko).sort(), Object.keys(en).sort());
});
