import { assert, test } from './harness.js';
import { FC_OPERATORS, I18N as MODEL } from '../js/fc-model.js';
import { FC_EDITOR_OPS, I18N, defaultSources, editorSources, eresEditorFields, issueText, operatorText, paramFields, readParams, sameRecipe } from '../js/fc-editor.js';
import { I18N as DETAIL } from '../js/eres-detail.js';
import { I18N as LSS } from '../js/lss-defs.js';
import { FORBIDDEN_KO_TERMS } from '../tools/i18n-lint.js';

const t = (lang) => (key, vars = {}) => (I18N[lang][key] ?? MODEL[lang][key] ?? DETAIL[lang][key] ?? LSS[lang][key] ?? key)
  .replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '');
const recipe = (op, sources = ['C1'], params = {}) => ({ op, sources, params });
const parse = (op, values, info) => readParams(op, values, info);

test('Fc editor offers the B3 operators and ERes with their catalog arity', () => {
  const ids = FC_EDITOR_OPS.flatMap(({ ops }) => ops);
  assert.deepEqual(ids, [
    'sum', 'difference', 'product', 'ratio', 'absolute', 'invert', 'reciprocal', 'square', 'sqrt',
    'exp', 'exp10', 'ln', 'log10', 'rescale', 'deskew', 'segment', 'sparse', 'eres',
  ]);
  assert.deepEqual(ids.map((id) => FC_OPERATORS[id].arity), ids.map((_, i) => i < 4 ? 2 : 1));
  assert.equal(operatorText('sum', t('en'), 'en'), 'Sum');
  assert.equal(operatorText('sum', t('ko'), 'ko'), '합 (Sum)');
  assert.equal(operatorText('fft', t('ko'), 'ko'), 'FFT');
});

test('ERes editor offers six choices and preserves a legacy model while changing bits', () => {
  const [bits, model] = eresEditorFields(recipe('eres'), t('en'), { channel: true, filtered: true });
  assert.deepEqual(bits.options, ['0.5', '1', '1.5', '2', '2.5', '3']);
  assert.equal(bits.value, '0.5');
  assert.equal(model.type, 'output');
  assert.equal(model.value, 'noise-matched-v2');
  assert.ok(model.notes.includes('Acquisition ERes unknown'));
  assert.ok(model.notes.some((note) => note.includes('additional smoothing')));
  assert.equal(parse('eres', { bits: '0' }).field, 'bits');
  assert.equal(parse('eres', { bits: '1.2' }).field, 'bits');
  const { params } = parse('eres', { bits: '3', model: 'gaussian-v1' });
  assert.deepEqual(params, { bits: 3, model: 'gaussian-v1' });
  const legacy = eresEditorFields(recipe('eres', ['C1'], params), t('ko'))[1];
  assert.ok(legacy.text.includes('이전 가우시안'));
  assert.ok(legacy.notes.some((note) => note.includes('117')));
  const current = eresEditorFields(recipe('eres', ['C1'], { bits: 3 }), t('en'))[1];
  assert.ok(current.notes.some((note) => note.includes('+2.956')));
});

test('Fc editor shows pairing and unit settings when relevant', () => {
  const sum = recipe('sum', ['C1', 'C2']);
  const fields = (n, m, params) => paramFields('sum', { ...sum, params }, { segments1: n, segments2: m });
  assert.deepEqual(fields(1, 1), []);
  const [segment] = fields(3, 1);
  assert.equal(segment.key, 'source1Segment');
  assert.deepEqual(segment.options, ['', '1', '2', '3']);
  assert.deepEqual(fields(3, 2).map(({ key }) => key), ['source1Segment', 'source2Segment', 'pairing']);
  assert.deepEqual(fields(3, 2, { source1Segment: 0 }).map(({ key }) => key), ['source1Segment', 'source2Segment']);
  assert.deepEqual(paramFields('sum', sum, { sequence1: true })[0].options, ['', '1']);
  assert.equal(fields(100_000, 1)[0].type, 'text');
  const [index] = paramFields('segment', recipe('segment', ['C1'], { index: 1 }), { segments1: 4 });
  assert.equal(index.value, '2');
  assert.deepEqual(index.vars, { count: 4 });
  const rescale = paramFields('rescale', recipe('rescale', ['C1'], { override: 'V / s' }), { unit: 'A' });
  assert.deepEqual(rescale.map(({ key }) => key), ['multiplier', 'adder', 'override']);
  assert.deepEqual(rescale[1].labelVars, { unit: 'V/s' });
});

test('Fc editor parses SI values, one-based segments, implicit defaults and explicit unitless output', () => {
  assert.deepEqual(parse('rescale', { multiplier: '500m', adder: '0' }), { params: { multiplier: 0.5 } });
  assert.deepEqual(parse('rescale', { multiplier: '1', override: { enabled: false, text: 'A' } }), { params: {} });
  assert.deepEqual(parse('rescale', { override: { enabled: true, text: ' ' } }), { params: { override: '' } });
  assert.deepEqual(parse('rescale', { override: { enabled: true, text: ' A ' } }), { params: { override: 'A' } });
  assert.deepEqual(parse('deskew', { seconds: '1 ms' }), { params: { seconds: 0.001 } });
  assert.deepEqual(parse('segment', { index: '3' }, { segments1: 4 }), { params: { index: 2 } });
  assert.deepEqual(parse('sum', { source1Segment: '', source2Segment: '3', pairing: true }, { segments1: 2, segments2: 4 }),
    { params: { source2Segment: 2 } });
  assert.deepEqual(parse('sum', { source1Segment: '', source2Segment: '', pairing: true }, { segments1: 2, segments2: 4 }),
    { params: { pairing: 'byIndex' } });
});

