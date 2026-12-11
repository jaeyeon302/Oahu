// The scope keeps source ownership. Only bounded copies leave it.
import { describeFcSource, fcSourceReader } from './fc-range.js';
import { isStreamFc } from './fc-model.js';
import { checkAborted, createAbort } from './range-decode.js';

export const FC_WORKER_ERROR = 'fc.worker';
const unsigned = (n) => Number.isSafeInteger(n) && n >= 0;
const failure = () => Object.assign(new Error('Fc compute Worker failed'), { key: FC_WORKER_ERROR });
let lastGeneration = 0;

export function createFcComputeClient(port, { generation = ++lastGeneration } = {}) {
  const tasks = new Map();
  let connection;
  let disposed = false;
  let nextTask = 0;

  function disconnect(link, error) {
    if (connection !== link) return;
    connection = null;
    const { port, receive, crash } = link;
    port.removeEventListener('message', receive);
    port.removeEventListener('error', crash);
    port.removeEventListener('messageerror', crash);
    port.terminate?.();
    for (const task of tasks.values()) {
      if (task.link !== link || task.terminal) continue;
      task.controller.abort();
      task.finish(error);
    }
  }

  function connect() {
    if (disposed) throw failure();
    if (connection) return connection;
    try {
      const endpoint = typeof port === 'function' ? port() : port;
      const link = { port: endpoint };
      link.crash = () => disconnect(link, failure());
      link.receive = ({ data: message }) => {
        const task = tasks.get(message?.task);
        if (task?.link === link && !task.terminal && message.generation === generation &&
            message.name === task.id.name && message.revision === task.id.revision) task.receive(message);
      };
      endpoint.addEventListener('message', link.receive);
      endpoint.addEventListener('error', link.crash);
      endpoint.addEventListener('messageerror', link.crash);
      endpoint.start?.();
      connection = link;
      return link;
    } catch {
      throw failure();
    }
  }

  function openRange({ definition, sources, range, revision }) {
    const persistent = isStreamFc(definition.op);
    if ((!persistent && definition.op !== 'eres') || definition.sources.length !== 1) {
      throw new RangeError('Unsupported Fc compute range');
    }
    definition = { ...definition, sources: [...definition.sources], params: { ...definition.params } };
    const source = sources.get(definition.sources[0]);
    const descriptor = describeFcSource(source);
    if (!descriptor) throw new Error('Fc source samples are unavailable');
    const reader = fcSourceReader(source, descriptor);
    const active = new Set();
    const { block, tileSize, meta, ArrayType, fields, format, checkpointBytes, eresRead } = range;
    const options = { block, tileSize, float32: ArrayType === Float32Array,
      ...(persistent && { count: meta.count, t0: meta.t0, checkpointBytes }) };
    const sourceType = [null, Int8Array, Int16Array, null, Float32Array][descriptor.sampleBytes];
    let closed = false;
    let rangeLink, rangeId;

    function start(type, tile, signal, workPool) {
      checkAborted(signal);
      if (closed) throw failure();
      const opening = persistent && !rangeLink && type === 'pass';
      if (persistent && !opening && (!rangeLink || rangeLink !== connection)) throw failure();
      const link = connect();
      const id = { task: ++nextTask, generation, name: definition.name, revision };
      if (opening) {
        rangeLink = link;
        rangeId = id.task;
      }
      const controller = createAbort();
      const context = { signal: controller.signal, workPool, hold: new Map() };
      let wake, packet, pendingRead, problem, shutdown;
      let nextRead = 1;
      let first = type === 'tile' ? tile * tileSize : 0;
      const end = type === 'tile' ? Math.min(first + tileSize, meta.count) : meta.count;
      let blockLength = 0;
      const post = (type, fields, buffers) => {
        try {
          link.port.postMessage({ ...id, type, ...fields }, buffers);
        } catch {
          link.crash();
        }
      };
      const notify = () => wake?.();
      const finish = (error) => {
        task.terminal = true;
        problem = error;
        notify();
      };
      const cancel = (type = 'cancel') => {
        if (controller.signal.aborted) return;
        controller.abort();
        if (!task.terminal) post(type);
      };
      const onAbort = () => cancel();
      const read = ({ id, first: sourceFirst, count }) => {
        const expected = eresRead?.(first, Math.min(end, (Math.floor(first / tileSize) + 1) * tileSize));
        const valid = persistent ? unsigned(sourceFirst) && unsigned(count) &&
          count > 0 && count <= block + 1 && sourceFirst <= descriptor.count - count
          : expected && sourceFirst === expected.first && count === expected.count;
        if (pendingRead || packet || blockLength || id !== nextRead++ || !valid) {
          link.crash();
          return;
        }
        if (!persistent) {
          if (type === 'tile') first += expected.length;
          else blockLength = expected.length;
        }
        pendingRead = Promise.resolve().then(async () => {
          checkAborted(context.signal);
          const { values } = await reader.read(sourceFirst, count, context);
          checkAborted(context.signal);
          if (sourceType ? !(values instanceof sourceType)
            : !(values instanceof Float32Array || values instanceof Float64Array)) {
            throw new Error('Invalid Fc source sample type');
          }
          const owned = values.slice();
          pendingRead = null;
          post('readResult', { id, first: sourceFirst, count, values: owned }, [owned.buffer]);
        }).catch((error) => {
          pendingRead = null;
          if (!task.terminal && !context.signal.aborted) {
            post('readResult', { id, error: {
              name: error?.name, key: error?.key, vars: error?.vars, message: String(error?.message ?? error),
            } });
          }
        });
      };
      const validOutput = (values) => values instanceof ArrayType && values.byteOffset === 0 &&
        values.byteLength === values.buffer.byteLength && values.length > 0;
      const validData = (message, length) => fields.every((key) =>
        validOutput(message[key]) && message[key].length === length);
      const receive = (message) => {
        if (message.type === 'error') {
          const error = message.error;
          finish(Object.assign(new Error(error?.message), error));
        } else if (message.type === 'done') {
          const valid = type === 'tile'
            ? message.tile === tile && validData(message, end - tile * tileSize)
            : !packet;
          if (controller.signal.aborted) finish();
          else if (pendingRead || ((!persistent || type === 'pass') && first !== end) || !valid) link.crash();
          else {
            packet = message;
            finish();
          }
        } else if (!controller.signal.aborted) {
          if (message.type === 'read') read(message);
          else {
            const length = message[fields[0]]?.length;
            const expected = persistent ? Math.min(block, end - first, tileSize - first % tileSize) : blockLength;
            if (message.type !== 'block' || type !== 'pass' || packet || pendingRead ||
                message.id !== first || message.first !== first || length > expected || !validData(message, length)) {
              link.crash();
              return;
            }
            first += length;
            blockLength = 0;
            packet = message;
            notify();
          }
        }
      };
      const task = { id, link, controller, cancel, finish, receive, terminal: false };
      tasks.set(id.task, task);
      active.add(task);
      signal?.addEventListener?.('abort', onAbort);
      post('open', { range: rangeId, ...((!persistent || opening) && { definition, source: descriptor, options }) });
      if (!task.terminal) post(type, { tile });
      return {
        async next() {
          while (!task.terminal && !packet) {
            if (signal?.aborted) cancel();
            await new Promise((resolve) => { wake = resolve; });
          }
          checkAborted(signal);
          if (problem) throw problem;
          checkAborted(context.signal);
          return packet;
        },
        ack(message) {
          packet = null;
          if (signal?.aborted) cancel();
          if (!task.terminal && !context.signal.aborted) post('ack', { id: message.id });
        },
        stop() {
          shutdown ??= (async () => {
            cancel();
            while (!task.terminal) await new Promise((resolve) => { wake = resolve; });
            await pendingRead;
            context.hold.clear();
            signal?.removeEventListener?.('abort', onAbort);
            tasks.delete(id.task);
            active.delete(task);
          })();
          return shutdown;
        },
      };
    }

    const unpack = (message) => Object.fromEntries(fields.map((field) => [field, message[field]]));
    return {
      needsRebuild: () => persistent && rangeLink != null && rangeLink !== connection,
      async *firstPass(_checkpoints, signal, workPool) {
        const task = start('pass', undefined, signal, workPool);
        try {
          for (;;) {
            const message = await task.next();
            if (message.type === 'done') return;
            yield { first: message.first, data: unpack(message) };
            task.ack(message);
          }
        } finally {
          await task.stop();
        }
      },
      async computeTile(tile, _checkpoints, signal, workPool) {
        if (!unsigned(tile) || tile >= Math.ceil(meta.count / tileSize)) throw new RangeError('Invalid Fc tile');
        const task = start('tile', tile, signal, workPool);
        try {
          const data = unpack(await task.next());
          return format === 'real' ? data.values : data;
        } finally {
          await task.stop();
        }
      },
      dispose() {
        closed = true;
        for (const task of active) task.cancel('close');
        if (rangeLink && connection === rangeLink) {
          try {
            rangeLink.port.postMessage({ type: 'closeRange', range: rangeId, generation, name: definition.name, revision });
          } catch {
            rangeLink.crash();
          }
        }
      },
    };
  }

  return {
    openRange,
    dispose() {
      disposed = true;
      if (connection) disconnect(connection, failure());
    },
  };
}
