// XY panes of the scope view (plan 2-3, 4-5): a pane whose kind (panes.js) is 'xy' plots trace Y
// against trace X instead of time traces. This module keeps the scope's side small: it pairs the
// samples (align.js xyPairs: equal time axes pair sample for sample, otherwise Y is interpolated at
// X's instants inside the range both records cover), draws them on the shared renderer
// (xyview.js drawXY, in the Y trace's colour, on the 10 x 8 grid the scope draws first), gives the
// legend its lines (time/div, a line per axis, the approximate / no-overlap notes), draws the axis
// slots descriptors are dropped on and the read-out of the point under the pointer, and builds the
// "Pane type" section of the legend settings.
//
// Time window: the X trace's (its own window, else the global view). X is the master whose sample
// instants are plotted, and its window is what the wheel and pan change in the pane; alignedSeries
// clips it to the range both traces cover. Traces whose horizontal units differ (a time trace and
// an FFT in Hz) have no common range: nothing is plotted and the legend says so. Scale: the traces' frames (perDiv and center of X across
// the 10 horizontal divisions, of Y across the 8 vertical ones).
// The X and Y traces are drawn whether or not they are on in the time panes, and loaded on demand
// (once per trace until the pane's entry changes: a trace that cannot be read is named in the
// legend, not retried every frame). Above XY_MAX_POINTS pairs every stride-th X sample is kept and
// the legend says so (unless that note is turned off: o.decimationNote, a legend setting of all
// panes); entry.mode 'points' draws dots instead of a line (no chords between the
// kept samples). The curve takes the Y trace's line width and mode (line-style.js lineStyleOf):
// dots when the trace is drawn as dots or the pane's entry.mode is 'points'. A sequence trace on
// an axis gives its first segment only (align.js), and the legend says so.

import { planAlignedSeries, xyPairs } from './align.js';
import { drawFcXY, drawXY, axisLegendLines, xyCaption, readoutBox, firstSegmentNote, horizontalAxisName } from './xyview.js';
import { fcAxisNotes, paneReadBytes, paneTileKey, reservePaneSamples } from './fc-pane.js';
import { formatPerDiv } from './view.js';
import { axisNames, horizontalUnit, sameAxis } from './zoom.js';
import { UNIT_SPACE } from './format.js';
import {
  fillAxes,
  PANE_KINDS, SELECTABLE_PANE_KINDS, PANE_AXES, TIME_AXIS, paneKindOf, xySlots, slotAt, nearestPoint, xyToPane, formatValue,
  defaultXYAxes, defaultXYZAxes, createLoadGate,
} from './panes.js';
import { hexToRgba } from './plot.js';
import { lineStyleOf, dotSize } from './line-style.js';
import { drawText, drawTextboxFrame } from './textbox.js';
import { paneTextOutline } from './display-options.js';

/** Most XY pairs drawn per pane (X samples are decimated above this). */
export const XY_MAX_POINTS = 262144;
const DROP = '#178BE9';      // drop-target blue, as the pane outline while a box is dragged
const MUTED = '#707070';

/**
 * @param {Object} o
 * @param {Object} o.renderer                  plot.js renderer (read on every draw: the scope builds
 *        a new one when a lost WebGL context is restored)
 * @param {CanvasRenderingContext2D} o.ctx     the overlay (CSS px transform set by the scope)
 * @param {Object} o.state                     scope state (paneKind, frame, color, progress)
 * @param {(n:string) => Object|undefined} o.traceData   loaded TraceData of a trace
 * @param {(n:string) => (number|undefined)} [o.progressOf]  loading progress of a trace (a zoom
 *        trace: its source's); default state.progress[n]
 * @param {(n:string) => ({tStart:number,tEnd:number}|null)} o.windowOf
 * @param {(n:string) => (string|undefined)} [o.unitOf]  horizontal unit of a trace's samples
 *        (TRC HORUNIT; undefined while unknown): the legend's time/div is in it
 * @param {(n:string) => string} o.displayName  signal name (may hold $..$)
 * @param {(n:string) => boolean} [o.isZoom]    a zoom trace (two traces with one signal name: zoom.js axisNames)
 * @param {(n:string) => void} o.load           start loading a trace (no-op when loading/loaded)
 * @param {() => string[]} o.names              every trace name
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {(size:number) => string} o.font      overlay font of a size
 * @param {() => boolean} [o.decimationNote]    whether the legend notes a decimated curve (default:
 *        it does)
 * @param {(p:number) => ({x:number,y:number,w:number,h:number}|null)} [o.legendBox]  pane p's legend
 *        as last drawn (CSS px, like the pane rects), null when none: the axis slots keep clear of it
 */
