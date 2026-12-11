// Builders for small synthetic LeCroy files (no real measurement data in this public repo).
// DOM-free: runs in browsers and in macOS JavaScriptCore.
//
// Layouts follow the vendor LECROY_2_3 waveform template and the XPCF container observed in
// real LabNotebook files (see README "LNB format notes").

const DESC_LEN = 346;

export const XPCF_MAGIC = [
  0x34, 0x43, 0xf7, 0x4c, 0xae, 0x04, 0xd8, 0xe3, 0x8e, 0x6f, 0xb8, 0x21, 0xa0, 0xbe, 0xd3, 0x90,
];

export function ascii(s) {
  const a = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 0xff;
  return a;
}

export function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function putStr(u8, off, len, s) {
  for (let i = 0; i < len; i++) u8[off + i] = i < s.length ? s.charCodeAt(i) & 0x7f : 0;
}

/**
 * Build a LECROY_2_3 .trc file.
 * @param {Object} o
 * @param {ArrayLike<number>} [o.raw=[0]]     Raw codes for all segments, concatenated.
 * @param {boolean} [o.word=true]             COMM_TYPE: true = int16 (1), false = int8 (0).
 * @param {boolean} [o.littleEndian=true]     COMM_ORDER: true = LOFIRST (1), false = HIFIRST (0).
 * @param {number} [o.gain=0.001]             VERTICAL_GAIN.
 * @param {number} [o.offset=0]               VERTICAL_OFFSET (y = gain*raw - offset).
 * @param {number} [o.dt=1e-9]                HORIZ_INTERVAL.
 * @param {number} [o.t0=0]                   HORIZ_OFFSET.
 * @param {string} [o.vUnit='V']              VERTUNIT.
 * @param {string} [o.hUnit='S']              HORUNIT.
 * @param {number} [o.segments=1]             SUBARRAY_COUNT.
 * @param {Array<[number, number]>} [o.trigTimes]  [TRIGGER_TIME, TRIGGER_OFFSET] per segment (required when segments > 1).
 * @param {string} [o.userText='']            USER_TEXT block.
 * @param {number} [o.risLength=0]            RIS_TIME_ARRAY byte length (zero-filled).
 * @param {boolean} [o.blockHeader=true]      Prefix "#9" + 9-digit byte count, as in files saved by MAUI.
 * @param {string} [o.template='LECROY_2_3']
 * @param {string} [o.instrument='LECROYMAUI']
 * @param {string} [o.traceLabel='']
 * @param {number} [o.nominalBits]
 * @param {number} [o.waveSource=0]
 * @param {number} [o.acqDuration=0]          ACQ_DURATION.
 * @param {number} [o.recordType=0]
 * @param {number} [o.timebase=31]
 * @returns {Uint8Array}
 * triggerSeconds: seconds field of the trigger timestamp (default 0).
 */
