import { assert, test } from './harness.js';
import { createBudget } from '../js/compute-jobs.js';
import { getEresFilter } from '../js/eres.js';
import { createFcComputeClient, FC_WORKER_ERROR } from '../js/fc-compute-client.js';
import { attachFcComputeServer } from '../js/fc-compute-server.js';
import { prepareFcRange } from '../js/fc-range.js';
import { createFcRuns } from '../js/fc-scope.js';
import { createFcTrace, planFcMemory } from '../js/fc-trace.js';
import { createAbort } from '../js/range-decode.js';

const recipe = (bits = 0.5, source = 'C1', name = 'Fc1') => ({ name, op: 'eres', params: { bits }, sources: [source] });
const source = (raw, extra) => ({
  count: raw.length, dt: 2, t0: -4, hUnit: 's', vUnit: 'V', gain: 0.25, offset: 1,
  sampleBytes: raw.BYTES_PER_ELEMENT, rawRange: (first, end) => raw.subarray(first, end), ...extra,
});

function testWorker() {
  const sent = [];
  const listeners = [new Map(), new Map()];
  const paused = new Set();
  const delayed = [];
  const emit = (end, type, event) => {
    for (const handler of listeners[end].get(type) ?? []) handler(event);
  };
  const endpoint = (end) => ({
    addEventListener(type, handler) {
      if (!listeners[end].has(type)) listeners[end].set(type, new Set());
      listeners[end].get(type).add(handler);
    },
    removeEventListener: (type, handler) => listeners[end].get(type)?.delete(handler),
    postMessage(message, transfer = []) {
      const channels = ['values', 'low', 'high'].filter((key) => message[key]);
      assert.deepEqual(transfer.map((buffer, i) => buffer === message[channels[i]].buffer),
        channels.map(() => true));
      const data = typeof structuredClone === 'function' ? structuredClone(message, { transfer })
        : { ...message, ...Object.fromEntries(channels.map((key) => [key, message[key].slice()])) };
      sent.push(data);
      const send = () => emit(1 - end, 'message', { data });
      if (paused.has(data.type)) delayed.push(send);
      else void Promise.resolve().then(send);
    },
  });
  const port = endpoint(0);
  port.terminate = attachFcComputeServer(endpoint(1));
  return { port, sent, paused, delayed,
    emit: (data) => emit(0, 'message', { data }),
    crash: () => emit(0, 'error', {}),
  };
}

async function until(condition) {
  for (let i = 0; i < 400 && !condition(); i++) await Promise.resolve();
  assert.ok(condition(), 'Expected the async boundary to be reached');
}

async function bridge(worker, definition, input, options = {}, revision = 1) {
  const sources = new Map([[definition.sources[0], input]]);
  const range = await prepareFcRange(definition, sources, options);
  const client = createFcComputeClient(worker.port, { generation: 7 });
  return { client, range, backend: client.openRange({ definition, sources, range, revision }) };
}

test('ERes Worker sends one transferred block per acknowledgment and leaves source buffers intact', async () => {
  const worker = testWorker();
  const raw = Int16Array.of(0, 4, 8, 12, 16, 20);
  const { backend, range, client } = await bridge(worker, recipe(), source(raw), { block: 2, tileSize: 3 });
  assert.equal(range.meta.t0, -3);
  assert.equal(range.meta.count, 4);
  const stream = backend.firstPass();
  assert.deepEqual([...(await stream.next()).value.data.values], [2, 6]);
  await until(() => worker.sent.some(({ type }) => type === 'block'));
  assert.equal(worker.sent.filter(({ type }) => type === 'read').length, 1);
  assert.equal(worker.sent.filter(({ type }) => type === 'ack').length, 0);
  assert.deepEqual([...(await stream.next()).value.data.values], [10]);
  assert.deepEqual([...(await stream.next()).value.data.values], [14]);
  assert.equal((await stream.next()).done, true);
  assert.deepEqual(worker.sent.filter(({ type }) => type === 'ack').map(({ id }) => id), [0, 2, 3]);
  assert.deepEqual([...(await backend.computeTile(0))], [2, 6, 10]);
  assert.deepEqual([...(await backend.computeTile(1))], [14]);
  assert.deepEqual([...raw], [0, 4, 8, 12, 16, 20]);
  assert.deepEqual([2, 6, 10, 14].map((v) => range.gain * v - range.offset), [-0.5, 0.5, 1.5, 2.5]);
  client.dispose();
});

