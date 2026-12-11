// Histicons: 32-bin thumbnails of a parameter's measured values (HDO p. 54, WS p. 63). DOM-free.
// One pass, bounded memory. Values are kept relative to the first one, in FINE ring-indexed bins
// whose power-of-two width doubles only when the spread no longer fits (old bins nest in new ones).
// Normally the spread covers more than FINE / 2 bins before rebinning over [min, max].
export const HISTICON_BINS = 32;
const FINE = 1024;
export const HISTICON_BYTES = 8 * FINE + 256;

export function createHisticon() {
  let ref = 0;
  let lo = Infinity;
  let hi = -Infinity;
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  let overflow = false;
  let counts = null;
  let width = 0;
  let origin = 0;
  const coord = (x) => Math.floor((x - origin) / width);
  const slot = (c) => c & (FINE - 1);

  function regrid(oldLo, oldHi) {
    let next = width || 2 ** Math.ceil(Math.log2(hi - lo) - Math.log2(FINE - 2));
    // A subnormal spread can require a width below the smallest double.
    next = Math.max(Number.MIN_VALUE, next);
    while (hi - lo > (FINE - 2) * next) next *= 2;
    const nextOrigin = Math.floor(lo / next) * next;
    const bins = new Float64Array(FINE);
    if (counts) {
      for (let c = coord(oldLo), end = coord(oldHi); c <= end; c++) {
        const n = counts[slot(c)];
        // The grids nest, so the lower edge maps exactly even at subnormal widths.
        if (n) bins[slot(Math.floor((origin + c * width) / next) - nextOrigin / next)] += n;
      }
    } else {
      bins[slot(Math.floor(-nextOrigin / next))] = count - 1;   // the earlier copies of the first value
    }
    counts = bins;
    width = next;
    origin = nextOrigin;
  }

  return {
    add(value) {
      if (!Number.isFinite(value) || overflow) return;
      if (!count) ref = value;
      const x = value - ref;
      if (!Number.isFinite(x)) { overflow = true; return; }
      count++;
      if (value < min) min = value;
      if (value > max) max = value;
      const oldLo = lo;
      const oldHi = hi;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
      if (!(hi - lo < 2 ** 1020)) { overflow = true; return; } // Keep bin coordinates finite.
      if (lo === hi) return;                                     // one distinct value so far
      if (!counts || hi - lo > (FINE - 2) * width) regrid(oldLo, oldHi);
      counts[slot(coord(x))]++;
    },
    /** {lo, hi, count, counts[HISTICON_BINS]}, or null with no value or when the spread overflows. */
    result() {
      if (!count || overflow) return null;
      const out = new Array(HISTICON_BINS).fill(0);
      if (lo === hi) {
        out[HISTICON_BINS / 2] = count;
      } else {
        const lower = (lo - origin) / width, upper = (hi - origin) / width;
        for (let c = coord(lo), end = coord(hi); c <= end; c++) {
          const n = counts[slot(c)];
          if (!n) continue;
          const center = Math.min(upper, Math.max(lower, c + 0.5));
          out[Math.min(HISTICON_BINS - 1, Math.floor(HISTICON_BINS * ((center - lower) / (upper - lower))))] += n;
        }
      }
      return { lo: min, hi: max, count, counts: out };
    },
  };
}

/** SVG path of the bars: 2 units wide per bin in a 2·HISTICON_BINS × height box; empty bins draw nothing. */
export function histiconPath(counts, height = 16) {
  const top = Math.max(0, ...counts);
  let d = '';
  if (top) counts.forEach((n, i) => {
    if (n > 0) d += `M${2 * i} ${height}h2v-${Math.max(1, Math.round((n / top) * height))}h-2z`;
  });
  return d;
}
