import { assert, test } from './harness.js';
import { buildTrc, concat } from './fixtures.js';
import { fromBytes } from '../js/lnb.js';
import { parseTrcHeader, toPhysical } from '../js/trc.js';
import { readRows } from '../js/export-dialog.js';
import { blockPlan, codesToValues, createAbort, decodeCodes, readBlocks } from '../js/range-decode.js';

function equalSamples(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) assert.equal(actual[i], expected[i], 'sample ' + i);
}

test('range decoding exactly matches readRows over random byte and word TRC ranges', async () => {
  let seed = 119;
  const random = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  for (const word of [false, true]) {
    for (const littleEndian of [false, true]) {
      for (const segments of [1, 5]) {
        const width = word ? 65536 : 256;
        const perSegment = 51;
        const raw = Array.from({ length: segments * perSegment }, () =>
          random(width + 19) % width - width / 2);
        const trc = buildTrc({ word, littleEndian, segments, raw, gain: -0.137, offset: 0.73,
          trigTimes: segments > 1 ? raw.slice(0, segments).map((_, i) => [i + 1, i * 0.01]) : [] });
        const h = parseTrcHeader(trc, trc.length);
        const entry = { offset: word && littleEndian ? 2 : 7 };
        const source = fromBytes(concat([new Uint8Array(entry.offset), trc]));
        for (let trial = 0; trial < 30; trial++) {
          const first = random(perSegment);
          const rows = random(perSegment - first + 1);
          const expected = await readRows(source, entry, h, first, rows);
          const physical = toPhysical({ ...h, raw: expected, count: expected.length });
          const codes = [];
          const values = [];
          // A flat range can cover every segment at once when it includes all rows.
          const ranges = first === 0 && rows === perSegment ? [{ first, count: expected.length }]
            : Array.from({ length: segments }, (_, segment) => ({ segment, first, count: rows }));
          for (const range of ranges) {
            const plan = blockPlan(h, { ...range, block: 1 + random(19) });
            let index = 0;
            await readBlocks(source, entry, h, plan, (chunk) => {
              assert.equal(chunk.index, index++);
              assert.ok(chunk.codes instanceof (word ? Int16Array : Int8Array));
              codes.push(...chunk.codes);
              values.push(...chunk.values);
            });
          }
          equalSamples(codes, expected);
          equalSamples(values, physical);
        }
      }
    }
  }
});

test('valid points clip each segment of a flat or local range without shifting word pairs', async () => {
  const raw = [-12, 0, 2, 257, 12, 17, -2048, 32000, -32000, 25, 39, 72];
  const trc = buildTrc({ raw, littleEndian: false, segments: 3, trigTimes: [[1, 0], [2, 0], [3, 0]] });
  const desc = new DataView(trc.buffer, 11);
  desc.setInt32(124, 1);
  desc.setInt32(128, 2);
  desc.setInt32(60, raw.length * 2 + 1);
  const bytes = concat([trc, new Uint8Array([0xAB])]);
  const header = parseTrcHeader(bytes, bytes.length);
  assert.equal(header.dataStart % 2, 1);
  const plan = blockPlan(header, { first: 2, count: 8, block: 1 });
  assert.deepEqual([...plan].map(({ first, offset, length, segment }) =>
    [first, offset - header.dataStart, length, segment]), [[2, 4, 2, 0], [5, 10, 2, 1], [6, 12, 2, 1], [9, 18, 2, 2]]);
  const all = blockPlan(header);
  assert.deepEqual([...all].map(({ first, count }) => [first, count]), [[1, 2], [5, 2], [9, 2]]);
  const source = fromBytes(bytes);
  const expected = await readRows(source, { offset: 0 }, header, 1, 2);
  const got = [];
  await readBlocks(source, { offset: 0 }, header, all, ({ codes }) => got.push(...codes));
  equalSamples(got, expected);
  assert.deepEqual([...blockPlan(header, { first: 1, count: 5, segment: 1 })], [[...all][1]]
    .map((range) => ({ ...range, index: 0 })));
  assert.deepEqual([...blockPlan(header, { segment: 1, first: 0, count: 1 })], []);
});

test('decoders accept reusable output and odd-offset views with a trailing byte', () => {
  const bytes = new Uint8Array([0, 0x80, 0x01, 0x7f, 0xff, 0x88]).subarray(1);
  const words = new Int16Array([0, 0, 42]);
  const values = new Float64Array([0, 0, 42]);
  const result = decodeCodes(bytes, { word: true, littleEndian: false }, words);
  assert.equal(result.buffer, words.buffer);
  equalSamples(result, [-32767, 32767]);
  equalSamples(words, [-32767, 32767, 42]);
  const converted = codesToValues(result, { gain: 0.25, offset: 3 }, values);
  assert.equal(converted.buffer, values.buffer);
  equalSamples(values, [-8194.75, 8188.75, 42]);
  equalSamples(decodeCodes(bytes, { word: false }), [-128, 1, 127, -1, -120]);
});

test('readBlocks is ordered, rejects a short read and stops after cancellation', async () => {
  const bytes = buildTrc({ raw: [1, 2, 3, 4] });
  const header = parseTrcHeader(bytes, bytes.length);
  const plan = blockPlan(header, { block: 1 });
  const source = fromBytes(bytes);
  const controller = createAbort();
  let reads = 0;
  const counted = { read(offset, length) { reads++; return source.read(offset, length); } };
  try {
    await readBlocks(counted, { offset: 0 }, header, plan, async ({ first }) => {
      assert.equal(first, 0);
      await Promise.resolve();
      controller.abort();
    }, { signal: controller.signal });
    throw new Error('expected cancellation');
  } catch (error) {
    assert.equal(error.name, 'AbortError');
  }
  assert.equal(reads, 1);
  await assert.rejects(() => readBlocks({ read: () => new Uint8Array(1) }, { offset: 0 }, header, plan,
    () => { throw new Error('unexpected block'); }), /Short TRC read/);
});
