// 3D panes of the scope view (plan Phase 4, 4-5): a pane whose kind (panes.js) is 'xyz' shows a
// rotatable plot3d.js view of X, Y and Z, each a trace or time, instead of time traces.
//
// Layering: plot3d.js draws into a 2D canvas of its own (one per pane) from the app's one shared
// THREE.WebGLRenderer, which is created when the first 3D pane opens (three.js is imported then,
// through the import map of index.html) and kept for the page's lifetime. So the app has two
// WebGL contexts at most, the 2D panes' (plot.js) and three.js's; the plan's "same context" idea
// is not possible with three.js, which owns its context's state (see plot3d.js and Codex task 02).
// Each 3D pane is a host <div> over its pane rect, above the scope's overlay canvas and below the
// annotation layer and the legend buttons:
//   plot canvas  plot3d.js: rotate (left drag), zoom (wheel, pinch), pan (right or Shift+drag),
//                reset (double-click), the hovered point's read-out;
//   cap canvas   no pointer events: a copy of the overlay's pixels of this pane (its legend and
//                the X/Y/Z drop slots, which the scope draws there like for other panes);
//   toolbar      view buttons XY / XZ / YZ / ISO, perspective, dots, equal aspect, whole record;
//   view menu    the same, gathered in one menu button ("View ▾"), when the toolbar's row does
//                not fit (toolbarPlace).
// The host is white: the 2D grid the scope draws under it never shows.
// Nothing covers the plot: the toolbar (or the view menu) is at the top of the pane, on the side
// away from the legend when the legend reaches up there (at the top, or at the bottom of a short
// pane: the legend leaves room for the menu there, menuRoom), and
// the plot canvas is laid out in the pane's plot area (panes.js plotArea), below them and above a
// legend at the bottom, or beside them in a wide, low pane. Around the plot, the host passes the
// pointer's presses, wheel turns and double-clicks on to it. The PNG has the plot at the same
// place, without the toolbar.
//
// Data: the traces are aligned like XY (align.js alignedSeries): the master is the first axis with
// a trace, its sample instants inside its time window (own window, else the global view; with the
// toolbar's "All", entry.range 'all': the whole range the traces cover) are kept,
// the others are interpolated linearly there, inside the range all of them cover. Traces whose
// horizontal units differ (a time trace and an FFT in Hz) have no common range: nothing is plotted
// and the legend says so; a Time axis is in the master's unit. At most
// XYZ_MAX_POINTS points (plot3d.js decimateXYZ would keep extremes beyond its 1 M vertices).
// A sequence trace gives its first segment only (align.js); the legend says so.
// A new window (the time panes are zoomed or panned) is applied once it has stopped changing for
// SETTLE ms, so the time panes stay fluid.
//
// Cameras: plot3d.js getState() per pane; sessions keep them as `plot3d` ({pane: state}). A camera
// follows the pane's kind entry (state.paneKind[p]) through layout changes, by object identity.

import { alignedSeries, overlapWindow, planAlignedSeries } from './align.js';
import { fcAxisNotes, paneReadBytes, paneTileKey, reservePaneSamples } from './fc-pane.js';
import { createPlot3D } from './plot3d.js';
import { formatPerDiv } from './view.js';
import { axisNames, horizontalUnit, sameAxis } from './zoom.js';
import { axisLegendLines, firstSegmentNote, horizontalAxisName } from './xyview.js';
import {
  PANE_AXES, TIME_AXIS, paneKindOf, setPaneKind, xyzPlan, xyzSlots, slotAt, camerasOf, createLoadGate, plotArea,
} from './panes.js';
import { createMenus } from './menu.js';

/** Most aligned points per 3D pane. */
export const XYZ_MAX_POINTS = 1000000;
/** A changed time window is applied after this long without further changes (ms). */
const SETTLE = 200;
/** While the values are approximate (raw samples not resident), retry at most this often (ms)... */
const RETRY = 500;
/** ... and this many times per window. */
const RETRIES = 10;
const VIEWS = ['xy', 'xz', 'yz', 'iso'];
const OPTIONS = ['perspective', 'points', 'equal', 'range'];
const MUTED = '#707070';
const TEXT = '#212121';
const DROP = '#178BE9';
const FRAME = '#666666';   // the pane frame, as plot.js drawGrid draws it around time panes
const BAR_INSET = 4;       // the 3D toolbar's distance from the pane's edges (scope.css .scope-3d-bar)
const BAR_GAP = 8;         // ... and from the legend beside it
const MENU_GUESS = 64;     // width of the view menu button (CSS px) before one was measured
const ROW_GUESS = 22;      // height of the toolbar row (CSS px) before it was measured
const PLOT_ASPECT = 1.5;   // a 3D box with its labels around it is about this much wider than high
/** What sets the size of the 3D box in a plot area (panes.js plotArea measure). */
const PLOT_SIZE = (q) => Math.min(q.w / PLOT_ASPECT, q.h);
/**
 * A legend with a line per axis is kept while it leaves the plot at least this much of the size
 * the legend with its axes on one line would (legendFits). The 3D box loses more than that: its
 * labels around it keep their size (in a 2 x 2 layout on a 1440 x 900 screen, 0.87 of the plot's
 * height is 0.76 of the box's), so there the axes stay on one line.
 */
const LEGEND_KEEP = 0.9;
/**
 * Width (CSS px) under which a plot has no room for its axis titles and the read-out's lines
 * ("t = -12.34 ms"): a legend with a line per axis that leaves the plot narrower than this gives
 * way to the one with its axes on one line when that leaves it wider, with a 3D box at least
 * WIDER_KEEP as large (legendFits).
 */
const PLOT_MIN_WIDTH = 100;
const WIDER_KEEP = 0.5;
const HEX = /^#[0-9a-f]{6}$/i;

