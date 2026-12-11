// Parser for LeCroy .trc waveform files (WAVEDESC templates LECROY_2_2, LECROY_2_3, LECROY_2_4).
// DOM-free: runs in browsers and in macOS JavaScriptCore (no TextDecoder, no BigInt, no Node APIs).
//
// File layout: an optional block header ("#", one hex digit N, then N decimal digits), the WAVEDESC
// descriptor (346 bytes), then the blocks whose byte lengths the descriptor lists, in this order:
//   USER_TEXT, RES_DESC1, TRIGTIME_ARRAY, RIS_TIME_ARRAY, RES_ARRAY1, WAVE_ARRAY_1, WAVE_ARRAY_2,
//   RES_ARRAY2, RES_ARRAY3
// (vendor template and MAUI Remote Control manual 6-22; absent blocks have length 0).
// Every multi-byte value uses the byte order given by COMM_ORDER.
//   Physical value:  y = VERTICAL_GAIN * raw - VERTICAL_OFFSET
//   Single sweep:    t = HORIZ_OFFSET + i * HORIZ_INTERVAL
//   Sequence:        t = TRIGGER_OFFSET[s] + j * HORIZ_INTERVAL   (segment s, index j inside it)

/** @typedef {import('./types.js').Trace} Trace */

const MARKER = 'WAVEDESC';
const MARKER_SEARCH_LIMIT = 512;   // WAVEDESC starts after an 11..17-byte block header, if any.
const DESC_LEN = 346;              // Bytes of WAVEDESC this parser reads (WAVE_SOURCE ends at 346).
const TRIGTIME_ENTRY = 16;         // Per segment: TRIGGER_TIME f64, TRIGGER_OFFSET f64.
const KNOWN_TEMPLATES = ['LECROY_2_2', 'LECROY_2_3', 'LECROY_2_4'];

const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

// LECROY_2_3 WAVEDESC fields: [offset, name, type]. Words and enums are read unsigned: none is
// meaningfully negative, and RESERVED1/RESERVED2 are the two halves of a u32 (= WAVE_ARRAY_COUNT).
const FIELDS = [
  [0, 'DESCRIPTOR_NAME', 'str16'],
  [16, 'TEMPLATE_NAME', 'str16'],
  [32, 'COMM_TYPE', 'u16'],           // 0 = byte (int8), 1 = word (int16)
  [34, 'COMM_ORDER', 'u16'],          // 0 = HIFIRST (big-endian), 1 = LOFIRST (little-endian)
  [36, 'WAVE_DESCRIPTOR', 'i32'],     // Block and array lengths in bytes (0 = absent).
  [40, 'USER_TEXT', 'i32'],
  [44, 'RES_DESC1', 'i32'],
  [48, 'TRIGTIME_ARRAY', 'i32'],
  [52, 'RIS_TIME_ARRAY', 'i32'],
  [56, 'RES_ARRAY1', 'i32'],
  [60, 'WAVE_ARRAY_1', 'i32'],
  [64, 'WAVE_ARRAY_2', 'i32'],
  [68, 'RES_ARRAY2', 'i32'],
  [72, 'RES_ARRAY3', 'i32'],
  [76, 'INSTRUMENT_NAME', 'str16'],
  [92, 'INSTRUMENT_NUMBER', 'i32'],
  [96, 'TRACE_LABEL', 'str16'],
  [112, 'RESERVED1', 'u16'],
  [114, 'RESERVED2', 'u16'],
  [116, 'WAVE_ARRAY_COUNT', 'i32'],
  [120, 'PNTS_PER_SCREEN', 'i32'],
  [124, 'FIRST_VALID_PNT', 'i32'],
  [128, 'LAST_VALID_PNT', 'i32'],
  [132, 'FIRST_POINT', 'i32'],
  [136, 'SPARSING_FACTOR', 'i32'],
  [140, 'SEGMENT_INDEX', 'i32'],
  [144, 'SUBARRAY_COUNT', 'i32'],
  [148, 'SWEEPS_PER_ACQ', 'i32'],
  [152, 'POINTS_PER_PAIR', 'u16'],
  [154, 'PAIR_OFFSET', 'u16'],
  [156, 'VERTICAL_GAIN', 'f32'],
  [160, 'VERTICAL_OFFSET', 'f32'],
  [164, 'MAX_VALUE', 'f32'],          // Raw code at the top grid edge, not a physical value.
  [168, 'MIN_VALUE', 'f32'],          // Raw code at the bottom grid edge.
  [172, 'NOMINAL_BITS', 'u16'],
  [174, 'NOM_SUBARRAY_COUNT', 'u16'],
  [176, 'HORIZ_INTERVAL', 'f32'],
  [180, 'HORIZ_OFFSET', 'f64'],
  [188, 'PIXEL_OFFSET', 'f64'],
  [196, 'VERTUNIT', 'str48'],
  [244, 'HORUNIT', 'str48'],
  [292, 'HORIZ_UNCERTAINTY', 'f32'],
  [296, 'TRIGGER_TIME', 'time'],
  [312, 'ACQ_DURATION', 'f32'],
  [316, 'RECORD_TYPE', 'u16'],
  [318, 'PROCESSING_DONE', 'u16'],
  [320, 'RESERVED5', 'u16'],
  [322, 'RIS_SWEEPS', 'u16'],
  [324, 'TIMEBASE', 'u16'],
  [326, 'VERT_COUPLING', 'u16'],
  [328, 'PROBE_ATT', 'f32'],
  [332, 'FIXED_VERT_GAIN', 'u16'],
  [334, 'BANDWIDTH_LIMIT', 'u16'],
  [336, 'VERTICAL_VERNIER', 'f32'],
  [340, 'ACQ_VERT_OFFSET', 'f32'],
  [344, 'WAVE_SOURCE', 'u16'],
];

