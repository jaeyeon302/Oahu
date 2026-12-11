import { test, assert } from './harness.js';
import {
  defaultXYZAxes, axisCandidates, changedPaneKinds, fillAxes,
  PANE_KINDS, SELECTABLE_PANE_KINDS, paneKindsOf, paneKindOf, isTimePane, keepPaneKinds, setPaneKind, assignAxis,
  keepPaneTraces, restorePaneAxes, defaultXYAxes, xySlots, slotAt, xyToPane, nearestPoint, formatValue, createLoadGate, gatherOnTimePane,
  plotArea, legendRoom, PLOT_GAP, SIDE_GAIN,
} from '../js/panes.js';
import { sessionFromState, validateSession, applySession } from '../js/preset.js';
import { I18N as XY_I18N, horizontalAxisName } from '../js/xyview.js';
import { I18N as XYZ_I18N } from '../js/xyzpane.js';
import { createXYPanes, XY_MAX_POINTS } from '../js/xypane.js';
import { reassignPanes } from '../js/layout.js';

const roundTrip = (v) => JSON.parse(JSON.stringify(v));
const XY = (x, y) => ({ kind: 'xy', x, y });

test('panes: axes restored after deletion follow layout changes and leave occupied axes alone', () => {
  const saved = [[0, 'x', 'Zc1'], [1, 'y', 'Zc1'], [2, 'z', 'Zc1']];
  const aside = {};
  const original = { 0: XY('C1', 'C2'), 1: XY('C2', null), 2: XY(null, null) };
  const active = keepPaneKinds(original, 1, aside);
  assert.deepEqual(restorePaneAxes(active, saved), { 0: XY('C1', 'C2') });
  assert.deepEqual(restorePaneAxes(aside, saved), { 1: XY('C2', 'Zc1'), 2: XY(null, null) });
  assert.deepEqual(restorePaneAxes(keepPaneKinds(active, 3, aside), saved),
    { ...original, 1: XY('C2', 'Zc1') });
});

test('panes: kinds; a pane not listed (or listed as yt or garbage) is a time pane', () => {
  assert.deepEqual(PANE_KINDS, ['yt', 'xy', 'xyz']);
  assert.deepEqual(SELECTABLE_PANE_KINDS, ['yt', 'xy', 'xyz']);
  const map = { 1: XY('C1', 'C2'), 2: { kind: 'yt' }, 3: { kind: 'polar' }, 4: null };
  assert.deepEqual(paneKindOf(map, 1), XY('C1', 'C2'));
  for (const p of [0, 2, 3, 4, 9]) assert.deepEqual(paneKindOf(map, p), { kind: 'yt' }, String(p));
  assert.deepEqual(paneKindOf(null, 0), { kind: 'yt' });
  assert.ok(isTimePane(map, 0) && !isTimePane(map, 1));
});

test('panes: paneKindsOf validates indices, kinds and axis names, warning about each drop', () => {
  const warnings = [];
  const warn = (path, value) => warnings.push([path, value]);
  const out = paneKindsOf({
    0: XY('C1', 'C2'),
    1: { kind: 'xy', x: 'F1' },               // y missing: unassigned
    2: { kind: 'yt' },                         // default: dropped silently
    3: { kind: 'polar', x: 'C1' },             // unknown kind
    4: { kind: 'xyz', x: 'C1', y: 'C2', z: 7, note: 'kept' },
    5: 'xy',
    999: XY('C1', 'C2'),                       // beyond 16 x 16 panes
    '-1': XY('C1', 'C2'),
    6: { kind: 'xy', x: '', y: 'C2' },
  }, { warn });
  assert.deepEqual(out, {
    0: XY('C1', 'C2'),
    1: XY('F1', null),
    4: { note: 'kept', kind: 'xyz', x: 'C1', y: 'C2', z: null },
    6: XY(null, 'C2'),
  });
  assert.deepEqual(warnings.map((w) => w[0]).sort(), ['panes.-1', 'panes.3.kind', 'panes.4.z', 'panes.5.kind', 'panes.6.x', 'panes.999'].sort());
  assert.equal(paneKindsOf([XY('C1', 'C2')]), null);
  assert.equal(paneKindsOf('xy'), null);
  assert.deepEqual(paneKindsOf({}), {});
});

test('panes: a layout change keeps the kinds of the panes that remain and never turns a time pane', () => {
  const map = { 1: XY('C1', 'C2'), 3: XY('C3', 'C4'), 5: XY('F1', 'F2') };
  assert.deepEqual(keepPaneKinds(map, 8), map);
  // Panes that are gone are dropped: the last pane (which takes their traces) stays as it was.
  assert.deepEqual(keepPaneKinds(map, 3), { 1: XY('C1', 'C2') });
  assert.deepEqual(keepPaneKinds(map, 2), { 1: XY('C1', 'C2') });
  assert.deepEqual(keepPaneKinds(map, 1), {});
  assert.deepEqual(keepPaneKinds({ 0: { kind: 'yt' }, x: XY('C1', 'C2') }, 4), {});
  assert.deepEqual(keepPaneKinds(null, 4), {});
  assert.deepEqual(keepPaneKinds(map, 0), {});
});

test('panes: 2 x 2 -> 1 x 1 -> 2 x 2 keeps pane 0 a time pane and brings the XY and 3D panes back', () => {
  const xy = XY('C1', 'C2'), xyz = { kind: 'xyz', x: 'C1', y: 'C2', z: 't' };
  const aside = {};
  const one = keepPaneKinds({ 1: xy, 3: xyz }, 1, aside);
  assert.deepEqual(one, {}, 'the only pane (all traces on it) stays a time pane');
  assert.ok(isTimePane(one, 0));
  assert.equal(aside[1], xy);
  assert.equal(aside[3], xyz);
  // 2 x 1: pane 1 is back (same entry object: a 3D camera follows it); pane 3 waits.
  const two = keepPaneKinds(one, 2, aside);
  assert.equal(two[1], xy);
  assert.deepEqual(Object.keys(aside), ['3']);
  const four = keepPaneKinds(two, 4, aside);
  assert.ok(isTimePane(four, 0) && isTimePane(four, 2));
  assert.equal(four[1], xy);
  assert.equal(four[3], xyz);
  assert.deepEqual(aside, {});
  // A pane that exists keeps its own kind; a set-aside kind never replaces it.
  const again = {};
  keepPaneKinds({ 1: xy }, 1, again);
  assert.deepEqual(keepPaneKinds({ 1: XY('F1', 'F2') }, 2, again), { 1: XY('F1', 'F2') });
  assert.deepEqual(again, {});
});

