// Pane layouts and the initial view of a notebook. DOM-free.
//
// MAUI stores the screen split as Display.GridMode and puts each trace on a grid with
// <trace>.UseGrid = "YT1".."YTn" (or "NotOnGrid"). Grids are numbered in reading order, except in
// the modes listed in COLUMN_MAJOR, where MAUI numbers them column by column. Oahu's own pane
// indices are always in reading order; initialView maps YT numbers onto them.

/**
 * MAUI grid modes as {rows, cols}. Verified on screen dumps: Quattro = 2x2, Quad = 4 stacked,
 * Twelve = 4 rows x 3 columns numbered column by column (YT1-YT4 fill the first column top to bottom).
 */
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
  twelve: { rows: 4, cols: 3 },
  sixteen: { rows: 8, cols: 2 }, // assumption (no sample yet)
  twenty: { rows: 10, cols: 2 }, // assumption (no sample yet)
};

/** Grid modes whose YT numbers run down each column first (verified: Twelve). */
const COLUMN_MAJOR = new Set(['twelve']);

/**
 * Oahu pane index (reading order) for a zero-based MAUI grid number in `mode`.
 * @param {string} mode  Display.GridMode
 * @param {{rows:number, cols:number}} grid  gridForMode(mode, ...)
 * @param {number} index  gridIndex(useGrid)
 */
export function paneForGrid(mode, grid, index) {
  const key = String(mode || '').toLowerCase().replace(/^xy/, '');
  if (index < 0 || !COLUMN_MAJOR.has(key)) return index;
  const col = Math.floor(index / grid.rows);
  const row = index % grid.rows;
  return col < grid.cols ? row * grid.cols + col : index;
}

/** Oahu layout presets offered in the UI, named rows x cols. */
export const LAYOUT_PRESETS = ['1x1', '1x2', '1x3', '1x4', '2x1', '3x1', '4x1', '8x1', '2x2', '2x3', '4x2', '4x4'];

/**
 * Value of the Layout menu for the scope's grid: `current` when it already stands for this grid
 * ("original" = the scope's own grid `initialGrid`), else "original" for the scope's own grid,
 * else "RxC" (a preset name, or a grid from an LNB session that no preset has).
 */
export function layoutChoice(grid, initialGrid, current) {
  const name = `${grid.rows}x${grid.cols}`;
  const isInitial = Boolean(initialGrid) && initialGrid.rows === grid.rows && initialGrid.cols === grid.cols;
  if (current === 'original' ? isInitial : current === name) return current;
  return isInitial ? 'original' : name;
}

/** "4x2" -> {rows: 4, cols: 2}. */
export function parsePreset(name) {
  const m = /^(\d+)x(\d+)$/.exec(name);
  if (!m) throw new Error(`unknown layout preset "${name}"`);
  return { rows: Number(m[1]), cols: Number(m[2]) };
}

/**
 * Grid shape for a MAUI GridMode. "Auto" (and unknown modes) use one grid per distinct UseGrid
 * value, stacked. XY modes are mapped to their YT part: which Setup.lss keys name the X and Y
 * traces is not known (panes.js TODO(GridMode XY)); the user sets XY panes up with "Pane type".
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
  // A plain object (preset.js puts it in patches, which are plain); fromEntries keeps a trace
  // named "__proto__" as an own key. scope.js wraps it in a nameMap.
  return Object.fromEntries(Object.entries(paneOf).map(([name, p]) => [name, p < 0 ? p : Math.min(p, paneCount - 1)]));
}

/**
 * Every trace's pane as chosen for it (`chosen`: its Setup.lss pane, or where the user, a session
 * or a zoom dialog put it, see choosePanes); a trace not listed keeps its pane now. Not yet moved
 * into a grid (reassignPanes; scope.js setGrid also moves traces off an XY or 3D last pane).
 * @param {Object<string, number>} paneOf  trace name -> pane index now
 * @param {Object<string, number>} chosen
 * @returns {Object<string, number>}
 */
