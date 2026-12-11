import { test, assert } from './harness.js';
import { buildTrc } from './fixtures.js';
import { parseLss } from '../js/lnb.js';
import { measureDefs } from '../js/lss-defs.js';
import { parseTrcHeader } from '../js/trc.js';
import { UNIT_SPACE } from '../js/format.js';
import { createHistory } from '../js/history.js';
import { editorPatch } from '../js/measure-editor.js';
import { createSlotState, columnsOf, measureOf, serializeMeasure, slotFromEntry } from '../js/measure-slots.js';
import { buildMeasureModel, columnInput, headText, I18N, operandColumns, paramUnit, tableColumns } from '../js/measure-table.js';
import { calcInputs, calcOrder, calcUnit, calcWouldCycle, evaluateCalcs, headerSummary, sameAcquisition, segmentValues,
  summaryOf } from '../js/measure-derived.js';

const times = [0, 1e-3, 2.5e-3, 4e-3];
const seq = (t = times, offsets = []) => parseTrcHeader(buildTrc({
  raw: new Int16Array(t.length * 8), segments: t.length, trigTimes: t.map((v, i) => [v, offsets[i] ?? -1e-6]),
}));
const duration = (acqDuration) => parseTrcHeader(buildTrc({ acqDuration }));
const setup = (slots) => measureDefs(parseLss(slots.flatMap(([p, engine, source, view = 'True']) => [
  `app.Measure.${p}.ParamEngine = "${engine}"`, `app.Measure.${p}.Source1 = "${source}"`, `app.Measure.${p}.View = ${view}`,
]).join('\n')));

test('DUR and DTRIG recognize both manual engine names', () => {
  const defs = setup([['P1', 'DUR', 'C1'], ['P2', 'Duration of acquisition', 'C1'],
    ['P3', 'dtrig', 'C2'], ['P4', 'Delta trigger time', 'C2']]);
  assert.deepEqual(defs.slots.map((s) => [s.param, s.engineConfidence]),
    [['dur', 'manual'], ['dur', 'manual'], ['dtrig', 'manual'], ['dtrig', 'manual']]);
  const { columns } = tableColumns(defs);
  assert.ok(columns.every((c) => c.kind === 'header'));
  assert.equal(headText(columns[2]), 'P3:dtrig(C2)');
  assert.equal(paramUnit('dur'), 's');
});

test('DUR recovers the nominal acquisition duration and flags invalid and zero values', () => {
  const good = headerSummary(duration(1e-3), 'dur');
  assert.deepEqual([good.value, good.count, good.sdev, good.status], [0.001, 1, null, 'ok']);
  const zero = headerSummary(duration(0), 'dur');
  assert.deepEqual([zero.value, zero.count, zero.status], [0, 1, 'dur-zero']);
  for (const stored of [-1, NaN, Infinity]) {
    const bad = headerSummary(duration(stored), 'dur');
    assert.deepEqual([bad.value, bad.status, bad.vars], [null, 'header-bad', { field: 'ACQ_DURATION' }]);
  }
});

test('DTRIG reports the last interval and population statistics over successive triggers', () => {
  const s = headerSummary(seq(), 'dtrig');
  assert.deepEqual([s.value, s.min, s.max, s.count, s.status], [0.0015, 0.001, 0.0015, 3, 'ok']);
  assert.close(s.mean, 0.004 / 3);
  assert.close(s.sdev, 2.357022603955158e-4);
});

test('DTRIG requires a sequence and rejects suspect TRIGTIME entries', () => {
  assert.equal(headerSummary(duration(0), 'dtrig').status, 'needs-sequence');
  const fallback = seq(times, [0, NaN, 0, 0]);
  assert.equal(fallback.triggerFallback, true);
  for (const h of [fallback, seq([0, 0, 0, 0]), seq([0, 2e-3, 1e-3, 3e-3]), seq([0, NaN, 2e-3]),
    seq([-Number.MAX_VALUE, Number.MAX_VALUE]), { ...seq(), segments: [] }]) {
    assert.equal(headerSummary(h, 'dtrig').status, 'trigger-times');
  }
});

