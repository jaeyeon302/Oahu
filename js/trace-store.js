// Loads traces of an opened LNB through trace.worker.js and serves them to the renderer.
//
// Memory policy (file and trace sizes are unbounded):
// - Every loaded trace keeps its min/max pyramid (about 29% of the raw size with all levels;
//   very large traces drop level 1 to stay near 4%). A sequence trace also keeps its overlay
//   (segments.js: 4 bytes per point of one segment, at most 16 MB, plus its pyramid), reserved
//   with its pyramid.
// - Pyramids, resident raw codes and compute reservations share `rawBudget`. A trace drops its
//   lowest pyramid levels when its pyramid would not fit, and keeps raw codes only when they fit.
//   The smallest pyramid is kept even when it exceeds the budget so the trace stays visible.
//   In that case no more compute memory is available. `onMemory` fires once when raw codes
//   are not kept or the smallest pyramid would exceed the budget.
// - Other traces fetch raw codes on demand in 1 M-sample tiles (File.slice), kept in an LRU
//   cache; `onUpdate` fires when a requested tile arrives so the view can redraw. A tile that
//   cannot be read (the file was moved, changed or deleted) is not asked for again; `onReadError`
//   fires once.
// - Loads run LOAD_CONCURRENCY at a time, in the order asked (createLoadQueue), so the first
//   traces are drawn early and planned (memory) in that order. If the worker fails to start or
//   dies, every load rejects with an error whose `worker` is true, at once.

import { budgetError } from './compute-budget.js';
import { pairType, PyramidBuilder, pyramidBytes, storedPyramidBytes } from './lod.js';
import { checkAborted, decodeCodes } from './range-decode.js';
import { computedSegmentTable, OverlayBuilder, overlayBytes, overlayLayout, overlayPyramid, segmentTable } from './segments.js';
import { parseTrcHeader } from './trc.js';

function checkRange(count, start, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > count) {
    throw new RangeError('Trace range is outside the record');
  }
}

export const TRACE_TILE_SAMPLES = 1 << 20;
const TILE = TRACE_TILE_SAMPLES;
const HEAD_BYTES = 1 << 16; // as trace.worker.js: the header of most traces
const MiB = 2 ** 20;
/** Highest lowest-kept pyramid level a trace drops to (level 3: 1/512 of the samples). */
export const MAX_KEEP_FROM = 3;
/** Trace loads the worker runs at once (each holds one chunk; together they would all finish last). */
export const LOAD_CONCURRENCY = 2;

/**
 * Run async tasks at most `limit` at a time, in the order they were asked for; `first` puts a
 * task ahead of the waiting ones (a trace the user just turned on).
 * @param {number} limit
 * @returns {{run: (task: () => any, o?: {first?: boolean}) => Promise<any>,
 *            readonly active: number, readonly waiting: number}}
 */
export function createLoadQueue(limit) {
  const waiting = [];
  let active = 0;
  function next() {
    while (active < limit && waiting.length) {
      const { task, resolve, reject } = waiting.shift();
      active++;
      Promise.resolve().then(task).then(resolve, reject).then(() => {
        active--;
        next();
      });
    }
  }
  return {
    run(task, { first = false } = {}) {
      return new Promise((resolve, reject) => {
        const item = { task, resolve, reject };
        if (first) waiting.unshift(item);
        else waiting.push(item);
        next();
      });
    },
    get active() { return active; },
    get waiting() { return waiting.length; },
  };
}

/**
 * How to load a trace whose samples take `size` bytes, `sampleBytes` each (1 or 2 for codes,
 * 4 or 8 for floats), when `used` bytes (pyramids and resident raw samples) are taken
 * of `budget`. Its pyramid keeps levels from keepFrom up: 1, or 2 above 256 MiB, raised (up to
 * MAX_KEEP_FROM) while the pyramid would not fit; raw codes are kept only when they fit as well.
 * `overlay`: bytes of a sequence trace's overlay (segments.js overlayBytes), kept whatever
 * keepFrom is and reserved with the pyramid.
 * `pyramidSize`: callers with a fixed pyramid shape can supply its exact byte count.
 * @returns {{keepFrom:number, keepRaw:boolean, pyramid:number, raw:number, overBudget:boolean}}
 *          pyramid (with the overlay) and raw: bytes to reserve; overBudget: the pyramid alone
 *          does not fit
 */
