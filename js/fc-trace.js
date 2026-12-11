// Fc storage: reserve the retained data before starting a pass, then stream into TraceData.
import { createBudget } from './compute-jobs.js';
import { prepareFcRange } from './fc-range.js';
import { LOD_FACTOR, pairCount, PyramidBuilder } from './lod.js';
import { checkAborted, createAbort } from './range-decode.js';
import { computedSegmentTable, OverlayBuilder, overlayLayout, overlayPyramid } from './segments.js';
import { createLoadQueue, planLoad, TRACE_TILE_SAMPLES } from './trace-store.js';

const MiB = 2 ** 20;
const DEFAULT_BUDGET = 512 * MiB;
const TOP_PAIRS = 1024;
const defaultWorkBudget = createBudget(DEFAULT_BUDGET);
const supported = new Set([Float32Array, Float64Array, Int16Array]);
const sizeOf = (n) => Number.isSafeInteger(n) && n >= 0;
const memoryError = (need, available) => ({ code: 'fc.memory', need, available });

function topLevel(count, factor) {
  let level = 1;
  while (pairCount(count, level, factor) > TOP_PAIRS) level++;
  return level;
}

function levelBytes(count, factor, width, first, last) {
  let pairs = 0;
  for (let level = first; level <= last; level++) pairs += pairCount(count, level, factor);
  return 2 * width * pairs;
}

function segmentLayout(meta, ArrayType) {
  const segments = computedSegmentTable(meta.segments ?? [], meta.count);
  if (!segments?.sequence) return { segments, layout: null };
  for (const [i, part] of segments.parts.entries()) part.triggerTime = meta.segments[i].triggerTime;
  // A common overlay grid can be unrepresentable even when each segment's grid is valid.
  let end = 0;
  for (const part of segments.parts) end = Math.max(end, (part.t0 - segments.tMin) / meta.dt + part.count);
  const layout = end <= Number.MAX_SAFE_INTEGER
    ? overlayLayout(segments, meta.dt, { valueBytes: ArrayType.BYTES_PER_ELEMENT }) : null;
  return { segments, layout };
}

/** Plan retained bytes (summaries, checkpoints, raw or cache). Budget and used are byte counts. */
export function planFcMemory(meta, {
  budget = DEFAULT_BUDGET, used = 0, ArrayType = Float64Array, checkpointBytes = 0,
  tileSize = TRACE_TILE_SAMPLES, cacheBudget = 128 * MiB, residentOnly = false, channels = 1,
} = {}) {
  if (!supported.has(ArrayType) || ![meta.count, budget, used, checkpointBytes, cacheBudget, tileSize, channels]
    .every(sizeOf) || !channels || !tileSize) throw new RangeError('Invalid Fc memory options');
  const bytes = ArrayType.BYTES_PER_ELEMENT;
  const size = meta.count * bytes;
  const raw = size * channels;
  const available = Math.max(0, budget - used);
  if (!sizeOf(raw)) return memoryError(Infinity, available);
  const { segments, layout } = segmentLayout(meta, ArrayType);
  const overlay = layout ? levelBytes(layout.length, layout.factor, bytes, layout.base,
    Math.max(layout.base, topLevel(layout.length, layout.factor))) : 0;
  const top = topLevel(meta.count, LOD_FACTOR);
  const pyramidSize = (count, keepFrom) => levelBytes(count, LOD_FACTOR, bytes, Math.min(keepFrom, top), top);
  const summary = overlay + (segments?.starts.byteLength ?? 0);
  const load = (fixed) => planLoad(size, 0, Math.floor((available - fixed) / channels), bytes, summary, pyramidSize);
  const resident = load(checkpointBytes);
  const plan = (loadPlan, raw, cache) => ({
    keepFrom: Math.min(loadPlan.keepFrom, top), keepRaw: cache === 0, pyramid: loadPlan.pyramid * channels,
    raw, checkpoints: checkpointBytes, cache, tileSize,
    bytes: loadPlan.pyramid * channels + raw + checkpointBytes + cache,
  });

  if (resident.keepRaw) return plan(resident, raw, 0);
  if (residentOnly) {
    const required = load(checkpointBytes + raw);
    const result = plan(required, raw, 0);
    return result.bytes <= available ? result : memoryError(result.bytes, available);
  }
  const slot = Math.min(tileSize, meta.count) * bytes * channels;
  const tiled = load(checkpointBytes + slot);
  const base = tiled.pyramid * channels + checkpointBytes;
  const cache = Math.floor(Math.min(raw, cacheBudget, available - base) / channels) * channels;
  if (cache < slot) return memoryError(base + slot, Math.min(available, base + cacheBudget));
  return plan(tiled, 0, cache);
}

