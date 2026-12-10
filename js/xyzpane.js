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
//   toolbar      view buttons XY / XZ / YZ / ISO, perspective, dots, equal aspect.
// The host is white: the 2D grid the scope draws under it never shows.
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

import { alignedSeries, overlapWindow } from './align.js';
import { createPlot3D } from './plot3d.js';
import { formatPerDiv } from './view.js';
import { horizontalUnit, sameAxis } from './zoom.js';
import { firstSegmentNote, horizontalAxisName } from './xyview.js';
import { PANE_AXES, TIME_AXIS, paneKindOf, setPaneKind, xyzPlan, xyzSlots, slotAt, camerasOf, createLoadGate } from './panes.js';

/** Most aligned points per 3D pane. */
export const XYZ_MAX_POINTS = 1000000;
/** A changed time window is applied after this long without further changes (ms). */
const SETTLE = 200;
/** While the values are approximate (raw samples not resident), retry at most this often (ms)... */
const RETRY = 500;
/** ... and this many times per window. */
const RETRIES = 10;
const VIEWS = ['xy', 'xz', 'yz', 'iso'];
const MUTED = '#707070';
const TEXT = '#212121';
const DROP = '#178BE9';
const FRAME = '#666666';   // the pane frame, as plot.js drawGrid draws it around time panes
const BAR_INSET = 4;       // the 3D toolbar's distance from the pane's edges (scope.css .scope-3d-bar)
const HEX = /^#[0-9a-f]{6}$/i;