test('panes: traces a smaller layout moves onto an XY or 3D last pane go to a time pane', () => {
  const layout = (paneOf, kinds, count) =>
    gatherOnTimePane(paneOf, reassignPanes(paneOf, count), keepPaneKinds(kinds, count, {}), count);
  const before = { C1: 0, C2: 1, C3: 2, C4: 3, F1: -1 };
  // 2 x 2 -> 2 x 1 with pane 1 XY: C3 and C4 join C1 on pane 0, the last time pane.
  const a = layout(before, { 1: XY('C1', 'C2') }, 2);
  assert.deepEqual(a.paneOf, { C1: 0, C2: 1, C3: 0, C4: 0, F1: -1 });
  assert.deepEqual(a.paneKind, { 1: XY('C1', 'C2') });
  // 1 x 1 with pane 0 XY: no time pane is left, so pane 0 becomes one and shows every trace.
  const b = layout(before, { 0: XY('C1', 'C2'), 3: { kind: 'xyz', x: 't', y: 'C1', z: 'C2' } }, 1);
  assert.deepEqual(b.paneOf, { C1: 0, C2: 0, C3: 0, C4: 0, F1: -1 });
  assert.deepEqual(b.paneKind, {});
  // A last pane that is a time pane takes them, as before; nothing moved: the maps themselves.
  const kinds = { 0: XY('C1', 'C2') };
  const c = layout(before, kinds, 2);
  assert.deepEqual(c.paneOf, { C1: 0, C2: 1, C3: 1, C4: 1, F1: -1 });
  const after = reassignPanes({ C1: 0, C2: 1 }, 2);
  const same = gatherOnTimePane({ C1: 0, C2: 1 }, after, kinds, 2);
  assert.equal(same.paneOf, after);
  assert.equal(same.paneKind, kinds);
  // Only traces that came from the panes that are gone move (one already on the XY pane stays).
  const d = layout({ C1: 1, C2: 2 }, { 1: XY('C1', 'C2') }, 2);
  assert.deepEqual(d.paneOf, { C1: 1, C2: 0 });
});

test('panes: XY legend and drawing: zoom traces load through their source, sequences say so, the Y style is used', () => {
  const t = (key, vars) => `${key}${vars ? ` ${JSON.stringify(vars)}` : ''}`;
  const sine = { count: 4, dt: 1, t0: 0, gain: 1, offset: 0, vUnit: 'V', pyramid: null, rawRange: (a, b) => new Int16Array(b - a) };
  const seq = { ...sine, count: 8, segmentCount: 2, header: { segmentCount: 2 }, segments: null };
  const state = {
    paneKind: { 0: XY('C1', 'Zc1'), 1: XY('C1', 'C4') },
    frame: { C1: { center: 0, perDiv: 1 }, Zc1: { center: 0, perDiv: 1 }, C4: { center: 0, perDiv: 1 } },
    color: { C1: '#FF0000', Zc1: '#00FF00', C4: '#0000FF' },
    lineWidth: { C4: 3 }, lineMode: {},
    progress: { C2: 0.4 },
  };
  const data = { C1: sine };
  const loads = [];
  const calls = [];
  const renderer = { drawRaw: (rect, xs, raw, count, scale, color, style) => calls.push({ count, style }) };
  const xy = createXYPanes({
    renderer, ctx: null, state, t, font: () => '12px sans-serif',
    windowOf: () => ({ tStart: 0, tEnd: 3 }),
    displayName: (n) => n,
    load: (n) => loads.push(n),
    names: () => ['C1', 'C2', 'C4', 'Zc1'],
    traceData: (n) => data[n === 'Zc1' ? 'C2' : n],
    progressOf: (n) => state.progress[n === 'Zc1' ? 'C2' : n],
  });
  const rect = { x: 0, y: 0, w: 100, h: 80 };
  xy.draw(0, rect);
  assert.deepEqual(loads, ['Zc1'], 'the zoom trace is asked for');
  assert.ok(!xy.legend(0).some((l) => l.text.startsWith('xy.loadFailed')), 'its source is loading: no "could not be read"');
  delete state.progress.C2;
  assert.ok(xy.legend(0).some((l) => l.text.startsWith('xy.loadFailed')), 'loading ended without data: named');
  data.C4 = seq;
  xy.draw(1, rect);
  assert.ok(xy.legend(1).some((l) => l.text === 'xy.firstSegment {"name":"C4","count":2}'), 'only segment 1 of the sequence');
  assert.ok(calls.length > 0);
  assert.deepEqual(calls.at(-1).style, { width: 3, mode: 'line' }, 'the Y trace width');
  state.lineMode.C4 = 'dots';
  xy.clear();
  xy.draw(1, rect);
  assert.deepEqual(calls.at(-1).style, { width: 3, mode: 'dots' }, 'the Y trace drawn as dots: its dot size (width + 1)');
  state.lineMode.C4 = 'line';
  state.lineWidth = {};
  state.paneKind[1] = { ...XY('C1', 'C4'), mode: 'points' };
  xy.clear();
  xy.draw(1, rect);
  assert.deepEqual(calls.at(-1).style, { width: 1, mode: 'dots' }, 'the pane option: 2 px dots of a 1 px trace');
});

