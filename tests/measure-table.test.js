// Measure table (js/measure-table.js): columns, headers, inputs, reading, summaries, jobs, value
// text and the render model. DOM-free; invented values only.
import { test, assert } from './harness.js';
import { buildLss, buildTrc } from './fixtures.js';
import { decodeText, fromBytes, parseLss } from '../js/lnb.js';
import { measureDefs } from '../js/lss-defs.js';
import { entryOf, slotFromEntry } from '../js/measure-slots.js';
import { parseTrcHeader } from '../js/trc.js';
import { BIN_CAP_KEY, BUDGET_KEY, EDGE_CAP_KEY, boundary, createBudget, createRunner } from '../js/compute-jobs.js';
import { createHistory } from '../js/history.js';
import { resolveEventParams } from '../js/fc-events.js';
import { createMeasurementAccumulator, I18N as CORE_I18N } from '../js/measure.js';
import { formatSI, formatStep } from '../js/descriptors.js';
import { UNIT_SPACE, withUnit } from '../js/format.js';
import { FORBIDDEN_KO_TERMS } from '../tools/i18n-lint.js';
import {
  I18N, MAX_COLUMNS, buildMeasureModel, columnInput, createAnnouncer, createMeasureJobs, createMeasureTable, headText,
  cyclicSummary, edgeSummary, formatter, initialShown, jobPlan, levelPercent, measureSource, paramUnit, percentText, rangeKey, resolveSource, settingsText, stepPower, summarize, summaryCache,
  histogramSummary, menuState, tableColumns, traceReader,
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
  for (const key of Object.keys(en)) {
    assert.ok(en[key].trim() && ko[key].trim(), key);
    assert.equal(holders(ko[key]), holders(en[key]), key);
    for (const term of Object.keys(FORBIDDEN_KO_TERMS)) assert.ok(!ko[key].includes(term), `${key}: ${term}`);
  }
  for (const code of ['computing', 'waiting', 'missing-source', 'read-failed', 'no-range', 'no-data', 'insufficient-data', 'partial-data',
    'clipped', 'numeric-overflow', 'unit', 'failed']) assert.ok(en[`compute.status.${code}`], code);
  for (const code of ['ok', 'not-computed', 'last-segment-empty', 'no-source', 'thd-f0', 'no-segment', 'range-unit']) {
    assert.ok(en[`measure.status.${code}`], code);
  }
  for (const code of ['no-harmonics', 'too-few-cycles', 'no-fundamental', 'non-coherent']) {
    assert.ok(en[`measure.thd.status.${code}`], code);
  }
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
  assert.deepEqual(kinds, { P1: 'scalar', P2: 'scalar', P3: 'scalar', P4: 'empty', P5: 'empty', P6: 'pair', P7: 'empty',
    P8: 'edge', P9: 'thd', P10: 'empty', P11: 'other', P12: 'scalar' });
  assert.ok(columns.every((c) => c.range.mode === 'window' && c.segment === 'all' && c.thd === null));
  assert.deepEqual(columns.filter((c) => c.kind !== 'empty').map((c) => c.mnemonic),
    ['mean', 'pkpk', 'npoints', 'skew', 'hper', 'thd', 'futureengine', 'rms']);
  assert.deepEqual(columns.filter((c) => c.guess).map((c) => c.slot), ['P3']);
  assert.deepEqual(columns[1].gate, [1, 9]);
  assert.deepEqual(columns[0].gate, [null, null]);
  assert.equal(columns[11].source, null);
  assert.equal(columns[0].source, 'C1');
  assert.deepEqual(columns[5].sources, ['C1', 'C2']);
  assert.equal(entryOf(columns[5]).param, 'skew');
  assert.equal(headText(slotFromEntry(entryOf(columns[5]))), 'P6:skew(C1,C2)');
  assert.equal(columns[3].mnemonic, null);
});

