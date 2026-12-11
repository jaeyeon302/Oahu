// Indexed Fc evaluation. Segment positions stay relative to the original source grids.
import { boundary, fcBlockSize, interpolate, keysFor, overlap, pairs, prepare, pull, reservation, runFc, sweepBlock } from './compute-jobs.js';
import { createEresStream, getEresFilter } from './eres.js';
import { isFftFc, isStreamFc, isSweepFc, prepareSweep } from './fc-model.js';
import * as fn from './functions.js';
import { BLOCK_SAMPLES, checkAborted, codesToValues } from './range-decode.js';
import { TRACE_TILE_SAMPLES } from './trace-store.js';

const residentOps = new Set([
  'histogram', 'trend', 'track', 'correlate',
]);
const ERES_TRIGGER = new Float64Array(1);
/**
 * Tiles of each tiled source a pass keeps in its read session (`hold`, see fc-trace.js
 * readRawRange): a block that reaches back over a tile edge finds both tiles.
 */
export const HELD_TILES = 2;

function copySettings(params) {
  return Object.fromEntries(Object.entries(params ?? {}).map(([key, value]) => [key,
    Array.isArray(value) ? value.map((entry) => key === 'sections' ? copySettings(entry) : entry) : value]));
}

function yieldToHost(signal) {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < 20) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    last = Date.now();
    checkAborted(signal);
  };
}

/** Metadata shared by the scope validator and the streamed evaluator. */
export function traceMeta(source) {
  const trace = source?.trace ?? source;
  if (!trace) return null;
  const { count, dt, t0, hUnit, vUnit } = trace;
  const format = source.format ?? 'real';
  const table = trace.segments;
  const segments = Array.isArray(table) ? table : table?.sequence ? Array.from(table.starts, (t0, i) => ({
    ...(table.parts?.[i] ?? { first: i * table.P, count: table.P, t0 }),
    origin: table.parts?.[i]?.origin ?? trace.name,
    triggerTime: table.parts?.[i]?.triggerTime ?? trace.header?.segments?.[i]?.triggerTime,
  })) : trace.fcSequencePart ? [trace.fcSequencePart] : [];
  return { count, dt, t0, hUnit, vUnit, format, segments,
    ...(trace.domain === 'other' && { domain: 'other' }) };
}

export function describeFcSource(source) {
  const trace = source?.trace ?? source;
  if (!trace || typeof trace.rawRange !== 'function') return null;
  return { ...traceMeta(source),
    sampleBytes: trace.sampleBytes ?? (trace.header ? trace.header.word ? 2 : 1 : 0),
    gain: trace.gain, offset: trace.offset,
    calibration: source.channels && Object.fromEntries(keysFor(source.format).map((key) => {
      const { gain, offset } = source.channels[key];
      return [key, { gain, offset }];
    })),
    heldBytes: trace.resident === false ? HELD_TILES * (trace.rawTiles?.bytes ?? 0) : 0,
    tileWorkBytes: trace.resident === false ? trace.fcTileWorkBytes ?? 0 : 0,
  };
}

export function fcSourceReader(source, descriptor) {
  const trace = source.trace ?? source;
  const channels = source.channels ?? { values: trace };
  const keys = keysFor(descriptor.format);
  return {
    ...descriptor, header: trace.header,
    async read(first, length, { signal, hold, workPool }) {
      checkAborted(signal);
      const end = first + length;
      // Together: the channels of a tiled Fc source share one tile computation.
      const reads = await Promise.all(keys.map((key) => channels[key].readRawRange
        ? channels[key].readRawRange(first, end, { signal, hold, workPool })
        : channels[key].rawRange(first, end, { fetch: false })));
      checkAborted(signal);
      const result = {};
      for (const [i, key] of keys.entries()) {
        const raw = reads[i];
        if (raw?.length !== length) throw new Error('Fc source samples are unavailable');
        result[key] = raw;
      }
      return result;
    },
  };
}

