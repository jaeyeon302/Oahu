import { test, assert } from './harness.js';
import {
  formatG, nominalInterval, datChunks, exportFileName, matVariableName, matByteLength, matParts, accumulate,
} from '../js/export.js';

function makeTrace(o = {}) {
  const raw = o.raw ?? Int8Array.of(0, 1, -1);
  const count = o.count ?? raw.length;
  const segmentCount = o.segmentCount ?? 1;
  return {
    name: o.name ?? 'C1', template: 'LECROY_2_3', raw, count, segmentCount,
    pointsPerSegment: count / segmentCount,
    gain: o.gain ?? Math.fround(0.001), offset: o.offset ?? 0,
    dt: o.dt ?? Math.fround(1e-9), t0: o.t0 ?? 0,
    vUnit: o.vUnit ?? 'V', hUnit: o.hUnit ?? 'S', nominalBits: 12,
    segments: o.segments ?? [], header: {}, warnings: [],
  };
}

const single = makeTrace({
  raw: Int16Array.of(0, 1, -1, 1000, -32768), gain: Math.fround(0.00125),
  offset: Math.fround(-0.5), t0: -1e-6, dt: Math.fround(2e-9),
});
const sequence = makeTrace({
  name: 'Motor 1', raw: Int8Array.of(1, 2, 3, -4, -5, -6), segmentCount: 2,
  gain: 0.5, dt: Math.fround(1e-7), hUnit: 's', vUnit: 'A',
  segments: [{ triggerTime: 0, triggerOffset: -1e-6 }, { triggerTime: 1e-3, triggerOffset: -2e-6 }],
});
const dat = (trace, options) => [...datChunks(trace, options)].join('');

function assertError(fn, type, pattern = /^export:/) {
  assert.throws(() => {
    try {
      fn();
    } catch (error) {
      assert.equal(error.constructor, type);
      assert.ok(error.message.startsWith('export:'));
      throw error;
    }
  }, pattern);
}

test('export: formatG matches the reference vectors', () => {
  const vectors = [
    [0, 6, '0'], [-0, 6, '-0'], [1, 6, '1'], [-1, 6, '-1'],
    [1.23456789, 6, '1.23457'], [3.2e-7, 6, '3.2e-07'],
    [1e-4, 6, '0.0001'], [1e-5, 6, '1e-05'], [0.0001234567, 6, '0.000123457'],
    [9.999995e-5, 6, '0.0001'], [9.9999949e-5, 6, '9.99999e-05'],
    [123456, 6, '123456'], [1234567, 6, '1.23457e+06'],
    [999999.4, 6, '999999'], [999999.5, 6, '1e+06'], [9.9999995, 6, '10'],
    [100000, 6, '100000'], [1e6, 6, '1e+06'], [1e100, 6, '1e+100'],
    [1.5e-300, 6, '1.5e-300'], [5e-324, 6, '4.94066e-324'], [-273.15, 6, '-273.15'],
    [2.5, 1, '2'], [3.5, 1, '4'], [-2.5, 1, '-2'], [0.5, 1, '0.5'], [8.5, 1, '8'],
    [9.5, 1, '1e+01'], [0.15, 1, '0.1'], [0.125, 2, '0.12'], [0.375, 2, '0.38'],
    [Infinity, 6, 'inf'], [-Infinity, 6, '-inf'], [NaN, 6, 'nan'],
    [-0.1, 10, '-0.1'], [-0.1 + 8e-8, 10, '-0.09999992'],
    [0.1 + 0.2, 10, '0.3'], [1 / 3, 10, '0.3333333333'],
    [1234567890, 10, '1234567890'], [12345678901, 10, '1.23456789e+10'],
    [4.9999999995e-10, 10, '4.999999999e-10'],
    [1.25, 2, '1.2'], [25, 1, '2e+01'], [26, 1, '3e+01'], [250, 1, '2e+02'],
    [0.10000000000000002, 17, '0.10000000000000002'],
    [0.000030517578125, 10, '3.051757812e-05'], [1.0000000000000002, 17, '1.0000000000000002'],
    [Number.MAX_VALUE, 17, '1.7976931348623157e+308'], [Number.MIN_VALUE, 1, '5e-324'],
  ];
  for (const [x, precision, expected] of vectors) assert.equal(formatG(x, precision), expected, String(x));
});

