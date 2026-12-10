import { anchorToPoint, divLabelText, pointToAnchor } from './annotate.js';
import {
  createTextBox, deserialize, I18N as TEXTBOX_I18N, makeTextBox, renderToCanvas, serialize,
  shouldIgnoreGlobalKey,
} from './textbox.js';

export const I18N = {
  en: {
    'annotate.layer': 'Pane annotations',
    'annotate.select': 'Select',
    'annotate.arrow': 'Arrow',
    'annotate.rect': 'Rectangle',
    'annotate.text': 'Text',
    'annotate.divlabel': 'Division label',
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
    'annotate.layer': '파형 창 주석',
    'annotate.select': '선택',
    'annotate.arrow': '화살표',
    'annotate.rect': '사각형',
    'annotate.text': '텍스트',
    'annotate.divlabel': '눈금당 단위 표시',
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
const FONT_FAMILY = '"Pretendard Variable", "Helvetica Neue", Arial, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
const LABEL_FONT = `14px ${FONT_FAMILY}`;
const TOOLS = new Set(['select', 'arrow', 'rect', 'text', 'divlabel']);
const activeLayers = new WeakMap();
let layerNumber = 0;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const contains = (rect, point) => point.x >= rect.x && point.x <= rect.x + rect.w &&
  point.y >= rect.y && point.y <= rect.y + rect.h;
const paneUnder = (panes, point) => [...panes.values()].find(({ rect }) => contains(rect, point));
const shift = (point, dx, dy) => ({ x: point.x + dx, y: point.y + dy });
const xy = ({ x, y }) => `${x} ${y}`;
const linePath = (from, to) => `M ${xy(from)} L ${xy(to)}`;

function rectPath({ x, y, w, h }) {
  return `M ${x} ${y} h ${w} v ${h} h ${-w} Z`;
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
  const text = item.kind === 'divlabel' ? divLabelText(item, pane) : item.text;
  return text.replace(/[\r\n\t]/g, ' ');
}

function describe(item, panes, measure, valueAt) {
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
    if (item.kind === 'rect') {
      const path = rectPath({
        x: Math.min(from.x, to.x), y: Math.min(from.y, to.y),
        w: Math.abs(from.x - to.x), h: Math.abs(from.y - to.y),
      });
      return { frames, handles, paths: [{ path, color: item.color, width: item.width, fill: item.fill }] };
    }
    const heads = [headPath(from, to), item.heads === 'both' ? headPath(to, from) : ''].join(' ');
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
  const scope = item.kind === 'scopelabel';
  const pad = scope ? 4 : 0;
  const w = Math.ceil(measure.measureText(text).width) + 2 * pad;
  const h = 22;
  const { rect } = pane;
  const bounds = {
    x: clamp(at.x, rect.x, Math.max(rect.x, rect.x + rect.w - w)),
    y: clamp(at.y, rect.y, Math.max(rect.y, rect.y + rect.h - h)),
    w, h,
  };
  const label = { text, x: bounds.x + pad, y: bounds.y + 16, color: item.color, bounds };
  const paths = [];
  const handles = [];
  if (scope) {
    if (item.t !== null && Object.hasOwn(pane.traces, item.trace)) {
      const v = valueAt(item.trace, item.t);
      if (Number.isFinite(v)) {
        const point = anchorToPoint({ space: 'data', pane: pane.index, trace: item.trace, t: item.t, v }, pane);
        const edge = {
          x: clamp(point.x, bounds.x, bounds.x + bounds.w),
          y: clamp(point.y, bounds.y, bounds.y + bounds.h),
        };
        paths.push({ path: linePath(edge, point), color: item.color, width: WIDTH });
        handles.push({ key: 'leader', point, pane });
      }
    }
    paths.push({ path: rectPath(bounds), fill: '#FFFFFF', color: item.color, width: WIDTH });
  }
  return { frames, handles, paths, label };
}

function nearestTrace(point, pane, valueAt) {
  let closest = null;
  for (const trace of Object.keys(pane.traces)) {
    const anchor = pointToAnchor(point, pane, 'data', trace);
    const value = valueAt(trace, anchor.t);
    if (!Number.isFinite(value)) continue;
    anchor.v = value;
    const distance = Math.abs(point.y - anchorToPoint(anchor, pane).y);
    if (!closest || distance < closest.distance) closest = { anchor, distance };
  }
  return closest;
}

function inside(point, pane) {
  const { x, y, w, h } = pane.rect;
  return { x: clamp(point.x, x, x + w), y: clamp(point.y, y, y + h) };
}

function paneAnchor(point, pane) {
  const anchor = pointToAnchor(point, pane, 'pane');
  return { ...anchor, x: clamp(anchor.x, 0, 1), y: clamp(anchor.y, 0, 1) };
}

function anchored(point, pane, valueAt) {
  const bounded = inside(point, pane);
  const nearest = nearestTrace(bounded, pane, valueAt);
  return nearest?.distance <= 12 ? nearest.anchor : paneAnchor(bounded, pane);
}

function moveItem(item, dx, dy, panes) {
  const anchors = item.from ? [item.from, item.to] : [item.at];
  const points = anchors.map(anchor => anchorToPoint(anchor, panes.get(anchor.pane)));
  if (points.some(point => !point)) return item;

  // Apply one shared offset even when only one endpoint reaches a pane edge.
  let xMin = -Infinity;
  let xMax = Infinity;
  let yMin = -Infinity;
  let yMax = Infinity;
  anchors.forEach((anchor, i) => {
    if (anchor.space !== 'pane') return;
    const { x, y, w, h } = panes.get(anchor.pane).rect;
    const point = points[i];
    xMin = Math.max(xMin, x - point.x);
    xMax = Math.min(xMax, x + w - point.x);
    yMin = Math.max(yMin, y - point.y);
    yMax = Math.min(yMax, y + h - point.y);
  });
  dx = clamp(dx, xMin, xMax);
  dy = clamp(dy, yMin, yMax);
  if (!dx && !dy) return item;

  const moved = anchors.map((anchor, i) => {
    const point = shift(points[i], dx, dy);
    const pane = panes.get(anchor.pane);
    return anchor.space === 'pane' ? paneAnchor(point, pane) : pointToAnchor(point, pane, 'data', anchor.trace);
  });
  if (item.from) return { ...item, from: moved[0], to: moved[1] };
  if (item.kind === 'scopelabel' && item.t !== null) {
    const pane = panes.get(item.pane);
    const { tStart, tEnd } = pane.view;
    return { ...item, at: moved[0], t: item.t + dx / pane.rect.w * (tEnd - tStart) };
  }
  return { ...item, at: moved[0] };
}

export function createAnnotationLayer(container, {
  annotations, getPanes, valueAt = () => null, t = key => I18N.en[key] ?? key, onChange,
}) {
  const doc = container.ownerDocument;
  const view = doc.defaultView;
  const prefix = `oahu-annotation-${++layerNumber}`;
  const originalPosition = container.style.position;
  const needsPosition = view.getComputedStyle(container).position === 'static';
  if (needsPosition) container.style.position = 'relative';

  const root = doc.createElement('div');
  root.setAttribute('role', 'group');
  const textSurface = doc.createElement('div');
  const handles = doc.createElement('div');
  const measure = doc.createElement('canvas').getContext('2d');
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
  root.append(svg, textSurface, handles);
  container.append(root);

  let tool = 'select';
  let selectedId = null;
  let gesture = null;
  let draft = null;
  let draftNumber = 0;
  let override = null;
  let disposed = false;
  const textViews = new Map();
  const activate = () => activeLayers.set(doc, root);
  if (!activeLayers.has(doc)) activate();

  function translate(key) {
    const translated = t(key);
    if (translated !== key && translated != null) return translated;
    return I18N.en[key] ?? TEXTBOX_I18N.en[key] ?? key;
  }

  function paneMap() {
    return new Map(getPanes().map(pane => [pane.index, pane]));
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
      const { text, x, y, color, bounds } = geometry.label;
      if (interactive && item.kind === 'divlabel') {
        group.append(svgElement('path', { d: rectPath(bounds), fill: 'transparent', 'pointer-events': 'fill' }));
      }
      const node = svgElement('text', { x, y, fill: color, 'pointer-events': 'none' });
      node.style.whiteSpace = 'pre';
      node.textContent = text;
      group.append(node);
    }
    fragment.append(group);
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
    const box = { ...deserialize(item.box), x: at.x - x, y: at.y - y };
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
              selectedId = annotations.add({ ...pending, box: { ...pending.box, text } });
            }
            return;
          }
          const current = annotations.get(item.id);
          if (current?.kind !== 'text') return;
          if (text.trim()) annotations.update(item.id, { box: { ...current.box, text } });
          else annotations.remove(item.id);
        },
        onEditEnd() {
          if (draft?.id === item.id) draft = null;
          if (!disposed && !entry.removing) render();
        },
      });
      editor.element.dataset.annotationId = item.id;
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
    const items = annotations.list();
    if (selectedId !== draft?.id && !items.some(item => item.id === selectedId)) selectedId = null;
    if (draft) items.push(draft);
    const preview = gesture?.preview;
    if (preview) {
      const index = items.findIndex(item => item.id === preview.id);
      if (index < 0) items.push(preview);
      else items[index] = preview;
    }
    root.setAttribute('aria-label', translate('annotate.layer'));
    measure.font = LABEL_FONT;
    const defs = svgElement('defs');
    const fragment = doc.createDocumentFragment();
    const clips = new Map();
    const visibleText = new Set();
    let selectedHandles = [];
    for (const item of items) {
      const geometry = describe(item, panes, measure, valueAt);
      if (!geometry) continue;
      if (item.kind === 'text') {
        visibleText.add(item.id);
        showText(item, geometry, visibleText.size);
        continue;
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
      showVector(item, geometry, clips.get(clipKey), fragment, item === preview);
      if (tool === 'select' && item.id === selectedId) selectedHandles = showHandles(item.id, geometry);
    }
    svg.replaceChildren(defs, fragment);
    handles.replaceChildren(...selectedHandles);
    for (const id of textViews.keys()) {
      if (!visibleText.has(id)) removeTextView(id);
    }
    positionOverride(panes);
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
      position: 'absolute', pointerEvents: 'auto', font: LABEL_FONT, background: '#FFFFFF', color: COLOR,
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
    if (event.button !== 0 || !event.isPrimary || gesture || event.target.closest('input, textarea')) return;
    const target = targetAt(event);
    const id = target?.dataset.annotationId;
    const handle = target?.dataset.annotationHandle;
    // Moving focus out of an editor can commit a change and replace the SVG nodes.
    if (root.contains(doc.activeElement)) doc.activeElement.blur();
    const point = layerPoint(event);
    const panes = paneMap();
    if (tool === 'select') {
      const item = id && annotations.get(id);
      if (!item) return;
      gesture = { pointer: event.pointerId, start: point, item, handle };
      // Keep the clicked nodes mounted so the browser can dispatch a native double-click.
      if (selectedId !== id) {
        selectedId = id;
        for (const [textId, { editor }] of textViews) {
          editor.element.style.outline = textId === id ? `1px solid ${ACCENT}` : '';
        }
        const geometry = describe(item, panes, measure, valueAt);
        handles.replaceChildren(...(geometry?.handles ? showHandles(id, geometry) : []));
      }
    } else {
      const pane = paneUnder(panes, point);
      if (!pane) return;
      const from = tool === 'arrow' || tool === 'rect' ? anchored(point, pane, valueAt) : null;
      gesture = { pointer: event.pointerId, start: point, pane: pane.index, tool, from };
      root.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function updateGesture(event) {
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
      if (pane) gesture.preview = { ...item, [handle]: anchored(point, pane, valueAt) };
    } else if (item) {
      gesture.preview = moveItem(item, dx, dy, panes);
    } else if (from) {
      const pane = paneUnder(panes, point) ?? panes.get(gesture.pane);
      if (pane && anchorToPoint(from, panes.get(from.pane))) gesture.preview = {
        kind: creating, from, to: anchored(point, pane, valueAt), color: COLOR, width: WIDTH,
      };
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

  function pointerUp(event) {
    if (gesture?.pointer !== event.pointerId) return;
    event.stopPropagation();
    updateGesture(event);
    const { preview, drag, pane: index, tool: creating } = gesture;
    cancelGesture();
    if (!preview && !creating) return;

    if (preview?.id) {
      annotations.update(preview.id, preview);
    } else if (preview) {
      selectedId = annotations.add(preview);
    } else if (!drag && (creating === 'text' || creating === 'divlabel')) {
      const pane = paneMap().get(index);
      const point = layerPoint(event);
      if (pane && contains(pane.rect, point)) {
        if (creating === 'text') editNewText(anchored(point, pane, valueAt));
        else {
          const at = paneAnchor(point, pane);
          const axis = at.y >= 0.8 ? 'x' : 'y';
          const trace = axis === 'x' ? null :
            nearestTrace(point, pane, valueAt)?.anchor.trace ?? Object.keys(pane.traces)[0] ?? null;
          selectedId = annotations.add({ kind: 'divlabel', pane: index, axis, trace, at, text: null });
        }
      }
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

  function keyDown(event) {
    if (activeLayers.get(doc) !== root || event.defaultPrevented || shouldIgnoreGlobalKey(event)) return;
    const key = event.key.toLowerCase();
    const undo = (event.ctrlKey || event.metaKey) && key === 'z' && !event.shiftKey;
    const redo = ((event.ctrlKey || event.metaKey) && key === 'z' && event.shiftKey) ||
      (event.ctrlKey && key === 'y');
    if (key === 'escape' && gesture) {
      cancelGesture();
      render();
    } else if (undo || redo) {
      if (!(undo ? annotations.undo() : annotations.redo())) return;
    } else if ((key === 'delete' || key === 'backspace') && selectedId) {
      annotations.remove(selectedId);
    } else {
      return;
    }
    event.preventDefault();
  }

  // Listen on the document until capture starts, so a drag can leave a thin hit shape.
  container.addEventListener('pointerdown', activate, true);
  root.addEventListener('pointerdown', pointerDown);
  doc.addEventListener('pointermove', pointerMove, true);
  doc.addEventListener('pointerup', pointerUp, true);
  doc.addEventListener('pointercancel', pointerCancel, true);
  root.addEventListener('lostpointercapture', pointerCancel);
  root.addEventListener('dblclick', doubleClick);
  doc.addEventListener('keydown', keyDown);
  doc.fonts?.addEventListener('loadingdone', render);
  const unsubscribe = annotations.subscribe(() => {
    cancelGesture();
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
      svg.style.pointerEvents = tool === 'select' ? 'none' : 'auto';
      svg.style.cursor = tool === 'select' ? '' : 'crosshair';
      render();
    },
    getTool: () => tool,
    render,
    async drawToCanvas(ctx, scale = 1) {
      if (!(Number.isFinite(scale) && scale > 0)) throw new TypeError('annotate: invalid scale');
      const panes = paneMap();
      const items = annotations.list();
      const fonts = new Set();
      for (const item of items) {
        const pane = panes.get(item.at?.pane);
        if (pane && (item.kind === 'divlabel' || item.kind === 'scopelabel')) {
          const text = labelText(item, pane);
          if (text) fonts.add(text);
        }
      }
      await Promise.all([...fonts].map(text => doc.fonts?.load(LABEL_FONT, text).catch(() => {})));

      measure.font = LABEL_FONT;
      const textBoxes = [];
      for (const item of items) {
        const geometry = describe(item, panes, measure, valueAt);
        if (!geometry) continue;
        const clip = new view.Path2D(geometry.frames.map(frame => rectPath(frame.rect)).join(' '));
        if (item.kind === 'text') {
          textBoxes.push({ box: { ...deserialize(item.box), ...geometry.at }, clip });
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
            const { text, x, y, color } = geometry.label;
            ctx.font = LABEL_FONT;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            ctx.fillStyle = color;
            ctx.fillText(text, x, y);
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
      container.removeEventListener('pointerdown', activate, true);
      doc.removeEventListener('pointermove', pointerMove, true);
      doc.removeEventListener('pointerup', pointerUp, true);
      doc.removeEventListener('pointercancel', pointerCancel, true);
      doc.removeEventListener('keydown', keyDown);
      doc.fonts?.removeEventListener('loadingdone', render);
      if (activeLayers.get(doc) === root) activeLayers.delete(doc);
      for (const id of textViews.keys()) removeTextView(id);
      root.remove();
      if (needsPosition && container.style.position === 'relative') container.style.position = originalPosition;
    },
  };
}
