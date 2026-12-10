import { fromFile, openLnb } from '../../js/lnb.js';
import { TraceStore } from '../../js/trace-store.js';
import { parseTrcHeader } from '../../js/trc.js';
import { drawTrace } from '../../js/view.js';

const HEADER_PROBE_BYTES = 2 ** 16; // Initial read size in trace.worker.js.
const SCROLL_COLUMNS = 1024;
const SCROLL_REQUESTS = 48;
const MODE_LABEL = { sequential: 'Sequential', concurrent: 'All at once' };
const fileInput = document.getElementById('file');
const drop = document.getElementById('drop');
const runButton = document.getElementById('run');
const status = document.getElementById('status');
const notebook = document.getElementById('notebook');
const results = document.getElementById('results');
const modes = Object.keys(MODE_LABEL).map((mode) => document.getElementById(mode));

let file;
let running = false;
window.__benchResult = null;

function selectFile(selected) {
  if (running || !selected) return;
  file = selected;
  runButton.disabled = false;
  status.textContent = `Selected ${file.name}`;
  notebook.textContent = '';
  results.replaceChildren();
  window.__benchResult = null;
}

fileInput.addEventListener('change', () => selectFile(fileInput.files[0]));
drop.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (!running) drop.classList.add('dragging');
});
drop.addEventListener('dragleave', () => drop.classList.remove('dragging'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  drop.classList.remove('dragging');
  if (!running && event.dataTransfer.files.length === 1) fileInput.files = event.dataTransfer.files;
  selectFile(event.dataTransfer.files[0]);
});

async function inMode(items, mode, fn) {
  if (mode === 'concurrent') return Promise.all(items.map(fn));
  const values = [];
  for (const [i, item] of items.entries()) values.push(await fn(item, i));
  return values;
}

async function measureHeader(source, entry, name) {
  const started = performance.now();
  const head = await source.read(entry.offset, Math.min(entry.size, HEADER_PROBE_BYTES));
  try {
    parseTrcHeader(head, entry.size, { name });
  } catch (error) {
    if (!error.needBytes) throw error;
    parseTrcHeader(await source.read(entry.offset, error.needBytes), entry.size, { name });
  }
  return performance.now() - started;
}

function heapBytes() {
  const bytes = performance.memory?.usedJSHeapSize;
  return Number.isFinite(bytes) ? bytes : null;
}

function throughput(bytes, ms) {
  return ms > 0 ? bytes / ms / 1000 : null;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeScroll(times, envelopeTimes) {
  function quantiles(samples) {
    const sorted = samples.slice().sort((a, b) => a - b);
    const percentile = (q) => sorted[Math.ceil(q * sorted.length) - 1] ?? null;
    return { p50Ms: percentile(0.50), p95Ms: percentile(0.95) };
  }
  return {
    requests: times.length,
    ...quantiles(times),
    envelopes: { requests: envelopeTimes.length, ...quantiles(envelopeTimes) },
  };
}

async function scroll(traces, store) {
  let state = 0x5ba137e9;
  function random() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  }
  let envelope = false;
  const renderer = {
    paneColumns: () => SCROLL_COLUMNS,
    drawRaw() {},
    drawEnvelope() { envelope = true; },
  };
  const rect = { x: 0, y: 0, w: SCROLL_COLUMNS, h: 300 };
  const vertical = { center: 0, perDiv: 1 };
  const color = [0, 0, 0, 1];
  const allTimes = [];
  const allEnvelopeTimes = [];
  const perTrace = [];
  for (const trace of traces) {
    const times = [];
    const envelopeTimes = [];
    const minWide = Math.min(trace.count, 2 * SCROLL_COLUMNS * trace.pyramid.factor ** trace.pyramid.keepFrom);
    for (let i = 0; trace.count > 0 && i < SCROLL_REQUESTS; i++) {
      const width = i % 4 === 0
        ? Math.min(trace.count, Math.ceil(SCROLL_COLUMNS * (0.25 + 2 * random())))
        : Math.round(minWide * (trace.count / minWide) ** random());
      const start = Math.floor(random() * (trace.count - width + 1));
      const view = { tStart: trace.t0 + start * trace.dt, tEnd: trace.t0 + (start + width) * trace.dt };
      envelope = false;
      const before = performance.now();
      drawTrace(renderer, rect, trace, view, vertical, color);
      const elapsed = performance.now() - before;
      times.push(elapsed);
      allTimes.push(elapsed);
      if (envelope) {
        envelopeTimes.push(elapsed);
        allEnvelopeTimes.push(elapsed);
      }
      // Yield periodically so requested raw tiles can arrive during the workload.
      if ((i + 1) % 8 === 0) await delay(0);
    }
    perTrace.push(summarizeScroll(times, envelopeTimes));
  }
  while (store.pendingTiles.size) await delay(10);
  return { perTrace, total: summarizeScroll(allTimes, allEnvelopeTimes), columns: SCROLL_COLUMNS };
}

