import { assert, test } from './harness.js';
import { createBudget } from '../js/compute-jobs.js';
import { defaultColor, generatedColor } from '../js/colors.js';
import { createHistory } from '../js/history.js';
import { createFcAnnouncements, createFcCommands, createFcRuns, defaultFunctionOperator, fcColor, fcRecordWindow, fcStatusText, planFcAxisEdit,
  sortFcNames } from '../js/fc-scope.js';
import { deletePlan, I18N, validateFcDefinition } from '../js/fc-model.js';
import { traceMeta } from '../js/fc-range.js';
import { createAbort } from '../js/range-decode.js';
import { createAnnotations } from '../js/annotate.js';
import { FC_WORKER_ERROR } from '../js/fc-compute-client.js';

const def = (op = 'absolute', sources = ['C1'], params = {}, name = 'Fc1') => ({ name, op, sources, params });
const translate = (key, vars = {}) => (I18N.en[key] ?? key).replace(/\{(\w+)\}/g, (_, id) => vars[id]);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

function source(samples, options = {}) {
  const raw = Float64Array.from(samples);
  return { count: raw.length, dt: 1, t0: 0, hUnit: 's', vUnit: 'V', gain: 1, offset: 0,
    segments: [], rawRange: (first, end) => raw.subarray(first, end), ...options };
}

function rig({ defs, zooms = {}, inputs = { C1: source([1, 2, 3, 4]), C2: source([10, 20, 30, 40]) },
  pool = createBudget(), workBudget = createBudget(), read = (n) => inputs[n], computeClient, onReleased, fftSourceData, editDisplay } = {}) {
  const log = [];
  const state = { fc: defs ? { ...defs } : { Fc1: def('sum', ['C1', 'C2']) }, zoom: { ...zooms },
    data: {}, failed: {} };
  const sourceData = async (n) => {
    log.push(['read', n]);
    const value = await read(n);
    if (value) state.data[n] = value;
    else state.failed[n] = true;
    return value;
  };
  const runs = createFcRuns({
    defs: () => state.fc, zooms: () => state.zoom, sourceData, fftSourceData, pool, workBudget, computeClient, onReleased,
    onProgress: (n, progress) => log.push(['progress', n, progress]),
    onDone: (n) => log.push(['done', n]),
    onFail: (n) => log.push(['failed', n]),
    onDetach: (n) => log.push(['detach', n]),
    onTileError: (n) => log.push(['tile error', n]),
  });
  const history = createHistory();
  editDisplay?.init(history);
  const commands = createFcCommands({
    state, sourceData, fftSourceData, baseNames: Object.keys(inputs), t: translate, disposed: () => false,
    takenNames: () => [...Object.keys(inputs), ...Object.keys(state.fc), ...Object.keys(state.zoom), 'fC2'],
    meta: (n) => commands.describe(state.fc[n]).meta,
    commitCreate(recipe) {
      const { name } = recipe;
      history.perform({
        redo() { state.fc[name] = recipe; void runs.ensure(name); },
        undo() { commands.cancelEdit(name); runs.drop(name); delete state.fc[name]; },
      });
    },
    commitEdit(recipe, changes, install) {
      const { name } = recipe;
      const snapshots = editDisplay ? planFcAxisEdit(recipe, changes, { ...editDisplay.host, recipe: state.fc[name] })
        : { before: { def: state.fc[name] }, after: { def: recipe } };
      const apply = (next, initial) => {
        commands.cancelEdit(name);
        const children = initial ? changes.slice(1).map(({ name }) => name) : runs.invalidate(name);
        state.fc[name] = next.def;
        editDisplay?.apply(next);
        initial?.();
        for (const n of [name, ...children]) void runs.ensure(n);
      };
      history.perform({ redo() {
        const initial = install;
        install = null;
        apply(snapshots.after, initial);
      }, undo: () => apply(snapshots.before) });
    },
  }, runs);
  return { state, runs, commands, log, history };
}

test('Fc run reserves before progressing, streams summaries and replays bounded tiles', async () => {
  const { runs, log } = rig();
  const run = runs.start('Fc1', undefined, { onPlanned: () => log.push(['planned']) });
  const plan = await run.planned;
  assert.equal(plan.keepRaw, false);
  assert.equal(plan.raw, 0);
  const result = await run.done;
  assert.deepEqual(log[0], ['progress', 'Fc1', 0]);
  assert.ok(log.findIndex(([event]) => event === 'planned') < log.findIndex((e) => e[2] > 0));
  assert.deepEqual(log.filter(([e]) => e === 'done'), [['done', 'Fc1']]);
  assert.equal(runs.revision('Fc1'), 1);
  assert.equal(result.trace.rawRange(0, 4, { fetch: false }), null);
  assert.deepEqual([...await result.trace.readRawRange(0, 4)], [11, 22, 33, 44]);
  runs.dispose();
});

test('Fc dependency computation and invalidation run in opposite orders', async () => {
  const pool = createBudget();
  const { runs, log } = rig({ pool, defs: {
    // Insertion order differs from dependency order.
    Fc3: def('absolute', ['Fc2'], {}, 'Fc3'),
    Fc2: def('rescale', ['Fc1'], { multiplier: 2 }, 'Fc2'),
    Fc1: def('sum', ['C1', 'C2']),
  } });
  const child = await runs.ensure('Fc3');
  const parent = runs.result('Fc1');
  assert.deepEqual([...await child.trace.readRawRange(0, 4)], [22, 44, 66, 88]);
  assert.deepEqual(log.filter(([e]) => e === 'done').map(([, n]) => n), ['Fc1', 'Fc2', 'Fc3']);
  assert.deepEqual(runs.invalidate('Fc1'), ['Fc2', 'Fc3']);
  assert.deepEqual(log.filter(([e]) => e === 'detach').map(([, n]) => n), ['Fc3', 'Fc2', 'Fc1']);
  for (const result of [child, parent]) assert.throws(() => result.trace.rawRange(0, 4), /disposed/);
  assert.equal(pool.available, 512 * 2 ** 20);
});

