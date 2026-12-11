import { assert, test } from './harness.js';
import { alignedSeries, timeSpan, xyPairs } from '../js/align.js';
import { createRunner } from '../js/compute-jobs.js';
import { datChunks } from '../js/export.js';
import { buildPyramid, columnEnvelope, PyramidBuilder, pyramidBytes } from '../js/lod.js';
import { headerVerticalFrame, topLevelFrame, valueAt } from '../js/scope.js';
import { OverlayBuilder, overlayBytes, overlayLayout, overlayPyramid } from '../js/segments.js';
import { createFloatTraceBuilder, planLoad } from '../js/trace-store.js';
import { drawTrace, traceExtent } from '../js/view.js';

function exact(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) assert.equal(actual[i], expected[i], `sample ${i}`);
}

function floatTrace(samples, meta = {}, split = samples.length) {
  const builder = createFloatTraceBuilder({ count: samples.length, dt: 1, t0: 0, vUnit: 'V', ...meta });
  builder.push(samples.subarray(0, split));
  builder.push(samples.subarray(split), split);
  return builder.finish();
}

test('float pyramid: streamed extrema match direct min/max at every kept level', () => {
  for (const Type of [Float32Array, Float64Array]) {
    const raw = Type.from({ length: 173 }, (_, i) =>
      i < 64 || i >= 168 || i % 5 === 0 ? NaN : Math.sin(i) * 1e10 + 0.125);
    for (const keepFrom of [1, 2]) {
      const options = { keepFrom, topPairs: 1 };
      const builder = new PyramidBuilder(raw.length, { ...options, ArrayType: Type });
      for (let i = 0; i < raw.length; i += 7) builder.push(raw.subarray(i, i + 7));
      const pyr = builder.finish().result();
      const whole = buildPyramid(raw, options);
      for (let k = pyr.keepFrom; k <= pyr.levelCount; k++) {
        const level = pyr.levels[k];
        assert.ok(level instanceof Type);
        const block = pyr.factor ** k;
        for (let p = 0; p < level.length / 2; p++) {
          const finite = raw.subarray(p * block, (p + 1) * block).filter(Number.isFinite);
          assert.equal(level[2 * p], Math.min(...finite));
          assert.equal(level[2 * p + 1], Math.max(...finite));
        }
        exact(level, whole.levels[k]);
      }
    }
    const envelope = columnEnvelope(buildPyramid(raw), 1, 0, 80, 5);
    assert.ok(envelope instanceof Type);
    exact(envelope.subarray(0, 8), [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity]);
    assert.ok(envelope[8] < envelope[9]);
  }
});

test('float trace: contiguous blocks preserve width, NaNs and cross-block reads', () => {
  const builder = createFloatTraceBuilder({ name: 'Fc1', count: 5, dt: 0.25, t0: -1, hUnit: 'Hz', vUnit: 'V' });
  const first = new Float32Array([1.125, NaN]);
  assert.throws(() => builder.push(first, 1), /expected a block/);
  builder.push(first);
  assert.throws(() => builder.finish(), /got 2 of 5/);
  assert.throws(() => builder.push(new Float64Array(3)), /one float sample type/);
  assert.throws(() => builder.push(new Float32Array(4)), /expected a block/);
  builder.push(new Float32Array([0.25, -3.75, 4.5]), 2);
  const d = builder.finish();
  assert.equal(d, builder.finish());
  assert.throws(() => builder.push(new Float32Array()), /already finished/);
  assert.deepEqual(
    [d.name, d.count, d.dt, d.t0, d.vUnit, d.hUnit, d.gain, d.offset, d.header, d.resident, d.rawTiles, d.sampleBytes],
    ['Fc1', 5, 0.25, -1, 'V', 'Hz', 1, 0, null, true, null, 4]);
  assert.equal(d.rawRange(0, 1).buffer, first.buffer);
  assert.ok(d.rawRange(1, 4) instanceof Float32Array);
  exact(d.rawRange(1, 4), [NaN, 0.25, -3.75]);
  assert.equal(d.rawRange(5, 5).length, 0);
  assert.throws(() => d.rawRange(0, 6), /outside the record/);
});