export const I18N = {
  en: {
    'xyz.caption': 'X {x} · Y {y} · Z {z}',
    'xyz.time': 'Time',
    // The Time axis when its master's horizontal axis is not time (xyview.js horizontalAxisName).
    'xyz.frequency': 'Frequency',
    'xyz.horizontal': 'Horizontal',
    'xyz.unassigned': '3D: click here to choose X, Y and Z, or drop traces on the axes',
    'xyz.timeTwice': 'Time can be on one axis only',
    'xyz.loading': 'Loading the 3D view…',
    'xyz.failed': '3D view unavailable: {detail}',
    'xyz.contextLost': 'Graphics (WebGL) lost: the 3D view comes back when the browser restores it',
    'xyz.imageLost': 'the 3D views cannot be drawn right now: the browser lost their graphics (WebGL) context. Save the image again once they are back.',
    'xyz.toolbar': '3D view',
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
    'xyz.contextLost': '그래픽(WebGL)을 잃음: 브라우저가 되살리면 3D 보기가 다시 나타남',
    'xyz.imageLost': '브라우저가 그래픽(WebGL) 컨텍스트를 잃어 지금은 3D 보기를 그릴 수 없습니다. 3D 보기가 다시 나타나면 이미지를 다시 저장하세요.',
    'xyz.toolbar': '3D 보기',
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
export function xyzData(plan, dataOf, window, o = {}) {
  if (plan.reason || !window || !plan.master) return null;
  const traces = plan.traces.map(dataOf);
  if (traces.some((d) => !d)) return null;
  const s = alignedSeries(traces[0], traces.slice(1), window, o.maxPoints ?? XYZ_MAX_POINTS);
  const out = { data: null, approximate: s.approximate, count: s.t.length };
  if (s.t.length < 2) return out;
  const values = {};
  for (let k = 0; k < traces.length; k++) {
    const src = s.values[k];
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
  out.data = { t: s.t, x: axis('x'), y: axis('y'), z: axis('z'), color: HEX.test(o.color ?? '') ? o.color : TEXT };
  return out;
}

/**
 * WheelEventInit of the copy of wheel event `e` that a 3D view's canvas gets (createXYZPanes
 * wheel): the amounts, position and modifier keys of `e`; it does not bubble (the scope's stage
 * would forward it to the canvas again, without end) and can be cancelled (OrbitControls).
 */
export function wheelInit(e) {
  const init = { bubbles: false, cancelable: true, composed: false };
  for (const k of ['deltaX', 'deltaY', 'deltaZ', 'deltaMode', 'clientX', 'clientY', 'screenX', 'screenY',
    'button', 'buttons', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey']) {
    if (e[k] !== undefined) init[k] = e[k];
  }
  return init;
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

  const kindOf = (p) => paneKindOf(state.paneKind, p);
  const isXYZ = (p) => kindOf(p).kind === 'xyz';
  const planOf = (p) => xyzPlan(kindOf(p), (n) => o.names().includes(n));
  const colorOf = (plan) => (HEX.test(state.color[plan.colorOf] ?? '') ? state.color[plan.colorOf] : TEXT);
  /** Axis title in the plot (a canvas cannot typeset $..$: then the trace name). */
  const labelOf = (n) => { const d = o.displayName(n); return d && !d.includes('$') ? d : n; };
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
      pane: p, entry: kindOf(p), host, canvas, cap, bar: null, plot: null, error: null,
      camera: null, shown: null, wait: null, timer: 0, retries: 0, status: null, disposed: false, barSize: null,
    };
    view.camera = cameras.get(view.entry) ?? null;
    view.bar = toolbar(view);
    host.append(canvas, cap, view.bar);
    o.overlay.after(host);
    views.set(p, view);
    sharedRenderer()
      .then((renderer) => {
        useRenderer(renderer);
        return view.disposed ? null : createPlot3D({ canvas, renderer, t: o.t, fontFamily: o.fontFamily });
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
    const camera = view.plot ? view.plot.getState() : view.camera;
    if (camera) cameras.set(view.entry, camera);
    view.plot?.dispose();
    view.host.remove();
    views.delete(view.pane);
  }

  /** A camera from a session: plot3d.js validates it; a bad one leaves the view as it is. */
  function applyCamera(view, camera) {
    try { view.plot.setState(camera); } catch { /* not a camera state: keep the view */ }
  }

  function toolbar(view) {
    const bar = doc.createElement('div');
    bar.className = 'scope-3d-bar';
    bar.setAttribute('role', 'toolbar');
    const button = (data, onClick) => {
      const b = doc.createElement('button');
      b.type = 'button';
      Object.assign(b.dataset, data);
      b.addEventListener('click', () => { if (view.plot) { onClick(); syncBar(view); } });
      bar.append(b);
      return b;
    };
    for (const name of VIEWS) {
      const b = button({ view: name }, () => view.plot.setView(name));
      b.textContent = name.toUpperCase();
    }
    const option = (key, patch) => button({ option: key }, () => {
      view.plot.setOptions(patch(view.plot.getState()));
      o.onEdit?.();
    });
    option('perspective', (s) => ({ projection: s.projection === 'perspective' ? 'orthographic' : 'perspective' }));
    option('points', (s) => ({ drawMode: s.drawMode === 'points' ? 'line' : 'points' }));
    option('equal', (s) => ({ equalAspect: !s.equalAspect }));
    // Whole record or the time panes' window: a field of the pane's kind entry (kept in sessions).
    button({ option: 'range' }, () => {
      const e = kindOf(view.pane);
      state.paneKind = setPaneKind(state.paneKind, view.pane, { ...e, range: e.range === 'all' ? 'view' : 'all' });
      o.schedule();
      o.onEdit?.();
    });
    return bar;
  }

  /** Toolbar texts (language), corner, pressed and enabled states. */
  function syncBar(view) {
    const set = (el, name, value) => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };
    const bar = view.bar;
    set(bar, 'aria-label', o.t('xyz.toolbar'));
    set(view.canvas, 'aria-label', o.t('xyz.canvas'));
    // Top left, or top right when the legend is in that corner (at the bottom it would cover the
    // plot's axis titles and the X/Y/Z drop slots).
    set(bar, 'data-corner', state.legendCorners?.[view.pane] === 'tl' ? 'tr' : 'tl');
    const s = view.plot?.getState();
    const units = view.shown?.units;
    const sameUnits = Boolean(units && units.every((u) => u === units[0]));
    for (const b of bar.children) {
      const v = b.dataset.view, k = b.dataset.option;
      const title = v ? (v === 'iso' ? o.t('xyz.viewIso') : o.t('xyz.view', { plane: v.toUpperCase() })) : o.t(`xyz.${k}Title`);
      set(b, 'title', title);
      set(b, 'aria-label', title);
      if (k) {
        const text = o.t(`xyz.${k}`);
        if (b.textContent !== text) b.textContent = text;
        const on = k === 'perspective' ? s?.projection === 'perspective' : k === 'points' ? s?.drawMode === 'points'
          : k === 'range' ? kindOf(view.pane).range === 'all' : Boolean(s?.equalAspect);
        set(b, 'aria-pressed', String(on));
      }
      const disabled = !s || (k === 'equal' && !sameUnits);
      if (b.disabled !== disabled) b.disabled = disabled;
    }
  }

  /**
   * The toolbar does not cover the legend (its time/div and caption): at the top, beside the legend
   * when that row has room for the whole toolbar, else under the legend (small panes, e.g. 4 × 4)
   * when it fits there above the X/Y/Z drop slots.
   */
  function placeBar(view, r) {
    const box = o.legendBox?.(view.pane);
    const size = box && barSize(view);
    let top = BAR_INSET;
    if (box && box.y < r.y + BAR_INSET + size.h) {
      const room = view.bar.dataset.corner === 'tr' ? r.x + r.w - (box.x + box.w) : box.x - r.x;
      const under = box.y + box.h - r.y + BAR_INSET;
      const floor = xyzSlots(r).x.y - r.y; // the slots' top
      if (room < size.w + 2 * BAR_INSET && under + size.h + BAR_INSET <= floor) top = under;
    }
    if (view.bar.style.top !== `${top}px`) view.bar.style.top = `${top}px`;
  }

  /**
   * The toolbar's size on one row (CSS px), measured again when its texts or the fonts change (not
   * kept while it has no size: the Scope tab is hidden).
   */
  function barSize(view) {
    const key = `${o.t('xyz.perspective')}|${doc.fonts?.status ?? ''}`;
    if (view.barSize?.key === key) return view.barSize;
    const st = view.bar.style;
    st.width = 'max-content';
    st.maxWidth = 'none';
    const size = { key, w: view.bar.offsetWidth, h: view.bar.offsetHeight };
    st.width = st.maxWidth = '';
    if (size.w && size.h) view.barSize = size;
    return size;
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

  /** Give the pane's plot its data when its inputs changed (a new window once it settles). */
  function feed(view) {
    const plan = planOf(view.pane);
    for (const n of plan.traces) gate.need(view.pane, kindOf(view.pane), n, Boolean(o.traceData(n)));
    if (!view.plot) return;
    const w = windowOfPane(view.pane, plan);
    const color = colorOf(plan);
    const timeLabel = timeName(plan, true);
    const labels = PANE_AXES.xyz.map((a) => (plan.axes[a] === TIME_AXIS ? `${TIME_AXIS}:${timeLabel}` : `${plan.axes[a]}:${labelOf(plan.axes[a] ?? '')}`));
    const datas = plan.traces.map((n) => o.traceData(n));
    const mixed = mixedUnits(plan);
    const hUnits = plan.traces.map((n) => horizontalUnit(o.unitOf?.(n))).join('|'); // their horizontal units
    const base = { reason: plan.reason, labels: labels.join('|'), color, datas, hUnits };
    const key = w ? `${w.tStart}|${w.tEnd}` : '';
    const shown = view.shown;
    const sameBase = shown && shown.reason === base.reason && shown.labels === base.labels && shown.hUnits === base.hUnits &&
      shown.color === base.color && shown.datas.length === datas.length && shown.datas.every((d, i) => d === datas[i]);
    const now = doc.defaultView.performance.now();
    if (sameBase && shown.key === key) {
      if (!shown.approximate || view.retries >= RETRIES) return;
      // Raw tiles arrive (trace-store onUpdate) within RETRY: look again once it has passed.
      if (now - shown.at < RETRY) {
        if (!view.timer) view.timer = setTimeout(() => { view.timer = 0; o.schedule(); }, RETRY - (now - shown.at));
        return;
      }
      if (waitTurn()) return;
      view.retries++;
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
      if (waitTurn()) return;
      view.retries = 0;
    }
    view.wait = null;
    let result = null;
    try {
      const timeUnit = horizontalUnit(o.unitOf?.(plan.master));
      result = mixed ? null : xyzData(plan, (n) => o.traceData(n), w, { labelOf, color, timeUnit, timeLabel });
    } catch { result = null; }
    let status = mixed ? 'units' : !result ? null : !result.data ? (result.count < 2 ? 'empty' : 'approximate')
      : result.approximate ? 'approximate' : 'ok';
    if (result?.data) {
      try { view.plot.setData(result.data); } catch { status = null; }
    }
    view.canvas.style.visibility = status === 'ok' || (status === 'approximate' && result?.data) ? '' : 'hidden';
    view.shown = {
      ...base, key, at: now, approximate: Boolean(result?.approximate), data: Boolean(result?.data),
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
      placeBar(view, r);
      if (relabel) view.plot?.render(); // its read-out texts come from t()
    });
  }

  /**
   * Legend lines of a 3D pane: [{text, color, math}] (math: may hold $..$). The master's time/div,
   * the caption in the trajectory's colour, and a note (unassigned, loading, approximate...).
   */
  function legend(p) {
    const plan = planOf(p);
    const view = views.get(p);
    if (plan.reason) return [{ text: o.t(plan.reason === 'timeTwice' ? 'xyz.timeTwice' : 'xyz.unassigned'), color: MUTED, math: false }];
    const lines = [];
    const w = windowOfPane(p, plan);
    if (w) lines.push({ text: formatPerDiv((w.tEnd - w.tStart) / 10, horizontalUnit(o.unitOf?.(plan.master))), color: TEXT, math: false });
    const name = (a) => (plan.axes[a] === TIME_AXIS ? timeName(plan) : o.displayName(plan.axes[a]));
    lines.push({ text: o.t('xyz.caption', { x: name('x'), y: name('y'), z: name('z') }), color: colorOf(plan), math: true });
    const failed = plan.traces.find((n) => gate.failed(p, kindOf(p), n, Boolean(o.traceData(n)), progressOf(n) !== undefined));
    const note = failed ? o.t('xy.loadFailed', { name: failed })
      : view?.error ? o.t('xyz.failed', { detail: String(view.error?.message ?? view.error) })
      : contextLost() ? o.t('xyz.contextLost')
      : !view?.plot ? o.t('xyz.loading')
        : view.status === 'units' ? o.t('xy.noCommonAxis')
          : view.status === 'empty' ? o.t('xy.noOverlap')
            : view.status === 'approximate' ? o.t('xy.approximate') : null;
    if (note) lines.push({ text: note, color: MUTED, math: false });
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

  /** The 3D views at their current cameras into the PNG (`g` at `scale` px per CSS px). */
  function drawTo(g, rects, scale) {
    rects.forEach((r, p) => {
      if (!isXYZ(p)) return;
      const view = views.get(p);
      const x = Math.round(r.x * scale), y = Math.round(r.y * scale);
      const w = Math.round(r.w * scale), h = Math.round(r.h * scale);
      g.fillStyle = '#FFFFFF';
      g.fillRect(x, y, w, h);
      if (view?.plot && view.canvas.style.visibility !== 'hidden') {
        try { g.drawImage(view.plot.renderToCanvas(scale), x, y); } catch { /* context lost: white */ }
      }
      frame(g, x, y, w, h, scale);
    });
  }

  return {
    isXYZ,
    /** Traces whose time window a 3D pane follows: [its master] (with range 'all' it shows more). */
    windowTraces: (p) => { const m = planOf(p).master; return m ? [m] : []; },
    /** Traces named in pane p's legend caption, with the caption colour: [[name, color]]. */
    legendNames: (p) => {
      if (!isXYZ(p)) return [];
      const plan = planOf(p);
      return plan.reason ? [] : plan.traces.map((n) => [n, colorOf(plan)]);
    },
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
        const view = views.get(Number(k));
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
        const view = views.get(Number(k));
        if (view?.plot) applyCamera(view, camera);
        else if (view) view.camera = camera;
        else cameras.set(e, camera);
      }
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