test('DTRIG and CALC pairing use the declared segment count when TRIGTIME has extra entries', () => {
  const h = seq();
  const extra = { ...h, segments: [...h.segments, { triggerTime: Infinity }] };
  assert.deepEqual(headerSummary(extra, 'dtrig'), headerSummary(h, 'dtrig'));
  assert.ok(sameAcquisition(h, extra));
  assert.ok(!sameAcquisition(h, { ...extra, triggerFallback: true }));
});

test('Header columns need no range, unit, plot state, or sample job', () => {
  const defs = setup([['P1', 'DUR', 'C1'], ['P2', 'DTRIG', 'C2']]);
  const columns = tableColumns(defs).columns, [dur] = columns;
  const headers = { C1: duration(0), C2: seq() };
  const noPlot = () => { throw new Error('touched plot state'); };
  const ctx = { names: () => ['C1', 'C2'], sourceOf: (name) => name, header: (n) => headers[n], unitOf: noPlot, windowOf: noPlot };
  const input = columnInput(dur, ctx);
  assert.equal(input.key, undefined);
  assert.equal(input.segmentCount, 1);
  assert.equal(columnInput(dur, { ...ctx, header: () => undefined }).status, 'waiting');
  assert.equal(columnInput(dur, { ...ctx, header: () => null }).status, 'read-failed');
  assert.equal(columnInput(dur, { ...ctx, sourceOf: () => 'Fc1', header: noPlot }).status, 'no-header');
  const m = buildMeasureModel({ columns, defs, inputs: columns.map((c) => columnInput(c, ctx)) });
  assert.deepEqual(m.columns.map((c) => [c.cells.value, c.cells.num, c.status.icon]),
    [[`0${UNIT_SPACE}s`, '1', 'warn'], [`1.500${UNIT_SPACE}ms`, '3', 'ok']]);
  assert.equal(m.columns[0].status.text, I18N.en['measure.status.dur-zero']);
  assert.ok(m.statusNote.includes(I18N.en['measure.headerNote']));
  assert.ok(!m.statusNote.includes(I18N.en['measure.segments']));
});

const formula = (slot, a, b, op = 'add') => ({ slot, kind: 'calc', calc: { op, a, b } });
const operand = (value, options = {}) => ({ state: 'ok', value, unit: 'V', status: 'ok', ...options });
const calculate = (a, b, op = 'add') => evaluateCalcs([formula('P3', 'P1', 'P2', op)], (p) => ({ P1: a, P2: b })[p]).get('P3');
const series = (segments, acq = seq(), options = {}) => operand(segments.at(-1), { segments, acq, ...options });

test('CALC follows parameter units, supports unnamed units, and refuses dB products', () => {
  assert.equal(calculate(operand(1), operand(3)).value, 4);
  assert.equal(calculate(operand(0.5), operand(3, { unit: 'A' }), 'mul').unit, 'V·A');
  assert.equal(calculate(operand(6), operand(2), 'div').value, 3);
  assert.equal(calculate(operand(6), operand(2), 'div').unit, '');
  for (const [a, b] of [['V', 'A'], ['mV', 'V']]) {
    assert.deepEqual(calcUnit('sub', a, b), { status: 'calc-unit-mismatch', vars: { a, b } });
  }
  assert.deepEqual(calcUnit('add', 'Volt x', 'Volt x '), { unit: 'Volt x' });
  assert.deepEqual(calcUnit('mul', 'Volt x', 'V'), { unit: 'Volt x·V' });
  assert.deepEqual(calcUnit('div', '', 'Volt x'), { unit: '1/Volt x' });
  assert.deepEqual(calcUnit('mul', 'dBm', 'V'), { status: 'unit', vars: { unit: 'dBm' } });
});

