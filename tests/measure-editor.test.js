import { test, assert } from './harness.js';
import { bindCalcValidation, editorPatch, I18N, KEEP, thdSuggestionRange } from '../js/measure-editor.js';
import { EDIT_PARAMS } from '../js/measure-slots.js';
import { bindMeasureSettings } from '../js/measure-settings.js';
import { FORBIDDEN_KO_TERMS } from '../tools/i18n-lint.js';

const fields = { param: 'mean', source: 'C1', range: 'window', start: '-1m', end: '1m',
  segmentMode: 'all', segment: '2', f0: '50', thdWindow: 'hann' };
const parse = (f = {}, ctx = {}) => editorPatch({ ...fields, ...f }, { unit: 's', segments: 3, ...ctx });

test('measurement editor validates its parameter, source and fixed bounds', () => {
  assert.equal(parse({ param: '' }).error.field, 'param');
  assert.equal(parse({ source: '' }).error.field, 'source');
  assert.deepEqual(parse({ param: KEEP, source: '' }), { patch: null });
  assert.deepEqual(parse({ range: 'fixed' }).patch.range, { mode: 'fixed', tStart: -0.001, tEnd: 0.001, unit: 's' });
  assert.deepEqual(parse({ range: 'record' }).patch.range, { mode: 'record' });
  assert.equal(parse({ range: 'fixed', start: '1m', end: '-1m' }).error.key, 'measure.invalidRange');
  assert.deepEqual(parse({ range: 'fixed' }, { unit: null }).error,
    { field: 'start', key: 'measure.unitWait', vars: { name: 'C1' } });
  for (const sourceError of ['compute.status.missing-source', 'compute.status.read-failed']) {
    assert.deepEqual(parse({ range: 'fixed' }, { unit: null, sourceError }).error,
      { field: 'source', key: sourceError, vars: { name: 'C1' } });
  }
  assert.deepEqual(parse({ range: 'fixed' }, { unit: '' }).patch.range,
    { mode: 'fixed', tStart: -0.001, tEnd: 0.001, unit: '' });
  for (const end of ['5k', '5 kHz']) {
    assert.deepEqual(parse({ range: 'fixed', start: '0', end }, { unit: 'Hz' }).patch.range,
      { mode: 'fixed', tStart: 0, tEnd: 5000, unit: 'Hz' });
  }
  const f = { range: 'fixed', param: 'thd', start: '0.333333', end: '1', f0: '50.1235' };
  const exact = { start: 1 / 3, f0: 50.123456 };
  const p = parse(f, { shown: { start: f.start, f0: f.f0 }, exact }).patch;
  assert.equal(p.range.tStart, exact.start);
  assert.equal(p.thd.frequency, exact.f0);
});

test('measurement editor counts segments from one and checks THD input', () => {
  const one = { segmentMode: 'one' };
  assert.equal(parse(one).patch.segment, 1);
  assert.deepEqual(parse({ ...one, segment: '4' }).error, { field: 'segment', key: 'measure.invalidSegment', vars: { count: 3 } });
  assert.equal(parse({ ...one, segment: '7' }, { segments: null }).patch.segment, 6);
  for (const segment of ['0', '1.5', '1e20']) {
    assert.equal(parse({ ...one, segment }, { segments: null }).error.key, 'measure.invalidSegmentAny');
  }
  assert.equal(parse(one, { segments: 1 }).patch.segment, 'all');
  assert.deepEqual(parse({ param: 'thd' }).patch.thd, { frequency: 50, window: 'hann', f0From: 'entered' });
  assert.deepEqual(parse({ param: 'thd', f0: '1.2 kHz', thdWindow: 'rectangular' }).patch.thd,
    { frequency: 1200, window: 'rectangular', f0From: 'entered' });
  assert.equal(parse({ param: 'thd', thdWindow: '' }).patch.thd.window, 'hann');
  for (const f0 of ['0', 'abc']) assert.equal(parse({ param: 'thd', f0 }).error.key, 'measure.invalidFrequency');
});

test('THD suggestion can use saved fixed bounds while the source header loads', () => {
  const f = { ...fields, param: 'thd', range: 'fixed', f0: '', segmentMode: 'one' };
  assert.deepEqual(thdSuggestionRange(f, { unit: null, segments: null }, 's'), {
    window: { mode: 'fixed', tStart: -0.001, tEnd: 0.001, unit: 's' }, segment: 1,
  });
  assert.equal(thdSuggestionRange(f, { unit: null, segments: null }, null), null);
  assert.equal(thdSuggestionRange(f, { unit: 's', segments: 1 }, 'Hz').segment, 'all');
});

test('measurement editor strings have matching parameters and placeholders in English and Korean', () => {
  const { en, ko } = I18N;
  const vars = (str) => [...str.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ko).sort());
  for (const id of EDIT_PARAMS) assert.ok(en[id === 'calc' ? 'measure.calc.param' : `measure.param.${id}`]);
  for (const key of Object.keys(en)) {
    assert.deepEqual(vars(en[key]), vars(ko[key]), key);
    for (const term of Object.keys(FORBIDDEN_KO_TERMS)) assert.ok(!ko[key].includes(term), key);
  }
});

