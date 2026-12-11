import { test, assert } from './harness.js';
import { buildTrc } from './fixtures.js';
import { suggestThdF0 } from '../js/measure-suggest.js';
import { bindF0Suggestion } from '../js/measure-f0-editor.js';
import { createAbort, checkAborted } from '../js/range-decode.js';
import { createBudget, createRunner } from '../js/compute-jobs.js';
import { fromBytes } from '../js/lnb.js';
import { parseTrcHeader } from '../js/trc.js';
import { measureSource, traceReader } from '../js/measure-table.js';
import { measureOf } from '../js/measure-slots.js';
import { editorPatch } from '../js/measure-editor.js';

const h = { count: 120, segmentCount: 3, pointsPerSegment: 40, dt: 1, t0: 0, hUnit: 's',
  segments: [0, 2, 4].map((triggerOffset) => ({ triggerOffset })) };
const stub = (whole = null) => ({
  planF0: (count, dt) => ({ count, dt, blocks: [0, 4, 8], whole, bytes: 100, total: 12 }),
  async *f0Job(read, plan, { signal }) {
    for (const i of plan.blocks) {
      checkAborted(signal);
      await read(i, 4, { signal });
      yield { done: i + 4, total: plan.total };
    }
    return { status: 'ok', f0: 50.02 };
  },
});
const noPause = () => Promise.resolve();
const setup = (over = {}, budget = createBudget(200)) => ({
  h, window: { tStart: 6, tEnd: 17 }, f0: stub(), reserve: budget.reserve, release: budget.release,
  pause: noPause, read: (_, n) => new Float32Array(n), ...over,
});

test('THD suggestion reads only the requested segment and yields between pieces', async () => {
  for (const [segment, first] of [[null, 82], [0, 6]]) {
    const budget = createBudget(200), log = [];
    const options = setup({ segment, reserve(bytes) { log.push(['reserve', bytes]); return budget.reserve(bytes); },
      release(token) { budget.release(token); log.push(['release']); },
      read(f, n) { log.push(['read', f, n]); return new Float32Array(n); },
      onProgress(d, n) { log.push(['progress', d, n]); }, pause() { log.push(['pause']); },
    }, budget);
    const found = await suggestThdF0(options);
    assert.deepEqual([found.status, found.f0], ['ok', 50.02]);
    assert.deepEqual(log, [['reserve', 100], ['read', first, 4], ['progress', 4, 12], ['pause'],
      ['read', first + 4, 4], ['progress', 8, 12], ['pause'], ['read', first + 8, 4], ['progress', 12, 12], ['pause'], ['release']]);
    assert.equal(budget.available, 200);
  }
});

test('THD suggestion refuses unavailable sources and skips automatic whole-range work', async () => {
  for (const over of [{ h: null }, { h: { ...h, hUnit: 'Hz' } }, { h: { ...h, dt: 0 } },
    { h: { ...h, count: 0 } }, { h: { ...h, dt: Infinity } }, { window: { tStart: -50, tEnd: -10 } },
    { window: { tStart: -Infinity, tEnd: Infinity } }, { window: { tStart: 6, tEnd: 6 } },
    { window: { tStart: 6, tEnd: 17, unit: 'Hz' } }, { segment: 3 }]) {
    const r = await suggestThdF0(setup({ ...over, reserve() { throw new Error('unexpected reservation'); } }));
    assert.equal(r.status, 'unavailable');
  }
  const whole = { first: 0, count: 8, factor: 2 };
  const options = setup({ f0: stub(whole), auto: true, reserve() { throw new Error('unexpected reservation'); } });
  assert.equal((await suggestThdF0(options)).status, 'skipped');
  assert.equal((await suggestThdF0(setup({ f0: stub(whole) }))).status, 'ok');
});

test('THD suggestion reports budget exhaustion before reading', async () => {
  const r = await suggestThdF0(setup({ read() { throw new Error('unexpected read'); } }, createBudget(75)));
  assert.deepEqual(r, { status: 'memory', vars: { bytes: 100, available: 75 } });
});

test('THD suggestion closes the generator and releases memory on cancellation and read failure', async () => {
  for (const cancel of [true, false]) {
    const budget = createBudget(200), control = createAbort(), f0 = stub(), normal = f0.f0Job;
    let reads = 0, closed = 0;
    f0.f0Job = (...args) => {
      const it = normal(...args);
      return { next: () => it.next(), return: () => { closed++; return it.return(); } };
    };
    const r = await suggestThdF0(setup({ f0, signal: control.signal, read() {
      reads++;
      if (cancel) { control.abort(); return new Float32Array(4); }
      throw new Error('synthetic short read');
    } }, budget));
    assert.equal(r.status, cancel ? 'aborted' : 'failed');
    if (!cancel) assert.equal(r.vars.detail, 'synthetic short read');
    assert.deepEqual([reads, closed, budget.available], [1, 1, 200]);
  }
});

test('THD suggestion resolves a harmonic signal and flags competing tones', async () => {
  const count = 100000, dt = 1e-4, budget = createBudget(16 * 2 ** 20), tau = 2 * Math.PI;
  const find = (amplitude, second) => suggestThdF0({
    h: { count, dt, t0: 0, hUnit: 'S' }, window: null, pause: noPause, auto: true,
    reserve: budget.reserve, release: budget.release,
    read: (first, n) => Float64Array.from({ length: n },
      (_, i) => 2 + Math.sin(tau * 50.02 * (first + i) * dt) + amplitude * Math.sin(tau * second * (first + i) * dt)),
  });
  const good = await find(0.1, 150.06);
  assert.equal(good.status, 'ok');
  assert.close(good.f0, 50.02, 0.02 / 50.02);
  assert.equal((await find(1, 61)).status, 'ambiguous');
  assert.equal(budget.available, 16 * 2 ** 20);
});

