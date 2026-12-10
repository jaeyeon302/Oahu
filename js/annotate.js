import { deserialize as deserializeBox, serialize as serializeBox } from './textbox.js';
import { formatPerDiv } from './view.js';

const SCHEMA = 'oahu.annotations/1';
const COLOR = '#212121';
const WIDTH = 1.5;
const HISTORY_LIMIT = 200;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const FILL = /^#[\da-f]{8}$/i;

/**
 * @typedef {{space:'data', pane:number, trace:string, t:number, v:number}} DataAnchor
 * @typedef {{space:'pane', pane:number, x:number, y:number}} PaneAnchor
 * @typedef {DataAnchor|PaneAnchor} Anchor
 * @typedef {{index:number, rect:{x:number,y:number,w:number,h:number},
 *   view:{tStart:number,tEnd:number},
 *   traces:Object<string,{center:number,perDiv:number,unit:string,color:string}>}} PaneInfo
 */

function requireValue(condition, message) {
  if (!condition) throw new TypeError(`annotate: ${message}`);
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isString = value => typeof value === 'string' && value.trim().length > 0;
const isPane = value => Number.isInteger(value) && value >= 0;
const isFraction = value => Number.isFinite(value) && value >= 0 && value <= 1;
const own = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;

function normalizeAnchor(anchor, paneOnly = false) {
  requireValue(isObject(anchor) && isPane(anchor.pane), 'anchor needs a valid pane');
  const { space, pane } = anchor;
  if (space === 'pane') {
    const { x, y } = anchor;
    requireValue(isFraction(x) && isFraction(y), 'pane coordinates must be between 0 and 1');
    return { space, pane, x, y };
  }
  requireValue(!paneOnly && space === 'data', 'invalid anchor space');
  const { trace, t, v } = anchor;
  requireValue(isString(trace) && Number.isFinite(t) && Number.isFinite(v), 'invalid data anchor');
  return { space, pane, trace, t, v };
}

function normalizeItem(item) {
  requireValue(isObject(item), 'item must be an object');
  const { id, kind, color = COLOR, width = WIDTH } = item;
  requireValue(id === undefined || isString(id), 'id must be a non-empty string');
  if (kind === 'text') {
    const at = normalizeAnchor(item.at);
    let box;
    try {
      box = serializeBox(deserializeBox(item.box));
    } catch (error) {
      throw new TypeError(`annotate: invalid text box: ${error.message}`);
    }
    return { id, kind, at, box };
  }

  requireValue(isString(color), 'color must be a non-empty string');
  if (kind === 'arrow' || kind === 'rect') {
    const from = normalizeAnchor(item.from);
    const to = normalizeAnchor(item.to);
    requireValue(Number.isFinite(width) && width > 0, 'width must be positive');
    if (kind === 'arrow') {
      const { heads = 'end' } = item;
      requireValue(heads === 'end' || heads === 'both', 'invalid arrow heads');
      return { id, kind, from, to, color, width, heads };
    }
    const { fill = null } = item;
    requireValue(fill === null || (typeof fill === 'string' && FILL.test(fill)), 'invalid rectangle fill');
    return { id, kind, from, to, color, width, fill };
  }

  requireValue(kind === 'divlabel' || kind === 'scopelabel', 'unknown annotation kind');
  const { pane, trace, text } = item;
  const at = normalizeAnchor(item.at, true);
  requireValue(pane === at.pane, 'label pane and anchor pane must match');
  if (kind === 'divlabel') {
    const { axis } = item;
    requireValue(axis === 'x' || axis === 'y', 'invalid division label axis');
    requireValue(trace === null || isString(trace), 'invalid division label trace');
    requireValue(text === null || typeof text === 'string', 'invalid division label text');
    return { id, kind, pane, axis, trace, at, text, color };
  }
  const { t } = item;
  requireValue(isString(trace) && isString(text), 'scope label needs a trace and text');
  requireValue(t === null || Number.isFinite(t), 'invalid scope label time');
  return { id, kind, pane, trace, t, text, at, color };
}

function copyItem(item) {
  if (item.box) return { ...item, at: { ...item.at }, box: { ...item.box } };
  if (item.at) return { ...item, at: { ...item.at } };
  return { ...item, from: { ...item.from }, to: { ...item.to } };
}

export function createAnnotations(items = []) {
  let nextId = 1;
  const listeners = new Set();
  const past = [];
  const future = [];

  function assignId(usedIds) {
    let id;
    do {
      id = `annotation-${nextId++}`;
    } while (usedIds.has(id));
    return id;
  }

  function readItems(input) {
    requireValue(Array.isArray(input), 'items must be an array');
    const ids = new Set();
    const normalized = Array.from(input, normalizeItem);
    for (const item of normalized) {
      if (item.id === undefined) continue;
      requireValue(!ids.has(item.id), 'duplicate id');
      ids.add(item.id);
    }
    for (const item of normalized) item.id ??= assignId(ids);
    return normalized;
  }

  let current = readItems(items);

  function notify() {
    for (const listener of [...listeners]) listener();
  }

  function commit(next) {
    past.push(current);
    if (past.length > HISTORY_LIMIT) past.shift();
    current = next;
    future.length = 0;
    notify();
  }

  function restore(from, to) {
    if (!from.length) return false;
    to.push(current);
    current = from.pop();
    notify();
    return true;
  }

  return {
    list: () => current.map(copyItem),
    get(id) {
      requireValue(isString(id), 'id must be a non-empty string');
      const item = current.find(item => item.id === id);
      return item && copyItem(item);
    },
    add(item) {
      const next = normalizeItem(item);
      const ids = new Set(current.map(item => item.id));
      requireValue(!ids.has(next.id), 'duplicate id');
      next.id ??= assignId(ids);
      commit([...current, next]);
      return next.id;
    },
    update(id, patch) {
      requireValue(isString(id), 'id must be a non-empty string');
      requireValue(isObject(patch), 'patch must be an object');
      const index = current.findIndex(item => item.id === id);
      requireValue(index !== -1, 'unknown id');
      requireValue(!Object.hasOwn(patch, 'id') || patch.id === id, 'cannot change an id');
      const next = normalizeItem({ ...current[index], ...patch });
      if (JSON.stringify(next) === JSON.stringify(current[index])) return;
      commit(current.map((item, i) => i === index ? next : item));
    },
    remove(id) {
      requireValue(isString(id), 'id must be a non-empty string');
      const next = current.filter(item => item.id !== id);
      if (next.length !== current.length) commit(next);
    },
    clear() {
      if (current.length) commit([]);
    },
    undo: () => restore(past, future),
    redo: () => restore(future, past),
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    serialize: () => ({ schema: SCHEMA, items: current.map(copyItem) }),
    load(json) {
      requireValue(isObject(json) && json.schema === SCHEMA, 'unsupported schema');
      current = readItems(json.items);
      past.length = 0;
      future.length = 0;
      notify();
    },
    subscribe(fn) {
      requireValue(typeof fn === 'function', 'subscriber must be a function');
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export function anchorToPoint(anchor, pane) {
  if (!pane || anchor.pane !== (pane.index ?? 0)) return null;
  const { rect, view, traces } = pane;
  if (anchor.space === 'pane') {
    return { x: rect.x + anchor.x * rect.w, y: rect.y + anchor.y * rect.h };
  }
  requireValue(anchor.space === 'data', 'invalid anchor space');
  const trace = own(traces, anchor.trace);
  if (!trace) return null;
  return {
    x: rect.x + (anchor.t - view.tStart) / (view.tEnd - view.tStart) * rect.w,
    y: rect.y + rect.h / 2 - (anchor.v - trace.center) / trace.perDiv * (rect.h / 8),
  };
}

export function pointToAnchor(point, pane, space, trace) {
  if (!pane) return null;
  const { rect, view, traces } = pane;
  const index = pane.index ?? 0;
  const x = (point.x - rect.x) / rect.w;
  const y = (point.y - rect.y) / rect.h;
  if (space === 'pane') return { space, pane: index, x, y };
  requireValue(space === 'data', 'invalid anchor space');
  const frame = own(traces, trace);
  if (!frame) return null;
  return {
    space, pane: index, trace, t: view.tStart + x * (view.tEnd - view.tStart),
    v: frame.center + (0.5 - y) * 8 * frame.perDiv,
  };
}

export function divLabelText(item, pane) {
  if (item.text !== null) return item.text;
  if (!pane) return '';
  if (item.axis === 'x') return formatPerDiv((pane.view.tEnd - pane.view.tStart) / 10, 'S');
  const trace = own(pane.traces, item.trace);
  return trace ? formatPerDiv(trace.perDiv, trace.unit) : '';
}

export function parseLabelsPosition(value) {
  if (Number.isFinite(value)) return { t: value, rest: '' };
  if (typeof value !== 'string') return null;
  const separator = value.indexOf('|');
  const time = (separator < 0 ? value : value.slice(0, separator)).trim();
  if (!DECIMAL.test(time)) return null;
  const t = Number(time);
  if (!Number.isFinite(t)) return null;
  return { t, rest: separator < 0 ? '' : value.slice(separator + 1) };
}

export function importScopeLabels(lss, paneOf, colors) {
  const values = lss?.values ?? {};
  const positions = new Map();
  for (const [key, value] of Object.entries(values)) {
    const match = /(?:^|\.)([^.]+)\.LabelsPosition$/i.exec(key);
    if (match && !positions.has(match[1].toLowerCase())) {
      positions.set(match[1].toLowerCase(), value);
    }
  }
  const counts = new Map();
  const items = [];
  for (const [trace, info] of Object.entries(lss?.traces ?? {})) {
    const pane = own(paneOf, trace);
    if (info.viewLabels !== true || !isString(info.label) || !isPane(pane)) continue;
    // Prefer the path chosen by parseLss when two objects share a short trace name.
    const value = own(values, `${info.path}.LabelsPosition`) ?? positions.get(trace.toLowerCase());
    const k = counts.get(pane) ?? 0;
    counts.set(pane, k + 1);
    items.push({
      id: `scope-label-${trace}`, kind: 'scopelabel', pane, trace,
      t: parseLabelsPosition(value)?.t ?? null, text: info.label,
      at: { space: 'pane', pane, x: 0.02, y: Math.min(1, 0.04 + 0.06 * k) },
      color: own(colors, trace) ?? COLOR,
    });
  }
  return items;
}
