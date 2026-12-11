// Measure table slots: edits on the shared history, LNB session data and display preset settings.
// js/measure-table.js shows and computes the slots.

import { MEASURE_ENGINES } from './lss-defs.js';
import { PAIR_PARAMS } from './measure-pairs.js';
import { HISTOGRAM_PARAMS, histogramArgs } from './histogram-params.js';
import { calcInputs, HEADER_PARAMS, isCalc } from './measure-derived.js';

export const SCALAR = new Set(['max', 'min', 'peakToPeak', 'mean', 'rms', 'sdev', 'area', 'numPoints', 'first', 'last', 'xMax', 'xMin']);
// Scope mnemonics and units for the single-source edge parameters.
export const EDGE_PARAMS = Object.freeze({
  top: { text: 'top', unit: 'v' }, base: { text: 'base', unit: 'v' }, amplitude: { text: 'ampl', unit: 'v' },
  overshootPlus: { text: 'ovsp', unit: '%' }, overshootMinus: { text: 'ovsn', unit: '%' },
  period: { text: 'per', unit: 'h' }, frequency: { text: 'freq', unit: 'inv' }, halfPeriod: { text: 'hper', unit: 'h' },
  width: { text: 'wid', unit: 'h' }, widthN: { text: 'widn', unit: 'h' }, duty: { text: 'duty', unit: '%' },
  rise: { text: 'rise', unit: 'h' }, fall: { text: 'fall', unit: 'h' },
  rise20To80: { text: 'rise2080', unit: 'h' }, fall80To20: { text: 'fall8020', unit: 'h' },
  delay: { text: 'dly', unit: 'h' }, timeAtLevel: { text: 'time@lv', unit: 'h' }, edgeAtLevel: { text: 'edge@lv', unit: 'n' },
  cycles: { text: 'cycl', unit: 'n' }, periodAtLevel: { text: 'per@lv', unit: 'h' },
  freqAtLevel: { text: 'freq@lv', unit: 'inv' }, dutyAtLevel: { text: 'duty@lv', unit: '%' },
  widthAtLevel: { text: 'widlv', unit: 'h' },
});
// The scope's screen abbreviation where available, otherwise the lower-case MAUI mnemonic.
export const MNEMONIC = Object.freeze({
  max: 'max', min: 'min', peakToPeak: 'pkpk', mean: 'mean', rms: 'rms', sdev: 'sdev', area: 'area',
  numPoints: 'npoints', first: 'frst', last: 'last', xMax: 'xmax', xMin: 'xmin', thd: 'thd',
  ...HEADER_PARAMS,
  ...Object.fromEntries(Object.entries({ ...PAIR_PARAMS, ...HISTOGRAM_PARAMS }).map(([p, { label }]) => [p, label])),
  ...Object.fromEntries(Object.entries(EDGE_PARAMS).map(([p, { text }]) => [p, text])),
});
export const MAX_COLUMNS = 64;
export const EDIT_PARAM_GROUPS = Object.freeze({
  samples: [...SCALAR], edges: Object.keys(EDGE_PARAMS), pairs: Object.keys(PAIR_PARAMS),
  histogram: Object.keys(HISTOGRAM_PARAMS), other: ['thd', ...Object.keys(HEADER_PARAMS), 'calc'],
});
export const EDIT_PARAMS = Object.freeze(Object.values(EDIT_PARAM_GROUPS).flat());
export const MEASURE_PROFILES = Object.freeze(['hdo', 'wavesurfer']);
export const THD_WINDOWS = Object.freeze(['hann', 'rectangular']);
export const MEASURE_VERSION = 1;
export const WINDOW = Object.freeze({ mode: 'window' });
const MAX_ENTRIES = 4 * MAX_COLUMNS, SLOT = /^P([1-9]\d*)$/, MAX_UNIT_LENGTH = 48;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validParam = (p) => typeof p === 'string' && (p === 'calc' || Object.hasOwn(MNEMONIC, p));
export const f0From = (v) => v === 'suggested' ? 'suggested' : 'entered';
const entryNumber = (name) => {
  const n = typeof name === 'string' ? Number(SLOT.exec(name)?.[1]) : NaN;
  return Number.isSafeInteger(n) ? n : NaN;
};

