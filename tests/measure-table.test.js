// Measure table (js/measure-table.js): columns, headers, inputs, reading, summaries, jobs, value
// text and the render model. DOM-free; invented values only.
import { test, assert } from './harness.js';
import { buildLss, buildTrc } from './fixtures.js';
import { decodeText, fromBytes, parseLss } from '../js/lnb.js';
import { measureDefs } from '../js/lss-defs.js';
import { parseTrcHeader } from '../js/trc.js';
import { boundary, createRunner } from '../js/compute-jobs.js';
import { createMeasurementAccumulator } from '../js/measure.js';
import { formatStep } from '../js/descriptors.js';
import { UNIT_SPACE } from '../js/format.js';
import { FORBIDDEN_KO_TERMS } from '../tools/i18n-lint.js';
import {
  I18N, MAX_COLUMNS, buildMeasureModel, columnInput, createMeasureJobs, createMeasureTable, headText, initialShown, measureSource,
  rangeKey, resolveSource, stepPower, summarize, summaryCache, tableColumns, traceReader,
} from '../js/measure-table.js';

const setup = (extra) => parseLss(decodeText(buildLss({ extra })));
const u = (s) => s.replace(/ /g, UNIT_SPACE); // expected texts are written with a plain space
const fillEn = (key, vars) => String(I18N.en[key] ?? key).replace(/\{(\w+)\}/g, (all, k) => (vars?.[k] !== undefined ? String(vars[k]) : all));
const tick = async (n = 4) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

// The example's alias form: Set Measure = XStreamDSO.Measure, Set P1 = Measure.P1.
function slotLines(n, props) {
  return [`Set P${n} = Measure.P${n}`, ...Object.entries(props).map(([k, v]) => `P${n}.${k} = ${v}`)];
}
const TABLE = [
  'Set Measure = XStreamDSO.Measure',
  'Measure.ShowMeasure = True', 'Measure.StatsOn = False', 'Measure.HistoOn = False',
  ...slotLines(1, { ParamEngine: '"Mean"', Source1: '"C1"', View: 'True' }),
  ...slotLines(2, { ParamEngine: '"pkpk"', Source1: '"C1"', View: 'True', GateStart: 1, GateStop: 9 }),
  ...slotLines(3, { ParamEngine: '"NumPoints"', Source1: '"C1"', View: 'True' }),
  ...slotLines(4, { ParamEngine: '"Null"', View: 'False' }),
  ...slotLines(5, { ParamEngine: '"None"', Source1: '"C1"' }),
  ...slotLines(6, { ParamEngine: '"Skew"', Source1: '"C1"', Source2: '"C2"', View: 'True' }),
  ...slotLines(7, { ParamEngine: '"rms"', Source1: '"C1"', View: 'False' }),
  ...slotLines(8, { ParamEngine: '"HalfPeriod"', Source1: '"C1"', Source2: '"C2"', View: 'True' }),
  ...slotLines(9, { ParamEngine: '"thd"', Source1: '"C1"' }),
  ...slotLines(11, { ParamEngine: '"FutureEngine"', Source1: '"C3"' }),
  ...slotLines(12, { ParamEngine: '"rms"', Source2: '"TP01"' }),
];

// ---- 1. I18N -----------------------------------------------------------------------------------

test('measure table I18N: same keys and placeholders in EN and KO, every status code, Korean terms', () => {
  const { en, ko } = I18N;
  const holders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  assert.deepEqual(Object.keys(ko).sort(), Object.keys(en).sort());
  assert.equal(Object.keys(en).length, 27);
  for (const key of Object.keys(en)) {
    assert.ok(en[key].trim() && ko[key].trim(), key);
    assert.equal(holders(ko[key]), holders(en[key]), key);
    for (const term of Object.keys(FORBIDDEN_KO_TERMS)) assert.ok(!ko[key].includes(term), `${key}: ${term}`);
  }
  for (const code of ['computing', 'waiting', 'missing-source', 'read-failed', 'no-range', 'no-data', 'insufficient-data', 'partial-data',
    'clipped', 'numeric-overflow', 'unit', 'failed']) assert.ok(en[`compute.status.${code}`], code);
  for (const code of ['ok', 'not-computed', 'last-segment-empty']) assert.ok(en[`measure.status.${code}`], code);
  assert.ok(en['compute.memory-budget']);
  assert.ok(ko['measure.about'].includes('표시 범위'));
  assert.ok(!ko['measure.about'].includes('창'));
});

// ---- 2. Columns --------------------------------------------------------------------------------

test('tableColumns: one column per slot index, gaps and off slots empty, mnemonics, guess, gate, Source1', () => {
  const defs = measureDefs(setup(TABLE));
  const { columns, total } = tableColumns(defs);
  assert.equal(total, 12);
  assert.deepEqual(columns.map((c) => c.slot), ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'P11', 'P12']);
  const kinds = Object.fromEntries(columns.map((c) => [c.slot, c.kind]));
  assert.deepEqual(kinds, { P1: 'scalar', P2: 'scalar', P3: 'scalar', P4: 'empty', P5: 'empty', P6: 'other', P7: 'empty',
    P8: 'other', P9: 'other', P10: 'empty', P11: 'other', P12: 'scalar' });
  assert.deepEqual(columns.filter((c) => c.kind !== 'empty').map((c) => c.mnemonic),
    ['mean', 'pkpk', 'npoints', 'skew', 'hper', 'thd', 'futureengine', 'rms']);
  assert.deepEqual(columns.filter((c) => c.guess).map((c) => c.slot), ['P3']);
  assert.deepEqual(columns[1].gate, [1, 9]);
  assert.deepEqual(columns[0].gate, [null, null]);
  assert.equal(columns[11].source, null);
  assert.equal(columns[0].source, 'C1');
  assert.deepEqual(columns[5].sources, ['C1', 'C2']);
  assert.equal(columns[3].mnemonic, null);
});

test('initialShown follows ShowMeasure, else whether a slot is defined; no Setup.lss: unavailable', () => {
  const shown = (lines) => { const defs = measureDefs(setup(lines)); return initialShown(defs, tableColumns(defs).columns); };
  const nulls = [...slotLines(1, { ParamEngine: '"Null"', View: 'False' }), ...slotLines(2, { ParamEngine: '"Null"', View: 'False' })];
  assert.equal(shown(TABLE), true);
  assert.equal(shown(TABLE.map((l) => l.replace('ShowMeasure = True', 'ShowMeasure = False'))), false);
  assert.equal(shown(['Set Measure = XStreamDSO.Measure', 'Measure.ShowMeasure = True', ...nulls]), true);
  assert.equal(shown(['Set Measure = XStreamDSO.Measure', ...nulls]), false);
  assert.equal(shown(['Set Measure = XStreamDSO.Measure', ...slotLines(3, { ParamEngine: '"Mean"', Source1: '"C1"' })]), true);
  const none = measureDefs(null);
  assert.deepEqual(tableColumns(none), { columns: [], total: 0 });
  assert.equal(initialShown(none, []), false);
});

