import { assert, run, test } from './harness.js';
import { createLevelAccumulator, createEdgeAccumulator, measureEdgePair } from '../js/measure-edges.js';

function analyze(samples, options = {}, { clipRange, chunks, replay, flags, codes } = {}) {
  const feed = (accumulator, ends) => {
    let start = 0;
    for (const end of ends ?? [samples.length]) {
      accumulator.push(samples.subarray(start, end), {
        clipped: flags?.subarray(start, end),
        codes: codes?.subarray(start, end),
      });
      start = end;
    }
  };
  const levels = createLevelAccumulator({ clipRange });
  feed(levels, chunks);
  const edges = createEdgeAccumulator(levels.result(), options);
  feed(edges, replay ?? chunks);
  return edges.result();
}

function trapezoids(length = 48) {
  const pulse = [0, 0, 0, 1, 2, 3, 4, 4, 4, 4, 3, 2, 1, 0, 0, 0];
  return Float32Array.from({ length }, (_, i) => pulse[i % pulse.length]);
}

function square(length, edges, initial = 0) {
  const samples = new Float64Array(length);
  let next = 0;
  let value = initial;
  for (let i = 0; i < length; i++) {
    if (edges[next] === i) {
      value = 1 - value;
      next++;
    }
    samples[i] = value;
  }
  return samples;
}

function eventValues(measurement) {
  return measurement.events.map((event) => event.value);
}

test('trapezoids give complete rise/fall, periods, widths, duty and trigger-relative values', () => {
  const { parameters: p, levels, thresholds } = analyze(trapezoids(), {
    t0: -2, dt: 0.25, atLevel: { level: { value: 75 }, slope: 'rising' },
  });
  assert.equal(levels.method, 'bimodal');
  assert.equal(p.base.value, 0);
  assert.equal(p.top.value, 4);
  assert.equal(p.amplitude.value, 4);
  assert.deepEqual(thresholds, { p10: 0.4, p20: 0.8, p50: 2, p80: 3.2, p90: 3.6, atLevel: 3 });
  for (const name of ['rise', 'fall']) {
    assert.equal(p[name].events.length, 3);
    assert.close(p[name].value, 0.8);
  }
  assert.close(p.rise.events[0].value, 0.8);
  assert.close(p.rise.events[0].start, -1.4);
  assert.close(p.rise.events[0].end, -0.6);
  for (const name of ['rise20To80', 'fall80To20']) assert.close(p[name].value, 0.6);
  assert.deepEqual(p.period.events, [
    { value: 4, start: -1, end: 3 }, { value: 4, start: 3, end: 7 },
  ]);
  assert.equal(p.frequency.value, 0.25);
  assert.deepEqual(eventValues(p.width), [1.75, 1.75, 1.75]);
  assert.deepEqual(eventValues(p.widthN), [2.25, 2.25]);
  assert.equal(p.duty.value, 43.75);
  assert.equal(p.delay.value, -1);
  assert.equal(p.timeAtLevel.value, -0.75);
  assert.equal(p.edgeAtLevel.value, 3);
  assert.equal(p.cycles.value, 2);
  assert.deepEqual(p.cycles.events, [{ value: 2, start: -2, end: 9.75 }]);
  assert.equal(p.periodAtLevel.value, 4);
  assert.equal(p.freqAtLevel.value, 0.25);
  assert.equal(p.dutyAtLevel.value, 31.25);
  assert.equal(p.widthAtLevel.value, 1.25);
  assert.deepEqual(eventValues(p.halfPeriod), [1.25, 1.25, 1.25]);
  assert.deepEqual(eventValues(analyze(trapezoids()).parameters.halfPeriod), [7, 9, 7, 9, 7]);
  assert.equal(analyze(trapezoids(), { dutySide: 'low' }).parameters.duty.value, 56.25);
});