export function slotNumber(name) {
  const n = entryNumber(name);
  return n <= MAX_COLUMNS ? n : NaN;
}

export function kindOf(param, { empty } = {}) {
  if (empty) return 'empty';
  if (Object.hasOwn(PAIR_PARAMS, param)) return 'pair';
  if (Object.hasOwn(HISTOGRAM_PARAMS, param)) return 'histogram';
  if (SCALAR.has(param)) return 'scalar';
  if (Object.hasOwn(EDGE_PARAMS, param)) return 'edge';
  if (Object.hasOwn(HEADER_PARAMS, param)) return 'header';
  if (param === 'calc') return 'calc';
  return param === 'thd' ? 'thd' : 'other';
}

export function emptySlot(slot) {
  return { slot, kind: 'empty', param: null, engine: null, mnemonic: null, guess: false, source: null,
    source2: null, sources: [], gate: [null, null], range: WINDOW, segment: 'all', thd: null };
}

function pairSettings(record) {
  return {
    source2: record.source2 ?? null, levels: record.levels ?? null,
    skewAtLevel: record.param === 'skew' && record.skewAtLevel === true,
    pairing: record.pairing === 'byIndex' ? 'byIndex' : 'verified',
  };
}

const editable = (s) => JSON.stringify([s.param, s.source, s.source2, s.range, s.segment, s.thd,
  s.levels ?? null, s.skewAtLevel ?? false, s.pairing ?? 'verified', s.args ?? null, s.calc ?? null, s.hidden === true]);

export function editSlot(slots, name, patch) {
  const i = slots.findIndex((s) => s.slot === name);
  const kind = kindOf(patch.param);
  if (kind === 'calc' && !isCalc(patch.calc)) return slots;
  const source = kind === 'calc' ? null : patch.source;
  const source2 = kind === 'calc' ? null : kind === 'pair' ? patch.source2 ?? null : slots[i]?.source2 ?? null;
  const next = { ...emptySlot(name), kind, param: patch.param, mnemonic: MNEMONIC[patch.param] ?? null,
    source, sources: [source, source2].filter(Boolean),
    ...(kind === 'calc' && { calc: { ...patch.calc } }),
    ...(kind === 'pair' && pairSettings(patch)), source2, ...(kind === 'histogram' && { args: histogramArgs(patch.param, patch.args) }),
    ...(kind !== 'calc' && kind !== 'header' && { range: patch.range ?? WINDOW, segment: patch.segment ?? 'all' }),
    thd: kind === 'thd' && patch.thd ? { ...patch.thd, f0From: f0From(patch.thd.f0From) } : null };
  if (i >= 0 && editable(slots[i]) === editable(next)) return slots;
  return withSlot(slots, i, next);
}

function withSlot(slots, i, next) {
  const out = slots.slice();
  if (i >= 0) out[i] = next;
  else {
    const before = out.findIndex((s) => entryNumber(s.slot) > entryNumber(next.slot));
    out.splice(before < 0 ? out.length : before, 0, next);
  }
  return out;
}

export function removeSlot(slots, name) {
  const i = slots.findIndex((s) => s.slot === name);
  if (i < 0 || slots[i].kind === 'empty') return slots;
  const out = slots.slice();
  out[i] = emptySlot(name);
  return out;
}

