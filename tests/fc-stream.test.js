import { assert, test } from './harness.js';
import { createRunner } from '../js/compute-jobs.js';
import { prepareFcRange } from '../js/fc-range.js';
import { createFcTrace } from '../js/fc-trace.js';

function waveform(parts, { dt = 1, hUnit = 's', maxRead = Infinity } = {}) {
  const samples = Float64Array.from(parts.flatMap(([, values]) => values));
  let first = 0;
  const segments = parts.map(([t0, values], i) => {
    const part = { first, count: values.length, t0, triggerTime: 10 + i };
    first += values.length;
    return part;
  });
  return { count: samples.length, t0: segments[0].t0, dt, hUnit, vUnit: 'V', gain: 1, offset: 0, segments,
    rawRange(first, end) {
      assert.ok(first >= 0 && end <= samples.length && end - first <= maxRead);
      return samples.subarray(first, end);
    },
  };
}

async function verify(op, C1, params, t0, expected) {
  const definition = { name: 'Fc1', op, sources: ['C1'], params };
  for (const block of [1, 2, 7]) {
    const runner = createRunner({ block, readSource: () => ({ ...C1,
      read: (first, count) => C1.rawRange(first, first + count),
    }) });
    const fields = Object.keys(expected);
    const sinks = Object.fromEntries(fields.map((key) => [key, []]));
    const job = await runner.submit({ id: 1, kind: 'fc', generation: 1, spec: { definition } }, {
      onBlock: (block) => { for (const key of fields) sinks[key].push(...block[key]); },
    });
    assert.equal(job.t0, t0);
    assert.equal(job.count, expected[fields[0]].length);
    assert.deepEqual(sinks, expected);

    const range = await prepareFcRange(definition, { C1 }, { block, tileSize: 3 });
    const checkpoints = new Float64Array(range.checkpointBytes / 8);
    const pass = Object.fromEntries(fields.map((key) => [key, []]));
    for await (const { first, data } of range.firstPass(checkpoints)) {
      for (const key of fields) {
        assert.equal(pass[key].length, first);
        pass[key].push(...data[key]);
      }
    }
    assert.deepEqual(pass, expected);
    for (let i = Math.ceil(job.count / 3) - 1; i >= 0; i--) {
      const output = await range.computeTile(i, checkpoints);
      const channels = fields.length > 1 ? output : { values: output };
      for (const key of fields) assert.deepEqual([...channels[key]], expected[key].slice(i * 3, i * 3 + 3));
    }

    const result = await createFcTrace(definition, { C1 }, { block, tileSize: 3 });
    assert.equal(result.plan.raw, 0);
    assert.equal(result.trace.count, job.count);
    if (job.count) assert.equal(result.trace.t0, t0);
    else {
      assert.equal(result.computeTile, null);
      assert.equal(result.plan.checkpoints, 0);
      assert.equal(result.plan.cache, 0);
    }
    result.dispose();
  }
}

test('B5 derivative packs unequal parts, skips one-point parts and marks bad pairs', async () => {
  const C1 = waveform([[2, [0, 2, 6, 12]], [7, [99]], [10, [9, 9, 12]], [20, [0, NaN, Infinity, -Infinity, 1]]], { dt: 0.5 });
  await verify('derivative', C1, {}, 2, { values: [4, 8, 12, 0, 6, NaN, NaN, NaN, NaN] });
  const def = { name: 'Fc1', op: 'derivative', sources: ['C1'], params: {} };
  const range = await prepareFcRange(def, { C1 });
  assert.equal(range.meta.vUnit, 'V/s');
  assert.deepEqual(range.meta.segments.map(({ first, count, t0, triggerTime }) => [first, count, t0, triggerTime]),
    [[0, 3, 2, 10], [3, 2, 10, 12], [5, 4, 20, 13]]);
  await verify('derivative', waveform([[0, [1]]]), {}, null, { values: [] });
});

