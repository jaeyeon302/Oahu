import { test, assert } from './harness.js';
import { ascii, buildLnb, buildLss, buildTrc, concat } from './fixtures.js';
import { decodeText, fromBytes, fromFile, openLnb, readEntry, readText } from '../js/lnb.js';
import { parseTrc } from '../js/trc.js';

const HEADER_LENGTH = 80;
const HEADER_CHECKSUM = 0x10;
const DIRECTORY_OFFSET = 0x28;
const DIRECTORY_LENGTH = 0x30;
const DIRECTORY_CHECKSUM = 0x38;

const open = (bytes) => openLnb(fromBytes(bytes));
const checksum = (bytes) => bytes.reduce((sum, byte) => sum + byte, 0);

// All edited fields fit in the low 32 bits of the fixture's 64-bit fields.
function editHeader(bytes, offset, value) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, HEADER_LENGTH);
  view.setUint32(offset, value, true);
  view.setUint32(HEADER_CHECKSUM, 0, true);
  view.setUint32(HEADER_CHECKSUM, checksum(bytes.subarray(0, HEADER_LENGTH)), true);
}

function editDirectory(bytes, edit) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, HEADER_LENGTH);
  const offset = view.getUint32(DIRECTORY_OFFSET, true);
  const dir = ascii(edit(decodeText(bytes.subarray(offset))));
  const edited = concat([bytes.subarray(0, offset), dir]);
  editHeader(edited, DIRECTORY_LENGTH, dir.length);
  editHeader(edited, DIRECTORY_CHECKSUM, checksum(dir));
  return edited;
}

// The JavaScriptCore shell lacks Blob. Its stub implements just the two members fromFile uses.
function fileOf(bytes) {
  if (typeof Blob === 'function') return new Blob([bytes]);
  return {
    size: bytes.length,
    slice: (start, end) => ({ arrayBuffer: async () => bytes.slice(start, end).buffer }),
  };
}

test('lnb edge: a changed final magic byte is rejected even with a correct checksum', async () => {
  const bytes = buildLnb([]);
  bytes[15] ^= 1;
  editHeader(bytes, DIRECTORY_OFFSET, HEADER_LENGTH);
  await assert.rejects(() => open(bytes), /Not a LabNotebook/);
});

test('lnb edge: a ZIP signature alone gets the legacy format error', async () => {
  const bytes = buildLnb([]);
  bytes.set(ascii('PK\x03\x04'));
  await assert.rejects(() => open(bytes.subarray(0, 4)), /legacy ZIP LabNotebook/);
});

test('lnb edge: a header-only checksum mismatch warns and preserves the entries', async () => {
  const bytes = buildLnb([{ name: 'Setup.lss', bytes: buildLss() }]);
  bytes[HEADER_CHECKSUM] ^= 1;
  const doc = await open(bytes);
  assert.equal(doc.setup.filename, 'Setup.lss');
  assert.equal(doc.warnings.length, 1);
  assert.ok(/^Header checksum mismatch/.test(doc.warnings[0]));
});

test('lnb edge: out-of-file directory offset and length each get a directory error', async () => {
  for (const field of [DIRECTORY_OFFSET, DIRECTORY_LENGTH]) {
    const bytes = buildLnb([]);
    editHeader(bytes, field, bytes.length + 1);
    await assert.rejects(() => open(bytes), /truncated LabNotebook: the directory/, `field ${field}`);
  }
  await assert.rejects(() => open(buildLnb([]).subarray(0, -1)), /truncated LabNotebook: the directory/);
});

test('lnb edge: an empty directory opens, while a missing directory element fails', async () => {
  const bytes = buildLnb([]);
  const doc = await open(bytes);
  assert.deepEqual([doc.entries, doc.traces, doc.warnings], [[], [], []]);
  assert.deepEqual([doc.setup, doc.screenDump, doc.record], [null, null, null]);
  await assert.rejects(() => open(editDirectory(bytes, () => '')), /no file directory found/);
});

test('lnb edge: moving directory entries preserves their data offsets and trace order', async () => {
  const names = ['C10.trc', 'C2.trc', 'C1.trc'];
  const raw = [[10], [2, -2, 22], [1, -1]];
  const bytes = buildLnb(names.map((name, index) => ({ name, bytes: buildTrc({ raw: raw[index] }) })));
  const edited = editDirectory(bytes, (dir) => {
    const [first, second, third] = dir.match(/<XPCFEntry\b[^<>]+\/>/g);
    return `<XPCFDir>${second}${third}${first}</XPCFDir>`;
  });
  const doc = await open(edited);
  assert.deepEqual(doc.entries.map((entry) => entry.index), [1, 2, 0]);
  assert.ok(doc.entries[2].offset < doc.entries[0].offset);
  assert.deepEqual(doc.traces.map((entry) => entry.filename), ['C1.trc', 'C2.trc', 'C10.trc']);
  for (const entry of doc.entries) {
    const trace = parseTrc(await readEntry(doc, entry));
    assert.deepEqual(Array.from(trace.raw), raw[entry.index], entry.filename);
  }
  assert.deepEqual(doc.warnings, []);
});

test('lnb edge: unknown types remain readable, with a case-insensitive trace extension fallback', async () => {
  const setup = buildLss();
  const doc = await open(buildLnb([
    { name: 'Opaque.bin', type: 99, bytes: setup },
    { name: 'C1.TrC', type: 99, bytes: buildTrc() },
  ]));
  assert.deepEqual(doc.entries.map((entry) => entry.type), [99, 99]);
  assert.deepEqual(doc.traces.map((entry) => entry.filename), ['C1.TrC']);
  assert.equal(await readText(doc, doc.entries[0]), decodeText(setup));
  assert.deepEqual(doc.warnings, []);
});

