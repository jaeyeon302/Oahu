import { test, assert } from './harness.js';
import { buildTrc, concat } from './fixtures.js';
import { parseTrcHeader } from '../js/trc.js';
import { TraceStore, createLoadQueue, LOAD_CONCURRENCY } from '../js/trace-store.js';

const settle = async (n = 40) => { for (let i = 0; i < n; i++) await null; };

/** A Blob-like file over `bytes` that counts its reads; `broken` makes every read fail. */
function fakeFile(bytes) {
  const file = {
    bytes,
    reads: 0,
    broken: false,
    slice(a, b) {
      return {
        arrayBuffer: async () => {
          file.reads++;
          if (file.broken) throw new Error('NotFoundError: the file is gone');
          return bytes.slice(a, b).buffer;
        },
      };
    },
  };
  return file;
}

/** A Worker-like object: the test answers the jobs it was given. */
function fakeWorker() {
  return { posted: [], postMessage(m) { this.posted.push(m); }, terminate() {} };
}

/** A notebook of `count` traces of `points` 16-bit samples each, entries C1..Cn. */
function notebook(count, points = 64) {
  const parts = [];
  const entries = [];
  let offset = 0;
  for (let k = 0; k < count; k++) {
    const raw = Int16Array.from({ length: points }, (_, i) => (i * 7 + k) % 100 - 50);
    const trc = buildTrc({ raw, gain: 0.01, dt: 1e-6, t0: 0 });
    parts.push(trc);
    entries.push({ name: `C${k + 1}`, offset, size: trc.length, raw });
    offset += trc.length;
  }
  return { bytes: concat(parts), entries };
}

/** Answer job `m` as the worker would (no raw codes kept unless `raw`). */
function done(store, file, m, raw = null) {
  const header = parseTrcHeader(file.bytes.subarray(m.offset, m.offset + m.size), m.size, { name: m.name });
  store.worker.onmessage({ data: { id: m.id, type: 'done', header, pyramid: { levels: [], levelCount: 0, factor: 8 }, raw, segments: null, overlay: null } });
}

test('trace store: createLoadQueue runs at most `limit` tasks, in order, `first` ahead of the waiting ones', async () => {
  const q = createLoadQueue(2);
  const started = [];
  const release = {};
  const task = (name) => () => { started.push(name); return new Promise((resolve) => { release[name] = resolve; }); };
  const results = ['a', 'b', 'c', 'd'].map((n) => q.run(task(n)));
  await settle();
  assert.deepEqual(started, ['a', 'b']);
  assert.equal(q.active, 2);
  assert.equal(q.waiting, 2);
  q.run(task('urgent'), { first: true });
  release.a('A');
  await settle();
  assert.deepEqual(started, ['a', 'b', 'urgent']);
  assert.equal(await results[0], 'A');
  // A task that throws rejects its own promise and frees its slot.
  const failing = createLoadQueue(1);
  const bad = failing.run(() => { throw new Error('bad'); });
  const good = failing.run(() => 'ok');
  await assert.rejects(() => bad, /bad/);
  assert.equal(await good, 'ok');
});

test('trace store: the worker gets LOAD_CONCURRENCY loads at a time, in the order asked', async () => {
  const nb = notebook(4);
  const file = fakeFile(nb.bytes);
  const store = new TraceStore(file, { worker: fakeWorker() });
  const loads = nb.entries.map((e) => store.load(e, e.name));
  await settle();
  assert.equal(LOAD_CONCURRENCY, 2);
  assert.deepEqual(store.worker.posted.map((m) => m.name), ['C1', 'C2']);
  // A trace turned on meanwhile goes ahead of the waiting ones.
  const urgent = store.load({ offset: nb.entries[0].offset, size: nb.entries[0].size }, 'X', undefined, { first: true });
  done(store, file, store.worker.posted[0]);
  await settle();
  assert.deepEqual(store.worker.posted.map((m) => m.name), ['C1', 'C2', 'X']);
  assert.equal((await loads[0]).name, 'C1');
  for (let i = 1; i < 5; i++) {
    done(store, file, store.worker.posted[i]);
    await settle();
  }
  assert.deepEqual(store.worker.posted.map((m) => m.name), ['C1', 'C2', 'X', 'C3', 'C4']);
  assert.equal((await urgent).name, 'X');
  assert.equal((await loads[3]).name, 'C4');
});

test('trace store: a worker that fails to start rejects every load at once and frees its memory', async () => {
  const nb = notebook(3);
  const file = fakeFile(nb.bytes);
  const store = new TraceStore(file, { worker: fakeWorker() });
  const loads = nb.entries.map((e) => store.load(e, e.name).then(() => 'loaded', (err) => err));
  await settle();
  assert.equal(store.worker.posted.length, 2);
  assert.ok(store.rawUsed + store.pyramidUsed > 0, 'two loads planned');
  let prevented = false;
  store.worker.onerror({ message: '', preventDefault: () => { prevented = true; } });
  const errors = await Promise.all(loads);
  assert.ok(prevented, 'not reported again as an uncaught error');
  for (const err of errors) {
    assert.ok(err instanceof Error, 'rejected');
    assert.equal(err.worker, true);
  }
  assert.equal(store.worker.posted.length, 2, 'the waiting load never reached the dead worker');
  assert.equal(store.rawUsed, 0);
  assert.equal(store.pyramidUsed, 0);
  const later = await store.load(nb.entries[0], 'C1').then(() => null, (err) => err);
  assert.equal(later?.worker, true, 'a later load rejects at once');
  assert.equal(store.worker.posted.length, 2);
});

test('trace store: an unreadable tile is reported once and not read again; a peek never reads', async () => {
  const nb = notebook(1, 3000);
  const file = fakeFile(nb.bytes);
  const errors = [];
  let updates = 0;
  const store = new TraceStore(file, {
    worker: fakeWorker(), onReadError: (e) => errors.push(e), onUpdate: () => { updates++; },
  });
  const loading = store.load(nb.entries[0], 'C1');
  await settle();
  done(store, file, store.worker.posted[0]); // raw codes not kept: tiles from the file
  const d = await loading;
  assert.equal(d.resident, false);
  // A peek reads nothing while the tile is not in memory.
  const reads = file.reads;
  assert.equal(d.rawRange(10, 11, { fetch: false }), null);
  await settle();
  assert.equal(file.reads, reads);
  // A normal read fetches the tile; then the peek has it.
  assert.equal(d.rawRange(10, 11), null);
  await settle();
  assert.equal(updates, 1);
  assert.equal(d.rawRange(10, 11, { fetch: false })[0], nb.entries[0].raw[10]);
  // The file goes away: the next tile fails once, quietly, and is not asked for on every frame.
  store.tiles.clear();
  file.broken = true;
  const before = file.reads;
  for (let frame = 0; frame < 5; frame++) {
    assert.equal(d.rawRange(20, 21), null);
    await settle();
  }
  assert.equal(file.reads, before + 1);
  assert.equal(errors.length, 1);
  assert.equal(store.pendingTiles.size, 0);
});