test('Fc sources resolve zoom aliases to their full source records', async () => {
  const { runs, log } = rig({ defs: { Fc1: def('absolute', ['Zc1']) }, zooms: { Zc1: { source: 'C1' } } });
  const result = await runs.ensure('Fc1');
  assert.deepEqual(log.filter(([e]) => e === 'read'), [['read', 'C1']]);
  assert.deepEqual([...await result.trace.readRawRange(0, 4)], [1, 2, 3, 4]);
  runs.dispose();
});

test('Fc supersession during source loading leaves only the new run', async () => {
  const held = deferred(), entered = deferred();
  let calls = 0;
  const pool = createBudget();
  const { runs, log } = rig({ pool, read: () => {
    if (calls++ > 0) return source([5]);
    entered.resolve();
    return held.promise;
  } });
  const old = runs.start('Fc1', def());
  await entered.promise;
  const fresh = runs.start('Fc1', def());
  const result = await fresh.done;
  held.resolve(source([2]));
  assert.equal(await old.planned, null);
  assert.equal(await old.done, null);
  assert.equal(runs.result('Fc1'), result);
  assert.deepEqual(log.filter(([e]) => e === 'done' || e === 'failed'), [['done', 'Fc1']]);
  runs.dispose();
  assert.equal(pool.available, 512 * 2 ** 20);
});

test('Fc cancellation after planning releases both budgets without publishing a result', async () => {
  const input = deferred();
  const pool = createBudget(), workBudget = createBudget();
  const { runs, log } = rig({ pool, workBudget, inputs: { C1: source([1], {
    readRawRange: () => input.promise,
  }) } });
  const run = runs.start('Fc1', def());
  assert.ok(await run.planned);
  run.cancel();
  input.resolve(new Float64Array([1]));
  assert.equal(await run.done, null);
  assert.equal(pool.available, 512 * 2 ** 20);
  assert.equal(workBudget.available, 512 * 2 ** 20);
  assert.deepEqual(log.filter(([e]) => e === 'done' || e === 'failed'), []);
});

test('ERes announcements clear canceled work, retain the current notice and follow language changes', () => {
  let lang = 'en';
  const rendered = [];
  const t = (key, { name }) => I18N[lang][key].replace('{name}', name);
  const status = createFcAnnouncements(t, (text) => rendered.push(text));
  status.show('Fc1', { key: 'fc.waiting', vars: { name: 'Fc1' } });
  status.show('Fc1', { key: 'fc.waiting', vars: { name: 'Fc1' } });
  status.clear('Fc1');
  status.show('Fc1', { key: 'fc.waiting', vars: { name: 'Fc1' } });
  status.show('Fc2', { key: 'fc.ready', vars: { name: 'Fc2' } });
  status.clear('Fc1');
  lang = 'ko';
  status.refresh();
  assert.deepEqual(rendered, ['Computing Fc1.', '', 'Computing Fc1.', 'Fc2 is ready.', 'Fc2 계산 완료.']);
});

test('Fc refusal releases reservations and reports retained and work budgets', async () => {
  for (const which of ['pool', 'workBudget']) {
    const budget = createBudget(16);
    const { runs, log } = rig({ [which]: budget });
    const run = runs.start('Fc1', undefined, { onPlanned: () => log.push(['planned']) });
    assert.equal(await run.planned, null);
    assert.equal(await run.done, null);
    assert.equal(log.some(([e]) => e === 'planned'), false);
    const { key, vars } = runs.error('Fc1');
    assert.equal(key, 'fc.memory');
    assert.equal(vars.available, 16);
    assert.ok(vars.need > vars.available);
    assert.equal(budget.available, 16);
  }
  const pool = createBudget(), workBudget = createBudget();
  const { runs } = rig({ pool, workBudget });
  const run = runs.start('Fc1', undefined, { onPlanned() { throw { key: 'fc.collision' }; } });
  assert.equal(await run.done, null);
  assert.equal(runs.error('Fc1').key, 'fc.collision');
  assert.equal(pool.available, workBudget.available);
  assert.equal(pool.available, 512 * 2 ** 20);
});

test('Fc tile replay reserves scratch space and recovers when work memory is released', async () => {
  const budget = createBudget(32_768);
  const { runs } = rig({ workBudget: budget });
  const result = await runs.ensure('Fc1');
  const held = budget.reserve(32_767);
  let error = null;
  try { await result.trace.readRawRange(0, 4); }
  catch (failure) { error = failure; }
  assert.equal(error?.key, 'compute.memory-budget');
  assert.equal(budget.available, 1);
  budget.release(held);
  assert.deepEqual([...await result.trace.readRawRange(0, 4)], [11, 22, 33, 44]);
  assert.equal(budget.available, 32_768);
  runs.dispose();
});

