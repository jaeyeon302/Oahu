import { checkAborted } from './range-decode.js';

export const WINDOW_EDGE = 1e-6; // sample tolerance at a display window edge

const exponentBits = new DataView(new ArrayBuffer(8));
const PART_LIMIT = 8 * 1024 * 1024;
const DAT_BLOCK = 65536; // samples read at a time from a resident trace

function checkPrecision(precision) {
  if (!Number.isInteger(precision) || precision < 1 || precision > 17) {
    throw new RangeError('export: precision must be an integer from 1 to 17');
  }
}

function checkExponentDigits(expDigits) {
  if (expDigits !== 2 && expDigits !== 3) {
    throw new RangeError('export: expDigits must be 2 or 3');
  }
}

// A midpoint at decimal step 10^step has exactly step - 1 factors of 2.
// For a positive step, its integer significand must also supply step factors of 5.
function isMidpoint(value, step) {
  exponentBits.setFloat64(0, value);
  const high = exponentBits.getUint32(0);
  const low = exponentBits.getUint32(4);
  const exponent = high >>> 20;
  const significandHigh = (high & 0xfffff) + (exponent ? 0x100000 : 0);
  const lastWord = low || significandHigh;
  const trailing = (low ? 0 : 32) + 31 - Math.clz32(lastWord & -lastWord);
  const binaryPower = (exponent || 1) - 1075 + trailing;
  if (binaryPower !== step - 1) return false;
  if (step <= 0) return true;
  // The 53-bit significand cannot contain 5^23.
  return step <= 22 && (significandHigh * 0x100000000 + low) % (5 ** step) === 0;
}

function formatNumber(x, precision, expDigits) {
  if (x === 0) return Object.is(x, -0) ? '-0' : '0';
  if (!Number.isFinite(x)) return x === Infinity ? 'inf' : x === -Infinity ? '-inf' : 'nan';

  const abs = Math.abs(x);
  const sign = x < 0 ? '-' : '';
  const scientific = abs.toExponential(precision - 1);
  const marker = scientific.indexOf('e');
  const exponent = Number(scientific.slice(marker + 1));
  let digits = scientific[0] + scientific.slice(2, marker);
  const last = digits.charCodeAt(precision - 1);
  // A carry from 9 to 1 at precision 1 already rounded toward an even digit.
  if ((last & 1) && digits !== '1' && isMidpoint(abs, exponent - precision + 1)) {
    digits = digits.slice(0, -1) + String.fromCharCode(last - 1);
  }
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  digits = digits.slice(0, end);

  if (exponent < -4 || exponent >= precision) {
    const fraction = end > 1 ? '.' + digits.slice(1) : '';
    const expSign = exponent < 0 ? '-' : '+';
    return sign + digits[0] + fraction + 'e' + expSign + String(Math.abs(exponent)).padStart(expDigits, '0');
  }
  const point = exponent + 1;
  if (point <= 0) return sign + '0.' + '0'.repeat(-point) + digits;
  if (point >= end) return sign + digits + '0'.repeat(point - end);
  return sign + digits.slice(0, point) + '.' + digits.slice(point);
}

export function formatG(x, precision = 6, expDigits = 2) {
  checkPrecision(precision);
  checkExponentDigits(expDigits);
  return formatNumber(x, precision, expDigits);
}

export function nominalInterval(dt) {
  const value = Math.fround(dt);
  if (value === 0 || !Number.isFinite(value)) return value;
  const abs = Math.abs(value);
  const sign = value < 0 ? -1 : 1;
  for (let precision = 1; precision <= 9; precision++) {
    const decimal = abs.toExponential(precision - 1);
    const nearest = Number(decimal);
    if (Math.fround(nearest) === abs) return sign * nearest;

    // At a binary power of two, the float32 rounding interval can be asymmetric.
    // Check the adjacent decimal on the other side before adding a digit.
    const marker = decimal.indexOf('e');
    const significand = Number(decimal[0] + decimal.slice(2, marker));
    const step = Number(decimal.slice(marker + 1)) - precision + 1;
    const lower = nearest > abs;
    const neighbor = lower && significand === 10 ** (precision - 1)
      ? Number(`${10 * significand - 1}e${step - 1}`)
      : Number(`${significand + (lower ? -1 : 1)}e${step}`);
    if (Math.fround(neighbor) === abs) return sign * neighbor;
  }
  return value;
}

