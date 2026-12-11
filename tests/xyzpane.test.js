import { test, assert } from './harness.js';
import {
  TIME_AXIS, paneKindsOf, keepPaneTraces, setPaneKind, assignAxis, defaultXYZAxes, xyzPlan, xyzSlots, slotAt, camerasOf,
} from '../js/panes.js';
import { xyzData, XYZ_MAX_POINTS, I18N, wheelInit, pressInit, toolbarPlace } from '../js/xyzpane.js';
import { I18N as PLOT3D_I18N } from '../js/plot3d.js';
import { sessionFromState, validateSession, applySession } from '../js/preset.js';

const XYZ = (x, y, z) => ({ kind: 'xyz', x, y, z });
const roundTrip = (v) => JSON.parse(JSON.stringify(v));

/** Synthetic TraceData (as align.test.js): raw code of index i is code(i), all resident. */
function trace({ count, dt, t0, gain = 1, offset = 0, code = (i) => i, vUnit = 'V', resident = true }) {
  return {
    count, dt, t0, gain, offset, vUnit, pyramid: null,
    rawRange(start, end) {
      if (!resident) return null;
      const out = new Int16Array(end - start);
      for (let k = 0; k < out.length; k++) out[k] = code(start + k);
      return out;
    },
  };
}

test('xyz: time is an axis value of 3D panes only; sessions and trace checks keep it', () => {
  const warnings = [];
  const out = paneKindsOf({ 0: XYZ('t', 'C1', 'C2'), 1: { kind: 'xy', x: 't', y: 'C1' } }, {
    warn: (path) => warnings.push(path), isName: (n) => /^C\d$/.test(n),
  });
  assert.deepEqual(out, { 0: XYZ(TIME_AXIS, 'C1', 'C2'), 1: { kind: 'xy', x: null, y: 'C1' } });
  assert.deepEqual(warnings, ['panes.1.x']);
  const map = { 0: XYZ('t', 'C1', 'C9') };
  assert.deepEqual(keepPaneTraces(map, (n) => n !== 'C9'), { 0: XYZ('t', 'C1', null) });
  assert.deepEqual(setPaneKind({}, 2, { kind: 'xyz', x: 'C1', y: 't', z: '' }), { 2: XYZ('C1', 't', null) });
  assert.deepEqual(assignAxis(map, 0, 'z', 'C3')[0], XYZ('t', 'C1', 'C3'));
});

test('xyz: default axes: three traces, else time on X and two traces', () => {
  const A = (x, y, z) => ({ x, y, z });
  assert.deepEqual(defaultXYZAxes(['C2', 'C2', 'C1', 'C3', 'C4']), A('C2', 'C1', 'C3'));
  assert.deepEqual(defaultXYZAxes(['C1', 'C2']), A('t', 'C1', 'C2'));
  assert.deepEqual(defaultXYZAxes(['t', 'C1']), A('t', 'C1', null));
  assert.deepEqual(defaultXYZAxes([]), A('t', null, null));
});

test('xyz: plan: master is the first axis with a trace, colour from Z (else Y), reasons', () => {
  const known = (n) => ['C1', 'C2', 'C3'].includes(n);
  const a = xyzPlan(XYZ('C1', 'C2', 'C3'), known);
  assert.deepEqual(a, { axes: { x: 'C1', y: 'C2', z: 'C3' }, traces: ['C1', 'C2', 'C3'], master: 'C1', colorOf: 'C3', reason: null });
  const b = xyzPlan(XYZ('t', 'C2', 'C2'), known);
  assert.deepEqual([b.traces, b.master, b.colorOf, b.reason], [['C2'], 'C2', 'C2', null]);
  const c = xyzPlan(XYZ('C3', 'C1', 't'), known);
  assert.deepEqual([c.master, c.colorOf], ['C3', 'C1']);
  assert.equal(xyzPlan(XYZ('C1', 'C9', 'C2'), known).reason, 'unassigned', 'unknown trace');
  assert.equal(xyzPlan(XYZ('C1', null, 'C2'), known).reason, 'unassigned');
  assert.equal(xyzPlan(XYZ('t', 't', 'C2'), known).reason, 'timeTwice');
  assert.equal(xyzPlan({ kind: 'yt' }, known).reason, 'unassigned');
});