test('HDO starts Period and Width at the first crossing; WaveSurfer starts on rising', () => {
  const samples = square(34, [5, 8, 13, 20, 25, 29], 1);
  const hdo = analyze(samples, { profile: 'hdo' }).parameters;
  const ws = analyze(samples, { profile: 'wavesurfer' }).parameters;
  assert.deepEqual(eventValues(hdo.period), [8, 12]);
  assert.deepEqual(eventValues(ws.period), [12, 9]);
  assert.deepEqual(eventValues(hdo.width), [3, 7, 4]);
  assert.deepEqual(eventValues(ws.width), [5, 5]);
  assert.deepEqual(eventValues(hdo.widthN), [3, 7, 4]);
  assert.deepEqual(eventValues(ws.widthN), [3, 7, 4]);
  assert.deepEqual(eventValues(hdo.periodAtLevel), [8, 12]);
  assert.deepEqual(eventValues(ws.periodAtLevel), [12, 9]);
  assert.equal(hdo.delay.value, 4.5);
  assert.equal(ws.delay.value, 4.5);
  const falling = analyze(samples, { atLevel: { slope: 'falling', level: { value: 0.25, unit: 'absolute' } } });
  assert.equal(falling.parameters.timeAtLevel.value, 4.75);
  assert.equal(falling.parameters.edgeAtLevel.value, 3);
  assert.deepEqual(eventValues(falling.parameters.widthAtLevel), [2.5, 6.5, 3.5]);
  assert.deepEqual(eventValues(falling.parameters.dutyAtLevel), [31.25, 100 * (6.5 / 12)]);
});

test('Value defaults to the last event, and Mean averages the individual event values', () => {
  const samples = square(40, [3, 6, 11, 15, 23, 27, 35]);
  const mean = analyze(samples, { aggregation: 'mean' }).parameters;
  const result = analyze(samples);
  assert.equal(result.aggregation, 'last');
  const last = result.parameters;
  assert.deepEqual(last, analyze(samples, { aggregation: 'last' }).parameters);
  assert.deepEqual(eventValues(mean.period), [8, 12, 12]);
  assert.close(mean.period.value, 32 / 3);
  assert.equal(last.period.value, 12);
  assert.close(last.period.mean, 32 / 3);
  assert.close(mean.frequency.value, (1 / 8 + 2 / 12) / 3);
  assert.equal(last.frequency.value, 1 / 12);
  assert.equal(mean.period.last, last.period.value);
  assert.deepEqual(mean.period.events, last.period.events);
});

test('square wave ringing uses stable clusters for positive and negative overshoot', () => {
  const pulse = [-2, -1, ...Array(25).fill(0), 13, 11, ...Array(24).fill(10)];
  const data = Float64Array.from([...pulse, ...pulse, ...pulse]);
  const result = analyze(data);
  assert.equal(result.levels.method, 'bimodal');
  assert.equal(result.levels.base, 0);
  assert.equal(result.levels.top, 10);
  assert.equal(result.levels.amplitude, 10);
  assert.equal(result.parameters.overshootPlus.value, 30);
  assert.equal(result.parameters.overshootMinus.value, 20);
  assert.equal(result.parameters.overshootPlus.events.length, 1);
});

test('histogram mode levels are the sample centroids within each peak neighborhood', () => {
  const data = Float64Array.from([
    ...Array(40).fill(4), ...Array(20).fill(4.125), ...Array(35).fill(12), ...Array(15).fill(12.125),
    -4, 20,
  ]);
  const { levels } = analyze(data, {}, { chunks: [40, 73, 111, 112], replay: [80, 112] });
  assert.equal(levels.method, 'bimodal');
  assert.close(levels.base, (40 * 4 + 20 * 4.125) / 60);
  assert.close(levels.top, (35 * 12 + 15 * 12.125) / 50);
});

test('a dense triangle uses the Min/Max fallback', () => {
  const samples = Float64Array.from({ length: 2049 }, (_, i) => 1 - Math.abs(i - 1024) / 512);
  const result = analyze(samples);
  assert.equal(result.levels.method, 'min-max');
  assert.equal(result.levels.levelsEstimated, true);
  assert.equal(result.levels.base, -1);
  assert.equal(result.levels.top, 1);
  assert.equal(result.parameters.overshootPlus.value, 0);
  assert.equal(result.parameters.overshootMinus.value, 0);
});