// Keep the nominal TRC interval for traces on its grid. Derived grids keep their exact step.
export function exportInterval(trace) {
  return Math.fround(trace.dt) === trace.dt ? nominalInterval(trace.dt) : trace.dt;
}

function checkShape(trace) {
  if (!trace || !Number.isSafeInteger(trace.count) || trace.count < 0 ||
      !Number.isSafeInteger(trace.segmentCount) || trace.segmentCount < 1 ||
      trace.count % trace.segmentCount !== 0) {
    throw new TypeError('export: invalid trace count or segment count');
  }
}

function checkTrace(trace) {
  const { raw, count, segments, segmentCount, gain, offset, dt, t0 } = trace;
  if (!(raw instanceof Int8Array || raw instanceof Int16Array) || raw.length < count) {
    throw new TypeError('export: raw must be an Int8Array or Int16Array with at least count points');
  }
  if (!Array.isArray(segments) || (segments.length !== 0 && segments.length !== segmentCount)) {
    throw new TypeError('export: invalid trace segments length');
  }
  for (const segment of segments) {
    if (typeof segment?.triggerOffset !== 'number') {
      throw new TypeError('export: segment triggerOffset must be a number');
    }
  }
  if (typeof gain !== 'number' || typeof offset !== 'number' ||
      typeof dt !== 'number' || typeof t0 !== 'number') {
    throw new TypeError('export: trace gain, offset, dt and t0 must be numbers');
  }
}

function exportRange(trace, first, count) {
  if (trace.segmentCount !== 1 && (first !== undefined || count !== undefined)) {
    throw new RangeError('export: ranges require a single-segment trace');
  }
  if (first === undefined) first = 0;
  if (!Number.isSafeInteger(first) || first < 0 || first > trace.count) {
    throw new RangeError('export: range is outside the trace');
  }
  if (count === undefined) count = trace.count - first;
  if (!Number.isSafeInteger(count) || count < 0 || count > trace.count - first) {
    throw new RangeError('export: range is outside the trace');
  }
  return { first, count, rows: count / trace.segmentCount };
}

// Time of a segment's first point. Sequence traces: TRIGGER_OFFSET[s] alone (MAUI manual p. 6-29,
// x[i,n] = HORIZ_INTERVAL*i + TRIGGER_OFFSET[n]); single sweeps: HORIZ_OFFSET.
function segmentOrigin(trace, segment) {
  return trace.segments.length ? trace.segments[segment].triggerOffset : trace.t0;
}

function firstTime(trace, segment, first, dt) {
  return accumulate(segmentOrigin(trace, segment), dt, first);
}

/** Packed TraceData sample runs, using the same selected rows in every sequence segment. */
export function traceParts(trace, window = null) {
  const table = trace.segments?.sequence ? trace.segments : null;
  const runs = table ? table.parts ?? Array.from({ length: table.S }, (_, s) =>
    ({ first: s * table.P, count: table.P, t0: table.starts[s] }))
    : [{ first: 0, count: trace.count, t0: trace.t0 }];
  let lo = 0, hi = Infinity;
  if (window && trace.dt > 0) {
    lo = Infinity;
    hi = -Infinity;
    for (const { t0 } of runs) {
      lo = Math.min(lo, Math.ceil((window.tStart - t0) / trace.dt - WINDOW_EDGE));
      hi = Math.max(hi, Math.floor((window.tEnd - t0) / trace.dt + WINDOW_EDGE));
    }
    if (Number.isNaN(lo) || Number.isNaN(hi)) { lo = 0; hi = Infinity; }
    lo = Math.max(0, lo);
  }
  return runs.map(({ first, count, t0 }) => {
    const steps = Math.min(lo, count);
    return { index: first + steps, count: Math.max(0, Math.min(count - 1, hi) - steps + 1), origin: t0, steps };
  });
}

