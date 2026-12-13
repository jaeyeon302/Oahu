import {
  anchorToPoint, angledAnchor, ARROW_HEADS, becomesTooSmall, divLabelText, followTraces, freeAnchorAt, leaderLine,
  paneAnchorAt, pointToAnchor, scopeLabelText, stackLabels, timeAnchorAt, traceView, withTraceWindow,
} from './annotate.js';
import { withUnit } from './format.js';
import { paneTextOutline } from './display-options.js';
import {
  createTextBox, deserialize, fontLoadWatcher, I18N as TEXTBOX_I18N, inlineImage, inlineSvg, inlineSvgNow, layoutLines,
  makeTextBox, measureTextBox, parseMath, renderToCanvas, serialize, shouldIgnoreGlobalKey, svgExSize,
  drawText, drawFormula, formulaSvg,
} from './textbox.js';

export const I18N = {
  en: {
    'annotate.layer': 'Pane annotations',
    // Keyboard use of the annotations (Select tool): Tab reaches them as one stop.
    'annotate.layerKeys': 'Arrow keys: next or previous annotation. Enter or F2: edit a text. Delete: delete it.',
    'annotate.select': 'Select',
    'annotate.arrow': 'Arrow',
    'annotate.line': 'Line',
    'annotate.rect': 'Rectangle',
    'annotate.ellipse': 'Circle',
    'annotate.text': 'Text',
    // Tool buttons: tooltip and accessible name with the keyboard shortcut.
    'annotate.toolbar': 'Annotation tools',
    'annotate.selectTitle': 'Select (S or Esc)',
    'annotate.arrowTitle': 'Arrow (A)',
    'annotate.lineTitle': 'Line (L)',
    'annotate.rectTitle': 'Rectangle (R)',
    'annotate.ellipseTitle': 'Circle (C)',
    'annotate.textTitle': 'Text (T)',
    'annotate.scopelabel': 'Trace label',
    'annotate.properties': 'Annotation properties',
    'annotate.fontSize': 'Font size',
    'annotate.fontSmaller': 'Decrease font size',
    'annotate.fontLarger': 'Increase font size',
    'annotate.border': 'Border',
    // Text boxes: a white background, or none (the waveform shows through).
    'annotate.background': 'Background',
    'annotate.duplicate': 'Duplicate (Ctrl+D or ⌘D)',
    'annotate.color': 'Color',
    'annotate.customColor': 'Custom color',
    'annotate.lineWidth': 'Line width',
    'annotate.fill': 'Fill',
    'annotate.headsNone': 'No arrow heads',
    'annotate.headsOne': 'One-sided arrow',
    'annotate.headsBoth': 'Double-sided arrow',
    // Division labels from older sessions still load and can be edited (double-click); no tool makes them.
    'annotate.override': 'Override division label',
    'annotate.undo': 'Undo',
    'annotate.redo': 'Redo',
    'annotate.export': 'Export PNG',
    'annotate.exportError': 'Could not export the image.',
    'annotate.language': 'EN/KO',
    'annotate.zoomIn': 'Zoom in',
    'annotate.zoomOut': 'Zoom out',
    'annotate.demo': 'Scope annotations',
  },
  ko: {
    'annotate.layer': 'Pane 주석',
    'annotate.layerKeys': '화살표 키: 다음 또는 이전 주석. Enter 또는 F2: 텍스트 편집. Delete: 삭제.',
    'annotate.select': '선택',
    'annotate.arrow': '화살표',
    'annotate.line': '선',
    'annotate.rect': '사각형',
    'annotate.ellipse': '원',
    'annotate.text': '텍스트',
    'annotate.toolbar': '주석 도구',
    'annotate.selectTitle': '선택 (S 또는 Esc)',
    'annotate.arrowTitle': '화살표 (A)',
    'annotate.lineTitle': '선 (L)',
    'annotate.rectTitle': '사각형 (R)',
    'annotate.ellipseTitle': '원 (C)',
    'annotate.textTitle': '텍스트 (T)',
    'annotate.scopelabel': '트레이스 레이블',
    'annotate.properties': '주석 속성',
    'annotate.fontSize': '글자 크기',
    'annotate.fontSmaller': '글자 크기 줄이기',
    'annotate.fontLarger': '글자 크기 키우기',
    'annotate.border': '테두리',
    'annotate.background': '배경',
    'annotate.duplicate': '복제 (Ctrl+D 또는 ⌘D)',
    'annotate.color': '색상',
    'annotate.customColor': '사용자 지정 색상',
    'annotate.lineWidth': '선 굵기',
    'annotate.fill': '채우기',
    'annotate.headsNone': '화살촉 없음',
    'annotate.headsOne': '한쪽 화살표',
    'annotate.headsBoth': '양쪽 화살표',
    'annotate.override': '눈금당 단위 표시 편집',
    'annotate.undo': '실행 취소',
    'annotate.redo': '다시 실행',
    'annotate.export': 'PNG 내보내기',
    'annotate.exportError': '이미지를 내보낼 수 없습니다.',
    'annotate.language': 'EN/KO',
    'annotate.zoomIn': '확대',
    'annotate.zoomOut': '축소',
    'annotate.demo': '오실로스코프 주석',
  },
};

const SVG = 'http://www.w3.org/2000/svg';
const COLOR = '#212121';
const ACCENT = '#FF0000';
const WIDTH = 1.5;
const SWATCHES = [COLOR, ACCENT, '#0066CC', '#1D966B', '#CD521D', '#5C5BFF'];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 72;
const DEFAULT_FONT_SIZE = 14;
const FILL_ALPHA = '1F'; // The nearest 8-bit alpha to 12%.
// The layer's default font, and always that of its properties bar (app controls). The host may
// draw labels and text boxes in another one (o.fontFamily: the scope's pane font, pane-font.js);
// text boxes keep this one in their saved fontFamily, which is not used for drawing them.
const FONT_FAMILY = '"Pretendard Variable", "Helvetica Neue", Arial, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
const labelFont = (size, family = FONT_FAMILY) => `${size}px ${family}`;
const LABEL_FONT = labelFont(DEFAULT_FONT_SIZE);
// 'line' draws an arrow item with heads 'none'. Division labels (kind 'divlabel') are no longer
// made by a tool, but saved ones still load, draw, move and can be edited.
const TOOLS = new Set(['select', 'arrow', 'line', 'rect', 'ellipse', 'text']);
/** Tools that draw an item between two anchors (pointer down to pointer up). */
const TWO_POINT = new Set(['arrow', 'line', 'rect', 'ellipse']);
/** Properties bar: the accessible name of each arrow-heads choice. */
const HEADS_KEYS = { none: 'annotate.headsNone', end: 'annotate.headsOne', both: 'annotate.headsBoth' };
/** Kinds drawn from two corner anchors with a line width, a colour and an optional fill. */
const BOXED = new Set(['rect', 'ellipse']);
/** Smallest side of a selected shape's focus box (px): an arrow's heads with the padding. */
const MIN_FOCUS = 12;
/** Kinds that Duplicate copies (scope labels belong to their trace), and how far the copy moves (px). */
const DUPLICABLE = new Set(['arrow', 'rect', 'ellipse', 'text']);
const DUPLICATE_OFFSET = 10;
const activeLayers = new WeakMap();
let layerNumber = 0;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const contains = (rect, point) => point.x >= rect.x && point.x <= rect.x + rect.w &&
  point.y >= rect.y && point.y <= rect.y + rect.h;
const paneUnder = (panes, point) => [...panes.values()].find(({ rect }) => contains(rect, point));
const shift = (point, dx, dy) => ({ x: point.x + dx, y: point.y + dy });
const xy = ({ x, y }) => `${x} ${y}`;
const linePath = (from, to) => `M ${xy(from)} L ${xy(to)}`;
const fontSizeOf = item => item.box?.fontSize ?? item.fontSize ?? DEFAULT_FONT_SIZE;
const colorOf = item => item.box?.color ?? item.color;
const hasBorder = box => box.border !== null && box.border !== 'none';

// The properties bar sits beside the layer, not in it (the layer's z-index 1 makes it a stacking
// context): at z-index 3 it is above the pane legends' buttons (scope.css .scope-legends, 2), which
// would otherwise take the clicks on its controls where it covers a legend.
const PROPERTIES_STYLE = `
  .oahu-annotation-properties {
    position: absolute; z-index: 3; box-sizing: border-box; width: max-content;
    max-width: 100%; max-height: 100%; overflow: auto; padding: 3px; gap: 3px;
    flex-wrap: wrap; align-items: center; background: #fff; border: 1px solid #d5d5d5;
    border-radius: 2px; font: 12px ${FONT_FAMILY}; color: #212121;
  }
  .oahu-annotation-properties:not([hidden]) { display: flex; }
  .oahu-annotation-properties > :is(button, input) {
    box-sizing: border-box; height: 24px; min-width: 24px; margin: 0; padding: 0 4px;
    border: 1px solid #d5d5d5; border-radius: 1px; background: #fff; color: inherit;
    font: inherit; pointer-events: auto;
  }
  .oahu-annotation-properties > :is(button, input[type=color]) { cursor: pointer; }
  .oahu-annotation-properties > button { display: grid; place-items: center; }
  .oahu-annotation-properties > input[type=number] { width: 43px; border-color: #8A8A8A; }
  .oahu-annotation-properties > input[type=color] { width: 28px; padding: 2px; }
  .oahu-annotation-properties > button[aria-pressed=true] {
    background: #000; border-color: #000; color: #fff;
  }
  .oahu-annotation-properties > button > span {
    box-sizing: border-box; width: 12px; height: 12px; border: 1px solid #d5d5d5;
  }
  .oahu-annotation-properties > :focus-visible, .oahu-annotation-focus:focus-visible,
  .oahu-annotation-layer:focus-visible {
    outline: 2px solid ${ACCENT}; outline-offset: -2px;
  }
`;

function rectPath({ x, y, w, h }) {
  return `M ${x} ${y} h ${w} v ${h} h ${-w} Z`;
}

