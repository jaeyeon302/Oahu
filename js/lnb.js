// LabNotebook (.lnb) reader: the XPCF container, Setup.lss (MAUI VBScript) and XPortRecord.xml.
// DOM-free ES module: runs in browsers and in macOS JavaScriptCore (no TextDecoder, DOMParser,
// Node APIs or BigInt). Data shapes (ByteSource, LnbDocument, LssSetup, ...) are in ./types.js.
//
// Container layout, little-endian: an 80-byte header, the stored files back to back from byte 80,
// then a plain-text XML directory that runs to the end of the file:
//   <XPCFDir><XPCFEntry index=".." filename=".." filepath=".." type=".." attributes=".."
//            dataOffset=".." dataSize=".." lastWriteTime=".."/>...</XPCFDir>
// dataOffset is relative to the data start (80). Directory order is not trace order.

const HEADER_LENGTH = 80;
const XPCF_MAGIC = [
  0x34, 0x43, 0xf7, 0x4c, 0xae, 0x04, 0xd8, 0xe3, 0x8e, 0x6f, 0xb8, 0x21, 0xa0, 0xbe, 0xd3, 0x90,
];
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // "PK\x03\x04": pre-XPCF notebooks were ZIP archives

// ---------------------------------------------------------------------------------------------
// Byte sources

function checkRange(size, offset, length) {
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 ||
      offset + length > size) {
    throw new RangeError(`Cannot read ${length} bytes at offset ${offset} of a ${size}-byte file`);
  }
}

/**
 * ByteSource over bytes already in memory. read() resolves to a view into `u8` (no copy), so its
 * byteOffset can be odd.
 * @param {Uint8Array} u8
 * @returns {import('./types.js').ByteSource}
 */
export function fromBytes(u8) {
  return {
    size: u8.length,
    async read(offset, length) {
      checkRange(u8.length, offset, length);
      return u8.subarray(offset, offset + length);
    },
  };
}

/**
 * ByteSource over a browser File/Blob. Each read() copies only the requested range into a fresh,
 * 0-aligned buffer, so multi-hundred-MB notebooks are never loaded whole.
 * @param {Blob} file
 * @returns {import('./types.js').ByteSource}
 */