test('ERes view tile refusal reports once, suppresses redraw retries, and can be cleared', async () => {
  const workBudget = createBudget(32_768);
  let reserves = 0;
  const reserve = workBudget.reserve;
  workBudget.reserve = (bytes) => { reserves++; return reserve(bytes); };
  const { runs, log } = rig({ defs: { Fc1: def('eres') }, workBudget });
  const result = await runs.ensure('Fc1');
  const held = workBudget.reserve(workBudget.available);
  const trace = result.trace;
  const wait = async (when) => {
    for (let i = 0; i < 200 && !when(); i++) await Promise.resolve();
    assert.ok(when());
  };
  const initial = reserves;
  assert.equal(trace.rawRange(0, 2), null);
  await wait(() => runs.error('Fc1')?.key === 'fc.read-result');
  workBudget.release(held);
  assert.equal(trace.rawRange(0, 2), null);
  await Promise.resolve();
  assert.equal(reserves, initial + 1);
  assert.deepEqual(log.filter(([event]) => event === 'tile error'), [['tile error', 'Fc1']]);
  assert.equal(runs.retryWorker('Fc1'), true);
  trace.rawRange(0, 2);
  await wait(() => trace.rawRange(0, 2, { fetch: false }) !== null);
  assert.equal(runs.error('Fc1'), null);
  assert.deepEqual([...trace.rawRange(0, 2, { fetch: false })], [1.5, 2.5]);
  runs.dispose();
});

test('ERes can retry a Worker crash from a visible dependent of a hidden parent', async () => {
  let crashed = true;
  const computeClient = { openRange({ range }) {
    if (crashed) throw Object.assign(new Error('Worker stopped'), { key: FC_WORKER_ERROR });
    return range;
  } };
  const { runs, log } = rig({ computeClient, inputs: { C1: source([1, 2, 3, 4, 5, 6]) }, defs: {
    Fc1: def('eres'),
    Fc2: def('eres', ['Fc1'], {}, 'Fc2'),
  } });
  assert.equal(await runs.ensure('Fc2'), null);
  assert.equal(runs.error('Fc2').key, FC_WORKER_ERROR);
  const oldRevision = runs.revision('Fc1');
  crashed = false;
  assert.equal(runs.retryWorker('Fc2'), true);
  assert.deepEqual(log.filter(([event]) => event === 'detach'), [['detach', 'Fc2'], ['detach', 'Fc1']]);
  const result = await runs.ensure('Fc2');
  assert.ok(runs.revision('Fc1') > oldRevision);
  assert.deepEqual([...await result.trace.readRawRange(0, 2)], [2, 3]);
  runs.dispose();
});

test('Fc creation reserves work for replaying cold source tiles before it records history', async () => {
  const workBudget = createBudget(7000);
  const { commands, runs, state, history } = rig({ defs: {}, workBudget });
  const parent = await commands.create(def());
  assert.ok(await runs.ensure(parent.name));
  const child = await commands.create(def('invert', [parent.name]));
  assert.equal(child.issue.key, 'fc.memory');
  assert.equal(child.issue.vars.available, 7000);
  assert.ok(child.issue.vars.need > 7000);
  assert.equal(workBudget.available, 7000);
  assert.deepEqual(Object.keys(state.fc), [parent.name]);
  history.undo();
  assert.deepEqual(Object.keys(state.fc), []);
});

test('Fc source replay uses work reserved by its consumer while other jobs hold the rest', async () => {
  const workBudget = createBudget(20_000);
  const { runs } = rig({ workBudget, defs: {
    Fc1: def(), Fc2: def('invert', ['Fc1'], {}, 'Fc2'), Fc3: def('invert', ['Fc2'], {}, 'Fc3'),
  } });
  const result = await runs.ensure('Fc3');
  const token = workBudget.reserve(workBudget.available - result.trace.fcTileWorkBytes);
  assert.deepEqual([...await result.trace.readRawRange(0, 4)], [1, 2, 3, 4]);
  assert.equal(workBudget.available, result.trace.fcTileWorkBytes);
  workBudget.release(token);
  assert.equal(workBudget.available, 20_000);
  runs.dispose();
});

test('Fc retry follows memory-blocked parents and leaves other failures alone', async () => {
  const pool = createBudget(128);
  const hold = pool.reserve(124);
  const { runs } = rig({ pool, defs: {
    Fc1: def(), Fc2: def('absolute', ['Fc1'], {}, 'Fc2'), Fc3: def('absolute', ['missing'], {}, 'Fc3'),
  } });
  assert.equal(await runs.ensure('Fc2'), null);
  assert.equal(await runs.ensure('Fc3'), null);
  assert.deepEqual(runs.error('Fc2'), { key: 'fc.source', vars: { name: 'Fc2', source: 'Fc1' } });
  assert.equal(runs.error('Fc1').key, 'fc.memory');
  assert.equal(runs.error('Fc3').key, 'fc.source-read');
  pool.release(hold);
  assert.deepEqual(runs.retryMemory(), ['Fc1', 'Fc2']);
  assert.equal(runs.revision('Fc2'), 0);
  assert.ok(await runs.ensure('Fc2'));
  assert.equal(runs.error('Fc3').key, 'fc.source-read');
  runs.dispose();
});

test('Fc metadata adapts notebook SegmentTable starts and acquisition timestamps', () => {
  const trace = source([1, 2, 3, 4, 5, 6], {
    segments: { sequence: true, S: 3, P: 2, starts: new Float64Array([-1, 0, 2]) },
    header: { segments: [{ triggerTime: 1 }, { triggerTime: 2 }, { triggerTime: 3 }] },
  });
  const recipe = def('segment', ['C1'], { index: 2 });
  const meta = traceMeta(trace);
  assert.deepEqual(meta.segments, [
    { first: 0, count: 2, t0: -1, triggerTime: 1 },
    { first: 2, count: 2, t0: 0, triggerTime: 2 },
    { first: 4, count: 2, t0: 2, triggerTime: 3 },
  ]);
  assert.equal(validateFcDefinition(recipe, { traces: { C1: meta } }).ok, true);
  assert.equal(validateFcDefinition(recipe, { traces: { C1: trace } }).errors[0].key, 'fc.domain');
});

