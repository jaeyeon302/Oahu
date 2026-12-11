import {
  anchorToPoint, angledAnchor, annotationTraces, ARROW_HEADS, createAnnotations, detachTraceEdits, divLabelText, findScopeLabel, importScopeLabels,
  limitToRect, MIN_SPAN, parseLabelsPosition, pointToAnchor, scopeLabelEdit, scopeLabelRecolor, scopeLabelText, shortcutTool,
  isEditableTarget, snapAngle, TOOL_KEYS, leaderLine, stackLabels, tooSmall, becomesTooSmall, traceView,
  followTraces, mergeSessionAnnotations, labelTracesKept, anchorWindow, paneFollows, hasTimeAxis, freeAnchorAt,
  timeAnchorAt, paneAnchorAt, followedWindow, showsWindow, withTraceWindow,
} from '../js/annotate.js';
import {
  I18N, anchored, duplicatePlacement, fontRefit, moveItem, resizedAnchor, squareCorner, visibleBounds,
} from '../js/annotate-layer.js';
import { reassignPanes, timePaneTraces, wantedPanes } from '../js/layout.js';
import { decodeText, parseLss } from '../js/lnb.js';
import { deserialize, makeTextBox, serialize } from '../js/textbox.js';
import { buildLss } from './fixtures.js';
import { test, assert } from './harness.js';

const paneAt = (x, y, pane = 0) => ({ space: 'pane', pane, x, y });
const dataAt = (t, v, trace = 'C1') => ({ space: 'data', pane: 0, trace, t, v });
const timeAt = (t, y, pane = 0, window = null) => ({ space: 'time', pane, window, t, y });
const arrow = () => ({ kind: 'arrow', from: paneAt(0.2, 0.3), to: dataAt(0, 0) });
const rectangle = () => ({
  kind: 'rect', from: paneAt(0.1, 0.15), to: paneAt(0.4, 0.8), fill: '#33669980',
});
const pane = {
  index: 0,
  rect: { x: 10, y: 20, w: 1000, h: 800 },
  view: { tStart: -0.1, tEnd: 0.1 },
  traces: { C1: { center: 0, perDiv: 5, unit: 'A', color: '#00DBDB' } },
};

function assertTypeError(fn) {
  assert.throws(() => {
    try {
      fn();
    } catch (error) {
      assert.ok(error instanceof TypeError);
      throw error;
    }
  }, /^annotate:/);
}

test('annotation property controls have English and Korean labels', () => {
  assert.deepEqual(Object.keys(I18N.en), Object.keys(I18N.ko));
  for (const control of ['properties', 'fontSize', 'fontSmaller', 'fontLarger', 'border',
    'color', 'customColor', 'lineWidth', 'fill', 'headsNone', 'headsOne', 'headsBoth', 'line', 'lineTitle']) {
    assert.ok(I18N.en[`annotate.${control}`]);
    assert.ok(I18N.ko[`annotate.${control}`]);
  }
  // The Line tool and its head choices; the Division label tool is gone.
  assert.equal(I18N.en['annotate.line'], 'Line');
  assert.equal(I18N.ko['annotate.line'], '선');
  assert.equal(I18N.en['annotate.lineTitle'], 'Line (L)');
  assert.equal(I18N.ko['annotate.lineTitle'], '선 (L)');
  assert.deepEqual(['headsNone', 'headsOne', 'headsBoth'].map(key => I18N.en[`annotate.${key}`]),
    ['No arrow heads', 'One-sided arrow', 'Double-sided arrow']);
  assert.deepEqual(['headsNone', 'headsOne', 'headsBoth'].map(key => I18N.ko[`annotate.${key}`]),
    ['화살촉 없음', '한쪽 화살표', '양쪽 화살표']);
  assert.equal(Object.hasOwn(I18N.en, 'annotate.divlabel'), false);
  assert.equal(Object.hasOwn(I18N.ko, 'annotate.divlabel'), false);
});

test('annotations insert, update, remove and clear in insertion order', () => {
  const model = createAnnotations();
  const first = model.add(arrow());
  const second = model.add(rectangle());
  const third = model.add({ ...arrow(), id: 'last' });
  assert.equal(new Set([first, second, third]).size, 3);
  assert.deepEqual(model.list().map(item => item.id), [first, second, 'last']);
  assert.equal(model.get(first).color, '#212121');
  assert.equal(model.get(first).width, 1.5);
  const from = paneAt(0.25, 0.4);
  model.update(first, { from, heads: 'both' });
  assert.deepEqual(model.get(first).from, from);
  assert.equal(model.get(first).heads, 'both');
  assert.deepEqual(model.get(first).to, arrow().to);
  model.remove(second);
  assert.deepEqual(model.list().map(item => item.id), [first, 'last']);
  assert.equal(model.get(second), undefined);
  model.clear();
  assert.deepEqual(model.list(), []);
});

test('annotations reserve explicit IDs before generating IDs for initial items', () => {
  const model = createAnnotations([arrow(), { ...rectangle(), id: 'annotation-1' }]);
  assert.equal(model.list()[1].id, 'annotation-1');
  assert.equal(new Set(model.list().map(item => item.id)).size, 2);
  assertTypeError(() => model.add({ ...arrow(), id: 'annotation-1' }));
  assertTypeError(() => createAnnotations([model.list()[1], model.list()[1]]));
});

test('annotations notify subscribers once per committed mutation, including history and load', () => {
  const model = createAnnotations();
  let count = 0;
  const unsubscribe = model.subscribe(() => count++);
  const id = model.add(arrow());
  model.update(id, { width: 2 });
  model.remove(id);
  model.clear();
  model.undo();
  model.redo();
  model.load({ schema: 'oahu.annotations/1', items: [{ ...arrow(), id }] });
  model.clear();
  assert.equal(count, 7);
  unsubscribe();
  model.add(rectangle());
  assert.equal(count, 7);
});

test('annotations undo and redo five mixed operations to exact JSON snapshots', () => {
  const model = createAnnotations();
  const snapshot = () => JSON.stringify(model.serialize());
  const expected = [snapshot()];
  const save = () => expected.push(snapshot());
  const first = model.add(arrow());
  save();
  const second = model.add(rectangle());
  save();
  model.update(first, { color: '#008080', heads: 'both' });
  save();
  model.remove(second);
  save();
  model.clear();
  save();
  for (let i = 4; i >= 0; i--) {
    assert.equal(model.canUndo(), true);
    assert.equal(model.undo(), true);
    assert.equal(snapshot(), expected[i]);
  }
  assert.equal(model.canUndo(), false);
  assert.equal(model.undo(), false);
  for (let i = 1; i <= 5; i++) {
    assert.equal(model.canRedo(), true);
    assert.equal(model.redo(), true);
    assert.equal(snapshot(), expected[i]);
  }
  assert.equal(model.canRedo(), false);
  assert.equal(model.redo(), false);
});

test('annotations discard redo history only after a new change', () => {
  const model = createAnnotations();
  const id = model.add(arrow());
  model.update(id, { width: 3 });
  model.undo();
  model.update(id, { width: 1.5 });
  assert.equal(model.canRedo(), true);
  model.update(id, { width: 5 });
  assert.equal(model.canRedo(), false);
  assert.equal(model.get(id).width, 5);
});

test('arrowheads toggle in one undo step and round-trip through session JSON', () => {
  const model = createAnnotations([arrow()]);
  const [item] = model.list();
  assert.equal(item.heads, 'end');
  model.update(item.id, { heads: 'both' });
  model.update(item.id, { heads: 'both' });
  const json = JSON.parse(JSON.stringify(model.serialize()));
  assert.equal(json.items[0].heads, 'both');
  assert.equal(model.undo(), true);
  assert.equal(model.get(item.id).heads, 'end');
  assert.equal(model.canUndo(), false);
  assert.equal(model.redo(), true);
  assert.deepEqual(model.serialize(), json);
  const restored = createAnnotations();
  restored.load(json);
  assert.deepEqual(restored.serialize(), json);
});

test('lines are arrows without heads: validate, serialize, and switch heads in one undo step each', () => {
  assert.deepEqual([...ARROW_HEADS], ['none', 'end', 'both']);
  const model = createAnnotations([arrow()]);
  const [old] = model.list();
  assert.equal(old.heads, 'end');                                    // arrows saved before keep theirs
  const id = model.add({ kind: 'arrow', heads: 'none', from: paneAt(0.1, 0.5), to: dataAt(0.02, 3) });
  const line = model.get(id);
  assert.deepEqual(line, {
    id, kind: 'arrow', from: paneAt(0.1, 0.5), to: dataAt(0.02, 3), color: '#212121', width: 1.5, heads: 'none',
  });
  const json = JSON.parse(JSON.stringify(model.serialize()));
  assert.equal(json.items[1].heads, 'none');
  const restored = createAnnotations();
  restored.load(json);
  assert.deepEqual(restored.serialize(), json);
  assert.deepEqual(restored.get(id), line);
  // The properties bar: none -> one-sided -> double-sided -> none, each one undo step.
  for (const heads of ['end', 'both', 'none']) model.update(id, { heads });
  assert.equal(model.get(id).heads, 'none');
  for (const heads of ['both', 'end', 'none']) {
    assert.equal(model.undo(), true);
    assert.equal(model.get(id).heads, heads);
  }
  model.update(id, { heads: 'none' });                               // unchanged: no history entry
  assert.equal(model.canRedo(), true);
  for (const heads of ['', 'start', 'None', null, 0, true]) {
    assertTypeError(() => model.add({ ...arrow(), heads }));
  }
  assert.throws(() => model.update(id, { heads: 'start' }), /invalid arrow heads/);
  assert.deepEqual(model.get(id), line);
});

test('Shift snaps a line end to 45° steps; a cut end keeps the direction inside the pane', () => {
  const start = { x: 100, y: 100 };
  // Horizontal and vertical: the other coordinate is exactly the start's.
  assert.deepEqual(snapAngle(start, { x: 180, y: 112 }), { x: 180, y: 100 });
  assert.deepEqual(snapAngle(start, { x: 20, y: 85 }), { x: 20, y: 100 });
  assert.deepEqual(snapAngle(start, { x: 108, y: 30 }), { x: 100, y: 30 });
  assert.deepEqual(snapAngle(start, { x: 95, y: 160 }), { x: 100, y: 160 });
  // Diagonals: the projection onto the 45° direction (|dx| = |dy|), in all four quadrants.
  assert.deepEqual(snapAngle(start, { x: 150, y: 140 }), { x: 145, y: 145 });
  assert.deepEqual(snapAngle(start, { x: 60, y: 50 }), { x: 55, y: 55 });
  assert.deepEqual(snapAngle(start, { x: 140, y: 50 }), { x: 145, y: 55 });
  assert.deepEqual(snapAngle(start, { x: 50, y: 140 }), { x: 55, y: 145 });
  // Boundaries: below 22.5° stays horizontal, above it goes diagonal; 180° and -180° are the same.
  assert.deepEqual(snapAngle(start, { x: 200, y: 141 }), { x: 200, y: 100 });   // 22.3°
  assert.deepEqual(snapAngle(start, { x: 200, y: 142 }), { x: 171, y: 171 });   // 22.8°
  assert.deepEqual(snapAngle(start, { x: 0, y: 100 }), { x: 0, y: 100 });
  assert.deepEqual(snapAngle(start, { x: 0, y: 99.999 }), { x: 0, y: 100 });
  // No movement: the start itself (a new object).
  const same = snapAngle(start, { x: 100, y: 100 });
  assert.deepEqual(same, start);
  assert.ok(same !== start);
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * 2 * Math.PI;
    const end = snapAngle(start, { x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) });
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    assert.ok(dx === 0 || dy === 0 || Math.abs(Math.abs(dx) - Math.abs(dy)) < 1e-9, `angle ${i}`);
    assert.ok(Math.hypot(dx, dy) > 0 && Math.hypot(dx, dy) <= 50 + 1e-9, `length ${i}`);
  }
  // Cut back to the pane along the same direction.
  const rect = { x: 0, y: 0, w: 200, h: 160 };
  assert.deepEqual(limitToRect(start, { x: 150, y: 150 }, rect), { x: 150, y: 150 });   // inside
  assert.deepEqual(limitToRect(start, { x: 300, y: 100 }, rect), { x: 200, y: 100 });
  assert.deepEqual(limitToRect(start, { x: 100, y: -50 }, rect), { x: 100, y: 0 });
  assert.deepEqual(limitToRect(start, { x: 200, y: 200 }, rect), { x: 160, y: 160 });   // bottom first
  assert.deepEqual(limitToRect(start, { x: -40, y: 240 }, rect), { x: 40, y: 160 });
  assert.deepEqual(limitToRect(start, { x: -100, y: -100 }, rect), { x: 0, y: 0 });
  assert.deepEqual(limitToRect({ x: 200, y: 100 }, { x: 260, y: 100 }, rect), { x: 200, y: 100 }); // on the edge
});

// Four panes in a 2 x 2 grid with 8 px gaps (layer px). Panes 0 and 1 show C1, pane 3 only C2.
function gridPanes() {
  const view = { tStart: -1, tEnd: 1 };
  const c1 = { center: 0, perDiv: 1, unit: 'V', color: '#FF9122' };
  const rects = [{ x: 0, y: 0 }, { x: 208, y: 0 }, { x: 0, y: 168 }, { x: 208, y: 168 }];
  const traces = [{ C1: c1 }, { C1: c1 }, {}, { C2: { ...c1, unit: 'A' } }];
  return new Map(rects.map(({ x, y }, index) =>
    [index, { index, rect: { x, y, w: 200, h: 160 }, view, traces: traces[index] }]));
}

function assertNear(actual, expected, message) {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), message);
  for (const [key, value] of Object.entries(expected)) {
    if (typeof value === 'number') assert.ok(Math.abs(actual[key] - value) < 1e-9, `${message}: ${key} ${actual[key]}`);
    else assert.equal(actual[key], value, `${message}: ${key}`);
  }
}

test('Shift line ends: anchored like the fixed end, in its pane or the pointer\'s, else cut back', () => {
  const panes = gridPanes();
  // A pane-anchored end: the snapped end is anchored to the pane (not to a nearby trace).
  const fixedPane = paneAt(0.5, 0.625);                                   // (100, 100)
  assert.deepEqual(angledAnchor(fixedPane, { x: 180, y: 112 }, panes), paneAt(0.9, 0.625));
  // A trace-anchored end: the other end on the same trace, so the line stays level on Shift+wheel.
  const fixedData = dataAt(0, 0);                                         // (100, 80) on C1
  assert.deepEqual(anchorToPoint(fixedData, panes.get(0)), { x: 100, y: 80 });
  assert.deepEqual(angledAnchor(fixedData, { x: 150, y: 85 }, panes), dataAt(0.5, 0));
  // Into the pane the pointer is in: there on the same trace when it shows it, else on that time
  // pane's time axis (an XY or 3D pane: fixed in the pane).
  assert.deepEqual(angledAnchor(fixedData, { x: 258, y: 85 }, panes), { ...dataAt(-0.5, 0), pane: 1 });
  assert.deepEqual(angledAnchor(fixedData, { x: 308, y: 288 }, panes), timeAt(0, 0.75, 3));
  panes.set(3, { ...panes.get(3), time: false, traces: {} });
  assert.deepEqual(angledAnchor(fixedData, { x: 308, y: 288 }, panes), paneAt(0.5, 0.75, 3));
  panes.set(3, gridPanes().get(3));
  // Between the panes: cut back to the edge of the fixed end's pane, at the same angle.
  assert.deepEqual(angledAnchor(fixedPane, { x: 204, y: 103 }, panes), paneAt(1, 0.625));
  assertNear(angledAnchor(fixedPane, { x: 170, y: 160 }, panes), paneAt(0.8, 1), 'diagonal into the gap');
  // The snapped end would land in a third pane the pointer is not in (pointer in pane 2, end in
  // pane 0, fixed end in pane 3): cut back to pane 3 instead, still at 45°.
  const fixed3 = paneAt(0.46, 0.825, 3);                                  // (300, 300)
  const cut = angledAnchor(fixed3, { x: 100, y: 170 }, panes);
  assertNear(cut, paneAt(0, 0.25, 3), 'third pane');
  const end = anchorToPoint(cut, panes.get(3));
  assert.ok(Math.abs((300 - end.x) - (300 - end.y)) < 1e-9);
  // From a point on the pane edge straight out: the end is the start itself (tooSmall drops it).
  const edge = paneAt(1, 0.625);
  const out = angledAnchor(edge, { x: 205, y: 100 }, panes);
  assert.deepEqual(out, edge);
  assert.equal(tooSmall({ kind: 'arrow', heads: 'none', from: edge, to: out }, panes), true);
  // The fixed end is not shown (no such pane or trace), or lies outside its pane when the end has
  // to be cut back: null, and the layer places the end without the constraint.
  assert.equal(angledAnchor(paneAt(0.5, 0.5, 7), { x: 10, y: 10 }, panes), null);
  assert.equal(angledAnchor(dataAt(0, 0, 'C9'), { x: 10, y: 10 }, panes), null);
  assert.equal(angledAnchor(dataAt(0, 10), { x: 100, y: -50 }, panes), null);  // start at y = -120
});

