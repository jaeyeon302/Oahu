import { test, assert } from './harness.js';
import { buildLss } from './fixtures.js';
import { decodeText, parseLss } from '../js/lnb.js';
import { initialView, lssTimeWindow } from '../js/layout.js';
import { buildDescriptorModel } from '../js/descriptors.js';
import {
  isZoomName, zoomNumber, sortZoomNames, nextZoomName, canOwnWindow, isSecondsUnit, horizontalUnit, zoomWindow, panWindow,
  sameWindow, wheelDelta, scrollIntent, windowTargets, paneWindow, ownWindowAfterEdit, snapCenter, windowCenter, isZoomDrag, zoomArea,
  isZoomAreaDrag, zoomFromArea, zoomDialogDefaults, lssTraceWindows, pressAction, hasOwnAxis, axisKind, sameAxis,
  recordWindow, maxWindowSpan, ZOOM_OUT_LIMIT, legendScales, legendNames, MIN_RELATIVE_SPAN, sameUnit, unitMoved, axisNames,
} from '../js/zoom.js';
import { buildTrc } from './fixtures.js';
import { parseTrcHeader } from '../js/trc.js';
import { traceExtent, formatPerDiv } from '../js/view.js';
import { segmentTable } from '../js/segments.js';

const W = (tStart, tEnd) => ({ tStart, tEnd });

test('zoom names: Zc1, Zc2, ... in numeric order; other names rejected', () => {
  for (const n of ['Zc1', 'Zc2', 'Zc10', 'Zc123']) assert.ok(isZoomName(n), n);
  for (const n of ['Z1', 'zc1', 'ZC1', 'Zc0', 'Zc01', 'Zc', 'Zc1a', 'F1', '', null, 1]) assert.ok(!isZoomName(n), String(n));
  assert.equal(zoomNumber('Zc12'), 12);
  assert.ok(Number.isNaN(zoomNumber('Z12')));
  assert.deepEqual(sortZoomNames(['Zc10', 'Zc2', 'F1', 'Zc1', 'zc3', 'Zc2']), ['Zc1', 'Zc2', 'Zc10']);
});

test('zoom names: the lowest free number, gaps filled, real traces skipped, no upper limit', () => {
  assert.equal(nextZoomName([]), 'Zc1');
  assert.equal(nextZoomName(['C1', 'F1', 'Z1', 'Z2']), 'Zc1');
  assert.equal(nextZoomName(['Zc1', 'Zc2', 'Zc4']), 'Zc3');
  assert.equal(nextZoomName(['zc1', 'ZC2']), 'Zc3', 'a notebook trace called zc1/ZC2 is skipped');
  const many = Array.from({ length: 1000 }, (_, i) => `Zc${i + 1}`);
  assert.equal(nextZoomName(many), 'Zc1001');
  assert.equal(nextZoomName(new Set(['Zc1'])), 'Zc2');
});

test('own windows: every trace but the channels; seconds unit', () => {
  for (const n of ['C1', 'C9', 'C16']) assert.equal(canOwnWindow(n), false, n);
  for (const n of ['F1', 'M1', 'Z1', 'TP01', 'Zc1', 'ACInSync', 'Cx']) assert.equal(canOwnWindow(n), true, n);
  assert.equal(canOwnWindow(''), false);
  assert.equal(canOwnWindow(undefined), false);
  for (const u of ['S', 's', ' s ']) assert.equal(isSecondsUnit(u), true, u);
  for (const u of ['Hz', '', 'ms', 'V', null]) assert.equal(isSecondsUnit(u), false, String(u));
});

test('horizontal unit shown: seconds while unknown or seconds, else the trace\'s own', () => {
  for (const u of [undefined, null, 'S', 's', ' s ']) assert.equal(horizontalUnit(u), 's', String(u));
  assert.equal(horizontalUnit('Hz'), 'Hz');
  assert.equal(horizontalUnit(' Hz '), 'Hz', 'trimmed');
  assert.equal(horizontalUnit(''), '', 'blank: a bare number, not seconds');
});

test('an axis of its own: a known unit that is not seconds (an FFT in Hz); Frequency or Horizontal', () => {
  for (const u of [undefined, null, 'S', 's', ' s ', 5]) assert.ok(!hasOwnAxis(u), String(u));
  for (const u of ['Hz', ' Hz ', 'hz', 'V', '']) assert.ok(hasOwnAxis(u), JSON.stringify(u));
  assert.equal(axisKind(undefined), 'time', 'unknown: time, as before');
  assert.equal(axisKind('S'), 'time');
  assert.equal(axisKind('Hz'), 'frequency');
  assert.equal(axisKind(' HZ '), 'frequency');
  assert.equal(axisKind('V'), 'horizontal');
  assert.equal(axisKind(''), 'horizontal');
  assert.ok(sameAxis(['S', 's', undefined]), 'seconds and unknown share the time axis');
  assert.ok(sameAxis(['Hz', ' Hz ']));
  assert.ok(sameAxis([]));
  assert.ok(!sameAxis(['S', 'Hz']));
  assert.ok(!sameAxis([undefined, 'Hz']));
  assert.ok(!sameAxis(['Hz', 'V']));
  assert.ok(sameAxis(['Hz', 'hz', ' HZ ']), 'Hz in any letter case, as axisKind reads it');
});

