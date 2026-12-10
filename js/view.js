// Draw one trace into one pane for a given time window. Connects the trace data (raw codes +
// LOD pyramid, each trace with its own dt and t0) to the GPU renderer in plot.js.

import { chooseLevel, columnEnvelope } from './lod.js';
import { overlayWindow, rawTileCount, segmentIndexAt, segmentRanges } from './segments.js';
import { withUnit } from './format.js';

/**
 * @typedef {Object} TraceData
 * @property {number} count        Number of samples.
 * @property {number} dt           Sample interval (s).
 * @property {number} t0           Time of sample 0 (s).
 * @property {number} gain
 * @property {number} offset       value = gain*raw - offset
 * @property {Object} pyramid      From lod.js (buildPyramid / PyramidBuilder.result()).
 * @property {(start: number, end: number) => (Int8Array|Int16Array|null)} rawRange
 *           Raw samples [start, end) if resident, else null (the finest kept level is drawn instead).
 * @property {{size: number, limit: number}|null} [rawTiles]  Not resident: raw is read in tiles
 *           of `size` samples, at most `limit` tiles per frame (trace-store.js).
 * @property {import('./segments.js').SegmentTable|null} [segments]  Sequence traces: segment starts.
 * @property {Object|null} [overlay]  Sequence traces: min/max pyramid of all segments overlaid
 *           (segments.js overlayPyramid; index p at segments.tMin + p*dt).
 */

/** Samples per column below which raw samples are drawn. */
const RAW_LIMIT = 16;
/**
 * Most visible segments of a sequence trace drawn one by one. With more, the overlay is drawn:
 * one band from the lowest to the highest segment at each time (like a persistence display).
 */
const MAX_SEGMENTS = 64;

let envScratch = new Int16Array(4096);
let xsScratch = new Float32Array(4096);

/**
 * Draw `trace` in `rect` for the time window [tStart, tEnd).
 * @param {ReturnType<import('./plot.js').createPlotRenderer>} renderer
 * @param {{x:number,y:number,w:number,h:number}} rect
 * @param {TraceData} trace
 * @param {{tStart:number, tEnd:number}} view
 * @param {{center:number, perDiv:number}} vertical  Pane vertical scale for this trace.
 * @param {number[]} color
 * @param {{width:number, mode:'line'|'dots'}} [style]  line width and mode (line-style.js
 *        lineStyleOf); omitted: the 1 px line
 */
export function drawTrace(renderer, rect, trace, view, vertical, color, style) {
  const span = view.tEnd - view.tStart;
  if (!(span > 0) || trace.count === 0) return;
  const scale = { gain: trace.gain, offset: trace.offset, center: vertical.center, perDiv: vertical.perDiv };
  const sq = trace.segments;
  if (sq?.sequence) {
    // Sequence: all segments on one trigger-relative axis (MAUI Overlay), segment s from its own
    // start, never joined to the next one.
    const { ranges, truncated } = segmentRanges(sq, trace.dt, view, MAX_SEGMENTS);
    if (truncated && trace.overlay) {
      drawRecord(renderer, rect, view, scale, color, style, trace.overlay, null, sq.tMin, trace.dt, 0, trace.overlay.count);
    } else {
      // Not resident: if the visible segments need more raw tiles than the cache may spend on one
      // trace, draw them from the pyramid (finest kept level) instead of refetching evicted tiles.
      const tiles = trace.rawTiles;
      const rawRange = tiles && rawTileCount(ranges, sq.P, tiles.size) > tiles.limit ? null : trace.rawRange;
      for (const { s } of ranges) {
        drawRecord(renderer, rect, view, scale, color, style, trace.pyramid, rawRange, sq.starts[s], trace.dt, s * sq.P, (s + 1) * sq.P);
      }
    }
    return;
  }
  drawRecord(renderer, rect, view, scale, color, style, trace.pyramid, trace.rawRange, trace.t0, trace.dt, 0, trace.count);
}

/**
 * Draw samples [lo, hi) of `pyr`/`rawRange`, sample i at t0 + (i - lo)*dt: a raw polyline when
 * zoomed in and `rawRange` has the samples, else a column envelope from `pyr` (its finest kept
 * level when raw is missing). For a segment of a longer record (lo > 0 or hi < pyr.count) only
 * pyramid blocks inside [lo, hi) are read, so no column shows a neighbouring segment's values;
 * the at most one block left out at each end is less than half a column. Raw missing (tiles
 * loading, or over the tile limit), the finest kept level has blocks of 8 or 64 samples: up to
 * one such block is left out at each segment end, and a segment holding no whole block is drawn
 * from the blocks it touches (these may include a neighbour's samples) rather than not at all.
 */
