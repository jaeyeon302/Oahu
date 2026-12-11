import { assert, test } from './harness.js';
import {
  alignChunks, averageSweep, combineUnits, complexMagnitude, correlateChunk, derivativeChunk,
  deskew, extremaSweep, filterChunk, histogramChunk, integralChunk, interpolateChunk, measureChunk,
  phaseShift, pointwise, resultUnit, sameUnits, selectSegment, sparseChunk, trackChunk, trendChunk,
  zoomSegment,
} from '../js/functions.js';

function samplesEqual(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    if (Number.isNaN(expected[i])) assert.equal(actual[i], NaN, `sample ${i}`);
    else assert.close(actual[i], expected[i], 1e-12, `sample ${i}`);
  }
}

const trace = (samples, fields) => ({ samples, dt: 1, t0: 0, ...fields });

test('Fc pointwise arithmetic preserves source order and input buffers', () => {
  const a = new Float64Array([-2, 0, 3]);
  const b = new Float64Array([4, 5, -2]);
  samplesEqual(pointwise('sum', a, b), [2, 5, 1]);
  samplesEqual(pointwise('difference', a, b), [-6, -5, 5]);
  samplesEqual(pointwise('product', a, b), [-8, 0, -6]);
  samplesEqual(pointwise('ratio', a, b), [-0.5, 0, -1.5]);
  samplesEqual(pointwise('invert', a), [2, 0, -3]);
  samplesEqual(pointwise('absolute', a), [2, 0, 3]);
  samplesEqual(pointwise('square', a), [4, 0, 9]);
  samplesEqual(pointwise('sqrt', a), [NaN, 0, Math.sqrt(3)]);
  samplesEqual(pointwise('reciprocal', a), [-0.5, NaN, 1 / 3]);
  samplesEqual(pointwise('rescale', a, null, { multiplier: 2, adder: 1 }), [-3, 1, 7]);
  samplesEqual(a, [-2, 0, 3]);
  samplesEqual(b, [4, 5, -2]);
});

test('Fc pointwise domains, gaps and overflow', () => {
  samplesEqual(pointwise('exp', [0, 1, 1000, -Infinity]), [1, Math.E, NaN, NaN]);
  samplesEqual(pointwise('exp10', [-1, 0, 2]), [0.1, 1, 100]);
  samplesEqual(pointwise('ln', [-1, 0, 1, Math.E]), [NaN, NaN, 0, 1]);
  samplesEqual(pointwise('log10', [0.01, 100]), [-2, 2]);
  samplesEqual(pointwise('ratio', [4, 0, 4], [0, 0, Infinity]), [NaN, NaN, NaN]);
  assert.throws(() => pointwise('sum', [1], []), /lengths/);
  assert.throws(() => pointwise('constructor', [1]), /unknown/);
});

test('Fc unit algebra cancels, preserves scales and parses LeCroy notation', () => {
  assert.equal(resultUnit('product', 'V', 'A'), 'V·A');
  assert.equal(resultUnit('ratio', 'V', 'V'), '');
  assert.equal(resultUnit('derivative', 'V', '', { horizontal: 'S' }), 'V/s');
  assert.equal(resultUnit('integral', 'V'), 'V·s');
  assert.equal(resultUnit('sqrt', 'V2'), 'V');
  assert.equal(resultUnit('sqrt', 'V'), 'V^0.5');
  assert.equal(resultUnit('square', 'V^0.5'), 'V');
  assert.equal(resultUnit('reciprocal', 'V·A'), '1/(V·A)');
  assert.equal(combineUnits('V/(A·S)', 'A·s'), 'V');
  assert.equal(combineUnits('V^2.A', 'V', -1), 'V·A');
  assert.ok(sameUnits('V:/S', 'V/s'));
  assert.ok(sameUnits('s·V', 'V.s'));
  assert.equal(resultUnit('rescale', 'V', '', { override: 'PAL' }), 'PAL');
  assert.equal(resultUnit('exp', '1'), '');
  assert.throws(() => resultUnit('ln', 'V'), /dimensionless/);
  assert.throws(() => resultUnit('sum', 'mV', 'V'), /units/);
  assert.throws(() => combineUnits('V/', 's'), /missing/);
});

test('Fc aligns unequal lengths, intervals and offsets to Source1', () => {
  const a = trace([0, 10, 20, 30]);
  const b = trace([10, 30], { t0: 0.5, dt: 2 });
  const aligned = alignChunks(a, b);
  assert.equal(aligned.count, 2);
  assert.equal(aligned.t0, 1);
  assert.equal(aligned.dt, 1);
  assert.equal(aligned.first, 1);
  assert.equal(aligned.source2Resampled, true);
  samplesEqual(aligned.left, [10, 20]);
  samplesEqual(aligned.right, [15, 25]);
  samplesEqual(pointwise('sum', aligned.left, aligned.right), [25, 45]);
});