function tileSnapshot(store) {
  const perTrace = new Map();
  for (const [key, tile] of store.tiles) {
    const name = key.slice(0, key.lastIndexOf(':'));
    const stats = perTrace.get(name) ?? { tileCount: 0, tileBytes: 0 };
    stats.tileCount++;
    stats.tileBytes += tile.byteLength;
    perTrace.set(name, stats);
  }
  return perTrace;
}

async function benchmarkMode(doc, traces, mode) {
  const label = MODE_LABEL[mode];
  status.textContent = `${label}: probing trace headers`;
  const headerStart = performance.now();
  const headers = await inMode(traces, mode, ({ entry, name }) => measureHeader(doc.source, entry, name));
  const headerMs = performance.now() - headerStart;

  const store = new TraceStore(file);
  const workerFailure = new Promise((_, reject) => {
    store.worker.addEventListener('error', (event) => reject(new Error(event.message || 'Trace worker failed')));
    store.worker.addEventListener('messageerror', () => reject(new Error('Could not read a trace worker message')));
  });
  const active = new Map();
  let peakJsHeapBytes = null;
  let completed = 0;
  let timer;
  function sampleHeap(row) {
    const bytes = heapBytes();
    if (bytes === null) return;
    peakJsHeapBytes = Math.max(peakJsHeapBytes ?? 0, bytes);
    if (row) row.peakJsHeapBytes = Math.max(row.peakJsHeapBytes ?? 0, bytes);
  }
  function sampleActive() {
    for (const row of active.values()) sampleHeap(row);
  }

  try {
    status.textContent = `${label}: loading 0 of ${traces.length} traces`;
    timer = setInterval(sampleActive, 50);
    const loadStart = performance.now();
    const loaded = await Promise.race([workerFailure, inMode(traces, mode, async ({ entry, name }, i) => {
      const row = { name, bytes: entry.size, headerMs: headers[i], peakJsHeapBytes: null };
      active.set(i, row);
      sampleHeap(row);
      const before = performance.now();
      const data = await store.load({ offset: entry.offset, size: entry.size }, name, () => sampleHeap(row));
      row.loadMs = performance.now() - before;
      row.mbPerSecond = throughput(row.bytes, row.loadMs);
      row.residentRawBytes = data.resident ? data.count * (data.header.word ? 2 : 1) : 0;
      row.pyramidBytes = data.pyramid.levels.reduce((sum, level) => sum + (level?.byteLength ?? 0), 0);
      sampleHeap(row);
      active.delete(i);
      status.textContent = `${label}: loaded ${++completed} of ${traces.length} traces`;
      return { data, row };
    })]);
    const loadMs = performance.now() - loadStart;
    clearInterval(timer);

    status.textContent = `${label}: measuring scroll requests`;
    const scrolling = await scroll(loaded.map(({ data }) => data), store);
    const tiles = tileSnapshot(store);
    const rows = loaded.map(({ row }, i) => ({
      ...row, ...(tiles.get(row.name) ?? { tileCount: 0, tileBytes: 0 }), scroll: scrolling.perTrace[i],
    }));
    const bytes = rows.reduce((sum, row) => sum + row.bytes, 0);
    return {
      mode, traces: rows, scrollColumns: scrolling.columns, rawBudgetBytes: store.rawBudget, tileBudgetBytes: store.tileBudget,
      total: {
        bytes, headerMs, loadMs, mbPerSecond: throughput(bytes, loadMs), peakJsHeapBytes,
        residentRawBytes: rows.reduce((sum, row) => sum + row.residentRawBytes, 0),
        pyramidBytes: rows.reduce((sum, row) => sum + row.pyramidBytes, 0),
        rawReservedBytes: store.rawUsed, tileCount: store.tiles.size, tileBytes: store.tileBytes, scroll: scrolling.total,
      },
    };
  } finally {
    clearInterval(timer);
    store.dispose();
  }
}

