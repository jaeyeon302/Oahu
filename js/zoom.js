// Per-trace time windows and zoom traces (R15), DOM-free:
// - zoom trace names: Zc1, Zc2, ... (O‘ahu's own zooms; never Z1..Z8, the scope's zoom traces)
// - which traces may have their own time window (every non-channel trace) and its edits
// - window zoom and pan math, and which windows a wheel turn, pan or double-click acts on
// - the zoom area dragged on a pane, and the window and vertical frame a zoom trace gets from it
// - what dropping a trace box does, and the zoom trace that copies a trace (Alt/Option + drop)
// - initial own windows of math/memory/zoom traces from Setup.lss (<trace>.Zoom.HorZoom/HorPos),
//   and which of them go once a trace's horizontal unit turns out not to be seconds
// - traces whose horizontal axis is not time (an FFT in Hz): their own axis, its whole record, and
//   what a pane's legend says when its traces have different horizontal scales or one signal name
// - how far a window may be zoomed out

import { timebaseView } from './layout.js';
import { overlayWindow, segmentTable } from './segments.js';

/** @typedef {{tStart:number, tEnd:number}} TimeWindow */

const ZOOM_NAME = /^Zc([1-9]\d*)$/;

/** A zoom trace made in O‘ahu: "Zc" and a number from 1 ("Zc1", "Zc12"; not "Zc0", "Zc01", "zc1"). */
export function isZoomName(name) {
  return typeof name === 'string' && ZOOM_NAME.test(name);
}

/** Number of a zoom trace name ("Zc12" -> 12), NaN for other names. */
export function zoomNumber(name) {
  return isZoomName(name) ? Number(ZOOM_NAME.exec(name)[1]) : NaN;
}

/** Zoom trace names in numeric order (Zc2 before Zc10); other names are left out. */
export function sortZoomNames(list) {
  return [...new Set(list)].filter(isZoomName).sort((a, b) => zoomNumber(a) - zoomNumber(b));
}

/**
 * Name of a new zoom trace: Zc with the lowest number not taken (gaps are filled; no upper limit).
 * `taken` holds every trace name in use, the notebook's included: a real trace called "Zc1" or
 * "zc1" (names compare case-insensitively) is skipped.
 * @param {Iterable<string>} taken
 */
export function nextZoomName(taken) {
  const used = new Set([...taken].map((n) => String(n).toLowerCase()));
  let k = 1;
  while (used.has(`zc${k}`)) k++;
  return `Zc${k}`;
}

/**
 * Whether a trace may have its own time window: every trace but the channels C1..C16, also as loose
 * files MAUI saved (C1--Trace--00000, older C1Trace00000) or renamed for a duplicate name (C1 (2)).
 */
export function canOwnWindow(name) {
  return typeof name === 'string' && name !== '' && !/^C\d+(?:$|--|Trace\d| \(\d+\)$)/.test(name);
}

/** Whether a horizontal unit (TRC HORUNIT) is seconds ("S", "s", " s "). */
export function isSecondsUnit(unit) {
  return typeof unit === 'string' && unit.trim().toLowerCase() === 's';
}

/**
 * Unit a trace's horizontal scale is shown in (its box, its pane's legend): "s" while its
 * horizontal unit (TRC HORUNIT) is not known yet or is seconds, else that unit (an FFT: "Hz").
 * @param {string|undefined} unit
 * @returns {string}
 */
export function horizontalUnit(unit) {
  return typeof unit !== 'string' || isSecondsUnit(unit) ? 's' : unit.trim();
}

/**
 * Whether a trace has a horizontal axis of its own: its unit (TRC HORUNIT) is known and is not
 * seconds (an FFT: Hz). Such a trace always has its own window in that unit, at first its whole
 * record; it never follows the timebase. While the unit is unknown: false (it follows as before).
 * @param {string|undefined} unit
 */