export function fromFile(file) {
  return {
    size: file.size,
    async read(offset, length) {
      checkRange(file.size, offset, length);
      const buffer = await file.slice(offset, offset + length).arrayBuffer();
      if (buffer.byteLength !== length) {
        throw new Error(`Short read: wanted ${length} bytes at offset ${offset}, got ${buffer.byteLength}`);
      }
      return new Uint8Array(buffer);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Container

function startsWith(u8, prefix) {
  return u8.length >= prefix.length && prefix.every((b, i) => u8[i] === b);
}

function byteSum(u8) {
  let sum = 0;
  for (let i = 0; i < u8.length; i++) sum += u8[i];
  return sum;
}

/** Non-negative decimal integer attribute, or NaN. */
function toInt(s) {
  return /^\d+$/.test(s ?? '') ? Number(s) : NaN;
}

/** Natural, case-insensitive order: "TP2" < "TP10", "ACInSync" < "ACinSyncZ". */
function naturalCompare(a, b) {
  const x = a.toLowerCase().split(/(\d+)/);
  const y = b.toLowerCase().split(/(\d+)/);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    // split() with a capturing group puts the digit runs at the odd indexes.
    const diff = i % 2 ? Number(x[i]) - Number(y[i]) : 0;
    return diff || (x[i] < y[i] ? -1 : 1);
  }
  return x.length - y.length || (a < b ? -1 : a > b ? 1 : 0);
}

const TRACE_KINDS = 'CFMZ';

/** Channels, then math, memories and zooms (each by number); any other name after, alphabetically. */
function compareTraceNames(a, b) {
  const rank = (name) => {
    const m = /^([CFMZ])\d+$/i.exec(name);
    return m ? TRACE_KINDS.indexOf(m[1].toUpperCase()) : TRACE_KINDS.length;
  };
  return rank(a) - rank(b) || naturalCompare(a, b);
}

const baseName = (filename) => filename.replace(/\.[^.]*$/, '');

/** An Error with an issue {code, vars} for translated messages (js/parser-messages.js). */
const issueError = (message, code, vars) => Object.assign(new Error(message), { issue: { code, vars } });

/**
 * Open a LabNotebook: read and check the header, then read and parse the directory. File contents
 * are not read (see readEntry). Checksum mismatches become warnings; structural damage throws.
 * @param {import('./types.js').ByteSource} source
 * @returns {Promise<import('./types.js').LnbDocument>}
 */
export async function openLnb(source) {
  const head = await source.read(0, Math.min(HEADER_LENGTH, source.size));
  if (startsWith(head, ZIP_MAGIC)) {
    throw issueError('This is a legacy ZIP LabNotebook; legacy ZIP notebooks are not supported yet', 'lnb.legacyZip', {});
  }
  if (head.length < HEADER_LENGTH || !startsWith(head, XPCF_MAGIC)) {
    throw issueError('Not a LabNotebook (.lnb) file', 'lnb.notLnb', {});
  }

  const view = new DataView(head.buffer, head.byteOffset, HEADER_LENGTH);
  // u64 fields are read as two u32 halves; every real value is far below 2^53.
  const u64 = (pos) => view.getUint32(pos, true) + view.getUint32(pos + 4, true) * 2 ** 32;
  const header = {
    headerChecksum: u64(0x10),
    version: view.getUint32(0x18, true),
    dataStart: u64(0x20),
    dirOffset: u64(0x28),
    dirLength: u64(0x30),
    dirChecksum: u64(0x38),
    dataLength: u64(0x48),
  };
  if (header.dirOffset < HEADER_LENGTH || header.dirOffset + header.dirLength !== source.size) {
    throw issueError(`Damaged or truncated LabNotebook: the directory (${header.dirLength} bytes at ` +
      `${header.dirOffset}) does not end at the end of the file (${source.size} bytes)`,
    'lnb.directoryRange', { length: header.dirLength, offset: header.dirOffset, size: source.size });
  }

  const warnings = [];
  const issues = []; // issues[i]: {code, vars} of warnings[i]
  const warn = (text, code, vars) => { warnings.push(text); issues.push({ code, vars }); };
  if (header.version !== 1) warn(`Unknown container version ${header.version}`, 'lnb.version', { version: header.version });
  // The header checksum is the byte sum of the header with its own 8 bytes (0x10..0x17) left out.
  const headerSum = byteSum(head) - byteSum(head.subarray(0x10, 0x18));
  if (headerSum !== header.headerChecksum) {
    warn(`Header checksum mismatch (stored ${header.headerChecksum}, computed ${headerSum})`,
      'lnb.headerChecksum', { stored: header.headerChecksum, computed: headerSum });
  }
  if (header.dataStart + header.dataLength !== header.dirOffset) {
    warn(`Header data length ${header.dataLength} does not reach the directory at ${header.dirOffset}`,
      'lnb.dataLength', { length: header.dataLength, offset: header.dirOffset });
  }

  const dirBytes = await source.read(header.dirOffset, header.dirLength);
  const dirSum = byteSum(dirBytes);
  if (dirSum !== header.dirChecksum) {
    warn(`Directory checksum mismatch (stored ${header.dirChecksum}, computed ${dirSum})`,
      'lnb.dirChecksum', { stored: header.dirChecksum, computed: dirSum });
  }
  const dirText = decodeText(dirBytes);
  if (!/<XPCFDir\b/.test(dirText)) throw issueError('Damaged LabNotebook: no file directory found', 'lnb.noDirectory', {});

  const entries = [];
  let position = 0; // 1-based position in the directory, for warnings
  // Both patterns stay linear on damaged text: a tag stops at the next '<' (never part of a valid
  // start tag), and an attribute name must follow whitespace, so a long word is scanned once.
  for (const m of dirText.matchAll(/<XPCFEntry\b([^<>]*?)\/?>/g)) {
    position++;
    const attrs = {};
    for (const a of m[1].matchAll(/(?:^|\s)([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[a[1]] = decodeEntities(a[2] ?? a[3]);
    }
    // `filepath` is deliberately ignored: it is a path on the instrument, not inside this file.
    const entry = {
      index: toInt(attrs.index),
      filename: attrs.filename ?? '',
      type: toInt(attrs.type),
      attributes: toInt(attrs.attributes),
      offset: header.dataStart + toInt(attrs.dataOffset),
      size: toInt(attrs.dataSize),
      lastWriteTime: attrs.lastWriteTime ?? '',
    };
    if (!entry.filename || Number.isNaN(entry.offset) || Number.isNaN(entry.size)) {
      warn(`Skipped directory entry ${position}: missing name, offset or size`, 'lnb.skippedEntry', { position });
      continue;
    }
    if (entry.offset + entry.size > header.dirOffset) {
      warn(`${entry.filename} extends past the end of the data area`, 'lnb.pastEnd', { name: entry.filename });
    }
    entries.push(entry);
  }

  // An entry reaching into the directory stays listed (with its warning) but is never picked.
  const stored = entries.filter((e) => e.offset + e.size <= header.dirOffset);
  const withExt = (ext) => stored.filter((e) => e.filename.toLowerCase().endsWith(ext));
  const named = (list, name) => list.find((e) => e.filename.toLowerCase() === name) ?? list[0] ?? null;
  const traces = stored.filter((e) => e.type === 2 || e.filename.toLowerCase().endsWith('.trc'))
    .sort((a, b) => compareTraceNames(baseName(a.filename), baseName(b.filename)) || a.index - b.index);
  return {
    source,
    header,
    entries,
    traces,
    setup: named(withExt('.lss'), 'setup.lss'),
    screenDump: named(withExt('.png'), 'screendump.png'),
    record: stored.find((e) => e.filename.toLowerCase() === 'xportrecord.xml') ?? null,
    warnings,
    issues,
  };
}

/**
 * Bytes of one stored file (exactly entry.size bytes). Rejects an entry that reaches past the data
 * area (into the directory of an .lnb, or past the end of a loose-.trc document, whose header is null).
 * @param {import('./types.js').LnbDocument} doc
 * @param {import('./types.js').LnbEntry} entry
 * @returns {Promise<Uint8Array>}
 */
export async function readEntry(doc, entry) {
  const dataEnd = doc.header ? doc.header.dirOffset : doc.source.size;
  if (entry.offset + entry.size > dataEnd) {
    throw issueError(`${entry.filename} extends past the end of the data area`, 'lnb.pastEnd', { name: entry.filename });
  }
  return doc.source.read(entry.offset, entry.size);
}

/**
 * Text of one stored file, decoded with decodeText.
 * @param {import('./types.js').LnbDocument} doc
 * @param {import('./types.js').LnbEntry} entry
 * @returns {Promise<string>}
 */
export async function readText(doc, entry) {
  return decodeText(await readEntry(doc, entry));
}

// ---------------------------------------------------------------------------------------------
// Text decoding (no TextDecoder in JavaScriptCore)

const CHUNK = 8192; // code units per String.fromCharCode call (keeps the argument list small)

function unitsToString(units, count) {
  let s = '';
  for (let i = 0; i < count; i += CHUNK) {
    s += String.fromCharCode.apply(null, units.subarray(i, Math.min(count, i + CHUNK)));
  }
  return s;
}

// Windows-1252 characters for bytes 0x80..0x9F (Latin-1 has invisible C1 controls there). The five
// unassigned bytes keep their Latin-1 meaning, as in the WHATWG "windows-1252" decoder.
const CP1252_80_9F =
  '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f' +
  '\u0090‘’“”•–—˜™š›œ\u009džŸ';

/**
 * Decode stored text. UTF-16LE when it starts with an FF FE byte-order mark; otherwise UTF-8 (an
 * EF BB BF mark is skipped), where every byte that does not start a valid UTF-8 sequence is read as
 * Windows-1252 (the ANSI code page MAUI writes on Western systems), so such text still comes out
 * readable.
 * @param {Uint8Array} u8
 * @returns {string}
 */
export function decodeText(u8) {
  if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) {
    const units = new Uint16Array((u8.length - 2) >> 1);
    for (let k = 0; k < units.length; k++) units[k] = u8[2 + 2 * k] | (u8[3 + 2 * k] << 8);
    return unitsToString(units, units.length);
  }

  // UTF-8 never needs more UTF-16 code units than it has bytes.
  const units = new Uint16Array(u8.length);
  let n = 0;
  let i = u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf ? 3 : 0;
  while (i < u8.length) {
    const lead = u8[i];
    // Sequence length from the lead byte; C0, C1 and F5..FF can never start a valid sequence.
    let len = lead < 0x80 ? 1 : lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3
      : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
    let cp = len > 1 ? lead & (0xff >> (len + 1)) : lead;
    for (let k = 1; k < len; k++) {
      const next = u8[i + k];
      if (next === undefined || (next & 0xc0) !== 0x80) { len = 0; break; }
      cp = (cp << 6) | (next & 0x3f);
    }
    // Reject overlong forms, UTF-16 surrogates and code points above U+10FFFF.
    if ((len === 3 && (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff))) ||
        (len === 4 && (cp < 0x10000 || cp > 0x10ffff))) {
      len = 0;
    }
    if (len === 0) { // invalid: this byte alone, as Windows-1252
      cp = lead >= 0x80 && lead <= 0x9f ? CP1252_80_9F.charCodeAt(lead - 0x80) : lead;
      len = 1;
    }
    if (cp > 0xffff) {
      cp -= 0x10000;
      units[n++] = 0xd800 + (cp >> 10);
      units[n++] = 0xdc00 + (cp & 0x3ff);
    } else {
      units[n++] = cp;
    }
    i += len;
  }
  return unitsToString(units, n);
}

const XML_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decodeEntities(s) {
  return s.replace(/&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|(lt|gt|amp|quot|apos));/g, (all, hex, dec, name) => {
    if (name) return XML_ENTITIES[name];
    const cp = hex ? parseInt(hex, 16) : Number(dec);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
  });
}

// ---------------------------------------------------------------------------------------------
// Setup.lss (MAUI VBScript). The text is only read, never executed.

/**
 * Split one source line into statements: cut the comment (' outside a string literal) and split at
 * ':' separators outside string literals. VBScript doubles quotes inside strings (""), which a
 * simple in/out toggle handles correctly. A "Rem" statement is a comment up to the end of the line,
 * so nothing after it counts (not even after a ':').
 */
function splitStatements(line) {
  const parts = [];
  let start = 0;
  let end = line.length;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "'") { end = i; break; }
    else if (!quoted && c === ':') { parts.push(line.slice(start, i)); start = i + 1; }
  }
  parts.push(line.slice(start, end));
  const statements = parts.map((p) => p.trim());
  const rem = statements.findIndex((p) => /^rem(\s|$)/i.test(p));
  return (rem < 0 ? statements : statements.slice(0, rem)).filter(Boolean);
}

