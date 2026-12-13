// Small popovers of the scope view:
//   openTraceEditor()     one trace: its signal name (LaTeX $...$ allowed), vertical scale per
//                         division, the value at the vertical center of the pane, the label that
//                         follows the waveform (on/off, its box, its text; empty text shows the
//                         signal name, else the trace name), for non-channel traces its own time
//                         window (Time/div, Center time, or "Follow the timebase"; for a trace whose
//                         horizontal axis is not time, e.g. an FFT, its window in that unit and
//                         "Whole record" instead), its colour
//                         (js/color-picker.js) and how it is drawn (line width, line or dots); for a
//                         zoom trace a "Delete zoom" button. Opened by clicking a trace box.
//   openTimebaseEditor()  the shown time window: time per division and the time at the middle of
//                         the screen. Opened by clicking the Timebase box.
//   openLegendEditor()    a pane's legend: the pane's type (Time, XY, 3D and their axes; xypane.js
//                         paneTypeSection), its corner, its arrangement (one row, two rows, one
//                         column), the pane's zero-level markers, and for every legend the font
//                         size and the XY decimation note. Opened by clicking the legend.
//   openZoomEditor()      a zoom area dragged on a pane (R15): the waveforms to zoom and the time
//                         pane to show them in (XY and 3D panes are listed but cannot be chosen).
//   openDisplayEditor()   the display options of all panes (Scope toolbar ▸ Display ▾): the font of
//                         the text on the panes and the grid dots' opacity, applied at once.
//   openPaneTypesEditor() every pane's type and axes on a map of the layout. Opened by "Pane
//                         types…" next to the Layout menu.
// Apply (OK / Enter) reports every field at once; Cancel / Escape changes nothing (the Display
// options have neither: each change applies at once, Escape or Enter closes). Only one popover is
// open at a time.

import { parseMath, inlineSvgNow } from './textbox.js';
import {
  createColorPicker, I18N as COLOR_I18N, normalizeHex, addRecentColor, loadRecentColors, saveRecentColors,
} from './color-picker.js';
import {
  LINE_MODES, EDITOR_LINE_WIDTH_RANGE, formatLineWidth, parseLineWidth, stepLineWidth,
} from './line-style.js';
import { withUnit } from './format.js';
import { DEFAULT_PANE_FONT, TEXT_BORDER_RANGE } from './display-options.js';
import { timebaseView } from './layout.js';

/** SI prefixes accepted in number fields ("500m", "2.5k", "10u", "1e-3"). */
const SI = { p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9 };

/** Parse "0.5", "-9.9", "500m", "2.5 k", "1e-3" -> number; NaN when not a number. */
export function parseNumber(text) {
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([pnuµmkKMG]?)\s*$/.exec(String(text));
  if (!m) return NaN;
  return Number(m[1]) * (m[2] ? SI[m[2]] : 1);
}

/** A time in seconds: parseNumber, also with the unit written out ("20ms", "500 us", "1e-3 s"). */
export function parseTime(text) {
  const v = parseNumber(text);
  return Number.isNaN(v) ? parseNumber(String(text).replace(/\s*s\s*$/, '')) : v;
}

/**
 * A value in `unit`: parseNumber, also with the unit written out after it, in any letter case
 * ("5k", "5 kHz", "500 hz"); NaN when not a number.
 * @param {string} text
 * @param {string} unit
 */
export function parseQuantity(text, unit) {
  const v = parseNumber(text);
  if (!Number.isNaN(v) || !unit) return v;
  const u = unit.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return u ? parseNumber(String(text).replace(new RegExp(`\\s*${u}\\s*$`, 'i'), '')) : v;
}

/**
 * Number of a field on Apply: the exact value it was opened with while its text is unchanged (the
 * text shows 6 digits; parsing it back would move e.g. a deep-zoom centre), else its text parsed.
 * @param {string} text        the field's text now
 * @param {string} shownText   its text when the popover opened
 * @param {number} exact       the value that text was made from
 * @param {(text:string) => number} [parse]
 */
export function fieldValue(text, shownText, exact, parse = parseNumber) {
  return text === shownText && Number.isFinite(exact) ? exact : parse(text);
}

/**
 * Whether 10 divisions of `perDiv` around `center` give a window (layout.js timebaseView): perDiv
 * positive and finite, center finite, and perDiv not so small that the window's edges are the
 * same number that far from 0 (1 fs/div at 12 kHz). The Time and Timebase fields refuse such a
 * per-div typed in with their usual invalid-value message. Not fields left as shown: a window
 * 1 ulp wide (8191.999999999999 to 8192) gives none from its span / 10 and rounded centre.
 * @param {number} perDiv
 * @param {number} center
 */
export function givesWindow(perDiv, center) {
  return timebaseView(perDiv, center) !== null;
}

/**
 * A time/div typed in the Timebase box against the zoom-out limit `max` (s/div; none: Infinity):
 * up to it, as typed; up to 1% above it, the limit (its text, 3 significant digits, may round it
 * up); further above, NaN (refused).
 * @param {number} perDiv
 * @param {number} [max]
 */
export function perDivWithin(perDiv, max = Infinity) {
  if (!(max > 0) || perDiv <= max) return perDiv;
  return perDiv <= max * 1.01 ? max : NaN;
}

/** Short display of a number for an input field (no trailing noise like 0.30000000000000004). */
export function formatNumber(v) {
  if (!Number.isFinite(v)) return '';
  return String(Number(v.toPrecision(6)));
}

const PREFIXES = ['p', 'n', 'u', 'm', '', 'k', 'M', 'G']; // 1e-12 .. 1e9, as parseNumber reads them

/** A number with an SI prefix for an input field, read back by parseNumber: 0.02 -> "20m". */
export function formatSINumber(v) {
  if (!Number.isFinite(v)) return '';
  if (v === 0) return '0';
  const e = Math.min(3, Math.max(-4, Math.floor(Math.log10(Math.abs(v)) / 3)));
  const m = Number((v / 10 ** (3 * e)).toPrecision(6));
  return `${m}${PREFIXES[e + 4]}`;
}

let open = null; // the open popover, if any

/** The open popover: {kind: 'trace'|'timebase'|'legend'|'zoom'|'paneTypes', name?, pane?, close, focus}; null when none is open. */
export function openEditor() {
  return open;
}

/** Px a popover keeps from the viewport's edges, and from its anchor. */
const EDGE = 4, GAP = 6;
/** Px of a popover that must still show where its anchor grew into it, or it is placed anew. */
const KEEP_MIN = 120;

/**
 * Where a popover of size {w, h} goes next to its anchor (viewport px, {left, top, right, bottom}):
 * above it (placement 'below': below it first), else on the other side, else beside it (right,
 * then left) so the anchor stays in sight, else as low as the viewport allows. Kept 4 px inside
 * the viewport {width, height}. Above or below it, its left edge is the anchor's (align 'end': its
 * right edge is the anchor's, for a button at the right end of a toolbar). side says which it is
 * ('over': on the anchor). A popover that scrolls inside (the Pane types map) gives minH: it goes
 * above or below as soon as that side has room for minH px of it, and is then as tall as that room
 * (popoverKept), not beside its anchor over the page.
 * @returns {{left:number, top:number, side:'above'|'below'|'right'|'left'|'over'}}
 */
export function popoverPlacement(anchor, { w, h }, { width: vw, height: vh }, placement = 'above', { minH = h, align = 'start' } = {}) {
  const M = EDGE, G = GAP;
  const x = (left) => Math.max(M, Math.min(left, vw - w - M));
  const y = (top) => Math.max(M, Math.min(top, vh - h - M));
  const need = Math.min(h, minH);
  const sides = [
    [anchor.top - G - M >= need, Math.max(M, anchor.top - G - h), 'above'],
    [vh - M - anchor.bottom - G >= need, anchor.bottom + G, 'below'],
  ];
  if (placement === 'below') sides.reverse();
  for (const [fits, top, side] of sides) if (fits) return { left: x(align === 'end' ? anchor.right - w : anchor.left), top, side };
  if (anchor.right + G + w <= vw - M) return { left: anchor.right + G, top: y(anchor.top), side: 'right' };
  if (anchor.left - G - w >= M) return { left: anchor.left - G - w, top: y(anchor.top), side: 'left' };
  return { left: x(anchor.left), top: Math.max(M, vh - h - M), side: 'over' };
}

/**
 * The edge of a popover placed at {left, top} with width w on `side` of its anchor
 * (popoverPlacement) that faces the anchor, and stays (popoverKept): the bottom of one above it,
 * the left of one right of it, the right of one left of it, else its top.
 * @returns {number}
 */
export function popoverEdge(side, { left, top }, w, anchor) {
  if (side === 'above') return anchor.top - GAP;
  if (side === 'right') return left;
  if (side === 'left') return left + w;
  return top;
}

