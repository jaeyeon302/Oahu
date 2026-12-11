// Fc storage (decision #49): reserve the retained data before starting a pass, then stream into
// TraceData. Every Fc keeps its pyramid; raw samples stay resident only when they fit in free
// memory (planLoad) and the caller allows it. Otherwise tiles of `tileSize` samples are recomputed from the sources on demand:
// - One tile cache per Fc holds whole tiles (both channels of a complex or envelope Fc in one
//   entry, computed and reported once). It takes up to VIEW_TILES + 1 tiles of free memory (never
//   more than the record has, nor than cacheBudget), at least EDGE_TILES where memory allows (a
//   raw view across a tile edge), at least one always.
// - Fcs planned from one shared pool (createBudget) give back idle cache tiles beyond their first
//   (from the cache with the most tiles, least recently used first) when a later Fc needs the
//   room, so a later Fc is refused, or planned with a coarser pyramid, only when the pyramids and
//   one tile each do not fit.
// - rawRange, like TraceStore, serves at most `limit` (<= 4) cached tiles and returns null for
//   wider ranges without computing anything (the pyramid covers that zoom). The calls of one turn
//   (the time, XY and 3D drawings of a frame) together use at most the tiles the cache holds; a
//   call beyond that gets null too, so a frame never evicts its own tiles. Missing tiles are
//   computed one at a time; onUpdate fires once per arriving tile, and once after a turn that
//   refused a call and differs from the last such turn (a later frame may have room).
// - readRawRange (export, chained Fcs) uses cached tiles without refreshing their LRU order and
//   never evicts view tiles or fires onUpdate. A caller reading in order passes `hold`, a Map of
//   its own (one per export or pass) that keeps the last two tiles it used; without one, the tile
//   computed last is kept only in room the view leaves free.
import { BUDGET_KEY, createBudget } from './compute-jobs.js';
import { HELD_TILES, prepareFcRange } from './fc-range.js';
import { isFftFc, isIndexedFc, isStreamFc } from './fc-model.js';
import { LOD_FACTOR, pairCount, PyramidBuilder } from './lod.js';
import { checkAborted, createAbort } from './range-decode.js';
import { computedSegmentBounds, computedSegmentTable, OverlayBuilder, overlayLayout, overlayPyramid } from './segments.js';
import { createLoadQueue, planLoad, TRACE_TILE_SAMPLES } from './trace-store.js';

const MiB = 2 ** 20;
const DEFAULT_BUDGET = 512 * MiB;
const TOP_PAIRS = 1024;
/** Most tiles one rawRange (one drawing) reads, as TraceStore. */
const VIEW_TILES = 4;
/** Tiles of a raw view across a tile edge: planned where memory allows. */
const EDGE_TILES = 2;
/** JS objects an Fc keeps per sequence segment (segment tables, prepared parts): about 600 B measured. */
const SEGMENT_BYTES = 1024;
const defaultWorkBudget = createBudget(DEFAULT_BUDGET);
const supported = new Set([Float32Array, Float64Array, Int16Array]);
const sizeOf = (n) => Number.isSafeInteger(n) && n >= 0;
const memoryError = (need, available) => ({ code: 'fc.memory', need, available });
const noop = () => {};
/** Tile caches planned from each shared pool: a later Fc of the pool may take tiles back. */
const poolCaches = new WeakMap();
let clock = 0; // orders cache uses: of two caches as large, the one used less recently gives back first

function filterRecipeBytes({ op, params = {} }) {
  if (op !== 'fir' && op !== 'iir') return 0;
  const sections = op === 'iir' && Array.isArray(params?.sections) && params.sections.length
    ? params.sections : [params];
  return sections.reduce((bytes, section) => bytes + 64
    + 8 * (Array.isArray(section?.a) ? section.a.length : 1)
    + 8 * (Array.isArray(section?.b) ? section.b.length : 1), 0);
}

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
  for (const [i, part] of segments.parts.entries()) {
    const { origin, index, sequence } = meta.segments[i];
    Object.assign(part, { origin, index, sequence });
  }
  return { segments, layout: segmentOverlay(segments, meta.dt, ArrayType.BYTES_PER_ELEMENT, true) };
}

