// Loads traces of an opened LNB through trace.worker.js and serves them to the renderer.
//
// Memory policy (file and trace sizes are unbounded):
// - Every loaded trace keeps its min/max pyramid (about 29% of the raw size with all levels;
//   very large traces drop level 1 to stay near 4%).
// - Raw codes stay resident only while the total stays under `rawBudget` bytes.
// - Other traces fetch raw codes on demand in 1 M-sample tiles (File.slice), kept in an LRU
//   cache; `onUpdate` fires when a requested tile arrives so the view can redraw.

const TILE = 1 << 20;

export class TraceStore {
  /**
   * @param {Blob} file  The .lnb (or .trc) file.
   * @param {{rawBudget?: number, tileBudget?: number, onUpdate?: () => void}} [o]
   */
  constructor(file, o = {}) {
    this.file = file;
    this.rawBudget = o.rawBudget ?? 512 * 2 ** 20;
    this.tileBudget = o.tileBudget ?? 128 * 2 ** 20;
    this.onUpdate = o.onUpdate ?? (() => {});
    this.rawUsed = 0;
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
    const estimatedRaw = entry.size;
    const keepRaw = this.rawUsed + estimatedRaw <= this.rawBudget;
    if (keepRaw) this.rawUsed += estimatedRaw;
    const keepFrom = estimatedRaw > 256 * 2 ** 20 ? 2 : 1;
    const id = this.nextId++;
    const p = new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject, onProgress });
      this.worker.postMessage({ id, file: this.file, offset: entry.offset, size: entry.size, name, keepRaw, keepFrom });
    }).then(({ header, pyramid, raw }) => this._traceData(name, entry, header, pyramid, raw));
    p.catch(() => { if (keepRaw) this.rawUsed -= estimatedRaw; this.traces.delete(name); });
    this.traces.set(name, p);
    return p;
  }

  _traceData(name, entry, h, pyramid, raw) {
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
      resident: !!raw,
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