/** True when two rectangles {left, top, right, bottom} share some area. */
function overlaps(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * Submit a popover's form from a key (Enter on a radio button, a closed list, a slider), as Enter
 * in a text field does: its submit handler runs. form.requestSubmit only came with Safari 16, so
 * Safari 15 gets a cancelable submit event instead (each handler here calls preventDefault; such an
 * event never sends the form anyway). The popovers have no constraints for the browser to check.
 */
export function submitForm(form) {
  if (typeof form.requestSubmit === 'function') { form.requestSubmit(); return; }
  const { Event } = form.ownerDocument.defaultView;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

/**
 * Where a placed popover stays (mountPopover) while it grows (the axis rows of an XY or 3D pane
 * type appear, cells of the Pane types map become 3D) and while its anchor changes (a legend
 * redrawn with another arrangement or font size). spot: its side of the anchor and the edge that
 * faces the anchor (popoverPlacement, popoverEdge). That edge stays, so it never grows over its
 * anchor: one above its anchor grows up, the others down, to 4 px inside the viewport
 * {width, height}; more scrolls inside it (maxHeight), Cancel and Apply in sight. Its left stays.
 * It stays inside the viewport also when its anchor is outside it (a short window, the page
 * scrolled). rect: where it is now (viewport px); h: its own height, unscrolled. anchor: the
 * anchor now, when it changed: if it reaches into the popover, the edge moves just clear of it on
 * the same side (edge: where it is then); the rest of it stays. null: that side has no room left
 * for it (not min(h, minH) px high, or not its width): place it anew.
 * @returns {{left:number, top:number, maxHeight:number, edge:number}|null}
 */
export function popoverKept({ side, edge }, rect, h, { width: vw, height: vh }, anchor = null, minH = 0) {
  const M = EDGE, G = GAP;
  const w = rect.right - rect.left;
  let e = edge;
  const moved = Boolean(anchor && overlaps(rect, anchor));
  if (moved) {
    e = { above: anchor.top - G, below: anchor.bottom + G, right: anchor.right + G, left: anchor.left - G }[side];
    if (e === undefined) return null; // on its anchor: no side to keep
  }
  let left = Math.max(M, Math.min(rect.left, vw - w - M));
  let top = rect.top;
  let maxHeight;
  if (side === 'above') {
    const bottom = Math.min(e, vh - M);
    maxHeight = bottom - M;
    top = Math.max(M, bottom - Math.min(h, maxHeight));
  } else {
    if (side === 'below') top = Math.max(M, e);
    if (side === 'right') left = e;
    if (side === 'left') left = e - w;
    maxHeight = vh - M - top;
  }
  if (moved && (maxHeight < Math.min(h, minH) || left < M || left + w > vw - M)) return null;
  return { left, top, maxHeight: Math.max(0, maxHeight), edge: e };
}

/**
 * Show `form` as a popover anchored to an element (a strip box, a legend), with the shared
 * behaviour: placed by popoverPlacement in the viewport, Escape / Cancel close it, Enter during IME
 * composition does not submit, Enter on a check box, radio button or closed list applies, a pointer
 * pressed outside it (and outside the anchor element, whose own clicks the host handles) closes it.
 * The focus leaving it closes it too (a non-modal dialog, so the keys work again outside): by Tab
 * or Shift+Tab the focus then goes back to the anchor (o.onClose), as after Escape; otherwise it
 * stays where it went. Escape while the focus is outside it (on nothing, after a click on its
 * text) closes it as well.
 * o.onClose runs when it closes and the focus is to go back; o.onClosed whenever it closes.
 * o.minHeight: it scrolls inside (the Pane types map), so it opens above or below its anchor when
 * that side has this much room (popoverPlacement).
 * It stays on the side of the anchor it opened on, its edge facing the anchor where it was
 * (popoverKept): growing, it grows away from the anchor and then scrolls inside; reposition(anchor)
 * (a legend redrawn larger) moves it just clear of the anchor when that now reaches into it, on the
 * same side, and places it anew only when that side has no room left. A change of the window's
 * size places it anew by its anchor.
 * @returns {{close: (o?: {restoreFocus?: boolean}) => void, focus: () => void,
 *   reposition: (anchor: DOMRect) => void}}
 */
export function mountPopover(o, form, first, info) {
  open?.close({ restoreFocus: false });
  const doc = o.container.ownerDocument;
  const win = doc.defaultView;
  o.container.append(form);

  const view = () => ({
    width: doc.documentElement.clientWidth || win.innerWidth,
    height: doc.documentElement.clientHeight || win.innerHeight,
  });
  /** Its own height: without the room limit (the style sheet keeps it inside the window). */
  const ownHeight = () => { form.style.maxHeight = ''; return form.offsetHeight; };
  // Where it stays (popoverKept): its side of the anchor, and the edge facing the anchor in the
  // container's px, which scroll with the page (in the viewport's px when asked for: spotNow).
  let spot = null;
  const across = (side) => (side === 'right' || side === 'left' ? 'left' : 'top');
  const keep = (side, edge) => {
    spot = { side, at: edge - o.container.getBoundingClientRect()[across(side)] };
  };
  const spotNow = () => ({ side: spot.side, edge: spot.at + o.container.getBoundingClientRect()[across(spot.side)] });
  // Viewport space first (the scope view may be shorter than the popover), then the container's.
  // scrollTop: how far it was scrolled, kept (the + of the font size under the pointer).
  const put = ({ left, top, maxHeight }, scrollTop = form.scrollTop) => {
    const host = o.container.getBoundingClientRect();
    form.style.left = `${left - host.left - o.container.clientLeft}px`;
    form.style.top = `${top - host.top - o.container.clientTop}px`;
    form.style.maxHeight = `${maxHeight}px`;
    form.scrollTop = scrollTop;
  };
  const place = (anchor, scrolled = form.scrollTop) => {
    const v = view();
    const h = ownHeight();
    const w = form.offsetWidth;
    const { left, top, side } = popoverPlacement(anchor, { w, h }, v, o.placement, { minH: o.minHeight, align: o.align });
    keep(side, popoverEdge(side, { left, top }, w, anchor));
    put(popoverKept(spotNow(), { left, top, right: left + w, bottom: top + h }, h, v), scrolled);
  };
  let anchorNow = o.anchor;
  place(anchorNow);
  const reposition = (anchor) => {
    anchorNow = anchor;
    if (!form.isConnected) return;
    const r = form.getBoundingClientRect();
    if (!overlaps(r, anchor)) return;
    const scrolled = form.scrollTop;
    const kept = popoverKept(spotNow(), r, ownHeight(), view(), anchor, o.minHeight ?? KEEP_MIN);
    if (!kept) { place(anchor, scrolled); return; }
    keep(spot.side, kept.edge);
    put(kept, scrolled);
  };
  // It grew or shrank (the axis rows of an XY or 3D pane type, cells of the Pane types map): the
  // edge facing its anchor stays, so what it grows into is not its anchor (popoverKept). Placed
  // again, it would jump beside its anchor, over the page, away from the pointer.
  const grown = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => {
    if (!form.isConnected || !spot) return;
    const r = form.getBoundingClientRect();
    const kept = popoverKept(spotNow(), r, r.height, view());
    if (Math.abs(kept.left - r.left) > 0.5 || Math.abs(kept.top - r.top) > 0.5) put(kept);
  }) : null;
  grown?.observe(form);
  // The window changed size: placed again by its anchor where that is now, so that it stays in
  // sight with Cancel and Apply.
  const resized = () => {
    if (!form.isConnected) return;
    if (o.anchorElement?.isConnected) anchorNow = o.anchorElement.getBoundingClientRect();
    place(anchorNow);
  };
  win.addEventListener('resize', resized);

  // A press on a part that takes no focus (its title, a legend, the hint, the padding) focuses
  // the form rather than the page, so Escape still closes it and keys stay out of the scope.
  form.tabIndex = -1;
  let composing = false;
  form.addEventListener('compositionstart', () => { composing = true; });
  form.addEventListener('compositionend', () => { composing = false; });
  form.querySelector('[data-act="cancel"]')?.addEventListener('click', () => close()); // (Display: none)
  let tabbing = false; // a Tab key is moving the focus now: it leaves by keyboard
  form.addEventListener('keydown', (e) => {
    e.stopPropagation(); // keep scope/annotation shortcuts out of the form
    tabbing = e.key === 'Tab';
    // The focus moves during this key's default action; a later click is not a Tab.
    if (tabbing) setTimeout(() => { tabbing = false; }, 0);
    // Safari sends the key that ends an IME composition after compositionend, with keyCode 229.
    if (e.key === 'Escape' && !composing && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); close(); }
    // Enter during Korean IME composition finishes the syllable; it must not submit.
    if (e.key === 'Enter' && (composing || e.isComposing || e.keyCode === 229)) { e.preventDefault(); return; }
    // Enter on a check box, a radio button or a closed list applies the form, like in a text field;
    // so does Enter on the form itself: Safari (WebKit) does not focus a check box, radio button or
    // button that is clicked, the form (tabIndex -1) gets the focus instead.
    const choice = /^(checkbox|radio)$/.test(e.target.type) || (e.target.type === 'select-one' && !e.defaultPrevented);
    if (e.key === 'Enter' && (choice || e.target === form)) { e.preventDefault(); submitForm(form); }
  });
  const outside = (e) => {
    if (form.contains(e.target) || o.anchorElement?.contains(e.target)) return;
    close();
  };
  setTimeout(() => { if (open === handle) doc.addEventListener('pointerdown', outside, true); }, 0);
  // The focus left (Tab past the last field, a key that moved it): a popover nobody sees the focus
  // in would keep Escape and the tool shortcuts blocked. The anchor's own clicks are the host's;
  // Tab or Shift+Tab onto the anchor (the Timebase box, just before the popover) closes it there.
  form.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    const action = focusLeaveAction({
      to: Boolean(to), inForm: Boolean(to && form.contains(to)),
      onAnchor: Boolean(to && o.anchorElement?.contains(to)), tabbing,
    });
    if (action === 'stay') return;
    close({ restoreFocus: false });
    if (action === 'back') setTimeout(() => o.onClose?.(), 0); // after the browser has moved the focus
  });
  const escapeOutside = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229 || form.contains(e.target)) return;
    e.preventDefault(); // used: no Select tool from this key
    close();
  };
  doc.addEventListener('keydown', escapeOutside);

  function close({ restoreFocus = true } = {}) {
    if (!form.isConnected && open !== handle) return;
    grown?.disconnect();
    win.removeEventListener('resize', resized);
    doc.removeEventListener('pointerdown', outside, true);
    doc.removeEventListener('keydown', escapeOutside);
    form.remove();
    if (open === handle) open = null;
    o.onClosed?.();
    if (restoreFocus) o.onClose?.();
  }

  const handle = { ...info, close, focus: () => first.focus(), reposition };
  open = handle;
  first.focus();
  if (/^(text|search|)$/.test(first.type ?? '')) first.select();
  return handle;
}


