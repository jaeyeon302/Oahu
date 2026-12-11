import { createBudget, createRunner, BUDGET_KEY, sourceFromResult } from '../js/compute-jobs.js';
import { createWorkerRunner, serveComputeWorker } from '../js/compute-worker.js';
import { fromBytes } from '../js/lnb.js';
import { parseTrcHeader } from '../js/trc.js';
import { buildTrc } from './fixtures.js';
import { assert, test } from './harness.js';

const scalar = (id, source, generation = 1, spec = { edges: false }) =>
  ({ id, kind: 'measure', generation, spec: { source, ...spec } });
const invert = (id, source, name = 'Fc1') => ({ id, kind: 'fc', generation: 1,
  spec: { definition: { name, op: 'invert', sources: [source], params: {} } } });
const memory = (values) => ({
  count: values.length, dt: 1, t0: 0, read: (first, count) => values.subarray(first, first + count),
});

function ports() {
  const port = {};
  const worker = {};
  const send = (to) => (value, transfer) => {
    const data = typeof structuredClone === 'function' ? structuredClone(value, { transfer }) : value;
    setTimeout(() => to.onmessage?.({ data }), 0);
  };
  worker.postMessage = send(port);
  port.postMessage = send(worker);
  worker.terminate = () => { worker.onmessage = null; port.onmessage = null; };
  serveComputeWorker(port);
  return worker;
}

async function nativeWorker() {
  if (typeof Worker === 'function') return {};
  if (typeof process === 'undefined' || !process.versions?.node) return { createWorker: ports };
  const { Worker: Thread } = await import('node:worker_threads');
  const server = new URL('../js/compute-worker.js', import.meta.url).href;
  const code = `import { parentPort } from 'node:worker_threads';
    import { serveComputeWorker } from ${JSON.stringify(server)};
    const port = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
    serveComputeWorker(port);
    parentPort.on('message', (data) => port.onmessage({ data }));`;
  return { createWorker() {
    const thread = new Thread(new URL('data:text/javascript,' + encodeURIComponent(code)));
    const worker = {
      postMessage: (data, transfer) => thread.postMessage(data, transfer),
      terminate: () => { void thread.terminate(); },
    };
    thread.on('message', (data) => worker.onmessage?.({ data }));
    thread.on('error', (error) => worker.onerror?.(error));
    return worker;
  } };
}

async function caught(promise) {
  try { await promise; } catch (error) { return error; }
  throw new Error('Expected a rejected compute job');
}

test('Compute Worker reads bounded TRC ranges and returns the same measurements as the local runner', async () => {
  const bytes = buildTrc({ raw: [5, 10, 20, 30, 40, 50], gain: 0.5, offset: 1, littleEndian: false });
  const header = parseTrcHeader(bytes, bytes.length);
  const entry = { offset: 0 };
  const source = fromBytes(bytes);
  const bounded = [];
  const local = createRunner({ block: 2, readSource: () => ({ header, entry, source }) });
  const budget = createBudget(1 << 20);
  const runner = createWorkerRunner({ ...await nativeWorker(), block: 2, budget, readSource(name) {
    if (name === 'blob' && typeof Blob === 'function') return { header, entry, file: new Blob([bytes]) };
    return { header, entry, source: { read(first, count) {
      bounded.push(count);
      return source.read(first, count);
    } } };
  } });
  try {
    const job = scalar('range', 'blob', 1, { edges: false, range: { first: 1, count: 4 } });
    const expected = await local.submit(job);
    assert.deepEqual(await runner.submit(job), expected);
    assert.deepEqual(await runner.submit({ ...job, spec: { ...job.spec, source: 'bytes' } }), expected);
    assert.ok(bounded.length > 0 && bounded.every((size) => size <= 4));
    assert.equal(budget.available, 1 << 20);
  } finally { runner.dispose(); }
});