// The digits before the decimal point are matched by one unambiguous group (not \d+\.?\d*), so a
// long run of digits that is not a number fails in linear time.
const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** VBScript literal -> value; undefined for anything else (expressions, function calls...). */
function parseLssValue(raw) {
  let m = /^"((?:[^"]|"")*)"$/.exec(raw);
  if (m) return m[1].replace(/""/g, '"');
  if (/^true$/i.test(raw)) return true;
  if (/^false$/i.test(raw)) return false;
  if (NUMBER_RE.test(raw)) return Number(raw);
  m = /^&h([0-9a-f]+)&?$/i.exec(raw); // hex, read as an unsigned integer (&hFF = 255)
  if (m) return parseInt(m[1], 16);
  m = /^rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(raw); // colour -> "#rrggbb"
  if (m) return '#' + m.slice(1).map((c) => Math.min(255, Number(c)).toString(16).padStart(2, '0')).join('');
  return undefined;
}

// Object paths of the standard trace objects. C9..C16 of an OscilloSYNC-linked second scope live
// under RemoteSlaveDSO; every other trace kind has its own collection.
// Matched regardless of case (VBScript); findTraces writes the path in this standard spelling.
const STANDARD_TRACE_PATH =
  /^XStreamDSO\.(?:Acquisition\.C|RemoteSlaveDSO\.C|Math\.F|Zoom\.Z|Memory\.M)\d+$/i;
