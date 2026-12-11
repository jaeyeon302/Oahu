import { test, assert } from './harness.js';
import { concatenate, readMat } from './mat-reader.js';
import { createComputedTraceBuilder, planFcMemory } from '../js/fc-trace.js';
import { datChunks, matDataByteLength, matDataParts, matParts, traceParts } from '../js/export.js';
import { estimateFcDatBytes, exportWindows, fcExportEntries, matFileParts, planExport } from '../js/export-dialog.js';
import { APP_VERSION } from '../js/version.js';

const recipe = { name: 'Fc1', op: 'eres', sources: ['C1'], params: { bits: 1.5 } };
const invert = { name: 'Fc2', op: 'invert', sources: ['C1'], params: {} };
const full = { count: 6, t0: 0, dt: 1, hUnit: 's', vUnit: 'V' };
const fixedTime = new Date('2026-12-11T00:00:00Z');

function trace(values, def = invert, { meta = full, tileSize = 3, tiled = false, gain, offset, computeTile } = {}) {
  const grid = { ...meta, name: def.name };
  const ArrayType = values.constructor;
  const plan = planFcMemory(grid, { ArrayType, tileSize, forceTiled: tiled });
  const builder = createComputedTraceBuilder(grid, plan, { ArrayType, gain, offset, computeTile });
  builder.push(values);
  return builder.finish();
}

function entries(def, channels, status = {}) {
  return fcExportEntries({
    items: [{ name: def.name, def, result: { channels } }], defOf: () => null, ...status,
  });
}

async function collect(parts) {
  const out = [];
  for await (const part of parts) out.push(part);
  return out;
}

test('Fc export selects its own Hz window, lists each channel, and keeps settings for both channels', () => {
  assert.deepEqual(fcExportEntries(null), { entries: [], pending: [], unavailable: [] });
  const values = Float64Array.of(1, 2, 3, 4, 5, 6);
  const def = { name: 'Fc2', op: 'spack', sources: ['C1', 'C2'], params: {} };
  const data = trace(values, def, { meta: { ...full, hUnit: 'Hz', t0: 300, dt: 5 } });
  const found = entries(def, { real: data, imaginary: data }, { pending: ['Fc3'], unavailable: ['Fc8'] });
  assert.deepEqual(found.entries.map(({ header }) => header.name), ['Fc2_real', 'Fc2_imaginary']);
  assert.deepEqual([found.pending, found.unavailable], [['Fc3'], ['Fc8']]);
  const windows = exportWindows({}, {}, found.entries);
  assert.deepEqual(windows, { Fc2: { tStart: 300, tEnd: 330 } });
  const plan = planExport({ format: 'mat', traces: found.entries, window: (n) => windows[n], budget: 0 });
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(plan.items.map(({ count, variable }) => [count, variable]), [[6, 'Fc2_real'], [6, 'Fc2_imaginary']]);
  const own = planExport({ format: 'dat', traces: found.entries, window: (name) =>
    name === 'Fc2' ? { tStart: 310, tEnd: 320 } : { tStart: 0, tEnd: 1 } });
  assert.deepEqual(own.items.map(({ parts }) => parts.map(({ index, count }) => [index, count])), [[[2, 3]], [[2, 3]]]);
});

test('Fc DAT keeps calibrated numeric data and the operation tag in the name for both DAT formats', () => {
  const data = trace(Int16Array.of(-10, -3, 2, 7, 12, 15), recipe, { gain: 0.25, offset: -1,
    meta: { ...full, t0: -2, dt: 0.29 } });
  const listed = entries(recipe, { values: data }).entries;
  const options = { traces: listed, budget: 0, counter: 3 };
  const plan = planExport({ ...options, format: 'dat', title: 'RunA' });
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.files[0].name, 'Fc1--RunA-ERes-1p5bit--00003.dat');
  assert.equal(planExport({ ...options, title: 'Trace', format: 'dat-amplitude' }).files[0].name, 'Fc1--ERes-1p5bit--00003.dat');
  assert.equal(planExport({ ...options, title: 'Trace', format: 'mat' }).files[0].name, 'Fc1--ERes-1p5bit--00003.mat');
  const { parts } = plan.items[0];
  const two = [...datChunks(data, { parts, subformat: 'time+amplitude' })].join('');
  assert.equal(two, '-2 -1.5\r\n-1.71 0.25\r\n-1.42 1.5\r\n-1.13 2.75\r\n-0.84 4\r\n-0.55 4.75\r\n');
  assert.equal([...datChunks(data, { parts, subformat: 'amplitude' })].join(''), '-1.5\r\n0.25\r\n1.5\r\n2.75\r\n4\r\n4.75\r\n');
  assert.ok(Math.abs(estimateFcDatBytes(data, parts, 'time+amplitude') / two.length - 1) < 0.1);
  const rejected = planExport({ ...options, format: 'original' });
  assert.equal(rejected.errors[0].key, 'export.error.noTraces');
});