function checkParts(parts, count) {
  const index = (n) => Number.isSafeInteger(n) && n >= 0;
  if (!Array.isArray(parts) || !parts.length || parts.some((p) => !index(p?.index) ||
      !index(p.count) || !index(p.steps) || p.index > count - p.count || typeof p.origin !== 'number')) {
    throw new RangeError('export: invalid parts');
  }
  return parts;
}

function checkTraceData(trace) {
  if (typeof trace?.rawRange !== 'function' || !Number.isSafeInteger(trace.count) || trace.count < 0 ||
      !Number.isFinite(trace.dt) || trace.dt <= 0 || !Number.isFinite(trace.t0)) {
    throw new TypeError('export: invalid trace grid');
  }
  if (trace.header !== null && !(Number.isFinite(trace.gain) && Number.isFinite(trace.offset))) {
    throw new TypeError('export: trace gain and offset must be numbers');
  }
  if (trace.resident === false && typeof trace.readRawRange !== 'function') {
    throw new TypeError('export: a trace that is not resident needs readRawRange');
  }
}

/** Binary exponent e of a finite, non-zero x: 2^e <= |x| < 2^(e+1). */
function binade(x) {
  const a = Math.abs(x);
  let e = Math.floor(Math.log2(a));
  if (2 ** e > a) e--;
  else if (2 ** (e + 1) <= a) e++;
  return e;
}

/**
 * `origin` with `step` added `steps` times, one addition after another, each sum rounded to a
 * double: exactly what `for (...) time += step` gives (the time column of the .dat and .mat
 * exports, as the instrument writes it), in a number of operations that grows with the binades
 * the sum passes through, not with `steps` (a 1G-point record: microseconds, not a second).
 * Within one binade the doubles are the multiples of one unit, so once two additions in a row
 * added the same amount (a tie rounded to even settles after one), every further addition adds
 * it again until the sum leaves the binade: those are done at once.
 * @param {number} origin
 * @param {number} step
 * @param {number} steps  a whole number of additions (0: origin)
 * @returns {number}
 */
export function accumulate(origin, step, steps) {
  if (!(steps > 0)) return origin;
  if (!Number.isFinite(origin) || !Number.isFinite(step)) return origin + step;
  let time = origin;
  let left = steps;
  let last = NaN; // what the previous addition added, when it stayed in the binade of `time`
  while (left > 0) {
    const next = time + step;
    left--;
    if (!Number.isFinite(next)) return next;
    const inBinade = time !== 0 && next !== 0 && (time > 0) === (next > 0) && binade(time) === binade(next);
    const added = next - time; // exact within one binade
    time = next;
    if (!inBinade) { last = NaN; continue; }
    if (added !== last) { last = added; continue; }
    if (added === 0) return time; // the step is lost in the rounding: the sum stays
    // As many more additions as keep the sum inside this binade (one less, for the rounding of
    // the division), then the next ones one by one across its edge.
    const e = binade(time);
    const away = (time > 0) === (added > 0); // |time| grows
    const room = away ? 2 ** (e + 1) - Math.abs(time) : Math.abs(time) - 2 ** e;
    const jump = Math.min(left, Math.floor(room / Math.abs(added)) - 1);
    if (jump > 0) {
      const ahead = time + jump * added;
      if ((ahead > 0) === (time > 0) && ahead !== 0 && binade(ahead) === e) { time = ahead; left -= jump; }
    }
  }
  return time;
}

function checkOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('export: options must be an object');
  }
}

/**
 * .dat text of a trace in chunks of at most linesPerChunk lines. `trace` is a parsed TRC (raw
 * codes) or TraceData (view.js): float samples (header null) or codes with gain and offset, such
 * as an ERES Fc. A sequence writes its segments one after another; a window ({first, count})
 * needs a single sweep. TraceData that is not resident (a tiled Fc, a trace read from its file)
 * gives an async generator that awaits readRawRange tile by tile; anything else a generator.
 */
