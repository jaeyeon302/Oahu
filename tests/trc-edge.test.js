import { test, assert } from './harness.js';
import { ascii, buildTrc, concat } from './fixtures.js';
import { parseTrc, parseTrcHeader, timeAt, timeAxis, toPhysical, valueAt } from '../js/trc.js';

const DESCRIPTOR_LENGTH = 346;
const PREFIX_LENGTH = 11; // The fixture's #9 followed by nine digits.
const WAVE_ARRAY_1 = 60;
const WAVE_ARRAY_COUNT = 116;
const SUBARRAY_COUNT = 144;

function setDescriptorInt(bytes, field, value) {
  // Patched fixtures use buildTrc's default little-endian byte order.
  new DataView(bytes.buffer, bytes.byteOffset + PREFIX_LENGTH).setInt32(field, value, true);
}

function assertInvalid(bytes, message, detail) {
  const opts = { name: 'C1.trc' };
  assert.throws(() => parseTrcHeader(bytes, bytes.length, opts), message, `header: ${detail}`);
  assert.throws(() => parseTrc(bytes, opts), message, `full trace: ${detail}`);
}

test('trc edge: prefix variants locate WAVEDESC and retain the same samples', () => {
  const body = buildTrc({ blockHeader: false, raw: [321, -123] });
  const length = String(body.length);
  for (const prefix of ['', '#9' + length.padStart(9, '0'), '#A' + length.padStart(10, '0'),
    '#a' + length.padStart(10, '0'), '#9000000000']) {
    const bytes = concat([ascii(prefix), body]);
    const trace = parseTrc(bytes);
    assert.deepEqual(Array.from(trace.raw), [321, -123], prefix);
    assert.equal(parseTrcHeader(bytes, bytes.length).dataStart, prefix.length + DESCRIPTOR_LENGTH, prefix);
    assert.deepEqual(trace.warnings, []);
  }
});

test('trc edge: templates 2_2 and 2_3 both decode without template warnings', () => {
  for (const template of ['LECROY_2_2', 'LECROY_2_3']) {
    const trace = parseTrc(buildTrc({ template, raw: [-1025, 1024] }));
    assert.equal(trace.template, template);
    assert.deepEqual(Array.from(trace.raw), [-1025, 1024]);
    assert.deepEqual(trace.warnings, []);
  }
});

test('trc edge: signed byte and word samples decode in either byte order', () => {
  for (const word of [false, true]) {
    const raw = word ? [-32768, 0x1234, 32767] : [-128, -1, 127];
    for (const littleEndian of [true, false]) {
      const trace = parseTrc(buildTrc({ raw, word, littleEndian, gain: 0.25, offset: 2 }));
      assert.equal(trace.header.COMM_TYPE, word ? 1 : 0);
      assert.equal(trace.header.COMM_ORDER, littleEndian ? 1 : 0);
      assert.ok(trace.raw instanceof (word ? Int16Array : Int8Array));
      assert.deepEqual(Array.from(trace.raw), raw);
      assert.equal(valueAt(trace, 0), raw[0] / 4 - 2);
    }
  }
});

test('trc edge: WAVE_ARRAY_1 declaring a byte beyond the file is truncation', () => {
  const bytes = buildTrc({ raw: [1, 2] });
  setDescriptorInt(bytes, WAVE_ARRAY_1, 5);
  assertInvalid(bytes, /truncated: the descriptor declares/, 'declared array longer than the file');
});

test('trc edge: trailing bytes cannot satisfy a count that exceeds WAVE_ARRAY_1', () => {
  const bytes = buildTrc({ raw: [1, 2] });
  setDescriptorInt(bytes, WAVE_ARRAY_1, 2);
  assertInvalid(bytes, /WAVE_ARRAY_COUNT.*WAVE_ARRAY_1/, 'both samples are physically present');
});

