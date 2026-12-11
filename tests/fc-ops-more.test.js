import { assert, test } from './harness.js';
import {
  SINC_KAISER_BETA, complexMagnitude, deskew, interpolateBlock, interpolateChunk,
  interpolationHalo, interpolationInputRange, phaseDelaySeconds, phaseShift,
} from '../js/functions.js';
import { spectrum } from '../js/fft.js';
import {
  I18N, deletePlan, dependents, fcExportTitle, fcSummary, parseFcs, resultMeta, serializeFcs,
  validateFcDefinition,
} from '../js/fc-model.js';

const frequencies = [0.02, 0.05, 0.1, 0.2, 0.25, 0.3, 1 / 3];
const sincCases = [['sinc', 3], ['sinc', 4], ['sinc', 10], ['sinx', 10]];
const methods = ['linear', 'quadratic', 'sinc', 'sinx'];
const wave = (frequency, amplitude = 1, offset = 0) =>
  (i) => amplitude * Math.sin(2 * Math.PI * frequency * i + 0.3) + offset;
const trace = (samples, dt = 1) => ({ samples, dt, t0: 0 });

test('Kaiser Sin(x)/x reconstructs interior sines and preserves original samples', () => {
  assert.equal(SINC_KAISER_BETA, 8.4);
  for (const frequency of frequencies) {
    for (const [amplitude, offset] of [[1, 0], [1000, 5]]) {
      const sine = wave(frequency, amplitude, offset);
      const samples = Float64Array.from({ length: 200 }, (_, i) => sine(i));
      for (const [method, factor] of sincCases) {
        const { values } = interpolateChunk(trace(samples), { method, factor });
        for (let i = 0; i < values.length; i++) {
          const at = i / factor;
          if (i % factor === 0) assert.equal(values[i], samples[at]);
          if (at >= 8 && at <= samples.length - 9) {
            const error = Math.abs(values[i] - sine(at));
            assert.ok(error <= 2e-4 * amplitude, `${method} ×${factor}, f=${frequency}, i=${i}: ${error}`);
          }
        }
      }
    }
  }
});

test('Interpolation normalizes constants at the edges and handles short segments', () => {
  for (const [method, factor] of sincCases) {
    for (const constant of [4, -0.5, 3]) {
      const samples = new Float64Array(20).fill(constant);
      const { values } = interpolateChunk(trace(samples), { method, factor });
      for (const value of values) {
        if (constant === 3) assert.ok(Math.abs(value - 3) <= 4 * Number.EPSILON * 3);
        else assert.equal(value, constant);
      }
    }
  }
  for (const method of methods) {
    const factor = method === 'sinx' ? 10 : 3;
    for (const length of [0, 1, 2, 3]) {
      const samples = Float64Array.from({ length }, (_, i) => i + 1);
      const { values } = interpolateChunk(trace(samples), { method, factor });
      assert.equal(values.length, length ? (length - 1) * factor + 1 : 0);
      assert.ok(values.every(Number.isFinite));
    }
  }
});

test('Linear and quadratic interpolation reproduce their polynomials', () => {
  const ramp = (k) => 2 + 0.5 * k;
  const parabola = (k) => 1 - 2 * k + 0.25 * k * k;
  for (const [method, factor, polynomial] of [['linear', 7, ramp], ['quadratic', 3, parabola]]) {
    const samples = Float64Array.from({ length: 20 }, (_, i) => polynomial(i));
    const { values } = interpolateChunk(trace(samples), { method, factor });
    for (let i = 0; i < values.length; i++) assert.close(values[i], polynomial(i / factor), 1e-12);
  }
  for (const frequency of frequencies) {
    const sine = wave(frequency);
    const samples = Float64Array.from({ length: 200 }, (_, i) => sine(i));
    for (const factor of [3, 4, 10]) {
      const { values } = interpolateChunk(trace(samples), { method: 'linear', factor });
      const bound = (Math.PI * frequency) ** 2 / 2 + 1e-12;
      for (let i = 0; i < values.length; i++) assert.ok(Math.abs(values[i] - sine(i / factor)) <= bound);
    }
  }
});

test('Interpolation preserves extreme finite constants on the enlarged grid', () => {
  for (const method of methods) {
    for (const level of [Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE]) {
      const samples = new Float64Array(20).fill(level);
      const options = { method, factor: method === 'sinx' ? 10 : 4 };
      const { values } = interpolateChunk(trace(samples), options);
      assert.ok(values.every((value) => value === level), `${method} at ${level}`);
    }
  }
});