test('CALC handles missing, pending, stale, and warned inputs', () => {
  const a = operand(1);
  for (const absent of [undefined, { state: 'none' }]) {
    const r = calculate(a, absent);
    assert.deepEqual([r.value, r.status, r.vars], [null, 'calc-input', { slot: 'P2' }]);
  }
  assert.equal(calculate(a, { state: 'pending' }).state, 'pending');
  assert.equal(calculate(a, operand(2, { stale: true })).stale, true);
  const warning = calculate(operand(2, { status: 'partial-data' }), a);
  assert.deepEqual([warning.value, warning.status, warning.vars], [3, 'calc-input-warning', { slot: 'P1' }]);
  assert.equal(calculate(operand(1e308), operand(10), 'mul').status, 'numeric-overflow');
  for (const zero of [0, -0]) {
    const r = calculate(a, operand(zero), 'div');
    assert.deepEqual([r.value, r.status, r.vars], [null, 'calc-div-zero', { slot: 'P2' }]);
  }
  assert.deepEqual([summaryOf([1e308, -1e308]).mean, summaryOf([1e308, -1e308]).sdev], [0, 1e308]);
});

test('CALC skips non-finite segment values and treats a non-finite final operand as missing', () => {
  const a = operand(12), acq = seq([0, 1, 2, 3]);
  const b = series([NaN, Infinity, -Infinity, 4], acq);
  const r = calculate(a, b, 'div');
  assert.deepEqual([r.value, r.mean, r.sdev, r.count], [3, 3, null, 1]);
  for (const value of [NaN, Infinity, -Infinity]) {
    const failed = calculate(a, { ...b, value }, 'div');
    assert.deepEqual([failed.value, failed.status, failed.vars], [null, 'calc-input', { slot: 'P2' }]);
  }
});

test('A stale CALC failure stays busy and its dependent waits for the new result', () => {
  const p3 = formula('P3', 'P1', 'P2', 'div'), p4 = formula('P4', 'P3', 'P1');
  const rows = [p3, p4], columns = rows.map((c) => ({ ...c, param: 'calc' }));
  const evalWith = (stale) => evaluateCalcs(rows, (s) => s === 'P1' ? operand(2) : operand(0, { stale }));
  const stale = evalWith(true), settled = evalWith(false);
  assert.equal(stale.get('P4').state, 'pending');
  const status = (calcs) => buildMeasureModel({ columns, calcs }).columns.map((c) => c.status.code);
  assert.deepEqual(status(stale), ['computing', 'computing']);
  assert.deepEqual(status(settled), ['calc-div-zero', 'calc-input']);
});

test('CALC resolves a chain independent of column order and handles deep graphs', () => {
  const rows = [formula('P31', 'P33', 'P32', 'div'), formula('P32', 'P1', 'P2', 'sub'),
    formula('P33', 'P20', 'P1'), formula('P20', 'P1', 'P2')];
  const r = evaluateCalcs(rows, (s) => operand(s === 'P1' ? 3 : 1));
  assert.equal(r.get('P31').value, 3.5);
  const deep = Array.from({ length: 20000 }, (_, i) => formula(`P${i + 2}`, `P${i + 3}`, 'P1'));
  const { order, cycles } = calcOrder(deep);
  assert.deepEqual([order.length, order[0], order.at(-1), cycles.size], [20000, 'P20001', 'P2', 0]);
});

test('CALC marks both loop members and branches that are part of a cycle', () => {
  const rows = [formula('P40', 'P41', 'P44'), formula('P41', 'P40', 'P1'), formula('P44', 'P41', 'P1'),
    formula('P42', 'P40', 'P1'), formula('P43', 'P43', 'P1')];
  const r = evaluateCalcs(rows, () => operand(1));
  for (const p of ['P40', 'P41', 'P44']) assert.equal(r.get(p).status, 'calc-cycle');
  assert.equal(r.get('P40').vars.path, 'P40 → P41 → P40');
  assert.equal(r.get('P44').vars.path, 'P44 → P41 → P40 → P44');
  assert.equal(r.get('P43').vars.path, 'P43 → P43');
  assert.deepEqual([r.get('P42').status, r.get('P42').vars], ['calc-input', { slot: 'P40' }]);
  assert.equal(calcWouldCycle(rows, 'P41', { op: 'add', a: 'P1', b: 'P1' }), false);
  assert.equal(calcWouldCycle(rows, 'P41', { op: 'add', a: 'P40', b: 'P1' }), true);
});