export function datChunks(trace, options = {}) {
  const data = typeof trace?.rawRange === 'function';
  const floating = data && trace.header === null;
  if (data) checkTraceData(trace);
  else {
    checkShape(trace);
    checkTrace(trace);
  }
  checkOptions(options);
  const {
    subformat = 'time+amplitude', timePrecision = 10, ampPrecision = floating ? 9 : 6, expDigits = 2,
    first, count, parts, signal, linesPerChunk = 65536,
  } = options;
  if (subformat !== 'time+amplitude' && subformat !== 'amplitude') {
    throw new Error('export: unknown .dat subformat');
  }
  checkPrecision(timePrecision);
  checkPrecision(ampPrecision);
  checkExponentDigits(expDigits);
  if (!Number.isSafeInteger(linesPerChunk) || linesPerChunk < 1) {
    throw new RangeError('export: linesPerChunk must be a positive integer');
  }
  const withTime = subformat === 'time+amplitude';
  const dt = !withTime ? 0 : data ? exportInterval(trace) : nominalInterval(trace.dt);
  const rows = [];
  if (parts !== undefined) {
    if (!data || first !== undefined || count !== undefined) {
      throw new RangeError('export: parts need TraceData and no first or count');
    }
    for (const part of checkParts(parts, trace.count)) {
      rows.push({ ...part, time: withTime ? accumulate(part.origin, dt, part.steps) : 0 });
    }
  } else {
    const table = data && trace.segments?.sequence ? trace.segments : null;
    const segmentCount = data ? table?.S ?? 1 : trace.segmentCount;
    const range = exportRange({ count: trace.count, segmentCount }, first, count);
    // A full sequence writes each segment at its own trigger-relative origin.
    for (let s = 0; s < segmentCount; s++) {
      let index = range.first + s * range.rows, count = range.rows, origin;
      if (!data) origin = segmentOrigin(trace, s);
      else if (!table) origin = trace.t0;
      else {
        index = table.parts?.[s].first ?? s * table.P;
        count = table.parts?.[s].count ?? table.P;
        origin = table.parts?.[s].t0 ?? table.starts[s];
      }
      rows.push({ index, count, time: withTime ? accumulate(origin, dt, range.first) : 0 });
    }
  }
  const settings = { dt, withTime, timePrecision, ampPrecision, expDigits, linesPerChunk, floating };
  if (!data) return writeDat(rows, settings, (start, end) => trace.raw.subarray(start, end), trace, signal);
  if (trace.resident !== false) return writeDat(rows, settings, (start, end) => trace.rawRange(start, end), trace, signal);
  return writeDatAsync(rows, settings, trace, signal);
}

/** Lines into chunks of at most `linesPerChunk` lines (and about PART_LIMIT characters). */
function chunker(linesPerChunk) {
  let lines = 0;
  let chunk = '';
  return {
    add(line) {
      chunk += line;
      // Keep buffering bounded even if the caller requests a very high line count.
      if (++lines < linesPerChunk && chunk.length < PART_LIMIT) return null;
      const out = chunk;
      chunk = '';
      lines = 0;
      return out;
    },
    rest() { return lines ? chunk : null; },
  };
}

/** Lines of `samples` (codes scaled by gain and offset, or float values): full chunks. */
function* datLines(samples, row, { withTime, timePrecision, ampPrecision, expDigits, floating, dt }, trace, sink) {
  const { gain, offset } = trace;
  for (let i = 0; i < samples.length; i++) {
    const value = floating ? samples[i] : gain * samples[i] - offset;
    const amplitude = floating && Number.isNaN(value) ? 'NaN' : formatNumber(value, ampPrecision, expDigits);
    let line;
    if (withTime) {
      line = formatNumber(row.time, timePrecision, expDigits) + ' ' + amplitude + '\r\n';
      row.time += dt;
    } else {
      line = amplitude + '\r\n';
    }
    const chunk = sink.add(line);
    if (chunk) yield chunk;
  }
}

