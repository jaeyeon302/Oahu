import { test, assert } from './harness.js';
import { createEdgeAccumulator, createLevelAccumulator, measureEdgePair } from '../js/measure-edges.js';
import { formatDegrees, pairSummary, pairSummaryCache, segmentPairs, timeSource } from '../js/measure-pairs.js';

function analyze(values, options = {}) {
  const levels = createLevelAccumulator();
  levels.push(values);
  const edges = createEdgeAccumulator(levels.result(), options);
  edges.push(values);
  return edges.result();
}

function pulses(times, { t0 = 0, dt = 1 / 16, span = 24, width = 2 } = {}) {
  const values = Float64Array.from({ length: Math.round(span / dt) + 1 }, (_, i) => {
    const t = t0 + i * dt;
    const distance = Math.max(-1, ...times.map((start) => Math.min(t - start, start + width - t)));
    return Math.max(-1, Math.min(1, 8 * distance));
  });
  return analyze(values, { t0, dt, retainEvents: false, retainCrossings: true });
}

const summarize = (param, as, bs, profile = 'hdo', warning = null) => {
  const result = (sources) => ({ segments: sources.flatMap((edges, segment) => edges ? [{ segment, edges }] : []) });
  const pairs = as.map((_, i) => [i, i]);
  return pairSummary({ param }, { pairs, warning }, result(as), result(bs), profile);
};

test('Pair measurements use each grid and the selected skew profile', () => {
  const a = pulses([-1, 3, 7], { t0: -3, dt: 1 / 16 });
  const b = pulses([0, 4, 8], { t0: -3, dt: 1 / 40 });
  assert.close(summarize('phase', [a], [b]).value, 90);
  assert.close(summarize('skew', [a], [b]).value, -1);
  assert.close(summarize('skew', [a], [b], 'wavesurfer').value, 1);
  assert.equal(summarize('skew', [a], [a], 'wavesurfer').value, 0);
  assert.equal(formatDegrees(90), '90.00 °');
  assert.equal(formatDegrees(-0), '0.00 °');
});

test('Sequence pairing verifies acquisition stamps or uses an explicit matching override', () => {
  const seq = (times) => ({ segmentCount: times.length, segments: times.map((triggerTime) => ({ triggerTime })) });
  const a = seq([0, 1, 2]), pairs = [[0, 0], [1, 1], [2, 2]];
  assert.deepEqual(segmentPairs(a, seq([0, 1, 2])), { pairs, warning: null });
  for (const b of [seq([0, 1, 3]), seq([0, 0, 0]), seq([0, 2, 1]), seq([0, 1, Infinity]), seq([0])]) {
    assert.equal(segmentPairs(a, b).status, 'unpaired-segments');
  }
  assert.deepEqual(segmentPairs(a, seq([0, 0, 0]), { sameSource: true }).pairs, pairs);
  assert.deepEqual(segmentPairs(a, seq([0, 1, 3]), { pairing: 'byIndex' }).pairs, pairs);
  assert.equal(segmentPairs(seq([0]), a, { pairing: 'byIndex' }).status, 'unpaired-segments');
  const single = (seconds) => ({ segmentCount: 1, header: { TRIGGER_TIME: { seconds } } });
  assert.equal(segmentPairs(single(0), single(0)).warning, null);
  assert.equal(segmentPairs(single(0), single(7)).warning, 'trigger-differs');
  assert.equal(segmentPairs(single(0), seq([0])).warning, null);
});

test('Time-domain detection excludes histograms even when their bins are in seconds', () => {
  const src = { unit: 'S', src: 'F1', h: { header: {} } };
  assert.equal(timeSource(src, {}), true);
  assert.equal(timeSource({ ...src, unit: 'Hz' }, {}), false);
  assert.equal(timeSource({ ...src, h: { header: { RECORD_TYPE_NAME: 'histogram' } } }, {}), false);
  assert.equal(timeSource(src, { mathOp: () => 'histogram' }), false);
  assert.equal(timeSource(src, { fcDomain: () => 'other' }), false);
});

test('Pair statistics merge all events but use the last acquisition for value', () => {
  const a = pulses([4, 14]), b = pulses([5, 15]), c = pulses([4]), d = pulses([6]);
  const r = summarize('skew', [a, c], [b, d]);
  assert.close(r.value, -2);
  assert.close(r.mean, -4 / 3);
  assert.close(r.min, -2);
  assert.close(r.max, -1);
  assert.close(r.sdev, Math.sqrt(2 / 9));
  assert.equal(r.count, 3);
  assert.equal(summarize('skew', [c], [d]).sdev, null);
  const empty = summarize('skew', [a, c], [b, null]);
  assert.equal(empty.value, null);
  assert.equal(empty.count, 2);
  assert.equal(empty.status, 'last-segment-empty');
  const noData = analyze(Float64Array.of(NaN, NaN), { retainCrossings: true });
  assert.equal(summarize('skew', [noData, c], [noData, d]).status, 'ok');
  assert.equal(summarize('skew', [a], [pulses([104], { t0: 100 })]).status, 'no-overlap');
});

test('A trigger mismatch remains visible when the computed pair also has partial data', () => {
  const a = pulses([4, 14]), b = pulses([5, 15]);
  a.levels.flags.push('partial-data');
  assert.equal(summarize('skew', [a], [b]).status, 'partial-data');
  const result = summarize('skew', [a], [b], 'hdo', 'trigger-differs');
  assert.equal(result.value, -1);
  assert.equal(result.status, 'trigger-differs');
});

test('Phase wraps a large finite separation before converting to degrees', () => {
  const edge = (time) => ({ time, slope: 'rising' });
  const source = (times, referencePeriods = []) => ({
    profile: 'hdo', aggregation: 'last', levels: { finite: 2, flags: [] },
    coverage: [{ start: -1e308, end: 3 }], crossings: { standard: times.map(edge) }, referencePeriods,
  });
  const a = source([-1e308]);
  const b = source([0, 3], [{ start: 0, end: 3, value: 3 }]);
  const { phase } = measureEdgePair(a, b, { param: 'phase' });
  assert.equal(phase.count, 1);
  assert.equal(phase.value, -120);
});

test('Setup and hold use strict clock-relative matches and dt@lv uses the nearest edge', () => {
  const a = pulses([10, 20]), b = pulses([8, 19]);
  const matches = measureEdgePair(a, b);
  assert.deepEqual(matches.setup.events.map(({ value }) => value), [2, 1]);
  assert.deepEqual(matches.hold.events.map(({ value }) => value), [9]);
  const dt = summarize('dtimeAtLevel', [pulses([0, 10], { t0: -1 })], [pulses([3, 12], { t0: -1 })]);
  assert.equal(dt.value, 2);
  assert.equal(dt.mean, 2.5);
});

test('Pair summary memoization keys each result pair and parameter settings', () => {
  let calls = 0;
  const summary = pairSummaryCache(() => ++calls), a = {}, b = {}, input = { pairs: [[0, 0]] };
  assert.equal(summary({ param: 'skew' }, input, a, b, 'hdo'), 1);
  assert.equal(summary({ param: 'skew' }, input, a, b, 'hdo'), 1);
  assert.equal(summary({ param: 'skew' }, input, a, b, 'wavesurfer'), 2);
  assert.equal(summary({ param: 'phase' }, input, a, b, 'hdo'), 3);
  assert.equal(summary({ param: 'skew' }, input, a, {}, 'hdo'), 4);
});