// Enumerations of the vendor template (codes outside a table decode to '').
const RECORD_TYPES = ['single_sweep', 'interleaved', 'histogram', 'graph', 'filter_coefficient',
  'complex', 'extrema', 'sequence_obsolete', 'centered_RIS', 'peak_detect'];
const PROCESSING = ['no_processing', 'fir_filter', 'interpolated', 'sparsed', 'autoscaled',
  'no_result', 'rolling', 'cumulative'];
const VERT_COUPLINGS = ['DC_50_Ohms', 'ground', 'DC_1MOhm', 'ground', 'AC_1MOhm'];
const BANDWIDTH_LIMITS = ['off', 'on'];
const WAVE_SOURCES = { 0: 'CHANNEL_1', 1: 'CHANNEL_2', 2: 'CHANNEL_3', 3: 'CHANNEL_4', 9: 'UNKNOWN' };

/** Code k of a 1-2-5 enumeration: {1,2,5}[k mod 3] * 10^(floor(k/3) + exp0), parsed exactly. */
function step125(k, exp0) {
  return Number(`${[1, 2, 5][k % 3]}e${Math.floor(k / 3) + exp0}`);
}

/** Bytes up to the first NUL (vendor strings may carry junk after it), as Latin-1. */
function readString(bytes, start, length) {
  let s = '';
  for (let k = start; k < start + length && bytes[k] !== 0; k++) s += String.fromCharCode(bytes[k]);
  return s;
}

/**
 * Shortest decimal that rounds to the same float32 (7.99999995e-8 -> 8e-8). HORIZ_INTERVAL is
 * stored as float32; the nominal value avoids a drift of up to ~1 sample over 20 M points.
 */
export function nominalFloat32(f) {
  if (!Number.isFinite(f) || f === 0) return f;
  const exponent = Number(f.toExponential().split('e')[1]);
  for (let digits = 1; digits <= 9; digits++) {
    const nearest = Number(f.toPrecision(digits));
    if (Math.fround(nearest) === f) return nearest;
    // At a power of two the float32 rounding interval is asymmetric, so the other adjacent decimal
    // with the same digit count can round back when the nearest one does not (2^-96 -> 1.2621775e-29).
    const place = exponent - digits + 1;
    const coefficient = Math.round(nearest / 10 ** place);
    const adjacent = Number(`${coefficient + (nearest < f ? 1 : -1)}e${place}`);
    if (Math.fround(adjacent) === f) return adjacent;
  }
  return f;
}