test('Fc chained arithmetic keeps acquisition identity after packing a single surviving segment', async () => {
  const seq = (name) => source([0, 1, 2, 3], { name,
    segments: { sequence: true, S: 2, P: 2, starts: new Float64Array([0, 10]) } });
  const inputs = { C1: seq('C1'), C2: seq('C2'), C3: source([4, 5], { t0: 10 }) };
  const { commands, runs } = rig({ defs: {}, inputs });
  const a = await commands.create(def('sum', ['C1', 'C3'], { source1Segment: 1 }));
  const overlay = await commands.create(def('sparse', ['C1'], { factor: 2 }));
  const verified = await commands.create(def('sum', ['C1', overlay.name]));
  const result = await runs.ensure(verified.name);
  assert.deepEqual([...await result.trace.readRawRange(0, 2)], [0, 4]);
  assert.ok(a.name);

  const clipped = await commands.create(def('difference', ['C1', 'C2'], { pairing: 'byIndex' }));
  const other = await commands.create(def('deskew', [clipped.name], { seconds: 10 }));
  const surviving = await commands.create(def('sum', [clipped.name, other.name], { pairing: 'byIndex',
    source1Segment: 1, source2Segment: 0 }));
  // Explicit selection returns one sweep and leaves the recipe usable as a source.
  assert.equal((await runs.ensure(surviving.name)).trace.count, 2);
  runs.dispose();
});

test('Fc metadata and tile replay agree on verified sequence pairing after overlap drops a segment', async () => {
  const seq = (name, starts) => source([1, 2, 3, 4], { name,
    segments: { sequence: true, S: 2, P: 2, starts: new Float64Array(starts) } });
  const { commands, runs } = rig({ defs: {}, inputs: {
    C1: seq('C1', [0, 10]), C2: seq('C2', [2, 10]), C3: seq('C3', [0, 10]),
  } });
  const a = await commands.create(def('sum', ['C1', 'C2'], { pairing: 'byIndex' }));
  const b = await commands.create(def('sum', ['C3', 'C2'], { pairing: 'byIndex' }));
  const same = await commands.create(def('absolute', [a.name]));
  assert.equal((await commands.create(def('sum', [a.name, b.name]))).issue.key, 'fc.pairing');
  const combined = await commands.create(def('sum', [a.name, same.name]));
  const result = await runs.ensure(combined.name);
  assert.deepEqual([...await result.trace.readRawRange(0, 2)], [12, 16]);
  runs.dispose();
});

test('Fc Segment preserves acquisition identity through unary operations and verified pairing', async () => {
  const seq = (starts) => source([1, 2, 3, 4], {
    segments: { sequence: true, S: 2, P: 2, starts: new Float64Array(starts) },
  });
  const { commands, runs } = rig({ defs: {}, inputs: { C1: seq([0, 0]), C2: seq([0, 10]) } });
  const segment = await commands.create(def('segment', ['C1']));
  const unary = await commands.create(def('absolute', [segment.name]));
  const clipped = await commands.create(def('sum', ['C1', 'C2'], { pairing: 'byIndex' }));
  const unaryResult = await runs.ensure(unary.name);
  assert.equal(traceMeta(unaryResult).segments[0].sequence, false);
  const combined = await commands.create(def('sum', [unary.name, clipped.name]));
  assert.ok(combined.name);
  const result = await runs.ensure(combined.name);
  assert.deepEqual([...await result.trace.readRawRange(0, 2)], [3, 6]);
  runs.dispose();
});

test('Fc create and edit keep immutable recipes and only commit accepted changes', async () => {
  const { commands, runs, state, history } = rig({ defs: {} });
  const request = def('rescale', ['C1'], { multiplier: 2 });
  const parent = commands.create(request);
  request.params.multiplier = 3;
  assert.deepEqual(await parent, { name: 'Fc1' });
  const child = await commands.create(def('sum', ['Fc1', 'C2']));
  assert.equal(child.name, 'Fc3'); // a leftover annotation target reserves Fc2, case-insensitively
  const before = runs.revision('Fc3');
  const result = await runs.ensure('Fc3');
  assert.deepEqual([...await result.trace.readRawRange(0, 4)], [12, 24, 36, 48]);
  assert.ok(Object.isFrozen(state.fc.Fc1.sources) && Object.isFrozen(state.fc.Fc1.params));
  assert.equal((await commands.edit('Fc1', def('rescale', ['C1'], { override: 'A' }))).issue.key,
    'fcEditor.breaksDependent');
  assert.equal((await commands.edit('Fc1', def('absolute', ['Fc3']))).issue.key, 'fc.cycle');
  assert.deepEqual(await commands.edit('Fc1', def('rescale', ['C1'], { multiplier: 4 })), { ok: true });
  assert.ok(runs.revision('Fc3') > before);
  assert.deepEqual([...await (await runs.ensure('Fc3')).trace.readRawRange(0, 4)], [14, 28, 42, 56]);
  history.undo();
  assert.deepEqual([...await (await runs.ensure('Fc3')).trace.readRawRange(0, 4)], [12, 24, 36, 48]);
  history.redo();
  assert.equal(state.fc.Fc1.params.multiplier, 4);
  assert.deepEqual(await commands.edit('Fc1', def('rescale', ['C1'], { multiplier: 4 })), { ok: true });
  history.undo();
  assert.equal(state.fc.Fc1.params.multiplier, 2);
  runs.dispose();
});

