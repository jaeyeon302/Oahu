// Pane kinds (plan 2-2, 2-3, 4-5): each pane of the layout shows time traces ('yt', the default),
// an XY plot ('xy': trace X against trace Y) or a 3D plot ('xyz': X, Y and Z each a trace or time).
// DOM-free (runs in JavaScriptCore for tests).
//
// Scope state: state.paneKind = {paneIndex: {kind, x, y[, z][, mode]}}; a pane not listed is a time
// pane. x, y, z are trace names, TIME_AXIS ('t', 3D panes only, on one axis at most) or null while
// the axis has nothing yet. mode: 'points' for an XY pane drawn as dots (absent: a line).
// range: 'all' for a 3D pane showing the whole common record (absent: the time panes' window).
// LNB sessions keep the map as `panes` (preset.js) and the 3D cameras as `plot3d`
// ({paneIndex: plot3d.js getState()}); display presets keep neither (like the legend corners,
// they belong to one notebook).
//
// TODO(GridMode XY): MAUI's Display.GridMode values XY, XYSingle and XYDual show XY grids, but the
// parsed Setup.lss has no known key that says which traces feed X and Y (no manufacturer document
// lists them and no synthetic or public sample has them). Those modes open as their YT part
// (layout.js gridForMode) until a sample shows the source keys; then initialView can fill paneKind.

/** Pane kinds; 'yt' is the default and never stored. */
export const PANE_KINDS = ['yt', 'xy', 'xyz'];
/** Kinds the pane settings offer. */
export const SELECTABLE_PANE_KINDS = ['yt', 'xy', 'xyz'];
/** Axis value of a 3D pane that plots time instead of a trace. */
export const TIME_AXIS = 't';
/** Axes of each kind, in order. */
export const PANE_AXES = { yt: [], xy: ['x', 'y'], xyz: ['x', 'y', 'z'] };
/** How an XY pane draws its pairs (entry.mode; absent: 'line'). */
export const XY_MODES = ['line', 'points'];
/** Time range of a 3D pane (entry.range; absent: 'view', the window of its master trace). */
export const XYZ_RANGES = ['view', 'all'];
/** Largest pane index + 1 a map may hold (preset.js MAX_GRID squared). */
export const MAX_PANES = 256;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const TIME = Object.freeze({ kind: 'yt' });

/**
 * Validated copy of a pane-kind map (state.paneKind, a session's `panes`). Entries with a bad pane
 * index or an unknown kind are dropped, an axis that is not a trace name becomes null; each
 * reports warn(path, value). 'yt' entries are dropped silently (the default). Unknown fields of
 * an entry are kept (newer versions). null when `v` is not an object.
 * @param {*} v
 * @param {Object} [o]
 * @param {(path:string, value:*) => void} [o.warn]
 * @param {(name:*) => boolean} [o.isName]  accepted trace names (default: non-empty strings)
 * @param {string} [o.path='panes']         path prefix of the warnings
 * @returns {Object<number, {kind:string, x:string|null, y:string|null, z?:string|null}>|null}
 */
export function paneKindsOf(v, o = {}) {
  if (!isObject(v)) return null;
  const warn = o.warn ?? (() => {});
  const isName = o.isName ?? ((n) => typeof n === 'string' && n !== '');
  const path = o.path ?? 'panes';
  const out = {};
  for (const [k, e] of Object.entries(v)) {
    const p = /^\d{1,3}$/.test(k) ? Number(k) : NaN;
    if (!(p < MAX_PANES)) { warn(`${path}.${k}`, e); continue; }
    if (!isObject(e) || !PANE_KINDS.includes(e.kind)) { warn(`${path}.${k}.kind`, isObject(e) ? e.kind : e); continue; }
    if (e.kind === 'yt') continue;
    const entry = {};
    for (const [key, value] of Object.entries(e)) {
      if (key !== '__proto__' && !['kind', 'x', 'y', 'z'].includes(key)) entry[key] = value;
    }
    entry.kind = e.kind;
    let time = false;   // time on one axis only (plot3d.js): a second one has nothing
    for (const axis of PANE_AXES[e.kind]) {
      const name = e[axis];
      if (name === undefined || name === null) entry[axis] = null;
      else if (name === TIME_AXIS && e.kind === 'xyz' && !time) { entry[axis] = name; time = true; }
      else if (name !== TIME_AXIS && isName(name)) entry[axis] = name;
      else { warn(`${path}.${k}.${axis}`, name); entry[axis] = null; }
    }
    if (Object.hasOwn(entry, 'mode') && !(e.kind === 'xy' && XY_MODES.includes(entry.mode))) {
      warn(`${path}.${k}.mode`, entry.mode);
      delete entry.mode;
    }
    if (Object.hasOwn(entry, 'range') && !(e.kind === 'xyz' && XYZ_RANGES.includes(entry.range))) {
      warn(`${path}.${k}.range`, entry.range);
      delete entry.range;
    }
    out[p] = entry;
  }
  return out;
}

