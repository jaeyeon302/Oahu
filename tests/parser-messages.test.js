// Translated messages of the file readers: lnb.js and trc.js name each warning and thrown Error
// with an issue {code, vars}; parser-messages.js has its English and Korean text.
import { test, assert } from './harness.js';
import { buildTrc, buildLnb } from './fixtures.js';
import { parseTrc, parseTrcHeader } from '../js/trc.js';
import { openLnb, fromBytes, readEntry } from '../js/lnb.js';
import { I18N, parserMessage, issueVars, undrawableWarning } from '../js/parser-messages.js';

const translate = (lang) => (key, vars = {}) =>
  (I18N[lang][key] ?? key).replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
const en = translate('en');
const ko = translate('ko');

function thrown(fn) {
  try { fn(); } catch (e) { return e; }
  throw new Error('expected an exception');
}

async function rejected(fn) {
  try { await fn(); } catch (e) { return e; }
  throw new Error('expected a rejection');
}

/** Every issue has a known code whose English and Korean texts get all their variables. */
function checkIssue(issue, where) {
  assert.ok(issue && typeof issue.code === 'string', `${where}: has an issue`);
  for (const [lang, tr] of [['en', en], ['ko', ko]]) {
    assert.ok(Object.hasOwn(I18N[lang], `parser.${issue.code}`), `${where}: ${lang} text for ${issue.code}`);
    const text = parserMessage(issue, 'FALLBACK', tr);
    assert.ok(text !== 'FALLBACK' && !/\{\w+\}/.test(text), `${where}: ${lang} "${text}"`);
  }
}

test('parser messages: TRC warnings carry one issue each, with English and Korean text', () => {
  const nan = buildTrc({ raw: [1, 2, 3], t0: NaN, offset: NaN });
  const cases = {
    'trc.unknownTemplate': buildTrc({ template: 'LECROY_9_9' }),
    'trc.ris': buildTrc({ raw: [1, 2], risLength: 16 }),
    'trc.trigBad': buildTrc({ raw: [1, 2, 3, 4], segments: 2, trigTimes: [[0, -1], [1, NaN]] }),
    'trc.trigCount': buildTrc({ raw: [1, 2, 3], trigTimes: [[0, -1], [1, 0]] }),
    'trc.badStart': nan,
  };
  for (const [code, bytes] of Object.entries(cases)) {
    const h = parseTrcHeader(bytes, bytes.length, { name: 'C1' });
    assert.equal(h.issues.length, h.warnings.length, code);
    assert.ok(h.issues.some((issue) => issue.code === code), `${code} in ${JSON.stringify(h.issues)}`);
    h.issues.forEach((issue, i) => checkIssue(issue, h.warnings[i]));
  }
  assert.deepEqual(parseTrcHeader(nan, nan.length).issues.map((i) => i.code), ['trc.badStart', 'trc.badOffset']);
  // Bytes after the waveform section; parseTrc reports the same issues.
  const plain = buildTrc({ raw: [1, 2] });
  const longer = parseTrcHeader(plain, plain.length + 8);
  assert.deepEqual(longer.issues, [{ code: 'trc.trailing', vars: { bytes: 8 } }]);
  assert.equal(parserMessage(longer.issues[0], longer.warnings[0], en),
    '8 bytes after the waveform were not read (a template 2_4 trace over 2 GB continues there).');
  assert.deepEqual(parseTrc(plain).issues, []);
  // An empty record needs no time axis: no warning for a NaN start time.
  const empty = buildTrc({ raw: [], t0: NaN, offset: NaN });
  assert.deepEqual(parseTrcHeader(empty, empty.length).warnings, []);
});

