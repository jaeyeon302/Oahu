// Opening several files, duplicate and unusual trace names (open-files.js, and the modules that key
// traces by name: layout.js, descriptors.js, zoom.js, preset.js, export-dialog.js).
import { test, assert } from './harness.js';
import { buildTrc, buildLnb } from './fixtures.js';
import { chooseFiles, skippedReason, uniqueTraceNames } from '../js/open-files.js';
import { openLnb, fromBytes } from '../js/lnb.js';
import { initialView, reassignPanes } from '../js/layout.js';
import { buildDescriptorModel } from '../js/descriptors.js';
import { parseTrc } from '../js/trc.js';
import { canOwnWindow, lssTraceWindows } from '../js/zoom.js';
import { sessionFromState, presetFromState, validateSession, applyPreset, applySession } from '../js/preset.js';
import { recoverColors } from '../js/colors.js';
import { planExport, originalEntries } from '../js/export-dialog.js';

const files = (...names) => names.map((name) => ({ name }));
const names = (list) => list.map((f) => f.name);
const entry = (filename, offset = 0) => ({ index: 0, filename, type: 2, attributes: 0, offset, size: 10, lastWriteTime: '' });

test('open-files: several files open a notebook first, else every .trc file, else the first file', () => {
  assert.deepEqual(names(chooseFiles(files('readme.txt', 'beta.lnb'))), ['beta.lnb']);
  assert.deepEqual(names(chooseFiles(files('C5.trc', 'gamma.lnb', 'delta.LNB'))), ['gamma.lnb']);
  assert.deepEqual(names(chooseFiles(files('session.json', 'C1.trc', 'C2.TRC'))), ['C1.trc', 'C2.TRC']);
  assert.deepEqual(names(chooseFiles(files('C1.trc', 'C2.trc'))), ['C1.trc', 'C2.trc']);
  assert.deepEqual(names(chooseFiles(files('notes.txt', 'image.png'))), ['notes.txt']);
  assert.deepEqual(names(chooseFiles(files('one.lnb'))), ['one.lnb']);
  assert.deepEqual(chooseFiles([]), []);
});

test('open-files: the banner for files left out says why (one notebook, or not .lnb or .trc)', () => {
  const reasonOf = (list) => skippedReason(list, chooseFiles(list));
  assert.equal(reasonOf(files('C1.trc', 'C2.trc')), null);
  assert.equal(reasonOf(files('one.lnb')), null);
  assert.equal(reasonOf(files('C1.trc', 'C2.trc', 'notes.txt')), 'other');
  assert.equal(reasonOf(files('notes.txt', 'C5.trc')), 'other');
  assert.equal(reasonOf(files('gamma.lnb', 'notes.txt')), 'other');
  assert.equal(reasonOf(files('C5.trc', 'gamma.lnb')), 'notebook');
  assert.equal(reasonOf(files('alpha.lnb', 'beta.LNB')), 'notebook');
  assert.equal(reasonOf(files('a.lnb', 'notes.txt', 'C1.trc')), 'notebook');
  assert.equal(reasonOf(files('x.bin', 'y.bin')), 'notebook', 'a file of unknown kind may be a notebook');
  assert.equal(reasonOf(files('x.bin')), null);
});

test('open-files: duplicate trace names become "C1 (2)", "C1 (3)"; the file name is kept for originals', () => {
  const list = [entry('C1.trc', 0), entry('C1.trc', 10), entry('C1 (2).trc', 20), entry('C1.TRC', 30), entry('F1.trc', 40)];
  const { traces, renamed } = uniqueTraceNames(list);
  assert.deepEqual(traces.map((e) => e.filename), ['C1.trc', 'C1 (3).trc', 'C1 (2).trc', 'C1 (4).TRC', 'F1.trc']);
  assert.deepEqual(renamed, ['C1 (3)', 'C1 (4)']);
  assert.deepEqual(traces.map((e) => e.originalFilename ?? null), [null, 'C1.trc', null, 'C1.TRC', null]);
  assert.deepEqual(traces.map((e) => e.offset), [0, 10, 20, 30, 40], 'same bytes');
  assert.ok(traces[0] === list[0] && traces[4] === list[4], 'unique entries are not copied');
  assert.equal(list[1].filename, 'C1.trc', 'the input is not changed');
  // Names without .trc (a type-2 entry), and names like Object.prototype members.
  const odd = uniqueTraceNames([entry('W'), entry('W'), entry('constructor.trc'), entry('constructor.trc'), entry('__proto__.trc')]);
  assert.deepEqual(odd.traces.map((e) => e.filename), ['W', 'W (2)', 'constructor.trc', 'constructor (2).trc', '__proto__.trc']);
  assert.deepEqual(uniqueTraceNames([entry('C1.trc'), entry('C2.trc')]).renamed, []);
});