/** Copy computation settings while keeping the destination's input links. */
export function copySlotSetup(slots, from, to) {
  if (from === to || !Number.isFinite(slotNumber(to))) return slots;
  const original = slots.find((s) => s.slot === from);
  if (!original || original.kind === 'empty' || original.hidden === true) return slots;
  const i = slots.findIndex((s) => s.slot === to);
  const target = slots[i];
  // Parameter math needs two operand slots. The source slot's operands are input links as well.
  if (original.kind === 'calc' && (!target?.calc?.a || !target.calc?.b)) return slots;
  const source = target?.source ?? null, source2 = target?.source2 ?? null;
  const next = {
    ...original, slot: to, source, source2,
    sources: original.kind === 'other' ? [...(target?.sources ?? [])] : [source, source2].filter(Boolean),
    gate: [...original.gate], range: { ...original.range }, thd: original.thd ? { ...original.thd } : null,
    ...(original.levels && { levels: original.levels.map((level) => ({ ...level })) }),
    ...(original.args && { args: { ...original.args } }),
    ...(original.kind === 'calc' && { calc: { ...target.calc, op: original.calc.op } }),
  };
  const sameCalc = original.kind !== 'calc' || target.calc.op === next.calc.op;
  return target && sameCalc && !changedSlots([target], [next]).length ? slots : withSlot(slots, i, next);
}

/** Set Source 1 of a configured measurement, leaving Source 2 and all settings alone. */
export function assignSlotSource(slots, name, source) {
  const i = slots.findIndex((s) => s.slot === name);
  const current = slots[i];
  if (!current || current.kind === 'empty' || current.kind === 'calc' ||
      typeof source !== 'string' || !source || current.source === source) return slots;
  const sources = current.kind === 'other'
    ? [source, ...current.sources.filter((value, index) => index !== 0 || value !== current.source)]
    : [source, current.source2].filter(Boolean);
  return withSlot(slots, i, { ...current, source, sources });
}

/** Fill gaps, then append one empty column when every shown column is in use. */
export function columnsOf(slots, max = MAX_COLUMNS) {
  const by = new Map(slots.map((s) => [slotNumber(s.slot), s]));
  let top = 0;
  for (const n of by.keys()) if (n > top) top = n;
  const out = [];
  for (let i = 1; i <= Math.min(top, max); i++) {
    const slot = by.get(i);
    out.push(slot && !slot.hidden ? slot : emptySlot(`P${i}`));
  }
  if (out.length < max && !out.some((c, i) => (by.get(i + 1)?.kind ?? 'empty') === 'empty')) {
    out.push(emptySlot(`P${out.length + 1}`));
  }
  return out;
}

export function nextFree(slots, max = MAX_COLUMNS) {
  const occupied = new Set(slots.filter((s) => s.kind !== 'empty').map((s) => s.slot));
  return columnsOf(slots, max).find((c) => !occupied.has(c.slot))?.slot ?? null;
}

export function writtenSources(s) {
  if (s.kind === 'empty') return [];
  return [...new Set([s.source, s.source2, ...s.sources].filter((w) => typeof w === 'string' && w !== ''))];
}

export function slotsUsing(slots, traceNames, resolve) {
  return slots.filter((s) => writtenSources(s).some((w) => traceNames.includes(resolve(w)))).map((s) => s.slot);
}

export function clearSources(slots, slotNames) {
  return slots.map((s) => slotNames.includes(s.slot) ? { ...s, source: null, source2: null, sources: [] } : s);
}

export function changedSlots(a, b) {
  const before = new Map(a.map((s) => [s.slot, s]));
  const after = new Map(b.map((s) => [s.slot, s]));
  return [...new Set([...before.keys(), ...after.keys()])].filter((name) => {
    const x = before.get(name), y = after.get(name);
    return x !== y && (!x || !y || JSON.stringify(entryOf(x)) !== JSON.stringify(entryOf(y)));
  });
}