export function hasOwnAxis(unit) {
  return typeof unit === 'string' && !isSecondsUnit(unit);
}

/**
 * What a trace's horizontal axis is, for the trace editor's section about its window: 'time'
 * (seconds, or not known yet), 'frequency' (Hz) or 'horizontal' (any other unit).
 * @param {string|undefined} unit
 * @returns {'time'|'frequency'|'horizontal'}
 */
export function axisKind(unit) {
  if (!hasOwnAxis(unit)) return 'time';
  return unit.trim().toLowerCase() === 'hz' ? 'frequency' : 'horizontal';
}

/**
 * A horizontal unit as units are compared (sameUnit): seconds (also while unknown) "s", Hz in any
 * letter case "Hz" (as axisKind reads it), any other unit trimmed, its letter case kept (mV is not MV).
 */
const unitKey = (unit) => {
  const u = horizontalUnit(unit);
  return u.toLowerCase() === 'hz' ? 'Hz' : u;
};

/**
 * Whether two horizontal units (TRC HORUNIT, a session's units entry; undefined: unknown, i.e.
 * seconds) are the same unit: trimmed, seconds and Hz in any letter case ("S" = " s ", "hz" = "Hz"),
 * other units as written.
 * @param {string|undefined} a
 * @param {string|undefined} b
 */
export function sameUnit(a, b) {
  return unitKey(a) === unitKey(b);
}

/**
 * For an LNB session opened on a notebook it may not belong to: whether annotation points on trace
 * `name`, or following its window, were placed in another horizontal unit than this file would draw
 * them in, so they cannot be placed (seconds put on an FFT's Hz axis, or the reverse). The session
 * says the unit of a trace (a zoom trace: of its source, `sourceOf`) in its units; this file draws
 * a trace it has in that trace's unit (`now`, scope.units(): unknown yet, not different), and a
 * window of a trace it does not have on the timebase (seconds; a data anchor on such a trace is
 * dropped anyway). A trace the session gives no unit for (a session without units, saved before
 * them; an entry that was not a unit): not different.
 * @param {Object<string,string|null>|undefined} said   the session's units
 * @param {Object<string,string>} now                   the file's units of its traces
 * @param {Object<string,string>} sourceOf              zoom trace -> source (the session's and the file's)
 * @param {Iterable<string>} traces                     the file's traces after the session is applied
 * @returns {(name:string) => boolean}
 */
export function unitMoved(said, now, sourceOf, traces) {
  const has = (map, key) => map !== null && typeof map === 'object' && Object.hasOwn(map, key);
  const names = new Set(traces);
  return (name) => {
    const base = has(sourceOf, name) ? sourceOf[name] : name;
    const unit = has(said, base) ? said[base] : null;
    if (typeof unit !== 'string') return false;
    if (!names.has(name)) return !sameUnit(unit, 's');
    return has(now, base) && !sameUnit(unit, now[base]);
  };
}

/** Traces with these horizontal units (TRC HORUNIT, undefined: unknown) can share a range: all the same (sameUnit). */
export function sameAxis(units) {
  const list = [...units].map(unitKey);
  return list.every((u) => u === list[0]);
}

const isWindow = (w) => w !== null && typeof w === 'object' && Number.isFinite(w.tStart) &&
  Number.isFinite(w.tEnd) && w.tEnd > w.tStart;

/**
 * A trace's whole record as a window, from its parsed TRC header (trc.js parseTrcHeader: count,
 * dt, t0, segmentCount, pointsPerSegment, segments): all segments of a sequence overlaid, as
 * view.js traceExtent shows them. In the trace's horizontal unit. null without points or without a
 * finite, positive span.
 * @param {{count:number, dt:number, t0:number, segmentCount?:number}|null|undefined} h
 * @returns {TimeWindow|null}
 */
