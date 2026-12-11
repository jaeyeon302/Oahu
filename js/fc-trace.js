// Fc storage (decision #49): reserve the retained data before starting a pass, then stream into
// TraceData. Every Fc keeps its pyramid; raw samples stay resident only when they fit (planLoad).
// Otherwise tiles of `tileSize` samples are recomputed from the sources on demand:
// - One tile cache per Fc holds whole tiles (both channels of a complex or envelope Fc in one
//   entry, computed and reported once). It reserves at least one tile, at most VIEW_TILES for
//   the view plus one for awaited reads (never more than the record has), and no more than
//   cacheBudget or CACHE_SHARE of the free budget, so idle caches do not take the pool from
//   later Fcs.
// - rawRange, like TraceStore, serves at most `limit` (<= 4) cached tiles and returns null for
//   wider ranges without computing anything (the pyramid covers that zoom). Missing tiles are
//   computed one at a time; onUpdate fires once per arriving tile.
// - readRawRange (export, chained Fcs) uses cached tiles without refreshing their LRU order and
//   keeps the tile it last computed in a slot of its own (or in room the view leaves free): it
//   never evicts view tiles or fires onUpdate.
import { createBudget } from './compute-jobs.js';
import { prepareFcRange } from './fc-range.js';
import { LOD_FACTOR, pairCount, PyramidBuilder } from './lod.js';
import { checkAborted, createAbort } from './range-decode.js';
import { computedSegmentTable, OverlayBuilder, overlayLayout, overlayPyramid } from './segments.js';
import { createLoadQueue, planLoad, TRACE_TILE_SAMPLES } from './trace-store.js';

const MiB = 2 ** 20;
const DEFAULT_BUDGET = 512 * MiB;
const TOP_PAIRS = 1024;
/** Most tiles one rawRange (one drawing) reads, as TraceStore. */
const VIEW_TILES = 4;
/** Most of the free budget one Fc's tile cache reserves (it always gets one tile). */
const CACHE_SHARE = 1 / 8;
/** JS objects an Fc keeps per sequence segment (segment tables, prepared parts): about 600 B measured. */
const SEGMENT_BYTES = 1024;
const defaultWorkBudget = createBudget(DEFAULT_BUDGET);
const supported = new Set([Float32Array, Float64Array, Int16Array]);
const sizeOf = (n) => Number.isSafeInteger(n) && n >= 0;
const memoryError = (need, available) => ({ code: 'fc.memory', need, available });
const noop = () => {};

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

/**
 * Plan retained bytes (summaries, checkpoints, raw or cache). Budget and used are byte counts.
 * cacheBudget: most bytes of a tile cache, which always holds one tile (of every channel).
 */