test('Fc editor validates ranges using segment counts and sparse factor', () => {
  assert.deepEqual(parse('segment', { index: '0' }, { segments1: 4 }),
    { field: 'index', key: 'fcEditor.range', vars: { min: 1, max: 4 } });
  assert.deepEqual(parse('rescale', { multiplier: '2e15' }),
    { field: 'multiplier', key: 'fcEditor.rescaleRange', vars: {} });
  assert.equal(parse('rescale', { multiplier: 'abc' }).key, 'trace.invalidNumber');
  assert.deepEqual(parse('sparse', { factor: '2', phase: '2' }),
    { field: 'phase', key: 'fcEditor.range', vars: { min: 0, max: 1 } });
  assert.equal(parse('sparse', { factor: '1.5' }).field, 'factor');
});

test('Fc editor omits zoom aliases and sources that would create a cycle', () => {
  const names = ['C1', 'C2', 'Zc1', 'Fc1', 'Fc2', 'Fc3'];
  const options = { isZoom: (n) => n === 'Zc1', zooms: { Zc1: { source: 'Fc1' } }, defs: {
    Fc1: { name: 'Fc1', ...recipe('absolute') },
    Fc2: { name: 'Fc2', ...recipe('absolute', ['Zc1']) },
    Fc3: { name: 'Fc3', ...recipe('invert', ['Fc2']) },
  } };
  assert.deepEqual(editorSources(names, options), ['C1', 'C2', 'Fc1', 'Fc2', 'Fc3']);
  assert.deepEqual(editorSources(names, { ...options, edit: 'Fc1' }), ['C1', 'C2']);
});

test('Fc editor defaults Source 2 relative to the edited recipe’s Source 1', () => {
  const names = ['C1', 'C2', 'C3'];
  const visible = { C1: true, C2: true, C3: false };
  const def = recipe('invert', ['C2']);
  assert.deepEqual(defaultSources(names, { visible, def }), ['C2', 'C1']);
  assert.deepEqual(defaultSources(names, { visible, selected: 'C3' }), ['C3', 'C1']);
  assert.deepEqual(defaultSources(names, { visible: { C2: true }, def }), ['C2', 'C2']);
});

test('Fc editor explains validation issues and identifies the field in English and Korean', () => {
  const check = (key, def, info, vars = { name: 'Fc1' }) => issueText({ key, vars }, def, info, t('en'));
  assert.ok(check('fc.units', recipe('ln'), { unit: 'V' }).text.includes('Rescale'));
  assert.equal(check('fc.domain', recipe('segment'), { segments1: 1 }).field, 'source1');
  assert.ok(check('fc.domain', recipe('deskew'), { hUnit: 'Hz' }).text.includes('seconds'));
  const sum = recipe('sum', ['C1', 'C2']);
  assert.ok(check('fc.units', sum, { hUnit: 's', secondHUnit: 'Hz' }).text.includes('horizontal'));
  assert.ok(check('fc.units', sum, { unit: 'V', secondUnit: 'A' }).text.includes('V and A'));
  assert.equal(check('fc.units', recipe('rescale', ['C1'], { override: 'V**' }), {}).field, 'override');
  assert.ok(check('fc.parameter', recipe('segment'), {}, { name: 'Fc1', param: 'index' }).text.includes('“Segment”'));
  assert.equal(check('fc.pairing', sum, { segments2: 2 }).field, 'source2Segment');
  assert.equal(check('fc.source-read', sum, {}, { name: 'Fc1', source: 'C2' }).field, 'source2');
  assert.ok(issueText({ key: 'fc.pairing', vars: { name: 'Fc1' } }, sum, { segments1: 3 }, t('ko')).text.includes('세그먼트'));
});

test('Fc defaults compare equal while changes to the operator, sources or unit do not', () => {
  assert.ok(sameRecipe(recipe('rescale'), recipe('rescale', ['C1'], { multiplier: 1 })));
  assert.ok(!sameRecipe(recipe('rescale'), recipe('rescale', ['C1'], { override: '' })));
  assert.ok(!sameRecipe(recipe('absolute'), recipe('invert')));
  assert.ok(!sameRecipe(recipe('absolute'), recipe('absolute', ['C2'])));
});

test('Fc model and editor messages have matching English and Korean keys and placeholders', () => {
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const table of [MODEL, I18N]) {
    assert.deepEqual(Object.keys(table.en), Object.keys(table.ko));
    for (const [key, en] of Object.entries(table.en)) {
      assert.deepEqual(placeholders(en), placeholders(table.ko[key]), key);
      assert.ok(!Object.keys(FORBIDDEN_KO_TERMS).some((term) => table.ko[key].includes(term)), key);
    }
  }
  for (const suffix of [
    'definition', 'name', 'operator', 'arity', 'source-name', 'params', 'parameter', 'collision', 'cycle', 'source',
    'source-read', 'source-grid', 'domain', 'units', 'pairing', 'empty', 'grid', 'short-segment', 'fft-segments',
    'session-display', 'session-shape', 'session-version', 'session-limit', 'memory', 'memory-size', 'failed',
  ]) assert.ok(MODEL.en['fc.' + suffix], suffix);
});
