import { assert, test } from './harness.js';
import { createHistory } from '../js/history.js';
import { assignSlotSource, copySlotSetup, createSlotState, editSlot, emptySlot, entryOf, measureOf, slotFromEntry }
  from '../js/measure-slots.js';

const range = { mode: 'fixed', tStart: 1, tEnd: 2, unit: 's' };
const levels = [
  { value: 30, unit: 'percent', slope: 'rising', hysteresis: 2 },
  { value: 60, unit: 'percent', slope: 'falling', hysteresis: 3 },
];
const configured = (slot, source, source2) => slotFromEntry({ slot, param: 'skew', source, source2,
  levels, skewAtLevel: true, pairing: 'byIndex', range, gate: [1, 2], segment: 1 });

test('measure drop copies settings and leaves both destination source links unchanged', () => {
  const first = configured('P3', 'C1', 'C2');
  const second = slotFromEntry({ slot: 'P27', param: 'phase', source: 'C4', source2: 'C7' });
  const original = [first, second];
  const out = copySlotSetup(original, 'P3', 'P27');
  assert.equal(out[0], first);
  assert.equal(original[1], second);
  assert.deepEqual(out[1], { ...first, slot: 'P27', source: 'C4', source2: 'C7', sources: ['C4', 'C7'] });
  assert.ok(out[1].range !== first.range && out[1].levels[0] !== first.levels[0]);
  assert.equal(copySlotSetup(out, 'P3', 'P27'), out, 'repeating the copy is a no-op');
  for (const [from, to] of [['P3', 'P3'], ['P4', 'P27'], ['P3', 'P65']]) {
    assert.equal(copySlotSetup(out, from, to), out);
  }
});

test('copying a paired measurement into a blank slot does not assign any source', () => {
  const first = configured('P3', 'C1', 'C2');
  const before = [emptySlot('P1'), first];
  const output = copySlotSetup(before, 'P3', 'P2');
  assert.deepEqual(output.map((s) => s.slot), ['P1', 'P2', 'P3']);
  assert.equal(output[1].param, 'skew');
  assert.deepEqual([output[1].source, output[1].source2, output[1].sources], [null, null, []]);
  assert.equal(copySlotSetup(before, 'P1', 'P3'), before);
});

test('copying a one-source setup retains dormant Source 2 through sessions and edits', () => {
  const thd = { frequency: 50, window: 'hann', f0From: 'entered' };
  const first = slotFromEntry({ slot: 'P1', param: 'thd', source: 'C1', thd, range });
  const second = configured('P2', 'C3', 'C4');
  const out = copySlotSetup([first, second], 'P1', 'P2');
  const saved = entryOf(out[1]);
  assert.deepEqual(saved, { slot: 'P2', param: 'thd', source: 'C3', source2: 'C4', range, thd });
  const read = measureOf({ version: 1, show: true, stats: true, slots: [saved] },
    { isName: (n) => typeof n === 'string' && /^C\d+$/.test(n) });
  const reopened = [slotFromEntry(read.slots[0])];
  assert.deepEqual(entryOf(reopened[0]), saved);
  assert.equal(editSlot(reopened, 'P2', { param: 'mean', source: 'C3' })[0].source2, 'C4');
});

test('parameter math retains destination operands and refuses a drop without them', () => {
  const calc = (slot, op, a, b) => ({ ...emptySlot(slot), kind: 'calc', param: 'calc', calc: { op, a, b } });
  const source = calc('P1', 'div', 'P4', 'P5');
  const target = calc('P2', 'add', 'P7', 'P8');
  const before = [source, target];
  const copy = copySlotSetup(before, 'P1', 'P2');
  assert.deepEqual(copy[1].calc, { op: 'div', a: 'P7', b: 'P8' });
  assert.equal(copy[0], source);
  assert.equal(copySlotSetup(before, 'P1', 'P3'), before);
  assert.equal(assignSlotSource(before, 'P2', 'C1'), before);
});

test('trace drop assigns only Source 1 and each successful drop adds one history step', () => {
  const history = createHistory(), events = [];
  const slots = [configured('P1', 'C1', 'C2'), configured('P2', 'C3', 'C4')];
  const state = createSlotState({ slots, history, onChange: (ids, reason) => events.push([ids, reason]) });
  assert.equal(state.assignSource('P2', 'C3'), false);
  assert.equal(state.assignSource('P3', 'C2'), false);
  assert.equal(state.assignSource('P2', 'Zc1'), true);
  assert.deepEqual(state.slots()[1], { ...slots[1], source: 'Zc1', sources: ['Zc1', 'C4'] });
  assert.equal(history.undo(), true);
  assert.equal(state.slots(), slots);
  assert.equal(history.canUndo(), false);
  assert.equal(history.redo(), true);
  assert.deepEqual(events, [[['P2'], 'edit'], [['P2'], 'undo'], [['P2'], 'redo']]);
  assert.equal(state.copy('P1', 'P3'), true);
  assert.deepEqual(state.slots()[2].sources, []);
  assert.equal(history.undo(), true);
  assert.equal(state.slots().length, 2);
});