test('tableColumns caps at MAX_COLUMNS and counts every slot; a lone huge index stays cheap', () => {
  const lines = ['Set Measure = XStreamDSO.Measure'];
  for (let i = 1; i <= 65; i++) lines.push(`Measure.P${i}.ParamEngine = "Mean"`, `Measure.P${i}.Source1 = "C1"`);
  const capped = tableColumns(measureDefs(setup(lines)));
  assert.equal(capped.columns.length, MAX_COLUMNS);
  assert.equal(capped.total, 65);
  const lone = tableColumns({ slots: [{ slot: 'P20000', engine: 'Mean', param: 'mean', raw: {} }] });
  assert.equal(lone.columns.length, MAX_COLUMNS);
  assert.equal(lone.total, 20000);
  assert.ok(lone.columns.every((c) => c.kind === 'empty'));
});

// ---- 3-5. Header text, source names, range keys ------------------------------------------------

test('headText: slot, colon, mnemonic, sources in parentheses; empty slot "- - -"', () => {
  const display = (w) => (w === 'C1' ? 'Ia' : w);
  const col = (slot, kind, o = {}) => ({ slot, kind, mnemonic: null, source: null, sources: [], ...o });
  assert.equal(headText(col('P1', 'scalar', { mnemonic: 'mean', source: 'C1' }), display), 'P1:mean(Ia)');
  assert.equal(headText(col('P3', 'scalar', { mnemonic: 'mean', source: 'C2' }), display), 'P3:mean(C2)');
  assert.equal(headText(col('P6', 'scalar', { mnemonic: 'rms', source: 'C9' }), display), 'P6:rms(C9)');
  assert.equal(headText(col('P12', 'scalar', { mnemonic: 'rms', sources: ['TP01'] }), display), 'P12:rms');
  assert.equal(headText(col('P7', 'empty'), display), 'P7:- - -');
  const { columns } = tableColumns(measureDefs(setup(TABLE)));
  assert.deepEqual(columns.map((c) => headText(c, display)), ['P1:mean(Ia)', 'P2:pkpk(Ia)', 'P3:npoints(Ia)', 'P4:- - -',
    'P5:- - -', 'P6:skew(Ia,C2)', 'P7:- - -', 'P8:hper(Ia)', 'P9:thd(Ia)', 'P10:- - -', 'P11:futureengine(C3)', 'P12:rms']);
});

test('headers use Source2 only for recognized two-source engines', () => {
  const engines = ['HalfPeriod', 'FutureEngine', 'Skew', 'Phase', 'Phase Difference', 'DTLEV',
    'Delta Time @ Level', 'DTime@Level', 'DT@LV', 'Setup', 'HoldLev'];
  const lines = ['Set Measure = XStreamDSO.Measure', ...engines.flatMap((engine, i) => slotLines(i + 1, {
    ParamEngine: `"${engine}"`, Source1: '"C1"', Source2: '"C2"', Source3: '"C3"',
  }))];
  lines.push(...slotLines(12, { ParamEngine: '"Skew"', Source1: '"C1"', Source3: '"C3"' }));
  const { columns } = tableColumns(measureDefs(setup(lines)));
  const display = (w) => (w === 'C1' ? 'Ia' : w);
  assert.deepEqual(columns.map((c) => headText(c, display)), [
    'P1:hper(Ia)', 'P2:futureengine(Ia)', 'P3:skew(Ia,C2)', 'P4:phase(Ia,C2)', 'P5:phase difference(Ia,C2)',
    'P6:dtlev(Ia,C2)', 'P7:delta time @ level(Ia,C2)', 'P8:dtime@level(Ia,C2)', 'P9:dt@lv(Ia,C2)',
    'P10:setup(Ia,C2)', 'P11:holdlev(Ia,C2)', 'P12:skew(Ia)',
  ]);
});

test('resolveSource: exact, else one case-insensitive match; never a prefix', () => {
  assert.equal(resolveSource('C1', ['C1', 'C2']), 'C1');
  assert.equal(resolveSource('c2', ['C1', 'C2']), 'C2');
  assert.equal(resolveSource('ca', ['Ca', 'CA']), null);
  assert.equal(resolveSource('Ca', ['Ca', 'CA']), 'Ca');
  assert.equal(resolveSource('TP01', ['C1', 'C2']), null);
  assert.equal(resolveSource('C', ['C1']), null);
  assert.equal(resolveSource(3, ['C1']), null);
  assert.equal(resolveSource(null, ['C1']), null);
});

test('rangeKey: source, unit, window, record and revision matter; slot and parameter do not', () => {
  const base = { source: 'C1', unit: 'S', window: { tStart: 0, tEnd: 1 } };
  const k = rangeKey(base);
  for (const other of [{ source: 'C2' }, { unit: 'Hz' }, { window: { tStart: 0.5, tEnd: 1 } }, { window: { tStart: 0, tEnd: 2 } },
    { revision: 1 }, { window: null }]) assert.ok(rangeKey({ ...base, ...other }) !== k, JSON.stringify(other));
  assert.equal(rangeKey({ ...base, slot: 'P2', param: 'rms' }), k);
  assert.ok(rangeKey({ ...base, window: null }).includes('"record"'));
});

// ---- 6. Column inputs --------------------------------------------------------------------------

function fakeCtx(o = {}) {
  const asked = [];
  const ctx = {
    names: () => o.names ?? ['C1', 'C2', 'F1', 'Zc1'],
    sourceOf: (n) => (n === 'Zc1' ? 'C1' : n),
    header: (src) => { asked.push(src); return Object.hasOwn(o.headers ?? {}, src) ? o.headers[src] : { vUnit: 'V', segmentCount: 1 }; },
    failed: (src) => (o.failed ?? []).includes(src),
    unitOf: (n) => (o.units ?? {})[n] ?? 'S',
    windowOf: (n) => (Object.hasOwn(o.windows ?? {}, n) ? o.windows[n] : { tStart: -1, tEnd: 1 }),
    revision: () => 0,
  };
  return { ctx, asked };
}
const scalar = (o) => ({ slot: 'P1', kind: 'scalar', param: 'mean', mnemonic: 'mean', source: 'C1', sources: ['C1'], gate: [null, null], ...o });

