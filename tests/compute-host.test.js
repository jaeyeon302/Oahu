import { assert, test } from './harness.js';
import { createBudget } from '../js/compute-jobs.js';
import { createComputeWorkerHost, serveComputeWorkerHost } from '../js/compute-host.js';
import { createWorkerRunner, serveComputeWorker } from '../js/compute-worker.js';
import { createFcComputeClient, FC_WORKER_ERROR } from '../js/fc-compute-client.js';
import { attachFcComputeServer } from '../js/fc-compute-server.js';
import { createFcTrace } from '../js/fc-trace.js';

function pair() {
  const listeners = [new Map(), new Map()];
  const endpoint = (side) => ({
    addEventListener(type, fn) {
      if (!listeners[side].has(type)) listeners[side].set(type, new Set());
      listeners[side].get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners[side].get(type)?.delete(fn); },
    start() {},
    close() { this.onmessage = null; listeners[side].clear(); },
    postMessage(value) {
      const other = side ? port1 : port2;
      Promise.resolve().then(() => {
        const event = { data: value };
        other.onmessage?.(event);
        for (const fn of listeners[1 - side].get('message') ?? []) fn(event);
      });
    },
  });
  const port1 = endpoint(0), port2 = endpoint(1);
  return { port1, port2 };
}

function loopback() {
  const harness = { opened: 0, stopped: 0, detached: [] };
  harness.host = createComputeWorkerHost({
    createChannel: pair,
    createWorker() {
      const remote = {};
      harness.opened++;
      harness.endpoint = {
        postMessage: (data) => remote.onmessage?.({ data }),
        terminate() { harness.stopped++; remote.onmessage = null; },
      };
      const wrap = (name, attach) => (port) => {
        const detach = attach(port);
        return () => { harness.detached.push(name); detach(); };
      };
      serveComputeWorkerHost(remote, { runner: wrap('runner', serveComputeWorker), fc: wrap('fc', attachFcComputeServer) });
      return harness.endpoint;
    },
  });
  return harness;
}

async function workerHarness() {
  if (typeof Worker === 'function') {
    const stats = { opened: 0, stopped: 0 };
    const workerURL = new URL('../js/compute.worker.js', import.meta.url);
    stats.host = createComputeWorkerHost({ createWorker() {
      stats.opened++;
      const worker = new Worker(workerURL, { type: 'module' });
      const terminate = worker.terminate.bind(worker);
      worker.terminate = () => { stats.stopped++; terminate(); };
      return worker;
    } });
    return stats;
  }
  if (typeof process === 'undefined' || !process.versions?.node) return loopback();
  const { Worker: Thread } = await import('node:worker_threads');
  const entry = new URL('../js/compute.worker.js', import.meta.url).href;
  const bootstrap = `import { parentPort } from 'node:worker_threads';
    globalThis.self = {};
    await import(${JSON.stringify(entry)});
    parentPort.on('message', (data) => self.onmessage({ data }));`;
  const stats = { opened: 0, stopped: 0 };
  stats.host = createComputeWorkerHost({ createWorker() {
    stats.opened++;
    const thread = new Thread(new URL('data:text/javascript,' + encodeURIComponent(bootstrap)));
    const worker = { postMessage: (data, transfer) => thread.postMessage(data, transfer),
      terminate: () => { stats.stopped++; void thread.terminate(); } };
    thread.on('error', (error) => worker.onerror?.(error));
    thread.on('messageerror', (error) => worker.onmessageerror?.(error));
    return worker;
  } });
  return stats;
}

const values = Float64Array.of(0, 4, 8, 12, 16, 20);
const input = { count: values.length, dt: 2, t0: -4, hUnit: 's', vUnit: 'V', gain: 1, offset: 0,
  sampleBytes: 8, rawRange: (first, end) => values.subarray(first, end) };