test('float trace: compute output blocks feed a variable-length sequence with independent starts', async () => {
  const input = new Float64Array([1.5, NaN, -2.25, 4.5, -5, 7.5]);
  const parts = [{ first: 0, count: 4, t0: 4 }, { first: 4, count: 2, t0: 0 }];
  const meta = { count: input.length, dt: 1, t0: 4, segments: parts, hUnit: 's', vUnit: 'V' };
  const builder = createFloatTraceBuilder(meta);
  const runner = createRunner({ block: 3,
    readSource: () => ({ ...meta, read: (first, count) => input.subarray(first, first + count) }) });
  const result = await runner.submit({ id: 'fc', generation: 1, kind: 'fc',
    spec: { definition: { name: 'Fc1', op: 'invert', sources: ['C1'], params: {} } },
  }, { onBlock: (block) => builder.push(block.values, block.first) });
  assert.deepEqual(result.segments, parts);
  const d = builder.finish();
  exact(d.rawRange(0, 6), [-1.5, NaN, 2.25, -4.5, 5, -7.5]);
  assert.deepEqual(traceExtent(d), { tStart: 0, tEnd: 8 });
  assert.deepEqual(timeSpan(d, 1), { tStart: 0, tEnd: 1 });
  assert.equal(valueAt(d, 1), -7.5);
  assert.equal(valueAt(d, 3), null);
  assert.equal(valueAt(d, 5), null);
  exact(d.overlay.levels[0], [5, 5, -7.5, -7.5, Infinity, -Infinity, Infinity, -Infinity,
    -1.5, -1.5, Infinity, -Infinity, 2.25, 2.25, -4.5, -4.5]);

  const draws = [];
  const renderer = { paneColumns: () => 80, drawRaw(rect, xs, raw, n) {
    draws.push({ xs: xs.slice(0, n), raw });
  } };
  drawTrace(renderer, {}, d, traceExtent(d), { center: 0, perDiv: 2 }, []);
  assert.equal(draws.length, 2);
  exact(draws[0].xs, [0.5, 0.625, 0.75, 0.875]);
  exact(draws[0].raw, [-1.5, NaN, 2.25, -4.5]);
  exact(draws[1].xs, [0, 0.125]);
  exact(draws[1].raw, [5, -7.5]);

  const layout = overlayLayout(d.segments, d.dt, { factor: 2, maxPairs: 2 });
  const overlay = new OverlayBuilder(d.segments, layout, Float64Array);
  overlay.push(input.subarray(0, 5), 0);
  overlay.push(input.subarray(5), 5);
  exact(overlayPyramid(overlay.finish()).levels[layout.base], [-5, 7.5, -2.25, 4.5]);
  assert.equal([...datChunks(d)].join(''), '4 -1.5\r\n5 NaN\r\n6 2.25\r\n7 -4.5\r\n0 5\r\n1 -7.5\r\n');
});

test('float trace: zoomed-out sequence uses its float overlay and leaves empty columns', () => {
  const segments = Array.from({ length: 65 }, (_, i) => ({ first: 3 * i, count: 3, t0: 0 }));
  const raw = Float32Array.from({ length: 3 * segments.length }, (_, i) =>
    i % 3 === 1 ? NaN : i % 3 ? i / 2 : -i / 2);
  const d = floatTrace(raw, { segments }, 13);
  let draws = 0;
  const renderer = { paneColumns: () => 3, drawEnvelope(rect, env, cols) {
    draws++;
    assert.ok(env instanceof Float32Array);
    assert.equal(cols, 3);
    exact(env.subarray(0, 2 * cols), [-96, -0, Infinity, -Infinity, 1, 97]);
  } };
  drawTrace(renderer, {}, d, traceExtent(d), { center: 0, perDiv: 20 }, []);
  assert.equal(draws, 1);
});

test('float trace: zoomed-out single sweep reaches the renderer with full-width extrema', () => {
  const raw = Float64Array.from({ length: 64 }, (_, i) => i < 16 ? NaN : 40000.125 + i / 8);
  const d = floatTrace(raw, {}, 27);
  let draws = 0;
  const renderer = { paneColumns: () => 4, drawEnvelope(rect, env, cols) {
    draws++;
    assert.ok(env instanceof Float64Array);
    assert.equal(cols, 4);
    exact(env.subarray(0, 8), [Infinity, -Infinity, raw[16], raw[31], raw[32], raw[47], raw[48], raw[63]]);
  } };
  drawTrace(renderer, {}, d, traceExtent(d), { center: 40000, perDiv: 2 }, []);
  assert.equal(draws, 1);
});

