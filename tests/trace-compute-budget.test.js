import { assert, test } from './harness.js';
import { buildTrc } from './fixtures.js';
import { BUDGET_KEY } from '../js/compute-budget.js';
import { PyramidBuilder } from '../js/lod.js';
import { decodeCodes } from '../js/range-decode.js';
import { MAX_KEEP_FROM, TraceStore } from '../js/trace-store.js';
import { parseTrcHeader } from '../js/trc.js';

const raw = Int16Array.from({ length: 2048 }, (_, i) => i - 1024);
const bytes = buildTrc({ raw });
const entry = { offset: 0, size: bytes.length };
// One kept level of interleaved Int16 min/max pairs, with eight samples per pair.
const pyramid = raw.length / 8 * 4;

function traceStore(rawBudget) {
  let posted;
  const file = {
    slice(first, end) { return { arrayBuffer: async () => bytes.slice(first, end).buffer }; },
  };
  const worker = { postMessage: (job) => posted(job), terminate() {} };
  const store = new TraceStore(file, { rawBudget, worker });
  async function load(name) {
    const message = new Promise((resolve) => { posted = resolve; });
    const pending = store.load(entry, name);
    const job = await message;
    return {
      job,
      finish() {
        const header = parseTrcHeader(bytes, bytes.length, { name });
        const builder = new PyramidBuilder(raw.length, { keepFrom: job.keepFrom });
        builder.push(raw);
        worker.onmessage({ data: { id: job.id, type: 'done', header,
          pyramid: builder.finish().result(), raw: job.keepRaw ? raw : null } });
        return pending;
      },
    };
  }
  return { store, load };
}

test('trace memory budget shares in-flight reservations and keeps resident data counted', async () => {
  const { store, load } = traceStore(raw.byteLength + 2 * pyramid);
  const pool = store.computeBudget;
  const lease = pool.reserve(raw.byteLength);
  assert.equal(pool.available, 2 * pyramid);
  assert.equal(pool.release({}), false);
  const first = await load('C1');
  assert.equal(first.job.keepRaw, false);
  assert.equal(pool.available, pyramid);
  try {
    pool.reserve(pyramid + 1);
    throw new Error('Expected a budget refusal');
  } catch (error) {
    assert.equal(error.key, BUDGET_KEY);
    assert.deepEqual(error.vars, { bytes: pyramid + 1, available: pyramid });
  }
  assert.equal((await first.finish()).resident, false);
  assert.equal(pool.release(lease), true);
  assert.equal(pool.release(lease), false);
  const second = await load('C2');
  assert.equal(second.job.keepRaw, true);
  assert.equal(pool.available, 0);
  assert.equal((await second.finish()).resident, true);
  assert.throws(() => pool.reserve(1), /compute.memory-budget/);
  store.dispose();
});

test('trace memory budget keeps the smallest drawing while closed pools refuse new reservations', async () => {
  const { store, load } = traceStore(pyramid);
  const pool = store.computeBudget;
  const lease = pool.reserve(pyramid);
  const trace = await load('C1');
  assert.equal(trace.job.keepFrom, MAX_KEEP_FROM);
  assert.equal(trace.job.keepRaw, false);
  assert.equal((await trace.finish()).pyramid.levels[1].byteLength, pyramid);
  assert.equal(pool.available, 0);
  assert.throws(() => pool.reserve(1), /compute.memory-budget/);
  store.dispose();
  assert.equal(pool.release(lease), false);
  assert.throws(() => pool.reserve(0), /compute.memory-budget/);
});

test('range decoder only reuses owned, native sample buffers when requested', () => {
  const words = new Int16Array([-2048, 17, 32767]);
  const native = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  const input = new Uint8Array(words.buffer);
  const header = { word: true, littleEndian: native };
  assert.ok(decodeCodes(input, header).buffer !== words.buffer);
  assert.equal(decodeCodes(input, { ...header, reuseBytes: true }).buffer, words.buffer);
  const output = new Int16Array(words.length);
  assert.equal(decodeCodes(input, { ...header, reuseBytes: true }, output), output);
  assert.deepEqual(Array.from(output), Array.from(words));
  assert.ok(decodeCodes(input, { word: true, littleEndian: !native, reuseBytes: true }).buffer !== words.buffer);
});
