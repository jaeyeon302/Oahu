// DOM-free compute jobs. The caller supplies source access and owns completed results.
import { BLOCK_SAMPLES, blockPlan, checkAborted, createAbort, readBlocks, windowSampleBounds } from './range-decode.js';
import { createMeasurementAccumulator, thdBytes } from './measure.js';
import { createEdgeAccumulator, createLevelAccumulator, LEVEL_ACCUMULATOR_BYTES,
  sequenceEdgeStatistics, EDGE_SAMPLE_BYTES } from './measure-edges.js';
import { HISTICON_BYTES, createHisticon } from './histicon.js';
import { FC_OPERATORS, commonGrid, dependencyOrder, fftLengthMode, inspectFcDefinition,
  isFftFc, isIndexedFc, isStreamFc, isSweepFc, prepareSweep } from './fc-model.js';
import { createEventSink } from './fc-events.js';
import { EVENT_PARAMS, atLevelOf } from './measure-params.js';
import { MAX_HISTOGRAM_BINS, isHistogramSource } from './histogram-params.js';
import * as fn from './functions.js';
import { FFT_GAP, prepareSpectrum, spectrumWorkspace } from './fft.js';
import { createEresStream } from './eres.js';
import { correlationGrid, correlationPlan, correlatorSteps } from './correlate.js';
import { BUDGET_KEY, budgetError } from './compute-budget.js';

const MiB = 2 ** 20;
const DEFAULT_BUDGET = 512 * MiB;
export { BUDGET_KEY };
export const EDGE_CAP_KEY = 'compute.edge-cap';
export const BIN_CAP_KEY = 'compute.too-many-bins';
export const keysFor = (format) => format === 'complex' ? ['real', 'imaginary']
  : format === 'envelope' ? ['low', 'high'] : ['values'];
const index = (n) => Number.isSafeInteger(n) && n >= 0;
const step = (n) => Number.isFinite(n) && n > 0;
const timeAt = (part, dt, i) => part.t0 + i * dt;
const fail = (key, vars = {}) => Object.assign(new Error(key), { key, vars });