const recipe = { name: 'Fc1', op: 'eres', params: { bits: 0.5 }, sources: ['C1'] };
const job = { id: 'mean', generation: 1, kind: 'measure', spec: { source: 'C1', edges: false } };
const source = { ...input, read: (first, count) => input.rawRange(first, first + count) };
const budgetBytes = 1 << 20;

test('one Compute Worker runs measurements alongside indexed Fc jobs and keeps their channels independent', async () => {
  const harness = await workerHarness();
  const { host } = harness;
  assert.equal(harness.opened, 0);
  const budget = createBudget(budgetBytes);
  const runner = createWorkerRunner({ createWorker: () => host.connect('runner'), budget, readSource: () => source, block: 2 });
  const fc = createFcComputeClient(() => host.connect('fc'));
  let computed;
  try {
    const [result, fcResult] = await Promise.all([
      runner.submit(job),
      createFcTrace(recipe, { C1: input }, { computeClient: fc, workBudget: budget, block: 2, tileSize: 3 }),
    ]);
    computed = fcResult;
    assert.equal(result.segments[0].measurements.values.mean, 10);
    assert.equal(harness.opened, 1);
    assert.equal(budget.available, budgetBytes);
    runner.dispose();
    assert.equal(harness.stopped, 0);
    assert.deepEqual(Array.from(await computed.computeTile(0)), [2, 6, 10]);
    assert.deepEqual(Array.from(await computed.computeTile(1)), [14]);
    assert.equal(budget.available, budgetBytes);
  } finally {
    computed?.dispose();
    runner.dispose();
    fc.dispose();
    host.dispose();
  }
});

test('a Compute Worker crash retires both channel owners and the Fc client can reopen a new Worker', async () => {
  const harness = loopback();
  const { host } = harness;
  let openedRead, unblock;
  const reading = new Promise((resolve) => { openedRead = resolve; });
  const blocked = new Promise((resolve) => { unblock = resolve; });
  const budget = createBudget(budgetBytes);
  const runner = createWorkerRunner({ createWorker: () => host.connect('runner'), budget, block: 2,
    readSource: () => ({ ...source, async read() { openedRead(); await blocked; return values.subarray(0, 2); } }) });
  const fc = createFcComputeClient(() => host.connect('fc'));
  let computed;
  try {
    computed = await createFcTrace(recipe, { C1: input }, { computeClient: fc, workBudget: budget, block: 2, tileSize: 3 });
    const measured = runner.submit(job);
    await reading;
    assert.equal(harness.opened, 1);
    let read;
    const readStarted = new Promise((resolve) => { read = resolve; });
    const held = { ...input, async readRawRange(first, end) { read(); await blocked; return input.rawRange(first, end); } };
    const pending = createFcTrace({ ...recipe, name: 'Fc2' }, { C1: held },
      { computeClient: fc, workBudget: budget, block: 2, tileSize: 3 });
    await readStarted;
    const rejected = measured.catch((error) => error);
    const fcRejected = pending.catch((error) => error);
    harness.endpoint.onerror({ message: 'synthetic Worker failure' });
    unblock();
    assert.equal((await rejected).worker, true);
    assert.equal((await fcRejected).key, FC_WORKER_ERROR);
    assert.equal(harness.stopped, 1);
    assert.equal(budget.available, budgetBytes);
    assert.deepEqual(Array.from(await computed.computeTile(0)), [2, 6, 10]);
    assert.equal(harness.opened, 2);
  } finally {
    unblock();
    computed?.dispose();
    runner.dispose();
    fc.dispose();
    host.dispose();
  }
});

test('retiring one compute channel detaches its server before the other channel closes', () => {
  const harness = loopback();
  const runner = harness.host.connect('runner');
  const fc = harness.host.connect('fc');
  try {
    runner.terminate();
    assert.equal(harness.opened, 1);
    assert.equal(harness.stopped, 0);
    assert.deepEqual(harness.detached, ['runner']);
  } finally {
    fc.terminate();
    harness.host.dispose();
  }
  assert.equal(harness.stopped, 1);
});
