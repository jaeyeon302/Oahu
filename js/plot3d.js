import { withUnit } from './format.js';

const AXES = ['x', 'y', 'z'];
const BOX_EXTENTS = [1.25, 1, 1];
const GRID_COLOR = '#DADDE1';
const EDGE_COLOR = '#8A9099';
const TEXT_COLOR = '#212121';
const WHITE = '#FFFFFF';
const FONT_SIZE = 11; // px, axis titles, tick labels and the read-out
const FONT_FAMILY = '"Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", "Helvetica Neue", Arial, sans-serif';
const DEG = Math.PI / 180;
const POLE = 1e-6;
const FOV = 35;
const ORTHO_HEIGHT = 4;
const MIN_ORTHO_DISTANCE = 4;
const HOVER_RADIUS = 8;
const FIT_PAD = 4;          // px between the framed box with its labels and the view's edges
const LABEL_LINE = 12;      // px a line of label text takes (FONT)
const LABEL_GAP = 2;        // px at least between two label texts side by side
const LABEL_TEXT = 10;      // px high a label's digits and letters are (FONT), for its overlaps
const REFINE_LIMIT = 10000;
const VIEWS = {
  xy: [POLE, -Math.PI / 2],
  xz: [Math.PI / 2, -Math.PI / 2],
  yz: [Math.PI / 2, 0],
  iso: [Math.acos(1 / Math.sqrt(3)), -Math.PI / 4],
};
const DEFAULT_OPTIONS = {
  projection: 'orthographic',
  equalAspect: false,
  drawMode: 'line',
  maxVertices: 1000000,
};
const OPTION_CHECKS = {
  projection: (value) => value === 'orthographic' || value === 'perspective',
  equalAspect: (value) => typeof value === 'boolean',
  drawMode: (value) => value === 'line' || value === 'points',
  maxVertices: (value) => Number.isSafeInteger(value) && value >= 8,
};

export const I18N = {
  en: {
    'plot3d.title': '{title}',
    'plot3d.axis': '{label}',
    'plot3d.axisUnit': '{label} [{unit}]',
    'plot3d.tick': '{value}',
    'plot3d.point': '#{index}',
    'plot3d.time': 't = {value}',
    'plot3d.series': '{label} = {value}',
  },
  ko: {
    'plot3d.title': '{title}',
    'plot3d.axis': '{label}',
    'plot3d.axisUnit': '{label} [{unit}]',
    'plot3d.tick': '{value}',
    'plot3d.point': '#{index}',
    'plot3d.time': '시간 = {value}',
    'plot3d.series': '{label} = {value}',
  },
};

/** Keep each bucket's first extrema without allocating or sorting per sample. */
export function decimateXYZ(x, y, z, maxVertices) {
  if (!OPTION_CHECKS.maxVertices(maxVertices)) {
    throw new RangeError('maxVertices must be an integer of at least 8.');
  }
  const count = x.length;
  if (count <= maxVertices) {
    const all = new Uint32Array(count);
    for (let i = 0; i < count; i++) all[i] = i;
    return all;
  }

  const buckets = Math.floor((maxVertices - 2) / 6);
  const kept = new Uint32Array(6 * buckets + 2);
  const extrema = new Uint32Array(6);
  let size = 1;
  let start = 0;
  for (let bucket = 1; bucket <= buckets; bucket++) {
    const end = Math.floor(bucket * count / buckets);
    let xMin = start, xMax = start, yMin = start, yMax = start, zMin = start, zMax = start;
    for (let i = start + 1; i < end; i++) {
      const vx = x[i], vy = y[i], vz = z[i];
      if (vx < x[xMin]) xMin = i;
      if (vx > x[xMax]) xMax = i;
      if (vy < y[yMin]) yMin = i;
      if (vy > y[yMax]) yMax = i;
      if (vz < z[zMin]) zMin = i;
      if (vz > z[zMax]) zMax = i;
    }
    extrema[0] = xMin;
    extrema[1] = xMax;
    extrema[2] = yMin;
    extrema[3] = yMax;
    extrema[4] = zMin;
    extrema[5] = zMax;
    extrema.sort();
    for (let j = 0; j < extrema.length; j++) {
      const index = extrema[j];
      if (kept[size - 1] !== index) kept[size++] = index;
    }
    start = end;
  }
  if (kept[size - 1] !== count - 1) kept[size++] = count - 1;
  return kept.subarray(0, size);
}

export function niceTicks(lo, hi, maxTicks = 7) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi ||
      !Number.isSafeInteger(maxTicks) || maxTicks < 2) {
    throw new RangeError('Expected an ordered finite range and at least two ticks.');
  }

  if (hi - lo <= 1e-12 * Math.max(1, Math.abs(lo))) {
    const unit = lo === 0 ? 1 : Math.max(Number.MIN_VALUE, 10 ** Math.floor(Math.log10(Math.abs(lo))));
    hi = Math.max(hi, Math.min(Number.MAX_VALUE, lo + unit / 2));
    lo = Math.max(-Number.MAX_VALUE, lo - unit / 2);
    // A nonzero subnormal can be too small for either half-width to survive rounding.
    if (lo === hi) {
      lo -= unit;
      hi += unit;
    }
  }
  if (lo < 0 && hi > 0 && maxTicks < 3) {
    throw new RangeError('A range that crosses zero needs at least three ticks.');
  }

  const span = hi - lo;
  const average = Number.isFinite(span) ? span / maxTicks : hi / maxTicks - lo / maxTicks;
  for (let power = Math.max(-323, Math.floor(Math.log10(average))); power <= 308; power++) {
    for (const multiplier of [1, 2, 5]) {
      const step = Number(`${multiplier}e${power}`);
      const first = Math.floor(lo / step + 1e-9);
      const last = Math.ceil(hi / step - 1e-9);
      const count = last - first + 1;
      if (count < 2 || count > maxTicks || !Number.isFinite(count)) continue;
      const low = first * step;
      const high = last * step;
      if (!Number.isFinite(low) || !Number.isFinite(high)) continue;
      const values = Array.from({ length: count }, (_, i) => {
        const value = (first + i) * step;
        const clean = Number(value.toPrecision(12));
        return Number.isFinite(clean) ? clean : value;
      });
      return { lo: low || 0, hi: high || 0, step, values };
    }
  }

  // At the limits of Float64, an outward 1/2/5 tick can be unrepresentable.
  return { lo, hi, step: Number.isFinite(span) ? span : Math.max(-lo, hi), values: [lo, hi] };
}

