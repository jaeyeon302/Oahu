// Indexed compute Worker. Waiting for a read or an acknowledgment leaves other tasks runnable.
import { prepareFcRangeFromReaders } from './fc-range.js';
import { checkAborted, createAbort } from './range-decode.js';

export function attachFcComputeServer(port) {
  const tasks = new Map();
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
      const { definition, source, options } = task.open;
      const post = (type, fields, buffers) => send(task, type, fields, buffers);
      let readId = 0;
      const reader = { ...source, async read(first, length) {
        const id = ++readId;
        const reply = await wait('readResult', id, () =>
          post('read', { id, first, count: length }));
        if (reply.first !== first || reply.count !== length || reply.values?.length !== length) {
          throw new Error('Invalid Fc source reply');
        }
        return { values: reply.values };
      } };
      const range = await prepareFcRangeFromReaders(definition, new Map([[definition.sources[0], reader]]),
        { ...options, floatType: options.float32 ? Float32Array : Float64Array, signal });
      if (request.type === 'pass') {
        for await (const { first, data: { values } } of range.firstPass(null, signal)) {
          await wait('ack', first, () => post('block', { id: first, first, values }, [values.buffer]));
        }
        checkAborted(signal);
        post('done');
      } else {
        const values = await range.computeTile(request.tile, null, signal);
        checkAborted(signal);
        post('done', { tile: request.tile, values }, [values.buffer]);
      }
    } catch (error) {
      send(task, 'error', { error: {
        name: error?.name, key: error?.key, vars: error?.vars, message: String(error?.message ?? error),
      } });
    } finally {
      tasks.delete(task.id.task);
    }
  }

  function receive({ data: message }) {
    const { type, task: token, generation, name, revision } = message;
    const task = tasks.get(token);
    if (type === 'open') {
      if (!task && message.definition?.op === 'eres' && message.definition.name === name) {
        tasks.set(token, { id: { task: token, generation, name, revision }, open: message, controller: createAbort() });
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
  };
}
