// The oscilloscope view: panes laid out like the scope screen, GPU-drawn traces, a legend inside
// each pane (time/div and the traces' signal names with $..$ math and scales; a click on it sets the
// pane's type (Time, XY, 3D and their axes), its corner, its arrangement, the pane's zero-level
// markers and the legends' font size), XY and 3D panes (xypane.js, xyzpane.js), zoom traces, and the
// MAUI-style descriptor strip (descriptors.js draws it; this module wires what its boxes do).
// Wires lnb.js/layout.js/trace-store.js/plot.js/view.js/descriptors.js.

import { createPlotRenderer, hexToRgba, watchPixelRatio } from './plot.js';
import { drawEnvelope, drawTrace, formatPerDiv, sampleIndexAt, traceExtent } from './view.js';
import { withinOneSegment } from './segments.js';
import { lineStyleOf } from './line-style.js';
import { TraceStore } from './trace-store.js';
import {
  initialView, paneRects, headerVerticalFrame as acquisitionFrame, autoVerticalFrame, niceStep, reassignPanes, wantedPanes, choosePanes, copyFrame,
  timebaseView, zeroLevelMarkers, legendLayout, legendLineRoom, LEGEND_CORNERS, LEGEND_ARRANGEMENTS, LEGEND_ARRANGEMENT,
  LEGEND_FONT_RANGE, LEGEND_FONT_SIZE, DECIMATION_NOTE, decimationNoteOf, timePaneTraces,
} from './layout.js';
import { defaultColor, recoverColors } from './colors.js';
import { readEntry } from './lnb.js';
import {
  createAnnotations, importScopeLabels, findScopeLabel, scopeLabelEdit, scopeLabelRecolor, detachTraceEdits,
  annotationTraces, followTraces, followedWindow,
} from './annotate.js';
import { readTrcHeader } from './trc.js';
import { createBudget } from './compute-jobs.js';
import { deletePlan, dependencyOrder, fcSummary, isFftFc, isIndexedFc, isStreamFc } from './fc-model.js';
import { cachedTraceMeta, createFcAnnouncements, createFcCommands, createFcRuns, defaultFunctionOperator, fcColor,
  fcRecordWindow, fcSource, fcStatusText, freezeRecipe, planFcAxisEdit, sortFcNames } from './fc-scope.js';
import { defaultSources, editorSources, openFunctionEditor } from './fc-editor.js';
import { createEventFcActions, fcMeasurementHeader, fcMeasurementSource } from './fc-event-ui.js';
import { eventInfoText } from './fc-events.js';
import { createFcComputeClient } from './fc-compute-client.js';
import { createComputeWorkerHost } from './compute-host.js';
import { isEresChannel, openEresDetails } from './eres-detail.js';
import { keepFcSources } from './preset.js';
import { createHistory } from './history.js';
import {
  axisKind, boxDropAction, canOwnWindow, hasOwnAxis, horizontalUnit, isSecondsUnit, isZoomAreaDrag, isZoomName,
  legendNames, legendScales, lssTraceWindows, maxWindowSpan, nextZoomName, ownWindowAfterEdit, panWindow, paneWindow,
  pressAction, recordWindow, sameUnit, sameWindow, scrollIntent, snapCenter, sortZoomNames, staleLssWindows,
  traceCopySpec, wheelDelta, windowCenter, windowTargets, zoomArea, zoomDialogDefaults, zoomFromArea, zoomWindow,
} from './zoom.js';
import { createAnnotationLayer } from './annotate-layer.js';
import { issueVars } from './parser-messages.js';
import {
  openTraceEditor, openTimebaseEditor, openLegendEditor, openZoomEditor, openPaneTypesEditor, openEditor,
} from './trace-editor.js';
import {
  parseMath, inlineSvg, inlineSvgNow, svgExSize, inlineImage, inlineImageNow, fontLoadWatcher, drawText, drawFormula, drawTextboxFrame,
} from './textbox.js';
import {
  buildDescriptorModel, createDescriptorStrip, drawDescriptorStrip, layoutDescriptorStrip, plainSignalName, stripHeight,
} from './descriptors.js';
import { channelDefs, mathDefs, measureDefs, profileForModel } from './lss-defs.js';
import { timeSource } from './measure-pairs.js';
import { createWorkerRunner } from './compute-worker.js';
import { MAX_COLUMNS, createMeasureTable, measureSource, sourceInput, resolveSource, traceReader } from './measure-table.js';
import { drawMeasureImage, imageGrid, layoutMeasureImage, prepareMeasureImage } from './measure-image.js';
import { openMeasureEditor, openMeasureSetup } from './measure-editor.js';
import { suggestThdF0 } from './measure-suggest.js';
import { isFcName } from './fc-model.js';
import { createAbort } from './range-decode.js';
import {
  isTimePane, keepPaneKinds, setPaneKind, assignAxis, keepPaneTraces, paneKindOf, PANE_AXES, gatherOnTimePane, legendRoom,
  axisCandidates, changedPaneKinds, restorePaneAxes,
} from './panes.js';
import { createXYPanes, paneTypeSection } from './xypane.js';
import { createXYZPanes } from './xyzpane.js';
import {
  DEFAULT_GRID_DOTS, gridDotsOf, snapGridDots, DEFAULT_PANE_TEXTBOX, paneTextboxOf, paneTextOutline,
} from './display-options.js';
import { DEFAULT_PANE_FONT, isPaneFont, loadPaneFont, paneFontFamily, paneFontLoaded } from './pane-font.js';

/** Physical value at time t. A sequence uses the first segment with a sample there. */
export function valueAt(d, time) {
  if (!d) return null;
  const i = sampleIndexAt(d, time);
  if (i < 0) return null;
  // Only samples in memory: a pointer move must not read a 1 M-sample tile from the file.
  const raw = d.rawRange(i, i + 1, { fetch: false });
  if (raw) {
    if (d.header !== null) return d.gain * raw[0] - d.offset;
    return Number.isNaN(raw[0]) ? null : raw[0];
  }
  // Raw not resident: middle of the finest kept min/max block (a float block of NaN only: none).
  for (let k = 1; k <= d.pyramid.levelCount; k++) {
    const lv = d.pyramid.levels[k];
    if (!lv) continue;
    const block = d.pyramid.factor ** k, p = Math.floor(i / block);
    // A sequence trace: no value from a block that mixes two segments.
    if (!withinOneSegment(d.segments, p * block, Math.min((p + 1) * block, d.count))) return null;
    const value = d.gain * (lv[2 * p] + lv[2 * p + 1]) / 2 - d.offset;
    return Number.isNaN(value) ? null : value;
  }
  return null;
}

/** The trace's acquisition frame, or a frame from the measured extent for a computed trace. */
export function headerVerticalFrame(d) {
  return d.header === null ? topLevelFrame(d) : acquisitionFrame(d.header);
}