/**
 * What the focus leaving a popover's form does (mountPopover): 'stay' open (it went nowhere, into
 * the form, or onto the anchor by a pointer or a script: the host handles the anchor's clicks),
 * 'close', or 'back' (close, and the focus goes back to the anchor: it left by Tab or Shift+Tab for
 * another place, the browser's own controls included: in Safari, Tab past the last control of
 * the page goes there, to no element). Tab or Shift+Tab onto the anchor itself (the Timebase box,
 * just before the popover) closes it there.
 * @param {{to:boolean, inForm:boolean, onAnchor:boolean, tabbing:boolean}} o
 *        to: it went to an element; tabbing: a Tab key moved it
 * @returns {'stay'|'close'|'back'}
 */
export function focusLeaveAction({ to, inForm, onAnchor, tabbing }) {
  if (!to) return tabbing ? 'back' : 'stay';
  if (inForm || (onAnchor && !tabbing)) return 'stay';
  return tabbing && !onAnchor ? 'back' : 'close';
}

/**
 * An ID reference list (aria-describedby) with `id` added (on) or removed, other IDs kept in order.
 * @param {string|null} list
 * @param {string} id
 * @param {boolean} on
 * @returns {string}  '' when no ID is left
 */
export function idList(list, id, on) {
  const ids = String(list ?? '').split(/\s+/).filter((x) => x && x !== id);
  return (on ? [...ids, id] : ids).join(' ');
}

let errorNumber = 0;

/**
 * Inline error under the fields; the field with the problem gets the focus, aria-invalid and the
 * message as its description, until it is typed in again.
 */
export function showError(form, input, message) {
  const error = form.querySelector('.trace-editor-error');
  error.id ||= `trace-editor-error-${++errorNumber}`;
  error.textContent = message;
  error.hidden = false;
  const describe = (field, on) => {
    const ids = idList(field.getAttribute('aria-describedby'), error.id, on);
    if (ids) field.setAttribute('aria-describedby', ids);
    else field.removeAttribute('aria-describedby');
    if (on) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  };
  for (const field of form.querySelectorAll(`[aria-describedby~="${error.id}"]`)) describe(field, false);
  describe(input, true);
  input.addEventListener('input', () => describe(input, false), { once: true });
  input.focus();
  input.select?.();
}

/**
 * @param {Object} o
 * @param {HTMLElement} o.container       element to position the popover in (position: relative)
 * @param {DOMRect} o.anchor              the clicked box (viewport coordinates)
 * @param {HTMLElement} [o.anchorElement] the clicked box: pressing it does not close the popover
 * @param {string} o.name                 trace name, e.g. "C1"
 * @param {string} o.unit                 vertical unit, e.g. "A" ("" when unknown)
 * @param {string} o.alias                current signal name (may contain $...$)
 * @param {number} o.perDiv
 * @param {number} o.center
 * @param {{on:boolean, text:string, box?:boolean}} [o.label]  the trace's label (box: drawn with
 *        a frame and a white background, default false); omit to hide the label section
 * @param {string} [o.nameFallback]  channel name shown when the name field is empty (Setup.lss
 *        alias or the trace name); the label text field shows it as its placeholder
 * @param {{perDiv:number, center:number, follow:boolean, axis?:'frequency'|'horizontal', unit?:string,
 *          whole?:{perDiv:number, center:number}}} [o.time]  the trace's time window (s/div,
 *        s at its middle) and whether it follows the timebase (no own window); omit for channels
 *        (they always follow) to hide the time section. Typing in a time field unticks "Follow the
 *        timebase"; the time fields are checked only when it is unticked.
 *        axis: the trace's horizontal axis is not time (zoom.js axisKind): its window in `unit`
 *        (the section is titled Frequency or Horizontal; no Follow, it never follows); whole: its
 *        whole record, shown with a "Whole record" button that puts it in the fields
 * @param {string} [o.color]  the trace colour '#RRGGBB': shows the colour picker (palette, recent
 *        colours from localStorage 'oahu.recentColors', custom). The choice is a draft: shown on the
 *        trace through o.onColorPreview, applied with the other fields, dropped by Cancel
 * @param {(hex:string|null) => void} [o.onColorPreview]  show the trace in this colour for now;
 *        null: the popover closed, show its own colour again (before onApply, on every close)
 * @param {'en'|'ko'} [o.lang]  the picker's language (default: the page's lang attribute)
 * @param {() => void} [o.onDelete]  shows a "Delete zoom" button (zoom traces): closes the popover
 *        and calls this
 * @param {{width:number, mode:'line'|'dots'}} [o.line]  how the trace is drawn (line-style.js);
 *        omit to hide the line section
 * @param {{count:number, value:number, disabled?:Object<number, string>}} [o.pane]  the grid's
 *        number of panes and the trace's pane (0-based): a "Pane" list, the keyboard way to drag
 *        the box onto a pane. disabled: panes a trace cannot be moved to (XY, 3D), listed greyed
 *        with that text, as in the zoom dialog. Shown when there is somewhere else to go
 * @param {string[]} [o.copyTargets]  the other traces: a "Copy scale and center to" list, the
 *        keyboard way to drop the box on another box
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {(v:{alias:string, perDiv:number, center:number, frameEdited:boolean,
 *            label?:{on:boolean, text:string, box:boolean},
 *            time?:{follow:boolean, perDiv:number, center:number, edited:boolean, whole?:true},
 *            color?:string, line?:{width:number, mode:'line'|'dots'}, pane?:number,
 *            copyTo?:string}) => void} o.onApply
 *        pane: only when another pane was chosen; copyTo: the trace to give this trace's scale
 *        and center (none chosen: absent);
 *        frameEdited: the scale or center field was changed; color: only when another colour was
 *        chosen (it is then also the newest recent colour); time (when o.time was given):
 *        edited = a time field was changed (perDiv/center are NaN when they do not parse and
 *        follow is ticked); whole = the fields show o.time.whole as "Whole record" put it there
 * @param {() => void} [o.onClose]        called when the popover closes (to return the focus)
 * @returns {{kind:'trace', name:string, close: (o?: {restoreFocus?: boolean}) => void, focus: () => void}}
 */