test('arrows, lines, rectangles and ellipses shorter than MIN_SPAN px are too small to keep', () => {
  const panes = gridPanes();
  assert.equal(MIN_SPAN, 2);
  const line = (from, to, kind = 'arrow') => ({ kind, from, to });
  assert.equal(tooSmall(line(paneAt(0.5, 0.5), paneAt(0.5, 0.5)), panes), true);
  assert.equal(tooSmall(line(paneAt(0.5, 0.5), paneAt(0.505, 0.5)), panes), true);    // 1 px
  assert.equal(tooSmall(line(paneAt(0.5, 0.5), paneAt(0.515, 0.5)), panes), false);   // 3 px
  assert.equal(tooSmall(line(paneAt(0.5, 0.5), paneAt(0.5, 0.5), 'rect'), panes), true);
  assert.equal(tooSmall(line(paneAt(0.5, 0.5), paneAt(0.5, 0.5), 'ellipse'), panes), true);
  assert.equal(tooSmall(line(paneAt(0.5, 0), paneAt(0.5, 1)), panes), false);         // 160 px
  // One end in each pane: measured in layer px, so two "equal" fractions are far apart.
  assert.equal(tooSmall(line(paneAt(1, 0.5), paneAt(0, 0.5, 1)), panes), false);      // 8 px
  // An end that is not shown cannot be measured; items without two ends are never too small.
  assert.equal(tooSmall(line(paneAt(0.5, 0.5), dataAt(0, 0, 'C9')), panes), false);
  assert.equal(tooSmall({ kind: 'text', at: paneAt(0.5, 0.5) }, panes), false);
  assert.equal(tooSmall(null, panes), false);
});

test('only a new item or an edit that makes an item too small is refused; a tiny one can still move', () => {
  const panes = gridPanes();
  const arrow = (from, to) => ({ id: 'a', kind: 'arrow', heads: 'end', from, to });
  const tiny = arrow(paneAt(0.5, 0.5), paneAt(0.505, 0.5));                          // 1 px
  const fine = arrow(paneAt(0.5, 0.5), paneAt(0.6, 0.5));                            // 20 px
  // A new item (no item before) that is too small is not made; one large enough is.
  assert.equal(becomesTooSmall(null, { ...tiny, id: undefined }, panes), true);
  assert.equal(becomesTooSmall(null, { ...fine, id: undefined }, panes), false);
  // An end dragged onto the other end: refused, the arrow keeps its old ends.
  assert.equal(becomesTooSmall(fine, { ...fine, to: fine.from }, panes), true);
  // A move keeps the span: an arrow already under MIN_SPAN (both ends on a trace, then zoomed
  // out) still moves, and its ends can still be dragged.
  assert.equal(becomesTooSmall(tiny, arrow(paneAt(0.2, 0.3), paneAt(0.205, 0.3)), panes), false);
  assert.equal(becomesTooSmall(tiny, { ...tiny, to: paneAt(0.8, 0.5) }, panes), false);
  assert.equal(becomesTooSmall(fine, arrow(paneAt(0.2, 0.3), paneAt(0.3, 0.3)), panes), false);
  // Items without two ends are never refused.
  assert.equal(becomesTooSmall(null, { kind: 'text', at: paneAt(0.5, 0.5) }, panes), false);
});

test('text box font size, border and colour round-trip and undo individually', () => {
  const at = dataAt(0.01, 2);
  const box = serialize(makeTextBox({ id: 'styled-box', text: 'Synthetic', x: 0, y: 0 }));
  const model = createAnnotations([{ kind: 'text', box, at }]);
  const [{ id }] = model.list();
  const snapshots = [model.serialize()];
  let expectedBox = box;
  for (const patch of [{ fontSize: 28 }, { border: null }, { color: '#0066CC' }, { border: '#0066CC' }]) {
    expectedBox = { ...expectedBox, ...patch };
    model.update(id, { box: { ...model.get(id).box, ...patch } });
    const snapshot = model.serialize();
    snapshots.push(snapshot);
    const restored = createAnnotations();
    restored.load(JSON.parse(JSON.stringify(snapshot)));
    const { box: restoredBox, at: restoredAnchor } = restored.get(id);
    assert.deepEqual(restoredAnchor, at);
    assert.deepEqual(restoredBox, expectedBox);
    assert.deepEqual(serialize(deserialize(restoredBox)), restoredBox);
  }
  const legacy = { ...box, border: 'none' };
  assert.deepEqual(serialize(deserialize(legacy)), legacy);
  for (const snapshot of snapshots.slice(0, -1).reverse()) {
    assert.equal(model.undo(), true);
    assert.deepEqual(model.serialize(), snapshot);
  }
  assert.equal(model.canUndo(), false);
  for (const snapshot of snapshots.slice(1)) {
    assert.equal(model.redo(), true);
    assert.deepEqual(model.serialize(), snapshot);
  }
});

test('arrow and rectangle styling retains data anchors through history and load', () => {
  const from = dataAt(-0.02, 8);
  const to = dataAt(0.017, -4);
  const model = createAnnotations([
    { ...arrow(), from, to }, { ...rectangle(), from, to },
  ]);
  const [line, rect] = model.list();
  model.update(line.id, { heads: 'both', color: '#CD521D', width: 3 });
  model.update(rect.id, { color: '#1D966B', width: 2, fill: '#1D966B1F' });
  const styled = model.serialize();
  const restored = createAnnotations();
  restored.load(JSON.parse(JSON.stringify(styled)));
  assert.deepEqual(restored.serialize(), styled);
  assert.equal(model.undo(), true);
  assert.equal(model.undo(), true);
  assert.deepEqual(model.list(), [line, rect]);
  assert.equal(model.redo(), true);
  assert.equal(model.redo(), true);
  for (const item of model.list()) {
    assert.deepEqual(item.from, from);
    assert.deepEqual(item.to, to);
  }
  assert.deepEqual(model.serialize(), styled);
});

test('division and scope label styles persist alongside older labels without a font size', () => {
  const at = paneAt(0.02, 0.04);
  const model = createAnnotations([
    { kind: 'divlabel', pane: 0, axis: 'x', trace: null, text: null, at },
    { kind: 'scopelabel', pane: 0, trace: 'C1', t: 0.01, text: 'Synthetic', at },
  ]);
  const old = model.serialize();
  const [division, scope] = model.list();
  model.update(division.id, { fontSize: 8, color: '#FF0000' });
  model.update(scope.id, { fontSize: 72, color: '#5C5BFF' });
  assertTypeError(() => model.update(scope.id, { fontSize: 72.5 }));
  const restored = createAnnotations();
  restored.load(JSON.parse(JSON.stringify(model.serialize())));
  assert.deepEqual(restored.get(division.id), { ...division, color: '#FF0000', fontSize: 8 });
  assert.deepEqual(restored.get(scope.id), { ...scope, color: '#5C5BFF', fontSize: 72 });
  restored.load(old);
  assert.deepEqual(restored.serialize(), old);
});

test('annotations retain at most 200 undo steps', () => {
  const model = createAnnotations();
  const id = model.add(arrow());
  for (let i = 1; i <= 205; i++) model.update(id, { width: i + 2 });
  for (let i = 0; i < 200; i++) assert.equal(model.undo(), true);
  assert.equal(model.undo(), false);
  assert.equal(model.get(id).width, 7);
  for (let i = 0; i < 200; i++) assert.equal(model.redo(), true);
  assert.equal(model.get(id).width, 207);
  assert.equal(model.redo(), false);
});

test('annotations serialize all kinds and load resets both history stacks', () => {
  const box = serialize(makeTextBox({ id: 'box', x: 0, y: 0, text: '전압 $v(t)$' }));
  const original = createAnnotations([
    arrow(), rectangle(),
    { kind: 'text', at: dataAt(0.01, 2), box },
    { kind: 'divlabel', pane: 0, axis: 'x', trace: null, at: paneAt(0.05, 0.9), text: null },
    { kind: 'scopelabel', pane: 0, trace: 'C1', t: null, text: 'Synthetic', at: paneAt(0.02, 0.04) },
  ]);
  const json = JSON.parse(JSON.stringify(original.serialize()));
  const restored = createAnnotations();
  restored.add(arrow());
  restored.add(rectangle());
  restored.undo();
  assert.ok(restored.canUndo() && restored.canRedo());
  restored.load(json);
  assert.deepEqual(restored.serialize(), json);
  assert.equal(restored.canUndo(), false);
  assert.equal(restored.canRedo(), false);
  assertTypeError(() => restored.load({ ...json, schema: 'wrong/1' }));
  assert.deepEqual(restored.serialize(), json);
});

test('annotations validate changes before committing and protect nested state from callers', () => {
  const input = arrow();
  const model = createAnnotations();
  const id = model.add(input);
  const original = model.serialize();
  input.from.x = 0.9;
  model.get(id).to.v = 9;
  model.list()[0].from.y = 0.7;
  model.serialize().items[0].from.y = 0.6;
  assertTypeError(() => model.update(id, { from: { x: 0.9 } }));
  assertTypeError(() => model.update(id, { id: 'other' }));
  assertTypeError(() => model.add({ kind: 'text', at: paneAt(0, 0), box: {} }));
  assertTypeError(() => model.load({ ...original, items: [...original.items, { kind: 'unknown' }] }));
  assert.deepEqual(model.serialize(), original);
  model.undo();
  assert.deepEqual(model.list(), []);
});

test('data anchors project to the pane centre, top-left and bottom-right', () => {
  assert.deepEqual(anchorToPoint(dataAt(0, 0), pane), { x: 510, y: 420 });
  assert.deepEqual(anchorToPoint(dataAt(-0.1, 20), pane), { x: 10, y: 20 });
  assert.deepEqual(anchorToPoint(dataAt(0.1, -20), pane), { x: 1010, y: 820 });
});

test('pane anchors project to the pane centre', () => {
  assert.deepEqual(anchorToPoint(paneAt(0.5, 0.5), pane), { x: 510, y: 420 });
});

test('pointToAnchor inverts the data and pane maps with nonzero pane index and trace centre', () => {
  const offset = {
    ...pane, index: 2,
    traces: { C1: { ...pane.traces.C1, center: 1.5 } },
  };
  const data = { ...dataAt(-0.0237, 8.6), pane: 2 };
  const point = anchorToPoint(data, offset);
  const inverse = pointToAnchor(point, offset, 'data', 'C1');
  assert.equal(inverse.pane, 2);
  assert.equal(inverse.trace, 'C1');
  assert.close(inverse.t, data.t, 1e-9);
  assert.close(inverse.v, data.v, 1e-9);
  const fraction = paneAt(0.246, 0.812, 2);
  const recovered = pointToAnchor(anchorToPoint(fraction, offset), offset, 'pane');
  assert.equal(recovered.pane, 2);
  assert.close(recovered.x, fraction.x, 1e-9);
  assert.close(recovered.y, fraction.y, 1e-9);
});

test('data anchors use their trace own time window when it has one (R15), else the pane view', () => {
  // F1 has its own window 0..0.01 s; C1 follows the pane view (-0.1..0.1 s).
  const mixed = {
    ...pane,
    traces: {
      C1: pane.traces.C1,
      F1: { center: 0, perDiv: 5, unit: 'A', color: '#1D966B', view: { tStart: 0, tEnd: 0.01 } },
      F2: { center: 0, perDiv: 5, unit: 'A', color: '#1D966B', view: { tStart: 1, tEnd: 1 } }, // invalid
    },
  };
  assert.deepEqual(traceView(mixed, 'F1'), { tStart: 0, tEnd: 0.01 });
  assert.deepEqual(traceView(mixed, 'C1'), pane.view);
  assert.deepEqual(traceView(mixed, 'F2'), pane.view, 'an invalid own view falls back to the pane');
  assert.deepEqual(traceView(mixed, 'C9'), pane.view);
  assert.deepEqual(anchorToPoint(dataAt(0.005, 0, 'F1'), mixed), { x: 510, y: 420 });
  assert.deepEqual(anchorToPoint(dataAt(0.005, 0, 'C1'), mixed), { x: 535, y: 420 });
  const back = pointToAnchor({ x: 760, y: 420 }, mixed, 'data', 'F1');
  assert.close(back.t, 0.0075, 1e-12);
  assert.close(pointToAnchor({ x: 760, y: 420 }, mixed, 'data', 'C1').t, 0.05, 1e-12);
  assert.close(pointToAnchor({ x: 760, y: 420 }, mixed, 'data', 'F2').t, 0.05, 1e-12);
  assert.deepEqual(pointToAnchor({ x: 510, y: 420 }, mixed, 'pane'), paneAt(0.5, 0.5), 'pane anchors: no time');
});