test('panes: an XY pane plots on the whole pane (its legend is drawn over it); its decimation note can be turned off', () => {
  // 300,000 X samples in the window: every 2nd is kept. X and Y read -1..1 V along a diagonal.
  const N = 300000;
  assert.ok(N > XY_MAX_POINTS && N <= 2 * XY_MAX_POINTS);
  const ramp = { count: N, dt: 1, t0: 0, gain: 1e-3, offset: 0, vUnit: 'V', pyramid: null,
    rawRange: (a, b) => Int16Array.from({ length: b - a }, (_, k) => ((a + k) % 2001) - 1000) };
  const t = (key, vars) => `${key}${vars ? ` ${JSON.stringify(vars)}` : ''}`;
  const state = {
    paneKind: { 0: XY('C1', 'C2') },
    // (1 V, 1 V) is at 90 % of the width and 8 % of the height: where a top-right legend sits.
    frame: { C1: { center: 0, perDiv: 0.25 }, C2: { center: 0, perDiv: 0.3 } },
    color: { C1: '#FF0000', C2: '#00FF00' }, lineWidth: {}, lineMode: {}, progress: {},
  };
  const rects = [];
  const renderer = { drawRaw: (rect) => rects.push(rect) };
  let note = true;
  const make = (extra) => createXYPanes({
    renderer, ctx: null, state, t, font: () => '12px sans-serif',
    windowOf: () => ({ tStart: 0, tEnd: N - 1 }),
    displayName: (n) => n,
    load: () => {},
    names: () => ['C1', 'C2'],
    traceData: () => ramp,
    ...extra,
  });
  const xy = make({ decimationNote: () => note });
  const rect = { x: 8.5, y: 20.25, w: 600, h: 300 };
  xy.draw(0, rect);
  assert.ok(rects.length > 0);
  for (const r of rects) assert.deepEqual(r, rect, 'the curve on the whole pane: no band left for the legend');
  // The read-out's point and the axis slots: in the whole pane too.
  const top = xyToPane(rect, state.frame.C1, state.frame.C2, 1, 1);
  assert.ok(Math.abs(top.px - (rect.x + 0.9 * rect.w)) < 1e-9 && top.py < rect.y + 0.1 * rect.h, JSON.stringify(top));
  assert.equal(xy.hoverAt(0, rect, top.px, top.py), true, 'a point under the legend is picked');
  assert.equal(xy.hoverAt(0, rect, top.px, top.py), false, 'the same point: no change');
  const slots = xySlots(rect);
  assert.equal(xy.slotAt(0, rect, slots.x.x + 1, slots.x.y + 1), 'x');
  assert.equal(xy.slotAt(0, rect, slots.y.x + 1, slots.y.y + 1), 'y');
  // A legend in a bottom corner over the X slot: the slot is hit-tested above it (xySlots).
  const legend = { x: rect.x + 200, y: rect.y + rect.h - 30, w: 396, h: 26 };
  const under = make({ legendBox: (p) => (p === 0 ? legend : null) });
  const moved = xySlots(rect, legend);
  assert.ok(moved.x.y + moved.x.h <= legend.y && moved.x.y < slots.x.y, JSON.stringify(moved.x));
  assert.equal(under.slotAt(0, rect, moved.x.x + 1, moved.x.y + 1), 'x');
  assert.equal(under.slotAt(0, rect, slots.x.x + 1, slots.x.y + slots.x.h - 1), null, 'not under the legend');
  assert.equal(under.slotAt(0, rect, slots.y.x + 1, slots.y.y + 1), 'y');
  // The note: on by default and while the setting is on, gone while it is off; the other lines stay.
  const texts = (o) => o.legend(0).map((l) => l.text);
  const on = texts(xy);
  assert.ok(on.includes('xy.decimated {"n":2}'), JSON.stringify(on));
  note = false;
  const off = texts(xy);
  assert.deepEqual(off, on.filter((text) => !text.startsWith('xy.decimated')));
  assert.ok(off.length >= 2, 'the time/div and the caption stay');
  note = true;
  assert.deepEqual(texts(xy), on);
  const plain = make({});
  plain.draw(0, rect);
  assert.deepEqual(texts(plain), on, 'without the option: the note shows');
  // Below XY_MAX_POINTS there is nothing to note, whatever the setting.
  const few = make({ decimationNote: () => true, windowOf: () => ({ tStart: 0, tEnd: 999 }) });
  few.draw(0, rect);
  assert.ok(!texts(few).some((text) => text.startsWith('xy.decimated')));
});

test('panes: an XY pane may draw dots; 3D keeps time on one axis only', () => {
  const warnings = [];
  const out = paneKindsOf({
    0: { kind: 'xy', x: 'C1', y: 'C2', mode: 'points' },
    1: { kind: 'xy', x: 'C1', y: 'C2', mode: 'dots' },
    2: { kind: 'xyz', x: 't', y: 't', z: 'C1', mode: 'points' },
    3: { kind: 'xy', x: 't', y: 'C2' },
  }, { warn: (path) => warnings.push(path) });
  assert.deepEqual(out, {
    0: { mode: 'points', kind: 'xy', x: 'C1', y: 'C2' },   // unknown and extra fields first
    1: XY('C1', 'C2'),
    2: { kind: 'xyz', x: 't', y: null, z: 'C1' },
    3: XY(null, 'C2'),
  });
  assert.deepEqual(warnings.sort(), ['panes.1.mode', 'panes.2.mode', 'panes.2.y', 'panes.3.x']);
  assert.deepEqual(setPaneKind({}, 0, { kind: 'xy', x: 'C1', y: 'C2', mode: 'points' })[0], { kind: 'xy', x: 'C1', y: 'C2', mode: 'points' });
  assert.deepEqual(setPaneKind({}, 0, { kind: 'xy', x: 'C1', y: 'C2', mode: 'line' })[0], XY('C1', 'C2'));
  assert.deepEqual(setPaneKind({}, 0, { kind: 'xyz', x: 'C1', y: 'C2', z: 't', mode: 'points' })[0], { kind: 'xyz', x: 'C1', y: 'C2', z: 't' });
  assert.equal(assignAxis(out, 0, 'x', 'C3')[0].mode, 'points', 'a drop keeps the mode');
  // A 3D pane may show the whole record (range 'all'); 'view' is the default and not stored.
  const r = paneKindsOf({ 0: { kind: 'xyz', x: 't', y: 'C1', z: 'C2', range: 'all' }, 1: { kind: 'xyz', x: 't', y: 'C1', z: 'C2', range: 'some' },
    2: { kind: 'xy', x: 'C1', y: 'C2', range: 'all' } }, { warn: (path) => warnings.push(path) });
  assert.equal(r[0].range, 'all');
  assert.ok(!Object.hasOwn(r[1], 'range') && !Object.hasOwn(r[2], 'range'));
  assert.ok(warnings.includes('panes.1.range') && warnings.includes('panes.2.range'));
  assert.equal(setPaneKind({}, 0, { kind: 'xyz', x: 't', y: 'C1', z: 'C2', range: 'all' })[0].range, 'all');
  assert.ok(!Object.hasOwn(setPaneKind({}, 0, { kind: 'xyz', x: 't', y: 'C1', z: 'C2', range: 'view' })[0], 'range'));
});

test('panes: the load gate asks once per trace until the pane entry changes', () => {
  const asked = [];
  const gate = createLoadGate((n) => asked.push(n));
  const e = XY('C1', 'C2');
  for (let frame = 0; frame < 5; frame++) { gate.need(0, e, 'C1', false); gate.need(0, e, 'C2', true); }
  assert.deepEqual(asked, ['C1'], 'a failed or pending load is not asked again every frame');
  assert.ok(gate.failed(0, e, 'C1', false, false), 'not loaded, not loading: failed');
  assert.ok(!gate.failed(0, e, 'C1', false, true), 'still loading');
  assert.ok(!gate.failed(0, e, 'C2', true, false));
  assert.ok(!gate.failed(1, e, 'C1', false, false), 'pane 1 did not ask');
  const e2 = { ...e, y: 'C3' };
  gate.need(0, e2, 'C1', false);
  assert.deepEqual(asked, ['C1', 'C1'], 'another entry (a trace dropped on an axis): asked again once');
  gate.need(0, e2, 'C1', true);
  gate.need(0, e2, 'C1', false);
  assert.deepEqual(asked, ['C1', 'C1', 'C1'], 'loaded then gone (unloaded): asked again');
  gate.reset();
  gate.need(0, e2, 'C1', false);
  assert.equal(asked.length, 4);
});