export function openTraceEditor(o) {
  const doc = o.container.ownerDocument;
  const form = doc.createElement('form');
  form.className = 'trace-editor';
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-label', o.t('trace.editTitle', { name: o.name }));
  const unit = o.unit || '';
  form.innerHTML = `
    <p class="trace-editor-title"></p>
    <label><span data-k="trace.name"></span><input name="alias" type="text" autocomplete="off" spellcheck="false"></label>
    <label><span data-k="trace.scale"></span><input name="perDiv" type="text" inputmode="decimal" autocomplete="off"></label>
    <label><span data-k="trace.center"></span><input name="center" type="text" inputmode="decimal" autocomplete="off"></label>
    <label class="trace-editor-pane"><span data-k="trace.pane"></span><select name="pane"></select></label>
    <label class="trace-editor-copy"><span data-k="trace.copyTo"></span><select name="copyTo"></select></label>
    <fieldset class="trace-editor-label">
      <legend data-k="trace.label"></legend>
      <label class="trace-editor-check"><input name="labelOn" type="checkbox"><span data-k="trace.labelShow"></span></label>
      <label class="trace-editor-check"><input name="labelBox" type="checkbox"><span data-k="trace.labelBox"></span></label>
      <label><span data-k="trace.labelText"></span><input name="labelText" type="text" autocomplete="off" spellcheck="false"></label>
    </fieldset>
    <fieldset class="trace-editor-time">
      <legend data-k="trace.time"></legend>
      <label class="trace-editor-check"><input name="follow" type="checkbox"><span data-k="trace.follow"></span></label>
      <div class="trace-editor-time-row">
        <label><span data-k="timebase.perDiv"></span><input name="timePerDiv" type="text" inputmode="decimal" autocomplete="off" spellcheck="false"></label>
        <label><span data-k="timebase.center"></span><input name="timeCenter" type="text" inputmode="decimal" autocomplete="off" spellcheck="false"></label>
      </div>
      <button type="button" class="trace-editor-whole" data-act="whole" hidden></button>
    </fieldset>
    <fieldset class="trace-editor-color"><legend></legend></fieldset>
    <div class="trace-editor-function" hidden>
      <button type="button" data-act="newFunction" hidden></button>
      <button type="button" data-act="editFunction" hidden></button>
      <button type="button" data-act="eres.apply" hidden></button>
    </div>
    <p class="trace-editor-hint"></p>
    <p class="trace-editor-error" role="alert" hidden></p>
    <p class="trace-editor-confirm" role="alert" hidden></p>
    <div class="trace-editor-actions">
      <button type="button" class="trace-editor-delete" data-act="delete" hidden></button>
      <button type="button" data-act="cancel"></button>
      <button type="submit" class="primary" data-act="apply"></button>
    </div>`;
  form.querySelector('.trace-editor-title').textContent = o.name;
  form.querySelector('[data-k="trace.name"]').textContent = o.t('trace.name');
  form.querySelector('[data-k="trace.scale"]').textContent = o.t('trace.scale', { unit: unit || '1' });
  form.querySelector('[data-k="trace.center"]').textContent = o.t('trace.center', { unit: unit || '1' });
  form.querySelector('[data-k="trace.label"]').textContent = o.t('trace.label');
  form.querySelector('[data-k="trace.labelShow"]').textContent = o.t('trace.labelShow');
  form.querySelector('[data-k="trace.labelBox"]').textContent = o.t('trace.labelBox');
  form.querySelector('[data-k="trace.labelText"]').textContent = o.t('trace.labelText');
  form.querySelector('[data-k="trace.pane"]').textContent = o.t('trace.pane');
  form.querySelector('[data-k="trace.copyTo"]').textContent = o.t('trace.copyTo');
  // Time, or (an axis of its own) Frequency in Hz or Horizontal in the trace's unit.
  const axis = o.time?.axis === 'frequency' || o.time?.axis === 'horizontal' ? o.time.axis : null;
  const hUnit = axis ? String(o.time.unit ?? '') : 's';
  const unitVars = { unit: hUnit || '1' };
  const timeTexts = !axis ? [o.t('trace.time'), o.t('trace.follow'), o.t('timebase.perDiv'), o.t('timebase.center')]
    : axis === 'frequency'
      ? [o.t('trace.frequency'), '', o.t('trace.frequencyPerDiv', unitVars), o.t('trace.frequencyCenter', unitVars)]
      : [o.t('trace.horizontal'), '', o.t('trace.horizontalPerDiv', unitVars), o.t('trace.horizontalCenter', unitVars)];
  ['trace.time', 'trace.follow', 'timebase.perDiv', 'timebase.center'].forEach((k, i) => {
    form.querySelector(`.trace-editor-time [data-k="${k}"]`).textContent = timeTexts[i];
  });
  form.querySelector('.trace-editor-hint').textContent = o.t(o.label ? 'trace.hintLabel' : 'trace.hint');
  form.querySelector('[data-act="cancel"]').textContent = o.t('trace.cancel');
  form.querySelector('[data-act="apply"]').textContent = o.t('trace.apply');
  form.alias.value = o.alias ?? '';
  form.perDiv.value = formatNumber(o.perDiv);
  form.center.value = formatNumber(o.center);
  const labelSet = form.querySelector('.trace-editor-label');
  labelSet.hidden = !o.label;
  form.labelOn.checked = Boolean(o.label?.on);
  form.labelBox.checked = o.label?.box === true;
  form.labelBox.closest('label').hidden = o.globalPaneTextbox === true;
  form.labelText.value = o.label?.text ?? '';
  // Empty label text shows the channel name: show which one, following the name being typed.
  const showFallback = () => { form.labelText.placeholder = form.alias.value.trim() || o.nameFallback || o.name; };
  showFallback();
  form.alias.addEventListener('input', showFallback);
  const shown = { perDiv: form.perDiv.value, center: form.center.value };

  // Pane and "Copy scale and center to": what dragging the box onto a pane or a box does, for the
  // keyboard and a pointer that cannot drag.
  const option = (text, value) => Object.assign(doc.createElement('option'), { textContent: text, value });
  // XY and 3D panes draw no time traces: listed, but not to be chosen (as in the zoom dialog).
  const paneCount = o.pane?.count ?? 0;
  let paneChoices = 0;
  for (let p = 0; p < paneCount; p++) {
    const item = option(o.t('zoom.pane', { pane: p + 1 }), String(p));
    const kind = o.pane.disabled?.[p];
    if (typeof kind === 'string') {
      item.disabled = true;
      item.textContent += ` (${kind})`;
    }
    if (!item.disabled || p === o.pane.value) paneChoices++;
    form.pane.append(item);
  }
  if (paneCount) form.pane.value = String(o.pane.value);
  form.querySelector('.trace-editor-pane').hidden = paneChoices < 2; // nowhere else to go
  const shownPane = form.pane.value;
  const copyTargets = o.copyTargets ?? [];
  form.querySelector('.trace-editor-copy').hidden = !copyTargets.length;
  form.copyTo.append(option(o.t('trace.copyNone'), ''), ...copyTargets.map((n) => option(n, n)));

  // Time section (non-channel traces): typing a time unticks "Follow the timebase". An axis of its
  // own never follows: no check box; "Whole record" puts the whole record in the fields.
  const timeSet = form.querySelector('.trace-editor-time');
  timeSet.hidden = !o.time;
  form.follow.closest('label').hidden = Boolean(axis);
  if (o.time) {
    form.follow.checked = !axis && Boolean(o.time.follow);
    form.timePerDiv.value = formatSINumber(o.time.perDiv);
    form.timeCenter.value = formatSINumber(o.time.center);
    for (const input of [form.timePerDiv, form.timeCenter]) {
      input.addEventListener('input', () => { form.follow.checked = false; });
    }
  }
  const shownTime = { perDiv: form.timePerDiv.value, center: form.timeCenter.value };
  const whole = axis && o.time.whole && Number.isFinite(o.time.whole.perDiv) && Number.isFinite(o.time.whole.center)
    ? o.time.whole : null;
  let wholeText = null; // the fields' texts as "Whole record" set them
  const wholeButton = form.querySelector('[data-act="whole"]');
  if (whole) {
    wholeButton.hidden = false;
    wholeButton.textContent = o.t('trace.wholeRecord');
    wholeButton.addEventListener('click', () => {
      form.timePerDiv.value = formatSINumber(whole.perDiv);
      form.timeCenter.value = formatSINumber(whole.center);
      wholeText = { perDiv: form.timePerDiv.value, center: form.timeCenter.value };
    });
  }

  // Colour: a draft, shown on the trace while the popover is open; Apply keeps it, every other
  // way of closing shows the trace's own colour again (onClosed).
  const colorSet = form.querySelector('.trace-editor-color');
  const color = normalizeHex(o.color);
  colorSet.hidden = !color;
  let picker = null;
  let previewing = false;
  if (color) {
    const lang = (o.lang ?? doc.documentElement.lang) === 'ko' ? 'ko' : 'en';
    colorSet.querySelector('legend').textContent = COLOR_I18N[lang].color;
    const preview = (hex) => { previewing = true; o.onColorPreview?.(hex); };
    picker = createColorPicker({ value: color, lang, recent: loadRecentColors(), onInput: preview, onChange: preview });
    colorSet.append(picker.element);
  }

  for (const [act, openFunction] of [
    ['newFunction', o.onNewFunction], ['editFunction', o.onEditFunction], ['eres.apply', o.onApplyEres],
  ]) {
    if (!openFunction) continue;
    const button = form.querySelector(`[data-act="${act}"]`);
    button.parentElement.hidden = false;
    button.hidden = false;
    button.textContent = o.t(`fcEditor.${act}`);
    button.addEventListener('click', () => {
      handle.close({ restoreFocus: false });
      openFunction();
    });
  }

  const remove = form.querySelector('[data-act="delete"]');
  if (o.onDelete) {
    const label = o.t(o.deleteLabel ?? 'trace.deleteZoom');
    const confirmation = form.querySelector('.trace-editor-confirm');
    const disarm = () => {
      confirmation.hidden = true;
      remove.textContent = label;
    };
    remove.hidden = false;
    disarm();
    form.addEventListener('input', disarm);
    form.addEventListener('change', disarm);
    form.addEventListener('click', (e) => { if (e.target !== remove) disarm(); });
    remove.addEventListener('click', () => {
      const text = o.deleteConfirm?.();
      if (text && (confirmation.hidden || confirmation.textContent !== text)) {
        confirmation.textContent = text;
        confirmation.hidden = false;
        remove.textContent = o.t('fcEditor.deleteAll');
        return;
      }
      handle.close({ restoreFocus: false });
      o.onDelete();
    });
  }

  // Line width and mode (lineSection below; o.line omitted: no section).
  const line = o.line ? lineSection(form, o) : null;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (picker && !picker.commit()) return; // an invalid hex code: the picker marks and focuses it
    const perDiv = fieldValue(form.perDiv.value, shown.perDiv, o.perDiv);
    const center = fieldValue(form.center.value, shown.center, o.center);
    if (!(perDiv > 0 && Number.isFinite(perDiv))) { showError(form, form.perDiv, o.t('trace.invalidScale')); return; }
    if (!Number.isFinite(center)) { showError(form, form.center, o.t('trace.invalidNumber')); return; }
    let time;
    if (o.time) {
      const follow = form.follow.checked;
      // The whole record while the fields show what "Whole record" put there (exactly, not rounded).
      const isWhole = Boolean(wholeText) && form.timePerDiv.value === wholeText.perDiv &&
        form.timeCenter.value === wholeText.center;
      const parse = axis ? (text) => parseQuantity(text, hUnit) : parseTime;
      const timePerDiv = isWhole ? whole.perDiv : fieldValue(form.timePerDiv.value, shownTime.perDiv, o.time.perDiv, parse);
      const timeCenter = isWhole ? whole.center : fieldValue(form.timeCenter.value, shownTime.center, o.time.center, parse);
      if (!follow && !(timePerDiv > 0 && Number.isFinite(timePerDiv))) {
        showError(form, form.timePerDiv, o.t(axis ? 'trace.invalidScale' : 'timebase.invalidPerDiv'));
        return;
      }
      if (!follow && !Number.isFinite(timeCenter)) {
        showError(form, form.timeCenter, o.t(axis ? 'trace.invalidNumber' : 'timebase.invalidCenter'));
        return;
      }
      const edited = form.timePerDiv.value !== shownTime.perDiv || form.timeCenter.value !== shownTime.center;
      // A value typed in that is too small to give a window at that centre: refused like any other
      // invalid per-div. Only typed values: fields left as shown change no window (the host keeps
      // it), and a window 1 ulp wide may not come back from its rounded centre (givesWindow);
      // "Whole record" sets the record itself.
      if (!follow && edited && !isWhole && !givesWindow(timePerDiv, timeCenter)) {
        showError(form, form.timePerDiv, o.t(axis ? 'trace.invalidScale' : 'timebase.invalidPerDiv'));
        return;
      }
      time = { follow, perDiv: timePerDiv, center: timeCenter, edited, ...(isWhole ? { whole: true } : {}) };
    }
    const label = o.label
      ? { on: form.labelOn.checked, text: form.labelText.value.trim(), box: form.labelBox.checked }
      : undefined;
    const lineValue = line?.value();
    if (lineValue === null) { showError(form, form.lineWidth, o.t('trace.invalidLineWidth', line.range)); return; }
    const frameEdited = form.perDiv.value !== shown.perDiv || form.center.value !== shown.center;
    const nextColor = picker && picker.value !== color ? picker.value : null;
    handle.close();
    if (nextColor) saveRecentColors(addRecentColor(loadRecentColors(), nextColor));
    o.onApply({
      alias: form.alias.value.trim(), perDiv, center, frameEdited, ...(label ? { label } : {}), ...(time ? { time } : {}),
      ...(nextColor ? { color: nextColor } : {}),
      ...(lineValue ? { line: lineValue } : {}),
      ...(form.pane.value !== shownPane ? { pane: Number(form.pane.value) } : {}),
      ...(form.copyTo.value ? { copyTo: form.copyTo.value } : {}),
    });
  });

  const onClosed = () => {
    picker?.destroy();
    if (previewing) { previewing = false; o.onColorPreview?.(null); }
    o.onClosed?.();
  };
  // The focus leaving it (Tab, a menu reached by keyboard) closes it like a press outside
  // (mountPopover): a draft colour must not stay on the trace for a session, an image or an undo.
  const handle = mountPopover({ ...o, onClosed }, form, form.perDiv, { kind: 'trace', name: o.name });
  return handle;
}