export function recordWindow(h) {
  if (!h || !(h.count > 0) || !(h.dt > 0)) return null;
  const w = h.segmentCount > 1 ? overlayWindow(segmentTable(h), h.dt) : { tStart: h.t0, tEnd: h.t0 + h.count * h.dt };
  return isWindow(w) && Number.isFinite(w.tEnd - w.tStart) ? { tStart: w.tStart, tEnd: w.tEnd } : null;
}

/** How many times its longest record a window may be zoomed out to (maxWindowSpan). */
export const ZOOM_OUT_LIMIT = 100;

/**
 * The widest span a window may be zoomed out to: `limit` times the longest of `spans` (the records
 * it shows, in one unit; spans that are not finite and positive are left out). Infinity when there
 * is none.
 * @param {Iterable<number>} spans
 * @param {number} [limit]
 */
export function maxWindowSpan(spans, limit = ZOOM_OUT_LIMIT) {
  let longest = 0;
  for (const s of spans) if (Number.isFinite(s) && s > longest) longest = s;
  return longest > 0 ? longest * limit : Infinity;
}

/**
 * Narrowest a window may be relative to where it is (|t| times this): far from 0 (an FFT at 12 kHz)
 * a span of 1 ps would be below what the numbers there can tell apart, and the window would
 * collapse to zero width.
 */
export const MIN_RELATIVE_SPAN = 1e-12;

/**
 * Zoom a time window by `factor` (> 1 widens, < 1 narrows) keeping the time at fraction f of it
 * (0 = left edge, 1 = right edge) where it is. Zooming in never goes below minSpan or
 * MIN_RELATIVE_SPAN times that time (so the window never collapses), and never makes a window
 * wider: one narrower than that already (a time/div typed in, a session's) keeps its span. Zooming
 * out makes it at least that wide (a window that collapsed grows again) and never wider than
 * maxSpan (maxWindowSpan); a window that is wider already (a session's) does not get wider, and
 * zooming in narrows it as usual. A factor of 1 changes nothing.
 * @param {TimeWindow} w
 * @param {number} f
 * @param {number} factor
 * @param {number} [minSpan]
 * @param {number} [maxSpan]
 * @returns {TimeWindow}
 */
export function zoomWindow(w, f, factor, minSpan = 1e-12, maxSpan = Infinity) {
  const span = w.tEnd - w.tStart;
  const at = w.tStart + f * span;
  const least = Math.max(minSpan, Math.abs(at) * MIN_RELATIVE_SPAN);
  let next = Math.max(least, span * factor);
  // Zooming in (or not at all) never widens; unchanged windows stay exact (no rounding).
  if (factor <= 1 && next >= span) return { tStart: w.tStart, tEnd: w.tEnd };
  if (next > maxSpan) next = Math.max(maxSpan, Math.min(span, next));
  if (next === span) return { tStart: w.tStart, tEnd: w.tEnd };
  return { tStart: at - f * next, tEnd: at + (1 - f) * next };
}

/** Move a time window by `fraction` of its span (positive: later times come into view). */
export function panWindow(w, fraction) {
  const d = fraction * (w.tEnd - w.tStart);
  return { tStart: w.tStart + d, tEnd: w.tEnd + d };
}

/** Two windows (or null = none) are the same. */
export function sameWindow(a, b) {
  if (!a || !b) return !a && !b;
  return a.tStart === b.tStart && a.tEnd === b.tEnd;
}

/**
 * A wheel event's amounts in pixels: deltaMode 1 (lines, e.g. Firefox with a mouse wheel) counts
 * 16 px a line, deltaMode 2 (pages) `page` px a page.
 * @param {{deltaX?:number, deltaY?:number, deltaMode?:number}} e
 * @param {number} page
 * @returns {{dx:number, dy:number}}
 */
export function wheelDelta(e, page) {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? page : 1;
  return { dx: (e.deltaX || 0) * k, dy: (e.deltaY || 0) * k };
}

