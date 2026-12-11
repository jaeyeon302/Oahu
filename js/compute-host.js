// One module Worker per notebook. Each protocol gets its own MessagePort and lifetime.
export function createComputeWorkerHost({
  createWorker = () => new Worker(new URL('./compute.worker.js', import.meta.url), { type: 'module' }),
  createChannel = () => new MessageChannel(),
} = {}) {
  let current;
  let disposed = false;
  let nextId = 0;

  function retire(link, error) {
    if (current !== link) return;
    current = null;
    link.worker.onerror = link.worker.onmessageerror = null;
    link.worker.terminate();
    for (const channel of link.channels.values()) channel.close(error);
    link.channels.clear();
  }

  function openWorker() {
    if (current) return current;
    const worker = createWorker();
    const link = current = { worker, channels: new Map() };
    worker.onerror = worker.onmessageerror = (event) => {
      event?.preventDefault?.();
      retire(link, event ?? new Error('The compute Worker stopped'));
    };
    return link;
  }

  return {
    connect(service) {
      if (disposed) throw new Error('The compute Worker host is closed');
      if (service !== 'runner' && service !== 'fc') throw new RangeError('Unknown compute Worker service');
      const { port1: port, port2: remote } = createChannel();
      let link;
      try { link = openWorker(); }
      catch (error) {
        port.close();
        remote.close();
        throw error;
      }
      const id = ++nextId;
      const errors = new Set();
      let closed = false;
      const close = (error) => {
        closed = true;
        port.close();
        if (error) {
          endpoint.onerror?.(error);
          for (const listener of errors) listener(error);
        }
        errors.clear();
      };
      // The runner uses Worker properties, while the Fc client uses EventTarget methods.
      const endpoint = {
        set onmessage(handler) { port.onmessage = handler; },
        set onmessageerror(handler) { port.onmessageerror = handler; },
        postMessage(data, transfer) {
          if (closed) throw new Error('The compute Worker channel is closed');
          port.postMessage(data, transfer ?? []);
        },
        addEventListener(type, listener) {
          if (type === 'error') errors.add(listener);
          else port.addEventListener(type, listener);
        },
        removeEventListener(type, listener) {
          if (type === 'error') errors.delete(listener);
          else port.removeEventListener(type, listener);
        },
        start() { port.start(); },
        terminate() {
          if (closed) return;
          close();
          link.channels.delete(id);
          if (!link.channels.size) retire(link);
          else {
            try { link.worker.postMessage({ type: 'detach', id }); }
            catch (error) { retire(link, error); }
          }
        },
      };
      link.channels.set(id, { close });
      try { link.worker.postMessage({ type: 'attach', id, service, port: remote }, [remote]); }
      catch (error) {
        remote.close();
        endpoint.terminate();
        throw error;
      }
      return endpoint;
    },

    dispose() {
      disposed = true;
      if (current) retire(current, new Error('The compute Worker host is closed'));
    },
  };
}

/** Attach or detach a service when the notebook opens or closes its corresponding channel. */
export function serveComputeWorkerHost(worker, services) {
  const mounted = new Map();
  worker.onmessage = ({ data: { type, id, service, port } }) => {
    if (type === 'detach') {
      const entry = mounted.get(id);
      if (!entry) return;
      mounted.delete(id);
      entry.dispose?.();
      entry.port.close();
    } else if (type === 'attach' && port && !mounted.has(id) && Object.hasOwn(services, service)) {
      mounted.set(id, { port, dispose: services[service](port) });
    }
  };
}