function findMarker(bytes) {
  const last = Math.min(MARKER_SEARCH_LIMIT, bytes.length - MARKER.length);
  outer: for (let i = 0; i <= last; i++) {
    for (let k = 0; k < MARKER.length; k++) {
      if (bytes[i + k] !== MARKER.charCodeAt(k)) continue outer;
    }
    return i;
  }
  return -1;
}

function readHeader(bytes, dv, w, le) {
  const header = {};
  for (const [off, name, type] of FIELDS) {
    const p = w + off;
    switch (type) {
      case 'str16': header[name] = readString(bytes, p, 16); break;
      case 'str48': header[name] = readString(bytes, p, 48); break;
      case 'u16': header[name] = dv.getUint16(p, le); break;
      case 'i32': header[name] = dv.getInt32(p, le); break;
      case 'f32': header[name] = dv.getFloat32(p, le); break;
      case 'f64': header[name] = dv.getFloat64(p, le); break;
      case 'time': header[name] = {
        seconds: dv.getFloat64(p, le),
        minutes: bytes[p + 8],
        hours: bytes[p + 9],
        days: bytes[p + 10],
        months: bytes[p + 11],
        year: dv.getUint16(p + 12, le),
      }; break;
    }
  }
  header.RECORD_TYPE_NAME = RECORD_TYPES[header.RECORD_TYPE] ?? '';
  header.PROCESSING_DONE_NAME = PROCESSING[header.PROCESSING_DONE] ?? '';
  header.VERT_COUPLING_NAME = VERT_COUPLINGS[header.VERT_COUPLING] ?? '';
  header.BANDWIDTH_LIMIT_NAME = BANDWIDTH_LIMITS[header.BANDWIDTH_LIMIT] ?? '';
  header.WAVE_SOURCE_NAME = WAVE_SOURCES[header.WAVE_SOURCE] ?? '';
  // Seconds per division; codes 0..47 = 1 ps .. 5 ks, 100 = EXTERNAL (null).
  header.TIMEBASE_PER_DIV = header.TIMEBASE <= 47 ? step125(header.TIMEBASE, -12) : null;
  // VERTUNIT per division; codes 0..27 = 1 u .. 1 k (the template names say V for every unit).
  header.FIXED_VERT_GAIN_PER_DIV = header.FIXED_VERT_GAIN <= 27 ? step125(header.FIXED_VERT_GAIN, -6) : null;
  return header;
}

/** Copy `count` samples at `start` into a new 0-aligned typed array in host byte order. */
function copySamples(bytes, start, count, word, le) {
  if (!word) return new Int8Array(bytes.slice(start, start + count).buffer);
  const copy = bytes.slice(start, start + count * 2); // own buffer: also fixes odd start offsets
  if (le !== HOST_LITTLE_ENDIAN) {
    for (let k = 0; k < copy.length; k += 2) {
      const b = copy[k];
      copy[k] = copy[k + 1];
      copy[k + 1] = b;
    }
  }
  return new Int16Array(copy.buffer);
}

/**
 * Parse a .trc file (or the bytes of one .trc entry of a LabNotebook).
 * Throws an Error when WAVEDESC is missing, the format is unsupported or the data are truncated.
 * @param {Uint8Array} bytes
 * @param {{name?: string}} [opts]  name: trace name such as "C1" (a ".trc" extension is dropped).
 * @returns {Trace}
 */
export function parseTrc(bytes, opts = {}) {
  const t = parseTrcHeader(bytes, bytes.length, opts);
  const { dataStart, word, littleEndian, ...trace } = t;
  return { ...trace, raw: copySamples(bytes, dataStart, t.count, word, littleEndian) };
}