test('ERes create and edit use one history step and restore dependent grids', async () => {
  const samples = Array.from({ length: 32 }, (_, i) => i * 4);
  const { commands, runs, state, history } = rig({ defs: {}, inputs: { C1: source(samples) } });
  const created = await commands.create(def('eres'));
  assert.equal(created.name, 'Fc1');
  const parent = await runs.ensure(created.name);
  assert.equal(parent.trace.count, 30);
  history.undo();
  assert.deepEqual(Object.keys(state.fc), []);
  history.redo();
  const child = await commands.create(def('absolute', ['Fc1']));
  const baseline = await runs.ensure(child.name);
  const before = runs.revision(child.name);
  assert.equal(baseline.trace.count, 30);
  assert.deepEqual(await commands.edit('Fc1', def('eres', ['C1'], { bits: 1.5 })), { ok: true });
  const edited = await runs.ensure(child.name);
  assert.ok(edited.trace.count < 30 && runs.revision(child.name) > before);
  history.undo();
  assert.equal((await runs.ensure(child.name)).trace.count, 30);
  history.redo();
  assert.equal((await runs.ensure(child.name)).trace.count, edited.trace.count);
  assert.deepEqual(deletePlan(state.fc, 'Fc1').deleteOrder, [child.name, 'Fc1']);
  runs.dispose();
});

test('Fc commands reject empty recipes, allow axis changes and release cancelled names', async () => {
  const held = deferred();
  const inputs = { C1: source([1]), C2: source([2], { t0: 10 }), F1: source([3], { hUnit: 'Hz' }) };
  const { commands, state, history, runs } = rig({ defs: {}, inputs,
    read: (n) => n === 'C1' ? held.promise : inputs[n] });
  const token = {};
  const create = commands.create(def(), { token });
  commands.cancel(token);
  held.resolve(inputs.C1);
  assert.equal((await create).issue.key, 'fcEditor.cancelled');
  assert.equal(history.canUndo(), false);
  assert.deepEqual(Object.keys(state.fc), []);
  assert.equal((await commands.create(def('sum', ['C1', 'C2']))).issue.key, 'fc.empty');
  assert.equal((await commands.create(def('sparse', ['C1'], { factor: 2, phase: 1 }))).issue.key, 'fc.empty');
  assert.equal(history.canUndo(), false);
  assert.deepEqual(await commands.create(def()), { name: 'Fc1' });
  assert.deepEqual(await commands.edit('Fc1', def('absolute', ['F1'])), { ok: true });
  assert.equal((await runs.ensure('Fc1')).meta.hUnit, 'Hz');
  history.undo();
  assert.equal((await runs.ensure('Fc1')).meta.hUnit, 's');
  history.undo();
  assert.deepEqual(Object.keys(state.fc), []);
  history.redo();
  assert.equal(state.fc.Fc1.op, 'absolute');
  runs.dispose();
});

test('Fc commands refuse creation before recording history when memory is short', async () => {
  const pool = createBudget(16);
  const { commands, state, history } = rig({ defs: {}, pool });
  const result = await commands.create(def());
  assert.equal(result.issue.key, 'fc.memory');
  assert.ok(result.text.includes('16'));
  assert.deepEqual(Object.keys(state.fc), []);
  assert.equal(history.canUndo(), false);
  assert.equal(pool.available, 16);
});

test('Fc edit can be cancelled while a new source is loading', async () => {
  const held = deferred();
  const inputs = { C1: source([1]), C2: source([2]) };
  const { commands, state, runs } = rig({ defs: {}, inputs, read: (n) => n === 'C2' ? held.promise : inputs[n] });
  await commands.create(def());
  const ctl = createAbort();
  const edit = commands.edit('Fc1', def('absolute', ['C2']), { signal: ctl.signal });
  ctl.abort();
  held.resolve(inputs.C2);
  assert.equal((await edit).issue.key, 'fcEditor.cancelled');
  assert.deepEqual(state.fc.Fc1.sources, ['C1']);
  runs.dispose();
});

test('Fc edit rejects missing and malformed target names without recording an edit', async () => {
  const { commands, history } = rig({ defs: {} });
  for (const name of [undefined, null, '', 'Fc1', Symbol('Fc1')]) {
    assert.equal((await commands.edit(name, def())).issue.key, 'fc.source');
  }
  assert.equal(history.canUndo(), false);
});

test('Fc edits cannot finish after being superseded and then undone', async () => {
  const held = deferred();
  const inputs = { C1: source([1]), C2: source([2]) };
  const { commands, state, runs, history } = rig({ defs: {}, inputs, read: (n) => n === 'C2' ? held.promise : inputs[n] });
  await commands.create(def());
  const original = state.fc.Fc1;
  const pending = commands.edit('Fc1', def('absolute', ['C2']));
  assert.deepEqual(await commands.edit('Fc1', def('invert')), { ok: true });
  history.undo();
  held.resolve(inputs.C2);
  assert.equal((await pending).issue.key, 'fcEditor.cancelled');
  assert.equal(state.fc.Fc1, original);
  assert.ok(history.canRedo());
  runs.dispose();
});

test('Fc cascade plan orders zoom aliases and their dependent functions', () => {
  const defs = { Fc1: def(), Fc2: def('absolute', ['Zc1'], {}, 'Fc2'), Fc3: def('absolute', ['Fc2'], {}, 'Fc3') };
  const zooms = { Zc1: { source: 'Fc1' }, Zc2: { source: 'Fc3' } };
  const plan = deletePlan(defs, 'Fc1', { zooms });
  assert.deepEqual(plan.restoreOrder, ['Fc1', 'Zc1', 'Fc2', 'Fc3', 'Zc2']);
  assert.deepEqual(plan.deleteOrder, ['Zc2', 'Fc3', 'Fc2', 'Zc1', 'Fc1']);
});

