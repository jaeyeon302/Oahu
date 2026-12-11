import { assert, test } from './harness.js';
import { createEresStream, getEresFilter } from '../js/eres.js';

const SETTINGS = [
  [0.5, 2, 0.25, 0.5],
  [1, 5, 0.1205, 0.998914630318702],
  [1.5, 10, 0.0605, 1.496839150332032],
  [2, 24, 0.029, 2],
  [2.5, 51, 0.0145, 2.5],
  [3, 117, 0.008, 2.9562717335724953],
];

function apply(bits, samples, model) {
  return createEresStream(bits, model).push(new Float64Array(samples));
}

function amplitude(taps, frequency) {
  let real = 0;
  let imaginary = 0;
  for (let k = 0; k < taps.length; k++) {
    const phase = 2 * Math.PI * frequency * k;
    real += taps[k] * Math.cos(phase);
    imaginary -= taps[k] * Math.sin(phase);
  }
  return Math.hypot(real, imaginary);
}

test('ERes filters match the documented length and cutoff for each setting', () => {
  for (const [bits, length, cutoff, gain] of SETTINGS) {
    const filter = getEresFilter(bits);
    const { taps } = filter;
    assert.equal(taps.length, length);
    assert.equal(filter.trimSamples, length);
    assert.equal(filter.delaySamples, (length - 1) / 2);
    assert.equal(filter.cutoff, cutoff);
    for (let k = 0; k < length; k++) {
      assert.ok(taps[k] > 0);
      assert.equal(taps[k], taps[length - 1 - k]);
    }
    assert.close(amplitude(taps, 0), 1);
    assert.close(amplitude(taps, cutoff), Math.SQRT1_2);
    assert.ok(amplitude(taps, cutoff * 0.9) > Math.SQRT1_2);
    assert.ok(amplitude(taps, cutoff * 1.1) < Math.SQRT1_2);
    assert.close(filter.noiseGainBits, gain);
    const noisePower = taps.reduce((energy, tap) => energy + tap ** 2, 0);
    assert.close(noisePower / 4 ** -gain, 1);
    const previous = getEresFilter(bits, 'gaussian-v1').noiseGainBits;
    assert.ok(Math.abs(filter.noiseGainBits - bits) <= Math.abs(previous - bits));
  }
});

test('ERes has the expected response at other frequencies', () => {
  const halfBit = getEresFilter(0.5).taps;
  assert.close(amplitude(halfBit, 1 / 8), Math.cos(Math.PI / 8));
  assert.close(amplitude(halfBit, 1 / 2), 0);
  assert.close(amplitude(getEresFilter(1, 'gaussian-v1').taps, 1 / 8), 0.6879381019849382);
});

test('ERes 0.5 bit impulse and step responses have exact values and length', () => {
  assert.deepEqual([...apply(0.5, [0, 0, 1, 0, 0, 0, 0])], [0, 0.5, 0.5, 0, 0]);
  assert.deepEqual([...apply(0.5, [0, 0, 0, 1, 1, 1, 1])], [0, 0, 0.5, 1, 1]);
  assert.deepEqual([...apply(0.5, [4, 8, 16])], [6]);
});

test('ERes 1 bit retains the legacy five-tap impulse and step responses', () => {
  const kernel = [
    0.08492027339154418, 0.24278703311761568, 0.34458538698168034,
    0.24278703311761568, 0.08492027339154418,
  ];
  const input = new Float64Array(10);
  input[4] = 1;
  const impulse = apply(1, input, 'gaussian-v1');
  input.fill(1, 4);
  const step = apply(1, input, 'gaussian-v1');
  assert.equal(impulse.length, kernel.length);
  assert.equal(step.length, kernel.length);
  let cumulative = 0;
  for (let k = 0; k < kernel.length; k++) {
    cumulative += kernel[k];
    assert.close(impulse[k], kernel[k]);
    assert.close(step[k], cumulative);
  }
});

test('ERes matches direct convolution for each model and setting across chunk boundaries', () => {
  const input = Float64Array.from({ length: 320 }, (_, i) => Math.cos(i * 0.67) + (i % 17 === 4 ? 2 : 0));
  for (const model of ['noise-matched-v2', 'gaussian-v1']) {
    for (const [bits, length] of SETTINGS) {
      const { taps } = getEresFilter(bits, model);
      const stream = createEresStream(bits, model);
      const output = [...stream.push(input.subarray(0, 63)), ...stream.push(input.subarray(63))];
      assert.equal(output.length, input.length - length);
      for (let j = 0; j < output.length; j++) {
        let expected = 0;
        for (let k = 0; k < length; k++) expected += taps[k] * input[j + length - 1 - k];
        assert.close(output[j], expected);
      }
    }
  }
});