test('columnInput: empty, not computed, missing source, read failure, waiting, unit and range checks', () => {
  assert.deepEqual(columnInput({ kind: 'empty' }, fakeCtx().ctx), { status: null });
  assert.deepEqual(columnInput({ kind: 'other' }, fakeCtx().ctx), { status: 'not-computed' });
  assert.deepEqual(columnInput(scalar({ source: 'C9' }), fakeCtx().ctx), { status: 'missing-source', vars: { name: 'C9' } });
  assert.deepEqual(columnInput(scalar({ source: null }), fakeCtx().ctx), { status: 'missing-source', vars: { name: '—' } });
  const failed = fakeCtx({ failed: ['C1'] });
  assert.equal(columnInput(scalar(), failed.ctx).status, 'read-failed');
  assert.deepEqual(failed.asked, []); // a failed load is not read again
  assert.equal(columnInput(scalar(), fakeCtx({ headers: { C1: null } }).ctx).status, 'read-failed');
  const reading = fakeCtx({ headers: { C1: undefined } });
  const waiting = columnInput(scalar({ source: 'c1' }), reading.ctx);
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.key, undefined);
  assert.deepEqual(reading.asked, ['C1']);
  assert.deepEqual(columnInput(scalar({ param: 'area' }), fakeCtx({ headers: { C1: { vUnit: ' dBm ', segmentCount: 1 } } }).ctx),
    { name: 'C1', status: 'unit', vars: { unit: 'dBm' } });
  assert.equal(columnInput(scalar(), fakeCtx({ windows: { C1: null } }).ctx).status, 'no-range');
  assert.equal(columnInput(scalar(), fakeCtx({ windows: { C1: { tStart: 0, tEnd: Infinity } } }).ctx).status, 'no-range');
  assert.equal(columnInput(scalar(), fakeCtx({ windows: { C1: { tStart: 1, tEnd: 1 } } }).ctx).status, 'no-range');
});

test('columnInput: an FFT waits for its header, then gets its Hz window; Zc and segments', () => {
  const fft = scalar({ param: 'xMax', source: 'F1' });
  // Before the header the unit is not settled, though windowOf would give the seconds view.
  const before = columnInput(fft, fakeCtx({ headers: { F1: undefined }, units: { F1: undefined }, windows: { F1: { tStart: -1, tEnd: 1 } } }).ctx);
  assert.equal(before.status, 'waiting');
  assert.equal(before.key, undefined);
  const after = columnInput(fft, fakeCtx({ headers: { F1: { vUnit: 'dBm', segmentCount: 1 } }, units: { F1: 'Hz' },
    windows: { F1: { tStart: 0, tEnd: 5000 } } }).ctx);
  assert.equal(after.status, undefined);
  assert.equal(after.key, rangeKey({ source: 'F1', unit: 'Hz', window: { tStart: 0, tEnd: 5000 } }));
  assert.ok(after.key.includes('"Hz"'));
  const win = { tStart: -2, tEnd: 3, extra: 1 };
  const zoom = columnInput(scalar({ source: 'Zc1' }), fakeCtx({ windows: { Zc1: win }, headers: { C1: { vUnit: 'A', segmentCount: 3 } } }).ctx);
  assert.equal(zoom.name, 'Zc1');
  assert.equal(zoom.spec.source, 'C1');
  assert.equal(zoom.spec.edges, false);
  assert.deepEqual(zoom.spec.window, { tStart: -2, tEnd: 3 });
  assert.ok(zoom.spec.window !== win);
  assert.equal(zoom.segmentCount, 3);
  assert.equal(zoom.vUnit, 'A');
  assert.equal(zoom.key, rangeKey({ source: 'C1', unit: 'S', window: { tStart: -2, tEnd: 3 } }));
});

// ---- 7-9. Reading and the runner ----------------------------------------------------------------

const header = (o) => ({ count: 10, dt: 1, t0: 0, segmentCount: 1, pointsPerSegment: 10, segments: [], header: {}, hUnit: 'S', vUnit: 'V', ...o });

test('measureSource: parts per segment, closed window, valid points, misses and the edge tolerance', () => {
  const valid = header({ header: { FIRST_VALID_PNT: 2, LAST_VALID_PNT: 7 } });
  assert.deepEqual(measureSource(valid, { tStart: 1, tEnd: 5.5 }, null).segments, [{ first: 2, base: 0, count: 4, t0: 0 }]);
  assert.deepEqual(measureSource(valid, null, null).segments, [{ first: 2, base: 0, count: 6, t0: 0 }]);
  assert.deepEqual(measureSource(header(), { tStart: 3, tEnd: 5 }, null).segments, [{ first: 3, base: 0, count: 3, t0: 0 }]);
  const seq = header({ count: 8, t0: -5, segmentCount: 2, pointsPerSegment: 4, segments: [{ triggerOffset: -5 }, { triggerOffset: 100 }] });
  assert.deepEqual(measureSource(seq, { tStart: -4, tEnd: 102 }, null).segments.map(({ first, count, t0 }) => ({ first, count, t0 })),
    [{ first: 1, count: 3, t0: -5 }, { first: 4, count: 3, t0: 100 }]);
  const after = measureSource(header(), { tStart: 200, tEnd: 300 }, null).segments[0];
  assert.equal(after.count, 0);
  assert.ok(after.first <= after.base + 10);
  assert.equal(measureSource(null, null, null), null);
  // Index 1000 lies on tEnd up to rounding: kept, as Save ▸ Data keeps it.
  const t0 = 1e-7 - 1e-8, dt = 2e-11, w = { tStart: 1e-7 - 1e-8, tEnd: 1e-7 + 1e-8 };
  const edge = header({ count: 1001, pointsPerSegment: 1001, dt, t0 });
  assert.equal(measureSource(edge, w, null).segments[0].count, 1001);
  assert.equal(boundary({ t0, count: 1001 }, dt, w.tEnd, true), 1000);
});

test('traceReader: loaded traces through readRawRange, others straight from the file', async () => {
  const codes = Int16Array.from([3, -1, 4, 1, -5, 9]);
  const calls = [];
  const data = { async readRawRange(a, b, o) { calls.push([a, b, Boolean(o)]); return codes.subarray(a, b); } };
  const h = { gain: 0.5, offset: 1 };
  const loaded = await traceReader(h, { data })(1, 3, {});
  assert.deepEqual([...loaded.values], [-1.5, 1, -0.5]);
  assert.deepEqual([...loaded.codes], [-1, 4, 1]);
  assert.deepEqual(calls, [[1, 4, true]]);
  const trc = buildTrc({ raw: [...codes], gain: 0.5, offset: 1 });
  const parsed = parseTrcHeader(trc, trc.length);
  const file = await traceReader(parsed, { source: fromBytes(trc), entry: { offset: 0 } })(1, 3, {});
  assert.deepEqual([...file.values], [-1.5, 1, -0.5]);
  assert.deepEqual([...file.codes], [-1, 4, 1]);
});

