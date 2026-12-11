import { deserialize as deserializeBox, serialize as serializeBox } from './textbox.js';
import { formatPerDiv } from './view.js';
import { createHistory } from './history.js';

const SCHEMA = 'oahu.annotations/1';
const COLOR = '#212121';
const WIDTH = 1.5;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const FILL = /^#[\da-f]{8}$/i;
const HEX_COLOR = /^#[\da-f]{6}$/i;
/** Arrow heads, in the order the properties bar offers them: none (a line), at the end, at both ends. */
export const ARROW_HEADS = Object.freeze(['none', 'end', 'both']);

/**
 * Where an annotation point is anchored:
 *   data  on a waveform: its trace, time and value (it follows the trace's time window and scale)
 *   time  not on a waveform, in a time pane: horizontally a time t in the window it follows, the
 *         own window of trace `window` while that trace has one, else (window null, a trace that
 *         follows the timebase or no longer exists) the timebase; vertically a fraction y of the
 *         pane's height. It moves and stretches with the waveforms when time is zoomed or panned.
 *   pane  fixed on screen, fractions x and y of the pane: points in XY and 3D panes (no time
 *         axis), labels, and points saved before time anchors existed
 * @typedef {{space:'data', pane:number, trace:string, t:number, v:number}} DataAnchor
 * @typedef {{space:'time', pane:number, window:string|null, t:number, y:number}} TimeAnchor
 * @typedef {{space:'pane', pane:number, x:number, y:number}} PaneAnchor
 * @typedef {DataAnchor|TimeAnchor|PaneAnchor} Anchor
 * PaneInfo.view is the pane's time window (that of its first trace), in the unit hUnit (default
 * "s"; an FFT first in its pane: "Hz"); a trace's own view, when it has one, places its data anchors
 * and leader lines instead (traceView). The optional fields place
 * time anchors (missing: a time pane whose window is view, see anchorWindow and paneFollows):
 *   time      false for an XY or 3D pane (no time axis: its time anchors are not drawn)
 *   timebase  the timebase window (the global view)
 *   follows   the trace whose own window points placed in the pane follow (its first trace, when
 *             every trace it shows has an own window), or null: the timebase
 *   windows   the own windows of all traces that have one (in any pane, shown or not)
 * @typedef {{index:number, rect:{x:number,y:number,w:number,h:number},
 *   view:{tStart:number,tEnd:number}, hUnit?:string,
 *   traces:Object<string,{center:number,perDiv:number,unit:string,color:string,
 *     view?:{tStart:number,tEnd:number}}>,
 *   time?:boolean, timebase?:{tStart:number,tEnd:number}, follows?:string|null,
 *   windows?:Object<string,{tStart:number,tEnd:number}>}} PaneInfo
 */

