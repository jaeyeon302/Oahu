import { test, assert } from './harness.js';
import { buildTrc, concat, ascii } from './fixtures.js';
import { parseTrc, parseTrcHeader, valueAt, timeAt, toPhysical, timeAxis } from '../js/trc.js';

const HEAD = 11; // "#9" + 9 digits written by buildTrc; WAVEDESC starts here.
const DATA = HEAD + 346;

/** Edit WAVEDESC fields of a built file in place (offsets relative to WAVEDESC). */
function patch(trc, fn, le = true) {
  const dv = new DataView(trc.buffer, trc.byteOffset + HEAD);
  fn({ u16: (o, v) => dv.setUint16(o, v, le), i32: (o, v) => dv.setInt32(o, v, le) });
  return trc;
}

const RAW16 = [0, 1, -1, 32767, -32768, 1234, -4321];

test('trc: int16 little-endian', () => {
  const t = parseTrc(buildTrc({ raw: RAW16, gain: 0.5 }), { name: 'C1' });
  assert.ok(t.raw instanceof Int16Array, 'Int16Array');
  assert.deepEqual(Array.from(t.raw), RAW16);
  assert.equal(t.count, RAW16.length);
  assert.equal(t.name, 'C1');
  assert.equal(t.template, 'LECROY_2_3');
  assert.equal(t.header.COMM_ORDER, 1);
  assert.deepEqual(Array.from(toPhysical(t)), RAW16.map((r) => 0.5 * r));
  assert.deepEqual(t.warnings, []);
});

test('trc: int16 big-endian is byte-swapped, header read big-endian', () => {
  const t = parseTrc(buildTrc({ raw: RAW16, littleEndian: false, gain: 0.25, dt: 2e-9, t0: -3e-6 }));
  assert.equal(t.header.COMM_ORDER, 0);
  assert.deepEqual(Array.from(t.raw), RAW16);
  assert.equal(t.gain, 0.25);
  assert.equal(t.dt, 2e-9);
  assert.equal(t.t0, -3e-6);
  assert.equal(t.header.WAVE_ARRAY_COUNT, RAW16.length);
  assert.equal(valueAt(t, 3), 0.25 * 32767);

  const trigTimes = [[0, -1e-6], [2e-3, -1.25e-6]];
  const seq = parseTrc(buildTrc({ raw: [1, -2, 3, -4], littleEndian: false, segments: 2, trigTimes, dt: 1e-7 }));
  assert.deepEqual(seq.segments, trigTimes.map(([triggerTime, triggerOffset]) => ({ triggerTime, triggerOffset })));
  assert.equal(timeAt(seq, 3), -1.25e-6 + 1e-7, 'TRIGTIME_ARRAY is read big-endian too');
});

test('trc: int8 samples', () => {
  const raw = [-128, -1, 0, 1, 127];
  for (const littleEndian of [true, false]) {
    const t = parseTrc(buildTrc({ raw, word: false, littleEndian, gain: 0.5 }));
    assert.ok(t.raw instanceof Int8Array, 'Int8Array');
    assert.deepEqual(Array.from(t.raw), raw);
    assert.equal(t.nominalBits, 8);
    assert.equal(valueAt(t, 0), -64);
  }
});

test('trc: file without the #9 block header', () => {
  const t = parseTrc(buildTrc({ raw: [5, -6, 7], blockHeader: false }));
  assert.deepEqual(Array.from(t.raw), [5, -6, 7]);
});

test('trc: odd data offset and odd view offset give an own, aligned copy', () => {
  const trc = buildTrc({ raw: RAW16 });
  assert.equal(DATA % 2, 1, 'fixture data start is odd');
  const big = new Uint8Array(trc.length + 3);
  big.set(trc, 3);
  const view = big.subarray(3); // byteOffset 3: data start is odd in the underlying buffer too
  const t = parseTrc(view);
  assert.deepEqual(Array.from(t.raw), RAW16);
  assert.equal(t.raw.byteOffset, 0);
  assert.equal(t.raw.buffer.byteLength, RAW16.length * 2);
  view[DATA] ^= 0xff; // the parsed trace must not alias the input
  assert.equal(t.raw[0], 0);
});

