# O‘ahu
An independent, browser-based waveform analysis and visualization platform with native support for LeCroy LabNotebook files.
It is not a Teledyne LeCroy product: Teledyne LeCroy's official software for LabNotebook files is
[MAUI Studio](https://www.teledynelecroy.com/mauistudio/).

Open the app at <https://www.jaeyeonpark.kr/Oahu/>. It is a static GitHub Pages site: nothing to
install, and your files stay in your browser (see [Privacy](#privacy)).

## Usage

### Opening files

- Drag a LabNotebook file (`.lnb`) anywhere onto the window, choose **Open ▾ ▸ LNB / TRC file…**, or
  press `Ctrl+O` (`⌘O` on a Mac).
- Waveform files (`.trc`) open the same way. Several `.trc` files dropped or chosen together open as
  one notebook of traces, ordered by name.
- One notebook is open at a time. Opening another file replaces it. When the open notebook has
  annotations or edits not yet kept in an LNB session, O‘ahu asks first (**Cancel** or **Discard**),
  as it does before **Open ▾ ▸ LNB session…** replaces them and when you click the O‘ahu name; closing
  or reloading the tab gets the browser's own question.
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
  "Original (Quattro)") and 1 × 1, 1 × 2, 1 × 3, 1 × 4 (side by side), 2 × 1, 3 × 1, 4 × 1, 8 × 1,
  2 × 2, 2 × 3, 4 × 2 and 4 × 4 (rows × columns). Traces on panes that disappear gather in the
  last pane. A later layout that has their panes again, or Original, puts every trace back in its
  own pane: where the notebook, you (a drag or the editor's **Pane**), an LNB session or a zoom
  put it. A grid that is not one of these (an LNB session or display preset can bring one, for
  example 4 × 3) shows as one more choice.
- To move a trace to another pane, drag its box in the descriptor strip onto that pane (a Time
  pane; an XY or 3D pane takes a box only on an axis slot), or choose the **Pane** in its editor.
- **Pane type**: a pane shows time traces (**Time**, the default), Y against X (**XY**) or a 3D
  line (**3D**). Choose it in the pane's legend settings (click the legend), or for every pane
  at once with **Pane types…** next to **Layout**; see [XY and 3D panes](#xy-and-3d-panes).

#### Display options

**Display ▾** (Scope tab toolbar, next to **Layout**) sets the look of all panes at once. Each
change shows on every pane while you click or drag; there is no Apply button, and `Esc`, `Enter` or
a click outside closes it.

| Option | Choices |
|---|---|
| Font | The font of every text drawn on the panes: legends, zero-level names, trace labels, texts and other annotations, XY and 3D axis labels and read-outs. **Sans-serif (Pretendard)**; **LaTeX (New Computer Modern)**, the font of LaTeX documents, which matches the math (`$…$`) in signal names and texts; **Times New Roman** (the default; where it is not installed: Times, Liberation Serif or Tinos). With LaTeX and Times New Roman, Korean text uses a Korean serif font of the system (AppleMyungjo, Batang or Noto Serif CJK KR). Menus, dialogs, the descriptor strip and the rest of the page keep their font. A text annotation that fit in its pane and would cross its bottom or right edge in the new font moves up or left to fit. Like the font change, that move is not an undo step: Undo and Redo leave the text where it moved, and a text they bring back as it was earlier, when it fit in the font of that time, moves to fit too. A text you place or move stays where you drop it, even at a spot such a move once took it away from, and an LNB session opens its texts where it saved them, in its font (also while that font is still loading). |
| Textbox | **Border**, **Background**, and **Text outline (white)** apply to legends, text annotations, and labels throughout the panes. The defaults are border off, background off, and a white text outline on at 2 px. **Outline width** sets the thickness from 1 to 4 px, including around LaTeX glyphs. |
| Grid dots | The opacity of the dotted division lines of time and XY panes, from 0 % (hidden) to 100 % (the default) in steps of 5 %. The frame, the solid center axes and their ticks stay as they are. |

These options are kept in LNB sessions and display presets (one saved before they existed gives the
defaults; one that has a font keeps it, so a file saved while Sans-serif was still the default,
until 2026-12-11, keeps Sans-serif) and show in **Save ▾ ▸ Image**. Like the legends' font size
they are not undo steps, but they count as unsaved work.

### XY and 3D panes

There are two ways to make a pane XY or 3D. Click the pane's legend and choose **XY** or **3D**
under **Pane type**. Or click **Pane types…** next to **Layout**: it shows every pane in its place
on the screen with its type, and **Apply** changes them all at once. Choose a trace for each axis
(**None** leaves an axis empty). Choosing the type fills in its empty axes, each with a trace
that no other axis has: first with the pane's own traces that are on, then with the other traces
that are on, then with the rest of the notebook's traces (zoom traces included). An axis the
old type did not show (Z, when you go from 3D to XY and back) keeps its earlier trace only when
no other axis has it. A new 3D pane takes three traces; only a notebook with fewer than three
traces gets time on X and its traces on Y and Z. The pane's time traces stay assigned to it and
show again when you choose **Time**. The **Pane types…** dialog opens below the button, as tall
as the window allows; a map that does not fit scrolls inside it.

- To put a trace on an axis, drag its box from the descriptor strip onto that axis's slot: X at the
  bottom and Y at the left edge of an XY pane (a slot the pane's legend would cover moves up or
  down clear of it; in a low pane, beside it, narrower if it must), X, Y and Z side by side at the
  bottom of a 3D pane.
  The slots show while a box is dragged, and dashed for an axis that has no trace yet. `Esc`
  cancels the drag. Zoom traces work as axes too, and the traces on the axes need not be on.
- **XY**: Y against X, in the Y trace's color, on the X trace's scale across the 10 divisions and
  the Y trace's across the 8. It shows the time window of the X trace (its own, or the timebase
  window), where both records have samples; Y is interpolated at X's sample times. The legend
  shows the time/div, then `X <name> <scale>/div` and `Y <name> <scale>/div`, one line each in its
  trace's color (in a pane too short for them, both on one line in the Y trace's color), with a
  note when the plot is approximate (raw samples not read yet), when the traces have no common
  time range, or when it is decimated (above 262,144 points, 1 in n X samples). Traces with
  different horizontal units (a time trace and an FFT in Hz) have no common range: nothing is
  plotted and the note says **No common horizontal range**. Point at the curve to read the X, Y
  and time (an FFT: frequency) of the nearest point (a value per line in a pane too narrow for one
  line). The curve has the Y trace's line width, and is drawn as dots when the Y trace is set to
  **Dots** or **Draw dots instead of a line** (in the same settings) is on.
- In an XY pane the wheel, pans and double-click change the X trace's horizontal window (time; an
  FFT's frequency), not the X axis: its own, or the timebase window when X follows it (which moves
  the time panes that follow it too).
  `Shift`+wheel scales X and Y (with no trace selected). There is no zoom area and no zero levels.
- **3D**: X, Y and Z are each a trace or **Time** (time on one axis at most), drawn as one line in
  the color of the Z trace (else Y's, else X's). It shows the time window of its first trace (in
  X, Y, Z order), at most 1,000,000 points; the other traces are interpolated at its sample times.
  As in XY panes, traces with different horizontal units have no common range. When the first
  trace is an FFT, **Time** is its frequency: the legend says **Frequency** and the axis `f`.
  After a wheel turn or pan in the time panes, the 3D line follows once the window stops changing.
  The legend shows the time/div and `X <name>`, `Y <name>` and `Z <name>`, each in its trace's
  color; where they do not fit (a short pane) or would leave the plot much less room (or too
  narrow for its labels), `X <name> · Y <name> · Z <name>` on one line in the line's color. In a
  narrow or small pane, an axis title that does not fit beside its tick labels ends with "…" and
  keeps its unit, and is moved inside the plot, along its axis, or turned to run along a steep
  axis, clear of the other labels (tick labels between an axis's end values make way for it; it is
  left out only where there is no room at all). In the read-out a long name ends with "…" and
  keeps its value (names that would then read the same show their axis letter instead:
  `X = 1.5 V`); in a very small pane the values go side by side, or without the point's number
  and closer together, so that each shows whole.
- In a 3D pane, drag to rotate, use the wheel or a middle-drag to zoom, right-drag or
  `Shift`/`Ctrl`/`⌘`+drag to pan, and double-click to go back to the isometric view (touch: one
  finger rotates, two fingers zoom and pan, a double-tap goes back). This works anywhere in the
  pane (on the buttons, the wheel only: a press there is a click); off the plot, the wheel zooms
  about its middle. These move only the 3D view, not the time window; with a drawing tool, the
  wheel still acts on the 3D view, and so does a double-click, except with the **Text** tool
  (there it starts a text).
  Point at the line to read the values of the nearest point. The buttons at its top, beside the
  legend (at the right when the legend is on the left and reaches the top; in a narrow pane, one
  **View ▾** menu holds them): **XY**, **XZ**, **YZ** and **ISO** views, **Perspective** (off:
  orthographic), **Dots**, **1:1** (the same scale on all three axes, when they share a unit) and
  **All** (instead of the time window, the whole time range that all its traces cover; of a
  sequence trace, its first segment). Until you move it (a click alone does not, even while a view
  button turns it), each view is framed so that the axis labels fit, again when the pane changes
  size. In a very small pane the tick labels that do not fit are left out.
- In 3D panes the legend and the view buttons have room of their own beside the plot, so they
  never cover it or each other: a strip above the plot (below it for a legend in a bottom corner),
  or in a wide, low pane a column at its side. An XY pane plots on the whole pane, with its legend
  over the plot in its corner as in a time pane; the decimation note can be turned off in the
  legend settings ([Legends and zero levels](#legends-and-zero-levels)).
- Of a sequence (segmented) trace, XY and 3D panes use the first segment only; the legend says so.
- 3D panes use three.js, which is loaded the first time a 3D pane opens.
- Pane types stay with their panes when the layout changes; a pane that disappears gets its type
  back when a later layout has it again. Traces that a smaller layout gathers onto its last pane go
  to its last time pane instead when that pane is XY or 3D; with no time pane left, the last pane
  becomes a time pane again. LNB sessions keep them with each 3D pane's view, and the
  PNG image shows them. Display presets do not keep them.

### Time and zoom

These gestures work over the time panes. The wheel and pans work with every annotation tool, and
so does a double-click, except with the **Text** tool (there it starts a text); a plain drag draws a
zoom area with the **Select** tool (`S` or `Esc`) and an annotation with the others.

| Gesture | Action |
|---|---|
| Mouse wheel (or a trackpad pinch) | Zoom about the pointer (time; an FFT's frequency). |
| Sideways scroll (two-finger swipe, tilt wheel) | Pan. |
| `Alt`/`Option`+drag or middle-button drag (touch, **Select** tool: one finger) | Pan. |
| Drag (**Select** tool) | Draw a zoom area, which makes [zoom traces](#zoom-traces). |
| Double-click | Go back to the window the notebook opened with (an FFT: its whole record). |
| `Shift`+wheel | Vertical scale of the selected trace; with no trace selected, of every trace in the pane under the pointer. |

- **Timebase**: click the Timebase box in the descriptor strip to type the time/div and the center
  time (the time at the middle of the screen). Its **Reset view** puts every window (the timebase
  window and every own window) back where it started; a double-click does this for the windows of
  one pane's traces (when one of them follows the timebase, that moves every pane that follows it).
- Zooming out stops when the timebase window, or an own time window, is 100 times as wide as the
  longest record, and when an FFT's window is 100 times as wide as its own record. This holds for
  the wheel and a pinch; the Timebase box takes no larger time/div either. Zooming in works as
  before.
- With only traces not in time (an FFT alone, without Setup.lss) there is no timebase window: the
  Timebase box then only offers **Reset view**.
- **Own time windows**: every trace except the channels (C1 to C16) can have its own time window.
  Click the trace's box and, under **Time**, clear **Follow the timebase** and type its Time/div and
  Center time (typing clears the check box by itself; clearing it without typing keeps the window
  shown now). Tick **Follow the timebase** again to go back to the timebase window.
- **Traces not in time** (for example an FFT, in Hz): once its header has been read, such a trace
  always has its own window in its unit. It opens with its whole record (all segments) and never
  follows the timebase. Its box shows the scale per division in that unit (for example
  5 kHz/div). In its editor, **Frequency** (for Hz; **Horizontal** for another unit) takes the
  place of **Time**: Frequency/div and Center frequency, with SI prefixes (`5k` or `5 kHz`), and
  **Whole record**, which fills in the whole record. There is no **Follow the timebase**.
- Math, memory and zoom traces that the scope showed zoomed (Setup.lss `Zoom.HorZoom` and
  `Zoom.HorPos`) open with that window, unless their horizontal axis is not time.
- The wheel, pans and double-click act on the pane under the pointer: on the timebase window when the
  pane shows a trace that follows it (this moves every such trace, in every pane), and on the own
  window of each trace in that pane that has one, an FFT's included. A double-click sends an own
  window back to where it started (its Setup.lss zoom, the zoom area of a zoom trace, or an FFT's
  whole record), or else to the timebase window the notebook opened with.
- Setting or clearing an own window, or changing an FFT's window in its editor, is an undo step;
  wheel, pan and double-click are not (see [Undo and redo](#undo-and-redo)).

### Zoom traces

Zoom traces (`Zc1`, `Zc2`, …) show part of another trace in a time pane of your choice, with their
own time window and scale. (The scope's own zoom traces are Z1 to Z8; a `Zc` name the notebook
already uses is skipped.)

1. With the **Select** tool, drag across a time pane. A gray zoom area follows the pointer, kept
   inside the pane; `Esc` cancels it, and a drag of less than 4 px is a click.
2. On release the **Zoom** dialog opens (over a pane that shows no trace, nothing happens). Under
   **Waveforms**, tick the traces of that pane to zoom (at first the selected trace if it is in the
   pane, else the first one). **Show in** is the time pane for the zoom traces (at first the first
   time pane that shows no trace, else the same pane); XY and 3D panes are listed but cannot be
   chosen.
3. **OK** (`Enter`) makes one zoom trace per ticked trace, each with the lowest free number.
   **Cancel**, `Esc` or a click outside makes nothing.

Each zoom trace shows its source's samples: the area's time range becomes its own time window
(time/div: the area's width / 10) and the area's value range its scale (unit/div: the height / 8).
For an FFT the area's frequency range becomes its window, in Hz.
An area narrower than 4 px keeps the source's time window, one lower than 8 px its scale. It takes
the source's color, line width, drawing mode and signal name. A zoom of a zoom trace shows the
original trace's samples.

- Its box follows the notebook's traces in the descriptor strip, in number order, and the first new
  box gets the focus. It works like any other box: click it to edit it (its own time window under
  **Time** included), move it, turn it off, drop it on an XY or 3D axis.
- **Delete zoom** in its editor deletes it with its labels; annotations attached to it stay where
  they are and follow the pane's time window from then on. The focus goes to its source's box.
- **Copy a trace**: hold `Alt` (`Option` on a Mac) as you drop a trace box onto a time pane. The
  trace stays where it is, and a copy shows in that pane too: a zoom trace with the trace's time
  window, scale, color, line width, drawing mode and signal name (without one, the trace's name; a
  trace that follows the timebase gives a copy that follows it too). While `Alt` is down, the pane
  outline is dashed and the box shows "+ Copy".
- Making the zoom traces of one area, a copy, and deleting a zoom trace are one undo step each.
- LNB sessions keep the zoom traces. Display presets and **Save ▾ ▸ Data (.mat, .dat, original
  files)…** leave them out (it exports the notebook's own traces).

### Descriptor strip

The strip under the panes looks like the one on the scope: one box per trace (name, signal name,
scale and offset or time/div), the zoom traces after the notebook's own, then the **HD**
(resolution), **Timebase** and **Trigger** boxes. When the trace boxes do not all fit, they scroll
sideways (a sideways swipe, or the mouse wheel over them); a box that becomes the selected one
scrolls into view.

- **Click** a trace box (or press `Enter` or `F2` on it) to select the trace and edit it. The box of
  the selected trace is wider, and `Shift`+wheel acts on that trace until you click an empty part of
  the strip. The editor has:
  - **Signal name**: text between `$…$` is shown as math (LaTeX), for example `$i_{a}$`.
  - **Scale** (unit/div) and **Center value**. Numbers accept SI prefixes: `0.5`, `500m`, `2k`, `1e-3`.
  - **Label**: show a label on the waveform, with or without a box, and its text (empty: the signal
    name).
  - **Pane** (when there is another time pane): the time pane to move the trace to, as dragging its
    box there does. XY and 3D panes are listed but cannot be chosen.
  - **Copy scale and center to**: another trace that gets this trace's scale and center, as
    dropping the box on that trace's box does.
  - **Time** (not for channels; **Frequency** or **Horizontal** for a trace not in time, such as an
    FFT): see [Time and zoom](#time-and-zoom).
  - **Color**: swatches of the scope's channel colors (**Channels**, C1 to C8; **Channels, dark**,
    C9 to C16) and function colors (**Functions**, F1 to F12), the last 8 colors you applied
    (**Recent**), **Custom** (the browser's color chooser) and **Hex code** (3 or 6 hex digits).
    The arrow keys, `Home` and `End` move between the swatches and `Space` or `Enter` picks one.
    The trace shows the color while you choose; scope labels drawn in the trace's color follow it
    when you apply.
  - **Line**: the line width in px (1 to 16; − and + or the arrow keys step by 0.5) and
    **Line** or **Dots** (a dot per sample; zoomed out, per pixel column).
  - **Delete zoom** (zoom traces only): see [Zoom traces](#zoom-traces).
  - `Enter` or **Apply** applies; `Esc`, **Cancel** or a click outside changes nothing, the color
    included.
- The **power button** on a box turns the trace on or off. A trace that is off is not drawn, and its
  box is faded.
- **Drag** a box onto a time pane to move the trace there (a trace that is off is turned on), or
  onto another box to copy its scale and center to that trace. With `Alt` (`Option` on a Mac) held
  as you drop it on a time pane, a copy of the trace shows there instead
  ([Zoom traces](#zoom-traces)). Dropped on an axis slot of an XY or 3D pane, the trace goes on
  that axis; elsewhere on those panes a drop does nothing. `Esc` cancels the drag.

### Legends and zero levels

Each pane has a legend inside it: the time/div and each trace's signal name (math included) and
scale. When the traces of a pane have different horizontal scales (an own window of another width,
an FFT in Hz beside a time trace), the time/div line goes and each trace's line ends with its own,
for example `F2 500 mV/div · 5 kHz/div` and `M1 1 V/div · 20 ms/div`, so a legend never has more
lines than before and a short pane still shows the traces' scales. When traces of a pane have the
same signal name (a zoom trace beside its source), the trace name follows it:
`Ia (Zc1) 600 mV/div · 2 ms/div`; so it does in the captions of XY and 3D panes and on 3D axes.
When a line is too long, the signal name is cut with "…" and the trace name and scale stay whole.
A trace whose samples could not be read
shows **read failed** instead of its scale, here and in its box in the descriptor strip (its
message is shown once; it is read again only when the file is opened again). Click the legend to
set:

| Setting | Choices |
|---|---|
| Pane type | Time, XY or 3D, with the traces on the axes ([XY and 3D panes](#xy-and-3d-panes)) |
| Position | Top left, top right, bottom left, bottom right |
| Arrangement | 1 × N (one row), 2 × N/2 (two rows), N × 1 (one column) |
| Show zero levels | Marks the zero level of each trace in this pane (time panes) |
| Font size | In px, for the legends of all panes |
| Show XY decimation note | On (the default): an XY pane whose curve is decimated says so in its legend (`Decimated: 1 in n samples`). Off: no such note, on the screen and in **Save ▾ ▸ Image**. For all panes; the other notes stay |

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
| Text | `T` | Text with math (`$…$`) and Korean input. Double-click a text to edit it; `Enter` starts a new line, `Shift`/`Ctrl`/`⌘`+`Enter` finishes, `Esc` cancels. A click outside also finishes; while the Text tool is on, it starts a new text there (`Esc` discards an empty one). A finished text that would cross the bottom or right edge of its pane moves up or left to fit, and so does one made bigger from its properties bar, or by a wider pane font (**Display ▾ ▸ Font**: a text that fit before; not an undo step). A text wider than the room to its pane's right edge wraps there at word boundaries, on screen and in the image; the text is not changed, so a wider pane (another layout) shows it as before. One wider than its pane moves to the pane's left edge when you type it, to wrap at the pane's width; after an edit or a change from its properties bar it stays where it is and moves left only as far as its longest word needs. |

- An annotation selected with the Select tool shows a properties bar: color (swatches or a custom
  color) for all; line width for arrows, lines, rectangles and circles; arrow heads (none,
  one-sided, double-sided, so a line becomes an arrow and back) for arrows and lines; fill for
  rectangles and circles; font size and border for texts and trace labels; **Background** (white
  behind the text, or none) for texts; **Duplicate** (`Ctrl+D` or `⌘D`) for arrows, lines,
  rectangles, circles and texts: a copy 10 px down and to the right (up and to the left at a pane
  edge), selected.
- **What annotations follow**: a point placed on a waveform (within 12 px of it) stays on that
  waveform, also when its trace moves to another pane. A point placed elsewhere in a time pane
  follows the time axis: when you zoom or pan in time, the annotation moves and stretches with the
  waveforms, and its height in the pane stays. It follows the time window of its pane when it was
  placed: the timebase when the pane showed a trace that follows the timebase (or no trace), else
  the own time window of the pane's first trace. A point of an arrow, line, rectangle or circle
  whose other point is on a waveform in the same pane follows that waveform's window instead (an
  FFT's frequency window, a zoom trace's own window, or the timebase), so the shape keeps its place
  on that waveform. A point that follows a trace's own window goes with that trace to the pane it
  moves to, as a point on its waveform does, and the annotation's other points in the pane it left
  go along. One of those that follows a window the new pane does not show (the timebase, where an
  FFT alone now is: in an annotation made by an earlier version, or where a point on a deleted zoom
  trace was) is still drawn there, as far across the pane as its window puts it, so the annotation
  stays in view; moved or resized there, it follows the window of the trace it went with. Otherwise
  a point on the time axis is hidden while its pane shows only traces on other windows (traces moved
  in from other panes: a point on the timebase where an FFT alone now is), and shows again when the
  pane shows its window again. Points in XY and 3D panes stay where they are in the pane, and so do
  trace labels and, in sessions saved by older versions, the points that are not on a waveform. An
  annotation on the time axis is hidden while its pane is an XY or 3D pane.
  While a selected annotation is out of view, its properties bar is hidden and `Delete`,
  Duplicate, `Enter` and `F2` leave it alone; it stays selected.
- **Trace labels**: the labels the scope showed on its traces (Setup.lss `LabelsText`) arrive as
  editable labels. When the scope saved a position for a label (`LabelsPosition`), it points at its
  trace with a leader line that ends in a dot at both ends; other labels are stacked at the top left
  of their pane. A box around a label is off unless turned on (trace editor, or the label's
  properties bar). A label wider than its pane wraps at word boundaries; when a pane has no room
  for a further column of stacked labels, they go on over its legend (at the pane's right edge,
  where its lines are shortest, when there is room) rather than over each other.
- Division labels saved by older versions still load; double-click one to edit it. No tool makes them.
- **Keyboard**: with the **Select** tool, `Tab` reaches the annotations as one stop. The arrow keys
  select one and go to the next or previous one in view (its properties bar shows), `Enter` or
  `F2` edits a text or division label, and `Delete` deletes it. An annotation selected this way is
  unselected when the focus moves on. `Ctrl+D` or `⌘D` duplicates it. Undo and Redo pressed there
  keep the focus on the annotations: an annotation the step brings back is selected, otherwise the
  focus stays on the selected one, or on the layer when the step removed it. A text edit finished
  with `Esc` or `Shift`/`Ctrl`/`⌘`+`Enter` gives the focus back to the text. See also
  [Keyboard](#keyboard).
- Annotation changes can be undone: see [Undo and redo](#undo-and-redo).

### Undo and redo

**Undo** and **Redo** (Scope tab toolbar, `Ctrl+Z` / `⌘Z`, `Ctrl+Shift+Z` / `⌘⇧Z`, `Ctrl+Y`) step
through one history of up to 200 steps. The keys work on the Scope tab when no text field has the
focus and no menu, dialog or editor is open. Undo steps are:

- annotation changes (add, move, change, delete, duplicate);
- an **Apply** in the trace editor: its color, own time window and label change together, as one
  step;
- making the zoom traces of a zoom area, copying a trace with `Alt`/`Option`, and **Delete zoom**;
- the trace colors a display preset changes (Undo right after **Open ▾ ▸ Display preset…** puts
  back the colors only).

Not undo steps: wheel, pan, double-click, the Timebase box, on/off, scales and centers, signal
names, line widths and drawing modes, pane moves, pane types and axes, legend settings, the
display options (**Display ▾**) and the layout. Opening a notebook or an LNB session starts a new
history.

### Keyboard

The trace boxes, their editors, the legends and the annotations of the Scope tab work from the
keyboard (drawing a zoom area or an annotation needs a pointer):

- `Tab` goes through the legends, the annotations (one stop, see [Annotations](#annotations)), each
  trace box and its power button, and the Timebase box. `Enter` (or `F2`) on a trace box opens its
  editor, where **Pane** and **Copy scale and center to** do what dragging the box does; `Enter` on
  the Timebase box opens its editor, with **Reset view** for what a double-click does.
- In an editor or a legend's settings, `Enter` applies (also on a check box, a radio button or a
  closed list) and `Esc` closes it without changes. Moving the focus out of it with `Tab` or
  `Shift`+`Tab` closes it too, and the focus goes back to its box or legend.
- **Display ▾** follows **Layout** in the `Tab` order; `Enter` or `Space` opens it with the focus on
  the font in use. The arrow keys choose another font, `Tab` goes to **Grid dots**, where the arrow
  keys move 5 % at a time, `Page Up`/`Page Down` 10 % and `Home`/`End` go to 0 % and 100 %; each
  change shows at once. `Enter`, `Esc` or `Tab` out of it closes it, and the focus goes back to the
  button.
- The tool keys, `Ctrl+D`/`⌘D` (duplicate the selected annotation) and Undo/Redo: see
  [Annotations](#annotations) and [Undo and redo](#undo-and-redo). Like the tool keys, `Ctrl`/`⌘`
  with Z, Y or D follows the physical key.

### Saving

| Save ▾ | What you get |
|---|---|
| **LNB session…** | `<notebook>.oahu.json` (for `.trc` files, named after the first one): how this notebook is arranged. Layout, pane and on/off of each trace, colors, line widths and drawing modes, scales and centers, signal names, the timebase window and own windows (an FFT's in Hz, with the unit each trace's windows are in; a window saved in another unit than the open file's trace has is left out, a window saved without its unit, as by older versions, counts as seconds, and one whose unit cannot be read is kept in the trace's own unit, with a note that the unit was ignored), zoom traces, pane types (with the XY and 3D axes and each 3D pane's view), legends (with the decimation note setting), zero levels, the display options (font and grid dots) and annotations, and what a smaller layout hides: the pane each trace goes back to and the pane types set aside, so that a larger layout or Original brings them back after the session is opened again. It also records the file it belongs to: the notebook's file name, size and fingerprint (for `.trc` files: the first file's name, and the size and fingerprint of the files together). Open it again with **Open ▾ ▸ LNB session…**. A session saved for another file restores only the traces with the same names (and the zoom traces of those) and says so; of its annotations it leaves out those on a trace that file lacks, or that it has in another horizontal unit (seconds there, Hz here, or the reverse), and those that follow the window of such a trace (of one it lacks: when that window was in Hz). |
| **Display preset…** | `<name>.preset.json`, with the name of the display preset in use (the one opened or saved last) when it has one, else the notebook's title (`oahu.preset.json` when there is neither, as for loose .trc files): the look, for any notebook. Trace colors, line widths and drawing modes (not of zoom traces), the current layout as rows × columns (the scope's original layout is saved as its grid, for example 2 × 2), the legend font size and decimation note setting, the display options (font and grid dots) and the language. A session or preset saved before the decimation note setting existed shows the note. Open it with **Open ▾ ▸ Display preset…**. |
| **Data (.mat, .dat, original files)…** | The export dialog (below). |
| **Full scope with channel boxes (PNG, 2×)** | The panes, the measure table when visible, and the channel and timebase boxes. |
| **Panes only (PNG, 2×)** | The current pane area, including Time, XY and 3D panes, annotations, legends and zero levels. |

Both PNG options use twice the screen resolution and name the image after the notebook. Use the
**Measure** button in the Scope toolbar to show or hide the whole measurement area. Its slots
and statistics settings are kept when you turn it off.

When a notebook opens, the last display preset you saved or opened is applied to it as its Scope
tab first shows (so not without WebGL 2), and a note at the top of the notebook says so. Undo does
not take it back.

The export dialog:

| Option | Choices |
|---|---|
| Traces | Every trace of the notebook (not the zoom traces), with its point and segment counts; the headers of traces not shown yet are read when the dialog opens. The traces that are on are ticked. A trace whose header cannot be read is listed as "cannot be read: original file only". |
| Range | Current view (the timebase window, or each trace's own window; an FFT: its own window in Hz) or the full record |
| Format | MATLAB `.mat` (all traces in one file); `.dat` with time and amplitude (the scope's MATLAB format); `.dat` with amplitude only; the notebook's original files (`.trc`, `.lss`, `.png`) |
| File name | Title and number, as the scope names its files (`C1--Trace--00000.dat`) |

Several files are saved as one ZIP. The dialog shows the size first and warns when an export is
larger than 1 GiB. One trace's range may hold at most 256 MiB of samples; for more, choose
Current view and zoom in. The export reads the samples from the file, so a notebook too large to
keep in memory (see the limits under [Supported files](#supported-files)) exports the same way.

### Language

English by default. Switch to 한국어 with the buttons at the right of the top bar. The browser
remembers the choice.

### Requirements

A current desktop version of Chrome or Edge (93+), Firefox (114+) or Safari (16.4+). Waveform plots
need WebGL 2 (GPU acceleration). Without it, the app says so and lists these browsers, and
notebooks open on the Traces tab; the Scope tab shows the same message instead of the waveforms,
with its tools and Layout disabled. **Save ▾ ▸ Data (.mat, .dat, original files)…** still works:
it first reads all the notebook's traces, then offers the full record of each. The other
**Save ▾** items and **Open ▾ ▸ LNB session…** and **Display preset…** are unavailable.

If the browser loses its graphics (WebGL) context while a notebook is open (a GPU reset, a driver
update, a switch between GPUs), the panes say so at the bottom and keep their legends; the
waveforms come back when the browser restores the context. **Save ▾ ▸ Image** says why it cannot
save meanwhile. The 3D panes have a graphics context of their own: when it is lost, their legends
say so, they stay blank until it is restored, and **Save ▾ ▸ Image** says why it cannot save.

## Privacy

- Files are read inside your browser and never uploaded. O‘ahu has no server of its own; the site is
  static files.
- The published site loads Google Tag Manager to count page views. The page title is always
  "O‘ahu", and O‘ahu sends nothing about your files to it: no file names, no data.
- Run locally (`localhost` or `127.0.0.1`), the page loads no analytics.
- Fonts and libraries (Pretendard, MathJax for math, three.js for 3D panes, only once a 3D pane
  opens) come from the jsDelivr CDN. These requests carry nothing from your files. fflate, which
  writes the ZIP files of **Save ▾ ▸ Data**, and New Computer Modern, the LaTeX font of
  **Display ▾**, are served from this site (`vendor/`, see [vendor/README.md](vendor/README.md)).
- The browser's local storage keeps only your language, the last display preset you saved or
  opened, and the last 8 trace colors you applied.
- A saved LNB session contains the notebook's file name, size and a fingerprint (a hash of its first
  and last bytes), so that O‘ahu can tell whether the session belongs to the open file; for `.trc`
  files, the first file's name and the size and fingerprint of the files together. Keep that in
  mind before sharing a session file.

## Supported files

| File | Support |
|---|---|
| LabNotebook `.lnb` (XPCF container) | Opens: traces, `Setup.lss`, `XPortRecord.xml` and `ScreenDump.png`. |
| Legacy LabNotebook (ZIP archive) | Not yet. If the archive holds `.lnb` files, extract them and open those. |
| Waveform `.trc` | One file or several at once. WAVEDESC templates `LECROY_2_2`, `LECROY_2_3` and `LECROY_2_4`; 8- or 16-bit samples; either byte order; sequence (segmented) records. |
| `.oahu.json`, `.preset.json` | O‘ahu's own LNB sessions and display presets. |

Sequence (segmented) records are drawn like the scope's Overlay display: every segment on one
trigger-relative time axis, from its own trigger time, never joined to the next segment. With more
than 64 segments in view, they are drawn as one band from the lowest to the highest segment at each
time. Trace labels point at the first segment, in acquisition order, that has a point at their time.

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
- Notebooks saved in an XY grid mode (XY, XYSingle, XYDual) open with their YT panes: O‘ahu does not
  know which `Setup.lss` keys name the X and Y traces. Choose the traces with **Pane type** instead
  ([XY and 3D panes](#xy-and-3d-panes)).
- O‘ahu aims to keep the samples and min/max summaries it holds within about 512 MiB of memory,
  plus up to 128 MiB of samples read from the file again. When a notebook needs more, a note at
  the top says so: some traces then keep only their summaries, and zoomed-in views of them read
  their samples from the file again, so they take a moment to draw. The summaries are always kept
  (for very large notebooks with fewer levels), so such a notebook can still use more memory.

## Manual checklist

Run it in each browser before a release (macOS: Safari, Chrome, Edge, Firefox; Windows: Chrome, Edge,
Firefox; Ubuntu: Chrome, Firefox). Use your own notebook; never commit it.

| # | Do | Check |
|---|---|---|
| 1 | Drop a `.lnb` on the start screen. | Scope tab: panes as on the scope, trace colors, descriptor strip, facts line at the bottom. Traces and Original screen tabs fill in. |
| 2 | Change **Layout** to 1 × 1, then to 4 × 4, then back to Original. | The panes change; traces from panes that disappeared are in the last pane; back at Original every trace is in its own pane again. |
| 3 | Drag a trace box onto another pane; drag one box onto another. | The trace moves; the second trace gets the first one's scale and center. |
| 4 | Click a box: signal name `$i_{a}$`, scale `500m`, Apply. | Box, legend and waveform update; the name is shown as math. |
| 5 | Wheel, `Alt`+drag, middle-drag, sideways scroll, double-click; edit the Timebase box. | Time zooms, pans and resets; the Timebase box follows. |
| 6 | Give a math trace its own time window; Undo, Redo. | Only that trace changes; Undo and Redo switch it back and forth. |
| 7 | Drag across a pane; in the Zoom dialog tick two waveforms, choose an empty pane, OK; Undo, Redo; click a Zc box, **Delete zoom**. | Zc boxes appear and the pane shows the area's time and value range; Undo removes both, Redo brings them back; Delete zoom removes the trace and its labels. |
| 8 | Hold `Alt` (`Option`) and drop a trace box on another pane. | Dashed outline and "+ Copy" while `Alt` is down; a Zc copy with the same window, scale and color shows there, and the trace stays where it was. |
| 9 | Click a box: choose a color, line width `3`, Dots; Apply; Undo. | The trace shows the color while you choose, then is drawn as dots in it; Undo puts back the color only. |
| 10 | Click a legend: Pane type XY; in another pane, 3D (with **Pane types…** next to Layout). Drop trace boxes on their axis slots; in the 3D pane drag, wheel, the view buttons, double-click. | The XY pane plots Y against X with a read-out under the pointer; the 3D pane loads, rotates, zooms (one step per wheel step), turns to each view and back to ISO, and the time panes do not move. |
| 11 | Open a notebook or `.trc` with a sequence (segmented) record; wheel in and out. | Each segment starts at its own trigger time on one time axis and is not joined to the next; with more than 64 segments in view they show as one band. |
| 12 | Annotate: arrow, line, rectangle, circle, text with `$…$` and Korean; move, change properties, delete; Undo, Redo. Draw a rectangle around a pulse, then wheel and pan in time. | Each step works and undoes. Korean input is not cut off. The rectangle stays around the pulse. |
| 13 | Click a legend: corner, arrangement, zero levels, font size; in an XY pane with a decimated curve, turn **Show XY decimation note** off, Save ▾ ▸ Image, turn it on. | The legend moves and changes; zero levels appear; the XY legend sits over the plot in its corner and the decimation note goes and comes back, the PNG without it. |
| 14 | Turn Measure on and save both PNG options. Turn Measure off, save the full scope again, then turn Measure back on. | Both options keep the current panes and their annotations. The full scope includes the channel and timebase boxes and the measure table when on. Panes only ends at the bottom of the pane area. The same measurement slots return when Measure is turned back on. |
| 15 | Save ▾ ▸ Data (.mat, .dat, original files)…: `.mat`, `.dat`, original files; current view and full record. | The files open in MATLAB or SciPy; several files come as one ZIP. A trace range over 256 MiB of samples asks for Current view instead. |
| 16 | Save ▾ ▸ LNB session; reload, open the notebook, Open ▾ ▸ LNB session. | Layout, scales, names, the timebase window, own time windows, zoom traces, XY and 3D panes and annotations come back. |
| 17 | Save ▾ ▸ Display preset; open another notebook, Open ▾ ▸ Display preset. Then open a third notebook. | Colors, line widths, layout, legend font size and decimation note setting, display options and language are applied, and the Layout menu shows the new layout. The third notebook opens with the preset applied and a note that says so. |
| 18 | Switch to 한국어; reload. | The menus, tabs, editors and dialogs are in Korean (instrument terms such as Timebase stay as on the scope); the choice is kept. |
| 19 | Open several `.trc` files at once. | They open together as one notebook. |
| 20 | Without the mouse: `Tab` through the legends, the annotations (arrow keys), the trace boxes and power buttons and the Timebase box; `Enter` on a trace box, choose another **Pane**, `Enter`. | Each stop shows a red focus ring; the trace moves; `Tab` or `Shift`+`Tab` out of an editor closes it. |
| 21 | Draw an arrow, then drop another notebook; **Cancel**; drop it again and **Discard**. | O‘ahu asks first; Cancel keeps the notebook and the arrow, Discard opens the other one. |
| 22 | **Display ▾**: choose each font; drag **Grid dots** to 0 %, 50 % and 100 %; Save ▾ ▸ Image; Save ▾ ▸ LNB session, change both, open the session. | Every text on the panes (legends, labels, texts with Korean and math, XY and 3D labels) changes font at once, the menus do not; the dotted division lines fade and go, the frame and center axes stay; the PNG shows the same; the session brings both back. |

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
node tools/undef-check.mjs       # names used out of scope (needs TypeScript; finds the copy in VS Code)
```

or open <http://localhost:8000/tests/> in a browser while the preview runs. Test files are
synthetic (`tests/fixtures.js`); real measurement data is never committed to this public repository.

### Before publishing

Pushing `main` publishes the site. Check first:

```sh
node tools/preflight.mjs         # tests, undefined names, private-data scan, exact-case paths, headless browser run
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
  dataOffset="0" dataSize="1000359" lastWriteTime="133800000000000000"/>...</XPCFDir>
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