test('Interpolation keeps long logical grids local to the requested block', () => {
  const factor = 2 ** 48;
  const result = interpolateBlock({ samples: Float64Array.of(2, 2), offset: 0, length: 2 },
    { method: 'sinc', factor, first: 1, end: 2 });
  assert.equal(result[0], 2);
  const j = 10 ** 15;
  const quadratic = interpolateBlock({ samples: Float64Array.of(0, 1, 2, 3), offset: j - 1, length: j + 4 },
    { method: 'quadratic', factor: 7, first: 7 * j + 1, end: 7 * j + 2 });
  assert.close(quadratic[0], 1 + 1 / 7, 1e-12);
});

test('Interpolation gaps follow the taps and leave other input positions intact', () => {
  const samples = new Float64Array(100).fill(4);
  const p = 50;
  const factor = 4;
  samples[p] = NaN;
  for (const method of ['sinc', 'linear']) {
    const { values } = interpolateChunk(trace(samples), { method, factor });
    for (let i = 0; i < values.length; i++) {
      const j = Math.floor(i / factor);
      const hitsGap = i % factor === 0 ? j === p
        : method === 'sinc' ? j - 7 <= p && p <= j + 8 : j <= p && p <= j + 1;
      if (hitsGap) assert.equal(values[i], NaN, `${method} at ${i}`);
      else assert.ok(Number.isFinite(values[i]), `${method} at ${i}`);
    }
  }
});

test('Interpolation blocks match chunk output for seeded ranges and gaps', () => {
  let state = 0x12345678;
  const next = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  for (const method of methods) {
    for (const factor of method === 'sinx' ? [10] : [1, 2, 3, 10]) {
      for (const length of [0, 1, 2, 3, 17, 1000]) {
        const samples = Float64Array.from({ length }, () => next() - 0.5);
        if (length) samples[0] = -0;
        if (length > 2) samples[Math.floor(length / 2)] = NaN;
        const total = length ? (length - 1) * factor + 1 : 0;
        for (let trial = 0; trial < 200; trial++) {
          const a = Math.floor(next() * (total + 1));
          const b = Math.floor(next() * (total + 1));
          const first = Math.min(a, b);
          const end = Math.max(a, b);
          const options = { method, factor, first, end };
          const input = interpolationInputRange(length, options);
          const block = interpolateBlock({ samples: samples.subarray(input.first, input.end),
            offset: input.first, length }, options);
          const { values } = interpolateChunk(trace(samples), options);
          assert.equal(block.length, end - first);
          for (let i = 0; i < block.length; i++) {
            if (!Object.is(block[i], values[i])) assert.equal(block[i], values[i], `${method} ×${factor} at ${first + i}`);
          }
        }
      }
    }
  }
});

test('Interpolation ranges report the halo and reject incomplete windows', () => {
  const samples = new Float64Array(30);
  const length = samples.length;
  const halos = [[0, 1], [1, 2], [7, 8], [7, 8]];
  for (const [i, method] of methods.entries()) {
    const [before, after] = halos[i];
    assert.deepEqual(interpolationHalo(method), { before, after });
    const factor = 10;
    const options = { method, factor, first: 101, end: 122 };
    const input = interpolationInputRange(length, options);
    assert.deepEqual(input, { first: 10 - before, end: 13 + after });
    for (const [left, right] of [[input.first + 1, input.end], [input.first, input.end - 1]]) {
      assert.throws(() => interpolateBlock({ samples: samples.subarray(left, right), offset: left, length }, options), /window/);
    }
    const empty = { ...options, end: options.first };
    assert.deepEqual(interpolationInputRange(length, empty), { first: 0, end: 0 });
    assert.equal(interpolateBlock({ samples: samples.subarray(0, 0), offset: 0, length }, empty).length, 0);
  }
  assert.throws(() => interpolationHalo('unknown'), /interpolation settings/);
  assert.throws(() => interpolationInputRange(length, { method: 'sinx', factor: 9 }), /settings/);
  assert.throws(() => interpolateBlock({ samples, offset: 0, length }, { first: -1 }), /range/);
  assert.throws(() => interpolateBlock({ samples, offset: 0, length }, { end: 2 * length }), /range/);

  const options = { method: 'sinc', factor: 101, first: 900, end: 1001 };
  const input = interpolationInputRange(length, options);
  samples[10] = 3;
  const block = interpolateBlock({ samples: samples.subarray(input.first, input.end), offset: input.first, length }, options);
  const { values } = interpolateChunk(trace(samples), options);
  assert.equal(block.length, values.length);
  for (let i = 0; i < block.length; i++) assert.equal(block[i], values[i]);
});

