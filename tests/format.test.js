import { test, assert } from './harness.js';
import { UNIT_SPACE, withUnit } from '../js/format.js';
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