export function formatTick(value, step) {
  const decimals = Math.min(100, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
  return value.toFixed(decimals).replace(/^-(0(?:\.0+)?)$/, '$1');
}

const SI_SCALES = [
  [1e9, 1e-9, 'G'],
  [1e6, 1e-6, 'M'],
  [1e3, 1e-3, 'k'],
  [1, 1, ''],
  [1e-3, 1e3, 'm'],
  [1e-6, 1e6, 'µ'],
  [1e-9, 1e9, 'n'],
  [0, 1e12, 'p'],
];

export function siScale(maxAbs) {
  if (maxAbs === 0) return { factor: 1, prefix: '' };
  const [, factor, prefix] = SI_SCALES.find(([threshold]) => maxAbs >= threshold);
  return { factor, prefix };
}

export function formatSI(value, unit, digits = 4) {
  const { factor, prefix } = siScale(Math.abs(value));
  const precise = (value * factor).toPrecision(digits);
  const [significand, exponent] = precise.split('e');
  const trimmed = significand.includes('.') ? significand.replace(/0+$/, '').replace(/\.$/, '') : significand;
  const number = exponent === undefined ? trimmed : `${trimmed}e${exponent}`;
  const suffix = prefix + unit;
  return withUnit(number, suffix); // narrow gap between number and unit (format.js)
}

export function nearestPoint(screen, count, px, py, maxDist) {
  let best = -1;
  let distance = maxDist * maxDist;
  let depth = Infinity;
  for (let i = 0, offset = 0; i < count; i++, offset += 3) {
    const ndcZ = screen[offset + 2];
    if (!(Math.abs(ndcZ) <= 1)) continue;
    const dx = screen[offset] - px;
    const dy = screen[offset + 1] - py;
    const squared = dx * dx + dy * dy;
    if (squared < distance || (squared === distance && ndcZ < depth)) {
      best = i;
      distance = squared;
      depth = ndcZ;
    }
  }
  return best;
}

export function backPlaneSides(viewDir) {
  return {
    x: viewDir.x >= 0 ? 1 : -1,
    y: viewDir.y >= 0 ? 1 : -1,
    z: viewDir.z >= 0 ? 1 : -1,
  };
}

export function viewHeightFromDistance(distance, fovDeg) {
  return 2 * Math.tan(fovDeg * DEG / 2) * distance;
}

export function distanceFromViewHeight(viewHeight, fovDeg) {
  return viewHeight / (2 * Math.tan(fovDeg * DEG / 2));
}

/**
 * View height of a framing (pure): `base`, or larger (the box smaller) up to `most` x `base` so
 * that the box and its labels fit the view. `fit(viewHeight)` says 'fit', 'over' (something
 * sticks out) or 'lost' (the box is so small that an axis loses its labels); a larger height goes
 * from 'over' to 'fit' to 'lost'. The smallest height that fits (bisected to `steps` halvings);
 * `base` when none does (the labels cannot all fit the view: the box keeps its size, and the
 * labels that do not fit are left out).
 * @param {number} base
 * @param {(viewHeight:number) => ('fit'|'over'|'lost')} fit
 */
export function fitViewHeight(base, fit, { most = 2, steps = 16 } = {}) {
  if (fit(base) !== 'over') return base;
  let lo = base, hi = base * most;
  let state = fit(hi);
  if (state === 'over') return base;
  for (let k = 0; k < steps; k++) {
    const mid = (lo + hi) / 2;
    const at = fit(mid);
    if (at === 'over') lo = mid;
    else { hi = mid; state = at; }
  }
  return state === 'fit' ? hi : base;
}

/**
 * The rectangle {x0, y0, x1, y1} around points ({x, y}) and centred texts ({x, y, w}: the middle of
 * a line `lineHeight` px high and w px wide).
 */
export function extentOf(points, texts, lineHeight = 0) {
  const e = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const add = (x0, y0, x1, y1) => {
    e.x0 = Math.min(e.x0, x0); e.y0 = Math.min(e.y0, y0);
    e.x1 = Math.max(e.x1, x1); e.y1 = Math.max(e.y1, y1);
  };
  for (const p of points) add(p.x, p.y, p.x, p.y);
  for (const t of texts) add(t.x - t.w / 2, t.y - lineHeight / 2, t.x + t.w / 2, t.y + lineHeight / 2);
  return e;
}

/**
 * The least move (px) that brings the span lo..hi inside 0..size, `pad` px from its ends; one
 * longer than the room is centred. The part keep[0]..keep[1] of it (the box without its labels)
 * stays inside whatever the rest does; when that part alone is longer than the room, it is
 * centred.
 */
export function shiftInto(lo, hi, size, pad = 0, keep = [lo, hi]) {
  if (!(hi >= lo)) return 0;
  const [k0, k1] = keep;
  if (!(k1 >= k0)) return shiftInto(lo, hi, size, pad);
  if (k1 - k0 > size - 2 * pad) return size / 2 - (k0 + k1) / 2;
  const move = hi - lo > size - 2 * pad ? size / 2 - (lo + hi) / 2
    : lo < pad ? pad - lo : hi > size - pad ? size - pad - hi : 0;
  return Math.min(size - pad - k1, Math.max(pad - k0, move));
}

/**
 * Columns of the hovered point's read-out (pure): its lines (`widths` px wide, `lineHeight` px
 * apart) in one column when they fit `height` px with `pad` px above and below, else in as many
 * columns as needed (a short view), `gap` px apart, top to bottom then left to right.
 * @returns {{rows:number, cols:number, colWidths:number[], w:number, h:number}}  w and h without
 *          the padding
 */
export function readoutLayout(widths, height, { lineHeight = 15, pad = 5, gap = 12 } = {}) {
  const n = widths.length;
  const fit = Math.max(1, Math.floor((height - 2 * pad) / lineHeight));
  const cols = Math.max(1, Math.ceil(n / fit));
  const rows = Math.ceil(n / cols);
  const colWidths = Array.from({ length: cols }, (_, c) => Math.max(0, ...widths.slice(c * rows, (c + 1) * rows)));
  return { rows, cols, colWidths, w: colWidths.reduce((a, b) => a + b, 0) + gap * (cols - 1), h: rows * lineHeight };
}

function validateData(data) {
  if (!data || !(data.t instanceof Float64Array) || data.t.length < 2 ||
      typeof data.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(data.color) ||
      (data.title !== undefined && typeof data.title !== 'string')) {
    throw new TypeError('Expected a Float64 time array, a hex color, and an optional string title.');
  }
  let timeAxes = 0;
  const axes = AXES.map((name) => {
    const axis = data[name];
    if (!axis || typeof axis.label !== 'string' || typeof axis.unit !== 'string') {
      throw new TypeError('Each axis needs a string label and unit.');
    }
    if (axis.kind === 'time') {
      timeAxes++;
      return { ...axis, values: data.t };
    }
    if (axis.kind !== 'series' || !(axis.values instanceof Float32Array) ||
        axis.values.length !== data.t.length) {
      throw new TypeError('Series axes need aligned Float32 value arrays.');
    }
    return { ...axis };
  });
  if (timeAxes > 1) throw new TypeError('At most one axis can use time.');

  // Indexed loops: a million points per pane, several panes after each settled window (for...of
  // over a typed array is several times slower).
  const t = data.t;
  let prior = -Infinity;
  for (let i = 0; i < t.length; i++) {
    const time = t[i];
    if (!Number.isFinite(time) || time < prior) {
      throw new TypeError('Time must be finite and non-decreasing.');
    }
    prior = time;
  }
  for (const axis of axes) {
    let lo = Infinity;
    let hi = -Infinity;
    const values = axis.values;
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (!Number.isFinite(value)) throw new TypeError('Series values must be finite.');
      if (value < lo) lo = value;
      if (value > hi) hi = value;
    }
    axis.ticks = niceTicks(lo, hi);
    axis.range = axis.ticks.hi - axis.ticks.lo;
    axis.halfRange = axis.ticks.hi / 2 - axis.ticks.lo / 2;
    const { factor, prefix } = siScale(Math.max(Math.abs(axis.ticks.lo), Math.abs(axis.ticks.hi)));
    axis.displayUnit = prefix + axis.unit;
    axis.tickText = axis.ticks.values.map((value) => formatTick(value * factor, axis.ticks.step * factor));
  }
  return axes;
}

