import { open, unlink } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { gridForMode } from '../js/layout.js';
import { ascii, buildLss, buildXPortRecord, concat } from '../tests/fixtures.js';
import { NOTEBOOK_HEADER_BYTES, buildDirectory, buildNotebookHeader, buildTrcHeader, byteSum, fillSamples } from './lnb-writer.js';

const CHUNK_BYTES = 8 * 2 ** 20;
const DT = 1e-9; // Sampling interval, in seconds.
const USAGE = 'Usage: node tools/make-big-lnb.mjs --out FILE.lnb --traces 16 --points 100M ' +
  '[--segments 1] [--int8] [--grid Quattro] [--seed 1]\n' +
  'Points are the total per trace. Suffixes k, M and G use powers of 1000.';

function integer(text, option, min, max = Number.MAX_SAFE_INTEGER) {
  const m = /^(\d+)(?:\.(\d+))?([kmg]?)$/i.exec(text ?? '');
  if (m) {
    const places = { '': 0, k: 3, m: 6, g: 9 }[m[3].toLowerCase()];
    const fraction = m[2] ?? '';
    if (!/[1-9]/.test(fraction.slice(places))) {
      const value = Number(m[1] + fraction.slice(0, places).padEnd(places, '0'));
      if (Number.isSafeInteger(value) && value >= min && value <= max) return value;
    }
  }
  throw new RangeError(`--${option} requires a whole number from ${min} to ${max} after applying its suffix`);
}

function pngChunk(type, payload) {
  const name = ascii(type);
  const chunk = new Uint8Array(12 + payload.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.length);
  chunk.set(name, 4);
  chunk.set(payload, 8);
  view.setUint32(8 + payload.length, crc32(chunk.subarray(4, 8 + payload.length)));
  return chunk;
}

function screenDump() {
  const side = 4;
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, side);
  view.setUint32(4, side);
  header[8] = 8; // One byte per grayscale pixel (color type 0).
  const rows = new Uint8Array(side * (side + 1));
  for (let y = 0; y < side; y++) rows.fill(255, y * (side + 1) + 1, (y + 1) * (side + 1));
  return concat([
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', new Uint8Array(0)),
  ]);
}

async function writeAll(file, bytes, position) {
  for (let done = 0; done < bytes.length;) {
    const { bytesWritten } = await file.write(bytes, done, bytes.length - done, position + done);
    if (bytesWritten === 0) throw new Error('Disk write made no progress');
    done += bytesWritten;
  }
}