test('export: formatG accepts three-digit exponents and rejects bad options', () => {
  assert.equal(formatG(1e-5, 6, 3), '1e-005');
  assert.equal(formatG(3.2e-7, 6, 3), '3.2e-007');
  assert.equal(formatG(1e100, 6, 3), '1e+100');
  for (const p of [0, 18, 2.5]) assertError(() => formatG(1, p), RangeError);
  for (const expDigits of [1, 4]) assertError(() => formatG(1, 6, expDigits), RangeError);
});

test('export: nominalInterval returns the shortest round-tripping decimal', () => {
  for (const nominal of [8e-8, 2e-9, 1.736e-5, 2.5e-11, 1e-45, -1.25e-9]) {
    assert.equal(nominalInterval(Math.fround(nominal)), nominal);
  }
  assert.equal(nominalInterval(8e-8), 8e-8);
  // The lower neighbor of this float32 is twice as close as the upper neighbor.
  assert.equal(nominalInterval(2 ** -96), 1.2621775e-29);
  assert.equal(nominalInterval(-0), -0);
});

test('export: single-segment DAT has exact scaling, formatting and line endings', () => {
  assert.equal(dat(single), '-1e-06 0.5\r\n-9.98e-07 0.50125\r\n-9.96e-07 0.49875\r\n-9.94e-07 1.75\r\n-9.92e-07 -40.46\r\n');
  assert.equal(dat(single, { subformat: 'amplitude' }), '0.5\r\n0.50125\r\n0.49875\r\n1.75\r\n-40.46\r\n');
  assert.ok(dat(single, { timePrecision: 8, ampPrecision: 8, expDigits: 3 }).endsWith('-9.92e-007 -40.459999\r\n'));
});

test('export: partial DAT advances the original running sum', () => {
  const trace = makeTrace({ raw: new Int8Array(1250001), t0: -0.1, dt: Math.fround(8e-8) });
  assert.equal(dat(trace, { first: 1249999, count: 2 }), '-8.000053005e-08 0\r\n-5.300480119e-13 0\r\n');
});

test('export: accumulate adds the step one row at a time, bit for bit, without the loop', () => {
  const loop = (origin, step, steps) => {
    let time = origin;
    for (let i = 0; i < steps; i++) time += step;
    return time;
  };
  // Seeded cases: records of 10 to 200 000 rows over spans from 1 ps to 10 ks, nominal and odd
  // steps, origins before, at and after the trigger (some far from the span).
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 0; k < 400; k++) {
    const steps = Math.floor(10 ** (1 + rnd() * 4.3));
    const span = 10 ** (-12 + rnd() * 16);
    const step = rnd() < 0.5 ? nominalInterval(span / steps) : (span / steps) * (1 + rnd());
    const origin = (rnd() - 0.7) * span * 2 * (rnd() < 0.2 ? 1000 : 1);
    const want = loop(origin, step, steps);
    assert.ok(Object.is(accumulate(origin, step, steps), want), `${origin} + ${step} x ${steps}: ${want}`);
  }
  // Ties rounded to even, a step lost in the rounding, crossing zero, negative steps, binade edges.
  for (const [origin, step, steps] of [[1, 2 ** -53, 1000], [1, 3 * 2 ** -53, 1000], [1, 2 ** -54, 10], [-1, 1e-3, 3000],
    [0.75, -(2 ** -20), 2 ** 20], [-0.1, Math.fround(8e-8), 1249999], [0, 0.1, 100], [2 ** 52, 0.5, 100], [-0, 1e-300, 5]]) {
    assert.ok(Object.is(accumulate(origin, step, steps), loop(origin, step, steps)), `${origin} + ${step} x ${steps}`);
  }
  // No rows: the origin; non-finite inputs as the loop gives them after one row.
  assert.equal(accumulate(-0.1, 8e-8, 0), -0.1);
  assert.equal(accumulate(-0.1, 8e-8, -5), -0.1);
  assert.ok(Number.isNaN(accumulate(NaN, 1, 3)));
  assert.equal(accumulate(1, Infinity, 3), Infinity);
  assert.equal(accumulate(Number.MAX_VALUE, Number.MAX_VALUE, 2), Infinity);
  // A 1G-row record: far fewer operations than rows (the loop would take seconds).
  const big = accumulate(-0.1, nominalInterval(0.2 / 1e9), 1e9);
  assert.ok(Math.abs(big - 0.1) < 1e-6, `${big}`);
});