/** Kind entry of pane p ({kind: 'yt'} when it is a time pane). */
export function paneKindOf(map, p) {
  const e = isObject(map) && Object.hasOwn(map, p) ? map[p] : null;
  return isObject(e) && PANE_KINDS.includes(e.kind) && e.kind !== 'yt' ? e : TIME;
}

/** Pane p shows time traces. */
export const isTimePane = (map, p) => paneKindOf(map, p).kind === 'yt';

/**
 * The map after a layout change to `paneCount` panes. Panes that still exist keep their kind (time
 * panes included: layout.js reassignPanes moves the traces of the panes that are gone onto the last
 * pane, which must stay a time pane then, or they would all be hidden; when the last pane is an XY
 * or 3D pane, gatherOnTimePane moves them on). The kinds of the panes
 * that are gone are set aside in `aside` (pane index -> entry, mutated) and come back when a later
 * layout has those panes again (new panes: no trace is on them). Without `aside` they are dropped.
 * @param {Object} map
 * @param {number} paneCount
 * @param {Object} [aside]  kinds set aside by earlier layout changes (kept by the caller)
 * @returns {Object} a new map
 */
export function keepPaneKinds(map, paneCount, aside = null) {
  const out = {};
  if (!(paneCount >= 1)) return out;
  if (isObject(map)) {
    for (const [k, e] of Object.entries(map)) {
      const p = Number(k);
      if (!/^\d+$/.test(k) || paneKindOf(map, p).kind === 'yt') continue;
      if (p < paneCount) out[p] = e;
      else if (aside) aside[p] = e;
    }
  }
  if (isObject(aside)) {
    for (const k of Object.keys(aside)) {
      const p = Number(k);
      if (!(p < paneCount)) continue;
      if (!Object.hasOwn(out, p) && paneKindOf(aside, p).kind !== 'yt') out[p] = aside[k];
      delete aside[k];
    }
  }
  return out;
}

/**
 * After a layout change to `paneCount` panes: the traces that layout.js reassignPanes moved onto
 * the last pane, when that pane is an XY or 3D pane (it draws no time traces, so they would all be
 * hidden), go to the last time pane instead; when no pane is a time pane, the last pane becomes
 * one (its kind is dropped, not set aside: it holds the traces now).
 * @param {Object<string, number>} before  trace -> pane before the change
 * @param {Object<string, number>} after   reassignPanes(before, paneCount)
 * @param {Object} kinds                   the pane kinds after the change (keepPaneKinds)
 * @param {number} paneCount
 * @returns {{paneOf: Object<string, number>, paneKind: Object}}  `after` and `kinds` themselves
 *          when nothing changes
 */
export function gatherOnTimePane(before, after, kinds, paneCount) {
  const last = paneCount - 1;
  const moved = Object.keys(after ?? {}).filter((n) => after[n] === last &&
    isObject(before) && Object.hasOwn(before, n) && before[n] > last);
  if (!moved.length || isTimePane(kinds, last)) return { paneOf: after, paneKind: kinds };
  let to = last - 1;
  while (to >= 0 && !isTimePane(kinds, to)) to--;
  if (to < 0) {
    const paneKind = { ...kinds };
    delete paneKind[last];
    return { paneOf: after, paneKind };
  }
  // (Built from entries: a trace named "__proto__" stays an own key.)
  const paneOf = Object.fromEntries(Object.entries(after).map(([n, p]) => [n, moved.includes(n) ? to : p]));
  return { paneOf, paneKind: kinds };
}

/**
 * The map with pane p set to `entry` ({kind, x, y...}; kind 'yt' or null: a time pane again).
 * @returns {Object} a new map
 */