test('parser messages: TRC and LNB errors carry an issue with English and Korean text', async () => {
  const good = buildTrc({ raw: [1, 2, 3] });
  const errors = {
    'trc.noMarker': new Uint8Array(600).fill(7),
    'trc.badInterval': buildTrc({ raw: [1], dt: 0 }),
    'trc.badGain': buildTrc({ raw: [1], gain: 0 }),
    'trc.truncated': good.subarray(0, good.length - 2),
  };
  for (const [code, bytes] of Object.entries(errors)) {
    const e = thrown(() => parseTrcHeader(bytes, bytes.length, { name: 'C9' }));
    assert.equal(e.issue?.code, code, e.message);
    assert.ok(/^TRC C9: /.test(e.message), 'the English message is unchanged');
    checkIssue(e.issue, e.message);
  }
  assert.equal(parserMessage(thrown(() => parseTrc(errors['trc.noMarker'])).issue, '', ko),
    'LeCroy 파형이 아닙니다. 처음 512바이트 안에 "WAVEDESC"가 없습니다.');

  const bad = await openLnb(fromBytes(buildLnb([{ name: 'C1.trc', bytes: good }], { badChecksums: true })));
  assert.deepEqual(bad.issues.map((i) => i.code), ['lnb.headerChecksum', 'lnb.dirChecksum']);
  assert.equal(bad.issues.length, bad.warnings.length);
  bad.issues.forEach((issue, i) => checkIssue(issue, bad.warnings[i]));
  const notLnb = await rejected(() => openLnb(fromBytes(new Uint8Array(100))));
  assert.equal(notLnb.issue.code, 'lnb.notLnb');
  checkIssue(notLnb.issue, notLnb.message);
  const zip = await rejected(() => openLnb(fromBytes(new Uint8Array([0x50, 0x4b, 3, 4, ...new Array(96).fill(0)]))));
  assert.equal(zip.issue.code, 'lnb.legacyZip');
  const doc = await openLnb(fromBytes(buildLnb([{ name: 'C1.trc', bytes: good }])));
  const past = await rejected(() => readEntry(doc, { ...doc.traces[0], size: doc.source.size }));
  assert.deepEqual(past.issue, { code: 'lnb.pastEnd', vars: { name: 'C1.trc' } });
  checkIssue(past.issue, past.message);
});

test('parser messages: unknown codes and no issue fall back to the English text; issueVars', () => {
  assert.equal(parserMessage(null, 'raw text', en), 'raw text');
  assert.equal(parserMessage({ code: 'nope' }, 'raw text', en), 'raw text');
  assert.equal(parserMessage({ code: 'constructor' }, 'raw text', en), 'raw text');
  assert.equal(parserMessage({ code: 'png.damaged' }, 'raw', ko), '이미지 데이터가 손상되었거나 PNG 이미지가 아닙니다.');
  const issue = { code: 'lnb.headerChecksum', vars: { stored: 3, computed: 2 } };
  const vars = { name: 'a.lnb', detail: 'Header checksum mismatch (stored 3, computed 2)' };
  assert.deepEqual(issueVars(vars, issue, en), {
    name: 'a.lnb', detail: 'The notebook header checksum does not match (stored 3, computed 2); the file may be damaged.',
  });
  assert.ok(issueVars(vars, undefined, en) === vars);
  assert.equal(issueVars({ text: 'x' }, { code: 'png.damaged' }, en).text, 'The image data is damaged or is not a PNG image.');
  assert.equal(issueVars({ name: 'C1', message: 'x' }, { code: 'png.damaged' }, en).name, 'C1');
  // Both languages have the same keys.
  assert.deepEqual(Object.keys(I18N.ko).sort(), Object.keys(I18N.en).sort());
});

test('parser messages: a NaN start time only matters where a segment starts there; undrawableWarning', () => {
  const codes = (bytes) => parseTrcHeader(bytes, bytes.length, { name: 'C1' }).issues.map((i) => i.code);
  // A sequence whose segments all have trigger offsets has a time axis without HORIZ_OFFSET.
  const sequence = buildTrc({ raw: [1, 2, 3, 4], segments: 2, t0: NaN, trigTimes: [[0, -5e-4], [0.01, -5e-4]] });
  assert.deepEqual(codes(sequence), []);
  assert.equal(undrawableWarning(parseTrcHeader(sequence, sequence.length)), null);
  // A segment that falls back to HORIZ_OFFSET has none; one segment always starts there.
  const fallback = buildTrc({ raw: [1, 2, 3, 4], segments: 2, t0: NaN, trigTimes: [[0, -5e-4], [0.01, NaN]] });
  assert.deepEqual(codes(fallback), ['trc.trigBad', 'trc.badStart']);
  const one = parseTrcHeader(buildTrc({ raw: [1, 2], t0: NaN }), 1e9);
  assert.equal(undrawableWarning(one).issue.code, 'trc.badStart');
  assert.ok(/no time axis/.test(undrawableWarning(one).text));
  const offset = buildTrc({ raw: [1, 2], offset: Infinity });
  const bad = undrawableWarning(parseTrcHeader(offset, offset.length));
  assert.equal(bad.issue.code, 'trc.badOffset');
  assert.equal(bad.text, 'VERTICAL_OFFSET is not finite (Infinity); its values cannot be computed');
  // Other warnings, no issues (an older summary), or no header at all: null.
  const other = buildTrc({ template: 'LECROY_9_9' });
  assert.equal(undrawableWarning(parseTrcHeader(other, other.length)), null);
  assert.equal(undrawableWarning({ warnings: ['x'] }), null);
  assert.equal(undrawableWarning(null), null);
});
