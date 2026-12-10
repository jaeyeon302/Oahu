import { test, assert } from './harness.js';
import { buildTrc, buildLnb, buildLss, buildXPortRecord, XPCF_MAGIC } from './fixtures.js';

test('fixtures: buildTrc writes the #9 block header and WAVEDESC', () => {
  const trc = buildTrc({ raw: [1, -2, 3] });
  const head = String.fromCharCode(...trc.subarray(0, 11));
  assert.equal(head, '#9' + String(trc.length - 11).padStart(9, '0'));
  assert.equal(String.fromCharCode(...trc.subarray(11, 19)), 'WAVEDESC');
  assert.equal(trc.length, 11 + 346 + 3 * 2);
});

test('fixtures: buildLnb header points at the directory and carries both checksums', () => {
  const lnb = buildLnb([{ name: 'C1.trc', bytes: buildTrc() }, { name: 'Setup.lss', bytes: buildLss() },
    { name: 'XPortRecord.xml', bytes: buildXPortRecord() }]);
  const dv = new DataView(lnb.buffer);
  for (let i = 0; i < 16; i++) assert.equal(lnb[i], XPCF_MAGIC[i]);
  const dirOffset = dv.getUint32(0x28, true);
  const dirLength = dv.getUint32(0x30, true);
  assert.equal(dirOffset + dirLength, lnb.length);
  assert.equal(String.fromCharCode(...lnb.subarray(dirOffset, dirOffset + 9)), '<XPCFDir>');
  let dirSum = 0;
  for (let i = dirOffset; i < lnb.length; i++) dirSum += lnb[i];
  assert.equal(dv.getUint32(0x38, true), dirSum);
  let headSum = 0;
  for (let i = 0; i < 80; i++) headSum += (i >= 0x10 && i < 0x18) ? 0 : lnb[i];
  assert.equal(dv.getUint32(0x10, true), headSum);
});
