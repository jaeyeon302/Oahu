import { eventRecipeFromColumn } from '../js/measure-params.js';
import { test, assert } from './harness.js';
import { createEventSink, eventInfoText, histogramRange, resolveEventParams, MAX_TREND } from '../js/fc-events.js';
import { histogramChunk } from '../js/functions.js';

test('Trend keeps the last N finite values, in order, and pads the rest with gaps', () => {
  for (const [size, expected, kind] of [[3, [3, 4, 5], 'truncated'], [7, [1, 2, 3, 4, 5, NaN, NaN], 'short']]) {
    const sink = createEventSink('trend', { values: size });
    for (const v of [1, 2, NaN, 3, 4, 5, Infinity]) sink.event(v);
    const { values, info } = sink.result();
    expected.forEach((v, i) => assert.equal(values[i], v));
    assert.deepEqual(info, { kind, total: 5, shown: Math.min(5, size) });
  }
});

test('Event histogram batches match the sample kernel, cap events and include the upper edge', () => {
  const opts = { min: 0, max: 2, bins: 2, maxEvents: 4097 };
  const events = Array.from({ length: 4100 }, (_, i) => [-1, 0, NaN, 1, 2, 3][i % 6]);
  events.push(...Array(1000).fill(2));
  const sink = createEventSink('histogram', opts);
  for (const v of events) sink.event(v);
  const actual = sink.result(), expected = histogramChunk(events, opts);
  assert.deepEqual([...actual.values], [...expected.values]);
  assert.equal(actual.info.total, 4097);
  assert.ok(actual.info.under > 0 && actual.info.over > 0);
  assert.deepEqual(sink.result().info, actual.info);
  assert.deepEqual(histogramRange(2, 5), { min: 2, max: 5 });
  const constant = histogramRange(3, 3);
  assert.equal(constant.bins, 1);
  assert.close(constant.max - constant.min, 0.006);
});

test('Track interpolates only within each segment and ignores invalid or non-increasing events', () => {
  const sink = createEventSink('track', {}, { dt: 1, count: 10, segments: [
    { count: 5, first: 0, t0: 0 }, { count: 5, first: 5, t0: 0 },
  ] });
  sink.segment(0);
  sink.event(10, 1);
  sink.event(100, 1);
  sink.event(30, 3);
  sink.event(NaN, 4);
  sink.segment(1);
  sink.event(30, 1.5);
  const { values, info } = sink.result();
  [NaN, 10, 20, 30, NaN, NaN, NaN, NaN, NaN, NaN].forEach((v, i) => assert.equal(values[i], v));
  assert.deepEqual(info, { kind: 'track', total: 3 });
});

test('Track only writes points on or between events, even very close to a grid point', () => {
  const sink = createEventSink('track', {}, { t0: 0, dt: 1, count: 5 });
  sink.event(10, 1 + 1e-10);
  sink.event(30, 3 - 1e-10);
  const track = sink.result().values;
  [0, 1, 3, 4].forEach((i) => assert.equal(track[i], NaN));
  assert.equal(track[2], 20);

  const single = createEventSink('track', {}, { t0: 0, dt: 1, count: 1 });
  single.event(-Infinity, 0);
  single.event(12, 1e-10);
  assert.equal(single.result().values[0], NaN);
  const exact = createEventSink('track', {}, { t0: 0, dt: 1, count: 1 });
  exact.event(12, 0);
  assert.equal(exact.result().values[0], 12);
});

test('Resolver matches the event catalog and counts only finite segment values', async () => {
  const result = { segments: [1, 4, NaN].map((value) => ({
    measurements: { values: { max: value, min: value - 1 } },
    edges: { parameters: {
      top: { min: 2, max: 2, count: 1 },
      periodAtLevel: { min: 3, max: 5, count: MAX_TREND },
    } },
  })) };
  const resolve = (op, params, check = () => {}) => resolveEventParams({ op, params, sources: ['C1'] }, (spec) => {
    check(spec);
    return result;
  });
  assert.equal((await resolve('trend', { param: 'max' }, ({ edges }) => assert.equal(edges, false))).params.values, 2);
  const gate = await resolve('histogram', { mode: 'measurement', param: 'top' });
  assert.equal(gate.params.bins, 1);
  assert.close(gate.params.min, 1.998);
  const trend = await resolve('trend', { param: 'periodAtLevel', level: 70, slope: 'falling', tStart: 2, tEnd: 8 },
    ({ edges, window }) => {
      assert.equal(edges.retainEvents, false);
      assert.equal(edges.atLevel.level.value, 70);
      assert.equal(edges.atLevel.slope, 'falling');
      assert.deepEqual(window, { tStart: 2, tEnd: 8 });
    });
  assert.equal(trend.params.values, MAX_TREND);
  const samples = await resolve('histogram', { bins: 3, min: -2 });
  assert.deepEqual(samples.params, { bins: 3, min: -2, max: 4 });
  await assert.rejects(() => resolveEventParams({ op: 'trend', sources: ['C1'] }, () => ({ segments: [] })), /fc.events.none/);
  const track = { op: 'track', params: { param: 'period' }, sources: ['C1'] };
  assert.equal(await resolveEventParams(track, () => { throw new Error('unexpected read'); }), track);
});

test('Event info localizes a short or truncated trend and out-of-bin events', () => {
  const t = (key, vars) => [key, vars];
  assert.deepEqual(eventInfoText({ kind: 'truncated', shown: 1, total: 3 }, t), ['fc.events.truncated', { shown: 1, total: 3 }]);
  assert.deepEqual(eventInfoText({ kind: 'short', total: 3 }, t), ['fc.events.short', { total: 3 }]);
  assert.deepEqual(eventInfoText({ kind: 'histogram', under: 2, over: 1 }, t), ['fc.events.outside', { count: 3 }]);
  assert.equal(eventInfoText({ kind: 'histogram', under: 0, over: 0 }, t), null);
});

test('Table event recipes snapshot the selected parameter, rules and level over the full record', () => {
  const col = { param: 'periodAtLevel', range: { mode: 'fixed', tStart: 1, tEnd: 4 } };
  assert.deepEqual(eventRecipeFromColumn({ op: 'histogram', col, source: 'Zc1', profile: 'wavesurfer', level: 70 }),
    { op: 'histogram', sources: ['Zc1'], params: {
      param: 'periodAtLevel', profile: 'wavesurfer', mode: 'measurement', bins: 64,
      level: 70, levelUnit: 'percent', slope: 'auto', hysteresis: 0,
    } });
});