test('Fc display helpers handle huge names, segment extents, palette collisions and memory text', () => {
  assert.deepEqual(sortFcNames(['Fc10', 'Zc1', 'Fc2', 'Fc1', 'Fc999999999999999999', 'Fc999999999999999998']),
    ['Fc1', 'Fc2', 'Fc10', 'Fc999999999999999998', 'Fc999999999999999999']);
  assert.deepEqual(fcRecordWindow({ count: 1, t0: 2, dt: 0.5 }), { tStart: 2, tEnd: 2.5 });
  assert.deepEqual(fcRecordWindow({ count: 5, dt: 0.5, segments: [{ count: 3, t0: 100 }, { count: 2, t0: -5 }] }),
    { tStart: -5, tEnd: 101.5 });
  assert.equal(fcRecordWindow({ count: 0 }), null);
  assert.equal(fcColor('Fc1', []), defaultColor('F1'));
  assert.equal(fcColor('Fc1', [defaultColor('F1').toLowerCase()]), defaultColor('F2'));
  assert.equal(fcColor('Fc1', Array.from({ length: 12 }, (_, i) => defaultColor('F' + (i + 1)))), generatedColor('Fc1'));
  const memory = (need) => fcStatusText({ key: 'fc.memory', vars: { name: 'Fc1', need, available: 512 * 2 ** 20 } }, translate);
  assert.ok(memory(2 ** 30).includes('1\u202fGiB'));
  assert.ok(memory(2 ** 30).includes('512\u202fMiB'));
  assert.ok(memory(Infinity).includes('too large'));
});

test('B5 cascade edits take one history step and equal coefficient arrays are a no-op', async () => {
  const sections = [{ b: [0.5, 1], a: [1, -0.5] }, { b: [2], a: [1] }];
  const initial = def('iir', ['C1'], { sections });
  const { commands, runs, state, history } = rig({ defs: { Fc1: initial } });
  await runs.ensure('Fc1');
  const copy = JSON.parse(JSON.stringify(initial));
  assert.equal((await commands.edit('Fc1', copy)).ok, true);
  assert.equal(history.canUndo(), false);
  copy.params.sections.reverse();
  copy.params.sections[1].b.reverse();
  assert.equal((await commands.edit('Fc1', copy)).ok, true);
  assert.deepEqual(state.fc.Fc1.params.sections, copy.params.sections);
  assert.ok(Object.isFrozen(state.fc.Fc1.params.sections[0].b));
  history.undo();
  assert.deepEqual(state.fc.Fc1.params.sections, sections);
  assert.equal(history.canUndo(), false);
  history.redo();
  assert.deepEqual(state.fc.Fc1.params.sections, copy.params.sections);
  await runs.ensure('Fc1');
  runs.dispose();
});

test('B5 scope rejects empty results before admission and rejects scalar Envelope consumers through zoom aliases', async () => {
  const inputs = {
    C1: source([2]),
    C2: source([1, 2], { segments: [{ first: 0, count: 1, t0: 0 }, { first: 1, count: 1, t0: 5 }] }),
  };
  const { commands, runs, state, log } = rig({ inputs, defs: {
    Fc1: def('envelope', ['C2'], { sweeps: 1 }),
  }, zooms: { Zc1: { source: 'Fc1' } } });
  assert.equal((await commands.create(def('derivative'))).issue.key, 'fcEditor.stream.short');
  assert.equal((await commands.create(def('integral', ['C1'], { start: 1 }))).issue.key, 'fcEditor.stream.noStart');
  assert.equal((await commands.create(def('average', ['C2'], { sweeps: 2 }))).issue.key, 'fcEditor.stream.noOverlap');
  assert.equal((await commands.create(def('integral', ['Zc1']))).issue.key, 'fc.domain');
  assert.deepEqual(Object.keys(state.fc), ['Fc1']);
  assert.equal(log.some(([event]) => event === 'progress'), false);
  runs.dispose();
});

test('B5 saved reducer metadata survives loading a previously hidden source', async () => {
  const Fc1 = def('envelope', ['C1'], { sweeps: 7 });
  const C1 = source([2, 3, 6, 7], { segments: [{ first: 0, count: 2, t0: 0 }, { first: 2, count: 2, t0: 0 }] });
  const { commands, runs } = rig({ defs: { Fc1 }, inputs: { C1 } });
  assert.equal(commands.describe(Fc1).meta, null);
  const { meta } = await runs.ensure('Fc1');
  assert.deepEqual(meta.sweep, { used: 2, total: 2 });
  assert.equal(meta.format, 'envelope');
  runs.dispose();
});

test('B5 Floor and Roof can be edited without becoming defaults for new functions', async () => {
  const C1 = source([2, 3], { segments: [{ first: 0, count: 1, t0: 0 }, { first: 1, count: 1, t0: 0 }] });
  for (const op of ['floor', 'roof']) {
    const { commands, runs } = rig({ defs: { Fc1: def(op) }, inputs: { C1 } });
    assert.equal((await commands.edit('Fc1', def(op, ['C1'], { sweeps: 2 }))).ok, true);
    assert.equal((await commands.create(def(op))).issue.key, 'fc.operator');
    assert.equal(defaultFunctionOperator(op, 'integral'), 'integral');
    assert.equal(defaultFunctionOperator('average', 'integral'), 'average');
    runs.dispose();
  }
});

test('B5 snapshots filter settings before a source finishes loading', async () => {
  const gate = deferred();
  const C1 = source([1, 2, 3]);
  const { commands, runs, state } = rig({ defs: {}, inputs: { C1 }, read: () => gate.promise });
  const first = { b: [2], a: [1] };
  const second = { b: [1, 0.5], a: [1] };
  const sections = [first, second];
  const pending = commands.create(def('iir', ['C1'], { sections }));
  sections.reverse();
  first.b[0] = 9;
  second.a = [0];
  gate.resolve(C1);
  assert.deepEqual(await pending, { name: 'Fc1' });
  assert.deepEqual(state.fc.Fc1.params.sections, [{ b: [2], a: [1] }, { b: [1, 0.5], a: [1] }]);
  assert.deepEqual([...await (await runs.ensure('Fc1')).computeTile(0)], [2, 5, 8]);
  runs.dispose();
});

