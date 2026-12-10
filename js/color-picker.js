// Trace colour picker: palette swatches (C1-C16, F1-F12 of js/colors.js), the caller's recent
// colours, a native colour input and a hex field. createColorPicker() builds the DOM; the helpers
// above it are DOM-free (tests/color-picker.test.js). The trace editor (js/trace-editor.js) mounts
// it and keeps the recent colours with loadRecentColors/saveRecentColors.
import { defaultColor } from './colors.js';

export const I18N = {
  en: {
    color: 'Color',
    channels: 'Channels',
    darkChannels: 'Channels, dark',
    functions: 'Functions',
    recent: 'Recent',
    custom: 'Custom',
    hex: 'Hex code',
    invalidHex: 'Use 3 or 6 hex digits (0–9, A–F).',
  },
  ko: {
    color: '색',
    channels: '채널',
    darkChannels: '채널(진한 색)',
    functions: '함수',
    recent: '최근',
    custom: '직접 고르기',
    hex: '16진 코드',
    invalidHex: '16진 숫자(0–9, A–F)를 3자리 또는 6자리로 입력하세요.',
  },
};

/** Read CSS-style RGB hex with an optional hash and surrounding whitespace. */
export function normalizeHex(text) {
  if (typeof text !== 'string') return null;
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!match) return null;
  const digits = match[1].toUpperCase();
  return `#${digits.length === 3 ? digits.replace(/./g, digit => digit + digit) : digits}`;
}

export function paletteGroups() {
  return [
    { id: 'channels', labelKey: 'channels', prefix: 'C', start: 1, count: 8 },
    { id: 'dark-channels', labelKey: 'darkChannels', prefix: 'C', start: 9, count: 8 },
    { id: 'functions', labelKey: 'functions', prefix: 'F', start: 1, count: 12 },
  ].map(({ id, labelKey, prefix, start, count }) => ({
    id, labelKey,
    colors: Array.from({ length: count }, (_, index) => {
      const name = `${prefix}${start + index}`;
      return { name, hex: defaultColor(name) };
    }),
  }));
}

/** localStorage key of the recent colours (newest first) and how many are kept. */
export const RECENT_KEY = 'oahu.recentColors';
export const RECENT_MAX = 8;

/**
 * `list` with `hex` moved (or added) to the front: valid, distinct, upper case, at most RECENT_MAX.
 * Without `hex`: `list` cleaned up the same way.
 */
export function addRecentColor(list, hex) {
  const all = [normalizeHex(hex), ...(Array.isArray(list) ? list.map(normalizeHex) : [])];
  return [...new Set(all.filter(Boolean))].slice(0, RECENT_MAX);
}

/** localStorage, or null where it is missing (jsc) or blocked (privacy settings throw on access). */
function storageOf(storage) {
  try {
    return storage === undefined ? globalThis.localStorage ?? null : storage;
  } catch {
    return null;
  }
}