function calibratedReader(source, codeScale) {
  if (!source) return null;
  const keys = keysFor(source.format);
  return { ...source, async read(first, count, context) {
    const raw = await source.read(first, count, context);
    return Object.fromEntries(keys.map((key) => {
      const samples = raw[key];
      const values = samples instanceof Int8Array || samples instanceof Int16Array
        ? (codeScale ? Float64Array.from(samples, (value) => value * codeScale)
          : codesToValues(samples, source.calibration?.[key] ?? source))
        : samples;
      return [key, values];
    }));
  } };
}

// Retain the left and right interpolation neighbours. Bound each contiguous read even if
// Source2 is much more densely sampled, and keep its unshifted grid origin for rounding.
async function alignedRight(view, part, first, samples, other, target, block, context) {
  const grid = part.grid;
  const start = first + part.from;
  const stop = start + samples.length;
  const right = new Float64Array(samples.length);
  const time = (index) => grid.t0 + index * view.dt;
  const through = boundary(target, other.dt, time(stop - 1));
  for (let at = start; at < stop;) {
    const lo = boundary(target, other.dt, time(at), true) - 1;
    const hi = Math.min(through + 1, lo + block + 1);
    const end = Math.min(stop, boundary(grid, view.dt, target.t0 + (hi - 1) * other.dt, true));
    const { values } = await pull(other, target, lo, hi - lo, context);
    const aligned = fn.alignChunks(
      { samples: samples.subarray(at - start, end - start), t0: grid.t0, first: at,
        dt: view.dt, hUnit: view.hUnit },
      { samples: values, t0: target.t0, first: lo, dt: other.dt, hUnit: other.hUnit },
    );
    if (end <= at || aligned.count !== end - at) throw new Error('Invalid Fc alignment');
    right.set(aligned.right, at - start);
    at = end;
  }
  return right;
}

function outputParts(prepared, eres) {
  const { views, settings: p, meta, definition: { op } } = prepared;
  const [view, other] = views;
  const inputs = op === 'segment' ? [view.parts[p.index]] : view.parts;
  const groups = other ? pairs(views, p) : inputs.map((part) => [part]);
  const grid = meta.segments.length ? meta.segments : [{ first: 0, count: meta.count, t0: meta.t0 }];
  const parts = [];
  let total = 0;
  for (const [input, target] of groups) {
    const part = target ? overlap(view, input, [[other, target]]) : input;
    const start = op === 'integral' && p.start != null ? boundary(part, view.dt, p.start) : 0;
    const available = part.count - start;
    if (!available) continue;
    let count = available;
    if (op === 'derivative') count--;
    else if (eres) count -= eres.trimSamples;
    else if (op === 'sparse') count = Math.max(0, Math.ceil((count - p.phase) / p.factor));
    else if (op === 'interpolate' || op === 'sinx') count = (count - 1) * (op === 'sinx' ? 10 : p.factor) + 1;
    if (!count) continue;
    const output = grid[parts.length];
    if (!output || output.count !== count) throw new Error('Invalid Fc output grid');
    parts.push({ ...output, part, target, start });
    total += count;
  }
  if (total !== meta.count) throw new Error('Fc output does not cover its grid');
  return parts;
}

function filterOrder({ a, b }) {
  return Math.max(a?.length ?? 0, b.length) - 1;
}

function filter(samples, sections, state) {
  const next = sections.map((section, i) => {
    const result = fn.filterChunk(samples, section, state?.[i]);
    samples = result.values;
    return result.state;
  });
  return { values: samples, state: next };
}

function stateLayout(op, sections) {
  if (op === 'integral') return {
    width: 2,
    save(row, { previous, total }) { row[0] = previous; row[1] = total; },
    restore(row) { return { previous: row[0], total: row[1] }; },
  };

  const orders = sections.map(filterOrder);
  return {
    width: orders.reduce((sum, order) => sum + order, 0),
    save(row, state) {
      let at = 0;
      for (const delay of state) {
        row.set(delay, at);
        at += delay.length;
      }
    },
    restore(row) {
      let at = 0;
      return orders.map((order) => {
        const delay = row.subarray(at, at + order);
        at += order;
        return delay;
      });
    },
  };
}