test('ERes cached coefficients and new streams are isolated from returned tap mutations', () => {
  for (const model of ['noise-matched-v2', 'gaussian-v1']) {
    for (const [bits, length] of SETTINGS) {
      const returned = getEresFilter(bits, model);
      const expected = returned.taps.slice();
      returned.taps.fill(0);
      assert.deepEqual(getEresFilter(bits, model).taps, expected);
      const input = new Float64Array(length + 1);
      input[0] = 1;
      assert.equal(createEresStream(bits, model).push(input)[0], expected[0]);
      input.fill(Number.MAX_VALUE);
      assert.close(createEresStream(bits, model).push(input)[0] / Number.MAX_VALUE, 1);
    }
  }
  assert.throws(() => getEresFilter(1, 'unknown'), /model/);
});

test('ERes output aligns sinusoids to the center of even and odd windows', () => {
  for (const [bits, length, cutoff] of SETTINGS) {
    const phase = 2 * Math.PI * cutoff;
    const input = Float64Array.from({ length: 280 }, (_, i) => Math.cos(phase * i));
    const out = apply(bits, input);
    assert.equal(out.length, input.length - length);
    for (let j = 0; j < out.length; j++) {
      assert.close(out[j], Math.SQRT1_2 * Math.cos(phase * (j + (length - 1) / 2)));
    }
  }
});

test('ERes Float32 and Float64 chunks equal one pass at every output index', () => {
  const sizes = [0, 1, 2, 0, 118, 3, 37, 1, 134, 0, 5];
  const chunks = sizes.map((size, k) => {
    const Type = k % 2 === 0 ? Float32Array : Float64Array;
    return Type.from({ length: size + 2 }, (_, i) => Math.sin(k * i) - Math.cos(i / 2) * k)
      .subarray(1, size + 1);
  });
  const input = chunks.flatMap((chunk) => [...chunk]);
  for (const bits of [0, ...SETTINGS.map(([value]) => value)]) {
    const expected = apply(bits, input);
    const stream = createEresStream(bits);
    let seen = 0;
    let index = 0;
    const { trimSamples } = getEresFilter(bits);
    for (const chunk of chunks) {
      const out = stream.push(chunk);
      assert.ok(out instanceof Float64Array);
      seen += chunk.length;
      assert.equal(out.length, Math.max(0, seen - trimSamples) - index);
      for (const sample of out) assert.equal(sample, expected[index++]);
    }
    assert.equal(index, expected.length);
  }
});

test('ERes streams retain their own history and can restart at segment boundaries', () => {
  const first = createEresStream(0.5);
  const second = createEresStream(0.5);
  const left = new Float32Array([1, 1]);
  assert.equal(first.push(left).length, 0);
  left.fill(100);
  assert.equal(second.push(left).length, 0);
  assert.deepEqual([...first.push(new Float32Array([1]))], [1]);
  assert.deepEqual([...second.push(new Float32Array([100]))], [100]);
  for (const [bits, length] of SETTINGS) {
    assert.equal(apply(bits, []).length, 0);
    assert.equal(apply(bits, new Float64Array(length)).length, 0);
  }
});

test('ERes bypass copies the samples and rejects unsupported settings and chunks', () => {
  const source = new Float32Array([1, -0, 3]);
  const out = createEresStream(0).push(source);
  assert.equal(out.length, 3);
  assert.equal(out[0], 1);
  assert.equal(out[1], -0);
  assert.equal(out[2], 3);
  out[0] = 9;
  assert.equal(source[0], 1);
  assert.equal(getEresFilter(0).delaySamples, 0);
  assert.equal(getEresFilter(0).cutoff, null);
  assert.equal(getEresFilter(0).noiseGainBits, 0);
  getEresFilter(0.5).taps.fill(0);
  assert.deepEqual([...getEresFilter(0.5).taps], [0.5, 0.5]);
  assert.throws(() => getEresFilter(4), /ERes bits/);
  assert.throws(() => getEresFilter('1'), /ERes bits/);
  assert.throws(() => createEresStream(0.5).push(new Int16Array(2)), /ERes input/);
});