test('panes: setPaneKind, assignAxis and keepPaneTraces return new maps', () => {
  const map = { 1: XY('C1', 'C2') };
  const a = setPaneKind(map, 0, { kind: 'xy', x: 'F1', y: '', extra: 1 });
  assert.deepEqual(a, { 0: XY('F1', null), 1: XY('C1', 'C2') });
  assert.deepEqual(map, { 1: XY('C1', 'C2') }, 'input unchanged');
  assert.deepEqual(setPaneKind(a, 0, { kind: 'yt' }), { 1: XY('C1', 'C2') });
  assert.deepEqual(setPaneKind(a, 1, null), { 0: XY('F1', null) });
  assert.deepEqual(setPaneKind(a, 2, { kind: 'polar' }), a);

  const b = assignAxis(a, 0, 'y', 'C3');
  assert.deepEqual(b[0], XY('F1', 'C3'));
  assert.deepEqual(a[0], XY('F1', null), 'input unchanged');
  assert.equal(assignAxis(b, 0, 'y', 'C3'), b, 'same trace: nothing changes');
  assert.equal(assignAxis(b, 2, 'x', 'C3'), b, 'a time pane has no axis slots');
  assert.equal(assignAxis(b, 0, 'z', 'C3'), b, 'an XY pane has no z');

  const has = (n) => n !== 'C2';
  const c = keepPaneTraces(b, has);
  assert.deepEqual(c, { 0: XY('F1', 'C3'), 1: XY('C1', null) });
  assert.equal(keepPaneTraces(c, has), c, 'nothing to drop: same object');
});

test('panes: default X and Y are the first two distinct candidates', () => {
  assert.deepEqual(defaultXYAxes(['C2', 'C2', 'C1', 'C3']), { x: 'C2', y: 'C1' });
  assert.deepEqual(defaultXYAxes(['C1']), { x: 'C1', y: null });
  assert.deepEqual(defaultXYAxes([]), { x: null, y: null });
});

test('panes: axis candidates: the pane\'s own traces that are on, the traces that are on, then every trace', () => {
  const names = ['C1', 'C2', 'C3', 'F1', 'Zc1'];
  const visible = { C1: true, C2: false, C3: true, F1: true, Zc1: true };
  const paneOf = { C1: 0, C2: 1, C3: 1, F1: 1, Zc1: 0 };
  const list = axisCandidates(names, 1, visible, paneOf);
  assert.deepEqual(list.slice(0, 2), ['C3', 'F1'], 'pane 1: its traces that are on (C2 is off)');
  assert.deepEqual(list.slice(2, 6), ['C1', 'C3', 'F1', 'Zc1'], 'then every trace that is on');
  assert.deepEqual(list.slice(6), names, 'then every trace');
  // The legend and the Layout's Pane types map fill the axes from them alike.
  assert.deepEqual(defaultXYAxes(list), { x: 'C3', y: 'F1' });
  assert.deepEqual(defaultXYZAxes(list), { x: 'C3', y: 'F1', z: 'C1' });
  assert.deepEqual(defaultXYAxes(axisCandidates(names, 0, visible, paneOf)), { x: 'C1', y: 'Zc1' });
  assert.deepEqual(defaultXYAxes(axisCandidates(names, 3, visible, paneOf)), { x: 'C1', y: 'C3' }, 'an empty pane');
  const none = { C1: false, C2: false, C3: false, F1: false, Zc1: false };
  assert.deepEqual(axisCandidates(names, 0, none, paneOf), names, 'nothing on: every trace');
  assert.deepEqual(defaultXYZAxes(axisCandidates(['C1', 'C2'], 0, {}, {})), { x: 't', y: 'C1', z: 'C2' });
});

test('panes: fillAxes fills the empty axes of a chosen kind without putting a trace on two axes', () => {
  const list = ['C1', 'C2', 'C3', 'C4'];
  const xy = defaultXYAxes(list), xyz = defaultXYZAxes(list);
  // Nothing chosen yet: the defaults, as before.
  assert.deepEqual(fillAxes('xy', {}, xy, list), { x: 'C1', y: 'C2' });
  assert.deepEqual(fillAxes('xyz', { x: '', y: '', z: '' }, xyz, list), { x: 'C1', y: 'C2', z: 'C3' });
  for (const few of [[], ['C1'], ['C1', 'C2']]) {
    assert.deepEqual(fillAxes('xyz', {}, defaultXYZAxes(few), few), defaultXYZAxes(few), `${few.length} traces`);
    assert.deepEqual(fillAxes('xy', {}, defaultXYAxes(few), few), defaultXYAxes(few), `${few.length} traces, XY`);
  }
  // An XY pane X = C3, Y = C1 made 3D: Z takes the next trace that no axis has, not C3 again.
  assert.deepEqual(fillAxes('xyz', { x: 'C3', y: 'C1', z: '' }, xyz, list), { x: 'C3', y: 'C1', z: 'C2' });
  // The chosen axes stay as they are, also a trace that is no candidate.
  assert.deepEqual(fillAxes('xyz', { x: 'M1', y: null }, xyz, list), { x: 'M1', y: 'C2', z: 'C3' });
  assert.deepEqual(fillAxes('xy', { y: 'C1' }, xy, list), { x: 'C2', y: 'C1' }, 'X takes the next one');
  // A 3D pane back to XY lost Time on X: X takes a trace that Y does not have.
  assert.deepEqual(fillAxes('xy', { x: '', y: 'C1' }, defaultXYAxes(['C1', 'C2']), ['C1', 'C2']), { x: 'C2', y: 'C1' });
  // One trace: XY (C1, None) made 3D keeps X = C1; Y gets time (no axis has it), Z stays empty.
  assert.deepEqual(fillAxes('xyz', { x: 'C1', y: '' }, defaultXYZAxes(['C1']), ['C1']), { x: 'C1', y: 't', z: null });
  assert.deepEqual(fillAxes('xy', { x: 'C1' }, defaultXYAxes(['C1']), ['C1']), { x: 'C1', y: null });
  // Two traces, both on: X and Y kept, Z gets time; time already on an axis is not taken twice.
  assert.deepEqual(fillAxes('xyz', { x: 'C1', y: 'C2' }, defaultXYZAxes(['C1', 'C2']), ['C1', 'C2']), { x: 'C1', y: 'C2', z: 't' });
  assert.deepEqual(fillAxes('xyz', { x: 't', y: 'C1' }, defaultXYZAxes(['C1']), ['C1']), { x: 't', y: 'C1', z: null });
  // Candidates as axisCandidates gives them (repeats, the pane's own first): each trace once.
  const many = axisCandidates(['C1', 'C2', 'C3'], 0, { C2: true, C3: true }, { C3: 0 });
  assert.deepEqual(fillAxes('xyz', { y: 'C3' }, defaultXYZAxes(many), many), { x: 'C2', y: 'C3', z: 'C1' });
  for (const kind of ['xy', 'xyz']) {
    for (const chosen of [{}, { x: 'C2' }, { y: 'C2' }, { z: 'C2' }, { x: 'C1', z: 'C3' }, { x: 't' }]) {
      const out = fillAxes(kind, chosen, kind === 'xy' ? xy : xyz, list);
      const vals = Object.values(out).filter(Boolean);
      assert.equal(new Set(vals).size, vals.length, `${kind} ${JSON.stringify(chosen)}: no repeats`);
      assert.deepEqual(Object.keys(out), kind === 'xy' ? ['x', 'y'] : ['x', 'y', 'z']);
    }
  }
});