test('CALC combines sequence values only when the acquisition is confirmed', () => {
  const hA = seq([0, 1e-3, 2e-3]), hB = seq([0, 1e-3, 2e-3]), hC = seq([0, 1.1e-3, 2e-3]);
  assert.ok(sameAcquisition(hA, hA) && sameAcquisition(hA, hB));
  assert.ok(!sameAcquisition(hA, hC) && !sameAcquisition(seq([0, 0]), seq([0, 0])));
  const a = series([1, 2, 3], hA), b = series([10, 20, 30], hB);
  const paired = calculate(a, b);
  assert.deepEqual([paired.value, paired.mean, paired.min, paired.max, paired.count, paired.status], [33, 22, 11, 33, 3, 'ok']);
  assert.close(paired.sdev, Math.sqrt(242 / 3));
  const unpaired = calculate(a, { ...b, acq: hC });
  assert.deepEqual([unpaired.value, unpaired.mean, unpaired.count, unpaired.status], [33, null, 0, 'calc-unpaired']);
  assert.equal(calculate(unpaired, operand(1)).status, 'calc-unpaired');
  const broadcast = calculate(a, operand(2));
  assert.deepEqual([broadcast.value, broadcast.count, broadcast.status], [5, 3, 'ok']);
  assert.close(broadcast.mean, 4);
  assert.deepEqual([...calculate(a, operand(2, { unit: 's' }), 'div').segments], [0.5, 1, 1.5]);
  const partial = calculate(a, series([1, 0, 3], hB), 'div');
  assert.deepEqual([partial.value, partial.count, partial.status], [1, 2, 'calc-div-zero']);
  assert.ok(Number.isNaN(partial.segments[1]));
});

test('CALC streams sparse operands and allocates series only for formulas that feed another formula', () => {
  const col = [formula('P3', 'P1', 'P2'), formula('P4', 'P3', 'P2')];
  const lengths = [];
  const s = segmentValues({ segments: [{ segment: 1, measurements: { thd: { value: 2 } } }] }, 'thd', 2,
    (g) => g.measurements.thd.value);
  assert.ok(Number.isNaN([...s][0]));
  assert.equal([...s][1], 2);
  const get = (slot) => slot === 'P1' ? operand(2, { segments: s }) : operand(3);
  const r = evaluateCalcs(col, get, { keepSeries: false, allocate(n) { lengths.push(n); return new Float64Array(n); } });
  assert.deepEqual(lengths, [2]);
  assert.deepEqual([r.get('P4').value, r.get('P4').mean, r.get('P4').count], [8, 8, 1]);
  assert.equal(r.get('P3').segments, undefined);
});

test('CALC reaches hidden and out-of-view parameter slots while leaving their display alone', () => {
  const defs = setup([['P3', 'max', 'C3', 'False'], ['P70', 'mean', 'C1']]);
  const p5 = { ...formula('P5', 'P3', 'P4'), param: 'calc', view: false };
  const p6 = { ...formula('P6', 'P70', 'P5', 'mul'), param: 'calc' };
  defs.slots.push(p5, p6, { ...p6, slot: 'P7', calc: { ...p6.calc, op: 'pow' } },
    { ...p6, slot: 'P8', calc: null, engine: 'Custom' });
  assert.equal(tableColumns(defs).columns[2].kind, 'empty');
  assert.deepEqual(tableColumns(defs).columns.slice(4, 8).map((c) => c.kind), ['empty', 'calc', 'empty', 'other']);
  assert.equal(tableColumns(defs).columns.at(-1).slot, 'P64');
  const operands = operandColumns(defs);
  assert.equal(headText(operands[0]), 'P3:max(C3)');
  assert.deepEqual(calcInputs(operands, [p6]).map((c) => c.slot), ['P3', 'P70', 'P5', 'P6']);
  assert.deepEqual(columnInput(p5, {}), {});
});

