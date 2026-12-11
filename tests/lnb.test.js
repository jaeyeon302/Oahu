import { test, assert } from './harness.js';
import { buildTrc, buildLnb, buildLss, buildXPortRecord, ascii, concat, XPCF_MAGIC } from './fixtures.js';
import {
  fromBytes, fromFile, openLnb, readEntry, readText, decodeText, parseLss, parseXPortRecord, filetimeToDate,
} from '../js/lnb.js';

const SERIAL = 'LCRY0000N00000'; // the fake serial written by the fixtures

function sampleFiles() {
  return [
    { name: 'C1.trc', bytes: buildTrc({ raw: [1, 2, 3] }) },
    { name: 'Setup.lss', bytes: buildLss({ traces: { C1: {} } }) },
    { name: 'ScreenDump.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) },
    { name: 'XPortRecord.xml', bytes: buildXPortRecord() },
  ];
}

const open = (u8) => openLnb(fromBytes(u8));

const byteSum = (u8) => u8.reduce((s, b) => s + b, 0);

/** Header and directory of an XPCF file whose data area (not built) is `dataLength` bytes long. */
function xpcfParts(xml, dataLength) {
  const dir = ascii(xml);
  const header = new Uint8Array(80);
  header.set(XPCF_MAGIC);
  const dv = new DataView(header.buffer);
  const u64 = (pos, v) => {
    dv.setUint32(pos, v % 2 ** 32, true);
    dv.setUint32(pos + 4, Math.floor(v / 2 ** 32), true);
  };
  dv.setUint32(0x18, 1, true);
  u64(0x20, 80);
  u64(0x28, 80 + dataLength);
  u64(0x30, dir.length);
  u64(0x38, byteSum(dir));
  u64(0x40, 80);
  u64(0x48, dataLength);
  u64(0x10, byteSum(header)); // bytes 0x10..0x17 are still zero here
  return { header, dir, dirOffset: 80 + dataLength, size: 80 + dataLength + dir.length };
}

/** ByteSource that serves only the header and the directory: opening must read nothing else. */
function headerAndDirSource(p) {
  return {
    size: p.size,
    async read(offset, length) {
      if (offset === 0 && length === 80) return p.header;
      if (offset === p.dirOffset && length === p.dir.length) return p.dir;
      throw new Error(`unexpected read of ${length} bytes at ${offset}`);
    },
  };
}

test('lnb: header and directory', async () => {
  const files = sampleFiles();
  const lnb = buildLnb(files);
  const doc = await open(lnb);
  const dataLength = files.reduce((n, f) => n + f.bytes.length, 0);
  const h = doc.header;
  assert.equal(h.version, 1);
  assert.equal(h.dataStart, 80);
  assert.equal(h.dataLength, dataLength);
  assert.equal(h.dirOffset, 80 + dataLength);
  assert.equal(h.dirOffset + h.dirLength, lnb.length);
  let headSum = 0;
  for (let i = 0; i < 80; i++) headSum += i >= 0x10 && i < 0x18 ? 0 : lnb[i];
  assert.equal(h.headerChecksum, headSum);
  assert.deepEqual(doc.warnings, []);
  assert.deepEqual(doc.entries.map((e) => [e.index, e.filename, e.type, e.attributes]),
    [[0, 'C1.trc', 2, 1], [1, 'Setup.lss', 1, 1], [2, 'ScreenDump.png', 6, 32], [3, 'XPortRecord.xml', 4, 8]]);
  assert.equal(doc.entries[0].lastWriteTime, '134118975767050167');
  assert.equal(doc.setup.filename, 'Setup.lss');
  assert.equal(doc.screenDump.filename, 'ScreenDump.png');
  assert.equal(doc.record.filename, 'XPortRecord.xml');
  assert.deepEqual(doc.traces.map((e) => e.filename), ['C1.trc']);
  assert.equal(doc.source.size, lnb.length);
});

test('lnb: absolute offsets and readEntry returns the exact bytes', async () => {
  const files = sampleFiles();
  const lnb = buildLnb(files);
  const doc = await open(lnb);
  let offset = 80;
  for (const [i, f] of files.entries()) {
    const e = doc.entries[i];
    assert.equal(e.offset, offset, `${f.name} offset`);
    assert.equal(e.size, f.bytes.length, `${f.name} size`);
    assert.deepEqual(Array.from(await readEntry(doc, e)), Array.from(f.bytes), `${f.name} bytes`);
    offset += f.bytes.length;
  }
  assert.equal(await readText(doc, doc.setup), decodeText(files[1].bytes));
  assert.ok((await readText(doc, doc.record)).startsWith('<MyLabNotebook>'));
});

test('lnb: traces are natural-sorted by kind, then number; other names last', async () => {
  const names = ['C10.trc', 'F10.trc', 'TP01.trc', 'Setup.lss', 'C9.trc', 'Z1.trc', 'F2.trc', 'ACInSync.trc',
    'M1.trc', 'C1.trc', 'ScreenDump.png', 'F1.trc', 'C2.trc', 'ACinSyncZ.trc', 'XPortRecord.xml'];
  const files = names.map((name) => ({ name, bytes: ascii(name) }));
  files.push({ name: 'Odd.bin', bytes: ascii('x'), type: 2 }); // type 2 is a trace whatever its name
  const doc = await open(buildLnb(files));
  assert.deepEqual(doc.traces.map((e) => e.filename), ['C1.trc', 'C2.trc', 'C9.trc', 'C10.trc', 'F1.trc',
    'F2.trc', 'F10.trc', 'M1.trc', 'Z1.trc', 'ACInSync.trc', 'ACinSyncZ.trc', 'Odd.bin', 'TP01.trc']);
  assert.equal(doc.entries.length, files.length, 'entries stay in directory order');
  assert.equal(doc.entries[3].filename, 'Setup.lss');
  assert.equal(doc.setup.filename, 'Setup.lss');
  assert.equal(doc.screenDump.filename, 'ScreenDump.png');
  assert.equal(doc.record.filename, 'XPortRecord.xml');
});

test('lnb: notebook without setup, screen dump or record', async () => {
  const doc = await open(buildLnb([{ name: 'C1.trc', bytes: buildTrc() }]));
  assert.equal(doc.setup, null);
  assert.equal(doc.screenDump, null);
  assert.equal(doc.record, null);
  assert.equal(doc.traces.length, 1);
});

test('lnb: checksum mismatch is a warning, not an error', async () => {
  const doc = await open(buildLnb(sampleFiles(), { badChecksums: true }));
  assert.equal(doc.entries.length, 4);
  assert.equal(doc.warnings.length, 2);
  assert.ok(doc.warnings.some((w) => /^Header checksum/.test(w)), 'header warning');
  assert.ok(doc.warnings.some((w) => /^Directory checksum/.test(w)), 'directory warning');
});

test('lnb: bad magic, legacy ZIP and tiny files are rejected', async () => {
  const lnb = buildLnb(sampleFiles());
  lnb[3] ^= 0xff;
  await assert.rejects(() => open(lnb), /^Not a LabNotebook \(\.lnb\) file$/);
  await assert.rejects(() => open(buildTrc()), /Not a LabNotebook/);
  await assert.rejects(() => open(new Uint8Array(0)), /Not a LabNotebook/);
  await assert.rejects(() => open(new Uint8Array(40)), /Not a LabNotebook/);
  const zip = concat([ascii('PK\x03\x04'), new Uint8Array(200)]);
  await assert.rejects(() => open(zip), /legacy ZIP notebooks are not supported yet/);
});

test('lnb: truncated or padded file is rejected', async () => {
  const lnb = buildLnb(sampleFiles());
  await assert.rejects(() => open(lnb.subarray(0, lnb.length - 10)), /truncated/);
  await assert.rejects(() => open(lnb.subarray(0, 81)), /truncated/);
  await assert.rejects(() => open(concat([lnb, new Uint8Array(1)])), /directory/);
});

test('lnb: fromBytes reads views and rejects out-of-range reads', async () => {
  const src = fromBytes(new Uint8Array([10, 11, 12, 13]));
  assert.equal(src.size, 4);
  assert.deepEqual(Array.from(await src.read(1, 2)), [11, 12]);
  assert.equal((await src.read(4, 0)).length, 0);
  await assert.rejects(() => src.read(3, 2), /Cannot read/);
  await assert.rejects(() => src.read(-1, 1), /Cannot read/);
});

test('lnb: fromFile reads ranges through Blob.slice (stub Blob: jsc has none)', async () => {
  const bytes = buildLnb(sampleFiles());
  const blob = { size: bytes.length, slice: (a, b) => ({ arrayBuffer: async () => bytes.slice(a, b).buffer }) };
  const doc = await openLnb(fromFile(blob));
  assert.equal(doc.entries.length, 4);
  const trc = await readEntry(doc, doc.traces[0]);
  assert.equal(trc.byteOffset, 0, 'own buffer');
  assert.equal(trc.length, doc.traces[0].size);
  await assert.rejects(() => doc.source.read(bytes.length - 1, 2), /Cannot read/);
  const short = { size: 10, slice: () => ({ arrayBuffer: async () => new ArrayBuffer(3) }) };
  await assert.rejects(() => fromFile(short).read(0, 5), /Short read/);
});

test('lnb: damaged directory entries are skipped or flagged by their directory position', async () => {
  const p = xpcfParts('<XPCFDir>' +
    '<XPCFEntry index="0" filename="C1.trc" type="2" attributes="1" dataOffset="0" dataSize="4" lastWriteTime="1"/>' +
    '<XPCFEntry index="1" filename="C2.trc" type="2" attributes="1" dataOffset="4"/>' +
    '<XPCFEntry index="2" type="1" attributes="1" dataOffset="4" dataSize="2"/>' +
    '<XPCFEntry index="3" filename="C3.trc" type="2" attributes="1" dataOffset="4" dataSize="9"/>' +
    '</XPCFDir>', 6);
  const doc = await openLnb(headerAndDirSource(p));
  assert.deepEqual(doc.entries.map((e) => e.filename), ['C1.trc', 'C3.trc']);
  assert.deepEqual(doc.warnings, [
    'Skipped directory entry 2: missing name, offset or size',
    'Skipped directory entry 3: missing name, offset or size',
    'C3.trc extends past the end of the data area',
  ]);
  assert.equal(doc.entries[1].lastWriteTime, '', 'missing attribute');
});

test('lnb: u64 fields and offsets above 4 GiB; opening reads only header and directory', async () => {
  const GiB = 2 ** 30;
  const entry = (index, name, type, offset, size) => `<XPCFEntry index="${index}" filename="${name}" ` +
    `filepath="D:\\x\\${name}" type="${type}" attributes="1" dataOffset="${offset}" dataSize="${size}" ` +
    'lastWriteTime="134118975767050167"/>';
  const p = xpcfParts('<XPCFDir>' + entry(0, 'C1.trc', 2, 0, 4 * GiB + 10) +
    entry(1, 'Setup.lss', 1, 4 * GiB + 10, GiB - 10) + '</XPCFDir>', 5 * GiB);
  const doc = await openLnb(headerAndDirSource(p));
  assert.equal(doc.header.dirOffset, 80 + 5 * GiB);
  assert.equal(doc.header.dataLength, 5 * GiB);
  assert.equal(doc.header.dirLength, p.dir.length);
  assert.deepEqual(doc.warnings, []);
  assert.equal(doc.traces[0].size, 4 * GiB + 10);
  assert.equal(doc.setup.offset, 80 + 4 * GiB + 10);
});

test('lss: fixture setup (aliases, types, model/firmware, no serial)', () => {
  const lss = parseLss(decodeText(buildLss({
    model: 'WR8038HD', firmware: '9.9.0', gridMode: 'Quad',
    traces: { C1: { useGrid: 'YT2', label: 'phase a', verScale: 7.5, verOffset: -180 }, F3: { view: false } },
  })));
  assert.equal(lss.model, 'WR8038HD');
  assert.equal(lss.firmware, '9.9.0');
  assert.equal(lss.gridMode, 'Quad');
  assert.equal(lss.values['XStreamDSO.Display.GridMode'], 'Quad');
  assert.equal(lss.values['XStreamDSO.Acquisition.C1.View'], true);
  assert.equal(lss.values['XStreamDSO.Acquisition.C1.VerScale'], 7.5);
  assert.equal(lss.values['XStreamDSO.Math.F3.View'], false);
  assert.deepEqual(Object.keys(lss.traces), ['C1', 'F3']);
  assert.deepEqual(lss.traces.C1, {
    view: true, useGrid: 'YT2', label: 'phase a', viewLabels: true, verScale: 7.5, verOffset: -180,
    path: 'XStreamDSO.Acquisition.C1', alias: '', useLandscape: '',
  });
  assert.equal(lss.traces.F3.view, false);
  assert.equal(lss.traces.F3.path, 'XStreamDSO.Math.F3');
  assert.ok(!JSON.stringify(lss).includes(SERIAL), 'serial must not be stored');
});

const LSS = [
  "' XStreamDSO ConfigurationVBScript ...",
  "' LECROY,WR8038HD,LCRY0000N00000,9.9.0",
  '',
  'On Error Resume Next',
  'set XStreamDSO = CreateObject("LeCroy.XStreamDSO")',
  'set RecallSetupLocker = XStreamDSO.RecallSetupLock',
  'XStreamDSO.HideClock = False',
  'Set Display = XStreamDSO.Display',
  "Display.GridMode = \"Quattro\" ' trailing comment",
  'Display.GridIntensity = 40 : Display.TraceStyle = "Line"',
  'Set WaveScan = XStreamDSO.WaveScan',
  'Set WaveScanScanDecode = WaveScan.ScanDecode',
  'WaveScanScanDecode.SelColor = RGB(220,120,60)',
  'WaveScanScanDecode.UseGrid = True',
  'WaveScanScanDecode.View = False',
  'Set RemoteSlaveDSO = XStreamDSO.RemoteSlaveDSO',
  'Set RemoteSlaveDSOC9 = RemoteSlaveDSO.C9',
  'RemoteSlaveDSOC9.View = False',
  'RemoteSlaveDSOC9.Alias = "Val_Meas"',
  'RemoteSlaveDSOC9.UseGrid = "YT1"',
  'RemoteSlaveDSOC9.VerScale = 60',
  'RemoteSlaveDSOC9.VerOffset = -180',
  'Set RemoteSlaveDSOC9HVD3206 = RemoteSlaveDSOC9.HVD3206',
  'RemoteSlaveDSOC9HVD3206.PrCoupling = "DC10M"',
  'Set Acquisition = XStreamDSO.Acquisition',
  'Set C1 = Acquisition.C1',
  'C1.View = True',
  'C1.UseGrid = "YT1"',
  'C1.UseLandscape = "MainLandscape"',
  "C1.LabelsText = \"it's \"\"I\"\" 1:2\"",
  'C1.LabelsPosition = "3.74310720759193E-02|(0)"',
  'C1.ViewLabels = True',
  'C1.VerScale = 7.5',
  'C1.VerOffset = -4.44444444444444E-02',
  'Set C1InputB = C1.InputB',
  'C1InputB.VerScale = 9',
  'Set C1InputBCP030 = C1InputB.CP030',
  'C1InputBCP030.CPxxxWriteDegaussReg = &hFF',
  'Set Maths = XStreamDSO.Math',
  'Set F1 = Maths.F1',
  '  F1.View = TRUE',
  'F1.UseGrid = "YT3"',
  'F1.Source1 = "C16"',
  'Set F1Zoom = F1.Zoom',
  'F1Zoom.VerZoom = 2.66666666666667',
  'F1Zoom.VerPos = 0.000000000001',
  'Set Zoom = XStreamDSO.Zoom',
  'Zoom.MultiZoomOn = False',
  'Set Z1 = Zoom.Z1',
  'Z1.View = False',
  'Z1.UseGrid = "NotOnGrid"',
  'Set Memory = XStreamDSO.Memory',
  'Set M12 = Memory.M12',
  'M12.Alias = "Ib-pcc"',
  'Set Motor = XStreamDSO.Motor',
  'Motor.UseGrid = "YT1"',
  'Motor.UseGrid = "NotOnGrid"',
  'Set MotorDetailed = Motor.Detailed',
  'Set MotorDetailedTP01 = MotorDetailed.TP01',
  'MotorDetailedTP01.View = True',
  'MotorDetailedTP01.UseGrid = "YT3"',
  'MotorDetailedTP01.UseLandscape = "Tab3"',
  'MotorDetailedTP01.VerScale = 0.01',
  'Set MotorDetailedDrvOutPower = MotorDetailed.DrvOutPower',
  'MotorDetailedDrvOutPower.View = False',
  'Set Measure = XStreamDSO.Measure',
  'Set P1 = Measure.P1',
  'P1.View = True',
  'Set WebEditor = XStreamDSO.WebEditor',
  'WebEditor.RemoveAll',
  'WebEditor.AddProcessor "LeCroy.WaveformRescale.1", "WebEditorProc1", 188, 66',
  'Set WebEditorProc1Proc = WebEditor.GetProcessor("WebEditorProc1")',
  'WebEditorProc1Proc.Multiplier = 0.666666667',
  'WebEditor.AddConnection "WebEditorProc1", "In", "C3ExecPassThru", "Out"',
  'Rem old-style comment = 1',
  'Dim x : x = 5 : If x Then Foo.Bar = 1',
  'C1.Deskew = Chr(65) & "z"',
  '@@@ = ??? garbage',
  'RecallSetupLocker.Unlock',
  'On Error GoTo 0',
  "' Place any custom VBScript code after this point",
].join('\r\n');

test('lss: alias chains, value types and ignored statements', () => {
  const { values, model, firmware, gridMode } = parseLss(LSS);
  assert.equal(model, 'WR8038HD');
  assert.equal(firmware, '9.9.0');
  assert.equal(gridMode, 'Quattro');
  assert.equal(values['XStreamDSO.HideClock'], false);
  assert.equal(values['XStreamDSO.Display.GridIntensity'], 40, 'statement before ":"');
  assert.equal(values['XStreamDSO.Display.TraceStyle'], 'Line', 'statement after ":"');
  assert.equal(values['XStreamDSO.WaveScan.ScanDecode.SelColor'], '#dc783c', 'RGB()');
  assert.equal(values['XStreamDSO.Acquisition.C1.LabelsText'], 'it\'s "I" 1:2', 'quotes, colon, apostrophe');
  assert.equal(values['XStreamDSO.Acquisition.C1.LabelsPosition'], '3.74310720759193E-02|(0)');
  assert.equal(values['XStreamDSO.Acquisition.C1.VerOffset'], -4.44444444444444e-2, 'exponent');
  assert.equal(values['XStreamDSO.Acquisition.C1.InputB.VerScale'], 9);
  assert.equal(values['XStreamDSO.Acquisition.C1.InputB.CP030.CPxxxWriteDegaussReg'], 255, '&h hex');
  assert.equal(values['XStreamDSO.Math.F1.View'], true, 'case-insensitive True, leading blanks');
  assert.equal(values['XStreamDSO.Math.F1.Zoom.VerZoom'], 2.66666666666667, 'three-level alias chain');
  assert.equal(values['XStreamDSO.Math.F1.Zoom.VerPos'], 1e-12);
  assert.equal(values['XStreamDSO.Zoom.MultiZoomOn'], false, '"Zoom" alias defined after F1Zoom');
  assert.equal(values['XStreamDSO.Motor.UseGrid'], 'NotOnGrid', 'last assignment wins');
  assert.equal(values['XStreamDSO.RemoteSlaveDSO.C9.HVD3206.PrCoupling'], 'DC10M');
  assert.equal(values['XStreamDSO.WebEditor.GetProcessor("WebEditorProc1").Multiplier'], 0.666666667);
  assert.ok(!('XStreamDSO.Acquisition.C1.Deskew' in values), 'expressions are skipped');
  assert.ok(!('Foo.Bar' in values), 'statements inside If are skipped');
  assert.ok(Object.keys(values).every((k) => k.startsWith('XStreamDSO.')), 'every path is resolved');
  assert.ok(!JSON.stringify(values).includes(SERIAL));
});

test('lss: trace objects (channels, OscilloSYNC slave channels, math, zoom, memory, MDA)', () => {
  const { traces } = parseLss(LSS);
  assert.deepEqual(Object.keys(traces), ['C9', 'C1', 'F1', 'Z1', 'M12', 'TP01']);
  assert.deepEqual(traces.C9, {
    view: false, useGrid: 'YT1', label: '', viewLabels: false, verScale: 60, verOffset: -180,
    path: 'XStreamDSO.RemoteSlaveDSO.C9', alias: 'Val_Meas', useLandscape: '',
  });
  assert.deepEqual(traces.C1, {
    view: true, useGrid: 'YT1', label: 'it\'s "I" 1:2', viewLabels: true, verScale: 7.5,
    verOffset: -4.44444444444444e-2, path: 'XStreamDSO.Acquisition.C1', alias: '', useLandscape: 'MainLandscape',
  });
  assert.equal(traces.F1.view, true);
  assert.equal(traces.F1.useGrid, 'YT3');
  assert.equal(traces.F1.verScale, null, 'math traces have no VerScale');
  assert.equal(traces.Z1.useGrid, 'NotOnGrid');
  assert.equal(traces.M12.alias, 'Ib-pcc');
  assert.equal(traces.M12.view, false, 'defaults when View is absent');
  assert.equal(traces.M12.useGrid, '');
  assert.equal(traces.TP01.path, 'XStreamDSO.Motor.Detailed.TP01');
  assert.equal(traces.TP01.useLandscape, 'Tab3');
  assert.equal(traces.TP01.verScale, 0.01);
});

test('lss: Measure("Pn") and Functions("Fn") collection items share the alias-form keys', () => {
  // Invented Setup.lss text. The alias form is what saved notebooks use; the direct form is the
  // documented collection syntax (MAUI automation manual pp. 4-20 and 4-22).
  const alias = parseLss([
    'Set Measure = XStreamDSO.Measure',
    'Set P1 = Measure.P1',
    'P1.ParamEngine = "Mean" : P1.Source1 = "C2" : P1.View = True',
    'Set Math = XStreamDSO.Math',
    'Set F2 = Math.F2',
    'F2.View = True : F2.UseGrid = "YT2" : F2.Operator1 = "Rescale"',
  ].join('\r\n'));
  const direct = parseLss([
    'XStreamDSO.Measure.Measure("P1").ParamEngine = "Mean"',
    'XStreamDSO.Measure.Measure( "P1" ).Source1 = "C2"',
    'Set m = XStreamDSO.Measure',
    'm.Measure("P1").View = True',
    'XStreamDSO.Math.Functions("F2").View = True',
    'Set F = XStreamDSO.Math.Functions("F2")',
    'F.UseGrid = "YT2" : F.Operator1 = "Rescale"',
  ].join('\r\n'));
  assert.deepEqual(direct.values, {
    'XStreamDSO.Measure.P1.ParamEngine': 'Mean', 'XStreamDSO.Measure.P1.Source1': 'C2',
    'XStreamDSO.Measure.P1.View': true, 'XStreamDSO.Math.F2.View': true,
    'XStreamDSO.Math.F2.UseGrid': 'YT2', 'XStreamDSO.Math.F2.Operator1': 'Rescale',
  });
  assert.deepEqual(direct.values, alias.values);
  assert.deepEqual(Object.keys(direct.traces), ['F2']);
  assert.deepEqual(direct.traces, alias.traces);
  assert.equal(direct.traces.F2.path, 'XStreamDSO.Math.F2');

  const mixed = parseLss('Measure.P3.View = False\r\nmeasure.MEASURE("p3").view = True\r\n' +
    'Math.Functions("F01").Source1 = "C1"');
  assert.deepEqual(mixed.values, { 'Measure.P3.View': true, 'Math.F01.Source1': 'C1' },
    'one key in any case, last value wins');

  const skipped = parseLss([
    'XStreamDSO.WebEditor.GetProcessor("Proc1").Multiplier = 2',
    'XStreamDSO.Measure.Functions("F1").View = True',
    'XStreamDSO.Math.Measure("P1").View = True',
    'XStreamDSO.Math.Functions("P1").View = True',
    'XStreamDSO.Measure.Measure(1).View = True',
    'XStreamDSO.Measure.Measure("P1").Accept.Item("x").Value = 1',
    'XStreamDSO.Measure.Measure("P1").ParamEngine = Engine()',
    'Set A = XStreamDSO.Other.Measure("P2")',
    'A.View = True',
  ].join('\r\n'));
  assert.deepEqual(skipped.values, { 'XStreamDSO.Other.Measure("P2").View': true },
    'other calls are skipped in statements and kept in Set targets, as before');

  const n = 100000;
  const t = Date.now();
  parseLss('A' + '.B("x")'.repeat(n / 7) + ' : X');
  parseLss('A.Measure.Measure("P' + '1'.repeat(n) + ' = 1');
  parseLss('Set A = X' + '.Math.Functions("F1"'.repeat(n / 20));
  const ms = Date.now() - t;
  assert.ok(ms < 1000, `took ${ms} ms`);
});

test('lss: empty and odd input never throws', () => {
  const empty = parseLss('');
  assert.deepEqual(empty, { values: {}, model: '', firmware: '', gridMode: '', traces: {} });
  const odd = parseLss('"unterminated\n= 5\nX.Y = \nSet = Q\nSet A = \nA.B = 1\n:::\n');
  assert.deepEqual(odd.values, { 'A.B': 1 });
});

test('lss: Rem comments run to the end of the line, even past ":" and quotes', () => {
  const { values } = parseLss('Rem see: A.B = 1\r\nrem it"s : C.D = 2\r\nE.F = 3 : REM x : G.H = 4\r\n' +
    'Rem\r\nRemote.X = 5\r\nI.J = 6 : Rem');
  assert.deepEqual(values, { 'E.F': 3, 'Remote.X': 5, 'I.J': 6 });
});

test('lss: trace names from the file never reach Object.prototype', () => {
  const { traces } = parseLss('Set T = XStreamDSO.Tools\r\nSet P = T.__proto__\r\nP.View = True\r\n' +
    'P.UseGrid = "YT2"\r\nT.constructor.View = False\r\nT.constructor.UseGrid = "YT1"');
  assert.deepEqual(Object.keys(traces), ['__proto__', 'constructor']);
  assert.equal(traces['__proto__'].useGrid, 'YT2');
  assert.equal(traces.constructor.path, 'XStreamDSO.Tools.constructor');
  const plain = parseLss('A.B = 1').traces;
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(plain[name], undefined, name);
  }
});