export function buildTrc(o = {}) {
  const word = o.word !== false;
  const le = o.littleEndian !== false;
  const raw = o.raw ?? [0];
  const count = raw.length;
  const segs = o.segments ?? 1;
  const trig = o.trigTimes ?? [];
  if (segs > 1 && trig.length !== segs) throw new Error('trigTimes needs one entry per segment');
  const userText = ascii(o.userText ?? '');
  const trigLen = trig.length * 16;
  const risLen = o.risLength ?? 0;
  const arr1Len = count * (word ? 2 : 1);

  const desc = new Uint8Array(DESC_LEN);
  const dv = new DataView(desc.buffer);
  putStr(desc, 0, 16, 'WAVEDESC');
  putStr(desc, 16, 16, o.template ?? 'LECROY_2_3');
  dv.setUint16(32, word ? 1 : 0, le);            // COMM_TYPE
  dv.setUint16(34, le ? 1 : 0, le);              // COMM_ORDER
  dv.setInt32(36, DESC_LEN, le);                 // WAVE_DESCRIPTOR
  dv.setInt32(40, userText.length, le);          // USER_TEXT
  dv.setInt32(44, 0, le);                        // RES_DESC1
  dv.setInt32(48, trigLen, le);                  // TRIGTIME_ARRAY
  dv.setInt32(52, risLen, le);                   // RIS_TIME_ARRAY
  dv.setInt32(56, 0, le);                        // RES_ARRAY1
  dv.setInt32(60, arr1Len, le);                  // WAVE_ARRAY_1
  dv.setInt32(64, 0, le);                        // WAVE_ARRAY_2
  putStr(desc, 76, 16, o.instrument ?? 'LECROYMAUI');
  putStr(desc, 96, 16, o.traceLabel ?? '');      // TRACE_LABEL
  dv.setInt32(116, count, le);                   // WAVE_ARRAY_COUNT
  dv.setInt32(120, count, le);                   // PNTS_PER_SCREEN
  dv.setInt32(124, 0, le);                       // FIRST_VALID_PNT
  dv.setInt32(128, Math.max(0, count - 1), le);  // LAST_VALID_PNT
  dv.setInt32(136, 1, le);                       // SPARSING_FACTOR
  dv.setInt32(144, segs, le);                    // SUBARRAY_COUNT
  dv.setInt32(148, 1, le);                       // SWEEPS_PER_ACQ
  dv.setFloat32(156, o.gain ?? 0.001, le);       // VERTICAL_GAIN
  dv.setFloat32(160, o.offset ?? 0, le);         // VERTICAL_OFFSET
  dv.setUint16(172, o.nominalBits ?? (word ? 12 : 8), le);
  dv.setUint16(174, segs, le);                   // NOM_SUBARRAY_COUNT
  dv.setFloat32(176, o.dt ?? 1e-9, le);          // HORIZ_INTERVAL
  dv.setFloat64(180, o.t0 ?? 0, le);             // HORIZ_OFFSET
  putStr(desc, 196, 48, o.vUnit ?? 'V');         // VERTUNIT
  putStr(desc, 244, 48, o.hUnit ?? 'S');         // HORUNIT
  dv.setFloat64(296, o.triggerSeconds ?? 0, le);                     // TRIGGER_TIME: seconds
  dv.setUint8(306, 1);                           //   days
  dv.setUint8(307, 1);                           //   months
  dv.setInt16(308, 2026, le);                    //   year
  dv.setFloat32(312, o.acqDuration ?? 0, le);     // ACQ_DURATION
  dv.setUint16(316, o.recordType ?? 0, le);      // RECORD_TYPE
  dv.setUint16(324, o.timebase ?? 31, le);       // TIMEBASE
  dv.setFloat32(328, 1, le);                     // PROBE_ATT
  dv.setUint16(344, o.waveSource ?? 0, le);      // WAVE_SOURCE

  const trigBytes = new Uint8Array(trigLen);
  const tdv = new DataView(trigBytes.buffer);
  trig.forEach(([tt, toff], k) => {
    tdv.setFloat64(k * 16, tt, le);
    tdv.setFloat64(k * 16 + 8, toff, le);
  });

  const data = new Uint8Array(arr1Len);
  const ddv = new DataView(data.buffer);
  for (let i = 0; i < count; i++) {
    if (word) ddv.setInt16(i * 2, raw[i], le);
    else ddv.setInt8(i, raw[i]);
  }

  const body = concat([desc, userText, trigBytes, new Uint8Array(risLen), data]);
  if (o.blockHeader === false) return body;
  return concat([ascii('#9' + String(body.length).padStart(9, '0')), body]);
}

const TYPE_BY_EXT = { trc: 2, lss: 1, xml: 4, png: 6 };
const ATTR_BY_TYPE = { 1: 1, 2: 1, 4: 8, 6: 32 };

function byteSum(u8) {
  let s = 0;
  for (let i = 0; i < u8.length; i++) s += u8[i];
  return s;
}

/**
 * Build an XPCF LabNotebook container. Files are stored in the given order.
 * @param {{name: string, bytes: Uint8Array, type?: number}[]} files
 * @param {Object} [o]
 * @param {boolean} [o.badChecksums=false]  Store wrong checksums (to test warnings).
 * @returns {Uint8Array}
 */