export const I18N = {
  en: {
    // The legend's one line for the axes where a line per axis does not fit (a short pane), or
    // would leave the plot much less room (legendFits).
    'xyz.caption': 'X {x} · Y {y} · Z {z}',
    'xyz.time': 'Time',
    // The Time axis when its master's horizontal axis is not time (xyview.js horizontalAxisName).
    'xyz.frequency': 'Frequency',
    'xyz.horizontal': 'Horizontal',
    'xyz.unassigned': '3D: click here to choose X, Y and Z, or drop traces on the axes',
    'xyz.timeTwice': 'Time can be on one axis only',
    'xyz.loading': 'Loading the 3D view…',
    'xyz.failed': '3D view unavailable: {detail}',
    'xyz.fcGaps': 'Fewer than two finite aligned points',
    'xyz.contextLost': 'Graphics (WebGL) lost: the 3D view comes back when the browser restores it',
    'xyz.imageLost': 'the 3D views cannot be drawn right now: the browser lost their graphics (WebGL) context. Save the image again once they are back.',
    'xyz.toolbar': '3D view',
    'xyz.more': 'View',
    'xyz.view': 'View the {plane} plane',
    'xyz.viewIso': 'Isometric view',
    'xyz.perspective': 'Perspective',
    'xyz.perspectiveTitle': 'Perspective projection (off: orthographic)',
    'xyz.points': 'Dots',
    'xyz.pointsTitle': 'Draw dots instead of a line',
    'xyz.equal': '1:1',
    'xyz.equalTitle': 'Equal aspect (only when the three axes have the same unit)',
    'xyz.range': 'All',
    'xyz.rangeTitle': 'Whole record (off: the time window of the time panes)',
    'xyz.canvas': '3D plot. Drag: rotate · Wheel: zoom · Right drag or Shift+drag: pan · Double-click: reset',
  },
  ko: {
    'xyz.caption': 'X {x} · Y {y} · Z {z}',
    'xyz.time': '시간',
    'xyz.frequency': '주파수',
    'xyz.horizontal': '가로축',
    'xyz.unassigned': '3D: 여기를 눌러 X, Y, Z를 고르거나 축에 트레이스를 놓으세요',
    'xyz.timeTwice': '시간은 한 축에만 둘 수 있음',
    'xyz.loading': '3D 보기를 불러오는 중…',
    'xyz.failed': '3D 보기를 쓸 수 없음: {detail}',
    'xyz.fcGaps': '유한한 정렬점이 2개 미만입니다',
    'xyz.contextLost': '그래픽(WebGL)을 잃음: 브라우저가 되살리면 3D 보기가 다시 나타남',
    'xyz.imageLost': '브라우저가 그래픽(WebGL) 컨텍스트를 잃어 지금은 3D 보기를 그릴 수 없습니다. 3D 보기가 다시 나타나면 이미지를 다시 저장하세요.',
    'xyz.toolbar': '3D 보기',
    'xyz.more': '보기',
    'xyz.view': '{plane} 평면 보기',
    'xyz.viewIso': '등각 보기',
    'xyz.perspective': '원근',
    'xyz.perspectiveTitle': '원근 투영(끄면 평행 투영)',
    'xyz.points': '점',
    'xyz.pointsTitle': '선 대신 점으로 그리기',
    'xyz.equal': '1:1',
    'xyz.equalTitle': '같은 비율(세 축의 단위가 같을 때만)',
    'xyz.range': '전체',
    'xyz.rangeTitle': '기록 전체(끄면 시간 Pane에서 보는 구간)',
    'xyz.canvas': '3D 그림. 드래그: 회전 · 휠: 확대/축소 · 오른쪽 드래그 또는 Shift+드래그: 이동 · 더블클릭: 처음 시점',
  },
};

/**
 * plot3d.js data of a 3D pane (pure; DOM-free). null when it cannot be computed yet (an axis
 * unassigned, time twice, a trace not loaded, no window); else {data, approximate, count}, data
 * null when fewer than two common instants remain or the values are not readable yet (NaN).
 * @param {ReturnType<typeof xyzPlan>} plan
 * @param {(name:string) => Object|undefined} dataOf   loaded TraceData of a trace
 * @param {{tStart:number, tEnd:number}|null} window     the master's time window
 * @param {Object} [o]
 * @param {(name:string) => string} [o.labelOf]  axis title of a trace (default: its name)
 * @param {(name:string) => string} [o.unitOf]   its unit (default: TraceData vUnit)
 * @param {string} [o.timeUnit]                  unit of a Time axis: the master's horizontal unit (default "s")
 * @param {string} [o.timeLabel]                 its title: t, f for an FFT (default "t")
 * @param {string} [o.color]                     '#RRGGBB'
 * @param {number} [o.maxPoints]
 */
/** Half-open runs of points finite on every series axis. */
export function xyzFiniteRuns(values, length) {
  const finite = (i) => values.every((axis) => Number.isFinite(axis[i]));
  let points = 0, edges = 0, wasFinite = false;
  for (let i = 0; i < length; i++) {
    const next = finite(i);
    points += Number(next);
    if (next !== wasFinite) edges++;
    wasFinite = next;
  }
  if (points === length || points < 2) return { points, runs: null };
  const runs = new Uint32Array(edges + Number(wasFinite));
  let at = 0;
  wasFinite = false;
  for (let i = 0; i < length; i++) {
    const next = finite(i);
    if (next !== wasFinite) runs[at++] = i;
    wasFinite = next;
  }
  if (wasFinite) runs[at] = length;
  return { points, runs };
}

export function xyzData(plan, dataOf, window, o = {}) {
  if (plan.reason || !window || !plan.master) return null;
  const traces = plan.traces.map(dataOf);
  if (traces.some((d) => !d)) return null;
  const s = alignedSeries(traces[0], traces.slice(1), window, o.maxPoints ?? XYZ_MAX_POINTS, { plan: o.plan });
  const out = { data: null, approximate: s.approximate, count: s.t.length };
  let runs;
  if (o.fc) {
    out.tileStatus = s.status;
    out.stride = s.stride;
    const finite = xyzFiniteRuns(s.values, s.t.length);
    if (finite.points < 2 && s.t.length >= 2) return { ...out, gaps: true };
    runs = finite.runs;
  }
  if (s.t.length < 2) return out;
  const values = {};
  for (let k = 0; k < traces.length; k++) {
    const src = s.values[k];
    if (o.fc) { values[plan.traces[k]] = src; continue; }
    const f = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) {
      if (!Number.isFinite(src[i])) return out; // no raw samples and no pyramid yet
      f[i] = src[i];
    }
    values[plan.traces[k]] = f;
  }
  const axis = (a) => {
    const n = plan.axes[a];
    if (n === TIME_AXIS) return { kind: 'time', label: o.timeLabel ?? 't', unit: o.timeUnit ?? 's' };
    return {
      kind: 'series', label: o.labelOf?.(n) ?? n,
      unit: o.unitOf ? o.unitOf(n) : (dataOf(n).vUnit || ''), values: values[n],
    };
  };
  out.data = { t: s.t, x: axis('x'), y: axis('y'), z: axis('z'), color: HEX.test(o.color ?? '') ? o.color : TEXT,
    ...(runs && { runs }) };
  return out;
}