function requireValue(condition, message) {
  if (!condition) throw new TypeError(`annotate: ${message}`);
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isString = value => typeof value === 'string' && value.trim().length > 0;
const isPane = value => Number.isInteger(value) && value >= 0;
const isFraction = value => Number.isFinite(value) && value >= 0 && value <= 1;
const own = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;

function normalizeAnchor(anchor, paneOnly = false) {
  requireValue(isObject(anchor) && isPane(anchor.pane), 'anchor needs a valid pane');
  const { space, pane } = anchor;
  if (space === 'pane') {
    const { x, y } = anchor;
    requireValue(isFraction(x) && isFraction(y), 'pane coordinates must be between 0 and 1');
    return { space, pane, x, y };
  }
  if (space === 'time' && !paneOnly) {
    // window: the trace whose own window it follows, null (or missing) for the timebase.
    const { t, y, window = null } = anchor;
    requireValue(Number.isFinite(t) && isFraction(y), 'invalid time anchor');
    requireValue(window === null || isString(window), 'invalid time anchor window');
    return { space, pane, window, t, y };
  }
  requireValue(!paneOnly && space === 'data', 'invalid anchor space');
  const { trace, t, v } = anchor;
  requireValue(isString(trace) && Number.isFinite(t) && Number.isFinite(v), 'invalid data anchor');
  return { space, pane, trace, t, v };
}

function normalizeItem(item) {
  requireValue(isObject(item), 'item must be an object');
  const { id, kind, width = WIDTH } = item;
  // The colour goes into SVG stroke/fill and canvas styles: only #RRGGBB, anything else (e.g. a
  // url(...) from a shared session, which the browser would fetch) becomes the default.
  const color = typeof item.color === 'string' && HEX_COLOR.test(item.color) ? item.color : COLOR;
  requireValue(id === undefined || isString(id), 'id must be a non-empty string');
  if (kind === 'text') {
    const at = normalizeAnchor(item.at);
    let box;
    try {
      box = serializeBox(deserializeBox(item.box));
    } catch (error) {
      throw new TypeError(`annotate: invalid text box: ${error.message}`);
    }
    return { id, kind, at, box };
  }

  // An ellipse is stored like a rectangle: the corners of the box it is inscribed in.
  if (kind === 'arrow' || kind === 'rect' || kind === 'ellipse') {
    const from = normalizeAnchor(item.from);
    const to = normalizeAnchor(item.to);
    requireValue(Number.isFinite(width) && width > 0, 'width must be positive');
    if (kind === 'arrow') {
      // heads: 'end' (one-sided arrow, the default), 'both' (double-sided) or 'none' (a plain line:
      // the Line tool draws an arrow without heads, so it can become an arrow and back).
      const { heads = 'end' } = item;
      requireValue(ARROW_HEADS.includes(heads), 'invalid arrow heads');
      return { id, kind, from, to, color, width, heads };
    }
    const { fill = null } = item;
    requireValue(fill === null || (typeof fill === 'string' && FILL.test(fill)), `invalid ${kind === 'rect' ? 'rectangle' : 'ellipse'} fill`);
    return { id, kind, from, to, color, width, fill };
  }

  requireValue(kind === 'divlabel' || kind === 'scopelabel', 'unknown annotation kind');
  const { pane, trace, text, fontSize } = item;
  requireValue(fontSize === undefined || (Number.isInteger(fontSize) && fontSize >= 8 && fontSize <= 72),
    'label font size must be an integer between 8 and 72');
  const style = fontSize === undefined ? { color } : { color, fontSize };
  const at = normalizeAnchor(item.at, true);
  requireValue(pane === at.pane, 'label pane and anchor pane must match');
  if (kind === 'divlabel') {
    const { axis } = item;
    requireValue(axis === 'x' || axis === 'y', 'invalid division label axis');
    requireValue(trace === null || isString(trace), 'invalid division label trace');
    requireValue(text === null || typeof text === 'string', 'invalid division label text');
    return { id, kind, pane, axis, trace, at, text, ...style };
  }
  const { t, hidden = false, boxed = false, stacked = false } = item;
  // Empty text shows the channel name (see scopeLabelText).
  requireValue(isString(trace) && typeof text === 'string', 'scope label needs a trace and text');
  requireValue(t === null || Number.isFinite(t), 'invalid scope label time');
  requireValue(typeof hidden === 'boolean', 'scope label hidden must be a boolean');
  requireValue(typeof boxed === 'boolean', 'scope label boxed must be a boolean');
  requireValue(typeof stacked === 'boolean', 'scope label stacked must be a boolean');
  // Optional flags are stored only when they differ from the default, so labels saved before they
  // existed stay identical:
  //   hidden: true    the label is turned off (not drawn)
  //   boxed: true     a frame and a white background around the text (default: the text and the
  //                   leader line only)
  //   stacked: true   placed by default at the pane's top-left: the layer stacks such labels below
  //                   each other by their drawn height (at is only a fallback); dragging the label
  //                   places it at `at` for good
  return {
    id, kind, pane, trace, t, text, at, ...style,
    ...(hidden ? { hidden } : {}), ...(boxed ? { boxed } : {}), ...(stacked ? { stacked } : {}),
  };
}

function copyItem(item) {
  if (item.box) return { ...item, at: { ...item.at }, box: { ...item.box } };
  if (item.at) return { ...item, at: { ...item.at } };
  return { ...item, from: { ...item.from }, to: { ...item.to } };
}

/**
 * The annotation list with undo. Every change is one step in `history` (history.js), which the
 * host may share with its own undoable commands (the scope view does): undo() and redo() then act
 * on the most recent step of either kind. Without one, a private 200-step history is used.
 * Listeners (subscribe) are told what kind of change it was:
 *   'edit'     add, update, remove, clear or replace (a new state, made in the drawing as it is now)
 *   'restore'  undo or redo of a step: a list a step recorded, also when a host step puts it back
 *              with those calls while the shared history undoes or redoes it (history.restoring)
 *   'adjust'   adjust (no undo step)
 *   'load'     load (a new timeline)
 * @param {Object[]} [items]
 * @param {{history?: ReturnType<typeof createHistory>}} [o]
 */
export function createAnnotations(items = [], { history = createHistory() } = {}) {
  let nextId = 1;
  const listeners = new Set();

  function assignId(usedIds) {
    let id;
    do {
      id = `annotation-${nextId++}`;
    } while (usedIds.has(id));
    return id;
  }

  function readItems(input) {
    requireValue(Array.isArray(input), 'items must be an array');
    const ids = new Set();
    const normalized = Array.from(input, normalizeItem);
    for (const item of normalized) {
      if (item.id === undefined) continue;
      requireValue(!ids.has(item.id), 'duplicate id');
      ids.add(item.id);
    }
    for (const item of normalized) item.id ??= assignId(ids);
    return normalized;
  }

  let current = readItems(items);

  function notify(change) {
    for (const listener of [...listeners]) listener(change);
  }

  function set(items, change = 'restore') {
    current = items;
    notify(change);
  }

  function commit(next) {
    const before = current;
    current = next;
    // Recorded before the listeners run, so they see canUndo() already true.
    history.push({ undo: () => set(before), redo: () => set(next) });
    notify(history.restoring?.() === true ? 'restore' : 'edit');
  }

  return {
    list: () => current.map(copyItem),
    get(id) {
      requireValue(isString(id), 'id must be a non-empty string');
      const item = current.find(item => item.id === id);
      return item && copyItem(item);
    },
    add(item) {
      const next = normalizeItem(item);
      const ids = new Set(current.map(item => item.id));
      requireValue(!ids.has(next.id), 'duplicate id');
      next.id ??= assignId(ids);
      commit([...current, next]);
      return next.id;
    },
    update(id, patch) {
      requireValue(isString(id), 'id must be a non-empty string');
      requireValue(isObject(patch), 'patch must be an object');
      const index = current.findIndex(item => item.id === id);
      requireValue(index !== -1, 'unknown id');
      requireValue(!Object.hasOwn(patch, 'id') || patch.id === id, 'cannot change an id');
      const next = normalizeItem({ ...current[index], ...patch });
      if (JSON.stringify(next) === JSON.stringify(current[index])) return;
      commit(current.map((item, i) => i === index ? next : item));
    },
    remove(id) {
      requireValue(isString(id), 'id must be a non-empty string');
      const next = current.filter(item => item.id !== id);
      if (next.length !== current.length) commit(next);
    },
    clear() {
      if (current.length) commit([]);
    },
    /**
     * Replace the whole list (checked like load; ids kept) as one change (one undo step), e.g. a
     * host step putting back the annotations it changed.
     */
    replace(items) {
      const next = readItems(items);
      if (JSON.stringify(next) !== JSON.stringify(current)) commit(next);
    },
    /**
     * Replace the whole list (checked like load; ids kept) without an undo step: what follows from
     * a change that is not undoable itself (the pane font: texts moved to fit). Undo and redo still
     * bring back the lists their steps recorded; the host adjusts those again (the layer's refit).
     */
    adjust(items) {
      const next = readItems(items);
      if (JSON.stringify(next) !== JSON.stringify(current)) set(next, 'adjust');
    },
    // The shared timeline: the most recent step may be another kind of change (see above).
    undo: () => history.undo(),
    redo: () => history.redo(),
    canUndo: () => history.canUndo(),
    canRedo: () => history.canRedo(),
    serialize: () => ({ schema: SCHEMA, items: current.map(copyItem) }),
    load(json) {
      requireValue(isObject(json) && json.schema === SCHEMA, 'unsupported schema');
      current = readItems(json.items);
      history.clear(); // a loaded session starts a new timeline (scope steps included)
      notify('load');
    },
    /** fn(change) after every change: 'edit' | 'restore' | 'adjust' | 'load' (see above). */
    subscribe(fn) {
      requireValue(typeof fn === 'function', 'subscriber must be a function');
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const isWindow = view => isObject(view) && Number.isFinite(view.tStart) && Number.isFinite(view.tEnd) &&
  view.tEnd > view.tStart;

/**
 * Time window a trace of a pane is drawn with: its own (traces[name].view, a trace with its own
 * time window) when valid, else the pane's.
 * @param {PaneInfo} pane
 * @param {string} trace
 */
export function traceView(pane, trace) {
  const view = own(pane?.traces, trace)?.view;
  return isWindow(view) ? view : pane?.view;
}

/** Whether a pane has a time axis (PaneInfo.time: false for XY and 3D panes). */
export function hasTimeAxis(pane) {
  return Boolean(pane) && pane.time !== false;
}

/**
 * Time window a time anchor that follows trace `name` (null: the timebase) is placed with in
 * `pane`: the trace's own window (pane.windows) while it has one, else the timebase (pane.timebase;
 * the pane's view when the host gives none). A name no trace has, or a prototype name, gives the
 * timebase.
 * @param {PaneInfo} pane
 * @param {string|null} name
 */
export function anchorWindow(pane, name) {
  const timebase = isWindow(pane?.timebase) ? pane.timebase : pane?.view;
  const view = typeof name === 'string' ? own(pane?.windows, name) : undefined;
  return isWindow(view) ? view : timebase;
}

/**
 * Whether time pane `pane` shows the window a time anchor that follows trace `name` (null: the
 * timebase) is placed with (anchorWindow), so the wheel there moves it with the waveforms: a pane
 * that shows no trace shows either; else trace `name`'s own window when the pane shows that trace
 * (or follows it), or the timebase window when it shows a trace that follows the timebase (none in
 * pane.windows; pane.follows null, as the host works it out from all the traces the pane shows).
 * A name whose trace has no own window (any more, or no such trace) follows the timebase. A pane
 * without windows in its PaneInfo shows the timebase.
 * @param {PaneInfo} pane
 * @param {string|null} name
 */
export function showsWindow(pane, name) {
  const shown = Object.keys(pane?.traces ?? {});
  const hasOwn = trace => isWindow(own(pane?.windows, trace));
  if (!shown.length) return true;
  if (typeof name === 'string' && hasOwn(name)) return shown.includes(name) || pane.follows === name;
  return pane.follows === null || shown.some(trace => !hasOwn(trace));
}

/**
 * The window a point placed now in `pane` (not on a waveform) follows, as a time anchor's `window`:
 * the trace pane.follows names, when that trace has an own window in pane.windows (the host names
 * one only when every trace the pane shows has an own window), else null: the timebase.
 * @param {PaneInfo} pane
 * @returns {string|null}
 */
export function paneFollows(pane) {
  const name = pane?.follows;
  return isString(name) && isWindow(own(pane.windows, name)) ? name : null;
}

/** The window trace `trace`'s waveform is drawn with, as a time anchor's `window`: its own, else null. */
function traceWindow(pane, trace) {
  return isString(trace) && isWindow(own(pane?.windows, trace)) ? trace : null;
}

/**
 * Time anchor `anchor` following `window` instead, at the same fraction of the window it follows
 * now (so at the same place across a pane's width while both windows are drawn over it), and at
 * the same height. null when either window is not valid.
 */
function rewindow(anchor, pane, window) {
  const from = anchorWindow(pane, anchor.window);
  const to = anchorWindow(pane, window);
  if (!isWindow(from) || !isWindow(to)) return null;
  const x = (anchor.t - from.tStart) / (from.tEnd - from.tStart);
  const t = to.tStart + x * (to.tEnd - to.tStart);
  return Number.isFinite(t) ? { ...anchor, window, t } : null;
}

/**
 * An arrow, line, rectangle or circle as it is made or changed: a point not on a waveform (a time
 * anchor) in the same pane as its other point on a waveform follows the window that waveform is
 * drawn with (its trace's own window, an FFT's frequency window; else the timebase), at the same
 * place. So the item keeps its shape when only that window changes, and its points go together with
 * that trace to the pane it moves to (followTraces), which shows that window. `item` itself when
 * there is nothing to change.
 * @param {Object} item
 * @param {Map<number, PaneInfo>} panes  by pane index
 * @returns {Object}
 */
export function withTraceWindow(item, panes) {
  if (!isObject(item?.from) || !isObject(item?.to)) return item;
  const out = { ...item };
  for (const [key, other] of [['from', 'to'], ['to', 'from']]) {
    const anchor = item[key];
    const data = item[other];
    if (anchor.space !== 'time' || data.space !== 'data' || anchor.pane !== data.pane) continue;
    const pane = panes.get(anchor.pane);
    if (!hasTimeAxis(pane)) continue;
    const window = traceWindow(pane, data.trace);
    if (anchor.window !== window) out[key] = rewindow(anchor, pane, window) ?? anchor;
  }
  return out.from === item.from && out.to === item.to ? item : out;
}

/**
 * The trace whose own time window points placed in a time pane showing traces `inPane` (in order)
 * follow, as PaneInfo.follows: its first trace when every one of them has an own window; null (the
 * timebase) when one follows the timebase or the pane shows none, as a wheel turn there then acts
 * on the timebase (zoom.js windowTargets).
 * @param {string[]} inPane
 * @param {(name:string) => boolean} hasOwn  the trace has its own time window
 * @returns {string|null}
 */
export function followedWindow(inPane, hasOwn) {
  return inPane.length > 0 && inPane.every(name => hasOwn(name)) ? inPane[0] : null;
}

export function anchorToPoint(anchor, pane) {
  if (!pane || anchor.pane !== (pane.index ?? 0)) return null;
  const { rect, traces } = pane;
  if (anchor.space === 'pane') {
    return { x: rect.x + anchor.x * rect.w, y: rect.y + anchor.y * rect.h };
  }
  if (anchor.space === 'time') {
    // XY and 3D panes have no time axis: not drawn there (like a data anchor's hidden trace); nor
    // in a time pane whose traces are on another window (a trace moved in from another pane: an
    // FFT's Hz where the point was placed on the timebase), which the wheel there would not move.
    if (!hasTimeAxis(pane) || !showsWindow(pane, anchor.window)) return null;
    const view = anchorWindow(pane, anchor.window);
    if (!isWindow(view)) return null;
    return {
      x: rect.x + (anchor.t - view.tStart) / (view.tEnd - view.tStart) * rect.w,
      y: rect.y + anchor.y * rect.h,
    };
  }
  requireValue(anchor.space === 'data', 'invalid anchor space');
  const trace = own(traces, anchor.trace);
  if (!trace) return null;
  const view = traceView(pane, anchor.trace);
  return {
    x: rect.x + (anchor.t - view.tStart) / (view.tEnd - view.tStart) * rect.w,
    y: rect.y + rect.h / 2 - (anchor.v - trace.center) / trace.perDiv * (rect.h / 8),
  };
}

/**
 * The anchor of a point (layer px) in `pane`: 'pane' (fractions, not clamped), 'data' on `trace`,
 * or 'time' following the window of `trace` (a time anchor's window: null for the timebase; y not
 * clamped). null when the pane does not show the trace (data) or has no time axis (time).
 */
export function pointToAnchor(point, pane, space, trace) {
  if (!pane) return null;
  const { rect, traces } = pane;
  const index = pane.index ?? 0;
  const x = (point.x - rect.x) / rect.w;
  const y = (point.y - rect.y) / rect.h;
  if (space === 'pane') return { space, pane: index, x, y };
  if (space === 'time') {
    const window = typeof trace === 'string' ? trace : null;
    const view = hasTimeAxis(pane) ? anchorWindow(pane, window) : null;
    if (!isWindow(view)) return null;
    return { space, pane: index, window, t: view.tStart + x * (view.tEnd - view.tStart), y };
  }
  requireValue(space === 'data', 'invalid anchor space');
  const frame = own(traces, trace);
  if (!frame) return null;
  const view = traceView(pane, trace);
  return {
    space, pane: index, trace, t: view.tStart + x * (view.tEnd - view.tStart),
    v: frame.center + (0.5 - y) * 8 * frame.perDiv,
  };
}

export function divLabelText(item, pane) {
  if (item.text !== null) return item.text;
  if (!pane) return '';
  if (item.axis === 'x') return formatPerDiv((pane.view.tEnd - pane.view.tStart) / 10, pane.hUnit || 's');
  const trace = own(pane.traces, item.trace);
  return trace ? formatPerDiv(trace.perDiv, trace.unit) : '';
}

/**
 * Text a scope label shows: its own text, or when that is empty the channel name, i.e. the
 * trace's signal name (alias) in the pane info, else the trace name ("C1").
 * @param {{trace:string, text:string}} item
 * @param {PaneInfo} [pane]  traces may carry {alias}
 */
export function scopeLabelText(item, pane) {
  if (item.text.trim()) return item.text;
  const alias = own(pane?.traces, item.trace)?.alias;
  return typeof alias === 'string' && alias.trim() ? alias.trim() : item.trace;
}

// ---- Scope label geometry (DOM-free; the layer draws it on screen and in the PNG) -------------

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Leader line of a scope label, from where it meets the label to the point on the waveform:
 * `target` is the label's box when it is boxed, else the bounds of its text. Both ends carry a
 * filled dot of `radius` = max(2, 1.5 x line width) px in the line's colour. null when the point
 * lies inside the target (there is no line to draw).
 * @param {{x:number, y:number}} point                    on the waveform
 * @param {{x:number, y:number, w:number, h:number}} target
 * @param {number} [width]                                line width (px)
 * @returns {{from:{x:number,y:number}, to:{x:number,y:number}, radius:number}|null}
 */
export function leaderLine(point, target, width = WIDTH) {
  const from = { x: clamp(point.x, target.x, target.x + target.w), y: clamp(point.y, target.y, target.y + target.h) };
  if (from.x === point.x && from.y === point.y) return null;
  return { from, to: { x: point.x, y: point.y }, radius: Math.max(2, 1.5 * width) };
}

const STACK_X = 0.02;   // stacked scope labels: left edge, as a fraction of the pane width
const STACK_TOP = 0.04; // top of the first one, as a fraction of the pane height
const STACK_GAP = 3;    // px between stacked labels (and between columns)

/**
 * Positions of the scope labels placed by default (stacked: true): in each pane, from the top-left
 * corner downwards in list order, each below the previous one by its drawn height, in a further
 * column when the pane is full, and around whatever is in the way: labels placed by hand and the
 * pane's legend (pane.legend, wherever its corner is); where a further column does not fit, over
 * the legend at the pane's right edge (or in a narrow pane, in the last column), clear of the
 * stacked labels. Labels placed by hand keep their position.
 * Returns the items with the stacked labels' `at` resolved (pane fractions).
 * @param {Object[]} items  annotations as drawn (scope labels already in the pane of their trace)
 * @param {Map<number, {rect:{x:number,y:number,w:number,h:number},
 *          legend?:{x:number,y:number,w:number,h:number}|null}>} panes  by pane index
 * @param {(item:Object) => {bounds:{x:number,y:number,w:number,h:number}}|null|undefined} size
 *        the label as it would be drawn (for a stacked one only its width and height count)
 */
export function stackLabels(items, panes, size) {
  const byPane = new Map();
  const fixed = new Map();
  for (const item of items) {
    if (item?.kind !== 'scopelabel') continue;
    const pane = panes.get(item.at.pane);
    if (!pane) continue;
    if (item.stacked) {
      if (!byPane.has(pane)) byPane.set(pane, []);
      byPane.get(pane).push(item);
    } else {
      const bounds = size(item)?.bounds;
      if (bounds) fixed.set(pane, [...(fixed.get(pane) ?? []), bounds]);
    }
  }
  const placed = new Map();
  for (const [pane, labels] of byPane) {
    const { rect } = pane;
    const top = rect.y + STACK_TOP * rect.h;
    const taken = [...(fixed.get(pane) ?? []), ...(pane.legend ? [pane.legend] : [])];
    let x = rect.x + STACK_X * rect.w;
    let y = top;
    let column = 0; // width of the widest label in the current column
    const stacked = []; // the labels stacked in this pane so far
    for (const item of labels) {
      const bounds = size(item)?.bounds;
      if (!bounds) continue;
      const { w, h } = bounds;
      let blocker = null;
      let avoid = taken;
      for (let guard = 0; guard < 64; guard++) {
        if (y > top && y + h > rect.y + rect.h) {
          // No room below: a further column, right of this one's labels (or, while it has none,
          // right of what was in the way), when the label fits there. Else from the top again,
          // over the legend and the labels placed by hand but clear of the stacked ones: at the
          // pane's right edge, where a legend's lines (left-aligned) are shortest, when that is
          // right of this column's labels; else (a narrow pane: it would be drawn back over them)
          // in this column. When that is full, below them (moved up into the pane as far as it
          // needs).
          const next = column ? x + column + STACK_GAP : Math.max(x + STACK_GAP, blocker ? blocker.x + blocker.w + STACK_GAP : -Infinity);
          const edge = rect.x + rect.w - w;
          if (next + w <= rect.x + rect.w) {
            x = next;
            column = 0;
          } else if (avoid !== stacked) {
            avoid = stacked;
            if (edge >= x + column + STACK_GAP) {
              x = edge;
              column = 0;
            }
          } else break;
          y = top;
          blocker = null;
        }
        const hit = avoid.find(other => overlaps({ x, y, w, h }, other));
        if (!hit) break;
        blocker = hit;
        y = hit.y + hit.h + STACK_GAP;
      }
      taken.push({ x, y, w, h });
      stacked.push({ x, y, w, h });
      column = Math.max(column, w);
      placed.set(item, {
        ...item,
        at: { ...item.at, x: clamp((x - rect.x) / rect.w, 0, 1), y: clamp((y - rect.y) / rect.h, 0, 1) },
      });
      y += h + STACK_GAP;
    }
  }
  return items.map(item => placed.get(item) ?? item);
}

/** The scope label of a trace: the one imported from Setup.lss (scope-label-<trace>) first. */
export function findScopeLabel(items, trace) {
  const labels = items.filter(item => item.kind === 'scopelabel' && item.trace === trace);
  return labels.find(item => item.id === `scope-label-${trace}`) ?? labels[0] ?? null;
}

/**
 * The annotation changes that let a trace go away (a zoom trace is deleted), so nothing points at
 * it any more and a later trace reusing its name inherits nothing:
 *   {remove: id}      its scope labels
 *   {id, patch}       items with a data anchor on it, or a time anchor that follows its window:
 *                     that anchor stays where the trace's window (and, for a data anchor, its
 *                     frame, clamped to the pane's height) puts it on screen now. It becomes a time
 *                     anchor (same pane) that follows the window `panes` gives for its pane from
 *                     then on (the scope gives one for every pane: that of the traces it shows
 *                     as a time pane, also for an XY or 3D pane or one the layout has set aside);
 *                     in a pane `panes` does not give, a pane anchor, clamped to the pane. A
 *                     division label that showed the trace's scale shows no trace's
 * Items the user drew are never removed: one that was hidden (the trace is off, or in another pane
 * than the anchor's) shows again at that place.
 * @param {Object[]} items      annotations (annotations.list())
 * @param {string} trace
 * @param {{window?:{tStart:number,tEnd:number}|null, frame?:{center:number,perDiv:number}|null,
 *   panes?:Map<number,{window:string|null, view:{tStart:number,tEnd:number}}>}} [o]
 *   the trace's time window and vertical frame (missing: the anchor goes to the middle), and the
 *   window each pane follows once the trace is gone (a time anchor's window and where it is)
 * @returns {Array<{remove:string}|{id:string, patch:Object}>}
 */
export function detachTraceEdits(items, trace, { window = null, frame = null, panes = null } = {}) {
  const span = isWindow(window) ? window.tEnd - window.tStart : NaN;
  const framed = isObject(frame) && Number.isFinite(frame.center) && Number.isFinite(frame.perDiv) && frame.perDiv > 0;
  const detach = anchor => {
    const x = span > 0 ? (anchor.t - window.tStart) / span : 0.5;
    const y = clamp(anchor.space === 'time' ? anchor.y
      : framed ? 0.5 - (anchor.v - frame.center) / frame.perDiv / 8 : 0.5, 0, 1);
    const follow = panes instanceof Map ? panes.get(anchor.pane) : null;
    if (isObject(follow) && isWindow(follow.view) && (follow.window === null || isString(follow.window))) {
      // Where it is on screen now (also outside the pane: it is clipped as before).
      const { tStart, tEnd } = follow.view;
      const t = tStart + x * (tEnd - tStart);
      return {
        space: 'time', pane: anchor.pane, window: follow.window,
        t: Number.isFinite(t) ? t : tStart + clamp(x, 0, 1) * (tEnd - tStart), y,
      };
    }
    return { space: 'pane', pane: anchor.pane, x: clamp(x, 0, 1), y };
  };
  const onTrace = anchor => isObject(anchor) && ((anchor.space === 'data' && anchor.trace === trace) ||
    (anchor.space === 'time' && anchor.window === trace));
  const out = [];
  for (const item of items) {
    if (item.kind === 'scopelabel') {
      if (item.trace === trace) out.push({ remove: item.id });
      continue;
    }
    if (item.kind === 'divlabel') {
      if (item.trace === trace) out.push({ id: item.id, patch: { trace: null } });
      continue;
    }
    const keys = ['at', 'from', 'to'].filter(key => onTrace(item[key]));
    if (!keys.length) continue;
    out.push({ id: item.id, patch: Object.fromEntries(keys.map(key => [key, detach(item[key])])) });
  }
  return out;
}

/**
 * Names of the traces annotations point at: scope labels, division labels showing a trace's
 * scale, data anchors, time anchors following a trace's window. A new trace must not take one of
 * these names (it would inherit them).
 * @param {Object[]} items
 * @returns {Set<string>}
 */
export function annotationTraces(items) {
  const out = new Set();
  for (const item of items ?? []) {
    if (!isObject(item)) continue;
    if ((item.kind === 'scopelabel' || item.kind === 'divlabel') && isString(item.trace)) out.add(item.trace);
    for (const key of ['at', 'from', 'to']) {
      const anchor = item[key];
      if (isObject(anchor) && anchor.space === 'data' && isString(anchor.trace)) out.add(anchor.trace);
      if (isObject(anchor) && anchor.space === 'time' && isString(anchor.window)) out.add(anchor.window);
    }
  }
  return out;
}

/**
 * An item as drawn after the traces it points at moved to other panes (a layout change, a trace
 * box dragged, a session or preset): each data anchor goes to the pane that now shows its trace,
 * and so does each time anchor that follows a trace's window (it stays on that trace's axis, an
 * FFT's Hz, as the wheel on that pane moves it); the item's other pane and time anchors in the pane
 * it left go along (a time anchor keeps the window it follows), so the item keeps pointing at the
 * same place on the waveform. A time anchor that goes along into a pane that does not show the
 * window it follows (the timebase, where an FFT alone now is), where it would not be drawn
 * (anchorToPoint) and the whole item with it, is drawn following the window of the trace it went
 * along with instead, as far across the pane as its own window puts it now and as high (an item
 * made before withTraceWindow, or whose point on a deleted trace became a time anchor); moved or
 * resized, it is stored so. Anchors on a trace shown in their own pane stay, and so do data
 * anchors on a trace shown nowhere (off).
 * Scope labels have their own rule (the layer's placeLabel). Returns `item` itself when nothing
 * moves; the stored item is not changed.
 * @param {Object} item
 * @param {Map<number, PaneInfo>} panes  by pane index
 * @returns {Object}
 */
export function followTraces(item, panes) {
  const keys = ['at', 'from', 'to'].filter(key => isObject(item?.[key]));
  // The trace an anchor stays with: a data anchor's, or the one whose window a time anchor follows.
  const traceOf = anchor => (anchor.space === 'data' ? anchor.trace
    : anchor.space === 'time' && isString(anchor.window) ? anchor.window : null);
  const moved = new Map(); // pane left -> the pane that shows the trace now, and that trace
  const placed = new Set(); // keys whose trace places them
  const out = { ...item };
  for (const key of keys) {
    const anchor = item[key];
    const trace = traceOf(anchor);
    if (trace === null) continue;
    if (own(panes.get(anchor.pane)?.traces, trace)) { placed.add(key); continue; }
    const home = [...panes.values()].find(pane => own(pane.traces, trace));
    if (!home) {
      if (anchor.space === 'data') placed.add(key);
      continue;
    }
    out[key] = { ...anchor, pane: home.index ?? 0 };
    placed.add(key);
    if (!moved.has(anchor.pane)) moved.set(anchor.pane, { home, trace });
  }
  if (!moved.size) return item;
  for (const key of keys) {
    const anchor = item[key];
    if (placed.has(key) || (anchor.space !== 'pane' && anchor.space !== 'time') || !moved.has(anchor.pane)) continue;
    const { home, trace } = moved.get(anchor.pane);
    out[key] = { ...anchor, pane: home.index ?? 0 };
    if (anchor.space === 'time' && hasTimeAxis(home) && !showsWindow(home, anchor.window)) {
      out[key] = rewindow(out[key], home, traceWindow(home, trace)) ?? out[key];
    }
  }
  return out;
}

/**
 * The annotations to load from an LNB session that may belong to another file ('different' or
 * 'unknown'): the session's items, except its scope labels and items anchored to traces this file
 * does not have (they could never be drawn, and would be saved again with this notebook), plus
 * this notebook's scope labels of the traces in `keepFor` that the session has no label for (the
 * banner says only traces with the same names are restored). A kept label whose id the session
 * also uses gets a new one (no id: the list assigns it). A time anchor that follows the window of a
 * trace this file does not have stays: it follows the timebase (anchorWindow). Items with a point
 * the file would draw in another horizontal unit than it was placed in (`unitMoved`, zoom.js: on
 * or following a trace that is in Hz here and was in seconds there, or the reverse; following the
 * window of a trace in Hz that this file lacks) go too, for the same reason: their times would land
 * far outside every pane.
 * @param {Object[]} current           annotations.list() of the open notebook
 * @param {Object[]} incoming          the session's items, normalised (createAnnotations().load)
 * @param {Iterable<string>} traces    the file's traces after the session is applied
 * @param {Iterable<string>} [keepFor] traces whose current labels may stay (default: traces)
 * @param {(name:string) => boolean} [unitMoved]  points on or following trace `name` were placed in
 *        another unit (default: none)
 * @returns {Object[]}
 */
export function mergeSessionAnnotations(current, incoming, traces, keepFor = traces, unitMoved = () => false,
  { skipped, wrongAxis } = {}) {
  const names = new Set(traces);
  const keep = new Set(keepFor);
  const onFile = anchor => !isObject(anchor) ||
    (anchor.space === 'data' ? names.has(anchor.trace) && !unitMoved(anchor.trace)
      : anchor.space !== 'time' || !isString(anchor.window) || !unitMoved(anchor.window));
  const items = incoming.filter(item => (item.kind === 'scopelabel' ? names.has(item.trace)
    : ['at', 'from', 'to'].every(key => onFile(item[key])))).map((item) => {
    if (item.kind === 'divlabel' && skipped?.has(item.trace)) return { ...item, trace: null };
    if (item.kind === 'scopelabel' && wrongAxis?.has(item.trace)) return { ...item, t: null };
    return item;
  });
  const covered = new Set(items.filter(item => item.kind === 'scopelabel').map(item => item.trace));
  const ids = new Set(items.map(item => item.id));
  const kept = current.filter(item => item.kind === 'scopelabel' && keep.has(item.trace) && !covered.has(item.trace))
    .map(({ id, ...rest }) => (ids.has(id) ? rest : { id, ...rest }));
  return [...kept, ...items];
}

/**
 * keepFor of mergeSessionAnnotations: the file's traces after the session is applied, without
 * the zoom traces when the session replaced them (it has a zooms list, see preset applySession).
 * A session without one (saved before zoom traces, or written by hand) keeps the zoom traces as
 * they are, and so their labels.
 * @param {string[]} traces                   the file's traces after the session is applied
 * @param {(name:string) => boolean} isZoom
 * @param {boolean} replacesZooms             the session has a zooms list
 * @returns {string[]}
 */
export function labelTracesKept(traces, isZoom, replacesZooms) {
  return replacesZooms ? traces.filter(name => !isZoom(name)) : traces;
}

const LABEL_X = 0.02;      // scope labels stack at the pane's top-left, like importScopeLabels
const labelY = k => Math.min(1, 0.04 + 0.06 * k);

/**
 * The change the trace editor's label section makes, as one annotation operation (one undo step):
 *   {id, patch}  update the trace's label (on/off, box, text)
 *   {add: item}  turning on a trace that has no label: a new one in the trace's pane, stacked
 *                below the labels already at the pane's top-left (the layer stacks it by drawn
 *                height), with a leader to the trace at a time inside the current view
 *   null         nothing changes (also: turning off a trace that has no label)
 * @param {Object[]} items                  annotations.list()
 * @param {Object} o
 * @param {string} o.trace
 * @param {boolean} o.on
 * @param {string} o.text                  "" shows the channel name
 * @param {boolean} [o.boxed]              frame and white background (default false)
 * @param {number} o.pane                  the trace's pane
 * @param {Object<string,number>} [o.paneOf] panes of all traces (labels follow their trace)
 * @param {{tStart:number,tEnd:number}|null} [o.view]
 * @param {string} [o.color]               the trace colour
 */
export function scopeLabelEdit(items, {
  trace, on, text, boxed = false, pane, paneOf = {}, view = null, color = COLOR,
}) {
  const value = typeof text === 'string' ? text.trim() : '';
  const current = findScopeLabel(items, trace);
  if (current) {
    const patch = {};
    if (Boolean(current.hidden) === Boolean(on)) patch.hidden = !on;
    if (Boolean(current.boxed) !== Boolean(boxed)) patch.boxed = Boolean(boxed);
    if (current.text !== value) patch.text = value;
    return Object.keys(patch).length ? { id: current.id, patch } : null;
  }
  if (!on || !isPane(pane)) return null;
  // Fallback position (the layer stacks the label by drawn height): the first slot that no label
  // of this pane at the left edge holds, hidden ones included (they may be turned on later).
  const taken = items.filter(item => item.kind === 'scopelabel' &&
    (own(paneOf, item.trace) ?? item.pane) === pane && item.at.x < 0.2).map(item => item.at.y);
  let k = 0;
  while (k < 15 && taken.some(y => Math.abs(y - labelY(k)) < 0.03)) k++;
  const ids = new Set(items.map(item => item.id));
  let id = `scope-label-${trace}`;
  for (let n = 2; ids.has(id); n++) id = `scope-label-${trace}-${n}`;
  const span = view ? view.tEnd - view.tStart : NaN;
  return {
    add: {
      id, kind: 'scopelabel', pane, trace,
      t: span > 0 ? view.tStart + 0.2 * span : null,
      text: value,
      at: { space: 'pane', pane, x: LABEL_X, y: labelY(k) },
      color: isString(color) ? color : COLOR,
      ...(boxed ? { boxed: true } : {}),
      stacked: true,
    },
  };
}

/**
 * The scope labels that follow a trace colour change: `before` and `after` map trace names to
 * their old and new colours; a label of such a trace that shows the old colour (any case) takes the
 * new one, with its leader and dots. A label given another colour keeps it.
 * @param {Object[]} items                annotations.list()
 * @param {Object<string,string>} before
 * @param {Object<string,string>} after
 * @returns {{id:string, patch:{color:string}}[]}
 */
export function scopeLabelRecolor(items, before, after) {
  const same = (a, b) => isString(a) && isString(b) && a.toUpperCase() === b.toUpperCase();
  return items.filter(item => item.kind === 'scopelabel' && isString(own(after, item.trace)) &&
    same(item.color, own(before, item.trace)) && !same(item.color, own(after, item.trace)))
    .map(item => ({ id: item.id, patch: { color: after[item.trace] } }));
}

export function parseLabelsPosition(value) {
  if (Number.isFinite(value)) return { t: value, rest: '' };
  if (typeof value !== 'string') return null;
  const separator = value.indexOf('|');
  const time = (separator < 0 ? value : value.slice(0, separator)).trim();
  if (!DECIMAL.test(time)) return null;
  const t = Number(time);
  if (!Number.isFinite(t)) return null;
  return { t, rest: separator < 0 ? '' : value.slice(separator + 1) };
}

export function importScopeLabels(lss, paneOf, colors) {
  const values = lss?.values ?? {};
  const positions = new Map(); // lower-case short trace name -> first LabelsPosition
  const byPath = new Map();    // lower-case property path -> LabelsPosition (paths in any case)
  for (const [key, value] of Object.entries(values)) {
    const match = /(?:^|\.)([^.]+)\.LabelsPosition$/i.exec(key);
    if (!match) continue;
    if (!byPath.has(key.toLowerCase())) byPath.set(key.toLowerCase(), value);
    if (!positions.has(match[1].toLowerCase())) positions.set(match[1].toLowerCase(), value);
  }
  const counts = new Map();
  const items = [];
  // Labels the scope shows (ViewLabels) first; labels it hides are imported hidden, stacked below
  // them, so turning one on in the trace editor restores the scope's text and leader time.
  for (const shown of [true, false]) {
    for (const [trace, info] of Object.entries(lss?.traces ?? {})) {
      const pane = own(paneOf, trace);
      if ((info.viewLabels === true) !== shown || !isString(info.label) || !isPane(pane)) continue;
      // Prefer the path chosen by parseLss when two objects share a short trace name.
      const value = byPath.get(`${info.path}.LabelsPosition`.toLowerCase()) ?? positions.get(trace.toLowerCase());
      const k = counts.get(pane) ?? 0;
      counts.set(pane, k + 1);
      items.push({
        id: `scope-label-${trace}`, kind: 'scopelabel', pane, trace,
        t: parseLabelsPosition(value)?.t ?? null, text: info.label,
        at: { space: 'pane', pane, x: LABEL_X, y: labelY(k) },
        color: own(colors, trace) ?? COLOR,
        ...(shown ? {} : { hidden: true }),
        stacked: true, // the layer stacks the labels of a pane by their drawn height
      });
    }
  }
  return items;
}

// ---- Line and arrow geometry (DOM-free) ---------------------------------------------------------

/** Unit steps of the eight directions at multiples of 45° (screen y grows downwards). */
const DIRECTIONS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

/**
 * Shift held while a line or an arrow is drawn or one of its ends is dragged: the end point at the
 * multiple of 45° from `start` nearest to the direction of `point`, as far along that direction as
 * the pointer is (its projection onto it). Horizontal and vertical results are exact (the other
 * coordinate is `start`'s); diagonal ones have |dx| = |dy|. `start` itself when the two coincide.
 * @param {{x:number, y:number}} start  the end that stays
 * @param {{x:number, y:number}} point  the pointer
 * @returns {{x:number, y:number}}
 */
export function snapAngle(start, point) {
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  if (!dx && !dy) return { x: start.x, y: start.y };
  const octant = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
  const [ux, uy] = DIRECTIONS[octant];
  if (!uy) return { x: point.x, y: start.y };
  if (!ux) return { x: start.x, y: point.y };
  const along = Math.max(0, (dx * ux + dy * uy) / 2);
  return { x: start.x + along * ux, y: start.y + along * uy };
}

/**
 * The point of the segment from `start` to `end` farthest from `start` that is still inside `rect`
 * (edges included): `end` when it is inside, else where the segment leaves the rectangle. The
 * direction is kept, so a line snapped to 45° stays at that angle. `start` must lie inside `rect`.
 * @param {{x:number, y:number}} start
 * @param {{x:number, y:number}} end
 * @param {{x:number, y:number, w:number, h:number}} rect
 * @returns {{x:number, y:number}}
 */
export function limitToRect(start, end, rect) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let k = 1;
  if (dx > 0) k = Math.min(k, (rect.x + rect.w - start.x) / dx);
  if (dx < 0) k = Math.min(k, (rect.x - start.x) / dx);
  if (dy > 0) k = Math.min(k, (rect.y + rect.h - start.y) / dy);
  if (dy < 0) k = Math.min(k, (rect.y - start.y) / dy);
  k = clamp(k, 0, 1);
  if (k === 1) return { x: end.x, y: end.y };
  return { x: dx ? start.x + k * dx : end.x, y: dy ? start.y + k * dy : end.y };
}

const inRect = (rect, point) => point.x >= rect.x && point.x <= rect.x + rect.w &&
  point.y >= rect.y && point.y <= rect.y + rect.h;
const paneAt = (panes, point) => [...panes.values()].find(({ rect }) => inRect(rect, point));

/**
 * Shift held while a line or an arrow is drawn or one of its ends is dragged: the anchor of the
 * moving end, at a multiple of 45° from `fixed` (snapAngle). It stays where it lands when that is
 * the pane of `fixed` or the pane under the pointer; anywhere else (between or outside the panes,
 * or in a third pane the snapped direction crosses) it is cut back along the same direction to the
 * edge of the pane of `fixed` (limitToRect). Anchored like `fixed`: to its trace when the end's
 * pane shows that trace; else (not snapped to a trace) a pane anchor when `fixed` is one or the
 * end's pane has no time axis, otherwise a time anchor following the window of `fixed` (in its
 * pane) or of the end's pane (timeAnchorAt), so a horizontal or vertical line stays so when the
 * view changes. null when `fixed` is not shown, or when the end would have to be cut back but
 * `fixed` lies outside its pane: the caller then places the end freely.
 * @param {Anchor} fixed                      the end that stays
 * @param {{x:number, y:number}} point        the pointer (layer px)
 * @param {Map<number, PaneInfo>} panes       by pane index
 * @returns {Anchor|null}
 */
export function angledAnchor(fixed, point, panes) {
  const home = panes.get(fixed.pane);
  const start = anchorToPoint(fixed, home);
  if (!start) return null;
  let end = snapAngle(start, point);
  let pane = paneAt(panes, end);
  if (!pane || (pane !== home && pane !== paneAt(panes, point))) {
    if (!inRect(home.rect, start)) return null;
    pane = home;
    end = limitToRect(start, end, home.rect);
  }
  const data = fixed.space === 'data' ? pointToAnchor(end, pane, 'data', fixed.trace) : null;
  if (data) return data;
  if (fixed.space !== 'pane' && hasTimeAxis(pane)) {
    return timeAnchorAt(end, pane, fixed.space === 'time' && pane === home ? fixed.window : paneFollows(pane));
  }
  return paneAnchorAt(end, pane);
}

/** A pane anchor of a point (layer px) in `pane`, clamped to the pane. */
export function paneAnchorAt(point, pane) {
  const anchor = pointToAnchor(point, pane, 'pane');
  return { ...anchor, x: clamp(anchor.x, 0, 1), y: clamp(anchor.y, 0, 1) };
}

/**
 * A time anchor of a point (layer px) in time pane `pane`, following the window of trace `window`
 * (null: the timebase): its time where the point is (also outside the pane: not clamped), its
 * height clamped to the pane. null when the pane has no time axis.
 * @returns {TimeAnchor|null}
 */
export function timeAnchorAt(point, pane, window) {
  const anchor = pointToAnchor(point, pane, 'time', window);
  return anchor && { ...anchor, y: clamp(anchor.y, 0, 1) };
}

/**
 * Anchor of a point (layer px) that is not on a waveform: in a time pane a time anchor following
 * the pane's window (paneFollows), in an XY or 3D pane (no time axis) a pane anchor.
 * @returns {TimeAnchor|PaneAnchor}
 */
export function freeAnchorAt(point, pane) {
  return timeAnchorAt(point, pane, paneFollows(pane)) ?? paneAnchorAt(point, pane);
}

/** Smallest distance (px) between the two ends of an arrow, a line, a rectangle or an ellipse. */
export const MIN_SPAN = 2;

/**
 * Whether an item drawn between two anchors (arrow, line, rectangle, ellipse) has both ends, as
 * shown in `panes`, less than MIN_SPAN px apart: it would draw nothing and could not be clicked
 * again, so the layer neither makes it nor keeps such an edit. false when an end is not shown (it
 * cannot be measured) and for items without two ends.
 * @param {Object} item
 * @param {Map<number, PaneInfo>} panes  by pane index
 * @returns {boolean}
 */
export function tooSmall(item, panes) {
  if (!item?.from || !item.to) return false;
  const from = anchorToPoint(item.from, panes.get(item.from.pane));
  const to = anchorToPoint(item.to, panes.get(item.to.pane));
  return !!from && !!to && Math.hypot(to.x - from.x, to.y - from.y) < MIN_SPAN;
}

/**
 * Whether the layer refuses a drawn item or an edit: `after` is tooSmall and `before` (the item
 * before the edit; null for a new one) was not. An item that is already that small (for example
 * both ends on a trace, then zoomed out in time) can still be moved and its ends dragged.
 * @param {Object|null} before
 * @param {Object|null} after
 * @param {Map<number, PaneInfo>} panes  by pane index
 * @returns {boolean}
 */
export function becomesTooSmall(before, after, panes) {
  return tooSmall(after, panes) && !tooSmall(before, panes);
}

// ---- Tool shortcuts ------------------------------------------------------------------------

/**
 * Annotation tool of each shortcut key, by physical key (event.code), so a Korean layout works.
 * 'line' is a tool, not an item kind: it draws an 'arrow' item with heads 'none'.
 */
export const TOOL_KEYS = Object.freeze({
  KeyS: 'select', KeyA: 'arrow', KeyL: 'line', KeyR: 'rect', KeyT: 'text', KeyC: 'ellipse',
});

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** Focus is in a text field, a list box or editable text: keys belong to it. */
export function isEditableTarget(target) {
  return Boolean(target && (target.isContentEditable || EDITABLE_TAGS.has(String(target.tagName).toUpperCase())));
}

/**
 * The annotation tool a key press selects, or null when the key is not a tool shortcut here:
 *   S or Escape -> 'select', A -> 'arrow', L -> 'line', R -> 'rect', T -> 'text', C -> 'ellipse'
 * Letters are matched on event.code (KeyS...), so they work while a Korean input source is active
 * (event.key is then 'ㄴ', 'ㅁ', 'ㅣ', 'ㄱ', 'ㅅ', 'ㅊ'). Ignored: with Ctrl, Cmd or Alt held (Shift alone is
 * fine), while focus is in an input, textarea, select or contenteditable, during IME composition,
 * when `blocked` (a dialog or popover is open, or the Scope tab is not shown), and when an inner
 * handler already used the key (defaultPrevented: Escape first cancels a drag, a text edit, the
 * properties bar...).
 * @param {{key:string, code:string, ctrlKey?:boolean, metaKey?:boolean, altKey?:boolean,
 *          isComposing?:boolean, defaultPrevented?:boolean, target?:Object}} event
 * @param {{blocked?: boolean}} [o]
 * @returns {'select'|'arrow'|'line'|'rect'|'text'|'ellipse'|null}
 */
export function shortcutTool(event, { blocked = false } = {}) {
  if (blocked || !event || event.defaultPrevented) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return null;
  if (isEditableTarget(event.target)) return null;
  if (event.key === 'Escape') return 'select';
  return Object.hasOwn(TOOL_KEYS, event.code) ? TOOL_KEYS[event.code] : null;
}