test('open-files: an LNB with two C1.trc entries gives two traces with their own bytes', async () => {
  const a = buildTrc({ raw: [100, 100, 100], gain: 0.01 });
  const b = buildTrc({ raw: [-300, -300], gain: 0.01, vUnit: 'A' });
  const doc = await openLnb(fromBytes(buildLnb([{ name: 'C1.trc', bytes: a }, { name: 'C1.trc', bytes: b }])));
  const { traces } = uniqueTraceNames(doc.traces);
  const bytes = async (e) => parseTrc(await doc.source.read(e.offset, e.size), { name: e.filename });
  const [t1, t2] = [await bytes(traces[0]), await bytes(traces[1])];
  assert.deepEqual([t1.name, t1.count, t1.vUnit], ['C1', 3, 'V']);
  assert.deepEqual([t2.name, t2.count, t2.vUnit], ['C1 (2)', 2, 'A']);
  // Save ▸ Data ▸ original files: each its own file name, unless an earlier file of the export has it.
  const shape = (name) => ({ header: { name } });
  const one = planExport({ traces: [shape('C1 (2)')], format: 'original', originals: originalEntries({ ...doc, traces, setup: null, screenDump: null }, ['C1 (2)']) });
  assert.deepEqual(one.files.map((f) => [f.name, f.size]), [['C1.trc', traces[1].size]]);
  const both = planExport({ traces: [shape('C1'), shape('C1 (2)')], format: 'original', originals: originalEntries({ ...doc, traces, setup: null, screenDump: null }, ['C1', 'C1 (2)']) });
  assert.deepEqual(both.files.map((f) => f.name), ['C1.trc', 'C1 (2).trc']);
  assert.ok(both.files[1].entry === traces[1]);
});

test('names: Object.prototype member names are plain trace names in initialView and reassignPanes', () => {
  const weird = ['C1', 'constructor', 'toString', '__proto__', 'valueOf'];
  const iv = initialView(null, weird);
  for (const n of weird) {
    assert.equal(iv.visible[n], true, `${n} visible`);
    assert.equal(iv.paneOf[n], 0, `${n} pane`);
  }
  assert.ok(Object.hasOwn(iv.paneOf, '__proto__') && Object.hasOwn(iv.visible, '__proto__'));
  assert.equal(iv.channelFrame.constructor, undefined);
  assert.equal(iv.labels.toString, undefined);
  // A Setup.lss that lists some traces (here as a plain object): the others show on the first pane.
  const lss = { gridMode: 'Dual', values: {}, traces: { C1: { view: true, useGrid: 'YT2', verScale: 1 } } };
  const iv2 = initialView(lss, weird);
  assert.deepEqual(weird.map((n) => [iv2.visible[n], iv2.paneOf[n]]), [[true, 1], [true, 0], [true, 0], [true, 0], [true, 0]]);
  const moved = reassignPanes(iv2.paneOf, 1);
  assert.ok(Object.hasOwn(moved, '__proto__'));
  assert.deepEqual(weird.map((n) => moved[n]), [0, 0, 0, 0, 0]);
  // A plain object: presets and sessions put it in their patches, which are plain objects.
  assert.ok(Object.getPrototypeOf(moved) === Object.prototype);
  const state = { grid: { rows: 2, cols: 1 }, paneOf: { C1: 1, constructor: 0 }, color: { C1: '#112233', constructor: '#445566' } };
  const preset = applyPreset({ traces: {}, defaultLayout: '1x1' }, state);
  assert.ok(Object.getPrototypeOf(preset.paneOf) === Object.prototype);
  assert.deepEqual(preset.paneOf, { C1: 0, constructor: 0 });
  const session = applySession({ grid: { rows: 1, cols: 1 }, paneOf: { C1: 1 } }, state);
  assert.ok(Object.getPrototypeOf(session.paneOf) === Object.prototype);
  assert.deepEqual(session.paneOf, { C1: 0, constructor: 0 });
});