function segmentOverlay(segments, dt, valueBytes, withShifts) {
  // A common overlay grid can be unrepresentable even when each segment's grid is valid.
  let end = 0;
  for (const part of segments.parts) end = Math.max(end, (part.t0 - segments.tMin) / dt + part.count);
  return end <= Number.MAX_SAFE_INTEGER ? overlayLayout(segments, dt, { valueBytes, withShifts }) : null;
}

/**
 * Plan retained bytes (summaries, checkpoints, raw or cache). Budget, used and reclaimable are
 * byte counts. cacheBudget: most bytes of a tile cache, which always holds one tile (of every
 * channel). reclaimable: other Fcs' cache tiles beyond their first, which they give back (a
 * shared pool): the pyramid, a required raw result, the cache's first EDGE_TILES tiles and the
 * refusal count them as free; optional resident raw and further cache tiles use free memory only.
 */
export function planFcMemory(meta, {
  budget = DEFAULT_BUDGET, used = 0, ArrayType = Float64Array, checkpointBytes = 0,
  tileSize = TRACE_TILE_SAMPLES, cacheBudget = Number.MAX_SAFE_INTEGER, residentOnly = false, channels = 1,
  reclaimable = 0, tiled = false, forceTiled = false, metadataBytes = 0,
} = {}) {
  if (!supported.has(ArrayType) || ![meta.count, budget, used, checkpointBytes, cacheBudget, tileSize, channels,
    reclaimable, metadataBytes].every(sizeOf) || !channels || !tileSize) throw new RangeError('Invalid Fc memory options');
  if (forceTiled && residentOnly) throw new RangeError('Fc cannot require both tiled and resident output');
  const bytes = ArrayType.BYTES_PER_ELEMENT;
  const size = meta.count * bytes;
  const raw = size * channels;
  const available = Math.max(0, budget - used);
  const room = available + reclaimable;
  if (!sizeOf(raw)) return memoryError(Infinity, room);
  const parts = meta.segments ?? [];
  const segments = computedSegmentBounds(parts, meta.count);
  const layout = segments?.sequence ? segmentOverlay({ ...segments, parts }, meta.dt, bytes, false) : null;
  const overlay = layout ? levelBytes(layout.length, layout.factor, bytes, layout.base,
    Math.max(layout.base, topLevel(layout.length, layout.factor))) : 0;
  const top = topLevel(meta.count, LOD_FACTOR);
  const pyramidSize = (count, keepFrom) => levelBytes(count, LOD_FACTOR, bytes, Math.min(keepFrom, top), top);
  const tables = segments?.sequence ? segments.S * SEGMENT_BYTES : 0;
  const summary = overlay + (segments?.S ?? 0) * Float64Array.BYTES_PER_ELEMENT + tables;
  const load = (fixed, free = available) =>
    planLoad(size, 0, Math.floor((free - fixed - metadataBytes) / channels), bytes, summary, pyramidSize);
  const plan = (loadPlan, raw, cache) => ({
    keepFrom: Math.min(loadPlan.keepFrom, top), keepRaw: cache === 0, pyramid: loadPlan.pyramid * channels,
    raw, checkpoints: checkpointBytes, cache, tileSize,
    bytes: loadPlan.pyramid * channels + raw + checkpointBytes + cache + metadataBytes,
    ...(metadataBytes && { metadata: metadataBytes }),
  });

  if (!meta.count || (!forceTiled && (!tiled || residentOnly))) {
    const resident = load(checkpointBytes);
    if (resident.keepRaw || !meta.count) {
      const result = plan(resident, raw, 0);
      return result.bytes <= room ? result : memoryError(result.bytes, room);
    }
  }
  if (residentOnly) {
    const required = load(checkpointBytes + raw, room);
    const result = plan(required, raw, 0);
    return result.bytes <= room ? result : memoryError(result.bytes, room);
  }
  const slot = Math.min(tileSize, meta.count) * bytes * channels;
  const tilePlan = load(checkpointBytes + slot, room);
  const base = tilePlan.pyramid * channels + checkpointBytes + metadataBytes;
  if (base + slot > room) return memoryError(base + slot, room);
  const most = Math.max(1, Math.min(VIEW_TILES + 1, Math.ceil(meta.count / tileSize), Math.floor(cacheBudget / slot)));
  let tiles = Math.min(most, Math.max(EDGE_TILES, Math.floor((available - base) / slot)));
  while (tiles > 1 && base + tiles * slot > room) tiles--;
  return plan(tilePlan, 0, tiles * slot);
}