export function entryOf(s) {
  if (s.kind === 'empty') return { slot: s.slot, empty: true };
  // Imported engines outside this version's parameter set round-trip by engine text.
  const out = { slot: s.slot, param: validParam(s.param) ? s.param : null };
  if (s.hidden) out.hidden = true;
  if (s.kind === 'calc') return { ...out, calc: s.calc };
  if (s.source != null) out.source = s.source;
  if (s.source2 != null) out.source2 = s.source2;
  if (s.engine != null) out.engine = s.engine;
  if (s.kind === 'other' && s.sources.length) out.sources = s.sources;
  if (s.kind === 'pair') {
    if (s.levels) out.levels = s.levels;
    if (s.skewAtLevel) out.skewAtLevel = true;
    if (s.pairing === 'byIndex') out.pairing = s.pairing;
  }
  if (s.kind === 'histogram' && s.args) out.args = s.args;
  if (s.guess) out.guess = true;
  if (s.gate.some((v) => v !== null)) out.gate = s.gate;
  if (s.range.mode !== 'window') out.range = s.range;
  if (s.segment !== 'all') out.segment = s.segment;
  if (s.kind === 'thd' && s.thd) out.thd = s.thd;
  return out;
}

export function slotFromEntry(e) {
  if (e.empty || (e.param == null && !e.engine)) return emptySlot(e.slot);
  if (e.param === 'calc' && isCalc(e.calc)) {
    return { ...emptySlot(e.slot), kind: 'calc', param: 'calc', calc: e.calc, ...(e.hidden && { hidden: true }) };
  }
  if (e.param === 'calc' && !e.engine) return emptySlot(e.slot);
  const engine = e.engine ?? null;
  const key = engine?.toLowerCase();
  const imported = Object.hasOwn(MEASURE_ENGINES, key) ? MEASURE_ENGINES[key] : null;
  // Older sessions stored uncomputed imports by engine text and a list of sources.
  const importedKind = kindOf(imported?.id);
  const legacy = e.param == null && ['edge', 'pair', 'histogram', 'header'].includes(importedKind);
  const param = legacy ? imported.id : e.param === 'calc' ? null : (e.param ?? null);
  const kind = kindOf(param);
  const legacySources = legacy && kind === 'pair' ? e.sources ?? [] : [];
  const source = e.source ?? (legacy && kind === 'header' ? e.sources?.[0] ?? null
    : legacySources.length > 1 ? legacySources[0] : null);
  const pair = kind === 'pair' ? pairSettings({ ...e, param, source2: e.source2 ??
    legacySources[source && legacySources[0] === source ? 1 : 0] }) : null;
  const source2 = pair?.source2 ?? e.source2 ?? null;
  return { ...emptySlot(e.slot), kind, param, engine, mnemonic: MNEMONIC[param] ?? engine?.toLowerCase() ?? null,
    guess: e.guess === true || (legacy && imported.confidence === 'guess'), source, source2,
    ...(e.hidden && { hidden: true }),
    sources: kind === 'other' ? e.sources ?? [] : [source, source2].filter(Boolean), ...pair,
    ...(kind === 'histogram' && { args: e.args ?? null }),
    gate: e.gate ?? [null, null],
    ...(kind !== 'header' && { range: e.range ?? WINDOW, segment: e.segment ?? 'all' }),
    thd: kind === 'thd' && e.thd ? { ...e.thd, f0From: f0From(e.thd.f0From) } : null };
}

export function serializeMeasure({ show, stats, slots, profile }) {
  if (slots.length > MAX_ENTRIES) {
    const shown = slots.filter((s) => !s.hidden && s.kind !== 'empty' && Number.isFinite(slotNumber(s.slot)));
    if (shown.some((s) => s.kind === 'calc')) {
      // The session validator caps entries. Keep displayed formulas and their operands together.
      const used = calcInputs(slots, shown), included = new Set(used.map((s) => s.slot));
      slots = used.concat(slots.filter((s) => !included.has(s.slot)));
    }
  }
  return { version: MEASURE_VERSION, show, stats, slots: slots.map(entryOf),
    ...(MEASURE_PROFILES.includes(profile) && { profile }) };
}