function fileRunner(trc) {
  const h = parseTrcHeader(trc, trc.length);
  const source = fromBytes(trc);
  return createRunner({ concurrency: 1, readSource: (src, { job }) =>
    measureSource(h, job.spec.window, traceReader(h, { source, entry: { offset: 0 } })) });
}

test('end to end with the real runner: the PLAN §4 row and a two-segment window', async () => {
  const one = fileRunner(buildTrc({ raw: [-2, 0, 2, 4], gain: 1, dt: 0.5, t0: -1 }));
  for (const window of [null, { tStart: -1, tEnd: 0.5 }]) {
    const r = await one.submit({ id: 'a', generation: 0, kind: 'measure', spec: { source: 'C1', edges: false, window } });
    const v = r.segments[0].measurements.values;
    assert.equal(r.segments.length, 1);
    assert.deepEqual([v.min, v.max, v.mean, v.peakToPeak, v.area, v.xMin, v.xMax, v.numPoints, v.first, v.last],
      [-2, 4, 1, 6, 1.5, -1, 0.5, 4, -2, 4]);
    assert.close(v.rms, Math.sqrt(6));
    assert.close(v.sdev, Math.sqrt(5));
  }
  const two = fileRunner(buildTrc({ raw: [1, 2, 3, 4, 5, 6, 7, 8], gain: 1, dt: 1, t0: -5, segments: 2, trigTimes: [[0, -5], [1, 100]] }));
  const r = await two.submit({ id: 'b', generation: 0, kind: 'measure', spec: { source: 'C2', edges: false, window: { tStart: -4, tEnd: 102 } } });
  assert.deepEqual(r.segments.map((s) => [s.segment, s.first, s.measurements.values.mean, s.measurements.values.xMin]),
    [[0, 1, 3, -4], [1, 4, 6, 100]]);
  const s = summarize(r, 'mean', 2);
  assert.deepEqual([s.value, s.mean, s.min, s.max, s.count, s.sdev, s.status], [6, 4.5, 3, 6, 2, 1.5, 'ok']);
});

test('empty TRCs and empty validity ranges return no data without reading samples', async () => {
  const window = { tStart: -1, tEnd: 4 };
  const empty = buildTrc({ raw: [], dt: 0, blockHeader: false });
  new DataView(empty.buffer).setInt32(144, 4000, true);
  const invalidBounds = buildTrc({ raw: [1, 2, 3], dt: 1, blockHeader: false });
  new DataView(invalidBounds.buffer).setInt32(128, -2, true);
  for (const bytes of [empty, invalidBounds]) {
    const h = parseTrcHeader(bytes, bytes.length);
    let reads = 0;
    const runner = createRunner({ readSource: () => measureSource(h, window, () => { reads++; }) });
    const r = await runner.submit({ id: 'empty', generation: 0, kind: 'measure', spec: { source: 'C1', edges: false } });
    assert.deepEqual(r.segments, []);
    assert.equal(summarize(r, 'area', h.segmentCount).status, 'no-data');
    assert.equal(reads, 0);
  }
  assert.deepEqual(measureSource(parseTrcHeader(empty, empty.length), window, null).segments, []);
});

// ---- 10. Summaries -----------------------------------------------------------------------------

const seg = (segment, values, flags = []) => ({ segment, first: 0, measurements: { values, flags } });

test('summarize: last segment value, Welford statistics, population sdev, per-parameter status', () => {
  const r = { segments: [seg(0, { mean: 1 }), seg(1, { mean: 3 }), seg(2, { mean: null }), seg(3, { mean: 5 })] };
  const s = summarize(r, 'mean', 4);
  assert.deepEqual([s.value, s.mean, s.min, s.max, s.count, s.status], [5, 3, 1, 5, 3, 'ok']);
  assert.close(s.sdev, Math.sqrt(8 / 3));
  const single = summarize({ segments: [seg(0, { mean: 2 })] }, 'mean', 1);
  assert.deepEqual([single.value, single.mean, single.sdev, single.count, single.status], [2, 2, null, 1, 'ok']);
  const missed = summarize({ segments: [seg(0, { mean: 1 }), seg(1, { mean: 3 })] }, 'mean', 3);
  assert.deepEqual([missed.value, missed.mean, missed.count, missed.status], [null, 2, 2, 'last-segment-empty']);
  assert.equal(summarize({ segments: [] }, 'mean', 1).status, 'no-data');
  assert.equal(summarize(null, 'mean', 1).status, 'no-data');
  const overflow = { segments: [seg(0, { mean: 1, area: null }, ['numeric-overflow'])] };
  assert.equal(summarize(overflow, 'mean', 1).status, 'ok');
  assert.equal(summarize(overflow, 'area', 1).status, 'numeric-overflow');
  assert.equal(summarize(overflow, 'area', 1).value, null);
  const partial = summarize({ segments: [seg(0, { mean: 1.5 }, ['partial-data'])] }, 'mean', 1);
  assert.deepEqual([partial.value, partial.status], [1.5, 'partial-data']);
  assert.equal(summarize({ segments: [seg(0, { area: null })] }, 'area', 1).status, 'no-data');
  // A flag of an earlier segment is a warning too.
  assert.equal(summarize({ segments: [seg(0, { mean: 1 }, ['clipped']), seg(1, { mean: 2 })] }, 'mean', 2).status, 'clipped');
});

test('area distinguishes insufficient samples from other parameters overflowing', () => {
  const segment = (index, samples, step = 1) => {
    const acc = createMeasurementAccumulator({ step });
    acc.push(Float64Array.from(samples));
    return { segment: index, measurements: acc.result() };
  };
  const isolated = segment(0, [-1e308, NaN, 1e308, Infinity, -Infinity]);
  const noData = segment(0, [NaN, Infinity, -Infinity]);
  const valid = segment(1, [2, 3]);
  assert.equal(summarize({ segments: [isolated] }, 'area').status, 'insufficient-data');
  assert.equal(summarize({ segments: [isolated] }, 'peakToPeak').status, 'numeric-overflow');
  assert.equal(summarize({ segments: [noData] }, 'area').status, 'no-data');
  const area = summarize({ segments: [segment(0, [1]), valid] }, 'area', 2);
  assert.deepEqual([area.value, area.count, area.status], [2.5, 1, 'ok']);
  assert.equal(summarize({ segments: [isolated, valid] }, 'area', 2).status, 'partial-data');
  const overflow = segment(0, [2, 2], 1e308);
  assert.equal(summarize({ segments: [overflow] }, 'area').status, 'numeric-overflow');
  assert.equal(summarize({ segments: [overflow, valid] }, 'area', 2).status, 'numeric-overflow');
});