export function setPaneKind(map, p, entry) {
  const out = isObject(map) ? { ...map } : {};
  if (!entry || entry.kind === 'yt' || !PANE_KINDS.includes(entry.kind)) {
    delete out[p];
    return out;
  }
  const next = { kind: entry.kind };
  for (const axis of PANE_AXES[entry.kind]) next[axis] = typeof entry[axis] === 'string' && entry[axis] ? entry[axis] : null;
  if (entry.kind === 'xy' && entry.mode === 'points') next.mode = 'points';
  if (entry.kind === 'xyz' && entry.range === 'all') next.range = 'all';
  out[p] = next;
  return out;
}

/**
 * The map with trace `name` on `axis` of pane p (a descriptor dropped on an axis slot). Nothing
 * changes when the pane has no such axis.
 * @returns {Object} a new map (the same object when nothing changed)
 */
export function assignAxis(map, p, axis, name) {
  const e = paneKindOf(map, p);
  if (!PANE_AXES[e.kind].includes(axis) || e[axis] === name) return map;
  return { ...map, [p]: { ...e, [axis]: name } };
}

/** Put deleted traces back on axes that still exist and remain empty. */
export function restorePaneAxes(map, saved) {
  for (const [pane, axis, name] of saved) {
    if (paneKindOf(map, pane)[axis] === null) map = assignAxis(map, pane, axis, name);
  }
  return map;
}

/**
 * The map with every axis naming a trace that `has(name)` refuses set to null (a session restored
 * on a notebook without that trace, a zoom trace that was deleted). TIME_AXIS stays.
 * @returns {Object} a new map (the same object when nothing changed)
 */
export function keepPaneTraces(map, has) {
  if (!isObject(map)) return {};
  let changed = false;
  const out = {};
  for (const [k, e] of Object.entries(map)) {
    let next = e;
    for (const axis of PANE_AXES[e?.kind] ?? []) {
      if (e[axis] !== null && e[axis] !== undefined && e[axis] !== TIME_AXIS && !has(e[axis])) {
        if (next === e) next = { ...e };
        next[axis] = null;
        changed = true;
      }
    }
    out[k] = next;
  }
  return changed ? out : map;
}

/**
 * Loads that XY and 3D panes ask for on every render while a trace's data is missing. Each trace
 * is asked for once per pane until the pane's kind entry changes (another trace on an axis, another
 * kind, a session), so a render does not call load() for every axis every frame; a pane that asked
 * for a trace that is neither loaded nor loading knows its read failed (failed()). (scope.js load()
 * does not read a trace again once its read failed: state.failed.)
 * @param {(name:string) => void} load   start loading a trace (no-op when loading or loaded)
 */
export function createLoadGate(load) {
  const panes = new Map();   // pane -> {entry, asked: Map of names to request keys}
  const askedOf = (p, entry) => {
    let a = panes.get(p);
    if (!a || a.entry !== entry) { a = { entry, asked: new Map() }; panes.set(p, a); }
    return a.asked;
  };
  return {
    /** Trace `name` is needed by pane p (kind entry `entry`); `loaded`: its data is there. */
    need(p, entry, name, loaded, key = 0) {
      const asked = askedOf(p, entry);
      if (loaded) { asked.delete(name); return; }
      if (asked.get(name) === key) return;
      asked.set(name, key);
      load(name);
    },
    /** Pane p asked for `name`, which is neither loaded nor loading: its load failed. */
    failed: (p, entry, name, loaded, loading) => !loaded && !loading && askedOf(p, entry).has(name),
    /** Forget every request (e.g. a new notebook state): the next render asks again. */
    reset: () => panes.clear(),
  };
}

/**
 * X and Y for a pane just switched to XY: the first two distinct names of `candidates` (the pane's
 * own traces first, then the others), null where there are not enough.
 * @param {string[]} candidates
 */
export function defaultXYAxes(candidates) {
  const list = [...new Set(candidates.filter((n) => typeof n === 'string' && n))];
  return { x: list[0] ?? null, y: list[1] ?? null };
}

/**
 * X, Y and Z for a pane just switched to 3D: three traces when there are three candidates (the
 * pane's own traces first, then the others), else time on X and the traces on Y and Z.
 * @param {string[]} candidates
 */
export function defaultXYZAxes(candidates) {
  const list = [...new Set(candidates.filter((n) => typeof n === 'string' && n && n !== TIME_AXIS))];
  if (list.length >= 3) return { x: list[0], y: list[1], z: list[2] };
  return { x: TIME_AXIS, y: list[0] ?? null, z: list[1] ?? null };
}