test('trc edge: excess bytes are warned about inside and after the declared waveform', () => {
  const bytes = buildTrc({ raw: [1, 2, 3, 4], word: false });
  setDescriptorInt(bytes, WAVE_ARRAY_COUNT, 1);
  setDescriptorInt(bytes, WAVE_ARRAY_1, 2);
  const trace = parseTrc(bytes);
  assert.deepEqual(Array.from(trace.raw), [1]);
  assert.equal(trace.warnings.length, 2);
  assert.ok(trace.warnings.some((warning) => /WAVE_ARRAY_1 has 1 bytes beyond WAVE_ARRAY_COUNT/.test(warning)));
  assert.ok(trace.warnings.some((warning) => /2 bytes after the waveform section/.test(warning)));
});

test('trc edge: all preceding blocks shift sample start and sequence offsets set segment times', () => {
  const raw = [101, -102, 103, 201, -202, 203];
  const triggerTimes = [[10, -1.25], [20, 2.5]];
  const bytes = buildTrc({ raw, segments: 2, trigTimes: triggerTimes, dt: 0.25, t0: 99,
    userText: 'abc', risLength: 5 });
  const afterText = PREFIX_LENGTH + DESCRIPTOR_LENGTH + 3;
  const beforeSamples = afterText + 2 * 16 + 5;
  const reservedDescriptor = new Uint8Array(4).fill(0xab);
  const reservedArray = new Uint8Array(7).fill(0xcd);
  const edited = concat([bytes.subarray(0, afterText), reservedDescriptor,
    bytes.subarray(afterText, beforeSamples), reservedArray, bytes.subarray(beforeSamples)]);
  setDescriptorInt(edited, 44, reservedDescriptor.length); // RES_DESC1
  setDescriptorInt(edited, 56, reservedArray.length); // RES_ARRAY1
  edited.set(ascii(String(edited.length - PREFIX_LENGTH).padStart(9, '0')), 2);

  const triggerEnd = afterText + reservedDescriptor.length + 2 * 16;
  const header = parseTrcHeader(edited.subarray(0, triggerEnd), edited.length);
  assert.equal(header.dataStart, beforeSamples + reservedDescriptor.length + reservedArray.length);
  const trace = parseTrc(edited);
  assert.deepEqual(trace.segments, triggerTimes.map(([triggerTime, triggerOffset]) => ({ triggerTime, triggerOffset })));
  assert.equal(trace.pointsPerSegment, 3);
  assert.deepEqual(Array.from(trace.raw), raw);
  const times = [-1.25, -1, -0.75, 2.5, 2.75, 3];
  assert.deepEqual(raw.map((_, index) => timeAt(trace, index)), times);
  assert.deepEqual(Array.from(timeAxis(trace, 2, 5)), times.slice(2, 5));
  assert.equal(trace.warnings.length, 1);
  assert.ok(/RIS_TIME_ARRAY.*not applied/.test(trace.warnings[0]));
});

test('trc edge: empty and single-sample records have matching values and time axes', () => {
  const empty = parseTrc(buildTrc({ raw: [] }));
  assert.equal(empty.count, 0);
  assert.equal(empty.raw.length, 0);
  assert.equal(timeAxis(empty).length, 0);
  assert.equal(toPhysical(empty).length, 0);
  assert.ok(Number.isNaN(valueAt(empty, 0)));
  assert.deepEqual(empty.warnings, []);

  const one = parseTrc(buildTrc({ raw: [-5], word: false, gain: -2, offset: 3, t0: -0.125 }));
  assert.equal(one.count, 1);
  assert.equal(timeAt(one, 0), -0.125);
  assert.deepEqual(Array.from(timeAxis(one)), [-0.125]);
  assert.equal(valueAt(one, 0), 7);
  assert.deepEqual(Array.from(toPhysical(one)), [7]);
});

test('trc edge: unit fields preserve punctuation and non-ASCII bytes up to the first zero byte', () => {
  const bytes = buildTrc();
  bytes.set(ascii('\xb5A/(V\xb7s)\0junk'), PREFIX_LENGTH + 196);
  bytes.set(ascii(' s^2/\xb0 \0ignored'), PREFIX_LENGTH + 244);
  const trace = parseTrc(bytes);
  assert.equal(trace.vUnit, 'µA/(V·s)');
  assert.equal(trace.hUnit, ' s^2/° ');
});