export function createXYPanes(o) {
  const { ctx, state } = o;
  const cache = new Map();   // pane -> {dx, dy, tStart, tEnd, pair}
  let hover = null;          // {pane, index}
  const gate = createLoadGate((n) => o.load(n));
  // Loading progress of a trace (a zoom trace: its source's), undefined when it is not loading.
  const progressOf = o.progressOf ?? ((n) => state.progress?.[n]);

  const kindOf = (p) => paneKindOf(state.paneKind, p);
  const isXY = (p) => kindOf(p).kind === 'xy';
  const known = (n) => typeof n === 'string' && o.names().includes(n);

  /** X and Y names of an XY pane (null when unassigned or not a trace of the notebook). */
  function axes(p) {
    const e = kindOf(p);
    return { x: known(e.x) ? e.x : null, y: known(e.y) ? e.y : null };
  }

  /** X and Y of pane p have different horizontal units (seconds and Hz): no common range. */
  function mixedUnits(p) {
    const { x, y } = axes(p);
    return Boolean(x && y) && !sameAxis([o.unitOf?.(x), o.unitOf?.(y)]);
  }

  function discard(p) {
    o.budget?.release(cache.get(p)?.token);
    cache.delete(p);
    if (hover?.pane === p) hover = null;
  }

  /** The pane's pairs for this frame, or null while the axes have no drawable data. */
  function pairsOf(p) {
    const { x, y } = axes(p);
    const entry = kindOf(p);
    const rx = o.axisRevision?.(x) ?? 0, ry = o.axisRevision?.(y) ?? 0;
    const dx = x && o.traceData(x), dy = y && o.traceData(y);
    if (x) gate.need(p, entry, x, Boolean(dx), rx);
    if (y) gate.need(p, entry, y, Boolean(dy), ry);
    const w = x && o.windowOf(x);
    if (!dx || !dy || !w || mixedUnits(p)) { discard(p); return null; }
    const isFc = Boolean(o.fcAxisStatus?.(x) || o.fcAxisStatus?.(y));
    const key = JSON.stringify([x, y, rx, ry, o.unitOf?.(x), o.unitOf?.(y), w.tStart, w.tEnd]);
    const hit = cache.get(p);
    if (hit?.key === key && hit.dx === dx && hit.dy === dy) {
      if (hit.memory && hit.available === o.budget?.available) return null;
      const room = !isFc || !o.budget || 48 * (hit.pair?.xs.length ?? 0) <= o.budget.available;
      if (room && hit.pair && (!hit.pair.approximate || (isFc && hit.tiles === paneTileKey(hit.plan)))) return hit.pair;
    }
    discard(p);
    let held, work;
    try {
      if (isFc) {
        held = reservePaneSamples(o.budget, (cap) => planAlignedSeries(dx, [dy], w, cap), XY_MAX_POINTS,
          (plan) => 72 * plan.count + Math.max(paneReadBytes(plan) - 48 * plan.count, 0), 1);
        if (!held) {
          cache.set(p, { dx, dy, key, memory: true, available: o.budget?.available });
          return null;
        }
      }
      const plan = held?.plan;
      const pair = xyPairs(dx, dy, w, XY_MAX_POINTS, { plan });
      if (held?.token) {
        o.budget.release(held.token);
        work = o.budget.reserve(24 * plan.count);
      }
      cache.set(p, { dx, dy, key, pair, plan, tiles: paneTileKey(plan), token: work, isFc });
      return pair;
    } catch {
      o.budget?.release(held?.token);
      o.budget?.release(work);
      return null;
    }
  }

  /** Draw the XY curve of pane p (the grid is drawn by the scope). */
  function draw(p, rect) {
    const pair = pairsOf(p);
    const { x, y } = axes(p);
    const fx = x && state.frame[x], fy = y && state.frame[y];
    if (!pair || !fx || !fy) return;
    // As the Y trace is drawn in the time panes (line-style.js): its width, and dots when it is
    // drawn as dots or the pane's "Draw dots" is on (the trace's dot size, 2 px at width 1).
    const style = lineStyleOf(state, y);
    const dots = kindOf(p).mode === 'points' || style.mode === 'dots' ? dotSize(style.width) : 0;
    const hit = cache.get(p);
    const drawPair = hit.isFc ? drawFcXY : drawXY;
    const scratch = 48 * pair.xs.length;
    if (hit.isFc && o.budget && scratch > o.budget.available) {
      hit.drawRefused = true;
      return;
    }
    const token = hit.isFc && pair.xs.length ? o.budget?.reserve(scratch) : null;
    try {
      hit.drawRefused = false;
      drawPair(o.renderer, rect, pair, fx, fy, hexToRgba(state.color[y] ?? '#212121'), { dots, style });
    } finally {
      o.budget?.release(token);
    }
  }

  /**
   * Legend lines of an XY pane: [{text, color, math, tail?}] (math: may hold $..$). The X window's
   * time/div, "X <name> <scale>/div" and "Y ..." each in its trace's colour (`compact`: both on one
   * line in the Y colour, where a line each does not fit), and a note when the pairs are
   * approximate or empty.
   */
  function legend(p, compact = false) {
    const { x, y } = axes(p);
    if (!x || !y) return [{ text: o.t('xy.unassigned'), color: MUTED, math: false }];
    const lines = [];
    const w = o.windowOf(x);
    // In the X trace's horizontal unit, as a time pane's legend (an FFT: Hz).
    if (w) lines.push({ text: formatPerDiv((w.tEnd - w.tStart) / 10, horizontalUnit(o.unitOf?.(x))), color: '#212121', math: false });
    const fx = state.frame[x], fy = state.frame[y];
    if (fx && fy) {
      // Two traces with one signal name each show their trace name too, as in a time legend.
      const shown = axisNames([x, y], o.displayName, o.isZoom);
      const axis = (a, n, f) => ({
        axis: a, name: shown.get(n), perDiv: f.perDiv, unit: o.traceData(n)?.vUnit || '',
        color: state.color[n] ?? '#212121',
      });
      const ax = [axis('x', x, fx), axis('y', y, fy)];
      if (compact) lines.push({ text: xyCaption(o.t, ...ax), color: ax[1].color, math: true });
      else lines.push(...axisLegendLines(o.t, ax));
    }
    const note = (text) => lines.push({ text, color: MUTED, math: false });
    for (const text of fcAxisNotes([x, y], o.fcAxisStatus, o.t, o.traceData)) note(text);
    const failed = [x, y].find((n) => !o.fcAxisStatus?.(n) && gate.failed(p, kindOf(p), n, Boolean(o.traceData(n)), progressOf(n) !== undefined));
    if (failed) { note(o.t('xy.loadFailed', { name: failed })); return lines; }
    if (mixedUnits(p)) { note(o.t('xy.noCommonAxis')); return lines; }
    for (const n of new Set([x, y])) {
      const seq = firstSegmentNote(o.t, n, o.traceData(n));
      if (seq) note(seq);
    }
    const hit = cache.get(p);
    const pair = hit?.pair;
    if (hit?.memory || hit?.drawRefused) note(o.t('xy.fcMemory'));
    else if (pair && pair.xs.length === 0) note(o.t(horizontalUnit(o.unitOf?.(x)) === 's'
      ? 'xy.noOverlap' : 'xy.noHorizontalOverlap'));
    else if (pair?.approximate) note(o.t('xy.approximate'));
    // Every stride-th X sample only: a line joins samples far apart in time (dots do not). The
    // note can be turned off (the legend settings), e.g. for an image.
    if (pair?.stride > 1 && pair.xs.length && o.decimationNote?.() !== false) {
      note(o.t('xy.decimated', { n: pair.stride }));
    }
    return lines;
  }

  /**
   * Overlay of pane p after its legend: the axis slots (while a descriptor is dragged, or for an
   * axis without a trace unless `exporting`) and the read-out of the hovered point.
   * @param {Object} v
   * @param {boolean} v.dragging    a descriptor box is being dragged
   * @param {'x'|'y'|null} v.hot    slot under the dragged box in this pane
   * @param {boolean} v.exporting   drawing the PNG: no hints, no read-out
   * @param {number} v.size         legend font size (px)
   */
  function drawOverlay(p, rect, v) {
    const { x, y } = axes(p);
    const names = { x, y };
    const slots = xySlots(rect, o.legendBox?.(p) ?? null);
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    ctx.font = o.font(Math.min(v.size, 12));
    ctx.textBaseline = 'middle';
    for (const axis of ['x', 'y']) {
      if (!v.dragging && (names[axis] || v.exporting)) continue;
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
      const label = names[axis]
        ? o.t('xy.slot', { axis: axis.toUpperCase(), name: names[axis] })
        : o.t('xy.slotEmpty', { axis: axis.toUpperCase() });
      ctx.fillStyle = names[axis] ? (state.color[names[axis]] ?? '#212121') : MUTED;
      ctx.fillText(fit(label, b.w - 8), b.x + 4, b.y + b.h / 2);
    }
    if (!v.exporting && hover?.pane === p) drawReadout(p, rect, v.size);
    ctx.restore();
  }

  function fit(text, max) {
    if (ctx.measureText(text).width <= max) return text;
    const chars = Array.from(text);
    while (chars.length && ctx.measureText(`${chars.join('')}…`).width > max) chars.pop();
    return chars.length ? `${chars.join('')}…` : '';
  }

  function drawReadout(p, rect, size) {
    const pair = cache.get(p)?.pair;
    const { x, y } = axes(p);
    const fx = x && state.frame[x], fy = y && state.frame[y];
    if (!pair || cache.get(p)?.drawRefused || !fx || !fy || !(hover.index < pair.xs.length)) return;
    const i = hover.index;
    const { px, py } = xyToPane(rect, fx, fy, pair.xs[i], pair.ys[i]);
    ctx.strokeStyle = '#212121';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(px, py, 3.5, 0, 2 * Math.PI);
    ctx.stroke();
    const unit = (n) => o.traceData(n)?.vUnit || '';
    const values = {
      x: formatValue(pair.xs[i], unit(x), UNIT_SPACE), y: formatValue(pair.ys[i], unit(y), UNIT_SPACE),
      // X's horizontal axis: t, or f for an FFT (in Hz).
      axis: horizontalAxisName(o.t, o.unitOf?.(x), { symbol: true }),
      t: formatValue(pair.t[i], horizontalUnit(o.unitOf?.(x)), UNIT_SPACE),
    };
    const fs = Math.min(size, 12);
    ctx.font = o.font(fs);
    // One line, or in a pane too narrow for it one value per line (each cut to the pane at most).
    const one = o.t('xy.readout', values);
    const lines = ctx.measureText(one).width + 8 <= rect.w ? [one]
      : o.t('xy.readoutLines', values).split('\n').map((line) => fit(line, rect.w - 8));
    const w = Math.max(...lines.map((line) => ctx.measureText(line).width)) + 8;
    const step = fs + 3;
    const h = lines.length * step + 5;
    // Beside the point, inside the pane (left of it at the right edge).
    const { x: bx, y: by } = readoutBox(rect, px, py, w, h);
    const textbox = state.paneTextbox ?? { border: true, background: true };
    drawTextboxFrame(ctx, textbox, bx, by, w, h, '#E6E6E6', 0.85);
    ctx.fillStyle = '#212121';
    ctx.textBaseline = 'middle';
    lines.forEach((line, k) => drawText(ctx, line, bx + 4, by + 2.5 + (k + 0.5) * step, paneTextOutline(textbox)));
  }

  /**
   * Pointer at (px, py) over pane p (-1: none): the nearest drawn point becomes the read-out.
   * @returns {boolean} the read-out changed (redraw)
   */
  function hoverAt(p, rect, px, py) {
    let next = null;
    if (p >= 0 && rect && isXY(p)) {
      const pair = cache.get(p)?.pair;
      const { x, y } = axes(p);
      const fx = x && state.frame[x], fy = y && state.frame[y];
      const i = pair && !cache.get(p)?.drawRefused && fx && fy ? nearestPoint(pair, rect, fx, fy, px, py) : -1;
      if (i >= 0) next = { pane: p, index: i };
    }
    const changed = (hover?.pane ?? -1) !== (next?.pane ?? -1) || (hover?.index ?? -1) !== (next?.index ?? -1);
    hover = next;
    return changed;
  }

  return {
    kindOf,
    isXY,
    axes,
    draw,
    legend,
    drawOverlay,
    hoverAt,
    /** Axis slot of XY pane p at (px, py), or null. */
    slotAt: (p, rect, px, py) => (isXY(p) ? slotAt(rect, px, py, 'xy', o.legendBox?.(p) ?? null) : null),
    /** Traces whose time window an XY pane shows and its wheel/pan/double-click change: [X]. */
    windowTraces: (p) => { const { x } = axes(p); return x ? [x] : []; },
    /** Forget cached pairs and load requests (traces or panes changed). */
    clear: () => { for (const p of cache.keys()) discard(p); gate.reset(); },
  };
}

