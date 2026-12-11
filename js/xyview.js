// XY (Lissajous) pane drawing on the shared WebGL2 renderer of plot.js, which is used unchanged.
//
// plot.js draws a polyline from (normalised x, int16 code) pairs and computes
// value = gain*code - offset in the shader. XY points are physical values on both axes, so each
// point is converted on the CPU, in double, to divisions from the frames' centres (subtracting the
// centre first keeps float32/int16 precision independent of large offsets). x is handed over
// normalised across the 10 divisions; y is quantised to Y_CODES codes per division and drawn with
// the synthetic scale {gain: 1, offset: 0, center: 0, perDiv: Y_CODES}.
//
// int16 cannot hold far off-screen values, so the polyline is clipped to a box twice the pane
// (±10 x ±8 divisions, i.e. ±32000 codes) before quantising. Clipping keeps the in-pane part of
// every segment on its true line. Where the curve leaves the box and comes back, the exit and
// entry points are joined along the box edge, which lies outside the pane and is removed by the
// renderer's scissor, so the whole curve stays one draw call. Non-finite points break the line.
//
// The pane grid is the renderer's 10 x 8 division grid: call renderer.drawGrid(rect) first.

import { formatPerDiv } from './view.js';
import { axisKind } from './zoom.js';

export const I18N = {
  en: {
    // A legend line per axis: "X <signal name>", then its scale (" 500 mV/div") after it.
    'xy.axis': '{axis} {name}',
    // The legend's one line for the axes where a line per axis does not fit (a short pane).
    'xy.caption': 'X {x} {xDiv} · Y {y} {yDiv}',
    'xy.approximate': 'Approximate: raw samples not loaded',
    'xy.fcWorking': 'Calculating {name}…',
    'xy.fcFailed': 'Could not calculate {name}.',
    'xy.fcRealAxis': '{name}: real component',
    'xy.fcFloorAxis': '{name}: envelope floor',
    'xy.noHorizontalOverlap': 'No overlapping horizontal samples',
    'xy.fcMemory': 'Available memory is too low to plot these axes.',
    'xy.noOverlap': 'No common time range',
    'xy.noCommonAxis': 'No common horizontal range',
    'xy.decimated': 'Decimated: 1 in {n} samples',
    'xy.loadFailed': 'Trace {name} could not be read',
    'xy.firstSegment': '{name}: segment 1 of {count} only',
    'xy.points': 'Draw dots instead of a line',
    'xy.unassigned': 'XY: click here to choose X and Y, or drop traces on the axes',
    'xy.slot': '{axis}: {name}',
    'xy.slotEmpty': '{axis}: drop a trace here',
    'xy.readout': 'X {x} · Y {y} · {axis} {t}',
    // The read-out in a pane too narrow for it on one line: one value per line.
    'xy.readoutLines': 'X {x}\nY {y}\n{axis} {t}',
    'pane.type': 'Pane type',
    'pane.kind.yt': 'Time',
    'pane.kind.xy': 'XY',
    'pane.kind.xyz': '3D',
    'pane.axis': '{axis} trace',
    'pane.none': 'None',
    'pane.button': 'Legend of pane {pane}: pane type, position, arrangement, font size',
    'pane.types': 'Pane types…',
    'pane.typesHelp': 'Choose for each pane: time, XY or 3D, and its X, Y and Z traces',
    'pane.typesTitle': 'Pane types',
  },
  ko: {
    'xy.axis': '{axis} {name}',
    'xy.caption': 'X {x} {xDiv} · Y {y} {yDiv}',
    'xy.approximate': '근삿값: 원시 샘플을 아직 읽지 않음',
    'xy.fcWorking': '{name} 계산 중…',
    'xy.fcFailed': '{name} 계산에 실패했습니다.',
    'xy.fcRealAxis': '{name} 실수부',
    'xy.fcFloorAxis': '{name} 포락선 하한',
    'xy.noHorizontalOverlap': '겹치는 가로축 샘플 없음',
    'xy.fcMemory': '메모리가 부족하여 이 축을 그릴 수 없습니다.',
    'xy.noOverlap': '겹치는 시간 구간 없음',
    'xy.noCommonAxis': '겹치는 가로축 구간 없음',
    'xy.decimated': '샘플 {n}개 중 1개만 표시',
    'xy.loadFailed': '{name} 트레이스를 읽지 못함',
    'xy.firstSegment': '{name}: 세그먼트 {count}개 중 1번만 사용',
    'xy.points': '선 대신 점으로 그리기',
    'xy.unassigned': 'XY: 여기를 눌러 X와 Y를 고르거나 축에 트레이스를 놓으세요',
    'xy.slot': '{axis}: {name}',
    'xy.slotEmpty': '{axis}: 트레이스를 놓으세요',
    'xy.readout': 'X {x} · Y {y} · {axis} {t}',
    'xy.readoutLines': 'X {x}\nY {y}\n{axis} {t}',
    'pane.type': 'Pane 종류',
    'pane.kind.yt': '시간',
    'pane.kind.xy': 'XY',
    'pane.kind.xyz': '3D',
    'pane.axis': '{axis} 트레이스',
    'pane.none': '없음',
    'pane.button': '{pane}번 Pane 범례: Pane 종류, 위치, 배치, 글자 크기',
    'pane.types': 'Pane 종류…',
    'pane.typesHelp': 'Pane마다 시간, XY, 3D 중 하나와 X, Y, Z 트레이스를 고릅니다',
    'pane.typesTitle': 'Pane 종류',
  },
};

