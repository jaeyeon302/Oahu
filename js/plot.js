// GPU waveform renderer (WebGL2).
//
// One canvas covers every pane; each pane is drawn with gl.viewport + gl.scissor (one WebGL
// context for the whole app avoids the browser's per-page context limit and makes PNG export a
// single capture). Traces are uploaded as ADC codes (Int16) or physical samples (Float32).
// The vertex shader applies gain/offset and the pane's vertical scale. The CPU draws at most two
// samples per pixel column (min/max envelope from the LOD pyramid, see lod.js) or raw samples when
// zoomed in, so the per-frame cost depends on the pane width, never on the record length.
//
// Coordinates: pane rectangles are in CSS pixels relative to the canvas; x positions handed to
// the draw calls are normalised to [0, 1] across the pane (computed in double precision on the
// CPU, so float32 on the GPU is enough).
//
// Line width and dots (line-style.js): a trace drawn as a line of width <= 1 is the one-device-
// pixel hairline (gl.LINE_STRIP, unchanged and the fastest path). WebGL2 draws no lines wider
// than 1 px (gl.lineWidth > 1 is unsupported almost everywhere), and point sprites have a
// device-dependent size limit, so wider lines and dots are instanced quads: one instance per
// segment (two triangles, width x dpr device px wide, extended by half the width at both ends so
// the segments of a polyline overlap at the joins without gaps), or per dot (a square of whole
// device pixels, snapped to the pixel grid so dots stay crisp). The instances read the same
// x / raw-code buffers as the hairline (attribute offsets pick a segment's two ends), so the CPU
// work per frame is the same.

import { isHairline as hairline, quadSize as quadPixels } from './line-style.js';
import { pairType } from './lod.js';

function traceAttributes(size, floating) {
  return { x: new Float32Array(size), y: floating ? new Float32Array(size) : new Int16Array(size), count: 0 };
}

/** Fill the arrays uploaded to WebGL. skipGaps compacts dots; polylines retain gap positions. */
export function packTraceAttributes(xs, samples, count, out = traceAttributes(count, pairType(samples) !== Int16Array),
  skipGaps = false) {
  let n = 0;
  for (let i = 0; i < count; i++) {
    if (skipGaps && !Number.isFinite(Math.fround(samples[i]))) continue;
    out.x[n] = xs[i];
    out.y[n++] = samples[i];
  }
  out.count = n;
  return out;
}

const VS_TRACE = `#version 300 es
in float a_x;
in float a_raw;
uniform float u_gain;
uniform float u_offset;
uniform float u_center;
uniform float u_halfSpan;
uniform float u_pointSize;
void main() {
  float v = u_gain * a_raw - u_offset;
  gl_Position = vec4(a_x * 2.0 - 1.0, (v - u_center) / u_halfSpan, 0.0, 1.0);
  gl_PointSize = u_pointSize;
}`;

const VS_GRID = `#version 300 es
in vec2 a_pos;
uniform float u_pointSize;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  gl_PointSize = u_pointSize;
}`;

