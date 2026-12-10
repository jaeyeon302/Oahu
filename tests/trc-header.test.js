import { test, assert } from './harness.js';
import { buildTrc } from './fixtures.js';
import { parseTrc, parseTrcHeader } from '../js/trc.js';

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