test('Phase Shift rotates a sine and makes exact quarter turns', () => {
  const amplitude = 3;
  const angleAt = (i) => 2 * Math.PI * 0.01 * i + 0.4;
  const re = Float64Array.from({ length: 500 }, (_, i) => amplitude * Math.cos(angleAt(i)));
  const im = Float64Array.from({ length: 500 }, (_, i) => amplitude * Math.sin(angleAt(i)));
  const exact = new Map([
    [-90, (r, j) => [j, -r]], [0, (r, j) => [r, j]], [90, (r, j) => [-j, r]],
    [180, (r, j) => [-r, -j]], [270, (r, j) => [j, -r]], [360, (r, j) => [r, j]],
  ]);
  for (const degrees of [-90, 0, 30, 45, 90, 180, 270, 360, 725, -1e5]) {
    const { real, imaginary } = phaseShift(re, im, degrees);
    for (let i = 0; i < re.length; i++) {
      const phi = angleAt(i) + degrees * Math.PI / 180;
      assert.ok(Math.abs(real[i] - amplitude * Math.cos(phi)) <= 1e-12 * amplitude);
      assert.ok(Math.abs(imaginary[i] - amplitude * Math.sin(phi)) <= 1e-12 * amplitude);
      if (exact.has(degrees)) {
        const [r, j] = exact.get(degrees)(re[i], im[i]);
        assert.equal(real[i], r);
        assert.equal(imaginary[i], j);
      }
    }
  }
  const unchanged = phaseShift([-0, Infinity], [0, 2], 0);
  assert.equal(unchanged.real[0], -0);
  assert.equal(unchanged.imaginary[0], 0);
  assert.equal(unchanged.real[1], NaN);
  assert.equal(unchanged.imaginary[1], 2);
  assert.equal(phaseShift([0], [Infinity], 90).real[0], NaN);
});

test('Phase Shift and SPACK agree with FFT phase and peak magnitude', () => {
  const fundamental = wave(0.071, 3, 1);
  const secondTone = wave(0.23, 0.5);
  const samples = Float64Array.from({ length: 128 }, (_, i) => fundamental(i) + secondTone(i));
  const get = (output) => spectrum(samples, 0.01, { output }).values;
  const rotated = phaseShift(get('real'), get('imaginary'), 37);
  const magnitude = get('magnitude');
  const phase = get('phase');
  const packed = complexMagnitude(rotated.real, rotated.imaginary);
  const peak = Math.max(...magnitude);
  for (let i = 0; i < magnitude.length; i++) {
    assert.ok(Math.abs(packed[i] - magnitude[i]) <= magnitude[i] * 1e-12);
    if (magnitude[i] > peak * 1e-6) {
      const angle = Math.atan2(rotated.imaginary[i], rotated.real[i]) * 180 / Math.PI;
      const error = angle - (phase[i] + 37);
      assert.ok(Math.abs(error - 360 * Math.round(error / 360)) <= 1e-9);
    }
  }
});

test('A phase delay converts to a fractional-sample Deskew in seconds', () => {
  const seconds = phaseDelaySeconds(30, 50);
  assert.equal(seconds, 1 / 600);
  assert.equal(phaseDelaySeconds(Number.MAX_VALUE, Number.MAX_VALUE), 1 / 360);
  const omega = 2 * Math.PI * 50;
  const dt = 1e-4;
  const samples = Float64Array.from({ length: 500 }, (_, i) => Math.sin(omega * (i * dt)));
  const shifted = deskew(trace(samples, dt), seconds);
  assert.equal(shifted.samples, samples);
  for (let i = 0; i < samples.length; i++) {
    const t = shifted.t0 + i * shifted.dt;
    assert.close(shifted.samples[i], Math.sin(omega * t - Math.PI / 6), 1e-12);
  }
  for (const [degrees, hertz] of [[30, 0], [30, -1], [30, NaN], [30, Infinity], [Infinity, 50],
    [Number.MAX_VALUE, Number.MIN_VALUE]]) {
    assert.throws(() => phaseDelaySeconds(degrees, hertz), /phase/);
  }
});

const recipe = (op, sources, params = {}, name = 'Fc1') => ({ name, op, sources, params });
const grid = (dt) => ({ count: 20, dt, t0: 0, vUnit: 'V', hUnit: 's' });