// One quad per instance: the segment from end a to end b (a_xa/a_ra, a_xb/a_rb), a_corner says
// which corner (x: 0 at a, 1 at b; y: -1 / +1 side). u_size: pane in device px; u_width: line
// width (dots: dot side) in device px. Dots (u_dots): an axis-aligned box of whole pixels around
// x = a's, from the lower to the upper end (a == b for one sample; a column's min and max when
// zoomed out).
const VS_QUAD = `#version 300 es
in vec2 a_corner;
in float a_xa;
in float a_ra;
in float a_xb;
in float a_rb;
uniform float u_gain;
uniform float u_offset;
uniform float u_center;
uniform float u_halfSpan;
uniform vec2 u_size;
uniform float u_width;
uniform bool u_dots;
vec2 toPx(float x, float raw) {
  float v = u_gain * raw - u_offset;
  return vec2(x, (v - u_center) / u_halfSpan * 0.5 + 0.5) * u_size;
}
void main() {
  vec2 a = toPx(a_xa, a_ra);
  vec2 b = toPx(a_xb, a_rb);
  float h = 0.5 * u_width;
  vec2 p;
  if (u_dots) {
    float x0 = floor(a.x - h + 0.5);
    float y0 = floor(min(a.y, b.y) - h + 0.5);
    float y1 = max(y0 + u_width, floor(max(a.y, b.y) + h + 0.5));
    p = vec2(a_corner.y < 0.0 ? x0 : x0 + u_width, a_corner.x < 0.5 ? y0 : y1);
  } else {
    vec2 d = b - a;
    float len = length(d);
    vec2 dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
    vec2 nrm = vec2(-dir.y, dir.x);
    p = (a_corner.x < 0.5 ? a - dir * h : b + dir * h) + nrm * (a_corner.y * h);
  }
  gl_Position = vec4(p / u_size * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS_COLOR = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 outColor;
void main() { outColor = u_color; }`;

/** "#rrggbb" -> [r, g, b, 1] in 0..1. */
export function hexToRgba(hex, alpha = 1) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha];
}

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader compile failed');
  return s;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'program link failed');
  return p;
}

function uniforms(gl, p, names) {
  const u = {};
  for (const n of names) u[n] = gl.getUniformLocation(p, n);
  return u;
}

/** Half length of the 1/5-division ticks on the centre axes, in CSS px (MAUI draws them short). */
const TICK_HALF_CSS = 2;
/** Fewest device px between two 1/5-division ticks; closer ticks would merge into a bar (8x1, 4x4). */
const TICK_MIN_SPACING = 4;
/** Fewest CSS px between two dots of a dotted division line (closer, it reads as a solid line). */
const DOT_SPACING_CSS = 6;
/** Dotted division lines: darker than the frame, dots of about 1.5 CSS px (2 device px at least). */
const DOT_COLOR = '#444444';
const dotSizeFor = (dpr) => Math.max(2, Math.round(1.5 * dpr));

/**
 * Colour of the dotted division lines at `opacity` (0..1, Display ▸ Grid dots): DOT_COLOR over the
 * panes' white, mixed here (the grid is drawn first, on white, and the renderer does not blend).
 * @returns {number[]} rgba 0..1, alpha 1
 */
export function gridDotColor(opacity) {
  const a = Math.min(1, Math.max(0, Number.isFinite(opacity) ? opacity : 1));
  const full = hexToRgba(DOT_COLOR);
  return a === 1 ? full : full.map((c, i) => (i === 3 ? 1 : 1 - (1 - c) * a));
}

/**
 * Dots per division of a dotted division line `cssPerDiv` CSS px long: 10, 5 or 2 (so the dots
 * stay on tenths, fifths or halves of a division), the most that keeps them DOT_SPACING_CSS apart
 * and at most `max`; 1 in a very small pane.
 */
export function dotsPerDivision(cssPerDiv, max = 10) {
  for (const n of [10, 5, 2]) if (n <= max && cssPerDiv / n >= DOT_SPACING_CSS) return n;
  return 1;
}

/**
 * Grid geometry in clip space for a 10 x 8 division MAUI-style grid, snapped to the device pixels
 * of a w x h viewport so every line is exactly one pixel wide (unsnapped lines straddle two pixel
 * rows and look thick and grey). Returns three ranges: dots, frame + centre axes, ticks. `sub`: the
 * most dots per division (dotsPerDivision picks fewer in a small pane); dotSize device px, centred
 * on the division line's pixel.
 */