test('detachTraceEdits: a trace that goes away loses its scope labels; anchors on it become pane anchors', () => {
  const at = { space: 'pane', pane: 1, x: 0.02, y: 0.04 };
  const items = [
    { id: 'scope-label-Zc1', kind: 'scopelabel', pane: 1, trace: 'Zc1', t: 0, text: '', at },
    { id: 'scope-label-Zc1-2', kind: 'scopelabel', pane: 1, trace: 'Zc1', t: null, text: 'b', at },
    { id: 'scope-label-C1', kind: 'scopelabel', pane: 0, trace: 'C1', t: 0, text: '', at: { ...at, pane: 0 } },
    { id: 'a', kind: 'arrow', from: { space: 'data', pane: 1, trace: 'Zc1', t: 0.0025, v: 2 },
      to: { space: 'data', pane: 1, trace: 'C1', t: 0, v: 0 }, color: '#212121', width: 1.5, heads: 'end' },
    { id: 'r', kind: 'rect', from: { space: 'data', pane: 1, trace: 'Zc1', t: -1, v: 100 },
      to: { space: 'data', pane: 1, trace: 'Zc1', t: 1, v: -100 }, color: '#212121', width: 1.5, fill: null },
    { id: 't', kind: 'text', at: { space: 'data', pane: 1, trace: 'Zc1', t: 0.005, v: 0 }, box: {} },
    { id: 'd', kind: 'divlabel', pane: 1, axis: 'y', trace: 'Zc1', at, text: null, color: '#212121' },
    { id: 'zc10', kind: 'arrow', from: { space: 'data', pane: 1, trace: 'Zc10', t: 0, v: 0 },
      to: at, color: '#212121', width: 1.5, heads: 'end' },
  ];
  const window = { tStart: 0, tEnd: 0.01 };
  const frame = { center: 0, perDiv: 2 };
  const edits = detachTraceEdits(items, 'Zc1', { window, frame });
  assert.deepEqual(edits, [
    { remove: 'scope-label-Zc1' },
    { remove: 'scope-label-Zc1-2' },
    { id: 'a', patch: { from: { space: 'pane', pane: 1, x: 0.25, y: 0.375 } } },
    { id: 'r', patch: { from: { space: 'pane', pane: 1, x: 0, y: 0 }, to: { space: 'pane', pane: 1, x: 1, y: 1 } } },
    { id: 't', patch: { at: { space: 'pane', pane: 1, x: 0.5, y: 0.5 } } },
    { id: 'd', patch: { trace: null } },
  ]);
  // The edits apply cleanly (pane anchors within 0..1).
  const list = createAnnotations(items.filter((item) => item.kind !== 'text'));
  for (const edit of detachTraceEdits(list.list(), 'Zc1', { window, frame })) {
    if (edit.remove) list.remove(edit.remove);
    else list.update(edit.id, edit.patch);
  }
  assert.equal(list.list().some((item) => item.trace === 'Zc1' || item.from?.trace === 'Zc1' || item.to?.trace === 'Zc1'), false);
  // Without a window or frame the anchor goes to the middle; nothing on the trace: no edits.
  assert.deepEqual(detachTraceEdits([items[3]], 'Zc1'), [{ id: 'a', patch: { from: { space: 'pane', pane: 1, x: 0.5, y: 0.5 } } }]);
  assert.deepEqual(detachTraceEdits(items, 'Zc7', { window, frame }), []);
  // Drawn in pane 1 (as the anchors say): the same edits.
  assert.deepEqual(detachTraceEdits(items, 'Zc1', { window, frame, pane: 1 }), edits);
});

test('detachTraceEdits: items on the trace that were not drawn (trace off, or in another pane) are kept as pane anchors', () => {
  const on = (pane) => ({ space: 'data', pane, trace: 'Zc1', t: 0.005, v: 2 });
  const corner = (pane) => ({ space: 'pane', pane, x: 0, y: 0 });
  const items = [
    { id: 'scope-label-Zc1', kind: 'scopelabel', pane: 1, trace: 'Zc1', t: 0, text: '', at: corner(1) },
    { id: 'a1', kind: 'arrow', from: on(1), to: corner(1), heads: 'end' },
    { id: 'a0', kind: 'arrow', from: on(0), to: corner(0), heads: 'end' },
    { id: 'r', kind: 'rect', from: on(1), to: on(0), fill: null },
    { id: 't0', kind: 'text', at: on(0), box: {} },
    { id: 'd', kind: 'divlabel', pane: 1, axis: 'y', trace: 'Zc1', at: corner(1), text: null },
    { id: 'c1', kind: 'arrow', from: { space: 'data', pane: 0, trace: 'C1', t: 0, v: 0 }, to: on(0), heads: 'end' },
  ];
  const window = { tStart: 0, tEnd: 0.01 };
  const frame = { center: 0, perDiv: 2 };
  // Every anchor on the trace stays in its own pane, where the trace's window and frame put it:
  // nothing the user drew is deleted (an item that was hidden shows again there).
  const at = (pane) => ({ space: 'pane', pane, x: 0.5, y: 0.375 });
  const edits = detachTraceEdits(items, 'Zc1', { window, frame });
  assert.deepEqual(edits, [
    { remove: 'scope-label-Zc1' },
    { id: 'a1', patch: { from: at(1) } },
    { id: 'a0', patch: { from: at(0) } },
    { id: 'r', patch: { from: at(1), to: at(0) } },
    { id: 't0', patch: { at: at(0) } },
    { id: 'd', patch: { trace: null } },
    { id: 'c1', patch: { to: at(0) } },
  ]);
  assert.equal(edits.filter((edit) => edit.remove).length, 1, 'only the scope label goes');
  // Where the trace is shown (or whether it is off) does not matter: a pane option changes nothing.
  assert.deepEqual(detachTraceEdits(items, 'Zc1', { window, frame, pane: null }), edits);
});

test('annotationTraces: every trace a label or a data anchor points at', () => {
  const data = (trace) => ({ space: 'data', pane: 0, trace, t: 0, v: 0 });
  const pane = { space: 'pane', pane: 0, x: 0, y: 0 };
  const items = [
    { id: 's', kind: 'scopelabel', pane: 0, trace: 'Zc1', t: 0, text: '', at: pane },
    { id: 'd', kind: 'divlabel', pane: 0, axis: 'y', trace: 'F1', at: pane, text: null },
    { id: 'd0', kind: 'divlabel', pane: 0, axis: 'x', trace: null, at: pane, text: null },
    { id: 'a', kind: 'arrow', from: data('Zc3'), to: pane, heads: 'end' },
    { id: 'r', kind: 'rect', from: pane, to: data('C2'), fill: null },
    { id: 't', kind: 'text', at: data('M1'), box: {} },
  ];
  assert.deepEqual([...annotationTraces(items)].sort(), ['C2', 'F1', 'M1', 'Zc1', 'Zc3']);
  assert.deepEqual([...annotationTraces([])], []);
  assert.deepEqual([...annotationTraces(undefined)], []);
});

test('annotations.replace: the whole list as one undo step, ids kept', () => {
  const list = createAnnotations([]);
  const a = list.add(arrow());
  const b = list.add(rectangle());
  const before = list.list();
  list.remove(a);
  list.update(b, { color: '#FF0000' });
  list.replace(before);
  assert.deepEqual(list.list(), before, 'back as it was, in order, same ids');
  list.replace(list.list());
  list.undo();
  assert.equal(list.list().length, 1, 'one undo step for the replace');
  assert.equal(list.list()[0].color, '#FF0000');
  list.redo();
  assert.deepEqual(list.list(), before);
  assert.throws(() => list.replace([{ kind: 'nope' }]), /unknown annotation kind/);
  assert.deepEqual(list.list(), before, 'a bad list changes nothing');
});

test('anchor mapping handles missing panes and traces', () => {
  assert.equal(anchorToPoint(dataAt(0, 0, 'C2'), pane), null);
  assert.equal(anchorToPoint(dataAt(0, 0, 'toString'), pane), null);
  assert.equal(anchorToPoint(paneAt(0.5, 0.5, 1), pane), null);
  assert.equal(pointToAnchor({ x: 510, y: 420 }, pane, 'data', 'C2'), null);
});

test('division labels use the current time and trace scales or preserve overrides', () => {
  const scales = {
    ...pane,
    view: { tStart: -2e-6, tEnd: 2e-6 },
    traces: {
      C1: { ...pane.traces.C1, perDiv: 100, unit: 'V' },
      C2: { ...pane.traces.C1, perDiv: 100, unit: 'rpm' },
      C3: { ...pane.traces.C1, perDiv: 100 },
    },
  };
  const x = { axis: 'x', trace: null, text: null };
  const y = { ...x, axis: 'y' };
  assert.equal(divLabelText(x, scales), '400\u202fns/div');
  assert.equal(divLabelText(x, { ...scales, view: { tStart: 0, tEnd: 2e-6 } }), '200\u202fns/div');
  // A pane whose first trace is an FFT: its window is in Hz, and so is the label.
  assert.equal(divLabelText(x, { ...scales, view: { tStart: 0, tEnd: 50000 }, hUnit: 'Hz' }), '5\u202fkHz/div');
  assert.equal(divLabelText(x, { ...scales, hUnit: 's' }), '400\u202fns/div');
  assert.equal(divLabelText({ ...y, trace: 'C1' }, scales), '100\u202fV/div');
  assert.equal(divLabelText({ ...y, trace: 'C2' }, scales), '100\u202frpm/div');
  assert.equal(divLabelText({ ...y, trace: 'C3' }, scales), '100\u202fA/div');
  assert.equal(divLabelText({ ...y, trace: 'C4' }, scales), '');
  assert.equal(divLabelText({ ...x, text: ' 0.5 pu/div ' }, scales), ' 0.5 pu/div ');
});

test('label position parsing handles signed exponents, opaque suffixes and invalid numbers', () => {
  assert.deepEqual(parseLabelsPosition('3.74310720759193E-02|(0)'), { t: 0.0374310720759193, rest: '(0)' });
  assert.deepEqual(parseLabelsPosition('-2.17760751401869E-02|(0)'), { t: -0.0217760751401869, rest: '(0)' });
  assert.deepEqual(parseLabelsPosition(' 1.2 |a|b '), { t: 1.2, rest: 'a|b ' });
  for (const value of ['', 'abc', '1a|(0)', '0x10', 'Infinity', '1e999', null]) {
    assert.equal(parseLabelsPosition(value), null);
  }
});

test('scope labels import time, color, text, pane and anchor from parsed synthetic setup', () => {
  const label = 'I_u(p) [0.5pu/div]';
  const setup = buildLss({ traces: { C1: { label, useGrid: 'YT1' }, C2: {} } });
  const lss = parseLss(decodeText(setup) + 'C1.LabelsPosition = "3.74310720759193E-02|(0)"\r\n');
  const items = importScopeLabels(lss, { C1: 0, C2: 0 }, { C1: '#1D966B', C2: '#CD521D' });
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], {
    id: 'scope-label-C1', kind: 'scopelabel', pane: 0, trace: 'C1', t: 0.0374310720759193,
    text: label, at: paneAt(0.02, 0.04), color: '#1D966B', stacked: true,
  });
});

test('scope labels stack by pane and keep text without a leader position', () => {
  const lss = parseLss(decodeText(buildLss({ traces: {
    C1: { label: 'First' }, C2: { label: 'Second' }, C3: { label: 'Other pane' },
    C4: { label: 'Unmapped' }, C5: { label: 'Hidden label' },
  } })) + 'C5.ViewLabels = False\r\n');
  const colors = { C1: '#1D966B', C2: '#CD521D', C3: '#00DBDB' };
  const items = importScopeLabels(lss, { C1: 0, C2: 0, C3: 1, C5: 1 }, colors);
  // A label the scope hides (ViewLabels = False) comes in hidden, after the shown ones of its pane.
  assert.deepEqual(items.map(item => item.trace), ['C1', 'C2', 'C3', 'C5']);
  assert.deepEqual(items.map(item => item.hidden), [undefined, undefined, undefined, true]);
  assert.deepEqual(items.map(item => item.at),
    [paneAt(0.02, 0.04), paneAt(0.02, 0.1), paneAt(0.02, 0.04, 1), paneAt(0.02, 0.1, 1)]);
  assert.deepEqual(items.map(item => item.t), [null, null, null, null]);
  assert.equal(items[3].text, 'Hidden label');
  // Placed by default: the layer stacks them by drawn height (at is the fallback).
  assert.deepEqual(items.map(item => item.stacked), [true, true, true, true]);
  assert.deepEqual(createAnnotations(items).list(), items);
});

test('scope labels: boxed and stacked are optional booleans, stored only when not the default', () => {
  const label = { kind: 'scopelabel', pane: 0, trace: 'C1', t: 0.01, text: 'Ia', at: paneAt(0.02, 0.04) };
  const model = createAnnotations([label, { ...label, trace: 'C2', boxed: false, stacked: false }]);
  const [item, other] = model.list();
  for (const key of ['boxed', 'stacked']) {
    assert.equal(Object.hasOwn(item, key), false, key);             // older sessions stay identical
    assert.equal(Object.hasOwn(other, key), false, key);            // defaults are not stored
    assertTypeError(() => model.update(item.id, { [key]: 'no' }));
    assertTypeError(() => createAnnotations([{ ...label, [key]: 0 }]));
  }
  // No box by default; the box on (Border toggle, or the trace editor): one undo step, saved, restored.
  model.update(item.id, { boxed: true });
  assert.deepEqual(model.get(item.id), { ...item, boxed: true });
  const json = JSON.parse(JSON.stringify(model.serialize()));
  assert.equal(json.items[0].boxed, true);
  const restored = createAnnotations();
  restored.load(json);
  assert.deepEqual(restored.serialize(), json);
  model.update(item.id, { boxed: false });                          // back to the default: not stored
  assert.equal(Object.hasOwn(model.get(item.id), 'boxed'), false);
  assert.equal(model.undo(), true);
  assert.equal(model.get(item.id).boxed, true);
  assert.equal(model.undo(), true);
  assert.deepEqual(model.get(item.id), item);
  // A stacked label dragged by hand is no longer stacked: the patch carries stacked: false.
  const stacked = createAnnotations([{ ...label, stacked: true }]);
  const id = stacked.list()[0].id;
  assert.equal(stacked.get(id).stacked, true);
  stacked.update(id, { at: paneAt(0.3, 0.5), stacked: false });
  assert.deepEqual([stacked.get(id).at, Object.hasOwn(stacked.get(id), 'stacked')], [paneAt(0.3, 0.5), false]);
  // Other kinds do not take the flags.
  const divlabel = { kind: 'divlabel', pane: 0, axis: 'x', trace: null, at: paneAt(0.5, 0.9), text: null, boxed: true };
  assert.equal(Object.hasOwn(createAnnotations([divlabel]).list()[0], 'boxed'), false);
});

test('scope labels: hidden is an optional boolean, serialized only when true, undone in one step', () => {
  const label = { kind: 'scopelabel', pane: 0, trace: 'C1', t: 0.01, text: 'Ia', at: paneAt(0.02, 0.04) };
  const model = createAnnotations([label]);
  const [item] = model.list();
  assert.equal(Object.hasOwn(item, 'hidden'), false);              // older sessions stay identical
  assertTypeError(() => model.update(item.id, { hidden: 'yes' }));
  assertTypeError(() => createAnnotations([{ ...label, hidden: 1 }]));
  model.update(item.id, { hidden: true, text: '' });               // the editor's change: one step
  assert.deepEqual(model.get(item.id), { ...item, text: '', hidden: true });
  const json = JSON.parse(JSON.stringify(model.serialize()));
  assert.equal(json.items[0].hidden, true);
  assert.equal(json.items[0].text, '');                             // empty text is allowed
  const restored = createAnnotations();
  restored.load(json);
  assert.deepEqual(restored.serialize(), json);
  assert.equal(model.undo(), true);
  assert.deepEqual(model.get(item.id), item);
  model.update(item.id, { hidden: false });                         // false is the default: no change
  assert.equal(model.canRedo(), true);
  assert.equal(Object.hasOwn(createAnnotations([{ ...label, hidden: false }]).list()[0], 'hidden'), false);
  // Division labels keep their own rules; empty text still needs a trace.
  assertTypeError(() => createAnnotations([{ ...label, trace: '' }]));
});

test('scope labels: empty text shows the channel name (alias, else the trace name)', () => {
  const label = { kind: 'scopelabel', trace: 'C1', text: '' };
  const withAlias = { traces: { C1: { ...pane.traces.C1, alias: '$i_{a}$' } } };
  assert.equal(scopeLabelText({ ...label, text: 'Phase A' }, withAlias), 'Phase A');
  assert.equal(scopeLabelText(label, withAlias), '$i_{a}$');
  assert.equal(scopeLabelText({ ...label, text: '   ' }, withAlias), '$i_{a}$');
  assert.equal(scopeLabelText(label, { traces: { C1: { ...pane.traces.C1, alias: ' ' } } }), 'C1');
  assert.equal(scopeLabelText(label, pane), 'C1');
  assert.equal(scopeLabelText(label, undefined), 'C1');
  assert.equal(scopeLabelText({ ...label, trace: 'toString' }, { traces: {} }), 'toString');
});