test('histogram modes remain stable with noise, rotations and chunk splits', () => {
  let seed = 12345;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 0.5) / 2 ** 32;
  const count = 40_000;
  for (const sigma of [0.05, 0.10, 0.15]) {
    const samples = Float64Array.from({ length: count }, (_, i) =>
      Number(i % 1000 < 500) + sigma * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()));
    const first = createLevelAccumulator();
    first.push(samples);
    const levels = first.result();
    assert.equal(levels.method, 'bimodal');
    assert.ok(Math.abs(levels.top - 1) < 0.05);
    assert.ok(Math.abs(levels.base) < 0.05);
    for (const offset of [1, 17, 421, 497, 501, 777, count - 1]) {
      const rotated = createLevelAccumulator();
      for (let i = offset; i < count; i += 791) rotated.push(samples.subarray(i, Math.min(i + 791, count)));
      rotated.push(samples.subarray(0, offset));
      const result = rotated.result();
      assert.equal(result.method, 'bimodal');
      assert.close(result.top, levels.top);
      assert.close(result.base, levels.base);
    }
  }

  const ramp = Float64Array.from({ length: 8192 }, (_, i) => (i % 1024) / 1023);
  const { levels } = analyze(ramp, { retainEvents: false });
  assert.equal(levels.method, 'min-max');
  assert.equal(levels.top, 1);
  assert.equal(levels.base, 0);
});

test('ringing cannot replace a low-duty pulse plateau', () => {
  for (const high of [30, 40, 50, 100, 200]) {
    const samples = Float64Array.from({ length: 6000 }, (_, i) => {
      const at = i % 1000;
      if (at < 5) return at / 5;
      if (at < 5 + high) {
        const k = at - 5;
        return 1 + 0.15 * Math.exp(-k / 6) * Math.cos(k * 0.8);
      }
      return at < 10 + high ? 1 - (at - 5 - high) / 5 : 0;
    });
    const result = analyze(samples, { retainEvents: false },
      { chunks: [517, 909, 3179, 6000], replay: [6, 1005, 5003, 6000] });
    assert.equal(result.levels.method, 'bimodal');
    assert.ok(Math.abs(result.levels.top - 1) < 0.02);
    assert.ok(Math.abs(result.parameters.overshootPlus.value - 15) < 1);
  }
});

test('sines recover period, frequency and signed phase on different sample grids', () => {
  const sine = (count, samplesPerPeriod, shift) => Float64Array.from({ length: count }, (_, i) => {
    const index = (i + shift) % samplesPerPeriod;
    return index % (samplesPerPeriod / 2) === 0 ? 0 : Math.sin(2 * Math.PI * index / samplesPerPeriod);
  });
  const a = analyze(sine(161, 32, 8), { dt: 0.125, t0: -1 });
  const b = analyze(sine(321, 64, 0), { dt: 0.0625, t0: -1 });
  assert.close(a.parameters.period.value, 4);
  assert.close(a.parameters.frequency.value, 0.25);
  assert.close(b.parameters.period.value, 4);
  for (const event of measureEdgePair(a, b).phase.events) assert.close(event.value, 90);
  assert.close(measureEdgePair(a, b).phase.value, 90);
  assert.close(measureEdgePair(b, a).phase.value, -90);
  const inverted = analyze(sine(321, 64, 32), { dt: 0.0625, t0: -1 });
  assert.close(measureEdgePair(b, inverted).phase.value, -180);
});

