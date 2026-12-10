// Byte pieces for synthetic LabNotebook files. Keep these helpers usable in JavaScriptCore.
import { ascii, buildTrc, concat, XPCF_MAGIC } from '../tests/fixtures.js';

export const NOTEBOOK_HEADER_BYTES = 80;
const UINT32_RANGE = 2 ** 32;
const MAX_SAMPLE_BYTES = 0x7fffffff;
const MAX_SEGMENTS = 0xffff;
const TYPE_BY_EXT = { lss: 1, trc: 2, xml: 4, png: 6 };
const ATTR_BY_TYPE = { 1: 1, 2: 1, 4: 8, 6: 32 };
const FILE_PATH = 'D:\\Temp\\LabNotebookTemp\\MyLabNotebook\\Default\\{00000000-0000-0000-0000-000000000000}\\';
const XML_ESCAPES = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };

function checkUnsigned(value, name, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be an integer from 0 to ${max}`);
  }
}

export function byteSum(bytes) {
  let sum = 0;
  for (const byte of bytes) sum += byte;
  return sum;
}

function putUint64(view, offset, value) {
  view.setUint32(offset, value % UINT32_RANGE, true);
  view.setUint32(offset + 4, Math.floor(value / UINT32_RANGE), true);
}

/** XPCF version 1 header. Offsets and lengths are exact, nonnegative safe integers. */
export function buildNotebookHeader({ dirOffset, dirLength, dirChecksum }) {
  checkUnsigned(dirOffset, 'Directory offset');
  checkUnsigned(dirLength, 'Directory length');
  checkUnsigned(dirChecksum, 'Directory checksum');
  checkUnsigned(dirOffset + dirLength, 'Notebook length');
  if (dirOffset < NOTEBOOK_HEADER_BYTES) throw new RangeError('Directory offset overlaps the XPCF header');

  const header = new Uint8Array(NOTEBOOK_HEADER_BYTES);
  header.set(XPCF_MAGIC);
  const view = new DataView(header.buffer);
  view.setUint32(0x18, 1, true);
  putUint64(view, 0x20, NOTEBOOK_HEADER_BYTES);
  putUint64(view, 0x28, dirOffset);
  putUint64(view, 0x30, dirLength);
  putUint64(view, 0x38, dirChecksum);
  putUint64(view, 0x40, NOTEBOOK_HEADER_BYTES);
  putUint64(view, 0x48, dirOffset - NOTEBOOK_HEADER_BYTES);
  putUint64(view, 0x10, byteSum(header)); // The checksum field is zero until this write.
  return header;
}

/** ASCII directory for contiguous files in write order, each with {name, size, type?}. */
export function buildDirectory(files) {
  let offset = 0;
  const entries = files.map(({ name, size, type }, index) => {
    if (typeof name !== 'string' || !/^[\x20-\x7e]+$/.test(name)) {
      throw new Error('Directory filenames must be nonempty printable ASCII');
    }
    const filename = name.replace(/[&"<>]/g, (char) => XML_ESCAPES[char]);
    const extension = name.split('.').pop().toLowerCase();
    type ??= Object.hasOwn(TYPE_BY_EXT, extension) ? TYPE_BY_EXT[extension] : 0;
    checkUnsigned(type, 'Entry type');
    checkUnsigned(size, `Size of ${name}`);
    const entry = `<XPCFEntry index="${index}" filename="${filename}" ` +
      `filepath="${FILE_PATH}${filename}" type="${type}" attributes="${ATTR_BY_TYPE[type] ?? 1}" ` +
      `dataOffset="${offset}" dataSize="${size}" lastWriteTime="134118975767050167"/>`;
    offset += size;
    checkUnsigned(offset + NOTEBOOK_HEADER_BYTES, 'End of notebook data');
    return entry;
  });
  return ascii(`<XPCFDir>${entries.join('')}</XPCFDir>`);
}

/** LECROY_2_3 bytes preceding the samples. `points` is the total across all segments. */
export function buildTrcHeader(points, {
  word = true, segments = 1, dt = 1e-9, t0 = 0, gain, traceLabel, blockHeader = true,
} = {}) {
  checkUnsigned(points, 'Point count');
  const sampleBytes = points * (word ? 2 : 1);
  if (sampleBytes > MAX_SAMPLE_BYTES) {
    throw new RangeError(`TRC WAVE_ARRAY_1 exceeds ${MAX_SAMPLE_BYTES} bytes ` +
      `(at most ${Math.floor(MAX_SAMPLE_BYTES / (word ? 2 : 1))} points in ${word ? 'int16' : 'int8'} mode)`);
  }
  if (!Number.isInteger(segments) || segments < 1 || segments > MAX_SEGMENTS) {
    throw new RangeError(`Segment count must be an integer from 1 to ${MAX_SEGMENTS} (NOM_SUBARRAY_COUNT)`);
  }
  if (points % segments !== 0 || (segments > 1 && points === 0)) {
    throw new RangeError('Divide the points evenly among nonempty segments');
  }
  const segmentDuration = points / segments * dt;
  const trigTimes = segments === 1 ? [] : Array.from({ length: segments }, (_, i) => [i * segmentDuration, t0]);
  const header = buildTrc({ raw: [], word, segments, trigTimes, dt, t0, gain, traceLabel, blockHeader: false });
  const view = new DataView(header.buffer, header.byteOffset);
  view.setInt32(60, sampleBytes, true);             // WAVE_ARRAY_1
  view.setInt32(116, points, true);                 // WAVE_ARRAY_COUNT
  view.setInt32(120, points, true);                 // PNTS_PER_SCREEN
  view.setInt32(128, Math.max(0, points - 1), true); // LAST_VALID_PNT
  if (!blockHeader) return header;

  const length = String(header.length + sampleBytes).padStart(9, '0');
  return concat([ascii(`#${length.length.toString(16).toUpperCase()}${length}`), header]);
}

