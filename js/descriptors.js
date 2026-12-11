// MAUI-style descriptor strip, drawn under the scope panes in the scope's print colours (white
// page): one box per trace of the notebook in natural order (a trace that is off is drawn 80%
// transparent, its on/off toggle stays opaque), then the HD, Timebase and Trigger boxes aligned
// right, as at the bottom of a LabNotebook ScreenDump.png.
//
// One model, one geometry, three outputs:
//   buildDescriptorModel()  DOM-free (runs in JavaScriptCore): Setup.lss + traces + view -> strings
//   createDescriptorStrip() DOM: keyboard-focusable boxes with an on/off toggle, $..$ math (MathJax)
//   drawDescriptorStrip()   the same strip on a 2D canvas, for the PNG export
// The host (scope.js) decides what a click, the toggle, a drag and a click on the Timebase box do;
// this module only reports them.
//
// Geometry: MAUI draws the strip with a 16 px Arial on its small UI (trace box 87 px, header
// 2 x 19 px, body 42 px, HD 72 px, Timebase 141 px, Trigger 122 px, 3 px gaps; selected box 122 px).
// The same proportions are kept here for a 15 px Pretendard, which is slightly wider than Arial.
// The large-UI dump (26 px font) has a 197 px selected box; at this font size that is ~111 px.

import { parseMath, loadMathEngine, inlineSvg, inlineSvgNow, svgExSize, inlineImage } from './textbox.js';
import { defaultColor } from './colors.js';
import { horizontalDelay } from './layout.js';
import { UNIT_SPACE } from './format.js';

// ---------------------------------------------------------------------------------------------
// Constants

export const I18N = {
  en: {
    'descriptors.strip': 'Trace descriptors',
    'descriptors.traces': 'Traces',
    'descriptors.traceHint': 'Click to edit the name, scale, center, label and pane, or to copy the scale and center to another trace. Drag onto a pane to move the trace there, or hold Alt (Option on a Mac) as you drop to show a copy of it there as well. Drag onto another box to copy the scale and center to that trace. Text between $…$ is shown as math.',
    // On a dragged box while Alt/Option is held over a pane: the drop shows a copy of the trace.
    'descriptors.copyCue': 'Copy',
    'descriptors.traceLabel': '{name} {alias}: {line1}, {line2}',
    'descriptors.traceOff': '{label} (off)',
    // In a box's body when its samples could not be read (as the pane legend: scope.readFailed).
    'descriptors.readFailed': 'read failed',
    'descriptors.calcFailed': 'calc failed',
    'descriptors.filter': 'Show {name} ERes filter details ({bits} bit)',
    'descriptors.add': 'New function trace',
    'descriptors.addHint': 'Make a function trace (Fc) from other traces.',
    'descriptors.timebase': 'Timebase',
    'descriptors.timebaseHint': 'Click to change the time/div and the center time.',
    'descriptors.trigger': 'Trigger',
    'descriptors.resolutionLabel': 'Resolution: {bits}',
    'descriptors.timebaseLabel': 'Timebase: {perDiv}, delay {delay}, {points}, {rate}',
    'descriptors.triggerLabel': 'Trigger: {type}, source {source} ({coupling}), level {level}, slope {slope}, {mode}',
    // The on/off toggle of a box: aria-pressed = on, with one name in both states (trace.show);
    // its tooltip says what pressing it does.
    'trace.show': 'Show {name}',
    'trace.on': 'Turn {name} off',
    'trace.off': 'Turn {name} on',
  },
  ko: {
    'descriptors.strip': '트레이스 정보',
    'descriptors.traces': '트레이스',
    'descriptors.traceHint': '클릭하면 신호명, 배율, 중앙값, 레이블, Pane을 편집하거나 배율과 중앙값을 다른 트레이스에 복사합니다. Pane으로 끌어다 놓으면 트레이스를 그 Pane으로 옮기고, Alt(Mac은 Option)를 누른 채 놓으면 트레이스는 그대로 두고 그 Pane에 복제본을 하나 더 표시합니다. 다른 상자에 놓으면 배율과 중앙값을 그 트레이스에 복사합니다. $…$ 사이의 글은 수식으로 표시됩니다.',
    'descriptors.copyCue': '복제',
    'descriptors.traceLabel': '{name} {alias}: {line1}, {line2}',
    'descriptors.traceOff': '{label} (꺼짐)',
    'descriptors.readFailed': '읽기 실패',
    'descriptors.calcFailed': '계산 실패',
    'descriptors.filter': '{name} ERes 필터 세부정보 보기({bits}비트)',
    'descriptors.add': '새 함수 트레이스',
    'descriptors.addHint': '다른 트레이스로 함수 트레이스(Fc)를 만듭니다.',
    // Instrument terms: the headings stay as on the scope.
    'descriptors.timebase': 'Timebase',
    'descriptors.timebaseHint': '클릭하면 시간/div와 중앙 시간을 바꿉니다.',
    'descriptors.trigger': 'Trigger',
    'descriptors.resolutionLabel': '분해능: {bits}',
    'descriptors.timebaseLabel': 'Timebase: {perDiv}, 지연 {delay}, {points}, {rate}',
    'descriptors.triggerLabel': 'Trigger: {type}, 소스 {source} ({coupling}), 레벨 {level}, 기울기 {slope}, {mode}',
    'trace.show': '{name} 표시',
    'trace.on': '{name} 끄기',
    'trace.off': '{name} 켜기',
  },
};

const FILTER_INK = '#212121';
const MISSING = '—';

/** Strip geometry in CSS px (shared by the DOM strip, the canvas drawing and the layout). */
const G = {
  font: 15, line: 18,             // every text line: 15 px text on an 18 px line
  textL: 5, textR: 3,             // text inset from the left / right box edge
  headPad: 1, bodyPad: 3,         // vertical padding of headers / bodies
  traceW: 85, selectedW: 125, eresW: 192, // trace box widths
  gap: 3, rowGap: 3,              // between boxes, between wrapped rows (canvas only)
  padX: 4, padY: 4,               // around the strip
  clusterGap: 8,                  // least space between the trace boxes and the right cluster
  hdW: 72, timebaseW: 150, triggerW: 125,
  chipFont: 13, chipH: 16, chipPadX: 3, chipGap: 3,
  outline: 2,                     // selected-box outline
  power: 16, powerInset: 2,       // on/off toggle: square button in the header's top-right corner
};
G.headH = 2 * G.line + 2 * G.headPad;          // 38: trace header, two lines
G.bodyH = 2 * G.line + 2 * G.bodyPad;          // 42: every body, two lines
G.traceH = G.headH + G.bodyH;                  // 80
G.clusterHeadH = G.line + 2 * G.headPad;       // 20: HD / Timebase / Trigger header, one line
G.clusterH = G.clusterHeadH + G.bodyH;         // 62

const FAMILY = '"Pretendard Variable", "Helvetica Neue", Arial, sans-serif';
const FONT = `${G.font}px ${FAMILY}`;
const CHIP_FONT = `${G.chipFont}px ${FAMILY}`;

// MAUI print colours, measured on screen dumps.
const COLOR = {
  body: '#444444', selectedBody: '#2B4E6A', selectedOutline: '#178BE9',
  clusterHead: '#C8C8C8', hdHead: '#00FF00', chip: '#000000', chipText: '#C8C8C8',
  headText: '#000000', bodyText: '#FFFFFF', page: '#FFFFFF',
  focus: '#FF0000',
  powerOff: '#212121', // toggle of an off trace: drawn over a faded box, so always dark
};

/** Opacity of the box of a trace that is off (80% transparent); its toggle stays opaque. */
const OFF_OPACITY = 0.2;

// Power symbol of the on/off toggle (24 x 24 viewBox), shared by the DOM and the canvas.
const POWER_PATHS = ['M12 3v8', 'M6.3 6.8a8 8 0 1 0 11.4 0'];
const POWER_ICON = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" focusable="false">' +
  POWER_PATHS.map((d) => `<path d="${d}"/>`).join('') + '</svg>';

// ---------------------------------------------------------------------------------------------
// Number formatting (MAUI style)

const PREFIXES = ['f', 'p', 'n', 'µ', 'm', '', 'k', 'M', 'G', 'T']; // 1e-15 .. 1e12
const PREFIX_ZERO = 5;

/** a > 0 rounded to `digits` significant digits, as mantissa in [1, 1000) and SI prefix. */
function engineering(a, digits) {
  // Round first, so 0.99996 V becomes 1.00 V instead of 1000 mV.
  const r = Number(a.toPrecision(digits));
  let e = Math.min(4, Math.max(-5, Math.floor(Math.log10(r) / 3)));
  let m = r / 10 ** (3 * e);
  // log10 and the division can land just outside [1, 1000) for exact powers of ten.
  if (m >= 999.9999999 && e < 4) { e++; m /= 1000; }
  if (m < 0.9999999 && e > -5) { e--; m *= 1000; }
  return { m, prefix: PREFIXES[e + PREFIX_ZERO] };
}

const intDigits = (m) => (m >= 99.9999999 ? 3 : m >= 9.9999999 ? 2 : 1);
const unprefixed = (unit) => /^(?:dB|%)/i.test(unit);

