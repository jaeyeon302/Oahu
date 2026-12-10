// Alt/Option + drop of a descriptor box on a pane: a copy of the trace (a zoom trace of factor 1).
// DOM-free parts: what a drop does (zoom.js boxDropAction), the copy's spec (traceCopySpec), and
// that a copy which follows the global view still follows after a session round trip.
import { test, assert } from './harness.js';
import { boxDropAction, traceCopySpec, nextZoomName } from '../js/zoom.js';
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

test('copy spec: one waiting for a Setup.lss window of its source is marked; one with a window is not', () => {
  // F2 has not loaded yet and gets its Setup.lss window when it does: so does the copy (scope.js load,
  // addZoom on redo), and a copy of that copy (the caller passes the mark on).
  const waits = traceCopySpec('Zc1', { source: 'F2', window: null, home: null, alias: 'F2', lssPending: true }, 3);
  assert.deepEqual([waits.window, waits.home, waits.lssPending], [null, null, true]);
  const ofCopy = traceCopySpec('Zc2', { source: 'F2', window: null, lssPending: waits.lssPending }, 0);
  assert.equal(ofCopy.lssPending, true, 'a copy of a waiting copy waits too');
  // A window of its own already: nothing to wait for. No mark asked: none (no key at all).
  assert.ok(!('lssPending' in traceCopySpec('Zc3', { source: 'F2', window: W(-1, 1), lssPending: true }, 0)));
  assert.ok(!('lssPending' in traceCopySpec('Zc3', { source: 'F2', window: null }, 0)));
  assert.ok(!('lssPending' in traceCopySpec('Zc3', { source: 'F2', window: null, lssPending: 'yes' }, 0)));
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