test('float framing: physical extrema, constants and all-gap or empty records', () => {
  const d = floatTrace(new Float64Array([NaN, 100000.25, 200000.75, NaN]), {}, 2);
  const frame = { center: 150000.5, perDiv: 20000 };
  assert.deepEqual(topLevelFrame(d), frame);
  assert.deepEqual(headerVerticalFrame(d), frame);
  assert.equal(headerVerticalFrame(floatTrace(new Float32Array([NaN, -0.125, -0.125]))).center, -0.125);
  const blank = headerVerticalFrame(floatTrace(new Float32Array([NaN, NaN])));
  assert.equal(blank.center, 0);
  assert.ok(Number.isFinite(blank.perDiv) && blank.perDiv > 0);
  const empty = createFloatTraceBuilder({ count: 0, dt: 1, t0: null }).finish();
  assert.deepEqual(headerVerticalFrame(empty), blank);
});

test('float read-outs and alignment: gaps propagate only when sampled or touched by interpolation', () => {
  const d = floatTrace(new Float64Array([1.25, NaN, 2.75, 3.25]), {}, 2);
  assert.equal(valueAt(d, -1), null);
  assert.equal(valueAt(d, 0.49), 1.25);
  assert.equal(valueAt(d, 0.51), null);
  assert.equal(valueAt(d, 1), null);
  assert.equal(valueAt(d, 1.51), 2.75);
  const master = floatTrace(new Float32Array(7), { dt: 0.5 });
  const other = floatTrace(new Float32Array([2.125, 2, 1.875, 1.75]));
  const win = { tStart: 0, tEnd: 3 };
  const xy = xyPairs(master, d, win, 9);
  assert.equal(xy.approximate, false);
  exact(xy.ys, [1.25, NaN, NaN, NaN, 2.75, 3, 3.25]);
  const xyz = alignedSeries(master, [d, other], win, 9);
  exact(xyz.values[1], xy.ys);
  exact(xyz.values[2], [2.125, 2.0625, 2, 1.9375, 1.875, 1.8125, 1.75]);
});

test('float alignment: widely spaced output does not copy the full input range', () => {
  const raw = Float64Array.from({ length: 200001 }, (_, i) => (i - 100000) / 8);
  raw[100000] = NaN;
  const d = floatTrace(raw, {}, 40000);
  const reads = [];
  const trace = { ...d, rawRange(a, b) { reads.push(b - a); return d.rawRange(a, b); } };
  const series = alignedSeries(trace, [], { tStart: 0, tEnd: 200000 }, 2);
  assert.deepEqual([...series.t], [0, 100001]);
  exact(series.values[0], [-12500, 0.125]);
  assert.equal(reads.length, 2);
  assert.ok(reads.every((length) => length <= 65536));
});

test('float DAT: nine significant digits, NaN spelling, signed zero and bounded whole-line chunks', () => {
  const d = floatTrace(new Float64Array([1.23456789123, NaN, -4.56789123456e-8, -0]), {}, 1);
  assert.deepEqual([...datChunks(d, { subformat: 'amplitude', linesPerChunk: 2 })],
    ['1.23456789\r\nNaN\r\n', '-4.56789123e-08\r\n-0\r\n']);
  assert.deepEqual([...datChunks(d, { first: 1, count: 2, ampPrecision: 3 })],
    ['1 NaN\r\n2 -4.57e-08\r\n']);
  assert.deepEqual([...datChunks(floatTrace(new Float32Array([0.1])), { subformat: 'amplitude' })],
    ['0.100000001\r\n']);
  const tinyStep = floatTrace(new Float64Array([5, 6]), { dt: 1e-50 });
  assert.deepEqual([...datChunks(tinyStep)], ['0 5\r\n1e-50 6\r\n']);
});

test('float memory planning counts raw samples, pair values and sequence overlays by width', () => {
  for (const bytes of [4, 8]) {
    const count = 64;
    const raw = count * bytes;
    const pyramid = 2 * bytes * (8 + 1);
    const overlay = overlayBytes({ length: 32, base: 0, factor: 8 }, bytes);
    assert.equal(overlay, 2 * bytes * (32 + 4 + 1));
    assert.equal(pyramidBytes(count, 1, 8, bytes), pyramid);
    assert.deepEqual(planLoad(raw, 17, 17 + raw + pyramid + overlay, bytes, overlay),
      { keepFrom: 1, keepRaw: true, pyramid: pyramid + overlay, raw, overBudget: false });
    assert.deepEqual(planLoad(raw, 17, 17 + raw + pyramid + overlay - 1, bytes, overlay),
      { keepFrom: 1, keepRaw: false, pyramid: pyramid + overlay, raw: 0, overBudget: false });
    assert.equal(planLoad(raw, 0, pyramid - 1, bytes).keepFrom, 2);
  }
});
