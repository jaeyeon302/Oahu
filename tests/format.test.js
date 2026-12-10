import { test, assert } from './harness.js';
import { UNIT_SPACE, withUnit, decimalBytes } from '../js/format.js';
import { formatPerDiv } from '../js/view.js';
import { formatSI } from '../js/descriptors.js';
import { formatBytes, formatSeconds } from '../js/export-dialog.js';
import { parseNumber, parseTime } from '../js/trace-editor.js';

test('format: numbers and units are separated by a narrow no-break space (U+202F)', () => {
  assert.equal(UNIT_SPACE, ' ');
  assert.equal(withUnit('7.5', 'A/div'), '7.5 A/div');
  assert.equal(withUnit(12, 'Bits'), '12 Bits');
  assert.equal(withUnit('15.0'), '15.0');          // no unit: the number alone, no trailing gap
  assert.equal(withUnit(0, ''), '0');
  // Every formatter of displayed values uses the same gap.
  for (const text of [formatPerDiv(7.5, 'A'), formatSI(0.0025, 'V'), formatBytes(1536), formatSeconds(0.1)]) {
    assert.ok(text.includes(UNIT_SPACE) && !text.includes(' '), text);
  }
});

test('format: number fields accept any space between number and prefix or unit', () => {
  for (const space of [' ', ' ', ' ', ' ', ' ', ' ']) {
    const hex = space.charCodeAt(0).toString(16);
    assert.close(parseNumber(`2.5${space}k`), 2500, 1e-12, hex);
    assert.close(parseNumber(`${space}500m${space}`), 0.5, 1e-15, hex);
    assert.close(parseTime(`20${space}ms`), 0.02, 1e-15, hex);
    assert.close(parseTime(`500${space}u${space}s`), 5e-4, 1e-15, hex);
  }
  // A value copied from the screen reads back: "20 ms/div" without "/div" is 20 ms.
  assert.close(parseTime(formatSeconds(0.02)), 0.02, 1e-15);
});

test('format: decimal file sizes are rounded before the unit is chosen', () => {
  assert.equal(decimalBytes(0), '0\u202fB');
  assert.equal(decimalBytes(999), '999\u202fB');
  assert.equal(decimalBytes(1000), '1.0\u202fkB');
  assert.equal(decimalBytes(10400), '10.4\u202fkB');
  assert.equal(decimalBytes(999949), '999.9\u202fkB');
  assert.equal(decimalBytes(999950), '1.0\u202fMB');   // not "1000.0 kB"
  assert.equal(decimalBytes(999999), '1.0\u202fMB');
  assert.equal(decimalBytes(560e6), '560.0\u202fMB');
  assert.equal(decimalBytes(999999999), '1.0\u202fGB'); // not "1000.0 MB"
  assert.equal(decimalBytes(2e15), '2000.0\u202fTB');   // the largest unit keeps counting
});
