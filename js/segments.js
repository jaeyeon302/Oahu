// Sequence (segmented) traces: drawing math. DOM-free.
//
// A sequence trace holds S segments of P points, one after another (global index i = s*P + j).
// Point j of segment s is at TRIGGER_OFFSET[s] + j*dt (timeAt() in trc.js). The screen shows all
// segments on one trigger-relative time axis, like MAUI's Overlay display:
// - zoomed out, one min/max "overlay" over all segments, built while the trace is read: segment s
//   lands at overlay index shift[s] + j, shift[s] = round((start[s] - first start) / dt), so every
//   point is within half a sample of its time and drawing costs the pane width, not S or P;
// - zoomed in with few segments visible, each visible segment as its own raw polyline (exact).

import { LOD_FACTOR, pairCount, pyramidBytes } from './lod.js';

/** Most [min, max] pairs kept at the overlay's finest level (16 MB); coarser blocks beyond. */
export const OVERLAY_PAIRS = 1 << 22;

/**
 * @typedef {Object} SegmentTable
 * @property {number} S           Segments.
 * @property {number} P           Points per segment.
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

/** Default time window of a sequence trace: from the earliest start to the end of the latest segment. */
export function overlayWindow(table, dt) {
  return { tStart: table.tMin, tEnd: table.tMax + table.P * dt };
}

/**
 * Where each segment lands in the overlay (index shift[s] + j, time tMin + index*dt) and how
 * fine the overlay's first level is: `base` = 0 keeps one [min, max] pair per index, else pairs
 * over blocks of factor^base indices, so at most `maxPairs` pairs are held.
 * @param {SegmentTable} table
 * @param {number} dt
 * @param {{factor?: number, maxPairs?: number}} [o]
 * @returns {{shifts: Float64Array, length: number, base: number, factor: number}}
 */
export function overlayLayout(table, dt, o = {}) {
  const factor = o.factor ?? LOD_FACTOR;
  const maxPairs = o.maxPairs ?? OVERLAY_PAIRS;
  const shifts = new Float64Array(table.S);
  let last = 0;
  if (dt > 0) {
    for (let s = 0; s < table.S; s++) {
      shifts[s] = Math.round((table.starts[s] - table.tMin) / dt);
      if (shifts[s] > last) last = shifts[s];
    }
  }
  const length = table.P + last;
  let base = 0;
  while (pairCount(length, base, factor) > maxPairs) base++;
  return { shifts, length, base, factor };
}

/**
 * Bytes of the overlay of `layout` (overlayLayout) as overlayPyramid keeps it, its level `base`
 * and every level above, counted up to one pair like lod.js pyramidBytes: an upper bound that
 * trace-store.js reserves before the trace is read.
 */
export function overlayBytes(layout) {
  const { length, base, factor } = layout;
  return (base === 0 ? 4 * length : 0) + pyramidBytes(length, Math.max(1, base), factor);
}

/** Streams a sequence trace's codes into its overlay (min/max per overlay index or block). */
export class OverlayBuilder {
  /**
   * @param {SegmentTable} table
   * @param {ReturnType<typeof overlayLayout>} layout
   */
  constructor(table, layout) {
    this.P = table.P;
    this.count = table.S * table.P;
    this.layout = layout;
    this.block = layout.factor ** layout.base;
    this.next = 0;
    this.pairs = new Int16Array(2 * pairCount(layout.length, layout.base, layout.factor));
    for (let q = 0; q < this.pairs.length; q += 2) { this.pairs[q] = 32767; this.pairs[q + 1] = -32768; }
  }

  /** Feed the next chunk (Int8Array/Int16Array) starting at global index `firstIndex`. */
  push(codes, firstIndex) {
    if (firstIndex !== this.next) throw new Error(`Overlay: expected sample ${this.next}, got ${firstIndex}`);
    if (firstIndex + codes.length > this.count) throw new Error(`Overlay: more than ${this.count} samples`);
    const { P, pairs, block } = this;
    const { shifts } = this.layout;
    let s = Math.floor(firstIndex / P);
    let j = firstIndex - s * P;
    for (let i = 0; i < codes.length; s++, j = 0) {
      const take = Math.min(P - j, codes.length - i);
      const at = shifts[s] + j;
      if (block === 1) {
        for (let k = 0; k < take; k++) {
          const v = codes[i + k], q = 2 * (at + k);
          if (v < pairs[q]) pairs[q] = v;
          if (v > pairs[q + 1]) pairs[q + 1] = v;
        }
      } else {
        for (let k = 0; k < take; k++) {
          const v = codes[i + k], q = 2 * Math.floor((at + k) / block);
          if (v < pairs[q]) pairs[q] = v;
          if (v > pairs[q + 1]) pairs[q + 1] = v;
        }
      }
      i += take;
    }
    this.next = firstIndex + codes.length;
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
  const topPairs = o.topPairs ?? 1024;
  let levelCount = 1;
  while (pairCount(count, levelCount, factor) > topPairs) levelCount++;
  levelCount = Math.max(levelCount, base);
  const levels = [];
  levels[base] = pairs;
  for (let k = base + 1; k <= levelCount; k++) {
    const below = levels[k - 1];
    const n = pairCount(count, k, factor);
    const level = new Int16Array(2 * n);
    const belowPairs = below.length / 2;
    for (let p = 0; p < n; p++) {
      let mn = 32767, mx = -32768;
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
  const { S, P, starts } = table;
  const { tStart, tEnd } = view;
  const span = tEnd - tStart;
  const duration = P * dt;
  const ranges = [];
  if (!(span > 0) || !(duration > 0)) return { ranges, truncated: false };
  for (let s = 0; s < S; s++) {
    const start = starts[s];
    const a = Math.max(start, tStart);
    const b = Math.min(start + duration, tEnd);
    if (!(a < b)) continue;
    if (ranges.length >= maxSegments) return { ranges, truncated: true };
    const first = s * P;
    ranges.push({
      s,
      iA: first + Math.min(P, (a - start) / dt),
      iB: first + Math.min(P, (b - start) / dt),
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
  const { S, P, starts } = table;
  for (let s = 0; s < S; s++) {
    const j = Math.round((t - starts[s]) / dt);
    if (j >= 0 && j < P) return s * P + j;
  }
  return -1;
}

/**
 * Raw tiles of `tile` samples read to draw `ranges` (segmentRanges) as polylines, with the one
 * extra sample at each edge that view.js reads; a tile shared by neighbouring segments counts once.
 * @param {{s: number, iA: number, iB: number}[]} ranges  In acquisition order.
 * @param {number} P      Points per segment.
 * @param {number} tile   Samples per tile.
 */
export function rawTileCount(ranges, P, tile) {
  let count = 0, last = -1;
  for (const { s, iA, iB } of ranges) {
    const a = Math.max(s * P, Math.floor(iA) - 1);
    const b = Math.min((s + 1) * P, Math.ceil(iB) + 1);
    if (b <= a) continue;
    const first = Math.max(Math.floor(a / tile), last + 1), end = Math.floor((b - 1) / tile);
    if (end >= first) { count += end - first + 1; last = end; }
  }
  return count;
}

/** Whether samples [start, end) of a trace lie in one segment (always true for a single sweep). */
export function withinOneSegment(table, start, end) {
  if (!table?.sequence) return true;
  return end > start && Math.floor(start / table.P) === Math.floor((end - 1) / table.P);
}