function* writeDat(rows, settings, read, trace, signal) {
  checkAborted(signal);
  const sink = chunker(settings.linesPerChunk);
  for (const row of rows) {
    for (let at = row.index, end = row.index + row.count; at < end;) {
      checkAborted(signal);
      const stop = Math.min(end, at + DAT_BLOCK);
      yield* datLines(read(at, stop), row, settings, trace, sink);
      at = stop;
    }
  }
  const rest = sink.rest();
  if (rest) yield rest;
}

// End a read on a tile edge. The shared hold keeps adjacent segments in the same tile.
async function* sampleBlocks(trace, index, count, signal, cache) {
  const tiled = trace.resident === false;
  const step = tiled ? trace.rawTiles?.size ?? DAT_BLOCK : DAT_BLOCK;
  for (let at = index, end = index + count; at < end;) {
    checkAborted(signal);
    const tile = Math.floor(at / step);
    if (tile !== cache.tile) {
      cache.hold.clear();
      cache.tile = tile;
    }
    const stop = Math.min(end, (tile + 1) * step);
    const samples = tiled ? await trace.readRawRange(at, stop, { signal, hold: cache.hold }) : trace.rawRange(at, stop);
    checkAborted(signal);
    if (samples?.length !== stop - at) throw new Error('export: short computed trace read');
    yield samples;
    at = stop;
  }
}

async function* writeDatAsync(rows, settings, trace, signal) {
  checkAborted(signal);
  const sink = chunker(settings.linesPerChunk);
  const cache = { hold: new Map(), tile: -1 };
  const release = rows.some((row) => row.count) ? trace.reserveRawRead?.() : null;
  try {
    for (const row of rows) {
      for await (const samples of sampleBlocks(trace, row.index, row.count, signal, cache)) {
        yield* datLines(samples, row, settings, trace, sink);
      }
    }
    const rest = sink.rest();
    if (rest) yield rest;
  } finally {
    cache.hold.clear();
    release?.();
  }
}

