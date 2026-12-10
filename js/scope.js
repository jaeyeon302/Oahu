// The oscilloscope view: panes laid out like the scope screen, GPU-drawn traces, per-division
// labels, and a MAUI-style descriptor strip. Wires lnb.js/layout.js/trace-store.js/plot.js/view.js.

import { createPlotRenderer, hexToRgba } from './plot.js';
import { drawTrace, formatPerDiv } from './view.js';
import { TraceStore } from './trace-store.js';
import { initialView, paneRects, headerVerticalFrame, autoVerticalFrame, reassignPanes } from './layout.js';
import { defaultColor, recoverColors } from './colors.js';
import { readEntry } from './lnb.js';
import { createAnnotations, importScopeLabels } from './annotate.js';
import { createAnnotationLayer } from './annotate-layer.js';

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

const LABEL_FONT = '12px "Pretendard Variable", "Helvetica Neue", Arial, sans-serif';

/**
 * Mount a scope view for an opened notebook.
 * @param {HTMLElement} container
 * @param {Object} o
 * @param {Blob} o.file                       the .lnb file
 * @param {import('./types.js').LnbDocument} o.doc
 * @param {import('./types.js').LssSetup|null} o.lss
 * @param {Object<string,string>} [o.colors]  recovered colours by trace name
 * @param {(key:string, vars?:Object) => string} [o.t]  i18n
 * @param {(msg:string) => void} [o.onStatus]
 * @returns {{setGrid:(g:{rows:number,cols:number})=>void, render:()=>void, dispose:()=>void,
 *            state:Object, renderer:Object}}
 */