function finiteExtremes(pyramid) {
  if (pyramid.finite) return pyramid.finite;
  let min = Infinity, max = -Infinity;
  for (const value of pyramid.levels[pyramid.levelCount]) {
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return [min, max];
}

export function topLevelFrame(d, upper) {
  const top = d.pyramid.levels[d.pyramid.levelCount];
  if (d.header === null) {
    // The finite samples' extremes (lod.js `finite`); ±Infinity is left out (plot.js draws it at
    // the pane's edge), so one such sample does not take the frame with it. A pyramid without
    // `finite`: the finite entries of its top level.
    let [mn, mx] = finiteExtremes(d.pyramid);
    if (upper) {
      const [low, high] = finiteExtremes(upper.pyramid);
      mn = Math.min(mn, low);
      mx = Math.max(mx, high);
    }
    if (!(mn <= mx)) return autoVerticalFrame(1, 0, 0, 0);
    const frame = autoVerticalFrame(d.gain, d.offset, mn, mx);
    const lo = d.gain * mn - d.offset;
    const hi = d.gain * mx - d.offset;
    if (!Number.isFinite(frame.center)) frame.center = lo / 2 + hi / 2;
    const span = Math.abs(hi - lo) || Math.abs(hi);
    if (frame.perDiv === Infinity) frame.perDiv = 5e307;
    else if (span > 0 && span < 2 ** -1020) {
      frame.perDiv = Math.max(Number.MIN_VALUE, niceStep(Math.max(Number.MIN_VALUE, span * (1.1 / 8))));
    }
    return frame;
  }
  let mn = 32767, mx = -32768;
  for (let i = 0; i < top.length; i += 2) {
    if (top[i] < mn) mn = top[i];
    if (top[i + 1] > mx) mx = top[i + 1];
  }
  return autoVerticalFrame(d.gain, d.offset, mn, mx);
}

/**
 * Trace colours as shown on the scope, recovered from the notebook's ScreenDump.png.
 * Returns null when there is no screen dump or its descriptor strip does not match.
 * @param {import('./types.js').LnbDocument} doc
 * @param {import('./types.js').LssSetup|null} lss
 */
export async function screenColors(doc, lss) {
  if (!doc.screenDump || typeof createImageBitmap !== 'function') return null;
  try {
    const names = doc.traces.map((e) => e.filename.replace(/\.trc$/i, ''));
    const iv = initialView(lss, names);
    const bytes = await readEntry(doc, doc.screenDump);
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    bmp.close?.();
    return recoverColors(g.getImageData(0, 0, canvas.width, canvas.height), names.filter((n) => iv.visible[n]));
  } catch {
    return null; // colours are a nicety; never block opening the notebook
  }
}

const LEGEND = { pad: 3, inset: 4, alpha: 0.85 };
/** The zoom area (R15): grey at 85% transparency, no border. */
const ZOOM_AREA_FILL = 'rgba(128,128,128,0.15)';
/** Line height of a legend: a formula is scaled down to fit it. */
const lineHeightOf = (size) => Math.round((size * 4) / 3);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/**
 * A map keyed by trace names, which come from file names: no inherited members, so a trace named
 * "constructor", "toString" or "__proto__" is a plain key like any other.
 */
const nameMap = (entries = {}) => Object.assign(Object.create(null), entries);
/** Maps of the state keyed by trace names (nameMap), also when a session or preset replaces one. */
const NAME_MAPS = ['paneOf', 'visible', 'color', 'lineWidth', 'lineMode', 'frame'];

/**
 * Mount a scope view for an opened notebook.
 * @param {HTMLElement} container
 * @param {Object} o
 * @param {Blob} o.file                       the .lnb file
 * @param {import('./types.js').LnbDocument} o.doc
 * @param {import('./types.js').LssSetup|null} o.lss
 * @param {Object<string,string>} [o.colors]  recovered colours by trace name
 * @param {(key:string, vars?:Object) => string} [o.t]  i18n
 * @param {(msg:string, text:(t:Function) => string) => void} [o.onStatus]  a trace could not be
 *           read, or the LaTeX pane font could not be loaded: msg, and text(t) that gives it in the
 *           language of t (the whole message, for a banner of its own; it follows a language change)
 * @param {() => boolean} [o.keysEnabled]  false while the annotation keys belong elsewhere
 * @param {(name:string|null) => void} [o.onTraceChange]  something an LNB session keeps was changed:
 *        about trace `name`, or (null) a legend or timebase setting applied in its popover or a 3D
 *        pane's toolbar option
 * @param {() => void} [o.onMemory]  once: the traces do not all fit the memory budget (TraceStore)
 * @param {() => void} [o.onReadError]  once: the file can no longer be read (TraceStore tiles)
 * @returns {{setGrid:(g:{rows:number,cols:number})=>void, render:()=>void, dispose:()=>void,
 *            state:Object, renderer:Object}}
 */
export function createScopeView(container, o) {
  const t = o.t ?? ((k, v) => (v ? `${k} ${JSON.stringify(v)}` : k));
  container.classList.add('scope');
  container.innerHTML = `
    <div class="scope-stage"><canvas class="scope-gl"></canvas><canvas class="scope-overlay"></canvas><div class="scope-legends"></div></div>
    <div class="scope-measure" id="scope-measure-panel" hidden></div>
    <div class="scope-strip"></div><span class="scope-compute-status" role="status"></span>`;
  const stage = container.querySelector('.scope-stage');
  const glCanvas = container.querySelector('.scope-gl');
  const overlay = container.querySelector('.scope-overlay');
  const legendHost = container.querySelector('.scope-legends');
  const stripHost = container.querySelector('.scope-strip');
  const computeStatus = container.querySelector('.scope-compute-status');
  stripHost.style.minHeight = `${stripHeight()}px`;
  const ctx = overlay.getContext('2d');
  let renderer = createPlotRenderer(glCanvas); // built again when a lost WebGL context comes back
  if (!renderer) throw new Error('WebGL2 unavailable');
  let glLost = false; // the WebGL context is lost (no GL work until it comes back, see contextLost)

  // The notebook's traces, in natural order; `names` adds the zoom traces made here (Zc1, Zc2, ...
  // in numeric order, see syncNames). Only baseNames have data in the notebook.
  const baseNames = o.doc.traces.map((e) => e.filename.replace(/\.trc$/i, ''));
  let names = baseNames;
  const entryOf = Object.fromEntries(o.doc.traces.map((e) => [e.filename.replace(/\.trc$/i, ''), e]));
  const acquisitionFilters = new Map(channelDefs(o.lss).map(({ name, acquisitionEres }) => [name, acquisitionEres]));
  const iv = initialView(o.lss, baseNames);
  const recovered = (n) => (o.colors && Object.hasOwn(o.colors, n) ? o.colors[n] : null);
  const state = {
    grid: iv.grid,
    paneOf: nameMap(iv.paneOf),
    visible: nameMap(iv.visible),
    labels: iv.labels,
    color: nameMap(Object.fromEntries(baseNames.map((n) => [n, recovered(n) ?? defaultColor(n)]))),
    frame: nameMap(),       // name -> {center, perDiv}
    data: nameMap(),        // name -> TraceData once loaded
    progress: nameMap(),    // name -> 0..1 while loading
    failed: nameMap(),      // name -> true: its samples could not be read (load; legend and strip say so)
    lineWidth: nameMap(),   // name -> line width in CSS px (absent: 1, line-style.js)
    lineMode: nameMap(),    // name -> 'line' | 'dots' (absent: 'line')
    view: iv.time ? { tStart: iv.time.tStart, tEnd: iv.time.tEnd } : null,
    homeView: null,
    // Own time windows of non-channel traces (canOwnWindow): name -> {tStart, tEnd}; a trace
    // without one follows `view`. A trace whose horizontal axis is not time (zoom.js hasOwnAxis:
    // an FFT in Hz) always has one once its unit is known, in that unit (settleAxis). homeWindow:
    // where a double-click returns such a window (the Setup.lss window or a zoom area; absent:
    // homeView, or the whole record of a trace with an axis of its own, homeOf).
    window: nameMap(),
    homeWindow: nameMap(),
    // Zoom traces made in O‘ahu (R15): Zc name -> {source}, the notebook trace whose samples it
    // shows (a zoom of a zoom shows its root's). A zoom trace has its own paneOf, visible, color,
    // alias, frame, window and homeWindow entries but never one in data or progress: it reuses
    // its source's data, pyramid and tiles (sourceOf, dataOf, progressOf).
    zoom: {},
    fc: nameMap(),          // immutable recipes; the run owns each computed result
    selected: null,
    // Signal names: Setup.lss Alias, else the label; the user can rename (LaTeX $...$ allowed).
    alias: nameMap(Object.fromEntries(baseNames.map((n) => [n, o.lss?.traces?.[n]?.alias || o.lss?.traces?.[n]?.label || '']))),
    dropTarget: -1,         // pane highlighted while a trace box is dragged
    zeroLevels: [],         // panes (indices, ascending) that show their traces' zero levels
    legendCorners: {},      // pane index -> 'tl' | 'tr' | 'bl' | 'br' of its legend (absent: 'tr')
    legendArrangements: {}, // pane index -> '1xN' | '2xN' | 'Nx1' of its legend (absent: 'Nx1')
    legendFontSize: LEGEND_FONT_SIZE, // px, every pane legend and the zero-level names
    decimationNote: DECIMATION_NOTE, // the XY legends note a decimated curve (all panes)
    paneKind: {},           // pane index -> {kind: 'xy', x, y} (panes.js); absent: a time pane
    gridDots: DEFAULT_GRID_DOTS, // % opacity of the dotted division lines of time and XY panes (display-options.js)
    paneTextbox: DEFAULT_PANE_TEXTBOX,
    paneFont: DEFAULT_PANE_FONT, // font of every text on the panes (pane-font.js): 'sans' | 'latex' | 'times'
  };
  // The family the panes' texts are drawn in: state.paneFont's once its faces are loaded (see
  // usePaneFont), so no text is drawn in a stand-in face and laid out again a moment later.
  let paneFamily = paneFontFamily(DEFAULT_PANE_FONT);
  const legendFont = (size) => `${size}px ${paneFamily}`;
  const zeroFont = (size) => `600 ${size}px ${paneFamily}`;
  /** Each pane's legend as last drawn ({x, y, w, h}, CSS px in the stage), or null: see legendAt. */
  const legendBounds = [];
  // The pane chosen for each trace: its Setup.lss pane, else where the user dropped it, a session
  // or preset put it (choosePanes) or a zoom trace was made. A layout change puts every trace there
  // again, or in the last pane when the grid has no such pane (setGrid, layout.js wantedPanes), so
  // a smaller layout and back keeps the placement. Code that moves a trace updates it (moveTrace).
  let chosenPane = nameMap(iv.paneOf);

  // XY panes (xypane.js): pairs, drawing, legend lines, axis slots, read-out. A zoom trace on an
  // axis reads its source's samples (dataOf); deleting it empties its axes (deleteZoom: a new zoom
  // trace that reuses the name is not plotted there), and undo puts it back on them.
  const xy = createXYPanes({
    get renderer() { return renderer; }, // the current one: a new one after a restored WebGL context
    ctx, state, t, windowOf, displayName, load, font: legendFont,
    isZoom: (n) => isZoom(n), // captions of two traces with one signal name (zoom.js axisNames)
    unitOf: (n) => unitOf(n), // its legend's time/div in the X trace's horizontal unit
    traceData: paneDataOf, fcAxisStatus, axisRevision,
    get budget() { return paneBudget; },
    progressOf: (n) => progressOf(n),
    names: () => names,
    decimationNote: () => state.decimationNote !== false, // the legend setting of all panes
    legendBox: (p) => legendBounds[p] ?? null, // its axis slots keep clear of it
  });
  // 3D panes (xyzpane.js): a plot3d.js view over each, fed with aligned data; cameras in sessions.
  const xyz = createXYZPanes({
    overlay, ctx, state, t, windowOf, displayName, load, schedule, font: legendFont,
    isZoom: (n) => isZoom(n),
    fontFamily: () => paneFamily, // the 3D views' axis labels and read-out
    unitOf: (n) => unitOf(n),
    traceData: paneDataOf, fcAxisStatus, axisRevision,
    get budget() { return paneBudget; },
    progressOf: (n) => progressOf(n),
    names: () => names,
    onEdit: () => o.onTraceChange?.(null),
    legendBox: (p) => legendBounds[p] ?? null, // the toolbar and the view keep clear of it
    aside: () => paneKindsAside,
    decimationNote: () => state.decimationNote !== false,
  });
  let xyDrop = null;        // while a box is dragged: {pane, axis} of the XY/3D axis slot under it (pane -1: none)
  let paneKindsAside = {};  // kinds of panes a smaller layout dropped, back when they return (panes.js keepPaneKinds)
  let exporting = false;    // render() for the PNG: no hints, no read-out

  // Math, memory and zoom traces the scope showed with their own horizontal zoom (Setup.lss
  // <trace>.Zoom.HorZoom/HorPos) open with that window, also while they are off (their box shows
  // it), and it is their home window. It only means time when the trace's horizontal unit is
  // seconds: once its header is read (settleUnit) a trace in another unit (e.g. an FFT in Hz)
  // loses it again, and so do copies of it made before (zoom.js staleLssWindows); they show the
  // whole record in that unit instead (settleAxis). From then on the window is like any other: an
  // edit or a session decides.
  const lssWindows = lssTraceWindows(o.lss, baseNames, iv.time);
  for (const [n, w] of Object.entries(lssWindows)) {
    state.window[n] = { ...w };
    state.homeWindow[n] = { ...w };
  }
  // Horizontal unit (TRC HORUNIT) of the notebook's traces whose header was read: by load(), or
  // ahead for the non-channel traces (readUnits) so their box and editor are right while they are off.
  const hUnit = nameMap();
  // The whole record of each of those traces (zoom.js recordWindow, in its unit), or null: where a
  // trace with an axis of its own starts and goes home, and how far windows may be zoomed out.
  const records = nameMap();
  // Horizontal units an LNB session says its windows of a trace (and of its zoom traces) are in
  // (session field units): checked when the trace's unit is known (settleAxis), then forgotten.
  let claimedUnit = nameMap();
  const fcMeta = nameMap();
  const fcFrameReset = new Set();
  const loading = nameMap();
  const fftSources = nameMap();

  // ---- zoom traces: names and data ------------------------------------------------------------
  /** A zoom trace made here (membership by state.zoom: a notebook may hold a real "Zc1.trc"). */
  const isZoom = (n) => Object.hasOwn(state.zoom, n);
  const isFc = (n) => Object.hasOwn(state.fc, n);
  /** The source record shown by a zoom, which may itself be an Fc. */
  const sourceOf = (n) => (isZoom(n) ? state.zoom[n].source : n);
  /** TraceData trace n is drawn from (a zoom trace: its source's), or undefined. */
  const dataOf = (n) => state.data[sourceOf(n)];
  const envelopeOf = (n) => {
    const result = runs.result(sourceOf(n));
    return result?.format === 'envelope' ? result.channels : null;
  };
  const verticalUnitOf = (n) => dataOf(n)?.vUnit ?? fcMeta[sourceOf(n)]?.vUnit ?? '';
  /** Horizontal unit of trace n's samples (a zoom trace: its source's), or undefined while unknown. */
  const unitOf = (n) => dataOf(n)?.hUnit ?? hUnit[sourceOf(n)];
  /** Loading progress (0..1) of trace n's samples, or undefined. */
  const progressOf = (n) => state.progress[sourceOf(n)];
  const fcFamily = (n) => isFc(sourceOf(n));
  function paneDataOf(n) {
    return runs.result(sourceOf(n))?.trace ?? dataOf(n);
  }
  function fcAxisStatus(n) {
    const root = sourceOf(n);
    if (!isFc(root)) return null;
    return { busy: runs.busy(root), error: runs.error(root), format: fcMeta[root]?.format };
  }
  function axisRevision(n) {
    return fcFamily(n) ? runs.revision(sourceOf(n)) : 0;
  }
  /** Notebook traces, then Zc and Fc traces in numeric order. */
  function syncNames() {
    names = [...baseNames, ...sortZoomNames(Object.keys(state.zoom)), ...sortFcNames(Object.keys(state.fc))];
  }

  const store = new TraceStore(o.file, { onUpdate: () => schedule(), onMemory: o.onMemory, onReadError: o.onReadError });
  let disposed = false;
  const computeHost = createComputeWorkerHost();
  const computePool = store.computeBudget;
  const paneBudget = createBudget();
  const computeClient = createFcComputeClient(() => computeHost.connect('fc'));
  const announcements = createFcAnnouncements(t, (text) => { computeStatus.textContent = text; });
  function announceFc(n, status) {
    const op = state.fc[n]?.op;
    if (op === 'eres' || isStreamFc(op) || isFftFc(op) || isIndexedFc(op)) announcements.show(n, status);
  }
  const runs = createFcRuns({
    defs: () => state.fc, zooms: () => state.zoom, sourceData, fftSourceData,
    pool: createBudget(), workBudget: computePool, computeClient,
    onProgress(n, fraction) {
      if (!fraction) announceFc(n, { key: 'fc.waiting', vars: { name: n } });
      state.progress[n] = fraction;
      schedule();
    },
    onDone(n, result) {
      if (result.format !== 'envelope') state.data[n] = result.trace;
      delete state.progress[n];
      delete state.failed[n];
      const useTopLevel = fcFrameReset.delete(n);
      const overlay = useTopLevel ? null : overlayFrame(state.fc[n]);
      state.frame[n] ??= copyFrameOf(overlay) ?? topLevelFrame(result.trace, result.channels.high);
      if (!fcMeta[n]) settleFc(n, result.meta);
      for (const z of familyOf(n).slice(1)) state.frame[z] ??= copyFrameOf(state.frame[n]);
      announceFc(n, { key: 'fc.ready', vars: { name: n } });
      schedule();
    },
    onFail(n, error) {
      delete state.progress[n];
      state.failed[n] = true;
      announceFc(n, error);
      schedule();
    },
    onDetach(n) {
      announcements.clear(n);
      delete state.data[n];
      delete state.progress[n];
      delete state.failed[n];
    },
    onUpdate: schedule,
    onReadError: o.onReadError,
    onTileError: announceFc,
    onReleased: () => retryFc(),
    onWorkReleased() {
      retryFc({ workOnly: true });
      if (Object.keys(state.fc).some((n) => (isFftFc(state.fc[n].op) || isIndexedFc(state.fc[n].op)) && runs.error(n)?.key === 'fc.memory')) schedule();
    },
  });
  const fc = createFcCommands({
    state, baseNames, sourceData, fftSourceData, t, takenNames: () => takenNames(), disposed: () => disposed,
    meta: (n) => fcMeta[n], commitCreate: addFcStep, commitEdit: editFcStep,
  }, runs);

  /** Set an attribute only when it changes (the view redraws every frame while panning). */
  function setAttr(el, name, value) {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  // One undo timeline (Ctrl/⌘+Z, the toolbar's Undo/Redo) for the annotations and the scope's own
  // undoable commands (a trace's own time window, trace colours, creating, copying and deleting
  // zoom traces). Not undoable: wheel, pan, double-click, visibility, pane moves, pane types,
  // frames, names, line widths and modes.
  const history = createHistory();

  // Annotations (arrows, lines, text...). The scope's own trace labels
  // (Setup.lss LabelsText/LabelsPosition) arrive as editable "scopelabel" annotations.
  const annotations = createAnnotations(o.lss ? importScopeLabels(o.lss, state.paneOf, state.color) : [], { history });
  const layer = createAnnotationLayer(stage, {
    annotations,
    getPanes: paneInfos,
    valueAt: (name, time) => valueAt(dataOf(name), time),
    anchorValuesAt(name, time) {
      const bounds = envelopeOf(name);
      return bounds ? [valueAt(bounds.low, time), valueAt(bounds.high, time)] : valueAt(dataOf(name), time);
    },
    t,
    onChange: () => o.onAnnotationsChange?.(),
    // A legend opens its settings instead; Alt/Option + press pans the panes with any tool.
    isReserved: (point, e) => legendAt(point.x, point.y) >= 0 || e?.altKey === true,
    keysEnabled: o.keysEnabled, // the host: Scope tab shown, no popover or menu open
    fontFamily: () => paneFamily, // trace labels and text boxes, in the panes' font
    // The font chosen, drawn once its faces are loaded (usePaneFont): a session's texts were placed in it.
    fontChosen: () => paneFontFamily(state.paneFont),
    textboxStyle: () => state.paneTextbox,
  });

  // ---- time windows ---------------------------------------------------------------------------
  /** The trace has its own time window (else it follows state.view). */
  function hasOwnWindow(n) {
    return Object.hasOwn(state.window, n) && Boolean(state.window[n]);
  }

  /** Trace n's horizontal axis is not time (zoom.js hasOwnAxis: an FFT in Hz; a zoom trace: its source's). */
  function ownAxis(n) {
    return fcMeta[sourceOf(n)]?.domain === 'other' || hasOwnAxis(unitOf(n));
  }

  /**
   * Time window a trace is drawn with: its own, else the global view (null before any is known). A
   * trace with an axis of its own never shows the global view: null while it has no window (a
   * record without a finite span).
   */
  function windowOf(n) {
    if (hasOwnWindow(n)) return state.window[n];
    return ownAxis(n) ? null : state.view;
  }

  /**
   * Where a double-click or Reset view sends trace n's own window: its home window (Setup.lss, a
   * zoom area), else the whole record of a trace with an axis of its own, else the global view's home.
   */
  function homeOf(n) {
    if (Object.hasOwn(state.homeWindow, n) && state.homeWindow[n]) return state.homeWindow[n];
    if (state.fc[n]?.op === 'eres') return records[n] ?? state.homeView;
    return ownAxis(n) ? records[sourceOf(n)] ?? null : state.homeView;
  }

  /** Visible traces of pane p, in names order (none in an XY pane: it plots its X and Y instead). */
  function paneTraces(p) {
    if (!isTimePane(state.paneKind, p)) return [];
    return names.filter((n) => state.visible[n] && state.paneOf[n] === p);
  }

  /** Traces whose time window pane p shows: its time traces; an XY pane: its X trace; 3D: its master. */
  function windowTraces(p) {
    if (isTimePane(state.paneKind, p)) return paneTraces(p);
    return xy.isXY(p) ? xy.windowTraces(p) : xyz.windowTraces(p);
  }

  /** A pane's time window (legend time/div, annotation pane view): that of its first visible trace. */
  function paneView(p, inPane = windowTraces(p)) {
    return paneWindow(inPane, windowOf, state.view);
  }

  /**
   * The trace whose own window annotation points placed in a time pane with traces `inPane` follow,
   * or null: the timebase (annotate.js followedWindow).
   */
  function followedTrace(inPane) {
    return followedWindow(inPane, hasOwnWindow);
  }

  /**
   * Windows a wheel turn, a pan or a double-click at pane p acts on (between panes: the global view;
   * over a 3D pane they act on its camera instead: onPanes, xyz.wheel, xyz.reset).
   */
  function targetsAt(p) {
    return p >= 0 ? windowTargets(windowTraces(p), hasOwnWindow) : { global: true, own: [] };
  }

  /**
   * One undoable scope command: `apply(after)` now, and a step in the shared timeline that applies
   * `before` (undo) or `after` (redo). apply redraws what it changed.
   */
  function record(apply, before, after) {
    apply(after);
    history.push({ undo: () => apply(before), redo: () => apply(after) });
  }

  /** Something a scope command changed about trace n: redraw, and tell the host. */
  function traceChanged(n) {
    // Its editor shows values that may no longer hold (undo/redo while it is open): close it.
    if (editorOpen() && editor.kind === 'trace' && editor.name === n) closeEditor();
    refreshStrip();
    schedule();
    o.onTraceChange?.(n);
  }

  /**
   * Set (null: drop) the own time window of a non-channel trace, as one undo step. Channels and
   * unchanged windows record nothing. A trace with an axis of its own never follows the timebase:
   * null (an undo to before its unit was known) gives it its whole record.
   */
  function setOwnWindow(n, next) {
    if (!canOwnWindow(n) || !names.includes(n)) return;
    const before = hasOwnWindow(n) ? { ...state.window[n] } : null;
    const after = next ? { tStart: next.tStart, tEnd: next.tEnd } : null;
    if (sameWindow(before, after)) return;
    record((w) => {
      const shown = w ?? (ownAxis(n) ? records[sourceOf(n)] : null);
      if (shown) state.window[n] = { ...shown };
      else delete state.window[n];
      traceChanged(n);
    }, before, after);
  }

  // ---- zoom traces: lifecycle -----------------------------------------------------------------
  // A zoom trace (Zc1, Zc2, ...) shows its source's samples with its own time window, frame,
  // colour, alias, pane and visibility. Creating the zoom traces of one zoom area is one undo step;
  // deleting one is one step with the annotation edits that detach it (its labels go, anchors on
  // it become pane anchors where its window and frame put them).

  const copyWindow = (w) => (w ? { tStart: w.tStart, tEnd: w.tEnd } : null);
  const copyFrameOf = (f) => (f ? { center: f.center, perDiv: f.perDiv } : null);

  /** Display settings captured by a create or delete history step. */
  function displaySpec(n) {
    // Its editor's draft colour is no colour of the trace: keep its own (previewColor).
    const draft = colorPreview?.n === n && state.color[n] === colorPreview.shown;
    return {
      window: hasOwnWindow(n) ? copyWindow(state.window[n]) : null,
      home: copyWindow(state.homeWindow[n]),
      frame: copyFrameOf(state.frame[n]),
      pane: state.paneOf[n],
      chosen: chosenPane[n], // its chosen pane (a smaller layout may have moved it): see setGrid
      visible: state.visible[n] !== false,
      color: draft ? colorPreview.color : state.color[n],
      alias: state.alias[n],
      ...(Object.hasOwn(state.lineWidth, n) ? { lineWidth: state.lineWidth[n] } : {}),
      ...(Object.hasOwn(state.lineMode, n) ? { mode: state.lineMode[n] } : {}),
    };
  }

  const zoomSpec = (n) => ({ name: n, source: state.zoom[n].source, ...displaySpec(n) });
  const fcSpec = (n) => ({ ...state.fc[n], ...displaySpec(n) });

  /**
   * Add a zoom trace to the state (no redraw; see ownChanged). Missing fields come from the
   * source: pane, colour, alias (its signal name) and frame (filled when the source loads if it
   * has none yet). A pane beyond the grid becomes the last pane. A spec from before the source's
   * horizontal unit was known (a copy undone then and redone now) loses the source's Setup.lss
   * window if that unit is not seconds, and gets the whole record instead (axisWindows).
   * @param {{name:string, source:string, window?:Object|null, home?:Object|null, frame?:Object|null,
   *          pane?:number, chosen?:number, visible?:boolean, color?:string, alias?:string}} spec
   *          (chosen: the pane a later layout change puts it in, default pane; zoomSpec keeps it)
   */
  function addZoom(spec) {
    const n = spec.name;
    const source = spec.source;
    state.zoom[n] = { source };
    addDisplay(n, spec, { pane: state.paneOf[source], color: state.color[source],
      alias: aliasOf(source), frame: state.frame[source] });
    axisWindows(source);
  }

  function addDisplay(n, spec, fallback) {
    const last = state.grid.rows * state.grid.cols - 1;
    const pane = Number.isInteger(spec.pane) ? spec.pane : fallback.pane ?? 0;
    state.paneOf[n] = Math.max(0, Math.min(last, pane));
    chosenPane[n] = Number.isInteger(spec.chosen) && spec.chosen >= 0 ? spec.chosen : Math.max(0, pane);
    state.visible[n] = spec.visible !== false;
    state.color[n] = typeof spec.color === 'string' && spec.color ? spec.color : fallback.color;
    state.alias[n] = typeof spec.alias === 'string' ? spec.alias : fallback.alias;
    if (spec.window) state.window[n] = copyWindow(spec.window);
    else delete state.window[n];
    if (spec.home) state.homeWindow[n] = copyWindow(spec.home);
    else delete state.homeWindow[n];
    const frame = spec.frame ?? fallback.frame;
    if (frame) state.frame[n] = copyFrameOf(frame);
    else delete state.frame[n];
    // Line width and mode: the spec's (a session's, or its source's when made here), else the default.
    if (Number.isFinite(spec.lineWidth)) state.lineWidth[n] = spec.lineWidth;
    else delete state.lineWidth[n];
    if (spec.mode === 'line' || spec.mode === 'dots') state.lineMode[n] = spec.mode;
    else delete state.lineMode[n];
  }

  /** Remove a zoom trace from every map of the state (no redraw; see ownChanged). */
  function dropZoom(n) {
    delete state.zoom[n];
    dropDisplay(n);
  }

  function dropDisplay(n) {
    for (const map of [state.paneOf, state.visible, state.color, state.alias, state.window,
      state.homeWindow, state.frame, state.lineWidth, state.lineMode]) {
      if (isObject(map) && Object.hasOwn(map, n)) delete map[n];
    }
    delete chosenPane[n];
    if (state.selected === n) state.selected = null;
  }

  function ownChanged(list) {
    syncNames();
    // Its editor shows a trace that is gone or came back (undo/redo): close it.
    if (editorOpen() && list.includes(editor.name) &&
        (editor.kind === 'trace' || (editor.kind === 'function' && !isFc(editor.name)))) closeEditor();
    for (const n of list) if ((isZoom(n) || isFc(n)) && state.visible[n]) load(n);
    for (const n of names) if (isZoom(n) && fcFamily(n) && state.visible[n] && list.includes(sourceOf(n))) load(n);
    refreshStrip();
    schedule();
    for (const n of list) o.onTraceChange?.(n);
  }

  function addZooms(specs) {
    for (const spec of specs) addZoom(spec);
    ownChanged(specs.map((spec) => spec.name));
  }

  function removeZooms(list) {
    clearTraceAxes(new Set(list));
    for (const n of list) dropZoom(n);
    ownChanged(list);
  }

  /** Add zoom traces (full specs, as zoomSpec) as one undo step. Returns their names. */
  function addZoomsStep(specs) {
    const list = specs.map((spec) => spec.name);
    let shown = specs; // as they are when the step is redone (undo keeps their last state)
    // An XY or 3D axis may still name a zoom trace that is gone (its creation was undone): a new
    // zoom trace that reuses the name must not show up there.
    const kinds = keepPaneTraces(state.paneKind, (m) => names.includes(m));
    if (kinds !== state.paneKind) { state.paneKind = kinds; xy.clear(); }
    addZooms(shown);
    history.push({
      undo: () => { shown = list.map(zoomSpec); removeZooms(list); },
      redo: () => addZooms(shown),
    });
    return list;
  }

  /**
   * Names a new zoom trace must not take: every trace's, and those annotations still point at (e.g.
   * a zoom trace's that a session could not restore): it would inherit their labels and anchors.
   */
  const takenNames = () => [...names, ...annotationTraces(annotations.list()), ...measures.unresolved().map((n) => n.trim())];

  const isFraction = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
  const inGrid = (p) => Number.isInteger(p) && p >= 0 && p < state.grid.rows * state.grid.cols;

  function overlayFrame(def) {
    return ['deskew', 'segment', 'sparse'].includes(def.op) ? state.frame[fcSource(def.sources[0], state.zoom)] : null;
  }

  function settleFc(n, meta) {
    if (!meta) return;
    fcMeta[n] = meta;
    hUnit[n] = meta.hUnit;
    records[n] = fcRecordWindow(meta);
    if (hasOwnAxis(meta.hUnit) && records[n]) state.homeWindow[n] ??= copyWindow(records[n]);
    axisWindows(n);
  }

  function addFc(def, display, meta) {
    const { name } = def;
    state.fc[name] = def;
    addDisplay(name, display, { alias: '', frame: overlayFrame(def),
      color: fcColor(name, Object.values(state.color)) });
    settleFc(name, meta ?? fc.describe(def).meta);
  }

  function dropFc(n) {
    fc.cancelEdit(n);
    runs.drop(n);
    delete state.fc[n];
    delete fcMeta[n];
    fcFrameReset.delete(n);
    delete hUnit[n];
    delete records[n];
    delete claimedUnit[n];
    dropDisplay(n);
  }

  function retryFc(options) {
    if (disposed || !runs.retryMemory(options).length) return;
    for (const n of names) if (fcFamily(n) && state.visible[n]) load(n);
    schedule();
  }

  function addFcStep(def, meta, pane) {
    const source = fcSource(def.sources[0], state.zoom);
    const available = (p) => inGrid(p) && isTimePane(state.paneKind, p);
    const preferred = pane ?? state.paneOf[source];
    const target = available(preferred) ? preferred
      : Array.from({ length: state.grid.rows * state.grid.cols }, (_, p) => p).find(available);
    if (target === undefined || (pane !== undefined && !available(pane))) {
      throw { key: 'fcEditor.timePane', vars: {} };
    }
    const n = def.name;
    let shown = { pane: target };
    state.paneKind = keepPaneTraces(state.paneKind, (m) => names.includes(m));
    paneKindsAside = keepPaneTraces(paneKindsAside, (m) => names.includes(m));
    const add = (known) => { addFc(def, shown, known); ownChanged([n]); };
    add(meta);
    announceFc(n, { key: 'fc.waiting', vars: { name: n } });
    history.push({
      undo: () => { shown = fcSpec(n); clearTraceAxes(new Set([n])); dropFc(n); ownChanged([n]); retryFc(); },
      redo: add,
    });
  }

  function editFcStep(def, changes, install) {
    const { before, after } = planFcAxisEdit(def, changes, {
      recipe: state.fc[def.name], familyOf, recordOf: (n) => records[n], claimOf: (n) => claimedUnit[n],
      displayOf: (n) => ({ window: copyWindow(state.window[n]), home: copyWindow(state.homeWindow[n]),
        frame: copyFrameOf(state.frame[n]) }),
      panes: paneInfos, annotations: () => annotations.list(),
      anchorViewOf(n, axes) {
        const panes = new Map();
        for (let p = 0; p < state.grid.rows * state.grid.cols; p++) {
          const compatible = paneTraces(p).filter((m) => !axes.has(m) && sameUnit(unitOf(m), unitOf(n)));
          if (!compatible.length) continue;
          const window = followedTrace(compatible);
          panes.set(p, { window, view: window === null ? state.view : windowOf(window) });
        }
        return { window: windowOf(n), frame: state.frame[n], panes };
      },
    });
    history.perform({ undo: () => applyFcEdit(before), redo() {
      const initial = install;
      install = null;
      applyFcEdit(after, initial);
    } });
  }

  function applyFcEdit(next, install) {
    const n = next.def.name;
    fc.cancelEdit(n);
    if (!install) runs.invalidate(n);
    state.fc[n] = next.def;
    const affected = [];
    const set = (map, name, value) => {
      if (value != null) map[name] = value;
      else delete map[name];
    };
    for (const { name, meta, record, unit, claim, displays, resetFrame } of next.families) {
      if (resetFrame) fcFrameReset.add(name);
      else fcFrameReset.delete(name);
      set(fcMeta, name, meta);
      set(hUnit, name, unit);
      set(records, name, record);
      set(claimedUnit, name, claim);
      for (const [member, { window, home, frame }] of displays) {
        set(state.window, member, copyWindow(window));
        set(state.homeWindow, member, copyWindow(home));
        set(state.frame, member, copyFrameOf(frame));
        affected.push(member);
      }
      settleAxis(name);
    }
    install?.();
    if (next.annotations.size) annotations.replace(annotations.list().map((item) => next.annotations.get(item.id) ?? item));
    ownChanged(affected);
    retryFc();
  }

  function statusOf(n) {
    const error = runs.error(n);
    const fft = fcMeta[n]?.fft;
    const info = fft?.capped ? t('fc.fft-capped', { used: fft.used })
      : fcMeta[n]?.source2Resampled ? t('fc.source2-resampled') : eventInfoText(runs.result(n)?.info, t);
    return { error, info, computing: runs.busy(n), progress: state.progress[n] ?? null,
      revision: runs.revision(n) };
  }

  /**
   * Make one zoom trace per source from a zoom area (js/zoom.js zoomArea: {w, h, fx0, fx1, fy0,
   * fy1} over pane `pane`), shown in pane `target` (default: the area's pane), as one undo step.
   * Each gets the area's time range in its source's window and its value range in the source's
   * frame (zoomFromArea), the source's colour and signal name, and the lowest free name Zc<k>.
   * A source that is a zoom trace gives its window, frame, colour and name, but the samples come
   * from its own source (no chains). Sources that are not traces or have no window yet are
   * skipped. Returns the new names (none: nothing happened).
   * @param {{pane?:number, area:Object, sources:string[], target?:number}} o
   * @returns {string[]}
   */
  function createZooms({ pane = 0, area, sources = [], target } = {}) {
    const ok = isObject(area) && Number.isFinite(area.w) && Number.isFinite(area.h) &&
      isFraction(area.fx0) && isFraction(area.fx1) && isFraction(area.fy0) && isFraction(area.fy1) &&
      area.fx0 <= area.fx1 && area.fy0 <= area.fy1;
    if (!ok || !Array.isArray(sources)) return [];
    // (Not an XY or 3D pane: it draws no time traces.)
    const timePane = (q) => inGrid(q) && isTimePane(state.paneKind, q);
    const dest = timePane(target) ? target : timePane(pane) ? pane : 0;
    const taken = takenNames();
    const specs = [];
    for (const s of new Set(sources)) {
      if (typeof s !== 'string' || !names.includes(s)) continue;
      const window = windowOf(s);
      if (!window) continue;
      const z = zoomFromArea(area, { window, frame: state.frame[s] ?? null });
      const name = nextZoomName(taken);
      taken.push(name);
      specs.push({
        name, source: sourceOf(s), window: z.window, home: copyWindow(z.window), frame: z.frame,
        pane: dest, visible: true, color: state.color[s], alias: aliasOf(s),
        lineWidth: state.lineWidth[s], mode: state.lineMode[s],
      });
    }
    return specs.length ? addZoomsStep(specs) : [];
  }

  /**
   * Show a copy of trace n in pane `pane` too (Alt/Option + drop of its box on a pane), as one undo
   * step: a zoom trace of factor 1 (zoom.js traceCopySpec) with n's own time window and home
   * window, or none when n follows the global view (the copy follows it too), n's frame, colour
   * and signal name (none: the name of the notebook trace it shows, so its legend says what it
   * copies); visible; named like createZooms names. n stays as it is. A copy of a zoom trace shows
   * its source's samples. A copy of a Setup.lss window shown before the unit was known loses it
   * with n when the unit is not seconds (settleUnit).
   * Returns the copy's name, or null (n is no trace, or the pane is not in the grid).
   * @param {string} n
   * @param {number} pane
   * @returns {string|null}
   */
  function copyTrace(n, pane) {
    if (typeof n !== 'string' || !names.includes(n) || !inGrid(pane)) return null;
    const own = hasOwnWindow(n);
    const source = sourceOf(n);
    const spec = traceCopySpec(nextZoomName(takenNames()), {
      source,
      window: own ? state.window[n] : null,
      home: state.homeWindow[n] ?? null,
      frame: state.frame[n] ?? null,
      color: state.color[n],
      alias: aliasOf(n) || source,
    }, pane);
    // The copy is drawn as n is: its line width and mode too.
    return addZoomsStep([{ ...spec, lineWidth: state.lineWidth[n], mode: state.lineMode[n] }])[0];
  }

  function traceDeletePlan(n) {
    return deletePlan(state.fc, n, { zooms: state.zoom });
  }

  const axesNaming = (map, removed) => Object.entries(map).flatMap(([p, e]) =>
    (PANE_AXES[e?.kind] ?? []).filter((a) => removed.has(e[a])).map((a) => [Number(p), a, e[a]]));

  function clearTraceAxes(removed) {
    const active = state.paneKind, aside = paneKindsAside;
    state.paneKind = keepPaneTraces(active, (name) => !removed.has(name));
    paneKindsAside = keepPaneTraces(aside, (name) => !removed.has(name));
    xyz.keepCameras(active, state.paneKind);
    xyz.keepCameras(aside, paneKindsAside);
    if (active !== state.paneKind) xy.clear();
  }

  function deleteImpact(n) {
    const { restoreOrder, deleteOrder } = traceDeletePlan(n);
    const removed = new Set(deleteOrder);
    return { also: restoreOrder.filter((m) => m !== n),
      axes: axesNaming(state.paneKind, removed).length + axesNaming(paneKindsAside, removed).length };
  }

  /** Move anchors into their drawn pane before detaching from the deleted trace family. */
  function detachRemoved(before, list, removed) {
    const points = (item) => [item.at, item.from, item.to];
    const panes = new Map(paneInfos().map((pane) => [pane.index, pane]));
    for (const item of before) {
      if (points(item).some((point) => removed.has(point?.trace) || removed.has(point?.window))) {
        const placed = followTraces(item, panes);
        if (placed !== item) annotations.update(item.id, placed);
      }
    }
    const count = state.grid.rows * state.grid.cols;
    const follow = new Map();
    for (const item of annotations.list()) {
      for (const point of points(item)) {
        const p = point?.pane;
        if (!Number.isInteger(p) || follow.has(p)) continue;
        const shown = timePaneTraces(names, state.visible, state.paneOf, chosenPane, p, count);
        const name = followedTrace(shown.filter((m) => !removed.has(m)));
        follow.set(p, { window: name, view: name === null ? state.view : state.window[name] });
      }
    }
    for (const n of list) {
      const live = { window: windowOf(n), frame: state.frame[n] ?? null, panes: follow };
      for (const edit of detachTraceEdits(annotations.list(), n, live)) {
        if (edit.remove !== undefined) annotations.remove(edit.remove);
        else annotations.update(edit.id, edit.patch);
      }
    }
  }

  /** Delete a Zc or Fc and its dependents as a single history step. */
  function deleteTrace(n) {
    if (!isZoom(n) && !isFc(n)) return false;
    let focus = fcSource(n, state.zoom);
    while (isFc(focus)) focus = fcSource(state.fc[focus].sources[0], state.zoom);
    let specs, before, axes, measureBefore;
    history.perform({
      redo: () => {
        const { restoreOrder, deleteOrder } = traceDeletePlan(n);
        const removed = new Set(deleteOrder);
        before = annotations.list();
        detachRemoved(before, deleteOrder, removed);
        specs = restoreOrder.map((m) => isFc(m)
          ? { def: state.fc[m], display: fcSpec(m) } : { display: zoomSpec(m) });
        axes = [...axesNaming(state.paneKind, removed), ...axesNaming(paneKindsAside, removed)];
        clearTraceAxes(removed);
        measureBefore = measures.clearSources(deleteOrder);
        for (const m of deleteOrder) (isFc(m) ? dropFc : dropZoom)(m);
        ownChanged(deleteOrder);
        retryFc();
      },
      undo: () => {
        for (const { def, display } of specs) {
          if (def) addFc(def, display);
          else addZoom(display);
        }
        measures.restoreSlots(measureBefore);
        const active = state.paneKind, aside = paneKindsAside;
        state.paneKind = restorePaneAxes(active, axes.filter(([p]) => inGrid(p)));
        paneKindsAside = restorePaneAxes(aside, axes.filter(([p]) => !inGrid(p)));
        xyz.keepCameras(active, state.paneKind);
        xyz.keepCameras(aside, paneKindsAside);
        if (axes.length) xy.clear();
        annotations.replace(before);
        ownChanged(specs.map(({ display }) => display.name));
      },
    });
    strip.focus(focus);
    return true;
  }

  const deleteZoom = (n) => isZoom(n) && deleteTrace(n);

  /**
   * Trace colours ({name: '#RRGGBB'}) as one undo step; the scope labels that showed a trace's old
   * colour follow it (scopeLabelRecolor). Unchanged colours record nothing. `current`: the colours
   * before (default: state.color; applyState has already replaced that map).
   */
  function setColors(next, current = state.color) {
    const before = nameMap(), after = nameMap();
    for (const [n, c] of Object.entries(next ?? {})) {
      if (c && current[n] !== c) { before[n] = current[n]; after[n] = c; }
    }
    if (!Object.keys(after).length) return;
    history.transaction(() => {
      record((colors) => {
        // A draft colour shown on one of these traces ends here (undo/redo with its editor open):
        // closing the editor must not put back the colour this step replaces.
        if (colorPreview && Object.hasOwn(colors, colorPreview.n)) colorPreview = null;
        Object.assign(state.color, colors);
        for (const n of Object.keys(colors)) traceChanged(n);
      }, before, after);
      for (const { id, patch } of scopeLabelRecolor(annotations.list(), before, after)) annotations.update(id, patch);
    });
  }

  /**
   * Panes as the annotation layer sees them (CSS px inside the stage); legend: stack labels around
   * it. time: false for XY and 3D panes; timebase, follows and windows place the time anchors
   * (annotate.js PaneInfo).
   */
  function paneInfos() {
    const timebase = state.view ?? { tStart: 0, tEnd: 1 };
    const windows = nameMap();
    for (const n of names) if (hasOwnWindow(n)) windows[n] = state.window[n];
    return rects().map((rect, index) => {
      const inPane = paneTraces(index);
      const traces = nameMap();
      for (const n of inPane) {
        if (!state.frame[n]) continue;
        // alias: what a label with empty text shows (the channel name); view: the trace's window.
        traces[n] = {
          ...state.frame[n], unit: verticalUnitOf(n), color: state.color[n], alias: aliasOf(n),
          view: windowOf(n) ?? { tStart: 0, tEnd: 1 },
        };
      }
      const first = inPane.length ? windowOf(inPane[0]) : null;
      const view = paneView(index, inPane) ?? { tStart: 0, tEnd: 1 };
      // The unit of that window: its first trace's (an FFT: Hz) when it is that trace's, else seconds.
      const hUnit = first ? horizontalUnit(unitOf(inPane[0])) : 's';
      return {
        index, rect, view, hUnit, traces, legend: legendBounds[index] ?? null,
        time: isTimePane(state.paneKind, index), timebase, follows: followedTrace(inPane), windows,
      };
    });
  }

  /**
   * Pane whose legend is at (x, y) (CSS px in the stage, as last drawn), or -1. Gestures on the
   * panes (pan, a zoom-area drag, annotation tools) check this first: a legend is a control.
   */
  function legendAt(x, y) {
    return legendBounds.findIndex((b) => b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  }

  /** Setup.lss name of a trace: its Alias, else its label text ("" when none). */
  function lssAlias(n) {
    const lt = !isZoom(n) && !isFc(n) && o.lss?.traces && Object.hasOwn(o.lss.traces, n) ? o.lss.traces[n] : null;
    return lt?.alias || lt?.label || '';
  }

  /** Signal name shown in the box: the user's, else (blank) the scope's, as buildDescriptorModel. */
  function aliasOf(n) {
    const alias = state.alias[n];
    return typeof alias === 'string' && alias.trim() ? alias : lssAlias(n);
  }

  // Load displayed traces first (channels before math, as listed), then nothing else until asked.
  // A zoom trace loads its source. The store runs two loads at a time in this order; `first`: ahead
  // of the waiting ones (a trace the user turned on).
  let workerFailed = false; // reported once
  function load(n, first = false) {
    if (disposed) return Promise.resolve();
    const name = sourceOf(n);
    if (isFc(name)) return runs.ensure(name);
    // A trace whose samples could not be read is not read again: the file is the same, and each
    // failure would add its banner once more (legend Apply, layout change, preset or session).
    if (!Object.hasOwn(entryOf, name) || state.data[name] || state.failed[name]) return Promise.resolve();
    return (loading[name] ??= loadNow(name, first).finally(() => { delete loading[name]; }));
  }

  async function sourceData(name) {
    if (!Object.hasOwn(entryOf, name)) return null;
    await load(name);
    return state.data[name] ?? null;
  }

  function fftSourceData(name) {
    if (!Object.hasOwn(entryOf, name)) return null;
    if (state.data[name]) return state.data[name];
    return fftSources[name] ??= readRecordHeader(name)
      .then((header) => store.rangeSource(entryOf[name], header), () => null);
  }

  async function loadNow(name, first) {
    state.progress[name] = 0;
    refreshStrip();
    try {
      const e = entryOf[name];
      const d = await store.load({ offset: e.offset, size: e.size }, name, (done, total) => {
        state.progress[name] = done / total;
        schedule();
      }, { first });
      if (disposed) return;
      state.data[name] = d;
      delete state.failed[name];
      settleUnit(name, d.hUnit, recordWindow(d.header));
      // Keep a frame the user already set in the trace editor.
      state.frame[name] ??= iv.channelFrame[name] ?? headerVerticalFrame(d) ?? topLevelFrame(d);
      // Zoom traces of it restored without a frame start with its frame.
      for (const [z, { source }] of Object.entries(state.zoom)) {
        if (source === name && !state.frame[z]) state.frame[z] = { ...state.frame[name] };
      }
      // The global view is time: a trace whose axis is not (an FFT) gives neither it nor its home.
      const timeAxis = !hasOwnAxis(d.hUnit);
      if (!state.view && timeAxis) {
        const extent = traceExtent(d); // a sequence trace: all segments overlaid
        // An empty trace, or one without a finite time axis, leaves the view to the next trace.
        if (Number.isFinite(extent.tStart) && Number.isFinite(extent.tEnd) && extent.tEnd > extent.tStart) state.view = extent;
      }
      // Home is the notebook's own window (Setup.lss, else this first record with a time span), never
      // a view an LNB session set while the traces were still loading.
      if (!state.homeView && (iv.time || timeAxis)) {
        const home = iv.time ? { tStart: iv.time.tStart, tEnd: iv.time.tEnd } : traceExtent(d);
        if (Number.isFinite(home.tStart) && Number.isFinite(home.tEnd) && home.tEnd > home.tStart) state.homeView = home;
      }
    } catch (err) {
      if (disposed) return;
      state.failed[name] = true;
      // The text, and the same as a function of t: a banner that follows later language changes.
      // The trace reader (worker) did not start or died: one message for every trace.
      if (!err?.worker) {
        const text = (tr) => tr('scope.loadError', issueVars({ name, message: err.message }, err.issue, tr));
        o.onStatus?.(text(t), text);
      } else if (!workerFailed) {
        workerFailed = true;
        const text = (tr) => tr('scope.error', { detail: tr('scope.workerError') });
        o.onStatus?.(text(t), text);
      }
    } finally {
      delete state.progress[name];
      refreshStrip();
      schedule();
    }
  }

  /**
   * The horizontal unit of notebook trace `name` is known (`record`: its whole record, zoom.js
   * recordWindow, in that unit): its windows and its zoom traces' follow it (settleAxis). Their
   * boxes and legends show their horizontal scale in that unit then (zoom.js horizontalUnit). No
   * undo step and no edit for the host: it is what the file says.
   */
  function settleUnit(name, unit, record = null) {
    if (typeof unit !== 'string' || Object.hasOwn(hUnit, name)) return;
    hUnit[name] = unit;
    records[name] = record;
    if (settleAxis(name) || !isSecondsUnit(unit)) {
      refreshStrip();
      schedule();
    }
  }

  /** Notebook trace `name` and its zoom traces. */
  const familyOf = (name) => [name, ...Object.keys(state.zoom).filter((z) => state.zoom[z].source === name)];

  /**
   * Windows of notebook trace `name` and of its zoom traces, once its horizontal unit is known
   * (nothing before). An LNB session's windows of them said to be in another unit (its units,
   * claimedUnit) go first; then axisWindows. No redraw. Returns whether a window changed.
   */
  function settleAxis(name) {
    if (!Object.hasOwn(hUnit, name)) return false;
    let changed = false;
    if (Object.hasOwn(claimedUnit, name)) {
      if (!sameUnit(claimedUnit[name], hUnit[name])) {
        for (const n of familyOf(name)) {
          if (hasOwnWindow(n)) { delete state.window[n]; changed = true; }
          if (isZoom(n)) delete state.homeWindow[n]; // its zoom area, in that unit too
        }
      }
      delete claimedUnit[name];
    }
    return axisWindows(name) || changed;
  }

  /**
   * Notebook trace `name` has an axis of its own (zoom.js hasOwnAxis: its unit is known and is not
   * seconds, e.g. an FFT's Hz): it and its zoom traces lose its Setup.lss window where they still
   * show it (zoom.js staleLssWindows: no time window), and each of them without an own window gets
   * its whole record, so none follows the timebase. A window an edit, a zoom area or a session gave
   * stays. Nothing for a trace in seconds or of unknown unit. No redraw. Returns whether a window
   * changed.
   */
  function axisWindows(name) {
    if (!Object.hasOwn(hUnit, name) || !ownAxis(name)) return false;
    const stale = staleLssWindows(name, hUnit[name], lssWindows[name], state);
    for (const n of stale.window) delete state.window[n];
    for (const n of stale.home) delete state.homeWindow[n];
    let changed = stale.window.length > 0;
    const family = familyOf(name);
    const whole = records[name];
    for (const n of family) {
      if (whole && canOwnWindow(n) && !hasOwnWindow(n)) {
        state.window[n] = { ...whole };
        changed = true;
      }
    }
    // Its editor showed the timebase's window: no longer its window.
    if (changed && editorOpen() && editor.kind === 'trace' && family.includes(editor.name)) closeEditor();
    return changed;
  }


  /**
   * Read the headers (a few kB each, no samples) of the notebook's non-channel traces that are not
   * loaded, one after another, for their horizontal unit. A header that cannot be read is left to
   * load(), which reports it when the trace is shown.
   */
  async function readUnits() {
    for (const name of baseNames) {
      if (disposed) return;
      if (!canOwnWindow(name) || Object.hasOwn(hUnit, name) || state.data[name] || state.progress[name] !== undefined) continue;
      try {
        const h = await readRecordHeader(name, { headerOnly: true });
        if (!disposed) settleUnit(name, h.hUnit, recordWindow(h));
      } catch {
        // load() says what is wrong with it
      }
    }
  }

  function readRecordHeader(name, { headerOnly = true } = {}) {
    const e = entryOf[name];
    const available = Math.max(0, Math.min(e.size, o.doc.source.size - e.offset));
    return readTrcHeader((length) => o.doc.source.read(e.offset, Math.min(length, available)),
      available, { name, headerOnly });
  }

  // Measure table (js/measure-table.js): TRC headers of the traces it measures, read without loading
  // their samples (#49): name -> parsed header, a promise while it is read, or null (unreadable).
  const headers = nameMap();
  const suggestStops = new Set();
  function measureHeader(name) {
    if (isFc(name)) {
      const result = runs.result(name);
      if (result) return result.format === 'real' ? fcMeasurementHeader(result.trace) : null;
      return state.failed[name] ? null : undefined;
    }
    if (state.data[name]) return state.data[name].header;
    if (!Object.hasOwn(entryOf, name)) return null;
    if (!Object.hasOwn(headers, name)) {
      headers[name] = readRecordHeader(name, { headerOnly: true })
        .then((h) => { headers[name] = h; if (!disposed) { settleUnit(name, h.hUnit, recordWindow(h)); schedule(); } },
          () => { headers[name] = null; if (!disposed) schedule(); });
    }
    const h = headers[name];
    return typeof h?.then === 'function' ? undefined : h;
  }

  // ---- rendering ----------------------------------------------------------------------------
  let pending = false;
  // A wheel turn or pan this frame: the measure table waits for 180 ms of quiet.
  let measureContinuous = false;
  function schedule() {
    if (!pending) { pending = true; requestAnimationFrame(() => render()); }
  }

  function rects() {
    // The legends are inside the panes: no row under them.
    return paneRects(state.grid, glCanvas.clientWidth, glCanvas.clientHeight, { gap: 8, labelHeight: 0 });
  }

  function render(pixelRatio) {
    pending = false;
    if (disposed) return; // a frame scheduled before the view was closed
    // The strip follows view changes (wheel, pan), loading progress and rescaling: at most once
    // per frame, as every change schedules this render.
    refreshStrip();
    // Every window, unit, Zc, undo, session, load and header change ends in a frame: the table
    // compares its range keys here (not in the PNG pass), before the canvas takes its new size.
    if (pixelRatio === undefined) {
      measures.sync({ continuous: measureContinuous });
      measureContinuous = false;
      if (editorOpen() && editor.kind === 'measure') editor.refresh();
    }
    renderer.resize(pixelRatio);
    if (overlay.width !== glCanvas.width || overlay.height !== glCanvas.height) {
      overlay.width = glCanvas.width;
      overlay.height = glCanvas.height;
    }
    if (!glLost) renderer.clear(); // the context is lost: the legends only, until it comes back
    const rs = rects();
    const dpr = renderer.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    ctx.textBaseline = 'alphabetic';
    legendBounds.length = rs.length;
    // Raw tiles this frame's drawings may still read (view.js takeRawTiles): a source and its
    // zoom traces share one tile cache, so their windows must not evict each other's tiles.
    const frameTiles = new Map();
    rs.forEach((r, p) => {
      if (!glLost) renderer.drawGrid(r, { dotOpacity: gridDots() / 100 });
      const inPane = paneTraces(p);
      // An XY pane: Y against X instead of time traces, on the whole pane; its legend is drawn
      // over it like a time pane's.
      if (xy.isXY(p) && !glLost) xy.draw(p, r);
      for (const n of inPane) {
        const w = windowOf(n); // its own time window, else the global view
        const bounds = envelopeOf(n);
        const d = dataOf(n);
        if ((!bounds && !d) || !w || glLost) continue;
        const args = [w, state.frame[n], hexToRgba(state.color[n]), lineStyleOf(state, n), frameTiles];
        if (bounds) drawEnvelope(renderer, r, bounds, ...args);
        else drawTrace(renderer, r, d, ...args);
      }
      if (state.zeroLevels.includes(p)) drawZeroLevels(r, inPane, dpr);
      drawLegend(r, p, inPane, dpr);
      const slots = { dragging: xyDrop !== null, hot: xyDrop?.pane === p ? xyDrop.axis : null, exporting, size: legendSize() };
      if (xy.isXY(p)) xy.drawOverlay(p, r, slots);
      else if (xyz.isXYZ(p)) xyz.drawOverlay(p, r, slots);
      if (state.dropTarget === p) {      // drop target while a trace box is dragged; dashed: a copy
        ctx.strokeStyle = '#178BE9';
        ctx.lineWidth = 2;
        ctx.setLineDash(dropCopy ? [6, 4] : []);
        ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
        ctx.setLineDash([]);
      }
    });
    // The zoom area being dragged, or waiting for its dialog: on screen only (render(scale) is the
    // PNG export's frame, which never shows it).
    const za = zoomShown && rs[zoomShown.pane];
    if (za && pixelRatio === undefined) {
      ctx.fillStyle = ZOOM_AREA_FILL;
      ctx.fillRect(za.x + zoomShown.fx0 * za.w, za.y + zoomShown.fy0 * za.h,
        (zoomShown.fx1 - zoomShown.fx0) * za.w, (zoomShown.fy1 - zoomShown.fy0) * za.h);
    }
    xyz.sync(rs, dpr, exporting);        // 3D views over their panes, with the legends just drawn
    syncLegendButtons();
    layer.render();                      // after the legends: stacked labels step around them
    checkFonts();
  }

  // ---- pane legends -------------------------------------------------------------------------
  // Inside each pane, in the corner chosen for it (default top right): the time/div, then every
  // trace of the pane as "<signal name> <scale>/div" in its colour. When the traces of the pane
  // have different horizontal scales (an own window of another width, an FFT in Hz), there is no
  // time/div line and every trace line ends with its own: "Z1 1 V/div · 2 ms/div" (zoom.js
  // legendScales), so a short pane keeps its vertical scales. Traces of a pane with one signal
  // name show their trace name too: "Ia (Zc1)" (zoom.js legendNames; kept whole with the scale when
  // a long signal name is cut with "…"). The signal name is the alias, else the trace name, with $..$ drawn as MathJax (formula images cached by
  // textbox.js, so a frame draws them without waiting). The items are arranged per pane in one
  // row, two rows or one column (default; layout.js legendLayout: a table too wide for the pane
  // wraps to more rows).
  // White at 85% behind the text, clipped to the pane; when the pane is too short, the items that
  // fit and then "…". One font size for all legends.

  const exPx = new Map(); // font size -> CSS px of 1ex (MathJax sizes formulas in ex)
  function exOf(size) {
    if (!exPx.has(size)) {
      const probe = document.createElement('span');
      Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: '1ex', font: legendFont(size) });
      document.body.append(probe);
      exPx.set(size, probe.getBoundingClientRect().width || size / 2);
      probe.remove();
    }
    return exPx.get(size);
  }
  const onFonts = () => { exPx.clear(); xyz.restyle(); schedule(); };
  document.fonts?.addEventListener('loadingdone', onFonts);
  // Run after each frame: Safari never fires 'loadingdone', so fonts the frame started loading
  // (Pretendard and its Hangul subset: the strip, and the panes in sans-serif) redraw the legends
  // once ready.
  const checkFonts = fontLoadWatcher(document.fonts, () => { if (!disposed) onFonts(); });

  /** Name shown for a trace in its pane's legend: the signal name, else the trace name. */
  function displayName(n) {
    const alias = aliasOf(n).replace(/[\r\n\t]+/g, ' ').trim();
    const op = state.fc[n]?.op;
    if (op === 'eres' || isStreamFc(op)) return `${n} · ${fcSummary(state.fc[n], t)}${alias ? ` · ${alias}` : ''}`;
    return alias || (isFc(n) ? `${n} · ${fcSummary(state.fc[n], t)}` : n);
  }

  /** CSS size of a formula in a legend of `size` px (scaled down to fit a line when it is tall). */
  function formulaSize(svg, size) {
    const { w, h, va } = svgExSize(svg);
    const ex = exOf(size);
    const f = h > 0 ? Math.min(1, lineHeightOf(size) / (h * ex)) : 1;
    return { width: w * ex * f, height: h * ex * f, depth: -va * ex * f };
  }

  const waiting = new Set(); // formulas being typeset or rasterised: one redraw each when ready
  function redrawWhen(key, promise) {
    if (waiting.has(key)) return;
    waiting.add(key);
    promise.then(() => {
      waiting.delete(key);
      if (!disposed) schedule();
    });
  }

  /**
   * Runs of a legend line: text, or a formula image at `dpr` device px per CSS px. A formula
   * MathJax has not typeset yet is shown as its raw "$..$" (first frames only); one that is typeset
   * but not rasterised yet keeps its place blank; a formula that cannot render stays raw text.
   */
  function labelRuns(text, color, dpr, size) {
    const segments = text.includes('$') ? parseMath(text) : [{ type: 'text', value: text }];
    return segments.map((seg) => {
      if (seg.type === 'text') return { type: 'text', value: seg.value };
      const raw = { type: 'text', value: seg.type === 'display' ? `$$${seg.value}$$` : `$${seg.value}$` };
      const svg = inlineSvgNow(seg.value);
      if (svg === undefined) redrawWhen(`svg ${seg.value}`, inlineSvg(seg.value));
      if (!svg) return raw;
      const fs = formulaSize(svg, size);
      const key = [seg.value, Math.ceil(fs.width * dpr), Math.ceil(fs.height * dpr), color, paneTextOutline(state.paneTextbox) * dpr];
      const image = inlineImageNow(...key);
      if (image === undefined) redrawWhen(JSON.stringify(key), inlineImage(...key));
      if (image === null) return raw;
      return { type: 'math', image: image ?? null, ...fs };
    });
  }

  /** Width of runs in the current font. */
  function runsWidth(runs) {
    return runs.reduce((w, run) => w + (run.type === 'math' ? run.width : ctx.measureText(run.value).width), 0);
  }

  /** Text cut to `max` px with an ellipsis (by code points); '' when not even "…" fits. */
  function fitText(text, max) {
    if (ctx.measureText(text).width <= max) return text;
    const chars = Array.from(text);
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(`${chars.slice(0, mid).join('')}…`).width <= max) lo = mid;
      else hi = mid - 1;
    }
    return lo || ctx.measureText('…').width <= max ? `${chars.slice(0, lo).join('')}…` : '';
  }

  /**
   * Draw runs from x on the baseline up to `right` (cut with "…"), formulas inside their line.
   * Returns where the text drawn ends.
   */
  function drawRuns(runs, x, base, right, lineTop, lineHeight) {
    let cx = x;
    const outline = paneTextOutline(state.paneTextbox);
    const cut = (text) => {
      const shown = fitText(text, right - cx);
      drawText(ctx, shown, cx, base, outline);
      return cx + ctx.measureText(shown).width;
    };
    for (const run of runs) {
      if (run.type === 'math') {
        if (cx + run.width > right) return cut('…');
        const top = Math.max(lineTop, Math.min(base - (run.height - run.depth), lineTop + lineHeight - run.height));
        if (run.image) drawFormula(ctx, run.image, cx, top, run.width, run.height, outline);
        cx += run.width;
      } else {
        const width = ctx.measureText(run.value).width;
        if (cx + width > right) return cut(run.value);
        drawText(ctx, run.value, cx, base, outline);
        cx += width;
      }
    }
    return cx;
  }

  /**
   * Draw a legend line up to `right`: its name runs, then its value (`tail`, the per-div value or
   * the loading progress). A name too long is cut with "…" so that the value stays whole
   * (legendLineRoom).
   */
  function drawLine(line, x, base, right, lineTop, lineHeight) {
    if (!line.tail) { drawRuns(line.runs, x, base, right, lineTop, lineHeight); return; }
    const room = legendLineRoom(runsWidth(line.runs), ctx.measureText(line.tail).width, right - x);
    const end = room.name > 0 ? drawRuns(line.runs, x, base, x + room.name, lineTop, lineHeight) : x;
    drawText(ctx, fitText(line.tail, right - end), end, base, paneTextOutline(state.paneTextbox));
  }

  /** Corner of a pane's legend. */
  function cornerOf(p) {
    const corner = Object.hasOwn(state.legendCorners ?? {}, p) ? state.legendCorners[p] : null;
    return LEGEND_CORNERS.includes(corner) ? corner : 'tr';
  }

  // An arrangement picked in the open legend popover but not applied yet: drawn on screen only,
  // never stored, so Save ▸ LNB session and Save ▸ Image keep the applied one.
  let legendPreview = null; // {pane, arrangement}
  let fontPreview = null;   // px: a font size picked in the popover, not applied yet (all panes)
  const legendSize = () => fontPreview ?? state.legendFontSize;

  /** Arrangement of a pane's legend items (the popover's preview first). */
  function arrangementOf(p) {
    if (legendPreview?.pane === p) return legendPreview.arrangement;
    const a = Object.hasOwn(state.legendArrangements ?? {}, p) ? state.legendArrangements[p] : null;
    return LEGEND_ARRANGEMENTS.includes(a) ? a : LEGEND_ARRANGEMENT;
  }

  /** Set a pane's legend arrangement (the default is not stored); a pane that is gone is skipped. */
  function setArrangement(p, a) {
    if (!(p < state.grid.rows * state.grid.cols)) return;
    if (!isObject(state.legendArrangements)) state.legendArrangements = {};
    if (a === LEGEND_ARRANGEMENT || !LEGEND_ARRANGEMENTS.includes(a)) delete state.legendArrangements[p];
    else state.legendArrangements[p] = a;
  }

  function drawLegend(r, p, inPane, dpr) {
    const size = legendSize();
    const lineHeight = lineHeightOf(size);
    ctx.font = legendFont(size);
    // An XY or 3D pane (no time traces): its time/div, a line per axis (with its scale as the tail,
    // kept whole like a trace's) and notes from xypane.js / xyzpane.js.
    const specialLines = (compact) => {
      const special = xy.isXY(p) ? xy.legend(p, compact) : xyz.isXYZ(p) ? xyz.legend(p, compact) : null;
      return special?.map((l) => ({
        color: l.color, runs: l.math ? labelRuns(l.text, l.color, dpr, size) : [{ type: 'text', value: l.text }],
        tail: l.tail ?? '',
      }));
    };
    const special = specialLines(false);
    let lines = special ?? [];
    let own = {};
    if (!special) {
      // Each trace's window (own or global) in its horizontal unit (an FFT: Hz): one line when they
      // all read the same (an empty pane: the global view's time/div), else each on its trace's
      // line after its vertical scale (zoom.js legendScales).
      const perDiv = (w, unit) => formatPerDiv((w.tEnd - w.tStart) / 10, unit);
      const items = inPane.map((n) => {
        const w = windowOf(n);
        return { name: n, text: w ? perDiv(w, horizontalUnit(unitOf(n))) : null };
      });
      const scales = legendScales(items, state.view ? perDiv(state.view, 's') : null);
      if (scales.text) lines.push({ color: '#212121', runs: [{ type: 'text', value: scales.text }] });
      own = scales.own;
    }
    // Traces of the pane with one signal name (a zoom trace beside its source) also show their trace
    // name: at the start of the line's tail, which stays whole, so a long signal name cut with "…"
    // still tells the lines apart ("Long signal… (Zc1) 1 V/div · 2 ms/div").
    const shownNames = legendNames(inPane.map((n) => ({ name: n, label: displayName(n), zoom: isZoom(n) })));
    inPane.forEach((n, i) => {
      const f = state.frame[n];
      const pr = progressOf(n);
      const value = pr !== undefined ? `${Math.round(pr * 100)}%`
        : state.failed[sourceOf(n)] ? t(fcFamily(n) ? 'descriptors.calcFailed' : 'scope.readFailed')
          : [f ? formatPerDiv(f.perDiv, verticalUnitOf(n)) : '', Object.hasOwn(own, n) ? own[n] : '']
            .filter(Boolean).join(' · ');
      const { label, trace } = shownNames[i];
      const tail = [trace === null ? '' : `(${trace})`, value].filter(Boolean).join(' ');
      lines.push({ color: state.color[n], runs: labelRuns(label, state.color[n], dpr, size), tail: tail ? ` ${tail}` : '' });
    });
    const layoutIn = (room, items) => legendLayout(room, items.map((line) => runsWidth(line.runs) + (line.tail ? ctx.measureText(line.tail).width : 0)), {
      arrangement: arrangementOf(p), corner: cornerOf(p), lineHeight,
      pad: Math.max(LEGEND.pad, paneTextOutline(state.paneTextbox)), inset: LEGEND.inset,
      gap: size, ellipsisWidth: ctx.measureText('…').width,
    });
    // A 3D pane's view keeps clear of its legend (panes.js plotArea), which keeps all its lines; at
    // the top it leaves room for the pane's view menu (xyzpane.js), and so does one at the bottom
    // that reaches up there (a short pane). Time and XY panes: drawn over the pane.
    const reserve = xyz.isXYZ(p) ? xyz.menuRoom() : 0;
    const layoutOf = (items) => {
      if (!xyz.isXYZ(p)) return layoutIn(r, items);
      const box = layoutIn(legendRoom(r, cornerOf(p), { reserve }), items);
      const high = Boolean(reserve > 0 && cornerOf(p)[0] === 'b' && box && box.y < r.y + xyz.menuBand());
      return high ? layoutIn(legendRoom(r, cornerOf(p), { reserve, high }), items) : box;
    };
    let box = layoutOf(lines);
    // The axes on one line, where a line per axis does not fit: in a short pane (the lines would
    // end in "…") or, in a 3D pane, where they would take much of the room of its plot, which
    // keeps clear of the legend (xyzpane.js legendFits).
    if (special && box && (box.more || xyz.isXYZ(p))) {
      const compact = specialLines(true);
      const other = layoutOf(compact);
      if (other && (box.more ? !other.more : other.h < box.h && xyz.legendFits(p, r, box, other) === false)) {
        lines = compact;
        box = other;
      }
    }
    legendBounds[p] = box && { x: box.x, y: box.y, w: box.w, h: box.h };
    if (!box) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    drawTextboxFrame(ctx, state.paneTextbox, box.x, box.y, box.w, box.h, '#212121', LEGEND.alpha);
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    const baseline = Math.round((lineHeight - size) / 2 + size * 0.86);
    const more = { color: '#212121', runs: [{ type: 'text', value: '…' }] };
    for (const cell of box.cells) {
      const line = cell.item >= 0 ? lines[cell.item] : more;
      ctx.fillStyle = line.color;
      drawLine(line, cell.x, cell.y + baseline, cell.x + cell.w, cell.y, lineHeight);
    }
    ctx.restore();
  }

  /**
   * One transparent button over each legend (DOM, not in the PNG): a click (or Enter) opens the
   * legend's settings, the cursor is a pointer, and the press never reaches the panes (no pan, no
   * zoom, no annotation). Above the annotation layer; the wheel still zooms through it.
   */
  const legendButtons = [];
  const forwardWheel = (e) => {
    e.preventDefault();
    overlay.dispatchEvent(new WheelEvent('wheel', e));
  };
  function syncLegendButtons() {
    while (legendButtons.length < legendBounds.length) {
      const p = legendButtons.length;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'scope-legend-hit';
      b.dataset.pane = String(p);
      b.setAttribute('aria-haspopup', 'dialog');
      b.setAttribute('aria-expanded', 'false');
      b.addEventListener('click', () => editLegend(p));
      b.addEventListener('wheel', forwardWheel, { passive: false });
      legendHost.append(b);
      legendButtons.push(b);
    }
    while (legendButtons.length > legendBounds.length) legendButtons.pop().remove();
    const moved = new Set(); // panes whose legend box changed
    legendButtons.forEach((b, p) => {
      const box = legendBounds[p];
      if (b.hidden !== !box) b.hidden = !box;
      if (!box) return;
      const label = t(isTimePane(state.paneKind, p) ? 'legend.button' : 'pane.button', { pane: p + 1 });
      setAttr(b, 'aria-label', label);
      setAttr(b, 'title', label);
      for (const [key, value] of [['left', box.x], ['top', box.y], ['width', box.w], ['height', box.h]]) {
        if (b.style[key] !== `${value}px`) { b.style[key] = `${value}px`; moved.add(p); }
      }
    });
    if (editorOpen() && editor.kind === 'legend') {
      // Its pane is gone (layout change): its settings close.
      if (!legendBounds[editor.pane]) closeEditor();
      // Its legend changed (a previewed arrangement): the settings must not cover it.
      else if (moved.has(editor.pane)) editor.reposition(legendButtons[editor.pane].getBoundingClientRect());
    }
  }

  /**
   * Legend settings of pane p: corner, arrangement (shown at once while the settings are open),
   * the pane's zero levels, the legends' font size and the XY decimation note (all panes). Not
   * undoable, like the others.
   */
  function editLegend(p) {
    const button = legendButtons[p];
    if (!button || button.hidden) return;
    if (editorOpen() && editor.kind === 'legend' && editor.pane === p) { editor.focus(); return; }
    const corner = cornerOf(p);
    editor = openLegendEditor({
      container,
      anchor: button.getBoundingClientRect(),
      anchorElement: button,
      placement: corner[0] === 't' ? 'below' : 'above',
      pane: p,
      corner,
      arrangement: arrangementOf(p),
      onPreview: (arrangement) => {
        legendPreview = { pane: p, arrangement };
        schedule();
      },
      onFontPreview: (size) => {
        fontPreview = size === state.legendFontSize ? null : size;
        schedule();
      },
      zeroLevels: state.zeroLevels.includes(p),
      fontSize: state.legendFontSize,
      fontRange: LEGEND_FONT_RANGE,
      decimationNote: state.decimationNote !== false,
      paneType: paneTypeSection(document, paneTypeOptions(p)),
      t,
      onApply: ({ corner: next, arrangement, zeroLevels, fontSize, decimationNote, paneType }) => {
        const before = legendSettings(p);
        if (paneType) setPaneType(p, paneType);
        if (next === 'tr') delete state.legendCorners[p];
        else state.legendCorners[p] = next;
        legendPreview = null;
        fontPreview = null;
        setArrangement(p, arrangement);
        setZeroLevels(p, zeroLevels);
        state.legendFontSize = fontSize;
        state.decimationNote = decimationNote;
        schedule();
        if (legendSettings(p) !== before) o.onTraceChange?.(null); // an edit (unsaved work)
      },
      onClose: () => legendButtons[p]?.focus(),
      onClosed: () => {
        legendButtons[p]?.setAttribute('aria-expanded', 'false');
        if (legendPreview?.pane === p || fontPreview !== null) {
          legendPreview = null;
          fontPreview = null;
          schedule();
        }
      },
    });
    button.setAttribute('aria-expanded', 'true');
  }

  /**
   * What the Pane type of pane p offers (xypane.js paneTypeSection), in its legend's settings and
   * in the Layout's "Pane types" map alike: every trace for each axis, and as the defaults of a
   * pane just made XY or 3D its own time traces, the traces that are on, the rest (axisCandidates).
   */
  function paneTypeOptions(p, extra = {}) {
    return {
      t, pane: p, entry: xy.kindOf(p),
      // A <select> cannot typeset $..$: a signal name with a formula is left out of the option.
      traces: names.map((n) => ({ name: n, text: displayName(n) === n || displayName(n).includes('$') ? n : `${n} · ${displayName(n)}` })),
      candidates: axisCandidates(names, p, state.visible, state.paneOf),
      ...extra,
    };
  }

  /**
   * "Pane types…" next to the Layout menu (`button`): every pane's type and axes on a map of the
   * layout. Apply makes each pane whose type or axes changed that type, as a Pane type applied in
   * its legend's settings: not undoable, an edit (unsaved work).
   * @param {HTMLElement} button
   */
  function editPaneTypes(button) {
    if (editorOpen() && editor.kind === 'paneTypes') { editor.focus(); return; }
    const count = state.grid.rows * state.grid.cols;
    editor = openPaneTypesEditor({
      container,
      anchor: button.getBoundingClientRect(),
      anchorElement: button,
      placement: 'below',
      grid: state.grid,
      cells: Array.from({ length: count }, (_, p) => paneTypeSection(document, paneTypeOptions(p, { compact: true }))),
      t,
      onApply: (entries) => {
        const changed = changedPaneKinds(state.paneKind, entries);
        for (const [p, entry] of changed) setPaneType(p, entry);
        if (changed.length) o.onTraceChange?.(null); // an edit (unsaved work)
      },
      onClose: () => button.focus(),
      onClosed: () => button.setAttribute('aria-expanded', 'false'),
    });
    button.setAttribute('aria-expanded', 'true');
  }

  /** Pane p becomes a time pane ({kind: 'yt'}), XY ({kind: 'xy', x, y}) or 3D ({kind: 'xyz', x, y, z}). Not undoable. */
  function setPaneType(p, entry) {
    if (!(p >= 0 && p < state.grid.rows * state.grid.cols)) return;
    state.paneKind = keepPaneTraces(setPaneKind(state.paneKind, p, entry), (n) => names.includes(n));
    xy.clear();
    schedule();
  }

  /**
   * Pane p's legend settings as stored (not a preview), with its type (time, XY, 3D and their
   * axes) and the settings of all panes, to tell whether an Apply changed them.
   */
  function legendSettings(p) {
    return JSON.stringify([
      cornerOf(p), state.legendArrangements?.[p] ?? null, state.zeroLevels.includes(p), state.legendFontSize,
      state.decimationNote, paneKindOf(state.paneKind, p),
    ]);
  }

  /** Keep the legend corners and arrangements of the panes that still exist (layout change, session). */
  function keepLegendSettings() {
    const count = state.grid.rows * state.grid.cols;
    const keep = (map, allowed) => Object.fromEntries(Object.entries(isObject(map) ? map : {})
      .filter(([p, value]) => /^\d+$/.test(p) && Number(p) < count && allowed.includes(value)));
    state.legendCorners = keep(state.legendCorners, LEGEND_CORNERS);
    state.legendArrangements = keep(state.legendArrangements, LEGEND_ARRANGEMENTS);
    const size = state.legendFontSize;
    if (!(Number.isInteger(size) && size >= LEGEND_FONT_RANGE.min && size <= LEGEND_FONT_RANGE.max)) {
      state.legendFontSize = LEGEND_FONT_SIZE;
    }
    if (decimationNoteOf(state.decimationNote) === null) state.decimationNote = DECIMATION_NOTE;
  }

  // ---- display options ----------------------------------------------------------------------
  // Scope tab toolbar ▸ Display ▾ (js/main.js): the opacity of the dotted division lines of the
  // time and XY panes (display-options.js), applied at once to every pane. Like the legends' font
  // size it is not undoable and is kept in display presets and LNB sessions.

  /** Opacity of the dotted division lines in % (0..100 in steps of 5). */
  function gridDots() {
    return gridDotsOf(state.gridDots) ?? DEFAULT_GRID_DOTS;
  }

  /** Set it (any number: kept within 0..100 and rounded to a step of 5); returns the value in use. */
  function setGridDots(percent) {
    const v = snapGridDots(percent);
    if (v !== null && v !== gridDots()) {
      state.gridDots = v;
      schedule();
    }
    return gridDots();
  }

  // ---- zero levels --------------------------------------------------------------------------
  // Per pane, on request (its legend's settings): where each trace's value 0 lies, as MAUI's
  // ground-level markers: a small triangle at the pane's left edge in the trace colour with its
  // name (legend font size), and a thin dashed line across the pane; a level outside the pane is an
  // arrow at the top or bottom edge.

  function drawZeroLevels(r, inPane, dpr) {
    const size = legendSize();
    const boxH = size + 2;
    const traces = inPane.filter((n) => state.frame[n]).map((n) => ({ name: n, ...state.frame[n] }));
    const markers = zeroLevelMarkers(r, traces, { minGap: boxH - 1 });
    if (!markers.length) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    // Dashed lines first (under every marker), one device pixel row each, at reduced opacity.
    const wd = Math.max(1, Math.round(dpr));
    ctx.lineWidth = wd / dpr;
    ctx.setLineDash([4, 3]);
    ctx.globalAlpha = 0.6;
    for (const m of markers) {
      if (m.dir !== 'level') continue;
      const y = (Math.floor(m.y * dpr) + (wd % 2) / 2) / dpr;
      ctx.strokeStyle = state.color[m.name];
      ctx.beginPath();
      ctx.moveTo(r.x, y);
      ctx.lineTo(r.x + r.w, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.font = zeroFont(size);
    ctx.textBaseline = 'alphabetic';
    let nameX = r.x;
    for (const m of markers) {
      const color = state.color[m.name];
      ctx.fillStyle = color;
      ctx.beginPath();
      if (m.dir === 'up') {
        ctx.moveTo(r.x + 5, r.y + 1);
        ctx.lineTo(r.x + 9.5, r.y + 8);
        ctx.lineTo(r.x + 0.5, r.y + 8);
      } else if (m.dir === 'down') {
        ctx.moveTo(r.x + 5, r.y + r.h - 1);
        ctx.lineTo(r.x + 9.5, r.y + r.h - 8);
        ctx.lineTo(r.x + 0.5, r.y + r.h - 8);
      } else {
        ctx.moveTo(r.x, m.y - 4.5);
        ctx.lineTo(r.x + 7, m.y);
        ctx.lineTo(r.x, m.y + 4.5);
      }
      ctx.closePath();
      ctx.fill();
      // Names of markers at (about) the same level follow each other on one row.
      if (m.slot === 0) nameX = r.x + 12;
      const width = ctx.measureText(m.name).width;
      const want = m.dir === 'up' ? r.y + 1 : m.dir === 'down' ? r.y + r.h - boxH - 1 : m.y - boxH / 2;
      const boxTop = Math.min(Math.max(want, r.y + 1), r.y + r.h - boxH - 1);
      drawTextboxFrame(ctx, state.paneTextbox, nameX - 2, boxTop, width + 4, boxH, color, LEGEND.alpha);
      ctx.fillStyle = color;
      drawText(ctx, m.name, nameX, boxTop + Math.round(size * 0.88), paneTextOutline(state.paneTextbox));
      nameX += width + 8;
    }
    ctx.restore();
  }

  function setZeroLevels(p, on) {
    if (on === state.zeroLevels.includes(p)) return;
    state.zeroLevels = on ? [...state.zeroLevels, p].sort((a, b) => a - b) : state.zeroLevels.filter((q) => q !== p);
  }

  /** Keep the zero-level flags of the panes that still exist (layout change, session, preset). */
  function keepZeroLevels() {
    const count = state.grid.rows * state.grid.cols;
    const list = Array.isArray(state.zeroLevels) ? state.zeroLevels : [];
    state.zeroLevels = [...new Set(list.filter((p) => Number.isInteger(p) && p >= 0 && p < count))].sort((a, b) => a - b);
  }

  // ---- pane font ------------------------------------------------------------------------------
  // One font for every text drawn on the panes (pane-font.js): legends, zero levels, XY and 3D
  // labels and read-outs, trace labels, text boxes. Not undoable, like the legends' font size; a
  // change is unsaved work. New Computer Modern ('latex') is fetched the first time it is chosen:
  // the panes switch to it once its faces are loaded, and Save ▸ Image waits for that (fontShown).
  // When its files cannot be fetched (offline, a network error) the panes draw in Times New Roman
  // meanwhile and a banner says so; they are fetched again the next time LaTeX is chosen or set by
  // a session or preset, and when an image is saved.

  let fontTicket = 0;
  let fontReady = Promise.resolve(); // settles when the font chosen last shows, or another is chosen
  let endFontWait = () => {};        // settles fontReady now (another font is chosen)
  let fontFailed = false; // the 'latex' faces could not be loaded, and have not been since (said once)
  /** Draw in state.paneFont (an unknown value: the default) as soon as its faces are there. */
  function usePaneFont() {
    if (!isPaneFont(state.paneFont)) state.paneFont = DEFAULT_PANE_FONT;
    const name = state.paneFont;
    const ticket = ++fontTicket;
    const show = (loaded = true) => {
      if (disposed || ticket !== fontTicket) return;
      if (!loaded && !fontFailed) {
        const text = (tr) => tr('scope.fontError');
        o.onStatus?.(text(t), text);
      }
      if (name === 'latex') fontFailed = !loaded;
      // Without its faces 'latex' is drawn in the 'times' list (as its own list falls back to it).
      const family = paneFontFamily(loaded ? name : 'times');
      if (family === paneFamily) return;
      const previous = paneFamily;
      paneFamily = family;
      layer.refitTexts(previous); // texts a wider font pushes past their pane's edge move back in
      exPx.clear();     // formulas are sized in ex of the legend font
      xyz.restyle();    // the 3D views draw their labels again
      schedule();       // legends, zero levels, XY texts, annotations (layer.render)
    };
    endFontWait();
    if (paneFontLoaded(name)) {
      show();
      fontReady = Promise.resolve();
      endFontWait = () => {};
    } else {
      fontReady = Promise.race([loadPaneFont(name).then(show), new Promise((resolve) => { endFontWait = resolve; })]);
    }
  }

  /** Settles once the font chosen last is the one drawn (its faces loaded, or they failed to). */
  async function fontShown() {
    for (let ready; ready !== fontReady;) {
      ready = fontReady;
      await ready;
    }
  }

  /**
   * Choose the pane font ('sans' | 'latex' | 'times'); false for another value (nothing changes).
   * The font in use again: nothing changes, but faces that could not be loaded are tried again.
   */
  function setPaneFont(name) {
    if (!isPaneFont(name)) return false;
    const changed = name !== state.paneFont;
    if (!changed && paneFontLoaded(name)) return true;
    state.paneFont = name;
    usePaneFont();
    if (changed) o.onTraceChange?.(null); // unsaved work, as a legend font size applied in its popover
    return true;
  }

  // ---- descriptor strip --------------------------------------------------------------------
  // Every trace of the notebook has a box (natural order); an off trace's box is 80% transparent.
  // Click: select + edit name / scale / center / label. Toggle: on/off. Drag onto a pane: move
  // the trace there (Alt/Option held at the drop: show a copy there too); onto another box: copy
  // its scale and center to that trace. Timebase box: edit the shown time window.
  const strip = createDescriptorStrip(stripHost, {
    t,
    onSelect: (n) => selectTrace(n),
    onToggle: (n) => setVisible(n, !state.visible[n]),
    onFilter: (n, button) => showFilter(n, button),
    onPointerDown: (n, e) => startDrag(e, n),
    onTimebase: (el) => editTimebase(el),
    onAdd: (anchor) => {
      if (suppressClick) { suppressClick = false; return; }
      openFunction({ anchor });
    },
  });
  let suppressClick = false;
  let dropCopy = false; // a dragged trace box would be copied to the outlined pane (Alt/Option)
  let editor = null; // the popover this view opened (trace, timebase, legend or zoom editor, pane types)
  let colorPreview = null; // {n, color}: the trace editor shows trace n in a draft colour; color: its own
  const editorOpen = () => editor !== null && openEditor() === editor;
  /** Close this view's popover without moving the focus (language change, drag, dispose). */
  function closeEditor() {
    if (editorOpen()) editor.close({ restoreFocus: false });
    editor = null;
  }

  /** A map of the notebook's traces with the zoom traces added (each its source's entry). */
  function withZooms(map) {
    const out = { ...map };
    for (const [z, { source }] of Object.entries(state.zoom)) {
      if (Object.hasOwn(map, source)) out[z] = map[source];
    }
    return out;
  }

  function stripModel() {
    const traces = { ...state.data };
    const summaries = nameMap(), status = nameMap(), descriptions = nameMap();
    const eres = new Set(), summaryFirst = new Set();
    for (const n of Object.keys(state.fc)) {
      traces[n] ??= envelopeOf(n)?.low ?? { vUnit: fcMeta[n]?.vUnit };
      summaries[n] = fcSummary(state.fc[n], t);
      if (isStreamFc(state.fc[n].op)) summaryFirst.add(n);
      const sweep = fcMeta[n]?.sweep;
      if (sweep && state.fc[n].params.mode !== 'continuous' && sweep.used < (state.fc[n].params.sweeps ?? 1)) {
        descriptions[n] = t('fcEditor.stream.used', sweep);
      }
      const { error, info } = statusOf(n);
      if (error) status[n] = { level: 'error', text: fcStatusText(error, t) };
      else if (info) status[n] = { level: 'info', text: info };
      const { op, params } = state.fc[n];
      const projection = op === 'phaseShift' ? 'fc.primary-real'
        : op === 'sinx' || (op === 'interpolate' && params.method === 'sinc') ? 'fc.sinc-approx' : null;
      if (projection) descriptions[n] = [descriptions[n], t(projection)].filter(Boolean).join(' ');
      if (op === 'eres') {
        eres.add(n);
        const source = state.fc[n].sources[0];
        const origin = t('fc.eres-source', { source });
        const note = status[n];
        status[n] = { level: note?.level ?? 'info', text: note ? `${origin} ${note.text}` : origin };
      }
    }
    return buildDescriptorModel({
      names, lss: o.lss, visible: state.visible, traces: withZooms(traces), frames: state.frame,
      summaries, summaryFirst, status: withZooms(status), descriptions: withZooms(descriptions), eres, acquisitionFilters,
      colors: state.color, aliases: state.alias, view: state.view, selected: state.selected,
      progress: withZooms(state.progress), failed: withZooms(state.failed), windows: state.window,
      sources: Object.fromEntries(Object.entries(state.zoom).map(([z, { source }]) => [z, source])),
      hUnits: Object.fromEntries(names.map((n) => [n, horizontalUnit(unitOf(n))])),
    });
  }

  /** Bring the strip up to date now (it only touches what changed; formulas are cached). */
  function refreshStrip() {
    strip.update(stripModel());
  }

  /** Click on a box: select it (Shift+wheel scales it) and edit it; null: clear the selection. */
  function selectTrace(n) {
    if (suppressClick) { suppressClick = false; return; } // the click that ends a drag
    // Its editor is open already (e.g. the second click of a double-click): keep it as it is.
    if (n && editorOpen() && editor.kind === 'trace' && editor.name === n) { editor.focus(); return; }
    state.selected = n;
    refreshStrip();               // the selected box is wider: anchor the editor to its new size
    if (n) editTrace(n);
  }

  /**
   * The trace editor's draft colour on trace n (null: its own again). Not undoable. Its own colour
   * comes back only while the trace still shows the draft (a recorded change or a removed trace
   * replaced it otherwise).
   */
  function previewColor(n, hex) {
    if (hex) {
      colorPreview ??= { n, color: state.color[n] };
      colorPreview.shown = state.color[n] = hex;
    } else {
      if (!colorPreview) return;
      const { color, shown } = colorPreview;
      colorPreview = null;
      if (!Object.hasOwn(state.color, n) || state.color[n] !== shown) return;
      state.color[n] = color;
    }
    refreshStrip();
    schedule();
  }

  function timePanes(value) {
    const count = state.grid.rows * state.grid.cols;
    const disabled = Object.fromEntries(Array.from({ length: count }, (_, q) => q)
      .filter((q) => !isTimePane(state.paneKind, q))
      .map((q) => [q, t(`pane.kind.${paneKindOf(state.paneKind, q).kind}`)]));
    return { count, value, disabled };
  }

  let lastOp = 'sum';
  function openFunction({ edit, source, anchor, op = lastOp }) {
    if (editorOpen() && editor.kind === 'function' && editor.anchor === anchor) { editor.focus(); return; }
    const eligible = editorSources(names, { isZoom, defs: state.fc, zooms: state.zoom, edit })
      .filter((name) => state.fc[name]?.op !== 'envelope');
    const def = edit ? state.fc[edit] : null;
    const [first, second] = defaultSources(eligible, { source, selected: sourceOf(state.selected), visible: state.visible, def });
    if (!first && !edit) return;
    const token = {};
    const ctl = createAbort();
    const lang = container.ownerDocument.documentElement.lang;
    const recipe = def ?? { op, sources: [first, second], params: {} };
    const info = (n) => {
      const root = fcSource(n, state.zoom);
      const meta = isFc(root) ? fcMeta[root] : fc.sourceMeta(root);
      return { ...meta, hUnit: meta?.hUnit ?? unitOf(root), pane: state.paneOf[n] ?? state.paneOf[root],
        format: meta?.format ?? (Object.hasOwn(entryOf, root) ? 'real' : undefined),
        channel: Object.hasOwn(entryOf, root) && isEresChannel(root),
        acquisitionEres: acquisitionFilters.get(root),
        filtered: state.fc[root]?.op === 'eres' || state.data[root]?.header?.header?.PROCESSING_DONE === 1 };
    };
    editor = openFunctionEditor({
      container, anchor: anchor.getBoundingClientRect(), anchorElement: anchor, t, lang,
      edit, name: edit ?? fc.nextName(), def: recipe, info, defaultSource2: second,
      sources: eligible.map((n) => {
        const alias = plainSignalName(aliasOf(n));
        return { name: n, text: alias ? `${n} · ${alias}` : n };
      }),
      pane: edit ? null : timePanes(state.paneOf[first]),
      check: (def) => fc.check(def, edit),
      eventProfile: profileForModel(o.lss), windowOf,
      resolveEvent: (def) => eventActions.resolve(def, { signal: ctl.signal }),
      eventError: eventActions.errorText,
      workAvailable: runs.workAvailable,
      onApply: async (def, { pane }) => {
        const result = edit ? await fc.edit(edit, def, { signal: ctl.signal }) : await fc.create(def, { pane, token });
        if (!result.issue) lastOp = defaultFunctionOperator(def.op, lastOp);
        return result;
      },
      onSuccess: (name) => strip.focus(name, { reveal: true }),
      onClose: () => (edit || source ? strip.focus(edit ?? source) : anchor.focus()),
      onClosed: () => { ctl.abort(); fc.cancel(token); },
    });
    editor.anchor = anchor;
  }

  function editTrace(n) {
    const box = strip.itemOf(n);
    if (!box) return;
    const known = state.frame[n] ?? iv.channelFrame[n];
    const frame = known ?? { center: 0, perDiv: 1 };
    const label = findScopeLabel(annotations.list(), n);
    // Non-channel traces: their time window (own, or the timebase's they follow). One whose
    // horizontal axis is not time (an FFT in Hz) has its own window in that unit instead: a
    // Frequency or Horizontal section without Follow, with a way back to its whole record.
    const unit = unitOf(n);
    const kind = axisKind(unit);
    const axis = kind === 'time' && ownAxis(n) ? 'horizontal' : kind;
    const shownWindow = canOwnWindow(n) ? windowOf(n) : null;
    const shownFollow = !hasOwnWindow(n);
    const whole = axis === 'time' ? null : records[sourceOf(n)] ?? null;
    const shownLine = lineStyleOf(state, n);
    editor = openTraceEditor({
      container,
      anchor: box.getBoundingClientRect(),
      anchorElement: box,
      name: n,
      unit: verticalUnitOf(n),
      alias: state.alias[n],
      perDiv: frame.perDiv,
      center: snapCenter(frame.center, 8 * frame.perDiv),
      label: { on: Boolean(label && !label.hidden), text: label?.text ?? '', box: label?.boxed === true },
      globalPaneTextbox: true,
      time: shownWindow ? {
        perDiv: (shownWindow.tEnd - shownWindow.tStart) / 10,
        center: windowCenter(shownWindow),
        follow: shownFollow,
        ...(axis === 'time' ? {} : {
          axis,
          unit: horizontalUnit(unit),
          whole: whole ? { perDiv: (whole.tEnd - whole.tStart) / 10, center: windowCenter(whole) } : undefined,
        }),
      } : undefined,
      nameFallback: lssAlias(n) || n,
      color: state.color[n],
      line: shownLine,
      onColorPreview: (hex) => previewColor(n, hex),
      // The keyboard ways to drag the box onto a pane or onto another box. XY and 3D panes are
      // listed but cannot be chosen (a box dropped on one goes on an axis slot, not into the pane).
      pane: timePanes(state.paneOf[n]),
      copyTargets: names.filter((m) => m !== n),
      t,
      onApply: ({ alias, perDiv, center, frameEdited, label: next, time, color, line, pane, copyTo }) => {
        // An edit for the host (unsaved work) only when something changed: the name, the frame or
        // the line here; the pane, colour, window and copy tell it themselves, the label via the
        // history. A field stored straight into the state below must count here too.
        const lineEdited = Boolean(line) && (line.width !== shownLine.width || line.mode !== shownLine.mode);
        const edited = frameEdited || lineEdited || alias !== String(state.alias[n] ?? '').trim();
        state.alias[n] = alias;
        // Line width and mode: only what was changed is stored (a session lists only those).
        if (line && line.width !== shownLine.width) state.lineWidth[n] = line.width;
        if (line && line.mode !== shownLine.mode) state.lineMode[n] = line.mode;
        // A trace that was never loaded has no frame yet: the placeholder 1/div around 0 is kept
        // only when typed in, so the header frame is used when the trace is turned on.
        if (known || frameEdited) state.frame[n] = { center, perDiv };
        // Another pane first, so a label made in this Apply goes there with the trace. Only a time
        // pane (the list offers no XY or 3D pane, as a drop onto one does not move the trace).
        if (pane !== undefined && inGrid(pane) && isTimePane(state.paneKind, pane)) moveTrace(n, pane);
        // One Apply = one undo step: the colour (with the labels that follow it), the time window
        // and the label change together. The colour first, so a new label gets it; the window
        // before the label, so a new label's leader lands inside it.
        history.transaction(() => {
          if (color) setColors({ [n]: color });
          // Time section left as shown: no window change (load() may have set one meanwhile).
          // Whole record (an axis of its own): exactly the record, not its rounded fields.
          if (time?.whole && whole) setOwnWindow(n, whole);
          else if (time && (time.edited || time.follow !== shownFollow)) {
            setOwnWindow(n, ownWindowAfterEdit({ current: windowOf(n), hasOwn: hasOwnWindow(n), ...time }));
          }
          if (next) applyLabel(n, next);
        });
        if (copyTo) copyScale(n, copyTo); // the frame just applied
        refreshStrip();
        schedule();
        if (edited) o.onTraceChange?.(n);
      },
      onDelete: isZoom(n) || isFc(n) ? () => deleteTrace(n) : undefined,
      deleteLabel: isFc(n) ? 'fcEditor.delete' : undefined,
      deleteConfirm: () => {
        const { also, axes } = deleteImpact(n);
        return [also.length && t('fcEditor.deleteAlso', { names: also.join(', ') }),
          axes && t('fcEditor.deleteAxes', { count: axes })].filter(Boolean).join(' ');
      },
      onNewFunction: () => openFunction({ source: sourceOf(n), anchor: box }),
      onEditFunction: isFc(n) ? () => openFunction({ edit: n, anchor: box }) : undefined,
      onApplyEres: Object.hasOwn(entryOf, n) && isEresChannel(n) && (unit == null || isSecondsUnit(unit))
        ? () => openFunction({ source: n, anchor: box, op: 'eres' }) : undefined,
      onClose: () => strip.focus(n),
    });
  }

  function showFilter(n, anchorElement) {
    const setting = acquisitionFilters.get(n);
    if (typeof setting !== 'number' || !Object.hasOwn(entryOf, n)) return;
    if (editorOpen() && editor.kind === 'eres-detail' && editor.name === n) { editor.focus(); return; }
    editor = openEresDetails({
      container, anchor: anchorElement.getBoundingClientRect(), anchorElement, t, name: n, setting,
      async readHeader() {
        const header = measureHeader(n);
        if (header !== undefined) return header;
        await headers[n];
        return measureHeader(n);
      },
      onClose: () => anchorElement.focus({ preventScroll: true }),
    });
  }

  function editMeasure(slot, button, { source, calcOp } = {}) {
    if (editorOpen() && editor.kind === 'measure' && editor.slot === slot) { editor.focus(); return; }
    const record = measures.slot(slot);
    editor = openMeasureEditor({
      container, anchor: button.getBoundingClientRect(), anchorElement: button, t, slot, record,
      initialSource: source, initialCalcOp: calcOp,
      operands: measures.slots(), display: (w) => {
        const n = resolveSource(w, names);
        return n ? measureName(n) : w;
      },
      suggestF0,
      sources: names.map((n) => {
        const label = measureName(n);
        return { name: n, label: label === n ? n : `${n} (${label})` };
      }),
      unitOf: (n) => {
        measureHeader(sourceOf(n));
        const u = unitOf(n);
        return typeof u === 'string' ? horizontalUnit(u) : null;
      },
      windowOf,
      vUnitOf: (n) => measureHeader(sourceOf(n))?.vUnit,
      timeSource: (n) => {
        const src = sourceOf(n), h = measureHeader(src), unit = unitOf(n);
        return !h || typeof unit !== 'string' ? null : timeSource({ src, h, unit }, measureContext);
      },
      headerFailed: (n) => measureHeader(sourceOf(n)) === null,
      segmentsOf: (n) => {
        const h = measureHeader(sourceOf(n));
        return h ? Math.max(1, h.segmentCount | 0) : null;
      },
      onApply: (patch) => measures.edit(slot, patch),
      onRemove: record && record.kind !== 'empty' ? () => measures.remove(slot) : undefined,
      onClose: () => measures.focusSlot(slot),
      onClosed: () => { if (button.getAttribute('aria-haspopup') === 'dialog') button.setAttribute('aria-expanded', 'false'); },
    });
    if (button.getAttribute('aria-haspopup') === 'dialog') button.setAttribute('aria-expanded', 'true');
  }

  function editMeasureSetup(button) {
    if (editorOpen() && editor.kind === 'measureSetup') { editor.focus(); return; }
    editor = openMeasureSetup({
      container, anchor: button.getBoundingClientRect(), anchorElement: button, t,
      stats: measures.stats(), canAdd: measures.nextFree() !== null, max: MAX_COLUMNS,
      onStats: (on) => { measures.setStats(on); o.onTraceChange?.(null); },
      onAdd: () => {
        const slot = measures.nextFree(), b = slot && measures.headerOf(slot);
        if (b) editMeasure(slot, b);
      },
      onClose: () => button.focus(),
      onClosed: () => button.setAttribute('aria-expanded', 'false'),
    });
    button.setAttribute('aria-expanded', 'true');
  }

  /**
   * Timebase box: edit the shown window (time/div and the time at the middle of the screen). With no
   * timebase window but own windows (only traces not in time, e.g. a lone FFT): Reset view only.
   */
  function editTimebase(el) {
    if (editorOpen() && editor.kind === 'timebase') { editor.focus(); return; }
    if (!state.view) {
      if (!names.some(hasOwnWindow)) return;
      editor = openTimebaseEditor({
        container, anchor: el.getBoundingClientRect(), anchorElement: el, t,
        onReset: () => resetWindows(),
        onClose: () => strip.focus(null),
      });
      return;
    }
    // The centre as the trace editor shows its own window: 0 when only a rounding error away from it.
    const shown = { perDiv: (state.view.tEnd - state.view.tStart) / 10, center: windowCenter(state.view) };
    // Not wider than the wheel may zoom out (timeLimit); a window wider already may stay.
    const widest = Math.max(timeLimit(), state.view.tEnd - state.view.tStart);
    editor = openTimebaseEditor({
      container,
      anchor: el.getBoundingClientRect(),
      anchorElement: el,
      perDiv: shown.perDiv,
      center: shown.center,
      ...(Number.isFinite(widest) ? { maxPerDiv: widest / 10, maxText: formatPerDiv(widest / 10, 's') } : {}),
      t,
      onApply: ({ perDiv, center }) => {
        const view = timebaseView(perDiv, center);
        if (!view) return; // the fields of a window 1 ulp wide, left as shown: the view stays
        state.view = view;
        refreshStrip();
        schedule();
        // A time typed in is an edit (unsaved work); both fields left as shown are not.
        if (perDiv !== shown.perDiv || center !== shown.center) o.onTraceChange?.(null);
      },
      onReset: () => resetWindows(),
      onClose: () => strip.focus(null),
    });
  }

  /**
   * Every time window back home (the global view: homeView; own windows: homeOf, e.g. an FFT's
   * whole record), hidden traces' too; a double-click does this for the windows of one pane.
   * Timebase editor ▸ Reset view, the keyboard way. Not undoable and, like the double-click and the
   * wheel, not an edit for the host (it only moves the view).
   */
  function resetWindows() {
    windowsHome({ global: true, own: names.filter(hasOwnWindow) });
    refreshStrip();
    schedule();
  }

  /**
   * The windows in `targets` (the global view and/or own windows, as targetsAt gives them) back
   * home: the global view to homeView, an own window to homeOf (the trace's home window, else the
   * whole record of a trace with an axis of its own, else homeView). The double-click on a pane
   * and Reset view (resetWindows). Not undoable.
   */
  function windowsHome(targets) {
    if (targets.global && state.homeView) state.view = { ...state.homeView };
    for (const n of targets.own) {
      const home = homeOf(n);
      if (home) state.window[n] = { ...home };
    }
  }

  /** The editor's label section, as one annotation change (one undo step). */
  function applyLabel(n, { on, text, box }) {
    const edit = scopeLabelEdit(annotations.list(), {
      trace: n, on, text, boxed: box === true, pane: state.paneOf[n], paneOf: state.paneOf, view: windowOf(n),
      color: state.color[n],
    });
    if (edit?.add) annotations.add(edit.add);
    else if (edit) annotations.update(edit.id, edit.patch);
  }

  /**
   * Drag a trace box (5 px threshold; Escape cancels). Over a pane, the pane is outlined and the
   * drop moves the trace there (and turns it on); with Alt/Option held at the drop it stays where
   * it is and a copy of it (copyTrace) shows in that pane too: the outline is dashed and the
   * dragged box shows "+ Copy" while Alt is down (pressing or releasing it during the drag counts).
   * Over another box, that box is outlined and the drop copies this trace's scale and center to it,
   * with or without Alt (zoom.js boxDropAction). A measurement column accepts the trace as Source 1.
   */
  function startDrag(e, n) {
    if (e.button !== 0 || !e.isPrimary) return;
    const binding = state.fc[n] ?? state.zoom[n] ?? entryOf[n];
    const currentTrace = () => !disposed && names.includes(n) && binding === (state.fc[n] ?? state.zoom[n] ?? entryOf[n]);
    const x0 = e.clientX, y0 = e.clientY;
    let ghost = null;
    let boxTarget = null;
    let measureTarget = null;
    let alt = e.altKey; // Alt/Option is down (macOS Option sets altKey)
    const stage = container.querySelector('.scope-stage');
    const action = () => boxDropAction({ box: boxTarget, pane: state.dropTarget, altKey: alt });
    const measureAt = (event) => {
      const over = container.ownerDocument.elementFromPoint(event.clientX, event.clientY);
      const slot = !disposed && measures.slotAt?.(over);
      return slot && measures.canDropTrace?.(slot, n) ? slot : null;
    };
    /** Show whether a drop now would copy the trace (dashed pane outline, "+ Copy" on the box). */
    const showIntent = () => {
      const copying = Boolean(ghost) && action()?.kind === 'copy';
      if (ghost) strip.setDragCopy(ghost, copying);
      if (copying !== dropCopy) { dropCopy = copying; schedule(); }
    };
    const move = (ev) => {
      alt = ev.altKey;
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        ghost = strip.dragImage(n);
        if (!ghost) return;
        document.body.append(ghost);
        closeEditor(); // a drag is not an edit
      }
      ghost.style.left = `${ev.clientX + 10}px`;
      ghost.style.top = `${ev.clientY + 10}px`;
      const target = measureAt(ev);
      if (target !== measureTarget) {
        measureTarget = target;
        measures.setDropTarget?.(target);
      }
      const over = target ? null : strip.traceAt(ev.clientX, ev.clientY);
      const box = over && over !== n ? over : null;  // its own box: no target
      if (box !== boxTarget) { boxTarget = box; strip.setDropTarget(box); }
      const r = stage.getBoundingClientRect();
      const px = ev.clientX - r.left, py = ev.clientY - r.top;
      const at = over || target ? -1 : paneAt(px, py);
      const canAssignAxis = currentTrace();
      // An XY or 3D pane takes a box on an axis slot (the trace goes on that axis), not as a pane.
      const axis = at >= 0 && canAssignAxis ? xy.slotAt(at, rects()[at], px, py) ?? xyz.slotAt(at, rects()[at], px, py) : null;
      const pane = at >= 0 && isTimePane(state.paneKind, at) ? at : -1;
      if (pane !== state.dropTarget || (canAssignAxis && (axis !== xyDrop?.axis || (axis && at !== xyDrop.pane)))) {
        state.dropTarget = pane;
        xyDrop = canAssignAxis ? { pane: axis ? at : -1, axis } : null;
        schedule();
      }
      showIntent();
    };
    // The click that ends a drag must not open the editor (or, released over another box, clear
    // the selection): it follows the pointerup in the same task.
    const swallowClick = () => {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
    };
    const finish = (how) => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('keyup', key, true);
      const currentDrop = how === 'drop' && currentTrace();
      const droppedMeasure = currentDrop ? measureTarget : null;
      const drop = currentDrop && !droppedMeasure ? action() : null;
      const slot = xyDrop;
      measures.setDropTarget?.(null);
      state.dropTarget = -1;
      xyDrop = null;
      dropCopy = false;
      strip.setDropTarget(null);
      if (ghost) {
        strip.setDragCopy(ghost, false);
        ghost.remove();
        if (how === 'drop') swallowClick();
        // Cancelled with Escape while the button is still down: its click comes with the pointerup.
        else if (how === 'escape') document.addEventListener('pointerup', swallowClick, { capture: true, once: true });
        if (alt) swallowAltRelease();
        if (droppedMeasure) measures.dropTrace?.(droppedMeasure, n);
        else if (drop?.kind === 'scale') copyScale(n, drop.target);
        else if (drop?.kind === 'move') moveTrace(n, drop.pane);
        else if (drop?.kind === 'copy') {
          const made = copyTrace(n, drop.pane);
          if (made) strip.focus(made, { reveal: true });
        } else if (currentDrop && slot?.axis) {
          // An XY or 3D pane's axis slot: the trace goes on that axis.
          state.paneKind = assignAxis(state.paneKind, slot.pane, slot.axis, n);
          xy.clear();
          o.onTraceChange?.(n);
        }
      }
      schedule();
    };
    const up = (ev) => {
      alt = ev.altKey;
      if (ghost) measureTarget = measureAt(ev);
      finish('drop');
    };
    const cancel = () => finish('cancel');
    const key = (ev) => {
      if (ev.key === 'Escape' && ev.type === 'keydown') {
        ev.preventDefault();
        ev.stopPropagation();
        finish('escape');
      } else if (ev.key === 'Alt') {
        ev.preventDefault(); // (Windows, Linux: no browser menu on its release)
        alt = ev.type === 'keydown';
        showIntent();
      }
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('keydown', key, true);
    document.addEventListener('keyup', key, true);
  }

  /**
   * Alt/Option was down when a box drag ended: its release, which usually comes after, does not
   * open the browser's menu (Windows, Linux). Only the next key release is looked at.
   */
  function swallowAltRelease() {
    const done = () => {
      document.removeEventListener('keyup', release, true);
      document.removeEventListener('pointerdown', done, true);
    };
    const release = (ev) => {
      if (ev.key === 'Alt') ev.preventDefault();
      done();
    };
    document.addEventListener('keyup', release, true);
    document.addEventListener('pointerdown', done, true);
  }

  /** Box dropped on another box: the target trace gets the source's scale and center. */
  function copyScale(source, target) {
    const frame = copyFrame(state.frame, source, target, iv.channelFrame);
    if (!frame) return;
    state.frame[target] = frame;
    refreshStrip();
    schedule();
    o.onTraceChange?.(target);
  }

  function moveTrace(n, pane) {
    state.paneOf[n] = chosenPane[n] = pane;
    if (!state.visible[n]) setVisible(n, true);
    else { refreshStrip(); schedule(); }
    o.onTraceChange?.(n);
  }

  function setVisible(n, on) {
    const turningOn = on && !state.visible[n];
    state.visible[n] = on;
    const retrying = turningOn && fcFamily(n) && runs.retryWorker(sourceOf(n));
    if (on) load(n, true);
    if (retrying) {
      for (const m of names) if (state.visible[m] && fcFamily(m)) load(m);
    }
    refreshStrip();
    schedule();
    o.onTraceChange?.(n);
  }

  /**
   * Change the pane grid (Layout menu, a display preset's layout): every trace goes to its chosen
   * pane, or to the last pane when the grid has no such pane, and from there to the last time pane
   * when the last pane is an XY or 3D pane (panes.js gatherOnTimePane). Panes that still exist
   * keep their type, zero-level setting and legend corner and arrangement; the types of panes that
   * go are set aside until a layout has them again. Not an undo step.
   */
  function changeGrid(grid) {
    // The zoom dialog lists the panes, and its area belongs to one; the Pane types map shows the
    // grid: they close.
    if (editorOpen() && ['zoom', 'paneTypes', 'function'].includes(editor.kind)) closeEditor();
    state.grid = grid;
    const count = grid.rows * grid.cols;
    // Each trace's chosen pane (or its pane now), then moved into the grid; the traces of panes
    // that are gone onto the last pane, or the last time pane before it.
    const wanted = wantedPanes(state.paneOf, chosenPane);
    ({ paneOf: state.paneOf, paneKind: state.paneKind } = gatherOnTimePane(wanted,
      reassignPanes(wanted, count), keepPaneKinds(state.paneKind, count, paneKindsAside), count));
    state.paneOf = nameMap(state.paneOf);
    xy.clear();
    keepZeroLevels();
    keepLegendSettings();
    refreshStrip();
    schedule();
  }

  // ---- interaction --------------------------------------------------------------------------
  function paneAt(x, y) {
    return rects().findIndex((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
  }

  /**
   * Widest a time window may be zoomed out to (zoom.js maxWindowSpan): ZOOM_OUT_LIMIT times the
   * longest record in seconds known so far (the notebook's home window counts as one). Infinity
   * while none is known.
   */
  function timeLimit() {
    const spans = baseNames.filter((n) => records[n] && isSecondsUnit(hUnit[n]))
      .map((n) => records[n].tEnd - records[n].tStart);
    if (state.homeView) spans.push(state.homeView.tEnd - state.homeView.tStart);
    return maxWindowSpan(spans);
  }

  /** Widest trace n's own window may be zoomed out to: in a unit of its own, ZOOM_OUT_LIMIT times its record. */
  function spanLimit(n, time) {
    if (!ownAxis(n)) return time;
    const w = records[sourceOf(n)];
    return maxWindowSpan(w ? [w.tEnd - w.tStart] : []);
  }

  /**
   * Apply `change(window, maxSpan)` to the windows in `targets` (the global view and/or own
   * windows); maxSpan: how wide it may be zoomed out to (timeLimit, spanLimit). Not undoable.
   */
  function changeWindows(targets, change) {
    measureContinuous = true;
    const time = timeLimit();
    if (targets.global && state.view) state.view = change(state.view, time);
    for (const n of targets.own) if (hasOwnWindow(n)) state.window[n] = change(state.window[n], spanLimit(n, time));
  }

  // The pane gestures (wheel, pan, zoom area, double-click) are taken on the stage: with an
  // annotation tool other than Select the layer's drawing surface lies over the canvas, and its
  // wheel turns, double-clicks and the presses it leaves (middle button, Alt/Option + left) come up
  // from there. Not from a control on the stage: a legend's button (it forwards its wheel turns to
  // the canvas), the properties bar, a text or label being edited. Nor from a 3D pane's view
  // (xyzpane.js host): its canvas takes its own wheel, drags and double-click (plot3d.js), which
  // must not also zoom, pan or reset the time panes' windows.
  const onPanes = (e) => e.target instanceof Element &&
    !e.target.closest('button, input, textarea, select, .oahu-annotation-properties, .scope-3d');
  /** A pointer event in CSS px of the stage (also outside it while the pointer is captured). */
  function stagePoint(e) {
    const box = overlay.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  stage.addEventListener('wheel', (e) => {
    // (Also without a global view: the own windows of an FFT-only notebook.)
    if (!onPanes(e)) return;
    e.preventDefault();
    const rs = rects();
    const at = stagePoint(e);
    const p = paneAt(at.x, at.y);
    if (xyz.isXYZ(p)) { xyz.wheel(p, e); return; } // from its legend or a drawing surface: the 3D view zooms
    const r = rs[p >= 0 ? p : 0];
    const f = Math.min(1, Math.max(0, (at.x - r.x) / r.w));
    const intent = scrollIntent(e);
    if (intent === 'scale') {
      // Shift + wheel: vertical scale of the selected trace, or of every trace in the pane under the
      // cursor. macOS (Safari in particular) turns Shift + vertical wheel into a horizontal scroll,
      // so the amount may arrive in deltaX instead of deltaY. In px (wheelDelta): a wheel forwarded
      // from a legend or the properties bar may keep Firefox's line mode.
      const { dx, dy } = wheelDelta(e, r.h);
      const delta = dy || dx;
      const xyAxes = xy.isXY(p) ? Object.values(xy.axes(p)).filter((n) => n && state.frame[n]) : null;
      const names = state.selected && state.frame[state.selected]
        ? [state.selected]
        : xyAxes ?? Object.keys(state.frame).filter((n) => state.visible[n] && state.paneOf[n] === (p >= 0 ? p : 0));
      for (const n of names) {
        const fr = state.frame[n];
        state.frame[n] = { ...fr, perDiv: fr.perDiv * Math.exp(delta * 0.002) };
      }
    } else {
      // A sideways scroll (two-finger swipe, tilt wheel) pans; the wheel zooms about the cursor.
      // Both act on the global view when the pane shows a trace that follows it, and on the own
      // window of each trace of the pane that has one (the same relative change).
      const { dx, dy } = wheelDelta(e, r.w);
      changeWindows(targetsAt(p), intent === 'pan'
        ? (w) => panWindow(w, dx / r.w)
        : (w, max) => zoomWindow(w, f, Math.exp(dy * 0.002), undefined, max));
    }
    schedule();
  }, { passive: false });

  // Safari: a trackpad pinch comes as gesture events (GestureEvent, WebKit only), where the other
  // browsers send Ctrl + wheel turns (above). Over the stage it never zooms the page: over a time
  // or XY pane it zooms time about the pointer as the wheel does, over a 3D pane its view. (Not
  // on a touch screen: there a pinch also comes as touches, which the panes take themselves.)
  const trackpadPinch = (e) => !(navigator.maxTouchPoints > 0) && (e.preventDefault(), true);
  let pinchScale = 1;
  stage.addEventListener('gesturestart', (e) => { if (trackpadPinch(e)) pinchScale = 1; });
  stage.addEventListener('gestureend', (e) => trackpadPinch(e));
  stage.addEventListener('gesturechange', (e) => {
    if (!trackpadPinch(e)) return;
    if (!(e.scale > 0) || !Number.isFinite(e.scale)) return;
    const factor = pinchScale / e.scale; // fingers apart: < 1, a shorter window
    pinchScale = e.scale;
    const at = stagePoint(e);
    const p = paneAt(at.x, at.y);
    if (xyz.isXYZ(p)) {
      // As a wheel turn of the same zoom (OrbitControls dollies on deltaY).
      xyz.wheel(p, { deltaY: 1500 * Math.log(factor), deltaMode: 0, clientX: e.clientX, clientY: e.clientY });
      return;
    }
    if (!onPanes(e) && !e.target?.classList?.contains('scope-legend-hit')) return;
    const r = rects()[p >= 0 ? p : 0];
    const f = Math.min(1, Math.max(0, (at.x - r.x) / r.w));
    changeWindows(targetsAt(p), (w, max) => zoomWindow(w, f, factor, undefined, max));
    schedule();
  });

  // Presses on the panes (zoom.js pressAction):
  //   pan        Alt/Option + left drag or middle drag (any annotation tool), one finger (touch,
  //              Select tool): the windows the wheel would change there follow the pointer (none
  //              over a 3D pane: its own view turns, dollies or pans its camera)
  //   zoom area  a plain left drag (Select tool) inside a pane: a grey box clamped to that pane;
  //              an area under 4 px (isZoomAreaDrag, on the clamped box) is a click and does
  //              nothing; Escape, pointercancel or a lost capture cancel it; on release the zoom
  //              dialog opens (openZoom)
  let drag = null; // {kind: 'pan', id, x, w, view, own} | {kind: 'zoom', id, pane, start, area}
  let zoomShown = null; // the zoom area drawn ({pane, fx0, fx1, fy0, fy1, ...}): dragged or in its dialog
  // A middle press must not start the browser's autoscroll (Windows) or paste (Linux), on a 3D
  // view's canvas either (its middle drag dollies the camera), nor around it in its pane (the host
  // and the gaps of its toolbar or view menu, which pass the press on to the canvas: xyzpane.js).
  const stageMiddlePress = (e) => e.button === 1 &&
    (onPanes(e) || ['scope-3d-plot', 'scope-3d', 'scope-3d-bar', 'scope-3d-more'].some((c) => e.target.classList?.contains(c)));
  stage.addEventListener('mousedown', (e) => { if (stageMiddlePress(e)) e.preventDefault(); });
  stage.addEventListener('auxclick', (e) => { if (stageMiddlePress(e)) e.preventDefault(); });
  // (The drag's moves and release come to the overlay, which captures the pointer.)
  stage.addEventListener('pointerdown', (e) => {
    if (drag || !onPanes(e)) return;
    const at = stagePoint(e);
    const p = paneAt(at.x, at.y);
    const action = pressAction(e, {
      tool: layer.getTool(), pane: p, onLegend: legendAt(at.x, at.y) >= 0, on3D: xyz.isXYZ(p),
    });
    if (!action) return;
    // An XY pane has no zoom area (its traces are drawn against each other, not time).
    if (action === 'zoom' && !isTimePane(state.paneKind, p)) return;
    if (action === 'pan') {
      e.preventDefault();
      const r = rects()[Math.max(0, p)];
      const targets = targetsAt(p);
      drag = {
        kind: 'pan',
        id: e.pointerId,
        x: e.clientX,
        w: r.w,
        view: targets.global && state.view ? { ...state.view } : null,
        own: Object.fromEntries(targets.own.map((n) => [n, { ...state.window[n] }])),
      };
    } else {
      // Where the focus goes back when the dialog is cancelled (pressing the canvas blurs it).
      drag = { kind: 'zoom', id: e.pointerId, pane: p, start: at, area: null, focus: document.activeElement };
    }
    overlay.setPointerCapture(e.pointerId);
  });
  overlay.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.kind === 'zoom') {
      const r = rects()[drag.pane];
      if (!r) return;
      const area = zoomArea(r, drag.start, stagePoint(e));
      if (!drag.area && !isZoomAreaDrag(area)) return; // a click so far
      drag.area = area;
      zoomShown = { pane: drag.pane, ...area };
      schedule();
      return;
    }
    const fraction = -(e.clientX - drag.x) / drag.w;
    measureContinuous = true;
    if (drag.view) state.view = panWindow(drag.view, fraction);
    for (const [n, w] of Object.entries(drag.own)) if (hasOwnWindow(n)) state.window[n] = panWindow(w, fraction);
    schedule();
  });
  /** End the press: 'up' (released; a zoom area opens its dialog) or 'cancel' (nothing happens). */
  function endDrag(how) {
    const d = drag;
    drag = null;
    if (d?.kind !== 'zoom') return;
    if (overlay.hasPointerCapture?.(d.id)) overlay.releasePointerCapture(d.id);
    // (Dragged back under 4 px: a click.)
    if (how === 'up' && d.area && isZoomAreaDrag(d.area)) openZoom(d.pane, d.area, d.focus);
    else if (zoomShown) { zoomShown = null; schedule(); }
  }
  overlay.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.id) endDrag('up'); });
  overlay.addEventListener('pointercancel', (e) => { if (drag && e.pointerId === drag.id) endDrag('cancel'); });
  overlay.addEventListener('lostpointercapture', (e) => { if (drag && e.pointerId === drag.id) endDrag('cancel'); });
  // Escape while a zoom area is dragged cancels it, and only that: the capture phase on the
  // document comes first, and the key goes no further (no Select tool, no deselection). A press
  // that is still a click (no area drawn) is dropped too, but the key goes on as usual.
  const zoomEscape = (e) => {
    if (e.key !== 'Escape' || drag?.kind !== 'zoom') return;
    if (drag.area) {
      e.preventDefault();
      e.stopPropagation();
    }
    endDrag('cancel');
  };
  document.addEventListener('keydown', zoomEscape, true);

  let lastZoomRequest = null; // the last OK of the zoom dialog (headless checks)

  /**
   * The zoom dialog for an area dragged on pane p: the pane's visible traces with data, the pane
   * to show the zooms in. The area stays drawn while it is open. OK: createZooms, the first new
   * box gets the focus; Cancel, Escape, a press outside: the focus goes back to `focus`. A pane
   * without a loaded trace opens nothing.
   */
  function openZoom(p, area, focus) {
    const inPane = paneTraces(p).filter((n) => dataOf(n) || envelopeOf(n));
    const back = () => { if (focus?.isConnected && focus !== document.body) focus.focus({ preventScroll: true }); };
    // A press outside on content that takes no focus moves it to <body> after the close: once more.
    const backAfterPress = () => {
      back();
      setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) back(); }, 0);
    };
    if (!inPane.length) { zoomShown = null; schedule(); return; }
    const paneCount = state.grid.rows * state.grid.cols;
    // XY and 3D panes draw no time traces: never the default, and not offered.
    const notTime = Array.from({ length: paneCount }, (_, q) => q).filter((q) => !isTimePane(state.paneKind, q));
    const defaults = zoomDialogDefaults({
      inPane, selected: state.selected, paneCount, sourcePane: p,
      occupied: [...names.filter((n) => state.visible[n]).map((n) => state.paneOf[n]), ...notTime],
    });
    zoomShown = { pane: p, ...area };
    schedule();
    const box = overlay.getBoundingClientRect();
    const left = box.left + area.x, top = box.top + area.y;
    editor = openZoomEditor({
      container,
      anchor: { left, top, right: left + area.w, bottom: top + area.h },
      traces: inPane.map((n) => ({ name: n, label: aliasOf(n), color: state.color[n] })),
      checked: defaults.checked,
      paneCount,
      disabledPanes: Object.fromEntries(notTime.map((q) => [q, t(`pane.kind.${paneKindOf(state.paneKind, q).kind}`)])),
      target: defaults.target,
      t,
      onApply: ({ sources, target }) => {
        lastZoomRequest = { pane: p, area: { ...area }, sources: [...sources], target };
        const made = createZooms({ pane: p, area: { ...area }, sources, target });
        if (made?.length && strip.itemOf(made[0])) strip.focus(made[0], { reveal: true });
        else back();
      },
      onClose: backAfterPress,
      onClosed: () => { zoomShown = null; schedule(); },
    });
  }

  // Double-click: the windows the wheel would change there go back home (global: homeView; own:
  // the trace's home window, else homeView); over a 3D pane its camera does instead.
  // Not undoable.
  // With a drawing tool too (its clicks make nothing, except the Text tool's: there the second
  // click lands in the new text).
  stage.addEventListener('dblclick', (e) => {
    // Not on an annotation (Select tool: a double-click edits a division label or a text).
    if (!onPanes(e) || e.target.closest('[data-annotation-id]')) return;
    const at = stagePoint(e);
    if (legendAt(at.x, at.y) >= 0) return; // (the legend's button normally takes it)
    // The second press of a double-click dragged a zoom area: its dialog is open, keep the view.
    if (zoomShown || (editorOpen() && editor.kind === 'zoom')) return;
    const p = paneAt(at.x, at.y);
    if (xyz.isXYZ(p)) {
      xyz.reset(p); // through a drawing tool's surface (on the view itself, onPanes left it to the view)
      return;
    }
    windowsHome(targetsAt(p));
    schedule();
  });

  // XY read-out: the drawn point nearest the pointer in an XY pane (no button down).
  overlay.addEventListener('pointermove', (e) => {
    if (e.buttons) return;
    const p = paneAt(e.offsetX, e.offsetY);
    if (xy.hoverAt(p, rects()[p], e.offsetX, e.offsetY)) schedule();
  });
  overlay.addEventListener('pointerleave', () => { if (xy.hoverAt(-1)) schedule(); });

  // The stage, not only the view: it shrinks when the strip grows (e.g. its scroll bar appears).
  const ro = new ResizeObserver(() => schedule());
  ro.observe(container);
  ro.observe(stage);
  // A new device pixel ratio with the same CSS size (another screen): redraw at the new resolution.
  const stopPixelRatio = watchPixelRatio(window, () => schedule());

  // WebGL context loss (GPU reset, driver update, GPU switch, memory pressure): the panes say so
  // and keep their legends; the loss is accepted (preventDefault) so that the browser restores
  // the context, and then the renderer (programs, buffers, grid) is built again and redrawn.
  const lostNote = document.createElement('p');
  lostNote.className = 'banner banner-error scope-gl-lost';
  lostNote.setAttribute('role', 'alert');
  lostNote.hidden = true;
  stage.append(lostNote);
  const contextLost = (e) => {
    e.preventDefault();
    glLost = true;
    lostNote.textContent = t('scope.contextLost');
    lostNote.hidden = false;
    schedule();
  };
  const contextRestored = () => {
    let next = null;
    try {
      next = createPlotRenderer(glCanvas);
    } catch {
      next = null; // lost again meanwhile: wait for the next restore
    }
    if (!next || next.gl.isContextLost()) return;
    renderer = next;
    glLost = false;
    lostNote.hidden = true;
    schedule();
  };
  glCanvas.addEventListener('webglcontextlost', contextLost);
  glCanvas.addEventListener('webglcontextrestored', contextRestored);

  const measureName = (n) => plainSignalName(aliasOf(n)).replace(/\s+/g, ' ').trim() || n;
  const mathOps = new Map(mathDefs(o.lss).map(({ name, op }) => [name.toLowerCase(), op]));
  const mathOp = (n) => mathOps.get(n.toLowerCase());
  // Compute slots only while shown, reading headers and blocks without a TraceStore load.
  const measureRunner = createWorkerRunner({
    budget: computePool, concurrency: 1, createWorker: () => computeHost.connect('runner'),
    readSource: async (src, { job }) => {
      if (isFc(src)) {
        const result = await runs.ensure(src);
        return result?.format === 'real' ? fcMeasurementSource(result.trace, job.spec.window) : null;
      }
      const header = measureHeader(src);
      if (!header) return null;
      const entry = entryOf[src];
      const read = traceReader(header, { data: state.data[src], source: o.doc.source, entry });
      return { ...measureSource(header, job.spec.window, read), file: o.file, entry, header };
    },
  });
  async function suggestF0(name, { window, segment, auto, signal, onProgress } = {}) {
    if (disposed || signal?.aborted) return { status: 'aborted' };
    if (!names.includes(name)) return { status: 'unavailable' };
    const src = sourceOf(name);
    if (isFcName(src) || measureHeader(src) === null) return { status: 'unavailable' };
    const own = createAbort();
    const combined = { get aborted() { return own.signal.aborted || Boolean(signal?.aborted); } };
    suggestStops.add(own);
    try {
      await headers[src];
      if (combined.aborted) return { status: 'aborted' };
      if (!names.includes(name) || sourceOf(name) !== src) return { status: 'unavailable' };
      const h = measureHeader(src), range = window === undefined ? windowOf(name) : window;
      if (!h || (window === undefined && !range)) return { status: 'unavailable' };
      return await suggestThdF0({ h, window: range, segment, auto, signal: combined, onProgress,
        reserve: measureRunner.reserve, release: measureRunner.release,
        read: traceReader(h, { data: state.data[src], source: o.doc.source, entry: entryOf[src] }) });
    } finally {
      suggestStops.delete(own);
      if (!disposed) schedule(); // CALC can retry its reservation after the suggestion releases memory.
    }
  }
  const measureContext = {
    names: () => names, sourceOf, unitOf, windowOf, header: measureHeader, revision: (n) => isFc(n) ? runs.revision(n) : 0, mathOp,
    fcOp: (n) => state.fc[n]?.op, fcDomain: (n) => fcMeta[n]?.domain,
    failed: (src) => Boolean(state.failed[src]),
    // The header names the source as the scope does: its signal name, else the trace name.
    sourceName: measureName,
    // Readout resolution follows the trace's V/div as the strip shows it (the frame, else Setup.lss).
    perDivOf: (n) => { const p = (state.frame[n] ?? iv.channelFrame[n])?.perDiv; return p > 0 && Number.isFinite(p) ? p : null; },
  };
  const eventActions = createEventFcActions({
    runner: measureRunner, sourceOf, t,
    async readySource(name) {
      if (isFc(name)) return (await runs.ensure(name))?.format === 'real';
      if (measureHeader(name) === undefined) await headers[name];
      return Boolean(measureHeader(name));
    },
    describeSource: (name) => sourceInput(name, measureContext),
    create: (def) => fc.create(def), table: () => measures,
  });
  const measureHost = container.querySelector('.scope-measure');
  const measures = createMeasureTable(measureHost, {
    t, defs: measureDefs(o.lss), profile: profileForModel(o.lss), runner: measureRunner,
    context: measureContext, onMakeFc: eventActions.make,
    history, onEditSlot: editMeasure, onSetup: editMeasureSetup,
    onProfileChanged: () => o.onTraceChange?.(null),
    onSlotsChanged: (changed, reason) => {
      if (editorOpen() && (editor.kind === 'measureSetup' || (editor.kind === 'measure' && changed.includes(editor.slot)))) {
        closeEditor();
      }
      if (reason === 'undo' || reason === 'redo' || reason === 'restore') o.onTraceChange?.(null);
      schedule();
    },
    onLayout: (shown) => {
      if (!shown && editorOpen() && (editor.kind === 'measureSetup' || editor.kind === 'measure')) closeEditor();
      schedule();
    },
  });

  refreshStrip();
  schedule();
  for (const n of names) if (state.visible[n]) load(n);
  void readUnits();

  /**
   * Draw the panes at `scale` device pixels per CSS pixel. Full scope also draws the visible
   * measure table and descriptor strip beneath the panes. Read the WebGL buffer in the same
   * task as the draw so preserveDrawingBuffer is unnecessary.
   */
  async function exportCanvas(scale = 2, { panesOnly = false } = {}) {
    // Hidden (another tab) or squeezed to nothing: an error, not a picture 1 pixel wide.
    if (!glCanvas.clientWidth || !glCanvas.clientHeight) {
      throw Object.assign(new Error(t('scope.imageNoRoom')), { i18nKey: 'scope.imageNoRoom' });
    }
    // The panes would be blank. The context is lost at once, its event comes later: ask it too.
    // The same for the 3D panes' renderer (xyzpane.js), which has a context of its own.
    // i18nKey: the host shows the message in the current language.
    const lostKey = () => (glLost || renderer.gl.isContextLost() ? 'scope.contextLost'
      : xyz.contextLost() ? 'xyz.imageLost' : null);
    const lost = (key) => Object.assign(new Error(t(key)), { i18nKey: key });
    if (lostKey()) throw lost(lostKey());
    // The pane font's faces (New Computer Modern is fetched when first chosen; files that could not
    // be fetched are tried again now), for the font chosen last: it can change while this waits.
    if (!paneFontLoaded(state.paneFont)) usePaneFont();
    await fontShown();
    const tablePrep = !panesOnly && measures.shown() ? await prepareMeasureImage(measures, measureHost) : null;
    let paneTextbox;
    do {
      paneTextbox = state.paneTextbox;
      await prepareLegends(scale, paneTextOutline(paneTextbox));
    } while (paneTextbox !== state.paneTextbox && !disposed);
    if (lostKey()) throw lost(lostKey()); // lost while the formulas were drawn
    const model = panesOnly ? null : stripModel();
    const table = tablePrep && measures.shown() ? measures.model() : null;
    const tableGrid = table ? imageGrid(table) : null;
    const preview = [legendPreview, fontPreview];
    legendPreview = fontPreview = null; // the image shows applied settings only
    exporting = true;                   // no XY hints or read-out in the image
    render(scale);
    exporting = false;
    [legendPreview, fontPreview] = preview;
    const width = glCanvas.clientWidth;
    const panesHeight = glCanvas.height / scale; // CSS px of the panes, as drawn
    const stripH = model ? layoutDescriptorStrip(model, width).height : 0;
    const tableLayout = tableGrid ? layoutMeasureImage(tableGrid, width, tablePrep.measure, tablePrep.style) : null;
    const tableH = tableLayout?.height ?? 0;
    const out = document.createElement('canvas');
    out.width = glCanvas.width;
    out.height = glCanvas.height + Math.ceil((tableH + stripH) * scale);
    const g = out.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(glCanvas, 0, 0);    // same task as the draw: no preserveDrawingBuffer needed
    xyz.drawTo(g, rects(), scale);  // 3D panes at their current cameras, under the legends
    g.drawImage(overlay, 0, 0);
    render();                       // back to the screen resolution
    await layer.drawToCanvas(g, scale, paneTextbox);
    if (tableLayout) drawMeasureImage(g, tableGrid, tableLayout, tablePrep.style, { y: panesHeight, scale });
    if (model) await drawDescriptorStrip(g, model, { x: 0, y: panesHeight + tableH, width, scale, t });
    return out;
  }

  /** Formula images of the legends at the export scale, so render(scale) draws them at once. */
  async function prepareLegends(scale, outline) {
    const jobs = [];
    const size = state.legendFontSize;
    // Time panes: each visible trace's name in its colour; XY and 3D panes: each axis's trace in its
    // own, and in the colour of their one-line axes (XY: the Y colour; 3D: the trajectory's).
    const shown = names.filter((n) => state.visible[n] && state.paneOf[n] >= 0).map((n) => [n, state.color[n]]);
    for (let p = 0; p < state.grid.rows * state.grid.cols; p++) {
      const { x, y } = xy.isXY(p) ? xy.axes(p) : {};
      if (x && y) shown.push([x, state.color[x] ?? '#212121'], [y, state.color[y] ?? '#212121'], [x, state.color[y] ?? '#212121']);
      shown.push(...xyz.legendNames(p));
    }
    for (const [n, color] of shown) {
      for (const seg of parseMath(displayName(n))) {
        if (seg.type === 'text') continue;
        jobs.push(inlineSvg(seg.value).then((svg) => {
          if (!svg) return null;
          const fs = formulaSize(svg, size);
          return inlineImage(seg.value, Math.ceil(fs.width * scale), Math.ceil(fs.height * scale), color, outline * scale);
        }));
      }
    }
    await Promise.all(jobs);
  }

  return {
    state,
    /** The WebGL renderer (plot.js), a new one after a lost context came back. */
    get renderer() { return renderer; },
    /** The scope's own grid from Setup.lss (GridMode), for "Original" in the layout menu. */
    initialGrid: iv.grid,
    annotations,
    /**
     * The undo timeline shared by the annotations and the scope's commands (own time windows, zoom
     * traces made and deleted):
     * undo(), redo(), canUndo(), canRedo(), clear(), subscribe(fn), transaction(fn), push(step).
     */
    history,
    /** Time window trace n is drawn with (its own, else the global view; a copy), or null. */
    windowOf: (n) => { const w = windowOf(n); return w ? { ...w } : null; },
    /** Measurement slots for sessions, plus display settings for sessions and presets. */
    measure: {
      available: true,
      shown: measures.shown,
      count: measures.count, snapshot: measures.snapshot, settled: measures.settled,
      toggle: measures.toggle,
      view: measures.view,
      serialize: measures.serialize,
      load: measures.load,
      suggestF0,
    },
    /** Time window of pane p (its first visible trace's), or null. */
    paneView: (p) => { const w = paneView(p); return w ? { ...w } : null; },
    /** Setup.lss own windows by notebook trace name (lssTraceWindows), given in load(). A copy. */
    lssWindows: { ...lssWindows },
    /**
     * Horizontal units of the notebook's traces known so far, as their windows are in
     * ({name: "s" | "Hz" | ...}, zoom.js horizontalUnit), for LNB sessions (preset.js
     * sessionFromState o.units). A trace whose unit is not known yet: the unit an LNB session said
     * its windows are in, if one did (claimedUnit).
     */
    units: () => Object.fromEntries([...baseNames, ...Object.keys(state.fc)].filter((n) => Object.hasOwn(hUnit, n) || Object.hasOwn(claimedUnit, n))
      .map((n) => [n, horizontalUnit(Object.hasOwn(hUnit, n) ? hUnit[n] : claimedUnit[n])])),
    /** Set (null: drop) the own time window of a non-channel trace, as one undo step. */
    setOwnWindow: (n, w) => setOwnWindow(n, w),
    /** Every trace with a box: the notebook's, then the zoom traces (Zc1, Zc2, ...). A copy. */
    traceNames: () => [...names],
    /** The notebook trace whose samples trace n shows (itself unless n is a zoom trace). */
    sourceOf: (n) => sourceOf(n),
    /**
     * Zoom traces from a zoom area ({w, h, fx0, fx1, fy0, fy1}, js/zoom.js zoomArea) over pane
     * `pane`, one per source, shown in pane `target`; one undo step. Returns the new names.
     */
    createZooms: (spec) => createZooms(spec),
    /** Delete zoom trace n (with its labels) as one undo step; false when n is no zoom trace. */
    deleteZoom,
    deleteTrace,
    deleteImpact,
    /** Function trace recipes (immutable, in numeric order) and status of their current runs. */
    fcDefs: () => sortFcNames(Object.keys(state.fc)).map((n) => state.fc[n]),
    fcExports() {
      const items = [], pending = [], unavailable = [];
      for (const name of sortFcNames(Object.keys(state.fc))) {
        const result = runs.result(name);
        if (result) items.push({ name, def: state.fc[name], result });
        else if (runs.busy(name)) pending.push(name);
        else unavailable.push(name);
      }
      return { items, pending, unavailable, defOf: (name) => state.fc[name] ?? null, sourceOf };
    },
    async sessionTraceMeta(name) {
      if (fcMeta[name]) return fcMeta[name];
      if (state.data[name]) return cachedTraceMeta(state.data[name]);
      if (disposed || !Object.hasOwn(entryOf, name)) return null;
      try {
        const header = await readRecordHeader(name);
        const { count, dt, t0, hUnit, vUnit, segmentCount, segments } = header;
        const sequence = segmentCount > 1 && segments.length > 0;
        return { count, dt, t0, hUnit, vUnit, segments: sequence
          ? (segments.length > segmentCount ? segments.slice(0, segmentCount) : segments) : [] };
      } catch {
        return null;
      }
    },
    fcStatus: statusOf,
    createFc: fc.create,
    editFc: fc.edit,
    /**
     * Show a copy of trace n in pane p too (as Alt/Option + drop of its box there): a zoom trace of
     * factor 1 with n's time window (or none: it follows the timebase like n), frame, colour and
     * signal name; one undo step. Returns the copy's name, or null.
     */
    copyTrace: (n, p) => copyTrace(n, p),
    /** Annotation tool: 'select' | 'arrow' | 'line' | 'rect' | 'ellipse' | 'text'. */
    setTool: (tool) => layer.setTool(tool),
    getTool: () => layer.getTool(),
    render: () => render(),
    exportCanvas,
    /**
     * Change the pane grid; every trace goes to its chosen pane (chosenPane: Setup.lss, a drop, a
     * session...), or to the last pane when the grid has no such pane, and from there to the last
     * time pane when the last pane is an XY or 3D pane (panes.js gatherOnTimePane). Panes that
     * still exist keep their type, zero-level setting and legend corner and arrangement.
     */
    setGrid: (grid) => changeGrid(grid),
    /** Show or hide a trace (loads it on first show). */
    setVisible: (name, on) => setVisible(name, on),
    /**
     * The pane each trace goes back to when a layout has it (see setGrid), as {name: pane}: a copy,
     * for LNB sessions (preset.js sessionFromState o.chosen).
     */
    chosenPanes: () => ({ ...chosenPane }),
    /** Kinds of the panes a smaller layout set aside ({pane: entry}, a copy), for LNB sessions. */
    panesAside: () => Object.fromEntries(Object.entries(paneKindsAside).map(([p, e]) => [p, { ...e }])),
    /**
     * Apply a saved state patch (session/preset, preset.js applySession/applyPreset): grid, panes,
     * visibility, colours, frames, view, aliases, zero levels and legend corners and arrangements
     * (kept only for panes the grid has), legend font size, the XY legends' decimation note
     * (`decimationNote`; not valid: the default), the grid dots' opacity (`gridDots`; not valid:
     * the default), pane font; then (R15 sessions) the own time
     * windows (`window`: authoritative for the notebook's non-channel traces) and last the zoom
     * traces (`zooms`: the current ones are dropped, these added; a missing frame comes from the
     * source when it loads). A session's `chosenPane` (trace -> pane) and `paneKindsAside` (pane ->
     * kind entry) are what a larger layout brings back (see setGrid). o.preset: a display preset's
     * patch, whose layout is a layout change like the Layout menu's (its paneOf, the panes now
     * moved into its grid, is no choice of panes). An open editor is closed first (its edits were
     * of the state before). Changed colours are one undo step (the scope labels follow them); the
     * rest is not undoable: the caller clears the undo timeline after a session.
     * @param {Object} patch
     * @param {{preset?: boolean}} [o]
     */
    applyState(patch, { preset = false } = {}) {
      // An open popover closes first: a legend preview it undoes must not undo the new state.
      closeEditor();
      const { alias, window: windows, zooms, fcs, fcMeta: savedFcMeta, restoreOrder, units,
        chosenPane: chosen, paneKindsAside: aside, measureTable, ...rest } = patch;
      if (fcs) {
        const functions = dependencyOrder(state.fc, state.zoom).map(({ name }) => name).reverse();
        const copies = Object.keys(state.zoom).filter((n) => zooms || fcFamily(n));
        const removed = [...copies, ...functions];
        const removedNames = new Set(removed);
        clearTraceAxes(removedNames);
        detachRemoved(annotations.list(), removed, removedNames);
        for (const n of copies) dropZoom(n);
        for (const n of functions) dropFc(n);
        syncNames();
      }
      const presetGrid = preset && isObject(rest.grid) ? rest.grid : null;
      if (preset) { delete rest.grid; delete rest.paneOf; }   // changeGrid below
      const colors = state.color;
      const paneOfBefore = state.paneOf;
      // A session's panes replace the set-aside ones (by those it set aside, when it kept them).
      if (rest.paneKind) paneKindsAside = isObject(aside) ? { ...aside } : {};
      // The pane font: an unknown name keeps the current one (pane-font.js).
      if (Object.hasOwn(rest, 'paneFont') && !isPaneFont(rest.paneFont)) delete rest.paneFont;
      if (Object.hasOwn(rest, 'paneTextbox')) rest.paneTextbox = paneTextboxOf(rest.paneTextbox) ?? DEFAULT_PANE_TEXTBOX;
      Object.assign(state, rest);
      for (const k of NAME_MAPS) if (isObject(rest[k])) state[k] = nameMap(rest[k]);
      // Panes a session set are chosen, unless only moved into its grid (choosePanes); a session
      // that kept the chosen panes sets them as they were.
      if (isObject(rest.paneOf)) chosenPane = nameMap(choosePanes(chosenPane, rest.paneOf, state.grid.rows * state.grid.cols));
      if (isObject(chosen)) {
        for (const [n, p] of Object.entries(chosen)) if (names.includes(n) && Number.isInteger(p) && p >= -1) chosenPane[n] = p;
      }
      // Changed colours (a preset's) as one undo step, so the scope labels follow them: a colour
      // change is undoable wherever it comes from (as in the trace editor); the preset's other
      // display settings are not, so undo right after a preset reverts its colours only.
      if (rest.color) setColors(rest.color, colors);
      if (isObject(alias)) {
        for (const [n, a] of Object.entries(alias)) if (typeof a === 'string') state.alias[n] = a;
      }
      // The units a session says its windows are in replace any earlier claims (checked in settleAxis):
      // those of the traces it has windows or zoom traces of, in seconds unless its units say
      // otherwise (a session saved before units, or while a trace's unit was unknown, had them in
      // seconds: a window from the timebase or Setup.lss). An entry that was not a unit (null, its
      // warning shown) claims nothing: the windows are taken to be in the trace's own unit.
      if (isObject(windows) || Array.isArray(zooms)) {
        const said = isObject(units) ? units : {};
        const of = [...Object.keys(isObject(windows) ? windows : {}), ...(Array.isArray(zooms) ? zooms.map((z) => z?.source) : [])]
          .filter((n) => typeof n === 'string' && Object.hasOwn(entryOf, n));
        const claims = of.flatMap((n) => {
          if (!Object.hasOwn(said, n)) return [[n, 's']];
          return typeof said[n] === 'string' ? [[n, said[n]]] : [];
        });
        claimedUnit = nameMap(Object.fromEntries(claims));
      }
      if (isObject(windows)) {
        for (const n of Object.keys(state.window)) if (!isZoom(n)) delete state.window[n];
        for (const [n, w] of Object.entries(windows)) {
          if (canOwnWindow(n) && names.includes(n) && w) state.window[n] = copyWindow(w);
        }
      }
      if (Array.isArray(zooms)) {
        const keep = keepFcSources(state);
        const removed = Object.keys(state.zoom).filter((n) => !keep.has(n));
        if (!rest.paneKind) clearTraceAxes(new Set(removed));
        for (const n of removed) dropZoom(n);
        const real = new Set(baseNames.map((n) => n.toLowerCase()));
        for (const spec of fcs ? [] : zooms) {
          if (Object.hasOwn(entryOf, spec?.source) && isZoomName(spec.name) &&
            !real.has(spec.name.toLowerCase()) && !isZoom(spec.name)) addZoom(spec);
        }
        syncNames();
      }
      if (fcs) {
        const functions = new Map(fcs.map((def) => [def.name, def]));
        const copies = new Map((zooms ?? []).map((z) => [z.name, z]));
        const panes = state.grid.rows * state.grid.cols;
        const firstTime = Array.from({ length: panes }, (_, p) => p).find((p) => isTimePane(state.paneKind, p));
        for (const n of restoreOrder) {
          if (functions.has(n)) {
            const def = functions.get(n);
            const source = fcSource(def.sources[0], state.zoom);
            const p = Math.max(0, Math.min(panes - 1, def.pane ?? state.paneOf[source] ?? 0));
            const pane = isTimePane(state.paneKind, p) ? p : firstTime ?? p;
            addFc(freezeRecipe(def), { ...def, pane }, savedFcMeta?.get(n));
          } else {
            const spec = copies.get(n);
            addZoom({ ...spec, source: fcSource(spec.source, state.zoom) });
          }
        }
        syncNames();
      }
      // A session saved while a trace's unit was unknown may hold its Setup.lss window (and its
      // copies'): it goes again if the unit is known by now and is not seconds; a trace with an
      // axis of its own that the session gave no window (one saved before) shows its whole record;
      // windows said to be in another unit than the trace's go (settleAxis).
      for (const n of baseNames) settleAxis(n);
      if (state.selected !== null && !names.includes(state.selected)) state.selected = null;
      keepZeroLevels();
      keepLegendSettings();
      if (gridDotsOf(state.gridDots) === null) state.gridDots = DEFAULT_GRID_DOTS; // (a preset's or session's is valid)
      usePaneFont();
      state.paneKind = keepPaneTraces(keepPaneKinds(state.paneKind, state.grid.rows * state.grid.cols, paneKindsAside),
        (n) => names.includes(n));
      paneKindsAside = keepPaneTraces(paneKindsAside, (n) => names.includes(n));
      // A session without panes (saved before pane types) keeps the current kinds: traces it moved
      // onto a last pane that is an XY or 3D pane go to a time pane.
      if (rest.grid && rest.paneOf && !rest.paneKind) {
        ({ paneOf: state.paneOf, paneKind: state.paneKind } = gatherOnTimePane(paneOfBefore, state.paneOf,
          state.paneKind, state.grid.rows * state.grid.cols));
        state.paneOf = nameMap(state.paneOf);
      }
      if (presetGrid) changeGrid(presetGrid);
      xy.clear();
      if (!preset) xyz.resetData();
      if (rest.paneTextbox) xyz.restyle();
      for (const n of names) if (state.visible[n]) load(n);
      if (isObject(measureTable)) measures.setView(measureTable);
      refreshStrip();
      schedule();
    },
    /**
     * Font of every text drawn on the panes: 'sans' (Pretendard), 'latex' (New Computer Modern)
     * or 'times' (Times New Roman, the default), see pane-font.js. setPaneFont(name) applies it
     * to all panes at once (as soon as its faces are loaded) and returns false for another name;
     * not undoable, like the legends' font size, and a change is unsaved work (o.onTraceChange).
     * Sessions and presets set it through applyState({paneFont}).
     */
    setPaneFont: (name) => setPaneFont(name),
    paneFont: () => state.paneFont,
    /** Settles once the pane font chosen last is the one drawn (its faces loaded, or they failed to). */
    paneFontReady: () => fontShown(),
    /** Open the editor for a trace (name, scale, center, label). */
    editTrace: (name) => editTrace(name),
    /**
     * Open the settings of pane p's legend (pane type, corner, arrangement, zero levels, font size,
     * decimation note).
     */
    editLegend: (p) => editLegend(p),
    /** Kind of pane p (a copy): {kind: 'yt'}, {kind: 'xy', x, y} or {kind: 'xyz', x, y, z} (panes.js). */
    paneKind: (p) => ({ ...xy.kindOf(p) }),
    /** Make pane p a time, XY or 3D pane (see paneKind; 3D axes may be 't', time). Not undoable. */
    setPaneKind: (p, entry) => setPaneType(p, entry),
    /** Open the Pane types map of the layout, anchored to `button` ("Pane types…" by the Layout menu). */
    editPaneTypes: (button) => editPaneTypes(button),
    /**
     * Opacity of the dotted division lines of the time and XY panes, in % (0: hidden, 100: the
     * default); setGridDots keeps it within 0..100 and rounds it to a step of 5, redraws every
     * pane at once and returns the value in use. Not undoable (as the legends' font size).
     */
    gridDots: () => gridDots(),
    setGridDots: (percent) => setGridDots(percent),
    setPaneTextbox(key, value) {
      if (!Object.hasOwn(DEFAULT_PANE_TEXTBOX, key) || state.paneTextbox[key] === value) return false;
      const textbox = paneTextboxOf({ ...state.paneTextbox, [key]: value });
      if (!textbox) return false;
      state.paneTextbox = textbox;
      xyz.restyle();
      schedule();
      return true;
    },
    /**
     * Cameras of the 3D panes, the session field plot3d: serialize() -> {pane: state} or null;
     * load(plot3d) after applyState(applySession(...)) (bad entries are ignored).
     */
    plot3d: { serialize: () => xyz.serialize(), load: (v) => xyz.load(v) },
    /**
     * Pane whose legend is at (x, y), CSS px in the stage (.scope-stage), or -1. A gesture on the
     * panes (e.g. a zoom-area drag) must not start there: the legend is a control.
     */
    legendAt: (x, y) => legendAt(x, y),
    /** Each pane's legend as last drawn: {x, y, w, h} in CSS px in the stage, or null. */
    legendBounds: () => legendBounds.map((b) => b && { ...b }),
    /**
     * What the zoom dialog's last OK asked for: {pane, area (zoom.js zoomArea: px and pane
     * fractions), sources, target}, or null (headless checks).
     */
    get lastZoomRequest() {
      return lastZoomRequest && JSON.parse(JSON.stringify(lastZoomRequest)); // (plain numbers and names)
    },
    /**
     * Redraw everything, e.g. after the language changed (the strip's texts are translated). An
     * open editor is closed: it was written in the previous language.
     */
    refresh() {
      closeEditor();
      announcements.refresh();
      if (glLost) lostNote.textContent = t('scope.contextLost');
      refreshStrip();
      layer.render();
      schedule();
    },
    dispose() {
      disposed = true;
      document.fonts?.removeEventListener('loadingdone', onFonts);
      document.removeEventListener('keydown', zoomEscape, true);
      closeEditor();
      strip.dispose();
      layer.dispose();
      ro.disconnect();
      stopPixelRatio();
      glCanvas.removeEventListener('webglcontextlost', contextLost);
      glCanvas.removeEventListener('webglcontextrestored', contextRestored);
      for (const stop of suggestStops) stop.abort();
      measures.dispose();
      eventActions.dispose();
      measureRunner.dispose();
      fc.cancel();
      runs.dispose();
      computeClient.dispose();
      computeHost.dispose();
      store.dispose();
      xy.clear();
      xyz.dispose();
      if (!glLost) renderer.dispose();
      container.textContent = '';
    },
  };
}