test('B5 integral trims each part at a sample, uses both formulas and resets on gaps', async () => {
  const C1 = waveform([[0, [2, 4, 6, 8]]], { dt: 0.5 });
  await verify('integral', C1, {}, 0, { values: [0, 1.5, 4, 7.5] });
  await verify('integral', C1, { printedFormula: true }, 0, { values: [0, 3, 8, 15] });
  await verify('integral', C1, { multiplier: 2, adder: 1 }, 0, { values: [0, 3.5, 9, 16.5] });
  await verify('integral', C1, { start: 0.6 }, 1, { values: [0, 3.5] });
  await verify('integral', C1, { start: 1.5 }, 1.5, { values: [0] });
  await verify('integral', C1, { start: 2 }, null, { values: [] });
  const sequence = waveform([[-4, [2, 4]], [0, [2, 4, NaN, 8, 10]]]);
  await verify('integral', sequence, { start: -1 }, 0, { values: [0, 3, NaN, 0, 9] });
});

test('B5 integral restarts after both infinities and arithmetic overflow in pass and replay', async () => {
  const max = Number.MAX_VALUE;
  const C1 = waveform([[0, [max, max, 2, 4, Infinity, 8, -Infinity, 6, 8]]], { dt: 2 });
  await verify('integral', C1, {}, 0, { values: [0, NaN, 0, 6, NaN, 0, NaN, 0, 14] });
});

test('B5 FIR and direct or cascade IIR start each saved part with zero delay', async () => {
  await verify('fir', waveform([[0, [2, 4, 6, 8]], [8, [10]]]), { b: [0.5, 0.5] }, 0, { values: [1, 3, 5, 7, 5] });
  await verify('iir', waveform([[0, [2, 2, 2, 2]]]), { b: [1], a: [2, -1] }, 0, { values: [1, 1.5, 1.75, 1.875] });
  const sections = [{ b: [1], a: [1, -0.5] }, { b: [2], a: [1, -0.25] }];
  await verify('iir', waveform([[0, [1, 0, 0, NaN, 1, 0, 0]]]), { sections }, 0,
    { values: [2, 1.5, 0.875, NaN, 2, 1.5, 0.875] });
});

test('B5 saved sweeps share a closed first grid with bounded alignment, gaps and both bounds', async () => {
  for (const hUnit of ['s', 'Hz']) {
    const C1 = waveform([[0, [0, 2, 4, 6, 8]], [0.5, [10, 14, 18]]], { hUnit, maxRead: 4 });
    await verify('average', C1, { sweeps: 10 }, 1, { values: [7, 10] });
    await verify('envelope', C1, { sweeps: 2 }, 1, { low: [2, 4], high: [12, 16] });
    await verify('floor', C1, { sweeps: 2 }, 1, { values: [2, 4] });
    await verify('roof', C1, { sweeps: 2 }, 1, { values: [12, 16] });
  }
  await verify('envelope', waveform([[0, [0, 2, 4]], [0.5, [10, NaN, 18]]]), { sweeps: 2 }, 1,
    { low: [NaN, NaN], high: [NaN, NaN] });
  await verify('envelope', waveform([[0, [0, 2, 4]], [2, [12]]]), { sweeps: 2 }, 2, { low: [4], high: [12] });
  await verify('envelope', waveform([[0, [0, 2, 4]], [3, [12]]]), { sweeps: 2 }, null, { low: [], high: [] });
  await verify('envelope', waveform([[0, [0, 2, 4]], [0.25, []]]), { sweeps: 2 }, null, { low: [], high: [] });
  await verify('average', waveform([[0, [0, 2, 4]], [0.25, [12]]]), { sweeps: 2 }, null, { values: [] });
});

test('B5 Continuous replays all saved segments with its limited weight', async () => {
  const C1 = waveform([[0, [0]], [0, [4]], [0, [8]], [0, [12]]]);
  await verify('average', C1, { sweeps: 2 }, 0, { values: [2] });
  await verify('average', C1, { sweeps: 4 }, 0, { values: [6] });
  const definition = { name: 'Fc1', op: 'average', sources: ['C1'], params: { sweeps: 2, mode: 'continuous' } };
  const result = await createFcTrace(definition, { C1 }, { block: 1 });
  assert.ok(Math.abs((await result.computeTile(0))[0] - 20 / 3) < 1e-12);
  result.dispose();
});