/**
 * What a wheel event over the panes does:
 *   'scale'  Shift held: the vertical scale (Safari turns Shift+wheel into deltaX: still 'scale')
 *   'pan'    a mostly sideways scroll (a two-finger swipe, a tilt wheel): move the time windows
 *   'zoom'   otherwise: zoom the time windows about the pointer
 * @param {{deltaX?:number, deltaY?:number, shiftKey?:boolean}} e
 * @returns {'scale'|'pan'|'zoom'}
 */
export function scrollIntent({ deltaX = 0, deltaY = 0, shiftKey = false }) {
  if (shiftKey) return 'scale';
  return Math.abs(deltaX) > Math.abs(deltaY) ? 'pan' : 'zoom';
}

/**
 * Windows a wheel turn, a pan or a double-click on a pane acts on: the global view when the pane
 * shows a trace that follows it (or shows nothing), and the own window of each trace in the pane
 * that has one.
 * @param {string[]} inPane                     visible traces of the pane
 * @param {(name:string) => boolean} hasOwn     the trace has its own time window
 * @returns {{global:boolean, own:string[]}}
 */
export function windowTargets(inPane, hasOwn) {
  const own = inPane.filter((n) => hasOwn(n));
  return { global: own.length < inPane.length || inPane.length === 0, own };
}

/**
 * A pane's time window (its legend's time/div, the annotation layer's pane view): that of the
 * pane's first visible trace, else the global view.
 * @param {string[]} inPane                          visible traces of the pane, in names order
 * @param {(name:string) => (TimeWindow|null)} windowOf
 * @param {TimeWindow|null} view
 */
export function paneWindow(inPane, windowOf, view) {
  return (inPane.length ? windowOf(inPane[0]) : null) ?? view;
}

/**
 * The horizontal scales a pane's legend shows, from the per-division text (view.js formatPerDiv:
 * "20 ms/div", "5 kHz/div") of each trace's window in its unit. When the traces read the same
 * (one window, windows of one width), `text` is that text, on a line of its own as when every
 * trace follows the timebase (`fallback`, the global view's, when none has a window: an empty
 * pane), and `own` is empty: the legend is as before own windows existed. When they read
 * differently (an own window of another width, an FFT beside a time trace), there is no such line
 * (text null) and `own` gives every trace with a window its text, for its own line after its
 * vertical scale ("Z1 1 V/div · 2 ms/div"). So a legend has at most one line per trace, plus that
 * line only when it is the scale of every trace: a short pane (8 x 1) shows as many vertical scales
 * as before, or more.
 * @param {{name:string, text:string|null}[]} items  the pane's traces in order, each with the text
 *        of its window in its unit (null: it has none)
 * @param {string|null} [fallback]
 * @returns {{text:string|null, own:Object<string, string>}}
 */
export function legendScales(items, fallback = null) {
  const shown = items.filter((item) => item.text !== null);
  if (shown.every((item) => item.text === shown[0].text)) return { text: shown.length ? shown[0].text : fallback, own: {} };
  return { text: null, own: Object.fromEntries(shown.map((item) => [item.name, item.text])) };
}

/**
 * The names a pane's legend shows for its traces: each trace's signal name (`label`), except
 * where traces of the pane share one (a zoom trace beside its source: both "Ia"): those show the
 * trace name after it (`trace`: "Ia (Zc1)"), so that each line, and the scale on it, names one
 * trace. The notebook trace among them keeps the bare signal name when it is the only one that is
 * not a zoom trace (the original), and so does a trace whose signal name is its own trace name.
 * The trace name is kept apart so that the legend can keep it whole with the scale after it when
 * it cuts a long signal name with "…".
 * @param {{name:string, label:string, zoom?:boolean}[]} entries  the pane's traces in order
 * @returns {{label:string, trace:string|null}[]}  for each entry, in that order: its signal name
 *          and the trace name shown after it (null: none)
 */