test('CALC leaves both operands invalid when an operand change still makes a cycle', () => {
  function operand() {
    const attrs = new Map();
    let onInput;
    return { getAttribute: (name) => attrs.get(name) ?? null, setAttribute: (name, value) => attrs.set(name, value),
      removeAttribute: (name) => attrs.delete(name), addEventListener: (_, listener) => { onInput = listener; },
      focus() {}, input() { onInput?.(); } };
  }
  const calcA = operand(), calcB = operand(), apply = {}, error = { hidden: true };
  const form = { elements: { calcA, calcB }, querySelector: (s) => s === '.trace-editor-error' ? error : apply,
    querySelectorAll: () => [] };
  const validate = bindCalcValidation(form, (key) => key, 'P1');
  validate(true);
  calcA.input();
  validate(true);
  assert.ok(apply.disabled && !error.hidden);
  for (const select of [calcA, calcB]) {
    assert.equal(select.getAttribute('aria-invalid'), 'true');
    assert.equal(select.getAttribute('aria-describedby'), error.id);
  }
  validate(false);
  assert.ok(!apply.disabled && error.hidden);
  for (const select of [calcA, calcB]) assert.equal(select.getAttribute('aria-invalid'), null);
});

test('Editor validates both pair levels and histogram arguments', () => {
  const pair = { param: 'setup', source2: 'Zc1', level0: '75', levelUnit0: 'percent', slope0: 'rising', hysteresis0: '10',
    level1: '-500 mV', levelUnit1: 'absolute', slope1: 'falling', hysteresis1: '0', byIndex: true };
  const edit = (options) => parse({ ...pair, ...options }, { vUnits: ['V', 'V'] });
  assert.equal(edit({ source2: '' }).error.field, 'source2');
  assert.equal(edit({ level0: '101' }).error.field, 'level0');
  assert.equal(edit({ hysteresis1: '-1' }).error.field, 'hysteresis1');
  const { patch } = edit({});
  assert.equal(patch.pairing, 'byIndex');
  assert.deepEqual(patch.levels, [{ value: 75, unit: 'percent', slope: 'rising', hysteresis: 10 },
    { value: -0.5, unit: 'absolute', slope: 'falling', hysteresis: 0 }]);
  assert.equal(edit({ param: 'phase', level0: 'invalid' }).patch.levels, null);
  assert.deepEqual(parse({ param: 'popatx', histArg: '500mV' }, { unit: 'V' }).patch.args, { x: 0.5 });
  assert.equal(parse({ param: 'pctl', histArg: '105' }).error.field, 'histArg');
  assert.equal(parse({ param: 'xapk', histArg: '0' }).error.field, 'histArg');
  assert.equal(parse({ param: 'fwxx', histArg: '' }).patch.args, undefined);
});

test('The editor preserves a saved by-index choice while a sequence header is pending', () => {
  const label = { firstElementChild: {}, lastElementChild: {} };
  const input = (value) => ({ value, closest: () => label });
  const elements = {
    param: input('phase'), source: input('C1'), source2: input('C2'), histArg: input(''),
    skewAtLevel: input(''), byIndex: input(''),
  };
  elements.source2.options = [];
  for (const i of [0, 1]) {
    for (const key of ['level', 'levelUnit', 'slope', 'hysteresis']) elements[key + i] = input('');
  }
  const pairing = {};
  const form = { elements, querySelector: (selector) => selector === '.measure-pair-index' ? pairing : {} };
  let segments = null;
  const settings = bindMeasureSettings(form, {
    record: { param: 'phase', pairing: 'byIndex', source2: 'C2' }, t: (key) => key,
    sources: [{ name: 'C2', label: 'C2' }], segmentsOf: () => segments,
  }, 'C2', () => {});
  settings.refresh('C1', 3);
  assert.equal(pairing.hidden, true);
  assert.equal(parse({ param: 'phase', ...settings.fields() }).patch.pairing, 'byIndex');
  segments = 3;
  settings.refresh('C1', 3);
  assert.equal(pairing.hidden, false);
  segments = 1;
  settings.refresh('C1', 3);
  assert.equal(parse({ param: 'phase', ...settings.fields() }).patch.pairing, 'verified');
  segments = 3;
  settings.refresh('C1', 3);
  elements.byIndex.checked = false;
  assert.equal(parse({ param: 'phase', ...settings.fields() }).patch.pairing, 'verified');
});

test('all selectable measurements have English and Korean descriptions', () => {
  for (const param of [...EDIT_PARAMS, 'imported']) {
    for (const lang of ['en', 'ko']) {
      assert.ok(I18N[lang][`measure.description.${param}`]?.trim(), `${lang} ${param}`);
    }
  }
});