test('hysteresis confirms a clean center crossing after chatter settles', () => {
  const data = Float64Array.from([
    ...Array(12).fill(0), 4.5, 5.2, 4.8, 5.3, 4.9, 5.2, 6.5,
    ...Array(12).fill(10), 5.5, 4.8, 5.2, 4.7, 5.1, 4.8, 3.5,
    ...Array(12).fill(0),
  ]);
  const unfiltered = analyze(data);
  const filtered = analyze(data, { profile: 'wavesurfer', atLevel: { hysteresis: { value: 22 } } });
  assert.equal(unfiltered.parameters.edgeAtLevel.value, 5);
  assert.equal(filtered.parameters.edgeAtLevel.value, 1);
  assert.equal(filtered.crossings.atLevel.length, 2);
  const rising = 16 + (5 - 4.9) / (5.2 - 4.9);
  const falling = 35 + (5.1 - 5) / (5.1 - 4.8);
  assert.close(filtered.crossings.atLevel[0].time, rising);
  assert.close(filtered.crossings.atLevel[1].time, falling);
  assert.close(filtered.parameters.width.value, falling - rising);
  assert.equal(filtered.parameters.duty.status, 'too-few-cycles');
});

test('hysteresis needs both band sides and drops a candidate at the end of the record', () => {
  const data = new Float64Array([4.5, 5.2, 8, 2, 8, 4.5]);
  const result = analyze(data, {
    atLevel: { level: { value: 5, unit: 'absolute' }, hysteresis: { value: 2, unit: 'absolute' } },
  });
  assert.deepEqual(result.crossings.atLevel, [
    { time: 2.5, slope: 'falling' }, { time: 3.5, slope: 'rising' },
  ]);
});

test('threshold plateaus produce one crossing at first contact, and touches produce none', () => {
  const data = new Float32Array([0, 5, 5, 0, 0, 5, 5, 10, 10, 5, 0, 5, 5]);
  const result = analyze(data, { atLevel: { level: { value: 5, unit: 'absolute' } } }, { chunks: [2, 6, 7, 10, 13] });
  assert.deepEqual(result.crossings.atLevel, [
    { time: 5, slope: 'rising' }, { time: 9, slope: 'falling' },
  ]);
  assert.equal(result.parameters.widthAtLevel.value, 4);
});

test('rise time discards aborted transitions and samples across a gap', () => {
  const data = new Float64Array([
    ...Array(12).fill(0), 2, 8, 2, 0, 2, NaN, 8, 10, ...Array(12).fill(10),
    0, 2, 8, 10, ...Array(12).fill(10),
  ]);
  const { parameters: p } = analyze(data);
  assert.equal(p.rise.events.length, 1);
  assert.deepEqual(p.rise.events[0], { value: 2, start: 32.5, end: 34.5 });
  assert.equal(p.rise.status, 'partial-data');
});

test('a gap breaks a width or a cycle even with compatible edges on each side', () => {
  const data = new Float64Array([0, 0, 10, 10, NaN, 10, 10, 0, 0, 10, 10]);
  const { parameters: p } = analyze(data, {}, { replay: [4, 5, 11] });
  assert.equal(p.width.value, null);
  assert.equal(p.period.value, null);
  assert.equal(p.widthN.value, 2);
  assert.equal(p.edgeAtLevel.value, 2);
  assert.equal(p.period.status, 'partial-data');
});

test('flat, one-edge, incomplete-cycle, empty and non-finite records have distinct results', () => {
  const flat = analyze(new Float32Array([3, 3, 3])).parameters;
  assert.equal(flat.amplitude.value, 0);
  assert.equal(flat.period.value, null);
  assert.equal(flat.period.status, 'flat');
  assert.equal(flat.overshootPlus.value, null);
  assert.equal(flat.edgeAtLevel.status, 'flat');
  assert.equal(flat.edgeAtLevel.value, 0);
  const step = analyze(square(12, [5])).parameters;
  assert.close(step.rise.value, 0.8);
  assert.equal(step.delay.value, 4.5);
  assert.equal(step.period.status, 'one-edge');
  assert.equal(step.width.status, 'one-edge');
  assert.equal(step.edgeAtLevel.value, 1);
  const pulse = analyze(square(20, [5, 10])).parameters;
  assert.equal(pulse.period.status, 'too-few-cycles');
  assert.equal(pulse.cycles.value, 0);
  for (const data of [new Float32Array(), new Float64Array([NaN, Infinity])]) {
    const { parameters: p } = analyze(data);
    assert.equal(p.top.value, null);
    assert.equal(p.edgeAtLevel.value, null);
    assert.equal(p.delay.status, 'no-data');
  }
  const offScale = analyze(square(12, [5]), { atLevel: { level: { value: 100, unit: 'absolute' } } });
  assert.equal(offScale.parameters.edgeAtLevel.value, 0);
  assert.equal(offScale.parameters.edgeAtLevel.status, 'no-edges');
});