const unsafeFileChars = /[\\/:*?"<>|\x00-\x1f\x7f-\x9f]/g;

export function exportFileName(options) {
  checkOptions(options);
  const { source = '', title = '', counter = 0, ext } = options;
  if (!Number.isInteger(counter) || counter < 0 || counter > 99999) {
    throw new RangeError('export: counter must be an integer from 0 to 99999');
  }
  if (typeof source !== 'string' || typeof title !== 'string' ||
      typeof ext !== 'string' || !ext || ext.includes('.') || ext.replace(unsafeFileChars, '') !== ext) {
    throw new RangeError('export: invalid source, title or extension');
  }
  const clean = (part) => part.replace(unsafeFileChars, '_').replace(/^[ .]+|[ .]+$/g, '');
  const prefix = clean(source);
  return `${prefix ? prefix + '--' : ''}${clean(title) || 'Trace'}--${String(counter).padStart(5, '0')}.${ext}`;
}

const matlabKeywords = new Set(
  'break case catch classdef continue else elseif end for function global if otherwise parfor persistent return spmd switch try while'.split(' '),
);

export function matVariableName(name, taken = new Set()) {
  if (typeof name !== 'string' || !(taken instanceof Set)) {
    throw new TypeError('export: MAT variable naming requires a string and a Set');
  }
  let base = name.replace(/[^A-Za-z0-9_]/gu, '_');
  if (!/^[A-Za-z]/.test(base)) base = 'x' + base;
  if (matlabKeywords.has(base)) base += '_';
  base = base.slice(0, 63);
  let candidate = base;
  for (let i = 2; taken.has(candidate); i++) {
    const suffix = '_' + i;
    candidate = base.slice(0, 63 - suffix.length) + suffix;
  }
  taken.add(candidate);
  return candidate;
}

// MathWorks MAT-File Format, Level 5: data types and array classes.
const MI_INT8 = 1, MI_INT32 = 5, MI_UINT32 = 6, MI_DOUBLE = 9, MI_MATRIX = 14, MI_UTF8 = 16;
const MX_STRUCT = 2, MX_CHAR = 4, MX_DOUBLE = 6;
const HEADER_BYTES = 128;
const FIELD_WIDTH = 32;
const FIELDS = ['t', 'y', 'dt', 't0', 'unit_x', 'unit_y', 'name'];

function padding(size) {
  return (8 - size % 8) % 8;
}

function elementLength(size) {
  return size <= 4 ? 8 : 8 + size + padding(size);
}

function matrixPayloadLength(nameLength, dataLength) {
  return 32 + elementLength(nameLength) + dataLength; // Array flags and dimensions use 16 bytes each.
}

function unnamedMatrixLength(dataLength) {
  return 8 + matrixPayloadLength(0, elementLength(dataLength));
}

const structFieldsLength = (count) => 8 + elementLength(FIELD_WIDTH * count);
const SCALAR_MATRIX_LENGTH = unnamedMatrixLength(8);

function utf8Width(codePoint) {
  return codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
}

function utf8Length(str) {
  let bytes = 0;
  for (const char of str) bytes += utf8Width(char.codePointAt(0));
  return bytes;
}

function matLayout(item, taken) {
  const trace = item?.trace;
  checkShape(trace);
  const { name, hUnit, vUnit, segmentCount } = trace;
  const source = item.name === undefined ? name : item.name;
  if ([name, hUnit, vUnit, source].some((value) => typeof value !== 'string')) {
    throw new TypeError('export: trace name, units and MAT variable name must be strings');
  }
  const variable = matVariableName(source, taken);
  const range = exportRange(trace, item.first, item.count);
  const extra = item.extra ?? [];
  if (!Array.isArray(extra)) throw new TypeError('export: invalid extra MAT fields');
  const fields = [...FIELDS];
  const strings = [hUnit, vUnit, name];
  for (const pair of extra) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' ||
        !/^[a-z][a-z0-9_]{0,30}$/.test(pair[0]) || fields.includes(pair[0]) || typeof pair[1] !== 'string') {
      throw new TypeError('export: invalid extra MAT fields');
    }
    fields.push(pair[0]);
    strings.push(pair[1]);
  }
  const chars = strings.map((str) => ({ str, size: utf8Length(str) }));
  let dataLength = structFieldsLength(fields.length) + 2 * unnamedMatrixLength(8 * range.count) + 2 * SCALAR_MATRIX_LENGTH;
  for (const { size } of chars) dataLength += unnamedMatrixLength(size);
  const payloadLength = matrixPayloadLength(variable.length, dataLength);
  if (payloadLength > 0x7fffffff) {
    throw new RangeError(`export: MAT variable ${variable} exceeds 2 GB; use a shorter range or .dat`);
  }
  if (range.rows > 0x7fffffff || segmentCount > 0x7fffffff) {
    throw new RangeError(`export: MAT variable ${variable} exceeds the dimension limit`);
  }
  return { trace, variable, range, fields, chars, dataLength, payloadLength };
}

export function matByteLength(items) {
  if (!Array.isArray(items)) throw new TypeError('export: MAT items must be an array');
  const taken = new Set();
  let length = HEADER_BYTES;
  for (const item of items) length += 8 + matLayout(item, taken).payloadLength;
  return length;
}

function writeAscii(bytes, offset, str) {
  for (let i = 0; i < str.length; i++) bytes[offset + i] = str.charCodeAt(i);
}

function makeHeader(now) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new RangeError('export: now must be a valid Date');
  }
  const header = new Uint8Array(HEADER_BYTES);
  header.fill(0x20, 0, 116);
  writeAscii(header, 0, 'MATLAB 5.0 MAT-file, Platform: Oahu, Created on: ' + now.toISOString());
  new DataView(header.buffer).setUint16(124, 0x0100, true);
  writeAscii(header, 126, 'IM');
  return header;
}

function writeTag(view, offset, type, size) {
  if (size > 0 && size <= 4) {
    view.setUint32(offset, (size << 16) | type, true);
    return offset + 4;
  }
  view.setUint32(offset, type, true);
  view.setUint32(offset + 4, size, true);
  return offset + 8;
}

function tag(type, size) {
  const bytes = new Uint8Array(8);
  writeTag(new DataView(bytes.buffer), 0, type, size);
  return bytes;
}