test('lnb/lss/xport: damaged input is parsed in linear time', async () => {
  const n = 100000; // each case took seconds with backtracking regexes
  const t = Date.now();
  parseLss('A.B = ' + '1'.repeat(n) + 'x');
  parseLss('A.B = ' + '1'.repeat(n) + '.' + '1'.repeat(n) + 'e');
  const unclosed = '<Step>'.repeat(n / 6) + '<Trace>'.repeat(n / 7) + '<Step '.repeat(n / 6);
  assert.deepEqual(parseXPortRecord(unclosed).steps, []);
  const dir = '<XPCFDir><XPCFEntry ' + 'a'.repeat(n) + '/>' + '<XPCFEntry '.repeat(n / 11) + '</XPCFDir>';
  const p = xpcfParts(dir, 0);
  const doc = await openLnb(headerAndDirSource(p));
  assert.deepEqual(doc.entries, []);
  assert.deepEqual(doc.warnings, ['Skipped directory entry 1: missing name, offset or size']);
  const ms = Date.now() - t;
  assert.ok(ms < 1000, `took ${ms} ms`);
});

test('xport: fixture record fields', () => {
  const rec = parseXPortRecord(decodeText(buildXPortRecord({ title: 'note--00001', description: 'test run',
    traces: ['C1', 'C2', 'F1'] })));
  assert.deepEqual(rec, {
    title: 'note--00001',
    description: 'test run',
    reportTime: '1/3/2026 2:06:15 AM',
    numSteps: 1,
    steps: [{
      screenDumps: ['ScreenDump.png'],
      setup: 'Setup.lss',
      traces: [{ filename: 'C1.trc', source: 'C1' }, { filename: 'C2.trc', source: 'C2' },
        { filename: 'F1.trc', source: 'F1' }],
    }],
  });
  assert.ok(!JSON.stringify(rec).includes(SERIAL), 'serial must not be exposed');
});