/** The "Draw as" choices (line-style.js LINE_MODES) and the keys of their texts. */
const MODE_CHOICES = LINE_MODES.map((mode) => ({ mode, key: mode === 'dots' ? 'trace.modeDots' : 'trace.modeLine' }));

/**
 * The trace editor's "Line" section, one row: the line width in px (text field with -/+ buttons
 * and the arrow keys, EDITOR_LINE_WIDTH_RANGE) and Line / Dots ("Draw as"). Inserted before the
 * hint; nothing changes before Apply. value(): {width, mode} (the exact width it was opened with
 * while its text is unchanged, so a thinner width from a file stays), or null when the width is
 * not a number in the range.
 */
function lineSection(form, o) {
  const doc = form.ownerDocument;
  const range = EDITOR_LINE_WIDTH_RANGE;
  const set = doc.createElement('fieldset');
  set.className = 'trace-editor-line';
  set.innerHTML = `
    <legend data-k="trace.line"></legend>
    <div class="trace-editor-line-row">
      <div class="legend-font-row">
        <button type="button" data-act="thinner">−</button>
        <input name="lineWidth" type="text" inputmode="decimal" autocomplete="off" spellcheck="false">
        <button type="button" data-act="thicker">+</button>
        <span class="trace-editor-unit" aria-hidden="true">px</span>
      </div>
      <div class="legend-arrangement-row" role="radiogroup">${MODE_CHOICES.map((c) => `
        <label class="legend-arrangement"><input type="radio" name="lineMode" value="${c.mode}"><span data-k="${c.key}"></span></label>`).join('')}
      </div>
    </div>`;
  for (const node of set.querySelectorAll('[data-k]')) node.textContent = o.t(node.dataset.k);
  const input = set.querySelector('input[name="lineWidth"]');
  input.setAttribute('aria-label', o.t('trace.lineWidth'));
  input.title = o.t('trace.lineWidth');
  const group = set.querySelector('[role="radiogroup"]');
  group.setAttribute('aria-label', o.t('trace.drawAs'));
  group.title = o.t('trace.drawAs');
  set.querySelector('[data-act="thinner"]').setAttribute('aria-label', o.t('trace.thinner'));
  set.querySelector('[data-act="thicker"]').setAttribute('aria-label', o.t('trace.thicker'));
  form.insertBefore(set, form.querySelector('.trace-editor-hint'));

  input.value = formatLineWidth(o.line.width);
  const shownWidth = input.value;
  const mode = LINE_MODES.includes(o.line.mode) ? o.line.mode : LINE_MODES[0];
  set.querySelector(`input[name="lineMode"][value="${mode}"]`).checked = true;
  const step = (d) => {
    const v = parseLineWidth(input.value);
    input.value = formatLineWidth(stepLineWidth(Number.isNaN(v) ? o.line.width : v, d, range));
  };
  set.querySelector('[data-act="thinner"]').addEventListener('click', () => step(-1));
  set.querySelector('[data-act="thicker"]').addEventListener('click', () => step(1));
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    step(e.key === 'ArrowUp' ? 1 : -1);
  });
  return {
    range: { min: formatLineWidth(range.min), max: withUnit(formatLineWidth(range.max), 'px') },
    value() {
      const width = input.value === shownWidth ? o.line.width : parseLineWidth(input.value, range);
      if (Number.isNaN(width)) return null;
      return { width, mode: form.querySelector('input[name="lineMode"]:checked')?.value ?? mode };
    },
  };
}

/**
 * The time window editor of the Timebase box: time per division and the time at the middle of
 * the screen (the window is 10 divisions wide).
 * @param {Object} o
 * @param {HTMLElement} o.container
 * @param {DOMRect} o.anchor
 * @param {HTMLElement} [o.anchorElement]
 * @param {number} [o.perDiv]   s/div shown now; none when there is no timebase window (only traces
 *        not in time, such as an FFT): then the popover only says so and offers Reset view
 * @param {number} [o.center]   s, middle of the screen now
 * @param {number} [o.maxPerDiv]  the largest s/div (the wheel's zoom-out limit): more is refused
 *        with o.maxText in the message, a little more (the text rounds it) is that limit
 * @param {string} [o.maxText]    maxPerDiv as shown, e.g. "2 s/div"
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {(v:{perDiv:number, center:number}) => void} [o.onApply]
 * @param {() => void} [o.onReset]  shows a "Reset view" button (the keyboard way to the double-click
 *        on the panes): closes the popover, the focus back on the anchor, and calls this
 * @param {() => void} [o.onClose]
 * @returns {{kind:'timebase', close: (o?: {restoreFocus?: boolean}) => void, focus: () => void}}
 */
