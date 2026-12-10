// Pane layouts and the initial view of a notebook. DOM-free.
//
// MAUI stores the screen split as Display.GridMode and puts each trace on a grid with
// <trace>.UseGrid = "YT1".."YTn" (or "NotOnGrid"). Grids are numbered in reading order.

/** MAUI grid modes as {rows, cols}. Verified on screen dumps: Quattro = 2x2, Quad = 4 stacked. */
const GRID_MODES = {
  single: { rows: 1, cols: 1 },
  dual: { rows: 2, cols: 1 },
  triple: { rows: 3, cols: 1 },
  triplex: { rows: 3, cols: 1 },
  quad: { rows: 4, cols: 1 },
  hex: { rows: 6, cols: 1 },     // assumption: 6 stacked (no sample yet)
  octal: { rows: 8, cols: 1 },
  tandem: { rows: 1, cols: 2 },  // assumption: 2 side by side (no sample yet)
  quattro: { rows: 2, cols: 2 },
  twelve: { rows: 6, cols: 2 },  // assumption (no sample yet)
  sixteen: { rows: 8, cols: 2 }, // assumption (no sample yet)
  twenty: { rows: 10, cols: 2 }, // assumption (no sample yet)
};

/** Oahu layout presets offered in the UI, named rows x cols. */
export const LAYOUT_PRESETS = ['1x1', '2x1', '3x1', '4x1', '8x1', '2x2', '2x3', '4x2', '4x4'];

/** "4x2" -> {rows: 4, cols: 2}. */
export function parsePreset(name) {
  const m = /^(\d+)x(\d+)$/.exec(name);
  if (!m) throw new Error(`unknown layout preset "${name}"`);
  return { rows: Number(m[1]), cols: Number(m[2]) };
}

/**
 * Grid shape for a MAUI GridMode. "Auto" (and unknown modes) use one grid per distinct UseGrid
 * value, stacked. XY modes are mapped to their YT part for now (XY panes come later).
 */
export function gridForMode(mode, usedGrids = 1) {
  const key = String(mode || '').toLowerCase().replace(/^xy/, '');
  if (GRID_MODES[key]) return { ...GRID_MODES[key] };
  return { rows: Math.max(1, Math.min(8, usedGrids)), cols: 1 };
}

/** "YT3" -> 2 (zero-based pane index); anything else -> -1 (not on a grid). */
export function gridIndex(useGrid) {
  const m = /^YT(\d+)$/i.exec(String(useGrid || ''));
  return m ? Number(m[1]) - 1 : -1;
}

/**
 * Pane rectangles (CSS px) filling `width` x `height` in reading order.
 * @param {{rows:number, cols:number}} grid
 * @param {number} width
 * @param {number} height
 * @param {{gap?: number, labelHeight?: number}} [o]  labelHeight is reserved under each pane.
 */
export function paneRects(grid, width, height, o = {}) {
  const gap = o.gap ?? 8;
  const label = o.labelHeight ?? 18;
  const pw = (width - gap * (grid.cols + 1)) / grid.cols;
  const ph = (height - gap * (grid.rows + 1)) / grid.rows;
  const rects = [];
  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      rects.push({ x: gap + c * (pw + gap), y: gap + r * (ph + gap), w: Math.max(1, pw), h: Math.max(1, ph - label) });
    }
  }
  return rects;
}

/**
 * Move traces into a new grid: traces keep their pane when it still exists, otherwise they go
 * to the last pane (plan rule: when panes disappear, leftovers gather in the last one).
 * @param {Object<string, number>} paneOf  trace name -> pane index
 * @param {number} paneCount
 */
export function reassignPanes(paneOf, paneCount) {
  const out = {};
  for (const [name, p] of Object.entries(paneOf)) out[name] = p < 0 ? p : Math.min(p, paneCount - 1);
  return out;
}

/**
 * Time window shown by MAUI: 10 divisions of HorScale, starting HorOffsetOrigin divisions left
 * of the trigger, shifted by HorOffset (all from Setup.lss).
 */
export function lssTimeWindow(values) {
  const get = (k) => values[`XStreamDSO.Acquisition.Horizontal.${k}`];
  const scale = Number(get('HorScale'));
  if (!(scale > 0)) return null;
  const origin = Number(get('HorOffsetOrigin') ?? 5);
  const offset = Number(get('HorOffset') ?? 0);
  const tStart = -origin * scale - offset;
  return { tStart, tEnd: tStart + 10 * scale, perDiv: scale };
}

/**
 * Vertical frame of a trace from its WAVEDESC: MAX_VALUE/MIN_VALUE are the raw codes at the top
 * and bottom grid edges, so the frame is exactly what the scope showed at acquisition time.
 */
export function headerVerticalFrame(trace) {
  const max = Number(trace.header?.MAX_VALUE), min = Number(trace.header?.MIN_VALUE);
  if (!(max > min)) return null;
  const top = trace.gain * max - trace.offset;
  const bottom = trace.gain * min - trace.offset;
  return { center: (top + bottom) / 2, perDiv: Math.abs(top - bottom) / 8 };
}

/** Symmetric frame around the data range (last resort), using raw min/max codes. */
export function autoVerticalFrame(gain, offset, rawMin, rawMax) {
  const a = gain * rawMin - offset, b = gain * rawMax - offset;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const span = hi - lo || Math.abs(hi) || 1;
  return { center: (hi + lo) / 2, perDiv: niceStep((span * 1.1) / 8) };
}

/** Round up to 1, 2, 5 x 10^n. */
export function niceStep(v) {
  if (!(v > 0)) return 1;
  const e = Math.floor(Math.log10(v));
  const f = v / 10 ** e;
  const n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return n * 10 ** e;
}

/**
 * Initial view of a notebook, reproducing the scope screen as far as Setup.lss allows.
 * @param {import('./types.js').LssSetup|null} lss
 * @param {string[]} traceNames  traces present in the notebook, natural order
 * @returns {{grid:{rows:number, cols:number}, gridMode:string, paneOf:Object<string,number>,
 *            visible:Object<string,boolean>, labels:Object<string,string>,
 *            channelFrame:Object<string,{center:number, perDiv:number}>, time:{tStart:number,tEnd:number,perDiv:number}|null}}
 */
export function initialView(lss, traceNames) {
  const traces = lss?.traces ?? {};
  const paneOf = {};
  const visible = {};
  const labels = {};
  const channelFrame = {};
  const used = new Set();
  for (const name of traceNames) {
    const t = traces[name];
    const idx = t ? gridIndex(t.useGrid) : -1;
    // Without Setup.lss information, show the trace on the first pane.
    visible[name] = t ? !!t.view && idx >= 0 : true;
    paneOf[name] = idx >= 0 ? idx : 0;
    if (visible[name]) used.add(paneOf[name]);
    if (t?.label && t.viewLabels) labels[name] = t.label;
    // Channels carry the on-screen V/div and offset in Setup.lss (screen centre = -VerOffset).
    if (t && /^C\d+$/.test(name) && t.verScale > 0) {
      channelFrame[name] = { center: -(t.verOffset ?? 0), perDiv: t.verScale };
    }
  }
  const mode = lss?.gridMode || 'Auto';
  const grid = gridForMode(mode, used.size || 1);
  const count = grid.rows * grid.cols;
  for (const name of traceNames) if (paneOf[name] >= count) paneOf[name] = count - 1;
  return {
    grid,
    gridMode: mode,
    paneOf,
    visible,
    labels,
    channelFrame,
    time: lss ? lssTimeWindow(lss.values) : null,
  };
}
