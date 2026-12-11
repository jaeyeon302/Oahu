// TRC sample decoding shared by range readers. Offsets in a plan are relative to the TRC entry.

export const BLOCK_SAMPLES = 262144;
const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Sample indices for a closed measurement window, before clamping to the valid record. */
export function windowSampleBounds(t0, dt, { tStart, tEnd }) {
  const edge = 1e-6; // Allow for rounding at nominal sample coordinates.
  return [Math.ceil((tStart - t0) / dt - edge), Math.floor((tEnd - t0) / dt + edge) + 1];
}

// Use reuseBytes only when the caller owns the read buffer and can keep it as a sample view.
export function decodeCodes(bytes, { word, littleEndian, reuseBytes = false }, out) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected Uint8Array sample bytes');
  const Type = word ? Int16Array : Int8Array;
  const count = Math.floor(bytes.byteLength / Type.BYTES_PER_ELEMENT);
  const native = !word || (littleEndian === HOST_LITTLE_ENDIAN && bytes.byteOffset % 2 === 0);
  if (out == null && reuseBytes && native) return new Type(bytes.buffer, bytes.byteOffset, count);
  out ??= new Type(count);
  if (!(out instanceof Type) || out.length < count) throw new RangeError('Invalid code output buffer');
  if (native) {
    out.set(new Type(bytes.buffer, bytes.byteOffset, count));
  } else {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < count; i++) out[i] = view.getInt16(2 * i, littleEndian);
  }
  return out.length === count ? out : out.subarray(0, count);
}

export function codesToValues(codes, { gain, offset }, out = new Float64Array(codes.length)) {
  if (!(out instanceof Float64Array) || out.length < codes.length) {
    throw new RangeError('Invalid physical value output buffer');
  }
  for (let i = 0; i < codes.length; i++) out[i] = gain * codes[i] - offset;
  return out.length === codes.length ? out : out.subarray(0, codes.length);
}

function index(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Plan a half-open range in stored sample indices. With a zero-based segment, first is local
 * to that segment. With no segment, first is record-relative. The inclusive WAVEDESC validity
 * bounds apply within each segment. Blocks never span a segment boundary.
 *
 * Plans can be iterated again for replay. Block first is always record-relative. Byte ranges
 * start on sample boundaries relative to dataStart, which can itself be odd. An extra trailing
 * byte in WAVE_ARRAY_1 is outside the declared sample count and is never read.
 */
export function blockPlan(header, { first = 0, count, segment, block = BLOCK_SAMPLES } = {}) {
  const { dataStart, word, count: size, segmentCount = 1, header: desc = {} } = header;
  const perSegment = size / segmentCount;
  const width = word ? 2 : 1;
  if (!index(size) || !index(segmentCount) || !segmentCount || !index(perSegment) || !index(dataStart) ||
      !index(dataStart + size * width)) throw new RangeError('Invalid TRC sample layout');
  if (segment != null && (!index(segment) || segment >= segmentCount)) {
    throw new RangeError('TRC segment out of range');
  }
  const scope = segment == null ? size : perSegment;
  count ??= Math.max(0, scope - first);
  if (!index(first) || !index(count) || !index(first + count) || !index(block) || !block) {
    throw new RangeError('Invalid TRC sample range or block size');
  }
  const base = (segment ?? 0) * perSegment;
  const start = base + Math.min(first, scope);
  const end = base + Math.min(first + count, scope);
  const validFirst = Math.min(perSegment, Math.max(0, desc.FIRST_VALID_PNT ?? 0));
  const validEnd = Math.min(perSegment, (desc.LAST_VALID_PNT ?? perSegment - 1) + 1);
  return {
    *[Symbol.iterator]() {
      if (start >= end || validFirst >= validEnd) return;
      let index = 0;
      const lastSegment = Math.floor((end - 1) / perSegment);
      for (let s = Math.floor(start / perSegment); s <= lastSegment; s++) {
        const segmentStart = s * perSegment;
        const stop = Math.min(end, segmentStart + validEnd);
        for (let at = Math.max(start, segmentStart + validFirst); at < stop; at += block) {
          const count = Math.min(block, stop - at);
          yield { index: index++, first: at, count, segment: s,
            offset: dataStart + at * width, length: count * width };
        }
      }
    },
  };
}

/**
 * A cancellation flag with AbortController's shape ({ signal: { aborted }, abort() }), where
 * AbortController is missing (the JavaScriptCore shell the tests also run in); the platform's
 * one where it exists (browsers, Workers, Node).
 */
export function createAbort() {
  if (typeof AbortController === 'function') return new AbortController();
  const listeners = new Set();
  const signal = { aborted: false, reason: undefined,
    addEventListener(type, listen) { if (type === 'abort') listeners.add(listen); },
    removeEventListener(type, listen) { if (type === 'abort') listeners.delete(listen); },
  };
  return { signal, abort(reason) {
    if (signal.aborted) return;
    signal.aborted = true;
    signal.reason = reason;
    for (const listen of listeners) listen({ type: 'abort', target: signal });
    listeners.clear();
  } };
}

export function checkAborted(signal) {
  if (signal?.aborted) {
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    throw error;
  }
}

export async function readBlocks(source, entry, header, plan, onBlock, { signal } = {}) {
  checkAborted(signal);
  for (const { index, first, offset, length } of plan) {
    try {
      const bytes = await source.read(entry.offset + offset, length);
      checkAborted(signal);
      if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length) {
        throw new Error(`Short TRC read at byte ${entry.offset + offset}: expected ${length} bytes`);
      }
      const codes = decodeCodes(bytes, header);
      await onBlock({ index, first, codes, values: codesToValues(codes, header) });
    } catch (error) {
      checkAborted(signal);
      throw error;
    }
    checkAborted(signal);
  }
}