test('xyz: slots X, Y, Z side by side at the bottom, inside the pane, hit-tested', () => {
  const r = { x: 10, y: 20, w: 600, h: 400 };
  const s = xyzSlots(r);
  for (const b of [s.x, s.y, s.z]) {
    assert.ok(b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h, JSON.stringify(b));
  }
  assert.ok(s.x.x + s.x.w < s.y.x && s.y.x + s.y.w < s.z.x, 'in order, not overlapping');
  assert.ok(Math.abs(s.y.x + s.y.w / 2 - (r.x + r.w / 2)) < 1e-9, 'Y centred');
  assert.equal(slotAt(r, s.z.x + 1, s.z.y + 1, 'xyz'), 'z');
  assert.equal(slotAt(r, s.x.x + 1, s.x.y + 1, 'xyz'), 'x');
  assert.equal(slotAt(r, r.x + r.w / 2, r.y + r.h / 2, 'xyz'), null);
  const tiny = xyzSlots({ x: 0, y: 0, w: 90, h: 40 });
  assert.ok(tiny.z.x + tiny.z.w <= 90 && tiny.x.x >= 0, JSON.stringify(tiny));
});

test('xyz: the toolbar goes at the top, beside the legend when its row fits there, else the view menu', () => {
  const r = { x: 10, y: 20, w: 870, h: 340 };
  const sizes = { bar: { w: 300, h: 18 }, more: { w: 50, h: 18 } };
  // Legend at the top right, 350 px wide: the row fits on its left.
  const tr = { x: 10 + 870 - 4 - 350, y: 24, w: 350, h: 38 };
  assert.deepEqual(toolbarPlace(r, tr, sizes, 'tl'), { compact: false, x: 14, y: 24, w: 300, h: 18 });
  // A wider legend: the view menu instead (the legend left room for it).
  const wide = { x: 10 + 870 - 4 - 600, y: 24, w: 600, h: 38 };
  assert.deepEqual(toolbarPlace(r, wide, sizes, 'tl'), { compact: true, x: 14, y: 24, w: 50, h: 18 });
  // Legend at the top left: the toolbar at the top right.
  const tl = { x: 14, y: 24, w: 350, h: 38 };
  assert.deepEqual(toolbarPlace(r, tl, sizes, 'tr'), { compact: false, x: 10 + 870 - 4 - 300, y: 24, w: 300, h: 18 });
  // Never over the legend.
  for (const [box, side] of [[tr, 'tl'], [wide, 'tl'], [tl, 'tr']]) {
    const at = toolbarPlace(r, box, sizes, side);
    assert.ok(at.x + at.w <= box.x || at.x >= box.x + box.w, JSON.stringify([at, box]));
  }
  // Legend at the bottom (or none): the row across the top when the pane is wide enough.
  const bottom = { x: 500, y: 300, w: 350, h: 38 };
  assert.equal(toolbarPlace(r, bottom, sizes, 'tl').compact, false);
  assert.equal(toolbarPlace(r, null, sizes, 'tl').compact, false);
  assert.equal(toolbarPlace({ ...r, w: 250 }, null, sizes, 'tl').compact, true, 'a narrow pane');
  // A short pane (8 x 1, 974 x 48) with its legend at the bottom left, reaching up to the
  // toolbar's row: the toolbar goes to the top right (xyzpane.js barCorner; scope.js leaves the
  // view menu its room there, legendRoom high), where the whole row fits beside the legend.
  const low = { x: 25, y: 122, w: 974, h: 48 };
  const bl = { x: 25 + 4, y: 128, w: 240, h: 38 };
  const at = toolbarPlace(low, bl, sizes, 'tr');
  assert.deepEqual(at, { compact: false, x: 25 + 974 - 4 - 300, y: 126, w: 300, h: 18 });
  assert.ok(at.x >= bl.x + bl.w, JSON.stringify([at, bl]));
  // At the top left it would have had the view menu's room only (the menu, as before).
  const left = toolbarPlace(low, { ...bl, x: 25 + 4 + 50 + 12 + 4 }, sizes, 'tl');
  assert.equal(left.compact, true);
  // Lower in a taller pane it is not in the way: the whole row.
  assert.equal(toolbarPlace(r, { x: 14, y: 300, w: 600, h: 38 }, sizes, 'tl').compact, false);
});

