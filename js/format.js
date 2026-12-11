// How the UI writes a number with its unit. DOM-free (runs in JavaScriptCore for tests).
//
// Number and unit are separated by a gap about half as wide as a normal space ("7.5 A/div").
// U+202F NARROW NO-BREAK SPACE was chosen by measuring in Edge with the app's fonts (canvas
// measureText and DOM ranges), against U+2009, U+2006 and U+200A:
//   Helvetica Neue and Arial (UI text, footer, tables)       0.50 x U+0020
//   Pretendard stacks (strip; panes in sans-serif)           0.50-0.55 x U+0020 (Pretendard's web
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

/**
 * A file size in decimal units with one decimal (the notebook footer, the Traces tab): 532 ->
 * "532 B", 10400 -> "10.4 kB", 999999 -> "1.0 MB". The value is rounded before the unit is chosen,
 * so a size just below the next unit never reads "1000.0 kB".
 * @param {number} n  bytes
 */
export function decimalBytes(n) {
  if (n < 1000) return withUnit(n, 'B');
  const units = ['kB', 'MB', 'GB', 'TB'];
  let v = n / 1000;
  let u = 0;
  while (Number(v.toFixed(1)) >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  return withUnit(v.toFixed(1), units[u]);
}