function savedRange(v) {
  if (!isObject(v)) return null;
  if (v.mode === 'window') return WINDOW;
  if (v.mode === 'record') return { mode: 'record' };
  const { tStart, tEnd } = v, unit = typeof v.unit === 'string' ? v.unit.trim() : null;
  // An empty HORUNIT is a known unitless axis. Missing units are still invalid.
  return v.mode === 'fixed' && Number.isFinite(tStart) && Number.isFinite(tEnd) && tEnd > tStart &&
    unit !== null && unit.length <= MAX_UNIT_LENGTH && (unit !== '' || v.unit === '')
    ? { mode: 'fixed', tStart, tEnd, unit } : null;
}

function savedLevel(level) {
  if (!isObject(level)) return null;
  const { value, unit, slope, hysteresis = 0 } = level;
  if (!Number.isFinite(value) || !['percent', 'absolute'].includes(unit) ||
      (unit === 'percent' && (value < 0 || value > 100)) || !['rising', 'falling'].includes(slope) ||
      !Number.isFinite(hysteresis) || hysteresis < 0 || hysteresis > 100) return null;
  return { value, unit, slope, hysteresis };
}

function savedSlot(e, path, warn, isName, seen) {
  if (!isObject(e)) { warn(path, e); return null; }
  const { slot, param } = e;
  if (!Number.isFinite(entryNumber(slot)) || seen.has(slot)) { warn(`${path}.slot`, slot); return null; }
  if (e.empty === true) return { slot, empty: true };
  if (param !== null && !validParam(param)) { warn(`${path}.param`, param); return null; }

  const out = { slot, param };
  if (e.hidden === true) out.hidden = true;
  if (isName(e.source)) out.source = e.source;
  else if (e.source != null) warn(`${path}.source`, e.source);
  if (isName(e.source2)) out.source2 = e.source2;
  else if (e.source2 != null) warn(`${path}.source2`, e.source2);
  const engine = typeof e.engine === 'string' ? e.engine.trim() : '';
  if (engine && engine.length <= 200) out.engine = engine;
  else if (e.engine != null) warn(`${path}.engine`, e.engine);
  if (param === 'calc') {
    if (isCalc(e.calc)) {
      const { op, a, b } = e.calc;
      out.calc = { op, a, b };
    } else warn(`${path}.calc`, e.calc);
  }
  if (kindOf(param) === 'other' && e.sources !== undefined) {
    if (Array.isArray(e.sources)) {
      out.sources = [];
      let invalid = 0; // Bound notices even for one slot with a long junk source list.
      for (let i = 0; i < e.sources.length && out.sources.length < 8; i++) {
        const name = e.sources[i];
        if (isName(name)) out.sources.push(name);
        else if (++invalid <= 8) warn(`${path}.sources.${i}`, name);
      }
      if (invalid > 8) warn(`${path}.sources`, invalid);
    } else warn(`${path}.sources`, e.sources);
  }
  if (kindOf(param) === 'pair') {
    if (e.levels != null) {
      const levels = Array.isArray(e.levels) && e.levels.length === 2 ? Array.from(e.levels, savedLevel) : null;
      if (levels?.every(Boolean)) out.levels = levels;
      else warn(`${path}.levels`, e.levels);
    }
    if (typeof e.skewAtLevel === 'boolean') out.skewAtLevel = e.skewAtLevel;
    else if (e.skewAtLevel !== undefined) warn(`${path}.skewAtLevel`, e.skewAtLevel);
    if (e.pairing === 'byIndex' || e.pairing === 'verified') out.pairing = e.pairing;
    else if (e.pairing !== undefined) warn(`${path}.pairing`, e.pairing);
  }
  if (kindOf(param) === 'histogram' && e.args != null) {
    const args = histogramArgs(param, e.args);
    if (args) out.args = args;
    else warn(`${path}.args`, e.args);
  }
  if (e.guess === true) out.guess = true;
  if (e.gate !== undefined) {
    if (Array.isArray(e.gate) && e.gate.length === 2 && [...e.gate].every((v) => v === null || Number.isFinite(v))) {
      out.gate = [e.gate[0], e.gate[1]];
    } else warn(`${path}.gate`, e.gate);
  }
  if (e.range !== undefined) {
    const range = savedRange(e.range);
    if (range) out.range = range;
    else warn(`${path}.range`, e.range);
  }
  if (e.segment !== undefined && e.segment !== 'all') {
    if (Number.isSafeInteger(e.segment) && e.segment >= 0) out.segment = e.segment;
    else warn(`${path}.segment`, e.segment);
  }
  if (param === 'thd' && e.thd !== undefined) {
    const { frequency, window = 'hann', f0From: from } = isObject(e.thd) ? e.thd : {};
    if (Number.isFinite(frequency) && frequency > 0) {
      const valid = THD_WINDOWS.includes(window);
      if (!valid) warn(`${path}.thd.window`, window);
      out.thd = { frequency, window: valid ? window : 'hann', f0From: f0From(from) };
    } else warn(`${path}.thd.frequency`, frequency);
  }
  return entryOf(slotFromEntry(out));
}