function drawRecord(renderer, rect, view, scale, color, style, pyr, rawRange, t0, dt, lo, hi) {
  const span = view.tEnd - view.tStart;
  // Visible sample range (fractional), clamped to the record.
  let iA = Math.max(lo, lo + (view.tStart - t0) / dt);
  let iB = Math.min(hi, lo + (view.tEnd - t0) / dt);
  if (iB <= iA) return;
  const tA = t0 - lo * dt - view.tStart;      // x of sample i is (tA + i*dt) / span
  const totalCols = renderer.paneColumns(rect);
  let cols = Math.max(1, Math.round(totalCols * (iB - iA) * dt / span));
  const perCol = (iB - iA) / cols;
  const inner = lo > 0 || hi < pyr.count;
  let level = chooseLevel(pyr, inner ? Math.min(perCol, (hi - lo) / 4) : perCol);
  let fallback = false;
  if (level === 0 || perCol < RAW_LIMIT) {
    // Raw drawing: include one sample beyond each edge so the line reaches the pane border.
    const s = Math.max(lo, Math.floor(iA) - 1);
    const e = Math.min(hi, Math.ceil(iB) + 1);
    const raw = rawRange ? rawRange(s, e) : null;
    if (raw) {
      const n = e - s;
      if (xsScratch.length < n) xsScratch = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) xsScratch[i] = (tA + (s + i) * dt) / span;
      renderer.drawRaw(rect, xsScratch, raw, n, scale, color, style);
      return;
    }
    // Raw not resident: fall back to the finest kept pyramid level (an overlay may keep level 0).
    fallback = true;
    level = -1;
    for (let k = 0; k <= pyr.levelCount; k++) if (pyr.levels[k]) { level = k; break; }
    if (level < 0) return;
  }
  if (inner) {
    const block = pyr.factor ** level;
    const a = Math.max(iA, Math.ceil(lo / block) * block);
    const b = Math.min(iB, Math.floor(hi / block) * block);
    if (b > a) { iA = a; iB = b; } else if (!fallback) return;
    cols = Math.max(1, Math.round(totalCols * (iB - iA) * dt / span));
  }
  if (envScratch.length < 2 * cols) envScratch = new Int16Array(4 * cols);
  columnEnvelope(pyr, level, iA, iB, cols, envScratch);
  renderer.drawEnvelope(rect, envScratch, cols, scale, color, (tA + iA * dt) / span, (tA + iB * dt) / span, style);
}

/** Time window that shows the whole trace (a sequence: all segments overlaid). */
export function traceExtent(trace) {
  if (trace.segments?.sequence) return overlayWindow(trace.segments, trace.dt);
  return { tStart: trace.t0, tEnd: trace.t0 + trace.count * trace.dt };
}

/**
 * Global index of the sample shown at `time` (value read-out, label snapping), or -1. A sequence
 * trace answers with the first segment, in acquisition order, that has a point there.
 */
export function sampleIndexAt(trace, time) {
  if (trace.segments?.sequence) return segmentIndexAt(trace.segments, trace.dt, time);
  const i = Math.round((time - trace.t0) / trace.dt);
  return i >= 0 && i < trace.count ? i : -1;
}

/** Format a per-division value like MAUI: "400 ns/div", "100 V/div" (narrow gap, format.js). */
export function formatPerDiv(value, unit) {
  const prefixes = [[1e-15, 'f'], [1e-12, 'p'], [1e-9, 'n'], [1e-6, 'µ'], [1e-3, 'm'], [1, ''], [1e3, 'k'], [1e6, 'M'], [1e9, 'G']];
  const u = unit === 'S' ? 's' : unit;
  if (!(value > 0)) return withUnit('0', `${u}/div`);
  let best = prefixes[5];
  for (const p of prefixes) if (value >= p[0] * 0.9999999) best = p;
  const scaled = value / best[0];
  const text = Number(scaled.toPrecision(3)).toString();
  return withUnit(text, `${best[1]}${u}/div`);
}
