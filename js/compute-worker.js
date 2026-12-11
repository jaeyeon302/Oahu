// Worker transport for the shared measurement and Fc runner. Jobs and results are local to
// the page. Blob reads stay in the Worker, while custom sources can supply bounded ranges.
import { createBudget, createRunner, keysFor, trcSampleReader } from './compute-jobs.js';
import { budgetError } from './compute-budget.js';
import { createComputeWorkerHost } from './compute-host.js';
import { fromFile } from './lnb.js';
import { checkAborted, createAbort } from './range-decode.js';

const failure = (key, vars) => Object.assign(new Error(key), { key, vars });
const stopped = () => Object.assign(new Error('Compute job cancelled'), { name: 'AbortError' });
const packError = (error) => ({ name: error?.name ?? 'Error', message: error?.message ?? String(error),
  key: error?.key, vars: error?.vars });
const unpackError = ({ message, ...fields }) => Object.assign(new Error(message), fields);

function sourceMeta({ count, dt, t0, hUnit, vUnit, format, segments, domain }) {
  return { count, dt, t0, hUnit, vUnit, format, segments, domain };
}

function copyRead(value) {
  const copy = (part) => ArrayBuffer.isView(part) ? part.slice() : part;
  if (ArrayBuffer.isView(value)) {
    const samples = copy(value);
    return [samples, [samples.buffer]];
  }
  if (!value) return [value];
  const data = {};
  const transfer = [];
  for (const key of ['values', 'real', 'imaginary', 'low', 'high', 'codes', 'clipped']) {
    if (!Object.hasOwn(value, key)) continue;
    const part = data[key] = copy(value[key]);
    if (ArrayBuffer.isView(part)) transfer.push(part.buffer);
  }
  return [data, transfer];
}

function resultBuffers(result) {
  return result.blocks?.flatMap((block) => keysFor(result.format).map((key) => block[key].buffer)) ?? [];
}

/** The public runner API, backed by one module Worker and a budget owned by the caller. */
export function createWorkerRunner({ readSource, budget = createBudget(), block, concurrency, onProgress,
  createWorker = () => createComputeWorkerHost().connect('runner') } = {}) {
  if (typeof readSource !== 'function') throw new TypeError('Invalid compute runner options');
  const requests = new Map(); // private request id -> job; public ids can be reused after cancel
  const jobs = new Map();
  const tokens = new Map();
  let next = 0;
  let latest = -1;
  let retired = -1;
  let worker;
  let failureReason;

  function release(id) {
    if (!tokens.has(id)) return;
    budget.release(tokens.get(id));
    tokens.delete(id);
  }

  function finish(state, error, value) {
    if (requests.get(state.id) !== state) return;
    requests.delete(state.id);
    jobs.delete(state.job.id);
    if (error) {
      state.controller.abort();
      state.reject(error);
    } else state.resolve({ ...value, id: state.job.id });
  }

  function close(error) {
    if (failureReason) return;
    failureReason = error;
    worker?.terminate?.();
    for (const state of requests.values()) finish(state, error);
    for (const id of tokens.keys()) release(id);
  }

  function send(data, transfer) {
    try {
      worker.postMessage(data, transfer ?? []);
      return true;
    } catch (error) {
      // A single uncloneable job or source must not take down unrelated requests.
      if (error?.name === 'DataCloneError') throw error;
      close(error);
      return false;
    }
  }

  async function onMessage({ data }) {
    const { type, id, call } = data;
    if (type === 'release') {
      release(data.token);
      return;
    }
    const state = requests.get(id);
    if (type === 'done') {
      if (state) finish(state, data.error && unpackError(data.error), data.value);
      return;
    }
    if (type === 'progress') {
      if (state) {
        try {
          state.onProgress?.({ ...data.value, id: state.job.id });
        } catch (error) {
          finish(state, error);
          send({ type: 'cancel', id });
        }
      }
      return;
    }
    if (type !== 'call') return;
    const reply = (value, transfer, error) => send({ type: 'reply', call, value, error }, transfer);
    let reserved;
    try {
      if (!state) throw stopped();
      const signal = state.controller.signal;
      const context = { ...data.context, job: state.job, signal };
      let value;
      let transfer;
      if (data.method === 'source') {
        const raw = await readSource(data.name, context);
        checkAborted(signal);
        if (!raw) value = null;
        else {
          const meta = typeof raw.read === 'function' ? sourceMeta(raw) : null;
          const trc = raw.entry && raw.header ? { entry: raw.entry, header: raw.header } : null;
          const file = raw.file;
          if (file && trc) value = { meta, trc, file };
          else if (meta || (trc && raw.source)) {
            state.sources.set(call, raw);
            value = { meta, trc, source: call };
          } else value = null;
        }
      } else if (data.method === 'read') {
        const raw = state.sources.get(data.source);
        if (typeof raw?.read === 'function') {
          const chunk = await raw.read(data.first, data.count, context);
          checkAborted(signal);
          [value, transfer] = copyRead(chunk);
        } else {
          const bytes = await raw.source.read(data.first, data.count);
          checkAborted(signal);
          value = bytes.slice();
          transfer = [value.buffer];
        }
      } else if (data.method === 'block') {
        await state.onBlock({ ...data.value, id: state.job.id });
        checkAborted(signal);
      } else if (data.method === 'reserve') {
        const bytes = data.partial ? Math.min(budget.available, data.bytes) : data.bytes;
        if (bytes) {
          const token = budget.reserve(bytes);
          if (token == null || token === false) throw budgetError(bytes, budget.available);
          tokens.set(call, token);
          reserved = call;
        }
        value = { bytes, token: reserved };
      }
      reply(value, transfer);
    } catch (error) {
      if (reserved !== undefined) release(reserved);
      reply(undefined, undefined, packError(error));
    }
  }

  function start() {
    if (worker) return;
    worker = createWorker();
    worker.onmessage = onMessage;
    worker.onerror = worker.onmessageerror = (event) => {
      event?.preventDefault?.();
      close(Object.assign(new Error(event?.message || 'The compute Worker stopped'), { worker: true }));
    };
    send({ type: 'init', block, concurrency });
  }

  function cancel(state) {
    finish(state, stopped());
    if (!failureReason) send({ type: 'cancel', id: state.id });
  }

  return {
    reserve: (bytes) => budget.reserve(bytes),
    release: (token) => budget.release(token),
    submit(job, { onBlock, onProgress: progress = onProgress } = {}) {
      if (failureReason) return Promise.reject(failureReason);
      const { id, generation, kind, spec } = job ?? {};
      if (id == null || !Number.isSafeInteger(generation) || generation < 0 ||
          !['fc', 'measure'].includes(kind) || !spec) return Promise.reject(failure('compute.job'));
      if (generation <= retired || generation < latest) return Promise.reject(stopped());
      if (generation > latest) {
        latest = generation;
        for (const state of jobs.values()) if (state.job.generation < latest) cancel(state);
      }
      if (jobs.has(id)) return Promise.reject(failure('compute.duplicate-id', { id }));
      return new Promise((resolve, reject) => {
        const state = { id: ++next, job, resolve, reject, onBlock, onProgress: progress,
          sources: new Map(), controller: createAbort() };
        jobs.set(id, state);
        requests.set(state.id, state);
        try {
          start();
          if (!failureReason) send({ type: 'submit', job: { ...job, id: state.id }, stream: Boolean(onBlock) });
        } catch (error) {
          finish(state, error);
        }
      });
    },
    cancel(id) {
      const state = jobs.get(id);
      if (!state) return false;
      cancel(state);
      return true;
    },
    cancelGeneration(generation) {
      if (!Number.isSafeInteger(generation) || generation < 0) throw new RangeError('Invalid compute generation');
      retired = Math.max(retired, generation);
      for (const state of jobs.values()) if (state.job.generation <= retired) cancel(state);
    },
    dispose() { close(stopped()); },
  };
}