/**
 * A value with an SI prefix, like MAUI: formatSI(0.0025, 'V') -> "2.50 mV" (number and unit
 * separated by the narrow UNIT_SPACE of format.js).
 * @param {number} value
 * @param {string} [unit]
 * @param {{digits?: number, trim?: boolean}} [o]  digits: significant digits (default 3; never
 *        fewer than the integer digits of the mantissa). trim: drop trailing decimal zeros
 *        ("10.0 ms" -> "10 ms", "2.50 MS" -> "2.5 MS").
 * @returns {string}  "—" when value is not a finite number; "0 V" for zero.
 */
export function formatSI(value, unit = '', { digits = 3, trim = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MISSING;
  if (value === 0) return withUnit('0', '', unit);
  const a = Math.abs(value);
  const { m, prefix } = unprefixed(unit) ? { m: 0, prefix: '' } : engineering(a, digits);
  // Keep significant digits below the smallest prefix or when engineering rounding overflows.
  const usePrefix = Number.isFinite(m) && m >= 1;
  let text = usePrefix ? m.toFixed(Math.max(0, digits - intDigits(m))) : a.toPrecision(digits);
  if (trim) text = text.replace(/(\.\d*?)0+(?=e|$)/, '$1').replace(/\.(?=e|$)/, '');
  return withUnit((value < 0 ? '-' : '') + text, usePrefix ? prefix : '', unit);
}

/**
 * A value at a fixed resolution 10^p, as the scope's measure table shows it: rounded to whole steps
 * and written with that many decimals in the SI prefix of the rounded value.
 * (-0.06421, 'V', -3) -> "-64 mV"; (2.46812, 'V', -3) -> "2.468 V"; (0, 'V', -4) -> "0.0 mV".
 * @returns {string}  "—" when value is not a finite number or p not an integer.
 */
export function formatStep(value, unit, p) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(p)) return MISSING;
  const n = value === 0 ? 0 : Math.round(Math.abs(value) * 10 ** -p);
  const digits = String(n).length;
  const usePrefix = !unprefixed(unit);
  if (!Number.isSafeInteger(n) || (usePrefix && digits > 7)) return formatSI(value, unit, { digits: 4 }); // far off the screen scale
  const e = usePrefix ? Math.min(4, Math.max(-5, n === 0 ? Math.ceil(p / 3) : Math.floor((digits - 1 + p) / 3))) : 0;
  const decimals = Math.max(0, 3 * e - p);
  const mantissa = n === 0 ? 0 : n * 10 ** Math.max(0, p - 3 * e);
  if (!Number.isFinite(mantissa)) return formatSI(value, unit, { digits: 4 });
  const s = String(mantissa).padStart(decimals + 1, '0');
  const text = decimals ? `${s.slice(0, -decimals)}.${s.slice(-decimals)}` : s;
  return withUnit((value < 0 && n > 0 ? '-' : '') + text, PREFIXES[e + PREFIX_ZERO], unit);
}

function withUnit(number, prefix, unit) {
  return prefix || unit ? `${number}${UNIT_SPACE}${prefix}${unit}` : number;
}

/** Offsets: 2 significant digits below 100 in the shown prefix ("-4.8 V"), else 3 ("-123 mV"). */
function formatOffset(value, unit) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MISSING;
  if (value === 0) return withUnit('0', '', unit);
  const magnitude = Math.abs(value);
  const m = unprefixed(unit) ? magnitude : engineering(magnitude, 3).m;
  return formatSI(value, unit, { digits: m >= 99.9999999 ? 3 : 2 });
}

/** Horizontal delay: "-30.0 ms"; zero is shown as "0.0" in the prefix of the time/div ("0.0 ms"). */
function formatDelay(delay, perDiv) {
  if (typeof delay !== 'number' || !Number.isFinite(delay)) return MISSING;
  if (delay !== 0) return formatSI(delay, 's');
  const prefix = perDiv > 0 ? engineering(perDiv, 3).prefix : '';
  return withUnit('0.0', prefix, 's');
}

const perDivText = (value, unit) => (formatSI(value, unit) === MISSING ? MISSING : `${formatSI(value, unit)}/div`);

/**
 * Header text colour: black as on the scope, but white on very dark trace colours (C7 is black
 * by default), where black text would be unreadable (contrast with black below 3:1).
 */
function headTextColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (luminance + 0.05) / 0.05 < 3 ? '#FFFFFF' : COLOR.headText;
}

// ---------------------------------------------------------------------------------------------
// Model (DOM-free)

const own = (obj, key) => (obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined);
const positive = (v) => (typeof v === 'number' && v > 0 && Number.isFinite(v) ? v : null);
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
// A channel: C1, or a loose file MAUI saved from it (C1--Trace--00000, older C1Trace00000) or one
// renamed for a duplicate name (C1 (2)); as zoom.js canOwnWindow.
const isChannel = (name) => /^C\d+(?:$|--|Trace\d| \(\d+\)$)/.test(name);

const lowerKeys = new WeakMap(); // lss.values -> Map(lower-case path -> value)

/** Case-insensitive reader of Setup.lss values (VBScript names are case-insensitive). */
function lssReader(lss) {
  const values = lss && typeof lss.values === 'object' ? lss.values : null;
  if (!values) return () => undefined;
  let lower = lowerKeys.get(values);
  if (!lower) {
    lower = new Map();
    for (const [k, v] of Object.entries(values)) lower.set(k.toLowerCase(), v);
    lowerKeys.set(values, lower);
  }
  return (path) => (Object.hasOwn(values, path) ? values[path] : lower.get(path.toLowerCase()));
}

/** NOMINAL_BITS of a TraceData (scope state.data) or a Trace (trc.js parseTrc). */
function nominalBits(d) {
  const v = d?.nominalBits ?? d?.header?.nominalBits ?? d?.header?.NOMINAL_BITS ?? d?.header?.header?.NOMINAL_BITS;
  return Number.isInteger(v) && v > 0 ? v : null;
}

/** Timebase (s/div) decoded from the WAVEDESC TIMEBASE code, when known. */
function headerTimebase(d) {
  return positive(d?.header?.TIMEBASE_PER_DIV) ?? positive(d?.header?.header?.TIMEBASE_PER_DIV);
}

const TRIGGER_MODES = { stopped: 'Stop', auto: 'Auto', normal: 'Normal', single: 'Single' };

/**
 * @typedef {Object} DescriptorTrace
 * @property {string} name
 * @property {string} color          "#RRGGBB" header fill
 * @property {string} textColor      header text: "#000000", or "#FFFFFF" on very dark colours
 * @property {[string, string]} header  [trace name, alias (raw, may hold $..$ math)]
 * @property {[string, string]} body    channels: [V/div, offset]; others: [V/div, time/div]
 * @property {boolean} selected      selected boxes are wider and show "/div" units
 * @property {number} [filterBits]    saved acquisition ERes setting, when enabled
 * @property {boolean} off           the trace is not shown: its box is drawn 80% transparent
 * @property {number|null} progress  0..1 while the trace loads (the body shows "42%"), else null
 * @property {boolean} failed        its samples could not be read: the strip shows "read failed"
 *                                   (descriptors.readFailed) instead of the body
 */

/**
 * @typedef {Object} DescriptorModel
 * @property {DescriptorTrace[]} traces
 * @property {{title: string, body: string}} hd         title "HD" for 12-bit scopes, else ""
 * @property {{delay: string, perDiv: string, points: string, rate: string}} timebase
 * @property {{source: string, coupling: string, mode: string, level: string, type: string, slope: string}} trigger
 */

/**
 * Display strings of the descriptor strip. DOM-free and deterministic; missing values are "—".
 * @param {Object} o
 * @param {string[]} o.names                 every trace, natural order (one box each)
 * @param {import('./types.js').LssSetup|null} [o.lss]
 * @param {Object<string, Object>} [o.traces] loaded traces by name (scope TraceData or trc Trace):
 *        vUnit, count, dt, header (NOMINAL_BITS, TIMEBASE_PER_DIV) are read
 * @param {Object<string, {center:number, perDiv:number}>} [o.frames]  vertical frames shown
 * @param {Object<string, string>} [o.colors]  trace colours (default palette otherwise)
 * @param {Object<string, string>} [o.aliases] user names; a blank string restores the scope's name
 * @param {{tStart:number, tEnd:number}|null} [o.view]  shown time window: the trace boxes and the
 *        Timebase box show its time/div (span / 10) and the Timebase box its delay (MAUI rule,
 *        layout.js horizontalDelay); without a view they show the Setup.lss values
 * @param {string|null} [o.selected]
 * @param {Object<string, boolean>|null} [o.visible]  shown traces; a name missing from the map is
 *        off. null (default): every trace is on
 * @param {Object<string, number>} [o.progress]  0..1 for traces that are loading
 * @param {Object<string, boolean>} [o.failed]  traces whose samples could not be read (not loading)
 * @param {Object<string, {tStart:number, tEnd:number}>} [o.windows]  own time windows of non-channel
 *        traces: such a box shows its own time/div (span / 10) instead of the view's
 * @param {Object<string, string>} [o.sources]  zoom traces' sources: a zoom trace whose samples are
 *        not loaded yet takes the unit from its source's Setup.lss entry
 * @param {Object<string, string>} [o.hUnits]  unit the box of a non-channel trace shows its
 *        horizontal per-division value in (zoom.js horizontalUnit: an FFT's "Hz"); missing: "s".
 *        In another unit than "s" it shows only its own window's (none: "—"), never the view's
 * @returns {DescriptorModel}
 */