async function generate(out, traces, points, segments, word, gridMode, seed) {
  const started = performance.now();
  const sampleBytes = points * (word ? 2 : 1);
  const traceOptions = { segments, word, dt: DT, gain: word ? 0.001 : 0.016 };
  const firstHeader = buildTrcHeader(points, { ...traceOptions, traceLabel: 'C1' });
  const traceSize = firstHeader.length + sampleBytes;
  if (!Number.isSafeInteger(NOTEBOOK_HEADER_BYTES + traces * traceSize)) {
    throw new RangeError('Notebook size exceeds the JavaScript safe integer range for file offsets');
  }

  const names = Array.from({ length: traces }, (_, i) => i < 16 ? `C${i + 1}` : `F${i - 15}`);
  const { rows, cols } = gridForMode(gridMode, traces);
  if (!Number.isInteger(rows * cols)) throw new Error(`Invalid grid mode: ${gridMode}`);
  const configurations = Object.fromEntries(names.map((name, i) => [name, {
    useGrid: `YT${i % (rows * cols) + 1}`, label: `Synthetic ${name}`,
  }]));
  const setup = concat([buildLss({ gridMode, traces: configurations }), ascii([
    'Set Horizontal = Acquisition.Horizontal',
    `Horizontal.HorScale = ${points * DT / 10}`,
    'Horizontal.HorOffset = 0',
    'Horizontal.HorOffsetOrigin = 0',
    '',
  ].join('\r\n'))]);
  const metadata = [
    { name: 'Setup.lss', bytes: setup },
    { name: 'XPortRecord.xml', bytes: buildXPortRecord({ title: 'Synthetic stress notebook', traces: names }) },
    { name: 'ScreenDump.png', bytes: screenDump() },
  ];
  const directory = buildDirectory([
    ...metadata.map(({ name, bytes }) => ({ name, size: bytes.length })),
    ...names.map((name) => ({ name: `${name}.trc`, size: traceSize })),
  ]);
  const dirOffset = NOTEBOOK_HEADER_BYTES + metadata.reduce((sum, { bytes }) => sum + bytes.length, 0) + traces * traceSize;
  if (!Number.isSafeInteger(dirOffset + directory.length)) {
    throw new RangeError('Notebook size exceeds the JavaScript safe integer range for file offsets');
  }

  const bytesPerSample = word ? 2 : 1;
  const chunkSamples = Math.min(points, CHUNK_BYTES / bytesPerSample);
  const chunk = word ? new Int16Array(chunkSamples) : new Int8Array(chunkSamples);
  const chunkBytes = new Uint8Array(chunk.buffer);
  const swap = word && new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1;
  const file = await open(out, 'wx');
  let position = 0;
  async function append(bytes) {
    await writeAll(file, bytes, position);
    position += bytes.length;
  }

  try {
    try {
      await append(new Uint8Array(NOTEBOOK_HEADER_BYTES));
      for (const { bytes } of metadata) await append(bytes);
      for (const [trace, name] of names.entries()) {
        await append(trace === 0 ? firstHeader : buildTrcHeader(points, { ...traceOptions, traceLabel: name }));
        for (let start = 0; start < points; start += chunkSamples) {
          const count = Math.min(chunkSamples, points - start);
          fillSamples(chunk.subarray(0, count), start, { trace, seed, word });
          const bytes = chunkBytes.subarray(0, count * bytesPerSample);
          if (swap) {
            for (let i = 0; i < bytes.length; i += 2) {
              const low = bytes[i + 1];
              bytes[i + 1] = bytes[i];
              bytes[i] = low;
            }
          }
          await append(bytes);
        }
      }
      if (position !== dirOffset) throw new Error(`Expected directory at byte ${dirOffset}, reached ${position}`);
      await append(directory);
      const header = buildNotebookHeader({ dirOffset, dirLength: directory.length, dirChecksum: byteSum(directory) });
      await writeAll(file, header, 0);
    } finally {
      await file.close();
    }
  } catch (error) {
    try {
      await unlink(out);
    } catch (cleanupError) {
      throw new Error(`${error.message}. Could not remove incomplete output: ${cleanupError.message}`);
    }
    throw error;
  }

  const seconds = (performance.now() - started) / 1000;
  console.log(`${out}: ${position} bytes`);
  for (const name of names) console.log(`  ${name}.trc: ${traceSize} bytes`);
  console.log(`Generated in ${seconds.toFixed(3)} s at ${(position / 1e6 / seconds).toFixed(2)} MB/s (decimal)`);
}

try {
  const { values } = parseArgs({ options: {
    out: { type: 'string' }, traces: { type: 'string' }, points: { type: 'string' },
    segments: { type: 'string', default: '1' }, int8: { type: 'boolean' },
    grid: { type: 'string', default: 'Quattro' }, seed: { type: 'string', default: '1' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) console.log(USAGE);
  else {
    if (!values.out) throw new Error('--out is required');
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(values.grid)) throw new Error('--grid requires a grid mode name');
    await generate(values.out, integer(values.traces, 'traces', 1), integer(values.points, 'points', 1),
      integer(values.segments, 'segments', 1), !values.int8, values.grid, integer(values.seed, 'seed', 0, 0xffffffff));
  }
} catch (error) {
  console.error(`${error.message}\n${USAGE}`);
  process.exitCode = 1;
}
