import { assert, test } from './harness.js';
import { buildTrc } from './fixtures.js';
import { parseTrcHeader } from '../js/trc.js';
import { eresDetail, I18N } from '../js/eres-detail.js';
import { I18N as LSS } from '../js/lss-defs.js';

const translate = (lang) => (key, vars = {}) => (I18N[lang][key] ?? LSS[lang][key])
  .replace(/\{(\w+)\}/g, (_, name) => vars[name]);

test('ERes details localize recorded processing independently of acquisition in loose channels', () => {
  for (const [code, en, ko] of [[0, 'No processing', '처리 없음'], [1, 'FIR filter', 'FIR 필터'], [99, 'Unknown', '알 수 없음']]) {
    const trc = buildTrc({ raw: new Int16Array(8), nominalBits: 12 });
    const descriptorStart = trc.indexOf(87);
    new DataView(trc.buffer).setUint16(descriptorStart + 318, code, true);
    const trace = parseTrcHeader(trc, trc.length, { name: 'C1' });
    for (const [lang, label, nominal] of [['en', en, '12 bit'], ['ko', ko, '12비트']]) {
      const { rows, notes } = eresDetail('C1', trace, translate(lang));
      assert.equal(rows[0][1], `${label} (${code})`);
      assert.equal(rows[1][1], nominal);
      assert.equal(notes[0], LSS[lang]['lss.acquisitionEres.unknown']);
      assert.ok(notes[1].includes(lang === 'en' ? 'averaging' : '평균'));
      assert.deepEqual(eresDetail('C1--Synthetic--00001', trace, translate(lang)).notes, notes);
      assert.deepEqual(eresDetail('C1 (2)', trace, translate(lang)).notes, notes);
      assert.equal(eresDetail('F1', trace, translate(lang)).notes.length, 0);
    }
  }
});

test('ERes details handle missing headers and missing metadata fields', () => {
  const t = translate('en');
  const noHeader = eresDetail('C1', null, t);
  assert.deepEqual(noHeader.rows, []);
  assert.equal(noHeader.notes[0], 'Acquisition ERes unknown');
  assert.deepEqual(eresDetail('C1', { header: {} }, t).rows.map(([, value]) => value), ['—', '—']);
});

test('ERes details keep the saved filter setting and waveform header values distinct', () => {
  const t = translate('en');
  const trace = { header: { PROCESSING_DONE: 0, PROCESSING_DONE_NAME: 'no_processing', NOMINAL_BITS: 12 } };
  const configured = eresDetail('C1', trace, t, '—', 1.5);
  assert.deepEqual(configured.rows.map(([, value]) => value), ['1.5 bit', 'No processing (0)', '12 bit']);
  assert.deepEqual(configured.notes, []);
  assert.deepEqual(eresDetail('C2', null, t, '—', 'off').rows, [['ERes setting (Setup.lss)', 'Off']]);
});
