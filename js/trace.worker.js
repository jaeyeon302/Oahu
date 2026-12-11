// Worker: read one .trc entry of an LNB in chunks, build its min/max pyramid, and optionally keep
// the raw codes. A trace is never read into one buffer, so trace and file sizes are unbounded.
//
// Message in:  { id, file: Blob, offset, size, name, keepRaw: boolean, keepFrom?: number }
// Messages out: { id, type: 'progress', done, total }
//               { id, type: 'done', header, pyramid, raw, segments, overlay }  (raw: Int16Array|Int8Array|null;
//                 segments/overlay: sequence traces only, else null (segments.js); buffers transferred)
//               { id, type: 'error', message }

import { parseTrcHeader } from './trc.js';
import { PyramidBuilder } from './lod.js';
import { decodeCodes } from './range-decode.js';
import { segmentTable, overlayLayout, OverlayBuilder, overlayPyramid } from './segments.js';

const HEAD_BYTES = 1 << 16;         // enough for #N prefix + WAVEDESC + user text/trigger times of most files
const CHUNK_SAMPLES = 1 << 22;      // 4 M samples per read

async function readBytes(file, start, end) {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

self.onmessage = async ({ data }) => {
  const { id, file, offset, size, name, keepRaw, keepFrom } = data;
  try {
    const head = await readBytes(file, offset, offset + Math.min(size, HEAD_BYTES));
    let h;
    try {
      h = parseTrcHeader(head, size, { name });
    } catch (e) {
      if (!e.needBytes) throw e;                       // very long user text / trigger-time block
      h = parseTrcHeader(await readBytes(file, offset, offset + e.needBytes), size, { name });
    }
    const bps = h.word ? 2 : 1;
    const decoding = { word: h.word, littleEndian: h.littleEndian, reuseBytes: true };
    const builder = new PyramidBuilder(h.count, { keepFrom: keepFrom ?? 1 });
    const raw = keepRaw ? (h.word ? new Int16Array(h.count) : new Int8Array(h.count)) : null;
    // Sequence: all segments overlaid on one trigger-relative axis, for drawing zoomed out.
    const segments = h.segmentCount > 1 ? segmentTable(h) : null;
    const overlay = segments ? new OverlayBuilder(segments, overlayLayout(segments, h.dt)) : null;
    for (let i = 0; i < h.count; i += CHUNK_SAMPLES) {
      const n = Math.min(CHUNK_SAMPLES, h.count - i);
      const a = offset + h.dataStart + i * bps;
      const bytes = await readBytes(file, a, a + n * bps);
      if (bytes.length !== n * bps) throw new Error('Short trace read');
      const samples = decodeCodes(bytes, decoding, raw?.subarray(i, i + n));
      builder.push(samples);
      overlay?.push(samples, i);
      self.postMessage({ id, type: 'progress', done: i + n, total: h.count });
    }
    const pyramid = builder.finish().result();
    const overlayPyr = overlay ? overlayPyramid(overlay.finish()) : null;
    const transfer = pyramid.levels.filter(Boolean).map((l) => l.buffer);
    if (overlayPyr) transfer.push(...overlayPyr.levels.filter(Boolean).map((l) => l.buffer), segments.starts.buffer);
    if (raw) transfer.push(raw.buffer);
    self.postMessage({ id, type: 'done', header: h, pyramid, raw, segments, overlay: overlayPyr }, transfer);
  } catch (e) {
    self.postMessage({ id, type: 'error', message: String((e && e.message) || e) });
  }
};
