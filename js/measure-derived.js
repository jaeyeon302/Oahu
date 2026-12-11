// Header parameters and arithmetic on measure slots, without sample reads.
import { nominalFloat32 } from './trc.js';
import { combineUnits, sameUnits } from './functions.js';
import { CompensatedSum, relativeTo } from './measure.js';

export const HEADER_PARAMS = Object.freeze({ dur: 'dur', dtrig: 'dtrig' });
export const ESTIMATED_PARAMS = Object.freeze(['dtrig']);

// Scaled population moments also handle finite values near the limits of a double.
export function summaryOf(values) {
  const sum = new CompensatedSum();
  let count = 0, scale = 0, reference = 0, mean = 0, m2 = 0, min = Infinity, max = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (count === 0) reference = v;
    if (Math.abs(v) > scale) {
      const ratio = scale / Math.abs(v);
      mean *= ratio;
      m2 *= ratio * ratio;
      sum.scale(ratio);
      scale = Math.abs(v);
    }
    sum.add(scale ? v / scale : 0);
    const x = scale ? relativeTo(v, reference, scale) : 0;
    const d = x - mean;
    mean += d / ++count;
    m2 += d * (x - mean);
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  return count ? { mean: Math.max(-1, Math.min(1, sum.value() / count)) * scale, min, max,
    sdev: count > 1 ? Math.min(1, Math.sqrt(Math.max(0, m2 / count))) * scale : null, count }
    : { mean: null, min: null, max: null, sdev: null, count: 0 };
}

/** Validate the TRIGTIME entries and return a reference to the existing segment table. */
function trustedSegments(h) {
  const count = h?.segmentCount ?? 0, segments = h?.segments;
  if (count < 2 || h.triggerFallback || !segments || segments.length < count) return null;
  let previous = -Infinity;
  for (let s = 0; s < count; s++) {
    const t = segments[s]?.triggerTime;
    if (!Number.isFinite(t) || !(t > previous)) return null;
    previous = t;
  }
  return segments;
}

export function headerSummary(h, param) {
  const fail = (status, vars) => ({ value: null, ...summaryOf([]), status, vars });
  if (param === 'dur') {
    const raw = h?.header?.ACQ_DURATION;
    if (!Number.isFinite(raw) || raw < 0) return fail('header-bad', { field: 'ACQ_DURATION' });
    const value = nominalFloat32(raw);
    return { value, ...summaryOf([value]), status: value === 0 ? 'dur-zero' : 'ok' };
  }
  if (param === 'dtrig') {
    if ((h?.segmentCount ?? 0) < 2) return fail('needs-sequence');
    const segments = trustedSegments(h);
    if (!segments) return fail('trigger-times');
    let value;
    function* intervals() {
      for (let s = 1; s < h.segmentCount; s++) yield (value = segments[s].triggerTime - segments[s - 1].triggerTime);
    }
    const stats = summaryOf(intervals());
    if (stats.count < h.segmentCount - 1) return fail('trigger-times');
    return { value, ...stats, status: 'ok' };
  }
  return fail('failed', { detail: param });
}

export const CALC_OPS = Object.freeze({ add: '+', sub: '−', mul: '×', div: '÷' });
const FN = { add: (x, y) => x + y, sub: (x, y) => x - y, mul: (x, y) => x * y, div: (x, y) => x / y };
const SLOT = /^P[1-9]\d*$/;
export const isCalc = (c) => c != null && typeof c === 'object' && typeof c.op === 'string' && Object.hasOwn(CALC_OPS, c.op)
  && typeof c.a === 'string' && SLOT.test(c.a) && typeof c.b === 'string' && SLOT.test(c.b);
export const calcText = (c) => `${c.a}${CALC_OPS[c.op]}${c.b}`;
const operands = ({ calc }) => [calc.a, calc.b];

export function calcUnit(op, a, b) {
  if (op === 'add' || op === 'sub') {
    let same;
    try { same = sameUnits(a, b); } catch { same = a.trim() === b.trim(); }
    return same ? { unit: a } : { status: 'calc-unit-mismatch', vars: { a, b } };
  }
  const db = [a, b].find((u) => /^\s*dB/i.test(u));
  if (db) return { status: 'unit', vars: { unit: db } };
  try { return { unit: combineUnits(a, b, op === 'div' ? -1 : 1) }; }
  catch { return { unit: !b ? a : op === 'div' ? `${a || '1'}/${b}` : a ? `${a}·${b}` : b }; }
}

