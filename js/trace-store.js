// Loads traces of an opened LNB through trace.worker.js and serves them to the renderer.
//
// Memory policy (file and trace sizes are unbounded):
// - Every loaded trace keeps its min/max pyramid (about 29% of the raw size with all levels;
//   very large traces drop level 1 to stay near 4%). A sequence trace also keeps its overlay
//   (segments.js: 4 bytes per point of one segment, at most 16 MB, plus its pyramid), reserved
//   with its pyramid.
// - Pyramids and resident raw codes together stay under `rawBudget` bytes where they can (see
//   planLoad): a trace drops its lowest pyramid levels when its pyramid would not fit, and keeps
//   raw codes only when they fit too. `onMemory` fires once when a trace's raw codes are not kept
//   or the pyramids alone exceed the budget.
// - Other traces fetch raw codes on demand in 1 M-sample tiles (File.slice), kept in an LRU
//   cache; `onUpdate` fires when a requested tile arrives so the view can redraw.

import { pyramidBytes } from './lod.js';
import { overlayBytes, overlayLayout, segmentTable } from './segments.js';
import { parseTrcHeader } from './trc.js';

const TILE = 1 << 20;
const HEAD_BYTES = 1 << 16; // as trace.worker.js: the header of most traces
const MiB = 2 ** 20;
/** Highest lowest-kept pyramid level a trace drops to (level 3: 1/512 of the samples). */
export const MAX_KEEP_FROM = 3;

/**
 * How to load a trace whose samples take `size` bytes, `sampleBytes` each (2 for 16-bit codes, 1
 * for 8-bit; read from its header), when `used` bytes (pyramids and resident raw codes) are taken
 * of `budget`. Its pyramid keeps levels from keepFrom up: 1, or 2 above 256 MiB, raised (up to
 * MAX_KEEP_FROM) while the pyramid would not fit; raw codes are kept only when they fit as well.
 * `overlay`: bytes of a sequence trace's overlay (segments.js overlayBytes), kept whatever
 * keepFrom is and reserved with the pyramid.
 * @returns {{keepFrom:number, keepRaw:boolean, pyramid:number, raw:number, overBudget:boolean}}
 *          pyramid (with the overlay) and raw: bytes to reserve; overBudget: the pyramid alone
 *          does not fit
 */
export function planLoad(size, used, budget, sampleBytes = 1, overlay = 0) {
  const count = Math.floor(size / sampleBytes);
  let keepFrom = size > 256 * MiB ? 2 : 1;
  while (keepFrom < MAX_KEEP_FROM && used + overlay + pyramidBytes(count, keepFrom) > budget) keepFrom++;
  const pyramid = pyramidBytes(count, keepFrom) + overlay;
  const keepRaw = used + pyramid + size <= budget;
  return { keepFrom, keepRaw, pyramid, raw: keepRaw ? size : 0, overBudget: used + pyramid > budget };
}

export class TraceStore {
  /**
   * @param {Blob} file  The .lnb (or .trc) file.
   * @param {{rawBudget?: number, tileBudget?: number, onUpdate?: () => void,
   *          onMemory?: () => void}} [o]  rawBudget: bytes for pyramids and resident raw codes
   */
  constructor(file, o = {}) {
    this.file = file;
    this.rawBudget = o.rawBudget ?? 512 * 2 ** 20;
    this.tileBudget = o.tileBudget ?? 128 * 2 ** 20;
    this.onUpdate = o.onUpdate ?? (() => {});
    this.onMemory = o.onMemory ?? (() => {});
    this.memoryWarned = false;
    this.rawUsed = 0;       // bytes of resident raw codes (reserved)
    this.pyramidUsed = 0;   // bytes of kept pyramid levels (reserved, then as built)
    this.tiles = new Map();     // key "name:tile" -> typed array (Map order = LRU order)
    this.tileBytes = 0;
    this.pendingTiles = new Set();
    this.traces = new Map();    // name -> Promise<TraceData>
    this.nextId = 1;
    this.jobs = new Map();
    this.worker = new Worker(new URL('./trace.worker.js', import.meta.url), { type: 'module' });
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

  /**
   * Load a trace entry once (later calls return the same promise).
   * @param {{offset:number, size:number}} entry  absolute byte range of the .trc in the file
   * @param {string} name
   * @param {(done:number, total:number) => void} [onProgress]
   * @returns {Promise<import('./view.js').TraceData & {name:string, header:Object}>}
   */
  load(entry, name, onProgress) {
    if (this.traces.has(name)) return this.traces.get(name);
    // Plan from the header: the sample width decides the pyramid's size (16-bit codes: half as
    // many samples as bytes). Loads started together plan one after another as headers arrive.
    let plan = null;
    let reserved = 0; // pyramid and overlay bytes: reserved once planned, the real size once built
    const p = this._header(entry, name).then((h) => {
      const sampleBytes = h.word ? 2 : 1;
      // A sequence trace's overlay is kept too (as the worker builds it).
      const table = h.segmentCount > 1 ? segmentTable(h) : null;
      const overlay = table ? overlayBytes(overlayLayout(table, h.dt)) : 0;
      plan = planLoad(h.count * sampleBytes, this.rawUsed + this.pyramidUsed, this.rawBudget, sampleBytes, overlay);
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
    }).then(({ header, pyramid, raw, segments, overlay }) => {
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
      },
      rawRange(start, end) {
        if (raw) return raw.subarray(start, end);
        return store._tileRange(name, entry, h, start, end);
      },
    };
  }

  /** Raw samples [start, end) from cached tiles, or null while missing tiles are fetched. */
  _tileRange(name, entry, h, start, end) {
    const t0 = Math.floor(start / TILE), t1 = Math.floor((end - 1) / TILE);
    if (t1 - t0 > 3) return null; // never assemble huge ranges; the pyramid covers that zoom level
    const parts = [];
    let missing = false;
    for (let t = t0; t <= t1; t++) {
      const key = `${name}:${t}`;
      const tile = this.tiles.get(key);
      if (tile) { this.tiles.delete(key); this.tiles.set(key, tile); parts.push(tile); } // refresh LRU
      else { missing = true; this._fetchTile(name, entry, h, t); }
    }
    if (missing) return null;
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
    if (this.pendingTiles.has(key)) return;
    this.pendingTiles.add(key);
    try {
      const bps = h.word ? 2 : 1;
      const first = t * TILE;
      const n = Math.min(TILE, h.count - first);
      const a = entry.offset + h.dataStart + first * bps;
      const bytes = new Uint8Array(await this.file.slice(a, a + n * bps).arrayBuffer());
      let tile;
      if (h.word) {
        tile = new Int16Array(n);
        const dv = new DataView(bytes.buffer);
        for (let i = 0; i < n; i++) tile[i] = dv.getInt16(2 * i, h.littleEndian);
      } else {
        tile = new Int8Array(bytes.buffer);
      }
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
    this.worker.terminate();
    this.tiles.clear();
  }
}