function validateOptions(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new TypeError('Expected a plot options object.');
  }
  for (const key of Reflect.ownKeys(patch)) {
    if (!Object.hasOwn(OPTION_CHECKS, key) || !OPTION_CHECKS[key](patch[key])) {
      throw new TypeError(`Invalid plot option: ${String(key)}.`);
    }
  }
}

function validateState(state) {
  if (!state || state.v !== 1 || !Array.isArray(state.target) || state.target.length !== 3 ||
      ![...state.target, state.azimuth, state.polar, state.viewHeight].every(Number.isFinite) ||
      state.polar < 0 || state.polar > Math.PI || state.viewHeight <= 0 ||
      !OPTION_CHECKS.projection(state.projection) || !OPTION_CHECKS.equalAspect(state.equalAspect) ||
      !OPTION_CHECKS.drawMode(state.drawMode)) {
    throw new TypeError('Invalid plot camera state.');
  }
}

function mapValue(axis, value, extent) {
  const low = axis.ticks.lo;
  const fraction = Number.isFinite(axis.range)
    ? (value - low) / axis.range
    : (value / 2 - low / 2) / axis.halfRange;
  return (2 * fraction - 1) * extent;
}

function boxEdges(extents, axis) {
  const a = (axis + 1) % 3;
  const b = (axis + 2) % 3;
  const edges = [];
  for (const sideA of [-1, 1]) {
    for (const sideB of [-1, 1]) {
      const start = [0, 0, 0];
      start[axis] = -extents[axis];
      start[a] = sideA * extents[a];
      start[b] = sideB * extents[b];
      const end = start.slice();
      end[axis] = extents[axis];
      edges.push([start, end]);
    }
  }
  return edges;
}

function gridVertices(extents, axes, plane, side) {
  const vertices = [];
  for (const axis of [(plane + 1) % 3, (plane + 2) % 3]) {
    const along = 3 - plane - axis;
    // The outline supplies the grid lines at the two range endpoints.
    for (const value of axes[axis].ticks.values.slice(1, -1)) {
      const start = [0, 0, 0];
      start[plane] = side * extents[plane];
      start[axis] = mapValue(axes[axis], value, extents[axis]);
      start[along] = -extents[along];
      const end = start.slice();
      end[along] = extents[along];
      vertices.push(...start, ...end);
    }
  }
  return vertices;
}

function projectPositions(positions, screen, matrix, width, height, count = positions.length / 3) {
  const [a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p] = matrix.elements;
  const hw = width / 2;
  const hh = height / 2;
  for (let offset = 0; offset < count * 3; offset += 3) {
    const x = positions[offset], y = positions[offset + 1], z = positions[offset + 2];
    const inverseW = 1 / (d * x + h * y + l * z + p);
    screen[offset] = (1 + (a * x + e * y + i * z + m) * inverseW) * hw;
    screen[offset + 1] = (1 - (b * x + f * y + j * z + n) * inverseW) * hh;
    screen[offset + 2] = inverseW > 0 ? (c * x + g * y + k * z + o) * inverseW : Infinity;
  }
}

function writePositions(output, axes, extents, count, indices, start = 0) {
  const [x, y, z] = axes;
  for (let i = 0, offset = 0; i < count; i++, offset += 3) {
    const index = indices ? indices[i] : start + i;
    output[offset] = mapValue(x, x.values[index], extents[0]);
    output[offset + 1] = mapValue(y, y.values[index], extents[1]);
    output[offset + 2] = mapValue(z, z.values[index], extents[2]);
  }
}