test('sequence statistics retain finite means and deviations at very large or small scales', () => {
  const mean = (values) => summarize({ segments: values.map((v, i) => seg(i, { mean: v })) }, 'mean', values.length);
  const high = mean([1e308, 3, -1e308]);
  assert.close(high.mean, 1);
  assert.close(high.sdev / 1e308, Math.sqrt(2 / 3));
  assert.equal(mean([1e-200, -1e-200]).sdev, 1e-200);
  assert.close(mean([1e12 - 1, 1e12 + 1]).sdev, 1);
  const invalid = mean([1, NaN, Infinity, -Infinity]);
  assert.deepEqual([invalid.value, invalid.mean, invalid.sdev, invalid.count], [null, 1, null, 1]);
});

test('summaryCache: one call per result and parameter', () => {
  let calls = 0;
  const cached = summaryCache((...a) => { calls++; return summarize(...a); });
  const r = { segments: [seg(0, { mean: 1, rms: 2 })] };
  cached(r, 'mean', 1); cached(r, 'mean', 1); cached(r, 'rms', 1);
  assert.equal(calls, 2);
  cached({ segments: [] }, 'mean', 1);
  assert.equal(calls, 3);
});

// ---- 11. Jobs ----------------------------------------------------------------------------------

function fakeRunner({ abortOnCancel = true } = {}) {
  const log = [], held = new Map();
  return {
    log, held,
    submit(job) {
      log.push(['submit', job.id, job.spec.k]);
      return new Promise((resolve, reject) => held.set(job.id, { resolve, reject }));
    },
    cancel(id) {
      log.push(['cancel', id]);
      const p = held.get(id);
      if (p && abortOnCancel) { held.delete(id); p.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }
      return Boolean(p);
    },
    cancelGeneration(g) { log.push(['cancelGeneration', g]); },
    resolve(id, value) { const p = held.get(id); held.delete(id); p.resolve(value); },
    reject(id, error) { const p = held.get(id); held.delete(id); p.reject(error); },
  };
}
function fakeTimers() {
  let now = 0;
  const timers = [];
  return {
    setTimer: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t; },
    clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    advance(ms) { now += ms; for (const t of timers.filter((x) => x.at <= now)) { timers.splice(timers.indexOf(t), 1); t.fn(); } },
    get armed() { return timers.length; },
  };
}
function jobsWith(o) {
  const runner = fakeRunner(o), timers = fakeTimers();
  let changes = 0;
  const jobs = createMeasureJobs({ runner, setTimer: timers.setTimer, clearTimer: timers.clearTimer, onChange: () => { changes++; } });
  return { runner, timers, jobs, changes: () => changes };
}
const col = (slot, key) => ({ slot, key, spec: key ? { k: key } : undefined });
const submits = (runner) => runner.log.filter((e) => e[0] === 'submit').map((e) => e[2]);

test('createMeasureJobs: at once, debounced gestures, cancellation and late answers', async () => {
  { // (a) the first sync submits at once
    const { runner, jobs } = jobsWith();
    jobs.sync([col('P1', 'K1')]);
    assert.deepEqual(submits(runner), ['K1']);
    assert.deepEqual(jobs.view('P1'), { result: null, error: null, pending: true });
  }
  { // (b) continuous frames: nothing until 180 ms of quiet, then the last key only
    const { runner, timers, jobs } = jobsWith();
    jobs.sync([col('P1', 'K1')], { continuous: true });
    timers.advance(100);
    jobs.sync([col('P1', 'K2')], { continuous: true });
    timers.advance(100);
    jobs.sync([col('P1', 'K3')], { continuous: true });
    timers.advance(179);
    assert.deepEqual(submits(runner), []);
    timers.advance(1);
    assert.deepEqual(submits(runner), ['K3']);
  }
  { // (c) a running job is cancelled when its column moves on
    const { runner, jobs } = jobsWith();
    jobs.sync([col('P1', 'K1')]);
    jobs.sync([col('P1', 'K2')]);
    assert.deepEqual(runner.log, [['submit', 'm1', 'K1'], ['cancel', 'm1'], ['submit', 'm2', 'K2']]);
  }
  { // (d) a late answer of a cancelled job is ignored
    const { runner, jobs, changes } = jobsWith({ abortOnCancel: false });
    jobs.sync([col('P1', 'K1')]);
    jobs.sync([col('P1', 'K2')]);
    runner.resolve('m1', { late: true });
    await tick();
    assert.equal(changes(), 0);
    assert.deepEqual(jobs.view('P1'), { result: null, error: null, pending: true });
  }
  { // (e) one job per key, both columns get its result
    const { runner, jobs, changes } = jobsWith();
    jobs.sync([col('P1', 'K1'), col('P2', 'K1')]);
    assert.deepEqual(submits(runner), ['K1']);
    runner.resolve('m1', { r: 1 });
    await tick();
    assert.equal(changes(), 1);
    assert.deepEqual(jobs.view('P1'), { result: { r: 1 }, error: null, pending: false });
    assert.deepEqual(jobs.view('P2'), { result: { r: 1 }, error: null, pending: false });
  }
});