const number = (value) => value.toLocaleString('en-US');
const decimal = (value) => value === null ? 'not available' : value.toFixed(3);
function addCells(row, values, header) {
  for (const [i, value] of values.entries()) {
    const cell = document.createElement(header || i === 0 ? 'th' : 'td');
    if (cell.tagName === 'TH') cell.scope = header ? 'col' : 'row';
    cell.textContent = value;
    row.append(cell);
  }
}

function renderRun(run) {
  const section = document.createElement('section');
  const title = document.createElement('h2');
  title.textContent = MODE_LABEL[run.mode];
  const notes = document.createElement('p');
  notes.textContent = `Header probes ran separately from trace loading. The JavaScript (JS) heap is sampled during loading. ` +
    `Throughput is in decimal megabytes per second (MB/s). ` +
    `Tile counters are measured after scrolling. Scroll times cover renderer data preparation over ${run.scrollColumns} columns.`;
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  const table = document.createElement('table');
  addCells(table.createTHead().insertRow(), [
    'Trace', 'Bytes', 'Header (ms)', 'Fully loaded (ms)', 'MB/s', 'Peak JS heap (bytes)',
    'Resident raw (bytes)', 'Pyramid (bytes)', 'Tiles', 'Tile bytes', 'Envelopes / requests',
    'Scroll p50 (ms)', 'Scroll p95 (ms)', 'Envelope p50 (ms)', 'Envelope p95 (ms)',
  ], true);
  const body = table.createTBody();
  function renderRow(target, label, row) {
    addCells(target.insertRow(), [
      label, number(row.bytes), decimal(row.headerMs), decimal(row.loadMs), decimal(row.mbPerSecond),
      row.peakJsHeapBytes === null ? 'not available' : number(row.peakJsHeapBytes),
      number(row.residentRawBytes), number(row.pyramidBytes), number(row.tileCount), number(row.tileBytes),
      `${row.scroll.envelopes.requests} / ${row.scroll.requests}`,
      decimal(row.scroll.p50Ms), decimal(row.scroll.p95Ms),
      decimal(row.scroll.envelopes.p50Ms), decimal(row.scroll.envelopes.p95Ms),
    ], false);
  }
  for (const row of run.traces) renderRow(body, row.name, row);
  renderRow(table.createTFoot(), 'Total', run.total);
  wrap.append(table);
  section.append(title, notes, wrap);
  results.append(section);
}

document.getElementById('controls').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (running || !file) return;
  const selected = modes.filter((input) => input.checked).map((input) => input.id);
  if (!selected.length) {
    status.textContent = 'Select at least one loading mode.';
    return;
  }
  running = true;
  for (const control of [runButton, fileInput, ...modes]) control.disabled = true;
  results.replaceChildren();
  notebook.textContent = '';
  status.textContent = 'Opening notebook';
  window.__benchResult = null;
  const result = { filename: file.name, fileBytes: file.size, notebookHeaderMs: null, warnings: [], runs: [] };
  try {
    const before = performance.now();
    const doc = await openLnb(fromFile(file));
    result.notebookHeaderMs = performance.now() - before;
    result.warnings = doc.warnings;
    notebook.textContent = `${file.name} (${number(file.size)} bytes). Notebook header and directory: ` +
      `${decimal(result.notebookHeaderMs)} ms. ${doc.traces.length} traces.`;
    if (doc.warnings.length) notebook.textContent += ` Warnings: ${doc.warnings.join(' ')}`;
    const traces = doc.traces.map((entry) => ({ entry, name: entry.filename.replace(/\.trc$/i, '') }));
    if (!traces.length) throw new Error('No traces found in the notebook');
    if (new Set(traces.map(({ name }) => name)).size !== traces.length) {
      throw new Error('Duplicate trace names cannot be measured with the viewer trace cache');
    }
    for (const mode of selected) {
      const run = await benchmarkMode(doc, traces, mode);
      result.runs.push(run);
      renderRun(run);
    }
    status.textContent = 'Benchmark complete';
  } catch (error) {
    result.error = error.message;
    status.textContent = `Benchmark failed: ${error.message}`;
  } finally {
    window.__benchResult = result;
    running = false;
    for (const control of [runButton, fileInput, ...modes]) control.disabled = false;
  }
});
