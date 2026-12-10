import { test, assert } from './harness.js';
import { buildLss } from './fixtures.js';
import { decodeText, parseLss } from '../js/lnb.js';
import { initialView, lssTimeWindow } from '../js/layout.js';
import { buildDescriptorModel } from '../js/descriptors.js';
import {
  isZoomName, zoomNumber, sortZoomNames, nextZoomName, canOwnWindow, isSecondsUnit, horizontalUnit, zoomWindow, panWindow,
  sameWindow, wheelDelta, scrollIntent, windowTargets, paneWindow, ownWindowAfterEdit, snapCenter, windowCenter, isZoomDrag, zoomArea,
  isZoomAreaDrag, zoomFromArea, zoomDialogDefaults, lssTraceWindows, pressAction,
} from '../js/zoom.js';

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
  assert.equal(en['scope.hint'], 'Wheel: zoom time · Drag: zoom area · Alt+drag or sideways scroll: pan · Shift+wheel: scale of the selected trace · Double-click: reset');
  assert.equal(ko['scope.hint'], '휠: 시간 확대·축소 · 드래그: 확대 영역 · Alt+드래그 또는 가로 스크롤: 이동 · Shift+휠: 선택한 트레이스의 세로 배율 · 더블클릭: 처음 화면');
  assert.deepEqual([en['zoom.title'], ko['zoom.title']], ['Zoom', '확대']);
  assert.deepEqual([en['zoom.showIn'], ko['zoom.showIn']], ['Show in', '표시할 Pane']);
  assert.deepEqual([en['zoom.pane'], ko['zoom.pane']], ['Pane {pane}', '{pane}번 Pane']);
  assert.deepEqual([en['zoom.noneChosen'], ko['zoom.noneChosen']], ['Choose at least one waveform.', '파형을 하나 이상 고르세요.']);
  for (const k of ['zoom.editTitle', 'zoom.waveforms', 'zoom.ok']) {
    assert.ok(typeof en[k] === 'string' && en[k].trim() && typeof ko[k] === 'string' && ko[k].trim(), k);
  }
});
