// Display options of all panes (Scope tab toolbar ▸ Display ▾, js/trace-editor.js
// openDisplayEditor): the font of every text drawn on the panes (js/pane-font.js) and the opacity
// of the dotted division lines of the time and XY panes (js/plot.js drawGrid). Both are kept in
// display presets and LNB sessions (js/preset.js). DOM-free.

/**
 * Fonts of the text on the panes: 'sans' (Pretendard), 'latex' (New Computer Modern) and 'times'
 * (Times New Roman, the default).
 */
export const PANE_FONT_NAMES = Object.freeze(['sans', 'latex', 'times']);
export const DEFAULT_PANE_FONT = 'times';

/** Opacity of the dotted division lines in %: 0 hides them, 100 (the default) is their full look. */
export const GRID_DOTS_RANGE = Object.freeze({ min: 0, max: 100, step: 5 });
export const DEFAULT_GRID_DOTS = 100;

/** A pane font name, or null. */
export function paneFontOf(v) {
  return PANE_FONT_NAMES.includes(v) ? v : null;
}

/** A grid-dots opacity: a whole number of % from 0 to 100 in steps of 5 (-0 is 0), or null. */
export function gridDotsOf(v) {
  const { min, max, step } = GRID_DOTS_RANGE;
  return Number.isInteger(v) && v >= min && v <= max && v % step === 0 ? v + 0 : null;
}

/**
 * Any number as a grid-dots opacity: kept within 0..100 % and rounded to the nearest step of 5;
 * null when not a finite number.
 */
export function snapGridDots(v) {
  const { min, max, step } = GRID_DOTS_RANGE;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.round(Math.min(max, Math.max(min, v)) / step) * step + 0;
}