const HALF_X = 5;              // pane half-width in divisions
const BOX_X = 10;              // clipping box half-width in divisions
const BOX_Y = 8;               // clipping box half-height in divisions (pane: 4)
const Y_CODES = 4000;          // codes per division: BOX_Y * Y_CODES = 32000 fits int16
const XY_SCALE = { gain: 1, offset: 0, center: 0, perDiv: Y_CODES };
const CORNERS = [[-BOX_X, -BOX_Y], [BOX_X, -BOX_Y], [BOX_X, BOX_Y], [-BOX_X, BOX_Y]];

let xsOut = new Float32Array(4096);
let codesOut = new Int16Array(4096);
let len = 0;
let lastX = 0, lastY = 0;      // last emitted point, in divisions

function emit(X, Y) {
  xsOut[len] = (X + HALF_X) / (2 * HALF_X);
  codesOut[len++] = Math.round(Y * Y_CODES);
  lastX = X;
  lastY = Y;
}

/** Position of a box-boundary point along the perimeter, counter-clockwise from the bottom-left corner (0..4). */
function perimeter(X, Y) {
  const dB = Math.abs(Y + BOX_Y), dR = Math.abs(X - BOX_X), dT = Math.abs(Y - BOX_Y), dL = Math.abs(X + BOX_X);
  const d = Math.min(dB, dR, dT, dL);
  if (d === dB) return (X + BOX_X) / (2 * BOX_X);
  if (d === dR) return 1 + (Y + BOX_Y) / (2 * BOX_Y);
  if (d === dT) return 2 + (BOX_X - X) / (2 * BOX_X);
  return 3 + (BOX_Y - Y) / (2 * BOX_Y);
}

/** Emit the box corners between perimeter positions `from` and `to`, the shorter way round. */
function bridge(from, to) {
  let d = to - from;
  if (d > 2) d -= 4;
  else if (d <= -2) d += 4;
  const corner = (k) => { const c = CORNERS[((k % 4) + 4) % 4]; emit(c[0], c[1]); };
  if (d > 0) for (let k = Math.floor(from) + 1; k < from + d; k++) corner(k);
  else for (let k = Math.ceil(from) - 1; k > from + d; k--) corner(k);
}

// Liang-Barsky clipping: the visible part of a segment is parameters u0..u1 of it.
let u0 = 0, u1 = 1;

function clipEdge(p, q) {
  if (p === 0) return q >= 0;
  const r = q / p;
  if (p < 0) {
    if (r > u1) return false;
    if (r > u0) u0 = r;
  } else {
    if (r < u0) return false;
    if (r < u1) u1 = r;
  }
  return true;
}

/** Clip segment (x0,y0)-(x1,y1) to the box: sets u0..u1, false when the segment misses it. */
function clip(x0, y0, x1, y1) {
  u0 = 0;
  u1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  return clipEdge(-dx, x0 + BOX_X) && clipEdge(dx, BOX_X - x0) && clipEdge(-dy, y0 + BOX_Y) && clipEdge(dy, BOX_Y - y0);
}

