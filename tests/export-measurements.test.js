import { assert, test } from './harness.js';
import { measurementParts, measurementStatus, planExport } from '../js/export-dialog.js';

test('CSV export plans for the table regardless of trace selection and explains unavailable tables', () => {
  const table = (shown, count) => ({ available: true, shown: () => shown, count: () => count });
  const opts = { traces: [], format: 'measurements', title: 'Trace', counter: 3 };
  for (const [measure, key] of [[undefined, 'noScope'], [table(false, 5), 'hidden'],
    [table(true, 0), 'none'], [{ available: false }, 'none']]) {
    const plan = planExport({ ...opts, measurements: measurementStatus(measure) });
    assert.equal(plan.errors[0].key, 'export.measure.' + key);
  }
  const plan = planExport({ ...opts, measurements: measurementStatus(table(true, 2)) });
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.files[0].name, 'Measure--Trace--00003.csv');
  assert.equal(plan.count, 2);
  assert.equal(plan.exact, false);
  const invalid = planExport({ ...opts, counter: -1, measurements: measurementStatus(table(true, 2)) });
  assert.equal(invalid.errors[0].key, 'export.error.counter');
});

test('CSV waits for the current measure generation, writes UTF-8 BOM, and omits superseded values', async () => {
  const phases = [];
  let value = 1;
  const table = {
    async settled({ onProgress }) { onProgress({ done: 0, total: 1 }); value = -123.5; onProgress({ done: 1, total: 1 }); },
    snapshot() { return { version: 1, profile: 'hdo', rows: [{ slot: 'P1', parameter: 'mean', value, status: 'ok' }] }; },
  };
  const parts = measurementParts(table, { onProgress: (p) => phases.push(p.done) });
  const { value: csv } = await parts.next();
  assert.deepEqual(phases, [0, 1]);
  assert.ok(csv.startsWith('\ufeffslot,'));
  assert.ok(csv.includes('-123.5'));
  assert.equal((await parts.next()).done, true);
});

test('a cancelled CSV wait cannot take the measurement snapshot', async () => {
  const signal = { aborted: false };
  const table = {
    async settled({ signal: active }) { assert.equal(active, signal); active.aborted = true; },
    snapshot() { throw new Error('Unexpected snapshot'); },
  };
  const output = measurementParts(table, { signal });
  await assert.rejects(() => output.next(), /abort/i);
});