/**
 * The axes of a pane whose kind was just chosen (xypane.js paneTypeSection: the legend's Pane type
 * and the Layout's Pane types map): the axes already chosen stay, each empty one takes its default
 * (`defaults`: defaultXYAxes / defaultXYZAxes of `candidates`) unless another axis has it, else
 * the next candidate that no axis has; a 3D pane short of traces gets time on such an axis when no
 * axis has it. So no trace is on two axes (an XY pane X = C3, Y = C1 made 3D gets Z = the next
 * trace, not C3 again). An axis with nothing left stays null.
 * `hidden`: axes of `kind` that were not on show under the kind before (Z of a pane that was XY,
 * every axis of a time pane): the trace each still holds from earlier stays only when no axis on
 * show has it (nor an earlier hidden one), else it is filled as an empty one. So 3D C1/C2/C3 made
 * XY, Y set to C3, and 3D again gets Z = C2, not C3 on Y and Z; the axes on show keep even a trace
 * chosen twice on purpose.
 * @param {'xy'|'xyz'} kind
 * @param {{x?:string|null, y?:string|null, z?:string|null}} chosen  the axes as the form shows them
 * @param {{x:string|null, y:string|null, z?:string|null}} defaults
 * @param {string[]} candidates   best first (axisCandidates)
 * @param {string[]} [hidden]
 * @returns {{x:string|null, y:string|null, z?:string|null}}
 */
export function fillAxes(kind, chosen, defaults, candidates, hidden = []) {
  const axes = PANE_AXES[kind] ?? [];
  const list = [...new Set(candidates.filter((n) => typeof n === 'string' && n && n !== TIME_AXIS))];
  const out = {};
  for (const axis of axes) out[axis] = hidden.includes(axis) ? null : chosen?.[axis] || null;
  const used = new Set(axes.map((a) => out[a]).filter(Boolean));
  for (const axis of axes) {
    const v = chosen?.[axis];
    if (!hidden.includes(axis) || !v || used.has(v)) continue;
    out[axis] = v;
    used.add(v);
  }
  for (const axis of axes) {
    if (out[axis]) continue;
    let v = defaults?.[axis] ?? null;
    if (!v || used.has(v)) v = list.find((n) => !used.has(n)) ?? (kind === 'xyz' && !used.has(TIME_AXIS) ? TIME_AXIS : null);
    out[axis] = v;
    if (v) used.add(v);
  }
  return out;
}

/**
 * The candidates of pane p for defaultXYAxes / defaultXYZAxes, best first: the pane's own traces
 * that are on (kept while it is XY or 3D), then the traces that are on, then every trace (those
 * functions drop the repeats).
 * @param {string[]} names                     every trace, in strip order
 * @param {number} p
 * @param {Object<string, boolean>} visible
 * @param {Object<string, number>} paneOf
 * @returns {string[]}
 */
export function axisCandidates(names, p, visible, paneOf) {
  return [
    ...names.filter((n) => visible[n] && paneOf[n] === p),
    ...names.filter((n) => visible[n]),
    ...names,
  ];
}

/**
 * The panes whose new entry (`entries[p]`, as paneTypeSection reports it) differs from their kind
 * in `map`, compared as setPaneKind stores them: [[p, entry], ...] in pane order. A pane left as it
 * was is not listed (it keeps its entry as it is).
 * @param {Object} map
 * @param {Array<Object|null|undefined>} entries  by pane index
 * @returns {Array<[number, Object]>}
 */
export function changedPaneKinds(map, entries) {
  const stored = (p, entry) => JSON.stringify(setPaneKind({}, p, entry)[p] ?? null);
  const out = [];
  entries.forEach((entry, p) => {
    if (entry && stored(p, entry) !== stored(p, paneKindOf(map, p))) out.push([p, entry]);
  });
  return out;
}

/**
 * What a 3D pane can draw: its axes (trace names that `isKnown` accepts, TIME_AXIS, else null),
 * the traces to align (each once, the master first: the first axis with a trace, whose sample
 * instants and time window are used) and the trace whose colour the trajectory takes (Z's, else
 * Y's, else X's). `reason` says why it cannot draw yet: 'unassigned' (an axis has nothing) or
 * 'timeTwice' (plot3d.js allows time on one axis only).
 * @param {{x?:*, y?:*, z?:*}} entry
 * @param {(name:string) => boolean} isKnown
 * @returns {{axes:{x:string|null,y:string|null,z:string|null}, traces:string[], master:string|null,
 *            colorOf:string|null, reason:'unassigned'|'timeTwice'|null}}
 */