const TRACE_COLLECTIONS = {
  acquisition: 'Acquisition', remoteslavedso: 'RemoteSlaveDSO', math: 'Math', zoom: 'Zoom', memory: 'Memory',
};

/**
 * @param {(path: string) => *} read  value of a property path, regardless of case
 * @returns {import('./types.js').LssTrace & {path: string, alias: string, useLandscape: string}}
 */
function lssTrace(read, path) {
  const get = (prop, type, fallback) => {
    const v = read(`${path}.${prop}`);
    return typeof v === type ? v : fallback;
  };
  return {
    view: get('View', 'boolean', false),
    useGrid: get('UseGrid', 'string', ''),
    label: get('LabelsText', 'string', ''),
    viewLabels: get('ViewLabels', 'boolean', false),
    verScale: get('VerScale', 'number', null),
    verOffset: get('VerOffset', 'number', null),
    path, // full object path: every other property is values[`${path}.<Property>`] (any case)
    alias: get('Alias', 'string', ''), // user-given display name ("" when unset)
    useLandscape: get('UseLandscape', 'string', ''), // Q-Scape tab: "", "MainLandscape", "Tab1"...
  };
}

/**
 * Trace objects keyed by their short name. Standard objects (see STANDARD_TRACE_PATH) come first;
 * any other object with a Boolean View and a string UseGrid is a trace too (e.g. the MDA analysis
 * traces XStreamDSO.Motor.Detailed.TP01 or ...ACInput.ACInSync, which LNBs store as TP01.trc and
 * ACInSync.trc). When two objects share a short name (regardless of case) the standard one, then
 * the earlier one, wins. Standard objects get their standard spelling ("XStreamDSO.Acquisition.C1"
 * for "xstreamdso.acquisition.c1"); other objects keep the spelling they first appear with.
 * The map has no prototype: names come from the file, so traces[name] must never find an inherited
 * member ("constructor", "toString") and a "__proto__" object must not replace the prototype.
 */
