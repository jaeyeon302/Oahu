import { fromBytes, openLnb, readEntry } from '../js/lnb.js';
import { parseTrc, parseTrcHeader } from '../js/trc.js';
import { buildLnb, buildLss, buildTrc, buildXPortRecord, concat } from './fixtures.js';
import { assert, test } from './harness.js';
import { NOTEBOOK_HEADER_BYTES, buildDirectory, buildNotebookHeader, buildTrcHeader, byteSum, fillSamples } from '../tools/lnb-writer.js';

function encodeSamples(raw, word) {
  if (!word) return Uint8Array.from(raw);
  const bytes = new Uint8Array(raw.length * 2);
  const view = new DataView(bytes.buffer);
  raw.forEach((value, i) => view.setInt16(i * 2, value, true));
  return bytes;
}

function piecewiseNotebook(files) {
  const dir = buildDirectory(files.map(({ name, bytes }) => ({ name, size: bytes.length })));
  const dataLength = files.reduce((sum, { bytes }) => sum + bytes.length, 0);
  const header = buildNotebookHeader({
    dirOffset: NOTEBOOK_HEADER_BYTES + dataLength, dirLength: dir.length, dirChecksum: byteSum(dir),
  });
  return concat([header, ...files.map(({ bytes }) => bytes), dir]);
}

test('piecewise notebook matches fixture bytes, directory, waveform headers and samples', async () => {
  const traces = [
    { name: 'C1', points: 17, word: false, segments: 1, dt: 2e-9, t0: 0, blockHeader: false },
    { name: 'F2', points: 24, word: true, segments: 3, dt: 4e-9, t0: -8e-9, blockHeader: true },
  ];
  const metadata = [
    { name: 'Setup.lss', bytes: buildLss({ gridMode: 'Dual' }) },
    { name: 'XPortRecord.xml', bytes: buildXPortRecord({ traces: traces.map(({ name }) => name) }) },
  ];
  const streamed = [...metadata];
  const fixtures = [...metadata];
  const expectedSamples = [];
  for (const { name, points, ...options } of traces) {
    const trace = expectedSamples.length;
    const raw = fillSamples(new Int16Array(points), 0, { trace, word: options.word });
    const header = buildTrcHeader(points, { ...options, traceLabel: name });
    const filename = `${name}.trc`;
    streamed.push({ name: filename, bytes: concat([header, encodeSamples(raw, options.word)]) });
    const duration = (points / options.segments) * options.dt;
    const trigTimes = options.segments === 1 ? [] : [[0, options.t0], [duration, options.t0], [2 * duration, options.t0]];
    fixtures.push({ name: filename, bytes: buildTrc({ ...options, raw, trigTimes, traceLabel: name }) });
    expectedSamples.push(Array.from(raw));
  }
  const assembled = piecewiseNotebook(streamed);
  const fixture = buildLnb(fixtures);
  assert.deepEqual(assembled, fixture);

  const actual = await openLnb(fromBytes(assembled));
  const expected = await openLnb(fromBytes(fixture));
  assert.deepEqual(actual.warnings, []);
  assert.deepEqual(actual.header, expected.header);
  assert.deepEqual(actual.entries, expected.entries);
  for (const [i, entry] of actual.traces.entries()) {
    const waveform = parseTrc(await readEntry(actual, entry), { name: entry.filename });
    const reference = parseTrc(await readEntry(expected, expected.traces[i]), { name: entry.filename });
    assert.deepEqual(waveform.header, reference.header);
    assert.deepEqual(waveform.segments, reference.segments);
    assert.deepEqual(waveform.warnings, []);
    assert.deepEqual(Array.from(waveform.raw), Array.from(reference.raw));
    assert.deepEqual(Array.from(waveform.raw), expectedSamples[i]);
  }
});