export function buildLnb(files, o = {}) {
  let off = 0;
  const entries = files.map((f, index) => {
    const ext = f.name.split('.').pop().toLowerCase();
    const type = f.type ?? TYPE_BY_EXT[ext] ?? 0;
    const e = { index, name: f.name, type, attributes: ATTR_BY_TYPE[type] ?? 1, offset: off, size: f.bytes.length };
    off += f.bytes.length;
    return e;
  });
  const dataLength = off;
  const xml = '<XPCFDir>' + entries.map((e) =>
    `<XPCFEntry index="${e.index}" filename="${e.name}" ` +
    `filepath="D:\\Temp\\LabNotebookTemp\\MyLabNotebook\\Default\\{00000000-0000-0000-0000-000000000000}\\${e.name}" ` +
    `type="${e.type}" attributes="${e.attributes}" dataOffset="${e.offset}" dataSize="${e.size}" ` +
    `lastWriteTime="134118975767050167"/>`).join('') + '</XPCFDir>';
  const dir = ascii(xml);

  const header = new Uint8Array(80);
  header.set(XPCF_MAGIC, 0);
  const hv = new DataView(header.buffer);
  const u64 = (pos, v) => {
    hv.setUint32(pos, v % 2 ** 32, true);
    hv.setUint32(pos + 4, Math.floor(v / 2 ** 32), true);
  };
  hv.setUint32(0x18, 1, true);
  u64(0x20, 80);
  u64(0x28, 80 + dataLength);
  u64(0x30, dir.length);
  u64(0x38, byteSum(dir) + (o.badChecksums ? 1 : 0));
  u64(0x40, 80);
  u64(0x48, dataLength);
  u64(0x10, byteSum(header) + (o.badChecksums ? 1 : 0)); // bytes 0x10..0x17 are still zero here
  return concat([header, ...files.map((f) => f.bytes), dir]);
}

/**
 * Minimal Setup.lss text in the shape MAUI writes (CRLF, VBScript).
 * @param {{model?: string, firmware?: string, gridMode?: string,
 *          traces?: Object<string, {view?: boolean, useGrid?: string, label?: string, verScale?: number, verOffset?: number}>,
 *          extra?: string[]}} [o]  extra: further VBScript lines appended as they are (e.g. Horizontal
 *          settings, "F1.Zoom.HorZoom = 10")
 */
export function buildLss(o = {}) {
  const lines = [
    "' XStreamDSO ConfigurationVBScript ...",
    `' LECROY,${o.model ?? 'WR8108HD'},LCRY0000N00000,${o.firmware ?? '10.4.0'}`,
    "' Saturday, January 3, 2026 2:06:16 AM",
    '',
    'On Error Resume Next',
    'set XStreamDSO = CreateObject("LeCroy.XStreamDSO")',
    '',
    'Set Display = XStreamDSO.Display',
    `Display.GridMode = "${o.gridMode ?? 'Single'}"`,
    'Set Acquisition = XStreamDSO.Acquisition',
    'Set Math = XStreamDSO.Math',
  ];
  for (const [name, t] of Object.entries(o.traces ?? {})) {
    const parent = name.startsWith('F') ? 'Math' : 'Acquisition';
    lines.push(
      `Set ${name} = ${parent}.${name}`,
      `${name}.View = ${t.view === false ? 'False' : 'True'}`,
      `${name}.UseGrid = "${t.useGrid ?? 'YT1'}"`,
      `${name}.LabelsText = "${t.label ?? ''}"`,
      `${name}.ViewLabels = ${t.label ? 'True' : 'False'}`,
      `${name}.VerScale = ${t.verScale ?? 1}`,
      `${name}.VerOffset = ${t.verOffset ?? 0}`,
    );
  }
  lines.push(...(o.extra ?? []));
  return ascii(lines.join('\r\n') + '\r\n');
}

/**
 * Minimal XPortRecord.xml in the shape MAUI writes.
 * @param {{title?: string, description?: string, traces?: string[]}} [o]
 */
export function buildXPortRecord(o = {}) {
  const s = (tag, v) => `<${tag} xmlns:dt="urn:schemas-microsoft-com:datatypes" dt:dt="string">${v}</${tag}>`;
  const traces = (o.traces ?? ['C1']).map((t) => `<Trace>${s('Filename', t + '.trc')}${s('Source', t)}</Trace>`).join('');
  const xml = '<MyLabNotebook><MyLabNotebookEntry><ReportEntry>' +
    s('ReportID', '{00000000-0000-0000-0000-000000000000}') + s('Origin', 'EngineerNotebook') +
    s('SerialNumber', 'LCRY0000N00000') + s('UserID', 'LeCroyUser') +
    s('Title', o.title ?? 'test-note') + s('Description', o.description ?? 'synthetic') +
    s('ReportTime', '1/3/2026 2:06:15 AM') + s('NumSteps', '1') +
    '</ReportEntry><Step>' + s('StepIndex', '0') + s('StepTime', '1/3/2026 2:06:15 AM') +
    '<ScreenDumps>' + s('ScreenDump', 'ScreenDump.png') + '</ScreenDumps>' + s('Setup', 'Setup.lss') +
    '<Traces>' + traces + '</Traces></Step></MyLabNotebookEntry></MyLabNotebook>\r\n';
  return ascii(xml);
}
