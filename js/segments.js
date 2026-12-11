// Sequence (segmented) traces: drawing math. DOM-free.
//
// A sequence trace holds S segments of P points, one after another (global index i = s*P + j).
// Point j of segment s is at TRIGGER_OFFSET[s] + j*dt (timeAt() in trc.js). The screen shows all
// segments on one trigger-relative time axis, like MAUI's Overlay display:
// - zoomed out, one min/max "overlay" over all segments, built while the trace is read: segment s
//   lands at overlay index shift[s] + j, shift[s] = round((start[s] - first start) / dt), so every
//   point is within half a sample of its time and drawing costs the pane width, not S or P;
// - zoomed in with few segments visible, each visible segment as its own raw polyline (exact).

import { LOD_FACTOR, pairCount, pairType, pyramidBytes } from './lod.js';

/** Most [min, max] pairs kept at the overlay's finest level (16 MB); coarser blocks beyond. */
export const OVERLAY_PAIRS = 1 << 22;

/**
 * @typedef {Object} SegmentTable
 * @property {number} S           Segments.
 * @property {number|null} P      Points per segment, or null when lengths differ.
 * @property {{first: number, count: number, t0: number}[]} [parts]  Packed computed segments.
 * @property {Float64Array} starts Time of point 0 of each segment (s).
 * @property {boolean} sequence   S > 1.
 * @property {number} tMin        Earliest start.
 * @property {number} tMax        Latest start.
 * @property {string[]} warnings
 */

/**
 * Segment starts of a parsed trace header (parseTrcHeader(): segmentCount, pointsPerSegment,
 * segments[s].triggerOffset, t0). The parser already replaces missing or non-finite offsets by
 * t0 with a warning; a start that is still not finite falls back to t0 here too.
 * @returns {SegmentTable}
 */
export function segmentTable(h) {
  const S = Math.max(1, h.segmentCount | 0);
  const P = S > 1 ? h.pointsPerSegment : h.count;
  const starts = new Float64Array(S);
  const warnings = [];
  const missing = [];
  for (let s = 0; s < S; s++) {
    const offset = S > 1 ? h.segments?.[s]?.triggerOffset : h.t0;
    if (Number.isFinite(offset)) starts[s] = offset;
    else { starts[s] = h.t0; missing.push(s + 1); }
  }
  if (S > 1 && missing.length) warnings.push(`No trigger offset for segment ${missing.join(', ')}; it starts at t0`);
  let tMin = Infinity, tMax = -Infinity;
  for (let s = 0; s < S; s++) {
    if (starts[s] < tMin) tMin = starts[s];
    if (starts[s] > tMax) tMax = starts[s];
  }
  return { S, P, starts, sequence: S > 1, tMin, tMax, warnings };
}

/** Inspect a packed computed grid without allocating its segment table. */
export function computedSegmentBounds(parts, count) {
  if (!parts.length) return null;
  let first = 0, tMin = Infinity, tMax = -Infinity;
  let P = parts[0].count;
  for (const part of parts) {
    if (part.first !== first || !Number.isSafeInteger(part.count) || part.count < 1 || !Number.isFinite(part.t0)) {
      throw new RangeError('Float trace: invalid segment grid');
    }
    first += part.count;
    tMin = Math.min(tMin, part.t0);
    tMax = Math.max(tMax, part.t0);
    if (part.count !== P) P = null;
  }
  if (first !== count) throw new RangeError('Float trace: segments do not cover the record');
  return { S: parts.length, P, sequence: parts.length > 1, tMin, tMax };
}

/** Segment table for a computed grid. Parts are nonempty and packed in acquisition order. */
export function computedSegmentTable(parts, count) {
  const grid = computedSegmentBounds(parts, count);
  if (!grid) return null;
  const starts = new Float64Array(grid.S);
  const packed = parts.map(({ first, count, t0, triggerTime }, s) => {
    starts[s] = t0;
    return { first, count, t0, ...(Number.isFinite(triggerTime) && { triggerTime }) };
  });
  return { ...grid, starts, warnings: [], parts: packed };
}

/** Default time window of a sequence trace: from the earliest start to the end of the latest segment. */
export function overlayWindow(table, dt) {
  if (table.parts) {
    let tEnd = -Infinity;
    for (const part of table.parts) tEnd = Math.max(tEnd, part.t0 + part.count * dt);
    return { tStart: table.tMin, tEnd };
  }
  return { tStart: table.tMin, tEnd: table.tMax + table.P * dt };
}

/**
 * Where each segment lands in the overlay (index shift[s] + j, time tMin + index*dt) and how
 * fine the overlay's first level is: `base` = 0 keeps one [min, max] pair per index, else pairs
 * over blocks of factor^base indices, so at most `maxPairs` pairs are held.
 * @param {SegmentTable} table
 * @param {number} dt
 * @param {{factor?: number, maxPairs?: number, valueBytes?: number, withShifts?: boolean}} [o]
 * @returns {{shifts: Float64Array|null, length: number, base: number, factor: number}}
 */