async function sparse(view, part, first, out, { factor, phase }, block, context) {
  const batch = 1 + Math.floor((block - 1) / factor);
  for (let at = 0; at < out.length; at += batch) {
    const count = Math.min(batch, out.length - at);
    const start = (first + at) * factor + phase;
    const { values } = await pull(view, part, start, (count - 1) * factor + 1, context);
    const picked = fn.sparseChunk({ samples: values, first: start, t0: part.t0,
      dt: view.dt, hUnit: view.hUnit }, factor, phase);
    out.set(picked.values, at);
  }
  return out;
}

/**
 * Prepare a recipe against a Map or object of TraceData (or multi-channel Fc results).
 * firstPass(checkpoints, signal) yields packed output blocks. The same checkpoint array
 * is passed to computeTile(tileIndex, checkpoints, signal) after the full pass.
 */
export async function prepareFcRange(definition, sources, options) {
  checkAborted(options?.signal);
  const readers = new Map();
  for (const name of new Set(definition.sources)) {
    const source = sources instanceof Map ? sources.get(name) : sources[name];
    const descriptor = describeFcSource(source);
    if (descriptor) readers.set(name, fcSourceReader(source, descriptor));
  }
  return prepareFcRangeFromReaders(definition, readers, options);
}

/** Use the same evaluator with serializable descriptors and bounded raw readers. */
export async function prepareFcRangeFromReaders(definition, sources, {
  tileSize = isFftFc(definition.op) ? BLOCK_SAMPLES : TRACE_TILE_SAMPLES,
  block = BLOCK_SAMPLES, floatType = Float64Array, signal,
} = {}) {
  if (!Number.isSafeInteger(tileSize) || tileSize <= 0 || !Number.isSafeInteger(block) || block <= 0 ||
      (floatType !== Float32Array && floatType !== Float64Array)) throw new RangeError('Invalid Fc range options');
  block = Math.min(block, tileSize, BLOCK_SAMPLES);
  definition = { ...definition, sources: [...definition.sources], params: copySettings(definition.params) };
  const sourceOf = (name) => sources.get(name);
  const { op, name } = definition;
  const source = sourceOf(definition.sources[0]);
  const width = source?.sampleBytes;
  const codeScale = op === 'eres' && width === 1 ? 256 : op === 'eres' && width === 2 ? 1 : 0;
  const job = { kind: 'fc', spec: { definition } };
  const pausePreparation = yieldToHost(signal);
  const prepared = await prepare(job, { signal, fcProvenance: true }, (name) => calibratedReader(sourceOf(name), codeScale));
  if (isStreamFc(op)) await pausePreparation();
  checkAborted(signal);
  const { views: [view, other], settings: p, format } = prepared;
  block = fcBlockSize(op, p, block);
  const eres = op === 'eres' ? getEresFilter(p.bits, p.model) : null;
  const sections = op === 'fir' || op === 'iir' ? (p.sections?.length ? p.sections : [p]) : [];
  const state = stateLayout(op, sections);
  const fft = isFftFc(op);
  const residentOnly = residentOps.has(op);
  const meta = { ...prepared.meta, name };
  const sweep = isSweepFc(op) ? prepareSweep(view.parts, view.dt, p) : null;
  if (sweep && (sweep.part.count !== meta.count || sweep.part.t0 !== meta.t0)) {
    throw new Error('Invalid Fc sweep grid');
  }
  const parts = sweep ? (meta.count ? [{ first: 0, count: meta.count }] : [])
    : residentOnly || fft ? [] : outputParts(prepared, eres);
  const ArrayType = codeScale ? Int16Array : (isStreamFc(op) || fft) ? Float64Array : floatType;
  const gain = codeScale ? source.gain / codeScale : 1;
  const offset = codeScale ? source.offset : 0;
  const fields = keysFor(format);
  const tileCount = Math.ceil(meta.count / tileSize);
  // A pass keeps HELD_TILES tiles of each source that is not resident (counted as work memory).
  let heldBytes = 0;
  let sourceWorkBytes = 0;
  for (const name of new Set(definition.sources)) {
    const input = sourceOf(name);
    heldBytes += input?.heldBytes ?? 0;
    // A binary block reads Source 1, then Source 2. Only one source replays at a time.
    sourceWorkBytes = Math.max(sourceWorkBytes, input?.tileWorkBytes ?? 0);
  }
  const checkpointLength = Math.max(0, tileCount - 1) * state.width;

  function checkCheckpoints(checkpoints) {
    if (checkpointLength && (!(checkpoints instanceof Float64Array) || checkpoints.length !== checkpointLength)) {
      throw new RangeError('Invalid Fc checkpoint storage');
    }
  }

  function checkpoint(checkpoints, tile) {
    const at = (tile - 1) * state.width;
    return checkpoints.subarray(at, at + state.width);
  }

  function partIndex(first) {
    let lo = 0, hi = parts.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (parts[mid].first + parts[mid].count <= first) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function eresRead(first, end) {
    const part = parts[partIndex(first)];
    if (!part || first >= end) return null;
    const length = Math.min(block, end - first, part.first + part.count - first);
    return { length, first: part.part.first + first - part.first, count: length + eres.taps.length - 1 };
  }

  function stored(data) {
    return Object.fromEntries(fields.map((key) => {
      const samples = data[key];
      const max = codeScale === 256 ? 32512 : 32767;
      const values = codeScale ? Int16Array.from(samples, (value) => Math.max(-32768, Math.min(max, Math.round(value))))
        : samples instanceof ArrayType ? samples : ArrayType.from(samples);
      return [key, values];
    }));
  }

  async function evaluate({ part, target, start }, first, count, previous, context, pause) {
    if (sweep) {
      const fold = sweepBlock(prepared, sweep, first, count, block, context);
      let next = await fold.next();
      while (!next.done) {
        await pause();
        checkAborted(context.signal);
        next = await fold.next();
      }
      return { data: next.value };
    }
    if (op === 'interpolate' || op === 'sinx') {
      const values = await interpolate(view, part, op === 'sinx' ? 'sinx' : p.method,
        op === 'sinx' ? 10 : p.factor, first, count, context);
      return { data: { values } };
    }
    if (op === 'sparse') {
      const values = await sparse(view, part, first, new Float64Array(count), p, block, context);
      return { data: { values } };
    }
    // ERES window j starts at source j. Its final tap is at j + taps.length - 1.
    const extra = eres ? eres.taps.length - 1 : op === 'derivative' ? 1 : 0;
    const data = await pull(view, part, start + first, count + extra, context);
    const { values } = data;
    if (eres) {
      if (!eres.trimSamples) return { data };
      const stream = createEresStream(p.bits, p.model);
      const output = new Float64Array(count);
      output.set(stream.push(values));
      // The stream emits on the sample following a window. Its value is outside that window.
      output[count - 1] = stream.push(ERES_TRIGGER)[0];
      return { data: { values: output } };
    }
    if (op === 'derivative') return { data: fn.derivativeChunk(values, view.dt) };
    if (op === 'integral') {
      const next = fn.integralChunk(values, view.dt, p, previous);
      return { data: next, state: next.state };
    }
    if (sections.length) {
      const next = filter(values, sections, previous);
      return { data: next, state: next.state };
    }
    if (op === 'spack') return { data: { values: fn.complexMagnitude(data.real, data.imaginary) } };
    if (op === 'zoom' || op === 'deskew' || op === 'segment') return { data };
    const right = other ? await alignedRight(view, part, first, values, other, target, block, context) : null;
    return { data: op === 'phaseShift' ? fn.phaseShift(values, right, p.degrees)
      : { values: fn.pointwise(op, values, right, p) } };
  }

  async function* firstPass(checkpoints, signal, workPool) {
    checkCheckpoints(checkpoints);
    // One read session for the pass: each tile of a tiled source is computed once.
    const context = { signal, hold: new Map(), workPool };
    const pause = yieldToHost(signal);
    if (residentOnly || fft) {
      let first = 0;
      for await (const update of runFc(prepared, block, context)) {
        checkAborted(signal);
        await pause();
        if (update?.data) {
          const data = stored(update.data);
          yield { first, data, ...(fft && { done: update.done, total: update.total, phase: update.phase }) };
          first += data[fields[0]].length;
        } else if (update?.info) range.info = update.info;
        else if (fft) yield update;
      }
      return;
    }

    for (const part of parts) {
      let previous = null;
      for (let at = 0; at < part.count;) {
        const first = part.first + at;
        const tile = Math.floor(first / tileSize);
        if (state.width && at && first % tileSize === 0) state.save(checkpoint(checkpoints, tile), previous);
        const count = Math.min(block, part.count - at, (tile + 1) * tileSize - first);
        const next = await evaluate(part, at, count, previous, context, pause);
        previous = next.state;
        checkAborted(signal);
        await pause();
        yield { first, data: stored(next.data) };
        at += count;
      }
    }
  }

  async function computeTile(tile, checkpoints, signal, workPool) {
    if (residentOnly) throw new Error('Fc operator requires resident output');
    if (!Number.isSafeInteger(tile) || tile < 0 || tile >= tileCount) throw new RangeError('Invalid Fc tile');
    checkCheckpoints(checkpoints);
    checkAborted(signal);
    const pause = yieldToHost(signal);
    const context = { signal, hold: new Map(), workPool };
    const start = tile * tileSize;
    const end = Math.min(start + tileSize, meta.count);
    const output = Object.fromEntries(fields.map((key) => [key, new ArrayType(end - start)]));
    if (fft) {
      let at = 0;
      for await (const update of runFc(prepared, block, context, { first: start, end })) {
        checkAborted(signal);
        await pause();
        if (!update?.data) continue;
        const { values } = update.data;
        output.values.set(values, at);
        at += values.length;
      }
      return output.values;
    }
    for (let s = partIndex(start); s < parts.length && parts[s].first < end; s++) {
      const part = parts[s];
      let at = Math.max(0, start - part.first);
      const stop = Math.min(part.count, end - part.first);
      let previous = at && state.width ? state.restore(checkpoint(checkpoints, tile)) : null;
      while (at < stop) {
        const count = Math.min(block, stop - at);
        const next = await evaluate(part, at, count, previous, context, pause);
        checkAborted(signal);
        await pause();
        const data = stored(next.data);
        for (const key of fields) output[key].set(data[key], part.first + at - start);
        previous = next.state;
        at += count;
      }
    }
    return format === 'real' ? output.values : output;
  }

  // Include the expanded input, its transferred copy, the FIR ring and output hand-off.
  const transportBytes = eres ? 24 * (Math.min(block, meta.count) + eres.taps.length)
    + 1024 * (source.segments?.length ?? 0)
    : isStreamFc(op) && meta.count ? 32 * (Math.min(block, view.meta.count) + 1) : 0;
  const range = { definition, meta, format, fields, ArrayType, gain, offset, block, tileSize, residentOnly, firstPass, computeTile,
    ...(eres && { eresRead }),
    checkpointBytes: checkpointLength * Float64Array.BYTES_PER_ELEMENT,
    workBytes: reservation(job, prepared, block, true) + heldBytes + transportBytes,
    ...(fft && { tileWorkBytes: reservation(job, prepared, block, true, Math.min(tileSize, meta.count)) + heldBytes }),
    sourceWorkBytes,
  };
  return range;
}