export function xyzPlan(entry, isKnown) {
  const axes = {};
  for (const axis of PANE_AXES.xyz) {
    const v = entry?.[axis];
    axes[axis] = v === TIME_AXIS || (typeof v === 'string' && v && isKnown(v)) ? v : null;
  }
  const values = PANE_AXES.xyz.map((a) => axes[a]);
  const traces = [...new Set(values.filter((v) => v && v !== TIME_AXIS))];
  const colorOf = [...values].reverse().find((v) => v && v !== TIME_AXIS) ?? null;
  const reason = values.includes(null) ? 'unassigned'
    : values.filter((v) => v === TIME_AXIS).length > 1 ? 'timeTwice' : null;
  return { axes, traces, master: traces[0] ?? null, colorOf, reason };
}

/**
 * The plot3d cameras of a session (`plot3d`: {pane index: camera state}), or null when `v` is not
 * such an object. Each state is checked by plot3d.js setState when it is applied.
 */
export function camerasOf(v) {
  if (!isObject(v)) return null;
  const out = {};
  for (const [k, s] of Object.entries(v)) {
    if (/^\d{1,3}$/.test(k) && Number(k) < MAX_PANES && isObject(s)) out[Number(k)] = s;
  }
  return out;
}

// ---- XY pane geometry -------------------------------------------------------------------------

/**
 * Distance (CSS px) between the plot area of a 3D pane and what is drawn beside it. (An XY pane
 * plots on the whole pane, its legend over it like a time pane's.)
 */
export const PLOT_GAP = 4;
/**
 * How much larger (plotArea's measure) a plot must be with a box in a column at the pane's side
 * than with all boxes in bands across the pane, to take the column (a wide, low pane).
 */
export const SIDE_GAIN = 1.25;

/**
 * Where the legend of a 3D pane may go (CSS px; layout.js legendLayout lays it out in a
 * corner of this rect): the pane, so that the legend keeps all its lines (its axes and notes;
 * the plot area leaves it out, plotArea), without `reserve` px at the top on the side opposite the
 * legend's corner when the legend is at the top, or (`high`) in a bottom corner but reaching up
 * to the top of a short pane (a 3D pane's view menu goes there, xyzpane.js).
 * @param {{x:number, y:number, w:number, h:number}} rect   the pane
 * @param {string} corner   'tl' | 'tr' | 'bl' | 'br'
 * @param {{reserve?:number, high?:boolean}} [o]
 */
export function legendRoom(rect, corner, { reserve = 0, high = false } = {}) {
  const top = high || (corner !== 'bl' && corner !== 'br');
  const cut = top ? Math.max(0, Math.min(reserve, rect.w - 1)) : 0;
  return { x: corner[1] === 'l' ? rect.x : rect.x + cut, y: rect.y, w: rect.w - cut, h: rect.h };
}

/**
 * Plot area of a 3D pane (CSS px): the pane without the boxes the app draws over it (its
 * legend, its toolbar), PLOT_GAP px away from them, so that none of them covers the plot.
 * Each box is left out with a band across the pane at its top or bottom (the half its middle is
 * in), or with a column at its left or right side; of these, the largest plot by `measure`
 * (default its area; a 3D pane: what sets the size of its box, xyzpane.js), a column only
 * when it makes the plot SIDE_GAIN times larger (a wide, low pane), so that the plot keeps the
 * pane's width when it can. The pane itself without boxes; never less than 1 px wide or high.
 * @param {{x:number, y:number, w:number, h:number}} rect   the pane
 * @param {({x:number, y:number, w:number, h:number}|null)[]} boxes
 * @param {{measure?: (a:{w:number, h:number}) => number}} [o]
 * @returns {{x:number, y:number, w:number, h:number}}
 */