export function overlayLayout(table, dt, o = {}) {
  const factor = o.factor ?? LOD_FACTOR;
  const maxPairs = o.maxPairs ?? OVERLAY_PAIRS * 2 / (o.valueBytes ?? 2);
  const shifts = o.withShifts === false ? null : new Float64Array(table.S);
  let length = 0;
  for (let s = 0; s < table.S; s++) {
    const start = table.starts?.[s] ?? table.parts?.[s]?.t0;
    const shift = dt > 0 ? Math.round((start - table.tMin) / dt) : 0;
    if (shifts) shifts[s] = shift;
    const end = shift + (table.parts?.[s]?.count ?? 0);
    if (end > length) length = end;
  }
  if (!table.parts) length += table.P;
  let base = 0;
  while (pairCount(length, base, factor) > maxPairs) base++;
  return { shifts, length, base, factor };
}

/**
 * Bytes of the overlay of `layout` (overlayLayout) as overlayPyramid keeps it, its level `base`
 * and every level above, counted up to one pair like lod.js pyramidBytes: an upper bound that
 * trace-store.js reserves before the trace is read.
 */
export function overlayBytes(layout, valueBytes = 2) {
  const { length, base, factor } = layout;
  return (base === 0 ? 2 * valueBytes * length : 0) + pyramidBytes(length, Math.max(1, base), factor, valueBytes);
}

/** Streams a sequence trace's samples into its overlay (min/max per overlay index or block). */
export class OverlayBuilder {
  /**
   * @param {SegmentTable} table
   * @param {ReturnType<typeof overlayLayout>} layout
   * @param {typeof Int16Array|typeof Float32Array|typeof Float64Array} [ArrayType=Int16Array]
   */
  constructor(table, layout, ArrayType = Int16Array) {
    this.table = table;
    const last = table.parts?.[table.S - 1];
    this.count = last ? last.first + last.count : table.S * table.P;
    this.layout = layout;
    this.block = layout.factor ** layout.base;
    this.next = 0;
    this.segment = 0;
    this.pairs = new ArrayType(2 * pairCount(layout.length, layout.base, layout.factor));
    const emptyMin = ArrayType === Int16Array ? 32767 : Infinity;
    const emptyMax = ArrayType === Int16Array ? -32768 : -Infinity;
    for (let q = 0; q < this.pairs.length; q += 2) { this.pairs[q] = emptyMin; this.pairs[q + 1] = emptyMax; }
  }

  /** Feed the next chunk starting at global index `firstIndex`. */
  push(samples, firstIndex) {
    if (firstIndex !== this.next) throw new Error(`Overlay: expected sample ${this.next}, got ${firstIndex}`);
    if (firstIndex + samples.length > this.count) throw new Error(`Overlay: more than ${this.count} samples`);
    const { table: { P, parts }, pairs, block } = this;
    const { shifts } = this.layout;
    for (let i = 0; i < samples.length;) {
      const s = this.segment;
      const length = parts?.[s].count ?? P;
      const j = firstIndex + i - (parts?.[s].first ?? s * P);
      const take = Math.min(length - j, samples.length - i);
      const at = shifts[s] + j;
      if (block === 1) {
        for (let k = 0; k < take; k++) {
          const v = samples[i + k], q = 2 * (at + k);
          if (v < pairs[q]) pairs[q] = v;
          if (v > pairs[q + 1]) pairs[q + 1] = v;
        }
      } else {
        for (let k = 0; k < take; k++) {
          const v = samples[i + k], q = 2 * Math.floor((at + k) / block);
          if (v < pairs[q]) pairs[q] = v;
          if (v > pairs[q + 1]) pairs[q + 1] = v;
        }
      }
      i += take;
      if (j + take === length) this.segment++;
    }
    this.next = firstIndex + samples.length;
  }

  /** The overlay once every sample arrived: {length, base, factor, pairs}. */
  finish() {
    if (this.next !== this.count) throw new Error(`Overlay: got ${this.next} of ${this.count} samples`);
    const { length, base, factor } = this.layout;
    return { length, base, factor, pairs: this.pairs };
  }
}

/**
 * Min/max pyramid of an overlay, in the shape of PyramidBuilder.result() for count = length
 * (chooseLevel and columnEnvelope of lod.js work on it). Level `base` is the overlay itself;
 * level 0 (one pair per index, block 1) is kept when base = 0. Higher levels reduce the one below.
 * @param {ReturnType<OverlayBuilder['finish']>} overlay
 * @param {{topPairs?: number}} [o]
 */