export function wantedPanes(paneOf, chosen) {
  // Built from entries: a trace named "__proto__" stays an own key.
  return Object.fromEntries(Object.entries(paneOf).map(([name, p]) => [name, Object.hasOwn(chosen, name) ? chosen[name] : p]));
}

/**
 * The traces pane p shows as a time pane, in the order of `names` (those turned on): in a pane of
 * the grid (`paneCount` panes) the traces in it (`paneOf`; an XY or 3D pane keeps them, not drawn,
 * until it is a time pane again); in a pane the grid does not have (a smaller layout set it aside)
 * the traces whose chosen pane it is (wantedPanes), which a layout that has the pane puts there.
 * @param {string[]} names
 * @param {Object<string, boolean>} visible
 * @param {Object<string, number>} paneOf   trace name -> pane index now
 * @param {Object<string, number>} chosen
 * @param {number} p
 * @param {number} paneCount
 * @returns {string[]}
 */
export function timePaneTraces(names, visible, paneOf, chosen, p, paneCount) {
  const panes = p < paneCount ? paneOf : wantedPanes(paneOf, chosen);
  return names.filter((name) => Object.hasOwn(visible, name) && Boolean(visible[name]) &&
    Object.hasOwn(panes, name) && panes[name] === p);
}

/**
 * The chosen panes (see wantedPanes) after a session set the panes to `paneOf` in a grid of
 * `paneCount` panes: a trace whose new pane is only its chosen pane moved into that grid
 * (reassignPanes; e.g. a session saved in a 1x1 layout) keeps its choice; any other new pane is its
 * choice. (A session that kept its chosen panes, preset.js chosenPanes, sets them after this; a
 * display preset's layout is a layout change, scope.js changeGrid, and chooses nothing.)
 * @param {Object<string, number>} chosen
 * @param {Object<string, number>} paneOf
 * @param {number} paneCount
 */
export function choosePanes(chosen, paneOf, paneCount) {
  const out = new Map(Object.entries(chosen)); // a Map: a trace named "__proto__" stays a key
  for (const [name, p] of Object.entries(paneOf)) {
    if (!Object.hasOwn(chosen, name) || reassignPanes({ [name]: chosen[name] }, paneCount)[name] !== p) out.set(name, p);
  }
  return Object.fromEntries(out);
}

/**
 * Time window shown by MAUI: 10 divisions of HorScale, starting HorOffsetOrigin divisions left
 * of the trigger, shifted by HorOffset (all from Setup.lss; property paths in any case).
 */
export function lssTimeWindow(values) {
  const prefix = 'xstreamdso.acquisition.horizontal.';
  const horizontal = new Map();
  for (const [key, value] of Object.entries(values ?? {})) {
    const folded = key.toLowerCase();
    const name = folded.slice(prefix.length);
    if (folded.startsWith(prefix) && !horizontal.has(name)) horizontal.set(name, value);
  }
  const get = (k) => horizontal.get(k.toLowerCase());
  const scale = Number(get('HorScale'));
  if (!(scale > 0)) return null;
  const origin = Number(get('HorOffsetOrigin') ?? 5);
  const offset = Number(get('HorOffset') ?? 0);
  const tStart = -origin * scale - offset;
  return { tStart, tEnd: tStart + 10 * scale, perDiv: scale };
}

/**
 * Delay MAUI's Timebase box shows for a shown time window, the inverse of lssTimeWindow:
 * HorOffset = (5 - HorOffsetOrigin) * T/div - (time at the middle of the screen), T/div = span / 10.
 * So the window a notebook opens with gives back its Setup.lss HorOffset. A delay below 1e-9 of a
 * division is 0 (rounding of the window ends). NaN without a valid window.
 * @param {{tStart:number, tEnd:number}|null} view
 * @param {number} [origin]  Setup.lss HorOffsetOrigin (divisions from the left edge to the trigger)
 */
