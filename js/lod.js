// Min/max level-of-detail pyramid for waveform codes and physical float samples. DOM-free.
//
// Level k (k >= 1) stores one [min, max] pair per FACTOR^k raw samples, interleaved in an
// a typed array: [min0, max0, min1, max1, ...]. Integer codes use Int16 pairs and retain
// their gain/offset for the GPU. Floats keep their sample width; NaNs contribute no extent.
//
// The builder is incremental: feed samples in order, in chunks of any size, so a trace never
// has to be resident as a whole (LNB files have no size limit).

export const LOD_FACTOR = 8;

/** Pair storage for a given sample array (or number[] of integer codes). */
export function pairType(samples) {
  if (samples instanceof Float32Array) return Float32Array;
  if (samples instanceof Float64Array) return Float64Array;
  return Int16Array;
}

/** Number of [min,max] pairs at `level` for `count` samples. */
export function pairCount(count, level, factor = LOD_FACTOR) {
  return Math.ceil(count / factor ** level);
}

/**
 * Bytes of the pyramid levels from `keepFrom` up for `count` samples, counting
 * every level down to one pair: an upper bound of what PyramidBuilder keeps. A count that is not
 * finite (a malformed overlay length) gives Infinity instead of a level loop that never ends.
 */
export function pyramidBytes(count, keepFrom = 1, factor = LOD_FACTOR, valueBytes = 2) {
  if (!Number.isFinite(count)) return Infinity;
  let bytes = 0;
  for (let k = Math.max(1, keepFrom); ; k++) {
    const pairs = pairCount(count, k, factor);
    bytes += 2 * valueBytes * pairs;
    if (pairs <= 1) return bytes;
  }
}

const TOP_PAIRS = 1024;

function topLevel(count, factor, topPairs) {
  let level = 1;
  while (pairCount(count, level, factor) > topPairs) level++;
  return level;
}

/** Bytes the default PyramidBuilder keeps, including its top level when it is below keepFrom. */
export function storedPyramidBytes(count, keepFrom = 1, factor = LOD_FACTOR, valueBytes = 2) {
  if (!Number.isFinite(count)) return Infinity;
  const top = topLevel(count, factor, TOP_PAIRS);
  let pairs = 0;
  for (let k = Math.min(Math.max(1, keepFrom), top); k <= top; k++) {
    pairs += pairCount(count, k, factor);
  }
  return 2 * valueBytes * pairs;
}

export class PyramidBuilder {
  /**
   * @param {number} count     Total number of samples that will be pushed.
   * @param {object} [o]
   * @param {number} [o.factor=8]
   * @param {number} [o.keepFrom=1]  Lowest level to keep in memory (levels below are only used
   *                                 to build higher ones). Use 2 or 3 for very large traces. At
   *                                 most the top level: that one is always kept.
   * @param {number} [o.topPairs=1024] Stop adding levels once a level has at most this many pairs.
   * @param {typeof Int16Array|typeof Float32Array|typeof Float64Array} [o.ArrayType=Int16Array]
   */
  constructor(count, o = {}) {
    this.count = count;
    this.factor = o.factor ?? LOD_FACTOR;
    // Decide the levels up front so every level can be filled while streaming.
    this.levelCount = topLevel(count, this.factor, o.topPairs ?? TOP_PAIRS);
    this.keepFrom = Math.min(Math.max(1, o.keepFrom ?? 1), this.levelCount);
    const ArrayType = o.ArrayType ?? Int16Array;
    this.emptyMin = ArrayType === Int16Array ? 32767 : Infinity;
    this.emptyMax = ArrayType === Int16Array ? -32768 : -Infinity;
    // Floats: [min, max] of the finite samples (±Infinity left out; scope.js topLevelFrame).
    this.finite = ArrayType === Int16Array ? null : [Infinity, -Infinity];
    this.levels = [];       // levels[k] = typed array of pairs (undefined when not kept), k >= 1
    this.cursor = [];       // next pair index per level
    this.acc = [];          // running [min, max, filled] per level
    for (let k = 1; k <= this.levelCount; k++) {
      if (k >= this.keepFrom) this.levels[k] = new ArrayType(2 * pairCount(count, k, this.factor));
      this.cursor[k] = 0;
      this.acc[k] = [this.emptyMin, this.emptyMax, 0];
    }
    this.pushed = 0;
  }

