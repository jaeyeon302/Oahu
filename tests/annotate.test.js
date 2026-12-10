import {
  anchorToPoint, createAnnotations, divLabelText, importScopeLabels, parseLabelsPosition, pointToAnchor,
} from '../js/annotate.js';
import { decodeText, parseLss } from '../js/lnb.js';
import { makeTextBox, serialize } from '../js/textbox.js';
import { buildLss } from './fixtures.js';
import { test, assert } from './harness.js';

const paneAt = (x, y, pane = 0) => ({ space: 'pane', pane, x, y });
const dataAt = (t, v, trace = 'C1') => ({ space: 'data', pane: 0, trace, t, v });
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
  assert.equal(divLabelText(x, scales), '400 ns/div');
  assert.equal(divLabelText(x, { ...scales, view: { tStart: 0, tEnd: 2e-6 } }), '200 ns/div');
  assert.equal(divLabelText({ ...y, trace: 'C1' }, scales), '100 V/div');
  assert.equal(divLabelText({ ...y, trace: 'C2' }, scales), '100 rpm/div');
  assert.equal(divLabelText({ ...y, trace: 'C3' }, scales), '100 A/div');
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
  const label = 'I_alpha(p) [0.5pu/div]';
  const setup = buildLss({ traces: { C1: { label, useGrid: 'YT1' }, C2: {} } });
  const lss = parseLss(decodeText(setup) + 'C1.LabelsPosition = "3.74310720759193E-02|(0)"\r\n');
  const items = importScopeLabels(lss, { C1: 0, C2: 0 }, { C1: '#1D966B', C2: '#CD521D' });
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], {
    id: 'scope-label-C1', kind: 'scopelabel', pane: 0, trace: 'C1', t: 0.0374310720759193,
    text: label, at: paneAt(0.02, 0.04), color: '#1D966B',
  });
});

test('scope labels stack by pane and keep text without a leader position', () => {
  const lss = parseLss(decodeText(buildLss({ traces: {
    C1: { label: 'First' }, C2: { label: 'Second' }, C3: { label: 'Other pane' },
    C4: { label: 'Unmapped' }, C5: { label: 'Hidden label' },
  } })) + 'C5.ViewLabels = False\r\n');
  const colors = { C1: '#1D966B', C2: '#CD521D', C3: '#00DBDB' };
  const items = importScopeLabels(lss, { C1: 0, C2: 0, C3: 1, C5: 1 }, colors);
  assert.deepEqual(items.map(item => item.trace), ['C1', 'C2', 'C3']);
  assert.deepEqual(items.map(item => item.at), [paneAt(0.02, 0.04), paneAt(0.02, 0.1), paneAt(0.02, 0.04, 1)]);
  assert.deepEqual(items.map(item => item.t), [null, null, null]);
  assert.deepEqual(createAnnotations(items).list(), items);
});