function matrixPrefix(arrayClass, rows, cols, name, dataLength) {
  const bytes = new Uint8Array(8 + matrixPayloadLength(name.length, 0));
  const view = new DataView(bytes.buffer);
  writeTag(view, 0, MI_MATRIX, matrixPayloadLength(name.length, dataLength));
  const flags = writeTag(view, 8, MI_UINT32, 8);
  view.setUint32(flags, arrayClass, true);
  const dims = writeTag(view, 24, MI_INT32, 8);
  view.setInt32(dims, rows, true);
  view.setInt32(dims + 4, cols, true);
  writeAscii(bytes, writeTag(view, 40, MI_INT8, name.length), name);
  return bytes;
}

function fieldNames(fields) {
  const bytes = new Uint8Array(structFieldsLength(fields.length));
  const view = new DataView(bytes.buffer);
  view.setInt32(writeTag(view, 0, MI_INT32, 4), FIELD_WIDTH, true);
  const start = writeTag(view, 8, MI_INT8, FIELD_WIDTH * fields.length);
  for (let i = 0; i < fields.length; i++) writeAscii(bytes, start + i * FIELD_WIDTH, fields[i]);
  return bytes;
}

function putUtf8(bytes, index, codePoint, width) {
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) codePoint = 0xfffd;
  if (width === 1) {
    bytes[index] = codePoint;
    return;
  }
  for (let i = index + width - 1; i > index; i--) {
    bytes[i] = 0x80 | (codePoint & 0x3f);
    codePoint >>= 6;
  }
  bytes[index] = (0xff << (8 - width)) | codePoint;
}

function* charMatrix({ str, size }) {
  yield matrixPrefix(MX_CHAR, 1, str.length, '', elementLength(size));
  const inline = size <= 4;
  if (!inline) yield tag(MI_UTF8, size);
  let remaining = size;
  let bytes = inline ? tag(MI_UTF8, size) : new Uint8Array(Math.min(remaining, PART_LIMIT));
  let position = inline ? 4 : 0;
  for (const char of str) {
    const codePoint = char.codePointAt(0);
    const width = utf8Width(codePoint);
    if (position + width > bytes.length) {
      yield bytes.subarray(0, position);
      remaining -= position;
      bytes = new Uint8Array(Math.min(remaining, PART_LIMIT));
      position = 0;
    }
    putUtf8(bytes, position, codePoint, width);
    position += width;
  }
  yield bytes;
  if (!inline && padding(size)) yield new Uint8Array(padding(size));
}

function* scalarMatrix(value) {
  yield matrixPrefix(MX_DOUBLE, 1, 1, '', elementLength(8));
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setFloat64(writeTag(view, 0, MI_DOUBLE, 8), value, true);
  yield bytes;
}

function* waveformMatrix(trace, range, dt, withTime) {
  const { count, rows, first } = range;
  const { raw, gain, offset, segmentCount } = trace;
  yield matrixPrefix(MX_DOUBLE, rows, segmentCount, '', elementLength(8 * count));
  yield tag(MI_DOUBLE, 8 * count);
  if (!count) return;

  const doublesPerPart = PART_LIMIT / 8;
  let row = 0;
  let segment = 0;
  let time = withTime ? firstTime(trace, segment, first, dt) : 0;
  for (let start = 0; start < count; start += doublesPerPart) {
    const size = Math.min(doublesPerPart, count - start);
    const part = new Uint8Array(8 * size);
    const view = new DataView(part.buffer);
    if (withTime) {
      for (let i = 0; i < size; i++) {
        view.setFloat64(8 * i, time, true);
        if (++row === rows && ++segment < segmentCount) {
          time = segmentOrigin(trace, segment);
          row = 0;
        } else {
          time += dt;
        }
      }
    } else {
      for (let i = 0; i < size; i++) view.setFloat64(8 * i, gain * raw[first + start + i] - offset, true);
    }
    yield part;
  }
}

export function matParts(items, options = {}) {
  matByteLength(items);
  checkOptions(options);
  const { now = new Date() } = options;
  const header = makeHeader(now);
  const taken = new Set();
  const layouts = items.map((item) => {
    checkTrace(item.trace);
    return matLayout(item, taken);
  });
  return writeMat(layouts, header);
}

