// How the UI writes a number with its unit. DOM-free (runs in JavaScriptCore for tests).
//
// Number and unit are separated by a gap about half as wide as a normal space ("7.5 A/div").
// U+202F NARROW NO-BREAK SPACE was chosen by measuring in Edge with the app's fonts (canvas
// measureText and DOM ranges), against U+2009, U+2006 and U+200A:
//   Helvetica Neue and Arial (UI text, footer, tables)       0.50 x U+0020
//   Pretendard stacks (strip, pane labels, annotations)      0.50-0.55 x U+0020 (Pretendard's web
//                                                            subset has no such glyph; the next
//                                                            family, Helvetica Neue / Arial, draws it)
//   U+2009 0.16-0.80, U+2006 0.60-0.67, U+200A 0.05-0.30 (they vary with the fallback font)
// It also never breaks a line between the number and its unit. Monospace table cells draw every
// space one cell wide. Only displayed text uses it: data files (.dat, .mat, session and preset
// JSON) keep their own formats, and number fields accept any space (JavaScript's \s includes it).

/** Gap between a number and its unit in displayed text: U+202F NARROW NO-BREAK SPACE. */
export const UNIT_SPACE = ' ';

/**
 * "7.5" + "A/div" -> "7.5 A/div" (narrow gap); the number alone when there is no unit.
 * @param {string|number} number
 * @param {string} [unit]
 */
export function withUnit(number, unit = '') {
  return unit ? `${number}${UNIT_SPACE}${unit}` : String(number);
}