export function legendNames(entries) {
  const all = new Map();
  const notebook = new Map();
  for (const { label, zoom } of entries) {
    all.set(label, (all.get(label) ?? 0) + 1);
    if (!zoom) notebook.set(label, (notebook.get(label) ?? 0) + 1);
  }
  return entries.map(({ name, label, zoom }) => {
    const bare = all.get(label) < 2 || label === name || (!zoom && notebook.get(label) === 1);
    return { label, trace: bare ? null : name };
  });
}

/**
 * legendNames of the traces an XY or 3D pane plots, by name ({name: shown name} as a Map; a trace
 * on two axes counts once): two traces that share a signal name (two FFTs of one current, a zoom
 * trace and its source) each show their trace name too, as in a time pane's legend.
 * @param {string[]} names
 * @param {(name:string) => string} label        a trace's signal name
 * @param {(name:string) => boolean} [isZoom]
 * @returns {Map<string,string>}
 */
export function axisNames(names, label, isZoom = () => false) {
  const unique = [...new Set(names)];
  const shown = legendNames(unique.map((name) => ({ name, label: label(name), zoom: isZoom(name) })));
  return new Map(unique.map((name, i) => [name, shown[i].trace ? `${shown[i].label} (${shown[i].trace})` : shown[i].label]));
}

/**
 * A trace's own window after the trace editor's Apply (null: it follows the timebase):
 *   follow ticked                 -> null
 *   time fields edited            -> 10 divisions of perDiv around center
 *   follow unticked, no edits     -> the window shown now, frozen (a copy of `current`)
 *   own window, nothing changed   -> the same window
 * @param {Object} o
 * @param {TimeWindow|null} o.current   the window the trace is drawn with now (own or global)
 * @param {boolean} [o.hasOwn]          it has its own window now
 * @param {boolean} o.follow            "Follow the timebase" ticked
 * @param {number} [o.perDiv]           s/div typed
 * @param {number} [o.center]           s typed
 * @param {boolean} [o.edited]          a time field was changed
 * @returns {TimeWindow|null}
 */
export function ownWindowAfterEdit({ current, hasOwn = false, follow, perDiv, center, edited = false }) {
  if (follow) return null;
  const copy = isWindow(current) ? { tStart: current.tStart, tEnd: current.tEnd } : null;
  if (edited) return timebaseView(perDiv, center) ?? copy;
  return copy; // hasOwn: unchanged; else the shown global window, frozen
}

/**
 * A centre as the trace editor shows it: 0 when it is only a rounding error away (less than a
 * billionth of the span shown), e.g. a zoom area centred in its pane.
 * @param {number} center
 * @param {number} span    time window width, or 8 divisions of a vertical frame
 * @returns {number}
 */
export function snapCenter(center, span) {
  return Math.abs(center) < 1e-9 * Math.abs(span) ? 0 : center;
}

/** The time at the middle of a window, snapped like snapCenter. */
export function windowCenter(w) {
  return snapCenter((w.tStart + w.tEnd) / 2, w.tEnd - w.tStart);
}

/**
 * What a pointer press on the panes starts (R15):
 *   'pan'   middle button or left button with Alt/Option, with any annotation tool; with the
 *           Select tool also a touch (one finger)
 *   'zoom'  left button without Alt/Ctrl/Meta, Select tool, inside a pane: a zoom-area candidate
 *           (moved isZoomDrag px: the zoom area; less: a click, which does nothing)
 *   null    anything else: on a legend (a control), a plain press with a drawing tool (it draws),
 *           between panes for the zoom area, a right press, Ctrl/Meta + press (a context menu on
 *           macOS), any press on a 3D pane (its wheel changes no time window, so no pan either:
 *           with the Select tool its own view turns, dollies or pans its camera)
 * Pan works between panes too (on the global view). Annotation items under the pointer take their
 * own left press (without Alt) before it reaches the panes.
 * @param {{button:number, altKey?:boolean, ctrlKey?:boolean, metaKey?:boolean, pointerType?:string}} e
 * @param {{tool?:string, pane:number, onLegend?:boolean, on3D?:boolean}} at   pane: index under the
 *        pointer, -1 none; on3D: that pane is a 3D pane
 * @returns {'pan'|'zoom'|null}
 */
