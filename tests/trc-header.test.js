import { test, assert } from './harness.js';
import { buildTrc } from './fixtures.js';
import { parseTrc, parseTrcHeader, readTrcHeader } from '../js/trc.js';

test('trc header: parsing only the first bytes gives the same metadata as a full parse', () => {
  const raw = Array.from({ length: 5000 }, (_, i) => (i * 37) % 2000 - 1000);
  const bytes = buildTrc({ raw, gain: 0.002, offset: -180, dt: 8e-8, t0: -0.1, userText: 'abc' });
  const full = parseTrc(bytes, { name: 'C9' });
  const head = parseTrcHeader(bytes.subarray(0, 600), bytes.length, { name: 'C9' });
  for (const k of ['name', 'count', 'gain', 'offset', 'dt', 't0', 'vUnit', 'hUnit', 'segmentCount']) {
    assert.equal(head[k], full[k], k);
  }
  assert.equal(head.dataStart, 11 + 346 + 3);
  assert.equal(head.word, true);
  assert.equal(head.littleEndian, true);
  assert.equal(head.raw, undefined);
  // Samples read from dataStart match the full parse.
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  assert.equal(dv.getInt16(head.dataStart + 2 * 4321, true), full.raw[4321]);
});

test('trc header: a too-short head asks for more bytes; a too-small total size is truncation', () => {
  const bytes = buildTrc({ raw: [1, 2, 3, 4], segments: 2, trigTimes: [[0, 0], [1, 1e-6]] });
  try {
    parseTrcHeader(bytes.subarray(0, 360), bytes.length);
    assert.ok(false, 'expected needBytes');
  } catch (e) {
    assert.ok(e.needBytes > 360, 'needBytes');
    const h = parseTrcHeader(bytes.subarray(0, e.needBytes), bytes.length);
    assert.equal(h.segments.length, 2);
  }
  assert.throws(() => parseTrcHeader(bytes, bytes.length - 1), /truncated/);
});

test('trc header: readTrcHeader reads the first bytes, then more while the header asks', async () => {
  const bytes = buildTrc({ raw: [1, 2, 3, 4, 5, 6], segments: 3, trigTimes: [[0, 0], [1, 1e-6], [2, 2e-6]], userText: 'x'.repeat(500) });
  const reads = [];
  const read = async (length) => { reads.push(length); return bytes.subarray(0, length); };
  const full = parseTrc(bytes, { name: 'F1' });
  // Enough at once: one read of `first` bytes (never more than the trace).
  let h = await readTrcHeader(read, bytes.length, { name: 'F1' });
  assert.deepEqual(reads, [bytes.length]);
  for (const k of ['name', 'count', 'hUnit', 'vUnit', 'segmentCount']) assert.equal(h[k], full[k], k);
  assert.equal(h.dataStart, parseTrcHeader(bytes, bytes.length).dataStart);
  // A short first read: the descriptor, then the blocks it declares.
  reads.length = 0;
  h = await readTrcHeader(read, bytes.length, { name: 'F1' }, 100);
  assert.ok(reads.length >= 2 && reads[reads.length - 1] < bytes.length, `reads ${reads}`);
  assert.equal(h.segments.length, 3);
  assert.equal(h.hUnit, full.hUnit);
  // Not a trace: the parser's error.
  await assert.rejects(() => readTrcHeader(async (n) => new Uint8Array(n), 4000), /not found/);
});

test('trc header: a metadata-only read stops before samples even with a late marker', async () => {
  const raw = buildTrc({ raw: [1, 2, 3, 4], segments: 2, trigTimes: [[0, 0], [1, 1e-6]], acqDuration: 2 });
  for (const padding of [0, 10, 490]) {
    const bytes = new Uint8Array(raw.length + padding);
    bytes.set(raw, padding);
    const dataStart = raw.length + padding - 8, reads = [];
    const result = await readTrcHeader(async (length) => {
      reads.push(length);
      assert.ok(length <= dataStart, 'read reached sample bytes');
      return bytes.subarray(0, length);
    }, bytes.length, { headerOnly: true });
    assert.equal(reads.at(-1), dataStart);
    assert.deepEqual([result.dataStart, result.header.ACQ_DURATION, result.segments.length], [dataStart, 2, 2]);
  }
  await assert.rejects(() => readTrcHeader(async (n) => new Uint8Array(n), 1000, { headerOnly: true }), /not found/);
});

test('Metadata-only reads stop before waveform data even with a late descriptor and trigger times', async () => {
  const fixture = buildTrc({ raw: [1, 2, 3, 4], segments: 2, trigTimes: [[0, 0], [1, -1]] });
  for (const prefix of [0, 400]) {
    const bytes = new Uint8Array(prefix + fixture.length);
    bytes.set(fixture, prefix);
    const reads = [];
    const header = await readTrcHeader((length) => {
      reads.push(length);
      return bytes.subarray(0, length);
    }, bytes.length, { headerOnly: true });
    assert.equal(header.count, 4);
    assert.equal(header.segments[1].triggerOffset, -1);
    assert.equal(Math.max(...reads), header.dataStart);
  }
});