test('verified clipping keeps observed levels and discards crossings on clipped brackets', () => {
  const pulse = [0, 0, 2, 4, 6, 8, 10, 10, 10, 10, 8, 6, 4, 2, 0, 0];
  const data = new Float64Array([...pulse, ...pulse]);
  const codes = Int8Array.from(data, (sample) => sample * 2);
  const flags = Uint8Array.from(codes, (code) => code === 20);
  const flagged = analyze(data, {}, { flags });
  const byCode = analyze(data, {}, { codes, clipRange: { min: -20, max: 20 } });
  assert.equal(byCode.levels.top, 10);
  assert.equal(byCode.levels.clipped, 8);
  assert.equal(byCode.parameters.overshootPlus.status, 'clipped');
  assert.equal(byCode.parameters.rise.value, null);
  assert.equal(byCode.parameters.period.status, 'clipped');
  assert.equal(byCode.parameters.period.value, 16);
  assert.deepEqual(byCode.parameters, flagged.parameters);
  const direct = square(16, [4, 8, 12]);
  const clipped = analyze(direct, {}, { flags: Uint8Array.from(direct) });
  assert.deepEqual(clipped.crossings.standard, []);
  assert.equal(clipped.parameters.period.value, null);
  assert.equal(clipped.parameters.period.status, 'clipped');
});

test('pairing follows profile signs, nearest ties, and strict clock setup and hold', () => {
  const a = analyze(square(20, [3, 5, 9, 11, 15, 17]));
  const b = analyze(square(20, [4, 6, 10, 12, 16, 18]));
  const hdo = measureEdgePair(a, b);
  assert.deepEqual(eventValues(hdo.skew), [-1, -1, -1]);
  assert.deepEqual(eventValues(hdo.dtimeAtLevel), [1, 1, 1]);
  assert.deepEqual(eventValues(hdo.setup), [5, 5]);
  assert.deepEqual(eventValues(hdo.hold), [1, 1, 1]);
  assert.deepEqual(eventValues(measureEdgePair(a, b, { profile: 'wavesurfer' }).skew), [1, 1, 1]);
  const between = analyze(square(20, [6, 8, 12, 14, 18]));
  assert.equal(measureEdgePair(between, a).dtimeAtLevel.events[0].value, -3);
  const same = measureEdgePair(a, a);
  assert.deepEqual(eventValues(same.skew), [0, 0, 0]);
  assert.deepEqual(eventValues(same.setup), [6, 6]);
  assert.deepEqual(eventValues(same.hold), [6, 6]);
  assert.deepEqual(eventValues(measureEdgePair(a, a, { profile: 'wavesurfer' }).skew), [0, 0, 0]);
});

test('dual-level pairing honors each slope and rejects matches outside common valid coverage', () => {
  const a = analyze(square(26, [3, 7, 11, 15, 19, 23]), { atLevel: { slope: 'falling', level: { value: 25 } } });
  const b = analyze(square(26, [4, 8, 12, 16, 20, 24]), { atLevel: { slope: 'falling', level: { value: 75 } } });
  const pair = measureEdgePair(a, b, { skewAtLevel: true, aggregation: 'last' });
  assert.equal(pair.dtimeAtLevel.value, 0.5);
  assert.equal(pair.skew.value, -0.5);
  const gapped = new Float64Array([0, 0, 0, 1, 1, NaN, 0, 0, 0]);
  const delayed = new Float64Array([0, 0, 0, 0, 0, 0, 0, 1, 1]);
  const noMatch = measureEdgePair(analyze(gapped), analyze(delayed));
  assert.equal(noMatch.dtimeAtLevel.value, null);
  assert.equal(noMatch.dtimeAtLevel.status, 'partial-data');
  assert.equal(measureEdgePair(a, analyze(trapezoids(), { t0: 100 })).phase.status, 'no-overlap');
  assert.equal(measureEdgePair(a, analyze(square(24, [4, 8]))).phase.status, 'too-few-cycles');
});