export function pressAction(e, { tool = 'select', pane, onLegend = false, on3D = false }) {
  if (onLegend || on3D) return null;
  if (e.button === 1 || (e.button === 0 && e.altKey)) return 'pan';
  if (tool !== 'select') return null; // a plain press draws
  if (e.button === 0 && e.pointerType === 'touch') return 'pan';
  if (e.button !== 0 || e.ctrlKey || e.metaKey || !(pane >= 0)) return null;
  return 'zoom';
}

/** A press moved at least `threshold` px from `a` to `b`: a drag, not a click. */
export function isZoomDrag(a, b, threshold = 4) {
  return Math.hypot(b.x - a.x, b.y - a.y) >= threshold;
}

/**
 * A zoom area (zoomArea, clamped to its pane) that counts as a drag: its diagonal is at least
 * `threshold` px. A press that moves out of the pane near an edge has a large pointer distance but
 * an area of a few px or less: still a click.
 * @param {{x:number, y:number, w:number, h:number}} area
 */
export function isZoomAreaDrag(area, threshold = 4) {
  return isZoomDrag({ x: area.x, y: area.y }, { x: area.x + area.w, y: area.y + area.h }, threshold);
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The zoom area dragged from `start` to `point` (px), clamped to the pane `rect` on all sides and
 * normalised (any drag direction). fx0 < fx1 and fy0 < fy1 are fractions of the pane (fy from the
 * top).
 * @param {{x:number, y:number, w:number, h:number}} rect
 * @param {{x:number, y:number}} start
 * @param {{x:number, y:number}} point
 */
export function zoomArea(rect, start, point) {
  const xs = [start.x, point.x].map((x) => clamp(x, rect.x, rect.x + rect.w));
  const ys = [start.y, point.y].map((y) => clamp(y, rect.y, rect.y + rect.h));
  const x = Math.min(...xs), y = Math.min(...ys);
  const w = Math.max(...xs) - x, h = Math.max(...ys) - y;
  return {
    x, y, w, h,
    fx0: (x - rect.x) / rect.w, fx1: (x + w - rect.x) / rect.w,
    fy0: (y - rect.y) / rect.h, fy1: (y + h - rect.y) / rect.h,
  };
}

/**
 * Time window and vertical frame of a zoom trace made from a zoom area over its source:
 *   window  [t1, t2] of the area in the source's own window (T/div = (t2 - t1) / 10); the source's
 *           window when the area is less than minWidth px wide
 *   frame   the area's value range in the source's frame: perDiv = (vTop - vBottom) / 8, center
 *           midway; the source's frame when the area is less than minHeight px tall
 * @param {{w:number, h:number, fx0:number, fx1:number, fy0:number, fy1:number}} area  (zoomArea)
 * @param {{window:TimeWindow, frame:{center:number, perDiv:number}|null}} source
 * @param {{minWidth?:number, minHeight?:number}} [o]
 * @returns {{window:TimeWindow, frame:{center:number, perDiv:number}|null}}
 */
export function zoomFromArea(area, { window, frame }, { minWidth = 4, minHeight = 8 } = {}) {
  const span = window.tEnd - window.tStart;
  const nextWindow = area.w < minWidth
    ? { tStart: window.tStart, tEnd: window.tEnd }
    : { tStart: window.tStart + area.fx0 * span, tEnd: window.tStart + area.fx1 * span };
  let nextFrame = frame ? { center: frame.center, perDiv: frame.perDiv } : null;
  if (frame && area.h >= minHeight) {
    const valueAt = (fy) => frame.center + (0.5 - fy) * 8 * frame.perDiv;
    const top = valueAt(area.fy0), bottom = valueAt(area.fy1);
    nextFrame = { center: (top + bottom) / 2, perDiv: (top - bottom) / 8 };
  }
  return { window: nextWindow, frame: nextFrame };
}

/**
 * What the zoom dialog starts with:
 *   checked  one trace in the pane: it; several: the selected trace if it is in the pane, else the
 *            first
 *   target   the first pane that shows no trace, else the pane the area was drawn on
 * @param {Object} o
 * @param {string[]} o.inPane              visible traces of the source pane (with data)
 * @param {string|null} [o.selected]
 * @param {number} o.paneCount
 * @param {Iterable<number>} o.occupied    panes that show at least one trace
 * @param {number} o.sourcePane
 * @returns {{checked:string[], target:number}}
 */
export function zoomDialogDefaults({ inPane, selected = null, paneCount, occupied, sourcePane }) {
  const checked = inPane.length === 0 ? [] : [inPane.includes(selected) ? selected : inPane[0]];
  const busy = new Set(occupied);
  let target = sourcePane;
  for (let p = 0; p < paneCount; p++) {
    if (!busy.has(p)) { target = p; break; }
  }
  return { checked, target };
}

/**
 * What dropping a dragged trace box of the descriptor strip does:
 *   {kind: 'scale', target}  onto another trace's box: that trace gets this one's scale and center
 *                            (Alt/Option makes no difference there)
 *   {kind: 'copy', pane}     onto a pane with Alt/Option held: a copy of the trace shows there too
 *                            (traceCopySpec); the trace stays where it is
 *   {kind: 'move', pane}     onto a pane: the trace moves there
 *   null                     anywhere else (its own box, a gap, the right cluster)
 * @param {{box?:string|null, pane?:number, altKey?:boolean}} at  box: the other trace whose box is
 *   under the pointer (null: none); pane: the pane under the pointer (-1: none)
 * @returns {{kind:'scale', target:string}|{kind:'copy'|'move', pane:number}|null}
 */
export function boxDropAction({ box = null, pane = -1, altKey = false } = {}) {
  if (typeof box === 'string' && box) return { kind: 'scale', target: box };
  if (Number.isInteger(pane) && pane >= 0) return { kind: altKey ? 'copy' : 'move', pane };
  return null;
}

/**
 * The zoom trace that is a copy of a trace (Alt/Option + drop of its box on a pane): a zoom of
 * factor 1, so the trace shows in several panes at once. Named `name`, in pane `pane`, visible,
 * with the trace's frame (null: it gets its source's when that loads), colour and signal name. Its
 * samples come from `source`, the trace's notebook trace (a zoom trace's own source). A trace with
 * its own time window gives the copy that window and its home window (where a double-click takes
 * it; none: the global view's home); a trace that follows the global view gives neither, so the
 * copy follows it too.
 * @param {string} name   the copy's name (nextZoomName)
 * @param {{source:string, window?:TimeWindow|null, home?:TimeWindow|null,
 *          frame?:{center:number, perDiv:number}|null, color?:string, alias?:string}} trace
 *   window: the trace's own window (null: it follows the global view)
 * @param {number} pane
 * @returns {{name:string, source:string, window:TimeWindow|null, home:TimeWindow|null,
 *            frame:{center:number, perDiv:number}|null, pane:number, visible:true, color?:string,
 *            alias?:string}}
 */
export function traceCopySpec(name, {
  source, window = null, home = null, frame = null, color, alias,
}, pane) {
  const copy = (w) => (isWindow(w) ? { tStart: w.tStart, tEnd: w.tEnd } : null);
  const own = copy(window);
  return {
    name,
    source,
    window: own,
    home: own ? copy(home) : null,
    frame: frame && Number.isFinite(frame.center) && Number.isFinite(frame.perDiv)
      ? { center: frame.center, perDiv: frame.perDiv } : null,
    pane,
    visible: true,
    color,
    alias,
  };
}

/**
 * Own time windows of math, memory and zoom traces as the scope showed them, from Setup.lss
 * <trace path>.Zoom.HorZoom (horizontal expansion, 10 = 10:1) and .Zoom.HorPos (position of the
 * trace's grid centre, observed -0.5..0.5): T/div = base T/div / HorZoom, centre = base centre +
 * HorPos x base span, where base is the notebook's initial global window. Only for traces that may
 * have their own window (not channels), with a finite HorZoom > 0, a finite HorPos (default 0) and
 * not the trivial HorZoom = 1, HorPos = 0. Keys are read case-insensitively.
 * NOTE: the trivial case (HorZoom = 1, HorPos = 0: the trace shows the timebase's T/div) was
 * confirmed on a real screen dump; the zoomed case (HorZoom != 1 or HorPos != 0) is the MAUI
 * definition but not yet confirmed on a screen dump.
 * @param {import('./types.js').LssSetup|null} lss
 * @param {string[]} names
 * @param {TimeWindow|null} base
 * @returns {Object<string, TimeWindow>}
 */
export function lssTraceWindows(lss, names, base) {
  const out = Object.create(null); // keys are trace names: "__proto__" too
  if (!lss?.traces || !lss.values || !isWindow(base)) return out;
  const lower = new Map(Object.entries(lss.values).map(([k, v]) => [k.toLowerCase(), v]));
  const span = base.tEnd - base.tStart;
  const mid = (base.tStart + base.tEnd) / 2;
  for (const name of names) {
    if (!canOwnWindow(name) || !Object.hasOwn(lss.traces, name)) continue;
    const path = lss.traces[name]?.path;
    if (typeof path !== 'string' || !path) continue;
    const zoom = lower.get(`${path}.zoom.horzoom`.toLowerCase());
    const posValue = lower.get(`${path}.zoom.horpos`.toLowerCase());
    const pos = posValue === undefined ? 0 : posValue;
    if (typeof zoom !== 'number' || !(Number.isFinite(zoom) && zoom > 0)) continue;
    if (typeof pos !== 'number' || !Number.isFinite(pos)) continue;
    if (zoom === 1 && pos === 0) continue;
    const w = timebaseView(span / 10 / zoom, mid + pos * span);
    if (w) out[name] = w;
  }
  return out;
}

/**
 * What the Setup.lss window of notebook trace `source` (lssTraceWindows) takes away once the
 * trace's horizontal unit is known (scope.js): in seconds nothing; in another unit (e.g. an FFT's
 * Hz) that window is no time window, so every trace still showing it loses it: `source` itself
 * and its zoom traces (a copy made while the unit was unknown took it), each also losing a home
 * window equal to it. A window that differs (an edit's, a zoom area's, a session's) stays.
 * @param {string} source
 * @param {string|undefined} unit  its horizontal unit (TRC HORUNIT); undefined: not known yet
 * @param {TimeWindow|null|undefined} lss  its Setup.lss window (none: nothing goes)
 * @param {{window?:Object<string, TimeWindow>, homeWindow?:Object<string, TimeWindow>,
 *          zoom?:Object<string, {source:string}>}} state  own and home windows; zoom traces
 * @returns {{window:string[], home:string[]}} the traces whose own window, and whose home window, go
 */
export function staleLssWindows(source, unit, lss, { window = {}, homeWindow = {}, zoom = {} } = {}) {
  const out = { window: [], home: [] };
  if (!isWindow(lss) || typeof unit !== 'string' || isSecondsUnit(unit)) return out;
  const zooms = Object.keys(zoom).filter((z) => zoom[z]?.source === source);
  for (const n of [source, ...zooms]) {
    if (sameWindow(window[n] ?? null, lss)) out.window.push(n);
    if (sameWindow(homeWindow[n] ?? null, lss)) out.home.push(n);
  }
  return out;
}