export function buildDescriptorModel({
  names = [], lss = null, traces = {}, frames = {}, colors = {}, aliases = {}, view = null, selected = null,
  visible = null, progress = {}, failed = {}, windows = {}, sources = {}, hUnits = {}, summaries = {}, status = {},
  eres = new Set(), summaryFirst = new Set(), descriptions = {}, acquisitionFilters = new Map(),
} = {}) {
  const get = lssReader(lss);
  const acq = (path) => get(`XStreamDSO.Acquisition.${path}`);
  const lssTrace = (name) => (lss?.traces && Object.hasOwn(lss.traces, name) ? lss.traces[name] : null);

  /** Vertical unit: the trace's VERTUNIT, else <trace or its source>.Unit from Setup.lss, else "". */
  function unitOf(name) {
    const fromTrace = text(own(traces, name)?.vUnit);
    if (fromTrace) return fromTrace;
    const source = own(sources, name);
    const path = lssTrace(typeof source === 'string' ? source : name)?.path;
    const fromLss = path ? text(get(`${path}.Unit`)) : null;
    return fromLss && fromLss.toLowerCase() !== 'undef' ? fromLss : '';
  }

  const horScale = positive(acq('Horizontal.HorScale'));
  const loaded = names.map((n) => own(traces, n)).filter((d) => d && d.count > 0 && d.dt > 0);
  const span = view ? view.tEnd - view.tStart : NaN;
  const timePerDiv = span > 0 ? span / 10 : horScale ?? headerTimebase(loaded[0]);

  const boxes = names.map((name) => {
    const isSelected = name === selected;
    const frame = own(frames, name);
    const unit = unitOf(name);
    const lt = lssTrace(name);
    const userAlias = own(aliases, name);
    const summary = own(summaries, name);
    const label = typeof userAlias === 'string' && userAlias.trim() ? userAlias : lt?.alias || lt?.label;
    const alias = (eres.has(name) || summaryFirst.has(name)) && label ? `${summary} · ${label}` : label || summary || '';
    // Channels: V/div and offset as set on the scope (Setup.lss VerScale / VerOffset, which the
    // host also uses for the initial frame; the frame wins so a rescale in Oahu shows here).
    // Other traces: the frame's V/div (math zoom included) and the shown time/div.
    let body;
    if (isChannel(name)) {
      const perDiv = positive(frame?.perDiv) ?? positive(lt?.verScale);
      const offset = finite(frame?.center) !== null ? -frame.center : finite(lt?.verOffset);
      body = [isSelected ? perDivText(perDiv, unit) : formatSI(perDiv ?? NaN, unit), formatOffset(offset ?? NaN, unit)];
    } else {
      const perDiv = positive(frame?.perDiv);
      // Its horizontal unit: seconds, or its own when it is known to be another (an FFT in Hz).
      const hUnit = typeof own(hUnits, name) === 'string' ? own(hUnits, name) : 's';
      // A trace with its own time window (a function's own zoom, a zoom trace) shows its own T/div.
      // One in another unit never shows the timebase's (in seconds): without a window of its own, "—".
      const ownWindow = own(windows, name);
      const ownSpan = ownWindow ? ownWindow.tEnd - ownWindow.tStart : NaN;
      const tPerDiv = ownSpan > 0 && Number.isFinite(ownSpan) ? ownSpan / 10 : hUnit === 's' ? timePerDiv : NaN;
      body = isSelected
        ? [perDivText(perDiv ?? NaN, unit), perDivText(tPerDiv ?? NaN, hUnit)]
        : [formatSI(perDiv ?? NaN, unit), formatSI(tPerDiv ?? NaN, hUnit, { trim: true })];
    }
    // While the samples load, the body shows how far (the old strip did the same).
    const p = finite(own(progress, name));
    const loading = p === null ? null : Math.min(1, Math.max(0, p));
    if (loading !== null) body = [`${Math.round(loading * 100)}%`, ''];
    const filterBits = acquisitionFilters.get(name);
    const given = own(colors, name);
    const color = typeof given === 'string' && /^#[0-9a-f]{6}$/i.test(given) ? given.toUpperCase() : defaultColor(name);
    return {
      name,
      color,
      textColor: headTextColor(color),
      header: [name, alias],
      body,
      selected: isSelected,
      ...(eres.has(name) && { width: G.eresW }),
      ...(typeof filterBits === 'number' && { filterBits }),
      off: visible !== null && typeof visible === 'object' ? !own(visible, name) : false,
      progress: loading,
      failed: loading === null && own(failed, name) === true,
      ...(own(status, name) && { status: own(status, name) }),
      ...(own(descriptions, name) && { description: own(descriptions, name) }),
    };
  });

  // ---- HD: 12 bits on HD models, else the most common NOMINAL_BITS of the channels, else 8.
  let bits = /HD$/i.test(String(lss?.model ?? '').trim()) ? 12 : null;
  if (bits === null) {
    const counts = new Map();
    for (const [name, d] of Object.entries(traces ?? {})) {
      const b = isChannel(name) ? nominalBits(d) : null;
      if (b) counts.set(b, (counts.get(b) ?? 0) + 1);
    }
    for (const [b, n] of counts) if (bits === null || n > counts.get(bits) || (n === counts.get(bits) && b > bits)) bits = b;
  }
  bits ??= 8;

  // ---- Timebase. FixedSampleRate: the rate is set and the record follows the timebase.
  // Otherwise (SetMaximumMemory) the record is MaxSamples and the rate follows; the scope's
  // maximum rate caps it, which only the channel records show (1/dt), so a lower channel rate wins.
  const maximize = String(acq('Horizontal.Maximize') ?? '').toLowerCase();
  const fixedRate = positive(acq('Horizontal.SampleRate'));
  const maxSamples = positive(acq('Horizontal.MaxSamples'));
  let points = null;
  let rate = null;
  if (horScale && maximize === 'fixedsamplerate' && fixedRate) {
    rate = fixedRate;
    points = rate * 10 * horScale;
  } else if (horScale && maxSamples) {
    rate = maxSamples / (10 * horScale);
    const channelRates = Object.entries(traces ?? {})
      .filter(([name, d]) => isChannel(name) && positive(d?.dt)).map(([, d]) => 1 / d.dt);
    const recorded = channelRates.length ? Math.max(...channelRates) : Infinity;
    if (recorded < rate * 0.99) rate = recorded;
    points = rate * 10 * horScale;
  } else if (loaded.length) {
    // A sequence trace holds S segments; the record is one segment.
    points = loaded[0].segments?.sequence ? loaded[0].segments.P : loaded[0].count;
    rate = 1 / loaded[0].dt;
  }
  const scale = horScale ?? headerTimebase(loaded[0]);
  // Timebase box: the shown window, as MAUI updates it while zooming and panning. Points and
  // sample rate stay the acquisition's.
  const shown = span > 0 && Number.isFinite(span);
  const tbPerDiv = shown ? span / 10 : scale;
  const tbDelay = shown
    ? horizontalDelay(view, finite(acq('Horizontal.HorOffsetOrigin')) ?? 5)
    : finite(acq('Horizontal.HorOffset'));

  // ---- Trigger: the sub-object of the trigger type (Trigger.Edge.* for "Edge"). MAUI also keeps
  // the level, slope and coupling of every source (Trigger.C4Level, Trigger.ExtSlope...): used
  // when the type's own property is missing (other trigger types, other firmware).
  const type = text(acq('Trigger.Type'));
  const source = text(acq(`Trigger.${type ?? 'Edge'}.Source`));
  const trig = (prop) => acq(`Trigger.${type ?? 'Edge'}.${prop}`) ??
    (source && /^\w+$/.test(source) ? acq(`Trigger.${source}${prop}`) : undefined);
  const mode = text(acq('TriggerMode'));

  return {
    traces: boxes,
    hd: { title: bits >= 12 ? 'HD' : '', body: `${bits}${UNIT_SPACE}Bits` },
    timebase: {
      delay: formatDelay(tbDelay ?? NaN, tbPerDiv),
      perDiv: perDivText(tbPerDiv ?? NaN, 's'),
      points: formatSI(points ?? NaN, 'S', { trim: true }),
      rate: formatSI(rate ?? NaN, 'S/s', { trim: true }),
    },
    trigger: {
      source: source ?? MISSING,
      coupling: text(trig('Coupling')) ?? MISSING,
      mode: mode ? TRIGGER_MODES[mode.toLowerCase()] ?? mode : MISSING,
      level: formatSI(finite(trig('Level')) ?? NaN, (source && unitOf(source)) || 'V'),
      type: type ?? MISSING,
      slope: text(trig('Slope')) ?? MISSING,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Layout (DOM-free): box rectangles for the canvas drawing

/**
 * Box rectangles (CSS px, relative to the strip's top-left) for a strip `width` px wide: trace
 * boxes from the left, wrapping onto new rows instead of running under the right cluster (HD,
 * Timebase, Trigger), which is aligned right on the first row.
 * @param {DescriptorModel} model
 * @param {number} width
 * @returns {{traces: {x:number,y:number,w:number,h:number}[], hd: Object, timebase: Object,
 *            trigger: Object, height: number}}
 */
export function layoutDescriptorStrip(model, width) {
  const clusterW = G.hdW + G.timebaseW + G.triggerW + 2 * G.gap;
  const cx = Math.max(G.padX, width - G.padX - clusterW);
  const rect = (x, w, h) => ({ x, y: G.padY, w, h });
  const hd = rect(cx, G.hdW, G.clusterH);
  const timebase = rect(cx + G.hdW + G.gap, G.timebaseW, G.clusterH);
  const trigger = rect(timebase.x + G.timebaseW + G.gap, G.triggerW, G.clusterH);

  // The first row ends before the cluster; rows below it (the cluster is shorter) use the width.
  let limit = cx - G.clusterGap;
  let y = G.padY;
  if (limit - G.padX < Math.max(G.selectedW, model.traces[0]?.width ?? 0)) {
    y += G.clusterH + G.rowGap;
    limit = width - G.padX;
  }
  let x = G.padX;
  const boxes = [];
  for (const w of model.traces.map((tr) => tr.width ?? (tr.selected ? G.selectedW : G.traceW))) {
    if (x > G.padX && x + w > limit) {
      x = G.padX;
      y += G.traceH + G.rowGap;
      limit = width - G.padX;
    }
    boxes.push({ x, y, w, h: G.traceH });
    x += w + G.gap;
  }
  const bottom = Math.max(y + G.traceH, G.padY + G.clusterH);
  return { traces: boxes, hd, timebase, trigger, height: bottom + G.padY };
}

/** CSS px height of the DOM strip (one row of boxes plus padding, without a scroll bar). */
export function stripHeight() {
  return 2 * G.padY + G.traceH;
}

// ---------------------------------------------------------------------------------------------
// Translation

function fill(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (all, k) => (vars && vars[k] !== undefined ? String(vars[k]) : all));
}

/** The two body lines a box shows: its values, or "read failed" when its samples could not be read. */
export function bodyLines(trace, tx) {
  return trace.failed ? [tx(trace.status?.level === 'error' ? 'descriptors.calcFailed' : 'descriptors.readFailed'), ''] : trace.body;
}

/** Host t(key, vars) with a fallback to this module's English strings for unknown keys. */
function translator(t) {
  return (key, vars) => {
    const s = typeof t === 'function' ? t(key, vars) : undefined;
    return typeof s === 'string' && s !== key ? s : fill(I18N.en[key] ?? key, vars);
  };
}

// Greek letters and a few symbols of signal names, as characters (mathText).
const TEX_SYMBOLS = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π',
  rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ',
  Omega: 'Ω', cdot: '·', times: '×', pm: '±', infty: '∞', circ: '°', prime: '′', sqrt: '√',
};

/**
 * A formula of a signal name as plain text, for accessible names and tooltips: Greek letters and a
 * few symbols as characters, other commands and braces dropped, sub- and superscripts kept as _
 * and ^ ("i_{\alpha}" -> "i_α", "i_{cs}^{ref}" -> "i_cs^ref", "\frac{a}{b}" -> "a/b").
 * @param {string} tex
 * @returns {string}
 */
export function mathText(tex) {
  return String(tex)
    .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '{$1}/{$2}')
    .replace(/\\([A-Za-z]+)\s*|\\(.)|[{}]/g, (all, name, char) => {
      if (name) return TEX_SYMBOLS[name] ?? '';
      if (char) return /[,;:! ]/.test(char) ? ' ' : char; // \, \; ... are spaces; \{ \_ \% the character
      return '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** A signal name for accessible names and tooltips: its $..$ formulas as plain text (mathText). */
const plain = (alias) => parseMath(String(alias)).map((s) => (s.type === 'text' ? s.value : mathText(s.value))).join('').trim();
export { plain as plainSignalName };

// ---------------------------------------------------------------------------------------------
// Math (browser only): $..$ in names, typeset once per formula by textbox.js (shared cache)

/** Factor that keeps a formula inside one text line (tall fractions are scaled down). */
function lineFit(hEx, exPx) {
  return hEx > 0 ? Math.min(1, G.line / (hEx * exPx)) : 1;
}

/** Width of 1ex of the strip font in CSS px. */
function fontEx(doc) {
  const probe = doc.createElement('span');
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: '1ex', font: FONT });
  (doc.body ?? doc.documentElement).append(probe);
  const ex = probe.getBoundingClientRect().width;
  probe.remove();
  return ex || G.font / 2;
}

async function loadFonts(doc, sample) {
  try {
    await Promise.all([doc.fonts?.load(FONT, sample || 'C1'), doc.fonts?.load(CHIP_FONT, 'C1 DC')]);
  } catch {
    // The next family in the list is used.
  }
}

const rawMath = (seg) => (seg.type === 'display' ? `$$${seg.value}$$` : `$${seg.value}$`);
const hasMath = (segments) => segments.some((s) => s.type !== 'text');
/** Shown text of a name without formulas: "\$" is a literal "$", as it is beside a formula. */

const plainText = (segments) => segments.map((s) => s.value).join('');

// ---------------------------------------------------------------------------------------------
// DOM strip

const STYLE_ID = 'oahu-descriptors-style';
const CSS = `
.oahu-desc{display:flex;align-items:flex-start;background:${COLOR.page};color:${COLOR.headText};font:${G.font}px/${G.line}px ${FAMILY};font-variant-numeric:tabular-nums;-webkit-user-select:none;user-select:none}
.oahu-desc *{box-sizing:border-box}
.oahu-desc-list{display:flex;gap:${G.gap}px;flex:1 1 auto;min-width:0;margin:0;padding:${G.padY}px ${G.padX}px;list-style:none;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin}
.oahu-desc-item{position:relative;flex:none;margin:0;padding:0}
.oahu-desc-item.is-off .oahu-desc-box{opacity:${OFF_OPACITY}}
.oahu-desc-item.is-drop-target{outline:2px solid ${COLOR.selectedOutline};outline-offset:1px}
.oahu-desc-box{position:relative;display:block;width:${G.traceW}px;height:${G.traceH}px;margin:0;padding:0;border:0;border-radius:0;background:${COLOR.body};color:${COLOR.bodyText};font:inherit;text-align:left;cursor:pointer;touch-action:none;-webkit-appearance:none;appearance:none}
.oahu-desc-box[aria-current="true"]{width:${G.selectedW}px;background:${COLOR.selectedBody}}
.oahu-desc-box[aria-current="true"]::after{content:"";position:absolute;inset:0;border:${G.outline}px solid ${COLOR.selectedOutline};pointer-events:none}
.oahu-desc-box:focus{outline:none}
.oahu-desc-box:focus-visible{z-index:1;outline:2px solid ${COLOR.focus};outline-offset:1px}
.oahu-desc-head{display:block;height:${G.headH}px;padding:${G.headPad}px ${G.textR}px ${G.headPad}px ${G.textL}px;color:${COLOR.headText}}
.oahu-desc-line{display:block;height:${G.line}px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.oahu-desc-name{padding-right:${G.power + G.powerInset - G.textR}px}
.oahu-desc-body{display:block;height:${G.bodyH}px;padding:${G.bodyPad}px ${G.textR}px ${G.bodyPad}px ${G.textL}px;text-align:right}
.oahu-desc-status{position:absolute;left:${G.textL}px;top:${G.headH + G.bodyPad + G.line}px;display:grid;place-items:center;width:14px;height:14px;border:1px solid currentColor;border-radius:50%;background:#fff;font:italic bold 10px/1 serif}
.oahu-desc-status[hidden]{display:none}
.oahu-desc-status.is-error{background:#FFD400;color:#000}
.oahu-desc-status:not([hidden]) ~ .oahu-desc-line:last-child{margin-left:18px}
.oahu-desc-filter{position:absolute;z-index:2;left:3px;bottom:2px;display:grid;place-items:center;width:18px;height:18px;padding:0;border:1px solid #606060;border-radius:2px;background:#fff;color:${FILTER_INK};font:700 12px/1 ${FAMILY};cursor:pointer}
.oahu-desc-filter:hover{background:#e9eff8}
.oahu-desc-filter:focus-visible{outline:2px solid ${COLOR.focus};outline-offset:0}
.oahu-desc-filter[hidden]{display:none}
.oahu-desc-item.has-filter .oahu-desc-body .oahu-desc-line:last-child{margin-left:20px}
.oahu-desc-add{flex:none;width:32px;height:${G.traceH}px;border:1px dashed currentColor;background:${COLOR.body};color:${COLOR.bodyText};font:20px ${FAMILY};cursor:pointer}
.oahu-desc-add:focus-visible{outline:2px solid ${COLOR.focus};outline-offset:1px}
.oahu-desc-power{position:absolute;z-index:2;top:${G.powerInset}px;right:${G.powerInset}px;display:grid;place-items:center;width:${G.power}px;height:${G.power}px;margin:0;padding:0;border:0;border-radius:0;background:transparent;color:${COLOR.headText};cursor:pointer;-webkit-appearance:none;appearance:none}
.oahu-desc-power:hover{background:rgba(255,255,255,.45)}
.oahu-desc-power:focus{outline:none}
.oahu-desc-power:focus-visible{outline:2px solid ${COLOR.focus};outline-offset:0;background:${COLOR.page}}
.oahu-desc-power:focus-visible svg{stroke:${COLOR.powerOff}}
.oahu-desc-power svg{display:block;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round}
.oahu-desc-cluster{display:flex;gap:${G.gap}px;flex:none;margin-left:auto;padding:${G.padY}px ${G.padX}px ${G.padY}px ${G.clusterGap}px}
.oahu-desc-fixed{flex:none;height:${G.clusterH}px;background:${COLOR.body};color:${COLOR.bodyText}}
.oahu-desc-fixed-head{display:flex;align-items:center;justify-content:space-between;gap:4px;height:${G.clusterHeadH}px;padding:${G.headPad}px ${G.textR}px ${G.headPad}px ${G.textL}px;background:${COLOR.clusterHead};color:${COLOR.headText};white-space:nowrap}
.oahu-desc-fixed-head>span:first-child,.oahu-desc-row>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis}
.oahu-desc-fixed-head>span:last-child,.oahu-desc-row>span:last-child{flex:none}
.oahu-desc-fixed-body{height:${G.bodyH}px;padding:${G.bodyPad}px ${G.textR}px ${G.bodyPad}px ${G.textL}px}
.oahu-desc-row{display:flex;justify-content:space-between;gap:4px;height:${G.line}px;white-space:nowrap}
.oahu-desc-timebase.is-editable{cursor:pointer}
.oahu-desc-timebase:focus{outline:none}
.oahu-desc-timebase:focus-visible{outline:2px solid ${COLOR.focus};outline-offset:1px}
.oahu-desc-hd .oahu-desc-fixed-head{justify-content:center;background:${COLOR.hdHead}}
.oahu-desc-hd .oahu-desc-fixed-head.is-plain{background:${COLOR.clusterHead}}
.oahu-desc-hd .oahu-desc-fixed-body{display:flex;align-items:center;justify-content:center}
.oahu-desc-chips{display:flex;gap:${G.chipGap}px}
.oahu-desc-chip{display:block;height:${G.chipH}px;padding:0 ${G.chipPadX}px;background:${COLOR.chip};color:${COLOR.chipText};font-size:${G.chipFont}px;line-height:${G.chipH}px}
.oahu-desc-chip[hidden]{display:none}
.oahu-desc.oahu-desc-ghost{position:fixed;z-index:2147483647;top:0;left:0;display:block;background:none;pointer-events:none;opacity:.9}
.oahu-desc-ghost .oahu-desc-item{box-shadow:0 3px 10px rgba(0,0,0,.3)}
.oahu-desc-copy{position:absolute;z-index:3;top:-9px;right:-14px;display:none;height:18px;padding:0 7px 0 5px;border-radius:9px;background:${COLOR.selectedOutline};color:#FFFFFF;font:600 12px/18px ${FAMILY};white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.35)}
.oahu-desc-ghost.is-copy .oahu-desc-copy{display:block}
html.oahu-desc-copying,html.oahu-desc-copying *{cursor:copy!important}
`;

function ensureStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  (doc.head ?? doc.documentElement).append(style);
}