function* writeMat(layouts, header) {
  yield header;
  for (const { trace, variable, range, fields, chars, dataLength } of layouts) {
    const dt = nominalInterval(trace.dt);
    yield matrixPrefix(MX_STRUCT, 1, 1, variable, dataLength);
    yield fieldNames(fields);
    yield* waveformMatrix(trace, range, dt, true);
    yield* waveformMatrix(trace, range, dt, false);
    yield* scalarMatrix(dt);
    yield* scalarMatrix(trace.t0);
    for (const str of chars) yield* charMatrix(str);
  }
}


function dataLayout(item, taken) {
  const { trace, parts } = item;
  checkTraceData(trace);
  checkParts(parts, trace.count);
  const rows = parts.reduce((max, p) => Math.max(max, p.count), 0);
  const count = rows * parts.length;
  if (!Number.isSafeInteger(count)) throw new RangeError('export: MAT sample count is too large');
  const shape = {
    name: item.label ?? trace.name, count, segmentCount: parts.length,
    hUnit: trace.hUnit ?? '', vUnit: trace.vUnit ?? '',
  };
  const layout = matLayout({ trace: shape, name: item.name, extra: item.extra }, taken);
  const dt = exportInterval(trace);
  return { ...layout, trace, parts, rows, dt, t0: accumulate(parts[0].origin, dt, parts[0].steps) };
}

export function matDataByteLength(items) {
  if (!Array.isArray(items)) throw new TypeError('export: MAT items must be an array');
  const taken = new Set();
  return items.reduce((bytes, item) => bytes + 8 + dataLayout(item, taken).payloadLength, HEADER_BYTES);
}

function* doubleParts(count, valueAt, signal) {
  const limit = PART_LIMIT / 8;
  for (let first = 0; first < count; first += limit) {
    checkAborted(signal);
    const size = Math.min(limit, count - first);
    const part = new Uint8Array(8 * size);
    const view = new DataView(part.buffer);
    for (let i = 0; i < size; i++) view.setFloat64(8 * i, valueAt(first + i), true);
    yield part;
  }
}

async function* dataMatrix(layout, withTime, signal) {
  const { trace, parts, rows, dt } = layout;
  const size = 8 * rows * parts.length;
  yield matrixPrefix(MX_DOUBLE, rows, parts.length, '', elementLength(size));
  yield tag(MI_DOUBLE, size);
  const cache = { hold: new Map(), tile: -1 };
  const release = !withTime && parts.some((part) => part.count) ? trace.reserveRawRead?.() : null;
  try {
    for (const part of parts) {
      if (withTime) {
        let time = accumulate(part.origin, dt, part.steps);
        yield* doubleParts(part.count, () => {
          const value = time;
          time += dt;
          return value;
        }, signal);
      } else {
        for await (const samples of sampleBlocks(trace, part.index, part.count, signal, cache)) {
          const valueAt = trace.header === null ? (i) => samples[i] : (i) => trace.gain * samples[i] - trace.offset;
          yield* doubleParts(samples.length, valueAt, signal);
        }
      }
      yield* doubleParts(rows - part.count, () => NaN, signal);
    }
  } finally {
    cache.hold.clear();
    release?.();
  }
}

/** MAT v5 for computed TraceData, with bounded reads and NaN padding for ragged sequences. */
export async function* matDataParts(items, { now = new Date(), signal } = {}) {
  if (!Array.isArray(items)) throw new TypeError('export: MAT items must be an array');
  const taken = new Set();
  checkAborted(signal);
  yield makeHeader(now);
  for (const item of items) {
    const l = dataLayout(item, taken);
    checkAborted(signal);
    yield matrixPrefix(MX_STRUCT, 1, 1, l.variable, l.dataLength);
    yield fieldNames(l.fields);
    yield* dataMatrix(l, true, signal);
    yield* dataMatrix(l, false, signal);
    yield* scalarMatrix(l.dt);
    yield* scalarMatrix(l.t0);
    for (const str of l.chars) yield* charMatrix(str);
  }
}