test('CALC editor validates formulas without waveform settings and guards cycles', () => {
  const f = { param: 'calc', calcOp: 'div', calcA: 'P70', calcB: 'P2' };
  const operands = [formula('P70', 'P1', 'P2')];
  assert.deepEqual(editorPatch(f, { operands, slot: 'P3' }).patch,
    { param: 'calc', source: null, calc: { op: 'div', a: 'P70', b: 'P2' } });
  assert.equal(editorPatch(f, { operands, slot: 'P1' }).error.key, 'measure.calc.wouldCycle');
  assert.equal(editorPatch({ ...f, calcA: 'P0' }, {}).error.key, 'measure.calc.choose');
  assert.deepEqual(editorPatch({ param: 'dur', source: 'C1', range: 'fixed' }, {}).patch, { param: 'dur', source: 'C1' });
});

test('CALC session entries preserve hidden operands and cycles and reject malformed formulas per field', () => {
  const c = { op: 'add', a: 'P70', b: 'P1' };
  const entries = [
    { slot: 'P1', param: 'calc', calc: c },
    { slot: 'P2', param: 'calc', calc: { ...c, op: 'pow' } },
    { slot: 'P3', param: 'calc', calc: { ...c, a: 'C1' }, engine: 'Custom' },
    { slot: 'P4', param: 'calc', calc: { ...c, a: 'P0' } },
    { slot: 'P70', param: 'mean', source: 'C3', hidden: true },
  ];
  const warnings = [];
  const saved = measureOf({ version: 1, show: true, stats: true, slots: entries },
    { isName: (n) => n === 'C3', warn: (key) => warnings.push(key) });
  assert.deepEqual(warnings, [1, 2, 3].map((i) => `measure.slots.${i}.calc`));
  const slots = saved.slots.map(slotFromEntry);
  assert.deepEqual(slots.map((s) => s.kind), ['calc', 'empty', 'other', 'empty', 'scalar']);
  assert.deepEqual(slots[0].calc, c);
  assert.deepEqual(slots[0].sources, []);
  assert.equal(slots.at(-1).hidden, true);
  assert.deepEqual(serializeMeasure({ show: true, stats: true, slots }), saved);
});

test('CALC survives clearing an operand source and follows normal history and table status', () => {
  const history = createHistory();
  const initial = [slotFromEntry({ slot: 'P1', param: 'mean', source: 'C1' })];
  const state = createSlotState({ slots: initial, history, onChange: () => {} });
  const calc = { op: 'div', a: 'P1', b: 'P1' };
  state.edit('P2', { param: 'calc', calc });
  const before = state.slots();
  history.undo();
  assert.equal(state.slots(), initial);
  history.redo();
  const cleared = state.clear(['P1']);
  assert.deepEqual(state.slots()[1].calc, calc);
  assert.equal(state.slots()[0].source, null);
  state.restore(cleared);
  assert.equal(state.slots(), before);
  const columns = columnsOf(before).filter((c) => c.kind === 'calc');
  const model = (r) => buildMeasureModel({ columns, calcs: new Map([['P2', r]]) });
  const failed = model(calculate(operand(2, { unit: '' }), operand(1)));
  assert.equal(failed.columns[0].head, 'P2:P1÷P1');
  assert.equal(failed.columns[0].status.text, 'Units differ: no unit and V');
  assert.ok(failed.statusNote.includes(I18N.en['measure.calcNote']));
  assert.equal(model({ state: 'pending' }).columns[0].status.icon, 'busy');
  const nothing = model(calculate(operand(2), undefined));
  assert.equal(nothing.columns[0].status.text, 'No value from P2');
});
