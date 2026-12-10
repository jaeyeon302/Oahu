import { test, assert } from './harness.js';
import { formatPerDiv } from '../js/view.js';

test('view: per-division labels use SI prefixes like MAUI ("400 ns/div", "100 V/div")', () => {
  assert.equal(formatPerDiv(400e-9, 'S'), '400\u202fns/div');
  assert.equal(formatPerDiv(0.02, 'S'), '20\u202fms/div');
  assert.equal(formatPerDiv(20e-6, 'S'), '20\u202fµs/div');
  assert.equal(formatPerDiv(1, 'S'), '1\u202fs/div');
  assert.equal(formatPerDiv(100, 'V'), '100\u202fV/div');
  assert.equal(formatPerDiv(7.5, 'A'), '7.5\u202fA/div');
  assert.equal(formatPerDiv(0.5, 'V'), '500\u202fmV/div');
  assert.equal(formatPerDiv(100, 'rpm'), '100\u202frpm/div');
  assert.equal(formatPerDiv(2500, 'rpm'), '2.5\u202fkrpm/div');
  assert.equal(formatPerDiv(1e-3, 'V'), '1\u202fmV/div');
});