test('mixed MAT export preserves notebook bytes and writes ragged Fc values and provenance', async () => {
  const parts = [{ first: 0, count: 4, t0: 0 }, { first: 4, count: 2, t0: -1 }];
  const values = Float64Array.of(0, 1.25, NaN, -4, 5, 7.5);
  const data = trace(values, invert, { meta: { ...full, segments: parts } });
  const def = { ...invert, sources: ['Zc1'] };
  const fcs = entries(def, { values: data }, { defOf: (n) => n === 'Fc1' ? recipe : null,
    sourceOf: (n) => n === 'Zc1' ? 'Fc1' : n });
  const header = { name: 'C1', gain: 0.125, offset: 1, dt: 1, t0: 1, count: 3, segmentCount: 1,
    hUnit: 's', vUnit: 'V', segments: [] };
  const raw = Int8Array.of(1, 2, 3);
  const plan = planExport({ traces: [{ header }, ...fcs.entries], format: 'mat', window: (name) =>
    name === 'Fc2' ? { tStart: 1, tEnd: 2 } : null });
  let loads = 0;
  const bytes = concatenate(await collect(matFileParts(plan.items, (item) => {
    loads++;
    assert.equal(item.name, 'C1');
    return { ...header, raw };
  }, { now: fixedTime })));
  assert.equal(loads, 1);
  assert.equal(plan.files[0].size, bytes.byteLength);
  assert.deepEqual(plan.warnings.map((m) => m.key), ['export.warn.padded']);
  const [loan, computed] = readMat(bytes);
  assert.deepEqual(loan, readMat(concatenate([...matParts([{ trace: { ...header, raw } }], { now: fixedTime })]))[0]);
  const { value } = computed;
  assert.deepEqual(Object.keys(value), ['t', 'y', 'dt', 't0', 'unit_x', 'unit_y', 'name', 'source', 'processing', 'recipe', 'software']);
  assert.deepEqual(value.t.shape, [3, 2]);
  assert.deepEqual(value.t.value, [1, 2, 3, 0, NaN, NaN]);
  assert.deepEqual(value.y.value, [1.25, NaN, -4, 7.5, NaN, NaN]);
  assert.equal(value.source.value, 'Zc1');
  const recipes = JSON.parse(value.recipe.value);
  assert.deepEqual(recipes.map(({ name, op, sources }) => [name, op, sources]), [
    ['Fc2', 'invert', ['Zc1']], ['Fc1', 'eres', ['C1']],
  ]);
  assert.equal(recipes[1].params.bits, 1.5);
  assert.ok(typeof recipes[1].params.model === 'string');
  assert.equal(value.software.value, 'oahu ' + APP_VERSION);
});

test('MAT reads ERes codes in bounded tiles, tests metadata length, and reports oversize variables', async () => {
  const source = Int16Array.of(0, 2, 4, 6, 8, 10);
  const calls = [];
  const data = trace(source, recipe, {
    tiled: true, tileSize: 3, gain: 0.5, offset: 3,
    computeTile(tile) { calls.push(tile); return source.slice(tile * 3, tile * 3 + 3); },
  });
  try {
    const item = { trace: data, parts: traceParts(data, { tStart: 1, tEnd: 4 }), extra: [['recipe', 'hello']] };
    const bytes = concatenate(await collect(matDataParts([item])));
    assert.deepEqual(calls, [0, 1]);
    assert.equal(matDataByteLength([item]), bytes.length);
    assert.deepEqual(readMat(bytes)[0].value.y.value, [-2, -1, 0, 1]);
    assert.throws(() => matDataByteLength([{ ...item, extra: [['t', 'reserved']] }]), /invalid extra MAT fields/);
    const virtual = { ...data, count: 300_000_000 };
    const huge = entries(recipe, { values: virtual }).entries;
    assert.equal(planExport({ traces: huge, format: 'mat', budget: 0 }).errors[0].key, 'export.error.matLimit');
    assert.equal(planExport({ traces: huge, format: 'dat', budget: 0 }).errors.length, 0);
  } finally { data.dispose(); }
});

test('Fc DAT and MAT abort the shared read of a tile while it is still computing', async () => {
  for (const output of ['dat', 'mat']) {
    const markers = new Set();
    const signal = { aborted: false, addEventListener: (_, fn) => markers.add(fn), removeEventListener: (_, fn) => markers.delete(fn) };
    const source = Float64Array.of(0, 1, 2, 3, 4, 5);
    let onRead, giveSamples;
    const started = new Promise((resolve) => { onRead = resolve; });
    const holding = new Promise((resolve) => { giveSamples = resolve; });
    const data = trace(source, invert, { tiled: true, computeTile(_tile, ctl) { onRead(ctl); return holding; } });
    let held = 0;
    data.reserveRawRead = () => { held++; return () => { held--; }; };
    try {
      const parts = traceParts(data);
      const iterable = output === 'dat' ? datChunks(data, { parts, signal }) : matDataParts([{ trace: data, parts }], { signal });
      const done = collect(iterable);
      const tile = await started;
      signal.aborted = true;
      for (const mark of markers) mark();
      assert.equal(tile.aborted, true);
      assert.equal(held, 1);
      giveSamples(source.slice(0, 3));
      await assert.rejects(() => done, /aborted/);
      assert.equal(markers.size, 0);
      assert.equal(held, 0);
    } finally {
      giveSamples(source.slice(0, 3));
      data.dispose();
    }
  }
});