test('lnb edge: named and numeric entities and long filenames survive directory decoding', async () => {
  const longName = `${'s'.repeat(12_000)}.lss`;
  const doc = await open(buildLnb([
    { name: 'caf&#233; &amp; &quot;A&quot; &apos;&lt;&gt;&apos; &#x1F600;.trc', bytes: buildTrc() },
    { name: longName, bytes: buildLss() },
  ]));
  assert.equal(doc.traces[0].filename, 'café & "A" \'<>\' 😀.trc');
  assert.equal(doc.setup.filename, longName);
  assert.deepEqual(doc.warnings, []);
});

test('lnb edge: literal UTF-8 bytes in a filename survive directory decoding', async () => {
  // The builder stores one byte per input code unit. These bytes encode é and 한 in UTF-8.
  const name = 'caf\xc3\xa9-\xed\x95\x9c.trc';
  const doc = await open(buildLnb([{ name, bytes: buildTrc() }]));
  assert.equal(doc.traces[0].filename, 'café-한.trc');
  assert.deepEqual(doc.warnings, []);
});

test('lnb edge: duplicate names preserve both payloads in index order, including an empty entry', async () => {
  const doc = await open(buildLnb([
    { name: 'C1.trc', bytes: buildTrc({ raw: [11] }) },
    { name: 'C1.trc', bytes: buildTrc({ raw: [-22] }) },
    { name: 'Note.bin', bytes: buildLss().subarray(0, 0) },
  ]));
  assert.deepEqual(doc.traces.map((entry) => entry.index), [0, 1]);
  assert.equal(parseTrc(await readEntry(doc, doc.traces[0])).raw[0], 11);
  assert.equal(parseTrc(await readEntry(doc, doc.traces[1])).raw[0], -22);
  const empty = doc.entries[2];
  assert.equal(empty.offset, doc.header.dirOffset, 'empty entry at the data boundary');
  assert.equal(empty.size, 0);
  assert.equal((await readEntry(doc, empty)).length, 0);
  assert.deepEqual(doc.warnings, []);
});

test('lnb edge: both byte sources agree and word samples are copied from an odd offset', async () => {
  const bytes = buildLnb([
    { name: 'Odd.bin', bytes: buildLss().subarray(0, 1) },
    { name: 'C1.trc', bytes: buildTrc({ blockHeader: false, raw: [-300, 1234] }) },
  ]);
  const memory = await open(bytes);
  const file = await openLnb(fromFile(fileOf(bytes)));
  const { source: memorySource, ...memoryMetadata } = memory;
  const { source: fileSource, ...fileMetadata } = file;
  assert.deepEqual(memoryMetadata, fileMetadata);
  assert.equal(memorySource.size, fileSource.size);
  const memoryTrace = await readEntry(memory, memory.traces[0]);
  const fileTrace = await readEntry(file, file.traces[0]);
  assert.equal(memoryTrace.byteOffset % 2, 1);
  assert.equal(fileTrace.byteOffset, 0);
  assert.deepEqual(Array.from(memoryTrace), Array.from(fileTrace));
  const trace = parseTrc(memoryTrace);
  assert.ok(trace.raw instanceof Int16Array);
  assert.equal(trace.raw.byteOffset, 0);
  assert.ok(trace.raw.buffer !== memoryTrace.buffer);
  assert.deepEqual(Array.from(trace.raw), [-300, 1234]);
  assert.deepEqual(trace, parseTrc(fileTrace));
});

test('lnb edge: a directory-overlapping entry stays inspectable but cannot be read as a stored file', async () => {
  const bytes = buildLnb([{ name: 'Setup.lss', bytes: buildLss().subarray(0, 1) }]);
  const doc = await open(editDirectory(bytes, (dir) => dir.replace('dataSize="1"', 'dataSize="2"')));
  assert.ok(doc.warnings.some((warning) => /Setup\.lss extends past the end of the data area/.test(warning)));
  assert.equal(doc.entries[0].size, 2);
  await assert.rejects(() => readEntry(doc, doc.entries[0]), /Setup\.lss.*data area/);
  assert.equal(doc.setup, null);
});

test('lnb edge: a header-less document of loose traces reads entries up to the end of its source', async () => {
  // main.js opens loose .trc files as a document with header: null; readEntry must not need a header.
  const a = buildTrc({ raw: [5, -5] });
  const b = buildTrc({ raw: [7] });
  const source = fromBytes(concat([a, b]));
  const first = { index: 0, filename: 'C1.trc', type: 2, attributes: 0, offset: 0, size: a.length, lastWriteTime: '' };
  const second = { ...first, index: 1, filename: 'C2.trc', offset: a.length, size: b.length };
  const doc = { source, header: null, entries: [first, second], traces: [first, second],
    setup: null, screenDump: null, record: null, warnings: [] };
  assert.deepEqual(Array.from(parseTrc(await readEntry(doc, first)).raw), [5, -5]);
  assert.deepEqual(Array.from(parseTrc(await readEntry(doc, second)).raw), [7]);
  await assert.rejects(() => readEntry(doc, { ...second, size: b.length + 1 }), /C2\.trc extends past the end of the data area/);
});