test('Fc catalogue validates interpolation, aligns Phase Shift, and gives SPACK the source unit', () => {
  const traces = { C1: grid(0.5), C2: grid(0.3) };
  assert.equal(validateFcDefinition(recipe('interpolate', ['C1'], { factor: 100 }), { traces }).ok, true);
  assert.deepEqual(validateFcDefinition(recipe('interpolate', ['C1'], { factor: 101 }), { traces }).errors,
    [{ key: 'fc.parameter', vars: { name: 'Fc1', param: 'factor' } }]);
  const phase = recipe('phaseShift', ['C1', 'C2']);
  assert.equal(resultMeta(phase, { traces }).source2Resampled, true);
  assert.equal(resultMeta(phase, { traces: { ...traces, C2: grid(0.25) } }).source2Resampled, false);
  const context = { traces, defs: [phase] };
  const spack = recipe('spack', ['Fc1'], {}, 'Fc2');
  assert.equal(resultMeta(spack, context).vUnit, 'V');
  assert.deepEqual(validateFcDefinition({ ...spack, sources: ['C1'] }, context).errors,
    [{ key: 'fc.domain', vars: { name: 'Fc2', source: 'C1' } }]);
  const defs = [phase, spack];
  assert.deepEqual(dependents(defs, 'C1'), ['Fc1', 'Fc2']);
  const plan = deletePlan(defs, 'C1');
  assert.deepEqual(plan.fcNames, ['Fc1', 'Fc2']);
  assert.deepEqual(plan.deleteOrder, ['Fc2', 'Fc1']);
  assert.deepEqual(plan.restoreOrder, ['Fc1', 'Fc2']);
});

test('Fc interpolation and Phase Shift parameters round-trip through sessions', () => {
  const defs = [recipe('interpolate', ['C1'], { method: 'sinc', factor: 100 }),
    recipe('phaseShift', ['C1', 'C2'], { degrees: -22.5 }, 'Fc2')];
  const context = { traces: { C1: grid(0.5), C2: grid(0.5) } };
  const saved = JSON.parse(JSON.stringify(serializeFcs(defs)));
  assert.deepEqual(parseFcs(saved, context), { defs, warnings: [] });

  const invalid = [{ ...defs[0], params: { factor: 101 } }, { ...defs[1], params: { degrees: 2e6 } }];
  const errors = [{ key: 'fc.parameter', vars: { name: 'Fc1', param: 'factor' } },
    { key: 'fc.parameter', vars: { name: 'Fc2', param: 'degrees' } }];
  for (const [i, def] of invalid.entries()) assert.deepEqual(validateFcDefinition(def, context).errors, [errors[i]]);
  assert.deepEqual(parseFcs({ ...saved, defs: invalid }, context), { defs: [], warnings: errors });
});

test('Fc summaries and export titles describe interpolation and Phase Shift settings', () => {
  const ko = (key, vars = {}) => I18N.ko[key].replace(/\{(\w+)\}/g, (_, id) => vars[id]);
  const examples = [
    [recipe('interpolate', ['C1']), 'Interpolate C1 · Linear ×2', '보간 C1 · 선형 ×2', 'Interpolate-Linear-x2'],
    [recipe('interpolate', ['C1'], { method: 'sinc', factor: 4 }),
      'Interpolate C1 · Sin(x)/x ×4', '보간 C1 · Sin(x)/x ×4', 'Interpolate-Sinx-x4'],
    [recipe('interpolate', ['C1'], { method: 'quadratic', factor: 3 }),
      'Interpolate C1 · Quadratic ×3', '보간 C1 · 2차 ×3', 'Interpolate-Quadratic-x3'],
    [recipe('phaseShift', ['C1', 'C2']), 'Phase Shift C1, C2 · 0°', '위상 이동 C1, C2 · 0°', 'PhaseShift-0deg'],
    [recipe('phaseShift', ['C1', 'C2'], { degrees: -22.5 }),
      'Phase Shift C1, C2 · −22.5°', '위상 이동 C1, C2 · −22.5°', 'PhaseShift-m22p5deg'],
    [recipe('sinx', ['C1']), 'Sin(x)/x C1', 'Sin(x)/x C1', 'Sinx'],
    [recipe('spack', ['C1']), 'SPACK C1', 'SPACK C1', 'SPACK'],
  ];
  for (const [def, english, korean, title] of examples) {
    assert.equal(fcSummary(def), english);
    assert.equal(fcSummary(def, ko), korean);
    assert.equal(fcExportTitle(def), title);
  }
});