test('panes: fillAxes: an axis hidden under the kind before keeps its trace only when no axis on show has it', () => {
  const list = ['C1', 'C2', 'C3', 'C4'];
  const xyz = defaultXYZAxes(list);
  // 3D C1/C2/C3 made XY (Z hidden, still C3), Y set to C3, then 3D: Z takes the next free trace.
  assert.deepEqual(fillAxes('xyz', { x: 'C1', y: 'C3', z: 'C3' }, xyz, list, ['z']), { x: 'C1', y: 'C3', z: 'C2' });
  // Without the hidden axis it would have stayed (the bug): the hidden list is what tells them apart.
  assert.deepEqual(fillAxes('xyz', { x: 'C1', y: 'C3', z: 'C3' }, xyz, list), { x: 'C1', y: 'C3', z: 'C3' });
  // 3D X = C2, Y = Time, Z = C1 made XY: Y lost Time and took C1; back to 3D, Z (C1) is refilled.
  assert.deepEqual(fillAxes('xy', { x: 'C2', y: '' }, defaultXYAxes(list), list), { x: 'C2', y: 'C1' });
  assert.deepEqual(fillAxes('xyz', { x: 'C2', y: 'C1', z: 'C1' }, xyz, list, ['z']), { x: 'C2', y: 'C1', z: 'C3' });
  // Toggled 3D -> XY -> 3D with nothing changed: Z keeps its trace.
  assert.deepEqual(fillAxes('xyz', { x: 'C1', y: 'C2', z: 'C3' }, xyz, list, ['z']), { x: 'C1', y: 'C2', z: 'C3' });
  // A time pane made XY or 3D again: every axis was hidden; each keeps its trace unless an earlier
  // one has it, the rest are filled.
  assert.deepEqual(fillAxes('xy', { x: 'C3', y: 'C4' }, defaultXYAxes(list), list, ['x', 'y']), { x: 'C3', y: 'C4' });
  assert.deepEqual(fillAxes('xyz', { x: 'C3', y: 'C3', z: '' }, xyz, list, ['x', 'y', 'z']), { x: 'C3', y: 'C2', z: 'C1' });
  // A trace the user put on two axes on show stays twice; only the hidden one gives way.
  assert.deepEqual(fillAxes('xyz', { x: 'M1', y: 'M1', z: 'M1' }, xyz, list, ['z']), { x: 'M1', y: 'M1', z: 'C3' });
  // Time stays on one axis: a hidden Z with Time is not possible (XY has none), a shown one is kept.
  assert.deepEqual(fillAxes('xyz', { x: 't', y: 'C1', z: 'C2' }, xyz, list, ['z']), { x: 't', y: 'C1', z: 'C2' });
  // Few traces: a hidden Z that repeats Y gets time when no axis has it, else nothing.
  assert.deepEqual(fillAxes('xyz', { x: 'C1', y: 'C2', z: 'C2' }, defaultXYZAxes(['C1', 'C2']), ['C1', 'C2'], ['z']),
    { x: 'C1', y: 'C2', z: 't' });
  assert.deepEqual(fillAxes('xyz', { x: 't', y: 'C1', z: 'C1' }, defaultXYZAxes(['C1']), ['C1'], ['z']), { x: 't', y: 'C1', z: null });
});

test('panes: changedPaneKinds lists the panes whose new entry differs, as setPaneKind stores it', () => {
  const map = {
    0: XY('C1', 'C2'),
    1: { kind: 'xyz', x: 't', y: 'C1', z: 'C2', range: 'all' },
    2: { kind: 'xy', x: 'C3', y: 'C4', mode: 'points', note: 'from a newer version' },
  };
  // Every cell as the map shows it: nothing changed (the unknown field does not count).
  const same = [XY('C1', 'C2'), { kind: 'xyz', x: 't', y: 'C1', z: 'C2', range: 'all' },
    { kind: 'xy', x: 'C3', y: 'C4', mode: 'points' }, { kind: 'yt' }];
  assert.deepEqual(changedPaneKinds(map, same), []);
  const next = [
    XY('C2', 'C1'),                              // axes swapped
    { kind: 'xyz', x: 't', y: 'C1', z: 'C2', range: 'all' },
    { kind: 'xy', x: 'C3', y: 'C4' },             // no longer dots
    { kind: 'xyz', x: 't', y: 'C1', z: null },    // a time pane made 3D, Z left empty
    { kind: 'yt' },                               // pane 4 was a time pane already
  ];
  assert.deepEqual(changedPaneKinds(map, next), [[0, XY('C2', 'C1')], [2, { kind: 'xy', x: 'C3', y: 'C4' }],
    [3, { kind: 'xyz', x: 't', y: 'C1', z: null }]]);
  assert.deepEqual(changedPaneKinds(map, [{ kind: 'yt' }]), [[0, { kind: 'yt' }]], 'XY back to time');
  assert.deepEqual(changedPaneKinds(map, [XY('C1', '')]), [[0, XY('C1', '')]], 'an axis emptied');
  assert.deepEqual(changedPaneKinds({}, [XY(null, null)]), [[0, XY(null, null)]], 'XY without axes yet');
  assert.deepEqual(changedPaneKinds(null, [{ kind: 'yt' }, undefined, null]), [], 'missing cells: nothing');
  // Applied one by one, they give the map the cells show.
  let out = map;
  for (const [p, entry] of changedPaneKinds(map, next)) out = setPaneKind(out, p, entry);
  assert.deepEqual(out, {
    0: XY('C2', 'C1'), 1: map[1], 2: { kind: 'xy', x: 'C3', y: 'C4' }, 3: { kind: 'xyz', x: 't', y: 'C1', z: null },
  });
  assert.deepEqual(changedPaneKinds(out, next), [], 'applied: nothing left to change');
});