test('scope labels: the trace editor edits, toggles or creates a label in one operation', () => {
  const items = createAnnotations([
    { id: 'scope-label-C1', kind: 'scopelabel', pane: 0, trace: 'C1', t: 0.01, text: 'Ia', at: paneAt(0.02, 0.04) },
    { id: 'scope-label-C2', kind: 'scopelabel', pane: 1, trace: 'C2', t: null, text: 'Ib', at: paneAt(0.02, 0.04, 1), hidden: true },
  ]).list();
  const base = { pane: 0, paneOf: { C1: 0, C2: 1, C3: 0 }, view: { tStart: -0.1, tEnd: 0.1 }, color: '#5C5BFF' };
  assert.equal(findScopeLabel(items, 'C1').id, 'scope-label-C1');
  assert.equal(findScopeLabel(items, 'C3'), null);
  // Existing label: only what changed.
  assert.equal(scopeLabelEdit(items, { ...base, trace: 'C1', on: true, text: 'Ia ' }), null);
  assert.deepEqual(scopeLabelEdit(items, { ...base, trace: 'C1', on: false, text: 'Ia' }),
    { id: 'scope-label-C1', patch: { hidden: true } });
  assert.deepEqual(scopeLabelEdit(items, { ...base, trace: 'C1', on: true, text: '' }),
    { id: 'scope-label-C1', patch: { text: '' } });
  assert.deepEqual(scopeLabelEdit(items, { ...base, pane: 1, trace: 'C2', on: true, text: '$i_b$' }),
    { id: 'scope-label-C2', patch: { hidden: false, text: '$i_b$' } });
  // The label's box (default off).
  assert.equal(scopeLabelEdit(items, { ...base, trace: 'C1', on: true, text: 'Ia', boxed: false }), null);
  assert.equal(scopeLabelEdit(items, { ...base, trace: 'C1', on: true, text: 'Ia' }), null);
  assert.deepEqual(scopeLabelEdit(items, { ...base, trace: 'C1', on: true, text: 'Ia', boxed: true }),
    { id: 'scope-label-C1', patch: { boxed: true } });
  const boxedItems = items.map(item => (item.trace === 'C1' ? { ...item, boxed: true } : item));
  assert.deepEqual(scopeLabelEdit(boxedItems, { ...base, trace: 'C1', on: true, text: 'Ia', boxed: false }),
    { id: 'scope-label-C1', patch: { boxed: false } });
  assert.equal(scopeLabelEdit(boxedItems, { ...base, trace: 'C1', on: true, text: 'Ia', boxed: true }), null);
  // No label yet: off does nothing; on creates one below C1's at the pane's top-left.
  assert.equal(scopeLabelEdit(items, { ...base, trace: 'C3', on: false, text: 'x' }), null);
  const { add } = scopeLabelEdit(items, { ...base, trace: 'C3', on: true, text: '' });
  assert.deepEqual(add, {
    id: 'scope-label-C3', kind: 'scopelabel', pane: 0, trace: 'C3', t: -0.06, text: '',
    at: paneAt(0.02, 0.1), color: '#5C5BFF', stacked: true,
  });
  assert.equal(scopeLabelEdit(items, { ...base, trace: 'C3', on: true, text: '', boxed: true }).add.boxed, true);
  assert.close(add.t, -0.06, 1e-12);                                // inside the view
  const model = createAnnotations(items);
  model.add(add);                                                   // valid, one undo step
  assert.equal(model.undo(), true);
  assert.equal(model.get('scope-label-C3'), undefined);
  // A hidden label keeps its slot (it may be turned on again); without a view there is no leader.
  const next = scopeLabelEdit(items, { ...base, pane: 1, trace: 'C3', on: true, text: 'c', view: null }).add;
  assert.deepEqual([next.at, next.t], [paneAt(0.02, 0.1, 1), null]);
  // Not on a pane (e.g. XY only): nothing to create.
  assert.equal(scopeLabelEdit(items, { ...base, pane: -1, trace: 'C3', on: true, text: 'c' }), null);
});

test('scope labels: imported labels have no box; the leader ends in a dot at both ends', () => {
  const lss = parseLss(decodeText(buildLss({ traces: { C1: { label: 'Ia' } } })));
  const [item] = importScopeLabels(lss, { C1: 0 }, {});
  assert.equal(Object.hasOwn(item, 'boxed'), false);               // no box unless boxed: true
  // From the nearest point of the label (box, or text bounds) to the waveform point.
  const target = { x: 10, y: 20, w: 40, h: 22 };
  assert.deepEqual(leaderLine({ x: 100, y: 80 }, target, 1.5),
    { from: { x: 50, y: 42 }, to: { x: 100, y: 80 }, radius: 2.25 });
  assert.deepEqual(leaderLine({ x: 30, y: 5 }, target).from, { x: 30, y: 20 });
  assert.deepEqual(leaderLine({ x: 0, y: 30 }, target).from, { x: 10, y: 30 });
  // Dot radius: max(2, 1.5 x line width).
  assert.equal(leaderLine({ x: 100, y: 80 }, target, 1).radius, 2);
  assert.equal(leaderLine({ x: 100, y: 80 }, target, 3).radius, 4.5);
  // The waveform point inside the label: nothing to draw.
  assert.equal(leaderLine({ x: 20, y: 30 }, target), null);
});

test('scope labels: default-placed labels stack by height around hand-placed labels and the legend', () => {
  const rect = { x: 0, y: 0, w: 400, h: 200 };
  const label = (trace, extra = {}) => ({
    id: `scope-label-${trace}`, kind: 'scopelabel', pane: 0, trace, t: null, text: trace,
    at: paneAt(0.02, 0.04), stacked: true, ...extra,
  });
  const size = item => ({ bounds: { x: rect.x + item.at.x * rect.w, y: rect.y + item.at.y * rect.h, w: 40, h: 22 } });
  const px = item => [Math.round(item.at.x * rect.w * 100) / 100, Math.round(item.at.y * rect.h * 100) / 100];
  const items = [label('C1'), label('C2'), label('C3')];
  // No legend in the way (top-right): one column from the top-left, 3 px apart.
  let panes = new Map([[0, { rect, legend: { x: 300, y: 4, w: 96, h: 54 } }]]);
  assert.deepEqual(stackLabels(items, panes, size).map(px), [[8, 8], [8, 33], [8, 58]]);
  // Legend at the top-left: the labels start below it.
  panes = new Map([[0, { rect, legend: { x: 4, y: 4, w: 96, h: 54 } }]]);
  assert.deepEqual(stackLabels(items, panes, size).map(px), [[8, 61], [8, 86], [8, 111]]);
  // Legend at the bottom-left: the column stops above it and goes on in the next column.
  panes = new Map([[0, { rect, legend: { x: 4, y: 100, w: 96, h: 96 } }]]);
  assert.deepEqual(stackLabels([...items, label('C4')], panes, size).map(px), [[8, 8], [8, 33], [8, 58], [51, 8]]);
  // A legend as tall as the pane: the labels go right of it.
  panes = new Map([[0, { rect: { ...rect, h: 60 }, legend: { x: 4, y: 4, w: 96, h: 52 } }]]);
  const short = stackLabels([label('C1')], panes, item => ({ bounds: { w: 40, h: 22 } }));
  assert.deepEqual([Math.round(short[0].at.x * 400), Math.round(short[0].at.y * 60 * 100) / 100], [103, 2.4]);
  // A label placed by hand keeps its place; the stacked ones step around it.
  const hand = label('C9', { stacked: undefined, at: paneAt(0.02, 0.12) });
  panes = new Map([[0, { rect, legend: null }]]);
  const out = stackLabels([hand, label('C1'), label('C2')], panes, size);
  assert.deepEqual(out[0], hand);
  assert.deepEqual(out.slice(1).map(px), [[8, 49], [8, 74]]);
  // Other kinds and labels of panes that are not shown are left as they are.
  const arrow = { kind: 'arrow', from: paneAt(0, 0), to: paneAt(1, 1) };
  const elsewhere = label('C5', { at: paneAt(0.02, 0.04, 3) });
  assert.deepEqual(stackLabels([arrow, elsewhere], panes, size), [arrow, elsewhere]);
});

test('ellipses validate, serialize and undo like rectangles', () => {
  const ellipse = { kind: 'ellipse', from: paneAt(0.1, 0.2), to: dataAt(0.01, 2) };
  const model = createAnnotations();
  const id = model.add(ellipse);
  const item = model.get(id);
  assert.deepEqual(item, { id, kind: 'ellipse', from: paneAt(0.1, 0.2), to: dataAt(0.01, 2), color: '#212121', width: 1.5, fill: null });
  model.update(id, { fill: '#FF00001F', width: 3 });
  const json = JSON.parse(JSON.stringify(model.serialize()));
  assert.deepEqual(json.items[0], { ...item, width: 3, fill: '#FF00001F' });
  const restored = createAnnotations();
  restored.load(json);
  assert.deepEqual(restored.serialize(), json);
  assert.equal(model.undo(), true);
  assert.deepEqual(model.get(id), item);
  assert.throws(() => model.add({ ...ellipse, fill: 'red' }), /invalid ellipse fill/);
  assert.throws(() => model.add({ ...ellipse, width: 0 }), /width must be positive/);
  assert.throws(() => model.add({ kind: 'ellipse', from: paneAt(0.1, 0.2) }), /anchor/);
});

test('tool shortcuts: S/Esc, A, L, R, T, C by physical key, also with a Korean input source', () => {
  const key = (code, k, extra = {}) => ({ code, key: k, target: { tagName: 'BUTTON' }, ...extra });
  assert.deepEqual(TOOL_KEYS, { KeyS: 'select', KeyA: 'arrow', KeyL: 'line', KeyR: 'rect', KeyT: 'text', KeyC: 'ellipse' });
  const latin = { KeyS: 's', KeyA: 'a', KeyL: 'l', KeyR: 'r', KeyT: 't', KeyC: 'c' };
  const korean = { KeyS: 'ㄴ', KeyA: 'ㅁ', KeyL: 'ㅣ', KeyR: 'ㄱ', KeyT: 'ㅅ', KeyC: 'ㅊ' };
  for (const [code, tool] of Object.entries(TOOL_KEYS)) {
    assert.equal(shortcutTool(key(code, latin[code])), tool, code);
    assert.equal(shortcutTool(key(code, korean[code])), tool, `${code} (Korean)`);
    assert.equal(shortcutTool(key(code, latin[code].toUpperCase(), { shiftKey: true })), tool, `Shift+${code}`);
  }
  assert.equal(shortcutTool(key('Escape', 'Escape')), 'select');
  assert.equal(shortcutTool(key('KeyX', 'x')), null);
  assert.equal(shortcutTool(key('KeyD', 'd')), null);                // not a tool shortcut
  assert.equal(shortcutTool(key('KeyL', 'ㅣ')), 'line');
  assert.equal(shortcutTool(key('KeyL', 'l', { metaKey: true })), null);
  assert.equal(shortcutTool(key('KeyL', 'l', { target: { tagName: 'INPUT' } })), null);
  assert.equal(shortcutTool(key('KeyL', 'ㅣ', { isComposing: true })), null);
  assert.equal(shortcutTool(key('KeyL', 'l'), { blocked: true }), null);
  // Ctrl, Cmd or Alt: the browser's or the app's own shortcut (Cmd+C, Cmd+A, Ctrl+R...).
  for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
    assert.equal(shortcutTool(key('KeyC', 'c', { [mod]: true })), null, mod);
    assert.equal(shortcutTool(key('Escape', 'Escape', { [mod]: true })), null, `${mod}+Escape`);
  }
  // Text fields, list boxes, editable text, IME composition, dialogs and used keys.
  for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' }, { tagName: 'DIV', isContentEditable: true }]) {
    assert.equal(isEditableTarget(target), true);
    assert.equal(shortcutTool(key('KeyA', 'a', { target })), null, target.tagName);
    assert.equal(shortcutTool(key('Escape', 'Escape', { target })), null, `${target.tagName} Escape`);
  }
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
  assert.equal(isEditableTarget(null), false);
  assert.equal(shortcutTool(key('KeyA', 'ㅁ', { isComposing: true })), null);
  assert.equal(shortcutTool(key('KeyA', 'a'), { blocked: true }), null);
  assert.equal(shortcutTool(key('Escape', 'Escape'), { blocked: true }), null);
  // An inner handler used the Escape (drag cancelled, properties bar closed...): not Select.
  assert.equal(shortcutTool(key('Escape', 'Escape', { defaultPrevented: true })), null);
});

test('scope labels follow a trace colour change unless given another colour', () => {
  const label = (id, trace, color, extra = {}) => ({ id, kind: 'scopelabel', trace, color, ...extra });
  const items = [
    label('scope-label-C1', 'C1', '#00dbdb'),
    label('scope-label-C1-2', 'C1', '#00DBDB', { hidden: true }),
    label('scope-label-C2', 'C2', '#123456'),       // recoloured by the user: kept
    label('scope-label-C3', 'C3', '#FF0000'),       // C3 unchanged
    { id: 'a1', kind: 'arrow', trace: 'C1', color: '#00DBDB' },
  ];
  const before = { C1: '#00DBDB', C2: '#E0BA00', C3: '#FF0000' };
  assert.deepEqual(scopeLabelRecolor(items, before, { C1: '#1D966B', C2: '#000000' }), [
    { id: 'scope-label-C1', patch: { color: '#1D966B' } },
    { id: 'scope-label-C1-2', patch: { color: '#1D966B' } },
  ]);
  assert.deepEqual(scopeLabelRecolor(items, before, {}), []);
  assert.deepEqual(scopeLabelRecolor(items, before, { C1: '#00dbdb' }), []);
  assert.deepEqual(scopeLabelRecolor(items, {}, { C1: '#1D966B' }), []);
});

test('annotation colours: only #RRGGBB reaches the SVG; anything else (url(...) from a session) is the default', () => {
  const model = createAnnotations([
    { ...arrow(), id: 'u', color: 'url(http://127.0.0.1:1/x.svg#a)' },
    { ...rectangle(), id: 'r', color: 'red; background:url(x)', fill: null },
    { kind: 'ellipse', id: 'e', from: paneAt(0.1, 0.1), to: paneAt(0.2, 0.2), color: 42 },
    { id: 'd', kind: 'divlabel', pane: 0, axis: 'x', trace: null, at: paneAt(0.5, 0.5), text: null, color: 'url(#x)' },
    { id: 's', kind: 'scopelabel', pane: 0, trace: 'C1', t: null, text: '', at: paneAt(0, 0), color: '#1d966b' },
  ]);
  assert.deepEqual(model.list().map((item) => item.color), ['#212121', '#212121', '#212121', '#212121', '#1d966b']);
  model.update('s', { color: 'url(http://127.0.0.1:1/y.svg#a)' });
  assert.equal(model.get('s').color, '#212121');
  assert.equal(JSON.stringify(model.serialize()).includes('url('), false);
});