test('Fc alignment includes exact endpoints and handles empty and incompatible grids', () => {
  const a = trace([NaN, 3, 4]);
  const b = trace([7, 8], { t0: 1 });
  const coincident = alignChunks(a, b);
  samplesEqual(coincident.left, [3, 4]);
  assert.equal(coincident.source2Resampled, false);
  samplesEqual(alignChunks(a, b, { tStart: 2, tEnd: 2 }).right, [8]);
  assert.equal(alignChunks(a, b, { tStart: 1.1, tEnd: 1.9 }).t0, null);
  const disjoint = alignChunks(a, trace([9], { t0: 3 }));
  assert.equal(disjoint.count, 0);
  assert.equal(disjoint.source2Resampled, false);
  assert.equal(alignChunks(a, trace([])).count, 0);
  assert.throws(() => alignChunks(a, trace([1], { hUnit: 'Hz' })), /horizontal units/);
  assert.throws(() => alignChunks(a, trace([1, 2], { t0: 1e20, dt: 1 })), /distinguishable/);
});

test('Fc alignment preserves grid origin across chunk boundaries and uses each segment offset', () => {
  const a = trace([1, 2, 3], { t0: -0.1, dt: 0.1, first: 3 });
  const b = trace([4, 5, 6], { t0: -0.1, dt: 0.1, first: 3, hUnit: 'S' });
  assert.equal(alignChunks(a, b).t0, -0.1 + 3 * 0.1);
  samplesEqual(alignChunks(a, b).right, [4, 5, 6]);

  const segmentsA = [trace([1, 2], { t0: 5 }), trace([3, 4], { t0: -1 })];
  const segmentsB = [trace([9, 8], { t0: 6 }), trace([7, 6], { t0: -2 })];
  assert.equal(alignChunks(selectSegment(segmentsA, 0), selectSegment(segmentsB, 0)).t0, 6);
  assert.equal(alignChunks(selectSegment(segmentsA, 1), selectSegment(segmentsB, 1)).t0, -1);
  assert.throws(() => selectSegment(segmentsA, 2), /segment/);
});

test('Fc calculus carries state across chunks and restarts at segment boundaries', () => {
  const d = derivativeChunk([1], 0.5);
  samplesEqual(d.values, []);
  samplesEqual(derivativeChunk([3, 5], 0.5, d.state).values, [4, 4]);
  samplesEqual(derivativeChunk([100, 101], 0.5).values, [2]);
  samplesEqual(derivativeChunk([1, 3, 5], 0.5).values, [4, 4]);
  samplesEqual(derivativeChunk([], 0.5, d.state).values, []);

  const i = integralChunk([1, 3], 0.5);
  samplesEqual(i.values, [0, 1]);
  samplesEqual(integralChunk([5], 0.5, {}, i.state).values, [3]);
  samplesEqual(integralChunk([5, 7], 0.5).values, [0, 3]);
  samplesEqual(integralChunk([1, 3, 5], 0.5, { printedFormula: true }).values, [0, 2, 6]);
  const printed = integralChunk([1, 3], 0.5, { printedFormula: true });
  samplesEqual(printed.values, [0, 2]);
  samplesEqual(integralChunk([5], 0.5, { printedFormula: true }, printed.state).values, [6]);
  samplesEqual(integralChunk([1, 3, 5], 0.5, { multiplier: 2, adder: 3 }).values, [0, 3.5, 9]);
  samplesEqual(integralChunk([1, NaN, 3, 5], 0.5).values, [0, NaN, 0, 2]);
});

test('Fc FIR and IIR carry state without mutating prior chunks', () => {
  const fir = { b: [0.5, 0.5] };
  const iir = { b: [2], a: [2, -1] };
  samplesEqual(filterChunk([2, 0, 0], fir).values, [1, 1, 0]);
  samplesEqual(filterChunk([2, 0, 0], iir).values, [2, 1, 0.5]);
  const first = filterChunk([2], iir);
  samplesEqual(filterChunk([0, 0], iir, first.state).values, [1, 0.5]);
  samplesEqual(first.state, [1]);
  samplesEqual(filterChunk([NaN, 1], iir, first.state).values, [NaN, 1]);
  assert.throws(() => filterChunk([0], { a: [0], b: [1] }), /coefficients/);
});

test('Fc identity IIR passes huge samples through and carries zero state across gaps', () => {
  const settings = { b: [1, 2, -3, 0], a: [1, 2, -3] };
  const first = filterChunk([1e308, 0, -1e308], settings);
  assert.deepEqual([...first.values], [1e308, 0, -1e308]);
  assert.deepEqual([...first.state], [0, 0, 0]);
  const next = filterChunk([NaN, 3, -0], settings, first.state);
  samplesEqual(next.values, [NaN, 3, 0]);
  assert.equal(next.values[2], -0);
  assert.deepEqual([...next.state], [0, 0, 0]);
  samplesEqual(filterChunk([4, 5], settings, [1, 0, 0]).values, [5, 3]);
});