test('sample generator supports independent, out-of-order chunks in both sample widths', () => {
  const start = 2 ** 31 - 102;
  for (const word of [false, true]) {
    const options = { seed: 0x98761234, trace: 18, word };
    const complete = fillSamples(new Int16Array(257), start, options);
    const chunked = new Int16Array(complete.length);
    for (const [from, to] of [[188, 257], [1, 188], [0, 1]]) {
      fillSamples(chunked.subarray(from, to), start + from, options);
    }
    assert.deepEqual(chunked, complete);
    const differentTrace = fillSamples(new Int16Array(complete.length), start, { ...options, trace: 19 });
    assert.ok(complete.some((v, i) => v !== differentTrace[i]));
    const differentSeed = fillSamples(new Int16Array(complete.length), start, { ...options, seed: 2 });
    assert.ok(complete.some((v, i) => v !== differentSeed[i]));
    const bound = word ? 2048 : 128;
    assert.ok(complete.every((v) => v >= -bound && v < bound));
  }
});

test('XPCF header preserves all 64-bit field halves and checksums above 4 GiB', () => {
  const dirOffset = 2 ** 32 + 80 + 271;
  const dirLength = 2 ** 32 + 148;
  const dirChecksum = 2 ** 32 + 0x71;
  const header = buildNotebookHeader({ dirOffset, dirLength, dirChecksum });
  const view = new DataView(header.buffer);
  assert.equal(header.length, 80);
  for (const [position, low, high] of [
    [0x20, 80, 0], [0x28, 351, 1], [0x30, 148, 1], [0x38, 0x71, 1], [0x40, 80, 0], [0x48, 271, 1],
  ]) {
    assert.equal(view.getUint32(position, true), low);
    assert.equal(view.getUint32(position + 4, true), high);
  }
  assert.equal(view.getUint32(0x18, true), 1);
  assert.equal(view.getUint32(0x10, true), byteSum(header.subarray(0, 0x10)) + byteSum(header.subarray(0x18)));
  assert.equal(view.getUint32(0x14, true), 0);
});

test('directory preserves decimal entry offsets above 4 GiB and escapes ASCII filenames', async () => {
  const size = 2 ** 32 + 5;
  const dirOffset = NOTEBOOK_HEADER_BYTES + size + 9;
  const dir = buildDirectory([{ name: 'padding', size }, { name: 'T&"<1>.trc', size: 9 }]);
  const header = buildNotebookHeader({ dirOffset, dirLength: dir.length, dirChecksum: byteSum(dir) });
  const source = { size: dirOffset + dir.length, async read(offset, length) {
    if (offset === 0 && length === header.length) return header;
    assert.equal(offset, dirOffset);
    assert.equal(length, dir.length);
    return dir;
  } };
  const doc = await openLnb(source);
  assert.deepEqual(doc.warnings, []);
  assert.equal(doc.entries[0].size, size);
  assert.equal(doc.traces[0].filename, 'T&"<1>.trc');
  assert.equal(doc.traces[0].offset, NOTEBOOK_HEADER_BYTES + size);
});

test('TRC header handles the last representable single-array size and validates segments', () => {
  for (const [word, max] of [[true, 1073741823], [false, 2147483647]]) {
    const header = buildTrcHeader(max, { word });
    const size = header.length + max * (word ? 2 : 1);
    const descriptor = parseTrcHeader(header, size);
    assert.equal(String.fromCharCode(...header.subarray(0, 12)), `#A${size - 12}`);
    assert.equal(descriptor.dataStart, header.length);
    assert.equal(descriptor.count, max);
    assert.deepEqual(descriptor.warnings, []);
    assert.throws(() => buildTrcHeader(max + 1, { word }), /WAVE_ARRAY_1 exceeds 2147483647 bytes/);
  }
  assert.throws(() => buildTrcHeader(65536, { segments: 65536 }), /NOM_SUBARRAY_COUNT/);
  assert.throws(() => buildTrcHeader(10, { segments: 3 }), /evenly/);
});