test('createMeasureJobs: stale views, settled keys, armed waits, errors, pause, dispose', async () => {
  { // (f) a new range keeps the old result, pending; (g) back to a settled key: no submit
    const { runner, jobs } = jobsWith();
    jobs.sync([col('P1', 'K1')]);
    runner.resolve('m1', { r: 1 });
    await tick();
    jobs.sync([col('P1', 'K2')]);
    assert.deepEqual(jobs.view('P1'), { result: { r: 1 }, error: null, pending: true });
    jobs.sync([col('P1', 'K1')]);
    assert.deepEqual(jobs.view('P1'), { result: { r: 1 }, error: null, pending: false });
    assert.deepEqual(submits(runner), ['K1', 'K2']);
    assert.deepEqual(runner.log.at(-1), ['cancel', 'm2']);
    jobs.sync([col('P1', null)]);
    assert.deepEqual(jobs.view('P1'), { result: null, error: null, pending: false });
  }
  { // (h) a non-continuous frame while armed neither starts nor re-arms
    const { runner, timers, jobs } = jobsWith();
    jobs.sync([col('P1', 'K1')], { continuous: true });
    timers.advance(100);
    jobs.sync([col('P1', 'K1')]);
    assert.deepEqual(submits(runner), []);
    timers.advance(80);
    assert.deepEqual(submits(runner), ['K1']);
    assert.equal(timers.armed, 0);
  }
  { // (i) a memory error shows; pause drops it, so the next sync tries again
    const { runner, jobs } = jobsWith();
    jobs.sync([col('P1', 'K1')]);
    const error = Object.assign(new Error('compute.memory-budget'), { key: 'compute.memory-budget', vars: { bytes: 5e6, available: 1e6 } });
    runner.reject('m1', error);
    await tick();
    assert.equal(jobs.view('P1').error, error);
    jobs.sync([col('P1', 'K1')]);
    assert.deepEqual(submits(runner), ['K1']);
    jobs.pause();
    jobs.sync([col('P1', 'K1')]);
    assert.deepEqual(submits(runner), ['K1', 'K1']);
  }
  { // (j) dispose cancels and retires the generation
    const { runner, jobs } = jobsWith();
    jobs.sync([col('P1', 'K1')]);
    jobs.dispose();
    assert.deepEqual(runner.log.slice(1), [['cancel', 'm1'], ['cancelGeneration', 0]]);
  }
  { // (k) a gesture frame stops a running job of an unchanged key; it restarts with a new id
    const { runner, timers, jobs } = jobsWith();
    jobs.sync([col('P1', 'K1')]);
    jobs.sync([col('P1', 'K1')], { continuous: true });
    assert.deepEqual(runner.log, [['submit', 'm1', 'K1'], ['cancel', 'm1']]);
    await tick();
    assert.deepEqual(jobs.view('P1'), { result: null, error: null, pending: true });
    timers.advance(180);
    assert.deepEqual(runner.log.at(-1), ['submit', 'm2', 'K1']);
  }
});

test('a discrete range change starts while another column still waits for the wheel debounce', async () => {
  const { runner, timers, jobs } = jobsWith({ abortOnCancel: false });
  jobs.sync([col('P1', 'before'), col('P2', 'other')]);
  jobs.sync([col('P1', 'wheel'), col('P2', 'other')], { continuous: true });
  jobs.sync([col('P1', 'edited'), col('P2', 'other')]);
  assert.deepEqual(submits(runner), ['before', 'other', 'edited']);
  runner.resolve('m1', { late: true });
  await tick();
  assert.deepEqual(jobs.view('P1'), { result: null, error: null, pending: true });
  timers.advance(180);
  assert.deepEqual(submits(runner), ['before', 'other', 'edited', 'other']);
});

test('settling a new range drops the last result once no other column needs it', async () => {
  const { runner, jobs } = jobsWith();
  jobs.sync([col('P1', 'old')]);
  runner.resolve('m1', { r: 1 });
  await tick();
  jobs.sync([col('P1', 'new')]);
  assert.equal(jobs.view('P1').result.r, 1);
  runner.resolve('m2', { r: 2 });
  await tick();
  jobs.sync([col('P1', 'old')]);
  assert.deepEqual(submits(runner), ['old', 'new', 'old']);
  assert.equal(jobs.view('P1').result.r, 2);
});

// ---- 12. Value text ----------------------------------------------------------------------------

test('formatStep and stepPower: the readout resolution of a V/div', () => {
  const cases = [[-0.06421, 'V', -3, '-64 mV'], [2.46812, 'V', -3, '2.468 V'], [0, 'V', -3, '0 mV'], [0, 'V', -4, '0.0 mV'],
    [-0.0004, 'V', -3, '0 mV'], [0.9996, 'V', -3, '1.000 V'], [10, 'V', -3, '10.000 V'], [-0.0005, 'V', -4, '-500 µV'],
    [12345.6, 'V', -1, '12.3456 kV'], [250, 'V', 1, '250 V'], [0.1 + 0.2, 'A', -3, '300 mA'], [12345678, 'V', 0, '12.35 MV']];
  for (const [v, unit, p, text] of cases) assert.equal(formatStep(v, unit, p), u(text), `${v} ${p}`);
  for (const invalid of [NaN, Infinity, -Infinity]) assert.equal(formatStep(invalid, 'V', -3), '—');
  assert.equal(formatStep(0, '%', 309), u('0 %'));
  assert.equal(formatStep(Number.MAX_VALUE, '%', 308), u('1.798e+308 %'));
  assert.equal(formatStep(1, 'V', 0.5), '—');
  const powers = [[1, -3], [0.5, -4], [2, -3], [5, -3], [0.05, -5], [10, -2], [0.001, -6], [0.2, -4]];
  for (const [perDiv, p] of powers) assert.equal(stepPower(perDiv), p, String(perDiv));
  for (const bad of [0, -1, NaN, Infinity, null, undefined, '1']) assert.equal(stepPower(bad), null, String(bad));
});

// ---- 13. Render model --------------------------------------------------------------------------

const result = (values, o = {}) => ({ segments: [seg(0, values, o.flags)] });
const done = (r) => ({ result: r, error: null, pending: false });
const ready = (o = {}) => ({ name: 'C1', unit: 'S', vUnit: 'V', segmentCount: 1, key: 'K', ...o });
function model(columns, inputs, views, o = {}) {
  return buildMeasureModel({ columns, inputs, views, defs: { statsOn: true, gate: { start: null, stop: null }, ...o.defs },
    profile: o.profile ?? 'hdo', t: fillEn, display: (w) => (w === 'C1' ? 'Ia' : w), perDivOf: o.perDivOf ?? (() => 1),
    total: o.total ?? columns.length });
}

test('dB and percent measurements use unprefixed fixed steps or four significant digits', () => {
  const value = (v, vUnit, perDiv) => model([scalar()], [ready({ vUnit })], [done(result({ mean: v }))],
    { perDivOf: () => perDiv }).columns[0].cells.value;
  assert.equal(value(-0.35, 'dBm', 10), u('-0.35 dBm'));
  assert.equal(value(0.5, 'dB', 1), u('0.500 dB'));
  assert.equal(value(0.4, '%', 10), u('0.40 %'));
  assert.equal(value(-0.35, 'dBm', null), u('-0.3500 dBm'));
  assert.equal(value(0.4, '%', null), u('0.4000 %'));
  assert.equal(formatStep(-0.0004, 'dBm', -3), u('0.000 dBm'));
  assert.equal(formatStep(127, '%', 1), u('130 %'));
});

