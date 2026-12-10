// How a trace is drawn: its line width (CSS px) and whether as a line or as dots. DOM-free (the
// tests run it in JavaScriptCore).
//
// The scope state keeps them per trace: state.lineWidth = {C1: 2}, state.lineMode = {C2: 'dots'};
// a trace not listed is drawn as a 1 px line. Presets save them as traces.C1.lineWidth and
// traces.C1.mode, sessions as lineWidths and lineModes (js/preset.js).
//
// plot.js draws {width, mode} (lineStyleOf): width <= 1 with mode 'line' is the one-device-pixel
// hairline the app always drew (gl.LINE_STRIP, the fast path); wider lines and dots are quads
// (two triangles per segment or dot) of width x devicePixelRatio device pixels, since WebGL2 does
// not draw lines wider than 1 px. Any pane that draws traces (time panes, XY panes) passes
// lineStyleOf(state, name) as the last argument of renderer.drawRaw / drawEnvelope (an XY pane:
// its Y trace's, xypane.js). 3D panes draw with their own toolbar's line or dots (plot3d.js).

/** Line widths (CSS px) a preset, a session or the trace editor accepts. */
export const LINE_WIDTH_RANGE = { min: 0.25, max: 16 };
export const DEFAULT_LINE_WIDTH = 1;
/**
 * Line widths the trace editor offers (typing and -/+). Below 1 px every width draws as the same
 * one-device-pixel hairline (isHairline), so the editor starts at 1; a width of 0.25 to 1 from a
 * file is kept as it is while its field is left unchanged.
 */
export const EDITOR_LINE_WIDTH_RANGE = { min: 1, max: LINE_WIDTH_RANGE.max };
/** Step of the -/+ buttons of the trace editor's line width field. */
export const LINE_WIDTH_STEP = 0.5;
/** 'line': a polyline through the samples; 'dots': one dot per sample (per column when zoomed out). */
export const LINE_MODES = ['line', 'dots'];
export const DEFAULT_LINE_MODE = 'line';

/** A line width from a file: a number in LINE_WIDTH_RANGE, else null. */
export function lineWidthOf(v) {
  return typeof v === 'number' && v >= LINE_WIDTH_RANGE.min && v <= LINE_WIDTH_RANGE.max ? v : null;
}

/** A line mode from a file: one of LINE_MODES, else null. */
export function lineModeOf(v) {
  return LINE_MODES.includes(v) ? v : null;
}

/**
 * How trace `name` is drawn: {width, mode} from state.lineWidth / state.lineMode (either may be
 * missing), defaults for a trace not listed or with an invalid value.
 * @param {{lineWidth?:Object, lineMode?:Object}} state
 * @param {string} name
 * @returns {{width:number, mode:'line'|'dots'}}
 */
export function lineStyleOf(state, name) {
  return {
    width: lineWidthOf(state?.lineWidth?.[name]) ?? DEFAULT_LINE_WIDTH,
    mode: lineModeOf(state?.lineMode?.[name]) ?? DEFAULT_LINE_MODE,
  };
}

/** True when `style` is drawn as the one-device-pixel hairline (the renderer's fast path). */
export function isHairline(style) {
  return !style || (style.mode !== 'dots' && !(style.width > 1));
}

/** Side of a dot in CSS px for a line width: max(2, width + 1). */
export function dotSize(width) {
  return Math.max(2, (width > 0 ? width : DEFAULT_LINE_WIDTH) + 1);
}

/**
 * Size in device pixels of the quads that draw `style` at `dpr` device px per CSS px: the line
 * width, or for dots the dot side rounded to whole pixels (so every dot has the same crisp size).
 * Never below 1.
 */
export function quadSize(style, dpr) {
  if (style.mode === 'dots') return Math.max(1, Math.round(dotSize(style.width) * dpr));
  return Math.max(1, style.width * dpr);
}

/**
 * The line width typed in the trace editor: a number (with "px" or not) in `range` (default
 * LINE_WIDTH_RANGE), else NaN. "1,5" (decimal comma) is read as 1.5.
 */
export function parseLineWidth(text, range = LINE_WIDTH_RANGE) {
  const m = /^\s*(\d+(?:[.,]\d*)?|[.,]\d+)\s*(?:px)?\s*$/i.exec(String(text));
  if (!m) return NaN;
  const v = Number(m[1].replace(',', '.'));
  return lineWidthOf(v) !== null && v >= range.min && v <= range.max ? v : NaN;
}

/**
 * The line width after a -/+ step from `value` (an invalid value steps from the default): the next
 * multiple of LINE_WIDTH_STEP in that direction, kept in `range` (default LINE_WIDTH_RANGE).
 * @param {number} value
 * @param {-1|1} direction
 * @param {{min:number, max:number}} [range]
 */
export function stepLineWidth(value, direction, range = LINE_WIDTH_RANGE) {
  const v = Number.isFinite(value) ? value : DEFAULT_LINE_WIDTH;
  const k = v / LINE_WIDTH_STEP;
  const next = (direction > 0 ? Math.floor(k + 1e-9) + 1 : Math.ceil(k - 1e-9) - 1) * LINE_WIDTH_STEP;
  return Math.min(range.max, Math.max(range.min, next));
}

/** Text of a line width for the field: 1.25 -> "1.25" (no unit; the label says px). */
export function formatLineWidth(v) {
  return Number.isFinite(v) ? String(Number(v.toFixed(3))) : '';
}
