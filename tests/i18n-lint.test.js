import { test, assert } from './harness.js';
import { extractLiteralTables, FORBIDDEN_KO_TERMS, KO_HEADING_TERMS, lintI18n } from '../tools/i18n-lint.js';

const table = (en, ko, more = {}) => ({ file: 'js/demo-strings.js', name: 'I18N', en, ko, ...more });
const source = (text, file = 'js/example.js') => ({ file, text });
const lint = (table, text = '') => lintI18n({ tables: [table], sources: [source(text)] });
const codes = issues => issues.map(({ code, key, lang }) => [code, key, lang ?? null]);

test('i18n: accepts complete translations and reordered or repeated placeholders', () => {
  const result = lint(table(
    { welcome: '{first_name}, meet {guest}. Hello, {guest}!' },
    { welcome: '{guest} 님, {first_name} 님입니다.' },
    { fr: { welcome: 'Bonjour {first_name} et {guest} !' } },
  ), 't("welcome");');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test('i18n: reports missing keys in both directions and compares other languages with English', () => {
  const result = lint(table(
    { 'demo.open': 'Open', 'demo.shared': 'Shared' },
    { 'demo.close': '닫기', 'demo.shared': '공용' },
    { fr: { 'demo.open': 'Ouvrir', 'demo.close': 'Fermer' } },
  ), 't("demo.open"); t("demo.close"); t("demo.shared");');
  assert.deepEqual(codes(result.errors), [
    ['missing-ko', 'demo.open', 'ko'], ['missing-ko', 'demo.shared', 'fr'], ['missing-en', 'demo.close', 'en'],
  ]);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(codes(lintI18n({
    tables: [{ file: 'example.js', name: 'I18N', en: { constructor: 'Build' } }],
    sources: [source('t("constructor")')],
  }).errors), [['missing-ko', 'constructor', 'ko']]);
});

test('i18n: reports added, removed and renamed placeholders in each affected language', () => {
  const result = lint(table(
    { add: 'Plain', remove: '{name}', rename: '{name}', same: '{name}' },
    { add: '{count}', remove: '없음', rename: '{label}', same: '{name}' },
    { fr: { add: 'Simple', remove: '{name}', rename: '{other}', same: '{name}' } },
  ));
  assert.deepEqual(codes(result.errors), [
    ['placeholder-mismatch', 'add', 'ko'], ['placeholder-mismatch', 'remove', 'ko'],
    ['placeholder-mismatch', 'rename', 'ko'], ['placeholder-mismatch', 'rename', 'fr'],
  ]);
  assert.ok(result.errors[2].message.includes('{name}') && result.errors[2].message.includes('{label}'));
});

test('i18n: rejects empty and whitespace-only translations', () => {
  const result = lint(table({ empty: '', blank: 'Ready', zero: '0' }, { empty: '값', blank: '  \t\n\u202f', zero: '0' }));
  assert.deepEqual(codes(result.errors), [['empty', 'empty', 'en'], ['empty', 'blank', 'ko']]);
});

test('i18n: checks the four incorrect spellings of the app name in prose', () => {
  const result = lint(table({
    plain: 'Open (Oahu).', straight: "Start O'ahu.", right: 'Start O’ahu.', turned: 'Start Oʻahu.',
  }, {
    plain: 'Oahu는 시작합니다.', straight: 'O‘ahu 시작', right: 'O‘ahu 시작', turned: 'O‘ahu 시작',
  }));
  assert.deepEqual(codes(result.errors), [
    ['app-name', 'plain', 'en'], ['app-name', 'plain', 'ko'], ['app-name', 'straight', 'en'],
    ['app-name', 'right', 'en'], ['app-name', 'turned', 'en'],
  ]);
});

test('i18n: accepts the app spelling in prose and ignores names in URLs and file paths', () => {
  const formats = 'Use O‘ahu with "Oahu notes.json", Oahu.json, O\'ahu.trc, ./docs/O’ahu, or oahu.session/1.';
  const urls = "Visit Oahu.github.io or https://example.test/docs/O'ahu?tool=Oahu.";
  const result = lint(table({ formats, urls, mixed: `${urls} Open Oahu.`, word: 'MyOahuTool' }, {
    formats, urls, mixed: 'O‘ahu 열기', word: 'MyOahuTool',
  }));
  assert.deepEqual(codes(result.errors), [['app-name', 'mixed', 'en']]);
});

test('i18n: checks Korean terminology and accepts common words with similar spellings', () => {
  const en = { label: 'Label', panel: 'Pane', pain: 'Pane', pane: 'Pane', correct: 'Label and pane', context: 'A dent' };
  const ko = { label: '라벨을 표시', panel: '패널', pain: '패인 메뉴', pane: '페인을 닫기',
    correct: '레이블 및 Pane', context: '스페인 캠페인에서 깊게 패인 홈' };
  const result = lint(table(en, ko));
  assert.deepEqual(FORBIDDEN_KO_TERMS, {
    라벨: '레이블', 패널: 'Pane', 패인: 'Pane', 페인: 'Pane', 칸: 'Pane', '파형 창': 'Pane',
  });
  assert.deepEqual(codes(result.errors), Object.keys(en).slice(0, 4).map(key => ['ko-term', key, 'ko']));
  assert.ok(result.errors[0].message.includes('레이블'));
  assert.ok(result.errors[1].message.includes('Pane'));
});

test('i18n: a pane is "Pane" in Korean, and Timebase is 타임베이스 in Korean prose', () => {
  const en = { cell: 'Pane', window: 'Pane notes', blank: 'Blank', heading: 'Timebase', name: 'Timebase: 20 ms', prose: 'Follow' };
  const ko = { cell: '표시할 칸', window: '파형 창 주석', blank: '빈칸에 입력', heading: 'Timebase',
    name: 'Timebase: 20 ms', prose: 'Timebase 따르기와 Timebase' };
  const result = lint(table(en, ko));
  assert.deepEqual(KO_HEADING_TERMS, { Timebase: '타임베이스' });
  assert.deepEqual(codes(result.errors), [['ko-term', 'cell', 'ko'], ['ko-term', 'window', 'ko'], ['ko-term', 'prose', 'ko']]);
  assert.ok(result.errors[2].message.includes('타임베이스'));
});

test('i18n: reports literal JS and HTML references once per file with the issue fields', () => {
  const result = lintI18n({
    tables: [table({ 'demo.open': 'Open' }, { 'demo.open': '열기' })],
    sources: [source("t('demo.open'); t('demo.missing'); o.t(\"demo.missing\");"), source(`
      <button data-i18n='demo.open' data-i18n-title="demo.tip" data-i18n-aria-label="demo.label"></button>
      <div data-i18n="demo.missing" data-i18n-label="demo.label"></div>
    `, 'example.html')],
  });
  assert.deepEqual(result.errors, [
    { code: 'unknown-key', file: 'js/example.js', key: 'demo.missing', message: 'Key is missing from all translation tables.' },
    { code: 'unknown-key', file: 'example.html', key: 'demo.missing', message: 'Key is missing from all translation tables.' },
    { code: 'unknown-key', file: 'example.html', key: 'demo.tip', message: 'Key is missing from all translation tables.' },
    { code: 'unknown-key', file: 'example.html', key: 'demo.label', message: 'Key is missing from all translation tables.' },
  ]);
  assert.deepEqual(result.warnings, []);
});

test('i18n: finds translation aliases, conditional keys, and keys passed through app helpers', () => {
  const result = lintI18n({ tables: [], sources: [source(`
    o.t?.(ready ? 'demo.ready' : (loading ? 'demo.loading' : 'demo.empty'));
    tx('demo.trace'); translate('demo.annotation');
    userError('demo.user'); showError(err.key || 'demo.fallback', vars);
    readOptional(doc, getEntry(1, 2), parse, 'demo.note', notes);
    error('demo.error'); propertyControl('input', 'demo.control');
    messages.push({ key: 'demo.message', vars });
    node.setAttribute('data-i18n-title', 'demo.title');
    form.innerHTML = \`<span class="\${style}" data-k="demo.markup"></span>\`;
    t(\`demo.static\`); t('demo.\\u0065scape');
  `)] });
  assert.deepEqual(result.errors.map(issue => issue.key), [
    'demo.ready', 'demo.loading', 'demo.empty', 'demo.trace', 'demo.annotation', 'demo.user', 'demo.fallback',
    'demo.note', 'demo.error', 'demo.control', 'demo.message', 'demo.title', 'demo.markup', 'demo.static', 'demo.escape',
  ]);
});

test('i18n: ignores comments, quoted calls and unrelated HTML attributes', () => {
  const result = lintI18n({ tables: [], sources: [source(`
    // t('demo.comment');
    /* t('demo.block'); */
    const message = "t('demo.quoted')";
    const re = /t('demo.regex')/;
    const str = \`t('demo.template')\`;
    const built = t('demo.' + suffix);
  `), source(`
    <!-- <span data-i18n="demo.disabled"></span> -->
    <p title="A data-i18n='demo.quoted' example">Example</p>
    <script>const text = "t('demo.quoted')"; t('demo.inline');</script>
  `, 'example.html')] });
  assert.deepEqual(result.errors.map(issue => issue.key), ['demo.inline']);
});

test('i18n: tracks sorted dynamic prefixes and warns for keys outside them', () => {
  const en = { 'demo.item.a': 'A', 'demo.item.b': 'B', 'demo.items.c': 'C', 'demo.exact': 'Exact', other: 'Other' };
  const result = lint(table(en, { ...en }), `
    t(\`zeta.\${name}\`); t(\`demo.item.\${items({ brace: '}' })}.suffix\`);
    t(\`demo.item.\${code}\`); t(\`\${key}\`);
    element.textContent = \`<span>\${t('demo.exact')}</span>\`;
  `);
  assert.deepEqual(result.prefixes, ['demo.item.', 'zeta.']);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(codes(result.warnings), [['unused-key', 'demo.items.c', null], ['unused-key', 'other', null]]);
});

test('i18n: warns only for duplicate keys with differing English text', () => {
  const en = { 'demo.same': 'A', 'demo.conflict': 'B' };
  const ko = { 'demo.same': '같음', 'demo.conflict': '다름' };
  const result = lintI18n({
    tables: [table(en, ko), { ...table({ ...en, 'demo.conflict': 'C' }, ko), file: 'js/other.js', name: 'dictionaries' }],
    sources: [source('t("demo.same"); t("demo.conflict");')],
  });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, [{
    code: 'duplicate-key', file: 'js/other.js', key: 'demo.conflict', lang: 'en',
    message: 'English text differs from js/demo-strings.js (I18N).',
  }]);
});

test('i18n: warns about joined unit symbols and leaves dimensions, ratios and input suffixes alone', () => {
  const en = { volts: 'Set 7.5mV/div', time: 'Wait 10µs', pixels: 'Use 16px',
    correct: 'Use 7.5\u202fA/div, wait 10\u202fµs, and draw 16\u202fpx.',
    dimensions: '2D and 3D, 1×N, 16:9', input: 'Enter 500m, 2k, or 1e-3', decade: 'The 1990s' };
  const ko = Object.fromEntries(Object.keys(en).map(key => [key, '16px']));
  const result = lint(table(en, ko));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(codes(result.warnings.filter(issue => issue.code === 'spacing')), [
    ['spacing', 'volts', 'en'], ['spacing', 'time', 'en'], ['spacing', 'pixels', 'en'],
  ]);
});

test('i18n: fallback reads only exported string tables from browser-only modules', () => {
  const result = extractLiteralTables(`
    document.querySelector('body');
    // export const I18N = { en: { comment: 'Ignored' } };
    const fake = "export const I18N = { en: { string: 'Ignored' } };";
    export const dictionaries = {
      en: { 'demo.ready': 'It\\'s ready, {name}.', '\\u0065mpty': '', size: '5\\u202fpx' },
      "ko": { /* braces in text or comments are safe: } */
        'demo.ready': \`{name} 님, 준비됐습니다.\`, empty: '', size: '5 px',
      },
    };
  `);
  assert.deepEqual(result, { tables: { dictionaries: {
    en: { 'demo.ready': "It's ready, {name}.", empty: '', size: '5 px' },
    ko: { 'demo.ready': '{name} 님, 준비됐습니다.', empty: '', size: '5 px' },
  } }, unsupported: [] });
});

test('i18n: fallback skips expressions and does not return partial tables', () => {
  const result = extractLiteralTables(`
    export const I18N = { en: { good: 'Text', bad: window.getText() }, ko: { good: '문자' } };
    export const dictionaries = { ...I18N };
  `);
  assert.deepEqual(result, { tables: {}, unsupported: ['I18N', 'dictionaries'] });
  assert.deepEqual(extractLiteralTables('self.onmessage = () => {};'), { tables: {}, unsupported: [] });
});