test('export: sequence DAT restarts at each segment origin', () => {
  assert.equal(dat(sequence), '-1e-06 0.5\r\n-9e-07 1\r\n-8e-07 1.5\r\n-2e-06 -2\r\n-1.9e-06 -2.5\r\n-1.8e-06 -3\r\n');
  // Sequence segments start at TRIGGER_OFFSET[s] alone (MAUI manual p. 6-29): t0 has no effect.
  const shifted = { ...sequence, t0: 0.5 };
  assert.equal(dat(shifted), dat(sequence));
  const withoutOffsets = { ...sequence, segments: [] };
  assert.ok(dat(withoutOffsets).includes('0 -2\r\n'));
});

test('export: DAT chunks contain whole lines and empty ranges yield nothing', () => {
  const chunks = [...datChunks(single, { linesPerChunk: 2 })];
  assert.deepEqual(chunks.map((chunk) => chunk.split('\r\n').length - 1), [2, 2, 1]);
  assert.ok(chunks.every((chunk) => chunk.endsWith('\r\n')));
  assert.equal(chunks.join(''), dat(single));
  assert.deepEqual([...datChunks(single, { count: 0 })], []);
  assert.deepEqual([...datChunks(single, { first: single.count })], []);
});

test('export: DAT bounds chunks even with an oversized line target', () => {
  const trace = makeTrace({ raw: new Int8Array(10_000_000) });
  const chunks = datChunks(trace, { subformat: 'amplitude', linesPerChunk: trace.count });
  const { value, done } = chunks.next();
  assert.equal(done, false);
  assert.ok(value.length >= 8 * 1024 * 1024 && value.length < 8 * 1024 * 1024 + 3);
  assert.ok(value.endsWith('\r\n'));
  chunks.return();
});

test('export: DAT validates options and traces before iteration', () => {
  assertError(() => datChunks(sequence, { first: 0 }), RangeError);
  assertError(() => datChunks(sequence, { count: 6 }), RangeError);
  assertError(() => datChunks(single, { first: 6 }), RangeError);
  assertError(() => datChunks(single, { first: Symbol() }), RangeError);
  assertError(() => datChunks(single, { first: 1, count: 5 }), RangeError);
  assertError(() => datChunks(single, { subformat: 'unsupported' }), Error);
  assertError(() => datChunks(single, { linesPerChunk: 0 }), RangeError);
  assertError(() => datChunks(single, { timePrecision: 18 }), RangeError);
  assertError(() => datChunks({ ...single, raw: new Int8Array(4) }), TypeError);
  assertError(() => datChunks({ ...single, raw: new Uint8Array(5) }), TypeError);
  assertError(() => datChunks({ ...sequence, count: 5 }), TypeError);
  assertError(() => datChunks({ ...sequence, segments: sequence.segments.slice(0, 1) }), TypeError);
});