/** Topological order and cycles, with an explicit stack for deep chains. */
export function calcOrder(rows) {
  const formulas = new Map(rows.filter((r) => r.kind === 'calc').map((r) => [r.slot, r]));
  const order = [], cycles = new Map(), done = new Set(), active = new Map(), stack = [];
  const push = (slot) => {
    active.set(slot, stack.length);
    stack.push({ slot, deps: operands(formulas.get(slot)), next: 0 });
  };
  for (const slot of formulas.keys()) {
    if (done.has(slot)) continue;
    push(slot);
    while (stack.length) {
      const top = stack.at(-1);
      if (top.next === top.deps.length) {
        active.delete(top.slot);
        done.add(top.slot);
        order.push(top.slot);
        stack.pop();
        continue;
      }
      const dep = top.deps[top.next++];
      if (!formulas.has(dep) || done.has(dep)) continue;
      if (!active.has(dep)) { push(dep); continue; }
      const loop = stack.slice(active.get(dep)).map((frame) => frame.slot);
      const path = [...loop, dep].join(' → ');
      for (const member of loop) if (!cycles.has(member)) cycles.set(member, path);
    }
  }
  // A branch can reach a finished cycle member and still be part of the same loop.
  if (cycles.size) {
    const incoming = new Map([...formulas.keys()].map((slot) => [slot, []]));
    for (const row of formulas.values()) for (const dep of operands(row)) incoming.get(dep)?.push(row.slot);
    const visited = new Set();
    for (let i = order.length - 1; i >= 0; i--) {
      if (visited.has(order[i])) continue;
      const component = [order[i]];
      visited.add(order[i]);
      for (const slot of component) for (const dep of incoming.get(slot)) {
        if (!visited.has(dep)) { visited.add(dep); component.push(dep); }
      }
      if (!component.some((slot) => cycles.has(slot))) continue;
      const members = new Set(component);
      for (const slot of component) {
        if (cycles.has(slot)) continue;
        // Find a return path through this member, even if it was missed by the first walk.
        const queue = [slot], parent = new Map([[slot, null]]);
        let end = null;
        for (const step of queue) {
          for (const dep of operands(formulas.get(step))) {
            if (dep === slot) { end = step; break; }
            if (members.has(dep) && !parent.has(dep)) { parent.set(dep, step); queue.push(dep); }
          }
          if (end !== null) break;
        }
        const loop = [slot];
        for (let step = end; step !== null; step = parent.get(step)) loop.push(step);
        cycles.set(slot, loop.reverse().join(' → '));
      }
    }
  }
  return { order, cycles };
}

/** Check reachability from the proposed formula back to its own slot. */
export function calcWouldCycle(rows, slot, calc) {
  const bySlot = new Map(rows.filter((r) => r.kind === 'calc').map((r) => [r.slot, r]));
  const seen = new Set(), todo = [calc.a, calc.b];
  while (todo.length) {
    const name = todo.pop();
    if (name === slot) return true;
    if (seen.has(name)) continue;
    seen.add(name);
    const row = bySlot.get(name);
    if (row) todo.push(...operands(row));
  }
  return false;
}

/** Shown slots and all defined operands they reach, in slot order. */
export function calcInputs(rows, shown) {
  const bySlot = new Map(rows.filter((r) => r.kind !== 'empty').map((r) => [r.slot, r]));
  const wanted = new Set(shown.map((r) => r.slot)), queue = [...wanted];
  for (const slot of queue) {
    const row = bySlot.get(slot);
    if (row?.kind !== 'calc') continue;
    for (const dep of operands(row)) {
      if (!wanted.has(dep) && bySlot.has(dep)) { wanted.add(dep); queue.push(dep); }
    }
  }
  return rows.filter((r) => r.kind !== 'empty' && wanted.has(r.slot));
}

export function sameAcquisition(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.segmentCount !== b.segmentCount) return false;
  const x = trustedSegments(a), y = trustedSegments(b);
  if (!x || !y) return false;
  for (let s = 0; s < a.segmentCount; s++) if (x[s].triggerTime !== y[s].triggerTime) return false;
  return true;
}