/** The ellipse inscribed in a box, as two half arcs (SVG path; Path2D draws it the same way). */
function ellipsePath({ x, y, w, h }) {
  const rx = w / 2;
  const ry = h / 2;
  const cx = x + rx;
  const cy = y + ry;
  return `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
}

/** A filled dot (circle path) of radius r around a point. */
function dotPath({ x, y }, r) {
  return ellipsePath({ x: x - r, y: y - r, w: 2 * r, h: 2 * r });
}

function headPath(from, to) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (!length) return '';
  const dx = (to.x - from.x) / length;
  const dy = (to.y - from.y) / length;
  const base = shift(to, -9 * dx, -9 * dy);
  return `M ${xy(to)} L ${xy(shift(base, -4 * dy, 4 * dx))} ${xy(shift(base, 4 * dy, -4 * dx))} Z`;
}

function labelText(item, pane) {
  const text = item.kind === 'divlabel' ? divLabelText(item, pane)
    : item.kind === 'scopelabel' ? scopeLabelText(item, pane) : item.text;
  return text.replace(/[\r\n\t]/g, ' ');
}

const rawMath = segment => segment.type === 'display' ? `$$${segment.value}$$` : `$${segment.value}$`;

/**
 * Runs of a one-line label: text, or formulas as MathJax SVG (scope labels only). `formula(tex)`
 * returns the typeset SVG, or null while it is not ready or cannot render (raw "$..$" is shown).
 */
function labelRuns(text, math, formula, exPx) {
  const segments = math ? parseMath(text) : [{ type: 'text', value: text }];
  return segments.map(segment => {
    if (segment.type === 'text') return { type: 'text', value: segment.value };
    const svg = formula(segment.value);
    if (!svg) return { type: 'text', value: rawMath(segment) };
    const { w, h, va } = svgExSize(svg);
    return { type: 'math', tex: segment.value, svg, width: w * exPx, height: h * exPx, depth: -va * exPx };
  });
}

/**
 * A label's runs (labelRuns, each with its width) in lines no wider than `room` px, wrapped at word
 * boundaries (textbox.js layoutLines): text split at spaces, formulas kept whole. A word wider than
 * the room is not split (its line is wider; the pane cuts it). `measureText(text)`: its width.
 * @returns {{runs: Object[], width: number}[]}  runs with x from the line's start
 */
export function wrapLabel(runs, room, measureText) {
  const math = [];
  const segments = runs.map(run => {
    if (run.type !== 'math') return { type: 'text', value: run.value };
    math.push(run);
    return { type: 'inline', value: String(math.length - 1) };
  });
  const measure = (type, value) => (type === 'text' ? measureText(value) : math[Number(value)].width);
  let word = 0;
  for (const { type, value } of segments) {
    if (type !== 'text') word = Math.max(word, measure(type, value));
    else for (const [token] of value.matchAll(/\S+/g)) word = Math.max(word, measureText(token));
  }
  return layoutLines(segments, Math.max(room, word, 1), measure).map(line => ({
    width: line.width,
    runs: line.runs.map(run => (run.type === 'text'
      ? { type: 'text', value: run.value, x: run.x, width: run.width }
      : { ...math[Number(run.value)], x: run.x })),
  }));
}

/** Geometry of `item` with its labels measured in CSS font family `family` (the layer's describe). */
function describeIn(family, item, panes, measure, valueAt, typeset, textbox) {
  if (item.from) {
    const fromPane = panes.get(item.from.pane);
    const toPane = panes.get(item.to.pane);
    const from = anchorToPoint(item.from, fromPane);
    const to = anchorToPoint(item.to, toPane);
    if (!from || !to) return null;
    const frames = fromPane === toPane ? [fromPane] : [fromPane, toPane];
    const handles = [
      { key: 'from', point: from, pane: fromPane },
      { key: 'to', point: to, pane: toPane },
    ];
    if (BOXED.has(item.kind)) {
      const box = {
        x: Math.min(from.x, to.x), y: Math.min(from.y, to.y),
        w: Math.abs(from.x - to.x), h: Math.abs(from.y - to.y),
      };
      const path = item.kind === 'ellipse' ? ellipsePath(box) : rectPath(box);
      return { frames, handles, paths: [{ path, color: item.color, width: item.width, fill: item.fill }] };
    }
    // heads: 'end' (default), 'both', or 'none' (a line).
    const heads = item.heads === 'none' ? ''
      : [headPath(from, to), item.heads === 'both' ? headPath(to, from) : ''].filter(Boolean).join(' ');
    return {
      frames, handles, paths: [
        { path: linePath(from, to), color: item.color, width: item.width },
        { path: heads, fill: item.color },
      ],
    };
  }

  const pane = panes.get(item.at.pane);
  const at = anchorToPoint(item.at, pane);
  if (!at) return null;
  const frames = [pane];
  if (item.kind === 'text') return { frames, at };

  const text = labelText(item, pane);
  if (!text) return null;
  const fontSize = fontSizeOf(item);
  const font = labelFont(fontSize, family);
  measure.font = font;
  const scope = item.kind === 'scopelabel';
  const border = textbox?.border ?? (scope && item.boxed === true);
  const background = textbox?.background ?? (scope && item.boxed === true);
  const boxed = border || background;
  const pad = scope || boxed ? 4 : 0;
  // Box and leader follow the rendered size: text widths, and the formulas' boxes.
  const k = fontSize / DEFAULT_FONT_SIZE;
  let width = 0;
  let inkAbove = 0; // the text's own extent around the baseline (leader end of an unboxed label)
  let inkBelow = 0;
  const runs = typeset(text, scope, font).map(run => {
    const placed = { ...run, x: width };
    if (run.type === 'math') {
      inkAbove = Math.max(inkAbove, run.height - run.depth);
      inkBelow = Math.max(inkBelow, run.depth);
    } else {
      const metrics = measure.measureText(run.value);
      placed.width = metrics.width;
      if (run.value.trim()) {
        inkAbove = Math.max(inkAbove, metrics.actualBoundingBoxAscent ?? 0.75 * fontSize);
        inkBelow = Math.max(inkBelow, metrics.actualBoundingBoxDescent ?? 0);
      }
    }
    width += placed.width;
    return placed;
  });
  const { rect } = pane;
  // A label wider than its pane wraps at word boundaries to the pane's width (on screen and in the
  // PNG). Its first line is placed as a one-line label; each further one 19 px lower (at 14 px).
  const lines = width + 2 * pad > rect.w
    ? wrapLabel(runs, rect.w - 2 * pad, value => measure.measureText(value).width) : [{ runs, width }];
  let base = 0;
  let bottom = 0;
  let top = 0;
  const placedRuns = [];
  lines.forEach((line, index) => {
    const math = line.runs.filter(run => run.type === 'math');
    const lineBase = top + Math.max(16 * k, Math.max(0, ...math.map(run => run.height - run.depth)) + 2 * k);
    if (index === 0) base = lineBase;
    bottom = Math.max(top + 22 * k, lineBase + Math.max(0, ...math.map(run => run.depth)) + 2 * k);
    top = bottom - 3 * k;
    for (const run of line.runs) placedRuns.push(index ? { ...run, dy: lineBase - base } : run);
  });
  const lastDy = placedRuns.at(-1)?.dy ?? 0;
  width = Math.max(...lines.map(line => line.width));
  const w = Math.ceil(width) + 2 * pad;
  const h = Math.ceil(bottom);
  const bounds = {
    x: clamp(at.x, rect.x, Math.max(rect.x, rect.x + rect.w - w)),
    y: clamp(at.y, rect.y, Math.max(rect.y, rect.y + rect.h - h)),
    w, h,
  };
  const label = {
    text, runs: placedRuns, x: bounds.x + pad, y: bounds.y + base,
    color: item.color, bounds, font, outline: paneTextOutline(textbox),
  };
  const paths = [];
  const handles = [];
  if (boxed) paths.push({
    path: rectPath(bounds), fill: background ? '#FFFFFF' : null,
    color: border ? item.color : null, width: WIDTH,
  });
  if (scope) {
    if (item.t !== null && Object.hasOwn(pane.traces, item.trace)) {
      const v = valueAt(item.trace, item.t);
      if (Number.isFinite(v)) {
        const point = anchorToPoint({ space: 'data', pane: pane.index, trace: item.trace, t: item.t, v }, pane);
        // The leader meets the box, or (no box) the text with a small gap around it.
        const gap = 2;
        const target = boxed ? bounds : {
          x: label.x - gap, y: label.y - inkAbove - gap, w: width + 2 * gap, h: lastDy + inkAbove + inkBelow + 2 * gap,
        };
        const leader = leaderLine(point, target, WIDTH);
        if (leader) {
          paths.push({ path: linePath(leader.from, leader.to), color: item.color, width: WIDTH });
          // A filled dot at both ends, in the line's colour.
          paths.push({ path: `${dotPath(leader.from, leader.radius)} ${dotPath(leader.to, leader.radius)}`, fill: item.color });
        }
        handles.push({ key: 'leader', point, pane });
      }
    }
  }
  return { frames, handles, paths, label };
}

/**
 * Scope labels follow their trace: drawn in the pane that shows it, hidden while it is off, and
 * not drawn at all while the label itself is turned off (hidden). Other items anchored to a trace
 * follow it to the pane that shows it (followTraces).
 */
function placeLabel(item, panes) {
  if (item?.kind !== 'scopelabel') return item ? followTraces(item, panes) : null;
  if (item.hidden) return null;
  if (Object.hasOwn(panes.get(item.pane)?.traces ?? {}, item.trace)) return item;
  for (const pane of panes.values()) {
    if (Object.hasOwn(pane.traces, item.trace)) {
      return { ...item, pane: pane.index, at: { ...item.at, pane: pane.index } };
    }
  }
  return null;
}

function nearestTrace(point, pane, valueAt) {
  let closest = null;
  for (const trace of Object.keys(pane.traces)) {
    const anchor = pointToAnchor(point, pane, 'data', trace);
    const values = valueAt(trace, anchor.t);
    for (const v of Array.isArray(values) ? values : [values]) {
      if (!Number.isFinite(v)) continue;
      const snapped = { ...anchor, v };
      const distance = Math.abs(point.y - anchorToPoint(snapped, pane).y);
      if (!closest || distance < closest.distance) closest = { anchor: snapped, distance };
    }
  }
  return closest;
}

function inside(point, pane) {
  const { x, y, w, h } = pane.rect;
  return { x: clamp(point.x, x, x + w), y: clamp(point.y, y, y + h) };
}

/**
 * Anchor of a point the user places (pointer kept inside `pane`): on the waveform within 12 px
 * (data), else on the time axis of a time pane (time, following the pane's window) or, in an XY
 * or 3D pane, fixed in the pane (pane): freeAnchorAt.
 */
export function anchored(point, pane, valueAt) {
  const bounded = inside(point, pane);
  const nearest = nearestTrace(bounded, pane, valueAt);
  return nearest?.distance <= 12 ? nearest.anchor : freeAnchorAt(bounded, pane);
}

/** An anchor of the same kind as `anchor` (same trace or window) at a point (layer px) of `pane`. */
function anchorLike(anchor, point, pane) {
  if (anchor.space === 'data') return pointToAnchor(point, pane, 'data', anchor.trace);
  if (anchor.space === 'time') return timeAnchorAt(point, pane, anchor.window);
  return paneAnchorAt(point, pane);
}

/**
 * Anchor of the end of an arrow, a line, a rectangle or an ellipse that its handle drops at
 * `point` in `pane` (Shift not held): on a waveform within 12 px (data); else of the kind of the
 * shape's first point not on a waveform (`fixed`, the end that stays, then `dragged`, the end
 * before the drag), so the whole shape keeps one rule when time is zoomed or panned: pane anchors
 * (an older shape) stay pane anchors, and a time anchor in the same pane keeps the window it
 * follows. Otherwise (both on waveforms, or a time anchor in another pane) as a new point: anchored.
 * @param {{x:number, y:number}} point  the pointer (layer px)
 * @param {PaneInfo} pane               the pane under the pointer
 * @param {Anchor} fixed
 * @param {Anchor} dragged
 * @param {(trace:string, t:number) => number|number[]|null} valueAt
 */
export function resizedAnchor(point, pane, fixed, dragged, valueAt) {
  const placed = anchored(point, pane, valueAt);
  const like = [fixed, dragged].find(anchor => anchor.space !== 'data');
  if (placed.space === 'data' || !like) return placed;
  if (like.space === 'pane') return paneAnchorAt(inside(point, pane), pane);
  return (like.pane === pane.index && timeAnchorAt(inside(point, pane), pane, like.window)) || placed;
}

/**
 * Shift held while an ellipse is drawn or resized: the corner opposite `fixed` such that the box is
 * a square (a circle), as large as the pointer asks and inside the pane of `fixed`. Anchored like
 * `fixed` (to its trace, to the time axis in the same window, or to the pane) and not snapped, so
 * the circle stays round. null when `fixed` is not shown.
 */
export function squareCorner(fixed, point, panes) {
  const pane = panes.get(fixed.pane);
  const start = anchorToPoint(fixed, pane);
  if (!start) return null;
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  const { x, y, w, h } = pane.rect;
  const room = Math.min(sx > 0 ? x + w - start.x : start.x - x, sy > 0 ? y + h - start.y : start.y - y);
  const side = Math.max(0, Math.min(Math.max(Math.abs(dx), Math.abs(dy)), room));
  const corner = { x: start.x + sx * side, y: start.y + sy * side };
  return anchorLike(fixed, corner, pane) ?? paneAnchorAt(corner, pane);
}

/**
 * `item` moved by (dx, dy) px, each anchor kept of its kind (the same trace or window). Points that
 * are not on a waveform (pane and time anchors) and are inside their pane stay inside it: the move
 * is cut short for all of them together. A time anchor that zoom or pan put outside its pane moves
 * freely, but not past the pane's far edge, so a shape wider than its pane still moves sideways;
 * and when all of the item's points in a pane are out on one side, not farther out that way. Pure.
 * @param {Object} item
 * @param {number} dx
 * @param {number} dy
 * @param {Map<number, PaneInfo>} panes  by pane index
 * @returns {Object}  the moved item (`item` itself when it does not move)
 */
export function moveItem(item, dx, dy, panes) {
  const anchors = item.from ? [item.from, item.to] : [item.at];
  const points = anchors.map(anchor => anchorToPoint(anchor, panes.get(anchor.pane)));
  if (points.some(point => !point)) return item;

  // Apply one shared offset even when only one endpoint reaches a pane edge.
  let xMin = -Infinity;
  let xMax = Infinity;
  let yMin = -Infinity;
  let yMax = Infinity;
  const outside = new Map(); // pane -> whether all the item's points there are left, right, above, below it
  anchors.forEach((anchor, i) => {
    if (anchor.space === 'data') return;
    const { x, y, w, h } = panes.get(anchor.pane).rect;
    const point = points[i];
    // Inside the pane: to its edges. Outside it (only a time anchor can be): up to the far edge.
    const left = x - point.x;
    const right = x + w - point.x;
    const top = y - point.y;
    const bottom = y + h - point.y;
    xMin = Math.max(xMin, left > 0 ? -Infinity : left);
    xMax = Math.min(xMax, right < 0 ? Infinity : right);
    yMin = Math.max(yMin, top > 0 ? -Infinity : top);
    yMax = Math.min(yMax, bottom < 0 ? Infinity : bottom);
    const sides = outside.get(anchor.pane) ?? [true, true, true, true];
    outside.set(anchor.pane, [sides[0] && left > 0, sides[1] && right < 0, sides[2] && top > 0, sides[3] && bottom < 0]);
  });
  for (const [left, right, above, below] of outside.values()) {
    if (left) xMin = Math.max(xMin, 0);
    if (right) xMax = Math.min(xMax, 0);
    if (above) yMin = Math.max(yMin, 0);
    if (below) yMax = Math.min(yMax, 0);
  }
  dx = clamp(dx, xMin, xMax);
  dy = clamp(dy, yMin, yMax);
  if (!dx && !dy) return item;

  const moved = anchors.map((anchor, i) => anchorLike(anchor, shift(points[i], dx, dy), panes.get(anchor.pane)));
  if (moved.some(anchor => !anchor)) return item;
  if (item.from) return { ...item, from: moved[0], to: moved[1] };
  if (item.kind === 'scopelabel') {
    // Dragged by hand: the label stays where it is put (no longer stacked; false is the default
    // and is not stored, but it must be in the patch to replace the stored true).
    const label = { ...item, at: moved[0], stacked: false };
    if (item.t === null) return label;
    const pane = panes.get(item.pane);
    // Its leader point is on its trace, drawn with the trace's own time window when it has one.
    const { tStart, tEnd } = traceView(pane, item.trace);
    return { ...label, t: item.t + dx / pane.rect.w * (tEnd - tStart) };
  }
  return { ...item, at: moved[0] };
}

/**
 * Where Duplicate puts the copy of `item` (as drawn): `offset` px below and to the right, else
 * above and to the left. moveItem keeps pane anchors in their pane by moving less, so a copy fits
 * only when it moved the whole offset on both axes and every point that is in its pane stays there
 * (one that zoom or pan put outside may stay outside). When neither fits, the one of them that
 * stays in its panes and moved farther (a copy 3 px from the original would all but cover it); when
 * neither stays, the one below and to the right. Pure.
 * @param {Object} item                  arrow, line, rect, ellipse or text box
 * @param {Map<number, PaneInfo>} panes  by pane index
 * @param {number} [offset]              px
 * @returns {Object}  the moved copy (`item` itself when it cannot move)
 */
export function duplicatePlacement(item, panes, offset = DUPLICATE_OFFSET) {
  const anchorsOf = copy => [copy.at, copy.from, copy.to].filter(Boolean);
  const pointOf = anchor => anchorToPoint(anchor, panes.get(anchor.pane));
  const inPane = anchor => {
    const point = pointOf(anchor);
    return Boolean(point) && contains(panes.get(anchor.pane).rect, point);
  };
  const start = pointOf(anchorsOf(item)[0]);
  const was = anchorsOf(item).map(inPane);
  const tries = [offset, -offset].map(d => {
    const copy = moveItem(item, d, d, panes);
    const shown = copy !== item && anchorsOf(copy).every((anchor, i) => (was[i] ? inPane(anchor) : Boolean(pointOf(anchor))));
    const end = shown ? pointOf(anchorsOf(copy)[0]) : null;
    const dx = start && end ? Math.abs(end.x - start.x) : 0;
    const dy = start && end ? Math.abs(end.y - start.y) : 0;
    return { copy, shown, fits: shown && dx > offset - 0.5 && dy > offset - 0.5, distance: Math.hypot(dx, dy) };
  });
  const fits = tries.find(attempt => attempt.fits);
  if (fits) return fits.copy;
  const shown = tries.filter(attempt => attempt.shown);
  return shown.length ? shown.reduce((a, b) => (b.distance > a.distance ? b : a)).copy : tries[0].copy;
}

/**
 * The part of `bounds` (layer px) that its panes show (they clip what they draw): the box around
 * its parts inside each of `frames`, or null when none of it is inside them (zoom or pan moved it
 * out of view). A side of zero (a level or upright line) still shows. Pure.
 * @param {{x:number, y:number, w:number, h:number}} bounds
 * @param {Array<{rect:{x:number, y:number, w:number, h:number}}>} frames
 * @returns {{x:number, y:number, w:number, h:number}|null}
 */
export function visibleBounds(bounds, frames) {
  let box = null; // [left, top, right, bottom]
  for (const { rect } of frames) {
    const left = Math.max(bounds.x, rect.x);
    const top = Math.max(bounds.y, rect.y);
    const right = Math.min(bounds.x + bounds.w, rect.x + rect.w);
    const bottom = Math.min(bounds.y + bounds.h, rect.y + rect.h);
    if (right < left || bottom < top) continue;
    box = box ? [Math.min(box[0], left), Math.min(box[1], top), Math.max(box[2], right), Math.max(box[3], bottom)]
      : [left, top, right, bottom];
  }
  return box && { x: box[0], y: box[1], w: box[2] - box[0], h: box[3] - box[1] };
}

/** Text states fontRefit remembers (beyond this, the oldest are forgotten). */
const SHOWN_LIMIT = 5000;

/**
 * The texts to move when the pane font changes, and when undo or redo brings texts back; `shown`
 * remembers what this needs, by a text's stored state (JSON): the font it was last shown in, and
 * where a move took it. By `change`:
 *   'font'     the font changed from `previous` to `family`: a text that fit in its pane in the font
 *              it was last shown in (`previous` for a state `shown` does not have) and reaches past
 *              its right or bottom edge in `family` (a wider font) moves to fit (`fit`), as when it
 *              is typed or made bigger. A text that did not fit (put partly past the edge, or out of
 *              view) stays where it is.
 *   'restore'  undo or redo changed the list. The move above is not an undo step (nor is the font
 *              change), so the steps around it recorded the text where it was: a text brought back
 *              exactly as it was before such a move is where it moved to (and fits again in `family`
 *              as above); one brought back as it was at another time moves to fit when it fit in
 *              the font it was then shown in (`previous` for a state `shown` does not have). No step
 *              undone or redone puts a text past the edge that way, and none moves a text it did not
 *              change (one in `listed`).
 *   'edit'     the texts not in `listed` were just put where they are, in `family`: nothing moves,
 *              and a move that once took the same state elsewhere is forgotten (a text dropped where
 *              it was before such a move stays there).
 *   'load'     a new list (and a new undo timeline): `shown` starts again, nothing moves, and every
 *              text is taken as placed in `family` (the font the panes show it in once loaded).
 * Returns the new list, or null when no text moves. Pure apart from `shown`.
 * @param {Object[]} items  annotations.list()
 * @param {Object} o
 * @param {string} o.family                 CSS font family the texts are drawn in now
 * @param {string} [o.previous]             the one before, for states `shown` does not have (default: family)
 * @param {Map<string, {font:string, to?:Object}>} o.shown
 * @param {(item:Object, family:string) => boolean} o.fits  drawn inside its pane in that font
 * @param {(item:Object) => Object} o.fit   the text moved to fit in `family` (itself when it cannot move)
 * @param {'font'|'restore'|'edit'|'load'} [o.change]  default 'font'
 * @param {Set<string>} [o.listed]          the texts (JSON) in the list before the change
 * @returns {Object[]|null}
 */
export function fontRefit(items, { family, previous = family, shown, fits, fit, change = 'font', listed = new Set() }) {
  const remember = (key, entry) => {
    shown.delete(key); // the most recent last
    shown.set(key, entry);
    if (shown.size > SHOWN_LIMIT) shown.delete(shown.keys().next().value);
  };
  if (change === 'load') shown.clear();
  let changed = false;
  const next = items.map((item) => {
    if (item?.kind !== 'text') return item;
    let state = item;
    let key = JSON.stringify(item);
    if (change === 'load' || (change === 'edit' && !listed.has(key))) {
      remember(key, { font: family });
      return item;
    }
    if (change !== 'font' && listed.has(key)) { // a text this change left as it was
      if (shown.has(key)) remember(key, shown.get(key));
      return item;
    }
    // A state an earlier move replaced (undo or redo brought it back): where that move took it.
    for (let hops = 0; change === 'restore' && hops < 16 && shown.get(key)?.to; hops++) {
      remember(key, shown.get(key));
      state = shown.get(key).to;
      key = JSON.stringify(state);
    }
    const was = shown.get(key)?.font ?? previous;
    const moved = was !== family && fits(state, was) && !fits(state, family) ? fit(state) : state;
    if (moved === state) {
      remember(key, { font: family });
    } else {
      remember(key, { font: was, to: moved });
      remember(JSON.stringify(moved), { font: family });
    }
    if (moved !== item) changed = true;
    return moved;
  });
  return changed ? next : null;
}

/**
 * @param {HTMLElement} container
 * @param {Object} o
 * @param {(trace:string, t:number) => number|number[]|null} [o.anchorValuesAt]  candidates for
 *        geometry snapping. Scope labels still use the scalar valueAt callback.
 * @param {(point:{x:number,y:number}, event:PointerEvent) => boolean} [o.isReserved]  presses that
 *        belong to the host (point in container px), e.g. on the scope's pane legends or its pan
 *        gesture: no annotation gesture starts, and the press goes on to the host
 * @param {() => boolean} [o.keysEnabled]  false while the host's keys belong elsewhere (another
 *        tab, a popover or menu): no Delete, Undo/Redo or Escape. The layer itself also ignores
 *        keys while its container is not shown or a <dialog> it is not in is open.
 * @param {() => string} [o.fontFamily]  CSS font family of the labels and text boxes, asked at each
 *        render (render() after a change); every text box is drawn in it, whatever its saved
 *        fontFamily says
 * @param {() => string} [o.fontChosen]  the one the host is about to draw in, while its faces load
 *        (default: fontFamily): the texts of a list loaded meanwhile (an LNB session) were placed
 *        in it, so they do not move when it shows (refitTexts)
 * @param {() => {border:boolean, background:boolean, textBorder:boolean, textBorderWidth:number}} [o.textboxStyle]
 */
export function createAnnotationLayer(container, {
  annotations, getPanes, valueAt = () => null, anchorValuesAt = valueAt, t = key => I18N.en[key] ?? key, onChange, isReserved,
  keysEnabled = () => true, fontFamily = () => FONT_FAMILY, fontChosen = fontFamily, textboxStyle,
}) {
  const doc = container.ownerDocument;
  const view = doc.defaultView;
  const prefix = `oahu-annotation-${++layerNumber}`;
  const originalPosition = container.style.position;
  const needsPosition = view.getComputedStyle(container).position === 'static';
  if (needsPosition) container.style.position = 'relative';

  const root = doc.createElement('div');
  root.className = 'oahu-annotation-layer';
  root.setAttribute('role', 'group');
  const textSurface = doc.createElement('div');
  const handles = doc.createElement('div');
  const styles = doc.createElement('style');
  styles.textContent = PROPERTIES_STYLE;
  const properties = doc.createElement('div');
  properties.className = 'oahu-annotation-properties';
  properties.setAttribute('role', 'group');
  properties.style.pointerEvents = 'none';
  properties.hidden = true;
  const vectorFocus = doc.createElement('div');
  vectorFocus.className = 'oahu-annotation-focus';
  vectorFocus.setAttribute('role', 'img');
  vectorFocus.style.position = 'absolute';
  vectorFocus.hidden = true;
  const measure = doc.createElement('canvas').getContext('2d');
  // Every geometry the layer works out has its labels measured in the font they are drawn in.
  const describe = (item, panes, measure, valueAt, typeset, textbox = textboxStyle?.()) =>
    describeIn(fontFamily(), item, panes, measure, valueAt, typeset, textbox);
  const styledBox = (box, textbox = textboxStyle?.()) => textbox ? {
    ...box,
    border: textbox.border ? (hasBorder(box) ? box.border : COLOR) : null,
    background: textbox.background ? (box.background === 'transparent' ? '#FFFFFF' : box.background) : 'transparent',
    outlineWidth: paneTextOutline(textbox),
  } : box;

  // Formulas in scope labels: typeset once per TeX (cache shared with the descriptor strip); a
  // label shows the raw "$..$" until its formula is ready, then the layer draws again.
  const exSizes = new Map(); // label font -> CSS px of 1ex (MathJax sizes formulas in ex)
  const typesetting = new Set();
  // After each render: fonts still loading redraw the labels once ready (Safari has no 'loadingdone').
  const checkFonts = fontLoadWatcher(doc.fonts, fontsLoaded);
  function exOf(font) {
    if (!exSizes.has(font)) {
      const probe = doc.createElement('span');
      Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: '1ex', font });
      (doc.body ?? doc.documentElement).append(probe);
      const ex = probe.getBoundingClientRect().width;
      probe.remove();
      exSizes.set(font, ex || parseFloat(font) / 2);
    }
    return exSizes.get(font);
  }
  function formulaNow(tex) {
    const svg = inlineSvgNow(tex);
    if (svg === undefined && !typesetting.has(tex)) {
      typesetting.add(tex);
      void inlineSvg(tex).then(() => {
        typesetting.delete(tex);
        if (!disposed) render();
      });
    }
    return svg ?? null;
  }
  function typeset(text, math, font) {
    const withMath = math && text.includes('$');
    return labelRuns(text, withMath, formulaNow, withMath ? exOf(font) : 0);
  }
  function fontsLoaded() {
    exSizes.clear();
    render();
  }

  function svgElement(name, attributes = {}) {
    const element = doc.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
  }
  const svg = svgElement('svg', { width: '100%', height: '100%', 'aria-hidden': 'true' });
  for (const surface of [root, svg, textSurface, handles]) {
    Object.assign(surface.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  }
  Object.assign(root.style, { zIndex: '1', font: LABEL_FONT });
  textSurface.style.zIndex = '0';
  handles.style.zIndex = '1';
  svg.style.touchAction = 'none';
  root.append(styles, svg, textSurface, handles, vectorFocus);
  container.append(root, properties);
  /** The layer or its properties bar (a sibling of the layer, see PROPERTIES_STYLE). */
  const inLayer = node => root.contains(node) || properties.contains(node);

  let tool = 'select';
  let selectedId = null;
  let gesture = null;
  let draft = null;
  let draftNumber = 0;
  let override = null;
  let disposed = false;
  let selection = null;
  let propertiesDismissed = false;
  let propertyLayout;
  let syncProperties = [];
  let shownItems = new Map(); // id -> item as last drawn (stacked labels at their drawn place)
  // Keyboard (Select tool): the annotations drawn, in drawing order. With none selected the layer
  // is their one tab stop; focusing it selects nothing (Tab passes by), the arrow keys select and
  // go through them (keyDown).
  let drawnIds = [];
  let keySelected = null; // id selected with the arrow keys: unselected when the focus leaves (leaveLayer)
  let keyEdit = null;     // id of a text whose edit was started with Enter or F2
  const textViews = new Map();
  const activate = () => activeLayers.set(doc, root);
  const resize = new view.ResizeObserver(positionProperties);
  resize.observe(root);
  if (!activeLayers.has(doc)) activate();

  function translate(key) {
    const translated = t(key);
    if (translated !== key && translated != null) return translated;
    return I18N.en[key] ?? TEXTBOX_I18N.en[key] ?? key;
  }

  function paneMap() {
    return new Map(getPanes().map(pane => [pane.index, pane]));
  }

  function hexColor(color) {
    if (HEX_COLOR.test(color)) return color.toUpperCase();
    measure.fillStyle = COLOR;
    measure.fillStyle = color;
    return HEX_COLOR.test(measure.fillStyle) ? measure.fillStyle.toUpperCase() : COLOR;
  }

  function changeProperty(patch) {
    const item = selectedId && annotations.get(selectedId);
    if (tool !== 'select' || !item || properties.hidden) return;
    const change = patch(item);
    if (item.kind === 'text' && change.box) {
      // A text made bigger from its bar (font size, Border) moves to stay inside its pane, as when typed.
      const fitted = fitText({ ...item, ...change });
      if (fitted.at !== item.at) change.at = fitted.at;
    }
    annotations.update(item.id, change);
  }

  function propertyControl(tag, key, option) {
    const node = doc.createElement(tag);
    syncProperties.push(() => {
      const label = option === undefined ? translate(key) : `${translate(key)} ${option}`;
      node.setAttribute('aria-label', label);
      node.title = label;
    });
    properties.append(node);
    return node;
  }

  function propertyButton({ key, option, content, patch, pressed }) {
    const button = propertyControl('button', key, option);
    button.type = 'button';
    if (content) button.append(content);
    else syncProperties.push(() => { button.textContent = translate(key); });
    if (pressed) syncProperties.push(item => button.setAttribute('aria-pressed', pressed(item)));
    button.addEventListener('click', () => changeProperty(patch));
  }

  function syncInput(input, value) {
    const saved = String(value);
    if (input.dataset.saved !== saved || doc.activeElement !== input) input.value = saved;
    input.dataset.saved = saved;
  }

  function addFontControls() {
    const limit = size => clamp(Math.round(size), MIN_FONT_SIZE, MAX_FONT_SIZE);
    const fontPatch = (item, fontSize) => item.box ? { box: { ...item.box, fontSize } } : { fontSize };
    propertyButton({ key: 'annotate.fontSmaller', content: '−',
      patch: item => fontPatch(item, limit(fontSizeOf(item) - 1)) });
    const input = propertyControl('input', 'annotate.fontSize');
    input.type = 'number';
    Object.assign(input, { min: String(MIN_FONT_SIZE), max: String(MAX_FONT_SIZE), step: '1' });
    syncProperties.push(item => syncInput(input, fontSizeOf(item)));
    input.addEventListener('change', () => changeProperty(item => {
      const value = input.valueAsNumber;
      const fontSize = Number.isFinite(value) ? limit(value) : fontSizeOf(item);
      input.value = String(fontSize);
      return fontSize === fontSizeOf(item) ? {} : fontPatch(item, fontSize);
    }));
    propertyButton({ key: 'annotate.fontLarger', content: '+',
      patch: item => fontPatch(item, limit(fontSizeOf(item) + 1)) });
  }

  function addColorControls(colors) {
    const colorPatch = (item, color) => {
      if (item.box) return { box: { ...item.box, color } };
      return item.fill ? { color, fill: color + FILL_ALPHA } : { color };
    };
    for (const color of colors) {
      const swatch = doc.createElement('span');
      swatch.style.background = color;
      swatch.setAttribute('aria-hidden', 'true');
      propertyButton({ key: 'annotate.color', option: color, content: swatch,
        patch: item => hexColor(colorOf(item)) === color ? {} : colorPatch(item, color),
        pressed: item => hexColor(colorOf(item)) === color });
    }
    const input = propertyControl('input', 'annotate.customColor');
    input.type = 'color';
    syncProperties.push(item => syncInput(input, hexColor(colorOf(item)).toLowerCase()));
    input.addEventListener('change', () => changeProperty(item => {
      const color = hexColor(input.value);
      return color === hexColor(colorOf(item)) ? {} : colorPatch(item, color);
    }));
  }

  function showProperties(item, frames) {
    const colors = [...new Set([...SWATCHES,
      ...frames.flatMap(pane => Object.values(pane.traces).map(trace => hexColor(trace.color))),
    ])];
    const layout = `${item.kind}:${colors.join(',')}`;
    if (layout !== propertyLayout) {
      propertyLayout = layout;
      properties.replaceChildren();
      syncProperties = [];
      if (item.kind === 'arrow' || BOXED.has(item.kind)) {
        if (item.kind === 'arrow') {
          // Lines and arrows are one kind: none / one-sided / double-sided turns one into the other.
          for (const heads of ARROW_HEADS) {
            const icon = svgElement('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true' });
            icon.append(svgElement('path', {
              d: `M2 8h12${heads === 'none' ? '' : 'm-4-4 4 4-4 4'}${heads === 'both' ? 'M6 4 2 8l4 4' : ''}`,
              fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5,
            }));
            propertyButton({ key: HEADS_KEYS[heads], content: icon,
              patch: item => item.heads === heads ? {} : { heads }, pressed: item => item.heads === heads });
          }
        } else {
          propertyButton({ key: 'annotate.fill',
            patch: item => ({ fill: item.fill ? null : hexColor(item.color) + FILL_ALPHA }),
            pressed: item => Boolean(item.fill) });
        }
        for (const width of [1, 1.5, 2, 3]) {
          propertyButton({ key: 'annotate.lineWidth', option: withUnit(width, 'px'), content: String(width),
            patch: () => ({ width }), pressed: item => item.width === width });
        }
      } else {
        addFontControls();
        if (item.kind === 'text' && !textboxStyle) {
          propertyButton({ key: 'annotate.border',
            patch: ({ box }) => ({ box: { ...box, border: hasBorder(box) ? null : box.color } }),
            pressed: ({ box }) => hasBorder(box) });
          propertyButton({ key: 'annotate.background',
            patch: ({ box }) => ({ box: { ...box, background: box.background === 'transparent' ? '#FFFFFF' : 'transparent' } }),
            pressed: ({ box }) => box.background !== 'transparent' });
        } else if (item.kind === 'scopelabel' && !textboxStyle) {
          // The label's box: frame and white background (boxed), or the text and leader only.
          propertyButton({ key: 'annotate.border',
            patch: label => ({ boxed: label.boxed !== true }),
            pressed: label => label.boxed === true });
        }
      }
      addColorControls(colors);
      if (DUPLICABLE.has(item.kind)) {
        const button = propertyControl('button', 'annotate.duplicate');
        button.type = 'button';
        const icon = svgElement('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true' });
        icon.append(svgElement('path', {
          d: 'M5.5 5.5h8v8h-8z M10.5 3V2.5h-8v8H3', fill: 'none', stroke: 'currentColor', 'stroke-width': 1,
        }));
        button.append(icon);
        button.addEventListener('click', duplicateSelected);
      }
    }
    properties.setAttribute('aria-label', translate('annotate.properties'));
    for (const sync of syncProperties) sync(item);
  }

  /**
   * The focus outline and the properties bar of the selection, around (above, else below) the part
   * of it its panes show: a shape that zoom made wider than its pane does not reach over the next
   * pane or past the page. While none of it shows (zoom or pan moved it out of view), neither does:
   * the selection stays and they come back with it.
   */
  function positionProperties() {
    if (!selection) return;
    const { focus, vector, geometry } = selection;
    const drawn = drawnBounds(vector, focus, geometry);
    let bounds = visibleBounds(drawn, geometry.frames);
    if (vector) {
      const { x, y, w: width, h: height } = drawn;
      const pad = Math.max(2, ...geometry.paths.map(path => (path.width ?? 0) / 2));
      // At least as tall (wide) as a horizontal (vertical) arrow's, so the focus outline of a
      // horizontal or vertical line runs around it instead of covering it.
      const padX = Math.max(pad, (MIN_FOCUS - width) / 2);
      const padY = Math.max(pad, (MIN_FOCUS - height) / 2);
      bounds &&= visibleBounds({ x: x - padX, y: y - padY, w: width + 2 * padX, h: height + 2 * padY }, geometry.frames);
      // Out of view: kept (it has the focus) but not shown, and inside the layer.
      const box = bounds ?? { ...geometry.frames[0].rect, w: 0, h: 0 };
      Object.assign(focus.style, {
        left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px`,
        opacity: bounds ? '' : '0',
      });
    }
    properties.style.visibility = bounds ? '' : 'hidden';
    if (properties.hidden || !bounds) return;
    const { offsetWidth: width, offsetHeight: height } = properties;
    const above = bounds.y - height - 4;
    const top = above >= 0 ? above : bounds.y + bounds.h + 4;
    const left = bounds.x + (bounds.w - width) / 2;
    Object.assign(properties.style, {
      left: `${clamp(left, 0, Math.max(0, root.clientWidth - width))}px`,
      top: `${clamp(top, 0, Math.max(0, root.clientHeight - height))}px`,
    });
  }

  function showSelection(item, geometry, vector) {
    const focus = item && (vector ? vectorFocus : textViews.get(item.id).editor.element);
    const previous = selection?.focus;
    if (previous !== focus) {
      previous?.removeAttribute('tabindex');
      if (previous && previous !== vectorFocus) resize.unobserve(previous);
      if (focus && focus !== vectorFocus) resize.observe(focus);
    }
    selection = focus ? { focus, vector, geometry } : null;
    vectorFocus.hidden = !vector;
    properties.hidden = !selection || propertiesDismissed;
    if (!selection) return;
    focus.tabIndex = 0;
    const name = item.kind === 'arrow' && item.heads === 'none' ? 'line' : item.kind;
    focus.setAttribute('aria-label', item.box?.text || geometry.label?.text || translate(`annotate.${name}`));
    focus.setAttribute('aria-description', translate('annotate.layerKeys'));
    if (!properties.hidden) showProperties(item, geometry.frames);
    positionProperties();
  }

  function showVector(item, geometry, clip, fragment, isPreview) {
    const group = svgElement('g', { 'clip-path': `url(#${clip})` });
    const interactive = tool === 'select' && !isPreview;
    if (interactive) group.dataset.annotationId = item.id;
    for (const { path, fill, color, width } of geometry.paths) {
      if (!path) continue;
      if (interactive && color && !fill) {
        group.append(svgElement('path', {
          d: path, fill: 'none', stroke: 'transparent', 'stroke-width': Math.max(8, width),
          'pointer-events': 'stroke',
        }));
      }
      group.append(svgElement('path', {
        d: path, fill: fill ?? 'none', stroke: color ?? 'none', 'stroke-width': width ?? 0,
        'pointer-events': interactive && fill ? 'painted' : 'none',
      }));
    }
    if (geometry.label) {
      const { runs, x, y, color, bounds, font, outline } = geometry.label;
      if (interactive) {
        group.append(svgElement('path', { d: rectPath(bounds), fill: 'transparent', 'pointer-events': 'fill' }));
      }
      for (const run of runs) {
        if (run.type === 'math') {
          // The formula's own SVG, nested at its rendered size (MathJax paints with currentColor).
          const node = formulaSvg(run.svg, run.width, run.height, color, outline);
          for (const [key, value] of Object.entries({
            x: x + run.x - outline, y: y + (run.dy ?? 0) - (run.height - run.depth) - outline,
            'aria-hidden': 'true', focusable: 'false', 'pointer-events': 'none',
          })) node.setAttribute(key, value);
          group.append(node);
          continue;
        }
        if (!run.value) continue;
        const node = svgElement('text', { x: x + run.x, y: y + (run.dy ?? 0), fill: color, 'pointer-events': 'none' });
        if (outline) {
          node.setAttribute('stroke', '#FFFFFF');
          node.setAttribute('stroke-width', 2 * outline);
          node.setAttribute('stroke-linejoin', 'round');
          node.setAttribute('paint-order', 'stroke fill');
        }
        node.style.font = font;
        node.style.whiteSpace = 'pre';
        node.textContent = run.value;
        group.append(node);
      }
    }
    fragment.append(group);
    return group;
  }

  function showHandles(id, geometry) {
    const nodes = geometry.handles.filter(({ point, pane }) => contains(pane.rect, point)).map(({ key, point }) => {
      const handle = doc.createElement('div');
      handle.dataset.annotationId = id;
      handle.dataset.annotationHandle = key;
      Object.assign(handle.style, {
        position: 'absolute', boxSizing: 'border-box', width: '8px', height: '8px',
        left: `${point.x - 4}px`, top: `${point.y - 4}px`, background: '#FFFFFF',
        border: `1px solid ${ACCENT}`, pointerEvents: 'auto', cursor: 'move', touchAction: 'none',
      });
      return handle;
    });
    if (geometry.label) {
      const { x, y, w, h } = geometry.label.bounds;
      const focus = doc.createElement('div');
      Object.assign(focus.style, {
        position: 'absolute', left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`,
        outline: `1px solid ${ACCENT}`,
      });
      nodes.unshift(focus);
    }
    return nodes;
  }

  function removeTextView(id) {
    const entry = textViews.get(id);
    entry.removing = true;
    textViews.delete(id);
    entry.editor.destroy();
    entry.frame.remove();
  }

  function showText(item, { at, frames: [pane] }, order) {
    const { x, y, w, h } = pane.rect;
    // Wider than the room to its pane's right edge: wrapped there (textbox.js maxWidth), as shown
    // only (the item keeps its text and width, so a wider pane shows it on one line again).
    const box = styledBox({
      ...deserialize(item.box), x: at.x - x, y: at.y - y, fontFamily: fontFamily(), maxWidth: Math.max(1, x + w - at.x),
    });
    let entry = textViews.get(item.id);
    if (entry && box.id !== entry.editor.box.id) {
      removeTextView(item.id);
      entry = null;
    }
    if (!entry) {
      const frame = doc.createElement('div');
      Object.assign(frame.style, { position: 'absolute', pointerEvents: 'none' });
      textSurface.append(frame);
      const editor = createTextBox(frame, box, {
        t: translate,
        onEditStart() {
          activate();
          editor.element.style.outline = `1px solid ${ACCENT}`;
          frame.style.overflow = 'visible';
          selectedId = item.id;
        },
        onCommit({ text }) {
          if (draft?.id === item.id) {
            const pending = draft;
            draft = null;
            if (text.trim()) {
              selectedId = annotations.add(fitText({ ...pending, box: { ...pending.box, text } }, { fresh: true }));
            }
            return;
          }
          const current = annotations.get(item.id);
          if (current?.kind !== 'text') return;
          if (text.trim()) {
            const edited = fitText({ ...current, box: { ...current.box, text } });
            annotations.update(item.id, edited.at === current.at ? { box: edited.box } : { box: edited.box, at: edited.at });
          } else annotations.remove(item.id);
        },
        onEditEnd(commit, byKey) {
          if (draft?.id === item.id) draft = null;
          if (!disposed && !entry.removing) render();
          // An edit started with Enter or F2, or ended with Escape or Ctrl/⌘+Enter, gives the focus
          // back to the text when it is the selection (not when it left by Tab or a click elsewhere).
          const back = keyEdit === item.id || byKey;
          if (keyEdit === item.id) keyEdit = null;
          if (back) {
            view.setTimeout(() => {
              if (!disposed && selectedId === item.id && (!doc.activeElement || doc.activeElement === doc.body)) {
                selection?.focus.focus({ preventScroll: true });
              }
            }, 0);
          }
        },
      });
      editor.element.dataset.annotationId = item.id;
      editor.element.setAttribute('role', 'group');
      editor.element.style.touchAction = 'none';
      entry = { frame, editor };
      textViews.set(item.id, entry);
    }
    Object.assign(entry.frame.style, {
      left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`,
      overflow: entry.editor.isEditing() ? 'visible' : 'hidden', zIndex: String(order),
    });
    const element = entry.editor.element;
    element.style.pointerEvents = tool === 'select' || draft?.id === item.id || entry.editor.isEditing()
      ? 'auto' : 'none';
    element.style.cursor = entry.editor.isEditing() ? 'text' : 'move';
    const selected = tool === 'select' && selectedId === item.id;
    element.style.outline = selected || entry.editor.isEditing() ? `1px solid ${ACCENT}` : '';
    const previous = entry.editor.box;
    if (Object.keys(box).some(key => box[key] !== previous[key])) void entry.editor.update(box);
    return entry.editor;
  }

  /**
   * A text box moved up and left as far as it needs to fit in its pane (moveItem: not past the
   * pane's top or left edge): the pane clips it, on screen and in the PNG, so a text typed near the
   * bottom or right edge would lose its last lines or characters. Left as far as its lines need
   * when the pane is wide enough for them. One wider than its pane wraps at the pane's right edge
   * (showText): a new one (`fresh`, just typed) moves to the pane's left edge, so that it wraps at
   * the pane's width rather than into a narrow column where it was typed; another stays where it
   * is, moving left only as far as its longest word needs (so an edit or a new colour does not
   * move a text that wraps to fit). Its wrapped height is what has to fit below. The item itself
   * when it fits.
   */
  function fitText(item, { fresh = false } = {}) {
    const panes = paneMap();
    const shift = textShift(item, panes, fontFamily(), { fresh });
    if (!shift) return item;
    const { dx, dy } = shift;
    return dx < 0 || dy < 0 ? moveItem(item, Math.min(0, dx), Math.min(0, dy), panes) : item;
  }

  /**
   * How far text `item` must move to fit in its pane in font `family` (fitText): dx < 0 left,
   * dy < 0 up; dx or dy > 0 when it starts past the pane's left or top edge. null: not drawn.
   * `fresh`: a text just typed, which goes to the pane's left edge when it is wider than the pane.
   */
  function textShift(item, panes, family = fontFamily(), { fresh = false } = {}) {
    const pane = panes.get(item.at?.pane);
    const at = pane && anchorToPoint(item.at, pane);
    if (!at) return null;
    const box = styledBox({ ...deserialize(item.box), fontFamily: family });
    const { x, y, w, h } = pane.rect;
    const whole = measureTextBox(measure, box).width;
    const need = whole <= w ? whole : fresh ? w : measureTextBox(measure, { ...box, maxWidth: 1 }).width; // its longest word
    const dx = Math.max(x - at.x, Math.min(0, x + w - (at.x + need)));
    const size = measureTextBox(measure, { ...box, maxWidth: Math.max(1, x + w - (at.x + dx)) });
    // Room for stacked formulas, which typeset taller than their raw text.
    const height = size.height + (size.formulas ? Math.ceil(0.5 * (box.fontSize ?? DEFAULT_FONT_SIZE)) : 0);
    const dy = Math.max(y - at.y, Math.min(0, y + h - (at.y + height)));
    return { dx, dy };
  }

  // What fontRefit knows of each text state (the font it was last shown in, where a move took it),
  // the texts in the list as the last refit left it, and a refit under way.
  const shownIn = new Map();
  const textStates = (items) => new Set(items.filter((item) => item.kind === 'text').map((item) => JSON.stringify(item)));
  let listed = textStates(annotations.list());
  let refitting = false;

  /**
   * After a change of the list (`change`, as annotations.subscribe tells it; 'font' for a font
   * change from `previous`): texts that fit in their pane in the font they were last shown in (wrapped
   * at its right edge where a text is wider than the pane) and reach past its right or bottom edge in fontFamily() move to fit, and texts undo or redo brought
   * back as they were before such a move are where it took them; texts just placed, and those of a
   * loaded list (in fontChosen()), stay (fontRefit). Without an undo step (annotations.adjust).
   */
  function refit(previous, change = 'font') {
    if (disposed || refitting) return;
    const panes = paneMap();
    const fits = (item, family) => {
      const shift = textShift(item, panes, family);
      return Boolean(shift) && Math.abs(shift.dx) <= 0.5 && Math.abs(shift.dy) <= 0.5;
    };
    const kind = change === 'adjust' ? 'edit' : change;
    const family = kind === 'load' ? fontChosen() : fontFamily();
    const next = fontRefit(annotations.list(), { family, previous, shown: shownIn, fits, fit: fitText, change: kind, listed });
    if (next) {
      refitting = true;
      try {
        annotations.adjust(next);
      } finally {
        refitting = false;
      }
    }
    listed = textStates(annotations.list());
  }

  /**
   * The pane font changed from `previous` (a CSS font family) to fontFamily(): each text that fit
   * in its pane in the old font and reaches past its right or bottom edge in the new one (a wider
   * font) moves to fit, as fitText does when a text is typed or made bigger. Not an undo step (the
   * font change is none): undo and redo of the steps around it keep the text where it moved (refit
   * after each change). A text that did not fit before (put partly past the edge, or out of view)
   * stays where it is.
   */
  function refitTexts(previous) {
    if (disposed || previous === fontFamily()) return;
    refit(previous, 'font');
  }

  function positionOverride(panes) {
    if (!override) return;
    const item = annotations.get(override.id);
    const pane = item?.at && panes.get(item.at.pane);
    const at = pane && anchorToPoint(item.at, pane);
    override.input.hidden = !at;
    if (at) {
      const { x, y, w, h } = pane.rect;
      const { offsetWidth, offsetHeight } = override.input;
      const left = clamp(at.x, x, Math.max(x, x + w - offsetWidth));
      const top = clamp(at.y, y, Math.max(y, y + h - offsetHeight));
      Object.assign(override.input.style, { left: `${left}px`, top: `${top}px` });
    }
  }

  function render() {
    if (disposed) return;
    const panes = paneMap();
    const items = annotations.list().map(item => placeLabel(item, panes)).filter(Boolean);
    if (selectedId !== draft?.id && !items.some(item => item.id === selectedId)) {
      selectedId = null;
      propertiesDismissed = false;
    }
    if (draft) items.push(draft);
    const preview = gesture?.preview;
    if (preview) {
      const index = items.findIndex(item => item.id === preview.id);
      if (index < 0) items.push(preview);
      else items[index] = preview;
    }
    root.setAttribute('aria-label', translate('annotate.layer'));
    root.setAttribute('aria-description', translate('annotate.layerKeys'));
    const arranged = arrange(items, panes);
    const drawn = [];
    shownItems = new Map(arranged.filter(item => item.id).map(item => [item.id, item]));
    const defs = svgElement('defs');
    const fragment = doc.createDocumentFragment();
    const clips = new Map();
    const visibleText = new Set();
    let selectedHandles = [];
    let selected = [];
    arranged.forEach((item, index) => {
      const isPreview = preview !== undefined && items[index] === preview;
      const geometry = describe(item, panes, measure, valueAt, typeset);
      if (!geometry) return;
      if (item.id && !isPreview && item.id !== draft?.id && !drawn.includes(item.id)) drawn.push(item.id);
      const isSelected = tool === 'select' && item.id === selectedId;
      if (item.kind === 'text') {
        visibleText.add(item.id);
        showText(item, geometry, visibleText.size);
        if (isSelected) selected = [item, geometry];
        return;
      }
      const clipKey = geometry.frames.map(frame => frame.index).join(',');
      if (!clips.has(clipKey)) {
        const id = `${prefix}-clip-${clips.size}`;
        const clip = svgElement('clipPath', { id });
        clip.append(...geometry.frames.map(({ rect }) =>
          svgElement('rect', { x: rect.x, y: rect.y, width: rect.w, height: rect.h })));
        defs.append(clip);
        clips.set(clipKey, id);
      }
      const vector = showVector(item, geometry, clips.get(clipKey), fragment, isPreview);
      if (isSelected) {
        selectedHandles = showHandles(item.id, geometry);
        selected = [item, geometry, vector];
      }
    });
    svg.replaceChildren(defs, fragment);
    handles.replaceChildren(...selectedHandles);
    showSelection(...selected);
    drawnIds = drawn;
    if (tool === 'select' && !selection && drawnIds.length) root.tabIndex = 0;
    else root.removeAttribute('tabindex');
    for (const id of textViews.keys()) {
      if (!visibleText.has(id)) removeTextView(id);
    }
    positionOverride(panes);
    checkFonts();
  }

  /** Items with the stacked scope labels at their place (sizes as drawn now). */
  function arrange(items, panes, textbox) {
    return stackLabels(items, panes, item => describe(item, panes, measure, valueAt, typeset, textbox)?.label);
  }

  function finishOverride(commit) {
    if (!override) return;
    const { id, input } = override;
    override = null;
    input.remove();
    if (commit && annotations.get(id)?.kind === 'divlabel') {
      annotations.update(id, { text: input.value.trim() ? input.value : null });
    }
  }

  function editOverride(item) {
    finishOverride(true);
    const input = doc.createElement('input');
    input.type = 'text';
    input.value = item.text ?? '';
    input.placeholder = divLabelText({ ...item, text: null }, paneMap().get(item.pane));
    input.setAttribute('aria-label', translate('annotate.override'));
    Object.assign(input.style, {
      position: 'absolute', pointerEvents: 'auto', font: labelFont(DEFAULT_FONT_SIZE, fontFamily()),
      background: '#FFFFFF', color: COLOR,
      border: `1px solid ${COLOR}`, outline: `1px solid ${ACCENT}`, borderRadius: '0', zIndex: '2',
    });
    override = { input, id: item.id };
    input.addEventListener('blur', () => finishOverride(true), { once: true });
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finishOverride(event.key === 'Enter');
      }
    });
    root.append(input);
    positionOverride(paneMap());
    input.focus({ preventScroll: true });
    input.select();
  }

  function editNewText(at) {
    let id;
    do {
      id = `${prefix}-text-${++draftNumber}`;
    } while (annotations.get(id));
    draft = {
      id, kind: 'text', at,
      box: serialize(makeTextBox({ id, x: 0, y: 0, fontFamily: FONT_FAMILY })),
    };
    render();
    textViews.get(id)?.editor.edit();
  }

  function layerPoint(event) {
    const rect = root.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function targetAt(event) {
    return event.target.closest('[data-annotation-id]');
  }

  function pointerDown(event) {
    if (event.button !== 0 || !event.isPrimary || gesture || properties.contains(event.target) ||
      event.target.closest('input, textarea')) return;
    const target = targetAt(event);
    const id = target?.dataset.annotationId;
    const handle = target?.dataset.annotationHandle;
    const point = layerPoint(event);
    // The host's own controls first (a pane legend opens its settings, it is not drawn on).
    if (isReserved?.(point, event)) return;
    // Moving focus out of an editor can commit a change and replace the SVG nodes.
    if (inLayer(doc.activeElement)) doc.activeElement.blur();
    const panes = paneMap();
    if (tool === 'select') {
      // As drawn: a stacked label is moved from where it is shown, not from its stored fallback.
      const item = id && (shownItems.get(id) ?? placeLabel(annotations.get(id), panes));
      if (!item) return;
      gesture = { pointer: event.pointerId, start: point, item, handle };
      keySelected = null; // a pointer selection: it stays when the focus leaves
      // Keep the clicked nodes mounted so the browser can dispatch a native double-click.
      const geometry = describe(item, panes, measure, valueAt, typeset);
      if (selectedId !== id) {
        selectedId = id;
        for (const [textId, { editor }] of textViews) {
          editor.element.style.outline = textId === id ? `1px solid ${ACCENT}` : '';
        }
        handles.replaceChildren(...(geometry?.handles ? showHandles(id, geometry) : []));
      }
      propertiesDismissed = false;
      if (geometry) {
        const vector = [...svg.children].find(node => node.dataset.annotationId === id);
        showSelection(item, geometry, vector);
        selection.focus.focus({ preventScroll: true });
      }
    } else {
      const pane = paneUnder(panes, point);
      if (!pane) return;
      const from = TWO_POINT.has(tool) ? anchored(point, pane, anchorValuesAt) : null;
      gesture = { pointer: event.pointerId, start: point, pane: pane.index, tool, from };
      root.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function updateGesture(event) {
    // Where the pointer is, for a Shift press or release while it rests (shiftChanged).
    gesture.client = { clientX: event.clientX, clientY: event.clientY };
    const point = layerPoint(event);
    const { x: dx, y: dy } = shift(point, -gesture.start.x, -gesture.start.y);
    if (!gesture.drag && Math.hypot(dx, dy) < 3) return;
    // Capture on the stable layer once a click becomes a drag and hit nodes can be replaced.
    if (event.type === 'pointermove' && !root.hasPointerCapture(event.pointerId)) {
      root.setPointerCapture(event.pointerId);
    }
    gesture.drag = true;
    gesture.preview = null;
    const panes = paneMap();
    const { item, handle, tool: creating, from } = gesture;
    if (handle === 'leader') {
      const pane = panes.get(item.pane);
      if (pane) {
        const anchor = pointToAnchor(inside(point, pane), pane, 'data', item.trace);
        if (anchor) gesture.preview = { ...item, t: anchor.t };
      }
    } else if (handle) {
      const pane = paneUnder(panes, point) ?? panes.get(item[handle].pane);
      // Shift keeps an ellipse round while one corner is dragged, and a line or an arrow at a
      // multiple of 45° while one end is dragged.
      const fixed = item[handle === 'from' ? 'to' : 'from'];
      const constrained = event.shiftKey && (item.kind === 'ellipse' ? squareCorner(fixed, point, panes)
        : item.kind === 'arrow' ? angledAnchor(fixed, point, panes) : null);
      if (constrained) gesture.preview = { ...item, [handle]: constrained };
      else if (pane) gesture.preview = { ...item, [handle]: resizedAnchor(point, pane, fixed, item[handle], anchorValuesAt) };
    } else if (item) {
      gesture.preview = moveItem(item, dx, dy, panes);
    } else if (from) {
      const pane = paneUnder(panes, point) ?? panes.get(gesture.pane);
      if (pane && anchorToPoint(from, panes.get(from.pane))) {
        // Shift while drawing: an ellipse becomes a circle, a line or an arrow keeps to 45° steps.
        const line = creating === 'arrow' || creating === 'line';
        const constrained = event.shiftKey && (creating === 'ellipse' ? squareCorner(from, point, panes)
          : line ? angledAnchor(from, point, panes) : null);
        const to = constrained || anchored(point, pane, anchorValuesAt);
        // The Line tool draws an arrow without heads.
        gesture.preview = creating === 'line'
          ? { kind: 'arrow', heads: 'none', from, to, color: COLOR, width: WIDTH }
          : { kind: creating, from, to, color: COLOR, width: WIDTH };
      }
    }
  }

  function cancelGesture() {
    if (!gesture) return;
    const { pointer } = gesture;
    gesture = null;
    if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
  }

  function pointerMove(event) {
    if (gesture?.pointer !== event.pointerId) return;
    event.stopPropagation();
    updateGesture(event);
    if (gesture.drag) render();
  }

  /**
   * Shift pressed or released during a drag while the pointer rests: the preview follows at once,
   * so what is shown is what pointer up commits (45° steps for a line or an arrow, a circle).
   */
  function shiftChanged(event) {
    if (event.key !== 'Shift' || event.repeat || !gesture?.drag || !gesture.client) return;
    updateGesture({ ...gesture.client, type: event.type, shiftKey: event.shiftKey });
    render();
  }

  function pointerUp(event) {
    if (gesture?.pointer !== event.pointerId) return;
    event.stopPropagation();
    updateGesture(event);
    const { preview, drag, pane: index, tool: creating, item: before = null } = gesture;
    cancelGesture();
    if (!preview && !creating) return;

    if (becomesTooSmall(before, preview, paneMap())) {
      // Both ends on one spot (e.g. dragged out of the pane from its edge): it would draw nothing
      // and could not be clicked again. A new one is not made; an edited one keeps its old ends.
      // One that was already that small (both ends on a trace, then zoomed out) can still move.
    } else if (preview?.id) {
      // A point not on a waveform follows the window of the item's point on one (withTraceWindow).
      annotations.update(preview.id, withTraceWindow(preview, paneMap()));
    } else if (preview) {
      selectedId = annotations.add(withTraceWindow(preview, paneMap()));
    } else if (!drag && creating === 'text') {
      const pane = paneMap().get(index);
      const point = layerPoint(event);
      if (pane && contains(pane.rect, point)) editNewText(anchored(point, pane, anchorValuesAt));
    }
    render();
  }

  function pointerCancel(event) {
    if (gesture?.pointer !== event.pointerId) return;
    cancelGesture();
    render();
  }

  function doubleClick(event) {
    if (tool !== 'select') return;
    const id = targetAt(event)?.dataset.annotationId;
    const item = id && annotations.get(id);
    if (item?.kind === 'divlabel') editOverride(item);
  }

  /**
   * Duplicate (Ctrl/⌘+D, the properties bar): a copy of the selected arrow, line, shape or text box,
   * DUPLICATE_OFFSET px below and to the right (above and to the left when that leaves its pane,
   * duplicatePlacement), as one undo step; the copy is selected. false when nothing that can be
   * copied is selected, or while zoom or pan has moved the selection out of view (selectionInView).
   */
  function duplicateSelected() {
    const shown = tool === 'select' && selectedId ? shownItems.get(selectedId) : null;
    if (!shown || !DUPLICABLE.has(shown.kind) || !selectionInView()) return false;
    const { id: _, ...item } = shown;
    let copy = duplicatePlacement(item, paneMap());
    if (copy.kind === 'text') {
      let id;
      do {
        id = `${prefix}-text-${++draftNumber}`;
      } while (annotations.get(id));
      copy = { ...copy, id, box: { ...copy.box, id } };
    }
    const byKey = keySelected === selectedId;
    selectedId = annotations.add(copy);
    // A copy of an arrow-key selection is one too: it ends when the focus leaves (leaveLayer).
    if (byKey) keySelected = selectedId;
    propertiesDismissed = false;
    render();
    selection?.focus.focus({ preventScroll: true });
    return true;
  }

  /** Keys reach this layer only while it is on screen and nothing above it (a dialog) owns them. */
  function ownsKeys() {
    if (!container.isConnected || !container.getClientRects().length || !keysEnabled()) return false;
    return ![...doc.querySelectorAll('dialog[open]')].some(dialog => !dialog.contains(container));
  }

  function keyDown(event) {
    if (activeLayers.get(doc) !== root || event.defaultPrevented || !ownsKeys()) return;
    const key = event.key.toLowerCase();
    const barEscape = key === 'escape' && properties.contains(event.target) &&
      !event.isComposing && event.keyCode !== 229;
    const colorPicker = event.target.type === 'color' && properties.contains(event.target);
    const keyContext = colorPicker ? { key: event.key, keyCode: event.keyCode, isComposing: event.isComposing } : event;
    if (!barEscape && shouldIgnoreGlobalKey(keyContext)) return;
    // Ctrl/⌘ + a letter: the typed letter, or the physical key when an input source (Korean)
    // types another character.
    const letter = l => key === l || (event.code === `Key${l.toUpperCase()}` && !/^[a-z]$/i.test(event.key));
    const undo = (event.ctrlKey || event.metaKey) && letter('z') && !event.shiftKey;
    const redo = ((event.ctrlKey || event.metaKey) && letter('z') && event.shiftKey) ||
      (event.ctrlKey && letter('y'));
    const duplicate = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && letter('d');
    if (key === 'escape' && gesture) {
      cancelGesture();
      render();
    } else if (key === 'escape' && !properties.hidden) {
      const input = properties.querySelector('input[type=number]:focus');
      if (input) input.value = input.dataset.saved;
      propertiesDismissed = true;
      properties.hidden = true;
      selection.focus.focus({ preventScroll: true });
    } else if (undo || redo) {
      const onLayer = event.target === root || (selection && event.target === selection.focus);
      const before = new Set(annotations.list().map(item => item.id));
      if (!(undo ? annotations.undo() : annotations.redo())) return;
      // From the annotations, the focus stays there: on the one item the step brought back (it is
      // selected), else on the selection when it is still shown, else on the layer (as after
      // Delete), also when the step removed the item that had the focus.
      if (onLayer) {
        const back = annotations.list().filter(item => !before.has(item.id));
        if (back.length === 1) selectByKey(back[0].id);
        keepFocus();
      }
    } else if (duplicate) {
      if (!duplicateSelected()) return;
    } else if ((key === 'delete' || key === 'backspace') && tool === 'select' && selectionInView()) {
      // Only a selection that is shown (the Select tool's, in view) is deleted.
      const onItem = selection && event.target === selection.focus;
      annotations.remove(selectedId);
      // Deleted from the keyboard: the focus stays on the annotations (nothing selected).
      if (onItem && root.tabIndex === 0) root.focus({ preventScroll: true });
    } else if (stepKey(event) && (event.target === root || (selection && event.target === selection.focus))) {
      const n = drawnIds.length;
      const i = drawnIds.indexOf(selectedId);
      const step = stepKey(event);
      const start = i >= 0 ? i : step > 0 ? -1 : n;
      // The next one that shows (zoom or pan can move annotations out of view).
      for (let k = 1; k <= n; k++) {
        const id = drawnIds[(((start + step * k) % n) + n) % n];
        if (inView(id)) {
          selectByKey(id);
          break;
        }
      }
    } else if ((key === 'enter' || key === 'f2') && selection && event.target === selection.focus && selectionInView()) {
      // Not while it is out of view: its editor would open off screen (and widen the page).
      const item = annotations.get(selectedId);
      if (item?.kind === 'text') {
        keyEdit = item.id;
        textViews.get(item.id)?.editor.edit();
      } else if (item?.kind === 'divlabel') {
        editOverride(item);
      } else {
        return;
      }
    } else {
      return;
    }
    event.preventDefault();
  }

  /**
   * Where a drawn annotation is (layer px, as if its panes did not clip it): a shape's SVG group
   * (`vector`), else a text box (`element`) at its corner.
   */
  function drawnBounds(vector, element, geometry) {
    if (vector) {
      const { x, y, width, height } = vector.getBBox();
      return { x, y, w: width, h: height };
    }
    const { width, height } = element.getBoundingClientRect();
    return { ...geometry.at, w: width, h: height };
  }

  /**
   * Whether the selection shows, at least in part. While zoom or pan has moved it out of view it
   * stays selected (it comes back with its focus outline and properties bar, positionProperties),
   * but Delete, Duplicate, Enter and F2 leave it alone: they would act on something not seen.
   */
  function selectionInView() {
    return Boolean(selectedId) && inView(selectedId);
  }

  /** Whether drawn annotation `id` shows, at least in part (zoom or pan can move it out of view). */
  function inView(id) {
    const item = shownItems.get(id);
    const geometry = item && describe(item, paneMap(), measure, valueAt, typeset);
    if (!geometry) return false;
    const text = item.kind === 'text';
    const vector = text ? null : [...svg.children].find(child => child.dataset.annotationId === id);
    const element = text ? textViews.get(id)?.editor.element : null;
    return Boolean((vector || element) && visibleBounds(drawnBounds(vector, element, geometry), geometry.frames));
  }

  /** The focus on the selection, else on the layer when it is a tab stop (nothing selected). */
  function keepFocus() {
    const target = selection?.focus ?? (root.tabIndex === 0 ? root : null);
    if (target && doc.activeElement !== target) target.focus({ preventScroll: true });
  }

  /** +1 / -1 for an arrow key without modifiers (next / previous annotation), else 0. */
  function stepKey(event) {
    if (tool !== 'select' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
    return { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key] ?? 0;
  }

  /** Select annotation `id` from the keyboard and focus it (its properties bar shows). */
  function selectByKey(id) {
    if (!id || tool !== 'select') return;
    selectedId = id;
    keySelected = id;
    propertiesDismissed = false;
    render();
    selection?.focus.focus({ preventScroll: true });
  }

  /**
   * The focus left the annotations (and their properties bar) for another control: a selection
   * made with the arrow keys ends, so no properties bar stays over the plot and Delete or Escape
   * pressed on that control (a trace box) does not act on the annotation. A pointer selection stays.
   */
  function leaveLayer(event) {
    const to = event.relatedTarget;
    if (!to || inLayer(to) || !selectedId || selectedId !== keySelected) return;
    keySelected = null;
    selectedId = null;
    propertiesDismissed = false;
    render();
  }

  function activateOnPointer(event) {
    activate();
    if (event.button === 0 && event.isPrimary && tool === 'select' && selectedId && !inLayer(event.target)) {
      selectedId = null;
      propertiesDismissed = false;
      render();
    }
  }

  // The scope canvas is a sibling, so a wheel event on a control cannot bubble to it.
  function wheelOnProperties(event) {
    const surface = doc.elementsFromPoint(event.clientX, event.clientY).find(element =>
      element !== container && container.contains(element) && !inLayer(element));
    const consumed = surface && !surface.dispatchEvent(new view.WheelEvent('wheel', event));
    if (consumed || event.target.type === 'number') event.preventDefault();
    event.stopPropagation();
  }

  // Listen on the document until capture starts, so a drag can leave a thin hit shape.
  container.addEventListener('pointerdown', activateOnPointer, true);
  root.addEventListener('focusin', activate);
  root.addEventListener('focusout', leaveLayer);
  properties.addEventListener('focusin', activate);
  properties.addEventListener('focusout', leaveLayer);
  root.addEventListener('pointerdown', pointerDown);
  properties.addEventListener('wheel', wheelOnProperties, { passive: false });
  doc.addEventListener('pointermove', pointerMove, true);
  doc.addEventListener('pointerup', pointerUp, true);
  doc.addEventListener('pointercancel', pointerCancel, true);
  root.addEventListener('lostpointercapture', pointerCancel);
  root.addEventListener('dblclick', doubleClick);
  doc.addEventListener('keydown', keyDown);
  doc.addEventListener('keydown', shiftChanged);
  doc.addEventListener('keyup', shiftChanged);
  doc.fonts?.addEventListener('loadingdone', fontsLoaded);
  const unsubscribe = annotations.subscribe((change = 'edit') => {
    cancelGesture();
    refit(undefined, change); // texts undo or redo brought back as they were in another font fit in this one
    render();
    onChange?.();
  });
  render();

  return {
    setTool(next) {
      if (!TOOLS.has(next)) throw new TypeError('annotate: unknown tool');
      activate();
      cancelGesture();
      tool = next;
      // The selection is the Select tool's (outline, handles, properties bar): another tool drops it,
      // so Delete never removes an item that is not shown as selected.
      if (tool !== 'select') {
        selectedId = null;
        propertiesDismissed = false;
      }
      svg.style.pointerEvents = tool === 'select' ? 'none' : 'auto';
      svg.style.cursor = tool === 'select' ? '' : 'crosshair';
      render();
    },
    getTool: () => tool,
    render,
    refitTexts,
    async drawToCanvas(ctx, scale = 1, textbox = textboxStyle?.()) {
      if (!(Number.isFinite(scale) && scale > 0)) throw new TypeError('annotate: invalid scale');
      const panes = paneMap();
      const items = annotations.list().map(item => placeLabel(item, panes)).filter(Boolean);
      const fonts = new Map();
      for (const item of items) {
        const pane = panes.get(item.at?.pane);
        if (pane && (item.kind === 'divlabel' || item.kind === 'scopelabel')) {
          const text = labelText(item, pane);
          const font = labelFont(fontSizeOf(item), fontFamily());
          if (text) fonts.set(font, (fonts.get(font) ?? '') + text);
        }
      }
      await Promise.all([...fonts].map(([font, text]) => doc.fonts?.load(font, text).catch(() => {})));
      exSizes.clear(); // the fonts may have changed since the screen was drawn
      // Typeset every formula of the scope labels first, so the picture never shows raw "$..$".
      const formulas = items.filter(item => item.kind === 'scopelabel').flatMap(item =>
        parseMath(labelText(item, panes.get(item.at.pane))).filter(s => s.type !== 'text').map(s => s.value));
      await Promise.all(formulas.map(inlineSvg));

      const textBoxes = [];
      const outline = paneTextOutline(textbox);
      for (const item of arrange(items, panes, textbox)) {
        const geometry = describe(item, panes, measure, valueAt, typeset, textbox);
        if (!geometry) continue;
        // Formula images at the export resolution, ready before the synchronous drawing below.
        const images = new Map();
        for (const run of geometry.label?.runs ?? []) {
          if (run.type === 'math') {
            images.set(run, await inlineImage(run.tex, run.width * scale, run.height * scale, geometry.label.color, outline * scale));
          }
        }
        const clip = new view.Path2D(geometry.frames.map(frame => rectPath(frame.rect)).join(' '));
        if (item.kind === 'text') {
          const { x, w } = geometry.frames[0].rect;
          const box = styledBox({ ...deserialize(item.box), ...geometry.at, fontFamily: fontFamily() }, textbox);
          textBoxes.push({ box: { ...box, maxWidth: Math.max(1, x + w - box.x) }, clip }); // wrapped as showText
          continue;
        }
        ctx.save();
        try {
          ctx.scale(scale, scale);
          ctx.clip(clip);
          ctx.setLineDash([]);
          ctx.lineCap = 'butt';
          ctx.lineJoin = 'miter';
          for (const { path, fill, color, width } of geometry.paths) {
            if (!path) continue;
            const shape = new view.Path2D(path);
            if (fill) {
              ctx.fillStyle = fill;
              ctx.fill(shape);
            }
            if (color) {
              ctx.strokeStyle = color;
              ctx.lineWidth = width;
              ctx.stroke(shape);
            }
          }
          if (geometry.label) {
            const { runs, x, y, color, font } = geometry.label;
            ctx.font = font;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            ctx.fillStyle = color;
            for (const run of runs) {
              const image = images.get(run);
              const base = y + (run.dy ?? 0);
              if (image) drawFormula(ctx, image, x + run.x, base - (run.height - run.depth), run.width, run.height, outline);
              else drawText(ctx, run.type === 'math' ? rawMath({ type: 'inline', value: run.tex }) : run.value, x + run.x, base, outline);
            }
          }
        } finally {
          ctx.restore();
        }
      }
      for (const { box, clip } of textBoxes) {
        ctx.save();
        try {
          ctx.scale(scale, scale);
          ctx.clip(clip);
          await renderToCanvas(ctx, box);
        } finally {
          ctx.restore();
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      cancelGesture();
      finishOverride(false);
      resize.disconnect();
      container.removeEventListener('pointerdown', activateOnPointer, true);
      root.removeEventListener('focusout', leaveLayer);
      doc.removeEventListener('pointermove', pointerMove, true);
      doc.removeEventListener('pointerup', pointerUp, true);
      doc.removeEventListener('pointercancel', pointerCancel, true);
      doc.removeEventListener('keydown', keyDown);
      doc.removeEventListener('keydown', shiftChanged);
      doc.removeEventListener('keyup', shiftChanged);
      doc.fonts?.removeEventListener('loadingdone', fontsLoaded);
      if (activeLayers.get(doc) === root) activeLayers.delete(doc);
      for (const id of textViews.keys()) removeTextView(id);
      root.remove();
      properties.remove();
      if (needsPosition && container.style.position === 'relative') container.style.position = originalPosition;
    },
  };
}