test('followTraces: items on a trace that moved to another pane are drawn there, pointing at the same spot', () => {
  const panes = (paneOf) => new Map([0, 1, 2].map((index) => [index, {
    index, rect: { x: 0, y: 300 * index, w: 400, h: 300 }, view: { tStart: 0, tEnd: 1 },
    traces: Object.fromEntries(Object.entries(paneOf).filter(([, p]) => p === index)
      .map(([n]) => [n, { center: 0, perDiv: 1, unit: 'V', color: '#000000' }])),
  }]));
  const on = (trace, pane, t = 0.5) => ({ space: 'data', pane, trace, t, v: 1 });
  const arrowOn = { id: 'a', kind: 'arrow', from: on('C4', 1), to: paneAt(0.2, 0.3, 1), color: '#212121', width: 1.5, heads: 'end' };
  // C4 is still in pane 1: unchanged (the same object).
  assert.equal(followTraces(arrowOn, panes({ C4: 1 })), arrowOn);
  // C4 moved to pane 0 (layout 1×1, a trace box dragged): the data anchor and the pane anchor of
  // the pane it left go along; the stored item is not changed.
  const moved = followTraces(arrowOn, panes({ C4: 0 }));
  assert.deepEqual(moved, { ...arrowOn, from: on('C4', 0), to: paneAt(0.2, 0.3, 0) });
  assert.deepEqual(arrowOn.from, on('C4', 1));
  // The point on the waveform is the same in the new pane.
  assert.deepEqual(anchorToPoint(moved.from, panes({ C4: 0 }).get(0)), { x: 200, y: 112.5 });
  // Off (shown nowhere): unchanged, so it is hidden as before.
  assert.equal(followTraces(arrowOn, panes({})), arrowOn);
  // Ends on two traces: each goes with its own; a text box anchored to a trace too.
  const span = { id: 'r', kind: 'rect', from: on('C1', 0), to: on('C4', 1, 0.7), color: '#212121', width: 1.5, fill: null };
  assert.deepEqual(followTraces(span, panes({ C1: 0, C4: 2 })), { ...span, to: on('C4', 2, 0.7) });
  const text = { id: 't', kind: 'text', at: on('F1', 2), box: {} };
  assert.deepEqual(followTraces(text, panes({ F1: 1 })).at, on('F1', 1));
  // Pane-anchored items and labels stay.
  const free = { id: 'f', kind: 'rect', from: paneAt(0.1, 0.1, 1), to: paneAt(0.3, 0.3, 1), color: '#212121', width: 1.5, fill: null };
  assert.equal(followTraces(free, panes({ C4: 0 })), free);
  // Stored where they are drawn (scope deleteZoom does), the zoom trace's removal keeps them.
  const stored = followTraces(arrowOn, panes({ C4: 0 }));
  assert.deepEqual(detachTraceEdits([stored], 'C4', { window: { tStart: 0, tEnd: 1 }, frame: { center: 0, perDiv: 1 }, pane: 0 }),
    [{ id: 'a', patch: { from: { space: 'pane', pane: 0, x: 0.5, y: 0.375 } } }]);
});

test('mergeSessionAnnotations: another file\'s session keeps this notebook\'s labels it has none for', () => {
  const label = (trace, text, id = `scope-label-${trace}`) => ({
    id, kind: 'scopelabel', pane: 0, trace, t: null, text, at: paneAt(0.02, 0.04), color: '#212121', stacked: true,
  });
  const current = [label('C1', 'Ia'), label('C3', 'Vbus'), { ...arrow(), id: 'annotation-1', color: '#212121', width: 1.5, heads: 'end' }];
  const incoming = [
    label('C1', 'Y label'),
    label('C5', 'Y only C5'),                                                       // not in this file
    { id: 'annotation-1', kind: 'arrow', from: paneAt(0.1, 0.1), to: dataAt(0, 0, 'C5'), color: '#212121', width: 1.5, heads: 'end' },
    { id: 'annotation-2', kind: 'arrow', from: paneAt(0.1, 0.1), to: dataAt(0, 0, 'C2'), color: '#212121', width: 1.5, heads: 'end' },
    { id: 'scope-label-C3', kind: 'rect', from: paneAt(0.1, 0.1), to: paneAt(0.2, 0.2), color: '#212121', width: 1.5, fill: null },
  ];
  const merged = mergeSessionAnnotations(current, incoming, ['C1', 'C2', 'C3']);
  // C3's own label stays (its id is taken by the session, so it gets a new one); C1 takes the
  // session's; items on C5 are left out; the current arrow is replaced by the session's items.
  const { id: _, ...vbus } = label('C3', 'Vbus');
  assert.deepEqual(merged, [vbus, incoming[0], incoming[3], incoming[4]]);
  const model = createAnnotations();
  model.load({ schema: 'oahu.annotations/1', items: merged });
  assert.deepEqual(model.list().filter((item) => item.kind === 'scopelabel').map((item) => item.text), ['Vbus', 'Y label']);
  assert.equal(new Set(model.list().map((item) => item.id)).size, 4);
  // keepFor: labels of traces the session replaced (zoom traces) are not kept.
  assert.deepEqual(mergeSessionAnnotations([label('Zc1', 'old zoom')], [], ['C1', 'Zc1'], ['C1']), []);
});

test('labelTracesKept: another file\'s session keeps the zoom traces\' labels unless it replaced the zoom traces', () => {
  const label = (trace, text) => ({
    id: `scope-label-${trace}`, kind: 'scopelabel', pane: 0, trace, t: null, text, at: paneAt(0.02, 0.04), color: '#212121', stacked: true,
  });
  const isZoom = (name) => name === 'Zc1';
  const traces = ['C1', 'C2', 'Zc1'];
  // No zooms list (a session saved before zoom traces): Zc1 stays, and so does its label.
  assert.deepEqual(labelTracesKept(traces, isZoom, false), traces);
  const current = [label('C1', 'Ia'), label('Zc1', 'zoom label')];
  const merged = mergeSessionAnnotations(current, [label('C1', 'Y')], traces, labelTracesKept(traces, isZoom, false));
  assert.deepEqual(merged.map((item) => `${item.trace}:${item.text}`), ['Zc1:zoom label', 'C1:Y']);
  // A zooms list replaced the zoom traces: a Zc1 now is another zoom trace, the old label goes.
  assert.deepEqual(labelTracesKept(traces, isZoom, true), ['C1', 'C2']);
  assert.deepEqual(mergeSessionAnnotations(current, [label('C1', 'Y')], traces, labelTracesKept(traces, isZoom, true))
    .map((item) => `${item.trace}:${item.text}`), ['C1:Y']);
});

test('duplicatePlacement: the copy goes 10 px down-right, else up-left, never a few px onto the original', () => {
  const panes = new Map([[0, pane]]);
  // Where the copy's first point went (px), rounded.
  const shiftOf = (copy, item) => {
    const [a, b] = [item, copy].map((x) => anchorToPoint(x.at ?? x.from, pane));
    return [Math.round((b.x - a.x) * 1e6) / 1e6, Math.round((b.y - a.y) * 1e6) / 1e6];
  };
  const rect = (from, to) => ({ kind: 'rect', from, to, color: '#212121', width: 1.5, fill: null });
  // Room: down-right.
  const middle = rect(paneAt(0.1, 0.15), paneAt(0.4, 0.8));
  assert.deepEqual(shiftOf(duplicatePlacement(middle, panes), middle), [10, 10]);
  assert.deepEqual(middle.from, paneAt(0.1, 0.15));
  const text = { kind: 'text', at: paneAt(0.5, 0.5), box: {} };
  assert.deepEqual(shiftOf(duplicatePlacement(text, panes), text), [10, 10]);
  // 3 px from the bottom-right corner: down-right would move it only 3 px, so up-left.
  const corner = rect(paneAt(0.8, 0.85), paneAt(0.997, 0.99625));
  assert.deepEqual(shiftOf(duplicatePlacement(corner, panes), corner), [-10, -10]);
  // On the bottom-left corner neither moves the whole way: the one that moved farther (a tie:
  // down-right), so the copy is still 10 px away.
  const bottomLeft = rect(paneAt(0.05, 0.8), paneAt(0, 1));
  assert.deepEqual(shiftOf(duplicatePlacement(bottomLeft, panes), bottomLeft), [10, 0]);
  // 4 px from the right edge and at the top: down-right moves 4 px and 10 px, up-left 10 px and 0.
  const topRight = rect(paneAt(0.5, 0), paneAt(0.996, 0.2));
  assert.deepEqual(shiftOf(duplicatePlacement(topRight, panes), topRight), [4, 10]);
  // A data anchor is not held in the pane: 5 px above the bottom, the copy goes up-left.
  const low = { kind: 'arrow', from: paneAt(0.2, 0.3), to: dataAt(0, -19.75), color: '#212121', width: 1.5, heads: 'end' };
  assert.deepEqual(shiftOf(duplicatePlacement(low, panes), low), [-10, -10]);
  // No room at all (the whole pane): the item itself, where it is.
  const whole = rect(paneAt(0, 0), paneAt(1, 1));
  assert.equal(duplicatePlacement(whole, panes), whole);
});

// ---- Time anchors: points not on a waveform follow the time axis -------------------------------

// A time pane whose first trace F1 has its own window (0..10 ms); C1 follows the timebase.
function timePane(o = {}) {
  return {
    ...pane,
    view: { tStart: 0, tEnd: 0.01 },
    traces: {
      F1: { center: 0, perDiv: 1, unit: 'V', color: '#1D966B', view: { tStart: 0, tEnd: 0.01 } },
      C1: { ...pane.traces.C1, view: { tStart: -0.1, tEnd: 0.1 } },
    },
    time: true, timebase: { tStart: -0.1, tEnd: 0.1 }, follows: 'F1', windows: { F1: { tStart: 0, tEnd: 0.01 } },
    ...o,
  };
}

test('time anchors: validated, kept exactly through serialize and load, labels stay pane anchors', () => {
  const items = [
    { id: 'r', kind: 'rect', from: timeAt(-0.0123456789012345, 0.15), to: timeAt(0.0049, 0.8, 0, 'F1'), fill: null },
    { id: 'a', kind: 'arrow', from: timeAt(1e-9, 0, 2), to: dataAt(0, 0), heads: 'end' },
    { id: 't', kind: 'text', at: timeAt(-5e-3, 1, 1, 'Zc1'), box: serialize(makeTextBox({ id: 't', text: 'x', x: 0, y: 0 })) },
    { id: 'e', kind: 'ellipse', from: timeAt(0, 0.5), to: paneAt(0.6, 0.7), fill: null },
  ];
  const model = createAnnotations(items);
  assert.deepEqual(model.get('r').from, timeAt(-0.0123456789012345, 0.15));
  assert.deepEqual(model.get('r').to, timeAt(0.0049, 0.8, 0, 'F1'));
  assert.deepEqual(Object.keys(model.get('r').from), ['space', 'pane', 'window', 't', 'y']);
  const text = JSON.stringify(model.serialize());
  const again = createAnnotations();
  again.load(JSON.parse(text));
  assert.equal(JSON.stringify(again.serialize()), text, 'a session keeps them exactly');
  // A missing window is the timebase; unknown fields are dropped.
  const loose = createAnnotations([{ kind: 'text', at: { space: 'time', pane: 0, t: 0.5, y: 0.5, x: 3, v: 1 }, box: items[2].box }]);
  assert.deepEqual(loose.list()[0].at, timeAt(0.5, 0.5));
  // Refused: no finite time, a height outside the pane, a window that is no trace name, other spaces.
  for (const at of [timeAt(NaN, 0.5), timeAt(Infinity, 0.5), timeAt('0.1', 0.5), timeAt(0, 1.0000001), timeAt(0, -1e-9),
    timeAt(0, '0.5'), timeAt(0, 0.5, 0, ''), timeAt(0, 0.5, 0, ' '), timeAt(0, 0.5, 0, 5), timeAt(0, 0.5, 0, {}),
    timeAt(0, 0.5, -1), { ...timeAt(0, 0.5), space: 'Time' }]) {
    assertTypeError(() => createAnnotations([{ kind: 'arrow', from: at, to: paneAt(0, 0) }]));
  }
  // Trace labels and division labels keep pane anchors.
  assertTypeError(() => createAnnotations([{ kind: 'scopelabel', pane: 0, trace: 'C1', t: null, text: '', at: timeAt(0, 0) }]));
  assertTypeError(() => createAnnotations([{ kind: 'divlabel', pane: 0, axis: 'x', trace: null, text: null, at: timeAt(0, 0) }]));
  // Prototype names are plain names: kept, and they follow the timebase (below).
  assert.equal(createAnnotations([{ kind: 'text', at: timeAt(0, 0, 0, '__proto__'), box: items[2].box }]).list()[0].at.window, '__proto__');
});

test('time anchors: placed in the own window of the trace they follow, else the timebase; XY and 3D panes have none', () => {
  const p = timePane();
  // Timebase -0.1..0.1 s over 1000 px from x = 10; F1's own window 0..10 ms.
  assert.deepEqual(anchorToPoint(timeAt(0, 0.5), p), { x: 510, y: 420 });
  assert.deepEqual(anchorToPoint(timeAt(0.005, 0.25, 0, 'F1'), p), { x: 510, y: 220 });
  assert.deepEqual(anchorToPoint(timeAt(0.0025, 0, 0, 'F1'), p), { x: 260, y: 20 });
  // A trace with no own window (any more), no such trace, a prototype name: the timebase.
  for (const name of ['C1', 'C9', '__proto__', 'toString', 'constructor']) {
    assert.deepEqual(anchorToPoint(timeAt(0, 0.5, 0, name), p), { x: 510, y: 420 }, name);
    assert.deepEqual(anchorWindow(p, name), p.timebase, name);
  }
  assert.deepEqual(anchorWindow(p, 'F1'), { tStart: 0, tEnd: 0.01 });
  assert.deepEqual(anchorWindow(p, null), p.timebase);
  // The trace still has its own window when it is in another pane or off (pane.windows has them all).
  assert.deepEqual(anchorToPoint(timeAt(0.005, 0.5, 0, 'F1'), timePane({ traces: {} })), { x: 510, y: 420 });
  // Points may lie outside the pane (they are clipped like data anchors).
  assert.deepEqual(anchorToPoint(timeAt(0.3, 0.5), p), { x: 2010, y: 420 });
  // A host that gives only view (the demo): the timebase is the view.
  assert.deepEqual(anchorToPoint(timeAt(0, 0.5), pane), { x: 510, y: 420 });
  assert.deepEqual(anchorToPoint(timeAt(0, 0.5, 0, 'F1'), pane), { x: 510, y: 420 });
  // XY and 3D panes: no time axis, the point is not drawn there, and none is made there.
  const xy = timePane({ time: false, traces: {} });
  assert.equal(hasTimeAxis(xy), false);
  assert.equal(hasTimeAxis(p), true);
  assert.equal(hasTimeAxis(pane), true, 'no time field: a time pane');
  assert.equal(anchorToPoint(timeAt(0, 0.5), xy), null);
  assert.equal(pointToAnchor({ x: 510, y: 420 }, xy, 'time', null), null);
  assert.equal(timeAnchorAt({ x: 510, y: 420 }, xy, null), null);
  assert.equal(anchorToPoint(timeAt(0, 0.5, 1), p), null, 'another pane');
  // pointToAnchor inverts it, in either window.
  const back = pointToAnchor({ x: 760, y: 620 }, { ...p, index: 2 }, 'time', 'F1');
  assert.deepEqual(Object.keys(back), ['space', 'pane', 'window', 't', 'y']);
  assert.equal(back.pane, 2);
  assert.equal(back.window, 'F1');
  assert.close(back.t, 0.0075, 1e-12);
  assert.close(back.y, 0.75, 1e-12);
  assert.close(pointToAnchor({ x: 760, y: 620 }, p, 'time', null).t, 0.05, 1e-12);
  // Zoom and pan of the timebase move and stretch them; F1's points stay with F1's window.
  const rect = { kind: 'rect', from: timeAt(-0.05, 0.2), to: timeAt(0.05, 0.8) };
  const xs = (q) => [anchorToPoint(rect.from, q).x, anchorToPoint(rect.to, q).x].map((x) => Math.round(x * 1e6) / 1e6);
  assert.deepEqual(xs(p), [260, 760]);
  assert.deepEqual(xs(timePane({ timebase: { tStart: -0.05, tEnd: 0.05 } })), [10, 1010], 'zoomed in twice');
  assert.deepEqual(xs(timePane({ timebase: { tStart: 0, tEnd: 0.2 } })), [-240, 260], 'panned');
  assert.deepEqual(anchorToPoint(timeAt(0.005, 0.5, 0, 'F1'), timePane({ timebase: { tStart: 0, tEnd: 0.2 } })), { x: 510, y: 420 });
});

