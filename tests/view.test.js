import { test, assert } from './harness.js';
import { formatPerDiv } from '../js/view.js';

test('view: per-division labels use SI prefixes like MAUI ("400 ns/div", "100 V/div")', () => {
  assert.equal(formatPerDiv(400e-9, 'S'), '400 ns/div');
  assert.equal(formatPerDiv(0.02, 'S'), '20 ms/div');
  assert.equal(formatPerDiv(20e-6, 'S'), '20 µs/div');
  assert.equal(formatPerDiv(1, 'S'), '1 s/div');
  assert.equal(formatPerDiv(100, 'V'), '100 V/div');
  assert.equal(formatPerDiv(7.5, 'A'), '7.5 A/div');
  assert.equal(formatPerDiv(0.5, 'V'), '500 mV/div');
  assert.equal(formatPerDiv(100, 'rpm'), '100 rpm/div');
  assert.equal(formatPerDiv(2500, 'rpm'), '2.5 krpm/div');
  assert.equal(formatPerDiv(1e-3, 'V'), '1 mV/div');
});