/** Attach the runner to the Worker global (or to a port connected to it). */
export function serveComputeWorker(port) {
  const calls = new Map();
  const jobs = new Set();
  let next = 0;
  let runner;
  let closed = false;
  const send = (data, transfer = []) => { if (!closed) port.postMessage(data, transfer); };

  function ask(id, method, data = {}, transfer, waitOnCancel = false) {
    if (closed) return Promise.reject(stopped());
    return new Promise((resolve, reject) => {
      const call = ++next;
      calls.set(call, { id, resolve, reject, waitOnCancel });
      try {
        send({ type: 'call', id, call, method, ...data }, transfer);
      } catch (error) {
        calls.delete(call);
        reject(error);
      }
    });
  }

  async function readSource(name, { job, signal, ...context }) {
    const value = await ask(job.id, 'source', { name, context });
    checkAborted(signal);
    if (!value) return null;
    const { meta, trc, file, source } = value;
    const read = (first, count) => ask(job.id, 'read', { source, first, count, context });
    if (trc && (file || !meta)) {
      const bytes = file ? fromFile(file) : { read };
      return meta ? { ...meta, read: trcSampleReader(bytes, trc.entry, trc.header) } : { ...trc, source: bytes };
    }
    return { ...meta, read };
  }

  port.onmessage = ({ data }) => {
    const { type, id, call } = data;
    if (type === 'reply') {
      const pending = calls.get(call);
      if (!pending) return;
      calls.delete(call);
      if (data.error) pending.reject(unpackError(data.error));
      else pending.resolve(data.value);
    } else if (type === 'cancel') {
      runner?.cancel(id);
      for (const [key, pending] of calls) {
        // A reserve already granted by the page must come back so the runner can release it.
        if (pending.id !== id || pending.waitOnCancel) continue;
        calls.delete(key);
        pending.reject(stopped());
      }
    } else if (type === 'init') {
      runner = createRunner({ readSource, block: data.block, concurrency: data.concurrency,
        workerBudget: {
          reserve: (id, bytes, partial) => ask(id, 'reserve', { bytes, partial }, undefined, true),
          release: (token) => send({ type: 'release', token }),
        },
        onProgress: (value) => send({ type: 'progress', id: value.id, value }),
      });
    } else if (type === 'submit') {
      const { job, stream } = data;
      const onBlock = stream ? (value) => {
        const transfer = Object.values(value).filter(ArrayBuffer.isView).map((field) => field.buffer);
        return ask(job.id, 'block', { value }, transfer);
      } : undefined;
      jobs.add(job.id);
      runner.submit(job, { onBlock })
        .then((value) => send({ type: 'done', id: job.id, value }, resultBuffers(value)))
        .catch((error) => send({ type: 'done', id: job.id, error: packError(error) }))
        .finally(() => { jobs.delete(job.id); });
    }
  };

  return () => {
    closed = true;
    port.onmessage = null;
    for (const id of jobs) runner?.cancel(id);
    for (const { reject } of calls.values()) reject(stopped());
    jobs.clear();
    calls.clear();
  };
}
