import { test, assert } from './harness.js';
import { buildTrc, buildLnb, buildLss } from './fixtures.js';
import { parseTrc, parseTrcHeader, timeAt } from '../js/trc.js';
import { openLnb, fromBytes, readEntry } from '../js/lnb.js';
import { buildPyramid } from '../js/lod.js';
import { datChunks, matParts, formatG, nominalInterval } from '../js/export.js';
import {
  I18N, RAW_BUDGET, FORMATS, rangeIndices, startTime, estimateDatBytes, originalEntries, zipOverhead,
  formatBytes, formatSeconds, planExport, readRows, loadExportTrace, matFileParts, exportTraceList, uniqueFileName,
  traceEntry, exportWindows,
} from '../js/export-dialog.js';

// Deterministic sine with noise, as raw codes.
function sine(count, amplitude, period) {
  const out = [];
  let seed = 12345;
  for (let i = 0; i < count; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    out.push(Math.round(amplitude * Math.sin((2 * Math.PI * i) / period) + (seed / 2147483648 - 0.5) * amplitude * 0.05));
  }
  return out;
}

const SPECS = {
  // int16 little-endian with the "#9" block header (odd data start: DataView decoding).
  C1: { raw: sine(2000, 20000, 400), gain: 0.00125, offset: -0.5, dt: 1e-6, t0: -1e-3 },
  // int16 big-endian, no block header.
  C2: { raw: sine(1000, 9000, 250), littleEndian: false, blockHeader: false, gain: 0.002, dt: 2.5e-6, t0: -1.2e-3 },
  // int8, different dt and t0.
  F1: { raw: sine(500, 100, 50), word: false, gain: 0.04, offset: 0.25, dt: 4e-6, t0: -0.9e-3 },
  // Sequence: 3 segments of 10 points; times come from TRIGGER_OFFSET, not t0.
  M1: {
    raw: sine(30, 1000, 7), dt: 1e-7, t0: 5, segments: 3,
    trigTimes: [[0, -5e-7], [1e-3, -5.3e-7], [2e-3, -4.8e-7]],
  },
};

/** A synthetic notebook with SPECS traces (plus Setup.lss), its headers and full traces. */
async function notebook() {
  const files = Object.entries(SPECS).map(([name, spec]) => ({ name: `${name}.trc`, bytes: buildTrc(spec) }));
  files.push({ name: 'Setup.lss', bytes: buildLss({ traces: { C1: {}, C2: {}, F1: {} } }) });
  const doc = await openLnb(fromBytes(buildLnb(files)));
  const traces = {};
  for (const entry of doc.traces) {
    const name = entry.filename.replace(/\.trc$/, '');
    const bytes = await readEntry(doc, entry);
    const header = parseTrcHeader(bytes, entry.size, { name });
    const full = parseTrc(bytes, { name });
    traces[name] = { entry, header, full, pyramid: buildPyramid(full.raw) };
  }
  return { doc, traces };
}

const lines = (trace, options) => [...datChunks(trace, options)].join('').split('\r\n').slice(0, -1);

