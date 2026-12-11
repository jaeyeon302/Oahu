import { test, assert } from './harness.js';
import { editorPatch, I18N, KEEP } from '../js/measure-editor.js';
import { EDIT_PARAMS } from '../js/measure-slots.js';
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
  assert.deepEqual(parse({ param: 'thd' }).patch.thd, { frequency: 50, window: 'hann' });
  assert.deepEqual(parse({ param: 'thd', f0: '1.2 kHz', thdWindow: 'rectangular' }).patch.thd,
    { frequency: 1200, window: 'rectangular' });
  assert.equal(parse({ param: 'thd', thdWindow: '' }).patch.thd.window, 'hann');
  for (const f0 of ['0', 'abc']) assert.equal(parse({ param: 'thd', f0 }).error.key, 'measure.invalidFrequency');
});

test('measurement editor strings have matching parameters and placeholders in English and Korean', () => {
  const { en, ko } = I18N;
  const vars = (str) => [...str.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ko).sort());
  for (const id of EDIT_PARAMS) assert.ok(en[`measure.param.${id}`]);
  for (const key of Object.keys(en)) {
    assert.deepEqual(vars(en[key]), vars(ko[key]), key);
    for (const term of Object.keys(FORBIDDEN_KO_TERMS)) assert.ok(!ko[key].includes(term), key);
  }
});