/**
 * Parse only the header part of a .trc whose total size is `totalSize`, from its first bytes.
 * Used to stream large traces: the samples are then read in ranges starting at `dataStart`.
 * `head` must contain at least the descriptor, user text and trigger-time blocks; when it is too
 * short the thrown Error carries `needBytes` (read that many bytes and call again; a head shorter
 * than the descriptor first gets the descriptor size, then the size of the blocks it declares).
 * @param {Uint8Array} head      first bytes of the trace (the whole trace also works)
 * @param {number} totalSize     size of the whole .trc in bytes
 * @param {{name?: string}} [opts]
 * @returns {Omit<Trace, 'raw'> & {dataStart: number, word: boolean, littleEndian: boolean}}
 *          dataStart is the byte offset of WAVE_ARRAY_1 from the start of the trace.
 */
export function parseTrcHeader(head, totalSize, opts = {}) {
  const bytes = head;
  const name = (opts.name ?? '').replace(/\.trc$/i, '');
  const what = name ? `TRC ${name}` : 'TRC';
  // A thrown Error and every warning also carry an issue {code, vars} (js/parser-messages.js).
  const fail = (msg, code, vars) => { throw Object.assign(new Error(`${what}: ${msg}`), { issue: { code, vars } }); };
  const needMore = (n) => {
    const e = new Error(`${what}: header needs ${n} bytes, got ${bytes.length}`);
    e.needBytes = n;
    throw e;
  };

  const w = findMarker(bytes);
  if (w < 0) {
    fail(`"${MARKER}" not found in the first ${MARKER_SEARCH_LIMIT} bytes (not a LeCroy waveform)`,
      'trc.noMarker', { limit: MARKER_SEARCH_LIMIT });
  }
  if (totalSize - w < DESC_LEN) {
    fail(`truncated: the descriptor needs ${DESC_LEN} bytes at offset ${w}, only ${totalSize - w} present`,
      'trc.truncatedDescriptor', { need: DESC_LEN, offset: w, have: totalSize - w });
  }
  if (bytes.length - w < DESC_LEN) needMore(w + DESC_LEN);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // COMM_ORDER is written in its own byte order: 00 00 = HIFIRST, 01 00 = LOFIRST.
  const order = dv.getUint16(w + 34, true);
  if (order !== 0 && order !== 1) fail(`unsupported COMM_ORDER ${order}`, 'trc.commOrder', { value: order });
  const le = order === 1;
  const h = readHeader(bytes, dv, w, le);
  if (h.COMM_TYPE !== 0 && h.COMM_TYPE !== 1) fail(`unsupported COMM_TYPE ${h.COMM_TYPE}`, 'trc.commType', { value: h.COMM_TYPE });
  const word = h.COMM_TYPE === 1;
  const bytesPerSample = word ? 2 : 1;

  const lengths = ['WAVE_DESCRIPTOR', 'USER_TEXT', 'RES_DESC1', 'TRIGTIME_ARRAY', 'RIS_TIME_ARRAY',
    'RES_ARRAY1', 'WAVE_ARRAY_1', 'WAVE_ARRAY_2', 'RES_ARRAY2', 'RES_ARRAY3'];
  for (const k of lengths) if (h[k] < 0) fail(`negative ${k} (${h[k]})`, 'trc.negativeLength', { field: k, value: h[k] });
  if (h.WAVE_DESCRIPTOR < DESC_LEN) {
    fail(`WAVE_DESCRIPTOR ${h.WAVE_DESCRIPTOR} is shorter than ${DESC_LEN} bytes`,
      'trc.shortDescriptor', { value: h.WAVE_DESCRIPTOR, min: DESC_LEN });
  }
  // Every block follows the previous one; check that the whole section is present.
  const end = lengths.reduce((pos, k) => pos + h[k], w);
  if (end > totalSize) {
    fail(`truncated: the descriptor declares ${end - w} bytes from offset ${w}, only ${totalSize - w} present`,
      'trc.truncated', { need: end - w, offset: w, have: totalSize - w });
  }
  const trigStart = w + h.WAVE_DESCRIPTOR + h.USER_TEXT + h.RES_DESC1;
  const dataStart = trigStart + h.TRIGTIME_ARRAY + h.RIS_TIME_ARRAY + h.RES_ARRAY1;
  if (trigStart + h.TRIGTIME_ARRAY > bytes.length) needMore(trigStart + h.TRIGTIME_ARRAY);

  const count = h.WAVE_ARRAY_COUNT;
  if (count < 0) fail(`negative WAVE_ARRAY_COUNT (${count})`, 'trc.negativeCount', { value: count });
  // A populated record needs a usable time axis and distinct physical levels.
  if (count > 0 && (!Number.isFinite(h.HORIZ_INTERVAL) || h.HORIZ_INTERVAL <= 0)) {
    fail(`HORIZ_INTERVAL must be finite and positive (got ${h.HORIZ_INTERVAL})`, 'trc.badInterval', { value: h.HORIZ_INTERVAL });
  }
  if (count > 0 && (!Number.isFinite(h.VERTICAL_GAIN) || h.VERTICAL_GAIN === 0)) {
    fail(`VERTICAL_GAIN must be finite and nonzero (got ${h.VERTICAL_GAIN})`, 'trc.badGain', { value: h.VERTICAL_GAIN });
  }
  if (count * bytesPerSample > h.WAVE_ARRAY_1) {
    fail(`WAVE_ARRAY_COUNT ${count} needs ${count * bytesPerSample} bytes, WAVE_ARRAY_1 has ${h.WAVE_ARRAY_1}`,
      'trc.shortData', { count, need: count * bytesPerSample, have: h.WAVE_ARRAY_1 });
  }

  const warnings = [];
  const issues = []; // issues[i]: {code, vars} of warnings[i]
  const warn = (text, code, vars) => { warnings.push(text); issues.push({ code, vars }); };
  if (!KNOWN_TEMPLATES.includes(h.TEMPLATE_NAME)) {
    warn(`unknown TEMPLATE_NAME "${h.TEMPLATE_NAME}"; read with the LECROY_2_3 layout`,
      'trc.unknownTemplate', { template: h.TEMPLATE_NAME });
  }
  if (count * bytesPerSample < h.WAVE_ARRAY_1) {
    warn(`WAVE_ARRAY_1 has ${h.WAVE_ARRAY_1 - count * bytesPerSample} bytes beyond WAVE_ARRAY_COUNT; ignored`,
      'trc.extraData', { bytes: h.WAVE_ARRAY_1 - count * bytesPerSample });
  }
  if (h.RIS_TIME_ARRAY > 0) {
    warn(`RIS_TIME_ARRAY present (${h.RIS_TIME_ARRAY} bytes); RIS interleaving is not applied to the time axis`,
      'trc.ris', { bytes: h.RIS_TIME_ARRAY });
  }
  if (h.WAVE_ARRAY_2 > 0) {
    warn(`WAVE_ARRAY_2 present (${h.WAVE_ARRAY_2} bytes, e.g. FFT imaginary part, extrema floor or peak-detect pairs); ignored`,
      'trc.array2', { bytes: h.WAVE_ARRAY_2 });
  }
  // Saved traces end exactly at `end`. Template 2_4 puts the part of a trace beyond 2 GB in a
  // second "#N" + WAVEDESC2 section after it, which this parser does not read.
  if (end < totalSize) {
    warn(`${totalSize - end} bytes after the waveform section not read (a template 2_4 trace over 2 GB continues there)`,
      'trc.trailing', { bytes: totalSize - end });
  }

  let segmentCount = h.SUBARRAY_COUNT;
  if (segmentCount < 1 || count % segmentCount !== 0) {
    warn(`SUBARRAY_COUNT ${segmentCount} does not divide WAVE_ARRAY_COUNT ${count}; read as one segment`,
      'trc.segmentCount', { segments: segmentCount, count });
    segmentCount = 1;
  }
  if (h.TRIGTIME_ARRAY % TRIGTIME_ENTRY !== 0) {
    warn(`TRIGTIME_ARRAY length ${h.TRIGTIME_ARRAY} is not a multiple of ${TRIGTIME_ENTRY}`,
      'trc.trigLength', { bytes: h.TRIGTIME_ARRAY, entry: TRIGTIME_ENTRY });
  }
  // Each segment of a populated sequence starts at its own trigger offset. When the block is short
  // or an offset is not finite, the trace is still shown: those segments start at HORIZ_OFFSET
  // (the record's first time), with a warning (triggerFallback), rather than refusing the trace.
  // After this, every segment below segmentCount has a finite triggerOffset whenever `segments`
  // is not empty, so segmentStart, export.js and align.js need no checks of their own.
  const triggerCount = Math.floor(h.TRIGTIME_ARRAY / TRIGTIME_ENTRY);
  const segments = [];
  for (let s = 0; s < triggerCount; s++) {
    const p = trigStart + s * TRIGTIME_ENTRY;
    segments.push({ triggerTime: dv.getFloat64(p, le), triggerOffset: dv.getFloat64(p + 8, le) });
  }
  let triggerFallback = false;
  if (count > 0 && (segmentCount > 1 || triggerCount > 0)) {
    const missing = Math.max(0, segmentCount - triggerCount);
    const bad = [];
    for (let s = 0; s < segmentCount; s++) {
      if (s >= triggerCount) {
        segments.push({ triggerTime: 0, triggerOffset: h.HORIZ_OFFSET });
      } else if (!Number.isFinite(segments[s].triggerOffset)) {
        bad.push(s + 1);
        segments[s] = { triggerTime: Number.isFinite(segments[s].triggerTime) ? segments[s].triggerTime : 0, triggerOffset: h.HORIZ_OFFSET };
      }
    }
    if (missing) {
      warn(`TRIGTIME_ARRAY has ${triggerCount} entries for ${segmentCount} segments; the others start at HORIZ_OFFSET`,
        'trc.trigMissing', { entries: triggerCount, segments: segmentCount });
    }
    if (bad.length) {
      warn(`TRIGTIME_ARRAY has a nonfinite trigger offset for segment ${bad.join(', ')}; it starts at HORIZ_OFFSET`,
        'trc.trigBad', { segments: bad.join(', ') });
    }
    triggerFallback = missing > 0 || bad.length > 0;
  }
  if (triggerCount && triggerCount !== segmentCount && !triggerFallback) {
    warn(`TRIGTIME_ARRAY has ${triggerCount} segments, SUBARRAY_COUNT says ${segmentCount}`,
      'trc.trigCount', { entries: triggerCount, segments: segmentCount });
  }
  // Points need a finite start time and offset to be drawn; such a trace is still listed. The
  // segments of a sequence start at their own trigger offsets: HORIZ_OFFSET only matters for
  // one segment, or for segments that fell back to it (triggerFallback).
  if (count > 0 && !Number.isFinite(h.HORIZ_OFFSET) && (segmentCount === 1 || triggerFallback)) {
    warn(`HORIZ_OFFSET is not finite (${h.HORIZ_OFFSET}); ${segmentCount === 1 ? 'the trace has' : 'the segments that start there have'} no time axis`,
      'trc.badStart', { value: h.HORIZ_OFFSET });
  }
  if (count > 0 && !Number.isFinite(h.VERTICAL_OFFSET)) {
    warn(`VERTICAL_OFFSET is not finite (${h.VERTICAL_OFFSET}); its values cannot be computed`,
      'trc.badOffset', { value: h.VERTICAL_OFFSET });
  }

  return {
    name,
    template: h.TEMPLATE_NAME,
    dataStart,
    word,
    littleEndian: le,
    count,
    segmentCount,
    pointsPerSegment: count / segmentCount,
    gain: h.VERTICAL_GAIN,
    offset: h.VERTICAL_OFFSET,
    dt: nominalFloat32(h.HORIZ_INTERVAL),
    t0: h.HORIZ_OFFSET,
    vUnit: h.VERTUNIT,
    hUnit: h.HORUNIT,
    nominalBits: h.NOMINAL_BITS,
    segments,
    triggerFallback,
    header: h,
    warnings,
    issues,
  };
}