test('export: exportFileName produces MAUI names and cleans the filename parts', () => {
  assert.equal(exportFileName({ source: 'C1', title: 'motor-test', ext: 'dat' }), 'C1--motor-test--00000.dat');
  assert.equal(exportFileName({ source: 'C1', title: '50% load: run 2', counter: 7, ext: 'dat' }), 'C1--50% load_ run 2--00007.dat');
  assert.equal(exportFileName({ source: 'F3', title: 'a/b', counter: 123, ext: 'dat' }), 'F3--a_b--00123.dat');
  assert.equal(exportFileName({ title: '', ext: 'mat' }), 'Trace--00000.mat');
  assert.equal(exportFileName({ source: ' . ', title: ' .전류%\x7f. ', ext: 'mat' }), '전류%_--00000.mat');
  for (const counter of [100000, -1, 1.2]) assertError(() => exportFileName({ counter, ext: 'dat' }), RangeError);
});

test('export: matVariableName sanitizes identifiers and resolves collisions', () => {
  const long = 'a'.repeat(63);
  const names = [
    ['C1', 'C1'], ['F11', 'F11'], ['ACInSync', 'ACInSync'], ['I_u(p)', 'I_u_p_'],
    ['TP 01', 'TP_01'], ['1st', 'x1st'], ['_hidden', 'x_hidden'], ['전류', 'x__'],
    ['end', 'end_'], ['', 'x'], ['a'.repeat(70), long], ['a🙂', 'a_'],
  ];
  for (const [source, expected] of names) assert.equal(matVariableName(source), expected);
  const taken = new Set([long]);
  assert.deepEqual([1, 2, 3].map(() => matVariableName('C1', taken)), ['C1', 'C1_2', 'C1_3']);
  assert.equal(matVariableName(long, taken), 'a'.repeat(61) + '_2');
  assert.ok(taken.has('C1_3'));
});

function concatenate(parts) {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let start = 0;
  for (const part of parts) {
    bytes.set(part, start);
    start += part.length;
  }
  return bytes;
}

test('export: exact MAT lengths and 2 GB threshold without inspecting raw', () => {
  for (const [trace, length] of [[makeTrace(), 872], [sequence, 936]]) {
    assert.equal(matByteLength([{ trace }]), length);
    assert.equal(concatenate([...matParts([{ trace }])]).length, length);
  }
  const trace = makeTrace({ raw: new Int8Array(0), count: 134217685 });
  assertError(() => matByteLength([{ trace }]), RangeError, /C1.*2 GB.*shorter range or \.dat/);
  assertError(() => matParts([{ trace }], { now: null }), RangeError, /2 GB/);
  const limitTrace = { ...trace, count: 134217684 };
  Object.defineProperty(limitTrace, 'raw', { get() { throw new Error('raw access'); } });
  assert.equal(matByteLength([{ trace: limitTrace }]), 2147483768);
});

const fields = ['t', 'y', 'dt', 't0', 'unit_x', 'unit_y', 'name'];
const ascii = (bytes) => String.fromCharCode(...bytes);