function findTraces(values, read) {
  const objects = new Map(); // lower-case path -> first spelling
  for (const key of Object.keys(values)) {
    const path = key.slice(0, key.lastIndexOf('.'));
    const folded = path.toLowerCase();
    if (!objects.has(folded)) objects.set(folded, path);
  }
  const standard = [];
  const other = [];
  for (const path of objects.values()) {
    if (STANDARD_TRACE_PATH.test(path)) {
      const [, collection, trace] = path.split('.');
      standard.push(`XStreamDSO.${TRACE_COLLECTIONS[collection.toLowerCase()]}.${trace.toUpperCase()}`);
    } else if (typeof read(`${path}.View`) === 'boolean' && typeof read(`${path}.UseGrid`) === 'string') {
      other.push(path);
    }
  }
  const traces = Object.create(null);
  const seen = new Set();
  for (const path of [...standard, ...other]) {
    const name = path.slice(path.lastIndexOf('.') + 1);
    const folded = name.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    traces[name] = lssTrace(read, path);
  }
  return traces;
}

// MAUI Remote Control and Automation manual pp. 4-20 and 4-22: app.Math.Functions("Fn") is an alias of
// app.Math.Fn, and app.Measure.Measure("Pn") of app.Measure.Pn. Only these two are rewritten.
const COLLECTION_ITEM =
  /(^|\.)(?:(Math)\.Functions\(\s*"(F\d+)"\s*\)|(Measure)\.Measure\(\s*"(P\d+)"\s*\))(?=\.|$)/gi;

/** "X.Measure.Measure("P1").View" -> "X.Measure.P1.View", likewise Math.Functions("F1"). */
function collectionItems(path) {
  return path.replace(COLLECTION_ITEM, (_, dot, math, f, measure, p) => `${dot}${math ?? measure}.${f ?? p}`);
}

const callCount = (path) => path.split('(').length - 1;

/**
 * Read a MAUI Setup.lss. Every "Object.Property = literal" statement is stored under its full dotted
 * path, with "Set Alias = Parent.Child" aliases (and chains of them) resolved in file order. Values
 * are strings, numbers (exponents allowed), booleans, &h hex numbers (as unsigned integers) and
 * RGB(r,g,b) colours (as "#rrggbb" strings). Comments, On Error, CreateObject, method calls
 * (WebEditor.AddProcessor ..., RecallSetupLocker.Unlock) and any other syntax are skipped. Paths
 * are case-insensitive (VBScript): a property keeps the spelling of its first assignment, and one
 * assigned twice, in any case, keeps its last value. The documented collection items Math.Functions("Fn")
 * and Measure.Measure("Pn") are stored under their short paths Math.Fn and Measure.Pn (see
 * collectionItems); a statement with any other call in its path is skipped. The serial number in the
 * header comment is never stored. `traces` is a prototype-free object (see findTraces).
 * @param {string} text
 * @returns {import('./types.js').LssSetup}
 */
