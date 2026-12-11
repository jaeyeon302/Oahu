import { test, assert } from './harness.js';
import { createHistory } from '../js/history.js';
import { headText, resolveSource } from '../js/measure-table.js';
import { MAX_COLUMNS, columnsOf, nextFree, editSlot, removeSlot, emptySlot, slotNumber, writtenSources,
  slotsUsing, clearSources, changedSlots, createSlotState, measureOf, slotFromEntry, serializeMeasure,
  measureTableOf } from '../js/measure-slots.js';

const mean = (slot, source = 'C1') => slotFromEntry({ slot, param: 'mean', source });
const edit = { param: 'mean', source: 'C1' };
const isName = (n) => typeof n === 'string' && /^(?:C|Zc)\d+$/i.test(n);
function checked(v) {
  const warnings = [];
  const value = measureOf(v, { isName, warn: (path) => warnings.push(path) });
  return { value, warnings };
}
const session = (slots, o) => ({ version: 1, show: true, stats: false, slots, ...o });

test('measure slots fill gaps and offer one trailing slot up to P64', () => {
  const gap = [mean('P1'), mean('P3')];
  assert.deepEqual(columnsOf(gap), [gap[0], emptySlot('P2'), gap[1]]);
  assert.equal(nextFree(gap), 'P2');
  const two = [mean('P1'), mean('P2')];
  assert.deepEqual(columnsOf(two), [...two, emptySlot('P3')]);
  assert.equal(nextFree(two), 'P3');
  assert.deepEqual(columnsOf([]), [emptySlot('P1')]);
  const full = Array.from({ length: MAX_COLUMNS }, (_, i) => mean(`P${i + 1}`));
  assert.equal(columnsOf(full).length, MAX_COLUMNS);
  assert.equal(nextFree(full), null);
  assert.equal(slotNumber('P64'), 64);
  assert.ok(Number.isNaN(slotNumber('P65')));
});

test('Add skips hidden occupied slots while keeping their columns blank', () => {
  const hidden = { ...mean('P2'), hidden: true };
  const slots = [mean('P1'), hidden];
  assert.deepEqual(columnsOf(slots), [slots[0], emptySlot('P2'), emptySlot('P3')]);
  assert.equal(nextFree(slots), 'P3');
  assert.equal(nextFree(slots, 2), null);
  assert.equal(nextFree([hidden]), 'P1');
  const history = createHistory();
  const state = createSlotState({ slots, history, onChange() {} });
  state.edit(nextFree(state.slots()), { param: 'calc', calc: { op: 'add', a: 'P1', b: 'P2' } });
  history.undo();
  history.redo();
  assert.equal(state.slots()[1], hidden);
  assert.deepEqual(state.slots()[2].calc, { op: 'add', a: 'P1', b: 'P2' });
});

test('Legacy imported header engines recover their source from a saved source list', () => {
  const { value } = checked(session([{ slot: 'P70', param: null, engine: 'DTRIG', hidden: true, sources: ['C2'] }]));
  const [saved] = value.slots;
  assert.deepEqual(saved, { slot: 'P70', param: 'dtrig', hidden: true, source: 'C2', engine: 'DTRIG' });
  assert.deepEqual(writtenSources(slotFromEntry(saved)), ['C2']);
});

test('A large imported slot list round-trips the operands a displayed CALC needs', () => {
  const records = Array.from({ length: 299 }, (_, i) => mean(`P${i + 2}`));
  const chained = { op: 'add', a: 'P300', b: 'P3' };
  const visible = { op: 'sub', a: 'P299', b: 'P2' };
  const slots = editSlot(editSlot(records, 'P299', { param: 'calc', calc: chained }), 'P1', { param: 'calc', calc: visible });
  const { value } = checked(serializeMeasure({ show: true, stats: true, slots }));
  const byName = new Map(value.slots.map((s) => [s.slot, s]));
  assert.deepEqual(byName.get('P1').calc, visible);
  assert.deepEqual(byName.get('P299').calc, chained);
  assert.equal(byName.get('P300').source, 'C1');
});