test('An applied THD suggestion measures the same bounded range through the real trace reader', async () => {
  const length = 2048, dt = 1 / length, gain = 1e-4, frequency = 50.02;
  const raw = Int16Array.from({ length: length * 2 }, (_, i) => {
    const phase = 2 * Math.PI * frequency * (i - length) * dt;
    return i < length ? 0 : Math.round((2 + Math.sin(phase) + 0.1 * Math.sin(3 * phase)) / gain);
  });
  const bytes = buildTrc({ dt, gain, raw, segments: 2, trigTimes: [[0, 0], [1, 0]] });
  const h = parseTrcHeader(bytes, bytes.length), source = fromBytes(bytes), entry = { offset: 0 };
  const read = traceReader(h, { source, entry });
  const runner = createRunner({ readSource: (_, { job }) => measureSource(h, job.spec.window, read) });
  const short = await suggestThdF0({ h, window: { tStart: 0, tEnd: 2 * dt, unit: 's' }, segment: 1, read,
    reserve: runner.reserve, release: runner.release, pause: noPause });
  assert.equal(short.status, 'too-short');
  const options = { h, window: null, read, reserve: runner.reserve, release: runner.release, pause: noPause };
  const found = await suggestThdF0(options);
  assert.equal(found.status, 'ok');
  assert.close(found.f0, frequency, 0.02 / frequency);
  assert.equal((await suggestThdF0({ ...options, segment: 0 })).status, 'no-peak');
  const { patch } = editorPatch({ param: 'thd', source: 'C1', range: 'record', f0From: 'suggested',
    f0: String(Number(found.f0.toPrecision(10))) }, {});
  const result = await runner.submit({ id: 'm1', generation: 0, kind: 'measure',
    spec: { source: 'C1', window: null, thd: patch.thd } });
  assert.close(result.segments[1].measurements.thd.value, 10, 0.005);
});

test('THD editor suggestion changes only its output until Use and ignores a late cancelled result', async () => {
  const element = (value = '') => {
    const events = new Map();
    return { value, textContent: '', addEventListener: (type, fn) => events.set(type, fn),
      emit: (type) => events.get(type)() };
  };
  const f0 = element('50'), button = element(), use = element(), output = element();
  const nodes = { '[data-act="suggest-f0"]': button, '[data-act="use-f0"]': use, '.measure-f0-suggestion': output };
  const form = { elements: { f0 }, querySelector: (s) => nodes[s] };
  let resolve, signal;
  const suggestion = bindF0Suggestion(form, { t: (key) => key, request(options) {
    signal = options.signal;
    options.onProgress();
    return new Promise((r) => { resolve = r; });
  } });
  const good = { status: 'ok', f0: 50.0200001234567 };
  const stopped = suggestion.start(false);
  button.emit('click');
  resolve(good);
  await stopped;
  assert.equal(signal.aborted, true);
  assert.equal(output.textContent, '');
  assert.equal(use.hidden, true);
  const current = suggestion.start(true);
  resolve(good);
  await current;
  assert.equal(f0.value, '50');
  assert.equal(suggestion.from(), 'entered');
  assert.equal(use.hidden, false);
  use.emit('click');
  assert.equal(f0.value, '50.02000012');
  assert.equal(suggestion.from(), 'suggested');
  f0.emit('input');
  assert.equal(suggestion.from(), 'entered');
  use.emit('click');
  suggestion.sourceChanged();
  assert.equal(suggestion.from(), 'entered');
});

test('A superseded THD suggestion releases its budget before the next request can start', async () => {
  const node = () => ({ addEventListener() {}, textContent: '' });
  const f0 = node(), button = node(), use = node(), output = node();
  const controls = { '[data-act="suggest-f0"]': button, '[data-act="use-f0"]': use, '.measure-f0-suggestion': output };
  const form = { elements: { f0 }, querySelector: (key) => controls[key] };
  const budget = createBudget(1), calls = [];
  const suggestion = bindF0Suggestion(form, { t: (key, vars) => vars?.f0 ?? key, async request({ signal }) {
    const token = budget.reserve(1);
    try { return await new Promise((resolve) => calls.push({ signal, resolve })); }
    finally { budget.release(token); }
  } });
  const first = suggestion.start(false), second = suggestion.start(true), latest = suggestion.start(true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve({ status: 'ok', f0: 25 });
  await first;
  await second;
  assert.equal(calls.length, 2);
  assert.equal(calls[1].signal.aborted, false);
  calls[1].resolve({ status: 'ok', f0: 50 });
  await latest;
  assert.ok(output.textContent.startsWith('50'));
  assert.equal(budget.available, 1);
});

test('THD session and editor preserve suggestion provenance with entered as the legacy default', () => {
  const slots = ['suggested', 'entered', 'other', undefined].map((f0From, i) => ({
    slot: `P${i + 1}`, param: 'thd', source: 'C1', thd: { frequency: 50, f0From },
  }));
  const saved = measureOf({ version: 1, show: true, stats: true, slots }, { isName: (n) => n === 'C1' });
  assert.deepEqual(saved.slots.map((s) => s.thd.f0From), ['suggested', 'entered', 'entered', 'entered']);
  const { patch } = editorPatch({ ...slots[0], f0: '50.02000012', f0From: 'suggested' }, {});
  assert.deepEqual(patch.thd, { frequency: 50.02000012, window: 'hann', f0From: 'suggested' });
});