test('units compare as axisKind reads them: trimmed, seconds and Hz in any letter case', () => {
  for (const [a, b] of [['s', 'S'], [' s ', 's'], [undefined, 's'], ['Hz', 'hz'], ['Hz', ' HZ '], ['hZ', 'Hz'],
    ['V', ' V '], ['mV', 'mV']]) {
    assert.ok(sameUnit(a, b), `${JSON.stringify(a)} = ${JSON.stringify(b)}`);
  }
  for (const [a, b] of [['s', 'Hz'], [undefined, 'Hz'], ['hz', 's'], ['V', 'v'], ['mV', 'MV'], ['Hz', 'kHz'], ['', 's'], ['', 'Hz']]) {
    assert.ok(!sameUnit(a, b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  }
  // Every unit axisKind calls frequency is the same unit as Hz.
  for (const u of ['Hz', 'hz', ' HZ ', 'hZ']) assert.ok(axisKind(u) === 'frequency' && sameUnit(u, 'Hz'), u);
});

test('whole record of a trace from its header: as view.js traceExtent, all segments', () => {
  const fft = parseTrcHeader(buildTrc({ raw: new Int16Array(5000), dt: 10, t0: 0, hUnit: 'Hz' }), Infinity);
  assert.deepEqual(recordWindow(fft), W(0, 50000));
  const tr = parseTrcHeader(buildTrc({ raw: new Int16Array(100), dt: 1e-6, t0: -2e-5 }), Infinity);
  assert.deepEqual(recordWindow(tr), traceExtent(tr));
  // A sequence: from the earliest start to the end of the latest segment (all overlaid).
  const seq = parseTrcHeader(buildTrc({ raw: new Int16Array(3 * 10), dt: 1, t0: 5, segments: 3,
    trigTimes: [[0, 5], [1, -2], [2, 7]] }), Infinity);
  assert.deepEqual(recordWindow(seq), W(-2, 17));
  assert.deepEqual(recordWindow(seq), traceExtent({ ...seq, segments: segmentTable(seq) }));
  for (const h of [null, undefined, { count: 0, dt: 1, t0: 0 }, { count: 5, dt: 0, t0: 0 }, { count: 5, dt: 1, t0: NaN },
    { count: 5, dt: 1e308, t0: -1e308 }]) {
    assert.equal(recordWindow(h), null, JSON.stringify(h));
  }
});

test('zoom-out limit: ZOOM_OUT_LIMIT times the longest record; wheel and pinch stop there', () => {
  assert.equal(ZOOM_OUT_LIMIT, 100);
  assert.equal(maxWindowSpan([0.1, 0.25, NaN, -1, Infinity]), 25);
  assert.equal(maxWindowSpan([]), Infinity, 'no record known: no limit');
  assert.equal(maxWindowSpan([2], 10), 20);
  const w = W(-0.5, 0.5);
  assert.deepEqual(zoomWindow(w, 0.5, 4, 1e-12, 2), W(-1, 1), 'clamped to the limit');
  assert.deepEqual(zoomWindow(W(-1, 1), 0.5, 4, 1e-12, 2), W(-1, 1), 'at the limit: no wider');
  assert.deepEqual(zoomWindow(W(-5, 5), 0.25, 1.5, 1e-12, 2), W(-5, 5), 'wider already (a session): not wider');
  const narrower = zoomWindow(W(-5, 5), 0.5, 0.5, 1e-12, 2);
  assert.close(narrower.tEnd - narrower.tStart, 5, 1e-15, 'zooming in still narrows a window wider than the limit');
  const z = zoomWindow(w, 0.5, 0.5, 1e-12, 2);
  assert.close(z.tEnd - z.tStart, 0.5, 1e-15, 'the limit does not touch zooming in');
  assert.close(zoomWindow(W(0, 1), 0, 1e-9, 0.01, 2).tEnd, 0.01, 1e-12, 'the zoom-in limit stays');
});

test('legend scales: one line when the traces read the same, else each on its trace\'s line', () => {
  const ms20 = formatPerDiv(0.02, 's'), ms5 = formatPerDiv(0.005, 's'), ms2 = formatPerDiv(0.002, 's');
  assert.deepEqual(legendScales([]), { text: null, own: {} }, 'nothing known: no line');
  assert.deepEqual(legendScales([], ms20), { text: ms20, own: {} }, 'an empty pane: the global view');
  assert.deepEqual(legendScales([{ name: 'C1', text: ms20 }, { name: 'Zc1', text: ms20 }], ms20),
    { text: ms20, own: {} }, 'windows of one width (an own window panned): one line, as before');
  assert.deepEqual(legendScales([{ name: 'F1', text: ms5 }, { name: 'Z1', text: ms5 }], ms20), { text: ms5, own: {} },
    'own windows of one width that is not the timebase\'s: that one line');
  // Two own windows and no FFT (F1 with its Setup.lss zoom, Z1): no time/div line, each on its
  // trace's line (8 x 1, three lines: both vertical scales shown, as before).
  assert.deepEqual(legendScales([{ name: 'F1', text: ms5 }, { name: 'Z1', text: ms2 }], ms20),
    { text: null, own: { F1: ms5, Z1: ms2 } });
  // A zoom trace beside its source and another trace that follows the timebase: three lines, not four.
  assert.deepEqual(legendScales([{ name: 'C1', text: ms20 }, { name: 'C2', text: ms20 }, { name: 'Zc1', text: ms2 }], ms20),
    { text: null, own: { C1: ms20, C2: ms20, Zc1: ms2 } });
  // A time trace and an FFT (the final check's pane 4: F2 and M1), and a zoom of the FFT.
  const hz = formatPerDiv(5000, 'Hz');
  assert.deepEqual(legendScales([{ name: 'F2', text: hz }, { name: 'M1', text: ms20 }, { name: 'Zc1', text: hz }], ms20),
    { text: null, own: { F2: hz, M1: ms20, Zc1: hz } });
  // A trace without a window (an FFT without a finite record) shows no horizontal scale.
  assert.deepEqual(legendScales([{ name: 'F2', text: null }, { name: 'Z1', text: ms2 }], ms20), { text: ms2, own: {} });
  assert.deepEqual(legendScales([{ name: 'F2', text: null }], ms20), { text: ms20, own: {} });
  assert.deepEqual(legendScales([{ name: 'F2', text: null }, { name: 'M1', text: ms20 }, { name: 'Z1', text: ms2 }], ms20),
    { text: null, own: { M1: ms20, Z1: ms2 } });
  assert.ok(formatPerDiv(0.02, 'Hz') !== ms20, 'the unit tells seconds and Hz apart');
  // Trace names that are Object.prototype members are plain keys.
  const odd = legendScales([{ name: '__proto__', text: ms5 }, { name: 'constructor', text: ms2 }], ms20);
  assert.deepEqual([Object.keys(odd.own), Object.hasOwn(odd.own, '__proto__'), odd.own.constructor], [['__proto__', 'constructor'], true, ms2]);
});

test('legend names: traces of a pane with one signal name show their trace name', () => {
  const e = (name, label, zoom = false) => ({ name, label, zoom });
  // As the legend reads them: the trace name, if any, in brackets after the signal name.
  const shown = (entries) => legendNames(entries).map(({ label, trace }) => (trace === null ? label : `${label} (${trace})`));
  assert.deepEqual(shown([]), []);
  assert.deepEqual(shown([e('C1', 'Ia'), e('C2', '$i_{b}$')]), ['Ia', '$i_{b}$'], 'all different: signal names');
  // A zoom trace beside its source (its alias copied): the source keeps its name.
  assert.deepEqual(shown([e('C1', 'Ia'), e('C2', '$i_{b}$'), e('Zc1', 'Ia', true)]), ['Ia', '$i_{b}$', 'Ia (Zc1)']);
  assert.deepEqual(shown([e('C1', 'Ia'), e('Zc1', 'Ia', true), e('Zc2', 'Ia', true)]), ['Ia', 'Ia (Zc1)', 'Ia (Zc2)']);
  // Zoom traces without their source: none of them is the original.
  assert.deepEqual(shown([e('Zc1', 'Ia', true), e('Zc2', 'Ia', true)]), ['Ia (Zc1)', 'Ia (Zc2)']);
  // Two notebook traces with one alias: both named.
  assert.deepEqual(shown([e('C1', 'Ia'), e('C2', 'Ia'), e('Zc1', 'Ia', true)]), ['Ia (C1)', 'Ia (C2)', 'Ia (Zc1)']);
  // A trace whose signal name is its trace name stays as it is; formulas keep their $..$.
  assert.deepEqual(shown([e('C2', 'C2'), e('C1', 'C2')]), ['C2', 'C2 (C1)']);
  assert.deepEqual(shown([e('F1', '$v_{dc}$'), e('Zc3', '$v_{dc}$', true)]), ['$v_{dc}$', '$v_{dc}$ (Zc3)']);
  // In another pane the copy is alone: its signal name only.
  assert.deepEqual(shown([e('Zc1', 'Ia', true)]), ['Ia']);
  assert.deepEqual(shown([e('constructor', 'x'), e('__proto__', 'x')]), ['x (constructor)', 'x (__proto__)']);
  // The trace name is kept apart from the signal name: the legend keeps it whole, with the scale,
  // when it cuts a long signal name with "…".
  const long = 'Long signal name for phase C measured at the output';
  assert.deepEqual(legendNames([e('C3', long), e('Zc1', long, true)]), [{ label: long, trace: null }, { label: long, trace: 'Zc1' }]);
});

test('window math: zoom about a fraction, minimum span, pan, same', () => {
  const w = W(-0.025, 0.025);
  assert.deepEqual(zoomWindow(w, 0.3, 1), w, 'factor 1: unchanged');
  const z = zoomWindow(w, 0.3, 0.5);
  const at = (v, f) => v.tStart + f * (v.tEnd - v.tStart);
  assert.close(at(z, 0.3), at(w, 0.3), 1e-15, 'the time under the pointer stays');
  assert.close(z.tEnd - z.tStart, 0.025, 1e-15);
  const back = zoomWindow(z, 0.3, 2);
  assert.close(back.tStart, w.tStart, 1e-15);
  assert.close(back.tEnd, w.tEnd, 1e-15);
  const tiny = zoomWindow(W(0, 1e-11), 0.5, 1e-6);
  assert.close(tiny.tEnd - tiny.tStart, 1e-12, 1e-9, 'minimum span');
  assert.close(zoomWindow(W(0, 1), 0, 1e-9, 0.01).tEnd, 0.01, 1e-12, 'custom minimum span');
  // Far from 0 (an FFT's window at 12 kHz) the minimum is relative: deep zooming never collapses it.
  let hz = W(0, 50000);
  for (let i = 0; i < 60; i++) hz = zoomWindow(hz, 0.25, Math.exp(-1.6), undefined, 5e6);
  assert.ok(hz.tEnd > hz.tStart, 'never zero width');
  assert.close(hz.tEnd - hz.tStart, 12500 * MIN_RELATIVE_SPAN, 1e-3, 'the relative minimum');
  for (let i = 0; i < 30; i++) hz = zoomWindow(hz, 0.25, Math.exp(1.6), undefined, 5e6);
  assert.ok(hz.tEnd - hz.tStart > 1000, 'zooming out widens it again');
  const flat = zoomWindow(W(12445, 12445), 0.5, 2);
  assert.ok(flat.tEnd > flat.tStart, 'a window of zero width (an older state) gets a width again');
  // Zooming in never widens: a window already narrower than the relative minimum (1 ns/div typed
  // in at 12.5 kHz: 10 ns < 12.5 kHz x 1e-12 = 12.5 ns) keeps its span; zooming out widens it.
  const typed = W(12500 - 5e-9, 12500 + 5e-9);
  for (const factor of [Math.exp(-0.2), 0.5, 1e-6, 1]) {
    assert.deepEqual(zoomWindow(typed, 0.25, factor, undefined, 5e6), typed, `factor ${factor}: unchanged`);
  }
  const out = zoomWindow(typed, 0.25, Math.exp(0.2), undefined, 5e6);
  assert.ok(out.tEnd - out.tStart >= 12500 * MIN_RELATIVE_SPAN * 0.999, 'zooming out: at least the minimum');
  // The absolute minimum too: a window of 1e-13 s near 0 is not widened to 1e-12 s by a zoom-in.
  const below = W(0, 1e-13);
  assert.deepEqual(zoomWindow(below, 0.5, 0.5), below);
  assert.ok(zoomWindow(below, 0.5, 2).tEnd - zoomWindow(below, 0.5, 2).tStart >= 1e-12, 'zooming out: at least minSpan');
  // Just above the minimum, a zoom-in stops at it (never below, never wider than before).
  const near = W(12500, 12500 + 2e-8);
  const nz = zoomWindow(near, 0.5, 0.1, undefined, 5e6);
  assert.ok(nz.tEnd - nz.tStart <= 2e-8 && nz.tEnd - nz.tStart >= 12500 * MIN_RELATIVE_SPAN * 0.99, 'stops at the minimum');
  const p = panWindow(w, 0.1);
  assert.close(p.tStart, -0.02, 1e-15);
  assert.close(p.tEnd - p.tStart, 0.05, 1e-15, 'pan keeps the span');
  assert.ok(panWindow(w, -0.5).tStart < w.tStart, 'negative: earlier');
  assert.ok(sameWindow(null, undefined));
  assert.ok(sameWindow(W(1, 2), W(1, 2)));
  assert.ok(!sameWindow(W(1, 2), null));
  assert.ok(!sameWindow(W(1, 2), W(1, 3)));
});

test('wheel: amounts in px by deltaMode; intent (Safari Shift+wheel arrives in deltaX)', () => {
  assert.deepEqual(wheelDelta({ deltaX: 2, deltaY: -3, deltaMode: 0 }, 500), { dx: 2, dy: -3 });
  assert.deepEqual(wheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 500), { dx: 0, dy: 48 });
  assert.deepEqual(wheelDelta({ deltaX: 1, deltaY: 0, deltaMode: 2 }, 500), { dx: 500, dy: 0 });
  assert.deepEqual(wheelDelta({ deltaY: 4 }, 500), { dx: 0, dy: 4 });
  assert.equal(scrollIntent({ deltaX: 0, deltaY: 100, shiftKey: true }), 'scale');
  assert.equal(scrollIntent({ deltaX: 100, deltaY: 0, shiftKey: true }), 'scale', 'Shift with only deltaX');
  assert.equal(scrollIntent({ deltaX: 30, deltaY: 4 }), 'pan');
  assert.equal(scrollIntent({ deltaX: -30, deltaY: 4 }), 'pan');
  assert.equal(scrollIntent({ deltaX: 4, deltaY: -30 }), 'zoom');
  assert.equal(scrollIntent({ deltaX: 5, deltaY: 5 }), 'zoom', 'diagonal: zoom');
  assert.equal(scrollIntent({}), 'zoom');
});

test('wheel targets and the pane window', () => {
  const own = new Set(['F1', 'Zc1']);
  const hasOwn = (n) => own.has(n);
  assert.deepEqual(windowTargets([], hasOwn), { global: true, own: [] }, 'empty pane: global only');
  assert.deepEqual(windowTargets(['C1', 'F2'], hasOwn), { global: true, own: [] });
  assert.deepEqual(windowTargets(['C1', 'F1'], hasOwn), { global: true, own: ['F1'] }, 'mixed');
  assert.deepEqual(windowTargets(['F1', 'Zc1'], hasOwn), { global: false, own: ['F1', 'Zc1'] }, 'own only');
  const windows = { F1: W(0, 1) };
  const windowOf = (n) => windows[n] ?? null;
  const view = W(-5, 5);
  assert.deepEqual(paneWindow(['F1', 'C1'], windowOf, view), W(0, 1), 'first trace');
  assert.deepEqual(paneWindow(['C1', 'F1'], windowOf, view), view, 'first trace follows');
  assert.deepEqual(paneWindow([], windowOf, view), view, 'empty pane');
  assert.equal(paneWindow([], windowOf, null), null);
});

test('trace editor time section: follow, edits, freezing the shown window', () => {
  const view = W(-0.025, 0.025);
  assert.equal(ownWindowAfterEdit({ current: view, follow: true, perDiv: 1, center: 0, edited: true }), null);
  assert.equal(ownWindowAfterEdit({ current: W(0, 1), hasOwn: true, follow: true }), null, 'tick follow: own window dropped');
  const edited = ownWindowAfterEdit({ current: view, follow: false, perDiv: 0.001, center: 0.002, edited: true });
  assert.close(edited.tStart, -0.003, 1e-15);
  assert.close(edited.tEnd, 0.007, 1e-15);
  const frozen = ownWindowAfterEdit({ current: view, hasOwn: false, follow: false, perDiv: 0.005, center: 0 });
  assert.deepEqual(frozen, view, 'follow unticked without edits: the shown window');
  assert.ok(frozen !== view, 'a copy');
  const same = ownWindowAfterEdit({ current: W(1, 2), hasOwn: true, follow: false, perDiv: 0.1, center: 1.5 });
  assert.deepEqual(same, W(1, 2), 'own window, nothing changed');
  assert.equal(ownWindowAfterEdit({ current: null, follow: false }), null, 'no window yet');
  assert.deepEqual(ownWindowAfterEdit({ current: W(1, 2), follow: false, perDiv: -1, center: 0, edited: true }), W(1, 2),
    'invalid edit keeps the current window');
});

test('press on the panes: pan, zoom-area candidate or nothing', () => {
  const at = { pane: 0 };
  const mouse = (button, mods = {}) => ({ button, pointerType: 'mouse', ...mods });
  assert.equal(pressAction(mouse(0), at), 'zoom', 'plain left press in a pane');
  assert.equal(pressAction(mouse(0, { shiftKey: true }), at), 'zoom', 'Shift does not matter');
  assert.equal(pressAction({ button: 0, pointerType: 'pen' }, at), 'zoom');
  assert.equal(pressAction({ button: 0 }, at), 'zoom', 'no pointerType: a mouse');
  assert.equal(pressAction(mouse(0, { altKey: true }), at), 'pan', 'Alt/Option + left');
  assert.equal(pressAction(mouse(1), at), 'pan', 'middle button');
  assert.equal(pressAction(mouse(1), { pane: -1 }), 'pan', 'middle button between panes');
  assert.equal(pressAction(mouse(0, { altKey: true }), { pane: -1 }), 'pan', 'Alt + left between panes');
  assert.equal(pressAction({ button: 0, pointerType: 'touch' }, at), 'pan', 'touch keeps one-finger pan');
  assert.equal(pressAction(mouse(0), { pane: -1 }), null, 'plain left between panes: nothing');
  assert.equal(pressAction(mouse(0, { ctrlKey: true }), at), null, 'Ctrl + left (macOS context menu)');
  assert.equal(pressAction(mouse(0, { metaKey: true }), at), null, 'Cmd + left');
  assert.equal(pressAction(mouse(2), at), null, 'right button');
  assert.equal(pressAction(mouse(0), { pane: 0, onLegend: true }), null, 'a legend is a control');
  assert.equal(pressAction(mouse(1), { pane: 0, onLegend: true }), null, 'not panned on a legend either');
  for (const tool of ['arrow', 'line', 'rect', 'ellipse', 'text']) {
    assert.equal(pressAction(mouse(0), { pane: 0, tool }), null, `${tool} tool draws instead`);
    assert.equal(pressAction({ button: 0, pointerType: 'touch' }, { pane: 0, tool }), null, `${tool}: a finger draws`);
    // The pan gestures work with every tool.
    assert.equal(pressAction(mouse(0, { altKey: true }), { pane: 0, tool }), 'pan', `${tool}: Alt/Option + left pans`);
    assert.equal(pressAction(mouse(1), { pane: 0, tool }), 'pan', `${tool}: middle button pans`);
    assert.equal(pressAction(mouse(1), { pane: -1, tool }), 'pan', `${tool}: also between panes`);
    assert.equal(pressAction(mouse(1), { pane: 0, tool, onLegend: true }), null, `${tool}: not on a legend`);
  }
  assert.equal(pressAction(mouse(0), { pane: 2, tool: 'select' }), 'zoom');
});

test('press on a 3D pane: no pan and no zoom area with any tool (its own view takes the presses)', () => {
  const mouse = (button, mods = {}) => ({ button, pointerType: 'mouse', ...mods });
  for (const tool of ['select', 'arrow', 'line', 'rect', 'ellipse', 'text']) {
    const at = { pane: 3, tool, on3D: true };
    assert.equal(pressAction(mouse(0, { altKey: true }), at), null, `${tool}: Alt/Option + left`);
    assert.equal(pressAction(mouse(1), at), null, `${tool}: middle button`);
    assert.equal(pressAction(mouse(0), at), null, `${tool}: plain left`);
    assert.equal(pressAction({ button: 0, pointerType: 'touch' }, at), null, `${tool}: a finger`);
    // The other panes keep their pan.
    assert.equal(pressAction(mouse(0, { altKey: true }), { pane: 0, tool, on3D: false }), 'pan', `${tool}: a time pane`);
  }
});

test('zoom area: click threshold, clamped to the pane, any direction', () => {
  assert.equal(isZoomDrag({ x: 10, y: 10 }, { x: 13, y: 10 }), false);
  assert.equal(isZoomDrag({ x: 10, y: 10 }, { x: 14, y: 10 }), true);
  assert.equal(isZoomDrag({ x: 10, y: 10 }, { x: 12, y: 12 }, 2), true);
  const rect = { x: 100, y: 50, w: 400, h: 200 };
  const a = zoomArea(rect, { x: 200, y: 100 }, { x: 300, y: 150 });
  assert.deepEqual(a, { x: 200, y: 100, w: 100, h: 50, fx0: 0.25, fx1: 0.5, fy0: 0.25, fy1: 0.5 });
  assert.deepEqual(zoomArea(rect, { x: 300, y: 150 }, { x: 200, y: 100 }), a, 'dragged up and left');
  const c = zoomArea(rect, { x: 450, y: 200 }, { x: 900, y: 900 });
  assert.deepEqual([c.x, c.y, c.w, c.h, c.fx1, c.fy1], [450, 200, 50, 50, 1, 1], 'clamped right and bottom');
  const d = zoomArea(rect, { x: 150, y: 80 }, { x: -50, y: -50 });
  assert.deepEqual([d.x, d.y, d.fx0, d.fy0], [100, 50, 0, 0], 'clamped left and top');
});

test('zoom area: the click threshold is measured on the clamped area', () => {
  const rect = { x: 100, y: 50, w: 400, h: 200 };
  // Pressed 1 px inside the right edge, moved 5 px out: the pointer moved 5 px, the area is 1 px.
  const edge = zoomArea(rect, { x: 499, y: 100 }, { x: 504, y: 100 });
  assert.deepEqual([edge.w, edge.h], [1, 0]);
  assert.equal(isZoomAreaDrag(edge), false, 'near-invisible area: a click');
  assert.equal(isZoomAreaDrag(zoomArea(rect, { x: 499, y: 52 }, { x: 600, y: 0 })), false, 'corner: 1 x 2 px');
  assert.equal(isZoomAreaDrag(zoomArea(rect, { x: 496, y: 100 }, { x: 600, y: 100 })), true, '4 px wide');
  assert.equal(isZoomAreaDrag({ x: 0, y: 0, w: 3, h: 0 }), false);
  assert.equal(isZoomAreaDrag({ x: 0, y: 0, w: 0, h: 4 }), true, '4 px tall');
  assert.equal(isZoomAreaDrag({ x: 0, y: 0, w: 3, h: 3 }), true, 'diagonal like isZoomDrag');
  assert.equal(isZoomAreaDrag({ x: 0, y: 0, w: 1, h: 1 }, 2), false, 'threshold');
});

test('zoom from area: window from the source window, frame from the value range', () => {
  const source = { window: W(-0.025, 0.025), frame: { center: 0, perDiv: 2 } };
  const area = { w: 100, h: 50, fx0: 0.25, fx1: 0.5, fy0: 0.25, fy1: 0.5 };
  const z = zoomFromArea(area, source);
  assert.close(z.window.tStart, -0.0125, 1e-15);
  assert.close(z.window.tEnd, 0, 1e-15);
  assert.close((z.window.tEnd - z.window.tStart) / 10, 0.00125, 1e-15, 'T/div = (t2 - t1) / 10');
  // Values: top of the area = 0 + (0.5 - 0.25) * 8 * 2 = 4, bottom = 0.
  assert.close(z.frame.perDiv, 0.5, 1e-15);
  assert.close(z.frame.center, 2, 1e-15);
  const flat = zoomFromArea({ ...area, h: 7 }, source);
  assert.deepEqual(flat.frame, source.frame, 'under 8 px tall: source frame kept');
  assert.ok(flat.frame !== source.frame);
  const narrow = zoomFromArea({ ...area, w: 3 }, source);
  assert.deepEqual(narrow.window, source.window, 'under 4 px wide: source window kept');
  assert.equal(zoomFromArea(area, { window: W(0, 1), frame: null }).frame, null);
  const own = zoomFromArea({ w: 50, h: 50, fx0: 0.5, fx1: 1, fy0: 0, fy1: 1 }, { window: W(10, 20), frame: { center: 1, perDiv: 1 } });
  assert.deepEqual(own.window, W(15, 20), 'the source own window, not the global view');
  assert.deepEqual(own.frame, { center: 1, perDiv: 1 }, 'full height: same frame');
});

test('zoom dialog defaults: checked trace and target pane', () => {
  assert.deepEqual(zoomDialogDefaults({ inPane: ['C1'], paneCount: 4, occupied: [0], sourcePane: 0 }),
    { checked: ['C1'], target: 1 });
  assert.deepEqual(zoomDialogDefaults({ inPane: ['C1', 'F1'], selected: 'F1', paneCount: 4, occupied: [0, 1], sourcePane: 1 }),
    { checked: ['F1'], target: 2 });
  assert.deepEqual(zoomDialogDefaults({ inPane: ['C1', 'F1'], selected: 'C3', paneCount: 2, occupied: [0, 1], sourcePane: 1 }),
    { checked: ['C1'], target: 1 }, 'selected elsewhere: the first; every pane busy: the source pane');
  assert.deepEqual(zoomDialogDefaults({ inPane: [], paneCount: 1, occupied: new Set([0]), sourcePane: 0 }),
    { checked: [], target: 0 });
});

/** Setup.lss with a 5 ms/div timebase centred on 0 and the given extra lines (synthetic values). */
function lss(extra, traces = { C1: {}, F1: {}, F2: {} }) {
  return parseLss(decodeText(buildLss({
    traces,
    extra: [
      'Set Horizontal = Acquisition.Horizontal',
      'Horizontal.HorScale = 0.005',
      'Horizontal.HorOffset = 0',
      'Horizontal.HorOffsetOrigin = 5',
      ...extra,
    ],
  })));
}

test('Setup.lss own windows: T/div = base / HorZoom, centre = base centre + HorPos x span', () => {
  const setup = lss([
    'Set F1Zoom = F1.Zoom',
    'F1Zoom.HorZoom = 10',
    'F1Zoom.HorPos = 0.25',
    'f2.zoom.horzoom = 4',          // case-insensitive keys; HorPos missing = 0
    'C1.Zoom.HorZoom = 10',         // channels never get one
  ]);
  const base = lssTimeWindow(setup.values);
  assert.deepEqual([base.tStart, base.tEnd], [-0.025, 0.025]);
  const w = lssTraceWindows(setup, ['C1', 'F1', 'F2'], base);
  assert.deepEqual(Object.keys(w), ['F1', 'F2']);
  assert.close((w.F1.tEnd - w.F1.tStart) / 10, 0.0005, 1e-15);
  assert.close((w.F1.tStart + w.F1.tEnd) / 2, 0.0125, 1e-15);
  assert.close((w.F2.tEnd - w.F2.tStart) / 10, 0.00125, 1e-15);
  assert.close((w.F2.tStart + w.F2.tEnd) / 2, 0, 1e-15);
});

test('Setup.lss own windows: skipped when trivial, invalid, or without a base window', () => {
  const base = W(-0.025, 0.025);
  const pick = (lines) => lssTraceWindows(lss(lines), ['C1', 'F1', 'F2'], base);
  assert.deepEqual(pick(['F1.Zoom.HorZoom = 1', 'F1.Zoom.HorPos = 0']), {}, 'not zoomed');
  assert.deepEqual(Object.keys(pick(['F1.Zoom.HorZoom = 1', 'F1.Zoom.HorPos = -0.5'])), ['F1'], 'only moved');
  assert.deepEqual(pick(['F1.Zoom.HorZoom = 0', 'F2.Zoom.HorZoom = -2']), {}, 'HorZoom <= 0');
  assert.deepEqual(pick(['F1.Zoom.HorZoom = "abc"', 'F2.Zoom.HorPos = 0.2']), {}, 'HorZoom not a number or missing');
  assert.deepEqual(pick(['F1.Zoom.HorZoom = 5', 'F1.Zoom.HorPos = "x"']), {}, 'HorPos not a number');
  assert.deepEqual(lssTraceWindows(lss(['F1.Zoom.HorZoom = 5']), ['F1'], null), {}, 'no base window');
  assert.deepEqual(lssTraceWindows(null, ['F1'], base), {});
  assert.deepEqual(lssTraceWindows(lss(['F1.Zoom.HorZoom = 5']), ['F2'], base), {}, 'only the given names');
});

test('Setup.lss own windows: a trace that is off has its window too, and its box shows it before it is on', () => {
  // scope.js seeds state.window from lssTraceWindows for every notebook trace when the view opens,
  // shown or not, so the box of a function that is off shows its own T/div, not the timebase's,
  // before it is turned on and loaded (stripModel: no data, no frame yet).
  const setup = lss(['F2.Zoom.HorZoom = 5', 'F2.Zoom.HorPos = 0.1'],
    { C1: {}, F1: {}, F2: { view: false, useGrid: 'YT2' } });
  const names = ['C1', 'F1', 'F2'];
  const iv = initialView(setup, names);
  assert.deepEqual(iv.visible, { C1: true, F1: true, F2: false });
  const windows = lssTraceWindows(setup, names, iv.time);
  assert.deepEqual(Object.keys(windows), ['F2'], 'the window of a trace that is off');
  assert.close((windows.F2.tEnd - windows.F2.tStart) / 10, 0.001, 1e-15);
  const m = buildDescriptorModel({ names, lss: setup, visible: iv.visible, view: iv.time, windows });
  const [, f1, f2] = m.traces;
  assert.equal(f2.off, true);
  assert.deepEqual(f2.body, ['—', '1\u202fms'], 'its own 1 ms/div while off, not 5 ms');
  assert.deepEqual(f1.body, ['—', '5\u202fms'], 'a function without a window follows the timebase');
  assert.equal(m.timebase.perDiv, '5.00\u202fms/div');
});

test('Setup.lss own windows: memory and zoom objects too', () => {
  const setup = parseLss(decodeText(buildLss({
    extra: [
      'Set Memory = XStreamDSO.Memory',
      'Set M1 = Memory.M1',
      'M1.View = True',
      'M1.UseGrid = "YT1"',
      'M1.Zoom.HorZoom = 2',
      'Set Zoom = XStreamDSO.Zoom',
      'Set Z1 = Zoom.Z1',
      'Z1.View = True',
      'Z1.UseGrid = "YT1"',
      'Z1.Zoom.HorZoom = 5',
      'Z1.Zoom.HorPos = -0.1',
    ],
  })));
  const w = lssTraceWindows(setup, ['M1', 'Z1'], W(0, 1));
  assert.close(w.M1.tEnd - w.M1.tStart, 0.5, 1e-15);
  assert.close(w.Z1.tEnd - w.Z1.tStart, 0.2, 1e-15);
  assert.close((w.Z1.tStart + w.Z1.tEnd) / 2, 0.4, 1e-15);
});

test('i18n: the R15 strings exist in English and Korean; both dictionaries have the same keys', async () => {
  const { dictionaries } = await import('../js/i18n.js');
  const { en, ko } = dictionaries;
  assert.deepEqual(Object.keys(ko).filter((k) => !Object.hasOwn(en, k)), []);
  assert.deepEqual(Object.keys(en).filter((k) => !Object.hasOwn(ko, k)), []);
  for (const k of ['trace.time', 'trace.follow', 'trace.deleteZoom', 'timebase.perDiv', 'timebase.center', 'scope.hint']) {
    assert.ok(typeof en[k] === 'string' && en[k].trim() && typeof ko[k] === 'string' && ko[k].trim(), k);
  }
  assert.ok(/Alt\+drag/.test(en['scope.hint']) && /sideways scroll/.test(en['scope.hint']));
  assert.ok(/Alt\+드래그/.test(ko['scope.hint']) && /가로 스크롤/.test(ko['scope.hint']));
  assert.equal(ko['trace.follow'], '타임베이스 따르기');
  assert.equal(ko['trace.deleteZoom'], '확대 파형 삭제');
});

test('windowCenter: the middle of a window, 0 when it is only a rounding error away', () => {
  assert.equal(windowCenter({ tStart: -0.020000000000000004, tEnd: 0.01999999999999999 }), 0);
  assert.equal(windowCenter({ tStart: -0.005000000000000007, tEnd: 0.004999999999999993 }), 0);
  assert.equal(windowCenter({ tStart: 0.001, tEnd: 0.003 }), 0.002);
  // A real offset, however small next to a wide window, is kept when above a billionth of the span.
  assert.ok(Math.abs(windowCenter({ tStart: -1 + 1e-8, tEnd: 1 + 1e-8 }) - 1e-8) < 1e-15);
  assert.equal(windowCenter({ tStart: 1e-15, tEnd: 3e-15 }), 2e-15);
  // A vertical frame: its 8 divisions are the span.
  assert.equal(snapCenter(-4.440892098500626e-16, 8 * 1.2), 0);
  assert.equal(snapCenter(-0.25, 8 * 0.1), -0.25);
  assert.equal(snapCenter(5e-13, 8 * 1e-6), 5e-13);
  assert.equal(snapCenter(1, NaN), 1);
});

test('i18n: the zoom dialog and the toolbar hint (R15 stage 3)', async () => {
  const { dictionaries } = await import('../js/i18n.js');
  const { en, ko } = dictionaries;
  // (r15-plan.md item 11 had "zoom time"; the wheel also zooms an FFT's frequency. Not "horizontal
  // zoom": in an XY pane the wheel changes the X trace's window, not the X axis. Shift+wheel scales
  // the pane's traces when none is selected, in an XY pane X too: not only "vertical".)
  assert.equal(en['scope.hint'], 'Wheel: zoom time/frequency · Drag: zoom area · Alt+drag or sideways scroll: pan · Shift+wheel: scale selected/all traces · Double-click: reset');
  // The hint shares the toolbar row from a 1185 px wide window up, 389 px wide there: two lines
  // of 12 px Helvetica Neue or Arial hold about 142 characters (the hint before 6b25b75 had 140);
  // a third line makes the page scroll with a notebook open.
  assert.ok(en['scope.hint'].length <= 142, `${en['scope.hint'].length} characters`);
  assert.equal(ko['scope.hint'], '휠: 시간(FFT는 주파수) 확대·축소 · 드래그: 확대 영역 · Alt+드래그 또는 가로 스크롤: 이동 · Shift+휠: 선택한 트레이스(없으면 그 Pane의 트레이스)의 배율 · 더블클릭: 처음 화면');
  assert.deepEqual([en['zoom.title'], ko['zoom.title']], ['Zoom', '확대']);
  assert.deepEqual([en['zoom.showIn'], ko['zoom.showIn']], ['Show in', '표시할 Pane']);
  assert.deepEqual([en['zoom.pane'], ko['zoom.pane']], ['Pane {pane}', '{pane}번 Pane']);
  assert.deepEqual([en['zoom.noneChosen'], ko['zoom.noneChosen']], ['Choose at least one waveform.', '파형을 하나 이상 고르세요.']);
  for (const k of ['zoom.editTitle', 'zoom.waveforms', 'zoom.ok']) {
    assert.ok(typeof en[k] === 'string' && en[k].trim() && typeof ko[k] === 'string' && ko[k].trim(), k);
  }
});

test('unitMoved: points of a session the open file would draw in another horizontal unit', () => {
  const said = { C1: 's', F1: 's', F2: 'Hz', F3: null };
  const traces = ['C1', 'F1', 'F2', 'F3', 'F4', 'Zc1'];
  // Here F1 is an FFT and F2 is in seconds (same names, other traces); F4's unit is not known yet.
  const moved = unitMoved(said, { C1: 's', F1: 'Hz', F2: ' S ', F3: 'Hz' }, { Zc1: 'F2', Zc2: 'F2', Zc3: 'C1' }, traces);
  assert.deepEqual(['C1', 'F1', 'F2', 'F3', 'F4', 'Zc1'].map(moved), [false, true, true, false, false, true]);
  // Not in this file: its window falls back to the timebase, in seconds.
  assert.equal(moved('Zc2'), true, 'a zoom trace of an FFT');
  assert.equal(moved('Zc3'), false, 'a zoom trace of a channel');
  assert.equal(moved('M9'), false, 'no unit said');
  // A session without units (saved before them): nothing is said to differ.
  assert.equal(unitMoved(undefined, { F1: 'Hz' }, {}, traces)('F1'), false);
  // Units compare as sameUnit: letter case and spaces do not count.
  assert.equal(unitMoved({ F2: 'hz' }, { F2: 'Hz' }, {}, traces)('F2'), false);
});

test('axisNames: XY and 3D captions tell two traces with one signal name apart, as a time legend does', () => {
  const label = (n) => ({ F2: 'FFT 전류', F4: 'FFT 전류', C1: 'Ia', Zc1: 'Ia', C2: 'Ib' })[n] ?? n;
  const isZoom = (n) => n === 'Zc1';
  assert.deepEqual([...axisNames(['F2', 'F4'], label, isZoom)], [['F2', 'FFT 전류 (F2)'], ['F4', 'FFT 전류 (F4)']]);
  assert.deepEqual([...axisNames(['C1', 'Zc1'], label, isZoom)], [['C1', 'Ia'], ['Zc1', 'Ia (Zc1)']]);
  assert.deepEqual([...axisNames(['C1', 'C2'], label, isZoom)], [['C1', 'Ia'], ['C2', 'Ib']]);
  // One trace on two axes: its signal name alone.
  assert.deepEqual([...axisNames(['F2', 'F2'], label)], [['F2', 'FFT 전류']]);
});