test('changing chunk boundaries on either pass preserves the entire result', () => {
  const data = Float64Array.from([
    ...trapezoids(59), NaN, ...trapezoids(68), -2, 7, ...trapezoids(35), -90, 180, ...trapezoids(64),
  ]);
  const flags = Uint8Array.from(data, (sample) => sample > 10);
  const options = {
    t0: -9, dt: 0.125, profile: 'wavesurfer', aggregation: 'last',
    atLevel: { level: { value: 1.25, unit: 'absolute' }, hysteresis: { value: 0.1, unit: 'absolute' } },
  };
  const expected = analyze(data, options, { flags });
  let seed = 1789;
  const splits = (limit) => {
    const ends = [0];
    let index = 0;
    while (index < data.length) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      index = Math.min(data.length, index + 1 + (seed % limit));
      ends.push(index);
    }
    return ends;
  };
  for (let i = 0; i < 30; i++) {
    const actual = analyze(data, options, { flags, chunks: splits(23), replay: splits(19) });
    assert.deepEqual(actual, expected);
    assert.deepEqual(measureEdgePair(actual, expected), measureEdgePair(expected, actual));
  }
  assert.deepEqual(analyze(data, options, { flags, replay: splits(1) }), expected);
});

test('replay validates counts and supports verified whole-chunk clipping flags', () => {
  const data = new Float32Array([0, 1, 1]);
  const accumulator = createLevelAccumulator();
  accumulator.push(data, { clipped: true });
  const pass = createEdgeAccumulator(accumulator.result());
  assert.throws(() => pass.result(), /must match/);
  pass.push(data, { clipped: true });
  assert.equal(pass.result().levels.clipped, 3);
  assert.throws(() => pass.push(data), /exceeds/);
  assert.throws(() => createEdgeAccumulator(accumulator.result(), { dt: 0 }), /positive/);
  assert.throws(() => accumulator.push(data, { clipped: [true] }), /cover/);
});

function cyclePulse(length = 25000, offset = 0) {
  return Float64Array.from({ length }, (_, i) => {
    const k = (i + offset) % 100;
    if (k < 10 || k >= 54) return 0;
    if (k < 14) return (k - 10) / 4;
    return k < 50 ? 1 : 1 - (k - 50) / 4;
  });
}

test('edge observers see exactly the retained event values, in order and across chunks', () => {
  function observe(samples, chunks) {
    const events = [];
    const result = analyze(samples, { cycleLimit: 100, observe: (name, value) => events.push([name, value]) }, { chunks });
    return { result, events };
  }
  const pulse = cyclePulse(), { result, events } = observe(pulse);
  const names = ['period', 'frequency', 'duty', 'width', 'widthN', 'periodAtLevel', 'freqAtLevel', 'dutyAtLevel',
    'widthAtLevel', 'halfPeriod', 'rise', 'fall', 'rise20To80', 'fall80To20'];
  assert.deepEqual([...new Set(events.map(([name]) => name))].sort(), names.slice().sort());
  for (const name of names) {
    assert.deepEqual(events.filter(([key]) => key === name).map(([, value]) => value), eventValues(result.parameters[name]));
  }
  for (const size of [1, 7, 4096]) {
    const chunks = Array.from({ length: Math.ceil(pulse.length / size) }, (_, i) => Math.min(pulse.length, (i + 1) * size));
    const split = observe(pulse, chunks);
    assert.deepEqual(split.events, events);
    assert.deepEqual(split.result.cycleSpan, result.cycleSpan);
  }
});