test('xyz: data: a helix from sine, cosine and a ramp; other time bases are interpolated', () => {
  const N = 1001, dt = 1e-3, t0 = -0.5;
  const sin = trace({ count: N, dt, t0, gain: 0.001, code: (i) => Math.round(1000 * Math.sin(2 * Math.PI * (t0 + i * dt))) });
  const cos = trace({ count: N, dt, t0, gain: 0.001, code: (i) => Math.round(1000 * Math.cos(2 * Math.PI * (t0 + i * dt))) });
  // A ramp in amperes with its own time base: 0.25 ms from -0.25 s, value = t (A).
  const ramp = trace({ count: 2001, dt: 2.5e-4, t0: -0.25, gain: 2.5e-4, offset: 0.25, code: (i) => i, vUnit: 'A' });
  const traces = { C1: sin, C2: cos, C3: ramp };
  const plan = xyzPlan(XYZ('C1', 'C2', 'C3'), (n) => n in traces);
  const r = xyzData(plan, (n) => traces[n], { tStart: -1, tEnd: 1 }, { labelOf: (n) => `L${n}`, color: '#1D966B' });
  // The common range is the ramp's [-0.25, 0.25]: 501 samples of the master (C1).
  assert.equal(r.count, 501);
  assert.equal(r.approximate, false);
  const d = r.data;
  assert.ok(d.t instanceof Float64Array && d.x.values instanceof Float32Array && d.z.values.length === 501);
  assert.equal(d.t[0], -0.25);
  assert.deepEqual([d.x.kind, d.x.label, d.x.unit, d.z.unit, d.color], ['series', 'LC1', 'V', 'A', '#1D966B']);
  for (const i of [0, 137, 250, 500]) {
    const time = d.t[i];
    assert.ok(Math.abs(d.x.values[i] - Math.sin(2 * Math.PI * time)) < 2e-3, `x ${i}`);
    assert.ok(Math.abs(d.y.values[i] - Math.cos(2 * Math.PI * time)) < 2e-3, `y ${i}`);
    assert.ok(Math.abs(d.z.values[i] - time) < 1e-6, `z ${i}`);
  }
  // Time on Z: the master's instants; a window outside every trace gives no data.
  const tz = xyzData(xyzPlan(XYZ('C1', 'C2', 't'), () => true), (n) => traces[n], { tStart: 0, tEnd: 0.1 }, { color: 'red' });
  assert.deepEqual([tz.data.z.kind, tz.data.z.label, tz.data.z.unit, tz.data.color, tz.count], ['time', 't', 's', '#212121', 101]);
  // Its master an FFT: the axis is its frequency (xyview.js horizontalAxisName gives the title).
  const fz = xyzData(xyzPlan(XYZ('C1', 'C2', 't'), () => true), (n) => traces[n], { tStart: 0, tEnd: 0.1 },
    { timeUnit: 'Hz', timeLabel: 'f' });
  assert.deepEqual([fz.data.z.label, fz.data.z.unit], ['f', 'Hz']);
  assert.equal(xyzData(plan, (n) => traces[n], { tStart: 2, tEnd: 3 }).data, null);
  assert.equal(xyzData(plan, (n) => traces[n], { tStart: 2, tEnd: 3 }).count, 0);
  // Not ready: no window, a trace not loaded, an incomplete plan.
  assert.equal(xyzData(plan, (n) => traces[n], null), null);
  assert.equal(xyzData(plan, (n) => (n === 'C2' ? undefined : traces[n]), { tStart: -1, tEnd: 1 }), null);
  assert.equal(xyzData(xyzPlan(XYZ('t', 't', 'C1'), () => true), (n) => traces[n], { tStart: -1, tEnd: 1 }), null);
  // Unreadable values (no raw samples, no pyramid): no data yet, approximate.
  const off = { ...traces, C2: trace({ count: N, dt, t0, resident: false }) };
  const u = xyzData(plan, (n) => off[n], { tStart: -1, tEnd: 1 });
  assert.deepEqual([u.data, u.approximate], [null, true]);
  // At most maxPoints (the master is strided).
  assert.ok(xyzData(plan, (n) => traces[n], { tStart: -1, tEnd: 1 }, { maxPoints: 100 }).count <= 100);
  assert.equal(XYZ_MAX_POINTS, 1000000);
});