/**
 * Where a 3D pane's toolbar goes (pure; CSS px like the pane rect): at the top of the pane,
 * BAR_INSET px from its edges, on the side `side`. The whole row when it fits there: beside the
 * legend (BAR_GAP px away) when the legend reaches the toolbar's row (a legend at the top, or one
 * at the bottom of a short pane), else across the pane; otherwise the view menu button
 * (`compact`), which fits beside the legend (scope.js leaves room for it: menuRoom).
 * @param {{x:number, y:number, w:number, h:number}} rect   the pane
 * @param {{x:number, y:number, w:number, h:number}|null} box   its legend, null when none
 * @param {{bar:{w:number,h:number}, more:{w:number,h:number}}} sizes   the row's and the menu
 *        button's natural sizes
 * @param {'tl'|'tr'} side
 * @returns {{compact:boolean, x:number, y:number, w:number, h:number}}
 */
export function toolbarPlace(rect, box, sizes, side) {
  const row = rect.y + BAR_INSET + Math.max(sizes.bar.h, sizes.more.h) + BAR_INSET;
  const besideLegend = Boolean(box) && box.y < row;
  const room = besideLegend
    ? (side === 'tr' ? rect.x + rect.w - (box.x + box.w) : box.x - rect.x) - BAR_INSET - BAR_GAP
    : rect.w - 2 * BAR_INSET;
  const compact = sizes.bar.w > room;
  const { w, h } = compact ? sizes.more : sizes.bar;
  return { compact, x: side === 'tr' ? rect.x + rect.w - BAR_INSET - w : rect.x + BAR_INSET, y: rect.y + BAR_INSET, w, h };
}

