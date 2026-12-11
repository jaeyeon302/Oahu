import { assert, test } from './harness.js';
import { FC_OPERATORS, I18N as MODEL } from '../js/fc-model.js';
import { FC_EDITOR_OPS, I18N, defaultSources, editorSources, eresEditorFields, issueText, operatorText, paramFields,
  readCoefficients, readParams, sameRecipe, streamEditorInfo } from '../js/fc-editor.js';
import { I18N as DETAIL } from '../js/eres-detail.js';
import { defaultSavedSweepCount } from '../js/fc-stream-editor.js';
import { fftEditorNotices, fftPreview } from '../js/fc-fft-editor.js';
import { I18N as LSS } from '../js/lss-defs.js';
import { FORBIDDEN_KO_TERMS } from '../tools/i18n-lint.js';

const t = (lang) => (key, vars = {}) => (I18N[lang][key] ?? MODEL[lang][key] ?? DETAIL[lang][key] ?? LSS[lang][key] ?? key)
  .replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '');
const recipe = (op, sources = ['C1'], params = {}) => ({ op, sources, params });
const parse = (op, values, info) => readParams(op, values, info);

test('Fc editor offers arithmetic, streaming and measurement operators with their catalog arity', () => {
  const ids = FC_EDITOR_OPS.flatMap(({ ops }) => ops);
  assert.deepEqual(ids, [
    'sum', 'difference', 'product', 'ratio', 'absolute', 'invert', 'reciprocal', 'square', 'sqrt',
    'exp', 'exp10', 'ln', 'log10', 'rescale', 'deskew', 'segment', 'sparse', 'interpolate', 'sinx', 'derivative', 'integral',
    'eres', 'fir', 'iir', 'average', 'envelope',
    'trend', 'track', 'histogram', 'correlate',
    'fft', 'fftAverage', 'phaseShift', 'spack',
  ]);
  assert.deepEqual(ids.map((id) => FC_OPERATORS[id].arity), ids.map((id, i) => i < 4 || id === 'correlate' || id === 'phaseShift' ? 2 : 1));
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

test('B5 filter coefficient fields parse exact values and validate both IIR layouts', () => {
  assert.deepEqual(readCoefficients(' -1.25, +.5 2e-3\t1E2 ').values, [-1.25, 0.5, 0.002, 100]);
  for (const invalid of ['', '  ', ',1', '1,,2', '1, ,2', '1,', 'Infinity', 'NaN', '1e999', '0x10', '2m']) {
    assert.equal(readCoefficients(invalid).key, 'fcEditor.stream.coefficients', invalid);
  }
  assert.equal(readCoefficients(new Array(1025).fill(1).join(',')).key, 'fcEditor.stream.coefficients');
  assert.equal(parse('iir', { layout: 'direct', a: '0' }).key, 'fcEditor.stream.denominator');
  assert.equal(parse('iir', { a: '1e-300', b: '1e300' }).field, 'b');
  assert.equal(parse('iir', { layout: 'cascade', sectionCount: 0 }).field, 'layout');
  assert.equal(parse('iir', { layout: 'cascade', sectionCount: 33 }).field, 'layout');
  const exact = 0.12345678901234566;
  const sections = [{ b: [exact, -0], a: [1, -0.5] }, { b: [2], a: [1] }];
  const def = recipe('iir', ['C1'], { sections });
  const fields = paramFields('iir', def);
  const values = Object.fromEntries(fields.map(({ key, value }) => [key, value]));
  const parsed = parse('iir', { ...values, sectionCount: 2, a: '0', b: 'invalid' });
  assert.equal(parsed.params.sections[0].b[0], exact);
  assert.equal(parsed.params.sections[0].b[1], -0);
  assert.ok(sameRecipe(def, { ...def, ...parsed }));
  assert.equal(Object.hasOwn(parsed.params, 'a'), false);
  assert.deepEqual(parse('iir', { layout: 'direct', b: '1', a: '2', 'section-0-a': '0' }), { params: { b: [1], a: [2] } });
  assert.equal(parse('iir', { ...values, sectionCount: 2, 'section-1-a': '0' }).field, 'section-1-a');
});

test('B5 editor settings distinguish an explicit time, requested sweeps, and effective overlap', () => {
  const integral = recipe('integral', ['C1']);
  assert.equal(paramFields('integral', integral, { unit: 'V' }).find(({ key }) => key === 'adder').labelVars.unit, 'V');
  assert.deepEqual(parse('integral', { start: '', multiplier: '1', adder: '0' }), { params: {} });
  assert.deepEqual(parse('integral', { start: '0 s', adder: '25m', printedFormula: true }),
    { params: { adder: 0.025, start: 0, printedFormula: true } });
  const scaled = parse('integral', { start: '1E-3 ms', multiplier: '2E-3 k', adder: '3E2 m' }).params;
  assert.close(scaled.start, 1e-6, 1e-15);
  assert.equal(scaled.multiplier, 2);
  assert.close(scaled.adder, 0.3, 1e-15);
  assert.equal(parse('integral', { start: '2 Ns' }).field, 'start');
  assert.equal(parse('integral', { start: 'later' }).field, 'start');
  assert.equal(parse('integral', { multiplier: '-2e15' }).field, 'multiplier');
  const envelope = recipe('envelope', ['C1'], { sweeps: 7 });
  assert.equal(paramFields('envelope', recipe('envelope'), { newSweepCount: 3 })[0].value, '3');
  assert.equal(paramFields('envelope', envelope, { newSweepCount: 3 })[0].value, '7');
  assert.equal(defaultSavedSweepCount('envelope', 1), undefined);
  assert.equal(defaultSavedSweepCount('envelope', 4, 'derivative'), 4);
  assert.equal(defaultSavedSweepCount('envelope', 4, 'envelope'), undefined);
  assert.equal(defaultSavedSweepCount('average', 2_000_000), 1_000_000);
  assert.deepEqual(parse('average', { mode: 'continuous', weightSweeps: '1', firstSweeps: '3' }),
    { params: { mode: 'continuous' } });
  assert.equal(parse('envelope', { firstSweeps: '1000001' }).field, 'firstSweeps');
  const segments = [{ first: 0, count: 5, t0: 0 }, { first: 5, count: 3, t0: 0.5 }];
  const info = streamEditorInfo(envelope, { segments, dt: 1, hUnit: 'Hz' });
  assert.deepEqual(info.notices.find(({ key }) => key.endsWith('.used')).vars, { used: 2, total: 2 });
  assert.ok(info.notices.some(({ key }) => key.endsWith('.overlap')));
  assert.ok(info.notices.some(({ key }) => key.endsWith('.interpolated')));
  assert.ok(info.notices.some(({ key, vars }) => key.endsWith('.axis') && vars.unit === 'Hz'));
  assert.ok(info.notices.every(({ key, vars }) => t('ko')(key, vars) !== key));
  const disjoint = streamEditorInfo(envelope, { segments: [segments[0], { ...segments[1], t0: 8 }], dt: 1 });
  assert.equal(disjoint.fieldError.key, 'fcEditor.stream.noOverlap');
  assert.deepEqual(disjoint.notices.find(({ key }) => key.endsWith('.used')).vars, { used: 2, total: 2 });
});

test('FFT editor round-trips custom length, one-based segment, window, output, DC and impedance', () => {
  const params = { segment: 1, length: 17, window: 'blackmanHarris', output: 'powerDensity',
    suppressDC: true, impedance: 100 };
  const info = { segments1: 4, unit: 'V' };
  const def = recipe('fft', ['C1'], params);
  const rows = paramFields('fft', def, info);
  const values = Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  assert.equal(values.segment, '2');
  assert.equal(values.lengthMode, 'custom');
  assert.deepEqual(parse('fft', { ...values, impedance: '0.1 kΩ' }, info).params, { lengthMode: 'exact', window: 'blackmanHarris', output: 'powerDensity',
    length: 17, segment: 1, suppressDC: true, impedance: 100 });
  assert.equal(parse('fft', { ...values, length: '4.5' }, info).field, 'length');
  assert.equal(parse('fft', { ...values, impedance: '0' }, info).field, 'impedance');
  assert.deepEqual(parse('fft', { ...values, lengthMode: 'zeroFill' }, info).params,
    { lengthMode: 'zeroFill', window: 'blackmanHarris', output: 'powerDensity', segment: 1, suppressDC: true, impedance: 100 });
  assert.ok(!paramFields('fft', def, { ...info, lengthChoice: 'truncate' }).some(({ key }) => key === 'length'));
  assert.ok(!paramFields('fft', def, { ...info, unit: 'A' }).some(({ key }) => key === 'impedance'));
  assert.deepEqual(parse('fftAverage', { sweeps: '', output: 'powerSpectrum' }, info).params, { lengthMode: 'scope' });
  assert.deepEqual(parse('fftAverage', { sweeps: '1', output: 'powerDensity' }, info).params,
    { lengthMode: 'scope', output: 'powerDensity', sweeps: 1 });
  assert.equal(parse('fftAverage', { sweeps: '5' }, info).field, 'sweeps');
  assert.equal(issueText({ key: 'fc.fft-segments', vars: { name: 'Fc1' } }, def, info, t('en')).field, 'sweeps');
  assert.equal(issueText({ key: 'fc.domain', vars: { name: 'Fc1' } }, def, info, t('ko')).field, 'source1');
  const issue = issueText({ key: 'fc.parameter', vars: { name: 'Fc1', param: 'length' } }, def, info, t('en'));
  assert.equal(issue.field, 'length');
  assert.ok(issue.text.includes('FFT points'));
});

test('FFT source errors and preview placeholders are localized in English and Korean', () => {
  const def = { name: 'Fc1', ...recipe('fftAverage', ['F1']) };
  const issue = { key: 'fc.domain', vars: { name: 'Fc1', source: 'F1' } };
  const en = issueText(issue, def, { hUnit: 'Hz', segments1: 3 }, t('en'));
  const ko = issueText(issue, def, { hUnit: 'Hz', segments1: 3 }, t('ko'));
  assert.equal(en.text, 'Choose a real source with a time axis and at least two saved segments.');
  assert.equal(en.field, 'source1');
  assert.equal(ko.field, 'source1');
  assert.ok(ko.text.includes('시간 축') && ko.text.includes('세그먼트'));
  assert.equal(issueText({ key: 'fc.empty', vars: { name: 'Fc1' } }, recipe('fft'), {}, t('en')).field, 'source1');
  const meta = { count: 500_001, fft: { used: 1_000_000, length: 1_000_000, bytes: 103_108_872, capped: true } };
  const preview = fftPreview(def, meta, 1024);
  assert.equal(preview.issue.key, 'fc.memory');
  for (const lang of ['en', 'ko']) {
    const translate = t(lang);
    const notes = fftEditorNotices(def, meta, preview, translate);
    assert.equal(notes.length, 3);
    assert.ok(notes[0].includes((1_000_000).toLocaleString()));
    assert.ok(notes[0].includes('MiB'));
    assert.ok(notes[1].includes((1_000_000).toLocaleString()));
    assert.equal(notes[2], translate('fcEditor.fftCompare'));
    assert.ok(translate('fc.fft-gap', { segment: 3 }).includes('3'));
    assert.ok(translate('fc.session-axis', { name: 'Fc1' }).includes('Fc1'));
  }
});

test('all selectable function operators have English and Korean descriptions', () => {
  for (const op of [...FC_EDITOR_OPS.flatMap(({ ops }) => ops), 'floor', 'roof']) {
    for (const lang of ['en', 'ko']) {
      assert.ok(I18N[lang][`fcEditor.description.${op}`]?.trim(), `${lang} ${op}`);
    }
  }
});