test('names: a trace named __proto__ keeps its recovered colour and its Setup.lss window', () => {
  // A screen dump with two descriptor boxes (headers #1D966B and #CD521D) as colors.test.js draws them.
  const width = 300, height = 100;
  const data = new Uint8Array(width * height * 4).fill(255);
  const fill = (x0, y0, x1, y1, n) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([n >> 16, (n >> 8) & 255, n & 255, 255], 4 * (y * width + x));
  };
  [0x1D966B, 0xCD521D].forEach((c, i) => {
    fill(4 + 88 * i, 40, 89 + 88 * i, 60, c);
    fill(4 + 88 * i, 60, 89 + 88 * i, 95, 0x444444);
  });
  const colors = recoverColors({ width, height, data }, ['C1', '__proto__']);
  assert.ok(Object.hasOwn(colors, '__proto__'), 'an own key');
  assert.deepEqual([colors.C1, colors.__proto__], ['#1D966B', '#CD521D']);
  assert.equal(colors.constructor, undefined, 'no inherited members');
  // Setup.lss: a math trace named __proto__ with its own horizontal zoom.
  const lss = { values: { 'P.Zoom.HorZoom': 5, 'Q.Zoom.HorZoom': 2 }, traces: JSON.parse('{"__proto__": {"path": "P"}, "F1": {"path": "Q"}}') };
  const w = lssTraceWindows(lss, ['__proto__', 'F1', 'constructor'], { tStart: -0.5, tEnd: 0.5 });
  assert.deepEqual(Object.keys(w), ['__proto__', 'F1']);
  assert.ok(Object.hasOwn(w, '__proto__'));
  assert.close(w.__proto__.tEnd - w.__proto__.tStart, 0.2, 1e-12);
  assert.equal(w.constructor, undefined, 'no inherited members');
});

test('names: the descriptor strip handles trace names like constructor and __proto__', () => {
  const trace = parseTrc(buildTrc({ raw: [0, 100, -100], gain: 0.01, nominalBits: 12 }), { name: 'constructor' });
  const weird = ['constructor', 'toString', '__proto__'];
  const plain = { constructor: trace };
  const m = buildDescriptorModel({ names: weird, traces: plain, frames: {}, colors: {}, aliases: {}, visible: {}, progress: {} });
  assert.deepEqual(m.traces.map((b) => b.name), weird);
  assert.deepEqual(m.traces.map((b) => b.off), [true, true, true]);
  assert.ok(m.traces.every((b) => /^#[0-9A-F]{6}$/.test(b.color)), 'default colours, not inherited members');
  assert.deepEqual(m.traces.map((b) => b.progress), [null, null, null]);
});

test('names: MAUI file names of channels count as channels (HD bits, offset, no own time window)', () => {
  const trace = (name) => parseTrc(buildTrc({ raw: [0, 1, 2, 3], nominalBits: 12, offset: -0.25, gain: 0.001, dt: 1e-6 }), { name });
  for (const name of ['C1', 'C1--Trace--00000', 'C1Trace00000', 'C1 (2)', 'C12--Run 7--00042']) {
    const m = buildDescriptorModel({ names: [name], traces: { [name]: trace(name) }, frames: { [name]: { center: 0.25, perDiv: 0.5 } } });
    assert.ok(/^12\sBits$/.test(m.hd.body), `${name}: bits ${m.hd.body}`);
    assert.ok(/^-250\smV$/.test(m.traces[0].body[1]), `${name}: offset, not T/div: ${m.traces[0].body[1]}`);
    assert.equal(canOwnWindow(name), false, `${name}: follows the timebase`);
  }
  for (const name of ['F1', 'M1', 'Z1', 'TP01', 'C1_minus_C2', 'Cx1', 'Zc1']) assert.equal(canOwnWindow(name), true, name);
});

test('names: sessions and presets keep trace names up to 255 characters', () => {
  const long = 'C1--Inverter phase A current, 50 Hz, 400 V DC link, run 00007 of 2026-12-11';
  const max = 'x'.repeat(255);
  const tooLong = 'y'.repeat(256);
  const all = [long, max, tooLong, 'C2'];
  const map = (v) => Object.fromEntries(all.map((n) => [n, v]));
  const state = {
    grid: { rows: 1, cols: 1 }, paneOf: map(0), visible: map(false), color: map('#123456'),
    frame: map({ center: 0, perDiv: 1 }), alias: map('a'), view: { tStart: 0, tEnd: 1 },
  };
  const s = sessionFromState(state);
  assert.deepEqual(Object.keys(s.paneOf), [long, max, 'C2']);
  assert.deepEqual(Object.keys(s.visible), [long, max, 'C2']);
  assert.deepEqual(Object.keys(s.frames), [long, max, 'C2']);
  assert.equal(validateSession(JSON.parse(JSON.stringify(s))).ok, true);
  assert.deepEqual(Object.keys(presetFromState(state, 'en').traces), [long, max, 'C2']);
});