/** The fields `keys` of event `e` (those it has) for a copy that does not bubble and can be cancelled. */
function copyInit(e, keys) {
  const init = { bubbles: false, cancelable: true, composed: false };
  for (const k of keys) if (e[k] !== undefined) init[k] = e[k];
  return init;
}
const POSITION = ['clientX', 'clientY', 'screenX', 'screenY', 'button', 'buttons', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey'];

/**
 * WheelEventInit of the copy of wheel event `e` that a 3D view's canvas gets (createXYZPanes
 * wheel): the amounts, position and modifier keys of `e`; it does not bubble (the scope's stage
 * would forward it to the canvas again, without end) and can be cancelled (OrbitControls).
 */
export function wheelInit(e) {
  return copyInit(e, ['deltaX', 'deltaY', 'deltaZ', 'deltaMode', ...POSITION]);
}

/**
 * PointerEventInit of the copy of a press `e` around a 3D view's plot (its pane's host) that the
 * plot's canvas gets: the pointer, its buttons, position and modifier keys; it does not bubble (the
 * press itself goes on up) and can be cancelled. OrbitControls then captures the pointer: the drag
 * turns, pans or zooms the view as on the plot.
 */
export function pressInit(e) {
  return copyInit(e, ['pointerId', 'pointerType', 'isPrimary', 'width', 'height', 'pressure', ...POSITION]);
}

// The app's one THREE.WebGLRenderer for every 3D pane (plot3d.js section 5), made on first use.
let shared = null;
function sharedRenderer() {
  shared ??= import('three').then(({ WebGLRenderer }) => {
    const renderer = new WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(1);
    return renderer;
  });
  return shared;
}

/**
 * @param {Object} o
 * @param {HTMLCanvasElement} o.overlay        the scope's overlay canvas (the hosts go after it)
 * @param {CanvasRenderingContext2D} o.ctx     its context (CSS px transform set by the scope)
 * @param {Object} o.state                     scope state (paneKind, color, legendCorners, progress)
 * @param {(n:string) => Object|undefined} o.traceData
 * @param {(n:string) => (number|undefined)} [o.progressOf]  loading progress of a trace (a zoom
 *        trace: its source's); default state.progress[n]
 * @param {(n:string) => ({tStart:number,tEnd:number}|null)} o.windowOf
 * @param {(n:string) => (string|undefined)} [o.unitOf]  horizontal unit of a trace's samples
 *        (TRC HORUNIT; undefined while unknown): the legend's time/div is in its master's
 * @param {(n:string) => string} o.displayName  signal name (may hold $..$)
 * @param {(n:string) => boolean} [o.isZoom]    a zoom trace (two traces with one signal name: zoom.js axisNames)
 * @param {(n:string) => void} o.load
 * @param {() => string[]} o.names
 * @param {() => void} o.schedule              redraw the scope
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {(size:number) => string} o.font
 * @param {() => string} [o.fontFamily]  CSS font family of the 3D views' axis labels and read-out
 *        (the panes' font); after a change call restyle()
 * @param {() => void} [o.onEdit]               a setting an LNB session keeps was changed in a
 *        pane's toolbar (perspective, dots, 1:1, All); the camera (views, rotate, zoom) is not one
 * @param {(p:number) => ({x:number,y:number,w:number,h:number}|null)} [o.legendBox]  pane p's
 *        legend as last drawn (overlay CSS px, like the pane rects), null when none
 * @param {() => Object} [o.aside]  kinds of the panes a smaller layout set aside ({pane: entry}):
 *        their cameras go into sessions too
 */
export function createXYZPanes(o) {
  const { state } = o;
  const doc = o.overlay.ownerDocument;
  const views = new Map();         // pane -> view
  const cameras = new WeakMap();   // kind entry -> camera of a pane that has no view now
  const gate = createLoadGate((n) => o.load(n));   // each trace asked for once per pane entry
  // Loading progress of a trace (a zoom trace: its source's), undefined when it is not loading.
  const progressOf = o.progressOf ?? ((n) => state.progress?.[n]);
  let language = null;
  // The shared renderer once a view has it: while its WebGL context is lost the 3D panes say so
  // (legend) and Save ▸ Image refuses, as for the scope's own context (they would be blank).
  let renderer3d = null;
  const watch = new AbortController();
  function useRenderer(renderer) {
    if (renderer3d) return;
    renderer3d = renderer;
    for (const type of ['webglcontextlost', 'webglcontextrestored']) {
      renderer.domElement.addEventListener(type, () => o.schedule(), { signal: watch.signal });
    }
  }
  const contextLost = () => views.size > 0 && Boolean(renderer3d?.getContext().isContextLost());
  let menuWidth = MENU_GUESS;      // the view menu button's, once measured (menuRoom)
  let rowHeight = ROW_GUESS;       // the toolbar row's height, once measured (menuBand)
  // An open view menu stays under its button: it closes when the page scrolls or the window
  // changes size.
  const closeMenus = () => { for (const view of views.values()) view.menu.close(); };
  for (const type of ['scroll', 'resize']) {
    doc.defaultView.addEventListener(type, closeMenus, { capture: true, passive: true, signal: watch.signal });
  }

  const kindOf = (p) => paneKindOf(state.paneKind, p);
  const isXYZ = (p) => kindOf(p).kind === 'xyz';
  // The toolbar's corner (CSS px; pane p in rect r, its legend `box`): top left, or top right when
  // the legend is on the left and reaches up into the toolbar's row (in the top-left corner, or in
  // the bottom-left one of a short pane), so that the row has the room beside it (at the bottom it
  // would cover the plot's axis titles and the X/Y/Z drop slots).
  const barCorner = (p, r, box) => {
    const corner = state.legendCorners?.[p];
    const high = corner === 'bl' && Boolean(box) && box.y < r.y + BAR_INSET + rowHeight + BAR_INSET;
    return corner === 'tl' || high ? 'tr' : 'tl';
  };
  const planOf = (p) => xyzPlan(kindOf(p), (n) => o.names().includes(n));
  const traceColor = (n) => (HEX.test(state.color[n] ?? '') ? state.color[n] : TEXT);
  const colorOf = (plan) => traceColor(plan.colorOf);
  /** Names of a plan's traces in its caption: signal names, with the trace name where two share one (axisNames). */
  const namesOf = (plan) => axisNames(plan.traces, o.displayName, o.isZoom);
  /** Axis title of trace n in the plot of `plan` (a canvas cannot typeset $..$: then the trace name). */
  const labelOf = (plan) => (n) => { const d = namesOf(plan).get(n) ?? o.displayName(n); return d && !d.includes('$') ? d : n; };
  /** Name of the Time axis of a plan: Time, or Frequency when its master is an FFT (horizontalAxisName). */
  const timeName = (plan, symbol = false) => horizontalAxisName(o.t, o.unitOf?.(plan.master), { symbol });
  const axisText = (v, plan) => (v === TIME_AXIS ? timeName(plan) : v);
  /** Its traces have different horizontal units (seconds and Hz): no common range. */
  const mixedUnits = (plan) => !sameAxis(plan.traces.map((n) => o.unitOf?.(n)));
  /** Time window pane p shows: its master's, or with range 'all' the range all its traces cover. */
  function windowOfPane(p, plan = planOf(p)) {
    if (!plan.master) return null;
    if (kindOf(p).range !== 'all') return o.windowOf(plan.master);
    if (mixedUnits(plan)) return null;
    const datas = plan.traces.map((n) => o.traceData(n));
    try { return datas.every(Boolean) ? overlapWindow(datas) : null; } catch { return null; }
  }

  function mount(p) {
    const host = doc.createElement('div');
    host.className = 'scope-3d';
    host.dataset.pane = String(p);
    const canvas = doc.createElement('canvas');
    canvas.className = 'scope-3d-plot';
    canvas.style.visibility = 'hidden';            // until it has data
    const cap = doc.createElement('canvas');
    cap.className = 'scope-3d-cap';
    cap.setAttribute('aria-hidden', 'true');
    const view = {
      pane: p, entry: kindOf(p), host, canvas, cap, bar: null, more: null, menu: null, plot: null, error: null,
      camera: null, shown: null, wait: null, timer: 0, retries: 0, status: null, disposed: false, sizes: null,
      area: null,
    };
    view.camera = cameras.get(view.entry) ?? null;
    toolbar(view);
    host.append(canvas, cap, view.bar, view.more);
    // The pane around the plot (beside its legend and toolbar) turns the view too, as the plot
    // does: a drag (a mouse or pen; a finger there scrolls the page) turns, pans or zooms it, the
    // wheel zooms it (about its middle: plot3d.js), a double-click resets it. So do the gaps of
    // the toolbar; the wheel also over its buttons and the view menu button (a press there is a
    // click), not over an open view menu.
    const live = () => canvas.style.visibility !== 'hidden';
    const around = (e) => e.target === host || e.target === view.bar || e.target === view.more;
    host.addEventListener('pointerdown', (e) => {
      if (!around(e) || e.pointerType === 'touch' || !live()) return;
      canvas.dispatchEvent(new (doc.defaultView.PointerEvent)('pointerdown', pressInit(e)));
    });
    host.addEventListener('contextmenu', (e) => { if (around(e) && live()) e.preventDefault(); }); // a right drag pans
    host.addEventListener('wheel', (e) => {
      if (e.target === canvas || view.more.lastChild.contains(e.target)) return;
      e.preventDefault();
      canvas.dispatchEvent(new (doc.defaultView.WheelEvent)('wheel', wheelInit(e)));
    }, { passive: false });
    host.addEventListener('dblclick', (e) => { if (around(e)) view.plot?.reset(); });
    o.overlay.after(host);
    views.set(p, view);
    sharedRenderer()
      .then((renderer) => {
        useRenderer(renderer);
        return view.disposed ? null : createPlot3D({
          canvas, renderer, t: o.t, fontFamily: o.fontFamily, textboxStyle: () => state.paneTextbox,
        });
      })
      .then((plot) => {
        if (!plot) return;
        if (view.disposed) { plot.dispose(); return; }
        view.plot = plot;
        if (view.camera) applyCamera(view, view.camera);
        view.camera = null;
        o.schedule();
      })
      .catch((e) => {
        if (view.disposed) return;
        view.error = e;
        o.schedule();
      });
    return view;
  }

  function unmount(view) {
    view.disposed = true;
    clearTimeout(view.timer);
    view.menu.dispose();
    const camera = view.plot ? view.plot.getState() : view.camera;
    if (camera) cameras.set(view.entry, camera);
    view.plot?.dispose();
    o.budget?.release(view.token);
    view.host.remove();
    views.delete(view.pane);
  }

  /** A camera from a session: plot3d.js validates it; a bad one leaves the view as it is. */
  function applyCamera(view, camera) {
    try { view.plot.setState(camera); } catch { /* not a camera state: keep the view */ }
  }

  /** A view button or menu item of pane `view` was used: `data` is its data-view or data-option. */
  function act(view, data) {
    if (!view.plot) return;
    const name = data.view, k = data.option;
    if (name) view.plot.setView(name);
    else if (k === 'range') {
      // Whole record or the time panes' window: a field of the pane's kind entry (kept in sessions).
      const e = kindOf(view.pane);
      state.paneKind = setPaneKind(state.paneKind, view.pane, { ...e, range: e.range === 'all' ? 'view' : 'all' });
      o.schedule();
      o.onEdit?.();
    } else {
      const s = view.plot.getState();
      view.plot.setOptions(k === 'perspective' ? { projection: s.projection === 'perspective' ? 'orthographic' : 'perspective' }
        : k === 'points' ? { drawMode: s.drawMode === 'points' ? 'line' : 'points' }
          : { equalAspect: !s.equalAspect });
      o.onEdit?.();
    }
    syncBar(view);
  }

  /**
   * The toolbar (a row of buttons) and the view menu (one button whose menu has the same actions,
   * js/menu.js: keyboard and pointer like the File menus); one of them is shown (layout).
   */
  function toolbar(view) {
    const bar = doc.createElement('div');
    bar.className = 'scope-3d-bar';
    bar.setAttribute('role', 'toolbar');
    const more = doc.createElement('div');
    more.className = 'scope-3d-more';
    more.hidden = true;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'scope-3d-more-button';
    const label = doc.createElement('span');
    const caret = doc.createElement('span');
    caret.className = 'menu-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.textContent = '▾';
    button.append(label, caret);
    const list = doc.createElement('div');
    list.className = 'menu-list scope-3d-menu';
    list.setAttribute('role', 'menu');
    more.append(button, list);
    const add = (data, text, role) => {
      const b = doc.createElement('button');
      b.type = 'button';
      Object.assign(b.dataset, data);
      if (text) b.textContent = text;
      bar.append(b);
      const item = b.cloneNode(true);
      item.setAttribute('role', role);
      list.append(item);
      b.addEventListener('click', () => act(view, b.dataset));
    };
    for (const name of VIEWS) add({ view: name }, name.toUpperCase(), 'menuitem');
    const separator = doc.createElement('div');
    separator.className = 'menu-separator';
    separator.setAttribute('role', 'separator');
    list.append(separator);
    for (const k of OPTIONS) add({ option: k }, '', 'menuitemcheckbox');
    view.bar = bar;
    view.more = more;
    view.menu = createMenus([{ button, menu: list }], {
      onOpen: () => placeMenu(view),
      onSelect: (item) => act(view, item.dataset),
    });
  }

  /** The open view menu under its button (above it when there is no room below), in the window. */
  function placeMenu(view) {
    const list = view.more.querySelector('[role="menu"]');
    const win = doc.defaultView;
    const b = view.more.firstChild.getBoundingClientRect();
    list.hidden = false;                           // (shown right after this: its size now)
    const w = list.offsetWidth, h = list.offsetHeight;
    const right = view.more.dataset.corner === 'tr';
    const left = Math.max(4, Math.min(win.innerWidth - w - 4, right ? b.right - w : b.left));
    const below = b.bottom + 2;
    const top = below + h <= win.innerHeight - 4 || b.top - 2 - h < 4 ? below : b.top - 2 - h;
    list.style.left = `${left}px`;
    list.style.top = `${top}px`;
  }

  /** Toolbar and menu texts (language), pressed and enabled states (its corner: layout). */
  function syncBar(view) {
    const set = (el, name, value) => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };
    const { bar, more } = view;
    const button = more.firstChild, list = more.lastChild;
    set(bar, 'aria-label', o.t('xyz.toolbar'));
    set(list, 'aria-label', o.t('xyz.toolbar'));
    set(button, 'aria-label', o.t('xyz.toolbar'));
    set(button, 'title', o.t('xyz.toolbar'));
    if (button.firstChild.textContent !== o.t('xyz.more')) button.firstChild.textContent = o.t('xyz.more');
    set(view.canvas, 'aria-label', o.t('xyz.canvas'));
    const s = view.plot?.getState();
    const units = view.shown?.units;
    const sameUnits = Boolean(units && units.every((u) => u === units[0]));
    for (const b of [...bar.children, ...list.querySelectorAll('button')]) {
      const v = b.dataset.view, k = b.dataset.option;
      const inMenu = b.parentNode === list;
      const title = v ? (v === 'iso' ? o.t('xyz.viewIso') : o.t('xyz.view', { plane: v.toUpperCase() })) : o.t(`xyz.${k}Title`);
      set(b, 'title', title);
      set(b, 'aria-label', title);
      if (k) {
        const text = o.t(`xyz.${k}`);
        if (b.textContent !== text) b.textContent = text;
        const on = k === 'perspective' ? s?.projection === 'perspective' : k === 'points' ? s?.drawMode === 'points'
          : k === 'range' ? kindOf(view.pane).range === 'all' : Boolean(s?.equalAspect);
        set(b, inMenu ? 'aria-checked' : 'aria-pressed', String(on));
      }
      const disabled = !s || (k === 'equal' && !sameUnits);
      // A menu item stays in the keyboard's reach (menu.js): aria-disabled.
      if (inMenu) set(b, 'aria-disabled', String(disabled));
      else if (b.disabled !== disabled) b.disabled = disabled;
    }
  }

  /**
   * Natural sizes (CSS px) of the toolbar's row and of the view menu button, measured again when
   * their texts or the fonts change (not kept while they have no size: the Scope tab is hidden).
   */
  function measure(view) {
    const key = `${o.t('xyz.perspective')}|${o.t('xyz.more')}|${doc.fonts?.status ?? ''}`;
    if (view.sizes?.key === key) return view.sizes;
    const { bar, more } = view;
    const hidden = [bar.hidden, more.hidden];
    bar.hidden = more.hidden = false;
    bar.style.width = 'max-content';
    const sizes = { key, bar: { w: bar.offsetWidth, h: bar.offsetHeight }, more: { w: more.offsetWidth, h: more.offsetHeight } };
    bar.style.width = '';
    [bar.hidden, more.hidden] = hidden;
    if (sizes.bar.w && sizes.more.w) {
      view.sizes = sizes;
      menuWidth = sizes.more.w;
      rowHeight = Math.max(sizes.bar.h, sizes.more.h);
    }
    return sizes;
  }

  /** The plot area (panes.js plotArea) of 3D pane p (rect r) beside legend box `box`. */
  function plotRoom(view, r, box) {
    const at = toolbarPlace(r, box, measure(view), barCorner(view.pane, r, box));
    return plotArea(r, [box, at], { measure: PLOT_SIZE });
  }

  /**
   * Whether 3D pane p (rect r) keeps legend box `box`, its axes a line each, rather than `other`,
   * the same legend with its axes on one line (scope.js): unless that leaves the plot (beside the
   * legend and the toolbar, plotArea) less than LEGEND_KEEP of the size `other` leaves it (a short
   * pane, whose 3D box follows its height), or narrower than PLOT_MIN_WIDTH px where `other`
   * leaves it wider, its box not much smaller (a small pane). null while the toolbar has not been
   * measured.
   */
  function legendFits(p, r, box, other) {
    const view = views.get(p);
    if (!view || !measure(view).bar.w) return null;
    const mine = plotRoom(view, r, box), theirs = plotRoom(view, r, other);
    if (mine.w < PLOT_MIN_WIDTH && theirs.w > mine.w && PLOT_SIZE(theirs) >= WIDER_KEEP * PLOT_SIZE(mine)) return false;
    return PLOT_SIZE(mine) >= LEGEND_KEEP * PLOT_SIZE(theirs);
  }

  /**
   * Pane p's toolbar row, or its view menu when the row does not fit (toolbarPlace), and the plot
   * canvas in the pane's plot area, clear of them and of the legend (panes.js plotArea: below
   * them, or beside them in a wide, low pane).
   */
  function layout(view, r) {
    const box = o.legendBox?.(view.pane) ?? null;
    const corner = barCorner(view.pane, r, box);
    for (const el of [view.bar, view.more]) if (el.dataset.corner !== corner) el.dataset.corner = corner;
    const at = toolbarPlace(r, box, measure(view), corner);
    if (view.bar.hidden !== at.compact) view.bar.hidden = at.compact;
    if (view.more.hidden !== !at.compact) {
      view.more.hidden = !at.compact;
      if (!at.compact) view.menu.close();
    }
    // The size of the 3D box with its labels follows the plot's height, or its width when it is
    // less than PLOT_ASPECT times as wide.
    const a = plotArea(r, [box, at], { measure: PLOT_SIZE });
    const area = { x: a.x - r.x, y: a.y - r.y, w: a.w, h: a.h };
    view.area = area;
    const st = view.canvas.style;
    for (const [key, value] of [['left', area.x], ['top', area.y], ['width', Math.max(0, area.w)], ['height', Math.max(0, area.h)]]) {
      if (st[key] !== `${value}px`) st[key] = `${value}px`;
    }
  }

  function place(view, r) {
    const st = view.host.style;
    for (const [key, value] of [['left', r.x], ['top', r.y], ['width', Math.max(0, r.w)], ['height', Math.max(0, r.h)]]) {
      if (st[key] !== `${value}px`) st[key] = `${value}px`;
    }
  }

  /** The pane's frame (like a time pane's grid border) on a 2D context, `px` device px per CSS px. */
  function frame(g, x, y, w, h, px) {
    const lw = Math.max(1, Math.round(px));
    g.strokeStyle = FRAME;
    g.lineWidth = lw;
    g.strokeRect(x + lw / 2, y + lw / 2, w - lw, h - lw);
  }

  /** The overlay's pixels of pane rect r (legend, drop slots) onto the pane's cap canvas, framed. */
  function copyCap(view, r, dpr) {
    const w = Math.round(r.w * dpr), h = Math.round(r.h * dpr);
    const cap = view.cap;
    if (!(w > 0 && h > 0 && o.overlay.width && o.overlay.height)) return;
    if (cap.width !== w) cap.width = w;
    if (cap.height !== h) cap.height = h;
    const g = cap.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.drawImage(o.overlay, Math.round(r.x * dpr), Math.round(r.y * dpr), w, h, 0, 0, w, h);
    frame(g, 0, 0, w, h, dpr);
  }

  // One 3D pane takes new data per frame: aligning and checking up to 1,000,000 points takes tens
  // of ms per pane, and several panes fed in one frame (a settled window they share) would hold
  // the page for their sum. The others wait for the next frames.
  let fedThisFrame = false;
  /** True when another pane was fed this frame: this one waits (the next frame is scheduled). */
  function waitTurn() {
    if (!fedThisFrame) { fedThisFrame = true; return false; }
    o.schedule();
    return true;
  }

  function clearPlot(view) {
    view.plot?.clearData();
    view.canvas.style.visibility = 'hidden';
    view.host.classList.remove('scope-3d-live');
    o.budget?.release(view.token);
    view.token = null;
    view.shown = null;
  }

  /** Give the pane's plot its data when its inputs changed (a new window once it settles). */
  function feed(view) {
    const plan = planOf(view.pane);
    const revisions = plan.traces.map((n) => o.axisRevision?.(n) ?? 0).join('|');
    const isFc = plan.traces.some((n) => o.fcAxisStatus?.(n));
    for (const n of plan.traces) {
      gate.need(view.pane, kindOf(view.pane), n, Boolean(o.traceData(n)), o.axisRevision?.(n));
    }
    if (!view.plot) return;
    const w = windowOfPane(view.pane, plan);
    const color = colorOf(plan);
    const timeLabel = timeName(plan, true);
    const labels = PANE_AXES.xyz.map((a) => (plan.axes[a] === TIME_AXIS ? `${TIME_AXIS}:${timeLabel}` : `${plan.axes[a]}:${labelOf(plan)(plan.axes[a] ?? '')}`));
    const datas = plan.traces.map((n) => o.traceData(n));
    const mixed = mixedUnits(plan);
    const hUnits = plan.traces.map((n) => horizontalUnit(o.unitOf?.(n))).join('|'); // their horizontal units
    const base = { reason: plan.reason, labels: labels.join('|'), color, datas, hUnits, revisions };
    const key = w ? `${w.tStart}|${w.tEnd}` : '';
    const shown = view.shown;
    const sameBase = shown && shown.reason === base.reason && shown.labels === base.labels && shown.hUnits === base.hUnits &&
      shown.revisions === revisions && shown.color === base.color && shown.datas.length === datas.length && shown.datas.every((d, i) => d === datas[i]);
    const now = doc.defaultView.performance.now();
    if (sameBase && shown.key === key) {
      if (isFc) {
        const canRetry = view.status === 'memory' && o.budget?.available !== shown.available;
        const tilesChanged = shown.approximate && shown.tiles !== paneTileKey(shown.plan);
        if (!canRetry && !tilesChanged) return;
        if (waitTurn()) return;
      } else {
        if (!shown.approximate || view.retries >= RETRIES) return;
        if (now - shown.at < RETRY) {
          if (!view.timer) view.timer = setTimeout(() => { view.timer = 0; o.schedule(); }, RETRY - (now - shown.at));
          return;
        }
        if (waitTurn()) return;
        view.retries++;
      }
    } else if (sameBase && shown.data) {
      // Only the window moved: wait until it has stopped moving.
      if (view.wait?.key !== key) view.wait = { key, at: now };
      if (now - view.wait.at < SETTLE) {
        if (!view.timer) view.timer = setTimeout(() => { view.timer = 0; o.schedule(); }, SETTLE);
        return;
      }
      if (waitTurn()) return;
      view.retries = 0;
    } else {
      if (shown?.data) clearPlot(view);
      if (waitTurn()) return;
      view.retries = 0;
    }
    view.wait = null;
    let result = null, admitted, token;
    let status = mixed ? 'units' : null;
    const retainBytes = (count) => 96 * count + 4096;
    try {
      if (!mixed && !plan.reason && datas.every(Boolean)) {
        if (isFc && w) {
          const admit = () => reservePaneSamples(o.budget, (cap) => planAlignedSeries(datas[0], datas.slice(1), w, cap),
            XYZ_MAX_POINTS, (plan) => retainBytes(plan.count) + Math.max(12 * plan.count, paneReadBytes(plan)), 2);
          admitted = admit();
          if (!admitted && view.token) {
            clearPlot(view);
            admitted = admit();
          }
        }
        if (isFc && w && !admitted) status = 'memory';
        else if (!w && kindOf(view.pane).range === 'all') status = 'empty';
        else {
          const timeUnit = horizontalUnit(o.unitOf?.(plan.master));
          result = xyzData(plan, (n) => o.traceData(n), w, {
            labelOf: labelOf(plan), color, timeUnit, timeLabel, fc: isFc, plan: admitted?.plan,
          });
          if (result?.data) {
            view.plot.setData(result.data);
            status = result.approximate ? 'approximate' : 'ok';
            if (admitted?.token) {
              o.budget.release(admitted.token);
              token = o.budget.reserve(retainBytes(result.count));
            }
          } else if (result) status = result.gaps ? 'gaps' : result.count < 2 ? 'empty' : 'approximate';
        }
      }
    } catch {
      status = null;
      result = null;
    } finally {
      o.budget?.release(admitted?.token);
      o.budget?.release(view.token);
      view.token = token;
    }
    if (!result?.data) view.plot.clearData();
    const live = status === 'ok' || (status === 'approximate' && Boolean(result?.data));
    view.canvas.style.visibility = live ? '' : 'hidden';
    view.host.classList.toggle('scope-3d-live', live); // its cursor (scope.css)
    view.shown = {
      ...base, key, at: now, approximate: Boolean(result?.approximate), data: Boolean(result?.data),
      plan: admitted?.plan, tiles: paneTileKey(admitted?.plan), available: o.budget?.available, stride: result?.stride,
      units: result?.data ? ['x', 'y', 'z'].map((a) => result.data[a].unit) : null,
    };
    if (status !== view.status) { view.status = status; o.schedule(); } // the legend's note
  }

  /**
   * After the scope drew its panes (overlay included): mount and unmount views for the panes
   * that are 3D now, place them, copy their legends, feed them data. `exporting`: render(scale)
   * for the PNG, only the overlay changes then.
   * @param {{x:number,y:number,w:number,h:number}[]} rects
   * @param {number} dpr
   * @param {boolean} [exporting]
   */
  function sync(rects, dpr, exporting = false) {
    for (const view of [...views.values()]) if (view.pane >= rects.length || !isXYZ(view.pane)) unmount(view);
    if (exporting) return;
    fedThisFrame = false;
    const lang = o.t('xyz.time');
    const relabel = lang !== language;
    language = lang;
    rects.forEach((r, p) => {
      if (!isXYZ(p)) return;
      const view = views.get(p) ?? mount(p);
      view.entry = kindOf(p);
      place(view, r);
      copyCap(view, r, dpr);
      feed(view);
      syncBar(view);
      layout(view, r);
      if (relabel) view.plot?.render(); // its read-out texts come from t()
    });
  }

  /**
   * Legend lines of a 3D pane: [{text, color, math, tail?}] (math: may hold $..$). The master's
   * time/div, "X <name>", "Y ..." and "Z ..." each in its trace's colour (Time in the text colour;
   * `compact`: all on one line in the trajectory's colour, where a line each does not fit), and a
   * note (unassigned, loading, approximate...).
   */
  function legend(p, compact = false) {
    const plan = planOf(p);
    const view = views.get(p);
    if (plan.reason) return [{ text: o.t(plan.reason === 'timeTwice' ? 'xyz.timeTwice' : 'xyz.unassigned'), color: MUTED, math: false }];
    const lines = [];
    const w = windowOfPane(p, plan);
    if (w) lines.push({ text: formatPerDiv((w.tEnd - w.tStart) / 10, horizontalUnit(o.unitOf?.(plan.master))), color: TEXT, math: false });
    const shown = namesOf(plan);
    const name = (a) => (plan.axes[a] === TIME_AXIS ? timeName(plan) : shown.get(plan.axes[a]) ?? o.displayName(plan.axes[a]));
    if (compact) lines.push({ text: o.t('xyz.caption', { x: name('x'), y: name('y'), z: name('z') }), color: colorOf(plan), math: true });
    else {
      lines.push(...axisLegendLines(o.t, PANE_AXES.xyz.map((a) => ({
        axis: a, name: name(a), color: plan.axes[a] === TIME_AXIS ? TEXT : traceColor(plan.axes[a]),
      }))));
    }
    for (const text of fcAxisNotes(plan.traces, o.fcAxisStatus, o.t, o.traceData)) {
      lines.push({ text, color: MUTED, math: false });
    }
    const failed = plan.traces.find((n) => !o.fcAxisStatus?.(n) && gate.failed(p, kindOf(p), n, Boolean(o.traceData(n)), progressOf(n) !== undefined));
    const note = failed ? o.t('xy.loadFailed', { name: failed })
      : view?.error ? o.t('xyz.failed', { detail: String(view.error?.message ?? view.error) })
      : contextLost() ? o.t('xyz.contextLost')
      : !view?.plot ? o.t('xyz.loading')
        : view.status === 'units' ? o.t('xy.noCommonAxis')
          : view.status === 'empty' ? o.t(horizontalUnit(o.unitOf?.(plan.master)) === 's'
            ? 'xy.noOverlap' : 'xy.noHorizontalOverlap')
            : view.status === 'memory' ? o.t('xy.fcMemory') : view.status === 'gaps' ? o.t('xyz.fcGaps')
              : view.status === 'approximate' ? o.t('xy.approximate') : null;
    if (note) lines.push({ text: note, color: MUTED, math: false });
    if (view?.shown?.stride > 1 && o.decimationNote?.() !== false) {
      lines.push({ text: o.t('xy.decimated', { n: view.shown.stride }), color: MUTED, math: false });
    }
    if (!failed) {
      for (const n of new Set(plan.traces)) {
        const seq = firstSegmentNote(o.t, n, o.traceData(n));
        if (seq) lines.push({ text: seq, color: MUTED, math: false });
      }
    }
    return lines;
  }

  /**
   * Drop slots of 3D pane p on the overlay, after its legend: while a descriptor is dragged (`hot`
   * is the slot under it), and dashed for an axis without a trace; none in the PNG.
   * @param {{dragging:boolean, hot:string|null, exporting:boolean, size:number}} v
   */
  function drawOverlay(p, rect, v) {
    if (v.exporting) return;
    const plan = planOf(p);
    const { axes } = plan;
    const ctx = o.ctx;
    const slots = xyzSlots(rect);
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    ctx.font = o.font(Math.min(v.size, 12));
    ctx.textBaseline = 'middle';
    for (const axis of PANE_AXES.xyz) {
      if (!v.dragging && axes[axis]) continue;
      const b = slots[axis];
      const hot = v.dragging && v.hot === axis;
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.globalAlpha = 1;
      if (hot) {
        ctx.fillStyle = 'rgba(23, 139, 233, 0.12)';
        ctx.fillRect(b.x, b.y, b.w, b.h);
      }
      ctx.strokeStyle = v.dragging ? DROP : '#B0B0B0';
      ctx.lineWidth = hot ? 2 : 1;
      ctx.setLineDash(v.dragging ? [] : [3, 2]);
      ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
      ctx.setLineDash([]);
      const label = axes[axis]
        ? o.t('xy.slot', { axis: axis.toUpperCase(), name: axisText(axes[axis], plan) })
        : o.t('xy.slotEmpty', { axis: axis.toUpperCase() });
      ctx.fillStyle = axes[axis] && axes[axis] !== TIME_AXIS ? (state.color[axes[axis]] ?? TEXT) : axes[axis] ? TEXT : MUTED;
      ctx.fillText(fit(ctx, label, b.w - 8), b.x + 4, b.y + b.h / 2);
    }
    ctx.restore();
  }

  function fit(ctx, text, max) {
    if (ctx.measureText(text).width <= max) return text;
    const chars = Array.from(text);
    while (chars.length && ctx.measureText(`${chars.join('')}…`).width > max) chars.pop();
    return chars.length ? `${chars.join('')}…` : '';
  }

  /**
   * The 3D views at their current cameras into the PNG (`g` at `scale` px per CSS px), each in its
   * pane's plot area as on screen (no toolbar).
   */
  function drawTo(g, rects, scale) {
    rects.forEach((r, p) => {
      if (!isXYZ(p)) return;
      const view = views.get(p);
      const x = Math.round(r.x * scale), y = Math.round(r.y * scale);
      const w = Math.round(r.w * scale), h = Math.round(r.h * scale);
      g.fillStyle = '#FFFFFF';
      g.fillRect(x, y, w, h);
      if (view?.plot && view.area && view.canvas.style.visibility !== 'hidden') {
        const a = view.area;
        try {
          g.drawImage(view.plot.renderToCanvas(scale), Math.round((r.x + a.x) * scale), Math.round((r.y + a.y) * scale));
        } catch { /* context lost: white */ }
      }
      frame(g, x, y, w, h, scale);
    });
  }

  return {
    isXYZ,
    /** Traces whose time window a 3D pane follows: [its master] (with range 'all' it shows more). */
    windowTraces: (p) => { const m = planOf(p).master; return m ? [m] : []; },
    /** Traces named in pane p's legend, with the colours it may draw them in: [[name, color]]. */
    legendNames: (p) => {
      if (!isXYZ(p)) return [];
      const plan = planOf(p);
      return plan.reason ? [] : plan.traces.flatMap((n) => [[n, traceColor(n)], [n, colorOf(plan)]]);
    },
    /**
     * Width (CSS px) a 3D pane's legend at the top leaves free at the top of the pane on the other
     * side (scope.js, panes.js legendRoom): the view menu goes there when the toolbar's row does
     * not fit beside the legend.
     */
    menuRoom: () => menuWidth + BAR_INSET + BAR_GAP,
    /**
     * Height (CSS px) of the toolbar's row at the top of a 3D pane, with its insets: a legend in a
     * bottom corner that reaches up into it leaves the view menu its room too (scope.js), on the
     * other side (barCorner: the top right for a legend at the bottom left).
     */
    menuBand: () => BAR_INSET + rowHeight + BAR_INSET,
    legendFits,
    /** Axis slot of 3D pane p at (px, py), or null. */
    slotAt: (p, rect, px, py) => (isXYZ(p) ? slotAt(rect, px, py, 'xyz') : null),
    /**
     * A wheel turn that reached the scope's overlay over a 3D pane (e.g. on its legend): zoom the
     * view. The copy does not bubble: back on the stage it would be forwarded here again.
     */
    wheel: (p, e) => views.get(p)?.canvas.dispatchEvent(new (doc.defaultView.WheelEvent)('wheel', wheelInit(e))),
    /** A double-click over 3D pane p that did not reach its view: its camera goes back (plot3d.js reset). */
    reset: (p) => views.get(p)?.plot?.reset(),
    legend,
    drawOverlay,
    sync,
    drawTo,
    /**
     * Session field plot3d: {pane: camera state} of the 3D panes, those a smaller layout set aside
     * (o.aside) included, or null when there is none.
     */
    serialize() {
      const out = {};
      const kinds = { ...(o.aside?.() ?? {}), ...(state.paneKind ?? {}) };
      for (const [k, e] of Object.entries(kinds)) {
        if (e?.kind !== 'xyz') continue;
        const existing = views.get(Number(k));
        // When a session shrinks the grid, rendering may not have unmounted the old view yet.
        const view = state.paneKind?.[k] === e || existing?.entry === e ? existing : null;
        const camera = view?.plot ? view.plot.getState() : (view?.camera ?? cameras.get(e));
        if (camera) out[k] = camera;
      }
      return Object.keys(out).length ? out : null;
    },
    /**
     * Apply a session's plot3d cameras to the 3D panes, set-aside ones included (after its pane
     * kinds were applied).
     */
    load(v) {
      const all = camerasOf(v);
      if (!all) return;
      const aside = o.aside?.() ?? {};
      for (const [k, camera] of Object.entries(all)) {
        const e = state.paneKind?.[k] ?? (Object.hasOwn(aside, k) ? aside[k] : null);
        if (e?.kind !== 'xyz') continue;
        const view = state.paneKind?.[k] === e ? views.get(Number(k)) : null;
        if (view?.plot) applyCamera(view, camera);
        else if (view) view.camera = camera;
        else cameras.set(e, camera);
      }
    },
    /** A changed axis entry retains its camera, including when its Pane is set aside. */
    keepCameras(before, after) {
      for (const [p, entry] of Object.entries(after)) {
        const previous = before[p];
        if (entry === previous || !previous || entry.kind !== 'xyz') continue;
        const view = views.get(Number(p));
        const camera = view?.entry === previous && view.plot ? view.plot.getState() : cameras.get(previous);
        if (camera) cameras.set(entry, camera);
        if (view?.entry === previous) view.entry = entry;
      }
    },
    resetData() {
      gate.reset();
      for (const view of views.values()) clearPlot(view);
    },
    /** True while the 3D panes cannot be drawn: the shared renderer's WebGL context is lost. */
    contextLost,
    /** The panes' font changed (o.fontFamily) or a font loaded: the views draw their labels again. */
    restyle() {
      for (const view of views.values()) view.plot?.render();
    },
    dispose() {
      watch.abort();
      for (const view of [...views.values()]) unmount(view);
    },
  };
}