test('ERes Worker preserves sequence packing, calibrated codes, and arbitrary tile order', async () => {
  const raw = Int8Array.of(0, 4, 8, 12, 16, 20, 100, 104, 108, 112, 116);
  const reads = [];
  const segments = [{ first: 0, count: 6, t0: -4, triggerTime: 7 }, { first: 6, count: 5, t0: 10, triggerTime: 8 }];
  const input = source(raw, { segments, readRawRange(first, end) {
    reads.push([first, end]);
    return raw.subarray(first, end);
  } });
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  for (const block of [1, 2, 7]) for (const tileSize of [1, 5]) {
    const result = await createFcTrace(recipe(), { C1: input }, { computeClient: client, revision: block, block, tileSize });
    assert.equal(result.trace.gain, 0.25 / 256);
    assert.equal(result.trace.offset, 1);
    assert.deepEqual(result.trace.segments.parts.map(({ first, count, t0, triggerTime }) =>
      [first, count, t0, triggerTime]), [[0, 4, -3, 7], [4, 3, 11, 8]]);
    const want = [2, 6, 10, 14, 102, 106, 110].map((v) => 256 * v);
    for (let i = Math.ceil(want.length / tileSize) - 1; i >= 0; i--) {
      assert.deepEqual([...(await result.computeTile(i))], want.slice(i * tileSize, (i + 1) * tileSize));
    }
    assert.ok(reads.every(([first, end]) => first >= 6 || end <= 6));
    result.dispose();
  }
  client.dispose();
});

test('ERes rounds negative halves upward, retains rails, and preserves float gaps', async () => {
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  for (const [raw, expected] of [
    [Int16Array.of(-32768, -32768, -2, -1, 32767, 32767, 3), [-32768, -16385, -1, 16383, 32767]],
    [Int8Array.of(127, 127, -128, -128, 0, 0), [32512, -128, -32768, -16384]],
    [Float64Array.of(1.25, NaN, 3.25, 4.25, 5.25), [NaN, NaN, 3.75]],
  ]) {
    const result = await createFcTrace(recipe(), { C1: source(raw) }, { computeClient: client, block: 2 });
    const values = await result.trace.readRawRange(0, result.trace.count);
    for (const [i, want] of expected.entries()) assert.equal(values[i], want);
    if (raw instanceof Float64Array) {
      assert.equal(result.trace.header, null);
      assert.equal(result.trace.vUnit, 'V');
    }
    result.dispose();
  }
  client.dispose();
});