test('trc: USER_TEXT, RIS and TRIGTIME blocks shift the data start', () => {
  const t = parseTrc(buildTrc({ raw: [11, -22, 33, -44], userText: 'hello', risLength: 24 }));
  assert.equal(t.header.USER_TEXT, 5);
  assert.equal(t.header.RIS_TIME_ARRAY, 24);
  assert.deepEqual(Array.from(t.raw), [11, -22, 33, -44]);
  assert.ok(t.warnings.some((w) => /RIS_TIME_ARRAY/.test(w)), 'RIS warning');
});

test('trc: RES_DESC1 sits before TRIGTIME_ARRAY and RES_ARRAY1 before WAVE_ARRAY_1', () => {
  const raw = [7, -8, 9, -10];
  const trigTimes = [[0, -2e-6], [1e-3, -2.5e-6]];
  const base = buildTrc({ raw, segments: 2, trigTimes, userText: 'ab' });
  const trig = DATA + 2; // TRIGTIME_ARRAY follows the 2-byte USER_TEXT
  const data = trig + 32; // WAVE_ARRAY_1 follows the two 16-byte TRIGTIME entries
  const junk = (n) => new Uint8Array(n).fill(0xee);
  const file = concat([base.subarray(0, trig), junk(4), base.subarray(trig, data), junk(6), base.subarray(data)]);
  patch(file, (p) => { p.i32(44, 4); p.i32(56, 6); });
  const t = parseTrc(file);
  assert.deepEqual(t.segments, trigTimes.map(([triggerTime, triggerOffset]) => ({ triggerTime, triggerOffset })));
  assert.deepEqual(Array.from(t.raw), raw);
  assert.deepEqual(t.warnings, []);
});

test('trc: sequence mode with 3 segments and trigger offsets', () => {
  const raw = [0, 1, 2, 3, 10, 11, 12, 13, 20, 21, 22, 23];
  const trigTimes = [[0, -1e-6], [1e-3, -1.1e-6], [2.5e-3, -0.9e-6]];
  // A real scope writes HORIZ_OFFSET = TRIGGER_OFFSET of the first segment.
  const t = parseTrc(buildTrc({ raw, segments: 3, trigTimes, dt: 1e-7, t0: -1e-6, userText: 'seq' }));
  assert.equal(t.segmentCount, 3);
  assert.equal(t.pointsPerSegment, 4);
  assert.deepEqual(t.segments, trigTimes.map(([triggerTime, triggerOffset]) => ({ triggerTime, triggerOffset })));
  assert.deepEqual(Array.from(t.raw), raw);
  assert.equal(timeAt(t, 0), -1e-6);
  assert.equal(timeAt(t, 3), -1e-6 + 3 * 1e-7);
  assert.equal(timeAt(t, 4), -1.1e-6, 'segment 1 starts at its own trigger offset');
  assert.equal(timeAt(t, 9), -0.9e-6 + 1e-7);
  const axis = timeAxis(t);
  for (let i = 0; i < t.count; i++) assert.equal(axis[i], timeAt(t, i), `timeAxis[${i}]`);
  assert.deepEqual(Array.from(timeAxis(t, 3, 6)), [timeAt(t, 3), timeAt(t, 4), timeAt(t, 5)]);
  assert.deepEqual(t.warnings, []);
});

test('trc: non-zero VERTICAL_OFFSET gives y = gain*raw - offset', () => {
  const raw = [-1000, 0, 1000];
  const t = parseTrc(buildTrc({ raw, gain: 0.0103903, offset: -180.001 }));
  const g = Math.fround(0.0103903);
  const o = Math.fround(-180.001);
  assert.equal(t.gain, g);
  assert.equal(t.offset, o);
  raw.forEach((r, i) => assert.equal(valueAt(t, i), g * r - o, `valueAt(${i})`));
  assert.close(valueAt(t, 1), 180.001, 1e-6);
  assert.deepEqual(Array.from(toPhysical(t)), raw.map((r) => g * r - o));
  const t2 = parseTrc(buildTrc({ raw: [4], gain: 0.5, offset: 2.5 }));
  assert.equal(valueAt(t2, 0), -0.5);
});