/**
 * Read and parse only the header part of a .trc of `totalSize` bytes (see parseTrcHeader), with
 * `read(length)` giving its first `length` bytes: `first` bytes, then more while the header asks
 * for them (long user text, many sequence segments). `headerOnly` avoids fetching sample bytes.
 * @param {(length:number) => Promise<Uint8Array>} read
 * @param {number} totalSize
 * @param {{name?: string, headerOnly?: boolean}} [opts]
 * @param {number} [first]
 */
export async function readTrcHeader(read, totalSize, opts = {}, first = 64 * 1024) {
  // Include the usual block header and the marker before asking for the exact descriptor length.
  let length = Math.min(opts.headerOnly ? 17 + MARKER.length : first, totalSize);
  let attempts = 0;
  for (;;) {
    try {
      return parseTrcHeader(await read(length), totalSize, opts);
    } catch (e) {
      const searchEnd = Math.min(totalSize, MARKER_SEARCH_LIMIT + MARKER.length);
      if (opts.headerOnly && e.issue?.code === 'trc.noMarker' && length < searchEnd) {
        // A later marker still has a full descriptor before its first sample.
        length = Math.min(searchEnd, length - MARKER.length + 1 + DESC_LEN);
        continue;
      }
      // needBytes grows with each answer (descriptor, then the blocks it declares): a few rounds.
      if (!e.needBytes || e.needBytes <= length || attempts++ >= 3) throw e;
      length = e.needBytes;
    }
  }
}