function createTileStore(count, ArrayType, tileSize, budget, computeTile, onUpdate, onReadError) {
  const cache = new Map();
  const pending = new Map();
  const failed = new Map();
  const queue = createLoadQueue(1);
  const width = ArrayType.BYTES_PER_ELEMENT;
  let bytes = 0;
  let reported = false;

  function cached(index) {
    const tile = cache.get(index);
    if (tile) {
      cache.delete(index);
      cache.set(index, tile);
    }
    return tile;
  }

  function fetchTile(index, signal) {
    const tile = cached(index);
    if (tile) return Promise.resolve(tile);
    if (failed.has(index)) return Promise.reject(failed.get(index));
    let request = pending.get(index);
    if (!request || request.controller.signal.aborted) {
      const controller = createAbort();
      const consumers = new Set();
      const cancelIfUnused = () => {
        for (const consumer of consumers) if (!consumer.signal?.aborted) return;
        controller.abort();
      };
      const active = () => {
        cancelIfUnused();
        checkAborted(controller.signal);
      };
      const promise = queue.run(async () => {
        active();
        let samples;
        try {
          samples = await computeTile(index, controller.signal);
          active();
          if (!(samples instanceof ArrayType) || samples.length !== Math.min(tileSize, count - index * tileSize)) {
            throw new Error('Fc tile returned the wrong type or length');
          }
          if (samples.byteLength !== samples.buffer.byteLength) samples = samples.slice();
        } catch (error) {
          active();
          if (error?.name !== 'AbortError') {
            failed.set(index, error);
            if (!reported) {
              reported = true;
              onReadError(error);
            }
          }
          throw error;
        }
        while (bytes + samples.byteLength > budget) {
          const [old, victim] = cache.entries().next().value;
          cache.delete(old);
          bytes -= victim.byteLength;
        }
        cache.set(index, samples);
        bytes += samples.byteLength;
        onUpdate();
        return samples;
      }).finally(() => {
        if (pending.get(index) === request) pending.delete(index);
      });
      request = { controller, consumers, cancelIfUnused, promise };
      pending.set(index, request);
    }
    const consumer = { signal };
    request.consumers.add(consumer);
    signal?.addEventListener?.('abort', request.cancelIfUnused);
    return request.promise.finally(() => {
      signal?.removeEventListener?.('abort', request.cancelIfUnused);
      request.consumers.delete(consumer);
    });
  }

  function rawRange(start, end, { fetch = true, signal } = {}) {
    if (start === end) return new ArrayType(0);
    if (signal?.aborted) return null;
    const first = Math.floor(start / tileSize);
    const last = Math.floor((end - 1) / tileSize);
    if ((Math.min(count, (last + 1) * tileSize) - first * tileSize) * width > budget) return null;
    const tiles = [];
    let missing = false;
    for (let index = first; index <= last; index++) {
      const tile = cached(index);
      if (tile) tiles.push(tile);
      else {
        missing = true;
        if (fetch) void fetchTile(index, signal).catch(() => {});
      }
    }
    if (missing) return null;
    if (first === last) return tiles[0].subarray(start % tileSize, start % tileSize + end - start);
    const out = new ArrayType(end - start);
    let written = 0;
    for (let index = first; index <= last; index++) {
      const base = index * tileSize;
      const part = tiles[index - first].subarray(Math.max(0, start - base), end - base);
      out.set(part, written);
      written += part.length;
    }
    return out;
  }

  async function readRawRange(start, end, { signal } = {}) {
    checkAborted(signal);
    const resident = rawRange(start, end, { fetch: false });
    if (resident) return resident;
    const out = new ArrayType(end - start);
    for (let at = start; at < end;) {
      const tile = await fetchTile(Math.floor(at / tileSize), signal);
      checkAborted(signal);
      const offset = at % tileSize;
      const part = tile.subarray(offset, offset + end - at);
      out.set(part, at - start);
      at += part.length;
    }
    return out;
  }

  function cancelPending() {
    for (const { controller } of pending.values()) controller.abort();
    pending.clear();
  }

  return {
    info: { size: tileSize, bytes: Math.min(count, tileSize) * width,
      limit: Math.min(4, Math.max(1, Math.floor(budget / (tileSize * width)))),
      cache, cacheBytes: budget },
    rawRange, readRawRange, cancelPending,
    dispose() {
      cancelPending();
      cache.clear();
      failed.clear();
      bytes = 0;
    },
  };
}