async function bytesOf(parts) {
  const chunks = [];
  for await (const part of parts) chunks.push(part);
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Header-only shape for planning tests that never read samples. */
function shape(o) {
  return {
    header: {
      name: 'C1', count: 100, segmentCount: 1, dt: 1e-9, t0: 0, segments: [], word: true,
      gain: 0.001, offset: 0, hUnit: 'S', vUnit: 'V', ...o,
    },
  };
}

test('export-dialog: one window gives each trace its own indices (own dt and t0)', async () => {
  const { traces } = await notebook();
  const window = { tStart: -2e-4, tEnd: 3e-4 };
  for (const name of ['C1', 'C2', 'F1']) {
    const { header, full } = traces[name];
    const { first, rows } = rangeIndices(header, window);
    const last = first + rows - 1;
    assert.ok(rows > 0, name);
    assert.ok(timeAt(full, first) >= window.tStart - 1e-15 && timeAt(full, first - 1) < window.tStart, `${name} first`);
    assert.ok(timeAt(full, last) <= window.tEnd + 1e-15 && timeAt(full, last + 1) > window.tEnd, `${name} last`);
  }
  assert.deepEqual(rangeIndices(traces.C1.header, window), { first: 800, rows: 501 });
  assert.deepEqual(rangeIndices(traces.C2.header, window), { first: 400, rows: 201 });
  assert.deepEqual(rangeIndices(traces.F1.header, window), { first: 175, rows: 126 });
});

test('export-dialog: window edges are inclusive and clamped to the record', async () => {
  const { traces } = await notebook();
  const h = traces.C1.header;                                     // t = -1e-3 + i * 1e-6, 2000 points
  assert.deepEqual(rangeIndices(h, null), { first: 0, rows: 2000 });
  assert.deepEqual(rangeIndices(h, { tStart: -1e-3 + 3e-6, tEnd: -1e-3 + 5e-6 }), { first: 3, rows: 3 });
  assert.deepEqual(rangeIndices(h, { tStart: -1, tEnd: 1 }), { first: 0, rows: 2000 });
  assert.deepEqual(rangeIndices(h, { tStart: 1, tEnd: 2 }), { first: 0, rows: 0 });
  assert.deepEqual(rangeIndices(h, { tStart: 0, tEnd: -1e-4 }), { first: 0, rows: 0 });
  assert.deepEqual(rangeIndices({ ...h, dt: 0 }, { tStart: 0, tEnd: 1e-4 }), { first: 0, rows: 2000 });
});

test('export-dialog: sequence rows use TRIGGER_OFFSET per segment and stay rectangular', async () => {
  const { traces } = await notebook();
  const h = traces.M1.header;
  assert.equal(h.segmentCount, 3);
  assert.deepEqual(rangeIndices(h, null), { first: 0, rows: 10 });
  // Rows in [0, 2e-7]: segment 0 has 5..7, segment 1 has 6..7, segment 2 has 5..6 -> rows 5..7 of all.
  assert.deepEqual(rangeIndices(h, { tStart: 0, tEnd: 2e-7 }), { first: 5, rows: 3 });
  // t0 (5 s) is not part of sequence times: a window around t0 holds nothing.
  assert.deepEqual(rangeIndices(h, { tStart: 4.9, tEnd: 5.1 }), { first: 0, rows: 0 });
  // Without trigger times every segment starts at t0.
  assert.deepEqual(rangeIndices({ ...h, segments: [], t0: 1e-6 }, { tStart: 1.2e-6, tEnd: 1.4e-6 }), { first: 2, rows: 3 });
});

test('export-dialog: readRows decodes int16 (both byte orders), int8 and sequence rows', async () => {
  const { doc, traces } = await notebook();
  for (const name of ['C1', 'C2', 'F1']) {
    const { entry, header, full } = traces[name];
    const raw = await readRows(doc.source, entry, header, 17, 40);
    assert.equal(raw.constructor, full.raw.constructor, name);
    assert.deepEqual([...raw], [...full.raw.subarray(17, 57)], name);
  }
  const { entry, header, full } = traces.M1;
  const rows = await readRows(doc.source, entry, header, 5, 3);
  assert.deepEqual([...rows], [5, 6, 7, 15, 16, 17, 25, 26, 27].map((i) => full.raw[i]));
  assert.deepEqual([...(await readRows(doc.source, entry, header, 0, 10))], [...full.raw]);
});

/** A ByteSource that records the length of every read. */
function counting(source) {
  const reads = [];
  return { reads, size: source.size, read: (offset, length) => { reads.push(length); return source.read(offset, length); } };
}

/** A notebook with one sequence trace of `segments` x `points` codes (int8, or int16 with `word`); code = index mod 251 - 125. */
async function sequenceDoc(segments, points, word = false) {
  const raw = word ? new Int16Array(segments * points) : new Int8Array(segments * points);
  for (let i = 0; i < raw.length; i++) raw[i] = (i % 251) - 125;
  const trigTimes = Array.from({ length: segments }, (_, s) => [s * 1e-3, -1e-6]);
  const bytes = buildTrc({ raw, word, dt: 1e-8, t0: -1e-6, segments, trigTimes });
  const doc = await openLnb(fromBytes(buildLnb([{ name: 'M1.trc', bytes }])));
  const entry = doc.traces[0];
  return { source: counting(doc.source), entry, header: parseTrcHeader(await readEntry(doc, entry), entry.size, { name: 'M1' }), raw };
}

test('export-dialog: readRows reads the rows of many short segments together', async () => {
  const { source, entry, header, raw } = await sequenceDoc(3000, 40);
  const rows = await readRows(source, entry, header, 12, 5);
  const expected = [];
  for (let s = 0; s < 3000; s++) for (let k = 12; k < 17; k++) expected.push(raw[s * 40 + k]);
  assert.deepEqual([...rows], expected);
  assert.equal(source.reads.length, 1, 'one read, not one per segment');
  assert.equal(source.reads[0], 2999 * 40 + 5);
});

test('export-dialog: readRows keeps every read within CHUNK_SAMPLES and skips large gaps', async () => {
  // Full record of 2000 x 2100 int8 codes: whole segments per read, at most 4 Mi samples each.
  const full = await sequenceDoc(2000, 2100);
  const all = await readRows(full.source, full.entry, full.header, 0, 2100);
  assert.ok(all.every((v, i) => v === full.raw[i]), 'full record');
  assert.deepEqual(full.source.reads, [1997 * 2100, 3 * 2100]);
  // 3 segments of 40000 int16 codes, 5 rows each: the 80 KB gaps are skipped, one read per segment.
  const sparse = await sequenceDoc(3, 40000, true);
  const some = await readRows(sparse.source, sparse.entry, sparse.header, 100, 5);
  assert.deepEqual([...some], [0, 1, 2].flatMap((s) => [...sparse.raw.subarray(s * 40000 + 100, s * 40000 + 105)]));
  assert.deepEqual(sparse.source.reads, [10, 10, 10]);
});

test('export-dialog: startTime adds the nominal interval once per row', () => {
  let time = -0.1;
  for (let i = 0; i < 1000; i++) time += 8e-8;
  assert.equal(startTime(-0.1, Math.fround(8e-8), 1000), time);
  assert.equal(startTime(-0.1, 8e-8, 0), -0.1);
  // A row far into a long record: the same sum as the loop (export.js accumulate).
  time = -0.1;
  for (let i = 0; i < 3000000; i++) time += 5e-9;
  assert.equal(startTime(-0.1, 5e-9, 3000000), time);
});

test('export-dialog: the time column estimate follows the running sum the export writes', () => {
  // A long record whose times drift in their last digits: most take all 10 significant digits.
  const rows = 1000000;
  const h = { dt: nominalInterval(0.2 / rows), t0: -0.1, segments: [], segmentCount: 1, gain: 0.001, offset: 0, word: true };
  const timeColumn = estimateDatBytes(h, 0, rows, 'time+amplitude', [0, 0]) - estimateDatBytes(h, 0, rows, 'amplitude', [0, 0]);
  let actual = 0;
  let time = -0.1;
  for (let i = 0; i < rows; i++) {
    actual += formatG(time, 10, 2).length + 1;
    time += h.dt;
  }
  assert.ok(Math.abs(timeColumn - actual) <= 0.02 * actual, `estimate ${timeColumn}, actual ${actual}`);
});

test('export-dialog: a range export has exactly the lines of a full export (.dat)', async () => {
  const { doc, traces } = await notebook();
  const window = { tStart: -2e-4, tEnd: 3e-4 };
  for (const name of ['C1', 'C2', 'F1']) {
    const { entry, header, full } = traces[name];
    const plan = planExport({ traces: [{ header }], format: 'dat', window });
    const item = plan.items[0];
    const part = await loadExportTrace(doc.source, entry, item);
    assert.deepEqual(lines(part), lines(full).slice(item.first, item.first + item.rows), name);
    assert.deepEqual(lines(part, { subformat: 'amplitude' }),
      lines(full, { subformat: 'amplitude' }).slice(item.first, item.first + item.rows), `${name} amplitude`);
  }
  const { entry, header, full } = traces.M1;
  const plan = planExport({ traces: [{ header }], format: 'dat', window: { tStart: 0, tEnd: 2e-7 } });
  const part = await loadExportTrace(doc.source, entry, plan.items[0]);
  const all = lines(full);
  assert.deepEqual(lines(part), [5, 6, 7, 15, 16, 17, 25, 26, 27].map((i) => all[i]));
});

test('export-dialog: matFileParts loads one trace at a time and equals one matParts call', async () => {
  const { doc, traces } = await notebook();
  const now = new Date(Date.UTC(2026, 0, 3, 2, 6, 15));
  const plan = planExport({ traces: ['C1', 'F1', 'M1'].map((n) => traces[n]), format: 'mat' });
  assert.deepEqual(plan.items.map((i) => i.variable), ['C1', 'F1', 'M1']);
  const loaded = [];
  const load = async (item) => {
    loaded.push(item.name);
    return loadExportTrace(doc.source, traces[item.name].entry, item);
  };
  const actual = await bytesOf(matFileParts(plan.items, load, { now }));
  const expected = await bytesOf(matParts(['C1', 'F1', 'M1'].map((n) => ({ trace: traces[n].full })), { now }));
  assert.deepEqual(loaded, ['C1', 'F1', 'M1']);
  assert.equal(actual.length, expected.length);
  assert.ok(actual.every((b, i) => b === expected[i]), 'MAT bytes differ');
  assert.equal(plan.files[0].size, actual.length, 'MAT size estimate is exact');
});

test('export-dialog: a trace range over the budget is refused with a shorter-range message', async () => {
  const { traces } = await notebook();
  const { header } = traces.C1;                                   // 2000 int16 points = 4000 bytes
  const plan = planExport({ traces: [{ header }], format: 'dat', budget: 3000 });
  assert.equal(plan.errors.length, 1);
  assert.deepEqual(plan.errors[0], { key: 'export.error.budget', vars: { name: 'C1', size: '3.9\u202fKiB', budget: '2.9\u202fKiB' } });
  assert.ok(/shorter range/.test(I18N.en['export.error.budget']));
  const zoomed = planExport({ traces: [{ header }], format: 'dat', budget: 3000, window: { tStart: -5e-4, tEnd: 0 } });
  assert.equal(zoomed.errors.length, 0);
  assert.equal(zoomed.items[0].rawBytes, 1002);
  // The default budget: 256 MiB of raw codes per trace range.
  assert.equal(RAW_BUDGET, 268435456);
  assert.equal(planExport({ traces: [shape({ count: 2 ** 27 })], format: 'dat' }).errors.length, 0);
  assert.equal(planExport({ traces: [shape({ count: 2 ** 27 + 1 })], format: 'dat' }).errors[0].key, 'export.error.budget');
  assert.equal(planExport({ traces: [shape({ count: 2 ** 28, word: false })], format: 'mat' }).errors[0].key, 'export.error.matLimit');
});

test('export-dialog: size estimates against the actual export.js output', async () => {
  const { doc, traces } = await notebook();
  for (const format of ['dat', 'dat-amplitude']) {
    const subformat = format === 'dat' ? 'time+amplitude' : 'amplitude';
    const plan = planExport({ traces: ['C1', 'C2', 'F1', 'M1'].map((n) => traces[n]), format });
    assert.equal(plan.files.length, 4);
    assert.equal(plan.exact, false);
    let content = 0;
    for (const file of plan.files) {
      const actual = [...datChunks(traces[file.item.name].full, { subformat })].join('').length;
      content += file.size;
      assert.ok(Math.abs(file.size - actual) <= 0.1 * actual, `${format} ${file.name}: estimate ${file.size}, actual ${actual}`);
    }
    assert.equal(plan.size, content + zipOverhead(plan.files.map((f) => f.name)));
  }
  const header = traces.C1.header;
  assert.equal(estimateDatBytes(header, 0, 0, 'time+amplitude'), 0);
  // Originals are copied as they are: exact sizes.
  const originals = originalEntries(doc, ['C1', 'M1']);
  assert.deepEqual(originals.map((e) => e.filename), ['C1.trc', 'M1.trc', 'Setup.lss']);
  const plan = planExport({ traces: [traces.C1, traces.M1], format: 'original', originals });
  assert.equal(plan.exact, true);
  assert.deepEqual(plan.files.map((f) => f.size), originals.map((e) => e.size));
  assert.equal(plan.size, originals.reduce((n, e) => n + e.size, 0) + zipOverhead(['C1.trc', 'M1.trc', 'Setup.lss']));
  assert.equal(zipOverhead(['a.dat']), 22 + 30 + 16 + 46 + 10);
  assert.equal(zipOverhead(['한.dat']), 22 + 30 + 16 + 46 + 14);
});

test('export-dialog: file names follow MAUI <trace>--<title>--NNNNN', async () => {
  const { traces } = await notebook();
  const both = [traces.C1, traces.F1];
  const o = { title: 'Run', counter: 7 };
  const dat = planExport({ ...o, traces: both, format: 'dat' });
  assert.deepEqual(dat.files.map((f) => f.name), ['C1--Run--00007.dat', 'F1--Run--00007.dat']);
  assert.equal(dat.archive, 'Run--00007.zip');
  assert.equal(planExport({ ...o, traces: [traces.C1], format: 'dat-amplitude' }).archive, null);
  assert.deepEqual(planExport({ ...o, traces: [traces.C1], format: 'mat' }).files.map((f) => f.name), ['C1--Run--00007.mat']);
  const mat = planExport({ ...o, traces: both, format: 'mat' });
  assert.deepEqual(mat.files.map((f) => f.name), ['Run--00007.mat']);
  assert.equal(mat.archive, null);
  // The picture of the screen is Save ▸ Image now, not a format of this dialog.
  assert.equal(FORMATS.includes('png'), false);
  assert.throws(() => planExport({ traces: [], format: 'png' }), /unknown format/);
  assert.equal(planExport({ title: 'a/b: c', counter: 99999, traces: [traces.C1], format: 'dat' }).files[0].name,
    'C1--a_b_ c--99999.dat');
  for (const counter of [-1, 100000, 1.5, NaN]) {
    assert.deepEqual(planExport({ traces: both, format: 'dat', counter }).errors, [{ key: 'export.error.counter', vars: undefined }]);
  }
  assert.equal(planExport({ traces: [], format: 'mat' }).errors[0].key, 'export.error.noTraces');
});

test('export-dialog: uniqueFileName adds (2), (3)... and ignores letter case', () => {
  const taken = new Set();
  const make = (base) => (suffix) => `${base}${suffix}.dat`;
  assert.deepEqual(['C1', 'C1', 'c1', 'C2', 'C1'].map((b) => uniqueFileName(make(b), taken)),
    ['C1.dat', 'C1(2).dat', 'c1(3).dat', 'C2.dat', 'C1(4).dat']);
  assert.deepEqual([...taken], ['c1.dat', 'c1(2).dat', 'c1(3).dat', 'c2.dat', 'c1(4).dat']);
});

test('export-dialog: .dat and original names in one ZIP are unique after unsafe characters go', async () => {
  // Loose files "C1?.trc", "C1*.trc", "C1:.trc" (legal on macOS and Linux) and "c1.trc" next to "C1.trc".
  const dat = planExport({ traces: ['C1?', 'C1*', 'C1:'].map((name) => shape({ name })), format: 'dat' });
  assert.deepEqual(dat.files.map((f) => f.name), ['C1_--Trace--00000.dat', 'C1_(2)--Trace--00000.dat', 'C1_(3)--Trace--00000.dat']);
  assert.deepEqual(dat.items.map((i) => i.name), ['C1?', 'C1*', 'C1:']);
  assert.equal(dat.size, dat.files.reduce((n, f) => n + f.size, 0) + zipOverhead(dat.files.map((f) => f.name)));
  const cased = planExport({ traces: ['C1', 'c1'].map((name) => shape({ name })), format: 'dat-amplitude' });
  assert.deepEqual(cased.files.map((f) => f.name), ['C1--Trace--00000.dat', 'c1(2)--Trace--00000.dat']);
  // MAT variables were already unique (matVariableName).
  assert.deepEqual(planExport({ traces: ['C1?', 'C1*'].map((name) => shape({ name })), format: 'mat' }).items.map((i) => i.variable),
    ['C1_', 'C1__2']);
  const entry = (filename, size) => ({ filename, size, offset: 0 });
  const originals = [entry('C1?.trc', 10), entry('C1*.trc', 11), entry('c1_.TRC', 12), entry('Setup.lss', 13), entry('README', 1), entry('README', 2)];
  const plan = planExport({ traces: [], format: 'original', originals });
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(plan.files.map((f) => f.name), ['C1_.trc', 'C1_(2).trc', 'c1_(3).TRC', 'Setup.lss', 'README', 'README(2)']);
  assert.deepEqual(plan.files.map((f) => f.size), [10, 11, 12, 13, 1, 2]);
});

test('export-dialog: original files need no chosen trace (Setup.lss and ScreenDump.png on their own)', async () => {
  const { doc } = await notebook();
  const originals = originalEntries(doc, []);
  assert.deepEqual(originals.map((e) => e.filename), ['Setup.lss']);
  const plan = planExport({ traces: [], format: 'original', originals });
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(plan.files.map((f) => f.name), ['Setup.lss']);
  assert.equal(plan.archive, null);
  // Loose .trc files have neither: nothing to save without a trace.
  assert.equal(planExport({ traces: [], format: 'original', originals: [] }).errors[0].key, 'export.error.noTraces');
  for (const format of ['mat', 'dat', 'dat-amplitude']) {
    assert.equal(planExport({ traces: [], format, originals }).errors[0].key, 'export.error.noTraces', format);
  }
});

test('export-dialog: exportTraceList offers every notebook trace in notebook order', async () => {
  const files = ['C2', 'C10', 'F1', 'C1', 'M1'].map((name) => ({
    name: `${name}.trc`, bytes: buildTrc(name === 'F1' ? { raw: [1, 2], gain: 0 } : { raw: [1, 2, 3] }),
  }));
  const doc = await openLnb(fromBytes(buildLnb(files)));
  const order = doc.traces.map((e) => e.filename.replace(/\.trc$/, ''));
  assert.deepEqual(order, ['C1', 'C2', 'C10', 'F1', 'M1']);
  // Loaded by the scope in another order (C2 was switched on last); C1 and C10 are hidden (not loaded).
  const td = (name) => ({ name, header: { name }, pyramid: { levels: [] } });
  const loaded = { M1: td('M1'), C2: td('C2') };
  const read = [];
  const readHeader = async (entry) => {
    read.push(entry.filename);
    return parseTrcHeader(await readEntry(doc, entry), entry.size, { name: entry.filename });
  };
  const list = await exportTraceList(doc, loaded, readHeader);
  assert.deepEqual(list.map((x) => x.header?.name ?? x.name), order);
  assert.equal(list[order.indexOf('C2')], loaded.C2, 'a loaded trace brings its TraceData (pyramid)');
  assert.equal(list[order.indexOf('M1')], loaded.M1);
  assert.deepEqual(read.sort(), ['C1.trc', 'C10.trc', 'F1.trc'], 'only the traces not loaded are read');
  assert.equal(list[order.indexOf('C1')].header.count, 3);
  const bad = list[order.indexOf('F1')];
  assert.equal(bad.header, undefined);
  assert.equal(bad.name, 'F1');
  assert.ok(/VERTICAL_GAIN/.test(bad.error), bad.error);
  // A header-only trace plans and exports like a loaded one; an unreadable one is an original file only.
  const c1 = list[order.indexOf('C1')];
  const plan = planExport({ traces: [c1], format: 'dat' });
  assert.deepEqual(plan.errors, []);
  const trace = await loadExportTrace(doc.source, doc.traces[order.indexOf('C1')], plan.items[0]);
  assert.deepEqual([...trace.raw], [1, 2, 3]);
  assert.deepEqual(originalEntries(doc, ['F1']).map((e) => e.filename), ['F1.trc']);
  assert.ok(I18N.en['export.unreadable'] && I18N.ko['export.unreadable']);
});

test('export-dialog: two traces of one name are one row; header and samples come from the last', async () => {
  // Loose files C1.trc from two folders (main.js readTraceFiles keeps both entries), and C2.trc.
  const parts = [buildTrc({ raw: [1, 2, 3] }), buildTrc({ raw: [7, 8, 9, 10] }), buildTrc({ raw: [5, 6] })];
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  const entries = ['C1.trc', 'C1.trc', 'C2.trc'].map((filename, index) => {
    const entry = { index, filename, type: 2, attributes: 0, offset, size: parts[index].length, lastWriteTime: '' };
    bytes.set(parts[index], offset);
    offset += parts[index].length;
    return entry;
  });
  const doc = { source: fromBytes(bytes), header: null, entries, traces: entries, setup: null, screenDump: null };
  assert.equal(traceEntry(doc, 'C1'), entries[1], 'the last, as the scope view entryOf');
  assert.equal(traceEntry(doc, 'C2'), entries[2]);
  assert.equal(traceEntry(doc, 'C3'), undefined);
  const readHeader = async (e) => parseTrcHeader(await readEntry(doc, e), e.size, { name: e.filename.replace(/\.trc$/, '') });
  const list = await exportTraceList(doc, {}, readHeader);
  assert.deepEqual(list.map((x) => [x.header.name, x.header.count]), [['C1', 4], ['C2', 2]]);
  const scopeC1 = { header: list[0].header, pyramid: { levels: [] } }; // loaded by the scope (last entry)
  assert.equal((await exportTraceList(doc, { C1: scopeC1 }, readHeader))[0], scopeC1);
  const plan = planExport({ traces: [list[0]], format: 'dat' });
  assert.deepEqual(plan.files.map((f) => f.name), ['C1--Trace--00000.dat']);
  const trace = await loadExportTrace(doc.source, traceEntry(doc, 'C1'), plan.items[0]);
  assert.deepEqual([...trace.raw], [7, 8, 9, 10]);
  // Original files: both entries.
  const originals = planExport({ traces: [list[0]], format: 'original', originals: originalEntries(doc, ['C1']) });
  assert.deepEqual(originals.files.map((f) => [f.name, f.entry.offset]), [['C1.trc', 0], ['C1(2).trc', parts[0].length]]);
});

test('export-dialog: exportWindows keeps the windows the view shows; an FFT exports its own window in Hz, else its whole record', () => {
  const w = (tStart, tEnd) => ({ tStart, tEnd });
  // The scope put the Setup.lss windows of F1, F2 and F4 in its state when it opened; the user made
  // F3 follow the timebase again (its window is gone), F2 has a window of its own now.
  const own = { F1: w(1e-3, 1.5e-3), F2: w(0, 1), F4: w(8, 9), Zc1: w(2, 3) };
  const lss = { F1: w(1e-3, 1.5e-3), F2: w(4, 5), F3: w(6, 7), F4: w(8, 9), F5: w(1, 2) };
  const traces = [
    { header: { name: 'C1', hUnit: 'S' } },
    { header: { name: 'F1', hUnit: 'S' } },   // its Setup.lss window, still shown: kept
    { header: { name: 'F2', hUnit: 'Hz' } },  // a window that is not the Setup.lss one: kept
    { header: { name: 'F3', hUnit: 'S' } },   // follows the timebase: its Setup.lss window does not come back
    { header: { name: 'F4', hUnit: 'Hz' } },  // an FFT the scope has not settled yet: no time window
    { name: 'F5', error: 'VERTICAL_GAIN' },   // unreadable
  ];
  const out = exportWindows(own, lss, traces);
  assert.deepEqual({ ...out }, { F1: w(1e-3, 1.5e-3), F2: w(0, 1), Zc1: w(2, 3) });
  assert.deepEqual(Object.keys(own), ['F1', 'F2', 'F4', 'Zc1'], 'own unchanged');
  const odd = exportWindows({ constructor: w(0, 1) }, { constructor: w(0, 1) }, [{ header: { name: 'constructor', hUnit: 'Hz' } }]);
  assert.deepEqual({ ...odd }, {}, 'a name like an Object member');
  assert.deepEqual({ ...exportWindows(own, {}, traces) }, own, 'no Setup.lss windows');
  assert.deepEqual({ ...exportWindows({}, lss, traces) }, {}, 'none added (no record known)');
  // With its record known (5000 bins of 10 Hz from 0 Hz), an FFT without a window of its own, or
  // with only its Setup.lss window, exports its whole record, never the timebase window; one with
  // its own window in Hz exports that. A trace in seconds without one still follows the timebase.
  const fft = (name, more = {}) => ({ header: { name, hUnit: 'Hz', count: 5000, dt: 10, t0: 0, segmentCount: 1, ...more } });
  const known = [fft('F2'), fft('F4'), fft('F6', { hUnit: ' Hz ' }), { header: { name: 'F7', hUnit: 'S', count: 5000, dt: 1e-6, t0: 0 } },
    fft('F8', { count: 0 })];
  assert.deepEqual({ ...exportWindows({ F2: w(1000, 2000), F4: w(8, 9) }, lss, known) },
    { F2: w(1000, 2000), F4: w(0, 50000), F6: w(0, 50000) });
});

test('export-dialog: traces without samples in the range are left out', async () => {
  const { traces } = await notebook();
  // C1 ends at about +1 ms, C2 at about +1.3 ms, F1 at about +1.1 ms.
  const plan = planExport({ traces: [traces.C1, traces.C2], format: 'mat', window: { tStart: 1.2e-3, tEnd: 1.25e-3 } });
  assert.deepEqual(plan.items.map((i) => i.name), ['C2']);
  assert.deepEqual(plan.warnings, [{ key: 'export.warn.emptyTrace', vars: { name: 'C1' } }]);
  assert.deepEqual(plan.files.map((f) => f.name), ['C2--Trace--00000.mat']);
  const none = planExport({ traces: [traces.C1, traces.F1], format: 'dat', window: { tStart: 2, tEnd: 3 } });
  assert.deepEqual(none.errors, [{ key: 'export.error.empty', vars: undefined }]);
  assert.deepEqual(none.warnings, []);
});

test('export-dialog: a window per trace (R15) gives each trace its own rows; null gives the full record', async () => {
  const { traces } = await notebook();
  const own = { F1: { tStart: 0, tEnd: 1e-4 }, Zc1: { tStart: -1, tEnd: 1 } };
  const view = { tStart: -2e-4, tEnd: 3e-4 };
  const asked = [];
  const windowOf = (name) => {
    asked.push(name);
    return own[name] ?? view;
  };
  const plan = planExport({ traces: [traces.C1, traces.F1], format: 'dat', window: windowOf });
  const rows = (name) => plan.items.find((i) => i.name === name);
  assert.deepEqual([rows('C1').first, rows('C1').rows], [800, 501]);
  assert.deepEqual({ first: rows('F1').first, rows: rows('F1').rows }, rangeIndices(traces.F1.header, own.F1));
  assert.deepEqual(rangeIndices(traces.F1.header, own.F1), { first: 225, rows: 26 });
  // Only the listed traces are planned: a zoom trace (Zc1, no data) never reaches the export
  // even when it has a window.
  assert.deepEqual(asked, ['C1', 'F1']);
  assert.deepEqual(plan.items.map((i) => i.name), ['C1', 'F1']);
  assert.deepEqual(plan.files.map((f) => f.name.split('--')[0]), ['C1', 'F1']);
  // A function that answers null for a trace exports its full record; so does window: null.
  const full = planExport({ traces: [traces.C1, traces.F1], format: 'mat', window: (n) => (n === 'F1' ? own.F1 : null) });
  assert.deepEqual(full.items.map((i) => [i.name, i.first, i.rows]), [['C1', 0, 2000], ['F1', 225, 26]]);
  const none = planExport({ traces: [traces.C1, traces.F1], format: 'mat', window: null });
  assert.deepEqual(none.items.map((i) => i.rows), [2000, 500]);
  // One object still applies to every trace.
  const one = planExport({ traces: [traces.C1, traces.F1], format: 'mat', window: view });
  assert.deepEqual(one.items.map((i) => i.rows), [501, 126]);
  assert.ok(/own window/.test(I18N.en['export.range.viewEach']));
  assert.equal(I18N.ko['export.range.viewEach'], '현재 화면 (트레이스별 표시 범위)');
});

test('export-dialog: large outputs carry a warning', () => {
  const plan = planExport({ traces: [shape({ count: 2 ** 27, dt: 8e-8, t0: -0.1 })], format: 'dat' });
  assert.equal(plan.errors.length, 0);
  assert.ok(plan.size > 2 ** 30);
  assert.equal(plan.warnings[0].key, 'export.warn.large');
  assert.equal(planExport({ traces: [shape({})], format: 'dat' }).warnings.length, 0);
});

test('export-dialog: formatBytes and formatSeconds', () => {
  assert.equal(formatBytes(512), '512\u202fB');
  assert.equal(formatBytes(1536), '1.5\u202fKiB');
  assert.equal(formatBytes(RAW_BUDGET), '256\u202fMiB');
  assert.equal(formatBytes(1.25 * 2 ** 30), '1.3\u202fGiB');
  assert.equal(formatBytes(1023), '1023\u202fB');
  assert.equal(formatBytes(2 ** 20 - 1), '1\u202fMiB');           // not "1024 KiB"
  assert.equal(formatSeconds(-2.5e-6), '-2.5\u202fµs');
  assert.equal(formatSeconds(0.1), '100\u202fms');
  assert.equal(formatSeconds(0), '0\u202fs');
  assert.equal(formatSeconds(1.23456e-9), '1.235\u202fns');
});

test('export-dialog: I18N has the same keys in English and Korean, and every format a label', () => {
  assert.deepEqual(Object.keys(I18N.ko).sort(), Object.keys(I18N.en).sort());
  for (const format of FORMATS) assert.ok(I18N.en[`export.format.${format}`], format);
});