/** Set a text or an attribute only when it changes (the strip is refreshed every frame while panning). */
function setText(el, value) {
  if (el.textContent !== value) el.textContent = value;
}
function setAttr(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/**
 * Mount the descriptor strip in `container`. Nothing is shown until update(model).
 * The strip only reports what the user does; the host changes the model and calls update():
 *   onSelect(name)   click on a box, or Enter / F2 on a focused box; onSelect(null): click on an
 *                    empty part of the strip
 *   onToggle(name)   the box's on/off toggle (never selects, edits or drags)
 *   onFilter(name, button)              ERes filter details of a channel
 *   onPointerDown(name, event, element)  pointer pressed on a box (to start a drag)
 *   onTimebase(element)  click on the Timebase box, or Enter / F2 / Space on it (to edit the time
 *                    window); without this hook the Timebase box is not interactive
 * Text between $..$ in names is shown as math (MathJax SVG, typeset once per formula).
 * @param {HTMLElement} container
 * @param {Object} [o]
 * @param {(key: string, vars?: Object) => string} [o.t]  translation (keys in I18N)
 * @param {(name: string|null) => void} [o.onSelect]
 * @param {(name: string) => void} [o.onToggle]
 * @param {(name: string, event: PointerEvent, element: HTMLElement) => void} [o.onPointerDown]
 * @param {(element: HTMLElement) => void} [o.onTimebase]
 * @returns {{update: (model: DescriptorModel) => void, element: HTMLElement, timebase: HTMLElement,
 *            itemOf: (name: string) => HTMLElement|null,
 *            focus: (name: string|null, o?: {reveal?: boolean}) => void,
 *            traceAt: (clientX: number, clientY: number) => string|null,
 *            setDropTarget: (name: string|null) => void, dragImage: (name: string) => HTMLElement|null,
 *            setDragCopy: (ghost: HTMLElement, on: boolean) => void, dispose: () => void}}
 */
export function createDescriptorStrip(container, { t, onSelect, onToggle, onFilter, onPointerDown, onTimebase, onAdd } = {}) {
  const doc = container.ownerDocument;
  const tx = translator(t);
  ensureStyle(doc);

  const root = doc.createElement('div');
  root.className = 'oahu-desc';
  root.setAttribute('role', 'group');
  const list = doc.createElement('div');
  list.className = 'oahu-desc-list';
  list.setAttribute('role', 'list');
  const add = onAdd ? doc.createElement('button') : null;
  if (add) {
    add.className = 'oahu-desc-add';
    add.type = 'button';
    add.setAttribute('aria-haspopup', 'dialog');
    add.textContent = '+';
    const item = doc.createElement('div');
    item.setAttribute('role', 'listitem');
    item.append(add);
    list.append(item);
  }

  const cluster = doc.createElement('div');
  cluster.className = 'oahu-desc-cluster';
  const span = (cls, textContent = '') => {
    const s = doc.createElement('span');
    if (cls) s.className = cls;
    s.textContent = textContent;
    return s;
  };
  const fixedBox = (cls, width) => {
    const box = doc.createElement('div');
    box.className = `oahu-desc-fixed ${cls}`;
    box.style.width = `${width}px`;
    box.setAttribute('role', 'group');
    const head = doc.createElement('div');
    head.className = 'oahu-desc-fixed-head';
    const body = doc.createElement('div');
    body.className = 'oahu-desc-fixed-body';
    box.append(head, body);
    cluster.append(box);
    return { box, head, body };
  };
  const row = (parent) => {
    const r = doc.createElement('div');
    r.className = 'oahu-desc-row';
    const a = span();
    const b = span();
    r.append(a, b);
    parent.append(r);
    return [a, b];
  };

  const hd = fixedBox('oahu-desc-hd', G.hdW);
  const hdTitle = span();
  const hdBody = span();
  hd.head.append(hdTitle);
  hd.body.append(hdBody);

  const tb = fixedBox('oahu-desc-timebase', G.timebaseW);
  if (onTimebase) { // a button that opens the host's time window editor
    tb.box.classList.add('is-editable');
    tb.box.tabIndex = 0;
    tb.box.setAttribute('role', 'button');
    tb.box.setAttribute('aria-haspopup', 'dialog');
  }
  const tbTitle = span();
  const tbDelay = span();
  tb.head.append(tbTitle, tbDelay);
  const [, tbPerDiv] = row(tb.body);
  const [tbPoints, tbRate] = row(tb.body);

  const tr = fixedBox('oahu-desc-trigger', G.triggerW);
  const trTitle = span();
  const chips = span('oahu-desc-chips');
  const chipSource = span('oahu-desc-chip');
  const chipCoupling = span('oahu-desc-chip');
  chips.append(chipSource, chipCoupling);
  tr.head.append(trTitle, chips);
  const [trMode, trLevel] = row(tr.body);
  const [trType, trSlope] = row(tr.body);

  root.append(list, cluster);
  container.append(root);

  /** name -> {root, button, power, head, line1, line2, body1, body2, alias} */
  const items = new Map();
  let disposed = false;
  const aliasTokens = new WeakMap();
  let exPx = 0;

  // ---- rendering ----------------------------------------------------------------------------

  /** Formula SVGs (null: failed, shown as raw "$..$") fitted to one line of the strip. */
  function formulaNodes(segments, parts) {
    exPx ||= fontEx(doc);
    return parts.map((part, i) => {
      if (!part) return doc.createTextNode(rawMath(segments[i]));
      if (part.type === 'text') return doc.createTextNode(part.value);
      const svg = part.cloneNode(true);
      const { w, h, va } = svgExSize(svg);
      const f = lineFit(h, exPx);
      if (f < 1) {
        svg.setAttribute('width', `${w * f}ex`);
        svg.setAttribute('height', `${h * f}ex`);
        svg.style.verticalAlign = `${va * f}ex`;
      }
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      return svg;
    });
  }

  /**
   * Header line 2. Formulas typeset earlier (by any view) are shown at once; new ones show the raw
   * text until MathJax is ready. Called only when the name changes, so a refresh never flickers.
   */
  function renderAlias(el, value) {
    const token = {};
    aliasTokens.set(el, token);
    const segments = parseMath(value);
    if (!hasMath(segments)) {
      el.textContent = plainText(segments);
      return;
    }
    const ready = segments.map((s) => (s.type === 'text' ? s : inlineSvgNow(s.value)));
    if (ready.every((part) => part !== undefined)) {
      el.replaceChildren(...formulaNodes(segments, ready));
      return;
    }
    el.textContent = value; // raw $..$ until MathJax is ready
    (async () => {
      await loadFonts(doc, value);
      const parts = await Promise.all(segments.map((s) => (s.type === 'text' ? s : inlineSvg(s.value))));
      if (disposed || aliasTokens.get(el) !== token) return;
      el.replaceChildren(...formulaNodes(segments, parts));
    })().catch(() => {}); // the raw text stays
  }

  function createItem(name) {
    const item = {
      root: doc.createElement('div'), button: doc.createElement('button'), power: doc.createElement('button'), alias: null,
    };
    item.root.className = 'oahu-desc-item';
    item.root.setAttribute('role', 'listitem');
    item.root.dataset.trace = name;
    item.button.type = 'button';
    item.button.className = 'oahu-desc-box';
    item.button.setAttribute('aria-haspopup', 'dialog'); // a click opens the trace editor
    item.button.dataset.trace = name;
    item.head = span('oahu-desc-head');
    item.line1 = span('oahu-desc-line oahu-desc-name');
    item.line2 = span('oahu-desc-line oahu-desc-alias');
    item.head.append(item.line1, item.line2);
    const body = span('oahu-desc-body');
    item.body1 = span('oahu-desc-line');
    item.body2 = span('oahu-desc-line');
    item.badge = span('oahu-desc-status', 'i');
    item.badge.setAttribute('aria-hidden', 'true');
    body.append(item.badge, item.body1, item.body2);
    item.button.append(item.head, body);
    item.power.type = 'button';
    item.power.className = 'oahu-desc-power';
    item.power.dataset.trace = name;
    item.power.innerHTML = POWER_ICON;
    item.filter = doc.createElement('button');
    item.filter.type = 'button';
    item.filter.className = 'oahu-desc-filter';
    item.filter.textContent = 'F';
    item.filter.dataset.trace = name;
    item.filter.setAttribute('aria-haspopup', 'dialog');
    item.root.append(item.button, item.power, item.filter);
    return item;
  }

  function fillItem(item, trace) {
    item.button.style.width = trace.width ? `${trace.width}px` : '';
    item.root.classList.toggle('is-off', Boolean(trace.off));
    // The selected box (Shift+wheel scales it): the current one, not a pressed toggle.
    setAttr(item.button, 'aria-current', String(Boolean(trace.selected)));
    const body = bodyLines(trace, tx);
    let label = tx('descriptors.traceLabel', {
      name: trace.header[0], alias: plain(trace.header[1]), line1: body[0], line2: body[1],
    }).replace(/\s+:/, ':').replace(/,\s*$/, ''); // no alias: "C6 :" -> "C6:"; loading: no empty line 2
    if (trace.off) label = tx('descriptors.traceOff', { label });
    const filter = onFilter && trace.filterBits != null;
    item.filter.hidden = !filter;
    item.root.classList.toggle('has-filter', Boolean(filter));
    if (filter) {
      const title = tx('descriptors.filter', { name: trace.name, bits: trace.filterBits });
      setAttr(item.filter, 'aria-label', title);
      setAttr(item.filter, 'title', title);
    }
    const status = trace.status;
    item.badge.hidden = !status;
    item.badge.classList.toggle('is-error', status?.level === 'error');
    setAttr(item.button, 'aria-label', status ? `${label}. ${status.text}` : label);
    if (trace.description) setAttr(item.button, 'aria-description', trace.description);
    else item.button.removeAttribute('aria-description');
    // The tooltip starts with the full name: a long one is cut with "…" in the box.
    const alias = plain(trace.header[1]);
    setAttr(item.button, 'title', `${alias ? `${trace.header[0]} ${alias}\n` : ''}${tx('descriptors.traceHint')}${status ? `\n${status.text}` : ''}`);
    item.head.style.background = trace.color;
    item.head.style.color = trace.textColor ?? COLOR.headText; // formulas use currentColor
    setText(item.line1, trace.header[0]);
    if (item.alias !== trace.header[1]) {
      item.alias = trace.header[1];
      renderAlias(item.line2, item.alias);
    }
    setText(item.body1, body[0]);
    setText(item.body2, body[1]);
    const on = !trace.off;
    // One name in both states, the state in aria-pressed ("Show C1, pressed"); the tooltip says
    // what pressing it does.
    setAttr(item.power, 'aria-pressed', String(on));
    setAttr(item.power, 'aria-label', tx('trace.show', { name: trace.name }));
    setAttr(item.power, 'title', tx(on ? 'trace.on' : 'trace.off', { name: trace.name }));
    item.power.style.color = on ? trace.textColor ?? COLOR.headText : COLOR.powerOff;
  }

  function fillCluster(m) {
    setAttr(root, 'aria-label', tx('descriptors.strip'));
    setAttr(list, 'aria-label', tx('descriptors.traces'));
    if (add) {
      setAttr(add, 'aria-label', tx('descriptors.add'));
      setAttr(add, 'title', tx('descriptors.addHint'));
    }
    setText(hdTitle, m.hd.title);
    hd.head.classList.toggle('is-plain', !m.hd.title);
    setText(hdBody, m.hd.body);
    setAttr(hd.box, 'aria-label', tx('descriptors.resolutionLabel', { bits: m.hd.body }));
    setText(tbTitle, tx('descriptors.timebase'));
    setText(tbDelay, m.timebase.delay);
    setText(tbPerDiv, m.timebase.perDiv);
    setText(tbPoints, m.timebase.points);
    setText(tbRate, m.timebase.rate);
    setAttr(tb.box, 'aria-label', tx('descriptors.timebaseLabel', m.timebase));
    if (onTimebase) setAttr(tb.box, 'title', tx('descriptors.timebaseHint'));
    setText(trTitle, tx('descriptors.trigger'));
    setText(chipSource, m.trigger.source);
    chipSource.hidden = m.trigger.source === MISSING;
    setText(chipCoupling, m.trigger.coupling);
    chipCoupling.hidden = m.trigger.coupling === MISSING;
    setText(trMode, m.trigger.mode);
    setText(trLevel, m.trigger.level);
    setText(trType, m.trigger.type);
    setText(trSlope, m.trigger.slope);
    setAttr(tr.box, 'aria-label', tx('descriptors.triggerLabel', m.trigger));
  }

  /** Scroll the box list sideways (only it, not the page) so that `item`'s box is in view. */
  function reveal(item) {
    const l = list.getBoundingClientRect();
    const r = item.getBoundingClientRect();
    if (r.right > l.right - G.padX) list.scrollLeft += r.right - l.right + G.padX;
    else if (r.left < l.left + G.padX) list.scrollLeft -= l.left + G.padX - r.left;
  }

  let selectedName = null; // the selected trace as last drawn: its box is revealed when it changes

  function update(next) {
    if (disposed) return;
    const wanted = [];
    for (const trace of next.traces) {
      let item = items.get(trace.name);
      if (!item) {
        item = createItem(trace.name);
        items.set(trace.name, item);
      }
      fillItem(item, trace);
      wanted.push(item.root);
    }
    for (const [name, item] of items) {
      if (wanted.includes(item.root)) continue;
      item.root.remove();
      items.delete(name);
    }
    // Move only misplaced nodes: re-inserting the focused box would take its focus away.
    wanted.forEach((node, i) => {
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null);
    });
    fillCluster(next);
    // A box that becomes the selected one is wider: the list scrolls so that it shows whole (the
    // last box would be cut off at the list's edge).
    const selected = next.traces.find((trace) => trace.selected)?.name ?? null;
    if (selected !== selectedName) {
      selectedName = selected;
      if (selected !== null && items.has(selected)) reveal(items.get(selected).root);
    }
  }

  // ---- events (delegated) -------------------------------------------------------------------

  const boxOf = (target) => {
    const box = target?.closest?.('.oahu-desc-box');
    return box && list.contains(box) ? box : null;
  };
  const powerOf = (target) => {
    const power = target?.closest?.('.oahu-desc-power');
    return power && list.contains(power) ? power : null;
  };

  root.addEventListener('click', (e) => {
    if (add?.contains(e.target)) { onAdd(add); return; }
    const filter = e.target.closest?.('.oahu-desc-filter');
    if (filter && list.contains(filter)) { onFilter?.(filter.dataset.trace, filter); return; }
    const power = powerOf(e.target);
    if (power) {
      onToggle?.(power.dataset.trace);
      return;
    }
    const box = boxOf(e.target);
    // Every click is reported, the second one of a double-click too: the host keeps an editor
    // that is already open for the trace instead of opening it again.
    if (box) onSelect?.(box.dataset.trace);
    else if (onTimebase && tb.box.contains(e.target)) onTimebase(tb.box);
    else onSelect?.(null);
  });
  root.addEventListener('pointerdown', (e) => {
    const box = boxOf(e.target);
    if (box) onPointerDown?.(box.dataset.trace, e, box.parentElement);
  });
  // A vertical wheel over boxes that do not all fit scrolls them sideways (a mouse has no
  // sideways wheel, and macOS hides the scroll bar); at either end the page scrolls as before.
  list.addEventListener('wheel', (e) => {
    if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || list.scrollWidth <= list.clientWidth) return;
    const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? list.clientWidth : 1);
    const max = list.scrollWidth - list.clientWidth;
    if ((px < 0 && list.scrollLeft <= 0) || (px > 0 && list.scrollLeft >= max - 0.5)) return;
    e.preventDefault();
    list.scrollLeft = Math.max(0, Math.min(max, list.scrollLeft + px));
  }, { passive: false });
  root.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (onTimebase && e.target === tb.box && (e.key === 'Enter' || e.key === 'F2' || e.key === ' ')) {
      e.preventDefault();
      onTimebase(tb.box);
      return;
    }
    const box = boxOf(e.target);
    if (!box || e.target !== box) return;
    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault(); // Enter would also click (once more)
      onSelect?.(box.dataset.trace);
    }
  });

  return {
    update,
    element: root,
    /** The Timebase box (anchor of the host's time window editor). */
    timebase: tb.box,
    /** The box (list item, toggle included) of a trace, e.g. to anchor a popover. */
    itemOf: (name) => items.get(name)?.root ?? null,
    /**
     * Focus a trace's box; null: the Timebase box (when it is interactive). reveal: also scroll the
     * box list sideways (only it, not the page) so the box is in view, e.g. a new one at its end.
     */
    focus(name, { reveal: show = false } = {}) {
      const el = name === null ? (onTimebase ? tb.box : null) : items.get(name)?.button;
      el?.focus({ preventScroll: true });
      const item = show && name !== null ? items.get(name)?.root : null;
      if (item) reveal(item);
    },
    /** Trace whose box is under the viewport point, or null (gaps, the right cluster, elsewhere). */
    traceAt(clientX, clientY) {
      const hit = doc.elementFromPoint(clientX, clientY)?.closest?.('.oahu-desc-item');
      return hit && list.contains(hit) ? hit.dataset.trace : null;
    },
    /** Outline the box a dragged box would be dropped on (null: none). */
    setDropTarget(name) {
      for (const [n, item] of items) item.root.classList.toggle('is-drop-target', n === name);
    },
    /**
     * A copy of a box to follow the pointer while it is dragged (position: fixed; set left/top).
     * Ids are removed so the copy cannot duplicate any (MathJax uses none with fontCache "none").
     * It carries a hidden "+ Copy" mark (setDragCopy).
     */
    dragImage(name) {
      const item = items.get(name);
      if (!item) return null;
      const ghost = doc.createElement('div');
      ghost.className = 'oahu-desc oahu-desc-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      const copy = item.root.cloneNode(true);
      copy.classList.remove('is-drop-target');
      for (const node of copy.querySelectorAll('[id]')) node.removeAttribute('id');
      ghost.append(copy, span('oahu-desc-copy', `+ ${tx('descriptors.copyCue')}`));
      return ghost;
    },
    /**
     * Show (on) or hide the "+ Copy" mark of a dragged box (dragImage) and the copy pointer: a drop
     * now would copy the trace. Turn it off before the drag image is removed (the pointer).
     */
    setDragCopy(ghost, on) {
      ghost?.classList.toggle('is-copy', on);
      doc.documentElement.classList.toggle('oahu-desc-copying', on);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      doc.documentElement.classList.remove('oahu-desc-copying'); // disposed during a drag
      items.clear();
      root.remove();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Canvas drawing (PNG export)

// Canvas 2D has no font-variant-numeric, but the DOM strip uses tabular figures. The canvas text
// is therefore drawn in runs: digits one by one, each centred in a cell as wide as a tabular
// digit of the DOM strip (`digit`, measured in the document), other text as it is. digit = 0
// draws the font's own (proportional) digits.

const textRuns = (value) => value.match(/[0-9]+|[^0-9]+/g) ?? [];
const isDigits = (run) => run.charCodeAt(0) >= 48 && run.charCodeAt(0) <= 57;

/** Advance of one tabular-nums digit of `font` in the document, in CSS px (0 when unknown). */
function tabularDigit(doc, font) {
  const probe = doc.createElement('span');
  probe.style.font = font; // the shorthand resets font-variant-numeric, so set that after it
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', fontVariantNumeric: 'tabular-nums' });
  probe.textContent = '0123456789'.repeat(4);
  (doc.body ?? doc.documentElement).append(probe);
  const width = probe.getBoundingClientRect().width / 40;
  probe.remove();
  return width > 0 ? width : 0;
}

/** Width of `value` in the context's font, digits `digit` px wide when digit > 0. */
function textWidth(ctx, value, digit) {
  if (!digit) return ctx.measureText(value).width;
  let width = 0;
  for (const run of textRuns(value)) width += isDigits(run) ? run.length * digit : ctx.measureText(run).width;
  return width;
}

/** fillText starting at x (left edge), digits centred in `digit`-wide cells when digit > 0. */
function fillTextFrom(ctx, value, x, y, digit) {
  ctx.textAlign = 'left';
  if (!digit) {
    ctx.fillText(value, x, y);
    return;
  }
  let cx = x;
  for (const run of textRuns(value)) {
    if (isDigits(run)) {
      ctx.textAlign = 'center';
      for (const d of run) {
        ctx.fillText(d, cx + digit / 2, y);
        cx += digit;
      }
      ctx.textAlign = 'left';
    } else {
      ctx.fillText(run, cx, y);
      cx += ctx.measureText(run).width;
    }
  }
}

/** Text cut to maxWidth with an ellipsis, like CSS text-overflow (by code points). */
function fitText(ctx, value, maxWidth, digit) {
  if (textWidth(ctx, value, digit) <= maxWidth) return value;
  const chars = Array.from(value);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) { // longest prefix that fits with the ellipsis
    const mid = (lo + hi + 1) >> 1;
    if (textWidth(ctx, chars.slice(0, mid).join('') + '…', digit) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo ? chars.slice(0, lo).join('') + '…' : '';
}

/** Baseline of a `lineH` line box starting at `top`, placed like CSS (half-leading). */
function baseline(ctx, top, lineH) {
  const m = ctx.measureText('Hg');
  const size = parseFloat(ctx.font) || G.font;
  const ascent = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent ?? 0.8 * size;
  const descent = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent ?? 0.2 * size;
  return top + (lineH - ascent - descent) / 2 + ascent;
}

/** One line of text aligned at x; returns its width. */
function drawLine(ctx, value, x, top, { align = 'left', maxWidth = Infinity, color, font = FONT, lineH = G.line, digit = 0 } = {}) {
  if (!value) return 0;
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  const shown = fitText(ctx, value, maxWidth, digit);
  const width = textWidth(ctx, shown, digit);
  const left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
  fillTextFrom(ctx, shown, left, baseline(ctx, top, lineH), digit);
  return width;
}

/** Formula image for the canvas (fitted to one line like the DOM strip), rasterised at the export scale. */
async function formulaImage(tex, exPx, scale, color) {
  const svg = await inlineSvg(tex);
  if (!svg) return null;
  const { w, h, va } = svgExSize(svg);
  const f = lineFit(h, exPx);
  const width = w * exPx * f;
  const height = h * exPx * f;
  const image = await inlineImage(tex, width * scale, height * scale, color);
  return image && { image, width, height, depth: -va * exPx * f };
}

/** The on/off toggle's power symbol, where the DOM strip shows its button (top-right corner). */
function drawPower(ctx, b, tr) {
  if (typeof Path2D !== 'function') return;
  const size = 12; // the icon inside the G.power button
  ctx.save();
  ctx.translate(b.x + b.w - G.powerInset - (G.power + size) / 2, b.y + G.powerInset + (G.power - size) / 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = tr.off ? COLOR.powerOff : tr.textColor ?? COLOR.headText;
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  for (const d of POWER_PATHS) ctx.stroke(new Path2D(d));
  ctx.restore();
}

/**
 * Header line 2 runs: text, or formula images (raw "$..$" text when a formula fails). A name
 * without formulas is one text run, so it is cut with an ellipsis like the DOM strip.
 */
async function aliasRuns(value, exPx, scale, color) {
  const segments = parseMath(value);
  if (!hasMath(segments)) return [{ type: 'text', value: plainText(segments) }];
  const ready = await loadMathEngine().then(() => true, () => false);
  return Promise.all(segments.map(async (s) => {
    if (s.type === 'text') return s;
    const img = ready ? await formulaImage(s.value, exPx, scale, color) : null;
    return img ? { type: 'image', ...img } : { type: 'text', value: rawMath(s) };
  }));
}

/**
 * Text and formula runs on one line, clipped to maxWidth; a text run that overflows ends in "…".
 * The baseline is placed like in a CSS line box: a formula taller above the baseline than the
 * text pushes the baseline down, so the formula starts at the line's top as on screen.
 */
function drawRuns(ctx, runs, x, top, maxWidth, color, digit) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, top, maxWidth, G.line);
  ctx.clip();
  ctx.font = FONT;
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  const above = Math.max(0, ...runs.filter((run) => run.type === 'image').map((run) => run.height - run.depth));
  const base = Math.max(baseline(ctx, top, G.line), top + above);
  let cx = x;
  for (const run of runs) {
    if (cx >= x + maxWidth) break;
    if (run.type === 'image') {
      ctx.drawImage(run.image, cx, base - (run.height - run.depth), run.width, run.height);
      cx += run.width;
    } else {
      const shown = fitText(ctx, run.value, x + maxWidth - cx, digit);
      fillTextFrom(ctx, shown, cx, base, digit);
      cx += textWidth(ctx, shown, digit);
      if (shown !== run.value) break;
    }
  }
  ctx.restore();
}

/**
 * Draw the strip on a 2D canvas (for the PNG export), the same boxes, colours, toggles and text
 * as the DOM strip (off traces 80% transparent). Trace boxes that do not fit beside the right
 * cluster wrap onto further rows.
 * Coordinates are CSS px; the context's current transform is kept and multiplied by `scale`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {DescriptorModel} model
 * @param {{x?: number, y?: number, width?: number, scale?: number, t?: Function}} [o]
 *        width defaults to the rest of the canvas; scale = device px per CSS px (e.g. 2)
 * @returns {Promise<number>} height of the drawn strip in CSS px
 */
export async function drawDescriptorStrip(ctx, model, { x = 0, y = 0, width, scale = 1, t } = {}) {
  const tx = translator(t);
  const w = width ?? ctx.canvas.width / scale - x;
  const layout = layoutDescriptorStrip(model, w);
  const doc = typeof document !== 'undefined' ? document : null;

  if (doc) {
    const sample = [
      ...model.traces.flatMap((tr) => [...tr.header, ...bodyLines(tr, tx)]), model.hd.title, model.hd.body,
      tx('descriptors.timebase'), tx('descriptors.trigger'), ...Object.values(model.timebase), ...Object.values(model.trigger),
    ].join(' ');
    await loadFonts(doc, sample);
  }
  const exPx = doc ? fontEx(doc) : G.font / 2;
  const digit = { [FONT]: doc ? tabularDigit(doc, FONT) : 0, [CHIP_FONT]: doc ? tabularDigit(doc, CHIP_FONT) : 0 };
  const headColor = (tr) => tr.textColor ?? COLOR.headText;
  const runs = await Promise.all(model.traces.map((tr) => (doc
    ? aliasRuns(tr.header[1], exPx, scale, headColor(tr))
    : [{ type: 'text', value: plainText(parseMath(tr.header[1])) }])));
  /** drawLine with the tabular digits of its font. */
  const line = (value, lx, top, o = {}) => drawLine(ctx, value, lx, top, { ...o, digit: digit[o.font ?? FONT] });
  /** A canvas for an off box (null without a document: the caller fades each part instead). */
  const offscreen = (w, h) => {
    if (!doc || !(w > 0 && h > 0)) return null;
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c.getContext('2d') ? c : null;
  };

  ctx.save();
  try {
    ctx.scale(scale, scale);
    ctx.translate(x, y);
    ctx.fillStyle = COLOR.page;
    ctx.fillRect(0, 0, w, layout.height);
    const inner = (b) => b.w - G.textL - G.textR;
    const nameInset = G.power + G.powerInset - G.textR; // the name stops before the toggle

    /** One trace box (fills, texts, selection outline) on `g`, in strip coordinates. */
    const traceBox = (g, tr, b, i) => {
      const gl = (value, lx, top, o = {}) => drawLine(g, value, lx, top, { ...o, digit: digit[o.font ?? FONT] });
      g.fillStyle = tr.color;
      g.fillRect(b.x, b.y, b.w, G.headH);
      g.fillStyle = tr.selected ? COLOR.selectedBody : COLOR.body;
      g.fillRect(b.x, b.y + G.headH, b.w, G.bodyH);
      const top = b.y + G.headPad;
      gl(tr.header[0], b.x + G.textL, top, { maxWidth: inner(b) - nameInset, color: headColor(tr) });
      drawRuns(g, runs[i], b.x + G.textL, top + G.line, inner(b), headColor(tr), digit[FONT]);
      const badgeInset = tr.filterBits != null ? 20 : tr.status ? 18 : 0;
      bodyLines(tr, tx).forEach((text, k) => {
        gl(text, b.x + b.w - G.textR, b.y + G.headH + G.bodyPad + k * G.line,
          { align: 'right', maxWidth: inner(b) - (k === 1 ? badgeInset : 0), color: COLOR.bodyText });
      });
      if (tr.filterBits != null) {
        g.fillStyle = '#fff';
        g.fillRect(b.x + 3, b.y + b.h - 20, 18, 18);
        g.strokeStyle = FILTER_INK;
        g.lineWidth = 1;
        g.strokeRect(b.x + 3.5, b.y + b.h - 19.5, 17, 17);
        gl('F', b.x + 12, b.y + b.h - 20, { align: 'center', font: '700 12px ' + FAMILY, color: FILTER_INK });
      } else if (tr.status) {
        const cx = b.x + G.textL + 7, cy = b.y + G.headH + G.bodyPad + G.line + 7;
        g.beginPath();
        g.arc(cx, cy, 6.5, 0, Math.PI * 2);
        g.fillStyle = tr.status.level === 'error' ? '#FFD400' : '#fff';
        g.fill();
        g.strokeStyle = COLOR.bodyText;
        g.lineWidth = 1;
        g.stroke();
        gl('i', cx + 1.5, cy - 6, { align: 'right', lineH: 12, font: 'italic bold 10px serif', color: COLOR.bodyText });
      }
      if (tr.selected) {
        g.strokeStyle = COLOR.selectedOutline;
        g.lineWidth = G.outline;
        g.strokeRect(b.x + G.outline / 2, b.y + G.outline / 2, b.w - G.outline, b.h - G.outline);
      }
    };

    model.traces.forEach((tr, i) => {
      const b = layout.traces[i];
      // An off box fades as one group, like CSS opacity on screen: drawn whole on its own canvas,
      // then laid on the page at 20%. (Fading each fill and text separately would let the
      // background show through the texts and make the values nearly invisible.)
      const group = tr.off ? offscreen(Math.ceil(b.w * scale), Math.ceil(b.h * scale)) : null;
      if (group) {
        const g = group.getContext('2d');
        g.scale(scale, scale);
        g.translate(-b.x, -b.y);
        traceBox(g, tr, b, i);
        ctx.save();
        ctx.globalAlpha = OFF_OPACITY;
        ctx.drawImage(group, b.x, b.y, group.width / scale, group.height / scale);
        ctx.restore();
      } else {
        ctx.save();
        if (tr.off) ctx.globalAlpha = OFF_OPACITY; // no canvas to draw on: fade each part
        traceBox(ctx, tr, b, i);
        ctx.restore();
      }
      drawPower(ctx, b, tr); // the toggle does not fade
    });

    // Right cluster: header strip, then a two-line body.
    const fixed = (b, headColor) => {
      ctx.fillStyle = headColor;
      ctx.fillRect(b.x, b.y, b.w, G.clusterHeadH);
      ctx.fillStyle = COLOR.body;
      ctx.fillRect(b.x, b.y + G.clusterHeadH, b.w, G.bodyH);
      return { head: b.y + G.headPad, body: b.y + G.clusterHeadH + G.bodyPad, left: b.x + G.textL, right: b.x + b.w - G.textR };
    };
    /** Left and right text on one line; the left one gives way. */
    const pair = (l, r, box, top, color) => {
      const rw = line(r, box.right, top, { align: 'right', color });
      line(l, box.left, top, { maxWidth: box.right - box.left - rw - (rw ? 4 : 0), color });
    };

    const hd = fixed(layout.hd, model.hd.title ? COLOR.hdHead : COLOR.clusterHead);
    const hdMid = (hd.left + hd.right) / 2; // centre of the padded content box, as in the DOM
    line(model.hd.title, hdMid, hd.head, { align: 'center', maxWidth: inner(layout.hd), color: COLOR.headText });
    line(model.hd.body, hdMid, hd.body + G.line / 2, // one line centred in the two-line body
      { align: 'center', maxWidth: inner(layout.hd), color: COLOR.bodyText });

    const tb = fixed(layout.timebase, COLOR.clusterHead);
    pair(tx('descriptors.timebase'), model.timebase.delay, tb, tb.head, COLOR.headText);
    pair('', model.timebase.perDiv, tb, tb.body, COLOR.bodyText);
    pair(model.timebase.points, model.timebase.rate, tb, tb.body + G.line, COLOR.bodyText);

    const tg = fixed(layout.trigger, COLOR.clusterHead);
    // Chips (source, coupling) from the right edge leftwards; "Trigger" takes the rest.
    let right = tg.right;
    const chipTop = layout.trigger.y + (G.clusterHeadH - G.chipH) / 2;
    for (const chip of [model.trigger.coupling, model.trigger.source]) {
      if (chip === MISSING) continue;
      ctx.font = CHIP_FONT;
      const cw = textWidth(ctx, chip, digit[CHIP_FONT]) + 2 * G.chipPadX;
      ctx.fillStyle = COLOR.chip;
      ctx.fillRect(right - cw, chipTop, cw, G.chipH);
      line(chip, right - cw / 2, chipTop, { align: 'center', color: COLOR.chipText, font: CHIP_FONT, lineH: G.chipH });
      right -= cw + G.chipGap;
    }
    line(tx('descriptors.trigger'), tg.left, tg.head, { maxWidth: right - tg.left, color: COLOR.headText });
    pair(model.trigger.mode, model.trigger.level, tg, tg.body, COLOR.bodyText);
    pair(model.trigger.type, model.trigger.slope, tg, tg.body + G.line, COLOR.bodyText);
  } finally {
    ctx.restore();
  }
  return layout.height;
}
