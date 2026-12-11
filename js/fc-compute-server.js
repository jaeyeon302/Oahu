// Indexed compute Worker. Waiting for a read or an acknowledgment leaves other tasks runnable.
import { prepareFcRangeFromReaders } from './fc-range.js';
import { isStreamFc } from './fc-model.js';
import { checkAborted, createAbort } from './range-decode.js';

export function attachFcComputeServer(port) {
  const tasks = new Map();
  const ranges = new Map();
  const send = (task, type, fields, buffers) => port.postMessage({ ...task.id, type, ...fields }, buffers);

  function stop(task) {
    task.controller.abort();
    task.reply?.(null);
  }

  async function run(task, request) {
    const { signal } = task.controller;
    const wait = async (type, id, announce) => {
      checkAborted(signal);
      const message = await new Promise((resolve) => {
        task.reply = resolve;
        task.expected = { type, id };
        announce();
      });
      task.reply = task.expected = null;
      checkAborted(signal);
      if (message.error) throw Object.assign(new Error(message.error.message), message.error);
      return message;
    };
    try {
      const entry = task.range;
      const post = (type, fields, buffers) => send(task, type, fields, buffers);
      task.read = async (first, length) => {
        const id = ++task.readId;
        const reply = await wait('readResult', id, () =>
          post('read', { id, first, count: length }));
        if (reply.first !== first || reply.count !== length || reply.values?.length !== length) {
          throw new Error('Invalid Fc source reply');
        }
        return { values: reply.values };
      };
      let range = entry?.evaluator;
      if (!range) {
        if (entry && request.type !== 'pass') throw new Error('Fc pass is unavailable');
        const { definition, source, options } = entry?.open ?? task.open;
        const read = entry ? (first, length, { signal }) => entry.readers.get(signal)(first, length) : task.read;
        const reader = { ...source, read };
        range = await prepareFcRangeFromReaders(definition, new Map([[definition.sources[0], reader]]),
          { ...options, floatType: options.float32 ? Float32Array : Float64Array, signal });
        if (entry) {
          if (range.meta.count !== options.count || range.meta.t0 !== options.t0 ||
              range.checkpointBytes !== options.checkpointBytes) throw new Error('Fc grid differs from reserved plan');
          entry.evaluator = range;
          if (range.checkpointBytes) {
            entry.checkpoints = new Float64Array(range.checkpointBytes / Float64Array.BYTES_PER_ELEMENT);
          }
          entry.open = null;
        }
      }
      entry?.readers.set(signal, task.read);
      const checkpoints = entry?.checkpoints;
      if (request.type === 'pass') {
        for await (const { first, data } of range.firstPass(checkpoints, signal)) {
          await wait('ack', first, () => post('block', { id: first, first, ...data },
            Object.values(data).map((values) => values.buffer)));
        }
        checkAborted(signal);
        if (entry) entry.ready = true;
        post('done');
      } else {
        const result = await range.computeTile(request.tile, checkpoints, signal);
        const data = range.format === 'real' ? { values: result } : result;
        checkAborted(signal);
        post('done', { tile: request.tile, ...data }, Object.values(data).map((values) => values.buffer));
      }
    } catch (error) {
      send(task, 'error', { error: {
        name: error?.name, key: error?.key, vars: error?.vars, message: String(error?.message ?? error),
      } });
    } finally {
      task.range?.readers.delete(signal);
      tasks.delete(task.id.task);
    }
  }

  function receive({ data: message }) {
    const { type, task: token, generation, name, revision, range: rangeId } = message;
    const task = tasks.get(token);
    const entry = ranges.get(rangeId);
    const matched = entry && entry.generation === generation && entry.name === name && entry.revision === revision;
    if (type === 'closeRange') {
      if (matched) ranges.delete(rangeId);
      return;
    }
    if (type === 'open') {
      const id = { task: token, generation, name, revision };
      if (!task && message.definition?.name === name && message.definition.op === 'eres') {
        tasks.set(token, { id, open: message, readId: 0, controller: createAbort() });
      } else if (!task && rangeId != null) {
        let range = matched ? entry : null;
        if (!entry && message.definition?.name === name && isStreamFc(message.definition.op)) {
          range = { generation, name, revision, open: message, readers: new Map() };
          ranges.set(rangeId, range);
        }
        if (range) tasks.set(token, { id, range, readId: 0, controller: createAbort() });
        else send({ id }, 'error', { error: { key: 'fc.worker', message: 'Fc range is unavailable' } });
      }
      return;
    }
    if (!task || task.id.generation !== generation || task.id.name !== name || task.id.revision !== revision) return;
    if (type === 'cancel' || type === 'close') {
      stop(task);
      if (!task.running) {
        tasks.delete(token);
        send(task, 'error', { error: { name: 'AbortError', message: 'The operation was aborted' } });
      }
    } else if ((type === 'pass' || type === 'tile') && !task.running) {
      if (task.range && (type === 'tile' ? !task.range.ready : task.range.started)) {
        tasks.delete(token);
        send(task, 'error', { error: { key: 'fc.worker', message: 'Fc pass is unavailable' } });
        return;
      }
      if (task.range && type === 'pass') task.range.started = true;
      task.running = true;
      void run(task, message);
    } else if (task.expected?.type === type && task.expected.id === message.id) {
      task.expected = null;
      task.reply(message);
    }
  }

  port.addEventListener('message', receive);
  port.start?.();
  return () => {
    port.removeEventListener('message', receive);
    for (const task of tasks.values()) stop(task);
    tasks.clear();
    ranges.clear();
  };
}
