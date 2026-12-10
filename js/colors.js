// Trace colours. DOM-free.
//
// LeCroy does not store trace colours in the LNB (they are instrument preferences). Two sources:
// 1. recoverColors(): read them from the notebook's ScreenDump.png descriptor strip, so a notebook
//    opens with the same colours the user saw on the scope (validated on both user samples).
// 2. defaultColor(): a white-background palette based on MAUI's print colours, extended to
//    C1-C16 and F1-F12 with distinct colours (CIEDE2000 min distance 18.0 within C, 13.6 within F).

const C = ['#00DBDB', '#CCCC00', '#FF0000', '#FF9122', '#FF00FF', '#208FFF', '#000000', '#00B000',
  '#008080', '#808000', '#800000', '#995000', '#880088', '#004488', '#2F4F4F', '#005800'];
const F = ['#FF0080', '#AF60FF', '#13B3FF', '#CD521D', '#1D966B', '#5C5BA5', '#A060A0', '#C0A040',
  '#E080A0', '#A04040', '#408020', '#40C0A0'];

/** Stable colour for any trace name (white background). */
export function defaultColor(name) {
  const m = /^([A-Za-z]+)(\d+)$/.exec(name);
  if (m) {
    const kind = m[1].toUpperCase(), n = Number(m[2]);
    if (kind === 'C' && n >= 1 && n <= C.length) return C[n - 1];
    if (kind === 'F' && n >= 1 && n <= F.length) return F[n - 1];
    // MAUI defaults: Zn shows its source Cn; Mn stores Cn (n <= 8) or F(n-8).
    if (kind === 'Z' && n >= 1) return C[(n - 1) % 8];
    if (kind === 'M' && n >= 1) return n <= 8 ? C[n - 1] : F[(n - 9) % F.length];
  }
  return generatedColor(name);
}

/** Deterministic colour for other names (TP01, ACInSync...): golden-angle hues, dark enough for white. */
export function generatedColor(name) {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619) >>> 0;
  const hue = (h % 360 + 137.5 * (h % 7)) % 360;
  return hslToHex(hue, 0.65, 0.4);
}

function hslToHex(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`.toUpperCase();
}

const BODY = new Set(['444444', '2B4E6A']);   // descriptor body, normal and selected
const CLUSTER = new Set(['#00FF00', '#C8C8C8']); // HD badge, Timebase/Trigger headers (right-hand cluster)
const WHITE = 'FFFFFF';
/** Trace boxes are 3 px apart; a wider white gap ends the strip (the right-hand cluster follows). */
const STRIP_GAP = 24;

function px(img, x, y) {
  const i = 4 * (y * img.width + x);
  const d = img.data;
  return ((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]).toString(16).padStart(6, '0').toUpperCase();
}

/**
 * Recover per-trace colours from a MAUI print-colour (white background) screen dump.
 * Descriptor boxes sit in a strip at the bottom, in natural order of the displayed traces, each
 * with a header filled in the trace colour.
 * @param {{width:number, height:number, data:Uint8ClampedArray|Uint8Array}} img  RGBA pixels
 * @param {string[]} visibleNames  traces with View=True, in natural order
 * @returns {Object<string,string>|null}  name -> "#RRGGBB", or null when the strip does not match
 */
export function recoverColors(img, visibleNames) {
  if (!img || img.width < 50 || img.height < 50 || !visibleNames.length) return null;
  const x0 = Math.min(10, img.width - 1);
  // 1. From the bottom, find the first descriptor body pixel in column x0.
  let y = img.height - 1;
  while (y > 0 && !BODY.has(px(img, x0, y))) y--;
  if (y <= 0) return null;
  // 2. Up through the body, then through the header (non-white) to its top row.
  while (y > 0 && BODY.has(px(img, x0, y))) y--;
  if (px(img, x0, y) === WHITE) return null;          // no header above the body
  while (y > 0 && px(img, x0, y - 1) !== WHITE) y--;
  // 3. Runs of one colour (>= 40 px) along the header's top row, until a wide white gap. Trace
  //    colours may equal the cluster's (a trace drawn in #00FF00 is common), so colours never end
  //    the strip; if the cluster sits right after the boxes, its runs are trimmed off the end.
  const colors = [];
  let runColor = null, runStart = 0;
  for (let x = 0; x <= img.width; x++) {
    const c = x < img.width ? px(img, x, y) : null;
    if (c === runColor) continue;
    if (runColor && runColor !== WHITE && x - runStart >= 40) colors.push(`#${runColor}`);
    if (runColor === WHITE && colors.length && x - runStart >= STRIP_GAP) break;
    runColor = c;
    runStart = x;
  }
  while (colors.length > visibleNames.length && CLUSTER.has(colors[colors.length - 1])) colors.pop();
  if (colors.length !== visibleNames.length) return null;
  const out = Object.create(null); // keys are trace names: "__proto__" too
  visibleNames.forEach((n, i) => { out[n] = colors[i]; });
  return out;
}