test('measure edits preserve an unchanged import and replace metadata on a real edit', () => {
  const p3 = slotFromEntry({ slot: 'P3', param: 'numPoints', source: 'C1', engine: 'NumPoints', guess: true, gate: [1, 9] });
  const old = [p3, mean('P9'), mean('P11')];
  assert.equal(editSlot(old, 'P3', { param: 'numPoints', source: 'C1' }), old);
  const updated = editSlot(old, 'P3', edit);
  assert.deepEqual(updated[0], mean('P3'));
  assert.equal(editSlot(updated, 'P3', edit), updated);
  assert.deepEqual(editSlot(updated, 'P10', edit).map((s) => s.slot), ['P3', 'P9', 'P10', 'P11']);
  const thd = { frequency: 50, window: 'hann', f0From: 'entered' };
  const edited = editSlot(updated, 'P3', { param: 'thd', source: 'C1', thd });
  assert.deepEqual([edited[0].kind, edited[0].mnemonic, edited[0].thd], ['thd', 'thd', thd]);
  const removed = removeSlot(updated, 'P9');
  assert.deepEqual(removed, [updated[0], emptySlot('P9'), updated[2]]);
  assert.equal(removeSlot(removed, 'P9'), removed);
  assert.equal(removeSlot(removed, 'P1'), removed);
});

test('measure sources resolve case and every imported input, and clear within the slot', () => {
  const a = [mean('P1', 'zc1'), slotFromEntry({ slot: 'P2', param: null, engine: 'Skew', sources: ['Zc1', 'C2'] }), mean('P3')];
  assert.deepEqual(writtenSources({ ...a[0], sources: ['zc1', '', 'C2'] }), ['zc1', 'C2']);
  const using = slotsUsing(a, ['Zc1'], (w) => resolveSource(w, ['C1', 'C2', 'Zc1']));
  assert.deepEqual(using, ['P1', 'P2']);
  const cleared = clearSources(a, using);
  assert.deepEqual(cleared.map(writtenSources), [[], [], ['C1']]);
  assert.equal(cleared[0].param, 'mean');
  assert.equal(cleared[2], a[2]);
  assert.deepEqual(changedSlots(a, [...cleared, mean('P4')]), ['P1', 'P2', 'P4']);
});

test('measure history replays edits and removal, and shares a trace deletion step', () => {
  const initial = [mean('P1', 'Zc1')], changed = [];
  const history = createHistory();
  const s = createSlotState({ slots: initial, history, onChange: (slots, reason) => changed.push([slots, reason]) });
  assert.equal(s.edit('P1', edit), true);
  const edited = s.slots();
  assert.equal(s.edit('P1', edit), false);
  history.undo();
  assert.equal(s.slots(), initial);
  history.redo();
  assert.equal(s.slots(), edited);
  assert.deepEqual(changed, [[['P1'], 'edit'], [['P1'], 'undo'], [['P1'], 'redo']]);
  s.remove('P1');
  assert.deepEqual(s.slots(), [emptySlot('P1')]);
  history.undo();
  assert.equal(s.slots(), edited);
  history.clear();
  let snap;
  history.perform({ redo: () => { snap = s.clear(['P1']); }, undo: () => s.restore(snap) });
  assert.equal(s.slots()[0].source, null);
  history.undo();
  assert.equal(s.slots(), edited);
  assert.equal(history.canUndo(), false);
  assert.deepEqual(changed.slice(-2), [[['P1'], 'clear'], [['P1'], 'restore']]);
  history.clear();
  s.replace([mean('P2')]);
  assert.equal(history.canUndo(), false);
  assert.deepEqual(changed.at(-1), [['P1', 'P2'], 'load']);
});