// Read just the Level 5 element types in the exporter ABI, checking padding along the way.
function readMat(bytes) {
  const view = new DataView(bytes.buffer);
  const word = (i) => view.getUint32(i, true);
  function element(pos, limit) {
    assert.equal(pos % 8, 0);
    assert.ok(pos + 8 <= limit);
    const tag = word(pos);
    const small = tag >>> 16;
    const size = small || word(pos + 4);
    const data = pos + (small ? 4 : 8);
    const end = small ? pos + 8 : data + Math.ceil(size / 8) * 8;
    assert.ok(small <= 4 && end <= limit);
    assert.equal(Boolean(small), size >= 1 && size <= 4);
    for (let i = data + size; i < end; i++) assert.equal(bytes[i], 0);
    return { type: tag & 0xffff, size, data, end, bytes: bytes.subarray(data, data + size) };
  }
  function matrix(start, limit) {
    const matrixTag = element(start, limit);
    assert.equal(matrixTag.type, 14);
    let pos = matrixTag.data;
    const next = (type) => {
      const entry = element(pos, matrixTag.end);
      assert.equal(entry.type, type);
      pos = entry.end;
      return entry;
    };
    const flags = next(6);
    assert.equal(flags.size, 8);
    assert.equal(word(flags.data + 4), 0);
    const cls = word(flags.data);
    const dims = next(5);
    assert.equal(dims.size, 8);
    const shape = [word(dims.data), word(dims.data + 4)];
    const name = ascii(next(1).bytes);
    let value;
    if (cls === 2) {
      assert.deepEqual(shape, [1, 1]);
      const width = next(5);
      assert.equal(width.size, 4);
      assert.equal(word(width.data), 32);
      const names = next(1).bytes;
      value = {};
      assert.equal(names.length, fields.length * 32);
      for (let i = 0; i < names.length; i += 32) {
        const slot = names.subarray(i, i + 32);
        const zero = slot.indexOf(0);
        assert.ok(zero > 0 && slot.subarray(zero).every((byte) => byte === 0));
        const field = matrix(pos, matrixTag.end);
        assert.equal(field.name, '');
        value[ascii(slot.subarray(0, zero))] = field;
        pos = field.end;
      }
    } else if (cls === 6) {
      const data = next(9);
      assert.equal(data.size, shape[0] * shape[1] * 8);
      value = Array.from({ length: data.size / 8 }, (_, i) => view.getFloat64(data.data + i * 8, true));
    } else {
      assert.equal(cls, 4);
      const encoded = Array.from(next(16).bytes, (byte) => '%' + byte.toString(16).padStart(2, '0')).join('');
      value = decodeURIComponent(encoded);
      assert.deepEqual(shape, [1, value.length]);
    }
    assert.equal(pos, matrixTag.end);
    return { name, shape, value, end: pos };
  }
  const variables = [];
  for (let pos = 128; pos < bytes.length;) {
    const variable = matrix(pos, bytes.length);
    variables.push(variable);
    pos = variable.end;
  }
  return variables;
}

function checkFields(variable, trace, expected) {
  const { value } = variable;
  assert.deepEqual(Object.keys(value), fields);
  assert.deepEqual(value.t.shape, expected.shape);
  assert.deepEqual(value.y.shape, expected.shape);
  assert.deepEqual(value.t.value, expected.times);
  assert.deepEqual(value.y.value, expected.amplitudes);
  for (const key of ['dt', 't0']) assert.deepEqual(value[key].shape, [1, 1]);
  assert.deepEqual(value.dt.value, [expected.dt]);
  assert.equal(value.t0.value[0], trace.t0);
  assert.equal(value.unit_x.value, trace.hUnit);
  assert.equal(value.unit_y.value, trace.vUnit);
  assert.equal(value.name.value, trace.name);
}

test('export: MAT header, struct properties, sequence order and exact doubles', () => {
  const c1 = makeTrace({ raw: Int16Array.of(1, -2, 3), dt: Math.fround(2e-9), t0: -0.1 });
  const items = [{ trace: c1 }, { trace: sequence }];
  const now = new Date(Date.UTC(2026, 11, 10, 8));
  const bytes = concatenate([...matParts(items, { now })]);
  assert.equal(bytes.length, matByteLength(items));
  const header = 'MATLAB 5.0 MAT-file, Platform: Oahu, Created on: 2026-12-10T08:00:00.000Z';
  assert.equal(ascii(bytes.subarray(0, 116)), header.padEnd(116, ' '));
  assert.deepEqual([...bytes.subarray(116, 128)], [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0x49, 0x4d]);
  const [first, second] = readMat(bytes);
  assert.equal(first.name, 'C1');
  assert.equal(second.name, 'Motor_1');
  const time = c1.t0 + 2e-9;
  checkFields(first, c1, {
    shape: [3, 1], times: [c1.t0, time, time + 2e-9], dt: 2e-9,
    amplitudes: [c1.gain, -2 * c1.gain, 3 * c1.gain],
  });
  checkFields(second, sequence, {
    shape: [3, 2], dt: 1e-7,
    times: [-1e-6, -1e-6 + 1e-7, -1e-6 + 1e-7 + 1e-7, -2e-6, -2e-6 + 1e-7, -2e-6 + 1e-7 + 1e-7],
    amplitudes: [0.5, 1, 1.5, -2, -2.5, -3],
  });
  for (const [variable, trace] of [[first, c1], [second, sequence]]) {
    const lines = variable.value.t.value.map((t, i) => formatG(t, 10) + ' ' + formatG(variable.value.y.value[i]));
    assert.equal(lines.join('\r\n') + '\r\n', dat(trace));
  }
});