  /** Feed the next samples. Use the corresponding ArrayType for float input. */
  push(samples) {
    const f = this.factor;
    const a1 = this.acc[1];
    let mn = a1[0], mx = a1[1], filled = a1[2];
    const fin = this.finite;
    if (fin) {
      // Floats: the same, also keeping the finite extremes.
      let lo = fin[0], hi = fin[1];
      for (let i = 0; i < samples.length; i++) {
        const v = samples[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        if (v < lo && v !== -Infinity) lo = v;
        if (v > hi && v !== Infinity) hi = v;
        if (++filled === f) {
          this._emit(1, mn, mx);
          mn = this.emptyMin; mx = this.emptyMax; filled = 0;
        }
      }
      fin[0] = lo; fin[1] = hi;
    } else {
      for (let i = 0; i < samples.length; i++) {
        const v = samples[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        if (++filled === f) {
          this._emit(1, mn, mx);
          mn = this.emptyMin; mx = this.emptyMax; filled = 0;
        }
      }
    }
    a1[0] = mn; a1[1] = mx; a1[2] = filled;
    this.pushed += samples.length;
  }

  /** Flush partial blocks. Call once after the last push. Returns `this`. */
  finish() {
    // Bottom-up: emitting a partial block at level k adds one child to level k+1, which is
    // then flushed in the next iteration (or cascades if that completed a full block).
    for (let k = 1; k <= this.levelCount; k++) {
      const a = this.acc[k];
      if (a[2] > 0) {
        const mn = a[0], mx = a[1];
        a[0] = this.emptyMin; a[1] = this.emptyMax; a[2] = 0;
        this._emit(k, mn, mx);
      }
    }
    return this;
  }

  _store(k, mn, mx) {
    const arr = this.levels[k];
    if (arr) {
      const j = this.cursor[k] * 2;
      arr[j] = mn;
      arr[j + 1] = mx;
    }
    this.cursor[k]++;
  }

  _emit(k, mn, mx) {
    this._store(k, mn, mx);
    if (k < this.levelCount) {
      const a = this.acc[k + 1];
      if (mn < a[0]) a[0] = mn;
      if (mx > a[1]) a[1] = mx;
      if (++a[2] === this.factor) {
        const pmn = a[0], pmx = a[1];
        a[0] = this.emptyMin; a[1] = this.emptyMax; a[2] = 0;
        this._emit(k + 1, pmn, pmx);
      }
    }
  }

  /** The finished pyramid; floats also get `finite`: [min, max] of the finite samples (min > max: none). */
  result() {
    const r = { count: this.count, factor: this.factor, keepFrom: this.keepFrom, levelCount: this.levelCount, levels: this.levels };
    if (this.finite) r.finite = [this.finite[0], this.finite[1]];
    return r;
  }
}

/** Build a whole pyramid from samples already in memory. */
export function buildPyramid(raw, o = {}) {
  const b = new PyramidBuilder(raw.length, { ArrayType: pairType(raw), ...o });
  b.push(raw);
  return b.finish().result();
}

/**
 * Pick the pyramid level for a view: the coarsest kept level whose blocks are still at most
 * half a pixel column wide, so every column spans at least two pairs. Returns 0 when raw
 * samples should be drawn instead (fewer than 2*factor samples per column).
 */
export function chooseLevel(pyr, samplesPerColumn) {
  let level = 0;
  for (let k = 1; k <= pyr.levelCount; k++) {
    if (pyr.factor ** k * 2 > samplesPerColumn) break;
    if (pyr.levels[k]) level = k;
  }
  return level;
}

/**
 * Per-pixel-column envelope of the sample range [start, end) from pyramid `level` (>= 1).
 * Column c covers samples [start + c*w, start + (c+1)*w), w = (end-start)/columns. Blocks that
 * straddle a column edge are included in both columns, so the envelope never misses a peak
 * (it may extend by at most one block, which is less than half a column by chooseLevel).
 * Writes [min, max] into `out` (same type as the level, length >= 2*columns); empty columns
 * get min > max (32767, -32768 for codes, Infinity, -Infinity for floats). Returns `out`.
 * `edges` (optional, length >= columns; for float levels, where an all-NaN block is empty): bit 1
 * when the column's first block has data, bit 2 when its last block has; two neighbouring columns
 * with data at their common edge show no gap there (plot.js floatEnvelopeGeometry).
 */
export function columnEnvelope(pyr, level, start, end, columns, out, edges) {
  const data = pyr.levels[level];
  if (!data) throw new Error(`pyramid level ${level} is not kept`);
  const ArrayType = pairType(data);
  out ??= new ArrayType(2 * columns);
  const emptyMin = ArrayType === Int16Array ? 32767 : Infinity;
  const emptyMax = ArrayType === Int16Array ? -32768 : -Infinity;
  const block = pyr.factor ** level;
  const pairs = data.length / 2;
  const w = (end - start) / columns;
  for (let c = 0; c < columns; c++) {
    const s0 = Math.max(0, start + c * w);
    const s1 = Math.min(pyr.count, start + (c + 1) * w);
    let mn = emptyMin, mx = emptyMax, edge = 0;
    if (s1 > s0) {
      const p0 = Math.floor(s0 / block);
      const p1 = Math.min(pairs, Math.ceil(s1 / block));
      for (let p = p0; p < p1; p++) {
        const a = data[2 * p], b = data[2 * p + 1];
        if (a < mn) mn = a;
        if (b > mx) mx = b;
      }
      if (edges && p1 > p0) edge = (data[2 * p0] <= data[2 * p0 + 1] ? 1 : 0) | (data[2 * p1 - 2] <= data[2 * p1 - 1] ? 2 : 0);
    }
    out[2 * c] = mn;
    out[2 * c + 1] = mx;
    if (edges) edges[c] = edge;
  }
  return out;
}