test('paneFollows: a point placed now follows the own window of the pane\'s first trace, else the timebase', () => {
  assert.equal(paneFollows(timePane()), 'F1');
  assert.equal(paneFollows(timePane({ follows: null })), null);
  assert.equal(paneFollows(timePane({ follows: 'C1' })), null, 'no own window: the timebase');
  assert.equal(paneFollows(timePane({ follows: '__proto__' })), null);
  assert.equal(paneFollows(timePane({ follows: 'F1', windows: { F1: { tStart: 1, tEnd: 1 } } })), null, 'an empty window');
  assert.equal(paneFollows(pane), null);
  assert.equal(paneFollows(undefined), null);
});

test('freeAnchorAt and anchored: off the waveform, a time anchor in a time pane, a pane anchor in an XY or 3D pane', () => {
  const p = timePane();
  // C1 is a flat line at 0 V (the pane's middle); F1 has no samples here.
  const valueAt = (trace) => (trace === 'C1' ? 0 : null);
  assert.deepEqual(freeAnchorAt({ x: 760, y: 220 }, p), timeAt(0.0075, 0.25, 0, 'F1'));
  assertNear(freeAnchorAt({ x: 760, y: 220 }, timePane({ follows: null })), timeAt(0.05, 0.25), 'timebase');
  assert.deepEqual(freeAnchorAt({ x: 760, y: 220 }, timePane({ time: false, traces: {} })), paneAt(0.25 * 3, 0.25));
  // Within 12 px of a waveform: on it (data); farther: on the time axis.
  const near = anchored({ x: 760, y: 430 }, p, valueAt);
  assert.equal(near.space, 'data');
  assert.equal(near.trace, 'C1');
  assert.deepEqual(anchored({ x: 760, y: 120 }, p, valueAt), timeAt(0.0075, 0.125, 0, 'F1'));
  // The pointer outside the pane is kept inside it (height and time).
  const out = anchored({ x: 2000, y: 2000 }, timePane({ follows: null }), () => null);
  assert.deepEqual(out, timeAt(0.1, 1));
  assert.deepEqual(anchored({ x: 760, y: 120 }, timePane({ time: false, traces: {} }), valueAt), paneAt(0.75, 0.125));
  // Clamped helpers: a pane anchor in 0..1, a time anchor clamped in height only.
  assert.deepEqual(paneAnchorAt({ x: -90, y: 920 }, p), paneAt(0, 1));
  assertNear(timeAnchorAt({ x: -90, y: 920 }, p, null), timeAt(-0.12, 1), 'time anchor');
});

test('moveItem: time anchors stay inside their pane like pane anchors; one zoomed out of it moves freely up to the far edge', () => {
  const panes = new Map([[0, timePane({ follows: null })]]);
  const box = { kind: 'rect', from: timeAt(-0.05, 0.2), to: timeAt(0.05, 0.8), color: '#212121', width: 1.5, fill: null };
  // 260..760 px wide, 180..660 px high: moved freely inside the pane, kept of their kind.
  const moved = moveItem(box, 100, -40, panes);
  assertNear(moved.from, timeAt(-0.03, 0.15), 'from');
  assertNear(moved.to, timeAt(0.07, 0.75), 'to');
  // Not past the pane's edges (one shared offset): 250 px to the right edge, 160 px to the top.
  const far = moveItem(box, 400, -400, panes);
  assertNear(far.to, timeAt(0.1, 0.6), 'right edge');
  assertNear(far.from, timeAt(0, 0), 'top edge');
  // Zoomed in so that the right end is out of the pane (x = 1510 px): the end inside the pane
  // (x = 260 px) sets the limits, 250 px to the left edge and 750 px to the right edge.
  const zoomed = new Map([[0, timePane({ follows: null, timebase: { tStart: -0.05, tEnd: 0.05 } })]]);
  assert.close(anchorToPoint(box.to, zoomed.get(0)).x, 1010, 1e-9);
  const wide = { ...box, from: timeAt(-0.025, 0.2), to: timeAt(0.1, 0.8) };
  assert.close(anchorToPoint(wide.to, zoomed.get(0)).x, 1510, 1e-9);
  assertNear(moveItem(wide, 50, 0, zoomed).to, timeAt(0.105, 0.8), 'farther out');
  assertNear(moveItem(wide, -50, 0, zoomed).to, timeAt(0.095, 0.8), 'back in');
  assertNear(moveItem(wide, -400, 0, zoomed).from, timeAt(-0.05, 0.2), 'left edge');
  const right = moveItem(wide, 900, 0, zoomed);
  assertNear(right.from, timeAt(0.05, 0.2), 'right edge');
  assertNear(right.to, timeAt(0.175, 0.8), 'right edge, the other end');
  // Wider than the pane (-90..1510 px): it moves sideways and up or down, but not out of the pane
  // altogether (an end stops at the far edge).
  const wider = { ...wide, from: timeAt(-0.06, 0.2) };
  assert.close(anchorToPoint(wider.from, zoomed.get(0)).x, -90, 1e-9);
  const nudged = moveItem(wider, 120, 40, zoomed);
  assertNear(nudged.from, timeAt(-0.048, 0.25), 'nudged from');
  assertNear(nudged.to, timeAt(0.112, 0.85), 'nudged to');
  assertNear(moveItem(wider, 2000, 0, zoomed).from, timeAt(0.05, 0.2), 'not past the right edge');
  assertNear(moveItem(wider, -2000, 0, zoomed).to, timeAt(-0.05, 0.8), 'not past the left edge');
  assertNear(moveItem(wider, 0, -400, zoomed).from, timeAt(-0.06, 0), 'height: inside the pane');
  // All of it out on one side (a text box whose corner is left of the pane, a shape out of view):
  // back towards the pane and up or down, not farther out.
  const text = { kind: 'text', at: timeAt(-0.06, 0.5), box: {} };                // x = -90 px
  assert.equal(moveItem(text, -50, 0, zoomed), text, 'not farther out');
  assertNear(moveItem(text, -50, 40, zoomed).at, timeAt(-0.06, 0.55), 'up or down');
  assertNear(moveItem(text, 50, 0, zoomed).at, timeAt(-0.055, 0.5), 'back in');
  assertNear(moveItem(text, 5000, 0, zoomed).at, timeAt(0.05, 0.5), 'up to the far edge');
  const away = { ...box, from: timeAt(0.06, 0.2), to: timeAt(0.08, 0.8) };       // 1110..1310 px
  assert.equal(moveItem(away, 50, 0, zoomed), away, 'out of view: not farther out');
  assertNear(moveItem(away, -150, 0, zoomed).from, timeAt(0.045, 0.2), 'out of view: back in');
  // A text box on the time axis, and one on F1's window, keep their windows.
  assert.deepEqual(moveItem({ kind: 'text', at: timeAt(0.005, 0.5, 0, 'F1'), box: {} }, 250, 0, new Map([[0, timePane()]])).at,
    timeAt(0.0075, 0.5, 0, 'F1'));
  // Not shown (an XY pane): not moved.
  const hidden = new Map([[0, timePane({ time: false, traces: {} })]]);
  assert.equal(moveItem(box, 10, 10, hidden), box);
});

test('Shift line ends from a time anchor: on the time axis in the same window, so level lines stay level', () => {
  const panes = gridPanes();
  // gridPanes' panes have no follows: they follow the timebase (their view, -1..1 s).
  const fixed = timeAt(0, 0.625);                                         // (100, 100) in pane 0
  assert.deepEqual(anchorToPoint(fixed, panes.get(0)), { x: 100, y: 100 });
  assertNear(angledAnchor(fixed, { x: 180, y: 112 }, panes), timeAt(0.8, 0.625), 'level');
  assertNear(angledAnchor(fixed, { x: 108, y: 30 }, panes), timeAt(0, 0.1875), 'upright');
  // The fixed end follows F1's own window: so does the other end in the same pane.
  // (A time anchor is drawn only in a pane that shows its window: pane 0 shows C1 on the timebase
  // and F1, pane 1 only F2, which pane 1 follows.)
  const owns = { F1: { tStart: 0, tEnd: 2 }, F2: { tStart: 0, tEnd: 2 } };
  const own = new Map([...panes].map(([i, q]) => [i, { ...q, windows: owns, follows: i === 1 ? 'F2' : null }]));
  own.get(0).traces = { C1: own.get(0).traces.C1, F1: own.get(0).traces.C1 };
  own.get(1).traces = { F2: own.get(0).traces.C1 };
  assertNear(angledAnchor(timeAt(1, 0.625, 0, 'F1'), { x: 180, y: 112 }, own), timeAt(1.8, 0.625, 0, 'F1'), 'F1 window');
  // Into another time pane: that pane's window (here F2's, which pane 1 follows).
  assertNear(angledAnchor(timeAt(0, 0.625), { x: 258, y: 100 }, own), timeAt(0.5, 0.625, 1, 'F2'), 'other pane');
  // Between the panes: cut back to the fixed end's pane, still on its time axis.
  assertNear(angledAnchor(fixed, { x: 204, y: 103 }, panes), timeAt(1, 0.625), 'cut back');
  // Into an XY pane: fixed in that pane.
  panes.set(1, { ...panes.get(1), time: false, traces: {} });
  assertNear(angledAnchor(fixed, { x: 258, y: 100 }, panes), paneAt(0.25, 0.625, 1), 'XY pane');
  // A pane anchor (saved by an older version) keeps pane anchors.
  assert.deepEqual(angledAnchor(paneAt(0.5, 0.625), { x: 180, y: 112 }, gridPanes()), paneAt(0.9, 0.625));
});

test('squareCorner and Duplicate keep time anchors of their window', () => {
  const panes = new Map([[0, timePane({ follows: null })]]);
  // From (260, 180) towards (400, 250): a 140 px square on the time axis.
  const corner = squareCorner(timeAt(-0.05, 0.2), { x: 400, y: 250 }, panes);
  assertNear(corner, timeAt(-0.022, 0.375), 'corner');
  // From a pane anchor (an older item): a pane anchor; from F1's window: F1's window.
  assert.equal(squareCorner(paneAt(0.25, 0.2), { x: 400, y: 250 }, panes).space, 'pane');
  assert.equal(squareCorner(timeAt(0.0025, 0.2, 0, 'F1'), { x: 400, y: 250 }, new Map([[0, timePane()]])).window, 'F1');
  // Duplicate: 10 px down and to the right, as time anchors of the same window.
  const box = { kind: 'rect', from: timeAt(-0.05, 0.2), to: timeAt(0.05, 0.8), color: '#212121', width: 1.5, fill: null };
  const copy = duplicatePlacement(box, panes);
  assertNear(copy.from, timeAt(-0.048, 0.2125), 'copy from');
  assertNear(copy.to, timeAt(0.052, 0.8125), 'copy to');
  // At the bottom-right corner of the pane: up and to the left.
  const corner2 = { ...box, to: timeAt(0.1, 1) };
  assertNear(duplicatePlacement(corner2, panes).to, timeAt(0.098, 0.9875), 'up-left');
  // Zoomed in: an end out of the pane may stay out; the ends inside decide (10 px = 1 ms).
  const zoomed = new Map([[0, timePane({ follows: null, timebase: { tStart: -0.05, tEnd: 0.05 } })]]);
  const partly = { ...box, from: timeAt(-0.025, 0.2), to: timeAt(0.1, 0.8) };   // 260..1510 px
  assertNear(duplicatePlacement(partly, zoomed).from, timeAt(-0.024, 0.2125), 'partly out: down-right');
  const wider = { ...partly, from: timeAt(-0.06, 0.2) };                         // -90..1510 px
  assertNear(duplicatePlacement(wider, zoomed).from, timeAt(-0.059, 0.2125), 'wider: down-right');
  // Out on the left, the right end 5 px from the right edge: up-left.
  const nearRight = { ...wider, to: timeAt(0.0495, 0.8) };                       // -90..1005 px
  assertNear(duplicatePlacement(nearRight, zoomed).to, timeAt(0.0485, 0.7875), 'up-left');
});

test('resizedAnchor: a handle dropped off the waveform keeps the kind and window of the shape\'s other points', () => {
  // The pane follows the timebase now; the shape was drawn when it followed F1's window (0..10 ms).
  const p = timePane({ follows: null });
  const none = () => null;
  const valueAt = (trace) => (trace === 'C1' ? 0 : null);   // C1: a flat line at y = 420 px
  const f1 = (t, y) => timeAt(t, y, 0, 'F1');
  assertNear(anchored({ x: 760, y: 220 }, p, none), timeAt(0.05, 0.25), 'a new point: the timebase');
  assertNear(resizedAnchor({ x: 760, y: 220 }, p, f1(0.0025, 0.2), f1(0.005, 0.5), none), f1(0.0075, 0.25), 'F1');
  // The fixed end on a waveform: the dragged end's own kind and window.
  assertNear(resizedAnchor({ x: 760, y: 220 }, p, dataAt(0, 0), f1(0.005, 0.5), none), f1(0.0075, 0.25), 'dragged end');
  // An older shape's pane anchors stay pane anchors (fixed on screen), in any pane.
  assert.deepEqual(resizedAnchor({ x: 760, y: 220 }, p, paneAt(0.25, 0.2), paneAt(0.5, 0.5), none), paneAt(0.75, 0.25));
  assert.deepEqual(resizedAnchor({ x: 760, y: 220 }, timePane({ index: 1 }), paneAt(0.25, 0.2), timeAt(0, 0.5), none),
    paneAt(0.75, 0.25, 1));
  // Within 12 px of a waveform: on it.
  const snapped = resizedAnchor({ x: 760, y: 430 }, p, f1(0.0025, 0.2), f1(0.005, 0.5), valueAt);
  assert.equal(snapped.space, 'data');
  assert.equal(snapped.trace, 'C1');
  // Both ends on waveforms: as a new point.
  assertNear(resizedAnchor({ x: 760, y: 220 }, p, dataAt(0, 0), dataAt(0.01, 0), none), timeAt(0.05, 0.25), 'new point');
  // Into another pane: that pane's window (or, an XY or 3D pane, fixed there).
  assertNear(resizedAnchor({ x: 760, y: 220 }, timePane({ index: 1, follows: null }), f1(0.0025, 0.2), f1(0.005, 0.5), none),
    timeAt(0.05, 0.25, 1), 'other pane');
  assert.deepEqual(resizedAnchor({ x: 760, y: 220 }, timePane({ index: 1, time: false, traces: {} }), f1(0.0025, 0.2),
    f1(0.005, 0.5), none), paneAt(0.75, 0.25, 1));
  // The pointer outside the pane: kept inside it.
  assertNear(resizedAnchor({ x: 2000, y: 2000 }, p, f1(0.0025, 0.2), f1(0.005, 0.5), none), f1(0.01, 1), 'outside');
});

test('visibleBounds: the part of a selection its panes show', () => {
  const a = { rect: { x: 0, y: 0, w: 100, h: 100 } };
  const b = { rect: { x: 110, y: 0, w: 100, h: 100 } };
  // Zoomed wider than its pane: only the part inside it.
  assert.deepEqual(visibleBounds({ x: -500, y: 40, w: 2000, h: 20 }, [a]), { x: 0, y: 40, w: 100, h: 20 });
  assert.deepEqual(visibleBounds({ x: 20, y: 30, w: 10, h: 10 }, [a]), { x: 20, y: 30, w: 10, h: 10 });
  // Out of view: none of it.
  assert.equal(visibleBounds({ x: 101, y: 40, w: 50, h: 20 }, [a]), null);
  assert.equal(visibleBounds({ x: 20, y: -30, w: 10, h: 20 }, [a]), null);
  // A level or upright line (no height or width) still shows.
  assert.deepEqual(visibleBounds({ x: 20, y: 50, w: 200, h: 0 }, [a]), { x: 20, y: 50, w: 80, h: 0 });
  // An arrow from one pane into another: around its parts in both.
  assert.deepEqual(visibleBounds({ x: 50, y: 40, w: 100, h: 20 }, [a, b]), { x: 50, y: 40, w: 100, h: 20 });
  assert.deepEqual(visibleBounds({ x: 120, y: 40, w: 500, h: 20 }, [a, b]), { x: 120, y: 40, w: 90, h: 20 });
  assert.equal(visibleBounds({ x: 101, y: 40, w: 8, h: 20 }, [a, b]), null, 'between the panes');
});