export function planFcMemory(meta, {
  budget = DEFAULT_BUDGET, used = 0, ArrayType = Float64Array, checkpointBytes = 0,
  tileSize = TRACE_TILE_SAMPLES, cacheBudget = Number.MAX_SAFE_INTEGER, residentOnly = false, channels = 1,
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
  const tables = segments?.sequence ? segments.S * SEGMENT_BYTES : 0;
  const summary = overlay + (segments?.starts.byteLength ?? 0) + tables;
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
  if (base + slot > available) return memoryError(base + slot, available);
  const most = Math.min(VIEW_TILES + 1, Math.ceil(meta.count / tileSize));
  const room = Math.min(cacheBudget, Math.floor(available * CACHE_SHARE), available - base);
  return plan(tiled, 0, slot * Math.max(1, Math.min(most, Math.floor(room / slot))));
}

/**
 * Recomputed tiles of every channel (`keys`) of a tiled trace. computeTile(index, signal)
 * resolves to {key: samples}. `budget` bytes hold whole tiles: with room for two or more, one
 * is kept for the tile readRawRange computed last and the rest is the view's LRU; with room for
 * one, that read tile is kept only while the view leaves the room free.
 */
function createTileStore(count, ArrayType, tileSize, budget, keys, computeTile, onUpdate, onReadError) {
  const width = ArrayType.BYTES_PER_ELEMENT;
  const entry = Math.min(tileSize, count) * width * keys.length;
  if (typeof computeTile !== 'function' || !(budget >= entry)) {
    throw new RangeError('Computed trace needs room for a tile and a tile producer');
  }
  const cache = new Map(); // index -> {key: samples}, in LRU order
  const pending = new Map(); // view requests
  const reading = new Map(); // readRawRange requests
  const failed = new Map();
  const queue = createLoadQueue(1);
  const capacity = budget >= 2 * entry ? budget - entry : budget;
  const info = { size: tileSize, bytes: entry, cache, cacheBytes: capacity,
    limit: Math.min(VIEW_TILES, Math.max(1, Math.floor(capacity / entry))) };
  let bytes = 0; // the view's tiles
  let reported = false;
  let read = null; // {index, tile, size}: the tile readRawRange computed last
  let disposed = false;
  const bytesOf = (tile) => keys.reduce((n, key) => n + tile[key].byteLength, 0);

  function cached(index) {
    const tile = cache.get(index);
    if (tile) {
      cache.delete(index);
      cache.set(index, tile);
    }
    return tile;
  }

  function checked(index, tile) {
    const length = Math.min(tileSize, count - index * tileSize);
    const out = {};
    for (const key of keys) {
      const samples = tile?.[key];
      if (!(samples instanceof ArrayType) || samples.length !== length) {
        throw new Error('Fc tile returned the wrong type or length');
      }
      out[key] = samples.byteLength === samples.buffer.byteLength ? samples : samples.slice();
    }
    return out;
  }

  function insert(index, tile) {
    const size = bytesOf(tile);
    while (cache.size && bytes + size > capacity) {
      const [old, victim] = cache.entries().next().value;
      cache.delete(old);
      bytes -= bytesOf(victim);
    }
    cache.set(index, tile);
    bytes += size;
    if (read && bytes + read.size > budget) read = null; // the view's tiles come first
  }

  /**
   * One computation of tile `index` per kind of request (`requests`), shared by its callers
   * while it runs and aborted only when every caller's signal is. `run(signal, active)` computes
   * in the queue; active() throws once the computation is aborted.
   */
  function share(requests, index, signal, run) {
    let request = requests.get(index);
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
      const promise = queue.run(() => {
        active();
        return run(controller.signal, active);
      }).finally(() => {
        if (requests.get(index) === request) requests.delete(index);
      });
      request = { controller, consumers, cancelIfUnused, promise };
      requests.set(index, request);
    }
    const consumer = { signal };
    request.consumers.add(consumer);
    signal?.addEventListener?.('abort', request.cancelIfUnused);
    return request.promise.finally(() => {
      signal?.removeEventListener?.('abort', request.cancelIfUnused);
      request.consumers.delete(consumer);
    });
  }

  // A view request: the tile goes into the LRU and onUpdate fires; a failure is kept and reported once.
  function fetchTile(index, signal) {
    if (failed.has(index)) return Promise.reject(failed.get(index));
    return share(pending, index, signal, async (aborted, active) => {
      let tile = read?.index === index ? read.tile : null; // just computed by a read
      if (!tile) {
        try {
          tile = checked(index, await computeTile(index, aborted));
          active();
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
      }
      if (disposed) return tile;
      insert(index, tile);
      onUpdate();
      return tile;
    });
  }

  function rawRange(key, start, end, { fetch = true, signal } = {}) {
    if (start === end) return new ArrayType(0);
    if (signal?.aborted) return null;
    const first = Math.floor(start / tileSize);
    const last = Math.floor((end - 1) / tileSize);
    // Wider than one drawing reads: never assembled (the pyramid covers that zoom level).
    if (last - first >= info.limit) return null;
    const tiles = [];
    let missing = false;
    for (let index = first; index <= last; index++) {
      const tile = cached(index);
      if (tile) tiles.push(tile[key]);
      else {
        missing = true;
        if (fetch) void fetchTile(index, signal).catch(() => {});
      }
    }
    if (missing) return null;
    if (first === last) return tiles[0].subarray(start - first * tileSize, end - first * tileSize);
    const out = new ArrayType(end - start);
    for (let index = first; index <= last; index++) {
      const base = index * tileSize;
      out.set(tiles[index - first].subarray(Math.max(0, start - base), end - base), Math.max(0, base - start));
    }
    return out;
  }

  // A tile in memory, read without refreshing the view's LRU order.
  const inMemory = (index) => cache.get(index) ?? (read?.index === index ? read.tile : null);

  // An awaited read: the tile is kept only where the budget has room; errors go to the caller.
  async function readTile(index, signal) {
    const tile = inMemory(index) ?? await share(reading, index, signal, async (aborted, active) => {
      const ready = inMemory(index); // computed while this read waited
      if (ready) return ready;
      const computed = checked(index, await computeTile(index, aborted));
      active();
      const size = bytesOf(computed);
      if (!disposed) read = bytes + size <= budget ? { index, tile: computed, size } : null;
      return computed;
    });
    checkAborted(signal);
    return tile;
  }

  async function readRawRange(key, start, end, { signal } = {}) {
    checkAborted(signal);
    if (start === end) return new ArrayType(0);
    const first = Math.floor(start / tileSize);
    const last = Math.floor((end - 1) / tileSize);
    if (first === last) {
      const offset = start - first * tileSize;
      return (await readTile(first, signal))[key].subarray(offset, offset + end - start);
    }
    const out = new ArrayType(end - start);
    for (let index = first; index <= last; index++) {
      const base = index * tileSize;
      const tile = (await readTile(index, signal))[key];
      out.set(tile.subarray(Math.max(0, start - base), end - base), Math.max(0, base - start));
    }
    return out;
  }

  function cancelPending() {
    for (const { controller } of pending.values()) controller.abort();
    pending.clear();
  }

  return {
    info, rawRange, readRawRange, cancelPending,
    dispose() {
      disposed = true;
      cancelPending();
      for (const { controller } of reading.values()) controller.abort();
      cache.clear();
      failed.clear();
      bytes = 0;
      read = null;
    },
  };
}

/** Assemble one channel from contiguous output blocks and an optional async tile producer. */
export function createComputedTraceBuilder(meta, plan, {
  ArrayType = Float64Array, gain = 1, offset = 0, computeTile,
  onUpdate = noop, onReadError = noop,
} = {}) {
  checkGrid(meta, ArrayType);
  const tiles = plan.keepRaw ? null : createTileStore(meta.count, ArrayType, plan.tileSize, plan.cache, ['values'],
    typeof computeTile === 'function' ? async (index, signal) => ({ values: await computeTile(index, signal) }) : null,
    onUpdate, onReadError);
  return channelBuilder(meta, plan, ArrayType, gain, offset, tiles, 'values');
}

function checkGrid({ count, dt }, ArrayType) {
  if (!sizeOf(count) || !Number.isFinite(dt) || dt <= 0 || !supported.has(ArrayType)) {
    throw new RangeError('Invalid computed trace grid or type');
  }
}

/** One channel of a computed trace; `tiles` (null: resident) may be shared by the channels. */
function channelBuilder(meta, plan, ArrayType, gain, offset, tiles, key) {
  const { name, count, dt, hUnit = 's', vUnit = '' } = meta;
  const { segments, layout } = segmentLayout(meta, ArrayType);
  const t0 = segments?.starts[0] ?? meta.t0 ?? (count ? NaN : 0);
  if (!Number.isFinite(t0)) throw new RangeError('Invalid computed trace start');
  let pyramid = new PyramidBuilder(count, { keepFrom: plan.keepFrom, topPairs: TOP_PAIRS, ArrayType });
  let overlay = layout ? new OverlayBuilder(segments, layout, ArrayType) : null;
  let raw = tiles ? null : new ArrayType(count);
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
      // Read-outs and alignment select their calibrated code path from the header marker.
      const header = ArrayType === Int16Array ? { word: true, gain, offset, segmentCount: segments?.S ?? 1 } : null;
      trace = {
        name, count, dt, t0, hUnit, vUnit, gain, offset, header, segments,
        sampleBytes: ArrayType.BYTES_PER_ELEMENT, resident: !tiles, rawTiles: tiles?.info ?? null,
        pyramid: pyramid.finish().result(),
        overlay: overlay ? overlayPyramid(overlay.finish(), { topPairs: TOP_PAIRS }) : null,
        rawRange(start, end, options) {
          checkRange(start, end);
          return raw ? raw.subarray(start, end) : tiles.rawRange(key, start, end, options);
        },
        async readRawRange(start, end, options) {
          checkRange(start, end);
          checkAborted(options?.signal);
          return raw ? raw.subarray(start, end) : tiles.readRawRange(key, start, end, options);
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
    checkGrid(meta, ArrayType);
    // The channels share one tile cache: each tile is computed once for all of them.
    const tiles = plan.keepRaw ? null : createTileStore(meta.count, ArrayType, plan.tileSize, plan.cache, fields,
      async (index, signal) => {
        const output = await computeTile(index, signal);
        return format === 'real' ? { values: output } : output;
      }, onUpdate ?? noop, onReadError ?? noop);
    const builders = fields.map((key) => channelBuilder(meta, plan, ArrayType, range.gain, range.offset, tiles, key));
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