test('area resolution follows both scales and rounds either sign of integration residue to zero', () => {
  const area = scalar({ param: 'area', mnemonic: 'area' });
  const value = (v, tEnd, perDiv = 1) => {
    const { ctx } = fakeCtx({ headers: { C1: { vUnit: 'A' } }, windows: { C1: { tStart: 0, tEnd } } });
    const input = columnInput(area, ctx);
    return model([area], [input], [done(result({ area: v }))], { perDivOf: () => perDiv }).columns[0].cells.value;
  };
  assert.equal(value(4e-17, 10), u('0 mA·s'));
  assert.equal(value(-5e-22, 10), u('0 mA·s'));
  assert.equal(value(-0.0046, 10), u('-5 mA·s'));
  assert.equal(value(-0.0046, 0.1), u('-4.60 mA·s'));
  assert.equal(value(-0.0046, 10, 0.1), u('-4.6 mA·s'));
  assert.equal(value(0.0015, 10, null), u('1.500 mA·s'));
});

test('area with one finite sample has an insufficient-data warning and no statistic', async () => {
  const runner = fileRunner(buildTrc({ raw: [1, 2, 3], gain: 1, dt: 1 }));
  const measure = (tStart, tEnd) => runner.submit({
    id: 'one', generation: 0, kind: 'measure', spec: { source: 'C1', edges: false, window: { tStart, tEnd } },
  });
  const one = await measure(0.75, 1.25);
  assert.equal(summarize(one, 'numPoints').value, 1);
  assert.equal(summarize(one, 'numPoints').status, 'ok');
  const area = scalar({ param: 'area', mnemonic: 'area' });
  const [column] = model([area], [ready()], [done(one)]).columns;
  assert.deepEqual([column.cells.value, column.cells.mean, column.cells.num], ['---', '---', '0']);
  assert.deepEqual(column.status, { code: 'insufficient-data', icon: 'warn', text: 'Not enough samples in range' });
  assert.equal(I18N.ko['compute.status.insufficient-data'], '범위 안 샘플이 부족함');
  const empty = await measure(5, 6);
  assert.equal(summarize(empty, 'area').status, 'no-data');
});

test('buildMeasureModel: headers, values at the resolution, statistics, other units and ---', () => {
  const cols = [
    scalar({ slot: 'P1' }), scalar({ slot: 'P2', param: 'peakToPeak', mnemonic: 'pkpk' }),
    scalar({ slot: 'P3', param: 'numPoints', mnemonic: 'npoints' }), scalar({ slot: 'P4', param: 'area', mnemonic: 'area' }),
    scalar({ slot: 'P5', param: 'xMax', mnemonic: 'xmax', source: 'F1' }),
    { slot: 'P6', kind: 'empty', gate: [null, null] },
  ];
  const inputs = [ready(), ready(), ready(), ready(), ready({ name: 'F1', unit: 'Hz', vUnit: 'dBm' }), { status: null }];
  const views = [done(result({ mean: 0.0642 })), done(result({ peakToPeak: 10 })), done(result({ numPoints: 10001 })),
    done(result({ area: 0.0015 })), done(result({ xMax: 2500 })), done(null)];
  const m = model(cols, inputs, views);
  assert.equal(m.label, 'Measurements');
  assert.equal(m.stats, true);
  assert.deepEqual(m.columns.map((c) => c.head), ['P1:mean(Ia)', 'P2:pkpk(Ia)', 'P3:npoints(Ia)', 'P4:area(Ia)', 'P5:xmax(F1)', 'P6:- - -']);
  const [p1, p2, p3, p4, p5, p6] = m.columns;
  assert.deepEqual(p1.cells, { value: u('64 mV'), mean: u('64 mV'), min: u('64 mV'), max: u('64 mV'), sdev: '---', num: '1' });
  assert.deepEqual(p1.status, { code: 'ok', icon: 'ok', text: 'Valid value' });
  assert.equal(p2.cells.value, u('10.000 V'));
  assert.equal(p3.cells.value, '10001');
  assert.equal(p4.cells.value, u('1.500 mV·s'));
  assert.equal(p5.cells.value, u('2.500 kHz'));
  assert.deepEqual([p6.empty, p6.cells, p6.status], [true, null, null]);
  const coarse = model(cols.slice(0, 1), inputs.slice(0, 1), views.slice(0, 1), { perDivOf: () => null });
  assert.equal(coarse.columns[0].cells.value, u('64.20 mV'));
  const statsOff = model(cols.slice(0, 1), inputs.slice(0, 1), [done(result({ mean: 0.0642 }))], { defs: { statsOn: false } });
  assert.equal(statsOff.stats, false);
});

test('buildMeasureModel: status icons and texts, stale values, errors and the last segment', () => {
  const other = { slot: 'P2', kind: 'other', mnemonic: 'hper', source: 'C1', sources: ['C1'], gate: [null, null] };
  const cols = [scalar({ slot: 'P1' }), other, scalar({ slot: 'P3', source: 'C9' }), scalar({ slot: 'P4' }), scalar({ slot: 'P5' }),
    scalar({ slot: 'P6' }), scalar({ slot: 'P7' }), scalar({ slot: 'P8' }), scalar({ slot: 'P9' }), scalar({ slot: 'P10' })];
  const memory = Object.assign(new Error('compute.memory-budget'), { key: 'compute.memory-budget', vars: { bytes: 5200000, available: 1000000 } });
  const inputs = [ready(), { status: 'not-computed' }, { status: 'missing-source', vars: { name: 'C9' } }, ready(), ready(), ready(),
    ready(), ready(), ready({ segmentCount: 3 }), { name: 'C1', status: 'waiting', vars: { name: 'C1' } }];
  const views = [
    { result: null, error: null, pending: true },
    done(null), done(null),
    { result: result({ mean: 2 }), error: null, pending: true },
    done(result({ mean: 1.25 }, { flags: ['partial-data'] })),
    { result: null, error: memory, pending: false },
    { result: null, error: Object.assign(new Error('compute.short-read'), { key: 'compute.short-read' }), pending: false },
    done({ segments: [seg(0, { mean: 1 }, ['mystery'])] }),
    done({ segments: [seg(0, { mean: 1 }), seg(1, { mean: 2 })] }),
    done(null),
  ];
  const m = model(cols, inputs, views);
  const [pending, notComputed, missing, stale, partial, mem, failed, , lastEmpty, waiting] = m.columns;
  assert.deepEqual([pending.cells.value, pending.status.icon, pending.status.text, pending.stale], ['---', 'busy', 'Computing…', false]);
  assert.deepEqual([notComputed.cells.value, notComputed.cells.num, notComputed.status.icon, notComputed.status.text],
    ['---', '---', 'off', 'Not computed']);
  assert.deepEqual([missing.cells.value, missing.status.icon, missing.status.text], ['---', 'warn', 'Source not in this notebook: C9']);
  assert.deepEqual([stale.cells.value, stale.stale, stale.status.icon], [u('2.000 V'), true, 'busy']);
  assert.deepEqual([partial.cells.value, partial.status.icon, partial.status.text], [u('1.250 V'), 'warn', 'Some samples are not valid']);
  assert.equal(mem.status.text, `Not enough memory: needs 5.2${UNIT_SPACE}MB, 1.0${UNIT_SPACE}MB free`);
  assert.equal(mem.status.icon, 'warn');
  assert.equal(failed.status.text, 'Could not compute: compute.short-read');
  assert.equal(m.columns[7].status.code, 'ok'); // an unknown flag does not touch a finite value
  assert.deepEqual([lastEmpty.cells.value, lastEmpty.cells.mean, lastEmpty.cells.sdev, lastEmpty.cells.num, lastEmpty.status.text],
    ['---', u('1.500 V'), u('500 mV'), '2', 'The last segment has no samples in range']);
  assert.deepEqual([waiting.status.icon, waiting.status.text], ['busy', 'Reading C1…']);
});