/**
 * Draw XY pairs as a polyline in one pane.
 * @param {ReturnType<import('./plot.js').createPlotRenderer>} renderer
 * @param {{x:number,y:number,w:number,h:number}} rect  pane in CSS px
 * @param {{xs: ArrayLike<number>, ys: ArrayLike<number>}} pair  physical values (align.js xyPairs)
 * @param {{center:number, perDiv:number}} frameX  value at the pane's horizontal centre, units per division (10 divisions)
 * @param {{center:number, perDiv:number}} frameY  value at the pane's vertical centre, units per division (8 divisions)
 * @param {number[]} color  rgba 0..1
 * @param {{dots?: number, style?: {width:number, mode:string}}} [o]  dots > 0: unconnected dots this
 *        many CSS px wide instead of a line; style: the line's (line-style.js lineStyleOf; omitted:
 *        the 1 px hairline)
 */
/** Fc draws own their scratch for the duration of the draw. */
export function drawFcXY(renderer, rect, pair, frameX, frameY, color, o) {
  const savedX = xsOut, savedCodes = codesOut;
  const count = pair.xs.length * (o.dots > 0 ? 1 : 4);
  try {
    xsOut = new Float32Array(count);
    codesOut = new Int16Array(count);
    drawXY(renderer, rect, pair, frameX, frameY, color, { ...o, packed: true });
  } finally {
    xsOut = savedX;
    codesOut = savedCodes;
    renderer.releaseRawBuffers?.();
  }
}

export function drawXY(renderer, rect, pair, frameX, frameY, color, o = {}) {
  const n = Math.min(pair.xs.length, pair.ys.length);
  if (n === 0 || !(frameX.perDiv > 0) || !(frameY.perDiv > 0)) return;
  if (o.dots > 0) { drawDots(renderer, rect, pair, n, frameX, frameY, color, o.dots, o.packed); return; }
  // Per input point at most: entry point, two bridge corners, exit or end point.
  if (xsOut.length < 4 * n) {
    xsOut = new Float32Array(4 * n);
    codesOut = new Int16Array(4 * n);
  }
  len = 0;
  let runStart = 0;
  const flush = () => {
    if (len > runStart) {
      renderer.drawRaw(rect, xsOut.subarray(runStart, len), codesOut.subarray(runStart, len), len - runStart, XY_SCALE, color,
        o.style ? { width: o.style.width, mode: 'line' } : null, o.packed);
    }
    runStart = len;
  };
  let havePrev = false, px = 0, py = 0;
  for (let i = 0; i < n; i++) {
    const X = (pair.xs[i] - frameX.center) / frameX.perDiv;
    const Y = (pair.ys[i] - frameY.center) / frameY.perDiv;
    if (!Number.isFinite(X) || !Number.isFinite(Y)) { flush(); havePrev = false; continue; }
    if (!havePrev) {
      if (Math.abs(X) <= BOX_X && Math.abs(Y) <= BOX_Y) emit(X, Y);
      havePrev = true;
    } else if (clip(px, py, X, Y)) {
      const dx = X - px, dy = Y - py;
      if (u0 > 0) {                   // entering the box: join from the last exit along the edge
        const ax = px + u0 * dx, ay = py + u0 * dy;
        if (len > runStart) bridge(perimeter(lastX, lastY), perimeter(ax, ay));
        emit(ax, ay);
      }
      if (u1 === 1) emit(X, Y);
      else emit(px + u1 * dx, py + u1 * dy);
    }
    px = X;
    py = Y;
  }
  flush();
}

/** The points of drawXY inside the clipping box, as dots (no segments, so nothing to clip). */
function drawDots(renderer, rect, pair, n, frameX, frameY, color, dots, packed) {
  if (xsOut.length < n) {
    xsOut = new Float32Array(n);
    codesOut = new Int16Array(n);
  }
  len = 0;
  for (let i = 0; i < n; i++) {
    const X = (pair.xs[i] - frameX.center) / frameX.perDiv;
    const Y = (pair.ys[i] - frameY.center) / frameY.perDiv;
    if (Math.abs(X) <= BOX_X && Math.abs(Y) <= BOX_Y) emit(X, Y);   // false for NaN
  }
  // Dots of `dots` CSS px: the dot mode of a trace line (line-style.js dotSize = width + 1).
  if (len) renderer.drawRaw(rect, xsOut.subarray(0, len), codesOut.subarray(0, len), len, XY_SCALE, color,
    { width: Math.max(0.25, dots - 1), mode: 'dots' }, packed);
}