/**
 * Recomputed tiles of every channel (`keys`) of a tiled trace. computeTile hands {key: samples}
 * to a synchronous publisher before releasing work memory. `budget` bytes hold the view's tiles.
 * A tile computed for an awaited read without `hold` stays only when the view leaves room.
 */
function createTileStore(count, ArrayType, tileSize, budget, keys, computeTile, onUpdate, onReadError,
  reportBudgetError = false, availableWork, onTileReady) {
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
  const info = { size: tileSize, bytes: entry, cache, cacheBytes: 0, limit: 1 };
  let bytes = 0; // the view's tiles
  let retryRevision = 0;
  info.rangeKey = (start, end) => {
    let key = String(retryRevision);
    for (let i = Math.floor(start / tileSize); i <= Math.floor((end - 1) / tileSize); i++) {
      const error = failed.get(i);
      const canRetry = error?.key === BUDGET_KEY && error.vars.bytes <= availableWork?.();
      key += cache.has(i) ? 'r' : canRetry ? 't' : error ? 'x' : '-';
    }
    return key;
  };
  let reported = false;
  let read = null; // {index, tile, size}: the tile readRawRange computed last
  let turn = null; // the rawRange calls of this turn: {tiles, refused, calls}
  let lastRefused = null; // `calls` of the last turn that refused a call
  let lastUse = 0;
  let disposed = false;
  const bytesOf = (tile) => keys.reduce((n, key) => n + tile[key].byteLength, 0);

  function evictTo(room) {
    while (cache.size && bytes > room) {
      const [old, victim] = cache.entries().next().value;
      cache.delete(old);
      bytes -= bytesOf(victim);
    }
    if (read && bytes + read.size > budget) read = null; // the view's tiles come first
  }

  function resize(next) {
    budget = next;
    info.cacheBytes = budget;
    info.limit = Math.min(VIEW_TILES, Math.max(1, Math.floor(budget / entry)));
    evictTo(budget);
  }
  resize(budget);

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
    evictTo(budget - bytesOf(tile));
    cache.set(index, tile);
    bytes += bytesOf(tile);
    evictTo(budget);
  }

  // After a turn that refused a call: one more onUpdate, unless the last such turn went the same
  // way (then nothing changed that could give it room, and the frame has settled).
  function endTurn() {
    const { refused, calls } = turn;
    turn = null;
    if (!refused) lastRefused = null;
    else if (calls !== lastRefused) {
      lastRefused = calls;
      if (!disposed) onUpdate();
    }
  }

  /** Whether a drawing may use tiles first..last: the tiles of all of this turn's drawings fit the cache. */
  function admit(first, last) {
    if (!turn) {
      turn = { tiles: new Set(), refused: false, calls: '' };
      void Promise.resolve().then(endTurn);
    }
    let tiles = turn.tiles.size;
    for (let index = first; index <= last; index++) if (!turn.tiles.has(index)) tiles++;
    if (tiles * entry > budget) {
      turn.refused = true;
      turn.calls += `${first}-${last}x `;
      return false;
    }
    for (let index = first; index <= last; index++) turn.tiles.add(index);
    return true;
  }

  /**
   * One computation of tile `index` per kind of request (`requests`), shared by its callers
   * while it runs and aborted only when every caller's signal is. `run(signal, active)` computes
   * in the queue; active() throws once the computation is aborted.
   */
  function share(requests, index, signal, run, view = false, workPool) {
    let request = requests.get(index);
    if (!request || request.controller.signal.aborted) {
      const controller = createAbort();
      const consumers = new Set();
      const cancelIfUnused = () => {
        for (const consumer of consumers) if (!consumer.cancelled && !consumer.signal?.aborted) return;
        controller.abort();
      };
      const active = () => {
        cancelIfUnused();
        checkAborted(controller.signal);
      };
      const wantsView = () => [...consumers].some(({ view, signal, cancelled }) => view && !cancelled && !signal?.aborted);
      const promise = queue.run(() => {
        active();
        const pool = [...consumers].find((consumer) => consumer.workPool &&
          !consumer.cancelled && !consumer.signal?.aborted)?.workPool;
        return run(controller.signal, active, wantsView, pool);
      }).finally(() => {
        if (requests.get(index) === request) requests.delete(index);
      });
      request = { controller, consumers, cancelIfUnused, promise };
      requests.set(index, request);
    }
    const consumer = { signal, view, workPool };
    request.consumers.add(consumer);
    signal?.addEventListener?.('abort', request.cancelIfUnused);
    return request.promise.finally(() => {
      signal?.removeEventListener?.('abort', request.cancelIfUnused);
      request.consumers.delete(consumer);
    });
  }

  function rememberRead(index, tile) {
    const size = bytesOf(tile);
    read = bytes + size <= budget ? { index, tile, size } : null;
  }

  function reportTileError(index, error) {
    failed.set(index, error);
    if (!reported) {
      reported = true;
      onReadError(error);
    }
  }

  // A view can join a detail read even when all retained slots are occupied.
  function fftTile(index, signal, workPool, view) {
    return share(pending, index, signal, async (aborted, active, wantsView, pool) => {
      let published = false;
      const publish = (tile) => {
        active();
        if (disposed) return tile;
        published = wantsView();
        if (published && !cache.has(index)) {
          if (read?.index === index) read = null;
          insert(index, tile);
        } else if (!published && !cache.has(index)) rememberRead(index, tile);
        return tile;
      };
      try {
        const ready = inMemory(index);
        const tile = ready ? publish(ready)
          : await computeTile(index, aborted, pool, (output) => publish(checked(index, output)));
        if (published && !disposed) {
          failed.delete(index);
          onTileReady?.();
          onUpdate();
        }
        return tile;
      } catch (error) {
        active();
        if (wantsView() && error?.name !== 'AbortError') reportTileError(index, error);
        throw error;
      }
    }, view, workPool);
  }

  // A view request: the tile goes into the LRU and onUpdate fires; a failure is kept and reported once.
  function fetchTile(index, signal) {
    const previous = failed.get(index);
    if (previous) {
      if (previous.key !== BUDGET_KEY || !(previous.vars.bytes <= availableWork?.())) return Promise.reject(previous);
      failed.delete(index);
      reported = false;
    }
    if (availableWork) return fftTile(index, signal, undefined, true);
    return share(pending, index, signal, async (aborted, active) => {
      const publish = (tile) => {
        active();
        if (!disposed) insert(index, tile);
        return tile;
      };
      let tile;
      try {
        const ready = inMemory(index);
        tile = ready ? publish(ready)
          : await computeTile(index, aborted, undefined, (output) => publish(checked(index, output)));
      } catch (error) {
        active();
        if (error?.name !== 'AbortError' && (reportBudgetError || error?.key !== BUDGET_KEY)) {
          reportTileError(index, error);
        }
        throw error;
      }
      if (!disposed) {
        onTileReady?.();
        onUpdate();
      }
      return tile;
    });
  }

  function rawRange(key, start, end, { fetch = true, signal, onMissing } = {}) {
    if (start === end) return new ArrayType(0);
    if (signal?.aborted) return null;
    lastUse = ++clock;
    const first = Math.floor(start / tileSize);
    const last = Math.floor((end - 1) / tileSize);
    // Wider than one drawing reads: never assembled (the pyramid covers that zoom level). Beyond
    // what the cache holds with the other drawings of this turn: the pyramid too.
    if (last - first >= info.limit || (fetch && !admit(first, last))) return null;
    const tiles = [];
    let missing = false, willFetch = false;
    for (let index = first; index <= last; index++) {
      const tile = cached(index);
      if (tile) tiles.push(tile[key]);
      else {
        missing = true;
        if (fetch) {
          const error = failed.get(index);
          willFetch ||= !error || (error.key === BUDGET_KEY && error.vars.bytes <= availableWork?.());
          void fetchTile(index, signal).catch(() => {});
        }
      }
    }
    if (fetch) turn.calls += `${first}-${last}${missing ? '?' : ''} `;
    if (missing) { onMissing?.(willFetch); return null; }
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

  // An awaited read: errors go to the caller. The caller's `hold` keeps the tiles it used last;
  // a tile computed for a read without one is kept only where the budget has room.
  async function readTile(index, signal, hold, workPool) {
    const kept = hold?.get(info)?.find((item) => item.index === index);
    const load = () => availableWork ? fftTile(index, signal, workPool, false) : share(reading, index, signal, async (aborted, active) => {
      const ready = inMemory(index); // computed while this read waited
      if (ready) return ready;
      return computeTile(index, aborted, workPool, (output) => {
        const tile = checked(index, output);
        active();
        if (!disposed) rememberRead(index, tile);
        return tile;
      });
    });
    let tile = kept?.tile ?? inMemory(index);
    if (!tile) {
      try {
        tile = await load();
      } catch (error) {
        if (error?.key !== BUDGET_KEY || !availableWork || !workPool || error.vars.bytes > workPool.available) throw error;
        tile = await load();
      }
    }
    checkAborted(signal);
    if (hold) {
      const others = (hold.get(info) ?? []).filter((item) => item.index !== index);
      hold.set(info, [{ index, tile }, ...others].slice(0, HELD_TILES));
    }
    return tile;
  }

  async function readRawRange(key, start, end, { signal, hold, workPool } = {}) {
    checkAborted(signal);
    if (start === end) return new ArrayType(0);
    lastUse = ++clock;
    const first = Math.floor(start / tileSize);
    const last = Math.floor((end - 1) / tileSize);
    if (first === last) {
      const offset = start - first * tileSize;
      return (await readTile(first, signal, hold, workPool))[key].subarray(offset, offset + end - start);
    }
    const out = new ArrayType(end - start);
    for (let index = first; index <= last; index++) {
      const base = index * tileSize;
      const tile = (await readTile(index, signal, hold, workPool))[key];
      out.set(tile.subarray(Math.max(0, start - base), end - base), Math.max(0, base - start));
    }
    return out;
  }

  function cancelPending() {
    if (availableWork && !disposed) {
      for (const { consumers, cancelIfUnused } of pending.values()) {
        for (const consumer of consumers) if (consumer.view) consumer.cancelled = true;
        cancelIfUnused();
      }
      return;
    }
    for (const { controller } of pending.values()) controller.abort();
    pending.clear();
  }

  return {
    info, rawRange, readRawRange, cancelPending,
    retry() {
      cancelPending();
      failed.clear();
      retryRevision++;
      reported = false;
    },
    get tiles() { return Math.floor(budget / entry); },
    get lastUse() { return lastUse; },
    /** Give back one tile of the budget, never the last one: the bytes given back. */
    shrink() {
      if (disposed || budget < 2 * entry) return 0;
      resize(budget - entry);
      return entry;
    },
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
    typeof computeTile === 'function'
      ? async (index, signal, _pool, publish) => publish({ values: await computeTile(index, signal) }) : null,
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
        ...(meta.sequencePart && { fcSequencePart: meta.sequencePart }),
        ...(meta.domain === 'other' && { domain: 'other' }),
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
        retryTiles() { tiles?.retry(); },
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
 * Take back `bytes` of cache tiles from `caches` (other Fcs of a shared pool), one tile at a time
 * from the cache with the most tiles (of two as large, the one used less recently), never a
 * cache's last tile.
 */
function takeBack(caches, bytes) {
  while (bytes > 0) {
    let from = null;
    for (const cache of caches) {
      if (cache.tiles > 1 && (!from || cache.tiles > from.tiles ||
          (cache.tiles === from.tiles && cache.lastUse < from.lastUse))) from = cache;
    }
    if (!from) return;
    bytes -= from.shrink();
  }
}

function rangeWorkBytes(range) {
  const tileBytes = Math.min(range.tileSize, range.meta.count) * range.fields.length * range.ArrayType.BYTES_PER_ELEMENT;
  const pass = range.workBytes + range.sourceWorkBytes;
  const tile = (range.tileWorkBytes ?? range.workBytes) + range.sourceWorkBytes + tileBytes;
  return { pass, tile };
}

function planningBytes(definition, sources, forceTiled) {
  if (!forceTiled) return 0;
  const [name] = definition.sources;
  const source = sources instanceof Map ? sources.get(name) : sources[name];
  const segments = (source?.trace ?? source)?.segments;
  const count = Array.isArray(segments) ? segments.length : segments?.sequence ? segments.S : 0;
  return (count > 1 ? count * SEGMENT_BYTES : 0) + filterRecipeBytes(definition);
}

function reclaimableBytes(caches) {
  let bytes = 0;
  for (const cache of caches ?? []) bytes += (cache.tiles - 1) * cache.info.bytes;
  return bytes;
}

/**
 * Build an Fc from TraceData. Returns {trace, channels, format, plan, computeTile, dispose}
 * or {code: 'fc.memory', need, available}. A shared createBudget pool is held until dispose;
 * the tile caches of the Fcs of one pool give tiles back to later Fcs (takeBack).
 * Work buffers for the first pass and recomputations use the separate compute budget.
 * onPlanned(plan) runs with both reservations held, before allocation or the first pass.
 */
export async function createFcTrace(definition, sources, {
  budget = DEFAULT_BUDGET, used = 0, workBudget = defaultWorkBudget, cacheBudget, tiled = false,
  onUpdate, onReadError, onProgress, onPlanned, onTileWorkReleased, onStorageReleased, onTileReady,
  computeClient, revision, replacement, ...rangeOptions
} = {}) {
  const streaming = isStreamFc(definition.op);
  const indexed = isIndexedFc(definition.op);
  const fft = isFftFc(definition.op);
  const forceTiled = streaming || fft || indexed || definition.op === 'eres';
  const replay = new Set();
  const shared = typeof budget !== 'number';
  let token = null;
  let member = null; // this Fc's tile cache in `caches`
  let caches, checkpoints, planning, work, tiles, backend;
  const { signal } = rangeOptions;
  let disposed = false;
  const release = () => {
    caches?.delete(member);
    if (shared) budget.release(token);
  };
  try {
    checkAborted(signal);
    let metadata = 0;
    if (forceTiled) {
      // Validation copies filter coefficients while the evaluator's recipe copy is live.
      metadata = planningBytes(definition, sources, forceTiled);
      if (metadata) planning = workBudget.reserve(metadata + filterRecipeBytes(definition));
    }
    const range = await prepareFcRange(definition, sources, rangeOptions);
    backend = range;
    checkAborted(signal);
    const { meta, fields, format, ArrayType, tileSize, residentOnly, checkpointBytes } = range;
    const worker = (streaming || definition.op === 'eres') && Boolean(computeClient) && meta.count > 0;
    const metadataBytes = metadata * (worker ? 2 : 1);
    if (!sizeOf(checkpointBytes)) return memoryError(Infinity, shared ? budget.available : budget);
    const credit = replacement?.credit() ?? 0;
    caches = shared ? poolCaches.get(budget) ?? new Set() : null;
    const reclaimable = reclaimableBytes(caches);
    const plan = planFcMemory(meta, { budget: shared ? budget.available + credit : budget, used, ArrayType,
      tileSize, cacheBudget, checkpointBytes, residentOnly, channels: fields.length, reclaimable, tiled, forceTiled,
      metadataBytes });
    if (plan.code) return plan;
    let reserved = plan.bytes;
    const { pass: passBytes, tile: tileWorkBytes } = rangeWorkBytes(range);
    const workBytes = plan.keepRaw ? passBytes : Math.max(passBytes, tileWorkBytes);
    work = workBudget.reserve(workBytes + (streaming && worker ? metadata : 0));
    checkGrid(meta, ArrayType);
    // The checked edit releases its old storage and acquires the new token in this turn.
    replacement?.release();
    if (shared) {
      takeBack(caches, plan.bytes + used - budget.available);
      token = budget.reserve(plan.bytes);
    }
    if (planning != null) {
      workBudget.release(planning);
      planning = null;
    }
    onPlanned?.(plan);
    checkAborted(signal);
    if (worker) {
      const named = sources instanceof Map ? sources : new Map(Object.entries(sources));
      backend = computeClient.openRange({ definition: range.definition, sources: named, range, revision });
    }
    // A parent tile runs under the consumer's reservation, even if other jobs start in between.
    const sourcePool = () => range.sourceWorkBytes ? createBudget(range.sourceWorkBytes) : undefined;
    const computeTile = residentOnly || !meta.count ? null : async (index, signal, pool = workBudget, publish) => {
      if (disposed) throw new Error('Computed trace has been disposed');
      checkAborted(signal);
      const token = pool.reserve(tileWorkBytes);
      const ctl = forceTiled ? createAbort() : null;
      const cancel = () => ctl?.abort();
      if (ctl) {
        replay.add(ctl);
        signal?.addEventListener?.('abort', cancel);
      }
      try {
        const output = await backend.computeTile(index, checkpoints, ctl?.signal ?? signal, sourcePool());
        if (disposed) throw new Error('Computed trace has been disposed');
        return publish ? publish(format === 'real' ? { values: output } : output) : output;
      } finally {
        signal?.removeEventListener?.('abort', cancel);
        pool.release(token);
        if (ctl && replay.delete(ctl) && disposed && !replay.size) {
          checkpoints = null;
          release();
          onStorageReleased?.();
        }
        if (pool === workBudget) onTileWorkReleased?.();
      }
    };
    if (backend === range && checkpointBytes) {
      checkpoints = new Float64Array(checkpointBytes / Float64Array.BYTES_PER_ELEMENT);
    }
    // The channels share one tile cache: each tile is computed once for all of them.
    tiles = plan.keepRaw ? null : createTileStore(meta.count, ArrayType, plan.tileSize, plan.cache, fields,
      computeTile, onUpdate ?? noop, onReadError ?? noop, forceTiled, fft || indexed ? () => workBudget.available : undefined, onTileReady);
    if (shared && tiles) {
      member = {
        info: tiles.info,
        get tiles() { return tiles.tiles; },
        get lastUse() { return tiles.lastUse; },
        shrink() {
          const bytes = tiles.shrink();
          if (bytes) {
            budget.release(token);
            reserved -= bytes;
            token = budget.reserve(reserved);
          }
          return bytes;
        },
      };
      caches.add(member);
      poolCaches.set(budget, caches);
    }
    const builders = fields.map((key) => channelBuilder(meta, plan, ArrayType, range.gain, range.offset, tiles, key));
    let complete;
    for await (const { first, data, done, total, phase } of backend.firstPass(checkpoints, signal, sourcePool())) {
      if (data) for (const [i, key] of fields.entries()) builders[i].push(data[key], first);
      if (fft) {
        if (done === total) complete = [done, total, phase];
        else onProgress?.(done, total, phase);
      } else onProgress?.(first + data[fields[0]].length, meta.count);
    }
    checkAborted(signal);
    const channels = Object.fromEntries(fields.map((key, i) => [key, builders[i].finish()]));
    if (tiles) {
      for (const trace of Object.values(channels)) {
        trace.fcTileWorkBytes = tileWorkBytes;
        trace.reserveRawRead = () => {
          const token = workBudget.reserve(tiles.info.bytes);
          return () => workBudget.release(token);
        };
      }
    }
    if (complete) onProgress?.(...complete);
    return { trace: channels[fields[0]], channels, format, meta: { ...meta, format }, plan, computeTile, info: range.info ?? null,
      needsRebuild: backend.needsRebuild,
      get releasableBytes() {
        return disposed || replay.size ? 0 : reserved - (member ? (member.tiles - 1) * member.info.bytes : 0);
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const ctl of replay) ctl.abort();
        backend.dispose?.();
        for (const trace of Object.values(channels)) trace.dispose();
        if (!replay.size) {
          checkpoints = null;
          release();
        }
      },
    };
  } catch (error) {
    backend?.dispose?.();
    tiles?.dispose();
    release();
    throw error;
  } finally {
    if (planning != null) workBudget.release(planning);
    if (work != null) workBudget.release(work);
  }
}