test('panes: axis slots sit inside the pane (X bottom centre, Y left middle) and are hit-tested', () => {
  const r = { x: 10, y: 20, w: 600, h: 400 };
  const s = xySlots(r);
  for (const b of [s.x, s.y]) {
    assert.ok(b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h, JSON.stringify(b));
  }
  assert.ok(Math.abs(s.x.x + s.x.w / 2 - (r.x + r.w / 2)) < 1e-9, 'X centred');
  assert.ok(Math.abs(s.y.y + s.y.h / 2 - (r.y + r.h / 2)) < 1e-9, 'Y centred');
  assert.equal(slotAt(r, s.x.x + 1, s.x.y + 1), 'x');
  assert.equal(slotAt(r, s.y.x + s.y.w - 1, s.y.y + s.y.h - 1), 'y');
  assert.equal(slotAt(r, r.x + r.w / 2, r.y + r.h / 2), null);
  const tiny = xySlots({ x: 0, y: 0, w: 60, h: 40 });
  assert.ok(tiny.x.x + tiny.x.w <= 60 && tiny.y.y + tiny.y.h <= 40);
});

test('panes: an XY pane\'s axis slots move clear of its legend (drawn over the plot), inside the pane', () => {
  const r = { x: 10, y: 20, w: 683, h: 281 };
  const s0 = xySlots(r);
  const inside = (b) => b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h;
  const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  // A legend that covers neither slot: they stay where they are.
  assert.deepEqual(xySlots(r, { x: r.x + 400, y: r.y + 4, w: 279, h: 22 }), s0);
  assert.deepEqual(xySlots(r, null), s0);
  // A one-line legend in the bottom right corner over the X slot: X just above it, still centred; Y stays.
  const br = { x: r.x + 260, y: r.y + r.h - 26, w: 419, h: 22 };
  const s = xySlots(r, br);
  assert.ok(apart(s.x, br) && inside(s.x), JSON.stringify(s.x));
  assert.ok(Math.abs(s.x.y + s.x.h - br.y) <= 6 && s.x.y < s0.x.y, 'just above the legend');
  assert.equal(s.x.x, s0.x.x);
  assert.deepEqual(s.y, s0.y);
  assert.equal(slotAt(r, s.x.x + 1, s.x.y + 1, 'xy', br), 'x', 'hit-tested where it is drawn');
  assert.equal(slotAt(r, s0.x.x + 1, s0.x.y + s0.x.h - 1, 'xy', br), null, 'not under the legend');
  // A legend at the top over the Y slot of a low pane: Y moves down, clear of the legend and of X.
  const low = { x: 0, y: 0, w: 300, h: 140 };
  const tl = { x: 4, y: 4, w: 200, h: 62 };
  const t = xySlots(low, tl);
  assert.ok(apart(t.y, tl) && apart(t.y, t.x), JSON.stringify(t));
  assert.ok(t.y.y >= tl.y + tl.h && t.y.y + t.y.h <= t.x.y, 'between the legend and X');
  assert.deepEqual(t.x, xySlots(low).x, 'X: not under the legend, stays');
  // A small pane with a bottom legend: X goes up over Y's place, so Y goes up clear of it.
  const small = { x: 0, y: 0, w: 340, h: 120 };
  const bl = { x: 4, y: 94, w: 330, h: 22 };
  const u = xySlots(small, bl);
  assert.ok(apart(u.x, bl) && apart(u.y, bl) && apart(u.x, u.y), JSON.stringify(u));
  for (const b of [u.x, u.y]) assert.ok(b.y >= 0 && b.y + b.h <= small.h, JSON.stringify(b));
  // A legend over the whole pane: no place clear of it, the slots stay.
  assert.deepEqual(xySlots(r, { ...r }), s0);
});

test('panes: in a low XY pane with no free height, a slot goes beside the legend, narrower if it must', () => {
  const inside = (r, b) => b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h;
  const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  // Panes of 4 × 4 at 1280 × 800 and 1366 × 768, 8 × 1 at 1280 × 800 and 1366 × 768, with the
  // two-line legend of a long X name in each corner (as measured in the app, relative to the pane).
  const cases = [
    [297.5, 112.25, 222, 54], [319, 104.25, 222, 54], [1214, 52.125, 346, 38], [1300, 48.125, 132, 38],
  ];
  for (const [w, h, lw, lh] of cases) {
    const r = { x: 8, y: 8, w, h };
    const s0 = xySlots(r);
    for (const corner of ['tl', 'tr', 'bl', 'br']) {
      const L = { x: r.x + (corner[1] === 'l' ? 4 : w - 4 - lw), y: r.y + (corner[0] === 't' ? 4 : h - 4 - lh), w: lw, h: lh };
      const s = xySlots(r, L);
      const what = `${w}×${h} ${corner} ${JSON.stringify(s)}`;
      for (const b of [s.x, s.y]) {
        assert.ok(inside(r, b) && apart(b, L), what);
        assert.ok(b.w >= 48 && b.h === s0.x.h, what);
        assert.equal(slotAt(r, b.x + b.w / 2, b.y + b.h / 2, 'xy', L), b === s.x ? 'x' : 'y', `hit-tested where drawn: ${what}`);
      }
      assert.ok(apart(s.x, s.y), what);
    }
  }
  // 8 × 1, legend top left: no height clear of it, so Y sits right of it, one inset (h / 16) away,
  // as wide as before, at its height; X stays.
  const low = { x: 8, y: 8, w: 1214, h: 52.125 };
  const tl = { x: 12, y: 12, w: 346, h: 38 };
  const a = xySlots(low, tl), a0 = xySlots(low);
  assert.deepEqual(a.x, a0.x);
  assert.deepEqual([a.y.y, a.y.w], [a0.y.y, a0.y.w]);
  assert.ok(Math.abs(a.y.x - (tl.x + tl.w + low.h / 16)) < 1e-9, JSON.stringify(a.y));
  // 4 × 4, legend top right: Y keeps its height and its left edge, narrowed to the room left of it.
  const small = { x: 8, y: 8, w: 297.5, h: 112.25 };
  const tr = { x: small.x + 297.5 - 4 - 222, y: 12, w: 222, h: 54 };
  const b = xySlots(small, tr), b0 = xySlots(small);
  assert.deepEqual([b.y.x, b.y.y], [b0.y.x, b0.y.y]);
  assert.ok(Math.abs(b.y.x + b.y.w - (tr.x - 6)) < 1e-9 && b.y.w < b0.y.w, JSON.stringify(b.y));
  // No room as wide as SLOT.min anywhere: the slot stays (over the legend) rather than vanish.
  const narrow = { x: 0, y: 0, w: 120, h: 60 };
  const wide = { x: 30, y: 2, w: 88, h: 56 };
  assert.deepEqual(xySlots(narrow, wide).y, xySlots(narrow).y);
});