test('trc edge: the nominal decimal interval keeps the stored binary32 value on round trip', () => {
  for (const dt of [8e-8, 0.12345678, 1e-45]) {
    const trace = parseTrc(buildTrc({ dt }));
    const stored = trace.header.HORIZ_INTERVAL;
    assert.equal(stored, Math.fround(dt));
    assert.equal(trace.dt, dt);
    assert.equal(Math.fround(trace.dt), stored);
    assert.ok(!Object.is(trace.dt, stored), 'nominal decimal differs from the raw binary32 value');
  }
});

test('trc edge: a populated record rejects nonpositive or nonfinite HORIZ_INTERVAL', () => {
  for (const dt of [0, -0.125, NaN, Infinity]) {
    assertInvalid(buildTrc({ dt, raw: [1, 2] }), /TRC C1:.*HORIZ_INTERVAL/, `interval ${dt}`);
  }
});

test('trc edge: a populated record rejects zero or nonfinite VERTICAL_GAIN', () => {
  for (const gain of [0, NaN, Infinity]) {
    assertInvalid(buildTrc({ gain, raw: [1, 2] }), /TRC C1:.*VERTICAL_GAIN/, `gain ${gain}`);
  }
});

test('trc edge: segments with a missing or nonfinite trigger offset start at HORIZ_OFFSET, with a warning', () => {
  const opts = { name: 'C1.trc' };
  // Every case is still shown: header and full parse agree, every segment start is finite, the
  // fallback segments start at t0 (HORIZ_OFFSET), and a warning names TRIGTIME_ARRAY.
  const check = (bytes, starts, detail) => {
    const header = parseTrcHeader(bytes, bytes.length, opts);
    const trace = parseTrc(bytes, opts);
    for (const tr of [header, trace]) {
      assert.equal(tr.triggerFallback, true, `${detail}: triggerFallback`);
      assert.ok(tr.warnings.some((w) => /TRIGTIME_ARRAY/.test(w)), `${detail}: warning`);
    }
    const t0 = trace.t0;
    const got = starts.map((_, s) => timeAt(trace, s * trace.pointsPerSegment));
    assert.deepEqual(got, starts.map((v) => (v === 't0' ? t0 : v)), `${detail}: segment starts`);
  };
  const absent = buildTrc({ raw: [1, 2, 3, 4] });
  setDescriptorInt(absent, SUBARRAY_COUNT, 2);
  check(absent, ['t0', 't0'], 'no trigger-time block');
  const incomplete = buildTrc({ raw: [1, 2, 3, 4], trigTimes: [[0, -1]] });
  setDescriptorInt(incomplete, SUBARRAY_COUNT, 2);
  check(incomplete, [-1, 't0'], 'one offset for two segments');
  const nonfinite = buildTrc({ raw: [1, 2, 3, 4], segments: 2, trigTimes: [[0, -1], [1, NaN]] });
  check(nonfinite, [-1, 't0'], 'second offset is NaN');
  const single = buildTrc({ raw: [1, 2, 3], trigTimes: [[0, NaN]] });
  check(single, ['t0'], 'one segment with a NaN offset');
  const reset = buildTrc({ raw: [1, 2, 3], trigTimes: [[0, Infinity], [1, 0]] });
  setDescriptorInt(reset, SUBARRAY_COUNT, 2);
  check(reset, ['t0'], 'SUBARRAY_COUNT reset to one, first offset infinite');
  // A complete, finite block needs no fallback.
  const fine = parseTrc(buildTrc({ raw: [1, 2, 3, 4], segments: 2, trigTimes: [[0, -1], [1, -2]] }), opts);
  assert.equal(fine.triggerFallback, false);
  assert.equal(fine.warnings.some((w) => /TRIGTIME_ARRAY/.test(w)), false);
});

test('trc edge: the shortest nominal decimal can be on the other side of a binary32 boundary', () => {
  const stored = 2 ** -96;
  const shorter = 1.2621775e-29;
  assert.equal(Math.fround(shorter), stored);
  assert.ok(Math.fround(1.2621774e-29) !== stored);
  const trace = parseTrc(buildTrc({ dt: stored }));
  assert.equal(trace.header.HORIZ_INTERVAL, stored);
  assert.equal(trace.dt, shorter);
});