test('trc: header fields round-trip (dt, t0, units, count, strings, timestamp)', () => {
  const raw = [1, 2, 3, 4, 5];
  const trc = buildTrc({ raw, dt: 8e-8, t0: -0.10000000899086432, vUnit: 'A', hUnit: 'S',
    nominalBits: 14, traceLabel: 'phase a', timebase: 30, recordType: 9, waveSource: 9 });
  const t = parseTrc(trc, { name: 'F11.trc' });
  assert.equal(t.name, 'F11');
  assert.equal(t.dt, 8e-8, 'dt is the nominal value of the float32');
  assert.equal(t.header.HORIZ_INTERVAL, Math.fround(8e-8), 'header keeps the stored float32');
  assert.equal(t.t0, -0.10000000899086432);
  assert.equal(t.vUnit, 'A');
  assert.equal(t.hUnit, 'S');
  assert.equal(t.count, 5);
  assert.equal(t.segmentCount, 1);
  assert.equal(t.pointsPerSegment, 5);
  assert.deepEqual(t.segments, []);
  assert.equal(t.nominalBits, 14);
  assert.equal(t.header.DESCRIPTOR_NAME, 'WAVEDESC');
  assert.equal(t.header.INSTRUMENT_NAME, 'LECROYMAUI');
  assert.equal(t.header.TRACE_LABEL, 'phase a');
  assert.equal(t.header.WAVE_DESCRIPTOR, 346);
  assert.equal(t.header.LAST_VALID_PNT, 4);
  assert.equal(t.header.PROBE_ATT, 1);
  assert.deepEqual(t.header.TRIGGER_TIME, { seconds: 0, minutes: 0, hours: 0, days: 1, months: 1, year: 2026 });
  assert.equal(t.header.TIMEBASE_PER_DIV, 0.01);
  assert.equal(t.header.RECORD_TYPE_NAME, 'peak_detect');
  assert.equal(t.header.WAVE_SOURCE_NAME, 'UNKNOWN');
  assert.equal(t.header.VERT_COUPLING_NAME, 'DC_50_Ohms');
  assert.equal(t.header.PROCESSING_DONE_NAME, 'no_processing');
  assert.equal(t.header.BANDWIDTH_LIMIT_NAME, 'off');
  assert.equal(timeAt(t, 4), -0.10000000899086432 + 4 * 8e-8);
});

test('trc: 1-2-5 enumerations decode to per-division values', () => {
  const at = (timebase, gainCode) => parseTrc(patch(buildTrc({ timebase }), (p) => p.u16(332, gainCode))).header;
  assert.equal(at(0, 0).TIMEBASE_PER_DIV, 1e-12);
  assert.equal(at(31, 19).TIMEBASE_PER_DIV, 0.02);
  assert.equal(at(47, 0).TIMEBASE_PER_DIV, 5000);
  assert.equal(at(100, 0).TIMEBASE_PER_DIV, null, 'EXTERNAL');
  assert.equal(at(31, 0).FIXED_VERT_GAIN_PER_DIV, 1e-6);
  assert.equal(at(31, 14).FIXED_VERT_GAIN_PER_DIV, 0.05);
  assert.equal(at(31, 19).FIXED_VERT_GAIN_PER_DIV, 2);
  assert.equal(at(31, 27).FIXED_VERT_GAIN_PER_DIV, 1000);
});

test('trc: strings are cut at the first NUL', () => {
  const trc = buildTrc();
  trc.set(ascii('LECROYMAUI\0junk'), HEAD + 76);
  assert.equal(parseTrc(trc).header.INSTRUMENT_NAME, 'LECROYMAUI');
});

test('trc: warnings for unknown template, WAVE_ARRAY_2 and bad SUBARRAY_COUNT', () => {
  const unknown = parseTrc(buildTrc({ template: 'LECROY_9_9' }));
  assert.ok(unknown.warnings.some((w) => /TEMPLATE_NAME/.test(w)), 'template warning');

  const base = buildTrc({ raw: [1, 2] });
  const two = concat([patch(base, (p) => p.i32(64, 4)), new Uint8Array(4)]);
  const t2 = parseTrc(two);
  assert.deepEqual(Array.from(t2.raw), [1, 2]);
  assert.ok(t2.warnings.some((w) => /WAVE_ARRAY_2/.test(w)), 'WAVE_ARRAY_2 warning');

  const bad = parseTrc(buildTrc({ raw: [1, 2, 3, 4, 5], segments: 2, trigTimes: [[0, 0], [1, 0]] }));
  assert.equal(bad.segmentCount, 1);
  assert.equal(bad.pointsPerSegment, 5);
  assert.ok(bad.warnings.some((w) => /SUBARRAY_COUNT/.test(w)), 'SUBARRAY_COUNT warning');

  // Bytes after the declared section (template 2_4 continues traces over 2 GB there) are reported.
  const tail = parseTrc(concat([buildTrc({ raw: [3, 4] }), ascii('#9000000672BLOCK2')]));
  assert.deepEqual(Array.from(tail.raw), [3, 4]);
  assert.ok(tail.warnings.some((w) => /17 bytes after the waveform section/.test(w)), 'trailing bytes warning');
});