export async function createPlot3D({
  canvas,
  renderer,
  t = (key) => I18N.en[key] ?? key,
  onStateChange,
  onHover,
  fontFamily = () => FONT_FAMILY, // CSS font family of the labels, asked again by render() (call it after a change)
}) {
  const [THREE, { OrbitControls }] = await Promise.all([
    import('three'),
    import('three/addons/controls/OrbitControls.js'),
  ]);
  const doc = canvas.ownerDocument;
  const win = doc.defaultView;
  // The labels' canvas font (axis titles, ticks, read-out): FONT_SIZE px in fontFamily(), taken
  // again by render(). Whatever measures or draws label text sets this one.
  const labelFont = () => `${FONT_SIZE}px ${fontFamily()}`;
  let FONT = labelFont();
  const visible = canvas.getContext('2d', { alpha: false });
  if (!visible) throw new Error('The plot canvas must provide a 2D context.');
  const baseCanvas = doc.createElement('canvas');
  const base = baseCanvas.getContext('2d', { alpha: false });
  const surface = renderer.domElement;
  const listeners = new AbortController();
  const originalTouchAction = canvas.style.touchAction;
  const originalCursor = canvas.style.cursor;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(WHITE);
  // let: copies replace them after a lost context came back (renewObjects).
  let gridMaterial = new THREE.LineBasicMaterial({ color: GRID_COLOR, toneMapped: false });
  let edgeMaterial = new THREE.LineBasicMaterial({ color: EDGE_COLOR, toneMapped: false });
  let lineMaterial = new THREE.LineBasicMaterial({ toneMapped: false });
  let pointMaterial = new THREE.PointsMaterial({ size: 1, sizeAttenuation: false, toneMapped: false });
  const ortho = new THREE.OrthographicCamera(-2, 2, 2, -2, 0, 1e6);
  const perspective = new THREE.PerspectiveCamera(FOV, 1, 1e-4, 1e6);
  ortho.up.set(0, 0, 1);
  perspective.up.set(0, 0, 1);
  // Copies posed by framedPose to try view heights without moving the view.
  const fitOrtho = ortho.clone();
  const fitPerspective = perspective.clone();
  const viewProjection = new THREE.Matrix4();
  const screenProjection = new THREE.Matrix4();
  const offset = new THREE.Vector3();
  const labelPoint = new THREE.Vector3();
  const refinePositions = new Float64Array(REFINE_LIMIT * 3);
  const refineScreen = new Float32Array(REFINE_LIMIT * 3);

  let options = { ...DEFAULT_OPTIONS };
  let camera = ortho;
  let controls;
  let data = null;
  let axes = null;
  let indices;
  let trajectory;
  let screen;
  let screenValid = false;
  let extents = BOX_EXTENTS;
  let edges;
  let guides = [];
  let width = 0, height = 0;
  let observedRect;
  let ratio = 0;
  let dprQuery;
  let sceneDirty = true;
  let overlayDirty = true;
  let baseReady = false;
  let contextLost = false;
  let disposed = false;
  let frameId = null;
  let damping = false;
  let gesture = false;
  let transition = null;
  let statePending = false;
  let stateTimer;
  let pointer = null;
  let hovered = null;
  let touch = null;
  let lastTap = null;
  // The view (VIEWS) the camera is framed for (framedPose) until a gesture moves it: framed again
  // when the canvas's size, the data or the box changes (reframe). Kept in the camera state
  // (getState `framed`), so that a view mounted again or a session opened in another window is
  // framed for its own size.
  let framing = 'iso';

  function translate(key, fields) {
    return t(`plot3d.${key}`).replace(/\{(\w+)\}/g, (match, name) => fields[name] ?? match);
  }

  function sizeCamera(aspect) {
    ortho.left = -ORTHO_HEIGHT * aspect / 2;
    ortho.right = ORTHO_HEIGHT * aspect / 2;
    ortho.updateProjectionMatrix();
    perspective.aspect = aspect;
    perspective.updateProjectionMatrix();
  }

  function getState() {
    offset.subVectors(camera.position, controls.target);
    const horizontal = Math.hypot(offset.x, offset.y);
    return {
      v: 1,
      projection: options.projection,
      target: controls.target.toArray(),
      azimuth: Math.atan2(offset.y, offset.x),
      polar: Math.atan2(horizontal, offset.z),
      viewHeight: camera === ortho
        ? (ortho.top - ortho.bottom) / ortho.zoom
        : viewHeightFromDistance(Math.hypot(horizontal, offset.z), FOV),
      equalAspect: options.equalAspect,
      drawMode: options.drawMode,
      ...(framing ? { framed: framing } : {}),
    };
  }

  function applyPose({ target, azimuth, polar, viewHeight }) {
    const phi = Math.max(POLE, Math.min(Math.PI - POLE, polar));
    const distance = camera === ortho
      ? Math.max(MIN_ORTHO_DISTANCE, camera.position.distanceTo(controls.target))
      : distanceFromViewHeight(viewHeight, FOV);
    const radius = distance * Math.sin(phi);
    controls.target.fromArray(target);
    camera.position.set(radius * Math.cos(azimuth), radius * Math.sin(azimuth), distance * Math.cos(phi));
    camera.position.add(controls.target);
    camera.lookAt(controls.target);
    if (camera === ortho) {
      ortho.zoom = ORTHO_HEIGHT / viewHeight;
      ortho.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
    sceneDirty = true;
  }

  function queueState() {
    win.clearTimeout(stateTimer);
    if (!onStateChange || !statePending || gesture || damping || transition || disposed) return;
    stateTimer = win.setTimeout(() => {
      statePending = false;
      onStateChange(getState());
    }, 200);
  }

  function stateChanged() {
    statePending = true;
    queueState();
  }

  function reconnectControls(target) {
    controls?.dispose();
    // The constructor updates the camera around the default target. Restore the chosen pose
    // afterwards, without carrying damping from an earlier drag into a programmatic view.
    const position = camera.position.clone();
    const orientation = camera.quaternion.clone();
    controls = new OrbitControls(camera, canvas);
    canvas.style.cursor = originalCursor; // (OrbitControls sets 'auto', over the page's own cursor)
    controls.target.fromArray(target);
    camera.position.copy(position);
    camera.quaternion.copy(orientation);
    camera.updateMatrixWorld();
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.zoomToCursor = true;
    controls.screenSpacePanning = true;
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI;
    controls.minDistance = 0.001;
    controls.maxDistance = 1e5;
    controls.minZoom = 1e-5;
    controls.maxZoom = 1e5;
    gesture = false;
    damping = false;
    controls.addEventListener('start', () => {
      gesture = true;
      cancelTransition();
      queueState();
    });
    controls.addEventListener('change', () => {
      // The user moved the camera (a press alone does not): it stays where they leave it.
      if (gesture) framing = null;
      damping = true;
      stateChanged();
      render();
    });
    controls.addEventListener('end', () => {
      gesture = false;
      queueState();
    });
  }

  function changeProjection(state) {
    const previous = camera;
    camera = options.projection === 'orthographic' ? ortho : perspective;
    if (camera === previous) return false;
    camera.position.copy(previous.position);
    camera.quaternion.copy(previous.quaternion);
    reconnectControls(state.target);
    return true;
  }

  function rebuildGuides() {
    for (const guide of guides) {
      scene.remove(guide);
      guide.geometry.dispose();
    }
    extents = BOX_EXTENTS;
    if (options.equalAspect && axes?.every((axis) => axis.unit === axes[0].unit)) {
      const size = axes.map((axis) => axis.range);
      const ranges = size.every(Number.isFinite) ? size : axes.map((axis) => axis.halfRange);
      const largest = Math.max(...ranges);
      extents = ranges.map((range) => BOX_EXTENTS[0] * (range / largest));
    }

    edges = AXES.map((_, axis) => boxEdges(extents, axis));
    const edgeVertices = edges.flat(3);
    const makeGuide = (vertices, material) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      const line = new THREE.LineSegments(geometry, material);
      line.frustumCulled = false;
      scene.add(line);
      return line;
    };
    guides = [makeGuide(edgeVertices, edgeMaterial)];
    guides[0].renderOrder = 1;
    if (axes) {
      AXES.forEach((_, plane) => {
        for (const side of [-1, 1]) {
          guides.push(makeGuide(gridVertices(extents, axes, plane, side), gridMaterial));
        }
      });
    }
  }

  function updateTrajectory(reduce, remap) {
    if (!data) return;
    if (reduce) {
      indices = decimateXYZ(axes[0].values, axes[1].values, axes[2].values, options.maxVertices);
    }
    let geometry = trajectory?.geometry;
    let position = geometry?.getAttribute('position');
    if (!position || position.count !== indices.length) {
      geometry?.dispose();
      geometry = new THREE.BufferGeometry();
      position = new THREE.BufferAttribute(new Float32Array(indices.length * 3), 3);
      geometry.setAttribute('position', position);
      screen = new Float32Array(indices.length * 3);
    }
    if (reduce || remap) {
      writePositions(position.array, axes, extents, indices.length, indices);
      position.needsUpdate = true;
      lineMaterial.color.set(data.color);
      pointMaterial.color.copy(lineMaterial.color);
      screenValid = false;
    }
    if (trajectory?.geometry !== geometry || trajectory.isPoints !== (options.drawMode === 'points')) {
      if (trajectory) scene.remove(trajectory);
      trajectory = options.drawMode === 'points'
        ? new THREE.Points(geometry, pointMaterial)
        : new THREE.Line(geometry, lineMaterial);
      trajectory.frustumCulled = false;
      trajectory.renderOrder = 2;
      scene.add(trajectory);
    }
  }

  function setData(next) {
    const checkedAxes = validateData(next);
    data = next;
    axes = checkedAxes;
    rebuildGuides();
    updateTrajectory(true, true);
    clearHover();
    reframe(); // new labels
    render();
  }

  function setOptions(patch) {
    validateOptions(patch);
    const before = getState();
    const previous = options;
    options = { ...options, ...patch };
    const projectionChanged = changeProjection(before);
    const remap = options.equalAspect !== previous.equalAspect;
    const reduce = options.maxVertices !== previous.maxVertices;
    const modeChanged = options.drawMode !== previous.drawMode;
    if (projectionChanged) {
      cancelTransition();
      const orientation = camera.quaternion.clone();
      applyPose(before);
      camera.quaternion.copy(orientation);
    }
    if (remap) rebuildGuides();
    if (remap || reduce || modeChanged) updateTrajectory(reduce, remap);
    if (projectionChanged || remap) reframe();
    if (projectionChanged || remap || modeChanged) stateChanged();
    if (projectionChanged || remap || reduce || modeChanged) render();
  }

  function setState(state) {
    validateState(state);
    const before = getState();
    transition = null;
    // A framed camera (an older state has no `framed`, an unknown one counts as none) is framed
    // again for this view's size.
    framing = typeof state.framed === 'string' && Object.hasOwn(VIEWS, state.framed) ? state.framed : null;
    const remap = options.equalAspect !== state.equalAspect;
    const modeChanged = options.drawMode !== state.drawMode;
    options = {
      ...options,
      projection: state.projection,
      equalAspect: state.equalAspect,
      drawMode: state.drawMode,
    };
    if (!changeProjection(before)) reconnectControls(before.target);
    applyPose(state);
    if (remap) rebuildGuides();
    if (remap || modeChanged) updateTrajectory(false, remap);
    if (framing) applyPose(framedPose(framing));
    stateChanged();
    render();
  }

  function cancelTransition() {
    if (!transition) return;
    transition = null;
    framing = null; // left half-way
    stateChanged();
  }

  /** `cam` (fitOrtho or fitPerspective) at `pose` for a view of aspect `aspect`, as applyPose would. */
  function poseCamera(cam, { target, azimuth, polar, viewHeight }, aspect) {
    const phi = Math.max(POLE, Math.min(Math.PI - POLE, polar));
    const distance = cam === fitOrtho ? 4 * MIN_ORTHO_DISTANCE : distanceFromViewHeight(viewHeight, FOV);
    const radius = distance * Math.sin(phi);
    cam.position.set(target[0] + radius * Math.cos(azimuth), target[1] + radius * Math.sin(azimuth),
      target[2] + distance * Math.cos(phi));
    cam.lookAt(target[0], target[1], target[2]);
    if (cam === fitOrtho) {
      cam.left = -ORTHO_HEIGHT * aspect / 2;
      cam.right = ORTHO_HEIGHT * aspect / 2;
      cam.zoom = ORTHO_HEIGHT / viewHeight;
    } else {
      cam.aspect = aspect;
    }
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  /**
   * The camera pose of view `name`: the box in the middle, as large as before in a large view;
   * in a small one smaller, so that the box, its tick labels and axis titles (fixed px) fit inside
   * the view (fitViewHeight), FIT_PAD px from its edges, and moved as little as needed to bring
   * them in (the target leaves the box's centre then: shiftInto). In a view too small for that
   * (the box would have to be less than half as large, or an axis would lose its labels), the box
   * as large as before, inside the view, and moved to bring in as many labels as it can: the
   * others are left out (labelLayout `inside`).
   */
  function framedPose(name) {
    const [polar, azimuth] = VIEWS[name];
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const aspect = w / (h || 1) || 1;
    const pose = { target: [0, 0, 0], polar, azimuth, viewHeight: 2.7 * Math.hypot(...BOX_EXTENTS) / Math.min(1, aspect) };
    if (!(w > 0 && h > 0)) return pose;
    const cam = options.projection === 'perspective' ? fitPerspective : fitOrtho;
    const widths = new Map();
    base.font = FONT;
    const measure = (text) => {
      if (!widths.has(text)) widths.set(text, base.measureText(text).width);
      return widths.get(text);
    };
    const corners = [];
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) corners.push([x * extents[0], y * extents[1], z * extents[2]]);
    let labeled = -1; // axes with labels at the base framing
    const extentAt = (viewHeight) => {
      poseCamera(cam, { ...pose, viewHeight }, aspect);
      const labels = labelLayout(w, h, cam, measure);
      const box = corners.map((c) => project(c, w, h, cam));
      return { labels, box: extentOf(box, []), e: extentOf(box, labels.texts, LABEL_LINE) };
    };
    pose.viewHeight = fitViewHeight(pose.viewHeight, (viewHeight) => {
      const { labels, e } = extentAt(viewHeight);
      if (labeled < 0) labeled = labels.axes;
      if (labels.axes < labeled) return 'lost';
      return e.x1 - e.x0 <= w - 2 * FIT_PAD && e.y1 - e.y0 <= h - 2 * FIT_PAD ? 'fit' : 'over';
    });
    // Move the view (its target, in the screen's plane) so that the labels are inside, the box
    // in any case.
    const { e, box } = extentAt(pose.viewHeight);
    const scale = h / pose.viewHeight; // px per unit at the target
    const right = -shiftInto(e.x0, e.x1, w, FIT_PAD, [box.x0, box.x1]) / scale;
    const up = shiftInto(e.y0, e.y1, h, FIT_PAD, [box.y0, box.y1]) / scale;
    const m = cam.matrixWorld.elements; // columns: the camera's right, up
    pose.target = [0, 1, 2].map((i) => right * m[i] + up * m[4 + i]);
    return pose;
  }

  /** The camera framed again for its view (framing) when nothing has moved it. */
  function reframe() {
    if (!framing || transition) return;
    applyPose(framedPose(framing));
    stateChanged();
  }

  function setView(name, { animate = true } = {}) {
    if (!Object.hasOwn(VIEWS, name)) throw new TypeError('Unknown plot view.');
    const from = getState();
    const to = framedPose(name);
    framing = name;
    reconnectControls(from.target);
    if (animate) {
      const delta = to.azimuth - from.azimuth;
      const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
      transition = { from, to, turn, start: win.performance.now() };
    } else {
      transition = null;
      applyPose(to);
      stateChanged();
    }
    render();
  }

  function reset() {
    setView('iso', { animate: false });
  }

  function stepTransition(now) {
    const { from, to, turn, start } = transition;
    const progress = Math.max(0, (now - start) / 300);
    if (progress >= 1) {
      transition = null;
      applyPose(framing ? framedPose(framing) : to); // (the view may have changed size meanwhile)
      stateChanged();
      return;
    }
    const mix = progress * progress * (3 - 2 * progress);
    applyPose({
      target: from.target.map((value, i) => value + (to.target[i] - value) * mix),
      polar: from.polar + (to.polar - from.polar) * mix,
      azimuth: from.azimuth + turn * mix,
      viewHeight: from.viewHeight + (to.viewHeight - from.viewHeight) * mix,
    });
  }

  function drawScene(context, pixelWidth, pixelHeight) {
    if (guides.length > 1) {
      if (camera === perspective) offset.copy(camera.position).negate();
      else camera.getWorldDirection(offset);
      const sides = backPlaneSides(offset);
      AXES.forEach((axis, i) => {
        guides[1 + 2 * i].visible = sides[axis] === -1;
        guides[2 + 2 * i].visible = sides[axis] === 1;
      });
    }
    if (surface.width < pixelWidth || surface.height < pixelHeight) {
      renderer.setSize(Math.max(surface.width, pixelWidth), Math.max(surface.height, pixelHeight), false);
    }
    renderer.setViewport(0, 0, pixelWidth, pixelHeight);
    renderer.setScissor(0, 0, pixelWidth, pixelHeight);
    renderer.setScissorTest(true);
    try {
      // A solid scene background forces an opaque white clear inside the scissor.
      renderer.render(scene, camera);
    } finally {
      renderer.setScissorTest(false);
    }
    context.drawImage(surface, 0, surface.height - pixelHeight, pixelWidth, pixelHeight,
      0, 0, pixelWidth, pixelHeight);
  }

  function project([x, y, z], w, h, cam = camera) {
    labelPoint.set(x, y, z).project(cam);
    return {
      x: (1 + labelPoint.x) * w / 2,
      y: (1 - labelPoint.y) * h / 2,
      z: labelPoint.z,
    };
  }

  /**
   * Tick marks ([x0, y0, x1, y1]) and texts ({text, x, y, w}: centred on x, y, w px wide) of the
   * axes in a w x h px view through `cam`, texts measured by `measure`, and how many axes have
   * their title: drawLabels draws them, framedPose keeps them inside the view. A text that would
   * touch one laid out before it is left out (the titles go first; in a small view every other
   * tick label goes, or a title that would run into another one), and with `inside` one that is
   * not wholly inside the view (rather than cut by its edge).
   */
  function labelLayout(w, h, cam, measure, { inside = false } = {}) {
    const marks = [];
    const texts = [];
    const ticks = [];
    const titles = [];
    if (!axes) return { marks, texts, axes: 0 };
    const center = project([0, 0, 0], w, h, cam);
    for (let axis = 0; axis < 3; axis++) {
      const candidates = edges[axis].map(([start, end]) => {
        const a = project(start, w, h, cam);
        const b = project(end, w, h, cam);
        return { start, a, b, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      }).filter(({ a, b }) => Math.abs(a.z) <= 1 && Math.abs(b.z) <= 1);
      candidates.sort(axis === 2
        ? (a, b) => a.x - b.x || b.y - a.y
        : (a, b) => Math.abs(a.y - b.y) < 0.01 ? a.x - b.x : b.y - a.y);
      if (!candidates.length) continue;
      const { start, a, b, x, y } = candidates[0];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 20) continue;
      let nx = (a.y - b.y) / length;
      let ny = (b.x - a.x) / length;
      if (nx * (x - center.x) + ny * (y - center.y) < 0) {
        nx = -nx;
        ny = -ny;
      }

      const info = axes[axis];
      let tickExtent = 0;
      const point = start.slice();
      const mine = [];
      for (let i = 0; i < info.ticks.values.length; i++) {
        point[axis] = mapValue(info, info.ticks.values[i], extents[axis]);
        const tick = project(point, w, h, cam);
        const label = translate('tick', { value: info.tickText[i] });
        const width = measure(label);
        const half = (Math.abs(nx) * width + Math.abs(ny) * 11) / 2;
        tickExtent = Math.max(tickExtent, half);
        marks.push([tick.x, tick.y, tick.x + 4 * nx, tick.y + 4 * ny]);
        mine.push({ text: label, x: tick.x + (8 + half) * nx, y: tick.y + (8 + half) * ny, w: width });
      }
      ticks.push(...mine.splice(0, 1), ...mine.splice(-1, 1), ...mine);
      const unit = info.displayUnit;
      const title = translate(unit ? 'axisUnit' : 'axis', { label: info.label, unit });
      const titleWidth = measure(title);
      const titleHalf = (Math.abs(nx) * titleWidth + Math.abs(ny) * 11) / 2;
      const spacing = 14 + 2 * tickExtent + titleHalf;
      titles.push({ text: title, x: x + spacing * nx, y: y + spacing * ny, w: titleWidth });
    }
    // Boxes of the texts laid out so far, LABEL_GAP px wider on each side: two axes whose end ticks
    // meet at a box corner label it once (their labels would print over each other, e.g. "6" and
    // "6" as "66"), and the tick labels of an axis do not run together ("-4-2024"). An axis's end
    // ticks go first: they show its range when the others do not all fit.
    const taken = [];
    const place = (t) => {
      const box = [t.x - t.w / 2 - LABEL_GAP, t.y - LABEL_TEXT / 2, t.x + t.w / 2 + LABEL_GAP, t.y + LABEL_TEXT / 2];
      if (taken.some((q) => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1])) return false;
      if (inside && (t.x - t.w / 2 < 0 || t.x + t.w / 2 > w || t.y - LABEL_LINE / 2 < 0 || t.y + LABEL_LINE / 2 > h)) return false;
      taken.push(box);
      texts.push(t);
      return true;
    };
    const labeled = titles.filter(place).length;
    ticks.forEach(place);
    return { marks, texts, axes: labeled };
  }

  function drawLabels(context, w, h) {
    context.font = FONT;
    context.fillStyle = TEXT_COLOR;
    if (data?.title) {
      context.textAlign = 'left';
      context.textBaseline = 'top';
      context.fillText(translate('title', { title: data.title }), 8, 8, Math.max(1, w - 16));
    }
    if (!axes) return;
    const { marks, texts } = labelLayout(w, h, camera, (text) => context.measureText(text).width, { inside: true });
    context.strokeStyle = EDGE_COLOR;
    context.lineWidth = 1;
    context.beginPath();
    for (const [x0, y0, x1, y1] of marks) {
      context.moveTo(x0, y0);
      context.lineTo(x1, y1);
    }
    context.stroke();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (const text of texts) context.fillText(text.text, text.x, text.y);
  }

  function clearHover() {
    if (!hovered) return;
    hovered = null;
    onHover?.(null);
  }

  function findHover() {
    if (!pointer || !screenValid || !baseReady) {
      clearHover();
      return;
    }
    const { x, y } = pointer;
    const hit = nearestPoint(screen, indices.length, x, y, HOVER_RADIUS);
    if (hit < 0) {
      clearHover();
      return;
    }
    const index = indices[hit];
    let low = indices[Math.max(0, hit - 1)];
    const high = indices[Math.min(indices.length - 1, hit + 1)];
    const count = Math.min(REFINE_LIMIT, high - low + 1);
    low = Math.max(low, Math.min(high - count + 1, index - Math.floor(count / 2)));
    writePositions(refinePositions, axes, extents, count, null, low);
    projectPositions(refinePositions, refineScreen, viewProjection, width, height, count);
    const refined = nearestPoint(refineScreen, count, x, y, HOVER_RADIUS);
    const result = refined < 0 ? index : low + refined;
    const marker = refined < 0 ? screen : refineScreen;
    const markerOffset = (refined < 0 ? hit : refined) * 3;
    const changed = hovered?.info.index !== result;
    hovered = {
      x: marker[markerOffset],
      y: marker[markerOffset + 1],
      info: {
        index: result,
        t: data.t[result],
        x: axes[0].values[result],
        y: axes[1].values[result],
        z: axes[2].values[result],
      },
    };
    if (changed) onHover?.({ ...hovered.info });
  }

  function drawHover() {
    if (!hovered) return;
    const { x, y, info } = hovered;
    visible.beginPath();
    visible.arc(x, y, 4, 0, 2 * Math.PI);
    visible.fillStyle = data.color;
    visible.fill();
    visible.lineWidth = 1.5;
    visible.strokeStyle = WHITE;
    visible.stroke();

    const lines = [
      translate('point', { index: info.index }),
      translate('time', { value: formatSI(info.t, 's') }),
    ];
    axes.forEach((axis, i) => {
      if (axis.kind === 'series') {
        lines.push(translate('series', { label: axis.label, value: formatSI(info[AXES[i]], axis.unit) }));
      }
    });
    // In a short view its lines go side by side (readoutLayout), each line kept whole.
    const box = readoutLayout(lines.map((line) => visible.measureText(line).width), height - 2);
    const boxWidth = Math.min(width - 2, 12 + box.w);
    const boxHeight = Math.min(height - 2, box.h + 10);
    if (boxWidth <= 12 || boxHeight <= 10) return;
    const left = Math.min(width - boxWidth - 1, Math.max(1, pointer.x + 12));
    const top = Math.min(height - boxHeight - 1, Math.max(1, pointer.y + 12));
    visible.fillStyle = WHITE;
    visible.fillRect(left, top, boxWidth, boxHeight);
    visible.strokeStyle = TEXT_COLOR;
    visible.lineWidth = 1;
    visible.strokeRect(left, top, boxWidth, boxHeight);
    visible.fillStyle = TEXT_COLOR;
    visible.textAlign = 'left';
    visible.textBaseline = 'middle';
    let column = left + 6;
    box.colWidths.forEach((colWidth, c) => {
      lines.slice(c * box.rows, (c + 1) * box.rows).forEach((line, i) => {
        visible.fillText(line, column, top + 5 + (i + 0.5) * 15, Math.max(1, left + boxWidth - 6 - column));
      });
      column += colWidth + 12;
    });
  }

  function watchPixelRatio() {
    dprQuery?.removeEventListener('change', render);
    dprQuery = win.matchMedia?.(`(resolution: ${ratio}dppx)`);
    dprQuery?.addEventListener('change', render);
  }

  function syncSize() {
    const w = canvas.clientWidth ?? observedRect?.width ?? 0;
    const h = canvas.clientHeight ?? observedRect?.height ?? 0;
    const pixelRatio = win.devicePixelRatio || 1;
    if (ratio !== pixelRatio) {
      ratio = pixelRatio;
      watchPixelRatio();
    }
    const pixelWidth = Math.round(w * ratio);
    const pixelHeight = Math.round(h * ratio);
    if (w === width && h === height && canvas.width === pixelWidth && canvas.height === pixelHeight) return;
    width = w;
    height = h;
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    if (baseCanvas.width !== pixelWidth || baseCanvas.height !== pixelHeight) {
      baseCanvas.width = pixelWidth;
      baseCanvas.height = pixelHeight;
      baseReady = false;
    }
    if (width && height) sizeCamera(width / height);
    screenValid = false;
    sceneDirty = true;
    if (width && height) reframe();
  }

  function drawFrame(now) {
    try {
      syncSize();
      if (transition) {
        stepTransition(now);
      } else if (damping) {
        damping = controls.update();
        sceneDirty = true;
        if (!damping) queueState();
      }
      if (!(canvas.width && canvas.height)) return;
      if (sceneDirty) {
        sceneDirty = false;
        camera.updateMatrixWorld();
        if (!contextLost && !renderer.getContext().isContextLost()) {
          drawScene(base, canvas.width, canvas.height);
          baseReady = true;
          if (trajectory) {
            viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            if (!screenValid || !viewProjection.equals(screenProjection)) {
              projectPositions(trajectory.geometry.getAttribute('position').array,
                screen, viewProjection, width, height);
              screenProjection.copy(viewProjection);
              screenValid = true;
            }
          }
        }
        overlayDirty = true;
      }
      if (overlayDirty) {
        overlayDirty = false;
        findHover();
        if (disposed) return;
        visible.setTransform(1, 0, 0, 1, 0, 0);
        if (baseReady) {
          visible.drawImage(baseCanvas, 0, 0);
        } else {
          visible.fillStyle = WHITE;
          visible.fillRect(0, 0, canvas.width, canvas.height);
        }
        // Context lost: white, no labels without their box, until it is restored (render()).
        if (baseReady || !contextLost) {
          visible.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
          drawLabels(visible, width, height);
          drawHover();
        }
      }
    } finally {
      frameId = null;
      if (transition || damping || ((sceneDirty || overlayDirty) && canvas.width && canvas.height)) {
        scheduleFrame();
      }
    }
  }

  function scheduleFrame() {
    if (!disposed && frameId === null) frameId = win.requestAnimationFrame(drawFrame);
  }

  function render() {
    FONT = labelFont();
    sceneDirty = true;
    scheduleFrame();
  }

  function renderToCanvas(scale = 2) {
    const w = Math.round(canvas.clientWidth * scale);
    const h = Math.round(canvas.clientHeight * scale);
    if (!Number.isFinite(scale) || scale <= 0 || w > 8192 || h > 8192 || w * h > 16777216) {
      throw new RangeError('Export scale must be positive and the canvas must fit the size limits.');
    }
    if (contextLost || renderer.getContext().isContextLost()) {
      throw new Error('Cannot export while the rendering context is lost.');
    }
    const output = doc.createElement('canvas');
    output.width = w;
    output.height = h;
    if (!(w && h)) return output;

    const context = output.getContext('2d', { alpha: false });
    const size = renderer.getSize(new THREE.Vector2());
    const viewport = renderer.getViewport(new THREE.Vector4());
    const scissor = renderer.getScissor(new THREE.Vector4());
    const scissorTest = renderer.getScissorTest();
    const aspect = perspective.aspect;
    const surfaceWidth = surface.width;
    const surfaceHeight = surface.height;
    try {
      sizeCamera(w / h);
      camera.updateMatrixWorld();
      drawScene(context, w, h);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      drawLabels(context, w / scale, h / scale);
    } finally {
      sizeCamera(aspect);
      if (surface.width !== surfaceWidth || surface.height !== surfaceHeight) {
        renderer.setSize(size.x, size.y, false);
      }
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
    }
    return output;
  }

  const listenerOptions = { signal: listeners.signal };
  const observer = win.ResizeObserver ? new win.ResizeObserver(([entry]) => {
    observedRect = entry.contentRect;
    render();
  }) : null;
  observer?.observe(canvas);
  win.addEventListener('resize', render, listenerOptions);
  surface.addEventListener('webglcontextlost', () => {
    contextLost = true;
    screenValid = false;
    baseReady = false; // the scene cannot be drawn again for a new camera: no stale picture
    overlayDirty = true;
    scheduleFrame();
  }, listenerOptions);
  surface.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    renewObjects();
    render();
  }, listenerOptions);

  /**
   * After a restored context, three.js keeps its GPU bookkeeping anew, but the geometries and
   * materials it drew before still carry the old bookkeeping's dispose listeners, which would delete
   * objects of the lost context when they are disposed (browser warnings "object does not belong to
   * this context"). Their GPU copies went with that context: copies are drawn from now on, and the
   * old objects are dropped without dispose().
   */
  function renewObjects() {
    const oldEdge = edgeMaterial;
    [gridMaterial, edgeMaterial, lineMaterial, pointMaterial] =
      [gridMaterial, edgeMaterial, lineMaterial, pointMaterial].map((material) => material.clone());
    for (const guide of guides) {
      guide.geometry = guide.geometry.clone();
      guide.material = guide.material === oldEdge ? edgeMaterial : gridMaterial;
    }
    if (trajectory) {
      trajectory.geometry = trajectory.geometry.clone();
      trajectory.material = trajectory.isPoints ? pointMaterial : lineMaterial;
    }
  }

  canvas.addEventListener('pointermove', (event) => {
    if (touch && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > HOVER_RADIUS) {
      touch = null;
      lastTap = null;
    }
    if (event.pointerType !== 'touch') {
      const rect = canvas.getBoundingClientRect();
      pointer = {
        x: (event.clientX - rect.left) * canvas.clientWidth / rect.width,
        y: (event.clientY - rect.top) * canvas.clientHeight / rect.height,
      };
      overlayDirty = true;
      if (gesture) sceneDirty = true;
      scheduleFrame();
    }
  }, listenerOptions);
  canvas.addEventListener('pointerleave', () => {
    pointer = null;
    overlayDirty = true;
    scheduleFrame();
  }, listenerOptions);
  // The wheel and a middle drag zoom toward the pointer over the plot, and about the view's middle
  // when they come from around it (xyzpane.js passes the pane's on to the canvas): toward a point
  // beside the plot the view would slide away.
  const aim = (event) => {
    const r = canvas.getBoundingClientRect();
    controls.zoomToCursor = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
  };
  canvas.addEventListener('wheel', aim, { ...listenerOptions, passive: true, capture: true });
  canvas.addEventListener('pointerdown', aim, { ...listenerOptions, capture: true });
  canvas.addEventListener('pointerdown', (event) => {
    cancelTransition();
    if (event.pointerType !== 'touch') return;
    pointer = null;
    overlayDirty = true;
    scheduleFrame();
    if (event.isPrimary) {
      touch = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
    } else {
      touch = null;
      lastTap = null;
    }
  }, listenerOptions);
  canvas.addEventListener('pointerup', (event) => {
    if (touch?.id !== event.pointerId) return;
    const tap = touch;
    touch = null;
    if (event.timeStamp - tap.time > 300 ||
        Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > HOVER_RADIUS) {
      lastTap = null;
      return;
    }
    if (lastTap && event.timeStamp - lastTap.time <= 300 &&
        Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) <= 24) {
      lastTap = null;
      // Let OrbitControls release pointer capture before replacing it during reset.
      win.setTimeout(() => { if (!disposed) reset(); }, 0);
    } else {
      lastTap = { ...tap, time: event.timeStamp };
    }
  }, listenerOptions);
  canvas.addEventListener('pointercancel', () => {
    touch = null;
    lastTap = null;
  }, listenerOptions);
  canvas.addEventListener('wheel', cancelTransition, { ...listenerOptions, passive: true, capture: true });
  canvas.addEventListener('keydown', cancelTransition, listenerOptions);
  canvas.addEventListener('dblclick', reset, listenerOptions);

  function dispose() {
    if (disposed) return;
    disposed = true;
    listeners.abort();
    observer?.disconnect();
    dprQuery?.removeEventListener('change', render);
    if (frameId !== null) win.cancelAnimationFrame(frameId);
    win.clearTimeout(stateTimer);
    controls.dispose();
    canvas.style.touchAction = originalTouchAction;
    canvas.style.cursor = originalCursor;
    trajectory?.geometry.dispose();
    guides.forEach((guide) => guide.geometry.dispose());
    [gridMaterial, edgeMaterial, lineMaterial, pointMaterial].forEach((material) => material.dispose());
    scene.clear();
    trajectory = indices = screen = data = axes = hovered = null;
    guides = [];
    baseCanvas.width = baseCanvas.height = 0;
  }

  rebuildGuides();
  reconnectControls([0, 0, 0]);
  applyPose(framedPose('iso'));
  render();
  return { setData, setOptions, setView, reset, getState, setState, render, renderToCanvas, dispose };
}