/**
 * The axes of an XY pane on one line, e.g. "X C1 500 mV/div · Y C2 2 A/div": its legend where a
 * line per axis (axisLegendLines) does not fit.
 * @param {(key:string, vars?:Object) => string} t  i18n lookup (I18N keys of this module)
 * @param {{name:string, perDiv:number, unit:string}} x
 * @param {{name:string, perDiv:number, unit:string}} y
 */
export function xyCaption(t, x, y) {
  return t('xy.caption', { x: x.name, xDiv: formatPerDiv(x.perDiv, x.unit), y: y.name, yDiv: formatPerDiv(y.perDiv, y.unit) });
}

/**
 * What the horizontal axis of a trace in `unit` (its TRC HORUNIT, undefined while unknown; zoom.js
 * axisKind) is called: a 3D pane's Time axis and the XY read-out's third value follow their master,
 * which may be an FFT. Its word (Time, Frequency, Horizontal), or with `symbol` t or f (another
 * unit: the word).
 * @param {(key:string, vars?:Object) => string} t
 * @param {string|undefined} unit
 * @param {{symbol?: boolean}} [o]
 */
export function horizontalAxisName(t, unit, { symbol = false } = {}) {
  const kind = axisKind(unit);
  if (symbol && kind !== 'horizontal') return kind === 'time' ? 't' : 'f';
  return t(kind === 'time' ? 'xyz.time' : kind === 'frequency' ? 'xyz.frequency' : 'xyz.horizontal');
}

/**
 * Legend lines of an XY or 3D pane's axes, one per axis in its trace's colour: "X <name>" with its
 * scale (" 500 mV/div") as the line's tail when it has one (XY; a 3D pane's axes have their own
 * ticks), so that a narrow pane cuts the name with "…" and keeps the scale (scope.js drawLine).
 * @param {(key:string, vars?:Object) => string} t  i18n lookup (I18N keys of this module)
 * @param {{axis:string, name:string, color:string, perDiv?:number, unit?:string}[]} axes
 * @returns {{text:string, tail:string, color:string, math:boolean}[]}  math: the name may hold $..$
 */
export function axisLegendLines(t, axes) {
  return axes.map((a) => ({
    text: t('xy.axis', { axis: a.axis.toUpperCase(), name: a.name }),
    tail: a.perDiv > 0 ? ` ${formatPerDiv(a.perDiv, a.unit ?? '')}` : '',
    color: a.color,
    math: true,
  }));
}

/**
 * Where the read-out box (w x h) of the point (px, py) goes in an XY pane: right of and above the
 * point, left of it when the pane has no room on the right, below it when there is none above,
 * and moved back inside the pane as far as its size allows (left and top edges first).
 * @param {{x:number, y:number, w:number, h:number}} rect   the pane
 * @returns {{x:number, y:number}}
 */
export function readoutBox(rect, px, py, w, h) {
  let x = px + 8;
  if (x + w > rect.x + rect.w) x = px - 8 - w;
  x = Math.max(rect.x, Math.min(x, rect.x + rect.w - w));
  let y = py - h - 6;
  if (y < rect.y) y = py + 6;
  y = Math.max(rect.y, Math.min(y, rect.y + rect.h - h));
  return { x, y };
}

/**
 * Legend note of an XY or 3D pane for a sequence trace on one of its axes: the pairs use its first
 * segment only (align.js alignedSeries / xyPairs, segment 0), e.g. "C4: segment 1 of 80 only".
 * null for a single sweep or a trace not loaded.
 * @param {(key:string, vars?:Object) => string} t
 * @param {string} name   the trace (as the other notes name it)
 * @param {Object} [data] its TraceData (segment count: segmentCount or header.segmentCount)
 */
export function firstSegmentNote(t, name, data) {
  const count = data?.segments?.parts?.length ?? data?.segments?.S ?? data?.segmentCount ?? data?.header?.segmentCount ?? 1;
  return count > 1 ? t('xy.firstSegment', { name, count }) : null;
}