export function boundary(part, dt, time, after = false) {
  let lo = 0;
  let hi = part.count;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const at = timeAt(part, dt, mid);
    if (at < time || (after && at === time)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function trim(part, dt, first, count) {
  return { ...part, first: part.first + first, t0: timeAt(part, dt, first), count };
}

function trcSource({ source, entry, header: h }) {
  const segments = [];
  for (let s = 0; s < h.segmentCount; s++) {
    const part = { first: s * h.pointsPerSegment, base: s * h.pointsPerSegment, count: h.pointsPerSegment,
      t0: h.segmentCount > 1 ? (h.segments[s]?.triggerOffset ?? h.t0) : h.t0,
      triggerTime: h.segments[s]?.triggerTime };
    const valid = blockPlan(h, { segment: s, block: Math.max(1, part.count) })[Symbol.iterator]().next().value;
    segments.push({ ...part, first: valid?.first ?? part.first, count: valid?.count ?? 0 });
  }
  return {
    ...h, segments,
    read: trcSampleReader(source, entry, h),
  };
}

export function trcSampleReader(source, entry, header) {
  return async (first, count, { signal } = {}) => {
    let result;
    await readBlocks(source, entry, header, blockPlan(header, { first, count, block: count }),
      (block) => { result = block; }, { signal });
    return result;
  };
}

function sourceView(raw, range = {}) {
  const input = raw?.source && raw.entry && raw.header ? trcSource(raw) : raw;
  if (!input || typeof input.read !== 'function' || !index(input.count) || !step(input.dt)) {
    throw fail('compute.source');
  }
  const { dt, count, hUnit = 's', vUnit = '', format = 'real' } = input;
  const { first = 0, count: length, segment } = range;
  if (!index(first) || (length !== undefined && (!index(length) || !index(first + length)))) {
    throw fail('compute.range');
  }
  let next = 0;
  let parts = input.segments?.length ? input.segments.map((part, i) => {
    const start = part.first ?? next;
    const n = part.count ?? count / input.segments.length;
    next = start + n;
    return { first: start, base: part.base ?? start, count: n, index: i,
      t0: part.t0 ?? part.triggerOffset ?? input.t0, triggerTime: part.triggerTime,
      origin: part.origin, originIndex: part.index, sequence: part.sequence };
  }) : [{ first: 0, count, t0: input.t0 ?? 0, base: 0, index: 0 }];
  if (segment != null) {
    if (!index(segment) || !parts[segment]) throw fail('compute.range');
    parts = [parts[segment]];
  }
  const start = (segment == null ? 0 : parts[0].base) + first;
  const end = length === undefined ? count : start + length;
  if (!index(start) || !index(end)) throw fail('compute.range');
  parts = parts.map((part) => {
    if (!index(part.first) || !index(part.count) || part.first + part.count > count ||
        (part.count && !Number.isFinite(part.t0))) throw fail('compute.source-grid');
    const lo = Math.min(part.count, Math.max(0, start - part.first));
    const hi = Math.min(part.count, end - part.first);
    const selected = trim(part, dt, lo, Math.max(0, hi - lo));
    selected.t0 = timeAt(part, dt, selected.first - part.base);
    return selected;
  });
  // Keep empty segments for explicit selection and pairing. The model packs nonempty output.
  let total = 0;
  const segments = parts.map(({ t0, count, triggerTime, origin, originIndex, sequence }) => {
    const first = total;
    total += count;
    return { t0, count, first, triggerTime, origin, index: originIndex, sequence };
  });
  const otherAxis = input.domain === 'other' || isHistogramSource({ header: input });
  return { input, parts, dt, hUnit, vUnit, format,
    meta: { count: total, dt, hUnit, vUnit, format, segments, ...(otherAxis && { domain: 'other' }) } };
}

export async function pull(view, part, first, count, context) {
  checkAborted(context.signal);
  const raw = await view.input.read(part.first + first, count, context);
  checkAborted(context.signal);
  const data = floatArray(raw) ? { values: raw } : raw;
  for (const key of keysFor(view.format)) {
    if (!floatArray(data?.[key]) || data[key].length !== count) {
      throw fail('compute.short-read', { first: part.first + first, count });
    }
  }
  return data;
}

function floatArray(values) {
  return values instanceof Float64Array || values instanceof Float32Array;
}

function graph(definition, definitions) {
  const recipes = new Map();
  const supplied = definitions instanceof Map ? definitions.values()
    : Array.isArray(definitions) ? definitions : Object.values(definitions ?? {});
  for (const recipe of supplied) recipes.set(recipe.name, recipe);
  recipes.set(definition.name, definition);
  // Check the requested branch, including a cycle with no leaf source.
  const required = new Map();
  const pending = [definition];
  while (pending.length) {
    const recipe = pending.pop();
    if (required.has(recipe.name)) continue;
    required.set(recipe.name, recipe);
    for (const name of recipe.sources ?? []) {
      if (recipes.has(name)) pending.push(recipes.get(name));
    }
  }
  const ordered = dependencyOrder(required);
  if (ordered.length !== required.size) throw fail('fc.cycle', { name: definition.name });
  return { recipes, ordered };
}

export async function prepare(job, context, readSource) {
  const { spec } = job;
  const open = async (name, range, dependencies) => {
    checkAborted(context.signal);
    const raw = await readSource(name, { ...context, range,
      definition: dependencies?.recipes.get(name), dependencyOrder: dependencies?.ordered });
    checkAborted(context.signal);
    return sourceView(raw, range);
  };
  if (job.kind === 'measure') {
    const view = await open(spec.source, spec.range);
    if (view.format !== 'real') throw fail('compute.source-format');
    return { views: [view] };
  }

  const definition = spec.definition;
  if (!Array.isArray(definition?.sources) || !Object.hasOwn(FC_OPERATORS, definition.op)) {
    throw fail('fc.definition');
  }
  const operator = FC_OPERATORS[definition.op];
  if (definition.sources.length !== operator.arity) {
    throw fail('fc.arity', { name: definition.name, expected: operator.arity });
  }
  const dependencies = graph(definition, spec.definitions);
  const ranges = isFftFc(definition.op) ? undefined : spec.ranges;
  const views = [];
  for (const [i, name] of definition.sources.entries()) {
    views.push(await open(name, ranges?.[i], dependencies));
  }
  // Distinct gates on the same trace still need their own metadata.
  const aliases = definition.sources.map((name, i) =>
    i && name === definition.sources[0] && (ranges?.[0] || ranges?.[1])
      ? (name === 'Source2' ? 'Source1' : 'Source2') : name);
  const recipe = { ...definition, sources: aliases };
  const distinctGates = aliases.some((name, i) => name !== definition.sources[i]);
  const traces = new Map(aliases.map((name, i) => {
    const { meta, parts } = views[i];
    const segments = distinctGates ? meta.segments.map((part, j) =>
      ({ ...part, triggerTime: parts[j].index })) : meta.segments;
    return [name, { ...meta, segments }];
  }));
  const { meta, errors } = inspectFcDefinition(recipe, { traces }, { provenance: context.fcProvenance });
  if (!meta) throw fail(errors[0].key, errors[0].vars);
  const settings = Object.fromEntries(Object.entries(operator.params)
    .map(([key, { default: value }]) => [key, definition.params?.[key] ?? value]));
  if (isFftFc(definition.op)) settings.lengthMode = fftLengthMode(definition.params);
  const format = operator.format === 'source' ? views[0].format : operator.format;
  return { views, definition, operator, settings, format, meta };
}

function eventReservation(pool, reserve, limit = Infinity, crossingJob = false) {
  let used = 0;
  let reserved = 0;
  return (bytes) => {
    used += bytes;
    if (used > limit) throw crossingJob ? fail(EDGE_CAP_KEY) : budgetError(used, limit);
    if (used <= reserved) return;
    const available = pool.available;
    const minimum = used - reserved;
    if (minimum > available) throw budgetError(minimum, available);
    const growth = Math.max(minimum, Math.min(64 * 1024, limit - reserved, available));
    reserve(growth);
    reserved += growth;
  };
}

// A Worker cannot borrow synchronously from the TraceStore on the main thread. Borrow ahead of
// the edge samples that can create events, then stop at a sample boundary to extend the grant.
function workerEventReservation(reserve, limit = Infinity, crossingJob = false) {
  let used = 0;
  let granted = 0;
  const room = () => granted - used;
  return {
    async refill() {
      if (room() >= EDGE_SAMPLE_BYTES || granted >= limit) return;
      granted += await reserve(Math.min(64 * 1024, limit - granted), true);
    },
    room,
    add(bytes) {
      if (used + bytes > limit) throw crossingJob ? fail(EDGE_CAP_KEY) : budgetError(used + bytes, limit);
      if (bytes > room()) throw budgetError(bytes, room());
      used += bytes;
    },
  };
}

// Parameters measured once per segment (gate-wide); event parameters reach `observe` per event.
const GATE_PARAMS = ['base', 'top', 'amplitude', 'overshootPlus', 'overshootMinus', 'delay', 'timeAtLevel',
  'edgeAtLevel', 'cycles'];
// Histicon names: 12 scalar values, 23 edge parameters, and the HDO cycle RMS/Sdev.
const HISTICON_NAMES = 37;

function pushScalar(stats, { values, codes, clipped }, rails) {
  const flagged = clipped === true || clipped?.some?.(Boolean) || (rails &&
    (codes ?? values).some((value) => value <= rails.min || value >= rails.max));
  stats.push(values, { clipped: Boolean(flagged) });
}

async function* measure(spec, view, block, context, account) {
  const results = [];
  const useEdges = spec.edges !== false;
  const retainEvents = spec.edges?.retainEvents ?? (spec.edgeBytes !== undefined);
  const cycleLimit = useEdges ? spec.cyclic ?? 0 : 0;
  const histicons = spec.histicons ? new Map() : null;
  const observe = histicons && ((name, value) => {
    let h = histicons.get(name);
    if (!h) histicons.set(name, h = createHisticon());
    h.add(value);
  });
  let done = 0;
  let total = view.meta.count * (useEdges ? 2 : 1);
  for (const part of view.parts) {
    const axis = { t0: part.t0, dt: view.dt };
    if (!part.count) continue;
    const stats = createMeasurementAccumulator({ step: axis.dt, origin: axis.t0,
      thd: spec.thd ? { ...spec.thd, sampleCount: part.count } : null });
    const levels = useEdges ? createLevelAccumulator(spec.levels) : null;
    const bins = spec.histogram ? new Float64Array(part.count) : null;
    for (let first = 0; first < part.count; first += block) {
      const count = Math.min(block, part.count - first);
      const data = await pull(view, part, first, count, context);
      const { values, codes, clipped } = data;
      bins?.set(values, first);
      pushScalar(stats, data, spec.levels?.clipRange);
      levels?.push(values, { codes, clipped });
      done += count;
      yield { phase: 'levels', done, total };
    }
    const levelResult = levels?.result() ?? null;
    const measurements = stats.result();
    let edges = null;
    let cyclic = null;
    if (levelResult) {
      const accumulator = createEdgeAccumulator(levelResult, { ...spec.edges, ...axis, retainEvents,
        account: account.add ?? account, cycleLimit, observe });
      for (let first = 0; first < part.count; first += block) {
        const count = Math.min(block, part.count - first);
        const data = await pull(view, part, first, count, context);
        if ((retainEvents || spec.edges?.retainCrossings) && account.refill) {
          for (let at = 0; at < count;) {
            await account.refill();
            checkAborted(context.signal);
            // A small final grant can still cover sparse events. The account checks each event.
            const stop = account.room() >= EDGE_SAMPLE_BYTES ? () => account.room() < EDGE_SAMPLE_BYTES : null;
            at = accumulator.push(data.values, data, at, stop);
          }
        } else {
          accumulator.push(data.values, data);
        }
        done += count;
        yield { phase: 'edges', done, total };
      }
      edges = accumulator.result();
      // HDO RMS/Sdev: one more pass over the samples of up to cycleLimit whole cycles (HDO p. 52).
      const span = edges.cycleSpan;
      const start = span ? Math.ceil(span.start) : 0;
      const end = span ? Math.min(part.count, Math.ceil(span.end)) : 0;
      if (end > start) {
        const cycleStats = createMeasurementAccumulator({ step: axis.dt, origin: axis.t0 + start * axis.dt });
        total += end - start;
        for (let first = start; first < end; first += block) {
          const count = Math.min(block, end - first);
          const data = await pull(view, part, first, count, context);
          pushScalar(cycleStats, data, spec.levels?.clipRange);
          done += count;
          yield { phase: 'cycles', done, total };
        }
        cyclic = { cycles: span.count, first: start, count: end - start, measurements: cycleStats.result() };
      }
    }
    if (observe) {
      for (const [name, value] of Object.entries(measurements.values)) if (name !== 'thd') observe(name, value);
      if (edges) for (const name of GATE_PARAMS) observe(name, edges.parameters[name].value);
      if (cycleLimit) {
        const values = (cyclic?.measurements ?? measurements).values;
        observe('cyclicRms', values.rms);
        observe('cyclicSdev', values.sdev);
      }
    }
    results.push({ segment: part.index, first: part.first, measurements, levels: levelResult, edges,
      ...(cycleLimit && { cyclic }), ...(bins && { histogram: { counts: bins, x0: part.t0, width: view.dt } }) });
  }
  return { segments: results, ...(useEdges && results.length > 1 && { parameters: sequenceEdgeStatistics(results) }),
    ...(histicons && { histicons: Object.fromEntries([...histicons].map(([name, h]) => [name, h.result()])) }) };
}

export function overlap(view, part, others) {
  const { count, from } = commonGrid(part, view.dt, others.map(([, p]) => p), others[0]?.[0].dt ?? view.dt);
  return { ...trim(part, view.dt, from, count), grid: part, from };
}

export function pairs(views, settings) {
  const [left, right] = views;
  if (settings.source1Segment != null || settings.source2Segment != null) {
    return [[left.parts[settings.source1Segment ?? 0], right.parts[settings.source2Segment ?? 0]]];
  }
  return left.parts.map((part, i) => [part, right.parts[i]]);
}

// Read at most one right-hand tile plus its interpolation neighbour at a time, even when
// the second trace is sampled much faster than the first.
export async function* alignRight(view, part, first, count, other, target, block, context) {
  first += part.from ?? 0;
  part = part.grid ?? part;
  const right = new Float64Array(count);
  const last = boundary(target, other.dt, timeAt(part, view.dt, first + count - 1));
  const readSize = Math.min(block, count) + 1;
  for (let at = 0; at < count;) {
    const t = timeAt(part, view.dt, first + at);
    const start = boundary(target, other.dt, t, true) - 1;
    const stop = Math.min(last + 1, start + readSize);
    const { values } = await pull(other, target, start, stop - start, context);
    const end = Math.min(count, boundary(part, view.dt, timeAt(target, other.dt, stop - 1), true) - first);
    if (end <= at) throw fail('compute.alignment');
    let j = start;
    for (; at < end; at++) {
      const time = timeAt(part, view.dt, first + at);
      while (j + 1 < stop && timeAt(target, other.dt, j + 1) <= time) j++;
      const lo = timeAt(target, other.dt, j);
      const a = values[j - start];
      right[at] = time === lo ? (Number.isFinite(a) ? a : NaN)
        : fn.linear(a, values[j + 1 - start], (time - lo) / (timeAt(target, other.dt, j + 1) - lo));
    }
    yield;
  }
  return right;
}

function streamOperator(op, settings, dt) {
  if (op === 'eres') return createEresStream(settings.bits, settings.model).push;
  if (op === 'fir' || op === 'iir') {
    const sections = settings.sections?.length ? settings.sections : [settings];
    const states = new Array(sections.length).fill(null);
    return (samples) => {
      for (const [i, section] of sections.entries()) {
        const next = fn.filterChunk(samples, section, states[i]);
        states[i] = next.state;
        samples = next.values;
      }
      return samples;
    };
  }
  if (op !== 'derivative' && op !== 'integral') return null;
  let state = null;
  return (samples) => {
    const next = op === 'derivative' ? fn.derivativeChunk(samples, dt, state)
      : fn.integralChunk(samples, dt, settings, state);
    state = next.state;
    return next.values;
  };
}

export function fcBlockSize(op, settings, block) {
  if (isStreamFc(op) || isFftFc(op) || isIndexedFc(op)) block = Math.min(block, BLOCK_SAMPLES);
  if (op !== 'fir' && op !== 'iir') return block;
  const sections = settings.sections?.length ? settings.sections : [settings];
  const width = sections.reduce((sum, { a, b }) => sum + Math.max(a?.length ?? 0, b.length), 0);
  return Math.min(block, Math.max(1, Math.floor(BLOCK_SAMPLES / width)));
}

export async function interpolate(view, part, method, factor, first, count, context) {
  if (!count) return new Float64Array(0);
  const options = { method, factor, first, end: first + count };
  const { first: offset, end } = fn.interpolationInputRange(part.count, options);
  const { values: samples } = await pull(view, part, offset, end - offset, context);
  return fn.interpolateBlock({ samples, offset, length: part.count }, options);
}

async function* segmentFc(prepared, block, context) {
  const { definition: { op }, settings: p, views } = prepared;
  const [view, other] = views;
  const selected = op === 'segment' ? [view.parts[p.index]] : view.parts;
  const groups = other ? pairs(views, p) : selected.map((part) => [part]);
  for (const [input, target] of groups) {
    const part = target ? overlap(view, input, [[other, target]]) : input;
    const start = op === 'integral' && p.start != null ? boundary(part, view.dt, p.start) : 0;
    if (start === part.count) continue;
    const stream = streamOperator(op, p, view.dt);
    if (op === 'interpolate' || op === 'sinx') {
      const factor = op === 'sinx' ? 10 : p.factor;
      const method = op === 'sinx' ? 'sinx' : p.method;
      const total = (part.count - 1) * factor + 1;
      for (let first = 0; first < total; first += block) {
        const values = await interpolate(view, part, method, factor, first, Math.min(block, total - first), context);
        yield { data: { values } };
      }
      continue;
    }
    for (let first = start; first < part.count; first += block) {
      const data = await pull(view, part, first, Math.min(block, part.count - first), context);
      let output;
      if (stream) output = { values: stream(data.values) };
      else if (op === 'zoom' || op === 'deskew' || op === 'segment') {
        output = Object.fromEntries(keysFor(view.format).map((key) => [key, Float64Array.from(data[key])]));
      } else if (op === 'spack') output = { values: fn.complexMagnitude(data.real, data.imaginary) };
      else if (op === 'sparse') {
        output = fn.sparseChunk({ samples: data.values, first, t0: part.t0,
          dt: view.dt, hUnit: view.hUnit }, p.factor, p.phase);
      } else {
        const right = target ? yield* alignRight(view, part, first, data.values.length, other, target, block, context) : null;
        output = op === 'phaseShift' ? fn.phaseShift(data.values, right, p.degrees)
          : { values: fn.pointwise(op, data.values, right, p) };
      }
      yield { data: output };
    }
  }
}

export async function* sweepBlock({ definition: { op }, views: [view], settings },
  { part, used }, first, count, block, context) {
  const fold = op === 'average' ? fn.averageSweep : fn.extremaSweep;
  let state = fold((await pull(view, part, first, count, context)).values, settings);
  yield;
  for (let i = 1; i < used; i++) {
    const samples = yield* alignRight(view, part, first, count, view, view.parts[i], block, context);
    state = fold(samples, settings, state);
    yield;
  }
  return op === 'floor' ? { values: state.low } : op === 'roof' ? { values: state.high }
    : op === 'envelope' ? { low: state.low, high: state.high } : { values: state.values };
}

async function* sweepFc(prepared, block, context) {
  const { views: [view], settings } = prepared;
  const sweep = prepareSweep(view.parts, view.dt, settings);
  const { part } = sweep;
  for (let first = 0; first < part.count; first += block) {
    const count = Math.min(block, part.count - first);
    yield { data: yield* sweepBlock(prepared, sweep, first, count, block, context) };
  }
}

async function* emitTiles(data, block) {
  const entries = Object.entries(data);
  const count = entries[0][1].length;
  for (let first = 0; first < count; first += block) {
    yield { data: Object.fromEntries(entries.map(([key, values]) =>
      [key, values.subarray(first, first + block)])) };
  }
}

function eventGate(part, dt, settings) {
  if (settings.tStart === null) return part;
  const [lo, hi] = windowSampleBounds(part.t0, dt, settings);
  const first = Math.max(0, Math.min(part.count, lo));
  return trim(part, dt, first, Math.max(0, Math.min(part.count, hi) - first));
}

async function* sampleHistogram({ views: [view], settings: p }, block, context) {
  const settings = { ...p, maxEvents: p.maxEvents ?? Infinity };
  let bins = fn.histogramChunk([], settings);
  for (const sourcePart of view.parts) {
    const part = eventGate(sourcePart, view.dt, p);
    for (let first = 0; first < part.count && bins.events < settings.maxEvents; first += block) {
      const { values } = await pull(view, part, first, Math.min(block, part.count - first), context);
      bins = fn.histogramChunk(values, settings, bins, { reuse: true });
      yield;
    }
  }
  yield* emitTiles({ values: bins.values }, block);
}

async function* eventReducer({ definition: { op }, views: [view], settings: p, meta }, block, context) {
  const { kind } = EVENT_PARAMS[p.param], sink = createEventSink(op, p, meta);
  const edges = kind !== 'scalar' && { profile: p.profile, aggregation: 'mean', atLevel: atLevelOf(p.param, p),
    retainEvents: false, retainCrossings: false,
    onEvent: kind === 'event' ? (name, value, start) => { if (name === p.param) sink.event(value, start); } : null };
  let outputPart = 0;
  for (const part of view.parts) {
    if (!part.count) continue;
    sink.segment(outputPart++);
    const gated = eventGate(part, view.dt, p);
    if (!gated.count) continue;
    const { segments: [seg] } = yield* measure({ edges }, { ...view, parts: [gated], meta: { count: gated.count } },
      block, context, () => {});
    if (kind === 'scalar') sink.event(seg.measurements.values[p.param], gated.t0);
    else if (kind === 'gate') sink.event(seg.edges.parameters[p.param].value, gated.t0);
  }
  const { values, info } = sink.result();
  yield { info };
  yield* emitTiles({ values }, block);
}

async function* fftFc({ definition: { op }, views: [view], settings: p, meta }, block, context,
  { first = 0, end = meta.count } = {}) {
  const sweeps = op === 'fft' ? 1 : p.sweeps ?? view.parts.length;
  const average = op === 'fftAverage' ? new Float64Array(end - first) : null;
  const { used, length } = meta.fft;
  const workspace = spectrumWorkspace(used, view.dt, { ...p, length, lengthMode: 'exact', unit: view.vUnit });
  // Input, transform, and accumulation each have a share of the progress per sweep.
  const total = 3 * sweeps + 1;
  for (let sweep = 0; sweep < sweeps; sweep++) {
    const part = view.parts[op === 'fft' ? p.segment : sweep];
    const read = async (first, count) => (await pull(view, part, first, count, context)).values;
    try {
      for await (const { phase, fraction } of prepareSpectrum(workspace, read, { ...context, block })) {
        yield { phase, done: 3 * sweep + (phase === 'input' ? 0 : 1) + fraction, total };
      }
    } catch (error) {
      if (error instanceof RangeError && error.message === FFT_GAP) {
        throw fail('fc.fft-gap', { segment: part.index + 1 });
      }
      throw error;
    }
    if (!average) break;
    const weight = 1 / (sweep + 1);
    for (let at = first; at < end; at += block) {
      checkAborted(context.signal);
      const stop = Math.min(end, at + block);
      const values = workspace.readBins(at, stop);
      for (let i = 0; i < values.length; i++) {
        const index = at - first + i;
        average[index] = sweep ? fn.linear(average[index], values[i], weight) : values[i];
      }
      yield { phase: 'transform', done: 3 * sweep + 2 + (stop - first) / (end - first), total };
    }
  }
  for (let at = first; at < end; at += block) {
    checkAborted(context.signal);
    const stop = Math.min(end, at + block);
    yield { phase: 'output', done: 3 * sweeps + (stop - first) / (end - first), total,
      data: { values: average ? average.subarray(at - first, stop - first) : workspace.readBins(at, stop) } };
  }
}

export function correlationParts({ views, settings, meta }) {
  const [view, other] = views;
  let first = 0;
  const result = [];
  for (const [input, target] of pairs(views, settings)) {
    const part = overlap(view, input, [[other, target]]);
    if (!part.count) continue;
    const grid = correlationGrid(part.count, settings);
    if (!grid.count) continue;
    const { count } = grid;
    result.push({ part, target, first, count, grid });
    first += count;
  }
  if (first !== meta.count) throw fail('compute.output-grid');
  return result;
}

// FFT checkpoints yield fractions internally. Correlation publishes only complete data blocks.
function* correlationCheckpoints(steps) {
  try {
    for (;;) {
      const { done, value } = steps.next();
      if (done) return value;
      yield;
    }
  } finally {
    steps.return();
  }
}

export async function* correlateRange({ views, settings }, parts, first, end, block, context) {
  if (first >= end) return;
  const [view, other] = views;
  for (const { part, target, first: offset, count, grid } of parts) {
    if (offset >= end) break;
    if (offset + count <= first) continue;
    const lo = Math.max(0, first - offset);
    const hi = Math.min(count, end - offset);
    const { length, start, templateStart } = grid;
    const { blockLags } = correlationPlan(length, count);
    const from = Math.floor(lo / blockLags) * blockLags;
    const through = Math.min(count, Math.ceil(hi / blockLags) * blockLags);
    checkAborted(context.signal);
    const template = new Float64Array(length);
    for (let at = 0; at < length; at += block) {
      const { values } = await pull(view, part, templateStart + at, Math.min(block, length - at), context);
      template.set(values, at);
      yield;
    }
    const engine = yield* correlationCheckpoints(correlatorSteps(template, { lags: count, from, normalize: settings.normalize }));
    let read = from;
    for (let at = from; at < through; at += blockLags) {
      const stop = Math.min(count, at + blockLags) + (length - 1);
      while (read < stop) {
        const size = Math.min(block, stop - read);
        const samples = yield* alignRight(view, part, start + read, size, other, target, block, context);
        const values = yield* correlationCheckpoints(engine.push(samples));
        checkAborted(context.signal);
        if (values.length) {
          const begin = Math.max(lo, at);
          yield { first: offset + begin,
            data: { values: values.subarray(begin - at, Math.min(hi - at, values.length)) } };
        }
        read += size;
      }
    }
    if (through === count) engine.finish();
  }
}

export function runFc(prepared, block, context, bins) {
  const op = prepared.definition.op;
  block = fcBlockSize(op, prepared.settings, block);
  if (isFftFc(op)) return fftFc(prepared, block, context, bins);
  if (op === 'correlate') {
    const { first = 0, end = prepared.meta.count } = bins ?? {};
    return correlateRange(prepared, correlationParts(prepared), first, end, block, context);
  }
  if (isSweepFc(op)) return sweepFc(prepared, block, context);
  if (op === 'histogram' && prepared.settings.mode === 'samples') return sampleHistogram(prepared, block, context);
  if (['histogram', 'track', 'trend'].includes(op)) return eventReducer(prepared, block, context);
  return segmentFc(prepared, block, context);
}

export function fftWorkBytes(meta, op, block, bins = meta.count) {
  return meta.fft.bytes + 4096 + 48 * (Math.min(block, Math.max(meta.fft.used, bins)) + 17)
    + (op === 'fftAverage' ? 8 * bins : 0);
}

export function reservation(job, prepared, block, stream, bins = prepared.meta?.count) {
  const { views: [view], settings: p } = prepared;
  // Byte read, raw codes, physical values and clipping flags, plus kernel state and results.
  const maxCount = Math.min(block, view.meta.count);
  if (job.kind === 'measure') {
    const bins = job.spec.histogram ? view.meta.count : 0;
    if (bins > MAX_HISTOGRAM_BINS) throw fail(BIN_CAP_KEY);
    const resultBytes = job.spec.edges === false ? 1024 : 8192;
    const levelBytes = job.spec.edges === false ? 0 : LEVEL_ACCUMULATOR_BYTES;
    const thd = job.spec.thd;
    const fitBytes = thd ? view.parts.reduce((max, { count }) =>
      Math.max(max, thdBytes(count, thd.frequency, view.dt)), 0) : 0;
    const cycleBytes = job.spec.cyclic ? 1024 * view.parts.length : 0;
    const histiconBytes = job.spec.histicons ? HISTICON_BYTES * HISTICON_NAMES : 0;
    return 12 * maxCount + 65536 + resultBytes * view.parts.length + levelBytes + fitBytes + cycleBytes + histiconBytes + 8 * bins;
  }

  const { definition: { op }, meta, format } = prepared;
  const width = keysFor(format).length * 8;
  let bytes = (stream ? 0 : meta.count * width + (Math.ceil(meta.count / block) + meta.segments.length) * 512) + 4096;
  if (meta.fft) return bytes - 4096 + fftWorkBytes(meta, op, block, bins);
  bytes += (prepared.views.length > 1 || isSweepFc(op) || op === 'correlate' ? 96 : 48)
    * (Math.min(block, Math.max(view.meta.count, meta.count)) + 17);
  if (op === 'correlate') {
    let max = 0;
    for (const { grid: { length, count } } of correlationParts(prepared)) {
      const plan = correlationPlan(length, count);
      max = Math.max(max, plan.bytes + 8 * (length + Math.min(count, plan.blockLags)));
    }
    bytes += max;
  }
  if (op === 'histogram') bytes += 16 * p.bins;
  if (op === 'histogram' && p.mode === 'measurement') bytes += 4096 * 8;
  if (op === 'track') bytes += 8 * meta.count;
  if (op === 'trend') bytes += 16 * p.values;
  if (op === 'trend' || op === 'track' || (op === 'histogram' && p.mode === 'measurement')) {
    bytes += LEVEL_ACCUMULATOR_BYTES + 12 * maxCount + 65536 + 8192;
  }
  if (op === 'fir' || op === 'iir') {
    for (const section of p.sections?.length ? p.sections : [p]) {
      bytes += 48 * Math.max(section.b.length, section.a?.length ?? 0);
    }
  }
  return bytes;
}

async function* fcJob(prepared, block, context) {
  const { meta, format, definition } = prepared;
  const fields = keysFor(format);
  const parts = meta.segments.length ? meta.segments : [{ first: 0, count: meta.count }];
  let segment = 0;
  let first = 0;
  let position = 0;
  let output, info;
  let done = 0;
  let blockIndex = 0;
  for await (const update of runFc(prepared, block, context)) {
    if (!update?.data) {
      if (update?.info) info = update.info;
      yield update;
      continue;
    }
    const n = update.data[fields[0]].length;
    let published = false;
    for (let at = 0; at < n;) {
      const part = parts[segment];
      if (!part || part.count === first) throw fail('compute.output-grid', { name: definition.name });
      output ??= Object.fromEntries(fields.map((key) => [key, new Float64Array(Math.min(block, part.count - first))]));
      const size = output[fields[0]].length;
      const take = Math.min(n - at, size - position);
      for (const key of fields) output[key].set(update.data[key].subarray(at, at + take), position);
      position += take;
      at += take;
      if (position < size) continue;
      done += size;
      const progress = meta.fft ? { done: update.total - 1 + done / meta.count, total: update.total }
        : { done, total: meta.count };
      yield { phase: 'output', ...progress,
        block: { index: blockIndex++, first: part.first + first, segment, ...output } };
      published = true;
      first += size;
      position = 0;
      output = null;
      if (first === part.count) {
        segment++;
        first = 0;
      }
    }
    // Stateful operators can consume a full input block before any output is ready.
    if (!published) yield;
  }
  if (done !== meta.count) throw fail('compute.output-grid', { name: definition.name });
  return { ...meta, format, name: definition.name, ...(info && { info }) };
}

/** Expose a retained Fc result as an indexed source for readSource. */
export function sourceFromResult(result) {
  const { blocks, format } = result;
  if (!blocks) throw new TypeError('Expected retained Fc blocks');
  return {
    ...result,
    read(first, count) {
      if (!index(first) || !index(count) || first + count > result.count) throw fail('compute.range');
      let lo = 0;
      let hi = blocks.length;
      while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (blocks[mid].first <= first) lo = mid + 1;
        else hi = mid;
      }
      const keys = keysFor(format);
      const output = Object.fromEntries(keys.map((key) => [key, new Float64Array(count)]));
      for (let i = Math.max(0, lo - 1), written = 0; written < count; i++) {
        const from = blocks[i];
        const start = first + written - from.first;
        const n = Math.min(count - written, from[keys[0]].length - start);
        for (const key of keys) output[key].set(from[key].subarray(start, start + n), written);
        written += n;
      }
      return output;
    },
  };
}

/** A synchronous shared reservation pool. Tokens can only be released by their owner pool. */
export function createBudget(limit = DEFAULT_BUDGET) {
  if (!index(limit)) throw new RangeError('Invalid compute budget');
  const reserved = new Map();
  let used = 0;
  return {
    get available() { return limit - used; },
    reserve(bytes) {
      if (!index(bytes) || bytes > limit - used) throw budgetError(bytes, limit - used);
      const token = {};
      reserved.set(token, bytes);
      used += bytes;
      return token;
    },
    release(token) {
      if (!reserved.has(token)) return false;
      used -= reserved.get(token);
      reserved.delete(token);
      return true;
    },
  };
}

/**
 * readSource(name, context) resolves source metadata and a random-access read(first,count,context)
 * method. It can also return {source,entry,header} for TRC. Ranges use stored sample indices;
 * a segment in the range makes first relative to that segment. Reads return float arrays or
 * objects with values, optional codes/clipped, or the two channels of a complex/envelope source.
 *
 * Measure spec: {source, range?, thd?, levels?, edges?: options | false, edgeBytes?}.
 * Set edges.retainCrossings for two-source measurements and retainEvents for metric event lists.
 * An explicit edgeBytes also requests event retention and limits its memory.
 * Fc spec: {definition, definitions?, ranges?}. definitions lists known dependency recipes.
 * A cache miss can submit a dependency during readSource, before its consumer reserves memory.
 *
 * onProgress gets {id,generation,phase,done,total}. An optional submit(job,{onBlock}) sink
 * receives Fc blocks with id/generation and backpressure. Otherwise Fc results retain blocks.
 * Completed results belong to the caller, which can use pool tokens for its cache lifetime.
 */
export function createRunner({ readSource, budget = DEFAULT_BUDGET, block = BLOCK_SAMPLES,
  concurrency = 2, onProgress, workerBudget } = {}) {
  if (typeof readSource !== 'function' || !index(block) || !block || !index(concurrency) || !concurrency) {
    throw new TypeError('Invalid compute runner options');
  }
  const pool = typeof budget === 'number' ? createBudget(budget) : budget;
  const jobs = new Map();
  const ready = [];
  let active = 0;
  let scheduled = false;
  let latest = -1;
  let retired = -1;

  function schedule() {
    if (scheduled || !ready.length || active >= concurrency) return;
    scheduled = true;
    // A macrotask gives the Worker time to receive new jobs and cancellation messages.
    setTimeout(() => {
      scheduled = false;
      while (ready.length && active < concurrency) {
        const state = ready.shift();
        if (!state.finished) void advance(state);
      }
    }, 0);
  }

  function finish(state, error, result) {
    if (state.finished) return;
    state.finished = true;
    jobs.delete(state.job.id);
    if (error) state.reject(error);
    else state.resolve({ ...result, id: state.job.id, generation: state.job.generation });
  }

  async function dispose(state) {
    const iterator = state.iterator;
    state.iterator = null;
    try {
      if (iterator) await iterator.return();
    } finally {
      for (const token of state.tokens.splice(0)) {
        if (workerBudget) workerBudget.release(token);
        else pool.release(token);
      }
    }
  }

  function abort(state) {
    state.controller.abort();
    try {
      checkAborted(state.controller.signal);
    } catch (error) {
      finish(state, error);
    }
    if (!state.running) void dispose(state);
  }

  async function advance(state) {
    active++;
    state.running = true;
    const { job: { id, generation }, signal, onBlock } = state;
    try {
      const update = await state.iterator.next();
      checkAborted(signal);
      if (update.done) {
        const result = state.blocks ? { ...update.value, blocks: state.blocks } : update.value;
        await dispose(state);
        checkAborted(signal);
        finish(state, null, result);
      } else {
        const { block: output, ...progress } = update.value ?? {};
        if (output) {
          if (onBlock) await onBlock({ ...output, id, generation });
          else state.blocks.push(output);
          checkAborted(signal);
        }
        if (progress.phase) {
          state.onProgress?.({ id, generation, ...progress });
          checkAborted(signal);
        }
        ready.push(state);
      }
    } catch (error) {
      await dispose(state);
      finish(state, error);
    } finally {
      state.running = false;
      active--;
      schedule();
    }
  }

  async function admit(state) {
    const { job, signal, onBlock } = state;
    const context = { job, signal };
    try {
      const prepared = await prepare(job, context, readSource);
      checkAborted(signal);
      const jobBlock = job.kind === 'fc' ? fcBlockSize(prepared.definition.op, prepared.settings, block) : block;
      const bytes = reservation(job, prepared, jobBlock, onBlock);
      if (!index(bytes)) throw budgetError(bytes, pool.available);
      const reserve = (amount) => {
        const token = pool.reserve(amount);
        if (token == null || token === false) throw budgetError(amount, pool.available);
        state.tokens.push(token);
      };
      const borrow = async (amount, partial = false) => {
        const { bytes, token } = await workerBudget.reserve(job.id, amount, partial);
        if (token != null) state.tokens.push(token);
        checkAborted(signal);
        return bytes;
      };
      if (workerBudget) await borrow(bytes);
      else reserve(bytes);
      checkAborted(signal);
      const crossings = job.spec.edges?.retainCrossings;
      const account = workerBudget ? workerEventReservation(borrow, job.spec.edgeBytes, crossings)
        : eventReservation(pool, reserve, job.spec.edgeBytes, crossings);
      state.iterator = job.kind === 'fc' ? fcJob(prepared, jobBlock, context)
        : measure(job.spec, prepared.views[0], block, context, account);
      ready.push(state);
      schedule();
    } catch (error) {
      await dispose(state);
      finish(state, error);
    }
  }

  const cancel = (id) => {
    const state = jobs.get(id);
    if (!state) return false;
    abort(state);
    return true;
  };

  return {
    reserve: (bytes) => pool.reserve(bytes),
    release: (token) => pool.release(token),
    submit(job, options = {}) {
      const { id, generation, kind, spec } = job ?? {};
      if (id == null || !index(generation) || !['fc', 'measure'].includes(kind) || !spec ||
          (spec.edgeBytes !== undefined && !index(spec.edgeBytes))) {
        return Promise.reject(fail('compute.job'));
      }
      if (generation <= retired || generation < latest) {
        return Promise.reject(Object.assign(new Error('Compute generation is stale'), { name: 'AbortError' }));
      }
      if (generation > latest) {
        latest = generation;
        for (const state of jobs.values()) {
          if (state.job.generation < generation) abort(state);
        }
      }
      if (jobs.has(id)) return Promise.reject(fail('compute.duplicate-id', { id }));
      return new Promise((resolve, reject) => {
        const controller = createAbort();
        const state = { job, resolve, reject, controller, signal: controller.signal,
          onBlock: options.onBlock, onProgress: options.onProgress ?? onProgress, tokens: [],
          blocks: kind === 'fc' && !options.onBlock ? [] : null };
        jobs.set(id, state);
        void admit(state);
      });
    },
    cancel,
    cancelGeneration(generation) {
      if (!index(generation)) throw new RangeError('Invalid compute generation');
      retired = Math.max(retired, generation);
      for (const state of jobs.values()) {
        if (state.job.generation <= retired) abort(state);
      }
    },
  };
}