/**
 * "Pane type" section of a pane's legend settings: Time / XY / 3D, the X and Y traces of an XY
 * pane and whether it draws dots, the X, Y and Z of a 3D pane (a trace or Time; time on one axis
 * at most). openLegendEditor
 * places `element` at the top of its form and reports value() with its Apply. The zero-level
 * option of the form is hidden while the pane is not a time pane (XY and 3D have no zero levels).
 * o.compact: one cell of the Layout's "Pane types" map (openPaneTypesEditor) instead, named after
 * its pane, with a list for the kind and no "Draw dots" (an XY pane keeps how it draws); the axes,
 * their defaults and the Time rule are the same.
 * @param {Document} doc
 * @param {Object} o
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {number} o.pane
 * @param {{kind:string, x?:string|null, y?:string|null, z?:string|null}} o.entry   the pane's kind now
 * @param {{name:string, text:string}[]} o.traces       choices for the axes
 * @param {string[]} o.candidates                         traces for the defaults, best first
 *        (an axis left empty takes defaultXYAxes / defaultXYZAxes when the kind is chosen, or a
 *        trace no other axis has: panes.js fillAxes)
 * @param {boolean} [o.compact]
 * @returns {{element: HTMLElement, value: () => {kind:string, x?:string|null, y?:string|null, z?:string|null, mode?:'points'}}}
 */