export function planLoad(size, used, budget, sampleBytes = 1, overlay = 0, pyramidSize = pyramidBytes) {
  const count = Math.floor(size / sampleBytes);
  const valueBytes = Math.max(2, sampleBytes);
  let keepFrom = size > 256 * MiB ? 2 : 1;
  while (keepFrom < MAX_KEEP_FROM && used + overlay + pyramidSize(count, keepFrom, undefined, valueBytes) > budget) keepFrom++;
  const pyramid = pyramidSize(count, keepFrom, undefined, valueBytes) + overlay;
  const keepRaw = used + pyramid + size <= budget;
  return { keepFrom, keepRaw, pyramid, raw: keepRaw ? size : 0, overBudget: used + pyramid > budget };
}

/**
 * Collect a computed grid into resident TraceData. Metadata uses the compute runner's
 * {count, dt, t0, hUnit, vUnit, segments: [{first, count, t0}]} shape. Push each result
 * channel separately (e.g. push(block.values, block.first)). The builder takes ownership of
 * the arrays. Reads inside a block are views; a read spanning blocks copies just that range.
 */
export function createFloatTraceBuilder(meta, { keepFrom = 1 } = {}) {
  const { name, count, dt, hUnit = 's', vUnit = '' } = meta;
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(dt) || dt <= 0) {
    throw new RangeError('Float trace: invalid count or sample interval');
  }
  const segments = computedSegmentTable(meta.segments ?? [], count);
  const t0 = segments?.starts[0] ?? meta.t0 ?? (count ? NaN : 0);
  if (!Number.isFinite(t0)) throw new RangeError('Float trace: invalid start');
  const blocks = [];
  let ArrayType, pyramid, overlay, trace;
  let next = 0;

  function rawRange(start, end) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > count) {
      throw new RangeError('Float trace: range is outside the record');
    }
    if (start === end) return new ArrayType(0);
    // Locate the first block with any samples in the requested range.
    let lo = 0, hi = blocks.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      const { first, samples } = blocks[mid];
      if (first + samples.length <= start) lo = mid + 1;
      else hi = mid;
    }
    const { first, samples } = blocks[lo];
    if (end <= first + samples.length) return samples.subarray(start - first, end - first);
    const out = new ArrayType(end - start);
    for (let at = start; at < end; lo++) {
      const block = blocks[lo];
      const stop = Math.min(end, block.first + block.samples.length);
      out.set(block.samples.subarray(at - block.first, stop - block.first), at - start);
      at = stop;
    }
    return out;
  }

  return {
    push(samples, first = next) {
      if (trace) throw new Error('Float trace: already finished');
      const Type = pairType(samples);
      if (Type === Int16Array || (ArrayType && Type !== ArrayType)) {
        throw new TypeError('Float trace: use one float sample type for all blocks');
      }
      if (first !== next || first + samples.length > count) {
        throw new RangeError(`Float trace: expected a block at ${next} within ${count} samples`);
      }
      if (!pyramid) {
        ArrayType = Type;
        pyramid = new PyramidBuilder(count, { keepFrom, ArrayType });
        if (segments?.sequence) {
          const layout = overlayLayout(segments, dt, { valueBytes: Type.BYTES_PER_ELEMENT });
          overlay = new OverlayBuilder(segments, layout, Type);
        }
      }
      if (samples.length) {
        pyramid.push(samples);
        overlay?.push(samples, first);
        blocks.push({ first, samples });
        next += samples.length;
      }
    },
    finish() {
      if (trace) return trace;
      if (next !== count) throw new RangeError(`Float trace: got ${next} of ${count} samples`);
      ArrayType ??= Float64Array; // Empty compute results have no block to infer the type from.
      pyramid ??= new PyramidBuilder(count, { keepFrom, ArrayType });
      trace = {
        name, count, dt, t0, hUnit, vUnit, header: null, gain: 1, offset: 0,
        sampleBytes: ArrayType.BYTES_PER_ELEMENT, resident: true, rawTiles: null, rawRange,
        segments, pyramid: pyramid.finish().result(),
        overlay: overlay ? overlayPyramid(overlay.finish()) : null,
      };
      return trace;
    },
  };
}