export function plotArea(rect, boxes, { measure = (a) => a.w * a.h } = {}) {
  const list = boxes.filter((b) => b && b.w > 0 && b.h > 0);
  const right = rect.x + rect.w, end = rect.y + rect.h;
  let best = null, bestScore = -Infinity;
  // Bit i of `sides`: box i in a column (else a band); 0 first, so that a tie keeps the bands.
  for (let sides = 0; sides < 1 << list.length; sides++) {
    let x0 = rect.x, x1 = right, y0 = rect.y, y1 = end;
    list.forEach((b, i) => {
      if (sides & (1 << i)) {
        if (b.x + b.w / 2 < rect.x + rect.w / 2) x0 = Math.max(x0, b.x + b.w + PLOT_GAP);
        else x1 = Math.min(x1, b.x - PLOT_GAP);
      } else if (b.y + b.h / 2 < rect.y + rect.h / 2) y0 = Math.max(y0, b.y + b.h + PLOT_GAP);
      else y1 = Math.min(y1, b.y - PLOT_GAP);
    });
    x0 = Math.min(x0, right - 1);
    y0 = Math.min(y0, end - 1);
    const a = { x: x0, y: y0, w: Math.min(right, Math.max(x1, x0 + 1)) - x0, h: Math.min(end, Math.max(y1, y0 + 1)) - y0 };
    const score = measure(a) / (sides ? SIDE_GAIN : 1);
    if (score > bestScore) { best = a; bestScore = score; }
  }
  return best;
}

/** Size of an axis slot (CSS px); smaller panes get smaller slots; `min`: narrowest one beside a legend. */
const SLOT = { w: 150, h: 22, inset: 6, min: 48 };

/**
 * Axis slots of an XY pane (CSS px, inside the pane): X centred on the bottom edge, Y centred on
 * the left edge. They show the trace of each axis while a descriptor is dragged (or the axis has
 * none) and are the drop targets that assign a trace to the axis. The pane's legend is drawn over
 * the plot: a slot it would cover moves clear of it (and Y clear of X), inside the pane (clearOf):
 * up or down, the least it can; in a low pane, where there is no such place, beside it, narrower
 * if it must. It stays only when there is no room at all.
 * @param {{x:number, y:number, w:number, h:number}} rect
 * @param {{x:number, y:number, w:number, h:number}|null} [legend]  the pane's legend box, if any
 * @returns {{x: {x:number,y:number,w:number,h:number}, y: {x:number,y:number,w:number,h:number}}}
 */
export function xySlots(rect, legend = null) {
  const w = Math.max(24, Math.min(SLOT.w, rect.w / 2 - 2 * SLOT.inset));
  const h = Math.max(12, Math.min(SLOT.h, rect.h / 4));
  const inset = Math.min(SLOT.inset, rect.h / 16, rect.w / 16);
  const x = { x: rect.x + (rect.w - w) / 2, y: rect.y + rect.h - h - inset, w, h };
  const y = { x: rect.x + inset, y: rect.y + (rect.h - h) / 2, w, h };
  if (!legend) return { x, y };
  const placedX = clearOf(rect, x, [legend], inset);
  return { x: placedX, y: clearOf(rect, y, [legend, placedX], inset) };
}

/**
 * Box b in rect moved the least (|dx| + |dy|) so that it overlaps none of `boxes`, `gap` px from
 * them and from the edges of rect: up or down if it can; else also sideways, at the height it has
 * or one `gap` px above or below one of the boxes, into the room the boxes leave across rect there;
 * else narrowed to such a room (not below SLOT.min px). b itself when it overlaps none, or when
 * there is no room at all.
 */
function clearOf(rect, b, boxes, gap) {
  const hits = (top) => boxes.some((o) => b.x < o.x + o.w && o.x < b.x + b.w && top < o.y + o.h && o.y < top + b.h);
  if (!hits(b.y)) return b;
  const lo = rect.y + gap, hi = rect.y + rect.h - gap - b.h;
  const tops = [b.y, ...boxes.flatMap((o) => [o.y - gap - b.h, o.y + o.h + gap])].filter((top) => top >= lo && top <= hi);
  const moved = (c) => Math.abs(c.x - b.x) + Math.abs(c.y - b.y);
  const least = (list) => list.reduce((best, c) => (best === null || moved(c) < moved(best) ? c : best), null);
  const upDown = least(tops.filter((top) => !hits(top)).map((top) => ({ ...b, y: top })));
  if (upDown) return upDown;
  const whole = [], narrowed = [];
  const left = rect.x + gap, right = rect.x + rect.w - gap;
  for (const top of tops) {
    const cuts = boxes.filter((o) => top < o.y + o.h && o.y < top + b.h)
      .map((o) => [o.x - gap, o.x + o.w + gap]).sort((p, q) => p[0] - q[0]);
    let from = left;
    for (const [a, z] of [...cuts, [right, right]]) {
      const room = Math.min(a, right) - from;
      if (room >= b.w) whole.push({ ...b, x: Math.min(Math.max(b.x, from), from + room - b.w), y: top });
      else if (room >= Math.min(b.w, SLOT.min)) narrowed.push({ ...b, x: from, y: top, w: room });
      from = Math.max(from, z);
    }
  }
  return least(whole) ?? least(narrowed) ?? b;
}