test('buildMeasureModel: status tip notes for gates, whole-range RMS, segments, guessed names and the cap', () => {
  const rms = scalar({ slot: 'P1', param: 'rms', mnemonic: 'rms' });
  const plain = scalar({ slot: 'P1' });
  const note = (cols, o = {}) => model(cols, o.inputs ?? cols.map(() => ready()), cols.map(() => done(null)), o).statusNote;
  const has = (text, key, vars) => text.includes(fillEn(key, vars));
  const gate = (start, stop) => ({ defs: { gate: { start, stop } } });
  assert.ok(has(note([plain], gate(-4.25, 3.5)), 'measure.gateIgnored'));
  assert.ok(!has(note([plain], gate(-5, 5)), 'measure.gateIgnored'));
  assert.ok(!has(note([plain], gate(0, 10)), 'measure.gateIgnored'));
  assert.ok(has(note([scalar({ gate: [1, 9] })]), 'measure.gateIgnored'));
  assert.ok(!has(note([plain, { slot: 'P2', kind: 'empty', gate: [1, 9] }]), 'measure.gateIgnored'));
  assert.ok(has(note([rms]), 'measure.wholeRange'));
  assert.ok(!has(note([rms], { profile: 'wavesurfer' }), 'measure.wholeRange'));
  assert.ok(!has(note([plain]), 'measure.wholeRange'));
  assert.ok(has(note([plain], { inputs: [ready({ segmentCount: 3 })] }), 'measure.segments'));
  assert.ok(has(note([plain], { inputs: [ready({ segmentCount: 3 })], defs: { statsOn: false } }), 'measure.segmentsValue'));
  assert.ok(note([scalar({ slot: 'P3', guess: true })]).includes('Unconfirmed measurement names: P3.'));
  assert.ok(note([plain], { total: 65 }).includes('Showing 1 of 65 slots.'));
  assert.ok(note([{ slot: 'P1', kind: 'empty' }], { total: 65 }).includes('Showing 1 of 65 slots.'));
  assert.equal(note([plain]), '');
  assert.equal(model([plain], [ready()], [done(null)]).about, I18N.en['measure.about']);
});

test('status tips follow changed text, dismiss on Escape and scroll, and release listeners', async () => {
  const events = () => {
    const handlers = new Map();
    return {
      handlers,
      addEventListener: (type, fn) => handlers.set(type, fn),
      removeEventListener: (type) => handlers.delete(type),
      emit: (type, event) => handlers.get(type)?.(event),
    };
  };
  const doc = { defaultView: events(), documentElement: { clientWidth: 300, clientHeight: 200 } };
  doc.createElement = () => {
    const attrs = new Map();
    const node = {
      ...events(), ownerDocument: doc, children: [], style: { setProperty() {} }, className: '',
      setAttribute: (name, value) => attrs.set(name, value), getAttribute: (name) => attrs.get(name) ?? null,
      removeAttribute: (name) => attrs.delete(name), hasAttribute: (name) => attrs.has(name),
      get firstElementChild() { return this.children[0]; },
      get offsetWidth() { return Math.min(240, this.textContent.length * 6); },
      offsetHeight: 20,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ right: 298, top: 100, bottom: 112 }),
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      closest(selector) {
        return selector === '.measure-icon[tabindex="0"]' && this.className.startsWith('measure-icon') && attrs.get('tabindex') === '0'
          ? this : null;
      },
      classList: { add() {}, toggle() {}, contains: () => false }, dataset: {},
    };
    return node;
  };
  const descendants = (node) => [node, ...node.children.flatMap(descendants)];
  const host = doc.createElement('div');
  const runner = fakeRunner();
  const { setTimer, clearTimer } = fakeTimers();
  const { ctx } = fakeCtx();
  const defs = measureDefs(setup(['Set Measure = XStreamDSO.Measure', ...slotLines(1, { ParamEngine: '"Area"', Source1: '"C1"' })]));
  const table = createMeasureTable(host, { defs, runner, setTimer, clearTimer, context: { ...ctx, sourceName: (n) => n } });
  table.sync();
  const tip = descendants(host).find((n) => n.className === 'scope-measure-tip');
  const icon = descendants(host).find((n) => n.className === 'measure-icon is-busy');
  host.emit('pointerover', { target: icon });
  assert.equal(tip.textContent, 'Computing…');
  const busyLeft = parseInt(tip.style.left, 10);
  const measured = { ...seg(0, { area: null }), measurements: { values: { area: null }, finite: 1, flags: [] } };
  runner.resolve('m1', { segments: [measured] });
  await tick();
  assert.equal(tip.textContent, 'Not enough samples in range');
  assert.ok(parseInt(tip.style.left, 10) < busyLeft);
  doc.defaultView.emit('keydown', { key: 'Escape' });
  assert.equal(tip.hidden, true);
  host.emit('pointerover', { target: icon });
  doc.defaultView.emit('scroll', {});
  assert.equal(tip.hidden, true);
  table.dispose();
  assert.equal(host.handlers.size, 0);
  assert.equal(doc.defaultView.handlers.size, 0);
});