test('followedWindow: points placed in a pane follow the timebase unless every trace there has its own window', () => {
  const own = new Set(['F1', 'F2', 'Zc1']);
  const hasOwn = (name) => own.has(name);
  assert.equal(followedWindow([], hasOwn), null, 'no trace: the timebase');
  assert.equal(followedWindow(['C1'], hasOwn), null);
  assert.equal(followedWindow(['F1'], hasOwn), 'F1');
  assert.equal(followedWindow(['F2', 'F1'], hasOwn), 'F2', 'all own: the first one');
  // A trace that follows the timebase there (a copy of C1, C1 itself), first or not: the timebase.
  assert.equal(followedWindow(['F1', 'Zc2'], hasOwn), null);
  assert.equal(followedWindow(['C1', 'F1'], hasOwn), null);
  assert.equal(followedWindow(['__proto__'], hasOwn), null);
});

test('Delete zoom in a smaller layout: the points follow the window of the traces their pane gets back', () => {
  // Quattro with C1, C2, F1 (own window). Zc1 (own window) made in pane 3, F1 dragged there; a
  // rectangle in empty space of pane 3 follows Zc1. Zc1 deleted in Quattro or in 1x1 (pane 3 set
  // aside): as scope.js deleteZoom works out the window pane 3 follows once Zc1 is gone.
  const names = ['C1', 'C2', 'F1', 'Zc1'];
  const on = { C1: true, C2: true, F1: true, Zc1: true };
  const chosen = { C1: 0, C2: 1, F1: 3, Zc1: 3 };
  const quattro = { C1: 0, C2: 1, F1: 3, Zc1: 3 };
  const single = reassignPanes(wantedPanes(quattro, chosen), 1);
  const own = new Set(['F1', 'Zc1']);
  const follows = (paneOf, count) => followedWindow(
    timePaneTraces(names, on, paneOf, chosen, 3, count).filter((m) => m !== 'Zc1'), (n) => own.has(n));
  assert.equal(follows(quattro, 4), 'F1');
  assert.equal(follows(single, 1), 'F1', 'set aside: the traces that come back to it');
  // The rectangle follows F1 from then on, wherever the delete was done.
  const zc = { tStart: 0, tEnd: 0.01 };
  const f1 = { tStart: -0.005, tEnd: 0.045 };
  const rect = { id: 'r', kind: 'rect', from: timeAt(0.0065, 0.4, 3, 'Zc1'), to: timeAt(0.0125, 0.6, 3, 'Zc1'), fill: null };
  const patch = (count, paneOf) => detachTraceEdits([rect], 'Zc1',
    { window: zc, panes: new Map([[3, { window: follows(paneOf, count), view: f1 }]]) })[0].patch;
  assert.deepEqual(patch(1, single), patch(4, quattro));
  assert.equal(patch(1, single).from.window, 'F1');
});

test('followTraces: time anchors go along with a trace that moved to another pane, like pane anchors', () => {
  const panes = (paneOf) => new Map([0, 1].map((index) => [index, {
    index, rect: { x: 0, y: 300 * index, w: 400, h: 300 }, view: { tStart: 0, tEnd: 1 },
    traces: Object.fromEntries(Object.entries(paneOf).filter(([, p]) => p === index)
      .map(([n]) => [n, { center: 0, perDiv: 1, unit: 'V', color: '#000000' }])),
  }]));
  const item = { id: 'a', kind: 'arrow', from: { space: 'data', pane: 1, trace: 'C4', t: 0.5, v: 1 },
    to: timeAt(0.25, 0.3, 1, 'F1'), color: '#212121', width: 1.5, heads: 'end' };
  assert.deepEqual(followTraces(item, panes({ C4: 0 })).to, timeAt(0.25, 0.3, 0, 'F1'));
  assert.equal(followTraces(item, panes({ C4: 1 })), item);
  // Only time anchors: they keep their pane (layout changes keep pane indices).
  const free = { id: 'f', kind: 'rect', from: timeAt(0.1, 0.1, 1), to: timeAt(0.3, 0.3, 1), color: '#212121', width: 1.5, fill: null };
  assert.equal(followTraces(free, panes({ C4: 0 })), free);
});

test('detachTraceEdits: points on the trace or its window stay where they are and follow their pane\'s window', () => {
  const window = { tStart: 0, tEnd: 0.01 };     // Zc1's own window
  const frame = { center: 0, perDiv: 2 };
  // Once Zc1 is gone: pane 1 follows the timebase, pane 2 F1's window; pane 3 is an XY pane.
  const follow = new Map([[0, { window: null, view: { tStart: -0.1, tEnd: 0.1 } }],
    [1, { window: null, view: { tStart: -0.1, tEnd: 0.1 } }], [2, { window: 'F1', view: { tStart: 0, tEnd: 0.02 } }]]);
  const on = (t, v, p = 1) => ({ space: 'data', pane: p, trace: 'Zc1', t, v });
  const items = [
    { id: 'scope-label-Zc1', kind: 'scopelabel', pane: 1, trace: 'Zc1', t: 0, text: '', at: paneAt(0, 0, 1) },
    { id: 'a', kind: 'arrow', from: on(0.0025, 2), to: timeAt(0.005, 0.3, 1, 'Zc1'), heads: 'end' },
    { id: 'r', kind: 'rect', from: on(-0.01, 100, 2), to: timeAt(0.005, 0.3, 2, 'Zc1'), fill: null },
    { id: 'x', kind: 'arrow', from: on(0.005, 2, 3), to: timeAt(0.005, 0.25, 3, 'Zc1'), heads: 'end' },
    { id: 'k', kind: 'rect', from: timeAt(0.005, 0.3, 1), to: timeAt(0.005, 0.3, 1, 'F1'), fill: null },
  ];
  const edits = detachTraceEdits(items, 'Zc1', { window, frame, panes: follow });
  assert.deepEqual(edits.map((e) => e.remove ?? e.id), ['scope-label-Zc1', 'a', 'r', 'x']);
  const patch = Object.fromEntries(edits.filter((e) => e.id).map((e) => [e.id, e.patch]));
  // x = 0.25 of Zc1's window, y from its frame: the same place in the timebase.
  assertNear(patch.a.from, timeAt(-0.05, 0.375, 1), 'a.from');
  assertNear(patch.a.to, timeAt(0, 0.3, 1), 'a.to');
  // Outside Zc1's window (x = -1) and above the pane: kept outside in time (clipped), at the top.
  assertNear(patch.r.from, timeAt(-0.02, 0, 2, 'F1'), 'r.from');
  assertNear(patch.r.to, timeAt(0.01, 0.3, 2, 'F1'), 'r.to');
  // A pane with no window given: fixed in the pane, as before.
  assert.deepEqual(patch.x, { from: paneAt(0.5, 0.375, 3), to: paneAt(0.5, 0.25, 3) });
  // The scope gives one for every pane: an XY or 3D pane, or one the layout set aside, gets that of
  // the traces it shows as a time pane (here the timebase); there they stay on the time axis
  // (hidden until it is a time pane of the layout again).
  const every = new Map([...follow, [3, { window: null, view: { tStart: -0.1, tEnd: 0.1 } }]]);
  const xy = detachTraceEdits([items[3]], 'Zc1', { window, frame, panes: every })[0].patch;
  assertNear(xy.from, timeAt(0, 0.375, 3), 'XY from');
  assertNear(xy.to, timeAt(0, 0.25, 3), 'XY to');
  // On screen: the same place before (Zc1's window) and after (the pane's).
  const before = { ...timePane({ index: 1, follows: 'Zc1', windows: { Zc1: window } }),
    traces: { Zc1: { center: 0, perDiv: 2, unit: 'V', color: '#000000', view: window } } };
  const after = timePane({ index: 1, follows: null, windows: {}, traces: {} });
  for (const key of ['from', 'to']) {
    const a = anchorToPoint(items[1][key], before);
    const b = anchorToPoint(patch.a[key], after);
    assert.ok(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6, `${key} ${JSON.stringify([a, b])}`);
  }
  // The edits apply (the list accepts them); nothing names Zc1 any more.
  const list = createAnnotations(items.filter((item) => item.kind !== 'scopelabel'));
  for (const edit of detachTraceEdits(list.list(), 'Zc1', { window, frame, panes: follow })) list.update(edit.id, edit.patch);
  assert.equal(annotationTraces(list.list()).has('Zc1'), false);
  assert.deepEqual([...annotationTraces(list.list())], ['F1']);
  // Without the panes' windows (older callers): pane anchors, clamped to the pane.
  assert.deepEqual(detachTraceEdits([items[1]], 'Zc1', { window, frame }),
    [{ id: 'a', patch: { from: paneAt(0.25, 0.375, 1), to: paneAt(0.5, 0.3, 1) } }]);
  // A time that does not fit a number is kept inside the window.
  const huge = detachTraceEdits([{ id: 'h', kind: 'text', at: on(1e308, 0), box: {} }], 'Zc1',
    { window: { tStart: -1e-300, tEnd: 1e-300 }, frame, panes: follow });
  assertNear(huge[0].patch.at, timeAt(0.1, 0.5, 1), 'huge');
});

test('annotationTraces and mergeSessionAnnotations: time anchors name the window they follow', () => {
  const items = [{ id: 'a', kind: 'arrow', from: timeAt(0, 0, 0, 'Zc3'), to: timeAt(0, 0), heads: 'end' }];
  assert.deepEqual([...annotationTraces(items)], ['Zc3']);
  // Another file's session: a time anchor on a trace this file lacks stays (it follows the timebase).
  assert.deepEqual(mergeSessionAnnotations([], items, ['C1']), items);
});

test('Session Fc filtering detaches division labels and clears leaders in obsolete units', () => {
  const items = [
    { id: 'division', kind: 'divlabel', trace: 'Zc1' },
    { id: 'scope', kind: 'scopelabel', trace: 'Fc2', t: 3 },
    { id: 'skipped', kind: 'scopelabel', trace: 'Fc1', t: 0 },
    { id: 'arrow', kind: 'arrow', from: { space: 'time', window: 'Zc1' } },
  ];
  const skipped = new Set(['Fc1', 'Zc1']);
  const wrongAxis = new Set(['Fc2']);
  const merged = mergeSessionAnnotations([], items, ['Fc2'], undefined, (n) => skipped.has(n) || wrongAxis.has(n),
    { skipped, wrongAxis });
  assert.deepEqual(merged, [{ ...items[0], trace: null }, { ...items[1], t: null }]);
});

test('mergeSessionAnnotations: items placed in another horizontal unit than this file draws them in go', () => {
  const rect = (id, from, to) => ({ id, kind: 'rect', from, to, fill: null });
  const items = [
    rect('hz', timeAt(7500, 0.2, 1, 'F2'), timeAt(15000, 0.4, 1, 'F2')),       // F2's Hz window
    rect('s', timeAt(0.0025, 0.2, 2, 'F1'), timeAt(0.01, 0.4, 2, 'F1')),      // F1's seconds window
    rect('base', timeAt(0.01, 0.2), timeAt(0.02, 0.4)),                       // the timebase
    { id: 'peak', kind: 'arrow', from: timeAt(5000, 0.1, 1, 'F2'), to: { ...dataAt(10000, 0.5, 'F2'), pane: 1 }, heads: 'end' },
    rect('zoom', timeAt(13500, 0.2, 3, 'Zc1'), timeAt(15500, 0.4, 3, 'Zc1')), // a zoom trace of F2
  ];
  // As zoom.js unitMoved says: here F2 is in seconds and F1 in Hz (same names, other traces).
  const moved = (name) => name === 'F2' || name === 'F1' || name === 'Zc1';
  assert.deepEqual(mergeSessionAnnotations([], items, ['C1', 'F1', 'F2'], undefined, moved).map((item) => item.id), ['base']);
  // Only F2's unit differs: F1's window and the timebase stay.
  assert.deepEqual(mergeSessionAnnotations([], items, ['C1', 'F1', 'F2'], undefined, (n) => n === 'F2').map((item) => item.id),
    ['s', 'base', 'zoom']);
  // Without the predicate (default): only traces the file lacks count, as before.
  assert.deepEqual(mergeSessionAnnotations([], items, ['C1', 'F1', 'F2']).map((item) => item.id), ['hz', 's', 'base', 'peak', 'zoom']);
});

test('showsWindow: a time anchor is drawn only in a pane that shows the window it follows', () => {
  const trace = { center: 0, perDiv: 1, unit: 'V', color: '#000000' };
  const windows = { F1: { tStart: 0, tEnd: 0.01 }, F2: { tStart: 0, tEnd: 50000 } };
  const pane = (...names) => ({ index: 0, rect: { x: 0, y: 0, w: 100, h: 80 }, view: { tStart: -1, tEnd: 1 },
    timebase: { tStart: -1, tEnd: 1 }, windows, traces: Object.fromEntries(names.map((n) => [n, trace])) });
  assert.equal(showsWindow(pane('C1'), null), true);
  assert.equal(showsWindow(pane('F2'), null), false, 'an FFT alone: no timebase there');
  assert.equal(showsWindow(pane('F2', 'C1'), null), true);
  assert.equal(showsWindow(pane('F2'), 'F2'), true);
  assert.equal(showsWindow(pane('C2'), 'F2'), false, 'F2 moved to another pane');
  assert.equal(showsWindow(pane('F1', 'F2'), 'F1'), true);
  assert.equal(showsWindow(pane(), 'F2'), true, 'a pane without traces shows any');
  assert.equal(showsWindow(pane('C2'), 'F9'), true, 'no such window: the timebase');
  assert.equal(showsWindow({ index: 0, traces: { C1: trace } }, 'F1'), true, 'no windows given: all follow the timebase');
  // The host's follows (from every trace the pane shows, also one not drawn yet) has the last word.
  assert.equal(showsWindow({ ...pane('F2'), follows: null }, null), true, 'a trace there follows the timebase');
  assert.equal(showsWindow({ ...pane('F1'), follows: 'F2' }, 'F2'), true);
  // anchorToPoint: hidden where not shown.
  assert.equal(anchorToPoint(timeAt(0, 0.5), pane('F2')), null);
  assert.equal(anchorToPoint(timeAt(10000, 0.5, 0, 'F2'), pane('C2')), null);
  assert.deepEqual(anchorToPoint(timeAt(10000, 0.5, 0, 'F2'), pane('F2')), { x: 20, y: 40 });
});