const PHASE_SHIFT = 20;
const SINE_SIZE = 2 ** (32 - PHASE_SHIFT);
const sine = Int16Array.from({ length: SINE_SIZE }, (_, i) => Math.round(1500 * Math.sin(2 * Math.PI * i / SINE_SIZE)));

function mix(v) {
  v = Math.imul(v ^ (v >>> 16), 0x7feb352d);
  v = Math.imul(v ^ (v >>> 15), 0x846ca68b);
  return (v ^ (v >>> 16)) >>> 0;
}

/** Fill `out` with signed raw codes for [start, start + out.length) of a zero-based trace. */
export function fillSamples(out, start, { trace = 0, seed = 1, word = true } = {}) {
  checkUnsigned(start, 'Sample start');
  checkUnsigned(start + out.length, 'Sample end');
  checkUnsigned(trace, 'Trace index', 0xffffffff);
  checkUnsigned(seed, 'Seed', 0xffffffff);

  const salt = mix(seed ^ mix(trace + 1));
  const step = 290013 + (mix(trace) & 0x7ffff);
  const harmonicStep = 3 * step + 17711;
  let phase = (salt + Math.imul(start, step)) | 0;
  let harmonic = (mix(salt) + Math.imul(start, harmonicStep)) | 0;
  let noiseIndex = ((start >>> 0) + salt) | 0;
  for (let j = 0; j < out.length; j++) {
    const noise = (mix(noiseIndex) >>> 26) - 32;
    const code = sine[phase >>> PHASE_SHIFT] + (sine[harmonic >>> PHASE_SHIFT] >> 2) + noise;
    out[j] = word ? code : Math.round(code / 16);
    phase = (phase + step) | 0;
    harmonic = (harmonic + harmonicStep) | 0;
    noiseIndex = (noiseIndex + 1) | 0;
  }
  return out;
}