test('Fc summed, continuous and extrema use only supplied sweeps', () => {
  const sweeps = [[2, 9], [4, 5], [8, 1]];
  const summed = sweeps.reduce((state, xs) => averageSweep(xs, { sweeps: 2 }, state), null);
  const continuous = sweeps.reduce((state, xs) => averageSweep(xs, { sweeps: 2, mode: 'continuous' }, state), null);
  const envelope = sweeps.reduce((state, xs) => extremaSweep(xs, { sweeps: 3 }, state), null);
  assert.equal(summed.count, 2);
  assert.equal(continuous.count, 3);
  samplesEqual(summed.values, [3, 7]);
  samplesEqual(continuous.values, [14 / 3, 5]);
  samplesEqual(envelope.low, [2, 1]);
  samplesEqual(envelope.high, [8, 9]);
});

test('Fc histogram includes the right edge and measures underflow and overflow', () => {
  const settings = { min: 0, max: 2, bins: 2, maxEvents: 6 };
  const a = histogramChunk([-1, 0, 1, NaN], settings);
  const b = histogramChunk([1, 2, 3, 0], settings, a);
  samplesEqual(a.values, [1, 1]);
  samplesEqual(b.values, [1, 3]);
  assert.equal(b.events, 6);
  assert.equal(b.under, 1);
  assert.equal(b.over, 1);
  assert.equal(b.t0, 0.5);
  assert.equal(b.dt, 1);
});

test('Fc saved-segment measurements, Trend and Track', () => {
  const first = measureChunk([NaN, -1]);
  const { values, state } = measureChunk([1, 2], first.state);
  assert.equal(state.count, 3);
  assert.equal(values.min, -1);
  assert.equal(values.max, 2);
  assert.close(values.mean, 2 / 3);
  assert.close(values.rms, Math.sqrt(2));
  assert.equal(measureChunk([Infinity]).values.rms, NaN);
  assert.equal(measureChunk([1e300]).values.rms, 1e300);
  const trend = trendChunk([values.min, values.max], 2);
  assert.equal(trend.t0, 3);
  samplesEqual(trend.values, [-1, 2]);
  const track = trackChunk([{ time: 0, value: 2 }, { time: 2, value: 6 }], { t0: -1, dt: 1, count: 5 });
  samplesEqual(track.values, [NaN, 2, 4, 6, NaN]);
  assert.throws(() => trackChunk([{ time: 0 }, { time: 0 }], { t0: 0, dt: 1, count: 1 }), /increasing/);
});

test('Fc deskew and Zoom share sample storage, and Sparse respects tile phase', () => {
  const a = trace([0, 1, 2, 3, 4], { t0: -2 });
  const shifted = deskew(a, 0.25);
  assert.equal(shifted.t0, -1.75);
  assert.equal(shifted.samples, a.samples);
  assert.equal(a.t0, -2);
  const z = zoomSegment(shifted, -1, 1);
  assert.deepEqual(z.window, { tStart: -1, tEnd: 1 });
  assert.equal(z.samples, a.samples);
  const sparse = sparseChunk(trace([2, 3, 4, 5], { first: 2, dt: 0.25 }), 2, 1);
  samplesEqual(sparse.values, [3, 5]);
  assert.equal(sparse.t0, 0.75);
  assert.equal(sparse.dt, 0.5);
});

test('Fc interpolation preserves original samples and respects tile bounds', () => {
  const a = trace([0, 2, 4]);
  samplesEqual(interpolateChunk(a).values, [0, 1, 2, 3, 4]);
  samplesEqual(interpolateChunk(a, { first: 1, end: 4 }).values, [1, 2, 3]);
  samplesEqual(interpolateChunk(trace([0, 1, 4]), { method: 'quadratic' }).values, [0, 0.25, 1, 2.25, 4]);
  samplesEqual(interpolateChunk(trace([4, 4]), { method: 'sinx' }).values, new Float64Array(11).fill(4));
  assert.equal(interpolateChunk(trace([1, 2]), { method: 'sinx' }).dt, 0.1);
  assert.throws(() => interpolateChunk(a, { first: 1, end: 99 }), /range/);
});

test('Fc correlation and complex arithmetic', () => {
  const corr = correlateChunk([1, 2], [3, 4, 5]);
  assert.equal(corr.firstLag, 0);
  samplesEqual(corr.values, [11, 14]);
  assert.equal(correlateChunk([1, 2], [3], {}).values.length, 0);
  const phased = phaseShift([1, 3], [0, 4], 90);
  samplesEqual(phased.real, [0, -4]);
  samplesEqual(phased.imaginary, [1, 3]);
  samplesEqual(complexMagnitude(phased.real, phased.imaginary), [1, 5]);
});
