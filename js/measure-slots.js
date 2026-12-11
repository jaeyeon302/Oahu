// Measure table slots: edits on the shared history, LNB session data and display preset settings.
// js/measure-table.js shows and computes the slots.

export const SCALAR = new Set(['max', 'min', 'peakToPeak', 'mean', 'rms', 'sdev', 'area', 'numPoints', 'first', 'last', 'xMax', 'xMin']);
// The scope's screen abbreviation where available, otherwise the lower-case MAUI mnemonic.
export const MNEMONIC = Object.freeze({
  max: 'max', min: 'min', peakToPeak: 'pkpk', mean: 'mean', rms: 'rms', sdev: 'sdev', area: 'area',
  numPoints: 'npoints', first: 'frst', last: 'last', xMax: 'xmax', xMin: 'xmin', halfPeriod: 'hper', thd: 'thd',
});
export const MAX_COLUMNS = 64;
export const EDIT_PARAMS = Object.freeze([...SCALAR, 'thd']);
export const THD_WINDOWS = Object.freeze(['hann', 'rectangular']);
export const MEASURE_VERSION = 1;
export const WINDOW = Object.freeze({ mode: 'window' });
const MAX_ENTRIES = 4 * MAX_COLUMNS, SLOT = /^P([1-9]\d?)$/, MAX_UNIT_LENGTH = 48;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validParam = (p) => typeof p === 'string' && Object.hasOwn(MNEMONIC, p);

export function slotNumber(name) {
  const n = typeof name === 'string' ? Number(SLOT.exec(name)?.[1]) : NaN;
  return n <= MAX_COLUMNS ? n : NaN;
}

export function kindOf(param, { empty } = {}) {
  if (empty) return 'empty';
  if (SCALAR.has(param)) return 'scalar';
  return param === 'thd' ? 'thd' : 'other';
}

export function emptySlot(slot) {
  return { slot, kind: 'empty', param: null, engine: null, mnemonic: null, guess: false, source: null,
    sources: [], gate: [null, null], range: WINDOW, segment: 'all', thd: null };
}

const editable = (s) => JSON.stringify([s.param, s.source, s.range, s.segment, s.thd]);

export function editSlot(slots, name, patch) {
  const i = slots.findIndex((s) => s.slot === name);
  const next = { ...emptySlot(name), kind: kindOf(patch.param), param: patch.param, mnemonic: MNEMONIC[patch.param],
    source: patch.source, sources: [patch.source], range: patch.range ?? WINDOW, segment: patch.segment ?? 'all',
    thd: patch.param === 'thd' && patch.thd ? { ...patch.thd } : null };
  if (i >= 0 && editable(slots[i]) === editable(next)) return slots;
  const out = slots.slice();
  if (i >= 0) out[i] = next;
  else {
    const before = out.findIndex((s) => slotNumber(s.slot) > slotNumber(name));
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

/** Fill gaps, then append one empty column when every shown column is in use. */
export function columnsOf(slots, max = MAX_COLUMNS) {
  const by = new Map(slots.map((s) => [slotNumber(s.slot), s]));
  let top = 0;
  for (const n of by.keys()) if (n > top) top = n;
  const out = [];
  for (let i = 1; i <= Math.min(top, max); i++) out.push(by.get(i) ?? emptySlot(`P${i}`));
  if (out.length < max && !out.some((c) => c.kind === 'empty')) out.push(emptySlot(`P${out.length + 1}`));
  return out;
}

export const nextFree = (slots, max = MAX_COLUMNS) => columnsOf(slots, max).find((c) => c.kind === 'empty')?.slot ?? null;

export function writtenSources(s) {
  if (s.kind === 'empty') return [];
  return [...new Set([s.source, ...s.sources].filter((w) => typeof w === 'string' && w !== ''))];
}

export function slotsUsing(slots, traceNames, resolve) {
  return slots.filter((s) => writtenSources(s).some((w) => traceNames.includes(resolve(w)))).map((s) => s.slot);
}

export function clearSources(slots, slotNames) {
  return slots.map((s) => slotNames.includes(s.slot) ? { ...s, source: null, sources: [] } : s);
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
  if (s.source != null) out.source = s.source;
  if (s.engine != null) out.engine = s.engine;
  if (s.kind === 'other' && s.sources.length) out.sources = s.sources;
  if (s.guess) out.guess = true;
  if (s.gate.some((v) => v !== null)) out.gate = s.gate;
  if (s.range.mode !== 'window') out.range = s.range;
  if (s.segment !== 'all') out.segment = s.segment;
  if (s.kind === 'thd' && s.thd) out.thd = s.thd;
  return out;
}

export function slotFromEntry(e) {
  if (e.empty || (e.param == null && !e.engine)) return emptySlot(e.slot);
  const param = e.param ?? null, engine = e.engine ?? null, source = e.source ?? null;
  const kind = kindOf(param);
  return { ...emptySlot(e.slot), kind, param, engine, mnemonic: MNEMONIC[param] ?? engine?.toLowerCase() ?? null,
    guess: e.guess === true, source, sources: kind === 'other' ? e.sources ?? [] : source ? [source] : [],
    gate: e.gate ?? [null, null], range: e.range ?? WINDOW, segment: e.segment ?? 'all', thd: e.thd ?? null };
}

export function serializeMeasure({ show, stats, slots }) {
  return { version: MEASURE_VERSION, show, stats, slots: slots.map(entryOf) };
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

function savedSlot(e, path, warn, isName, seen) {
  if (!isObject(e)) { warn(path, e); return null; }
  const { slot, param } = e;
  if (!Number.isFinite(slotNumber(slot)) || seen.has(slot)) { warn(`${path}.slot`, slot); return null; }
  if (e.empty === true) return { slot, empty: true };
  if (param !== null && !validParam(param)) { warn(`${path}.param`, param); return null; }

  const out = { slot, param };
  if (isName(e.source)) out.source = e.source;
  else if (e.source != null) warn(`${path}.source`, e.source);
  const engine = typeof e.engine === 'string' ? e.engine.trim() : '';
  if (engine && engine.length <= 200) out.engine = engine;
  else if (e.engine != null) warn(`${path}.engine`, e.engine);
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
    const { frequency, window = 'hann' } = isObject(e.thd) ? e.thd : {};
    if (Number.isFinite(frequency) && frequency > 0) {
      const valid = THD_WINDOWS.includes(window);
      if (!valid) warn(`${path}.thd.window`, window);
      out.thd = { frequency, window: valid ? window : 'hann' };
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
  if (!Array.isArray(v.slots)) {
    if (v.slots !== null) warn('measure.slots', v.slots);
    return { version: MEASURE_VERSION, show, stats, slots: null };
  }
  if (v.slots.length > MAX_ENTRIES) warn('measure.slots', v.slots.length);
  const slots = [], seen = new Set();
  for (let i = 0; i < Math.min(v.slots.length, MAX_ENTRIES); i++) {
    const e = savedSlot(v.slots[i], `measure.slots.${i}`, warn, isName, seen);
    if (e) { seen.add(e.slot); slots.push(e); }
  }
  slots.sort((a, b) => slotNumber(a.slot) - slotNumber(b.slot));
  return { version: MEASURE_VERSION, show, stats, slots };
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