test('xport: entities, empty elements, declaration and several steps', () => {
  const s = (tag, v) => `<${tag} xmlns:dt="urn:schemas-microsoft-com:datatypes" dt:dt="string">${v}</${tag}>`;
  const step = (i, traces) => `<Step>${s('StepIndex', i)}<ScreenDumps>${s('ScreenDump', `Shot${i}.png`)}` +
    `</ScreenDumps>${s('Setup', 'Setup.lss')}<Traces>${traces.map((t) =>
      `<Trace>${s('Filename', t + '.trc')}${s('Source', t)}</Trace>`).join('')}</Traces></Step>`;
  const xml = '<?xml version="1.0"?>\r\n<MyLabNotebook><MyLabNotebookEntry><ReportEntry>' +
    s('SerialNumber', SERIAL) + s('Title', 'A &amp; B &lt;1&gt; &#233;&#x20AC;') +
    '<Description/>' + s('ReportTime', '21.10.2013 15:08:03') + s('NumSteps', '2') +
    '</ReportEntry>' + step(0, ['C1']) + step(1, ['F1', 'TP01']) +
    `<ScopeInfo>${s('ScopeID', 'SCOPE-ID')}${s('LicenseData', 'LICENSE')}</ScopeInfo>` +
    '</MyLabNotebookEntry></MyLabNotebook>\r\n';
  const rec = parseXPortRecord(xml);
  assert.equal(rec.title, 'A & B <1> é€');
  assert.equal(rec.description, '');
  assert.equal(rec.reportTime, '21.10.2013 15:08:03');
  assert.equal(rec.numSteps, 2);
  assert.equal(rec.steps.length, 2);
  assert.deepEqual(rec.steps[1], { screenDumps: ['Shot1.png'], setup: 'Setup.lss',
    traces: [{ filename: 'F1.trc', source: 'F1' }, { filename: 'TP01.trc', source: 'TP01' }] });
  const json = JSON.stringify(rec);
  for (const secret of [SERIAL, 'SCOPE-ID', 'LICENSE']) assert.ok(!json.includes(secret), secret);
  assert.deepEqual(Object.keys(rec), ['title', 'description', 'reportTime', 'numSteps', 'steps']);
  assert.deepEqual(parseXPortRecord('garbage'), { title: '', description: '', reportTime: '', numSteps: 0, steps: [] });
});