test('panes: the plot area of a 3D pane leaves out the bands of what is drawn over it', () => {
  const r = { x: 8.5, y: 20.25, w: 600, h: 300 };
  assert.deepEqual(plotArea(r, []), r, 'nothing over it: the pane');
  assert.deepEqual(plotArea(r, [null, { x: 0, y: 0, w: 0, h: 0 }]), r, 'no box, an empty box');
  // A legend at the top right: the plot starts PLOT_GAP px under it, across the whole width.
  const legend = { x: 400, y: 24, w: 204, h: 38 };
  const top = plotArea(r, [legend]);
  assert.deepEqual(top, { x: r.x, y: 24 + 38 + PLOT_GAP, w: r.w, h: r.y + r.h - (24 + 38 + PLOT_GAP) });
  // With a toolbar beside it, the lower of the two ends the band.
  assert.equal(plotArea(r, [legend, { x: 12, y: 24, w: 300, h: 50 }]).y, 24 + 50 + PLOT_GAP);
  // A legend at the bottom: the plot ends PLOT_GAP px above it; a toolbar at the top still counts.
  const low = { x: 400, y: 278, w: 204, h: 38 };
  assert.deepEqual(plotArea(r, [low]), { x: r.x, y: r.y, w: r.w, h: 278 - PLOT_GAP - r.y });
  const both = plotArea(r, [low, { x: 12, y: 24, w: 80, h: 18 }]);
  assert.deepEqual([both.y, both.y + both.h], [24 + 18 + PLOT_GAP, 278 - PLOT_GAP]);
  // Nothing covers the plot: no box overlaps it.
  const apart = (a, b) => b.y + b.h <= a.y || b.y >= a.y + a.h || b.x + b.w <= a.x || b.x >= a.x + a.w;
  for (const b of [legend, low]) {
    const a = plotArea(r, [b]);
    assert.ok(apart(a, b), JSON.stringify([a, b]));
  }
  // Never less than 1 px high, inside the pane.
  const full = plotArea({ x: 0, y: 0, w: 100, h: 40 }, [{ x: 0, y: 0, w: 100, h: 30 }, { x: 0, y: 25, w: 100, h: 15 }]);
  assert.ok(full.h >= 1 && full.w >= 1 && full.y >= 0 && full.y + full.h <= 40, JSON.stringify(full));
});

test('panes: in a wide, low pane the legend and the toolbar take columns at its sides instead', () => {
  // 8 x 1: a band under a 3-line legend would leave the plot 3 px high; a column keeps it 65 px.
  const r = { x: 0, y: 0, w: 1374, h: 65 };
  const legend = { x: 1102, y: 4, w: 268, h: 54 };
  const a = plotArea(r, [legend]);
  assert.deepEqual(a, { x: 0, y: 0, w: 1102 - PLOT_GAP, h: 65 });
  // A 3D pane (its box follows the height, or the width / 1.5): the toolbar on the left in a column too.
  const bar = { x: 4, y: 4, w: 290, h: 20 };
  const side = (q) => Math.min(q.w / 1.5, q.h);
  const b = plotArea(r, [legend, bar], { measure: side });
  assert.deepEqual(b, { x: 4 + 290 + PLOT_GAP, y: 0, w: 1102 - PLOT_GAP - (4 + 290 + PLOT_GAP), h: 65 });
  for (const box of [legend, bar]) assert.ok(box.x + box.w <= b.x || box.x >= b.x + b.w, JSON.stringify([b, box]));
  // 4 x 2 (683 x 137): between the toolbar's row and the legend the plot would be 141 px wide:
  // bands across.
  const mid = plotArea({ x: 0, y: 0, w: 683, h: 137 }, [{ x: 439, y: 4, w: 240, h: 38 }, { x: 4, y: 4, w: 286, h: 18 }], { measure: side });
  assert.deepEqual(mid, { x: 0, y: 4 + 38 + PLOT_GAP, w: 683, h: 137 - (4 + 38 + PLOT_GAP) });
  // A pane as the owner's (2 x 1, 870 x 340): bands across, unless a column were SIDE_GAIN times better.
  const owner = { x: 0, y: 0, w: 870, h: 340 };
  const across = plotArea(owner, [{ x: 516, y: 4, w: 350, h: 38 }, { x: 4, y: 4, w: 300, h: 20 }], { measure: side });
  assert.deepEqual([across.x, across.w], [0, 870]);
  // A column wins only by SIDE_GAIN: a square pane keeps its bands.
  const square = plotArea({ x: 0, y: 0, w: 300, h: 300 }, [{ x: 150, y: 4, w: 146, h: 38 }]);
  assert.equal(square.w, 300);
  assert.ok(SIDE_GAIN > 1);
  // A box at the left: a column at the left side.
  const left = plotArea(r, [{ x: 4, y: 4, w: 268, h: 54 }]);
  assert.deepEqual(left, { x: 4 + 268 + PLOT_GAP, y: 0, w: 1374 - (4 + 268 + PLOT_GAP), h: 65 });
});

test('panes: a 3D legend may take the whole pane, leaving the menu room at the top', () => {
  const r = { x: 10, y: 20, w: 600, h: 300 };
  assert.deepEqual(legendRoom(r, 'tr'), r, 'all its lines: the plot area leaves the legend out');
  assert.deepEqual(legendRoom(r, 'bl'), r);
  // At the top, `reserve` px on the other side stay free (a 3D pane's view menu).
  assert.deepEqual(legendRoom(r, 'tr', { reserve: 80 }), { x: 90, y: 20, w: 520, h: 300 });
  assert.deepEqual(legendRoom(r, 'tl', { reserve: 80 }), { x: 10, y: 20, w: 520, h: 300 });
  // At the bottom the menu is not beside it: the whole width.
  assert.deepEqual(legendRoom(r, 'br', { reserve: 80 }), r);
  // At the bottom of a short pane but reaching up to the menu's row (high): as at the top, the menu
  // on the other side (top right for a legend on the left).
  assert.deepEqual(legendRoom(r, 'bl', { reserve: 80, high: true }), { x: 10, y: 20, w: 520, h: 300 });
  assert.deepEqual(legendRoom(r, 'br', { reserve: 80, high: true }), { x: 90, y: 20, w: 520, h: 300 });
  // A reserve wider than the pane leaves 1 px.
  assert.equal(legendRoom({ x: 0, y: 0, w: 50, h: 40 }, 'tr', { reserve: 80 }).w, 1);
});