export function paneTypeSection(doc, o) {
  const id = `pane-type${o.compact ? 's' : ''}-${o.pane}`;
  const el = doc.createElement('fieldset');
  el.className = o.compact ? 'pane-type pane-type-cell' : 'pane-type';
  const kinds = o.compact
    ? `<select id="${id}-kind" name="paneKind">${PANE_KINDS.map((k) => `<option value="${k}"></option>`).join('')}</select>`
    : `<div class="legend-arrangement-row">${PANE_KINDS.map((k) => `
      <label class="legend-arrangement pane-kind" data-kind="${k}"><input type="radio" name="paneKind" value="${k}"><span></span></label>`).join('')}
    </div>`;
  el.innerHTML = `
    <legend data-k="pane.type"></legend>
    ${kinds}
    <div class="pane-axes">${PANE_AXES.xyz.map((axis) => `
      <label for="${id}-${axis}" data-axis="${axis}"><span>${axis.toUpperCase()}</span><select id="${id}-${axis}" name="pane-${axis}"></select></label>`).join('')}
    </div>
    ${o.compact ? '' : '<label class="trace-editor-check pane-dots"><input name="paneDots" type="checkbox"><span></span></label>'}`;
  const legend = el.querySelector('legend');
  if (o.compact) {
    legend.removeAttribute('data-k');
    legend.textContent = o.t('zoom.pane', { pane: o.pane + 1 });
  } else legend.textContent = o.t('pane.type');
  const dots = el.querySelector('input[name="paneDots"]');   // null in a compact cell
  if (dots) {
    dots.nextElementSibling.textContent = o.t('xy.points');
    dots.checked = o.entry.kind === 'xy' && o.entry.mode === 'points';
  }
  const kindList = el.querySelector('select[name="paneKind"]');   // a compact cell's
  if (kindList) {
    kindList.setAttribute('aria-label', o.t('pane.type'));
    for (const option of kindList.options) {
      option.textContent = o.t(`pane.kind.${option.value}`);
      option.disabled = !SELECTABLE_PANE_KINDS.includes(option.value);
    }
  }
  for (const label of el.querySelectorAll('.pane-kind')) {
    const k = label.dataset.kind;
    label.querySelector('span').textContent = o.t(`pane.kind.${k}`);
    if (!SELECTABLE_PANE_KINDS.includes(k)) {
      label.querySelector('input').disabled = true;
      label.classList.add('disabled');
    }
  }
  const defaults = { xy: defaultXYAxes(o.candidates ?? []), xyz: defaultXYZAxes(o.candidates ?? []) };
  const selects = {};
  const timeOptions = {};   // the "Time" choice of each select, present while 3D is chosen
  for (const axis of PANE_AXES.xyz) {
    const select = el.querySelector(`select[name="pane-${axis}"]`);
    select.setAttribute('aria-label', o.t('pane.axis', { axis: axis.toUpperCase() }));
    const none = doc.createElement('option');
    none.value = '';
    none.textContent = o.t('pane.none');
    select.append(none);
    for (const tr of o.traces) {
      const option = doc.createElement('option');
      option.value = tr.name;
      option.textContent = tr.text;
      select.append(option);
    }
    const time = doc.createElement('option');
    time.value = TIME_AXIS;
    time.textContent = o.t('xyz.time');
    timeOptions[axis] = time;
    selects[axis] = select;
  }
  const axesRow = el.querySelector('.pane-axes');
  const zRow = axesRow.querySelector('[data-axis="z"]');
  const current = () => (kindList ? kindList.value : el.querySelector('input[name="paneKind"]:checked')?.value) ?? 'yt';
  /** Rows and the Time choices for kind k. */
  const showAxes = (k) => {
    axesRow.hidden = k === 'yt';
    zRow.hidden = k !== 'xyz';
    if (dots) dots.closest('label').hidden = k !== 'xy';   // a 3D pane has its own Dots button
    for (const axis of PANE_AXES.xyz) {
      const select = selects[axis], time = timeOptions[axis];
      if (k === 'xyz' && !time.parentNode) select.insertBefore(time, select.options[1] ?? null);
      if (k !== 'xyz' && time.parentNode) {
        if (select.value === TIME_AXIS) select.value = '';
        time.remove();
      }
    }
  };
  const kind = SELECTABLE_PANE_KINDS.includes(o.entry.kind) ? o.entry.kind : 'yt';
  if (kindList) kindList.value = kind;
  else el.querySelector(`input[name="paneKind"][value="${kind}"]`).checked = true;
  showAxes(kind);
  for (const axis of PANE_AXES[kind]) {
    const v = o.entry[axis];
    selects[axis].value = [...selects[axis].options].some((op) => op.value === v) ? v : '';
  }
  let shown = kind; // the kind whose axes are on show
  /** fill: the kind was just chosen, so its empty axes take the defaults (not when the settings
   * open on a pane of that kind: an axis left empty, or emptied by a deleted zoom trace, stays so). */
  const sync = (fill = false) => {
    const k = current();
    const before = shown;
    shown = k;
    showAxes(k);
    // XY and 3D panes have no zero levels: hide that option of the legend settings meanwhile.
    const zero = el.closest('form')?.querySelector('input[name="zeroLevels"]')?.closest('label');
    if (zero) zero.hidden = k !== 'yt';
    if (fill && k !== 'yt') {
      // Each empty axis: its default, else a trace no other axis has (panes.js fillAxes); an axis
      // that was hidden (Z while the pane was XY) keeps its old trace only when no axis has it.
      const chosen = Object.fromEntries(PANE_AXES[k].map((axis) => [axis, selects[axis].value]));
      const hidden = PANE_AXES[k].filter((axis) => !PANE_AXES[before]?.includes(axis));
      const filled = fillAxes(k, chosen, defaults[k], o.candidates ?? [], hidden);
      for (const axis of PANE_AXES[k]) selects[axis].value = filled[axis] ?? '';
    }
  };
  el.addEventListener('change', (e) => {
    if (e.target.name === 'paneKind') sync(true);
    // Time on one axis only: choosing it for one clears it on the others.
    else if (e.target.value === TIME_AXIS) {
      for (const axis of PANE_AXES.xyz) if (selects[axis] !== e.target && selects[axis].value === TIME_AXIS) selects[axis].value = '';
    }
  });
  // The form is attached after this returns: sync once it is.
  queueMicrotask(() => sync());
  return {
    element: el,
    value: () => {
      const k = current();
      const out = { kind: k };
      for (const axis of PANE_AXES[k] ?? []) out[axis] = selects[axis].value || null;
      // A compact cell has no "Draw dots": an XY pane that stays XY keeps how it draws.
      if (k === 'xy' && (dots ? dots.checked : o.entry.kind === 'xy' && o.entry.mode === 'points')) out.mode = 'points';
      if (k === 'xyz' && o.entry.kind === 'xyz' && o.entry.range === 'all') out.range = 'all';   // the 3D toolbar's
      return out;
    },
  };
}