export function measureOf(v, { warn = () => {}, isName }) {
  if (!isObject(v) || v.version !== MEASURE_VERSION) return null;
  const bool = (key) => {
    if (typeof v[key] === 'boolean') return v[key];
    // Null is the normalized keep-current value.
    if (v[key] !== null) warn(`measure.${key}`, v[key]);
    return null;
  };
  const show = bool('show'), stats = bool('stats');
  const profile = MEASURE_PROFILES.includes(v.profile) ? { profile: v.profile } : {};
  if (v.profile !== undefined && !profile.profile) warn('measure.profile', v.profile);
  if (!Array.isArray(v.slots)) {
    if (v.slots !== null) warn('measure.slots', v.slots);
    return { version: MEASURE_VERSION, show, stats, slots: null, ...profile };
  }
  if (v.slots.length > MAX_ENTRIES) warn('measure.slots', v.slots.length);
  const slots = [], seen = new Set();
  for (let i = 0; i < Math.min(v.slots.length, MAX_ENTRIES); i++) {
    const e = savedSlot(v.slots[i], `measure.slots.${i}`, warn, isName, seen);
    if (e) { seen.add(e.slot); slots.push(e); }
  }
  slots.sort((a, b) => entryNumber(a.slot) - entryNumber(b.slot));
  return { version: MEASURE_VERSION, show, stats, slots, ...profile };
}

export function measureTableOf(v) {
  if (!isObject(v)) return null;
  const out = {};
  if (typeof v.show === 'boolean') out.show = v.show;
  if (typeof v.stats === 'boolean') out.stats = v.stats;
  return Object.keys(out).length ? out : null;
}

export function createSlotState({ slots: initial, history, onChange }) {
  let slots = initial;
  function set(next, reason) {
    const changed = changedSlots(slots, next);
    slots = next;
    if (changed.length) onChange(changed, reason);
  }
  function commit(next) {
    if (next === slots) return false;
    const before = slots;
    set(next, 'edit');
    history.push({ undo: () => set(before, 'undo'), redo: () => set(next, 'redo') });
    return true;
  }
  return {
    slots: () => slots,
    edit: (name, patch) => commit(editSlot(slots, name, patch)),
    copy: (from, to) => commit(copySlotSetup(slots, from, to)),
    assignSource: (name, source) => commit(assignSlotSource(slots, name, source)),
    remove: (name) => commit(removeSlot(slots, name)),
    clear(slotNames) {
      if (!slotNames.length) return null;
      const before = slots;
      set(clearSources(slots, slotNames), 'clear');
      return before;
    },
    restore(snapshot) { if (snapshot) set(snapshot, 'restore'); },
    replace(next) { set(next, 'load'); },
  };
}