test('measure session entries normalize, sort and round-trip all kinds', () => {
  const example = session([
    { slot: 'P7', param: 'halfPeriod', engine: ' HalfPeriod ', source: 'C1', sources: ['C1'], gate: [1, 9] },
    { slot: 'P1', param: 'mean', source: 'C1', range: { mode: 'window' }, segment: 'all' },
    { slot: 'P2', param: 'peakToPeak', source: 'Zc1', range: { mode: 'fixed', tStart: -0.001, tEnd: 0.001, unit: ' s ' } },
    { slot: 'P3', param: 'mean', engine: 'Mean', source: 'c2', segment: 1, guess: true },
    { slot: 'P4', param: null, engine: 'Skew', sources: ['C1', 'C2'] },
    { slot: 'P5', param: 'thd', source: 'C4', range: { mode: 'record' }, thd: { frequency: 50 } },
    { slot: 'P6', empty: true, param: 'bad' },
  ]);
  const { value, warnings } = checked(example);
  assert.deepEqual(warnings, []);
  assert.deepEqual(value.slots.map((s) => s.slot), ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7']);
  assert.deepEqual(value.slots[0], { slot: 'P1', param: 'mean', source: 'C1' });
  assert.equal(value.slots[1].range.unit, 's');
  assert.equal(value.slots[4].thd.window, 'hann');
  assert.deepEqual(value.slots[5], { slot: 'P6', empty: true });
  const slots = value.slots.map(slotFromEntry);
  assert.equal(headText(slots[3]), 'P4:skew(C1,C2)');
  assert.equal(headText(slots[6]), 'P7:hper(C1)');
  assert.deepEqual(serializeMeasure({ ...value, slots }), value);
  assert.deepEqual(checked(value), { value, warnings: [] });
});

test('measure validation drops bad slots and warns for invalid settings', () => {
  const bad = ['Q1', 'p1', 'P0', 'P9007199254740992', 'P1\n'].map((slot) => ({ slot, param: 'mean' }));
  const { value, warnings } = checked(session([
    { slot: 'P1', param: 'mean', source: '__proto__', range: { mode: 'fixed', tStart: 5, tEnd: 4, unit: 's' },
      segment: -1, gate: [1], engine: ' ' },
    { slot: 'P2', param: 'thd', thd: { frequency: 0 }, segment: 1.5 },
    { slot: 'P3', param: 'thd', thd: { frequency: 60, window: 'other' } },
    { slot: 'P1', param: 'mean' }, { slot: 'P4', param: 'missing' }, null, ...bad,
  ]));
  assert.deepEqual(value.slots, [{ slot: 'P1', param: 'mean' }, { slot: 'P2', param: 'thd' },
    { slot: 'P3', param: 'thd', thd: { frequency: 60, window: 'hann', f0From: 'entered' } }]);
  assert.equal(slotFromEntry(value.slots[0]).source, null);
  assert.deepEqual(warnings, ['0.source', '0.engine', '0.gate', '0.range', '0.segment', '1.segment', '1.thd.frequency',
    '2.thd.window', '3.slot', '4.param', '5', '6.slot', '7.slot', '8.slot', '9.slot', '10.slot'].map((s) => `measure.slots.${s}`));
  assert.equal(checked(session([], { version: 2 })).value, null);
  const invalid = checked(session({}, { show: 'yes', stats: 1 }));
  assert.deepEqual(invalid, { value: session(null, { show: null, stats: null }),
    warnings: ['measure.show', 'measure.stats', 'measure.slots'] });
  assert.deepEqual(checked(invalid.value).value, invalid.value);
});

test('measure validation bounds the slot list and keeps only valid imported source names', () => {
  const slots = Array.from({ length: 300 }, () => null);
  slots[255] = { slot: 'P1', param: null, engine: 'FutureEngine', sources: ['bad', ...Array.from({ length: 10 }, (_, i) => `C${i + 1}`)] };
  slots[256] = { slot: 'P2', empty: true };
  const { value, warnings } = checked(session(slots));
  assert.deepEqual(value.slots.map((s) => s.slot), ['P1']);
  assert.deepEqual(value.slots[0].sources, ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);
  assert.equal(warnings.length, 257);
  assert.equal(warnings.filter((w) => w === 'measure.slots').length, 1);
  assert.ok(warnings.includes('measure.slots.255.sources.0'));
  const crowded = checked(session([{ slot: 'P1', param: null, engine: 'FutureEngine', sources: [...Array(256).fill(null), 'C1'] }]));
  assert.equal(crowded.warnings.length, 9);
  assert.deepEqual(crowded.value.slots[0].sources, ['C1']);
  assert.deepEqual(measureTableOf({ show: 'yes', stats: false, slots: [] }), { stats: false });
  assert.equal(measureTableOf({}), null);
});

test('fixed measurement bounds on a unitless axis survive saving and reopening', () => {
  const range = { mode: 'fixed', tStart: 1, tEnd: 2, unit: '' };
  const slots = editSlot([], 'P1', { ...edit, range });
  const saved = serializeMeasure({ show: true, stats: true, slots });
  const { value, warnings } = checked(saved);
  assert.deepEqual(warnings, []);
  assert.deepEqual(slotFromEntry(value.slots[0]).range, range);
  assert.deepEqual(checked(value), { value, warnings: [] });
});

test('B2 session edge engines upgrade to editable parameters and preserve selection', () => {
  const legacy = session([
    { slot: 'P1', param: null, engine: 'period', source: 'C1', segment: 1, range: { mode: 'record' } },
    { slot: 'P2', param: null, engine: 'cycles', source: 'C1' },
  ]);
  const { value, warnings } = checked(legacy);
  assert.deepEqual(warnings, []);
  assert.deepEqual(checked(value), { value, warnings: [] });
  const [period, cycles] = value.slots.map(slotFromEntry);
  assert.deepEqual([period.kind, period.param, period.segment, period.range.mode, headText(period)],
    ['edge', 'period', 1, 'record', 'P1:per(C1)']);
  assert.equal(headText(cycles), 'P2:cycl(C1)');
  assert.equal(cycles.guess, true);
});

test('B8 and B9 settings round-trip, validate and include Source 2 in trace deletion', () => {
  const levels = [{ value: 70, unit: 'percent', slope: 'falling', hysteresis: 2 },
    { value: -1.5, unit: 'absolute', slope: 'rising', hysteresis: 0 }];
  const patch = { param: 'skew', source: 'C1', source2: 'Zc1', levels, skewAtLevel: true, pairing: 'byIndex' };
  const slots = editSlot(editSlot([], 'P1', patch), 'P2', { param: 'xapk', source: 'C2', args: { rank: 2 } });
  const saved = serializeMeasure({ show: true, stats: true, slots });
  assert.deepEqual(checked(saved), { value: saved, warnings: [] });
  assert.equal(editSlot(slots, 'P1', patch), slots);
  assert.deepEqual(slotsUsing(slots, ['Zc1'], (s) => s), ['P1']);
  assert.deepEqual(writtenSources(clearSources(slots, ['P1'])[0]), []);
  const invalid = checked(session([
    { slot: 'P1', param: 'skew', source2: 'bad', pairing: 'guess', skewAtLevel: 'yes', levels: [{}, {}] },
    { slot: 'P2', param: 'pctl', args: { percent: 101 } }, { slot: 'P3', param: 'xapk', args: { rank: 1.5 } },
  ]));
  assert.deepEqual(invalid.value.slots, [{ slot: 'P1', param: 'skew' }, { slot: 'P2', param: 'pctl' }, { slot: 'P3', param: 'xapk' }]);
  assert.equal(invalid.warnings.length, 6);
});
