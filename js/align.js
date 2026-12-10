// Time alignment of traces for XY and 3D plots. DOM-free (also runs in JavaScriptCore for tests).
//
// Traces in one notebook can have different sample intervals, start times and lengths (e.g. 80 ns
// from t0 = -0.1 s next to 17.36 µs from t0 = -0.05 s). The plan's XY rule: use only the time
// range that every trace covers, keep the master (X) trace's own sample instants, and linearly
// interpolate the other traces at those instants. Identical time axes pair sample for sample.
//
// Precision (all time math in double):
// - The time of local sample i is start + i * dt, the same expression as trc.js timeAt, so the
//   instants are the doubles the real samples have.
// - An index derived from a time by division is corrected against those computed sample times,
//   so rounding in (t - start) / dt never picks the wrong neighbour.
// - The interpolation fraction is (t - t[j]) / (t[j+1] - t[j]) with the same computed times: it
//   stays in [0, 1) and is exactly 0 when an instant coincides with a sample, which then gives
//   gain * raw - offset exactly (no interpolation error for shared time axes).
//
// Memory and time: each call reads every trace with ONE rawRange(start, end) over the index span
// it needs. TraceStore serves that as a view of resident raw codes, a copy of at most 4 cached
// 1 M-sample tiles, or null (wider spans, tiles still loading). When it is null the finest kept
// pyramid level is used instead and the result is flagged approximate. The output and the work
// here are bounded by maxPoints, never by the record length.

/** @typedef {import('./view.js').TraceData} TraceData */
/** @typedef {{tStart: number, tEnd: number}} TimeWindow  Closed interval [tStart, tEnd] in seconds. */
/**
 * @typedef {Object} AlignOptions
 * @property {number|number[]} [segment=0]  Segment of sequence traces: one index for every trace, or
 *           one per trace in argument order (master first). Single-sweep traces only have segment 0.
 */

/**
 * Sample axis of one segment: local sample i (0 <= i < n) is record index first + i at time
 * start + i * dt. Sequence data are read from the trace itself (parseTrc) or from its header
 * (TraceStore.load keeps the parseTrcHeader result there).
 */
function axisOf(trace, segment) {
  const { count, dt, t0 } = trace;
  if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('align: count must be a non-negative integer');
  if (!(dt > 0) || !Number.isFinite(dt)) throw new TypeError('align: dt must be a positive finite number');
  if (!Number.isFinite(t0)) throw new TypeError('align: t0 must be a finite number');
  const segments = trace.segments ?? trace.header?.segments ?? [];
  const segmentCount = trace.segmentCount ?? trace.header?.segmentCount ?? 1;
  if (!Number.isSafeInteger(segmentCount) || segmentCount < 1 || count % segmentCount !== 0) {
    throw new TypeError(`align: segment count ${segmentCount} does not divide count ${count}`);
  }
  if (!Number.isInteger(segment) || segment < 0 || segment >= segmentCount) {
    throw new RangeError(`align: segment ${segment} is out of range (0..${segmentCount - 1})`);
  }
  const n = count / segmentCount;
  // Sequence: t = TRIGGER_OFFSET[s] + i*dt (types.js); single sweep: t = t0 + i*dt. As in trc.js
  // timeAt and export.js, a segment starts at its TRIGGER_OFFSET whenever the trigger-time block
  // has an entry for it (also a one-segment sequence record), else at t0.
  const start = segments[segment]?.triggerOffset ?? t0;
  return { trace, first: segment * n, n, start, dt };
}

function timeOf(ax, i) {
  return ax.start + i * ax.dt;
}

/** Smallest local index whose time is >= t (ax.n when there is none). */
function firstAtOrAfter(ax, t) {
  let i = Math.min(ax.n, Math.max(0, Math.ceil((t - ax.start) / ax.dt)));
  while (i > 0 && timeOf(ax, i - 1) >= t) i--;
  while (i < ax.n && timeOf(ax, i) < t) i++;
  return i;
}

/** Largest local index whose time is <= t (-1 when there is none). */
function lastAtOrBefore(ax, t) {
  let i = Math.min(ax.n - 1, Math.max(-1, Math.floor((t - ax.start) / ax.dt)));
  while (i < ax.n - 1 && timeOf(ax, i + 1) <= t) i++;
  while (i >= 0 && timeOf(ax, i) > t) i--;
  return i;
}

function segmentOf(opts, k) {
  const s = opts.segment ?? 0;
  return Array.isArray(s) ? (s[k] ?? 0) : s;
}

/** Intersection of the axes' sample spans and `window` (null = no limit); null when empty. */
function commonWindow(axes, window) {
  let tStart = window ? window.tStart : -Infinity;
  let tEnd = window ? window.tEnd : Infinity;
  for (const ax of axes) {
    if (ax.n === 0) return null;
    tStart = Math.max(tStart, timeOf(ax, 0));
    tEnd = Math.min(tEnd, timeOf(ax, ax.n - 1));
  }
  return tStart <= tEnd ? { tStart, tEnd } : null; // also null for NaN bounds
}

/** Finest pyramid level kept in memory (0 when there is none). */
function finestLevel(pyramid) {
  if (!pyramid) return 0;
  for (let k = 1; k <= pyramid.levelCount; k++) if (pyramid.levels[k]) return k;
  return 0;
}

/**
 * Raw code at fractional record index u from pyramid `level`: each block's (min + max) / 2 is
 * placed at the block's centre and interpolated linearly between centres (exact for a linear ramp).
 */