test('trc: truncated input throws', () => {
  const trc = buildTrc({ raw: RAW16, segments: 1, trigTimes: [[0, 0]] });
  assert.throws(() => parseTrc(trc.subarray(0, trc.length - 1)), /truncated/);
  assert.throws(() => parseTrc(trc.subarray(0, HEAD + 200)), /truncated/);
  assert.throws(() => parseTrc(trc.subarray(0, DATA + 8)), /truncated/, 'cut inside TRIGTIME_ARRAY');
  const short = patch(buildTrc({ raw: RAW16 }), (p) => p.i32(116, RAW16.length + 1));
  assert.throws(() => parseTrc(short), /WAVE_ARRAY_COUNT/);
});

test('trc: missing WAVEDESC throws', () => {
  assert.throws(() => parseTrc(new Uint8Array(1000)), /WAVEDESC/);
  assert.throws(() => parseTrc(ascii('#9000000010NOTAWAVE')), /WAVEDESC/);
  assert.throws(() => parseTrc(new Uint8Array(0)), /WAVEDESC/);
  const late = concat([new Uint8Array(600), buildTrc({ blockHeader: false })]);
  assert.throws(() => parseTrc(late), /WAVEDESC/, 'only the first 512 bytes are searched');
});

test('trc: unsupported COMM_TYPE or COMM_ORDER throws', () => {
  assert.throws(() => parseTrc(patch(buildTrc(), (p) => p.u16(32, 2))), /COMM_TYPE/);
  assert.throws(() => parseTrc(patch(buildTrc(), (p) => p.u16(34, 0x0100))), /COMM_ORDER/);
});

test('trc header: a head shorter than the descriptor asks for it, then for the blocks it declares', () => {
  const bytes = buildTrc({ raw: [1, 2], segments: 2, trigTimes: [[0, 0], [1, 1e-6]], userText: 'u' });
  const need = (head) => {
    try { parseTrcHeader(head, bytes.length); } catch (e) { return e.needBytes; }
    return 0;
  };
  assert.equal(need(bytes.subarray(0, 100)), DATA, 'descriptor first');
  assert.equal(need(bytes.subarray(0, DATA)), DATA + 1 + 32, 'then USER_TEXT and TRIGTIME_ARRAY');
  assert.equal(need(bytes.subarray(0, DATA + 33)), 0);
  assert.throws(() => parseTrcHeader(bytes.subarray(0, 100), 100), /truncated/, 'a short file is truncation');
});

test('trc: toPhysical and timeAxis ranges are clamped', () => {
  const t = parseTrc(buildTrc({ raw: [1, 2, 3, 4], gain: 1, dt: 0.5, t0: -1 }));
  assert.deepEqual(Array.from(toPhysical(t, 1, 3)), [2, 3]);
  assert.deepEqual(Array.from(toPhysical(t, -5, 99)), [1, 2, 3, 4]);
  assert.equal(toPhysical(t, 3, 1).length, 0);
  assert.deepEqual(Array.from(timeAxis(t)), [-1, -0.5, 0, 0.5]);
  assert.deepEqual(Array.from(timeAxis(t, 2)), [0, 0.5]);
  // Fractional bounds select the whole indices i with start <= i < end.
  assert.deepEqual(Array.from(toPhysical(t, 0.5, 2.5)), [2, 3]);
  assert.deepEqual(Array.from(timeAxis(t, 1.2, 3.5)), [0, 0.5]);
  assert.ok(Number.isNaN(valueAt(t, 4)) && Number.isNaN(valueAt(t, -1)), 'valueAt out of range is NaN');
});