export function openTimebaseEditor(o) {
  const doc = o.container.ownerDocument;
  const form = doc.createElement('form');
  form.className = 'trace-editor';
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-label', o.t('timebase.editTitle'));
  form.innerHTML = `
    <p class="trace-editor-title"></p>
    <label><span data-k="timebase.perDiv"></span><input name="perDiv" type="text" inputmode="decimal" autocomplete="off" spellcheck="false"></label>
    <label><span data-k="timebase.center"></span><input name="center" type="text" inputmode="decimal" autocomplete="off" spellcheck="false"></label>
    <p class="trace-editor-hint"></p>
    <p class="trace-editor-error" role="alert" hidden></p>
    <div class="trace-editor-actions">
      <button type="button" class="trace-editor-reset" data-act="reset" hidden></button>
      <button type="button" data-act="cancel"></button>
      <button type="submit" class="primary" data-act="apply"></button>
    </div>`;
  form.querySelector('.trace-editor-title').textContent = o.t('timebase.title');
  form.querySelector('[data-k="timebase.perDiv"]').textContent = o.t('timebase.perDiv');
  form.querySelector('[data-k="timebase.center"]').textContent = o.t('timebase.center');
  form.querySelector('.trace-editor-hint').textContent = o.t('timebase.hint');
  form.querySelector('[data-act="cancel"]').textContent = o.t('trace.cancel');
  form.querySelector('[data-act="apply"]').textContent = o.t('trace.apply');
  // No timebase window: no fields and no Apply, a note and Reset view (the keyboard's way back).
  const timeless = o.perDiv === undefined;
  if (timeless) {
    for (const input of [form.perDiv, form.center]) input.closest('label').hidden = true;
    form.querySelector('[data-act="apply"]').hidden = true;
    form.querySelector('.trace-editor-hint').textContent = o.t('timebase.noTime');
  } else {
    form.perDiv.value = formatSINumber(o.perDiv);
    form.center.value = formatSINumber(o.center);
  }
  const shown = { perDiv: form.perDiv.value, center: form.center.value };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (timeless) return;
    let perDiv = fieldValue(form.perDiv.value, shown.perDiv, o.perDiv, parseTime);
    const center = fieldValue(form.center.value, shown.center, o.center, parseTime);
    if (!(perDiv > 0 && Number.isFinite(perDiv))) { showError(form, form.perDiv, o.t('timebase.invalidPerDiv')); return; }
    if (!Number.isFinite(center)) { showError(form, form.center, o.t('timebase.invalidCenter')); return; }
    // A value typed in that is too small to give a window at that centre: refused like any other
    // invalid time/div. Both fields as shown are the window shown, which may not come back from its
    // rounded centre when 1 ulp wide (givesWindow): Apply then closes and the host keeps the view.
    const edited = form.perDiv.value !== shown.perDiv || form.center.value !== shown.center;
    if (edited && !givesWindow(perDiv, center)) { showError(form, form.perDiv, o.t('timebase.invalidPerDiv')); return; }
    // Not wider than the zoom-out limit (maxText may round it up a little: that is the limit).
    perDiv = perDivWithin(perDiv, o.maxPerDiv);
    if (Number.isNaN(perDiv)) { showError(form, form.perDiv, o.t('timebase.tooWide', { max: o.maxText ?? '' })); return; }
    handle.close();
    o.onApply({ perDiv, center });
  });

  if (o.onReset) {
    const reset = form.querySelector('[data-act="reset"]');
    reset.hidden = false;
    reset.textContent = o.t('timebase.reset');
    reset.title = o.t('timebase.resetTitle');
    reset.addEventListener('click', () => {
      handle.close();
      o.onReset();
    });
  }

  const first = !timeless ? form.perDiv : form.querySelector(o.onReset ? '[data-act="reset"]' : '[data-act="cancel"]');
  const handle = mountPopover(o, form, first, { kind: 'timebase' });
  return handle;
}

const CORNERS = ['tl', 'tr', 'bl', 'br'];
/** Legend arrangements (layout.js LEGEND_ARRANGEMENTS) and their button texts. */
const ARRANGEMENTS = [['1xN', '1 × N'], ['2xN', '2 × N/2'], ['Nx1', 'N × 1']];

/**
 * Settings of a pane's legend: its corner (2 x 2 choice), its arrangement (three segmented
 * buttons; a change is shown at once through o.onPreview and undone by Cancel), the pane's
 * zero-level markers, and for every pane legend the font size (shown at once in every pane through
 * o.onFontPreview and undone by Cancel) and whether XY legends note a decimated curve (with a
 * note that these two apply to all panes).
 * @param {Object} o
 * @param {HTMLElement} o.container
 * @param {DOMRect} o.anchor                 the legend (viewport coordinates)
 * @param {HTMLElement} [o.anchorElement]
 * @param {'above'|'below'} [o.placement]    side of the legend to open on first
 * @param {number} o.pane                    pane index (shown 1-based)
 * @param {'tl'|'tr'|'bl'|'br'} o.corner
 * @param {'1xN'|'2xN'|'Nx1'} [o.arrangement]  default 'Nx1'
 * @param {(size:number) => void} [o.onFontPreview]  a valid font size was entered or stepped to (and,
 *   when the popover closes without Apply, the original size again)
 * @param {(arrangement:string) => void} [o.onPreview]  an arrangement was picked (and, when the
 *        popover closes without Apply, the first one again)
 * @param {boolean} o.zeroLevels
 * @param {number} o.fontSize                px
 * @param {{min:number, max:number}} o.fontRange
 * @param {boolean} [o.decimationNote]       the XY legends note a decimated curve (default true)
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {{element:HTMLElement, value:() => Object}} [o.paneType]  the pane's type section (xypane.js
 *        paneTypeSection), shown first; its value() is reported as paneType
 * @param {(v:{corner:string, arrangement:string, zeroLevels:boolean, fontSize:number, decimationNote:boolean,
 *   paneType?:Object}) => void} o.onApply
 * @param {() => void} [o.onClose]
 * @param {() => void} [o.onClosed]
 * @returns {{kind:'legend', pane:number, close: (o?: {restoreFocus?: boolean}) => void, focus: () => void,
 *   reposition: (anchor: DOMRect) => void}}  reposition: call after the legend was redrawn
 */