export function createScopeView(container, o) {
  const t = o.t ?? ((k, v) => (v ? `${k} ${JSON.stringify(v)}` : k));
  container.classList.add('scope');
  container.innerHTML = `
    <div class="scope-stage"><canvas class="scope-gl"></canvas><canvas class="scope-overlay"></canvas></div>
    <div class="scope-descriptors" role="list"></div>`;
  const glCanvas = container.querySelector('.scope-gl');
  const overlay = container.querySelector('.scope-overlay');
  const strip = container.querySelector('.scope-descriptors');
  const ctx = overlay.getContext('2d');
  const renderer = createPlotRenderer(glCanvas);
  if (!renderer) throw new Error('WebGL2 unavailable');

  const names = o.doc.traces.map((e) => e.filename.replace(/\.trc$/i, ''));
  const entryOf = Object.fromEntries(o.doc.traces.map((e) => [e.filename.replace(/\.trc$/i, ''), e]));
  const iv = initialView(o.lss, names);
  const state = {
    grid: iv.grid,
    paneOf: { ...iv.paneOf },
    visible: { ...iv.visible },
    labels: iv.labels,
    color: Object.fromEntries(names.map((n) => [n, o.colors?.[n] ?? defaultColor(n)])),
    frame: {},              // name -> {center, perDiv}
    data: {},               // name -> TraceData once loaded
    progress: {},           // name -> 0..1 while loading
    view: iv.time ? { tStart: iv.time.tStart, tEnd: iv.time.tEnd } : null,
    homeView: null,
    selected: null,
  };

  const store = new TraceStore(o.file, { onUpdate: () => schedule() });

  // Annotations (arrows, text, division labels...). The scope's own trace labels
  // (Setup.lss LabelsText/LabelsPosition) arrive as editable "scopelabel" annotations.
  const annotations = createAnnotations(o.lss ? importScopeLabels(o.lss, state.paneOf, state.color) : []);
  const layer = createAnnotationLayer(container.querySelector('.scope-stage'), {
    annotations,
    getPanes: paneInfos,
    valueAt,
    t,
    onChange: () => o.onAnnotationsChange?.(),
  });

  /** Panes as the annotation layer sees them (CSS px inside the stage). */
  function paneInfos() {
    return rects().map((rect, index) => {
      const traces = {};
      for (const n of names) {
        if (!state.visible[n] || state.paneOf[n] !== index || !state.frame[n]) continue;
        traces[n] = { ...state.frame[n], unit: state.data[n]?.vUnit || '', color: state.color[n] };
      }
      return { index, rect, view: state.view ?? { tStart: 0, tEnd: 1 }, traces };
    });
  }

  /** Physical value of a trace at time t (leader lines and snapping); null outside the record. */
  function valueAt(name, time) {
    const d = state.data[name];
    if (!d) return null;
    const i = Math.round((time - d.t0) / d.dt);
    if (!(i >= 0 && i < d.count)) return null;
    const raw = d.rawRange(i, i + 1);
    if (raw) return d.gain * raw[0] - d.offset;
    // Raw not resident: middle of the finest kept min/max block.
    for (let k = 1; k <= d.pyramid.levelCount; k++) {
      const lv = d.pyramid.levels[k];
      if (!lv) continue;
      const p = Math.floor(i / d.pyramid.factor ** k);
      return d.gain * (lv[2 * p] + lv[2 * p + 1]) / 2 - d.offset;
    }
    return null;
  }

  // Load displayed traces first (channels before math, as listed), then nothing else until asked.
  async function load(name) {
    if (state.data[name] || state.progress[name] !== undefined) return;
    state.progress[name] = 0;
    renderStrip();
    try {
      const e = entryOf[name];
      const d = await store.load({ offset: e.offset, size: e.size }, name, (done, total) => {
        state.progress[name] = done / total;
        schedule();
      });
      state.data[name] = d;
      state.frame[name] = iv.channelFrame[name] ?? headerVerticalFrame(d.header) ?? topLevelFrame(d);
      if (!state.view) {
        state.view = { tStart: d.t0, tEnd: d.t0 + d.count * d.dt };
      }
      state.homeView ??= { ...state.view };
    } catch (err) {
      o.onStatus?.(t('scope.loadError', { name, message: err.message }));
    } finally {
      delete state.progress[name];
      renderStrip();
      schedule();
    }
  }

  function topLevelFrame(d) {
    const top = d.pyramid.levels[d.pyramid.levelCount];
    let mn = 32767, mx = -32768;
    for (let i = 0; i < top.length; i += 2) { if (top[i] < mn) mn = top[i]; if (top[i + 1] > mx) mx = top[i + 1]; }
    return autoVerticalFrame(d.gain, d.offset, mn, mx);
  }

  // ---- rendering ----------------------------------------------------------------------------
  let pending = false;
  function schedule() {
    if (!pending) { pending = true; requestAnimationFrame(() => render()); }
  }

  function rects() {
    return paneRects(state.grid, glCanvas.clientWidth, glCanvas.clientHeight, { gap: 8, labelHeight: 18 });
  }

  function render(pixelRatio) {
    pending = false;
    renderer.resize(pixelRatio);
    if (overlay.width !== glCanvas.width || overlay.height !== glCanvas.height) {
      overlay.width = glCanvas.width;
      overlay.height = glCanvas.height;
    }
    renderer.clear();
    const rs = rects();
    const dpr = renderer.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    ctx.font = LABEL_FONT;
    ctx.textBaseline = 'alphabetic';
    rs.forEach((r, p) => {
      renderer.drawGrid(r);
      const inPane = names.filter((n) => state.visible[n] && state.paneOf[n] === p);
      for (const n of inPane) {
        const d = state.data[n];
        if (d && state.view) drawTrace(renderer, r, d, state.view, state.frame[n], hexToRgba(state.color[n]));
      }
      drawPaneLabels(r, inPane);
    });
    layer.render();
  }

  function drawPaneLabels(r, inPane) {
    let x = r.x;
    const y = r.y + r.h + 14;
    if (state.view) {
      ctx.fillStyle = '#212121';
      const tdiv = formatPerDiv((state.view.tEnd - state.view.tStart) / 10, 'S');
      ctx.fillText(tdiv, x, y);
      x += ctx.measureText(tdiv).width + 16;
    }
    for (const n of inPane) {
      ctx.fillStyle = state.color[n];
      const f = state.frame[n];
      const p = state.progress[n];
      const text = p !== undefined ? `${n} ${Math.round(p * 100)}%`
        : f ? `${n} ${formatPerDiv(f.perDiv, state.data[n]?.vUnit || '')}` : n;
      ctx.fillText(text, x, y);
      x += ctx.measureText(text).width + 14;
    }
  }

  // ---- descriptor strip (DOM) -------------------------------------------------------------
  function renderStrip() {
    strip.textContent = '';
    for (const n of names) {
      if (!state.visible[n]) continue;
      const box = document.createElement('button');
      box.type = 'button';
      box.className = 'descriptor' + (state.selected === n ? ' is-selected' : '');
      box.setAttribute('role', 'listitem');
      const head = document.createElement('span');
      head.className = 'descriptor-head';
      head.style.background = state.color[n];
      head.textContent = n;
      const sub = document.createElement('span');
      sub.className = 'descriptor-sub';
      sub.textContent = state.labels[n] ?? '';
      head.append(sub);
      const body = document.createElement('span');
      body.className = 'descriptor-body';
      const f = state.frame[n];
      const d = state.data[n];
      const p = state.progress[n];
      body.textContent = p !== undefined ? `${Math.round(p * 100)}%`
        : f && d ? formatPerDiv(f.perDiv, d.vUnit || '') : '';
      box.append(head, body);
      box.addEventListener('click', () => { state.selected = state.selected === n ? null : n; renderStrip(); });
      strip.append(box);
    }
  }

  // ---- interaction --------------------------------------------------------------------------
  function paneAt(x, y) {
    return rects().findIndex((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
  }

  overlay.addEventListener('wheel', (e) => {
    if (!state.view) return;
    e.preventDefault();
    const rs = rects();
    const p = paneAt(e.offsetX, e.offsetY);
    const r = rs[p >= 0 ? p : 0];
    const f = Math.min(1, Math.max(0, (e.offsetX - r.x) / r.w));
    const span = state.view.tEnd - state.view.tStart;
    if (e.shiftKey) {
      // Shift + wheel: vertical scale of the selected trace, or of every trace in the pane under the
      // cursor. macOS (Safari in particular) turns Shift + vertical wheel into a horizontal scroll,
      // so the amount may arrive in deltaX instead of deltaY.
      const delta = e.deltaY || e.deltaX;
      const names = state.selected && state.frame[state.selected]
        ? [state.selected]
        : Object.keys(state.frame).filter((n) => state.visible[n] && state.paneOf[n] === (p >= 0 ? p : 0));
      for (const n of names) {
        const fr = state.frame[n];
        state.frame[n] = { ...fr, perDiv: fr.perDiv * Math.exp(delta * 0.002) };
      }
      renderStrip();
    } else {
      const tc = state.view.tStart + f * span;
      const ns = Math.max(1e-12, span * Math.exp(e.deltaY * 0.002));
      state.view = { tStart: tc - f * ns, tEnd: tc + (1 - f) * ns };
    }
    schedule();
  }, { passive: false });

  let drag = null;
  overlay.addEventListener('pointerdown', (e) => {
    if (!state.view) return;
    const r = rects()[Math.max(0, paneAt(e.offsetX, e.offsetY))];
    drag = { x: e.clientX, v: { ...state.view }, w: r.w };
    overlay.setPointerCapture(e.pointerId);
  });
  overlay.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dt = ((e.clientX - drag.x) / drag.w) * (drag.v.tEnd - drag.v.tStart);
    state.view = { tStart: drag.v.tStart - dt, tEnd: drag.v.tEnd - dt };
    schedule();
  });
  overlay.addEventListener('pointerup', () => { drag = null; });
  overlay.addEventListener('dblclick', () => { if (state.homeView) { state.view = { ...state.homeView }; schedule(); } });

  const ro = new ResizeObserver(() => schedule());
  ro.observe(container);

  renderStrip();
  schedule();
  for (const n of names) if (state.visible[n]) load(n);

  /**
   * Render the panes at `scale` device pixels per CSS pixel and return one 2D canvas holding the
   * GPU image and the label overlay (for PNG export). The WebGL buffer is read in the same task
   * as the draw, so preserveDrawingBuffer is not needed.
   */
  async function exportCanvas(scale = 2) {
    render(scale);
    const out = document.createElement('canvas');
    out.width = glCanvas.width;
    out.height = glCanvas.height;
    const g = out.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(glCanvas, 0, 0);    // same task as the draw: no preserveDrawingBuffer needed
    g.drawImage(overlay, 0, 0);
    render();                       // back to the screen resolution
    await layer.drawToCanvas(g, scale);
    return out;
  }

  return {
    state,
    renderer,
    /** The scope's own grid from Setup.lss (GridMode), for "Original" in the layout menu. */
    initialGrid: iv.grid,
    annotations,
    /** Annotation tool: 'select' | 'arrow' | 'rect' | 'text' | 'divlabel'. */
    setTool: (tool) => layer.setTool(tool),
    getTool: () => layer.getTool(),
    render: () => render(),
    exportCanvas,
    /** Change the pane grid; traces on panes that disappear move to the last pane. */
    setGrid(grid) {
      state.grid = grid;
      state.paneOf = reassignPanes(state.paneOf, grid.rows * grid.cols);
      schedule();
    },
    /** Show or hide a trace (loads it on first show). */
    setVisible(name, on) {
      state.visible[name] = on;
      if (on) load(name);
      renderStrip();
      schedule();
    },
    dispose() {
      layer.dispose();
      ro.disconnect();
      store.dispose();
      renderer.dispose();
      container.textContent = '';
    },
  };
}
