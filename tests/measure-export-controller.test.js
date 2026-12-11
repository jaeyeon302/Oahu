import { assert, test } from './harness.js';
import { BUDGET_KEY } from '../js/compute-jobs.js';
import { decimalBytes } from '../js/format.js';
import { validateMeasureSnapshot } from '../js/measure-csv.js';
import { buildMeasureModel, buildMeasureSnapshot, createMeasureWaiters } from '../js/measure-table.js';
import { slotFromEntry } from '../js/measure-slots.js';

const slot = (number, param, extra) => slotFromEntry({ slot: 'P' + number, param, ...extra });
const mean = (number) => slot(number, 'mean', { source: 'c1', engine: 'Mean' });
const single = { name: 'C1', unit: 'S', vUnit: 'V', key: 'current', segmentCount: 1, last: 0,
  spec: { window: { tStart: 1, tEnd: 2 } } };
const result = { segments: [{ segment: 0, measurements: { values: { mean: 1.23456789 }, flags: [] } }] };

test('measurement CSV snapshot suppresses stale values and retains numeric settled statuses', () => {
  const error = Object.assign(new Error(BUDGET_KEY), { key: BUDGET_KEY, vars: { bytes: 20000, available: 10 } });
  const setup = { columns: [mean(1), mean(2), mean(3)], inputs: [single, single, single],
    views: [{ result }, { result, pending: true }, { error }], defs: { gate: { start: 1, stop: 2 } },
    signalName: () => 'Example signal' };
  const snap = buildMeasureSnapshot(setup);
  assert.deepEqual(validateMeasureSnapshot(snap), { ok: true, errors: [] });
  assert.deepEqual(snap.rows.map(({ value, status, statusVars }) => [value, status, statusVars]), [
    [1.23456789, 'ok', null], [null, 'computing', null], [null, 'memory', { bytes: 20000, available: 10 }],
  ]);
  const row = snap.rows[0];
  assert.equal(row.source1, 'C1');
  assert.equal(row.source1Signal, 'Example signal');
  assert.deepEqual(row.range, { mode: 'window', unit: 's', start: 1, end: 2 });
  assert.deepEqual(row.notes, ['gate-ignored']);
  const model = buildMeasureModel({ ...setup, t: (key, vars) => key + JSON.stringify(vars ?? {}) });
  assert.ok(model.columns[2].status.text.includes(decimalBytes(20000)));
  assert.equal(model.columns[1].stale, true);
});

test('measurement CSV snapshot shares pair, histogram, header, CALCx and THD results', () => {
  const thd = { frequency: 50, window: 'hann', f0From: 'suggested' };
  const columns = [
    slot(1, 'phase', { source: 'C1', source2: 'C2', segment: 1 }),
    slot(2, 'totp', { source: 'Fc1', range: { mode: 'record' } }),
    slot(3, 'dtrig', { source: 'C2', engine: 'DTRIG' }),
    slot(4, 'calc', { calc: { a: 'P1', op: 'add', b: 'P2' } }),
    slot(5, 'thd', { source: 'C1', thd }),
  ];
  const pairSummaryOf = () => ({ value: 90, count: 1, status: 'ok' });
  const histogramSummaryOf = () => ({ value: 19, count: 1, status: 'ok' });
  const calcs = new Map([['P4', { state: 'none', status: 'calc-unit-mismatch', vars: { a: '°', b: '' } }]]);
  const inputs = [
    { jobs: [{ key: 'one' }, { key: 'two' }], names: ['C1', 'C2'], name: 'C1',
      window: { tStart: 1, tEnd: 2 }, unit: 's', segmentCount: 2 },
    { ...single, name: 'Fc1', spec: { window: null } },
    { name: 'C2', header: { segmentCount: 2, segments: [{ triggerTime: 0 }, { triggerTime: .001 }] } },
    {},
    single,
  ];
  const views = [{ result: [{}, {}] }, { result: {} }, {}, {}, { result: { segments: [
    { segment: 0, measurements: { thd: { value: 10.012, f0Estimate: 50.2, highestHarmonic: 9,
      status: 'ok', warnings: ['f0-off-peak'] } } },
  ] } }];
  const snap = buildMeasureSnapshot({ columns, inputs, views, calcs, pairSummaryOf, histogramSummaryOf });
  assert.deepEqual(validateMeasureSnapshot(snap), { ok: true, errors: [] });
  const [pair, histogram, header, calc, distortion] = snap.rows;
  assert.deepEqual(pair.segments, { mode: 'one', index: 1, count: 2 });
  assert.deepEqual([pair.source1, pair.source2, pair.value, pair.unit], ['C1', 'C2', 90, '°']);
  assert.deepEqual([histogram.range.mode, histogram.value, histogram.unit], ['record', 19, null]);
  assert.deepEqual([header.origin, header.value, header.range, header.notes], ['header', .001, null, ['estimated']]);
  assert.deepEqual([calc.origin, calc.parameter, calc.source1, calc.source2, calc.engine], ['calc', 'calc', 'P1', 'P2', 'ADD']);
  assert.deepEqual(calc.statusVars, { a: '°', b: '' });
  assert.deepEqual(distortion.thd, { f0: 50, window: 'hann', f0Mode: 'auto', highestHarmonic: 9,
    f0Estimate: 50.2, warnings: ['f0-off-peak'] });
});

test('measurement waiters follow current progress and cancel only their own wait', async () => {
  let next = { done: 0, total: 2 };
  const timers = new Map();
  const wait = createMeasureWaiters({ progress: () => next, unavailable: () => null,
    setTimer(fn) { const key = {}; timers.set(key, fn); return key; },
    clearTimer: (key) => timers.delete(key) });
  const progress = [];
  const listeners = new Set();
  const signal = { aborted: false, addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn) };
  const cancelled = assert.rejects(() => wait.settled({ signal, timeout: 20 }), /aborted/);
  const current = wait.settled({ onProgress: ({ done, total }) => progress.push([done, total]) });
  signal.aborted = true;
  for (const abort of listeners) abort();
  await cancelled;
  assert.equal(timers.size, 0);
  assert.equal(listeners.size, 0);
  wait.notify(); // Unchanged progress does not do extra UI work.
  next = { done: 1, total: 3 };
  wait.notify();
  next = { done: 3, total: 3 };
  wait.notify();
  assert.equal(await current, true);
  assert.deepEqual(progress, [[0, 2], [1, 3], [3, 3]]);
  assert.equal(await wait.settled(), true);
});

test('measurement wait timeouts and hiding clean up timers and signals', async () => {
  let hidden = false, expire;
  let subscriptions = 0, cleared = 0;
  const signal = {
    addEventListener() { subscriptions++; },
    removeEventListener() { subscriptions--; },
  };
  const wait = createMeasureWaiters({ progress: () => ({ done: 0, total: 1 }),
    unavailable: () => hidden ? new Error('measure table hidden') : null,
    setTimer(fn) { expire = fn; return 1; }, clearTimer() { cleared++; } });
  const timeout = wait.settled({ signal, timeout: 50 });
  expire();
  assert.equal(await timeout, false);
  const pending = assert.rejects(() => wait.settled({ signal, timeout: 50 }), /hidden/);
  hidden = true;
  wait.rejectAll(new Error('measure table hidden'));
  await pending;
  assert.equal(subscriptions, 0);
  assert.equal(cleared, 2);
  await assert.rejects(() => wait.settled(), /hidden/);
});