export function openLegendEditor(o) {
  const doc = o.container.ownerDocument;
  const { min, max } = o.fontRange;
  const form = doc.createElement('form');
  form.className = 'trace-editor legend-editor';
  form.noValidate = true; // the inline error says what is wrong, not the browser's bubble
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-label', o.t('legend.editTitle', { pane: o.pane + 1 }));
  const id = `legend-editor-${o.pane}`;
  form.innerHTML = `
    <p class="trace-editor-title"></p>
    <fieldset class="legend-corners">
      <legend data-k="legend.position"></legend>
      <div class="legend-corner-grid">${CORNERS.map((c) => `
        <label class="legend-corner" data-corner="${c}"><input type="radio" name="corner" value="${c}"><span class="legend-corner-icon" aria-hidden="true"></span></label>`).join('')}
      </div>
    </fieldset>
    <fieldset class="legend-arrangements">
      <legend data-k="legend.arrangement"></legend>
      <div class="legend-arrangement-row">${ARRANGEMENTS.map(([a, text]) => `
        <label class="legend-arrangement" data-arrangement="${a}"><input type="radio" name="arrangement" value="${a}"><span>${text}</span></label>`).join('')}
      </div>
    </fieldset>
    <label class="trace-editor-check"><input name="zeroLevels" type="checkbox"><span data-k="scope.zeroLevels"></span></label>
    <div class="legend-font">
      <label for="${id}-size" data-k="legend.fontSize"></label>
      <div class="legend-font-row">
        <button type="button" data-act="smaller">−</button>
        <input id="${id}-size" name="fontSize" type="number" min="${min}" max="${max}" step="1" inputmode="numeric" aria-describedby="${id}-note">
        <button type="button" data-act="larger">+</button>
      </div>
      <div><label class="trace-editor-check"><input name="decimationNote" type="checkbox" aria-describedby="${id}-note"><span data-k="legend.decimationNote"></span></label></div>
      <p class="trace-editor-hint" id="${id}-note" data-k="legend.fontNote"></p>
    </div>
    <p class="trace-editor-error" role="alert" hidden></p>
    <div class="trace-editor-actions">
      <button type="button" data-act="cancel"></button>
      <button type="submit" class="primary" data-act="apply"></button>
    </div>`;
  form.querySelector('.trace-editor-title').textContent = o.t('legend.title', { pane: o.pane + 1 });
  if (o.paneType) form.querySelector('.trace-editor-title').after(o.paneType.element); // Time / XY / 3D
  for (const node of form.querySelectorAll('[data-k]')) node.textContent = o.t(node.dataset.k);
  for (const label of form.querySelectorAll('.legend-corner')) {
    const name = o.t(`legend.${label.dataset.corner}`);
    label.title = name;
    label.querySelector('input').setAttribute('aria-label', name);
  }
  for (const label of form.querySelectorAll('.legend-arrangement[data-arrangement]')) { // not the pane kinds
    const name = o.t(`legend.${label.dataset.arrangement}`);
    label.title = name;
    // The accessible name starts with the visible text ("1 × N (One row)"), so speech input finds it.
    label.querySelector('input').setAttribute('aria-label', `${label.textContent.trim()} (${name})`);
  }
  const smaller = form.querySelector('[data-act="smaller"]');
  const larger = form.querySelector('[data-act="larger"]');
  smaller.setAttribute('aria-label', o.t('legend.fontSmaller'));
  larger.setAttribute('aria-label', o.t('legend.fontLarger'));
  form.querySelector('[data-act="cancel"]').textContent = o.t('trace.cancel');
  form.querySelector('[data-act="apply"]').textContent = o.t('trace.apply');

  const corner = CORNERS.includes(o.corner) ? o.corner : 'tr';
  const radio = form.querySelector(`input[name="corner"][value="${corner}"]`);
  radio.checked = true;
  const arrangements = ARRANGEMENTS.map(([a]) => a);
  const arrangement = arrangements.includes(o.arrangement) ? o.arrangement : 'Nx1';
  form.querySelector(`input[name="arrangement"][value="${arrangement}"]`).checked = true;
  let shown = arrangement; // the arrangement the legend shows now (previewed)
  let applied = false;
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'arrangement' || e.target.value === shown) return;
    shown = e.target.value;
    o.onPreview?.(shown);
  });
  form.zeroLevels.checked = Boolean(o.zeroLevels);
  form.decimationNote.checked = o.decimationNote !== false;
  form.fontSize.value = String(o.fontSize);
  // Like the arrangement, a font size is shown at once (every pane) and undone without Apply.
  let shownSize = o.fontSize;
  const previewSize = () => {
    const text = form.fontSize.value.trim();
    const v = /^\d+$/.test(text) ? Number(text) : NaN;
    if (!(v >= min && v <= max) || v === shownSize) return; // keep the last valid size while typing
    shownSize = v;
    o.onFontPreview?.(v);
  };
  form.fontSize.addEventListener('input', previewSize);
  const step = (d) => {
    const v = Math.round(Number(form.fontSize.value));
    form.fontSize.value = String(Math.min(max, Math.max(min, (Number.isFinite(v) ? v : o.fontSize) + d)));
    previewSize();
  };
  smaller.addEventListener('click', () => step(-1));
  larger.addEventListener('click', () => step(1));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = form.fontSize.value.trim();
    const fontSize = /^\d+$/.test(text) ? Number(text) : NaN;
    if (!(fontSize >= min && fontSize <= max)) {
      showError(form, form.fontSize, o.t('legend.invalidFont', { min, max }));
      return;
    }
    const next = form.querySelector('input[name="corner"]:checked')?.value ?? corner;
    const nextArrangement = form.querySelector('input[name="arrangement"]:checked')?.value ?? arrangement;
    applied = true;
    handle.close();
    o.onApply({
      corner: next, arrangement: nextArrangement, zeroLevels: form.zeroLevels.checked, fontSize,
      decimationNote: form.decimationNote.checked,
      ...(o.paneType ? { paneType: o.paneType.value() } : {}),
    });
  });

  // Closed without Apply (Cancel, Escape, a press outside): the legend goes back to how it was.
  const onClosed = () => {
    if (!applied && shown !== arrangement) {
      shown = arrangement;
      o.onPreview?.(arrangement);
    }
    if (!applied && shownSize !== o.fontSize) {
      shownSize = o.fontSize;
      o.onFontPreview?.(o.fontSize);
    }
    o.onClosed?.();
  };
  const handle = mountPopover({ ...o, onClosed }, form, radio, { kind: 'legend', pane: o.pane });
  return handle;
}

/** Px of the Pane types dialog that must fit beside its button: its title, a part of the map, its buttons. */
const PANE_MAP_MIN = 200;

/**
 * Pane types of the whole layout ("Pane types…" next to the Layout menu): a map of the panes as
 * they are placed on the screen (rows x columns, reading order), one cell per pane with its type
 * and axes (xypane.js paneTypeSection with o.compact: the legend's Pane type in short). Apply / Enter
 * reports every cell at once; Cancel, Escape or a press outside changes nothing. The dialog opens
 * on its o.placement side of the button, as tall as the room there (the other side when that has
 * not PANE_MAP_MIN px), so not over the Layout menu or the drawing tools beside the button: a map
 * taller or wider than that scrolls inside the dialog, its title and buttons staying in sight; so
 * does a map that grows as cells become XY or 3D, the dialog staying where it opened (mountPopover).
 * @param {Object} o
 * @param {HTMLElement} o.container
 * @param {DOMRect} o.anchor                 the button (viewport coordinates)
 * @param {HTMLElement} [o.anchorElement]
 * @param {'above'|'below'} [o.placement]
 * @param {{rows:number, cols:number}} o.grid
 * @param {{element:HTMLElement, value:() => Object}[]} o.cells  one per pane, in reading order
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {(entries:Object[]) => void} o.onApply  every cell's value(), by pane index
 * @param {() => void} [o.onClose]
 * @param {() => void} [o.onClosed]
 * @returns {{kind:'paneTypes', close: (o?: {restoreFocus?: boolean}) => void, focus: () => void}}
 */
export function openPaneTypesEditor(o) {
  const doc = o.container.ownerDocument;
  const form = doc.createElement('form');
  form.className = 'trace-editor pane-types-editor';
  form.noValidate = true;
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-label', o.t('pane.typesTitle'));
  form.innerHTML = `
    <p class="trace-editor-title" data-k="pane.typesTitle"></p>
    <div class="pane-map"></div>
    <div class="trace-editor-actions">
      <button type="button" data-act="cancel"></button>
      <button type="submit" class="primary" data-act="apply"></button>
    </div>`;
  for (const node of form.querySelectorAll('[data-k]')) node.textContent = o.t(node.dataset.k);
  form.querySelector('[data-act="cancel"]').textContent = o.t('trace.cancel');
  form.querySelector('[data-act="apply"]').textContent = o.t('trace.apply');
  const map = form.querySelector('.pane-map');
  // Each cell in its pane's place: the columns of the layout, filled row by row.
  map.style.gridTemplateColumns = `repeat(${Math.max(1, o.grid.cols)}, minmax(128px, 168px))`;
  map.append(...o.cells.map((c) => c.element));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const entries = o.cells.map((c) => c.value());
    handle.close();
    o.onApply(entries);
  });

  const first = form.querySelector('.pane-map select') ?? form.querySelector('[data-act="apply"]');
  const handle = mountPopover({ ...o, minHeight: PANE_MAP_MIN }, form, first, { kind: 'paneTypes' });
  return handle;
}

/**
 * A signal name as nodes: text, and its $..$ formulas as the SVGs MathJax already made for the
 * pane legends (a formula not typeset yet, or one that cannot render, stays raw "$..$" text).
 */
function signalNameNodes(doc, text) {
  const segments = text.includes('$') ? parseMath(text) : [{ type: 'text', value: text }];
  return segments.map((seg) => {
    if (seg.type === 'text') return doc.createTextNode(seg.value);
    const svg = inlineSvgNow(seg.value);
    if (!svg) return doc.createTextNode(seg.type === 'display' ? `$$${seg.value}$$` : `$${seg.value}$`);
    const node = svg.cloneNode(true);
    node.setAttribute('aria-hidden', 'true');
    node.setAttribute('focusable', 'false');
    return node;
  });
}

/**
 * The zoom dialog (R15), opened when a zoom area was dragged on a pane: which of the pane's
 * waveforms to zoom (a check box each, in its colour) and the pane to show the zoom traces in.
 * OK with nothing ticked shows an inline error instead. OK / Enter reports the choice; Cancel,
 * Escape or a press outside changes nothing. The class "trace-editor" keeps the app's keyboard
 * shortcuts out while it is open, like the other popovers.
 * @param {Object} o
 * @param {HTMLElement} o.container
 * @param {DOMRect} o.anchor                  the zoom area (viewport coordinates)
 * @param {{name:string, label?:string, color?:string}[]} o.traces  the pane's traces (label: its
 *        signal name, shown after the trace name when it differs)
 * @param {string[]} o.checked                traces ticked at first
 * @param {number} o.paneCount
 * @param {Object<number, string>} [o.disabledPanes]  panes that cannot show the zooms (XY, 3D):
 *        pane -> its kind's name, shown after the pane's and the choice disabled
 * @param {number} o.target                   pane chosen at first (0-based, shown 1-based)
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {(v:{sources:string[], target:number}) => void} o.onApply  sources in o.traces order
 * @param {() => void} [o.onClose]   closed without OK (Cancel, Escape, a press outside): focus back
 * @param {() => void} [o.onClosed]  whenever it closes
 * @returns {{kind:'zoom', close: (o?: {restoreFocus?: boolean}) => void, focus: () => void}}
 */
