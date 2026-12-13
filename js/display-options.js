// Display options of all panes (Scope tab toolbar ▸ Display ▾, js/trace-editor.js
// openDisplayEditor): pane font, dotted division line opacity, and textbox styling.
// These settings are kept in display presets and LNB sessions (js/preset.js). DOM-free.

/**
 * Fonts of the text on the panes: 'sans' (Pretendard), 'latex' (New Computer Modern) and 'times'
 * (Times New Roman, the default).
 */
export const PANE_FONT_NAMES = Object.freeze(['sans', 'latex', 'times']);
export const DEFAULT_PANE_FONT = 'times';

/** Opacity of the dotted division lines in %: 0 hides them, 100 (the default) is their full look. */
export const GRID_DOTS_RANGE = Object.freeze({ min: 0, max: 100, step: 5 });
export const DEFAULT_GRID_DOTS = 100;

/** Visible white halo around the glyph, in CSS px. */
export const TEXT_BORDER_RANGE = Object.freeze({ min: 1, max: 4 });
export const DEFAULT_PANE_TEXTBOX = Object.freeze({ border: false, background: false, textBorder: true, textBorderWidth: 2 });

/** A complete set of global text settings, or null for a missing or malformed value. */
export function paneTextboxOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || !['border', 'background', 'textBorder'].every(key => Object.hasOwn(value, key) && typeof value[key] === 'boolean')) {
    return null;
  }
  const { border, background, textBorder } = value;
  const textBorderWidth = Object.hasOwn(value, 'textBorderWidth') ? value.textBorderWidth : DEFAULT_PANE_TEXTBOX.textBorderWidth;
  const { min, max } = TEXT_BORDER_RANGE;
  if (!Number.isInteger(textBorderWidth) || textBorderWidth < min || textBorderWidth > max) return null;
  return { border, background, textBorder, textBorderWidth };
}

/** The rendered outline width, including zero when disabled. */
export function paneTextOutline(textbox) {
  return textbox?.textBorder ? textbox.textBorderWidth : 0;
}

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