test('B5 a failed admitted pass wakes runs blocked by its reservations', async () => {
  for (const limited of ['storage', 'work']) {
    const input = deferred();
    const inputs = { C1: source([1, 2, 3, 4], { async readRawRange() {
      await input.promise;
      throw Object.assign(new Error('Synthetic read failure'), { key: 'fc.read-result' });
    } }), C2: source([5, 6, 7, 8]) };
    const pool = createBudget(limited === 'storage' ? 80 : undefined);
    const workBudget = createBudget(limited === 'work' ? 8_000 : undefined);
    const defs = { Fc1: def('integral'), Fc2: def('derivative', ['C2'], {}, 'Fc2') };
    const retries = [];
    const { runs } = rig({ defs, inputs, pool, workBudget, onReleased: () => retries.push(...runs.retryMemory()) });
    const first = runs.start('Fc1');
    assert.ok(await first.planned);
    assert.equal(await runs.ensure('Fc2'), null);
    assert.equal(runs.error('Fc2').key, 'fc.memory');
    input.resolve();
    assert.equal(await first.done, null);
    assert.equal(runs.error('Fc1').key, 'fc.read-result');
    assert.deepEqual(retries, ['Fc2']);
    assert.ok(await runs.ensure('Fc2'));
    runs.dispose();
  }
});

test('FFT axis edit restores Fc and Zc windows, frames and anchors in one undo step', async () => {
  const frame = { center: 0, perDiv: 1 };
  const window = { tStart: -1, tEnd: 3 };
  const home = { tStart: 0, tEnd: 1 };
  const whole = { tStart: 0, tEnd: 3 };
  const display = { Fc1: { window, home: null, frame }, Zc1: { window, home, frame } };
  const items = [
    { id: 'arrow', kind: 'arrow', color: '#FFFFFF', from: { space: 'data', pane: 0, trace: 'Fc1', t: 1, v: 2 },
      to: { space: 'time', pane: 0, window: 'Zc1', t: 2, y: 0.75 } },
    { id: 'label', kind: 'scopelabel', color: '#FFFFFF', pane: 0, trace: 'Fc1', text: 'Tone', t: 1,
      at: { space: 'pane', pane: 0, x: 0.4, y: 0.6 } },
    { id: 'division', kind: 'divlabel', axis: 'x', color: '#FFFFFF', pane: 0, trace: 'Zc1', text: null,
      at: { space: 'pane', pane: 0, x: 0.4, y: 0.6 } },
    { id: 'other', kind: 'arrow', heads: 'none', color: '#FFFFFF', from: { space: 'pane', pane: 0, x: 0, y: 0 },
      to: { space: 'pane', pane: 0, x: 1, y: 1 } },
  ];
  let annotations;
  let currentRecord = { tStart: 0, tEnd: 1 };
  const editDisplay = {
    init(history) { annotations = createAnnotations(items, { history }); },
    host: {
      familyOf: () => ['Fc1', 'Zc1'], displayOf: (n) => display[n], recordOf: () => currentRecord,
      claimOf: () => undefined, panes: () => [{ index: 0, traces: { Fc1: {}, Zc1: {} } }],
      annotations: () => annotations.list(), anchorViewOf: (n) => display[n],
    },
    apply(next) {
      currentRecord = next.families[0].record;
      Object.assign(display, Object.fromEntries(next.families[0].displays));
      annotations.replace(annotations.list().map((item) => next.annotations.get(item.id) ?? item));
    },
  };
  const { commands, history, runs } = rig({
    defs: { Fc1: def('absolute') }, zooms: { Zc1: { source: 'Fc1' } }, editDisplay,
    inputs: { C1: source([0, 2, 0, -2], { dt: 0.25 }) },
  });
  await runs.ensure('Fc1');
  const original = annotations.list();
  assert.deepEqual(await commands.edit('Fc1', def('fft', ['C1'], { output: 'powerSpectrum' })), { ok: true });
  assert.deepEqual(display, {
    Fc1: { window: whole, home: whole, frame: null }, Zc1: { window: whole, home: null, frame: null },
  });
  assert.deepEqual(display.Zc1.home ?? currentRecord, whole);
  const arrow = annotations.get('arrow');
  assert.deepEqual(arrow.from, { space: 'pane', pane: 0, x: 0.5, y: 0.25 });
  assert.deepEqual(arrow.to, { space: 'pane', pane: 0, x: 0.75, y: 0.75 });
  assert.deepEqual(annotations.get('label'), { ...original[1], t: null });
  assert.deepEqual(annotations.list().slice(2), original.slice(2));
  assert.equal((await runs.ensure('Fc1')).trace.vUnit, 'W');
  assert.ok(history.undo());
  assert.deepEqual(display.Zc1, { window, home, frame });
  assert.deepEqual(annotations.list(), original);
  assert.equal(history.canUndo(), false);
  assert.ok(history.redo());
  assert.equal((await runs.ensure('Fc1')).trace.hUnit, 'Hz');
  assert.deepEqual(annotations.get('arrow'), arrow);
  assert.deepEqual(await commands.edit('Fc1', def('absolute')), { ok: true });
  assert.deepEqual(display.Zc1, { window: null, home: null, frame: null });
  runs.dispose();
});