export class TraceStore {
  /**
   * @param {Blob} file  The .lnb (or .trc) file.
   * @param {{rawBudget?: number, tileBudget?: number, onUpdate?: () => void,
   *          onMemory?: () => void, onReadError?: (error: Error) => void, concurrency?: number,
   *          worker?: Worker}} [o]  rawBudget: bytes for pyramids, resident raw codes and compute
   *          reservations; worker: a Worker-like object instead of trace.worker.js (tests)
   */
  constructor(file, o = {}) {
    this.file = file;
    this.rawBudget = o.rawBudget ?? 512 * 2 ** 20;
    this.tileBudget = o.tileBudget ?? 128 * 2 ** 20;
    this.onUpdate = o.onUpdate ?? (() => {});
    this.onMemory = o.onMemory ?? (() => {});
    this.onReadError = o.onReadError ?? (() => {});
    this.readErrorReported = false;
    this.failedTiles = new Set(); // tile keys that could not be read: not asked for again
    this.failed = null;           // the worker's failure: every load rejects with it
    this.queue = createLoadQueue(o.concurrency ?? LOAD_CONCURRENCY);
    this.memoryWarned = false;
    this.rawUsed = 0;       // bytes of resident raw codes (reserved)
    this.pyramidUsed = 0;   // bytes of kept pyramid levels (reserved, then as built)
    this.computeUsed = 0;
    this.computeReservations = new Map();
    this.disposed = false;
    const available = () => this.disposed ? 0
      : Math.max(0, this.rawBudget - this.rawUsed - this.pyramidUsed - this.computeUsed);
    this.computeBudget = {
      get available() { return available(); },
      reserve: (bytes) => {
        const free = available();
        if (this.disposed || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > free) {
          throw budgetError(bytes, free);
        }
        const token = {};
        this.computeReservations.set(token, bytes);
        this.computeUsed += bytes;
        return token;
      },
      release: (token) => {
        const bytes = this.computeReservations.get(token);
        if (bytes === undefined) return false;
        this.computeReservations.delete(token);
        this.computeUsed -= bytes;
        return true;
      },
    };
    this.tiles = new Map();     // key "name:tile" -> typed array (Map order = LRU order)
    this.tileBytes = 0;
    this.pendingTiles = new Set();
    this.traces = new Map();    // name -> Promise<TraceData>
    this.nextId = 1;
    this.jobs = new Map();
    this.worker = o.worker ?? new Worker(new URL('./trace.worker.js', import.meta.url), { type: 'module' });
    // The worker did not start (its script could not be fetched) or died: no load would ever end.
    const fail = (e) => {
      e?.preventDefault?.(); // reported through the loads' rejections
      this._fail(e?.message || 'the trace worker stopped');
    };
    this.worker.onerror = fail;
    this.worker.onmessageerror = fail;
    this.worker.onmessage = ({ data }) => {
      const job = this.jobs.get(data.id);
      if (!job) return;
      if (data.type === 'progress') job.onProgress?.(data.done, data.total);
      else {
        this.jobs.delete(data.id);
        if (data.type === 'done') job.resolve(data);
        else job.reject(new Error(data.message));
      }
    };
  }

  /** The worker failed: every load waiting for it, and every later one, rejects. */
  _fail(message) {
    if (this.failed) return;
    this.failed = Object.assign(new Error(message), { worker: true });
    for (const job of this.jobs.values()) job.reject(this.failed);
    this.jobs.clear();
  }