export function gridGeometry(divX, divY, sub, w, h, dpr = 1, dotSize = 1) {
  const col = (f) => Math.min(w - 1, Math.max(0, Math.floor(f * w)));   // pixel column at fraction f
  const row = (f) => Math.min(h - 1, Math.max(0, Math.floor(f * h)));
  const X = (px) => (2 * px) / w - 1;                                     // pixel edge -> clip
  const Y = (px) => (2 * px) / h - 1;
  // Centre of a dotSize-pixel point covering pixel p (and as many on each side as fit).
  const dot = (p) => p - Math.floor((dotSize - 1) / 2) + dotSize / 2;
  const dots = [];
  const lines = [];
  const ticks = [];
  // Dotted division lines (except the centre axes), dots every 1/n division along each line.
  const nY = dotsPerDivision(h / dpr / divY, sub); // along the vertical lines
  const nX = dotsPerDivision(w / dpr / divX, sub); // along the horizontal lines
  for (let i = 1; i < divX; i++) {
    if (i * 2 === divX) continue;
    const x = X(dot(col(i / divX)));
    for (let k = 0; k <= divY * nY; k++) dots.push(x, Y(dot(row(k / (divY * nY)))));
  }
  for (let j = 1; j < divY; j++) {
    if (j * 2 === divY) continue;
    const y = Y(dot(row(j / divY)));
    for (let k = 0; k <= divX * nX; k++) dots.push(X(dot(col(k / (divX * nX)))), y);
  }
  // Frame and solid centre axes: one pixel column/row each, edge to edge.
  const vline = (c) => lines.push(X(c + 0.5), -1, X(c + 0.5), 1);
  const hline = (r) => lines.push(-1, Y(r + 0.5), 1, Y(r + 0.5));
  vline(0); vline(w - 1); hline(0); hline(h - 1);
  const cx = col(0.5), cy = row(0.5);
  vline(cx); hline(cy);
  // Short ticks every 1/5 division on the centre axes, symmetric about the axis pixel; left out
  // on an axis where they would be too close to tell apart.
  const half = Math.max(1, Math.round(TICK_HALF_CSS * dpr));
  if (w / (divX * 5) >= TICK_MIN_SPACING) {
    for (let k = 1; k < divX * 5; k++) {
      const c = col(k / (divX * 5)) + 0.5;
      ticks.push(X(c), Y(cy - half), X(c), Y(cy + half + 1));
    }
  }
  if (h / (divY * 5) >= TICK_MIN_SPACING) {
    for (let k = 1; k < divY * 5; k++) {
      const r = row(k / (divY * 5)) + 0.5;
      ticks.push(X(cx - half), Y(r), X(cx + half + 1), Y(r));
    }
  }
  return { dots: new Float32Array(dots), lines: new Float32Array(lines), ticks: new Float32Array(ticks) };
}

/**
 * Call `onChange` whenever the device pixel ratio changes, also when the CSS size stays the same (a
 * window moved to a screen with another resolution: no resize is observed). The query is armed
 * again for each new ratio. Returns a function that stops watching.
 * @param {{devicePixelRatio?: number, matchMedia?: (query: string) => MediaQueryList}} win
 * @param {() => void} onChange
 * @returns {() => void}
 */
export function watchPixelRatio(win, onChange) {
  let query = null;
  const changed = () => {
    arm();
    onChange();
  };
  function arm() {
    query?.removeEventListener('change', changed);
    query = win?.matchMedia?.(`(resolution: ${win.devicePixelRatio || 1}dppx)`) ?? null;
    query?.addEventListener?.('change', changed);
  }
  arm();
  return () => {
    query?.removeEventListener('change', changed);
    query = null;
  };
}

/**
 * Create the renderer on a canvas. Returns null when WebGL2 is unavailable.
 * @param {HTMLCanvasElement} canvas
 */