test('Resizing an FFT refreshes its record home and preserves a Zc home equal to the old record', () => {
  const old = { hUnit: 'Hz', vUnit: 'V', t0: 0, dt: 1, count: 3 };
  const meta = { ...old, dt: 0.5, count: 5 };
  const window = { tStart: 0, tEnd: 3 };
  const recipe = def('fft');
  const { after } = planFcAxisEdit(recipe, [{ name: 'Fc1', old, meta }], {
    recipe, recordOf: () => window, claimOf: () => undefined,
    familyOf: () => ['Fc1', 'Zc1', 'Zc2'],
    displayOf: (n) => ({ window, home: n === 'Zc2' ? null : window, frame: null }),
  });
  const [{ record, displays }] = after.families;
  const shown = Object.fromEntries(displays);
  assert.deepEqual(record, { tStart: 0, tEnd: 2.5 });
  assert.deepEqual(shown.Fc1.home, record);
  assert.deepEqual(shown.Zc1.home, window);
  assert.deepEqual(shown.Zc2.home ?? record, record);
  assert.ok(Object.values(shown).every((display) => display.window === window));
});

test('FFT edit refuses a time-only dependent before mutating the parent', async () => {
  const { commands, history, runs } = rig({ defs: {
    Fc1: def('absolute'), Fc2: def('derivative', ['Fc1'], {}, 'Fc2'),
  } });
  const original = await runs.ensure('Fc2');
  const revision = runs.revision('Fc1');
  assert.equal((await commands.edit('Fc1', def('fft'))).issue.key, 'fcEditor.breaksDependent');
  assert.equal(runs.revision('Fc1'), revision);
  assert.equal(runs.result('Fc2'), original);
  assert.equal(history.canUndo(), false);
  runs.dispose();
});

test('Fc editor metadata reports the format of an envelope before its samples are loaded', async () => {
  const inputs = { C1: source([0, 1, 0, 2], { segments: [
    { first: 0, count: 2, t0: 0 }, { first: 2, count: 2, t0: 0 },
  ] }) };
  const { commands, runs } = rig({ inputs, defs: { Fc1: def('envelope') }, fftSourceData: (n) => inputs[n] });
  const fft = def('fft', ['Fc1']);
  await commands.check(fft).loading;
  assert.equal(commands.describe(def('envelope')).meta.format, 'envelope');
  assert.equal(commands.check(fft).issues[0].key, 'fc.domain');
  assert.equal(runs.revision('Fc1'), 0);
});

test('FFT create refuses retained and work shortages before reading saved samples', async () => {
  const inputs = { C1: source([0, 2, 0, -2]) };
  for (const [pool, workBudget] of [[createBudget(8), createBudget()], [createBudget(), createBudget(8)]]) {
    let sampleReads = 0;
    const { commands, history, state } = rig({ defs: {}, inputs, pool, workBudget, read: () => {
      throw new Error('FFT requested the display source');
    }, fftSourceData: () => ({ ...inputs.C1, rawRange() { sampleReads++; return null; } }) });
    assert.equal((await commands.create(def('fft'))).issue.key, 'fc.memory');
    assert.equal(sampleReads, 0);
    assert.deepEqual(Object.keys(state.fc), []);
    assert.equal(history.canUndo(), false);
  }
});

test('FFT edit preflights memory against replaced storage and keeps the live result on refusal', async () => {
  const pool = createBudget(120);
  const workBudget = createBudget(20_000);
  const { commands, history, runs } = rig({ pool, workBudget, defs: { Fc1: def('absolute') } });
  const original = await runs.ensure('Fc1');
  const revision = runs.revision('Fc1');
  const work = workBudget.reserve(workBudget.available - 1);
  assert.equal((await commands.edit('Fc1', def('fft'))).issue.key, 'fc.memory');
  assert.equal(runs.result('Fc1'), original);
  assert.equal(runs.revision('Fc1'), revision);
  assert.equal(history.canUndo(), false);
  workBudget.release(work);
  const otherStorage = pool.reserve(pool.available);
  assert.deepEqual(await commands.edit('Fc1', def('fft')), { ok: true });
  assert.equal((await runs.ensure('Fc1')).trace.hUnit, 'Hz');
  pool.release(otherStorage);
  runs.dispose();
});

test('Superseding an FFT edit still awaiting admission preserves the newer command', async () => {
  const held = deferred();
  const entered = deferred();
  const inputs = { C1: source([0, 2, 0, -2]), C2: source([1, 2, 3, 4]) };
  const { commands, state, runs, history } = rig({ inputs, defs: { Fc1: def('absolute') },
    fftSourceData: async () => {
      entered.resolve();
      return held.promise;
    } });
  await runs.ensure('Fc1');
  const edit = commands.edit('Fc1', def('fft'));
  await entered.promise;
  assert.deepEqual(await commands.edit('Fc1', def('invert', ['C2'])), { ok: true });
  held.resolve(inputs.C1);
  assert.equal((await edit).issue.key, 'fcEditor.cancelled');
  assert.equal(state.fc.Fc1.op, 'invert');
  assert.ok(history.undo());
  assert.equal(history.canUndo(), false);
  runs.dispose();
});

test('An admitted FFT edit holds work and storage when history listeners run', async () => {
  const workBudget = createBudget(20_000);
  const pool = createBudget(120);
  const { commands, history, runs } = rig({ pool, workBudget, defs: { Fc1: def('absolute') } });
  await runs.ensure('Fc1');
  let work, storage;
  const unsubscribe = history.subscribe(() => {
    work = workBudget.reserve(workBudget.available);
    storage = pool.reserve(pool.available);
  });
  assert.deepEqual(await commands.edit('Fc1', def('fft')), { ok: true });
  unsubscribe();
  const result = await runs.ensure('Fc1');
  assert.equal(result.trace.hUnit, 'Hz');
  assert.ok(pool.available === 0);
  workBudget.release(work);
  pool.release(storage);
  runs.dispose();
  assert.equal(pool.available, 120);
  assert.equal(workBudget.available, 20_000);
});