/** Physical value of point i (all segments concatenated): gain * raw[i] - offset. NaN when out of range. */
export function valueAt(trace, i) {
  return trace.gain * trace.raw[i] - trace.offset;
}

/** Time of the first point of segment s: its TRIGGER_OFFSET for sequence data, else HORIZ_OFFSET. */
function segmentStart(trace, s) {
  const seg = trace.segments[s];
  return seg ? seg.triggerOffset : trace.t0;
}

/** Time in seconds of point i (global index over all segments; segment = floor(i / pointsPerSegment)). */
export function timeAt(trace, i) {
  const s = Math.floor(i / trace.pointsPerSegment);
  return segmentStart(trace, s) + (i - s * trace.pointsPerSegment) * trace.dt;
}

/**
 * Indices i with start <= i < end, clamped to [0, count]; end below start gives an empty range.
 * Fractional bounds are rounded up (a fractional index would read raw[1.5] = undefined).
 */
function clampRange(count, start, end) {
  const s = Math.min(Math.max(Math.ceil(start), 0), count);
  return [s, Math.min(Math.max(Math.ceil(end), s), count)];
}

/**
 * Physical values of points [start, end).
 * @returns {Float64Array}
 */
export function toPhysical(trace, start = 0, end = trace.count) {
  const [s, e] = clampRange(trace.count, start, end);
  const { raw, gain, offset } = trace;
  const out = new Float64Array(e - s);
  for (let k = 0; k < out.length; k++) out[k] = gain * raw[s + k] - offset;
  return out;
}

/**
 * Times in seconds of points [start, end); identical to timeAt for each point.
 * @returns {Float64Array}
 */
export function timeAxis(trace, start = 0, end = trace.count) {
  const [s, e] = clampRange(trace.count, start, end);
  const { pointsPerSegment: pps, dt } = trace;
  const out = new Float64Array(e - s);
  let i = s;
  while (i < e) {
    const seg = Math.floor(i / pps);
    const segEnd = Math.min(e, (seg + 1) * pps);
    const t0 = segmentStart(trace, seg);
    for (let j = i - seg * pps; i < segEnd; i++, j++) out[i - s] = t0 + j * dt;
  }
  return out;
}