test('export: MAT handles partial and empty ranges, names and UTF-8 chars', () => {
  const trace = { ...single, name: '전류🙂', hUnit: '', vUnit: 'µA' };
  const items = [{ trace, first: 1, count: 2, name: '1st' }, { trace, count: 0, name: '1st' }];
  const bytes = concatenate([...matParts(items)]);
  assert.equal(bytes.length, matByteLength(items));
  const [first, second] = readMat(bytes);
  assert.equal(first.name, 'x1st');
  assert.equal(second.name, 'x1st_2');
  const dt = 2e-9;
  const time = trace.t0 + dt;
  checkFields(first, trace, {
    shape: [2, 1], times: [time, time + dt], dt,
    amplitudes: [trace.gain - trace.offset, -trace.gain - trace.offset],
  });
  checkFields(second, trace, { shape: [0, 1], times: [], dt, amplitudes: [] });
});

test('export: MAT streams bounded double buffers across a segment transition', () => {
  const pointsPerSegment = (8 * 1024 * 1024 / 8) + 1;
  const raw = new Int8Array(2 * pointsPerSegment);
  raw[pointsPerSegment - 1] = 5;
  raw[pointsPerSegment] = -6;
  const trace = makeTrace({
    raw, segmentCount: 2, t0: 3, dt: 0.5, gain: 1,
    segments: [{ triggerTime: 0, triggerOffset: -1 }, { triggerTime: 1, triggerOffset: 2 }],
  });
  const items = [{ trace }];
  const limit = 8 * 1024 * 1024;
  let total = 0;
  const firstValues = [];
  for (const part of matParts(items)) {
    assert.ok(part instanceof Uint8Array && part.length <= limit);
    total += part.length;
    if (part.length === limit) {
      const view = new DataView(part.buffer, part.byteOffset);
      firstValues.push([view.getFloat64(0, true), view.getFloat64(8, true)]);
    }
  }
  // Segment origins are the trigger offsets (-1, 2); t0 = 3 is not added for sequence traces.
  assert.deepEqual(firstValues, [[-1, -0.5], [-1 + 0.5 * (pointsPerSegment - 1), 2], [0, 0], [5, -6]]);
  assert.equal(total, matByteLength(items));
});

test('export: MAT validates ranges, dates and trace data before iteration', () => {
  assertError(() => matParts([{ trace: sequence, first: 0 }]), RangeError);
  assertError(() => matByteLength([{ trace: single, count: -1 }]), RangeError);
  assertError(() => matParts([{ trace: single }], { now: new Date(NaN) }), RangeError);
  assertError(() => matParts([{ trace: { ...single, raw: new Int8Array(4) } }]), TypeError);
  assertError(() => matParts([{ trace: { ...sequence, segments: [sequence.segments[0]] } }]), TypeError);
});

test('export: MAT permits an empty item list', () => {
  assert.equal(matByteLength([]), 128);
  assert.deepEqual(readMat(concatenate([...matParts([])])), []);
});