export function createPlotRenderer(canvas, opts = {}) {
  const gl = canvas.getContext('webgl2', {
    antialias: opts.antialias !== false,
    alpha: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: !!opts.preserveDrawingBuffer,
  });
  if (!gl) return null;

  const traceProg = program(gl, VS_TRACE, FS_COLOR);
  const traceU = uniforms(gl, traceProg, ['u_gain', 'u_offset', 'u_center', 'u_halfSpan', 'u_color', 'u_pointSize']);
  const quadProg = program(gl, VS_QUAD, FS_COLOR);
  const quadU = uniforms(gl, quadProg, ['u_gain', 'u_offset', 'u_center', 'u_halfSpan', 'u_color', 'u_size', 'u_width', 'u_dots']);
  const gridProg = program(gl, VS_GRID, FS_COLOR);
  const gridU = uniforms(gl, gridProg, ['u_pointSize', 'u_color']);

  // Trace buffers are reused every frame (small: a few thousand vertices per pane).
  const xBuf = gl.createBuffer();
  const rawBuf = gl.createBuffer();
  const traceVao = gl.createVertexArray();
  gl.bindVertexArray(traceVao);
  const aX = gl.getAttribLocation(traceProg, 'a_x');
  const aRaw = gl.getAttribLocation(traceProg, 'a_raw');
  gl.bindBuffer(gl.ARRAY_BUFFER, xBuf);
  gl.enableVertexAttribArray(aX);
  gl.vertexAttribPointer(aX, 1, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(aRaw);

  // Wide lines and dots: the corners of one quad per vertex, the segment ends per instance (their
  // pointers into xBuf/rawBuf are set per draw: see drawQuads).
  const quadVao = gl.createVertexArray();
  gl.bindVertexArray(quadVao);
  const cornerBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
  const aCorner = gl.getAttribLocation(quadProg, 'a_corner');
  gl.enableVertexAttribArray(aCorner);
  gl.vertexAttribPointer(aCorner, 2, gl.FLOAT, false, 0, 0);
  const quadA = {};
  for (const n of ['a_xa', 'a_ra', 'a_xb', 'a_rb']) {
    quadA[n] = gl.getAttribLocation(quadProg, n);
    gl.enableVertexAttribArray(quadA[n]);
    gl.vertexAttribDivisor(quadA[n], 1);
  }

  // Grid geometry depends on the pane size in device pixels (pixel snapping): rebuilt on demand.
  let grid = null;
  let gridKey = '';
  const gridVao = gl.createVertexArray();
  gl.bindVertexArray(gridVao);
  const gridBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
  const aPos = gl.getAttribLocation(gridProg, 'a_pos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  let dpr = 1;
  let codeScratch = traceAttributes(4096, false);
  let floatScratch = traceAttributes(4096, true);

  function ensureScratch(n, floating) {
    if (floating) {
      if (floatScratch.x.length < n) floatScratch = traceAttributes(2 * n, true);
      return floatScratch;
    }
    if (codeScratch.x.length < n) codeScratch = traceAttributes(2 * n, false);
    return codeScratch;
  }

  /** Map a CSS-pixel rect to device pixels in GL's bottom-left origin and set viewport+scissor. */
  let paneH = 1; // device-pixel height of the last pane set by usePane
  let paneW = 1; // and its width
  function usePane(rect) {
    const x = Math.round(rect.x * dpr);
    const w = Math.round((rect.x + rect.w) * dpr) - x;
    const yTop = Math.round(rect.y * dpr);
    const h = Math.round((rect.y + rect.h) * dpr) - yTop;
    const y = gl.drawingBufferHeight - yTop - h;
    gl.viewport(x, y, w, h);
    gl.scissor(x, y, w, h);
    paneH = h;
    paneW = w;
    return w; // device-pixel width, used to size envelopes
  }

  function setTraceUniforms(scale, color) {
    gl.useProgram(traceProg);
    gl.uniform1f(traceU.u_gain, scale.gain);
    gl.uniform1f(traceU.u_offset, scale.offset);
    gl.uniform1f(traceU.u_center, scale.center);
    gl.uniform1f(traceU.u_halfSpan, 4 * scale.perDiv); // 8 vertical divisions
    gl.uniform4fv(traceU.u_color, color);
    gl.uniform1f(traceU.u_pointSize, Math.max(1, Math.round(dpr)));
  }

  /** Draw quads from the uploaded points. Instance i starts at first + i*stride and ends offB later. */
  function drawQuads(instances, stride, offB, scale, color, style, floating = false, first = 0) {
    gl.useProgram(quadProg);
    gl.uniform1f(quadU.u_gain, scale.gain);
    gl.uniform1f(quadU.u_offset, scale.offset);
    gl.uniform1f(quadU.u_center, scale.center);
    gl.uniform1f(quadU.u_halfSpan, 4 * scale.perDiv);
    gl.uniform4fv(quadU.u_color, color);
    gl.uniform2f(quadU.u_size, paneW, paneH);
    gl.uniform1f(quadU.u_width, quadPixels(style, dpr));
    gl.uniform1i(quadU.u_dots, style.mode === 'dots' ? 1 : 0);
    gl.bindVertexArray(quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, xBuf);
    gl.vertexAttribPointer(quadA.a_xa, 1, gl.FLOAT, false, 4 * stride, 4 * first);
    gl.vertexAttribPointer(quadA.a_xb, 1, gl.FLOAT, false, 4 * stride, 4 * (first + offB));
    gl.bindBuffer(gl.ARRAY_BUFFER, rawBuf);
    const type = floating ? gl.FLOAT : gl.SHORT;
    const bytes = floating ? Float32Array.BYTES_PER_ELEMENT : Int16Array.BYTES_PER_ELEMENT;
    // Attribute strides and offsets are in bytes, including the first sample of a run.
    gl.vertexAttribPointer(quadA.a_ra, 1, type, false, bytes * stride, bytes * first);
    gl.vertexAttribPointer(quadA.a_rb, 1, type, false, bytes * stride, bytes * (first + offB));
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, instances);
    gl.bindVertexArray(null);
  }

  function upload({ x, y }, count) {
    gl.bindBuffer(gl.ARRAY_BUFFER, xBuf);
    gl.bufferData(gl.ARRAY_BUFFER, x.subarray(0, count), gl.STREAM_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, rawBuf);
    gl.bufferData(gl.ARRAY_BUFFER, y.subarray(0, count), gl.STREAM_DRAW);
  }

  function bindThin(floating) {
    gl.bindVertexArray(traceVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, rawBuf);
    // Both attributes are floats in GLSL. SHORT converts the ADC code without normalizing it.
    gl.vertexAttribPointer(aRaw, 1, floating ? gl.FLOAT : gl.SHORT, false, 0, 0);
  }

  function drawFloatEnvelope(attrs, env, columns, x0, dx, scale, color, style) {
    const thin = hairline(style);
    const { x, y } = attrs;
    let n = 0, points = 2 * columns;
    // A min/max pair has no information about the continuity within its block. Draw independent
    // vertical strokes so a mixed block or column never joins the samples on either side of a gap.
    for (let c = 0; c < columns; c++) {
      const mn = Math.fround(env[2 * c]), mx = Math.fround(env[2 * c + 1]);
      if (mn > mx || !Number.isFinite(mn) || !Number.isFinite(mx)) continue;
      const at = x0 + (c + 0.5) * dx;
      if (thin && mn === mx) {
        // A zero-length GL.LINES primitive need not cover a pixel. Batch these as points.
        x[--points] = at; y[points] = mn;
      } else {
        x[n] = at; y[n++] = mn;
        x[n] = at; y[n++] = mx;
      }
    }
    const pointCount = 2 * columns - points;
    if (!n && !pointCount) return;
    x.copyWithin(n, points, 2 * columns);
    y.copyWithin(n, points, 2 * columns);
    upload(attrs, n + pointCount);
    if (!thin) {
      drawQuads(n / 2, 2, 1, scale, color, style, true);
      return;
    }
    setTraceUniforms(scale, color);
    bindThin(true);
    if (n) gl.drawArrays(gl.LINES, 0, n);
    if (pointCount) gl.drawArrays(gl.POINTS, n, pointCount);
    gl.bindVertexArray(null);
  }

  return {
    gl,
    get dpr() { return dpr; },

    /** Match the drawing buffer to the canvas CSS size x devicePixelRatio. Returns true if it changed. */
    resize(pixelRatio = (globalThis.devicePixelRatio || 1)) {
      dpr = pixelRatio;
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width === w && canvas.height === h) return false;
      canvas.width = w;
      canvas.height = h;
      return true;
    },

    /** Clear the whole canvas (white by default). */
    clear(rgba = [1, 1, 1, 1]) {
      gl.disable(gl.SCISSOR_TEST);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clearColor(rgba[0], rgba[1], rgba[2], rgba[3]);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },

    /** Device-pixel width of a pane (number of envelope columns to request). */
    paneColumns(rect) {
      return Math.max(1, Math.round((rect.x + rect.w) * dpr) - Math.round(rect.x * dpr));
    },

    /**
     * Draw the 10 x 8 division grid of one pane: the frame, the solid centre axes with their 1/5
     * ticks, and the dotted division lines at `dotOpacity` (0..1; 0 leaves them out).
     */
    drawGrid(rect, { dotOpacity = 1 } = {}) {
      const color = hexToRgba('#666666');
      const tickColor = hexToRgba('#B0B0B0');
      gl.enable(gl.SCISSOR_TEST);
      const w = usePane(rect);
      const h = paneH;
      const dotSize = dotSizeFor(dpr);
      const key = `${w}x${h}@${dpr}`;
      gl.bindVertexArray(gridVao);
      if (key !== gridKey) {
        grid = gridGeometry(10, 8, 10, w, h, dpr, dotSize);
        gridKey = key;
        const data = new Float32Array(grid.dots.length + grid.lines.length + grid.ticks.length);
        data.set(grid.dots, 0);
        data.set(grid.lines, grid.dots.length);
        data.set(grid.ticks, grid.dots.length + grid.lines.length);
        gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      }
      gl.useProgram(gridProg);
      gl.uniform1f(gridU.u_pointSize, dotSize);
      const nDots = grid.dots.length / 2, nLines = grid.lines.length / 2;
      if (dotOpacity > 0) {
        gl.uniform4fv(gridU.u_color, gridDotColor(dotOpacity));
        gl.drawArrays(gl.POINTS, 0, nDots);
      }
      gl.uniform4fv(gridU.u_color, color);
      gl.drawArrays(gl.LINES, nDots, nLines);
      gl.uniform4fv(gridU.u_color, tickColor);
      gl.drawArrays(gl.LINES, nDots + nLines, grid.ticks.length / 2);
      gl.bindVertexArray(null);
    },

    /**
     * Draw a per-column min/max envelope (from lod.columnEnvelope).
     * @param {{x:number,y:number,w:number,h:number}} rect  Pane in CSS px.
     * @param {Int16Array|Float32Array|Float64Array} env  [min, max] per column; empty columns have min > max.
     * @param {number} columns
     * @param {{gain:number, offset:number, center:number, perDiv:number}} scale
     *        value = gain*raw - offset; center = value at the pane's vertical centre; perDiv = units/div.
     * @param {number[]} color  rgba 0..1
     * @param {number} [x0=0]  normalised x of the first column's left edge
     * @param {number} [x1=1]  normalised x of the last column's right edge
     * @param {{width:number, mode:'line'|'dots'}} [style]  line-style.js lineStyleOf; omitted: the
     *        1 px line. Dots: one dot per column, stretched from its min to its max
     */
    drawEnvelope(rect, env, columns, scale, color, x0 = 0, x1 = 1, style = null) {
      gl.enable(gl.SCISSOR_TEST);
      usePane(rect);
      const floating = pairType(env) !== Int16Array;
      const attrs = ensureScratch(2 * columns, floating);
      const { x: xScratch, y: rawScratch } = attrs;
      const dx = (x1 - x0) / columns;
      if (floating) {
        drawFloatEnvelope(attrs, env, columns, x0, dx, scale, color, style);
        return;
      }
      if (style?.mode === 'dots') {
        let n = 0;
        for (let c = 0; c < columns; c++) {
          const mn = env[2 * c], mx = env[2 * c + 1];
          if (mn > mx) continue;
          const x = x0 + (c + 0.5) * dx;
          xScratch[n] = x; rawScratch[n++] = mn;
          xScratch[n] = x; rawScratch[n++] = mx;
        }
        if (n) { upload(attrs, n); drawQuads(n / 2, 2, 1, scale, color, style); }
        return;
      }
      const thin = hairline(style);
      if (thin) { setTraceUniforms(scale, color); bindThin(false); }
      // Zig-zag through each run of non-empty columns: min,max | max,min | ... so consecutive
      // columns join with vertical strokes instead of diagonals.
      let n = 0;
      let flip = false;
      const flush = () => {
        if (n > 1) {
          upload(attrs, n);
          if (thin) gl.drawArrays(gl.LINE_STRIP, 0, n);
          else drawQuads(n - 1, 1, 1, scale, color, style);
        }
        n = 0;
      };
      for (let c = 0; c < columns; c++) {
        const mn = env[2 * c], mx = env[2 * c + 1];
        if (mn > mx) { flush(); continue; }
        const x = x0 + (c + 0.5) * dx;
        xScratch[n] = x; rawScratch[n++] = flip ? mx : mn;
        xScratch[n] = x; rawScratch[n++] = flip ? mn : mx;
        flip = !flip;
      }
      flush();
      gl.bindVertexArray(null);
    },

    /**
     * Draw raw samples as a polyline.
     * @param {Float32Array|number[]} xs   normalised x per sample (0..1, may extend past the edges)
     * @param {Int8Array|Int16Array|Float32Array|Float64Array} raw   samples, same length as xs (or `count`)
     * @param {{width:number, mode:'line'|'dots'}} [style]  line-style.js lineStyleOf; omitted: the
     *        1 px line. Dots: one dot per sample
     */
    drawRaw(rect, xs, raw, count, scale, color, style = null) {
      if (!(count > 0)) return;
      gl.enable(gl.SCISSOR_TEST);
      usePane(rect);
      const floating = pairType(raw) !== Int16Array;
      const attrs = ensureScratch(count, floating);
      const dots = style?.mode === 'dots';
      const { count: n } = packTraceAttributes(xs, raw, count, attrs, floating && dots);
      if (!n) return;
      upload(attrs, n);
      if (dots) {
        drawQuads(n, 1, 0, scale, color, style, floating);
        return;
      }
      const thin = hairline(style);
      if (thin) { setTraceUniforms(scale, color); bindThin(floating); }
      const drawRun = (first, length) => {
        if (thin) gl.drawArrays(length === 1 ? gl.POINTS : gl.LINE_STRIP, first, length);
        else drawQuads(Math.max(1, length - 1), 1, length > 1 ? 1 : 0, scale, color, style, floating, first);
      };
      if (floating) {
        // Explicit draw ranges prevent both LINE_STRIP and instanced quads from ever referencing
        // a gap vertex. Upload once even when the visible data contains many separate runs.
        let first = 0;
        for (let i = 0; i <= n; i++) {
          if (i < n && Number.isFinite(attrs.y[i])) continue;
          if (i > first) drawRun(first, i - first);
          first = i + 1;
        }
      } else {
        drawRun(0, n);
      }
      gl.bindVertexArray(null);
    },

    /** Free GPU resources. */
    dispose() {
      for (const b of [xBuf, rawBuf, gridBuf, cornerBuf]) gl.deleteBuffer(b);
      gl.deleteVertexArray(traceVao);
      gl.deleteVertexArray(gridVao);
      gl.deleteVertexArray(quadVao);
      gl.deleteProgram(quadProg);
      gl.deleteProgram(traceProg);
      gl.deleteProgram(gridProg);
    },
  };
}
