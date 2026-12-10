# O‘ahu
An independent, browser-based waveform analysis and visualization platform with native support for LeCroy LabNotebook files.

Open the app at <https://www.jaeyeonpark.kr/Oahu/>. It is a static GitHub Pages site: nothing to
install, and your files stay in your browser (see [Privacy](#privacy)).

## Usage

### Opening files

- Drag a LabNotebook file (`.lnb`) anywhere onto the window, choose **Open ▾ ▸ LNB / TRC file…**, or
  press `Ctrl+O` (`⌘O` on a Mac).
- Waveform files (`.trc`) open the same way. Several `.trc` files dropped or chosen together open as
  one notebook of traces, ordered by name.
- One notebook is open at a time. Opening another file replaces it.
- **Open ▾ ▸ LNB session…** and **Open ▾ ▸ Display preset…** load files saved with the Save menu
  (see [Saving](#saving)). They need an open notebook.

### Tabs

The tabs in the top bar appear once a notebook is open.

| Tab | What it shows |
|---|---|
| **Scope** (default) | The waveforms, drawn with the GPU in the oscilloscope's own grid layout, with the trace colors recovered from the notebook's screen image when possible. Under the panes: the descriptor strip. |
| **Traces** | One row per trace: label (the scope's trace label), points, segments, sample interval (dt), start time (t0), unit, gain, offset, whether and where the scope showed it, and warnings (what O‘ahu could not apply). Expand a row to see every WAVEDESC field. Only the first bytes of each trace are read for this table, so notebooks of any size open at once. |
| **Original screen** | The oscilloscope screenshot saved with the notebook (`ScreenDump.png`). |

A small line at the bottom of the page lists the notebook's title, file name and size, report time,
instrument, firmware and number of traces. Notes about the file (checksum mismatches, unreadable
parts, missing trigger times) appear at the top of the notebook.

### Panes and layouts

- **Layout** (Scope tab toolbar) switches between the scope's original grid (for example
  "Original (Quattro)") and 1 × 1, 2 × 1, 3 × 1, 4 × 1, 8 × 1, 2 × 2, 2 × 3, 4 × 2 and 4 × 4
  (rows × columns). Traces on panes that disappear gather in the last pane.
- To move a trace to another pane, drag its box in the descriptor strip onto that pane.

<!-- TODO(merge): XY and 3D panes (layout choices, what they show, how to pick the traces). -->

### Time and zoom

These gestures work over the panes while the **Select** tool is active (`S` or `Esc`):

| Gesture | Action |
|---|---|
| Mouse wheel | Zoom time about the pointer. |
| Sideways scroll (two-finger swipe, tilt wheel) | Pan. |
| Drag, `Alt`/`Option`+drag, or middle-button drag (touch: one finger) | Pan. |
| Double-click | Go back to the time window the notebook opened with. |
| `Shift`+wheel | Vertical scale of the selected trace; with no trace selected, of every trace in the pane under the pointer. |

<!-- TODO(merge): R15 stage 3. A plain left drag draws a zoom area and makes a zoom trace (Zc1, Zc2, ...);
     panning keeps Alt/Option+drag, middle-button drag and sideways scroll. Update the table above. -->

- **Timebase**: click the Timebase box in the descriptor strip to type the time/div and the center
  time (the time at the middle of the screen).
- **Own time windows**: every trace except the channels (C1 to C16) can have its own time window.
  Click the trace's box and, under **Time**, clear **Follow the timebase** and type its Time/div and
  Center time. Math, memory and zoom traces that the scope showed zoomed (Setup.lss
  `Zoom.HorZoom` and `Zoom.HorPos`) open with that window.
- The wheel, pans and double-click act on the pane under the pointer: on the timebase window when the
  pane shows a trace that follows it (this moves every such trace, in every pane), and on the own
  window of each trace in that pane that has one. A double-click sends an own window back to its
  Setup.lss zoom, or else to the timebase window the notebook opened with.
- Setting or clearing an own window can be undone (**Undo**, `Ctrl+Z` / `⌘Z`). Wheel, pan,
  double-click, on/off, scales, names, pane moves and the layout are not undo steps.

<!-- TODO(merge): R15 stage 2. Zoom traces (Zc): how one is made, its box and editor (Delete zoom),
     its source trace, and that sessions keep them. Recheck the undo sentence above (are making and
     deleting a zoom trace undo steps?). Sessions write own time windows, but scope.applyState still
     ignores patch.window (and patch.zooms); once stage 2 restores them, add "and own time windows"
     to the LNB session row (Saving) and to checklist row 11. -->

### Descriptor strip

The strip under the panes looks like the one on the scope: one box per trace (name, signal name,
scale and offset or time/div), then the **HD** (resolution), **Timebase** and **Trigger** boxes.

- **Click** a trace box (or press `Enter` or `F2` on it) to select the trace and edit it. The box of
  the selected trace is wider, and `Shift`+wheel acts on that trace until you click an empty part of
  the strip. The editor has:
  - **Signal name**: text between `$…$` is shown as math (LaTeX), for example `$i_{a}$`.
  - **Scale** (unit/div) and **Center value**. Numbers accept SI prefixes: `0.5`, `500m`, `2k`, `1e-3`.
  - **Label**: show a label on the waveform, with or without a box, and its text (empty: the signal
    name).
  - **Time** (not for channels): see [own time windows](#time-and-zoom).
  - `Enter` or **Apply** applies; `Esc` or **Cancel** changes nothing.
- The **power button** on a box turns the trace on or off. A trace that is off is not drawn, and its
  box is faded.
- **Drag** a box onto a pane to move the trace there (a trace that is off is turned on), or onto
  another box to copy its scale and center to that trace. `Esc` cancels the drag.

<!-- TODO(merge): track C. Trace color picker in the trace editor. -->
<!-- TODO(merge): line width and dot mode of a trace, if they ship with the color picker. -->

### Legends and zero levels

Each pane has a legend inside it: the time/div and each trace's signal name (math included) and
scale. Click the legend to set:

| Setting | Choices |
|---|---|
| Position | Top left, top right, bottom left, bottom right |
| Arrangement | 1 × N (one row), 2 × N/2 (two rows), N × 1 (one column) |
| Show zero levels | Marks the zero level of each trace in this pane |
| Font size | In px, for the legends of all panes |

### Annotations

The tools sit in the Scope tab toolbar. Their keys work when no text field, menu or dialog has the
focus; they follow the physical key, so they also work with a Korean input source.

| Tool | Key | Notes |
|---|---|---|
| Select | `S` or `Esc` | Click an annotation to select it; drag it or its handles; `Delete` or `Backspace` removes it. |
| Arrow | `A` | `Shift` for 45° steps. |
| Line | `L` | `Shift` for 45° steps. |
| Rectangle | `R` | |
| Circle | `C` | `Shift` for a round one. |
| Text | `T` | Text with math (`$…$`) and Korean input. Double-click a text to edit it; `Enter` starts a new line, `Shift`/`Ctrl`/`⌘`+`Enter` finishes, `Esc` cancels. A click outside also finishes; while the Text tool is on, it starts a new text there (`Esc` discards an empty one). |

- An annotation selected with the Select tool shows a properties bar: color (swatches or a custom
  color) for all; line width for arrows, lines, rectangles and circles; arrow heads (none,
  one-sided, double-sided, so a line becomes an arrow and back) for arrows and lines; fill for
  rectangles and circles; font size and border for texts and trace labels.
- **Trace labels**: the labels the scope showed on its traces (Setup.lss `LabelsText`) arrive as
  editable labels. When the scope saved a position for a label (`LabelsPosition`), it points at its
  trace with a leader line that ends in a dot at both ends; other labels are stacked at the top left
  of their pane. A box around a label is off unless turned on (trace editor, or the label's
  properties bar).
- Division labels saved by older versions still load; double-click one to edit it. No tool makes them.
- **Undo** and **Redo** (toolbar, `Ctrl+Z` / `⌘Z`, `Ctrl+Shift+Z` / `⌘⇧Z`, `Ctrl+Y`) share one
  history with the own time windows.

### Saving

| Save ▾ | What you get |
|---|---|
| **LNB session…** | `<notebook>.oahu.json` (`oahu.oahu.json` for `.trc` files, without the file name and fingerprint): how this notebook is arranged. Layout, pane and on/off of each trace, scales and centers, signal names, the timebase window, legends, zero levels and annotations. Open it again with **Open ▾ ▸ LNB session…**. A session saved for another file restores only the traces with the same names and says so. |
| **Display preset…** | `<title>.preset.json`: the look, for any notebook. Trace colors and line widths, the current layout as rows × columns (the scope's original layout is saved as its grid, for example 2 × 2), the legend font size and the language. Open it with **Open ▾ ▸ Display preset…**. |
| **Data (.mat, .dat, original files)…** | The export dialog (below). |
| **Image (PNG, 2×)** | What the Scope tab shows (panes with annotations, legends and zero levels, and the descriptor strip) at twice the screen resolution, named after the notebook. |

<!-- TODO(merge): R15 stage 2. Own time windows are written to the session but restored only after
     stage 2 (scope.applyState ignores patch.window); then add "and own time windows" to the LNB
     session row. -->
<!-- TODO(merge): track D. The last saved or opened display preset is applied when a notebook opens. -->

The export dialog:

| Option | Choices |
|---|---|
| Traces | The traces that are on, or were turned on since the notebook opened (turn a trace on to add it), with their point and segment counts |
| Range | Current view (the timebase window, or each trace's own window) or the full record |
| Format | MATLAB `.mat` (all traces in one file); `.dat` with time and amplitude (the scope's MATLAB format); `.dat` with amplitude only; the notebook's original files (`.trc`, `.lss`, `.png`) |
| File name | Title and number, as the scope names its files (`C1--Trace--00000.dat`) |

Several files are saved as one ZIP. The dialog shows the size first and warns when an export is
larger than 1 GiB. One trace's range may hold at most 256 MiB of samples; for more, choose
Current view and zoom in.

<!-- TODO(merge): track D memory budget. Recheck the Traces row and the 256 MiB limit if the budget
     work changes which traces stay loaded or the limit. -->

### Language

English by default. Switch to 한국어 with the buttons at the right of the top bar. The browser
remembers the choice.

### Requirements

A current desktop version of Chrome or Edge (93+), Firefox (114+) or Safari (16.4+). Waveform plots
need WebGL 2 (GPU acceleration). Without it, the app says so, lists these browsers and opens
notebooks on the Traces tab; every **Save ▾** item and **Open ▾ ▸ LNB session…** and
**Display preset…** are unavailable.

<!-- TODO(merge): track D. What the Scope tab does without WebGL 2; recheck the unavailable items. -->

## Privacy

- Files are read inside your browser and never uploaded. O‘ahu has no server of its own; the site is
  static files.
- The published site loads Google Tag Manager to count page views. The page title is always
  "O‘ahu", and O‘ahu sends nothing about your files to it: no file names, no data.
- Run locally (`localhost` or `127.0.0.1`), the page loads no analytics.
- Fonts and libraries (Pretendard, MathJax for math, fflate for ZIP files) come from the jsDelivr CDN.
  These requests carry nothing from your files.
- The browser's local storage keeps only your language and the last display preset you saved or
  opened.
- A saved LNB session contains the notebook's file name, size and a fingerprint (a hash of its first
  and last bytes), so that O‘ahu can tell whether the session belongs to the open file. Keep that in
  mind before sharing a session file.

## Supported files

| File | Support |
|---|---|
| LabNotebook `.lnb` (XPCF container) | Opens: traces, `Setup.lss`, `XPortRecord.xml` and `ScreenDump.png`. |
| Legacy LabNotebook (ZIP archive) | Not yet. If the archive holds `.lnb` files, extract them and open those. |
| Waveform `.trc` | One file or several at once. WAVEDESC templates `LECROY_2_2`, `LECROY_2_3` and `LECROY_2_4`; 8- or 16-bit samples; either byte order; sequence (segmented) records. |
| `.oahu.json`, `.preset.json` | O‘ahu's own LNB sessions and display presets. |

Known to work: notebooks saved by WaveRunner 8108HD and 8038HD oscilloscopes (MAUI firmware 9.9 and
10.4) and the vendor's example notebooks from an MDA810A motor drive analyzer. Other MAUI
instruments that save the same container should work too; a file O‘ahu cannot read gets a message
that says why.

Limits:

- A trace with an unknown WAVEDESC template is read with the `LECROY_2_3` layout and a warning.
- Only the first 2 GB of a `LECROY_2_4` trace over 2 GB is read.
- RIS time arrays are not applied to the time axis, and a second data array (`WAVE_ARRAY_2`: FFT
  imaginary part, extrema floor, peak-detect pairs) is ignored. The trace's Warnings say so.
- In a sequence record, a segment without a valid trigger time starts at the record's start time
  (`HORIZ_OFFSET`). The trace's Warnings (Traces tab) say so, and in a notebook also a note at the top.
- The Scope tab does not yet show the segments of a sequence record apart.
- XY grid modes are shown as their YT panes.

<!-- TODO(merge): track E. Sequence segment display; drop the "not yet" line above. -->
<!-- TODO(merge): XY and 3D panes; drop the "XY grid modes" line above. -->

## Manual checklist

Run it in each browser before a release (macOS: Safari, Chrome, Edge, Firefox; Windows: Chrome, Edge,
Firefox; Ubuntu: Chrome, Firefox). Use your own notebook; never commit it.

| # | Do | Check |
|---|---|---|
| 1 | Drop a `.lnb` on the start screen. | Scope tab: panes as on the scope, trace colors, descriptor strip, facts line at the bottom. Traces and Original screen tabs fill in. |
| 2 | Change **Layout** to 1 × 1, then to 4 × 4, then back to Original. | The panes change; traces from panes that disappeared are in the last pane. |
| 3 | Drag a trace box onto another pane; drag one box onto another. | The trace moves; the second trace gets the first one's scale and center. |
| 4 | Click a box: signal name `$i_{a}$`, scale `500m`, Apply. | Box, legend and waveform update; the name is shown as math. |
| 5 | Wheel, drag, `Alt`+drag, middle-drag, sideways scroll, double-click; edit the Timebase box. | Time zooms, pans and resets; the Timebase box follows. |
| 6 | Give a math trace its own time window; Undo, Redo. | Only that trace changes; Undo and Redo switch it back and forth. |
| 7 | Annotate: arrow, line, rectangle, circle, text with `$…$` and Korean; move, change properties, delete; Undo, Redo. | Each step works and undoes. Korean input is not cut off. |
| 8 | Click a legend: corner, arrangement, zero levels, font size. | The legend moves and changes; zero levels appear. |
| 9 | Save ▾ ▸ Image. | The PNG matches the screen, strip included. |
| 10 | Save ▾ ▸ Data: `.mat`, `.dat`, original files; current view and full record. | The files open in MATLAB or SciPy; several files come as one ZIP. A trace range over 256 MiB of samples asks for Current view instead. |
| 11 | Save ▾ ▸ LNB session; reload, open the notebook, Open ▾ ▸ LNB session. | Layout, scales, names, the timebase window and annotations come back. |
| 12 | Save ▾ ▸ Display preset; open another notebook, Open ▾ ▸ Display preset. | Colors, layout, legend font size and language are applied. |
| 13 | Switch to 한국어; reload. | The menus, tabs, editors and dialogs are in Korean (instrument terms such as Timebase stay as on the scope); the choice is kept. |
| 14 | Open several `.trc` files at once. | They open together as one notebook. |

<!-- TODO(merge): R15 stage 3. Row 5: a plain drag now draws a zoom area (Zc); add a row for making
     and deleting a zoom trace. R15 stage 2: row 11 also gets "own time windows". Track D Layout
     select sync: row 12 also checks that the Layout menu shows the new layout. -->

## Development

### Running locally

ES modules do not load from `file://`, so serve the folder:

```sh
sh tools/preview.sh              # http://localhost:8000/ (this machine only)
```

`demo/` holds small pages that show one module at a time.

### Tests

The file parsers have no DOM dependencies; no npm packages are needed:

```sh
node tests/all.js                # Node.js
sh tests/run-jsc.sh              # or macOS JavaScriptCore, without Node.js
node tools/i18n-check.mjs        # English and Korean strings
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
(MDA810A), 100 traces in total.

### Container ("XPCF")

A `.lnb` is not a ZIP archive and is not compressed: an 80-byte header, the stored files back to back,
then an XML directory at the very end. All container integers are little-endian.

| Offset | Type | Content |
|---|---|---|
| `0x00` | 16 B | Magic `34 43 F7 4C AE 04 D8 E3 8E 6F B8 21 A0 BE D3 90` |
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
- `lastWriteTime` is a Windows FILETIME (100 ns ticks since 1601-01-01 UTC). It does not fit in a
  double exactly; read it from the decimal string.
- Entry `type`: `1` = `Setup.lss`, `2` = `*.trc`, `4` = `XPortRecord.xml`, `6` = `ScreenDump.png`.
  O‘ahu takes as traces the entries of type 2 or named `*.trc`.
- Directory order is not trace order (it is roughly size-sorted). O‘ahu lists channels first, then
  math, memory and zoom traces (C, F, M, Z, each by number), then any other names in natural order.
- A version other than 1 or a checksum mismatch is shown as a note; the file still opens.
- A truncated copy loses the directory first, because it is the last thing in the file. O‘ahu checks
  this before reading and says the file is truncated.
- Legacy notebooks were ZIP archives (`PK\x03\x04`); O‘ahu does not open them yet.

### Stored files

- **`Setup.lss`**: the instrument setup as VBScript text (7-bit ASCII, CRLF):
  `Object.Property = Value` lines plus `Set Name = Object` aliases. The header comment carries
  `LECROY,<model>,<serial>,<firmware>` (a model name ending in `HD` gets 12 bits in the HD box).
  Keys O‘ahu uses include: `Display.GridMode`; `Acquisition.Horizontal.HorScale`, `HorOffset` and
  `HorOffsetOrigin` (the time window); the `Acquisition.Trigger` keys (the Trigger box); and per
  trace `View`, `UseGrid` (`YT1`..`YT4`, `NotOnGrid`), `UseLandscape` (the display tab),
  `LabelsText`, `ViewLabels`, `LabelsPosition` (where a trace label points), `VerScale`,
  `VerOffset`, `Alias` (the signal name) and `Zoom.HorZoom` / `Zoom.HorPos` (a trace's own
  horizontal zoom).
  The remote-control manual lists the grid modes Auto, Single, Dual, Quad, Octal, XY, XYSingle,
  XYDual, Tandem, Quattro, Twelve, Sixteen, Triple and Hex, but one vendor file stores `Triplex`.
  Quattro is 2 × 2 (YT1 top left, YT2 top right, YT3 bottom left, YT4 bottom right); Quad is four
  grids stacked; Twelve is 4 rows × 3 columns numbered column by column. Trace colors are not stored
  in `Setup.lss` or in the traces; only the screen image shows them.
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
  `LECROY_2_4` share the offsets below; 2_4 adds a second section only for traces over 2 GB.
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

- Every multi-byte value uses the byte order in `COMM_ORDER`, which is itself read as little-endian
  (`01 00` = little-endian, `00 00` = big-endian). All sample traces are little-endian.
- Strings are NUL-terminated inside a fixed field; cut at the first NUL (some files have junk after it).
- The blocks follow the descriptor in the order of their length fields: `USER_TEXT`, `RES_DESC1`,
  `TRIGTIME_ARRAY`, `RIS_TIME_ARRAY`, `RES_ARRAY1`, `WAVE_ARRAY_1`, `WAVE_ARRAY_2`. So the samples
  start at `W + WAVE_DESCRIPTOR + USER_TEXT + RES_DESC1 + TRIGTIME_ARRAY + RIS_TIME_ARRAY + RES_ARRAY1`.
  That offset is often odd (52 of the 100 sample traces), so copy the bytes before making an
  `Int16Array`.
- Physical value: **`y = VERTICAL_GAIN × raw − VERTICAL_OFFSET`**. The sign is proven on real data
  (the scope's own math traces agree within 1 LSB) and offsets are often non-zero (−180 V, −10 A).
  `MAX_VALUE` and `MIN_VALUE` are raw codes at the grid edges, not the data extremes.
- Time of point `i`: `t = HORIZ_OFFSET + i × HORIZ_INTERVAL`. Every trace has its own count, `dt` and
  `t0`, even within one notebook; never assume a shared time axis.
- Sequence records hold `SUBARRAY_COUNT` segments of equal length and one 16-byte `TRIGTIME_ARRAY`
  entry per segment (trigger time and trigger offset, two doubles). Point `j` of segment `s` is at
  `t = TRIGGER_OFFSET[s] + j × HORIZ_INTERVAL`. When an entry is missing or not finite, O‘ahu starts
  that segment at `HORIZ_OFFSET` and says so.
- Size: one notebook held 14 traces × 20,000,002 points (560 MB), so O‘ahu keeps raw integers, reads a
  trace only when it is needed, draws from min/max summaries, and never converts a whole notebook to
  doubles.