test('text: decodeText handles UTF-8, UTF-16LE with BOM and Windows-1252 fallback', () => {
  const u8 = (...b) => new Uint8Array(b);
  assert.equal(decodeText(ascii('Setup.lss\r\n')), 'Setup.lss\r\n');
  // "µs 한 😀" in UTF-8 (2-, 3- and 4-byte sequences)
  assert.equal(decodeText(u8(0xc2, 0xb5, 0x73, 0x20, 0xed, 0x95, 0x9c, 0x20, 0xf0, 0x9f, 0x98, 0x80)),
    'µs 한 😀');
  assert.equal(decodeText(u8(0xef, 0xbb, 0xbf, 0x41)), 'A', 'UTF-8 BOM is skipped');
  // UTF-16LE with BOM: "A한"
  assert.equal(decodeText(u8(0xff, 0xfe, 0x41, 0x00, 0x5c, 0xd5)), 'A한');
  // Windows-1252 bytes are not valid UTF-8: "µs", "café", lone continuation, truncated and overlong forms
  assert.equal(decodeText(u8(0xb5, 0x73)), 'µs');
  assert.equal(decodeText(u8(0x63, 0x61, 0x66, 0xe9)), 'café');
  assert.equal(decodeText(u8(0xe9, 0x74, 0xe9)), 'été');
  assert.equal(decodeText(u8(0xc0, 0xaf)), 'À¯', 'overlong');
  assert.equal(decodeText(u8(0xed, 0xa0, 0x80)), 'í\u00a0€', 'encoded surrogate');
  // 0x80..0x9F are Windows-1252 punctuation, not invisible C1 controls; unassigned 0x81 stays U+0081
  assert.equal(decodeText(u8(0x80, 0x20, 0x93, 0x41, 0x94, 0x96, 0x92, 0x9f, 0x81)), '€ “A”–’Ÿ\u0081');
  assert.equal(decodeText(u8(0xc2, 0xb5, 0xb5)), 'µµ', 'valid sequence then a stray byte');
  assert.equal(decodeText(u8()), '');
  const big = new Uint8Array(100000).fill(0x41);
  assert.equal(decodeText(big).length, 100000, 'long text');
});

test('time: filetimeToDate', () => {
  assert.equal(filetimeToDate('134118975767050167').toISOString(), '2026-01-03T07:06:16.705Z');
  assert.equal(filetimeToDate('132579694395926503').toISOString(), '2021-02-16T17:17:19.592Z');
  assert.equal(filetimeToDate('116444736000000000').getTime(), 0, 'Unix epoch');
  assert.equal(filetimeToDate('0').toISOString(), '1601-01-01T00:00:00.000Z');
  assert.ok(Number.isNaN(filetimeToDate('').getTime()));
  assert.ok(Number.isNaN(filetimeToDate('12x4').getTime()));
});