  /**
   * Load a trace entry once (later calls return the same promise). Loads wait in a queue
   * (LOAD_CONCURRENCY at a time); `o.first` puts this one ahead of the waiting ones.
   * @param {{offset:number, size:number}} entry  absolute byte range of the .trc in the file
   * @param {string} name
   * @param {(done:number, total:number) => void} [onProgress]
   * @param {{first?: boolean}} [o]
   * @returns {Promise<import('./view.js').TraceData & {name:string, header:Object}>}
   */
  load(entry, name, onProgress, o = {}) {
    if (this.traces.has(name)) return this.traces.get(name);
    // Plan from the header: the sample width decides the pyramid's size (16-bit codes: half as
    // many samples as bytes). Loads plan one after another, in the queue's order.
    let plan = null;
    let reserved = 0; // pyramid and overlay bytes: reserved once planned, the real size once built
    const p = this.queue.run(() => {
      if (this.failed) throw this.failed;
      return this._header(entry, name).then((h) => {
        if (this.failed) throw this.failed;
        const sampleBytes = h.word ? 2 : 1;
        // A sequence trace's overlay is kept too (as the worker builds it). A start of ±Infinity
        // makes its length infinite: that overlay holds no pairs (OverlayBuilder), so nothing is
        // reserved for it and the totals stay finite.
        const table = h.segmentCount > 1 ? segmentTable(h) : null;
        const layoutBytes = table ? overlayBytes(overlayLayout(table, h.dt)) : 0;
        const overlay = Number.isFinite(layoutBytes) ? layoutBytes : 0;
        const used = this.rawUsed + this.pyramidUsed + this.computeUsed;
        plan = planLoad(h.count * sampleBytes, used, this.rawBudget, sampleBytes, overlay, storedPyramidBytes);
        const { keepRaw, keepFrom } = plan;
        this.rawUsed += plan.raw;
        reserved = plan.pyramid;
        this.pyramidUsed += reserved;
        if ((!keepRaw || plan.overBudget) && !this.memoryWarned) {
          this.memoryWarned = true;
          this.onMemory();
        }
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
          this.jobs.set(id, { resolve, reject, onProgress });
          this.worker.postMessage({ id, file: this.file, offset: entry.offset, size: entry.size, name, keepRaw, keepFrom });
        });
      });
    }, { first: o.first === true }).then(({ header, pyramid, raw, segments, overlay }) => {
      const bytes = (pyr) => (pyr?.levels ?? []).reduce((sum, level) => sum + (level?.byteLength ?? 0), 0);
      const built = bytes(pyramid) + bytes(overlay);
      this.pyramidUsed += built - reserved;
      reserved = built;
      return this._traceData(name, entry, header, pyramid, raw, segments, overlay);
    });
    p.catch(() => {
      if (plan) {
        this.rawUsed -= plan.raw;
        this.pyramidUsed -= reserved;
      }
      this.traces.delete(name);
    });
    this.traces.set(name, p);
    return p;
  }

  /** The trace's header (as the worker reads it), for planning its memory. */
  async _header(entry, name) {
    const read = async (n) => new Uint8Array(await this.file.slice(entry.offset, entry.offset + Math.min(entry.size, n)).arrayBuffer());
    try {
      return parseTrcHeader(await read(HEAD_BYTES), entry.size, { name });
    } catch (e) {
      if (!e.needBytes) throw e; // very long user text / trigger-time block
      return parseTrcHeader(await read(e.needBytes), entry.size, { name });
    }
  }

  /** A recipe can read saved samples without loading the source for display. */
  rangeSource(entry, header) {
    return {
      ...header, header, segments: segmentTable(header),
      rawRange: () => null,
      readRawRange: (start, end, { signal } = {}) => this._readCodes(entry, header, start, end, signal),
    };
  }

  async _readCodes(entry, h, start, end, signal) {
    checkAborted(signal);
    checkRange(h.count, start, end);
    if (start === end) return h.word ? new Int16Array(0) : new Int8Array(0);
    const width = h.word ? 2 : 1;
    const a = entry.offset + h.dataStart + start * width;
    const bytes = new Uint8Array(await this.file.slice(a, a + (end - start) * width).arrayBuffer());
    checkAborted(signal);
    if (bytes.length !== (end - start) * width) throw new Error('Short trace read');
    return decodeCodes(bytes, { word: h.word, littleEndian: h.littleEndian, reuseBytes: true });
  }

  _traceData(name, entry, h, pyramid, raw, segments = null, overlay = null) {
    const store = this;
    return {
      name,
      header: h,
      count: h.count,
      dt: h.dt,
      t0: h.t0,
      gain: h.gain,
      offset: h.offset,
      vUnit: h.vUnit,
      hUnit: h.hUnit,
      pyramid,
      segments,   // sequence traces: segment starts (segments.js segmentTable), else null
      overlay,    // sequence traces: pyramid of all segments overlaid (view.js draws it), else null
      resident: !!raw,
      // Not resident: raw comes from the tile cache. view.js reads at most `limit` tiles of
      // `size` samples per drawing (a quarter of the cache), and all drawings of a frame (a trace,
      // its zoom traces, other traces of this file) at most `cacheBytes` from `cache`, so tiles
      // fetched for a frame are not evicted by the same frame and refetched forever.
      rawTiles: raw ? null : {
        size: TILE,
        bytes: TILE * (h.word ? 2 : 1),
        limit: Math.max(4, Math.floor(store.tileBudget / (TILE * (h.word ? 2 : 1)) / 4)),
        cache: store.tiles,
        cacheBytes: store.tileBudget,
        rangeKey(start, end) {
          let key = '';
          for (let i = Math.floor(start / TILE); i <= Math.floor((end - 1) / TILE); i++) {
            const id = `${name}:${i}`;
            key += store.tiles.has(id) ? 'r' : store.failedTiles.has(id) ? 'x' : '-';
          }
          return key;
        },
      },
      // o.fetch false: only from memory (cached tiles), never a file read (a value under the pointer).
      rawRange(start, end, o) {
        if (raw) return raw.subarray(start, end);
        return store._tileRange(name, entry, h, start, end, o?.fetch !== false, true, o?.onMissing);
      },
      // Compute jobs need awaitable reads of exact source ranges, without driving view updates.
      async readRawRange(start, end, { signal } = {}) {
        checkAborted(signal);
        checkRange(h.count, start, end);
        if (raw) return raw.subarray(start, end);
        if (start === end) return h.word ? new Int16Array(0) : new Int8Array(0);
        // Cached tiles keep their LRU order: these reads must not change what the view keeps.
        const cached = store._tileRange(name, entry, h, start, end, false, false);
        if (cached) return cached;
        return store._readCodes(entry, h, start, end, signal);
      },
    };
  }

  /**
   * Raw samples [start, end) from cached tiles, or null while missing tiles are fetched (`fetch`
   * false: not fetched; a tile that could not be read: never again). `touch` false: hits keep
   * their LRU place.
   */
  _tileRange(name, entry, h, start, end, fetch = true, touch = true, onMissing) {
    const t0 = Math.floor(start / TILE), t1 = Math.floor((end - 1) / TILE);
    if (t1 - t0 > 3) return null; // never assemble huge ranges; the pyramid covers that zoom level
    const parts = [];
    let missing = false, willFetch = false;
    for (let t = t0; t <= t1; t++) {
      const key = `${name}:${t}`;
      const tile = this.tiles.get(key);
      if (tile) {
        if (touch) { this.tiles.delete(key); this.tiles.set(key, tile); } // refresh LRU
        parts.push(tile);
      } else {
        missing = true;
        if (fetch) {
          willFetch ||= !this.failedTiles.has(key);
          this._fetchTile(name, entry, h, t);
        }
      }
    }
    if (missing) { onMissing?.(willFetch); return null; }
    const out = h.word ? new Int16Array(end - start) : new Int8Array(end - start);
    let pos = 0;
    for (let t = t0; t <= t1; t++) {
      const tile = parts[t - t0];
      const a = Math.max(start, t * TILE) - t * TILE;
      const b = Math.min(end, (t + 1) * TILE) - t * TILE;
      out.set(tile.subarray(a, b), pos);
      pos += b - a;
    }
    return out;
  }

  async _fetchTile(name, entry, h, t) {
    const key = `${name}:${t}`;
    if (this.pendingTiles.has(key) || this.failedTiles.has(key)) return;
    this.pendingTiles.add(key);
    try {
      const bps = h.word ? 2 : 1;
      const first = t * TILE;
      const n = Math.min(TILE, h.count - first);
      const a = entry.offset + h.dataStart + first * bps;
      let bytes;
      try {
        bytes = new Uint8Array(await this.file.slice(a, a + n * bps).arrayBuffer());
        if (bytes.length !== n * bps) throw new Error('Short trace read');
      } catch (e) {
        // The file cannot be read any more (moved, changed, deleted, its drive removed): the view
        // keeps drawing the pyramid there, without asking for this tile on every frame.
        this.failedTiles.add(key);
        this.onUpdate();
        if (!this.readErrorReported) {
          this.readErrorReported = true;
          this.onReadError(e);
        }
        return;
      }
      const tile = decodeCodes(bytes, { word: h.word, littleEndian: h.littleEndian, reuseBytes: true });
      this.tiles.set(key, tile);
      this.tileBytes += tile.byteLength;
      while (this.tileBytes > this.tileBudget && this.tiles.size > 1) {
        const [oldKey, old] = this.tiles.entries().next().value;
        this.tiles.delete(oldKey);
        this.tileBytes -= old.byteLength;
      }
      this.onUpdate();
    } finally {
      this.pendingTiles.delete(key);
    }
  }

  dispose() {
    this.disposed = true;
    this.computeReservations.clear();
    this.computeUsed = 0;
    this.worker.terminate();
    this.tiles.clear();
  }
}
