import { test, assert } from './harness.js';
import { parseNumber, parseTime, formatNumber, formatSINumber } from '../js/trace-editor.js';

test('trace editor: numbers with SI prefixes', () => {
  assert.equal(parseNumber('0.5'), 0.5);
  assert.equal(parseNumber('-9.9'), -9.9);
  assert.equal(parseNumber(' 7.5 '), 7.5);
  assert.close(parseNumber('500m'), 0.5, 1e-15);
  assert.close(parseNumber('2.5k'), 2500, 1e-12);
  assert.close(parseNumber('2.5 k'), 2500, 1e-12);
  assert.close(parseNumber('10u'), 1e-5, 1e-15);
  assert.close(parseNumber('10µ'), 1e-5, 1e-15);
  assert.close(parseNumber('3M'), 3e6, 1e-12);       // M is mega
  assert.close(parseNumber('3m'), 3e-3, 1e-15);      // m is milli
  assert.close(parseNumber('1e-3'), 1e-3, 1e-15);
  assert.close(parseNumber('1E3'), 1000, 1e-12);
  assert.close(parseNumber('.25'), 0.25, 1e-15);
  assert.ok(Number.isNaN(parseNumber('')));
  assert.ok(Number.isNaN(parseNumber('abc')));
  assert.ok(Number.isNaN(parseNumber('1.2.3')));
  assert.ok(Number.isNaN(parseNumber('5 V')));
});

test('trace editor: display of numbers in the fields', () => {
  assert.equal(formatNumber(0.1 + 0.2), '0.3');
  assert.equal(formatNumber(7.5), '7.5');
  assert.equal(formatNumber(-180), '-180');
  assert.equal(formatNumber(NaN), '');
});

test('timebase editor: times with SI prefixes, with or without the unit, and back', () => {
  assert.close(parseTime('20m'), 0.02, 1e-15);
  assert.close(parseTime('20ms'), 0.02, 1e-15);
  assert.close(parseTime('500 us'), 5e-4, 1e-15);
  assert.close(parseTime('1e-3 s'), 1e-3, 1e-15);
  assert.close(parseTime('-1.5u'), -1.5e-6, 1e-18);
  assert.equal(parseTime('0'), 0);
  assert.equal(parseTime('2 s'), 2);
  assert.ok(Number.isNaN(parseTime('')));
  assert.ok(Number.isNaN(parseTime('s')));
  assert.ok(Number.isNaN(parseTime('5 V')));
  const cases = [[0.02, '20m'], [0.005, '5m'], [-0.03, '-30m'], [2e-7, '200n'], [1, '1'], [0, '0'],
    [1500, '1.5k'], [0.1 + 0.2, '300m'], [2.5e-13, '0.25p'], [NaN, '']];
  for (const [v, want] of cases) assert.equal(formatSINumber(v), want, String(v));
  for (const v of [0.02, -0.03, 2e-7, 1.234567e-5, 1500, 7.5]) assert.close(parseTime(formatSINumber(v)), v, Math.abs(v) * 1e-5);
});