test('followTraces: a time anchor following a trace\'s window goes with that trace to its new pane', () => {
  const trace = { center: 0, perDiv: 1, unit: 'V', color: '#000000' };
  const windows = { F2: { tStart: 0, tEnd: 50000 } };
  const panes = (paneOf) => new Map([0, 1, 2, 3].map((index) => [index, {
    index, rect: { x: 0, y: 100 * index, w: 400, h: 100 }, view: { tStart: 0, tEnd: 1 }, windows,
    traces: Object.fromEntries(Object.entries(paneOf).filter(([, p]) => p === index).map(([n]) => [n, trace])),
  }]));
  // Drawn in the empty space of F2's pane (1); a rectangle in C2's pane (3), on the timebase.
  const onF2 = { id: 'a', kind: 'rect', from: timeAt(7500, 0.2, 1, 'F2'), to: timeAt(15000, 0.4, 1, 'F2'), fill: null };
  const onBase = { id: 'b', kind: 'rect', from: timeAt(0.01, 0.2, 3), to: timeAt(0.02, 0.4, 3), fill: null };
  // F2 and C2 swap panes: F2's rectangle goes to pane 3 with F2; the other stays in pane 3, where
  // it is not drawn while that pane shows only F2.
  const swapped = panes({ C1: 0, C2: 1, F1: 2, F2: 3 });
  const moved = followTraces(onF2, swapped);
  assert.deepEqual([moved.from, moved.to], [timeAt(7500, 0.2, 3, 'F2'), timeAt(15000, 0.4, 3, 'F2')]);
  assert.deepEqual(anchorToPoint(moved.from, swapped.get(3)), { x: 60, y: 320 });
  assert.equal(followTraces(onBase, swapped), onBase);
  assert.equal(anchorToPoint(onBase.from, swapped.get(3)), null);
  // Not moved while F2 is in its pane, nor while it is off (shown nowhere).
  assert.equal(followTraces(onF2, panes({ C1: 0, F2: 1, C2: 3 })), onF2);
  assert.equal(followTraces(onF2, panes({ C1: 0, C2: 3 })), onF2);
  // An arrow from F2's empty space to C1's waveform, both in pane 1 (1x1): the point on F2's window
  // goes with F2, the one on C1 with C1.
  const both = { id: 'c', kind: 'arrow', from: timeAt(5000, 0.1, 1, 'F2'), to: { ...dataAt(0.5, 0, 'C1'), pane: 1 }, heads: 'end' };
  const split = followTraces(both, panes({ C1: 0, F2: 2 }));
  assert.deepEqual([split.from.pane, split.to.pane], [2, 0]);
});

// A Quattro notebook as the scope view describes it: C1 and C2 follow the timebase, F1 (a zoom of 4)
// and F2 (an FFT, in Hz) have own windows. 1x1 shows all four in pane 0; Original one per pane.
function quattro(paneOf) {
  const timebase = { tStart: -0.1, tEnd: 0.1 };
  const windows = { F1: { tStart: -0.005, tEnd: 0.045 }, F2: { tStart: 0, tEnd: 50000 } };
  const indices = [...new Set(Object.values(paneOf))].sort();
  return new Map(indices.map((index) => {
    const inPane = Object.keys(paneOf).filter((n) => paneOf[n] === index);
    const traces = Object.fromEntries(inPane.map((n) => [n,
      { center: 0, perDiv: 1, unit: 'V', color: '#000000', view: windows[n] ?? timebase }]));
    return [index, {
      index, rect: { x: 0, y: 200 * index, w: 400, h: 200 }, view: windows[inPane[0]] ?? timebase, traces,
      time: true, timebase, windows, follows: followedWindow(inPane, (n) => Object.hasOwn(windows, n)),
    }];
  }));
}
const ONE = quattro({ C1: 0, C2: 0, F1: 0, F2: 0 });
const ORIGINAL = quattro({ C1: 0, F2: 1, F1: 2, C2: 3 });
const drawnAt = (anchor, panes) => anchorToPoint(anchor, panes.get(anchor.pane));
const near = (a, b) => Boolean(a && b) && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

test('withTraceWindow: a point not on a waveform follows the window of the item\'s point on one', () => {
  // 1x1: an arrow from empty space (45 % across, on the timebase) to F2's 10 kHz peak.
  const peak = { space: 'data', pane: 0, trace: 'F2', t: 10000, v: 2 };
  const arrowToPeak = { id: 'a', kind: 'arrow', from: timeAt(-0.01, 0.05), to: peak, heads: 'end' };
  const made = withTraceWindow(arrowToPeak, ONE);
  assertNear(made.from, timeAt(22500, 0.05, 0, 'F2'), 'tail on F2\'s window, 45 % across');
  assert.equal(made.to, peak);
  assert.ok(near(drawnAt(made.from, ONE), drawnAt(arrowToPeak.from, ONE)), 'drawn at the same place');
  // Original: both points go with F2 to its pane and are drawn there (the item does not vanish);
  // back in 1x1 they are drawn where they were.
  const original = followTraces(made, ORIGINAL);
  assert.deepEqual([original.from.pane, original.to.pane], [1, 1]);
  assert.ok(near(drawnAt(original.from, ORIGINAL), { x: 180, y: 210 }), JSON.stringify(drawnAt(original.from, ORIGINAL)));
  assert.ok(drawnAt(original.to, ORIGINAL));
  assert.equal(followTraces(made, ONE), made);
  // Drawn first in Original (F2's pane follows F2): already so, nothing changes; then 1x1 as well.
  const inF2 = { id: 'b', kind: 'rect', from: timeAt(5000, 0.1, 1, 'F2'), to: { ...peak, pane: 1 }, fill: null };
  assert.equal(withTraceWindow(inF2, ORIGINAL), inF2);
  const back = followTraces(inF2, ONE);
  assert.deepEqual([back.from.pane, back.to.pane], [0, 0]);
  assert.ok(drawnAt(back.from, ONE) && drawnAt(back.to, ONE));
  // Either end; a trace with an own window in seconds (F1) the same way.
  const reversed = withTraceWindow({ ...arrowToPeak, from: { ...peak, trace: 'F1', t: 0.02 }, to: timeAt(0, 0.5) }, ONE);
  assertNear(reversed.to, timeAt(0.02, 0.5, 0, 'F1'), 'head on F1\'s window, half way');
  // Unchanged: a point on a trace that follows the timebase, two points not on a waveform, two on
  // waveforms, points in two panes, a text, an XY pane.
  const onC1 = { ...arrowToPeak, to: { ...peak, trace: 'C1', t: 0.01 } };
  assert.equal(withTraceWindow(onC1, ONE), onC1);
  const free = { ...arrowToPeak, to: timeAt(0.02, 0.5) };
  assert.equal(withTraceWindow(free, ONE), free);
  const twoWaves = { ...arrowToPeak, from: { ...peak, trace: 'C1', t: 0 } };
  assert.equal(withTraceWindow(twoWaves, ONE), twoWaves);
  const across = { ...arrowToPeak, from: timeAt(0, 0.5, 0), to: { ...peak, pane: 1 } };
  assert.equal(withTraceWindow(across, ORIGINAL), across);
  const text = { id: 't', kind: 'text', at: timeAt(0, 0.5), box: {} };
  assert.equal(withTraceWindow(text, ONE), text);
  const xy = new Map([[0, { ...ONE.get(0), time: false }]]);
  assert.equal(withTraceWindow(arrowToPeak, xy), arrowToPeak);
});

test('followTraces: a point that goes along into a pane not showing its window follows the trace it went with', () => {
  // Stored as before withTraceWindow: the tail on the timebase, the head on F2's peak (1x1).
  const arrowToPeak = { id: 'a', kind: 'arrow', from: timeAt(-0.01, 0.05), to: { space: 'data', pane: 0, trace: 'F2', t: 10000, v: 2 }, heads: 'end' };
  const original = followTraces(arrowToPeak, ORIGINAL);
  assert.equal(original.to.pane, 1);
  assertNear(original.from, timeAt(22500, 0.05, 1, 'F2'), 'tail: F2\'s window, 45 % across, as high');
  assert.ok(near(drawnAt(original.from, ORIGINAL), { x: 180, y: 210 }), 'drawn');
  assert.ok(drawnAt(original.to, ORIGINAL), 'the head too');
  assert.equal(followTraces(arrowToPeak, ONE), arrowToPeak, '1x1: as stored');
  // A point on the timebase going along with C2 into its pane, which shows the timebase: as before.
  const toC2 = { ...arrowToPeak, to: { space: 'data', pane: 0, trace: 'C2', t: 0.01, v: 0 } };
  assert.deepEqual(followTraces(toC2, ORIGINAL).from, timeAt(-0.01, 0.05, 3));
  // A pane anchor (older sessions) goes along as it is.
  const pinned = { ...arrowToPeak, from: paneAt(0.45, 0.05) };
  assert.deepEqual(followTraces(pinned, ORIGINAL).from, paneAt(0.45, 0.05, 1));
  // Into an XY pane (no time axis): moved, still not drawn there.
  const xy = new Map([...ORIGINAL].map(([i, p]) => [i, i === 1 ? { ...p, time: false } : p]));
  assert.deepEqual(followTraces(arrowToPeak, xy).from, timeAt(-0.01, 0.05, 1));
});

test('annotations.adjust: the whole list without an undo step; undo and redo go on as recorded', () => {
  const list = createAnnotations([]);
  const a = list.add(arrow());
  const b = list.add(rectangle());
  const recorded = list.list();
  list.adjust(list.list().map((item) => (item.id === b ? { ...item, color: '#FF0000' } : item)));
  assert.equal(list.get(b).color, '#FF0000');
  list.undo();
  assert.deepEqual(list.list().map((item) => item.id), [a], 'the last step undone is adding b');
  list.redo();
  assert.deepEqual(list.list(), recorded, 'redo brings back what the step recorded');
  list.undo();
  list.undo();
  assert.equal(list.canUndo(), false, 'no step of its own');
  let calls = 0;
  list.subscribe(() => calls++);
  list.adjust(list.list());
  assert.equal(calls, 0, 'no change: no notice');
  assert.throws(() => list.adjust([{ kind: 'nope' }]), /unknown annotation kind/);
});

test('fontRefit: texts a wider font pushes past the edge move; undo and redo keep them inside and in place', () => {
  // A pane 100 px wide; a character is 8 px in "narrow", 10 px in "wide".
  const width = (family, item) => item.box.text.length * (family === 'wide' ? 10 : 8);
  const fits = (item, family) => item.at.x >= 0 && item.at.x + width(family, item) <= 100;
  const fitIn = (family) => (item) => (fits(item, family) ? item : { ...item, at: { ...item.at, x: Math.max(0, 100 - width(family, item)) } });
  const text = (id, x, chars) => ({ id, kind: 'text', at: { space: 'pane', pane: 0, x, y: 0 }, box: { text: 'x'.repeat(chars) } });
  const shown = new Map();
  const near = text('t', 55, 5);    // 95 in narrow, 105 in wide
  const before = text('t', 52, 5);  // where t was before a step moved it to 55 (fits narrow only)
  const first = text('t', 53, 5);   // and before that
  const over = text('o', 70, 4);    // 102: put past the edge on purpose
  const other = { id: 'r', kind: 'rect', from: paneAt(0, 0), to: paneAt(1, 1) };
  const xs = (items) => items.map((item) => item.at?.x);
  // As the layer calls it: after each change, with the texts the list had before it.
  let listed = new Set();
  const refit = (items, family, change, previous) => {
    const next = fontRefit(items, { family, previous, shown, fits, fit: fitIn(family), change, listed });
    listed = new Set((next ?? items).filter((item) => item.kind === 'text').map((item) => JSON.stringify(item)));
    return next;
  };
  assert.equal(refit([first, over, other], 'narrow', 'edit'), null, 'placed in narrow: nothing moves');
  assert.equal(refit([before, over, other], 'narrow', 'edit'), null);
  assert.equal(refit([near, over, other], 'narrow', 'edit'), null);
  // narrow -> wide: the text that fit moves left to fit; the one over the edge stays.
  const wide = refit([near, over, other], 'wide', 'font', 'narrow');
  assert.deepEqual(xs(wide), [50, 70, undefined]);
  assert.equal(wide[2], other);
  assert.equal(refit(wide, 'wide', 'restore'), null, 'then it stays (a step that did not change it)');
  // Undo or redo of a step around it brings the text back as it was before the move: where it
  // moved to. One of its own steps brings back a state from before (52), which fit in narrow: it
  // moves to fit as well.
  assert.deepEqual(xs(refit([near, over], 'wide', 'restore')), [50, 70]);
  assert.deepEqual(xs(refit([before, over], 'wide', 'restore')), [50, 70]);
  // A text made in wide that does not fit (placed so) stays.
  assert.equal(refit([text('n', 60, 5)], 'wide', 'edit'), null);
  // Back to narrow: nothing moves (it fits); a step undone there does not move it back either, and
  // a state from before its own steps that no move replaced comes back as it was (it fits there).
  assert.equal(refit([wide[0], over], 'narrow', 'font', 'wide'), null);
  assert.deepEqual(xs(refit([near, over], 'narrow', 'restore')), [50, 70]);
  assert.deepEqual(xs(refit([before, over], 'narrow', 'restore')), [50, 70]);
  assert.equal(refit([first, over], 'narrow', 'restore'), null);
  // A text that is not drawn (fits is false in every font) stays.
  assert.equal(refit([text('h', -1, 5)], 'wide', 'font', 'narrow'), null);
});

test('fontRefit: a text dropped where a move once took it from stays; a loaded list stays as it is', () => {
  const width = (family, item) => item.box.text.length * (family === 'wide' ? 10 : 8);
  const fits = (item, family) => item.at.x >= 0 && item.at.x + width(family, item) <= 100;
  const fitIn = (family) => (item) => (fits(item, family) ? item : { ...item, at: { ...item.at, x: Math.max(0, 100 - width(family, item)) } });
  const text = (id, x, chars) => ({ id, kind: 'text', at: { space: 'pane', pane: 0, x, y: 0 }, box: { text: 'x'.repeat(chars) } });
  const shown = new Map();
  let listed = new Set();
  const refit = (items, family, change, previous) => {
    const next = fontRefit(items, { family, previous, shown, fits, fit: fitIn(family), change, listed });
    listed = new Set((next ?? items).filter((item) => item.kind === 'text').map((item) => JSON.stringify(item)));
    return next;
  };
  const xs = (items) => items.map((item) => item.at?.x);
  const inside = text('t', 50, 5);  // 90 in narrow, 100 in wide
  const past = text('t', 55, 5);    // 95 in narrow, 105 in wide: dragged past the edge in wide
  // Typed in wide, dragged past the edge on purpose; narrow, then wide again: it moves back in.
  assert.equal(refit([inside], 'wide', 'edit'), null);
  assert.equal(refit([past], 'wide', 'edit'), null, 'dragged past the edge: stays');
  assert.equal(refit([past], 'narrow', 'font', 'wide'), null);
  assert.deepEqual(xs(refit([past], 'wide', 'font', 'narrow')), [50], 'it fit in narrow: moves in');
  // Dragged to the same spot again: it stays there (no move undone at once), and undo and redo of
  // that drag bring back what it recorded.
  assert.equal(refit([past], 'wide', 'edit'), null);
  assert.equal(refit([inside], 'wide', 'restore'), null, 'undo: where it was before the drag');
  assert.equal(refit([past], 'wide', 'restore'), null, 'redo: where it was dropped');
  // A step undone or redone moves no text it did not change, even one shown in another font.
  shown.set(JSON.stringify(text('k', 55, 5)), { font: 'narrow' });
  listed = new Set([JSON.stringify(text('k', 55, 5))]);
  assert.equal(refit([text('k', 55, 5), text('n', 0, 1)], 'wide', 'restore'), null);
  // A loaded list (an LNB session): what was known of earlier states is gone, nothing moves, and
  // its texts are taken as placed in the font given (the one chosen, while its faces load).
  shown.set(JSON.stringify(past), { font: 'narrow', to: inside });
  assert.equal(refit([past], 'narrow', 'load'), null, 'no earlier move is followed');
  assert.deepEqual([...shown], [[JSON.stringify(past), { font: 'narrow' }]]);
  assert.equal(refit([past], 'wide', 'load'), null, 'loaded while wide is chosen, narrow still drawn');
  assert.equal(refit([past], 'wide', 'font', 'narrow'), null, 'wide shows: the text stays as the session has it');
  // Loaded while narrow is chosen: a change to wide afterwards is a font change for it.
  assert.equal(refit([past], 'narrow', 'load'), null);
  assert.deepEqual(xs(refit([past], 'wide', 'font', 'narrow')), [50]);
});