/** Assemble one channel from contiguous output blocks and an optional async tile producer. */
export function createComputedTraceBuilder(meta, plan, {
  ArrayType = Float64Array, gain = 1, offset = 0, computeTile,
  onUpdate = () => {}, onReadError = () => {},
} = {}) {
  const { name, count, dt, hUnit = 's', vUnit = '' } = meta;
  if (!sizeOf(count) || !Number.isFinite(dt) || dt <= 0 || !supported.has(ArrayType)) {
    throw new RangeError('Invalid computed trace grid or type');
  }
  const { segments, layout } = segmentLayout(meta, ArrayType);
  const t0 = segments?.starts[0] ?? meta.t0 ?? (count ? NaN : 0);
  if (!Number.isFinite(t0)) throw new RangeError('Invalid computed trace start');
  if (!plan.keepRaw && (typeof computeTile !== 'function' ||
      Math.min(plan.tileSize, count) * ArrayType.BYTES_PER_ELEMENT > plan.cache)) {
    throw new RangeError('Computed trace needs room for a tile and a tile producer');
  }
  let pyramid = new PyramidBuilder(count, { keepFrom: plan.keepFrom, topPairs: TOP_PAIRS, ArrayType });
  let overlay = layout ? new OverlayBuilder(segments, layout, ArrayType) : null;
  let raw = plan.keepRaw ? new ArrayType(count) : null;
  let next = 0;
  let trace;
  let disposed = false;

  function checkRange(start, end) {
    if (disposed) throw new Error('Computed trace has been disposed');
    if (!sizeOf(start) || !sizeOf(end) || start > end || end > count) throw new RangeError('Invalid computed trace range');
  }

  return {
    push(samples, first = next) {
      if (trace) throw new Error('Computed trace already finished');
      if (!(samples instanceof ArrayType) || first !== next || first + samples.length > count) {
        throw new RangeError('Invalid computed trace block');
      }
      pyramid.push(samples);
      overlay?.push(samples, first);
      raw?.set(samples, first);
      next += samples.length;
    },

    finish() {
      if (trace) return trace;
      if (next !== count) throw new RangeError('Incomplete computed trace');
      const tiles = raw ? null : createTileStore(count, ArrayType, plan.tileSize, plan.cache,
        computeTile, onUpdate, onReadError);
      // Read-outs and alignment select their calibrated code path from the header marker.
      const header = ArrayType === Int16Array ? { word: true, gain, offset, segmentCount: segments?.S ?? 1 } : null;
      trace = {
        name, count, dt, t0, hUnit, vUnit, gain, offset, header, segments,
        sampleBytes: ArrayType.BYTES_PER_ELEMENT, resident: plan.keepRaw, rawTiles: tiles?.info ?? null,
        pyramid: pyramid.finish().result(),
        overlay: overlay ? overlayPyramid(overlay.finish(), { topPairs: TOP_PAIRS }) : null,
        rawRange(start, end, options) {
          checkRange(start, end);
          return raw ? raw.subarray(start, end) : tiles.rawRange(start, end, options);
        },
        async readRawRange(start, end, options) {
          checkRange(start, end);
          checkAborted(options?.signal);
          return raw ? raw.subarray(start, end) : tiles.readRawRange(start, end, options);
        },
        cancelPending() { tiles?.cancelPending(); },
        dispose() {
          disposed = true;
          tiles?.dispose();
          raw = null;
          trace.pyramid = trace.overlay = null;
        },
      };
      pyramid = overlay = null;
      return trace;
    },
  };
}

/**
 * Build an Fc from TraceData. Returns {trace, channels, format, plan, computeTile, dispose}
 * or {code: 'fc.memory', need, available}. A shared createBudget pool is held until dispose.
 * Work buffers for the first pass use the separate compute budget.
 */
export async function createFcTrace(definition, sources, {
  budget = DEFAULT_BUDGET, used = 0, workBudget = defaultWorkBudget, cacheBudget,
  onUpdate, onReadError, onProgress, ...rangeOptions
} = {}) {
  const range = await prepareFcRange(definition, sources, rangeOptions);
  const { meta, fields, format, ArrayType, tileSize, residentOnly, checkpointBytes } = range;
  const shared = typeof budget !== 'number';
  const plan = planFcMemory(meta, { budget: shared ? budget.available : budget, used, ArrayType,
    tileSize, cacheBudget, checkpointBytes, residentOnly, channels: fields.length });
  if (plan.code) return plan;
  const token = shared ? budget.reserve(plan.bytes) : null;
  let checkpoints, work;
  const { signal } = rangeOptions;
  let disposed = false;
  const computeTile = residentOnly ? null : async (index, signal) => {
    if (disposed) throw new Error('Computed trace has been disposed');
    const output = await range.computeTile(index, checkpoints, signal);
    if (disposed) throw new Error('Computed trace has been disposed');
    return output;
  };
  try {
    checkAborted(signal);
    work = workBudget.reserve(range.workBytes);
    checkpoints = new Float64Array(checkpointBytes / Float64Array.BYTES_PER_ELEMENT);
    const channelPlan = { ...plan, cache: plan.cache / fields.length };
    const builders = fields.map((key) => createComputedTraceBuilder(meta, channelPlan, {
      ArrayType, gain: range.gain, offset: range.offset,
      computeTile: format === 'real' || residentOnly ? computeTile : async (index, signal) => (await computeTile(index, signal))[key],
      onUpdate, onReadError,
    }));
    for await (const { first, data } of range.firstPass(checkpoints, signal)) {
      for (const [i, key] of fields.entries()) builders[i].push(data[key], first);
      onProgress?.(first + data[fields[0]].length, meta.count);
    }
    checkAborted(signal);
    const channels = Object.fromEntries(fields.map((key, i) => [key, builders[i].finish()]));
    return { trace: channels[fields[0]], channels, format, plan, computeTile,
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const trace of Object.values(channels)) trace.dispose();
        checkpoints = null;
        if (shared) budget.release(token);
      },
    };
  } catch (error) {
    if (shared) budget.release(token);
    throw error;
  } finally {
    if (work != null) workBudget.release(work);
  }
}