export function parseLss(text) {
  const values = {};
  const propertyKeys = new Map(); // lower-case path -> its spelling in values
  const read = (path) => {
    const key = propertyKeys.get(path.toLowerCase());
    return key === undefined ? undefined : values[key];
  };
  const aliases = new Map(); // lower-case name -> full path (VBScript names are case-insensitive)
  const resolve = (name) => aliases.get(name.toLowerCase()) ?? name;
  let model = '';
  let firmware = '';

  for (const line of text.split(/\r\n|\r|\n/)) {
    // Header comment "' LECROY,<model>,<serial>,<firmware>" (the serial is not kept).
    const id = !model && /^\s*'\s*LECROY\s*,([^,]*),[^,]*,(.*)$/i.exec(line);
    if (id) {
      model = id[1].trim();
      firmware = id[2].trim();
      continue;
    }
    for (const statement of splitStatements(line)) {
      let m = /^set\s+([a-z_]\w*)\s*=\s*(.*)$/i.exec(statement);
      if (m) {
        const name = m[1];
        // Target: a path whose last part may be a call, e.g. WebEditor.GetProcessor("WebEditorProc1").
        const target = /^([a-z_]\w*)((?:\.[a-z_]\w*(?:\([^()]*\))?)*)$/i.exec(m[2]);
        if (/^CreateObject\s*\(/i.test(m[2])) aliases.set(name.toLowerCase(), name); // a root object
        else if (target) aliases.set(name.toLowerCase(), collectionItems(resolve(target[1]) + target[2]));
        else aliases.delete(name.toLowerCase()); // e.g. "Set X = Nothing"
        continue;
      }
      m = /^([a-z_]\w*)((?:\.[a-z_]\w*(?:\(\s*"\w+"\s*\))?)+)\s*=\s*(.*)$/i.exec(statement);
      if (m) {
        const value = parseLssValue(m[3]);
        if (value === undefined) continue;
        const base = resolve(m[1]);
        const path = collectionItems(base + m[2]);
        if (callCount(path) > callCount(base)) continue; // e.g. Foo.Item("x").Bar = 1
        const folded = path.toLowerCase();
        const key = propertyKeys.get(folded) ?? path;
        propertyKeys.set(folded, key);
        values[key] = value;
      }
    }
  }

  const gridMode = read('XStreamDSO.Display.GridMode');
  return {
    values,
    model,
    firmware,
    gridMode: typeof gridMode === 'string' ? gridMode : '',
    traces: findTraces(values, read),
  };
}

// ---------------------------------------------------------------------------------------------
// XPortRecord.xml

/**
 * Inner XML of every <tag ...>...</tag> ('' for <tag/>). Only that exact tag name matches. The
 * search stays linear on damaged text: a start tag ends at the next '<', and an element's content
 * cannot run past the next <tag>, so an unclosed element never makes the scan reach the end.
 */
function xmlElements(xml, tag) {
  const re = new RegExp(
    `<${tag}(?:\\s[^<>]*?)?(?:/>|>((?:(?!<${tag}[\\s/>])[\\s\\S])*?)</${tag}\\s*>)`, 'g');
  return [...xml.matchAll(re)].map((m) => m[1] ?? '');
}

/** Trimmed, entity-decoded text of the first <tag> in xml ('' when absent). */
function xmlText(xml, tag) {
  return decodeEntities(xmlElements(xml, tag)[0] ?? '').trim();
}

/**
 * Read XPortRecord.xml. Only the fields below are returned: identifiers in the file (SerialNumber,
 * UserID, ScopeID, LicenseData, probe serials) are never exposed.
 * @param {string} text
 * @returns {import('./types.js').XPortRecord}
 */
export function parseXPortRecord(text) {
  const report = xmlElements(text, 'ReportEntry')[0] ?? text;
  const steps = xmlElements(text, 'Step').map((step) => ({
    screenDumps: xmlElements(step, 'ScreenDump').map((s) => decodeEntities(s).trim()),
    setup: xmlText(step, 'Setup'),
    traces: xmlElements(step, 'Trace').map((t) => ({
      filename: xmlText(t, 'Filename'),
      source: xmlText(t, 'Source'),
    })),
  }));
  const numSteps = toInt(xmlText(report, 'NumSteps'));
  return {
    title: xmlText(report, 'Title'),
    description: xmlText(report, 'Description'),
    reportTime: xmlText(report, 'ReportTime'),
    numSteps: Number.isNaN(numSteps) ? steps.length : numSteps,
    steps,
  };
}

// ---------------------------------------------------------------------------------------------
// Time

const FILETIME_TO_UNIX_MS = 11644473600000; // milliseconds from 1601-01-01 to 1970-01-01 (UTC)

/**
 * Windows FILETIME (decimal string of 100 ns ticks since 1601-01-01 UTC) -> Date, truncated to the
 * millisecond. Invalid Date when the text is not a decimal integer.
 * @param {string} str
 * @returns {Date}
 */
export function filetimeToDate(str) {
  const s = String(str).trim();
  if (!/^\d+$/.test(s)) return new Date(NaN);
  // Ticks exceed 2^53, so drop the four sub-millisecond digits as text: the rest is exact.
  const ms = s.length > 4 ? Number(s.slice(0, -4)) : 0;
  return new Date(ms - FILETIME_TO_UNIX_MS);
}
