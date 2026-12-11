import { test, assert } from './harness.js';
import { histogramParameter, isHistogramSource } from '../js/histogram-params.js';
import { createLevelAccumulator, modesOfHistogram } from '../js/measure-edges.js';

const measure = (counts, x0 = 0, width = 1) => (param, args) => histogramParameter(param, { counts, x0, width }, args);

test('Histogram moments, bin edges, counts, ranks and widths follow the bin centres', () => {
  const m = measure([0, 1, 3, 1, 0], 1);
  const expected = { hmean: 3, sigma: Math.sqrt(0.4), hrms: Math.sqrt(9.4), hmedian: 3, low: 1.5,
    high: 4.5, range: 3, totp: 5, maxp: 3, mode: 3, pks: 1, xapk: 3, fwhm: 1.5, fwxx: 1.5 };
  for (const [param, value] of Object.entries(expected)) {
    const r = m(param);
    assert.equal(r.status, 'ok', param);
    assert.close(r.value, value, 1e-12, param);
  }
  assert.equal(m('popatx', { x: 3.2 }).value, 3);
  assert.equal(m('popatx', { x: 2.5 }).value, 3);
  assert.equal(m('popatx', { x: 10 }).value, 0);
  assert.equal(measure([1, 2])('popatx', { x: 1.5 }).value, 2);
  assert.equal(m('pctl', { percent: 20 }).value, 2);
  assert.equal(m('xapk', { rank: 2 }).status, 'no-peak');
  assert.equal(measure([2, 2])('hmedian').value, 0.5);
  assert.equal(measure([0.2, 0.6])('hmedian').value, 0);
  assert.close(measure([1, 1], 1e16, 2)('sigma').value, 1);
});

test('Histogram peaks treat a positive plateau as one peak and break ties to the left', () => {
  const m = measure([0, 2, 2, 0, 1, 0, 2, 0]);
  assert.equal(m('pks').value, 3);
  assert.equal(m('mode').value, 1);
  assert.equal(m('xapk', { rank: 1 }).value, 1.5);
  assert.equal(m('xapk', { rank: 2 }).value, 6);
  assert.equal(m('xapk', { rank: 3 }).value, 4);
  assert.equal(m('xapk', { rank: 4 }).status, 'no-peak');
  assert.equal(measure([2, 1, 0])('fwhm').status, 'no-crossing');
  assert.equal(measure([0, 2, 2, 0])('fwxx', { percent: 100 }).value, 1);
});

test('Histogram two-state levels use the waveform estimator and have a visible fallback', () => {
  const counts = [0, 1, 12, 1, 0, 0, 0, 2, 10, 2, 0];
  const level = createLevelAccumulator();
  level.push(Float64Array.from(counts.flatMap((count, i) => Array(count).fill(i))));
  const { base, top } = level.result();
  const m = measure(counts), modes = modesOfHistogram(counts, 0, 1);
  assert.close(m('hbase').value, 2);
  assert.close(m('htop').value, 8);
  assert.close(m('hampl').value, 6);
  assert.close(modes.base, base);
  assert.close(modes.top, top);
  assert.equal(modesOfHistogram([0, 1], 0, 1), null);
  assert.deepEqual(measure([0, 1, 5, 1])('hbase'), { value: 1, status: 'levels-estimated' });
  assert.deepEqual(measure([0, 1, 5, 1])('htop'), { value: 3, status: 'levels-estimated' });
});

test('Histogram parameters report missing settings, empty populations and invalid counts', () => {
  const m = measure([1, 2]);
  assert.equal(m('popatx').status, 'needs-setting');
  assert.equal(measure([0, 0])('hmean').status, 'no-data');
  for (const value of [-1, Infinity, -Infinity, NaN]) assert.equal(measure([1, value])('hmean').status, 'not-histogram');
  assert.equal(isHistogramSource({ mathOp: 'histogram' }), true);
  assert.equal(isHistogramSource({ fcOp: 'histogram' }), true);
  assert.equal(isHistogramSource({ header: { header: { RECORD_TYPE_NAME: 'histogram' } } }), true);
  assert.equal(isHistogramSource({ mathOp: 'fft' }), false);
});

test('A fractional population uses the median fallback and clamps percentile ranks to the population', () => {
  const m = measure([0, 0.2, 0.6]);
  assert.equal(m('hmedian').value, 1);
  assert.equal(m('pctl', { percent: 100 }).value, 2);
});

test('Peak ranks are exact across the range of positive bin counts and preserve ties', () => {
  const heights = [1, 1 + Number.EPSILON, 1, Number.MIN_VALUE, Number.MAX_VALUE, 0.3, 0.3];
  const m = measure(heights.flatMap((height) => [0, height]));
  const positions = [9, 3, 1, 5, 11, 13, 7];
  positions.forEach((value, i) => assert.equal(m('xapk', { rank: i + 1 }).value, value));
  assert.equal(m('xapk', { rank: Number.MAX_SAFE_INTEGER }).status, 'no-peak');
  assert.equal(measure([0, 0, 1, 0, 0])('xapk', { rank: 2 }).status, 'no-peak');
});

test('Subnormal counts and centres keep the peak width and median representable', () => {
  assert.equal(measure([0, Number.MIN_VALUE, 0])('fwhm').value, 1);
  assert.equal(measure([2], Number.MIN_VALUE, Number.MIN_VALUE)('hmedian').value, Number.MIN_VALUE);
});