test('initialShown follows ShowMeasure, else whether a slot is defined; no Setup.lss starts hidden', () => {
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
    'P1:hper(Ia)', 'P2:futureengine(Ia)', 'P3:skew(Ia,C2)', 'P4:phase(Ia,C2)', 'P5:phase(Ia,C2)',
    'P6:dt@lv(Ia,C2)', 'P7:dt@lv(Ia,C2)', 'P8:dt@lv(Ia,C2)', 'P9:dt@lv(Ia,C2)',
    'P10:setup(Ia,C2)', 'P11:holdlev(Ia,C2)', 'P12:skew(Ia,—)',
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
  assert.equal(resolveSource('C1 ', ['C1', 'C1 ']), 'C1 ');
  assert.equal(resolveSource(' C1 ', ['C1']), 'C1');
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
  assert.deepEqual(columnInput(scalar({ source: null }), fakeCtx().ctx), { status: 'no-source' });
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
  const cached = summaryCache((kind, ...a) => { calls++; return summarize(...a); });
  const r = { segments: [seg(0, { mean: 1, rms: 2 })] };
  cached('scalar', r, 'mean', 1); cached('scalar', r, 'mean', 1); cached('scalar', r, 'rms', 1);
  assert.equal(calls, 2);
  cached('edge', r, 'mean', 1); cached('edge', r, 'mean', 1);
  assert.equal(calls, 3);
  cached('scalar', { segments: [] }, 'mean', 1);
  assert.equal(calls, 4);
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
  return buildMeasureModel({ columns, inputs, views, stats: o.defs?.statsOn !== false,
    defs: { slots: columns, gate: { start: null, stop: null }, ...o.defs },
    profile: o.profile ?? 'hdo', level: o.level, histo: o.histo, t: fillEn, display: (w) => (w === 'C1' ? 'Ia' : w), perDivOf: o.perDivOf ?? (() => 1),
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

test('buildMeasureModel: status tip notes for gates, measurement rules, segments, guessed names and the cap', () => {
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
  assert.ok(has(note([rms]), 'measure.rules.hdo'));
  assert.ok(has(note([rms], { profile: 'wavesurfer' }), 'measure.rules.wavesurfer'));
  assert.ok(!has(note([plain]), 'measure.rules.hdo') && !has(note([plain]), 'measure.rules.wavesurfer'));
  assert.ok(!Object.hasOwn(I18N.en, 'measure.wholeRange') && !Object.hasOwn(I18N.ko, 'measure.wholeRange'));
  assert.ok(has(note([plain], { inputs: [ready({ segmentCount: 3 })] }), 'measure.segments'));
  assert.ok(has(note([plain], { inputs: [ready({ segmentCount: 3 })], defs: { statsOn: false } }), 'measure.segmentsValue'));
  assert.ok(note([scalar({ slot: 'P3', guess: true })]).includes('Unconfirmed measurement names: P3.'));
  assert.ok(note([plain], { total: 65 }).includes('Showing 1 of 65 slots.'));
  assert.ok(note([{ slot: 'P1', kind: 'empty' }], { total: 65 }).includes('Showing 1 of 65 slots.'));
  assert.equal(note([plain]), '');
  assert.equal(model([plain], [ready()], [done(null)]).about, I18N.en['measure.about']);
});

function measureHost() {
  const events = () => {
    const handlers = new Map();
    return {
      handlers,
      addEventListener: (type, fn) => handlers.set(type, fn),
      removeEventListener: (type) => handlers.delete(type),
      emit: (type, event) => handlers.get(type)?.(event),
    };
  };
  const doc = { ...events(), defaultView: events(), documentElement: { clientWidth: 300, clientHeight: 200 } };
  doc.createElement = (tag) => {
    const attrs = new Map();
    const node = {
      ...events(), tag, ownerDocument: doc, children: [], textContent: '', style: { setProperty() {} }, className: '',
      setAttribute: (name, value) => attrs.set(name, value), getAttribute: (name) => attrs.get(name) ?? null,
      removeAttribute: (name) => attrs.delete(name), hasAttribute: (name) => attrs.has(name),
      get firstElementChild() { return this.children[0]; },
      get offsetWidth() { return Math.min(240, this.textContent.length * 6); },
      offsetHeight: 20,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ right: 298, top: 100, bottom: 112 }),
      append(...children) { for (const child of children) child.parent = this; this.children.push(...children); },
      after(node) { this.afterNode = node; },
      contains(node) { return descendants(this).includes(node); },
      focus() { doc.activeElement = this; },
      querySelectorAll(selector) {
        return selector.includes('role=') ? descendants(this).filter((child) => child.getAttribute('role') === 'menuitem') : [];
      },
      remove() { this.removed = true; if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      closest(selector) {
        if (selector === 'button') return tag === 'button' ? this : null;
        if (selector.includes('[role="menuitem"]')) return attrs.get('role') === 'menuitem' ? this : null;
        return selector === '.measure-icon[tabindex="0"]' && this.className.startsWith('measure-icon') && attrs.get('tabindex') === '0'
          ? this : null;
      },
      classList: { add() {}, toggle() {}, contains: () => false }, dataset: {},
    };
    return node;
  };
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  const descendants = (node) => [node, ...node.children.flatMap(descendants)];
  return { doc, host: doc.createElement('div'), descendants };
}

test('status tips follow changed text, dismiss on Escape and scroll, and release listeners', async () => {
  const { doc, host, descendants } = measureHost();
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

test('measure table mounts for loose traces, announces edits, and loads slot and display settings separately', async () => {
  const { host, descendants } = measureHost(), history = createHistory(), runner = fakeRunner(), timers = fakeTimers();
  const { ctx } = fakeCtx();
  const clicks = [];
  const table = createMeasureTable(host, { history, runner, ...timers, context: { ...ctx, sourceName: (n) => n },
    onEditSlot: (slot) => clicks.push(slot), onSetup: () => clicks.push('setup') });
  assert.equal(table.available, true);
  assert.equal(table.shown(), false);
  table.toggle();
  table.sync();
  const thead = descendants(host).find((el) => el.tag === 'thead');
  const setup = descendants(thead).find((el) => el.className === 'measure-setup');
  const p1 = table.headerOf('P1'), live = host.afterNode;
  assert.equal(p1.textContent, 'P1:- - -');
  assert.equal(p1.getAttribute('aria-label'), 'P1: empty, add a measurement');
  assert.equal(setup.getAttribute('aria-label'), null);
  thead.emit('click', { target: setup });
  thead.emit('click', { target: p1 });
  assert.deepEqual(clicks, ['setup', 'P1']);
  table.edit('P1', { param: 'mean', source: 'C1' });
  table.sync();
  assert.equal(table.headerOf('P1'), p1);
  assert.equal(p1.getAttribute('aria-label'), null);
  assert.equal(table.headerOf('P2').textContent, 'P2:- - -');
  timers.advance(50);
  assert.equal(live.textContent, 'P1:mean(C1): computing…');
  runner.resolve('m1', result({ mean: 2 }));
  await tick();
  timers.advance(50);
  assert.equal(live.textContent, `P1:mean(C1): ${formatSI(2, 'V', { digits: 4 })}`);
  history.undo();
  table.sync();
  timers.advance(50);
  assert.equal(live.textContent, 'P1 removed');
  assert.equal(table.headerOf('P2'), null);
  history.redo();
  table.sync();
  const incoming = { show: false, stats: false, slots: [{ slot: 'P1', param: 'mean', source: 'zc2' }] };
  table.load(incoming, { slots: false });
  assert.deepEqual(table.view(), { show: false, stats: false });
  assert.equal(table.slot('P1').source, 'C1');
  assert.equal(live.textContent, '');
  table.load({ ...incoming, show: true });
  table.sync();
  assert.deepEqual(table.unresolved(), ['zc2']);
  assert.deepEqual(table.slotSources(), [{ slot: 'P1', sources: ['zc2'] }]);
  assert.equal(table.serialize().stats, false);
  const row = (name) => descendants(host).find((el) => el.dataset.row === name);
  assert.equal(row('mean').hidden, true);
  assert.equal(row('value').hidden, undefined);
  assert.equal(live.textContent, '');
  table.dispose();
  assert.equal(thead.handlers.size, 0);
  assert.equal(live.removed, true);
});

const harmonic = (patch = {}) => scalar({ slot: 'P4', kind: 'thd', param: 'thd', mnemonic: 'thd', source: 'C4',
  thd: { frequency: 50, window: 'hann' }, range: { mode: 'record' }, ...patch });

test('measurement range keys keep fixed and record ranges stable and separate segments and THD fits', () => {
  const { ctx } = fakeCtx({ names: ['C1', 'C4'], headers: { C1: { segmentCount: 3 }, C4: { segmentCount: 1 } } });
  const fixed = { mode: 'fixed', tStart: -0.001, tEnd: 0.001, unit: 's' };
  const f = scalar({ range: fixed, segment: 1 });
  const chosen = columnInput(f, ctx);
  assert.deepEqual(chosen.spec.window, { tStart: -0.001, tEnd: 0.001 });
  assert.deepEqual([chosen.spec.range, chosen.last], [{ segment: 1 }, 1]);
  assert.equal(columnInput(scalar({ range: fixed }), ctx).last, 2);
  assert.ok(chosen.key !== columnInput(scalar({ range: fixed }), ctx).key);
  assert.equal(chosen.key, columnInput({ ...f, param: 'rms' }, ctx).key);
  assert.deepEqual(columnInput({ ...f, segment: 5 }, ctx), { name: 'C1', status: 'no-segment', vars: { name: 'C1', segment: 6 } });
  assert.equal(columnInput(f, { ...ctx, unitOf: () => 'Hz' }).status, 'range-unit');
  const h = columnInput(harmonic(), ctx);
  assert.equal(h.spec.window, null);
  assert.ok(h.key.includes('"record"'));
  for (const thd of [{ frequency: 60, window: 'hann' }, { frequency: 50, window: 'rectangular' }]) {
    assert.ok(h.key !== columnInput(harmonic({ thd }), ctx).key);
  }
  assert.equal(columnInput(harmonic({ thd: null }), ctx).status, 'thd-f0');
  assert.deepEqual(columnInput(harmonic(), { ...ctx, unitOf: () => 'Hz' }), { name: 'C4', status: 'unit', vars: { unit: 'Hz' } });
  const panned = { ...ctx, windowOf: () => ({ tStart: 4, tEnd: 5 }) };
  assert.equal(columnInput(f, panned).key, chosen.key);
  assert.equal(columnInput(harmonic(), panned).key, h.key);
});

const harmonicResult = (thd) => ({ segments: [{ segment: 0, measurements: { thd } }] });

test('one-segment summaries use the real index and THD keeps values and warnings', () => {
  const r = { segments: [seg(1, { mean: 2 })] }, cached = summaryCache();
  assert.equal(cached('scalar', r, 'mean', 3).value, null);
  assert.equal(cached('scalar', r, 'mean', 3, 1).value, 2);
  assert.equal(cached('scalar', r, 'mean', 3, 1).count, 1);
  assert.equal(summarize(null, 'thd').status, 'no-data');
  const warning = summarize(harmonicResult({ value: 5, status: 'f0-off-peak', warnings: ['f0-off-peak'] }), 'thd');
  assert.deepEqual([warning.value, warning.status, warning.warnings], [5, 'thd-warning', ['f0-off-peak']]);
  assert.equal(summarize(harmonicResult({ value: null, status: 'no-harmonics', warnings: [] }), 'thd').status, 'no-harmonics');
  assert.equal(summarize(harmonicResult(null), 'thd').status, 'failed');
});

test('THD model formats percent, settings, warning details and spoken results', () => {
  const build = (thd, pending = false) => buildMeasureModel({ columns: [harmonic()], inputs: [ready()],
    views: [{ result: harmonicResult(thd), pending }], stats: false, defs: { statsOn: true } });
  const ok = build({ value: 10, status: 'ok', warnings: [] }), p4 = ok.columns[0];
  const frequency = formatSI(50, 'Hz', { digits: 4, trim: true });
  assert.equal(ok.stats, false);
  assert.equal(p4.title, `P4:thd(C4) — ${frequency}, Full record`);
  assert.equal(ok.settingsNote, `Column settings: P4: ${frequency}, Full record.`);
  assert.ok(ok.statusNote.startsWith(ok.settingsNote));
  assert.equal(p4.say, withUnit('10.00', '%'));
  assert.equal(build({ value: 10, warnings: [] }, true).columns[0].say, null);
  const warnings = ['f0-off-peak', 'harmonic-unobservable', 'new-warning'];
  const warn = build({ value: 0.0042, warnings }).columns[0];
  const message = [CORE_I18N.en['measure.thd.f0-off-peak'], CORE_I18N.en['measure.thd.harmonic-unobservable'], 'new-warning'].join(' ');
  assert.equal(warn.status.text, message);
  assert.equal(warn.status.icon, 'warn');
  assert.equal(warn.say, `${withUnit('0.004200', '%')}, ${message}`);
  assert.equal(build({ value: null, status: 'new-status' }).columns[0].say, 'Could not compute: new-status');
  assert.equal(build({ value: null, status: 'no-harmonics' }).columns[0].say, 'No harmonic below Nyquist');
  assert.equal(percentText(0), '0');
  assert.equal(percentText(1e-4), '1.00e-4');
  assert.equal(percentText(0.99998), '1.000');
  assert.equal(percentText(9.9998), '10.00');
  assert.equal(settingsText(harmonic({ range: { mode: 'window' }, thd: { frequency: 50, window: 'rectangular' } })),
    `${frequency}, Rectangular`);
  const fixed = { mode: 'fixed', tStart: -0.001, tEnd: 0.001, unit: 's' };
  const ms = (v) => formatSI(v, 's', { digits: 4, trim: true });
  assert.equal(settingsText(scalar({ range: fixed })), `${ms(-0.001)} to ${ms(0.001)}`);
  assert.equal(settingsText(scalar()), '');
  const own = buildMeasureModel({ columns: [scalar({ segment: 1 })], inputs: [ready({ segmentCount: 3, last: 1 })] });
  assert.equal(own.about, I18N.en['measure.aboutOwn']);
  assert.equal(own.statusNote, 'Column settings: P1: Segment 2.');
  assert.equal(build(null).columns[0].say, I18N.en['compute.status.failedGeneric']);
  for (const value of [NaN, Infinity, -Infinity]) {
    const p = build({ value, status: 'ok' }).columns[0];
    assert.deepEqual([p.cells.value, p.cells.num, p.status.code], ['---', '0', 'failed']);
  }
});

test('unitless traces support fixed bounds and get meaningful unit warnings', () => {
  const trc = buildTrc({ raw: [1, 2, 3], hUnit: '' });
  const h = parseTrcHeader(trc, trc.length);
  assert.equal(h.hUnit, '');
  const { ctx } = fakeCtx({ units: { C1: h.hUnit, C2: 's' } });
  const range = { mode: 'fixed', tStart: 1, tEnd: 2, unit: '' };
  const fixed = scalar({ range });
  assert.deepEqual(columnInput(fixed, ctx).spec.window, { tStart: 1, tEnd: 2 });
  const columns = [scalar({ range, source: 'C2' }), harmonic({ source: 'C1' })];
  const inputs = columns.map((c) => columnInput(c, ctx));
  const model = buildMeasureModel({ columns, inputs });
  assert.deepEqual(model.columns.map((c) => c.status.text), [I18N.en['measure.status.range-unitless'], I18N.en['measure.thd.status.time-axis']]);
});

test('the streamed runner measures THD at the entered frequency and one saved segment by its index', async () => {
  const n = 1024;
  const raw = Array.from({ length: n }, (_, i) => {
    const a = 2 * Math.PI * 16 * i / n;
    return Math.round((2 + Math.sin(a) + 0.1 * Math.sin(3 * a)) / 1e-4);
  });
  const runner = fileRunner(buildTrc({ raw, gain: 1e-4, dt: 1 / n }));
  for (const frequency of [16, 18, 18.25]) {
    const { spec } = columnInput(harmonic({ thd: { frequency, window: 'hann' } }), fakeCtx({ names: ['C4'] }).ctx);
    const r = await runner.submit({ id: String(frequency), generation: 0, kind: 'measure', spec });
    const s = summarize(r, 'thd');
    if (frequency === 16) {
      assert.ok(Math.abs(s.value - 10) < 0.01, `THD was ${s.value}`);
      assert.equal(s.status, 'ok');
    } else if (frequency === 18) {
      assert.equal(s.value, null);
      assert.equal(s.status, 'no-fundamental');
      assert.ok(s.warnings.includes('f0-off-peak'));
    } else {
      assert.ok(Number.isFinite(s.value));
      assert.equal(s.status, 'thd-warning');
      assert.ok(s.warnings.includes('f0-off-peak'));
    }
  }
  const two = fileRunner(buildTrc({ raw: [1, 2, 3, 4, 5, 6, 7, 8], gain: 1, dt: 1, t0: -5, segments: 2,
    trigTimes: [[0, -5], [1, 100]] }));
  const { spec, last, segmentCount } = columnInput(scalar({ source: 'C2', segment: 1 }),
    fakeCtx({ headers: { C2: { segmentCount: 2 } }, windows: { C2: { tStart: -4, tEnd: 102 } } }).ctx);
  const r = await two.submit({ id: 'selected', generation: 0, kind: 'measure', spec });
  assert.deepEqual(r.segments.map((s) => s.segment), [1]);
  const s = summarize(r, 'mean', segmentCount, last);
  assert.deepEqual([s.value, s.count, s.status], [6, 1, 'ok']);
});

test('forget prevents stale results after edits and a pan leaves fixed jobs running', async () => {
  const { runner, jobs, timers } = jobsWith();
  const stable = { ...col('P2', 'fixed'), stable: true };
  jobs.sync([col('P1', 'old'), stable]);
  runner.resolve('m1', { r: 1 });
  await tick();
  jobs.forget('P1');
  jobs.sync([col('P1', 'new'), stable]);
  assert.deepEqual(jobs.view('P1'), { result: null, error: null, pending: true });
  jobs.sync([col('P1', 'panned'), stable], { continuous: true });
  assert.ok(runner.held.has('m2'));
  runner.resolve('m2', { r: 2 });
  await tick();
  assert.equal(jobs.view('P2').result.r, 2);
  timers.advance(180);
  assert.deepEqual(submits(runner), ['old', 'fixed', 'new', 'panned']);
});

test('a job that settles between an edit and the next frame cannot restore the old result', async () => {
  const { runner, jobs } = jobsWith();
  jobs.sync([col('P1', 'before'), col('P2', 'before')]);
  jobs.forget('P1');
  runner.resolve('m1', { r: 'before' });
  await tick();
  jobs.sync([col('P1', 'after'), col('P2', 'before')]);
  assert.deepEqual(jobs.view('P1'), { result: null, error: null, pending: true });
  assert.deepEqual(jobs.view('P2'), { result: { r: 'before' }, error: null, pending: false });
});

test('undo cancels an obsolete announcement even before the next table paint', async () => {
  const { host } = measureHost(), history = createHistory(), runner = fakeRunner(), timers = fakeTimers();
  const { ctx } = fakeCtx();
  const table = createMeasureTable(host, { history, runner, ...timers, context: { ...ctx, sourceName: (n) => n } });
  table.toggle();
  table.edit('P1', { param: 'mean', source: 'C1' });
  table.sync();
  runner.resolve('m1', result({ mean: 2 }));
  await tick();
  history.undo();
  timers.advance(50);
  assert.equal(host.afterNode.textContent, '');
  table.sync();
  timers.advance(50);
  assert.equal(host.afterNode.textContent, 'P1 removed');
  table.dispose();
});

test('THD reports off-peak even if the entered frequency has no fundamental', async () => {
  const n = 20_000, dt = 1e-5, t0 = -0.1;
  const raw = Int16Array.from({ length: n }, (_, i) => {
    const a = 2 * Math.PI * 50 * (t0 + i * dt);
    return Math.round((2 + Math.sin(a) + 0.1 * Math.sin(3 * a)) / 1e-4);
  });
  const runner = fileRunner(buildTrc({ raw, gain: 1e-4, dt, t0 }));
  const { ctx } = fakeCtx({ names: ['C4'] });
  for (const frequency of [50, 60, 61.25]) {
    const c = harmonic({ thd: { frequency, window: 'hann' } });
    const input = columnInput(c, ctx);
    const result = await runner.submit({ id: String(frequency), generation: 0, kind: 'measure', spec: input.spec });
    assert.equal(result.segments[0].measurements.thd.enteredFrequency, frequency);
    const ko = (key) => I18N.ko[key] ?? CORE_I18N.ko[key] ?? key;
    const p4 = buildMeasureModel({ columns: [c], inputs: [input], views: [{ result }], t: ko }).columns[0];
    if (frequency === 50) {
      assert.equal(p4.status.code, 'ok');
      assert.equal(p4.cells.value, withUnit('10.00', '%'));
    } else {
      assert.ok(p4.status.text.includes(CORE_I18N.ko['measure.thd.f0-off-peak']));
      assert.ok(p4.say.includes(CORE_I18N.ko['measure.thd.f0-off-peak']));
      if (frequency === 60) {
        assert.equal(p4.status.code, 'no-fundamental');
        assert.ok(p4.status.text.includes(I18N.ko['measure.thd.status.no-fundamental']));
        assert.equal(p4.cells.value, '---');
      } else {
        assert.equal(p4.status.code, 'thd-warning');
        assert.ok(p4.cells.value !== '---');
      }
    }
  }
});

test('streamed THD handles one sample and non-finite blocks in saved segments', async () => {
  const single = fileRunner(buildTrc({ raw: [1], dt: 1 }));
  const thd = { frequency: 0.125, window: 'hann' };
  const spec = { source: 'C4', edges: false, window: null, thd };
  const one = await single.submit({ id: 'one', generation: 0, kind: 'measure', spec });
  const short = summarize(one, 'thd');
  assert.deepEqual([short.value, short.count, short.status], [null, 0, 'too-few-cycles']);

  const samples = Float64Array.from({ length: 128 }, (_, i) => Math.sin(2 * Math.PI * i / 8));
  samples.set([NaN, Infinity, -Infinity], 5);
  const runner = createRunner({ block: 8, readSource: () => ({ count: samples.length, dt: 1, t0: 0,
    segments: [{ first: 0, count: 64 }, { first: 64, count: 64 }], read: (first, n) => samples.subarray(first, first + n) }) });
  const both = await runner.submit({ id: 'both', generation: 0, kind: 'measure', spec });
  const all = summarize(both, 'thd', 2);
  assert.equal(all.count, 1);
  assert.equal(all.status, 'partial-data');
  assert.ok(Number.isFinite(all.value));
  const first = await runner.submit({ id: 'first', generation: 0, kind: 'measure', spec: { ...spec, range: { segment: 0 } } });
  const bad = summarize(first, 'thd', 2, 0);
  assert.deepEqual([bad.value, bad.count, bad.status], [null, 0, 'partial-data']);
});

test('the runner reserves THD memory before reading a sample block', async () => {
  const budget = createBudget(128 * 1024);
  let reads = 0;
  const runner = createRunner({ budget, block: 32, readSource: () => ({ count: 8192, dt: 1, t0: 0,
    read: (first, n) => { reads++; return new Float64Array(n); } }) });
  const spec = { source: 'C4', edges: false, window: null, thd: { frequency: 0.125, window: 'hann' } };
  try {
    await runner.submit({ id: 'budget', generation: 0, kind: 'measure', spec });
    assert.ok(false, 'Expected the fit reservation to exceed the budget');
  } catch (error) {
    assert.equal(error.key, BUDGET_KEY);
  }
  assert.equal(reads, 0);
  assert.equal(budget.available, 128 * 1024);
});

test('measurement announcements speak once per pending edit and stop after it settles', () => {
  const lines = [], a = createAnnouncer({ write: (text) => lines.push(text) });
  const p2 = { slot: 'P2', head: 'P2:pkpk(Ia)', empty: false, say: null };
  const value = withUnit('2.000', 'V');
  a.paint([{ ...p2, say: value }]);
  a.expect(['P2']);
  a.paint([p2]);
  a.paint([p2]);
  a.paint([{ ...p2, say: value }]);
  a.paint([p2]);
  a.expect(['P2']);
  a.paint([{ ...p2, empty: true }]);
  a.expect(['P2']);
  a.reset();
  a.paint([p2]);
  assert.deepEqual(lines, ['P2:pkpk(Ia): computing…', `P2:pkpk(Ia): ${value}`, 'P2 removed']);
});

const edge = (param, o) => ({ ...slotFromEntry({ slot: 'P2', param, source: 'C1' }), ...o });
const edgeSegment = (segment, param, values) => ({ segment, edges: { parameters: { [param]: values } } });
const periodStats = { value: 4, mean: 3, min: 2, max: 4, sdev: 0.8165, count: 3, status: 'ok' };

test('measure columns recognize B7 engines and use their single-source mnemonics', () => {
  const defs = measureDefs(setup(['Amplitude', 'Period', 'HalfPeriod', 'cycles', 'RLEV', 'rms'].flatMap((engine, i) =>
    slotLines(i + 1, { ParamEngine: `"${engine}"`, Source1: '"C1"', Source2: '"C2"' }))));
  const { columns } = tableColumns(defs);
  assert.deepEqual(columns.map((c) => c.kind), ['edge', 'edge', 'edge', 'edge', 'other', 'scalar']);
  assert.deepEqual(columns.map((c) => headText(c)),
    ['P1:ampl(C1)', 'P2:per(C1)', 'P3:hper(C1)', 'P4:cycl(C1)', 'P5:rlev(C1)', 'P6:rms(C1)']);
  assert.deepEqual(columns[2].sources, ['C1']);
  assert.ok(columns[3].guess);
});

test('job plans share edge passes and enable cyclic RMS only on time axes under HDO rules', () => {
  const opts = { profile: 'hdo', level: 50, histo: false };
  const ws = { ...opts, profile: 'wavesurfer' };
  const max = scalar({ param: 'max' }), rms = scalar({ param: 'rms' }), period = edge('period');
  const expected = { profile: 'hdo', aggregation: 'last', retainEvents: false,
    atLevel: { level: { value: 50, unit: 'percent' } } };
  const same = jobPlan([max, period], [ready(), ready()], opts);
  assert.equal(same[0].key, same[1].key);
  assert.deepEqual(same[0].spec.edges, expected);
  assert.equal(same[0].spec.cyclic, undefined);
  assert.deepEqual(jobPlan([rms], [ready()], opts)[0].spec, { edges: expected, cyclic: 100 });
  assert.deepEqual(jobPlan([rms], [ready()], ws)[0].spec, { edges: false });
  assert.deepEqual(jobPlan([rms], [ready({ unit: 'Hz' })], opts)[0].spec, { edges: false });
  const split = [ready(), ready({ key: 'L' })];
  const [alone, edges] = jobPlan([max, period], split, opts);
  assert.equal(alone.spec.edges, false);
  assert.deepEqual(edges.spec.edges, expected);
  const [plainWS, edgesWS] = jobPlan([max, period], split, ws);
  assert.equal(plainWS.key, alone.key);
  assert.ok(edgesWS.key !== edges.key);
  const [withHisto] = jobPlan([max], [ready()], { ...opts, histo: true });
  assert.equal(withHisto.spec.histicons, true);
  assert.ok(withHisto.key !== alone.key);
  assert.ok(jobPlan([period], [ready({ key: 'L' })], { ...opts, level: 30 })[0].key !== edges.key);
  for (const [pct, expected] of [[0, 0], [30, 30], [100, 100], [null, 50], [120, 50], [NaN, 50]]) {
    assert.equal(levelPercent({ levels: { pct } }), expected);
  }
});

test('edge summaries preserve last-event values and pool all saved events', () => {
  const take = (own) => edgeSummary({ segments: [edgeSegment(0, 'period', own)] }, 'period');
  assert.deepEqual(take(periodStats), periodStats);
  assert.equal(take({ ...periodStats, count: 1 }).sdev, null);
  const none = { value: null, count: 0, status: 'too-few-cycles' };
  assert.deepEqual(take(none), { value: null, mean: null, min: null, max: null, sdev: null, count: 0, status: 'too-few-cycles' });
  const all = { ...periodStats, value: 8, mean: 2.5, min: 1, max: 8, count: 8, sdev: 2 };
  const takeTwo = (early, count) => edgeSummary({ segments: [edgeSegment(0, 'period', early),
    edgeSegment(1, 'period', periodStats)], parameters: { period: all } }, 'period', count);
  assert.deepEqual(takeTwo(none, 2), { ...all, value: 4 });
  assert.equal(takeTwo({ ...periodStats, status: 'partial-data' }, 2).status, 'partial-data');
  assert.deepEqual(takeTwo(periodStats, 3), { ...all, value: null, status: 'last-segment-empty' });
  assert.equal(edgeSummary({ segments: [edgeSegment(1, 'period', periodStats)] }, 'period', 3, 1).value, 4);
});

test('cyclic summaries warn whenever a segment falls back and keep data-quality flags', () => {
  const whole = seg(0, { rms: 4 }), cyclic = { ...whole, cyclic: { measurements: seg(0, { rms: 2 }).measurements } };
  const take = (...segments) => cyclicSummary({ segments }, 'rms', segments.length);
  assert.equal(take(cyclic).value, 2);
  assert.deepEqual([take(whole).value, take(whole).status], [4, 'whole-range']);
  const both = take(whole, { ...cyclic, segment: 1 });
  assert.deepEqual([both.value, both.mean, both.status], [2, 3, 'whole-range']);
  assert.equal(take(seg(0, { rms: 4 }, ['partial-data'])).status, 'partial-data');
});

test('edge readouts use calibrated axis units, whole counts and unprefixed small percentages', () => {
  const input = ready(), fmt = (param, value) => formatter(param, input, null)(value);
  assert.equal(fmt('duty', 40), '40.00 %');
  assert.equal(fmt('overshootMinus', 0.037285), '0.03729 %');
  assert.equal(fmt('overshootPlus', 12345.6), formatSI(12345.6, '%', { digits: 4 }));
  assert.equal(fmt('frequency', 1e6), u('1.000 MHz'));
  assert.equal(paramUnit('frequency', 'V', 'Hz'), 's');
  assert.equal(paramUnit('frequency', 'V', 'm'), '1/m');
  assert.equal(fmt('period', 1e-6), u('1.000 µs'));
  assert.equal(fmt('edgeAtLevel', 20), '20');
  assert.equal(fmt('cycles', 19.5), '19.50');
  assert.equal(fmt('delay', -9.79e-6), u('-9.790 µs'));
  assert.equal(formatter('amplitude', input, 0.1)(0.8), formatter('max', input, 0.1)(0.8));
});

test('edge frequency uses seconds on a frequency axis regardless of Hz spelling', () => {
  for (const unit of ['Hz', 'hz', ' HZ ']) {
    assert.equal(paramUnit('frequency', 'V', unit), 's');
    assert.equal(formatter('freqAtLevel', ready({ unit }), null)(1e-3), u('1.000 ms'));
  }
});

test('the bilingual HDO rules note limits cycle-based RMS and Sdev to time axes', () => {
  const col = scalar({ param: 'rms' }), input = ready({ unit: 'Hz' });
  const columns = [col], inputs = [input];
  assert.equal(jobPlan(columns, inputs, { profile: 'hdo', level: 50 })[0].spec.edges, false);
  assert.ok(buildMeasureModel({ columns, inputs }).statusNote.includes('On a time axis, RMS and Sdev'));
  const ko = buildMeasureModel({ columns, inputs, t: (key) => I18N.ko[key] });
  assert.ok(ko.statusNote.includes('시간 축에서 RMS와 Sdev'));
});

test('Histicon visibility leaves the THD job and its memory needs alone', () => {
  const col = harmonic();
  const input = columnInput(col, fakeCtx({ names: ['C4'] }).ctx);
  const opts = { profile: 'hdo', level: 50 };
  const [off] = jobPlan([col], [input], { ...opts, histo: false });
  const [on] = jobPlan([col], [input], { ...opts, histo: true });
  assert.ok(on.key);
  assert.deepEqual(on, off);
  assert.equal(on.spec.histicons, undefined);
});

test('the model shows event Histicon labels, rules, level notes and edge statuses', () => {
  const columns = [edge('period'), { ...edge('period'), kind: 'other', slot: 'P3' }, { slot: 'P4', kind: 'empty' }];
  const period = { lo: 9.99e-7, hi: 1.001e-6, count: 19, counts: [0, 2, 1] };
  const make = (status) => ({ segments: [edgeSegment(0, 'period', { ...periodStats, status })], histicons: { period } });
  const inputs = [ready(), { status: 'not-computed' }];
  const views = [done(make('too-few-cycles'))];
  assert.equal(model(columns, inputs, views).histo, false);
  const m = model(columns, inputs, views, { histo: true, defs: { statsOn: false } });
  assert.equal(m.histo, true);
  assert.equal(m.stats, false);
  assert.equal(m.columns[0].head, 'P2:per(Ia)');
  assert.deepEqual(m.columns[0].status, { code: 'too-few-cycles', icon: 'warn', text: 'No whole cycle in range' });
  assert.equal(m.columns[0].histicon.label, `P2 histicon: 19 values from ${u('999.0 ns')} to ${u('1.001 µs')}`);
  assert.ok(m.columns[0].histicon.d.startsWith('M2 16'));
  assert.equal(m.columns[1].histicon.label, 'P3 histicon: no values');
  assert.equal(m.columns[2].histicon, null);
  for (const [code, text, icon] of [['flat', 'No pulse: top and base cannot be found', 'warn'], ['ok', 'Valid value', 'ok']]) {
    assert.deepEqual(model(columns, inputs, [done(make(code))]).columns[0].status, { code, icon, text });
  }
  assert.equal(model([scalar()], [], []).rules.shown, false);
  assert.equal(model([scalar({ param: 'rms' })], [], []).rules.shown, true);
  assert.deepEqual(m.rules, { shown: true, value: 'hdo' });
  const at = edge('timeAtLevel', { slot: 'P4', guess: true });
  assert.ok(model([at], [], [], { level: 30 }).statusNote.includes('the 30 % level'));
  assert.ok(!model([at], [], [], { level: 50 }).statusNote.includes('the 50 % level between'));
  assert.ok(!model(columns, [], [], { level: 30 }).statusNote.includes('the 30 % level'));
  assert.ok(model([at], [], []).statusNote.includes('Unconfirmed measurement names: P4.'));
});

test('streamed TRC pulses produce rule-dependent width, event statistics and Histicon counts', async () => {
  let seed = 123;
  const raw = Int16Array.from({ length: 20000 }, (_, i) => {
    let t = seed = (seed + 0x6D2B79F5) >>> 0;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    const noise = Math.floor((((t ^ t >>> 14) >>> 0) / 2 ** 32) * 7) - 3;
    const k = (i + 300) % 1000;
    let code = 0;
    if (k >= 100 && k < 120) code = 400 * (k - 100);
    else if (k === 120) code = 8800;
    else if (k > 120 && k < 500) code = 8000;
    else if (k >= 500 && k < 520) code = 8000 - 400 * (k - 500);
    return code + noise;
  });
  const runner = fileRunner(buildTrc({ raw, gain: 1e-4, dt: 1e-9, t0: -10e-6 }));
  const col = edge('width');
  const input = ready({ spec: { source: 'C1', window: null } });
  for (const [profile, width, count] of [['hdo', 600, 20], ['wavesurfer', 400, 19]]) {
    const [planned] = jobPlan([col], [input], { profile, level: 50, histo: true });
    const r = await runner.submit({ id: profile, generation: 0, kind: 'measure', spec: planned.spec });
    assert.close(edgeSummary(r, 'width').value * 1e9, width, 1e-4);
    assert.equal(edgeSummary(r, 'width').count, count);
    assert.equal(edgeSummary(r, 'period').count, 19);
    assert.close(edgeSummary(r, 'duty').value, 40, 0.01 / 40);
    assert.close(edgeSummary(r, 'amplitude').value, 0.8, 0.0005);
    assert.equal(r.histicons.period.count, 19);
  }
});

test('rules changes share jobs, preserve stale values, and undo and restore with B2', async () => {
  const { host, descendants } = measureHost(), { ctx } = fakeCtx();
  const history = createHistory(), runner = fakeRunner();
  let edits = 0;
  const defs = measureDefs(setup(['Measure.HistoOn = True', 'Measure.StatsOn = False',
    ...slotLines(1, { ParamEngine: '"Period"', Source1: '"C1"' }),
    ...slotLines(2, { ParamEngine: '"rms"', Source1: '"C1"' })]));
  const table = createMeasureTable(host, { defs, history, runner, ...fakeTimers(), context: { ...ctx, sourceName: (n) => n },
    onProfileChanged: () => edits++ });
  table.sync();
  const select = descendants(host).find((n) => n.className === 'scope-measure-profile');
  const value = descendants(host).find((n) => n.dataset.row === 'value');
  const status = descendants(host).find((n) => n.dataset.row === 'status');
  const hist = descendants(host).find((n) => n.dataset.row === 'histicon');
  const rmsHisticon = hist.children[2].firstElementChild;
  const stats = descendants(host).find((n) => n.dataset.row === 'mean');
  const jobs = () => runner.log.filter(([op]) => op === 'submit');
  assert.equal(jobs().length, 1);
  assert.equal(select.value, 'hdo');
  assert.equal(stats.hidden, true);
  assert.equal(hist.hidden, false);
  const measured = { ...seg(0, { rms: 4 }), ...edgeSegment(0, 'period', periodStats),
    cyclic: { measurements: seg(0, { rms: 2 }).measurements } };
  runner.resolve(jobs().at(-1)[1], { segments: [measured],
    histicons: { cyclicRms: { lo: 2, hi: 2, count: 1, counts: [1] } } });
  await tick();
  assert.equal(value.children[2].textContent, u('2.000 V'));
  assert.ok(rmsHisticon.getAttribute('aria-label').includes(u('2.000 V')));
  select.value = 'wavesurfer';
  select.emit('change');
  assert.equal(edits, 1);
  assert.equal(jobs().length, 2);
  assert.equal(value.children[2].textContent, u('2.000 V'));
  assert.equal(status.children[2].firstElementChild.getAttribute('aria-label'), 'Computing…');
  assert.equal(table.serialize().profile, 'wavesurfer');
  const saved = table.serialize();
  assert.ok(history.undo());
  assert.equal(select.value, 'hdo');
  assert.ok(history.redo());
  assert.equal(select.value, 'wavesurfer');
  assert.equal(edits, 3);
  history.clear();
  table.load({ ...saved, profile: 'unknown' });
  assert.equal(table.serialize().profile, 'hdo');
  table.load(saved);
  assert.equal(select.value, 'wavesurfer');
  assert.equal(history.canUndo(), false);
  assert.equal(edits, 3);
  table.dispose();
  assert.ok(!select.handlers.has('change'));
});

test('another notebook’s session applies only measurement visibility and statistics', () => {
  const { host } = measureHost(), { ctx } = fakeCtx();
  const runner = fakeRunner();
  const defs = measureDefs(setup(slotLines(1, { ParamEngine: '"Period"', Source1: '"C1"' })));
  const table = createMeasureTable(host, { defs, profile: 'wavesurfer', runner, ...fakeTimers(),
    context: { ...ctx, sourceName: (n) => n } });
  table.sync();
  table.load({ version: 1, profile: 'hdo', show: true, stats: false, slots: [] }, { slots: false });
  assert.deepEqual(table.view(), { show: true, stats: false });
  assert.equal(table.slot('P1').param, 'period');
  assert.equal(table.serialize().profile, 'wavesurfer');
  assert.equal(runner.log.filter(([op]) => op === 'submit').length, 1);
  table.dispose();
});

const skew = (extra) => ({ slot: 'P1', kind: 'pair', param: 'skew', mnemonic: 'skew', source: 'C1', source2: 'c2', ...extra });
const histogram = (extra) => ({ slot: 'P1', kind: 'histogram', param: 'totp', mnemonic: 'totp', source: 'F1', ...extra });

test('Two-source columns plan two jobs, reuse matching settings and keep their individual windows', () => {
  const col = skew(), phase = skew({ slot: 'P2', param: 'phase' });
  assert.equal(columnInput(col, fakeCtx({ headers: { C2: undefined } }).ctx).status, 'waiting');
  assert.equal(columnInput(col, fakeCtx({ units: { C2: 'Hz' } }).ctx).status, 'needs-time');
  assert.equal(columnInput(skew({ source2: null }), fakeCtx().ctx).status, 'no-source');
  const windows = { C1: { tStart: -1, tEnd: 1 }, C2: { tStart: 0, tEnd: 2 } };
  const { ctx } = fakeCtx({ windows });
  const pair = columnInput(col, ctx), next = columnInput(phase, ctx);
  assert.deepEqual(pair.jobs.map((j) => j.spec.window), [windows.C1, windows.C2]);
  assert.deepEqual(next.jobs, pair.jobs);
  assert.ok(pair.jobs[0].key !== pair.jobs[1].key);
  const plan = jobPlan([col, phase], [pair, next], { profile: 'hdo', level: 50, histo: true });
  assert.deepEqual(plan.map((j) => j.slot), ['P1', 'P1\u0000b', 'P2', 'P2\u0000b']);
  assert.deepEqual(plan.slice(0, 2).map((j) => j.key), plan.slice(2).map((j) => j.key));
});

test('Source type and scalar unit errors are reported even when the plot has no visible range', () => {
  const ctx = fakeCtx({ units: { C1: 'Hz' }, headers: { C1: { vUnit: 'dBm' } }, windows: { C1: null, C2: null } }).ctx;
  assert.equal(columnInput(skew(), ctx).status, 'needs-time');
  assert.equal(columnInput(histogram({ source: 'C1' }), ctx).status, 'not-histogram');
  assert.equal(columnInput(scalar({ param: 'area' }), ctx).status, 'unit');
  assert.equal(columnInput(scalar({ kind: 'thd', param: 'thd', thd: { frequency: 10 } }), ctx).status, 'unit');
});

test('Imported scalar slots still track an auxiliary source for trace deletion', () => {
  const { host } = measureHost(), { ctx } = fakeCtx();
  const defs = measureDefs(setup(slotLines(1, { ParamEngine: '"Mean"', Source1: '"C1"', Source2: '"Zc1"' })));
  const table = createMeasureTable(host, { defs, runner: fakeRunner(), context: { ...ctx, sourceName: (n) => n }, ...fakeTimers() });
  assert.deepEqual(table.slotSources(), [{ slot: 'P1', sources: ['C1', 'Zc1'] }]);
  const saved = table.clearSources(['Zc1']);
  assert.equal(table.slot('P1').source, null);
  table.restoreSlots(saved);
  assert.equal(table.slot('P1').source, 'C1');
  table.dispose();
});

test('Two-source columns stream two synthetic TRCs and show an acquisition warning with the value', async () => {
  const raw = Array.from({ length: 160 }, (_, i) => i % 16 >= 4 && i % 16 < 12 ? 80 : -80);
  const trcs = {
    C1: buildTrc({ raw, dt: 0.0000625 }),
    C2: buildTrc({ raw, dt: 0.0000625, t0: 0.00025, triggerSeconds: 7 }),
  };
  const headers = Object.fromEntries(Object.entries(trcs).map(([n, bytes]) => [n, parseTrcHeader(bytes, bytes.length)]));
  const { ctx } = fakeCtx({ headers, windows: { C1: { tStart: 0, tEnd: 0.012 }, C2: { tStart: 0, tEnd: 0.012 } } });
  const runner = createRunner({ block: 7, readSource: (src, { job }) =>
    measureSource(headers[src], job.spec.window, traceReader(headers[src], { source: fromBytes(trcs[src]), entry: { offset: 0 } })) });
  const col = skew(), input = columnInput(col, ctx);
  const pair = await Promise.all(input.jobs.map(({ spec }, id) => runner.submit({ id, kind: 'measure', generation: 0, spec })));
  const m = model([col], [input], [done(pair)]).columns[0];
  assert.equal(m.cells.value, formatSI(-0.00025, 's', { digits: 4 }));
  assert.equal(m.cells.num, '9');
  assert.equal(m.status.code, 'trigger-differs');
  assert.equal(m.status.icon, 'warn');
  assert.ok(m.status.text.startsWith('Trigger times differ'));
  assert.ok(model([col], [input], [{ ...done(pair), pending: true }]).columns[0].stale);
  const withError = (key, vars) => model([col], [input], [{ error: { key, vars } }]).columns[0].status.code;
  assert.equal(withError(EDGE_CAP_KEY), 'too-many-edges');
  assert.equal(withError(BUDGET_KEY, { bytes: 2 ** 27, available: 2 ** 26 }), 'memory');
});

test('A pair keeps the last complete result until both sources settle after a superseded pan', async () => {
  const { host, descendants } = measureHost(), runner = fakeRunner({ abortOnCancel: false }), timers = fakeTimers();
  const windows = { C1: { tStart: 0, tEnd: 20 }, C2: { tStart: 0, tEnd: 20 } };
  const { ctx } = fakeCtx({ windows });
  const defs = measureDefs(setup(['Set Measure = XStreamDSO.Measure',
    ...slotLines(1, { ParamEngine: '"Skew"', Source1: '"C1"', Source2: '"C2"' })]));
  const table = createMeasureTable(host, { defs, runner, ...timers, context: { ...ctx, sourceName: (n) => n } });
  const reply = (time) => ({ segments: [{ segment: 0, edges: {
    levels: { finite: 2, flags: [] }, coverage: [{ start: 0, end: 20 }],
    crossings: { standard: [{ time, slope: 'rising' }] },
  } }] });
  table.sync();
  runner.resolve('m1', reply(4));
  runner.resolve('m2', reply(5));
  await tick();
  const value = descendants(host).find((el) => el.dataset.row === 'value').children[1];
  const old = formatSI(-1, 's', { digits: 4 });
  assert.equal(value.textContent, old);

  windows.C1 = windows.C2 = { tStart: 1, tEnd: 20 };
  table.sync({ continuous: true });
  timers.advance(180);
  windows.C1 = windows.C2 = { tStart: 2, tEnd: 20 };
  table.sync({ continuous: true });
  timers.advance(180);
  assert.ok(runner.log.some(([op, id]) => op === 'cancel' && id === 'm3'));
  assert.ok(runner.log.some(([op, id]) => op === 'cancel' && id === 'm4'));
  runner.resolve('m3', reply(8));
  runner.resolve('m4', reply(9));
  runner.resolve('m5', reply(12));
  await tick();
  assert.equal(value.textContent, old);
  runner.resolve('m6', reply(14));
  await tick();
  assert.equal(value.textContent, formatSI(-2, 's', { digits: 4 }));
  table.dispose();
});

test('Histogram columns accept descriptor and saved math types, and ignore the timebase for seconds bins', () => {
  const h = { segmentCount: 1, header: { RECORD_TYPE_NAME: 'histogram' } };
  const { ctx } = fakeCtx({ headers: { F1: h }, windows: { F1: null } });
  const col = histogram(), input = columnInput(col, ctx);
  assert.equal(input.spec.window, null);
  assert.ok(input.key.includes('"record"'));
  assert.equal(input.spec.histogram, true);
  assert.equal(columnInput(col, fakeCtx().ctx).status, 'not-histogram');
  assert.equal(columnInput(col, { ...fakeCtx({ units: { F1: 'V' } }).ctx, mathOp: () => 'histogram' }).spec.window.tEnd, 1);
  assert.equal(columnInput(histogram({ param: 'popatx' }), ctx).status, 'needs-setting');
  assert.equal(model([col], [input], [{ error: { key: BIN_CAP_KEY } }]).columns[0].status.code, 'too-many-bins');
});

test('An empty saved histogram with no drawable window reports no data', async () => {
  const h = { count: 0, hUnit: 'V', vUnit: 'count', segmentCount: 1, header: { RECORD_TYPE_NAME: 'histogram' } };
  const { ctx } = fakeCtx({ headers: { F1: h }, units: { F1: 'V' }, windows: { F1: null } });
  const col = histogram(), input = columnInput(col, ctx);
  assert.equal(input.spec.window, null);
  const runner = createRunner({ readSource: () => measureSource(h, input.spec.window, () => { throw new Error('unexpected read'); }) });
  const result = await runner.submit({ id: 'm1', generation: 0, kind: 'measure', spec: input.spec });
  assert.equal(model([col], [input], [done(result)]).columns[0].status.code, 'no-data');
});

test('Histogram auto-range and Fc evaluation include the same rounded fixed-range endpoints', async () => {
  const samples = Float64Array.of(1, 2, 3, 5);
  const h = { count: 4, segmentCount: 1, pointsPerSegment: 4, dt: 0.1, t0: 0, hUnit: 's', vUnit: 'V' };
  const runner = createRunner({ block: 2, readSource: (name, { job }) =>
    measureSource(h, job.spec.window, (first, count) => samples.subarray(first, first + count)) });
  const def = await resolveEventParams({ name: 'Fc1', op: 'histogram', sources: ['C1'], params: { bins: 4, tStart: 0, tEnd: 0.3 } },
    (spec) => runner.submit({ id: 'e1', generation: 0, kind: 'measure', spec }));
  assert.equal(def.params.max, 5);
  const result = await runner.submit({ id: 'fc1', generation: 0, kind: 'fc', spec: { definition: def } });
  assert.deepEqual(result.blocks.flatMap(({ values }) => [...values]), [1, 1, 1, 1]);
});

test('Histogram summaries use the last segment status and preserve valid quality warnings', () => {
  const bins = (segment, counts, flags = []) => ({ ...seg(segment, {}, flags), histogram: { counts, x0: 0, width: 1 } });
  const r = { segments: [bins(0, [2, 0, 1]), bins(1, [1, 2, 1])] };
  const peak = histogramSummary(r, 'xapk', { rank: 2 }, 2);
  assert.equal(peak.value, null);
  assert.equal(peak.count, 1);
  assert.equal(peak.status, 'no-peak');
  const levels = histogramSummary(r, 'hbase', {}, 2);
  assert.equal(levels.value, 0);
  assert.equal(levels.status, 'levels-estimated');
  r.segments[1].measurements.flags.push('partial-data');
  const total = histogramSummary(r, 'totp', {}, 2);
  assert.equal(total.value, 4);
  assert.equal(total.mean, 3.5);
  assert.equal(total.status, 'partial-data');
});

test('Measurement header actions explain unavailable parameters, sources, axes and busy state', () => {
  const state = (col, options, busy) => menuState(col, fakeCtx(options).ctx, busy);
  const all = (o, key) => assert.ok(Object.values(o).every((reason) => reason?.key === key));
  const period = scalar({ kind: 'edge', param: 'period' });
  all(state(skew()), 'measure.menu.notAvailable');
  all(state(histogram()), 'measure.menu.notAvailable');
  all(state(period, { names: ['F1'] }), 'compute.status.missing-source');
  all(state({ ...period, source: 'Fc1' }, { names: ['Fc1'], headers: { Fc1: null } }), 'compute.status.read-failed');
  const mean = state(scalar(), { units: { C1: 'Hz' } });
  assert.equal(mean.trend, null);
  assert.equal(mean.histogram, null);
  assert.equal(mean.track.key, 'measure.menu.needsEvents');
  all(state(period, { units: { C1: 'Hz' } }), 'measure.menu.needsTime');
  all(state(period, {}, { param: 'period', source: 'C1' }), 'fc.events.counting');
  all(state(period, { headers: { C1: undefined } }), 'compute.status.waiting');
  assert.equal(state(period, { windows: { C1: null } }).track, null);
  assert.equal(state(period).track, null);
});

test('Measurement header menu dispatches only enabled actions and keeps Edit available', () => {
  const { host, descendants } = measureHost(), runner = fakeRunner(), { ctx } = fakeCtx();
  const invoked = [];
  const defs = measureDefs(setup(['Set Measure = XStreamDSO.Measure', ...slotLines(1, { ParamEngine: '"Period"', Source1: '"C1"' })]));
  const table = createMeasureTable(host, { defs, runner, ...fakeTimers(), context: { ...ctx, sourceName: (n) => n },
    onMakeFc: ({ op, col, profile, level }) => invoked.push([op, col.slot, profile, level]),
    onEditSlot: (slot) => invoked.push(slot) });
  table.sync();
  const header = table.headerOf('P1');
  const menu = descendants(host).find((n) => n.getAttribute('role') === 'menu');
  header.emit('click', {});
  assert.equal(header.getAttribute('aria-expanded'), 'true');
  assert.equal(menu.children[0].getAttribute('aria-disabled'), null);
  menu.emit('click', { target: menu.children[0] });
  assert.deepEqual(invoked, [['trend', 'P1', 'hdo', 50]]);
  assert.equal(menu.hidden, true);
  table.setBusy({ param: 'period', source: 'C1' });
  header.emit('click', {});
  assert.equal(menu.children[0].getAttribute('aria-disabled'), 'true');
  assert.equal(menu.children[0].children[1].textContent, 'Counting period values in C1…');
  menu.emit('click', { target: menu.children[0] });
  assert.equal(invoked.length, 1);
  menu.emit('click', { target: menu.children[3] });
  assert.equal(invoked[1], 'P1');
  table.dispose();
});

test('Header values skip jobs and CALC starts hidden and capped operand jobs only on demand', async () => {
  const { host, descendants } = measureHost();
  const runner = fakeRunner();
  const { setTimer, clearTimer } = fakeTimers();
  const acq = { count: 30, segmentCount: 3, hUnit: 's', vUnit: 'V',
    segments: [0, 1e-3, 2e-3].map((triggerTime) => ({ triggerTime })), header: { ACQ_DURATION: Math.fround(1e-3) } };
  const { ctx } = fakeCtx({ names: ['C1', 'C2', 'C3'], headers: { C1: acq, C2: acq, C3: { ...acq } } });
  const defs = measureDefs(setup([
    'Measure.HistoOn = True',
    ...slotLines(1, { ParamEngine: '"dur"', Source1: '"C1"' }),
    ...slotLines(2, { ParamEngine: '"max"', Source1: '"C2"', View: 'False' }),
    ...slotLines(70, { ParamEngine: '"max"', Source1: '"C3"' }),
  ]));
  const reservations = [], active = new Set(), submitted = new Map();
  const submit = runner.submit;
  runner.submit = (job) => { submitted.set(job.spec.source, job.id); return submit(job); };
  runner.reserve = (bytes) => { const token = {}; active.add(token); reservations.push(bytes); return token; };
  runner.release = (token) => assert.ok(active.delete(token));
  const table = createMeasureTable(host, { defs, runner, setTimer, clearTimer, history: createHistory(),
    context: { ...ctx, sourceName: (n) => n } });
  const cell = (r, i) => descendants(host).find((n) => n.dataset.row === r).children[i].textContent;
  table.sync();
  assert.equal(submitted.size, 0);
  assert.equal(cell('value', 1), u('1.000 ms'));
  table.edit('P3', { param: 'calc', calc: { op: 'add', a: 'P2', b: 'P70' } });
  table.edit('P4', { param: 'calc', calc: { op: 'sub', a: 'P3', b: 'P70' } });
  table.sync();
  assert.deepEqual([...submitted.keys()], ['C2', 'C3']);
  assert.equal(table.headerOf('P2').textContent, 'P2:- - -');
  assert.equal(table.headerOf('P70'), null);
  assert.equal(cell('value', 3), '---');
  const histicons = descendants(host).find((n) => n.dataset.row === 'histicon').children;
  assert.equal(histicons[1].children.length, 0);
  assert.equal(histicons[3].children.length, 0);
  const settle = (source, step) => runner.resolve(submitted.get(source), { segments: [1, 2, 3].map((i) => ({
    segment: i - 1, measurements: { values: { max: step * i } },
  })) });
  settle('C2', 1);
  settle('C3', 10);
  await tick();
  assert.deepEqual([cell('value', 3), cell('mean', 3), cell('num', 3), cell('value', 4)],
    [u('33.00 V'), u('22.00 V'), '3', u('3.000 V')]);
  assert.deepEqual(reservations, [24]);
  assert.equal(active.size, 0);
  table.sync();
  table.sync();
  assert.deepEqual(reservations, [24]); // unchanged operands reuse the CALC result
  const before = table.clearSources(['C3']);
  table.sync();
  assert.equal(cell('value', 3), '---');
  table.restoreSlots(before);
  table.sync();
  settle('C3', 10);
  await tick();
  assert.equal(cell('value', 3), u('33.00 V'));
  table.dispose();
});

test('CALC retries a temporary reservation failure with unchanged inputs', async () => {
  const { host, descendants } = measureHost(), runner = fakeRunner(), budget = createBudget(16);
  Object.assign(runner, { reserve: budget.reserve, release: budget.release });
  const { ctx } = fakeCtx({ headers: { C1: { segmentCount: 2, vUnit: 'V' } } });
  const table = createMeasureTable(host, { history: createHistory(), runner, ...fakeTimers(),
    context: { ...ctx, sourceName: (n) => n } });
  table.load({ show: true, slots: [
    { slot: 'P1', param: 'max', source: 'C1' },
    { slot: 'P2', param: 'calc', calc: { op: 'add', a: 'P1', b: 'P1' } },
    { slot: 'P3', param: 'calc', calc: { op: 'add', a: 'P2', b: 'P1' } },
  ] });
  const held = budget.reserve(1);
  table.sync();
  runner.resolve('m1', { segments: [seg(0, { max: 2 }), seg(1, { max: 3 })] });
  await tick();
  const row = (name) => descendants(host).find((n) => n.dataset.row === name);
  assert.ok(row('status').children[2].firstElementChild.getAttribute('aria-label').startsWith('Not enough memory'));
  budget.release(held);
  table.sync();
  assert.equal(row('value').children[3].textContent, u('9.000 V'));
  assert.equal(row('num').children[3].textContent, '2');
  assert.equal(budget.available, 16);
  table.dispose();
});

test('A hidden two-source measurement streams its sparse segment values to CALC', async () => {
  const { host, descendants } = measureHost(), runner = fakeRunner();
  const h = { count: 30, segmentCount: 3, hUnit: 's', vUnit: 'V', header: { ACQ_DURATION: 1 },
    segments: [0, 1, 2].map((triggerTime) => ({ triggerTime })) };
  const { ctx } = fakeCtx({ headers: { C1: h, C2: { ...h } } });
  const table = createMeasureTable(host, { runner, history: createHistory(), ...fakeTimers(),
    context: { ...ctx, sourceName: (n) => n } });
  table.load({ show: true, slots: [
    { slot: 'P1', param: 'skew', source: 'C1', source2: 'C2', hidden: true },
    { slot: 'P2', param: 'dur', source: 'C1' },
    { slot: 'P3', param: 'calc', calc: { op: 'add', a: 'P1', b: 'P2' } },
  ] });
  const reply = (times) => ({ segments: times.flatMap((time, segment) => time == null ? [] : [{ segment, edges: {
    levels: { finite: 2, flags: [] }, coverage: [{ start: 0, end: 20 }],
    crossings: { standard: [{ time, slope: 'rising' }] },
  } }]) });
  table.sync();
  runner.resolve('m1', reply([2, 2, 2]));
  runner.resolve('m2', reply([3, null, 5]));
  await tick();
  const cell = (name) => descendants(host).find((n) => n.dataset.row === name).children[3].textContent;
  assert.deepEqual([cell('value'), cell('mean'), cell('num')], [u('-2.000 s'), u('-1.000 s'), '2']);
  table.dispose();
});