/** The stored recent colours (valid ones only); [] when absent, unreadable or blocked. */
export function loadRecentColors(storage) {
  try {
    const list = JSON.parse(storageOf(storage)?.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(list) ? addRecentColor(list) : [];
  } catch {
    return [];
  }
}

/** Store the recent colours; storage errors (blocked, full) are ignored. */
export function saveRecentColors(list, storage) {
  try {
    storageOf(storage)?.setItem(RECENT_KEY, JSON.stringify(addRecentColor(list)));
  } catch {
    // Not kept for the next visit; the list still holds for this page.
  }
}

/**
 * `rows` contains one array per rendered row, top to bottom, with one item per swatch.
 * Positions are zero-based { row, col }. Horizontal and vertical moves stop at the edges.
 * Vertical moves skip empty rows and clamp the current column to the destination row.
 * Returns null for an unsupported key or a missing or invalid current position.
 */
export function gridMove(rows, current, key) {
  if (!current) return null;
  const { row, col } = current;
  const length = rows[row]?.length ?? 0;
  if (!Number.isInteger(row) || !Number.isInteger(col) || col < 0 || col >= length) return null;

  switch (key) {
    case 'ArrowLeft': return { row, col: Math.max(0, col - 1) };
    case 'ArrowRight': return { row, col: Math.min(length - 1, col + 1) };
    case 'ArrowUp':
    case 'ArrowDown': {
      const step = key === 'ArrowUp' ? -1 : 1;
      for (let next = row + step; next >= 0 && next < rows.length; next += step) {
        if (rows[next].length) return { row: next, col: Math.min(col, rows[next].length - 1) };
      }
      return current;
    }
    case 'Home': return { row: rows.findIndex(items => items.length), col: 0 };
    case 'End': {
      // (No findLastIndex: Chrome and Edge 93 to 96, which the app supports, lack it.)
      let last = rows.length - 1;
      while (last > 0 && !rows[last].length) last--;
      return { row: last, col: rows[last].length - 1 };
    }
    default: return null;
  }
}

const COLUMNS = 8;
const STYLE_ID = 'oahu-cp-style';
const STYLE = `
.oahu-cp-root {
  color: var(--chrome-fg, #212121);
  background: #FFFFFF;
  font: 12px/1.4 var(--font-ui, Pretendard, system-ui, sans-serif);
  font-variant-numeric: tabular-nums;
}
.oahu-cp-title { margin: 0 0 6px; font-weight: 700; }
.oahu-cp-palette, .oahu-cp-group { display: grid; gap: 6px; }
.oahu-cp-label { color: var(--chrome-muted, #666666); }
.oahu-cp-row { display: flex; gap: 8px; padding: 0 5px 3px; }
.oahu-cp-swatch {
  box-sizing: border-box;
  position: relative;
  flex: 0 0 16px;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 1px solid var(--chrome-line, #E6E6E6);
  border-radius: var(--radius, var(--chrome-radius, 0));
  cursor: pointer;
  forced-color-adjust: none;
}
.oahu-cp-swatch[aria-checked="true"]::after {
  content: "";
  position: absolute;
  inset: -4px;
  border: 2px solid var(--chrome-fg, #212121);
  pointer-events: none;
}
.oahu-cp-swatch:hover { outline: 1px solid var(--chrome-muted, #666666); outline-offset: 3px; }
.oahu-cp-swatch:focus-visible { outline: 2px solid var(--accent, #FF0000); outline-offset: 3px; }
.oahu-cp-custom {
  display: flex;
  align-items: end;
  gap: 12px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--chrome-line, #E6E6E6);
}
.oahu-cp-root .oahu-cp-field { display: grid; justify-items: start; gap: 4px; }
.oahu-cp-root .oahu-cp-native, .oahu-cp-root .oahu-cp-hex {
  box-sizing: border-box;
  height: 26px;
  margin: 0;
  border: 1px solid var(--chrome-line, #E6E6E6);
  border-radius: var(--radius, var(--chrome-radius, 0));
  color: inherit;
  background: #FFFFFF;
  font: inherit;
}
.oahu-cp-root .oahu-cp-native { appearance: none; width: 36px; padding: 3px; cursor: pointer; }
.oahu-cp-native::-webkit-color-swatch-wrapper { padding: 0; }
.oahu-cp-native::-webkit-color-swatch { border: 1px solid var(--chrome-line, #E6E6E6); border-radius: 0; }
.oahu-cp-native::-moz-color-swatch { border: 1px solid var(--chrome-line, #E6E6E6); border-radius: 0; }
.oahu-cp-root .oahu-cp-hex {
  width: 10ch;
  padding: 3px 5px;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
}
.oahu-cp-root .oahu-cp-native:focus-visible, .oahu-cp-root .oahu-cp-hex:focus-visible {
  outline: 2px solid var(--accent, #FF0000);
  outline-offset: 1px;
}
.oahu-cp-root .oahu-cp-hex[aria-invalid="true"] { border-bottom: 2px solid var(--accent, #FF0000); }
.oahu-cp-error { margin: 0; color: #D00000; font-size: 11px; } /* 5.7:1 on white; the accent red is 4.0:1 */
.oahu-cp-error:not(:empty) { margin-top: 4px; }
`;

let nextId = 0;

/**
 * The picker element and its controls. Colours are '#RRGGBB' upper case in and out.
 * onInput(hex): a preview (the native input's input event); onChange(hex): a committed choice
 * (a swatch, the native input's change, a valid hex code on Enter or blur). Setting `value` fires
 * nothing. commit() commits an edited hex field (false: invalid). destroy() removes the listeners
 * and the element.
 * @param {{value?: string, lang?: 'en'|'ko', recent?: string[], onInput?: (hex: string) => void,
 *   onChange?: (hex: string) => void}} o
 */
export function createColorPicker({ value, lang = 'en', recent = [], onInput, onChange }) {
  const doc = document;
  if (!doc.getElementById(STYLE_ID)) {
    doc.head.append(Object.assign(doc.createElement('style'), { id: STYLE_ID, textContent: STYLE }));
  }

  const id = `oahu-cp-${++nextId}`;
  const element = doc.createElement('div');
  element.className = 'oahu-cp-root';
  element.innerHTML = `
    <p class="oahu-cp-title" id="${id}-title"></p>
    <div class="oahu-cp-palette" role="radiogroup" aria-labelledby="${id}-title"></div>
    <div class="oahu-cp-custom">
      <label class="oahu-cp-field">
        <span class="oahu-cp-label"></span>
        <input class="oahu-cp-native" type="color">
      </label>
      <label class="oahu-cp-field">
        <span class="oahu-cp-label"></span>
        <input class="oahu-cp-hex" type="text" dir="ltr" spellcheck="false" autocomplete="off" autocapitalize="off">
      </label>
    </div>
    <p class="oahu-cp-error" id="${id}-error" role="alert"></p>`;

  const title = element.querySelector('.oahu-cp-title');
  const palette = element.querySelector('.oahu-cp-palette');
  const [customLabel, hexLabel] = element.querySelectorAll('.oahu-cp-label');
  const native = element.querySelector('.oahu-cp-native');
  const field = element.querySelector('.oahu-cp-hex');
  const error = element.querySelector('.oahu-cp-error');

  const groups = paletteGroups();
  const recentHexes = [...new Set(recent.map(normalizeHex).filter(Boolean))].slice(0, COLUMNS);
  if (recentHexes.length) {
    groups.push({ id: 'recent', labelKey: 'recent', colors: recentHexes.map(hex => ({ hex })) });
  }

  const rows = [];
  const swatches = new Map();
  const labels = new Map();
  for (const group of groups) {
    const section = doc.createElement('div');
    section.className = 'oahu-cp-group';
    section.setAttribute('role', 'group');
    const label = doc.createElement('div');
    label.className = 'oahu-cp-label';
    label.id = `${id}-${group.id}`;
    section.setAttribute('aria-labelledby', label.id);
    labels.set(group.labelKey, label);
    section.append(label);
    for (let start = 0; start < group.colors.length; start += COLUMNS) {
      const line = doc.createElement('div');
      line.className = 'oahu-cp-row';
      const row = group.colors.slice(start, start + COLUMNS).map(({ name, hex }, col) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'oahu-cp-swatch';
        button.style.backgroundColor = hex;
        button.setAttribute('role', 'radio');
        button.setAttribute('aria-checked', 'false');
        button.tabIndex = -1;
        button.title = name ? `${name}, ${hex}` : hex;
        button.setAttribute('aria-label', button.title);
        const swatch = { button, hex, position: { row: rows.length, col } };
        swatches.set(button, swatch);
        line.append(button);
        return swatch;
      });
      rows.push(row);
      section.append(line);
    }
    palette.append(section);
  }
  const orderedSwatches = rows.flat();

  let current;
  let selected;
  let tabStop;
  let strings;
  let edited = false;

  function setLang(language) {
    element.lang = language === 'ko' ? 'ko' : 'en';
    strings = I18N[element.lang];
    title.textContent = strings.color;
    for (const [key, label] of labels) label.textContent = strings[key];
    customLabel.textContent = strings.custom;
    hexLabel.textContent = strings.hex;
    if (error.textContent) error.textContent = strings.invalidHex;
  }

  function setTabStop(swatch) {
    if (tabStop === swatch) return;
    if (tabStop) tabStop.button.tabIndex = -1;
    tabStop = swatch;
    tabStop.button.tabIndex = 0;
  }

  function clearError() {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
    error.textContent = '';
  }

  function showValue(hex, swatch = orderedSwatches.find(item => item.hex === hex)) {
    current = hex;
    if (native.value.toUpperCase() !== hex) native.value = hex;
    field.value = hex;
    edited = false;
    clearError();
    if (selected !== swatch) {
      selected?.button.setAttribute('aria-checked', 'false');
      selected = swatch;
      selected?.button.setAttribute('aria-checked', 'true');
    }
    setTabStop(swatches.get(doc.activeElement) ?? selected ?? rows[0][0]);
  }

  /**
   * Commit the hex field; false (and the field marked) when its text is not a colour. quiet: the
   * message line stays empty (blur), so nothing moves under a pointer that is pressing a button.
   */
  function commitHex(quiet = false) {
    const hex = normalizeHex(field.value);
    if (!hex) {
      field.setAttribute('aria-invalid', 'true');
      if (quiet) return false;
      field.setAttribute('aria-describedby', error.id);
      if (!error.textContent) error.textContent = strings.invalidHex;
      return false;
    }
    showValue(hex);
    onChange?.(hex);
    return true;
  }

  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  palette.addEventListener('focusin', event => {
    const swatch = swatches.get(event.target);
    if (swatch) setTabStop(swatch);
  }, options);
  palette.addEventListener('click', event => {
    const swatch = swatches.get(event.target);
    if (!swatch) return;
    swatch.button.focus({ preventScroll: true });
    showValue(swatch.hex, swatch);
    onChange?.(swatch.hex);
  }, options);
  palette.addEventListener('keydown', event => {
    const swatch = swatches.get(event.target);
    if (!swatch) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) swatch.button.click();
      return;
    }
    const next = gridMove(rows, swatch.position, event.key);
    if (next) {
      event.preventDefault();
      rows[next.row][next.col].button.focus();
    }
  }, options);

  function readNative(callback) {
    const hex = normalizeHex(native.value);
    if (!hex) return;
    showValue(hex);
    callback?.(hex);
  }

  native.addEventListener('input', () => readNative(onInput), options);
  native.addEventListener('change', () => readNative(onChange), options);
  field.addEventListener('input', () => {
    edited = true;
    clearError();
  }, options);
  // Enter commits. A valid code leaves the key to the container (a form applies, like Enter in its
  // other text fields); an invalid one keeps the form open with the field marked.
  field.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    if (event.repeat) event.preventDefault();
    else if ((edited || field.value !== current) && !commitHex()) event.preventDefault();
  }, options);
  // Blur commits a valid code; an invalid one is only marked (the message comes with Enter or
  // commit()): a message line appearing here would move the buttons below while they are pressed.
  field.addEventListener('blur', () => {
    if (edited || field.value !== current) commitHex(true);
  }, options);

  setLang(lang);
  showValue(normalizeHex(value) ?? groups[0].colors[0].hex);

  return {
    element,
    get value() { return current; },
    set value(hex) {
      const normalized = normalizeHex(hex);
      if (normalized) showValue(normalized);
    },
    setLang,
    focus: () => tabStop.button.focus(),
    /**
     * Commit an edited hex field now (as Enter would; call it before reading `value` on a form's
     * Apply). False when the field holds an invalid code: it is marked and focused.
     */
    commit() {
      if (!edited && field.value === current) return true;
      if (commitHex()) return true;
      field.focus();
      return false;
    },
    destroy() {
      listeners.abort();
      element.remove();
    },
  };
}