export function overlayPyramid(overlay, o = {}) {
  const { length: count, base, factor, pairs } = overlay;
  const ArrayType = pairType(pairs);
  const emptyMin = ArrayType === Int16Array ? 32767 : Infinity;
  const emptyMax = ArrayType === Int16Array ? -32768 : -Infinity;
  const topPairs = o.topPairs ?? 1024;
  let levelCount = 1;
  while (pairCount(count, levelCount, factor) > topPairs) levelCount++;
  levelCount = Math.max(levelCount, base);
  const levels = [];
  levels[base] = pairs;
  for (let k = base + 1; k <= levelCount; k++) {
    const below = levels[k - 1];
    const n = pairCount(count, k, factor);
    const level = new ArrayType(2 * n);
    const belowPairs = below.length / 2;
    for (let p = 0; p < n; p++) {
      let mn = emptyMin, mx = emptyMax;
      const end = Math.min(belowPairs, (p + 1) * factor);
      for (let c = p * factor; c < end; c++) {
        if (below[2 * c] < mn) mn = below[2 * c];
        if (below[2 * c + 1] > mx) mx = below[2 * c + 1];
      }
      level[2 * p] = mn;
      level[2 * p + 1] = mx;
    }
    levels[k] = level;
  }
  return { count, factor, keepFrom: base, levelCount, levels };
}

/**
 * Segments visible in [view.tStart, view.tEnd), in acquisition order: iA/iB fractional global
 * indices clamped to the segment, xA/xB their positions as fractions of the window. With more
 * than `maxSegments` visible, the first `maxSegments` and truncated: true.
 * @param {SegmentTable} table
 * @param {number} dt
 * @param {{tStart: number, tEnd: number}} view
 * @param {number} [maxSegments=Infinity]
 * @returns {{ranges: {s: number, iA: number, iB: number, xA: number, xB: number}[], truncated: boolean}}
 */
export function segmentRanges(table, dt, view, maxSegments = Infinity) {
  const { S, P, starts, parts } = table;
  const { tStart, tEnd } = view;
  const span = tEnd - tStart;
  const ranges = [];
  if (!(span > 0) || !(dt > 0)) return { ranges, truncated: false };
  for (let s = 0; s < S; s++) {
    const start = starts[s];
    const count = parts?.[s].count ?? P;
    const duration = count * dt;
    const a = Math.max(start, tStart);
    const b = Math.min(start + duration, tEnd);
    if (!(a < b)) continue;
    if (ranges.length >= maxSegments) return { ranges, truncated: true };
    const first = parts?.[s].first ?? s * P;
    ranges.push({
      s,
      iA: first + Math.min(count, (a - start) / dt),
      iB: first + Math.min(count, (b - start) / dt),
      xA: (a - tStart) / span,
      xB: (b - tStart) / span,
    });
  }
  return { ranges, truncated: false };
}

/**
 * Global index of the sample nearest to time t in the first segment (acquisition order) whose
 * points reach t, or -1. The rule of the single-sweep read-out: round, then check the range.
 */
export function segmentIndexAt(table, dt, t) {
  const { S, P, starts, parts } = table;
  for (let s = 0; s < S; s++) {
    const j = Math.round((t - starts[s]) / dt);
    if (j >= 0 && j < (parts?.[s].count ?? P)) return (parts?.[s].first ?? s * P) + j;
  }
  return -1;
}

/**
 * Raw tiles of `tile` samples read to draw `ranges` (segmentRanges) as polylines, with the one
 * extra sample at each edge that view.js reads; a tile shared by neighbouring segments counts once.
 * @param {{s: number, iA: number, iB: number}[]} ranges  In acquisition order.
 * @param {number|null} P  Points per segment; null (unequal segments): the edge samples are not
 *        clipped to the segment, which may count one tile more than is read.
 * @param {number} tile   Samples per tile.
 */
export function rawTileCount(ranges, P, tile) {
  const equal = Number.isSafeInteger(P) && P > 0;
  let count = 0, last = -1;
  for (const { s, iA, iB } of ranges) {
    const a = Math.max(equal ? s * P : 0, Math.floor(iA) - 1);
    const b = equal ? Math.min((s + 1) * P, Math.ceil(iB) + 1) : Math.ceil(iB) + 1;
    if (b <= a) continue;
    const first = Math.max(Math.floor(a / tile), last + 1), end = Math.floor((b - 1) / tile);
    if (end >= first) { count += end - first + 1; last = end; }
  }
  return count;
}

/** Whether samples [start, end) of a trace lie in one segment (always true for a single sweep). */
export function withinOneSegment(table, start, end) {
  if (!table?.sequence) return true;
  if (!(end > start)) return false;
  const { parts } = table;
  if (!parts) return Math.floor(start / table.P) === Math.floor((end - 1) / table.P);
  // Packed parts (computedSegmentTable): the last one starting at or before `start`.
  let lo = 0, hi = parts.length - 1;
  while (lo < hi) {
    const mid = lo + Math.ceil((hi - lo) / 2);
    if (parts[mid].first <= start) lo = mid;
    else hi = mid - 1;
  }
  const part = parts[lo];
  return start >= part.first && end <= part.first + part.count;
}
