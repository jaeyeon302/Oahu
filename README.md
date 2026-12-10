# Oahu
An independent, browser-based waveform analysis and visualization platform with native support for LeCroy LabNotebook files.

## Usage

Open the app at <https://www.jaeyeonpark.kr/Oahu/> (a static GitHub Pages site; nothing to install).

- **Open a file**: drag a LabNotebook file (`.lnb`) anywhere onto the window, choose
  **Open ▸ LNB / TRC file…**, or press `Ctrl+O` (`⌘O` on a Mac). Waveform files (`.trc`) open too,
  one or several at a time, as a notebook of traces. **Open** also reloads a saved LNB session or a
  display preset.
- **Save**: **LNB session** (the scales, layout, labels and annotations of this notebook),
  **Display preset** (the look, for any notebook), **Data** (`.mat`, `.dat` or the original files)
  and **Image** (the panes with annotations and the descriptor strip as a PNG at 2× resolution).
- **Scope tab** (default): the waveforms drawn with the GPU in the oscilloscope's own grid layout,
  trace labels and colors (recovered from the notebook's screen dump). Wheel zooms time;
  Alt/Option+drag, middle-button drag or a sideways scroll pans (with any annotation tool);
  double-click resets; Shift+wheel changes the vertical scale of the selected trace (or of the pane
  under the cursor). **Zoom**: drag over a pane (Select tool) to draw a zoom area, then pick the
  waveforms and the pane to show them in: each becomes a zoom trace (Zc1, Zc2, …) with its own box,
  time window and scale, drawn from the original's samples. Edit it like any trace, or remove it
  with **Delete zoom** in its editor; making and deleting zooms can be undone. Math, memory and zoom
  traces may have their own time window (from the notebook's Setup.lss zoom, or set in the trace
  editor: Time/div, Center time, or Follow the timebase); the wheel and pan act on every window
  shown in the pane under the cursor. LNB sessions keep the zoom traces, the time windows and the
  signal names. **Layout** switches between the scope's original grid and 1×1 … 4×4.
  **Descriptor strip** under the panes, as on the scope: one box per trace (name, signal name with
  LaTeX, V/div and offset or T/div) and HD, Timebase and Trigger. Click a box to edit its signal
  name, scale, center, waveform label and (not for channels) time window; its power button turns the trace on or off; drag it onto
  a pane to move the trace there (hold Alt/Option as you drop to show a copy there as well: a zoom
  trace Zc with the same time window, scale, color and signal name, or without one the notebook
  trace's name such as F2; Undo removes it), or onto another box to copy its scale and center. Click the
  Timebase box to set the time/div and the time at the middle of the screen. A legend inside each
  pane shows the time/div and each trace's signal name (LaTeX included) and scale; click it to move
  it to another corner, mark where each trace's zero level is, or change the legend font size.
  **Annotation tools**: arrows and lines (Shift for 45° steps; a line becomes an arrow and back
  in its properties bar), rectangles, circles (Shift for a round one), and text with LaTeX
  (`$...$`) and Korean input; Undo/Redo (one history with the trace time-window edits and the
  zoom traces). Keys: S or Esc Select, A Arrow, L Line, R Rectangle,
  C Circle, T Text. Waveform labels point at their trace with a leader line that ends in a dot at
  both ends; a box around a label is off unless turned on.
- **Traces tab**: every trace with its points, sample interval, start time, unit, gain and offset,
  and where it was shown on the oscilloscope. Only the first bytes of each trace are read for this,
  so notebooks of any size open at once. Expand a row to see every WAVEDESC field.
- **Original screen**: the oscilloscope screenshot saved with the notebook (`ScreenDump.png`).
- **Notebook facts**: file, report time, instrument, firmware and trace count in one small line at
  the bottom.
- **Language**: English by default; switch to 한국어 in the top bar. The choice is remembered.
- **Requirements**: a current desktop version of Chrome or Edge (93+), Firefox (114+) or Safari
  (16.4+). Waveform plots need WebGL 2 (GPU acceleration); when it is not available the app says so.
- **Privacy**: files are read inside the browser and never uploaded anywhere. The page itself is plain
  static files.

### Running locally

ES modules do not load from `file://`, so serve the folder:

```sh
sh tools/preview.sh              # http://localhost:8000/ (this machine only)
```

### Tests

The file parsers have no DOM dependencies; no npm packages are needed:

```sh
node tests/all.js                # Node.js
sh tests/run-jsc.sh              # or macOS JavaScriptCore, without Node.js
```

or open <http://localhost:8000/tests/> in a browser while the preview runs. Test files are
synthetic (`tests/fixtures.js`); real measurement data is never committed to this public repository.

### Before publishing

Pushing `main` publishes the site. Check first:

```sh
node tools/preflight.mjs         # tests, private-data scan, exact-case paths, headless browser run
node tools/preflight.mjs --quick # same without the browser run
```

To run the check automatically before every push, enable the hook once in your clone:
`git config core.hooksPath tools/hooks` (skip it for one push with `git push --no-verify`).

## LNB format notes

Verified on two user notebooks (WaveRunner 8108HD and 8038HD) and four vendor example notebooks
(MDA810A), 100 traces in total. All integers are little-endian.

### Container ("XPCF")

A `.lnb` is not a ZIP archive and is not compressed: an 80-byte header, the stored files back to back,
then an XML directory at the very end.

| Offset | Type | Content |
|---|---|---|
| `0x00` | 16 B | Magic `34 43 F7 4C AE 04 D8 E3 8E 6F B8 21 A0 BE D3 90` |
| `0x10` | u64 | Header checksum: unsigned byte sum of the 80 header bytes, with bytes `0x10..0x17` taken as 0 |
| `0x18` | u32 | `1` (version) |
| `0x20` | u64 | `80`: start of the data area |
| `0x28` | u64 | Absolute offset of the XML directory |
| `0x30` | u64 | Byte length of the directory (directory offset + length = file size) |
| `0x38` | u64 | Directory checksum: unsigned byte sum of the directory bytes |
| `0x40` | u64 | `80` (repeated) |
| `0x48` | u64 | Length of the data area (= directory offset − 80) |

The directory is plain 7-bit ASCII XML (no BOM, no UTF-16):

```xml
<XPCFDir><XPCFEntry index="0" filename="C1.trc" filepath="D:\...\C1.trc" type="2" attributes="1"
  dataOffset="0" dataSize="20000361" lastWriteTime="134118975767050167"/>...</XPCFDir>
```

- A stored file starts at absolute offset `80 + dataOffset` and is `dataSize` bytes long.
- `lastWriteTime` is a Windows FILETIME (100 ns ticks since 1601-01-01 UTC). It does not fit in a
  double exactly; read it from the decimal string.
- Directory order is not trace order (it is roughly size-sorted), so traces are sorted by name for display.
- Entry `type`: `1` = `Setup.lss`, `2` = `*.trc`, `4` = `XPortRecord.xml`, `6` = `ScreenDump.png`.
- A truncated copy loses the directory first, because it is the last thing in the file.
- Legacy notebooks were ZIP archives (`PK\x03\x04`); Oahu does not open them yet.

### Stored files

- **`Setup.lss`**: the instrument setup as VBScript text (7-bit ASCII, CRLF):
  `Object.Property = Value` lines plus `Set Alias = Object` aliases. The header comment carries
  `LECROY,<model>,<serial>,<firmware>`. Useful keys: `Display.GridMode` and, per trace, `View`,
  `UseGrid` (`YT1`..`YT4`, `NotOnGrid`), `UseLandscape` (the display tab), `LabelsText`, `ViewLabels`,
  `VerScale`, `VerOffset`.
  The remote-control manual lists the grid modes Auto, Single, Dual, Quad, Octal, XY, XYSingle,
  XYDual, Tandem, Quattro, Twelve, Sixteen, Triple and Hex, but one vendor file stores `Triplex`.
  Quattro is 2 × 2 (YT1 top left, YT2 top right, YT3 bottom left, YT4 bottom right); Quad is four
  grids stacked. Trace colors are not stored in `Setup.lss` or in the traces; only the screen image
  shows them.
- **`XPortRecord.xml`**: notebook metadata (7-bit ASCII, CRLF): `Title`, `Description`, `ReportTime`,
  `NumSteps` and per step the screen dumps, the setup file and the list of traces.
- **`ScreenDump.png`**: the screen as saved on the instrument: white background when the instrument
  uses print colors (both user notebooks), black in the vendor examples.
- **`*.trc`**: one waveform per file, named after the trace (`C1`, `F3`, `Z2`, `C16`, but also
  analysis traces such as `TP01`, `VAin` or `DrvOutSync`). The name is the only trace identity:
  `WAVE_SOURCE` is 0 in every sample.

### Waveform (`.trc`)

- The file starts with a block header: `#`, one hexadecimal digit N, then N decimal digits giving the
  length of what follows (11 to 17 bytes; every sample trace has `#9`, 11 bytes). Locate `WAVEDESC`
  by searching.
- `WAVEDESC` is a 346-byte descriptor. Templates `LECROY_2_2`, `LECROY_2_3` (all samples) and
  `LECROY_2_4` share the offsets below; 2_4 adds a second descriptor only for traces over 2 GB.
  Offsets are relative to the `W` in `WAVEDESC`:

  | Offset | Field | Offset | Field |
  |---|---|---|---|
  | +16 | `TEMPLATE_NAME` (string) | +116 | `WAVE_ARRAY_COUNT` (i32) |
  | +32 | `COMM_TYPE` (0 = int8, 1 = int16) | +144 | `SUBARRAY_COUNT` (i32, segments) |
  | +34 | `COMM_ORDER` (0 = big-, 1 = little-endian) | +156 | `VERTICAL_GAIN` (f32) |
  | +36 | `WAVE_DESCRIPTOR` (i32, 346) | +160 | `VERTICAL_OFFSET` (f32) |
  | +40 | `USER_TEXT` (i32) | +172 | `NOMINAL_BITS` (i16) |
  | +44 | `RES_DESC1` (i32) | +176 | `HORIZ_INTERVAL` (f32, dt) |
  | +48 | `TRIGTIME_ARRAY` (i32) | +180 | `HORIZ_OFFSET` (f64, t0) |
  | +52 | `RIS_TIME_ARRAY` (i32) | +196 | `VERTUNIT` (48-byte string) |
  | +56 | `RES_ARRAY1` (i32) | +244 | `HORUNIT` (48-byte string) |
  | +60 | `WAVE_ARRAY_1` (i32) | +296 | `TRIGGER_TIME` (16-byte timestamp) |
  | +64 | `WAVE_ARRAY_2` (i32) | +344 | `WAVE_SOURCE` (i16) |
  | +76 | `INSTRUMENT_NAME` (string) | | |

- Strings are NUL-terminated inside a fixed field; cut at the first NUL (some files have junk after it).
- The blocks follow the descriptor in the order of their length fields: `USER_TEXT`, `RES_DESC1`,
  `TRIGTIME_ARRAY`, `RIS_TIME_ARRAY`, `RES_ARRAY1`, `WAVE_ARRAY_1`, `WAVE_ARRAY_2`. So the samples
  start at `W + WAVE_DESCRIPTOR + USER_TEXT + RES_DESC1 + TRIGTIME_ARRAY + RIS_TIME_ARRAY + RES_ARRAY1`.
  That offset is often odd (52 of the 100 sample traces), so copy the bytes before making an
  `Int16Array`.
- Physical value: **`y = VERTICAL_GAIN × raw − VERTICAL_OFFSET`**. The sign is proven on real data
  (the scope's own math traces agree within 1 LSB) and offsets are often non-zero (−180 V, −10 A).
  `MAX_VALUE` and `MIN_VALUE` are raw codes at the grid edges, not the data extremes.
- Time of point `i`: `t = HORIZ_OFFSET + i × HORIZ_INTERVAL`. Every trace has its own count, `dt` and
  `t0`, even within one notebook; never assume a shared time axis. Sequence records carry one
  16-byte `TRIGTIME_ARRAY` entry per segment (trigger time and trigger offset, two doubles).
- Size: one notebook held 14 traces × 20,000,002 points (560 MB), so Oahu keeps raw integers, reads a
  trace only when it is needed, and never converts a whole notebook to doubles.