test('Compute Worker streams with backpressure and transfers Fc results without detaching sources', async () => {
  const values = Float64Array.of(2, 3, 5, 7);
  const budget = createBudget(1 << 20);
  let runner;
  runner = createWorkerRunner({ ...await nativeWorker(), block: 2, budget, async readSource(name) {
    if (name === 'C1') return memory(values);
    return sourceFromResult(await runner.submit(invert('dependency', 'C1')));
  } });
  try {
    const result = await runner.submit(invert('retained', 'C1'));
    assert.deepEqual(result.blocks.map((part) => [...part.values]), [[-2, -3], [-5, -7]]);
    const blocks = [];
    const streamed = await runner.submit(invert('streamed', 'Fc1', 'Fc2'), { async onBlock(part) {
      assert.equal(part.id, 'streamed');
      await new Promise((resolve) => setTimeout(resolve, 1));
      blocks.push([...part.values]);
    } });
    assert.equal(streamed.blocks, undefined);
    assert.deepEqual(blocks, [[2, 3], [5, 7]]);
    assert.deepEqual([...values], [2, 3, 5, 7]);
    assert.equal(budget.available, 1 << 20);
  } finally { runner.dispose(); }
});

test('Compute Worker keeps job identity across generations and releases reservations after cancellation', async () => {
  const budget = createBudget(1 << 20);
  const good = memory(Float64Array.of(5, 7, 9));
  let started;
  let releaseRead;
  const reading = new Promise((resolve) => { started = resolve; });
  const pending = new Promise((resolve) => { releaseRead = resolve; });
  const runner = createWorkerRunner({ ...await nativeWorker(), block: 2, concurrency: 1, budget, readSource(name) {
    if (name === 'good') return good;
    return { ...good, async read(first, count, { signal }) {
      started(signal);
      await pending;
      return good.read(first, count);
    } };
  } });
  try {
    const stages = [];
    const old = caught(runner.submit(scalar('same', 'slow'), { onProgress: (p) => stages.push(p) }));
    const signal = await reading;
    assert.ok(budget.available < 1 << 20);
    const fresh = runner.submit(scalar('same', 'good', 2));
    assert.equal((await old).name, 'AbortError');
    assert.equal(signal.aborted, true);
    assert.equal((await fresh).segments[0].measurements.values.mean, 7);
    releaseRead();
    assert.deepEqual(stages, []);
    assert.equal(budget.available, 1 << 20);
    runner.cancelGeneration(2);
    assert.equal((await caught(runner.submit(scalar('stale', 'good', 2)))).name, 'AbortError');
  } finally {
    releaseRead();
    runner.dispose();
  }
});

test('Compute Worker funds retained edges in stages and returns the caller budget error when exhausted', async () => {
  const values = Float64Array.from({ length: 4000 }, (_, i) => i % 20 < 10 ? 1 : -1);
  const readSource = () => memory(values);
  const spec = { edges: { retainEvents: true } };
  const job = scalar('events', 'C1', 1, spec);
  const options = await nativeWorker();
  const budget = createBudget(1 << 20);
  const limited = createBudget(1 << 20);
  const held = limited.reserve((1 << 20) - 300000);
  const worker = createWorkerRunner({ ...options, readSource, budget, block: 510 });
  const constrained = createWorkerRunner({ ...options, readSource, budget: limited, block: 510 });
  try {
    const expected = await createRunner({ readSource, block: 510 }).submit(job);
    assert.deepEqual(await worker.submit(job), expected);
    assert.equal(budget.available, 1 << 20);
    const failure = await caught(constrained.submit(job));
    assert.equal(failure.key, BUDGET_KEY);
    assert.ok(failure.vars.bytes > failure.vars.available);
    assert.equal(limited.available, 300000);
  } finally {
    worker.dispose();
    constrained.dispose();
    limited.release(held);
  }
});

test('Compute Worker failure releases held working memory and settles pending jobs', async () => {
  const budget = createBudget(1 << 20);
  let worker;
  let entered;
  let unblock;
  const reading = new Promise((resolve) => { entered = resolve; });
  const blocked = new Promise((resolve) => { unblock = resolve; });
  const runner = createWorkerRunner({ block: 2, budget, createWorker: () => worker = ports(),
    readSource: () => ({ ...memory(Float64Array.of(2, 3)), async read() { entered(); return blocked; } }),
  });
  try {
    const job = caught(runner.submit(scalar('pending', 'C1')));
    await reading;
    assert.ok(budget.available < 1 << 20);
    worker.onerror({ message: 'worker unavailable' });
    assert.equal((await job).worker, true);
    assert.equal((await caught(runner.submit(scalar('later', 'C1')))).message, 'worker unavailable');
    assert.equal(budget.available, 1 << 20);
  } finally {
    unblock();
    runner.dispose();
  }
});