test('edge cycle spans cap at 100 cycles and stop at the first gap', () => {
  const pulse = cyclePulse(), result = analyze(pulse, { cycleLimit: 100 });
  assert.deepEqual(result.cycleSpan, { start: 12, end: 10012, count: 100 });
  assert.equal(result.parameters.period.count, 249);
  assert.deepEqual(analyze(pulse), { ...result, cycleSpan: null });
  const gapped = cyclePulse(1000);
  gapped[350] = NaN;
  assert.deepEqual(analyze(gapped, { cycleLimit: 100 }).cycleSpan, { start: 12, end: 312, count: 3 });
});

test('edge cycle spans follow the rules profile and exact-level contacts', () => {
  const sine = Float64Array.from({ length: 2250 }, (_, i) => Math.round(1e4 * (0.5 + Math.sin(2 * Math.PI * i / 1000))) * 1e-4);
  assert.deepEqual(analyze(sine, { cycleLimit: 100 }).cycleSpan, { start: 500, end: 1500, count: 1 });
  const high = cyclePulse(1000, 30);
  assert.equal(analyze(high, { cycleLimit: 100, profile: 'hdo' }).cycleSpan.start, 22);
  assert.equal(analyze(high, { cycleLimit: 100, profile: 'wavesurfer' }).cycleSpan.start, 82);
});

test('edge options validate cycle limits and observer types', () => {
  const levels = createLevelAccumulator().result();
  for (const cycleLimit of [-1, 1.5]) {
    assert.throws(() => createEdgeAccumulator(levels, { cycleLimit }), /cycleLimit/);
    try { createEdgeAccumulator(levels, { cycleLimit }); } catch (e) { assert.ok(e instanceof RangeError); }
  }
  assert.throws(() => createEdgeAccumulator(levels, { observe: 'x' }), /observe/);
  try { createEdgeAccumulator(levels, { observe: 'x' }); } catch (e) { assert.ok(e instanceof TypeError); }
});

// Run standalone with Node, or import into any harness runner.
if (typeof process !== 'undefined' && process.argv[1]?.endsWith('/measure-edges.test.js')) {
  const { fail } = await run(console.log);
  process.exitCode = fail ? 1 : 0;
}

test('Crossing-only retention shares detectors and emits the same finite events across chunks', () => {
  const samples = square(40, [3, 5, 9, 11, 15, 17, 21, 23]);
  const expected = analyze(samples);
  const levels = createLevelAccumulator();
  levels.push(samples);
  let bytes = 0;
  const events = {};
  const edges = createEdgeAccumulator(levels.result(), {
    retainEvents: false, retainCrossings: true, account: (n) => { bytes += n; },
    onEvent: (name, value, start, end) => {
      assert.ok(Number.isFinite(value));
      (events[name] ??= []).push({ value, start, end });
    },
  });
  for (let i = 0; i < samples.length; i += 7) edges.push(samples.subarray(i, i + 7));
  const result = edges.result();
  assert.deepEqual(result.crossings, expected.crossings);
  assert.deepEqual(result.coverage, expected.coverage);
  assert.deepEqual(result.referencePeriods, expected.referencePeriods);
  assert.deepEqual(result.parameters.period.events, []);
  assert.deepEqual(result.parameters.width.events, []);
  for (const [name, el] of Object.entries(events)) assert.deepEqual(el, expected.parameters[name].events);
  assert.deepEqual(measureEdgePair(result, result), measureEdgePair(expected, expected));
  assert.equal(bytes, 88 * result.crossings.standard.length + 112 * result.parameters.period.count);
  const other = createEdgeAccumulator(levels.result(), { retainEvents: false, retainCrossings: true,
    atLevel: { level: { value: 30 } }, account: (n) => { bytes += n; } });
  const before = bytes;
  other.push(samples);
  const custom = other.result();
  assert.equal(bytes - before, before + 88 * custom.crossings.atLevel.length);
});