/** A sparse result series in segment order, filling gaps as it is read. */
export function segmentValues(result, param, length, valueOf = (s) => s.measurements?.values?.[param]) {
  return {
    length,
    *[Symbol.iterator]() {
      const parts = (result?.segments ?? [])[Symbol.iterator]();
      let next = parts.next().value;
      for (let i = 0; i < length; i++) {
        while (next?.segment < i) next = parts.next().value;
        if (next?.segment !== i) { yield NaN; continue; }
        yield valueOf(next);
        next = parts.next().value;
      }
    },
  };
}

const none = (status, vars, stale = false) => ({ state: 'none', value: null, status, vars, ...(stale && { stale }) });

function combine(row, a, b, allocate) {
  const { calc } = row, { op } = calc;
  const absent = [a, b].findIndex((v) => !v || (v.state === 'none' && !v.stale) ||
    (v.state === 'ok' && !Number.isFinite(v.value)));
  if (absent !== -1) return none('calc-input', { slot: operands(row)[absent] });
  if (a.state !== 'ok' || b.state !== 'ok') return { state: 'pending' };
  const stale = Boolean(a.stale || b.stale);
  const { unit, status: invalidUnit, vars: unitVars } = calcUnit(op, a.unit, b.unit);
  if (invalidUnit) return none(invalidUnit, unitVars, stale);
  const division = op === 'div', apply = FN[op];
  const zero = { slot: calc.b };
  if (division && b.value === 0) return none('calc-div-zero', zero, stale);
  const value = apply(a.value, b.value);
  if (!Number.isFinite(value)) return none('numeric-overflow', undefined, stale);

  const unpaired = Boolean(a.unpaired || b.unpaired || (a.segments && b.segments &&
    (a.segments.length !== b.segments.length || !sameAcquisition(a.acq, b.acq))));
  const warned = [a, b].findIndex((v) => v.status !== 'ok');
  let status = warned === -1 ? 'ok' : 'calc-input-warning';
  let vars = warned === -1 ? undefined : { slot: operands(row)[warned] };
  let segments = null, stats;
  const length = a.segments?.length ?? b.segments?.length;
  if (unpaired) {
    status = 'calc-unpaired';
    vars = undefined;
    stats = summaryOf([]);
  } else if (length) {
    if (allocate) segments = allocate(length);
    const xs = a.segments?.[Symbol.iterator](), ys = b.segments?.[Symbol.iterator]();
    function* values() {
      for (let i = 0; i < length; i++) {
        const x = xs ? xs.next().value : a.value, y = ys ? ys.next().value : b.value;
        let v = NaN;
        if (Number.isFinite(x) && Number.isFinite(y)) {
          if (division && y === 0) { status = 'calc-div-zero'; vars = zero; }
          else {
            v = apply(x, y);
            if (!Number.isFinite(v) && status !== 'calc-div-zero') { status = 'numeric-overflow'; vars = undefined; }
          }
        }
        if (segments) segments[i] = v;
        yield v;
      }
    }
    stats = summaryOf(values());
  } else stats = summaryOf([value]);
  return { state: 'ok', value, unit, status, vars, segments,
    acq: a.segments ? a.acq : b.acq, stale, unpaired, ...stats };
}

/** Evaluate each formula once. Terminal series can be folded without keeping an array. */
export function evaluateCalcs(rows, operandOf, { allocate = (n) => new Float64Array(n), keepSeries = true, onError } = {}) {
  const { order, cycles } = calcOrder(rows);
  const formulas = new Map(rows.filter((r) => r.kind === 'calc').map((r) => [r.slot, r]));
  const used = new Set();
  if (!keepSeries) for (const row of formulas.values()) if (!cycles.has(row.slot)) {
    for (const dep of operands(row)) used.add(dep);
  }
  const calcs = new Map(), inputs = new Map();
  const get = (slot) => {
    if (calcs.has(slot)) return calcs.get(slot);
    if (!inputs.has(slot)) inputs.set(slot, operandOf(slot));
    return inputs.get(slot);
  };
  for (const [slot, path] of cycles) calcs.set(slot, none('calc-cycle', { path }));
  for (const slot of order) {
    if (cycles.has(slot)) continue;
    const row = formulas.get(slot);
    const keep = keepSeries || used.has(slot);
    try { calcs.set(slot, combine(row, get(row.calc.a), get(row.calc.b), keep ? allocate : null)); }
    catch (error) {
      if (!onError) throw error;
      const { status, vars } = onError(error);
      calcs.set(slot, none(status, vars));
    }
  }
  if (!keepSeries) for (const result of calcs.values()) delete result.segments;
  return calcs;
}