test('xyz: session cameras (plot3d) and 3D panes with time survive a round trip', () => {
  const camera = { v: 1, projection: 'perspective', target: [0.1, 0, 0], azimuth: 0.5, polar: 1, viewHeight: 3, equalAspect: false, drawMode: 'line' };
  const state = {
    grid: { rows: 2, cols: 2 },
    paneOf: { C1: 0, C2: 1, C3: 2 },
    visible: { C1: true, C2: true, C3: true },
    color: { C1: '#00DBDB', C2: '#CCCC00', C3: '#FF0000' }, frame: {}, view: { tStart: 0, tEnd: 1 },
    paneKind: { 3: XYZ('t', 'C1', 'C2') },
  };
  const s = sessionFromState(state, { plot3d: { 3: camera } });
  const v = validateSession(roundTrip(s));
  assert.ok(v.ok);
  assert.deepEqual(v.warnings, []);
  assert.deepEqual(v.value.panes, { 3: XYZ('t', 'C1', 'C2') });
  assert.deepEqual(camerasOf(v.value.plot3d), { 3: camera });
  assert.deepEqual(applySession(v.value, { ...state, paneKind: {} }).paneKind, { 3: XYZ('t', 'C1', 'C2') });
  assert.deepEqual(camerasOf({ 2: camera, x: camera, 999: camera, 1: 'iso', 4: [1] }), { 2: camera });
  assert.equal(camerasOf(null), null);
  assert.equal(camerasOf([camera]), null);
});

test('xyz: strings exist in English and Korean with the same placeholders', () => {
  for (const table of [I18N, PLOT3D_I18N]) {
    const keys = Object.keys(table.en).sort();
    assert.deepEqual(Object.keys(table.ko).sort(), keys);
    const ph = (str) => (str.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of keys) assert.equal(ph(table.ko[k]), ph(table.en[k]), k);
  }
});

test('xyz: a wheel turn forwarded to the 3D canvas keeps its amounts and keys and does not bubble', () => {
  const e = {
    bubbles: true, cancelable: true, composed: true, deltaX: 0, deltaY: -50, deltaZ: 0, deltaMode: 0,
    clientX: 120, clientY: 80, screenX: 200, screenY: 300, button: 0, buttons: 0,
    ctrlKey: false, shiftKey: true, altKey: false, metaKey: false, target: {},
  };
  const init = wheelInit(e);
  assert.equal(init.bubbles, false, 'back on the stage it would be forwarded again, without end');
  assert.equal(init.cancelable, true);
  assert.equal(init.deltaY, -50);
  assert.equal(init.clientX, 120);
  assert.equal(init.shiftKey, true);
  assert.ok(!Object.hasOwn(init, 'target'));
});

test('xyz: a press around the plot is copied for its canvas: the same pointer, buttons, place and keys', () => {
  const e = {
    pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 2, buttons: 2, clientX: 40, clientY: 12,
    screenX: 140, screenY: 112, shiftKey: true, ctrlKey: false, width: 1, height: 1, pressure: 0.5, target: {}, deltaY: 3,
  };
  const init = pressInit(e);
  assert.equal(init.bubbles, false, 'the press itself goes on up');
  assert.equal(init.cancelable, true);
  // OrbitControls captures this pointer (pointerId) and starts from this place.
  for (const k of ['pointerId', 'pointerType', 'isPrimary', 'button', 'buttons', 'clientX', 'clientY', 'shiftKey', 'ctrlKey']) {
    assert.equal(init[k], e[k], k);
  }
  assert.ok(!Object.hasOwn(init, 'target') && !Object.hasOwn(init, 'deltaY'));
  assert.ok(!Object.hasOwn(pressInit({ pointerId: 1 }), 'altKey'), 'only the fields the event has');
});
