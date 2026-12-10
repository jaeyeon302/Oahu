// Draw one trace into one pane for a given time window. Connects the trace data (raw codes +
// LOD pyramid, each trace with its own dt and t0) to the GPU renderer in plot.js.

import { chooseLevel, columnEnvelope } from './lod.js';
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
 */

/** Samples per column below which raw samples are drawn. */
const RAW_LIMIT = 16;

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
 */
export function drawTrace(renderer, rect, trace, view, vertical, color) {
  const span = view.tEnd - view.tStart;
  if (!(span > 0) || trace.count === 0) return;
  // Visible sample range (fractional), clamped to the record.
  const iA = Math.max(0, (view.tStart - trace.t0) / trace.dt);
  const iB = Math.min(trace.count, (view.tEnd - trace.t0) / trace.dt);
  if (iB <= iA) return;
  const xA = (trace.t0 + iA * trace.dt - view.tStart) / span;
  const xB = (trace.t0 + iB * trace.dt - view.tStart) / span;
  const totalCols = renderer.paneColumns(rect);
  const cols = Math.max(1, Math.round(totalCols * (xB - xA)));
  const perCol = (iB - iA) / cols;
  const scale = { gain: trace.gain, offset: trace.offset, center: vertical.center, perDiv: vertical.perDiv };

  let level = chooseLevel(trace.pyramid, perCol);
  if (level === 0 || perCol < RAW_LIMIT) {
    // Raw drawing: include one sample beyond each edge so the line reaches the pane border.
    const s = Math.max(0, Math.floor(iA) - 1);
    const e = Math.min(trace.count, Math.ceil(iB) + 1);
    const raw = trace.rawRange(s, e);
    if (raw) {
      const n = e - s;
      if (xsScratch.length < n) xsScratch = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) xsScratch[i] = (trace.t0 + (s + i) * trace.dt - view.tStart) / span;
      renderer.drawRaw(rect, xsScratch, raw, n, scale, color);
      return;
    }
    // Raw not resident: fall back to the finest kept pyramid level.
    level = 0;
    for (let k = 1; k <= trace.pyramid.levelCount; k++) if (trace.pyramid.levels[k]) { level = k; break; }
    if (level === 0) return;
  }
  if (envScratch.length < 2 * cols) envScratch = new Int16Array(4 * cols);
  columnEnvelope(trace.pyramid, level, iA, iB, cols, envScratch);
  renderer.drawEnvelope(rect, envScratch, cols, scale, color, xA, xB);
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
