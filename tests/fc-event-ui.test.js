import { assert, test } from './harness.js';
import { FC_OPERATORS } from '../js/fc-model.js';
import { createRunner } from '../js/compute-jobs.js';
import { createAbort } from '../js/range-decode.js';
import { createEventFcActions, eventEditorFields, eventFieldsNeeded, fcMeasurementHeader, fcMeasurementSource,
  readEventEditorFields } from '../js/fc-event-ui.js';

test('measurement sources read a calibrated Fc on its own unequal segment grids', async () => {
  const data = Int16Array.of(100, 200, 300, 400, 500, 600, 700);
  const calls = [];
  const trace = {
    name: 'Fc1', count: data.length, dt: 1, t0: 0, hUnit: 's', vUnit: 'V', gain: .5, offset: 5,
    segments: { S: 2, parts: [{ first: 0, count: 3, t0: 0 }, { first: 3, count: 4, t0: 1 }] },
    readRawRange: async (first, end) => (calls.push([first, end]), data.subarray(first, end)),
  };
  const header = fcMeasurementHeader(trace);
  assert.equal(header.segmentCount, 2);
  const source = fcMeasurementSource(trace, { tStart: 1, tEnd: 2 });
  assert.deepEqual(source.segments, [
    { first: 1, base: 0, count: 2, t0: 0 },
    { first: 3, base: 3, count: 2, t0: 1 },
  ]);
  const runner = createRunner({ readSource: () => source });
  const result = await runner.submit({ id: 'p', generation: 0, kind: 'measure',
    spec: { source: 'Fc1', edges: false, range: { segment: 1 } } });
  assert.equal(result.segments[0].measurements.values.max, 245);
  assert.deepEqual(calls, [[3, 5]]);
});

test('menu creation resolves automatic event settings before submitting a single recipe', async () => {
  const submissions = [];
  const changes = [];
  const created = [];
  const column = { param: 'periodAtLevel', source: 'C1', levels: [{ value: .25, unit: 'absolute', slope: 'falling', hysteresis: 4 }] };
  const actions = createEventFcActions({
    runner: { submit: async (job) => {
      submissions.push(job);
      return { segments: [{ edges: { parameters: { periodAtLevel: { count: 7, min: 0.1, max: 0.2 } } },
        measurements: { values: {} } }] };
    }, cancel: () => {} },
    t: (key) => key, sourceOf: (n) => n, readySource: async () => true,
    describeSource: () => ({ src: 'C1', name: 'C1' }),
    create: async (recipe) => { created.push(recipe); return { name: 'Fc1' }; },
    table: () => ({ setBusy: (vars) => changes.push(vars), flash: () => assert.ok(false) }),
  });
  const task = actions.make({ op: 'trend', col: column, profile: 'wavesurfer' });
  await actions.make({ op: 'trend', col: column, profile: 'wavesurfer' });
  await task;
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0].spec.edges.atLevel, {
    level: { value: .25, unit: 'absolute' }, slope: 'falling', hysteresis: { value: 4, unit: 'percent' },
  });
  assert.equal(submissions[0].spec.window, null);
  assert.equal(submissions[0].spec.edges.retainEvents, false);
  assert.deepEqual(created, [
    { op: 'trend', sources: ['C1'], params: { param: 'periodAtLevel', profile: 'wavesurfer',
      level: .25, levelUnit: 'absolute', slope: 'falling', hysteresis: 4, values: 7 } },
  ]);
  assert.deepEqual(changes, [{ param: 'per@lv', source: 'C1' }, null]);
});

test('disposing or aborting a recipe resolution cancels its own runner job', async () => {
  const ids = [];
  const cancelled = [];
  let reject;
  const actions = createEventFcActions({
    runner: { submit: (job) => {
      ids.push(job.id);
      return new Promise((_, no) => { reject = no; });
    }, cancel: (id) => { cancelled.push(id); reject(Object.assign(new Error('abort'), { name: 'AbortError' })); } },
    sourceOf: (n) => n, readySource: async () => true,
  });
  const controller = createAbort();
  const params = { param: 'mean', profile: 'hdo' };
  const recipe = { op: 'trend', sources: ['C1'], params };
  const pending = actions.resolve(recipe, { signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  await assert.rejects(() => pending, /abort/);
  assert.deepEqual(cancelled, ids);
  assert.deepEqual(params, { param: 'mean', profile: 'hdo' });
  actions.dispose();
});

test('event editor fields only expose applicable settings and save explicit resolved values', () => {
  const track = eventEditorFields('track', {}, 'wavesurfer');
  assert.ok(!track.find(({ key }) => key === 'param').options.includes('mean'));
  assert.equal(track.find(({ key }) => key === 'profile').value, 'wavesurfer');
  const fields = eventEditorFields('histogram', { mode: 'measurement', param: 'timeAtLevel', eventRange: 'fixed' });
  assert.ok(['levelUnit', 'slope', 'hysteresis', 'tStart', 'tEnd'].every((key) => fields.some((field) => field.key === key)));
  const good = readEventEditorFields('histogram', { mode: 'measurement', param: 'period', eventRange: 'fixed',
    tStart: '2 ms', tEnd: '8 ms', bins: '64', min: '', max: '', maxEvents: '12' }, FC_OPERATORS.histogram.params);
  assert.deepEqual(good, { params: { mode: 'measurement', param: 'period', tStart: .002, tEnd: .008, bins: 64, maxEvents: 12 } });
  assert.equal(eventFieldsNeeded({ op: 'histogram', ...good }), true);
  assert.equal(readEventEditorFields('trend', { eventRange: 'fixed', tStart: '2', tEnd: '1' },
    FC_OPERATORS.trend.params).key, 'fcEditor.eventRangeOrder');
});