export function horizontalDelay(view, origin = 5) {
  const span = view ? view.tEnd - view.tStart : NaN;
  if (!(span > 0 && Number.isFinite(span)) || !Number.isFinite(origin)) return NaN;
  const perDiv = span / 10;
  const delay = (5 - origin) * perDiv - (view.tStart + view.tEnd) / 2;
  return Math.abs(delay) < perDiv * 1e-9 ? 0 : delay;
}

/**
 * Time window of 10 divisions of `perDiv` seconds centred on `center` (the Timebase editor).
 * null when perDiv is not a positive finite number or center is not finite, or when the window
 * would have no width (perDiv too small for numbers that far from 0 to tell its edges apart).
 */
export function timebaseView(perDiv, center) {
  if (!(perDiv > 0 && Number.isFinite(perDiv)) || !Number.isFinite(center)) return null;
  const w = { tStart: center - 5 * perDiv, tEnd: center + 5 * perDiv };
  return w.tEnd > w.tStart ? w : null;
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

/**
 * Scale and center to copy when one trace box is dropped on another: the source's frame (its
 * current one, else the one Setup.lss gives a channel), as a new object for the target. Units may
 * differ; the numbers are copied anyway. null when there is nothing to copy (same trace, no frame).
 * @param {Object<string,{center:number, perDiv:number}>} frames     current frames by trace
 * @param {string} source
 * @param {string} target
 * @param {Object<string,{center:number, perDiv:number}>} [fallback]  e.g. initialView().channelFrame
 * @returns {{center:number, perDiv:number}|null}
 */
export function copyFrame(frames, source, target, fallback = {}) {
  if (source === target) return null;
  const own = (map, key) => (map && Object.hasOwn(map, key) ? map[key] : undefined);
  const f = own(frames, source) ?? own(fallback, source);
  if (!f || !Number.isFinite(f.center) || !(Number.isFinite(f.perDiv) && f.perDiv > 0)) return null;
  return { center: f.center, perDiv: f.perDiv };
}

/**
 * Zero-level markers of one pane (like MAUI's ground-level markers): where the value 0 of each
 * trace shown in the pane lies, with the trace's own vertical mapping (8 divisions):
 *   y = middle of the pane - (0 - center) / perDiv * (h / 8)
 * A level outside the pane is clamped to its top or bottom edge and marked as an arrow pointing
 * that way ('up' / 'down'); inside it is 'level'. Markers closer than `minGap` px to the previous
 * one (in y order) share a row of names: `slot` 0, 1, 2... says which name of the row it is, so
 * the names can be written one after another instead of on top of each other.
 * @param {{x:number, y:number, w:number, h:number}} rect
 * @param {{name:string, center:number, perDiv:number}[]} traces  in drawing order
 * @param {{minGap?: number}} [o]
 * @returns {{name:string, y:number, dir:'level'|'up'|'down', slot:number}[]}  sorted by y
 */
export function zeroLevelMarkers(rect, traces, { minGap = 12 } = {}) {
  const markers = [];
  for (const { name, center, perDiv } of traces) {
    if (!(Number.isFinite(center) && perDiv > 0 && Number.isFinite(perDiv))) continue;
    const y = rect.y + rect.h / 2 + (center / perDiv) * (rect.h / 8);
    if (!Number.isFinite(y)) continue;
    const dir = y < rect.y ? 'up' : y > rect.y + rect.h ? 'down' : 'level';
    markers.push({ name, y: dir === 'up' ? rect.y : dir === 'down' ? rect.y + rect.h : y, dir, slot: 0 });
  }
  markers.sort((a, b) => a.y - b.y); // stable: same level keeps the drawing order
  for (let i = 1; i < markers.length; i++) {
    const prev = markers[i - 1];
    if (markers[i].y - prev.y < minGap) markers[i].slot = prev.slot + 1;
  }
  return markers;
}

/** Corners a pane legend can sit in: top left, top right (the default), bottom left, bottom right. */
export const LEGEND_CORNERS = ['tl', 'tr', 'bl', 'br'];
/** Font size (px) of the pane legends: one setting for all panes. */
export const LEGEND_FONT_RANGE = { min: 8, max: 24 };
export const LEGEND_FONT_SIZE = 12;
/**
 * Whether the legends of XY panes note that their curve is decimated ("Decimated: 1 in n
 * samples"): one setting for all panes, on by default.
 */
export const DECIMATION_NOTE = true;

/** A decimation-note setting (true or false), or null. */
export function decimationNoteOf(v) {
  return typeof v === 'boolean' ? v : null;
}

/**
 * Arrangements of a pane legend's items (the time/div first, then one per trace): "1xN" one row,
 * "2xN" two rows (N/2 columns), "Nx1" one column (the default, one item per line).
 */
export const LEGEND_ARRANGEMENTS = ['1xN', '2xN', 'Nx1'];
export const LEGEND_ARRANGEMENT = 'Nx1';

/**
 * Pane legend laid out as a small table in one corner of the pane, `inset` px from the pane's
 * edges, with `pad` px around the text. The arrangement asks for R rows (1, 2 or N) and so
 * C = ceil(N / R) columns; the items fill the table row by row (row 1 left to right, then row 2).
 * Each column is as wide as its widest item, `gap` px between columns, `lineHeight` per row.
 * Never wider than the pane: when the table does not fit, R is raised (keeping the reading order)
 * until it does; one column is cut to the pane's width (the caller ends the cut items with "…").
 * Never taller than the pane: when the rows do not all fit, the last cell shown is a "…" item
 * (`more`, at least that cell). Edges are whole CSS px. null without items.
 * @param {{x:number, y:number, w:number, h:number}} rect   the pane
 * @param {number[]} widths   natural width of each item (CSS px)
 * @param {{arrangement?:string, corner?:string, lineHeight:number, pad?:number, inset?:number,
 *          gap?:number, ellipsisWidth?:number}} o
 * @returns {{x:number, y:number, w:number, h:number, rows:number, cols:number, lines:number,
 *            more:boolean, textWidth:number, colWidths:number[],
 *            cells:{item:number, x:number, y:number, w:number}[]}|null}
 *   lines: items shown; cells: where each shown item's text starts (x, top of its row y) and its
 *   column's width w; item -1 is the "…" cell.
 */
export function legendLayout(rect, widths, {
  arrangement = LEGEND_ARRANGEMENT, corner = 'tr', lineHeight, pad = 3, inset = 4, gap = 0, ellipsisWidth = 0,
}) {
  const n = widths.length;
  if (!n || !(lineHeight > 0)) return null;
  const slots = Math.max(1, Math.floor((rect.h - 2 * (inset + pad)) / lineHeight));
  const room = Math.max(0, Math.floor(rect.w - 2 * (inset + pad)));
  const asked = arrangement === '1xN' ? 1 : arrangement === '2xN' ? 2 : n;
  // The row count is chosen by the width of the whole table, before it is cut to the pane's
  // height; choosing by the cut table would let a larger font (cut earlier, so narrower) show
  // more items than a smaller one.
  let table = null;
  for (let rows = Math.min(asked, n); rows <= n; rows++) {
    const cols = Math.ceil(n / rows);
    if (table && cols === table.cols) continue; // same table as with fewer rows
    table = legendTable(widths, cols, slots, ellipsisWidth, gap);
    const whole = legendTable(widths, cols, Infinity, 0, gap);
    if (cols === 1 || Math.max(whole.textWidth, table.textWidth) <= room) break;
  }
  const { cols, colWidths, more, lines } = table;
  if (cols === 1) colWidths[0] = Math.min(colWidths[0], room);
  const textWidth = colWidths.reduce((a, b) => a + b, 0) + gap * (cols - 1);
  const rows = Math.ceil((lines + (more ? 1 : 0)) / cols);
  const w = textWidth + 2 * pad;
  const h = rows * lineHeight + 2 * pad;
  const where = LEGEND_CORNERS.includes(corner) ? corner : 'tr';
  const x = Math.round(where[1] === 'l' ? rect.x + inset : rect.x + rect.w - inset - w);
  const y = Math.round(where[0] === 't' ? rect.y + inset : rect.y + rect.h - inset - h);
  const left = [];
  colWidths.reduce((at, cw, c) => { left[c] = at; return at + cw + gap; }, x + pad);
  const cells = [];
  for (let i = 0; i < lines + (more ? 1 : 0); i++) {
    const c = i % cols;
    cells.push({ item: i < lines ? i : -1, x: left[c], y: y + pad + Math.floor(i / cols) * lineHeight, w: colWidths[c] });
  }
  return { x, y, w, h, rows, cols, lines, more, textWidth, colWidths, cells };
}

/**
 * Room (px) in a legend line `room` px wide for its name (`name` px) and the value after it
 * (`value` px: the per-div value): the value is kept whole and the name cut first; only when the
 * value alone does not fit is the name left out and the value cut.
 * @returns {{name:number, value:number}}
 */
export function legendLineRoom(name, value, room) {
  if (name + value <= room) return { name, value };
  if (value <= room) return { name: room - value, value };
  return { name: 0, value: Math.max(0, room) };
}

/** Columns of a legend table with `cols` columns and at most `slots` rows (see legendLayout). */
function legendTable(widths, cols, slots, ellipsisWidth, gap) {
  const more = Math.ceil(widths.length / cols) > slots;
  const lines = more ? slots * cols - 1 : widths.length;
  const colWidths = new Array(cols).fill(0);
  for (let i = 0; i < lines; i++) colWidths[i % cols] = Math.max(colWidths[i % cols], widths[i]);
  if (more) colWidths[cols - 1] = Math.max(colWidths[cols - 1], ellipsisWidth); // "…" ends the last row
  for (let c = 0; c < cols; c++) colWidths[c] = Math.ceil(colWidths[c]);
  const textWidth = colWidths.reduce((a, b) => a + b, 0) + gap * (cols - 1);
  return { cols, colWidths, more, lines, textWidth };
}

/**
 * Box of a pane legend in one column (legendLayout "Nx1"): its lines stacked in one corner of the
 * pane, as wide as the widest line shown, at most the pane's width allows; when the lines do not
 * all fit the pane's height, the first `lines` and then a line "…" (`more`).
 * @returns {{x:number, y:number, w:number, h:number, lines:number, more:boolean, textWidth:number}|null}
 */
export function legendBox(rect, widths, o) {
  const l = legendLayout(rect, widths, { ...o, arrangement: 'Nx1', gap: 0 });
  return l && { x: l.x, y: l.y, w: l.w, h: l.h, lines: l.lines, more: l.more, textWidth: l.textWidth };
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
  // Keyed by trace names, which come from file names: no inherited "constructor" or "__proto__".
  const paneOf = Object.create(null);
  const visible = Object.create(null);
  const labels = Object.create(null);
  const channelFrame = Object.create(null);
  const used = new Set();
  for (const name of traceNames) {
    const t = Object.hasOwn(traces, name) ? traces[name] : null;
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
  // Auto (and unknown modes): one pane per distinct grid in use, so a grid's pane is its rank
  // among the grids in use (YT2 and YT3 alone: panes 0 and 1), as gridForMode counts them.
  const auto = !GRID_MODES[String(mode).toLowerCase().replace(/^xy/, '')];
  const rank = (p) => [...used].filter((u) => u < p).length;
  for (const name of traceNames) {
    paneOf[name] = auto ? rank(paneOf[name]) : paneForGrid(mode, grid, paneOf[name]);
    if (paneOf[name] >= count) paneOf[name] = count - 1;
  }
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