function pyramidCode(pyr, level, u) {
  const block = pyr.factor ** level;
  const d = pyr.levels[level];
  const last = d.length / 2 - 1;
  const mid = (p) => (d[2 * p] + d[2 * p + 1]) / 2;
  const centre = (p) => (p * block + Math.min((p + 1) * block, pyr.count) - 1) / 2; // last block may be partial
  const p = Math.floor((u - (block - 1) / 2) / block);
  if (p < 0) return mid(0);
  if (p >= last) return mid(last);
  const c = centre(p);
  const f = Math.min(1, (u - c) / (centre(p + 1) - c));
  return (1 - f) * mid(p) + f * mid(p + 1);
}

/**
 * Physical values of `ax` at ascending instants `times` (all inside the axis span) into `out`.
 * Returns true when the pyramid had to stand in for raw samples (approximate values; NaN when
 * the trace has no kept pyramid level either).
 */
function valuesAt(ax, times, out) {
  const m = times.length;
  if (m === 0) return false;
  const { trace, first, n } = ax;
  const jA = lastAtOrBefore(ax, times[0]);
  const jB = Math.min(n - 1, lastAtOrBefore(ax, times[m - 1]) + 1);
  const raw = trace.rawRange(first + jA, first + jB + 1);
  const level = raw ? 0 : finestLevel(trace.pyramid);
  const { gain, offset } = trace;
  for (let k = 0; k < m; k++) {
    const t = times[k];
    const j = lastAtOrBefore(ax, t);
    const tj = timeOf(ax, j);
    const f = j < n - 1 ? (t - tj) / (timeOf(ax, j + 1) - tj) : 0;
    let code;
    if (raw) {
      const a = raw[j - jA];
      code = f === 0 ? a : (1 - f) * a + f * raw[j + 1 - jA];
    } else {
      code = level ? pyramidCode(trace.pyramid, level, first + j + f) : NaN;
    }
    out[k] = gain * code - offset;
  }
  return !raw;
}

/**
 * Time span of a trace's samples: first and last sample instants (closed interval).
 * @param {TraceData} trace
 * @param {number} [segment=0]  sequence segment
 * @returns {TimeWindow|null}  null for an empty trace
 */
export function timeSpan(trace, segment = 0) {
  const ax = axisOf(trace, segment);
  return ax.n ? { tStart: timeOf(ax, 0), tEnd: timeOf(ax, ax.n - 1) } : null;
}

/**
 * Time range covered by every trace (each with its own count, dt and t0; sequence traces use
 * segment 0 unless opts.segment says otherwise), optionally limited to the visible `view`.
 * @param {TraceData[]} traces
 * @param {TimeWindow|null} [view]
 * @param {AlignOptions} [opts]
 * @returns {TimeWindow|null}  null when the traces (and view) share no instant, or `traces` is empty
 */
export function overlapWindow(traces, view = null, opts = {}) {
  if (traces.length === 0) return null;
  return commonWindow(traces.map((tr, k) => axisOf(tr, segmentOf(opts, k))), view);
}

/**
 * Time-aligned values of several traces. The instants are the master's own samples inside
 * `window` (clipped here to the range every trace covers, so nothing is extrapolated: pass the
 * visible view as is, or overlapWindow(...) for the whole common range), keeping every
 * `stride`-th sample so that at most maxPoints remain. The other traces are linearly interpolated
 * at those instants. Values are physical (gain * raw - offset).
 * @param {TraceData} master
 * @param {TraceData[]} others
 * @param {TimeWindow|null} window  null gives an empty result (overlapWindow found no overlap)
 * @param {number} maxPoints  positive integer
 * @param {AlignOptions} [opts]  opts.segment indexes [master, ...others]
 * @returns {{t: Float64Array, values: Float64Array[], approximate: boolean, stride: number}}
 *          values[0] is the master, then `others` in order; all empty when there is no common
 *          instant. approximate: some trace had no raw samples resident and was read from its
 *          finest pyramid level (block midpoints), see valuesAt.
 */
export function alignedSeries(master, others, window, maxPoints, opts = {}) {
  if (!Number.isSafeInteger(maxPoints) || maxPoints < 1) throw new RangeError('align: maxPoints must be a positive integer');
  const axes = [master, ...others].map((tr, k) => axisOf(tr, segmentOf(opts, k)));
  const w = window ? commonWindow(axes, window) : null;
  const m = axes[0];
  const i0 = w ? firstAtOrAfter(m, w.tStart) : 0;
  const i1 = w ? lastAtOrBefore(m, w.tEnd) : -1;
  const total = Math.max(0, i1 - i0 + 1);   // 0 also when the window falls between two master samples
  const stride = total > maxPoints ? Math.ceil(total / maxPoints) : 1;
  const count = total ? Math.floor((total - 1) / stride) + 1 : 0;
  const t = new Float64Array(count);
  for (let k = 0; k < count; k++) t[k] = timeOf(m, i0 + k * stride);
  let approximate = false;
  const values = axes.map((ax) => {
    const out = new Float64Array(count);
    if (valuesAt(ax, t, out)) approximate = true;
    return out;
  });
  return { t, values, approximate, stride };
}

/**
 * XY pairs: the X trace's sample instants inside the common window (decimated to maxPoints),
 * with Y linearly interpolated at those instants (plan 2-3).
 * @param {TraceData} xTrace
 * @param {TraceData} yTrace
 * @param {TimeWindow|null} window  as alignedSeries
 * @param {number} maxPoints
 * @param {AlignOptions} [opts]  opts.segment indexes [x, y]
 * @returns {{xs: Float64Array, ys: Float64Array, t: Float64Array, approximate: boolean, stride: number}}
 *          stride: every stride-th X sample is kept (1: all of them)
 */
export function xyPairs(xTrace, yTrace, window, maxPoints, opts = {}) {
  const s = alignedSeries(xTrace, [yTrace], window, maxPoints, opts);
  return { xs: s.values[0], ys: s.values[1], t: s.t, approximate: s.approximate, stride: s.stride };
}