test('panes: XY points map to the pane as drawXY draws them; the nearest one is found', () => {
  const r = { x: 0, y: 0, w: 1000, h: 800 };
  const fx = { center: 1, perDiv: 0.5 };   // X: 1 ± 2.5 across 10 divisions
  const fy = { center: 0, perDiv: 2 };     // Y: ±8 across 8 divisions
  assert.deepEqual(xyToPane(r, fx, fy, 1, 0), { px: 500, py: 400 });
  assert.deepEqual(xyToPane(r, fx, fy, 3.5, 8), { px: 1000, py: 0 });
  const pair = { xs: [1, 2, 3.5, -1], ys: [0, 2, 8, -8] };
  assert.equal(nearestPoint(pair, r, fx, fy, 502, 398), 0);
  assert.equal(nearestPoint(pair, r, fx, fy, 995, 5), 2);
  assert.equal(nearestPoint(pair, r, fx, fy, 300, 300), -1, 'nothing within 12 px');
  assert.equal(nearestPoint(pair, r, fx, fy, 650, 330, 1000), 1);
  assert.equal(nearestPoint(pair, r, { center: 0, perDiv: 0 }, fy, 0, 0), -1);
  assert.equal(nearestPoint({ xs: [], ys: [] }, r, fx, fy, 0, 0), -1);
});

test('panes: read-out values with SI prefixes and a narrow gap before the unit', () => {
  assert.equal(formatValue(0.0012346, 'V'), '1.235 mV');
  assert.equal(formatValue(-2.5e-4, 's'), '-250 µs');
  assert.equal(formatValue(1500, 'A'), '1.5 kA');
  assert.equal(formatValue(0, 'V'), '0 V');
  assert.equal(formatValue(0, ''), '0');
  assert.equal(formatValue(3.25, ''), '3.25');
  assert.equal(formatValue(2e-3, 'S'), '2 ms');
  assert.equal(formatValue(NaN, 'V'), '—');
  assert.equal(formatValue(1, 'V', ' '), '1 V');
});

test('panes: the horizontal axis of XY read-outs and 3D Time axes is named by its unit', () => {
  const t = (k) => ({ 'xyz.time': 'Time', 'xyz.frequency': 'Frequency', 'xyz.horizontal': 'Horizontal' })[k];
  assert.deepEqual([undefined, 'S', 's', 'Hz', ' hz ', 'V'].map((u) => horizontalAxisName(t, u)),
    ['Time', 'Time', 'Time', 'Frequency', 'Frequency', 'Horizontal']);
  assert.deepEqual([undefined, 'S', 'Hz', 'V'].map((u) => horizontalAxisName(t, u, { symbol: true })),
    ['t', 't', 'f', 'Horizontal']);
  for (const lang of ['en', 'ko']) {
    for (const k of ['xyz.time', 'xyz.frequency', 'xyz.horizontal']) assert.ok(XYZ_I18N[lang][k], `${lang} ${k}`);
  }
});

test('panes: XY strings exist in English and Korean with the same placeholders', () => {
  const keys = Object.keys(XY_I18N.en);
  assert.deepEqual(Object.keys(XY_I18N.ko).sort(), [...keys].sort());
  for (const k of ['pane.type', 'pane.kind.yt', 'pane.kind.xy', 'pane.kind.xyz', 'pane.button', 'xy.slot', 'xy.slotEmpty', 'xy.readout',
    'xy.unassigned', 'xy.points', 'xy.decimated', 'xy.loadFailed', 'pane.types', 'pane.typesHelp', 'pane.typesTitle']) {
    assert.ok(XY_I18N.en[k] && XY_I18N.ko[k], k);
    const ph = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    assert.equal(ph(XY_I18N.ko[k]), ph(XY_I18N.en[k]), k);
  }
});

// ---- sessions ----------------------------------------------------------------------------------

function state() {
  return {
    grid: { rows: 2, cols: 2 },
    paneOf: { C1: 0, C2: 1, C3: 2 },
    visible: { C1: true, C2: true, C3: true },
    color: { C1: '#00DBDB', C2: '#CCCC00', C3: '#FF0000' },
    frame: {},
    view: { tStart: 0, tEnd: 1 },
    paneKind: { 3: XY('C1', 'C2') },
  };
}

test('panes: an LNB session keeps the pane kinds and restores them', () => {
  const s = sessionFromState(state());
  assert.deepEqual(s.panes, { 3: XY('C1', 'C2') });
  const v = validateSession(roundTrip(s));
  assert.ok(v.ok);
  assert.deepEqual(v.warnings, []);
  assert.deepEqual(v.value.panes, { 3: XY('C1', 'C2') });
  const patch = applySession(v.value, { ...state(), paneKind: {} });
  assert.deepEqual(patch.paneKind, { 3: XY('C1', 'C2') });
  // A session without panes (saved before XY panes) keeps the current kinds.
  const old = validateSession({ ...roundTrip(s), panes: undefined }).value;
  assert.equal(old.panes, null);
  assert.ok(!Object.hasOwn(applySession(old, state()), 'paneKind'));
  // A state without paneKind writes no panes.
  const { paneKind: _drop, ...bare } = state();
  assert.equal(sessionFromState(bare).panes, null);
});

test('panes: session panes: unknown kinds dropped with a warning, panes moved into the grid, unknown traces cleared', () => {
  const v = validateSession({
    schema: 'oahu.session/1',
    grid: { rows: 2, cols: 1 },
    panes: { 0: { kind: 'spectrogram' }, 3: XY('C2', 'C9'), 1: { kind: 'xy', x: 5, y: 'C1' } },
  });
  assert.ok(v.ok);
  assert.deepEqual(v.warnings.map((w) => w.path).sort(), ['panes.0.kind', 'panes.1.x']);
  assert.deepEqual(v.value.panes, { 1: XY(null, 'C1'), 3: XY('C2', 'C9') });
  const patch = applySession(v.value, state());
  // Grid 2 x 1: pane 3 is gone (its kind is dropped); C9 is not in the file.
  assert.deepEqual(patch.paneKind, { 1: XY(null, 'C1') });
  // A kind of a pane beyond the grid never lands on the last pane, which takes the traces of the
  // panes beyond the grid (paneOf) and must show them.
  const moved = applySession({ ...v.value, panes: { 3: XY('C2', 'C9') } }, state());
  assert.deepEqual(moved.paneKind, {});
  // A zoom trace of the session may be an axis.
  const z = validateSession({
    schema: 'oahu.session/1',
    zooms: [{ name: 'Zc1', source: 'C1', window: { tStart: 0, tEnd: 0.5 } }],
    panes: { 0: XY('Zc1', 'C2') },
  }).value;
  assert.deepEqual(applySession(z, state()).paneKind, { 0: XY('Zc1', 'C2') });
});
