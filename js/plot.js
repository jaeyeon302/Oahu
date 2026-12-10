// GPU waveform renderer (WebGL2).
//
// One canvas covers every pane; each pane is drawn with gl.viewport + gl.scissor (one WebGL
// context for the whole app avoids the browser's per-page context limit and makes PNG export a
// single capture). Traces are uploaded as raw ADC codes (Int16) and the vertex shader applies
// gain/offset and the pane's vertical scale. The CPU decides WHICH samples to draw: at most two
// per pixel column (min/max envelope from the LOD pyramid, see lod.js) or the raw samples when
// zoomed in, so the per-frame cost depends on the pane width, never on the record length.
//
// Coordinates: pane rectangles are in CSS pixels relative to the canvas; x positions handed to
// the draw calls are normalised to [0, 1] across the pane (computed in double precision on the
// CPU, so float32 on the GPU is enough).

const VS_TRACE = `#version 300 es
in float a_x;
in float a_raw;
uniform float u_gain;
uniform float u_offset;
uniform float u_center;
uniform float u_halfSpan;
void main() {
  float v = u_gain * a_raw - u_offset;
  gl_Position = vec4(a_x * 2.0 - 1.0, (v - u_center) / u_halfSpan, 0.0, 1.0);
}`;

const VS_GRID = `#version 300 es
in vec2 a_pos;
uniform float u_pointSize;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  gl_PointSize = u_pointSize;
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

/**
 * Grid geometry in clip space for a 10 x 8 division MAUI-style grid, snapped to the device pixels
 * of a w x h viewport so every line is exactly one pixel wide (unsnapped lines straddle two pixel
 * rows and look thick and grey). Returns three ranges: dots, frame + centre axes, ticks.
 */
export function gridGeometry(divX, divY, sub, w, h, dpr = 1, dotSize = 1) {
  const col = (f) => Math.min(w - 1, Math.max(0, Math.floor(f * w)));   // pixel column at fraction f
  const row = (f) => Math.min(h - 1, Math.max(0, Math.floor(f * h)));
  const X = (px) => (2 * px) / w - 1;                                     // pixel edge -> clip
  const Y = (px) => (2 * px) / h - 1;
  const dot = (p) => p + dotSize / 2;            // centre of a dotSize-pixel point starting at p
  const dots = [];
  const lines = [];
  const ticks = [];
  // Dotted division lines (except the centre axes), dots every 1/sub division.
  for (let i = 1; i < divX; i++) {
    if (i * 2 === divX) continue;
    const x = X(dot(col(i / divX)));
    for (let k = 0; k <= divY * sub; k++) dots.push(x, Y(dot(row(k / (divY * sub)))));
  }
  for (let j = 1; j < divY; j++) {
    if (j * 2 === divY) continue;
    const y = Y(dot(row(j / divY)));
    for (let k = 0; k <= divX * sub; k++) dots.push(X(dot(col(k / (divX * sub)))), y);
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
  const traceU = uniforms(gl, traceProg, ['u_gain', 'u_offset', 'u_center', 'u_halfSpan', 'u_color']);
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
  gl.bindBuffer(gl.ARRAY_BUFFER, rawBuf);
  gl.enableVertexAttribArray(aRaw);
  gl.vertexAttribPointer(aRaw, 1, gl.SHORT, false, 0, 0); // raw codes -> float, not normalised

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
  let xScratch = new Float32Array(4096);
  let rawScratch = new Int16Array(4096);

  function ensureScratch(n) {
    if (xScratch.length < n) {
      xScratch = new Float32Array(n * 2);
      rawScratch = new Int16Array(n * 2);
    }
  }

  /** Map a CSS-pixel rect to device pixels in GL's bottom-left origin and set viewport+scissor. */
  let paneH = 1; // device-pixel height of the last pane set by usePane
  function usePane(rect) {
    const x = Math.round(rect.x * dpr);
    const w = Math.round((rect.x + rect.w) * dpr) - x;
    const yTop = Math.round(rect.y * dpr);
    const h = Math.round((rect.y + rect.h) * dpr) - yTop;
    const y = gl.drawingBufferHeight - yTop - h;
    gl.viewport(x, y, w, h);
    gl.scissor(x, y, w, h);
    paneH = h;
    return w; // device-pixel width, used to size envelopes
  }

  function setTraceUniforms(scale, color) {
    gl.useProgram(traceProg);
    gl.uniform1f(traceU.u_gain, scale.gain);
    gl.uniform1f(traceU.u_offset, scale.offset);
    gl.uniform1f(traceU.u_center, scale.center);
    gl.uniform1f(traceU.u_halfSpan, 4 * scale.perDiv); // 8 vertical divisions
    gl.uniform4fv(traceU.u_color, color);
  }

  function upload(count) {
    gl.bindBuffer(gl.ARRAY_BUFFER, xBuf);
    gl.bufferData(gl.ARRAY_BUFFER, xScratch.subarray(0, count), gl.STREAM_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, rawBuf);
    gl.bufferData(gl.ARRAY_BUFFER, rawScratch.subarray(0, count), gl.STREAM_DRAW);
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

    /** Draw the 10 x 8 division grid of one pane. */
    drawGrid(rect, color = hexToRgba('#666666'), tickColor = hexToRgba('#B0B0B0')) {
      gl.enable(gl.SCISSOR_TEST);
      const w = usePane(rect);
      const h = paneH;
      const dotSize = Math.max(1, Math.round(dpr));
      const key = `${w}x${h}@${dpr}`;
      gl.bindVertexArray(gridVao);
      if (key !== gridKey) {
        grid = gridGeometry(10, 8, 5, w, h, dpr, dotSize);
        gridKey = key;
        const data = new Float32Array(grid.dots.length + grid.lines.length + grid.ticks.length);
        data.set(grid.dots, 0);
        data.set(grid.lines, grid.dots.length);
        data.set(grid.ticks, grid.dots.length + grid.lines.length);
        gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      }
      gl.useProgram(gridProg);
      gl.uniform4fv(gridU.u_color, color);
      gl.uniform1f(gridU.u_pointSize, dotSize);
      const nDots = grid.dots.length / 2, nLines = grid.lines.length / 2;
      gl.drawArrays(gl.POINTS, 0, nDots);
      gl.drawArrays(gl.LINES, nDots, nLines);
      gl.uniform4fv(gridU.u_color, tickColor);
      gl.drawArrays(gl.LINES, nDots + nLines, grid.ticks.length / 2);
      gl.bindVertexArray(null);
    },

    /**
     * Draw a per-column min/max envelope (from lod.columnEnvelope).
     * @param {{x:number,y:number,w:number,h:number}} rect  Pane in CSS px.
     * @param {Int16Array} env  [min, max] per column; empty columns have min > max.
     * @param {number} columns
     * @param {{gain:number, offset:number, center:number, perDiv:number}} scale
     *        value = gain*raw - offset; center = value at the pane's vertical centre; perDiv = units/div.
     * @param {number[]} color  rgba 0..1
     * @param {number} [x0=0]  normalised x of the first column's left edge
     * @param {number} [x1=1]  normalised x of the last column's right edge
     */
    drawEnvelope(rect, env, columns, scale, color, x0 = 0, x1 = 1) {
      gl.enable(gl.SCISSOR_TEST);
      usePane(rect);
      setTraceUniforms(scale, color);
      ensureScratch(2 * columns);
      gl.bindVertexArray(traceVao);
      // Zig-zag through each run of non-empty columns: min,max | max,min | ... so consecutive
      // columns join with vertical strokes instead of diagonals.
      const dx = (x1 - x0) / columns;
      let n = 0;
      let flip = false;
      const flush = () => {
        if (n > 1) { upload(n); gl.drawArrays(gl.LINE_STRIP, 0, n); }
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
     * @param {Int8Array|Int16Array} raw   raw codes, same length as xs (or `count`)
     */
    drawRaw(rect, xs, raw, count, scale, color) {
      gl.enable(gl.SCISSOR_TEST);
      usePane(rect);
      setTraceUniforms(scale, color);
      ensureScratch(count);
      for (let i = 0; i < count; i++) { xScratch[i] = xs[i]; rawScratch[i] = raw[i]; }
      gl.bindVertexArray(traceVao);
      upload(count);
      gl.drawArrays(count === 1 ? gl.POINTS : gl.LINE_STRIP, 0, count);
      gl.bindVertexArray(null);
    },

    /** Free GPU resources. */
    dispose() {
      for (const b of [xBuf, rawBuf, gridBuf]) gl.deleteBuffer(b);
      gl.deleteVertexArray(traceVao);
      gl.deleteVertexArray(gridVao);
      gl.deleteProgram(traceProg);
      gl.deleteProgram(gridProg);
    },
  };
}