test('ERes first pass and reverse tiles match direct convolution with gaps and infinities', async () => {
  const raw = Float64Array.from([1, 2, Infinity, 4, -Infinity, 6, 7, 8, 9, 10, NaN, 12,
    13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  // Float TraceData uses physical values, even if gain and offset fields are present.
  const C1 = source(raw, { hUnit: ' S ', vUnit: 'A' });
  for (const bits of [0.5, 1]) {
    const { taps } = getEresFilter(bits);
    const expected = Array.from({ length: raw.length - taps.length }, (_, i) =>
      taps.reduce((sum, tap, j) => sum + tap * raw[i + j], 0));
    const compare = (actual, wanted) => {
      assert.equal(actual.length, wanted.length);
      wanted.forEach((value, i) => Number.isFinite(value)
        ? assert.close(actual[i], value, 1e-12) : assert.equal(actual[i], value));
    };
    const definition = recipe(bits);
    const sources = new Map([['C1', C1]]);
    for (const [block, tileSize] of [[1, 2], [2, 5], [7, 9]]) {
      const range = await prepareFcRange(definition, sources, { block, tileSize });
      const backend = client.openRange({ definition, sources, range, revision: block });
      assert.equal(range.meta.hUnit, 's');
      assert.equal(range.meta.vUnit, 'A');
      const pass = [];
      for await (const { first, data } of backend.firstPass()) {
        assert.equal(first, pass.length);
        pass.push(...data.values);
      }
      compare(pass, expected);
      for (let tile = Math.ceil(expected.length / tileSize) - 1; tile >= 0; tile--) {
        compare(await backend.computeTile(tile), expected.slice(tile * tileSize, (tile + 1) * tileSize));
      }
      backend.dispose();
    }
  }
  client.dispose();
});

test('ERes checks every segment before admission and one point survives exactly one sample over trim', async () => {
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  const raw = Int16Array.of(0, 4, 8, 12, 16);
  const input = source(raw, { segments: [{ first: 0, count: 3, t0: -4 }, { first: 3, count: 2, t0: 5 }] });
  const admitted = () => { throw new Error('Unexpected admission'); };
  let error;
  try {
    await createFcTrace(recipe(), { C1: input }, { computeClient: client, onPlanned: admitted });
  } catch (caught) { error = caught; }
  assert.equal(error?.key, 'fc.short-segment');
  assert.equal(error.vars.trim, 2);
  await assert.rejects(() => createFcTrace(recipe(), { C1: source(raw.subarray(0, 0)) }, {
    computeClient: client, onPlanned: admitted,
  }), /fc.grid/);
  assert.equal(worker.sent.length, 0);
  const result = await createFcTrace(recipe(), { C1: source(raw.subarray(0, 3)) }, { computeClient: client });
  assert.deepEqual([...(await result.computeTile(0))], [2]);
  result.dispose();
  client.dispose();
});

test('ERes validates the default and legacy 3-bit response', () => {
  const filter = getEresFilter(3);
  assert.equal(filter.taps.length, 117);
  assert.equal(filter.delaySamples, 58);
  assert.equal(filter.cutoff, 0.008);
  assert.close(filter.noiseGainBits, 2.956272, 1e-7);
  assert.ok(filter.noiseGainBits !== getEresFilter(3, 'gaussian-v1').noiseGainBits);
});

test('ERes plans a huge tiled grid without reading or allocating the record', async () => {
  const C1 = source(new Int16Array(0), { count: 2 ** 34, rawRange() { throw new Error('Unexpected read'); } });
  const range = await prepareFcRange(recipe(), { C1 }, { tileSize: 1024 });
  const { ArrayType, tileSize } = range;
  const plan = planFcMemory(range.meta, { ArrayType, tileSize, forceTiled: true });
  assert.equal(plan.raw, 0);
  assert.ok(plan.cache >= 2048 && plan.bytes <= 512 * 2 ** 20);
  assert.throws(() => planFcMemory(range.meta, { forceTiled: true, residentOnly: true }), /both tiled and resident/);
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  const onPlanned = () => { throw new Error('Unexpected admission'); };
  const refused = await createFcTrace(recipe(), { C1 }, { computeClient: client, budget: 1, onPlanned });
  assert.equal(refused.code, 'fc.memory');
  await assert.rejects(() => createFcTrace(recipe(), { C1 }, {
    computeClient: client, workBudget: createBudget(1), onPlanned,
  }), /compute.memory-budget/);
  assert.equal(worker.sent.length, 0);
  client.dispose();
});

test('ERes reserves sequence metadata before expanding it for planning', async () => {
  const workBudget = createBudget(2000);
  let accessed = false;
  const C1 = source(new Int16Array(0), {
    count: 2 ** 30, rawRange() { throw new Error('Unexpected sample read'); },
    segments: { sequence: true, S: 32768, P: 32768, get starts() {
      accessed = true;
      throw new Error('Unexpected expansion of the segment table');
    } },
  });
  await assert.rejects(() => createFcTrace(recipe(), { C1 }, { workBudget }), /compute.memory-budget/);
  assert.equal(accessed, false);
  assert.equal(workBudget.available, 2000);
});

test('ERes rejects an in-bounds Worker request for the wrong input window', async () => {
  const worker = testWorker();
  worker.paused.add('read');
  let reads = 0;
  const raw = Int16Array.of(0, 4, 8, 12, 16, 20);
  const { backend, client } = await bridge(worker, recipe(), source(raw, {
    readRawRange(first, end) { reads++; return raw.subarray(first, end); },
  }), { block: 2, tileSize: 3 });
  const pending = backend.computeTile(0).catch((error) => error);
  await until(() => worker.delayed.length === 1);
  worker.emit({ ...worker.sent.at(-1), first: 1 });
  const result = await pending;
  assert.equal(result.key, FC_WORKER_ERROR);
  assert.equal(reads, 0);
  client.dispose();
});

test('ERes keeps work reserved until an unresolved read settles after cancellation', async () => {
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  const signal = createAbort();
  const pool = createBudget(50000);
  const storage = createBudget(50000);
  let releaseRead;
  const raw = Int16Array.of(0, 4, 8, 12, 16, 20);
  const C1 = source(raw, { readRawRange: () => new Promise((resolve) => { releaseRead = resolve; }) });
  const pending = createFcTrace(recipe(), { C1 }, {
    computeClient: client, signal: signal.signal, workBudget: pool, budget: storage, block: 2,
  }).catch((error) => error);
  await until(() => releaseRead);
  signal.abort();
  await until(() => worker.sent.some(({ type }) => type === 'error'));
  assert.ok(pool.available < 50000 && storage.available < 50000);
  releaseRead(raw.subarray(0, 3));
  assert.equal((await pending).name, 'AbortError');
  assert.equal(pool.available, 50000);
  assert.equal(storage.available, 50000);
  assert.equal(worker.sent.some(({ type }) => type === 'block'), false);
  client.dispose();
});

test('ERes hands a view tile to its retained cache before releasing replay memory', async () => {
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  const workBudget = createBudget(50_000);
  const C1 = source(Int16Array.of(0, 4, 8, 12, 16, 20));
  const observed = [];
  const result = await createFcTrace(recipe(), { C1 }, {
    workBudget, computeClient: client, tileSize: 2,
    onTileWorkReleased: () => observed.push({
      available: workBudget.available,
      ready: result.trace.rawTiles.cache.has(0),
    }),
  });
  assert.equal(result.trace.rawRange(0, 2), null);
  await until(() => observed.length === 1);
  assert.deepEqual(observed, [{ available: 50_000, ready: true }]);
  assert.deepEqual([...result.trace.rawRange(0, 2, { fetch: false })], [2, 6]);
  result.dispose();
  client.dispose();
});

test('ERes Worker admits nested parent replays and rejects unfundable concurrent work', async () => {
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  const pool = createBudget(14000);
  const raw = Int16Array.from({ length: 12 }, (_, i) => i * 4);
  let blockRead = false;
  let releaseRead;
  const C1 = source(raw, { readRawRange(first, end) {
    if (!blockRead) return raw.subarray(first, end);
    return new Promise((resolve) => { releaseRead = () => resolve(raw.subarray(first, end)); });
  } });
  const options = { computeClient: client, workBudget: pool, tileSize: 2, block: 2 };
  const parent = await createFcTrace(recipe(), { C1 }, { ...options, revision: 1 });
  const child = await createFcTrace(recipe(0.5, 'Fc1', 'Fc2'), { Fc1: parent }, { ...options, revision: 2 });
  assert.deepEqual([...(await child.computeTile(0))], [4, 8]);
  blockRead = true;
  const pending = child.computeTile(3);
  await until(() => releaseRead);
  await assert.rejects(() => child.computeTile(0), /compute.memory-budget/);
  while (worker.sent.filter(({ type, name }) => type === 'done' && name === 'Fc2').length < 3) {
    const release = releaseRead;
    release();
    await until(() => releaseRead !== release ||
      worker.sent.filter(({ type, name }) => type === 'done' && name === 'Fc2').length === 3);
  }
  assert.deepEqual([...(await pending)], [28, 32]);
  assert.equal(pool.available, 14000);
  child.dispose();
  parent.dispose();
  client.dispose();
});

test('ERes rejects late tile replies for a disposed revision and restarts after a Worker crash', async () => {
  const workers = [];
  const client = createFcComputeClient(() => {
    const worker = testWorker();
    workers.push(worker);
    return worker.port;
  });
  const C1 = source(Int16Array.of(0, 4, 8, 12, 16, 20));
  const pool = createBudget(100000);
  const options = { computeClient: client, workBudget: pool, tileSize: 4 };
  const before = await createFcTrace(recipe(), { C1 }, { ...options, revision: 1 });
  const [worker] = workers;
  worker.paused.add('done');
  const old = before.computeTile(0).catch((error) => error);
  await until(() => worker.delayed.length === 1);
  before.dispose();
  worker.delayed.shift()();
  assert.equal((await old).name, 'AbortError');
  assert.equal(pool.available, 100000);
  worker.paused.delete('done');
  const next = await createFcTrace(recipe(), { C1 }, { ...options, revision: 2 });
  worker.paused.add('done');
  const tile = next.computeTile(0).catch((error) => error);
  await until(() => worker.delayed.length === 1);
  const current = worker.sent.at(-1);
  worker.emit({ ...current, revision: 1, values: Int16Array.of(99, 99, 99, 99) });
  worker.crash();
  assert.equal((await tile).key, FC_WORKER_ERROR);
  assert.equal(pool.available, 100000);
  worker.delayed.shift()();
  assert.deepEqual([...(await next.computeTile(0))], [2, 6, 10, 14]);
  assert.equal(workers.length, 2);
  assert.equal(next.trace.rawTiles.cache.size, 0);
  next.dispose();
  client.dispose();
});

const streamRecipe = (op, params = {}, name = 'Fc1', input = 'C1') => ({ name, op, params, sources: [input] });

test('B5 Worker retains one checkpoint store across reverse and concurrent tile replay', async () => {
  const input = source(Float64Array.of(2, 4, 6, 8, 10, NaN, 1, 2, 4, 8, 16, 32), {
    dt: 0.5, t0: 0, segments: [{ first: 0, count: 5, t0: 0 }, { first: 5, count: 7, t0: 6 }],
  });
  const cases = [
    streamRecipe('integral', { printedFormula: true }),
    streamRecipe('iir', { sections: [{ b: [1, 0.25], a: [1, -0.5] }, { b: [2], a: [1, 0.25] }] }),
    streamRecipe('fir', { b: [1e308, 1e308, 2] }),
  ];
  for (const def of cases) {
    const worker = testWorker();
    const { client, backend, range } = await bridge(worker, def, input, { tileSize: 3, block: 2 });
    const expected = [];
    const checkpoints = new Float64Array(range.checkpointBytes / 8);
    for await (const { data } of range.firstPass(checkpoints)) expected.push(...data.values);
    const received = [];
    for await (const { data } of backend.firstPass()) received.push(...data.values);
    assert.deepEqual(received, expected);
    const order = [3, 2, 1, 0];
    const tiles = await Promise.all(order.map((tile) => backend.computeTile(tile)));
    for (const [j, tile] of order.entries()) assert.deepEqual([...tiles[j]], expected.slice(tile * 3, tile * 3 + 3));
    const opens = worker.sent.filter(({ type }) => type === 'open');
    assert.equal(opens.filter((message) => message.definition).length, 1);
    assert.equal(new Set(opens.map((message) => message.range)).size, 1);
    backend.dispose();
    client.dispose();
  }
});

test('B5 Worker transfers both Envelope bounds in each progress block and tile', async () => {
  const worker = testWorker();
  const input = source(Float64Array.of(0, 2, 4, 6, 8, 10, 14, 18), {
    dt: 1, t0: 0, segments: [{ first: 0, count: 5, t0: 0 }, { first: 5, count: 3, t0: 0.5 }],
  });
  const { client, backend } = await bridge(worker, streamRecipe('envelope', { sweeps: 2 }), input, { tileSize: 2, block: 1 });
  const out = [];
  for await (const { data } of backend.firstPass()) out.push([[...data.low], [...data.high]]);
  assert.deepEqual(out, [[[2], [12]], [[4], [16]]]);
  const tile = await backend.computeTile(0);
  assert.deepEqual([[...tile.low], [...tile.high]], [[2, 4], [12, 16]]);
  assert.ok(worker.sent.filter(({ type }) => type === 'block').every(({ low, high }) => low && high));
  backend.dispose();
  client.dispose();
});

test('B5 Worker cancellation during the second sweep keeps reservations until its read settles', async () => {
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  const signal = createAbort();
  const budget = createBudget(50000);
  const workBudget = createBudget(50000);
  let release;
  const raw = Float64Array.of(0, 1, 2, 3, 4, 5);
  const C1 = source(raw, {
    dt: 1, t0: 0, segments: [{ first: 0, count: 3, t0: 0 }, { first: 3, count: 3, t0: 0 }],
    readRawRange(first, end) {
      if (first < 3) return raw.subarray(first, end);
      return new Promise((resolve) => { release = () => resolve(raw.subarray(first, end)); });
    },
  });
  const pending = createFcTrace(streamRecipe('envelope', { sweeps: 2 }), { C1 }, {
    computeClient: client, budget, workBudget, signal: signal.signal, block: 2,
  }).catch((error) => error);
  await until(() => release);
  signal.abort();
  await until(() => worker.sent.some(({ type }) => type === 'error'));
  assert.ok(budget.available < 50000 && workBudget.available < 50000);
  assert.equal(worker.sent.some(({ type }) => type === 'block'), false);
  release();
  assert.equal((await pending).name, 'AbortError');
  assert.equal(budget.available, 50000);
  assert.equal(workBudget.available, 50000);
  assert.equal(worker.sent.filter(({ type }) => type === 'closeRange').length, 1);
  client.dispose();
});

test('B5 admits sample-independent sweep work and rejects oversized checkpoint plans before reading', async () => {
  const count = 50_000_000;
  let reads = 0;
  const C1 = source(new Float64Array(0), { dt: 1, t0: 0, count: count * 2,
    segments: [{ first: 0, count, t0: 0 }, { first: count, count, t0: 0.5 }],
    rawRange(first, end) { reads++; assert.ok(end - first <= 8); return new Float64Array(end - first); },
  });
  const signal = createAbort();
  const options = { block: 7, tileSize: 20_000, budget: 5_000_000 };
  let planned = 0;
  await assert.rejects(() => createFcTrace(streamRecipe('envelope', { sweeps: 2 }), { C1 }, {
    ...options, signal: signal.signal, onPlanned(plan) { planned++; assert.equal(plan.raw, 0); signal.abort(); },
  }), /aborted/);
  assert.equal(planned, 1);
  assert.equal(reads, 0);

  const iir = streamRecipe('iir', { b: new Array(1024).fill(0.5) });
  const range = await prepareFcRange(iir, { C1 }, { ...options, block: 20_000 });
  assert.equal(range.block, 256);
  assert.equal(range.checkpointBytes, (Math.ceil(C1.count / options.tileSize) - 1) * 1023 * 8);
  assert.equal((await createFcTrace(iir, { C1 }, options)).code, 'fc.memory');
  await assert.rejects(() => createFcTrace(streamRecipe('envelope', { sweeps: 2 }), { C1 }, {
    ...options, workBudget: createBudget(2100),
  }), /compute.memory-budget/);
  assert.equal(reads, 0);
});

test('B5 reserves both active coefficient copies before preparing a filter', async () => {
  let prepared = false;
  const C1 = source(Float64Array.of(1, 2, 3));
  Object.defineProperty(C1, 'rawRange', { get() {
    prepared = true;
    throw new Error('Unexpected preparation');
  } });
  const workBudget = createBudget(9_000);
  const def = streamRecipe('fir', { b: new Array(1024).fill(0.5) });
  await assert.rejects(() => createFcTrace(def, { C1 }, { workBudget }), /compute.memory-budget/);
  assert.equal(prepared, false);
  assert.equal(workBudget.available, 9_000);
});

test('B5 retirement waits for a dependent replay and rejects concurrent work outside its budget', async () => {
  const worker = testWorker();
  const client = createFcComputeClient(worker.port);
  const workBudget = createBudget(17000);
  const budget = createBudget(50000);
  const raw = Float64Array.from({ length: 12 }, (_, i) => i + 1);
  let gate = false, release;
  const C1 = source(raw, { readRawRange(first, end) {
    if (!gate) return raw.subarray(first, end);
    return new Promise((resolve) => { release = () => resolve(raw.subarray(first, end)); });
  } });
  const options = { computeClient: client, workBudget, budget, tileSize: 3, block: 2 };
  const parent = await createFcTrace(streamRecipe('integral'), { C1 }, { ...options, revision: 1 });
  const def = streamRecipe('fir', { b: [1, 0.5] }, 'Fc2', 'Fc1');
  const child = await createFcTrace(def, { Fc1: parent }, { ...options, revision: 2 });

  gate = true;
  const pending = child.computeTile(2).catch((error) => error);
  await until(() => release);
  await assert.rejects(() => child.computeTile(0), /compute.memory-budget/);
  child.dispose();
  parent.dispose();
  assert.ok(workBudget.available < 17000 && budget.available < 50000);
  release();
  assert.equal((await pending).name, 'AbortError');
  assert.equal(workBudget.available, 17000);
  assert.equal(budget.available, 50000);
  assert.equal(worker.sent.filter(({ type }) => type === 'closeRange').length, 2);
  client.dispose();
});

test('B5 retry rebuilds lost Worker checkpoints for a dependent and its source', async () => {
  const workers = [];
  const computeClient = createFcComputeClient(() => {
    const worker = testWorker();
    workers.push(worker);
    return worker.port;
  });
  const C1 = source(Float64Array.of(1, 2, 3, 4), { dt: 1 });
  const defs = {
    Fc1: streamRecipe('integral'),
    Fc2: streamRecipe('fir', { b: [1, 0.5] }, 'Fc2', 'Fc1'),
  };
  const detached = [];
  const runs = createFcRuns({ defs: () => defs, zooms: () => ({}), sourceData: () => C1,
    pool: createBudget(), workBudget: createBudget(), computeClient,
    onProgress() {}, onDone() {}, onFail() {}, onDetach: (name) => detached.push(name),
  });
  const before = await runs.ensure('Fc2');
  const revision = runs.revision('Fc1');
  workers[0].crash();
  const lost = await before.computeTile(0).catch((error) => error);
  assert.equal(lost.key, FC_WORKER_ERROR);
  assert.equal(runs.retryWorker('Fc2'), true);
  assert.deepEqual(detached, ['Fc2', 'Fc1']);
  const after = await runs.ensure('Fc2');
  assert.ok(runs.revision('Fc1') > revision);
  assert.deepEqual([...await after.computeTile(0)], [0, 1.5, 4.75, 9.5]);
  assert.equal(workers.length, 2);
  runs.dispose();
  computeClient.dispose();
});