export function openZoomEditor(o) {
  const doc = o.container.ownerDocument;
  const form = doc.createElement('form');
  form.className = 'trace-editor zoom-editor';
  form.noValidate = true;
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-label', o.t('zoom.editTitle'));
  form.innerHTML = `
    <p class="trace-editor-title" data-k="zoom.title"></p>
    <fieldset class="zoom-sources">
      <legend data-k="zoom.waveforms"></legend>
      <div class="zoom-source-list"></div>
    </fieldset>
    <label><span data-k="zoom.showIn"></span><select name="target"></select></label>
    <p class="trace-editor-error" role="alert" hidden></p>
    <div class="trace-editor-actions">
      <button type="button" data-act="cancel"></button>
      <button type="submit" class="primary" data-act="apply"></button>
    </div>`;
  for (const node of form.querySelectorAll('[data-k]')) node.textContent = o.t(node.dataset.k);
  form.querySelector('[data-act="cancel"]').textContent = o.t('trace.cancel');
  form.querySelector('[data-act="apply"]').textContent = o.t('zoom.ok');

  const list = form.querySelector('.zoom-source-list');
  const checked = new Set(o.checked);
  const boxes = o.traces.map(({ name, label, color }) => {
    const row = doc.createElement('label');
    row.className = 'trace-editor-check zoom-source';
    const box = doc.createElement('input');
    box.type = 'checkbox';
    box.name = 'source';
    box.value = name;
    box.checked = checked.has(name);
    const swatch = doc.createElement('span');
    swatch.className = 'zoom-swatch';
    swatch.setAttribute('aria-hidden', 'true');
    if (color) swatch.style.background = color;
    const text = doc.createElement('span');
    text.className = 'zoom-source-name';
    text.textContent = name;
    row.append(box, swatch, text);
    const alias = typeof label === 'string' ? label.replace(/[\r\n\t]+/g, ' ').trim() : '';
    if (alias && alias !== name) {
      const extra = doc.createElement('span');
      extra.className = 'zoom-source-alias';
      extra.title = alias;
      extra.append(...signalNameNodes(doc, alias));
      row.append(extra);
    }
    list.append(row);
    return box;
  });

  const select = form.querySelector('select[name="target"]');
  for (let p = 0; p < o.paneCount; p++) {
    const option = doc.createElement('option');
    option.value = String(p);
    option.textContent = o.t('zoom.pane', { pane: p + 1 });
    const kind = o.disabledPanes?.[p];
    if (typeof kind === 'string') {
      option.disabled = true;
      option.textContent += ` (${kind})`;
    }
    select.append(option);
  }
  select.value = String(o.target >= 0 && o.target < o.paneCount ? o.target : 0);
  // Enter on the closed list applies, as in a text field (an open list takes its own keys).
  select.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitForm(form); }
  });

  const error = form.querySelector('.trace-editor-error');
  list.addEventListener('change', () => {
    if (boxes.some((b) => b.checked)) error.hidden = true;
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const sources = boxes.filter((b) => b.checked).map((b) => b.value);
    if (!sources.length) {
      error.textContent = o.t('zoom.noneChosen');
      error.hidden = false;
      boxes[0]?.focus();
      return;
    }
    handle.close({ restoreFocus: false });
    o.onApply({ sources, target: Number(select.value) });
  });

  const first = boxes.find((b) => b.checked) ?? boxes[0] ?? select;
  const handle = mountPopover(o, form, first, { kind: 'zoom' });
  return handle;
}

/**
 * Display options of all panes (Scope tab toolbar ▸ Display ▾): the font of the text drawn on the
 * panes, the opacity of their dotted division lines, and textbox styling. Each change is applied
 * at once. Escape, Enter, a press outside or the focus leaving close the popover.
 * @param {Object} o
 * @param {HTMLElement} o.container       element to position the popover in (position: relative)
 * @param {DOMRect} o.anchor              the Display button (viewport coordinates)
 * @param {HTMLElement} [o.anchorElement] the Display button: pressing it does not close the popover
 *        (its own click does: the host toggles it)
 * @param {'above'|'below'} [o.placement]
 * @param {'start'|'end'} [o.align]       'end': right-aligned with the button
 * @param {string[]} o.paneFonts          the font names, in order ('sans', 'latex', 'times')
 * @param {string} o.paneFont             the one in use
 * @param {number} o.gridDots             % in use
 * @param {{min:number, max:number, step:number}} o.gridDotsRange
 * @param {{border:boolean, background:boolean, textBorder:boolean, textBorderWidth:number}} o.paneTextbox
 * @param {(key:string, vars?:Object) => string} o.t
 * @param {(name:string) => void} o.onPaneFont
 * @param {(percent:number) => void} o.onGridDots
 * @param {(key:string, value:boolean|number) => void} o.onPaneTextbox
 * @param {() => void} [o.onClose]   it closed and the focus is to go back (to the button)
 * @param {() => void} [o.onClosed]  it closed
 * @returns {{kind:'display', close: (o?: {restoreFocus?: boolean}) => void, focus: () => void,
 *   reposition: (anchor: DOMRect) => void}}
 */
export function openDisplayEditor(o) {
  const doc = o.container.ownerDocument;
  const { min, max, step } = o.gridDotsRange;
  const id = 'display-editor';
  const form = doc.createElement('form');
  form.className = 'trace-editor display-editor';
  form.noValidate = true;
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-labelledby', `${id}-title`);
  form.innerHTML = `
    <p class="trace-editor-title" id="${id}-title" data-k="display.title"></p>
    <fieldset class="display-fonts" aria-describedby="${id}-font-note">
      <legend data-k="display.font"></legend>${o.paneFonts.map((name) => `
      <label class="trace-editor-check"><input type="radio" name="paneFont" value="${name}"><span></span></label>`).join('')}
      <p class="trace-editor-hint" id="${id}-font-note" data-k="display.fontNote"></p>
    </fieldset>
    <fieldset>
      <legend data-k="display.textbox"></legend>
      <label class="trace-editor-check"><input type="checkbox" data-textbox="border"><span data-k="display.textboxBorder"></span></label>
      <label class="trace-editor-check"><input type="checkbox" data-textbox="background"><span data-k="display.textboxBackground"></span></label>
      <label class="trace-editor-check"><input type="checkbox" data-textbox="textBorder"><span data-k="display.textboxTextBorder"></span></label>
      <div class="display-slider">
        <label for="${id}-outline" data-k="display.textboxOutlineWidth"></label>
        <div class="display-slider-row">
          <input id="${id}-outline" name="textBorderWidth" type="range" min="${TEXT_BORDER_RANGE.min}" max="${TEXT_BORDER_RANGE.max}" step="1">
          <output for="${id}-outline" aria-hidden="true"></output>
        </div>
      </div>
    </fieldset>
    <div class="display-slider">
      <label for="${id}-dots" data-k="display.gridDots"></label>
      <div class="display-slider-row">
        <input id="${id}-dots" name="gridDots" type="range" min="${min}" max="${max}" step="${step}">
        <output for="${id}-dots" aria-hidden="true"></output>
      </div>
    </div>`;
  for (const node of form.querySelectorAll('[data-k]')) node.textContent = o.t(node.dataset.k);

  const outline = bindSlider('textBorderWidth', o.paneTextbox.textBorderWidth, 'display.pixels',
    value => o.onPaneTextbox('textBorderWidth', value));
  outline.disabled = !o.paneTextbox.textBorder;
  for (const input of form.querySelectorAll('[data-textbox]')) {
    const { textbox } = input.dataset;
    input.checked = o.paneTextbox[textbox];
    input.addEventListener('change', () => {
      if (textbox === 'textBorder') outline.disabled = !input.checked;
      o.onPaneTextbox(textbox, input.checked);
    });
  }

  const radios = [...form.querySelectorAll('input[name="paneFont"]')];
  for (const r of radios) r.nextElementSibling.textContent = o.t(`display.font.${r.value}`);
  const current = radios.find((r) => r.value === o.paneFont)
    ?? radios.find((r) => r.value === DEFAULT_PANE_FONT) ?? radios[0];
  current.checked = true;
  let font = current.value;
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'paneFont' || !e.target.checked || e.target.value === font) return;
    font = e.target.value;
    o.onPaneFont(font);
  });

  function bindSlider(name, initial, unit, apply) {
    const slider = form.elements.namedItem(name);
    const output = slider.nextElementSibling;
    const show = () => {
      const text = o.t(unit, { value: slider.value });
      output.textContent = text;
      slider.setAttribute('aria-valuetext', text);
    };
    slider.value = String(initial);
    show();
    slider.addEventListener('input', () => {
      show();
      apply(slider.valueAsNumber);
    });
    slider.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitForm(form); }
    });
    return slider;
  }
  bindSlider('gridDots', o.gridDots, 'display.percent', o.onGridDots);

  // Everything is applied already: submitting (Enter) only closes it, the focus back on the button.
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    handle.close();
  });
  const handle = mountPopover(o, form, current, { kind: 'display' });
  return handle;
}
