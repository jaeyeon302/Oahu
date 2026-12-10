// Shared data shapes for Oahu modules. JSDoc only: this file has no runtime code.
// Every module that produces or consumes these objects must follow these definitions.
// Modules in js/ that do not touch the DOM (lnb.js, trc.js, export code) must also run
// in JavaScriptCore (macOS `jsc`) for tests: no DOM, no TextDecoder/DOMParser requirement.

/**
 * Random-access reader over a file. In the browser it wraps a File; in tests a Uint8Array.
 * @typedef {Object} ByteSource
 * @property {number} size                                  Total size in bytes.
 * @property {(offset: number, length: number) => Promise<Uint8Array>} read
 *           Resolves to exactly `length` bytes starting at `offset` (rejects if out of range).
 */

/**
 * Fixed 80-byte header of a LabNotebook (.lnb) "XPCF" container. All integers little-endian u64
 * unless noted. Values fit in Number (< 2^53).
 * @typedef {Object} LnbHeader
 * @property {number} headerChecksum   +0x10: unsigned byte sum of the 80 header bytes with 0x10..0x17 taken as 0.
 * @property {number} version          +0x18: u32, 1 in every sample seen.
 * @property {number} dataStart        +0x20: 80.
 * @property {number} dirOffset        +0x28: absolute offset of the XML directory.
 * @property {number} dirLength        +0x30: byte length of the XML directory (last thing in the file).
 * @property {number} dirChecksum      +0x38: unsigned byte sum of the directory bytes.
 * @property {number} dataLength       +0x48: sum of all entry sizes (= dirOffset - dataStart).
 */

/**
 * One file stored inside the container, from <XPCFEntry .../> in the directory.
 * @typedef {Object} LnbEntry
 * @property {number} index            `index` attribute (directory order is NOT trace order).
 * @property {string} filename         e.g. "C1.trc", "Setup.lss", "ScreenDump.png", "XPortRecord.xml".
 * @property {number} type             1 = .lss, 2 = .trc, 4 = XPortRecord.xml, 6 = .png (others possible).
 * @property {number} attributes       1 for .trc/.lss, 32 for the PNG, 8 for XPortRecord.xml in samples.
 * @property {number} offset           Absolute byte offset in the .lnb file (= dataStart + dataOffset).
 * @property {number} size             Byte length (`dataSize`).
 * @property {string} lastWriteTime    Raw `lastWriteTime` attribute (Windows FILETIME, 100 ns ticks since 1601 UTC).
 * @property {string} [originalFilename]  Set when main.js renamed the entry because another trace
 *           has its name (open-files.js uniqueTraceNames): the name in the notebook or folder.
 */

/**
 * An opened LabNotebook. Only the header and the directory are read when opening.
 * @typedef {Object} LnbDocument
 * @property {ByteSource} source
 * @property {LnbHeader|null} header  null for loose .trc files opened as a notebook of traces.
 * @property {LnbEntry[]} entries      Directory order.
 * @property {LnbEntry[]} traces       *.trc entries inside the data area, natural-sorted by kind then number: C1 < C2 < C10 < F1 < F2 < F10 < M1 < Z1; unknown kinds last, alphabetical.
 * @property {LnbEntry|null} setup     Setup.lss (setup, screenDump and record skip entries reaching into the directory)
 * @property {LnbEntry|null} screenDump ScreenDump.png
 * @property {LnbEntry|null} record    XPortRecord.xml
 * @property {string[]} warnings       e.g. checksum mismatch (never fatal).
 * @property {{code:string, vars:Object}[]} [issues]  issues[i] names warnings[i] for translated
 *           messages (js/parser-messages.js); thrown Errors carry `issue` the same way.
 */

/**
 * One waveform parsed from a .trc (LECROY_2_3 template). Physical value of point i:
 *   y = gain * raw[i] - offset          (VERTICAL_GAIN, VERTICAL_OFFSET; proven on samples)
 * Time of point i (0-based within its segment s):
 *   single sweep:   t = t0 + i * dt
 *   sequence:       t = segments[s].triggerOffset + i * dt   (MAUI manual p. 6-29: TRIGGER_OFFSET is
 *                   the time from the trigger to the segment's first point, so t0 is not added)
 * Traces in one notebook can have different counts, dt and t0 (never assume a shared time axis).
 * @typedef {Object} Trace
 * @property {string} name             Entry name without extension, e.g. "C1", "F11".
 * @property {string} template         TEMPLATE_NAME, e.g. "LECROY_2_3".
 * @property {Int8Array|Int16Array} raw All points of all segments, native byte order, own 0-aligned buffer.
 * @property {number} count            WAVE_ARRAY_COUNT (all segments).
 * @property {number} segmentCount     SUBARRAY_COUNT (1 for a single sweep).
 * @property {number} pointsPerSegment count / segmentCount.
 * @property {number} gain             VERTICAL_GAIN.
 * @property {number} offset           VERTICAL_OFFSET.
 * @property {number} dt               HORIZ_INTERVAL in seconds: the shortest decimal that rounds to the
 *                                     stored float32 (8e-8, not 7.99999995e-8); header.HORIZ_INTERVAL keeps the raw value.
 * @property {number} t0               HORIZ_OFFSET in seconds (float64): time of point 0 relative to the trigger.
 * @property {string} vUnit            VERTUNIT, e.g. "V", "A".
 * @property {string} hUnit            HORUNIT, e.g. "S".
 * @property {number} nominalBits      NOMINAL_BITS.
 * @property {{triggerTime: number, triggerOffset: number}[]} segments  From TRIGTIME_ARRAY; [] when absent.
 * @property {boolean} triggerFallback  Some segments had no finite trigger offset (short block or NaN)
 *   and start at HORIZ_OFFSET instead (with a warning); segments then has one entry per segment.
 * @property {Object<string, (number|string|null|Object)>} header  Every WAVEDESC field by its template name
 *           (e.g. header.PROBE_ATT); TRIGGER_TIME is {seconds, minutes, hours, days, months, year};
 *           decoded helpers such as TIMEBASE_PER_DIV may be null when unknown.
 * @property {string[]} warnings       Non-fatal issues (RIS data present, WAVE_ARRAY_2 present, unknown template...).
 * @property {{code:string, vars:Object}[]} issues  issues[i] names warnings[i] (js/parser-messages.js).
 */

/**
 * Values read from Setup.lss (VBScript text "Object.Property = Value").
 * @typedef {Object} LssSetup
 * @property {Object<string, (string|number|boolean)>} values  Full dotted path -> value, with `Set X = Y.Z` aliases resolved.
 * @property {string} model            From the header comment, e.g. "WR8108HD".
 * @property {string} firmware         e.g. "10.4.0".
 * @property {string} gridMode         Display.GridMode, e.g. "Quattro".
 * @property {Object<string, LssTrace>} traces  Keyed by trace name ("C1", "F3", "C9"...).
 */

/**
 * @typedef {Object} LssTrace
 * @property {boolean} view            Trace was displayed.
 * @property {string} useGrid          e.g. "YT1"; "" when unknown.
 * @property {string} label            LabelsText.
 * @property {boolean} viewLabels
 * @property {number|null} verScale    Units per division.
 * @property {number|null} verOffset
 */

/**
 * Notebook metadata from XPortRecord.xml.
 * @typedef {Object} XPortRecord
 * @property {string} title
 * @property {string} description
 * @property {string} reportTime       As written, e.g. "1/3/2026 2:06:15 AM".
 * @property {number} numSteps
 * @property {{screenDumps: string[], setup: string, traces: {filename: string, source: string}[]}[]} steps
 */

export {};