/**
 * Axis slots of a 3D pane (CSS px, inside the pane): X, Y and Z side by side, centred on the
 * bottom edge (screen directions of 3D axes change with the camera).
 * @param {{x:number, y:number, w:number, h:number}} rect
 */
export function xyzSlots(rect) {
  const gap = 6;
  const inset = Math.min(SLOT.inset, rect.h / 16, rect.w / 16);
  const w = Math.max(24, Math.min(SLOT.w, (rect.w - 2 * inset - 2 * gap) / 3));
  const h = Math.max(12, Math.min(SLOT.h, rect.h / 4));
  const left = rect.x + (rect.w - 3 * w - 2 * gap) / 2;
  const y = rect.y + rect.h - h - inset;
  return Object.fromEntries(PANE_AXES.xyz.map((axis, i) => [axis, { x: left + i * (w + gap), y, w, h }]));
}

/**
 * Axis slot at (px, py) of an XY pane (kind 'xy', the default; `legend`: its legend box, xySlots)
 * or a 3D pane ('xyz'), or null.
 */
export function slotAt(rect, px, py, kind = 'xy', legend = null) {
  const s = kind === 'xyz' ? xyzSlots(rect) : xySlots(rect, legend);
  for (const axis of Object.keys(s)) {
    const b = s[axis];
    if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return axis;
  }
  return null;
}

/**
 * Pane position (CSS px) of an XY point (physical values): X across 10 divisions, Y across 8, as
 * xyview.js drawXY draws it.
 */
export function xyToPane(rect, frameX, frameY, vx, vy) {
  return {
    px: rect.x + rect.w * (0.5 + (vx - frameX.center) / (10 * frameX.perDiv)),
    py: rect.y + rect.h * (0.5 - (vy - frameY.center) / (8 * frameY.perDiv)),
  };
}

/**
 * Index of the XY pair nearest to (px, py) on screen within `maxDist` px, or -1.
 * @param {{xs: ArrayLike<number>, ys: ArrayLike<number>}} pair
 */
export function nearestPoint(pair, rect, frameX, frameY, px, py, maxDist = 12) {
  const n = Math.min(pair.xs.length, pair.ys.length);
  if (!(frameX.perDiv > 0) || !(frameY.perDiv > 0)) return -1;
  const sx = rect.w / (10 * frameX.perDiv), sy = rect.h / (8 * frameY.perDiv);
  const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
  let best = -1;
  let bestD = maxDist * maxDist;
  for (let i = 0; i < n; i++) {
    const dx = cx + (pair.xs[i] - frameX.center) * sx - px;
    const dy = cy - (pair.ys[i] - frameY.center) * sy - py;
    const d = dx * dx + dy * dy;
    if (d <= bestD) { bestD = d; best = i; }
  }
  return best;
}

const PREFIXES = [[1e-15, 'f'], [1e-12, 'p'], [1e-9, 'n'], [1e-6, 'µ'], [1e-3, 'm'], [1, ''], [1e3, 'k'], [1e6, 'M'], [1e9, 'G']];

/**
 * A value for the XY read-out: 4 significant digits with an SI prefix and the unit after a narrow
 * gap ("1.234 mV", "-250 µs"); `space` is the gap (format.js UNIT_SPACE in the app).
 */
export function formatValue(v, unit = '', space = ' ') {
  if (!Number.isFinite(v)) return '—';
  const u = unit === 'S' ? 's' : unit;
  if (v === 0) return u ? `0${space}${u}` : '0';
  let best = PREFIXES[5];
  for (const p of PREFIXES) if (Math.abs(v) >= p[0] * 0.99995) best = p;
  const text = String(Number((v / best[0]).toPrecision(4)));
  const suffix = `${best[1]}${u}`;
  return suffix ? `${text}${space}${suffix}` : text;
}
