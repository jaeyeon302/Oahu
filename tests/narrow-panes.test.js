// Narrow panes (layouts 1 x 2 to 1 x 4): what keeps texts, read-outs and titles readable there.
import { test, assert } from './harness.js';
import { readoutBox } from '../js/xyview.js';
import { axisTitleSpot, insideCanvas, placeAxisTitle, shortenLabel } from '../js/plot3d.js';
import { deserialize, makeTextBox, measureTextBox, serialize } from '../js/textbox.js';
import { wrapLabel } from '../js/annotate-layer.js';
import { stackLabels } from '../js/annotate.js';

const chars = (s) => Array.from(s).length;

test('narrow: the XY read-out box stays inside its pane', () => {
  const pane = { x: 0, y: 0, w: 200, h: 300 };
  assert.deepEqual(readoutBox(pane, 100, 150, 80, 20), { x: 108, y: 124 }, 'right of and above the point');
  assert.deepEqual(readoutBox(pane, 180, 150, 80, 20), { x: 92, y: 124 }, 'left of it at the right edge');
  // No room on either side: back inside from the left edge (it was 148 px outside: X lost).
  assert.deepEqual(readoutBox(pane, 50, 150, 190, 20), { x: 0, y: 124 });
  assert.deepEqual(readoutBox(pane, 150, 150, 250, 20), { x: 0, y: 124 }, 'wider than the pane: its left edge');
  assert.deepEqual(readoutBox(pane, 100, 10, 80, 20), { x: 108, y: 16 }, 'below the point at the top edge');
  assert.deepEqual(readoutBox({ x: 10, y: 20, w: 200, h: 30 }, 100, 30, 80, 20), { x: 108, y: 30 }, 'a short pane: inside');
});

test('narrow: a 3D axis title or read-out line loses the end of its label, not its unit or value', () => {
  const measure = (s) => 10 * chars(s);
  const title = (label) => `${label} [A]`;
  assert.equal(shortenLabel(measure, title, 'abcdefghij', 140), 'abcdefghij [A]', 'fits: whole');
  assert.equal(shortenLabel(measure, title, 'abcdefghij', 100), 'abcde… [A]');
  assert.equal(shortenLabel(measure, title, 'abcdefghij', 30), '… [A]', 'no room: "…" and the unit');
  assert.equal(shortenLabel(measure, (l) => `${l} = 2 A`, '전류😀측정값', 100), '전류😀… = 2 A', 'by code points');
});

test('narrow: a 3D axis title is moved inside the canvas', () => {
  // "C3 [V]" (29.4 px) wanted 5.7 px from the left edge of a tall pane: its left end was cut.
  assert.deepEqual(insideCanvas(5.7, 215, 29.4, 12, 237, 441), { x: 16.7, y: 215 });
  assert.deepEqual(insideCanvas(230, 440, 20, 12, 237, 441), { x: 225, y: 433 }, 'right and bottom edges');
  assert.deepEqual(insideCanvas(120, 100, 236, 12, 237, 441), { x: 118.5, y: 100 }, 'wider than the room: centred');
  assert.deepEqual(insideCanvas(50, 60, 20, 12, 237, 441), { x: 50, y: 60 }, 'inside: not moved');
});

/** A 2D context stand-in: every code point 10 px wide (textbox.js measures with it). */
function fakeContext() {
  const ctx = {
    font: '', saved: 0,
    save() { this.saved++; }, restore() { this.saved--; },
    measureText: (s) => ({ width: 10 * chars(s) }),
  };
  return ctx;
}

test('narrow: a text box wider than its room (maxWidth) wraps at word boundaries to it', () => {
  const ctx = fakeContext();
  const box = { id: 't', x: 0, y: 0, text: 'aaa bbb ccc', padding: 4 }; // border 1: 5 px each side
  const size = (fields) => measureTextBox(ctx, { ...box, ...fields });
  const one = size({});
  assert.equal(one.width, 120, 'on one line');
  assert.deepEqual(size({ maxWidth: 200 }), one, 'fits: not wrapped');
  assert.deepEqual(size({ maxWidth: 120 }), one, 'exactly fits');
  assert.deepEqual(size({ maxWidth: 120 - 1e-9 }), one, 'a rounding error under the room: still not wrapped');
  const two = size({ maxWidth: 100 });
  assert.equal(two.width, 80, '"aaa bbb" / "ccc": as wide as its widest line');
  assert.ok(two.height > one.height, 'two lines');
  assert.equal(size({ maxWidth: 30 }).width, 40, 'a word is not split: one word per line, as wide as the word');
  assert.equal(size({ maxWidth: 1 }).width, 40, 'its longest word at the least');
  assert.equal(size({ width: 50, maxWidth: 200 }).width, 60, 'its own width when that fits');
  assert.equal(size({ width: 150, maxWidth: 100 }).width, 80, 'its own width when that does not: wrapped to the room');
  assert.equal(size({ text: 'aaaa\nbb', maxWidth: 60 }).width, 50, 'lines of its own that fit');
  assert.equal(size({ border: 'none', padding: 0, text: 'x $a+b$ yy', maxWidth: 60 }).width, 50, 'a formula is one word');
  assert.equal(ctx.saved, 0, 'context state restored');
});

test('narrow: where a text box is shown (maxWidth) is not saved', () => {
  const box = makeTextBox({ id: 't', x: 0, y: 0, text: 'abc', maxWidth: 80 });
  assert.equal(box.maxWidth, 80);
  assert.equal('maxWidth' in makeTextBox({ id: 't', x: 0, y: 0 }), false, 'none: no field');
  assert.equal('maxWidth' in serialize(box), false);
  assert.equal('maxWidth' in deserialize({ ...serialize(box), maxWidth: 80 }), false);
  assert.throws(() => makeTextBox({ id: 't', x: 0, y: 0, maxWidth: -1 }), /maxWidth/);
});

test('narrow: a trace label wider than its pane wraps, formulas kept whole', () => {
  const measureText = (s) => 10 * chars(s);
  const formula = { type: 'math', tex: 'v_{ab}', width: 25, height: 20, depth: 5 };
  const runs = [{ type: 'text', value: 'Vab ' }, formula, { type: 'text', value: ' line to line voltage' }];
  const lines = wrapLabel(runs, 130, measureText);
  const shown = lines.map((l) => l.runs.map((r) => (r.type === 'math' ? `[${r.tex}]` : r.value)).join(''));
  assert.deepEqual(shown, ['Vab [v_{ab}] line', 'to line', 'voltage']);
  assert.ok(lines.every((l) => l.width <= 130), 'each line inside the room');
  const math = lines[0].runs.find((r) => r.type === 'math');
  assert.equal(math.x, 40, 'the formula after "Vab "');
  assert.equal(math.height, 20, 'with its size');
  assert.equal(lines[1].runs[0].x, 0, 'a new line starts at the left');
  // A word wider than the room is not split.
  assert.deepEqual(wrapLabel([{ type: 'text', value: 'ab cdefghijkl' }], 50, measureText).map((l) => l.runs[0].value), ['ab', 'cdefghijkl']);
});

test('narrow: a 3D axis title that does not fit outside its tick labels', () => {
  const measure = (s) => 6 * chars(s);
  const make = (unit) => (label) => `${label} [${unit}]`;
  // As before where it fits: 14 px + both sides of the tick labels + its own half beyond the axis.
  const fits = axisTitleSpot({ text: 'C3 [V]', measure, x: 120, y: 200, nx: -1, ny: 0, tickExtent: 6 });
  assert.deepEqual([fits.x, fits.y], [120 - (14 + 12 + 18), 200]);
  // A steep axis at the left edge of a tall narrow pane: "C3 [V]" has 11 px beside its tick labels.
  const ticks = [150, 175, 200, 225, 250].map((y) => [20, y - 6, 32, y + 6]);
  const z = { label: 'C3', make: make('V'), measure, x: 40, y: 200, nx: -1, ny: 0, tickExtent: 6, w: 238, h: 441 };
  const along = placeAxisTitle({ ...z, taken: ticks });
  assert.equal(along.text, 'C3 [V]', 'whole');
  assert.equal(along.rotated, true, 'turned to run along its axis');
  assert.ok(along.box[0] >= 2 && along.box[2] <= 20, 'between the canvas edge and the tick labels');
  // A long title turned along it is shortened clear of what is in the way (the X tick labels).
  const long = placeAxisTitle({ ...z, label: 'DC link voltage after the precharge relay', taken: [...ticks, [4, 300, 30, 312]] });
  assert.equal(long.rotated, true);
  assert.ok(/^DC link voltage.*… \[V\]$/.test(long.text), long.text);
  assert.ok(long.box[3] <= 300, 'above the X tick label');
  // A title below the canvas is moved up into it, shortened clear of another title.
  const x = { label: 'abcdefghijklmnopqrstuvwxyz', make: make('A'), measure, x: 150, y: 190, nx: 0, ny: 1, tickExtent: 6, w: 483, h: 216 };
  const up = placeAxisTitle({ ...x, taken: [[230, 200, 290, 212]] });
  assert.equal(up.text, 'abcdefghijklmnopqrst… [A]');
  assert.equal(up.rotated, false);
  assert.ok(up.box[3] <= 214 && up.box[2] <= 226, 'inside, a few px clear of the other title');
  // No room anywhere (the tick labels fill the way in): left out.
  assert.equal(placeAxisTitle({ ...x, taken: [[0, 190, 483, 216]] }), null);
});

test('narrow: stacked labels as wide as a short pane stay in it and clear of each other', () => {
  const rect = { x: 0, y: 0, w: 240, h: 104 };
  const sizes = { C1: [222, 35], C2: [112, 22], C3: [222, 35] }; // wrapped labels: about the pane's width
  const label = (trace) => ({
    id: `scope-label-${trace}`, kind: 'scopelabel', pane: 0, trace, t: null, text: trace,
    at: { space: 'pane', pane: 0, x: 0.02, y: 0.04 }, stacked: true,
  });
  const size = (item) => ({ bounds: { w: sizes[item.trace][0], h: sizes[item.trace][1] } });
  // A legend across the pane: no room below it, and a further column would be past the right edge
  // (drawn back over the first one): from the top again, over the legend, at the right edge for
  // the first label, then in its column.
  const panes = new Map([[0, { rect, legend: { x: 10, y: 4, w: 226, h: 86 } }]]);
  const out = stackLabels(['C1', 'C2', 'C3'].map(label), panes, size);
  const boxes = out.map((item) => [item.at.x * rect.w, item.at.y * rect.h, ...sizes[item.trace]]);
  assert.deepEqual(boxes.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 100) / 100]), [[18, 4.16], [18, 42.16], [18, 67.16]]);
  for (const [x, y, w, h] of boxes) assert.ok(x + w <= rect.w && y + h <= rect.h, 'inside the pane');
});

test('narrow: short labels with no room below a legend across the pane go to its right edge', () => {
  // A 4 x 4 pane (1366 x 768): the legend's lines cut with "…" span the pane, and it is too short
  // for anything below them. The labels go over the legend at the right edge (its first line,
  // the time/div, is short), not at its top-left corner, where every line of it starts.
  const rect = { x: 8, y: 8, w: 319, h: 104.25 };
  const sizes = { C1: [19, 22], C3: [32, 22] };
  const label = (trace) => ({
    id: `scope-label-${trace}`, kind: 'scopelabel', pane: 0, trace, t: 0, text: trace,
    at: { space: 'pane', pane: 0, x: 0.02, y: 0.04 }, stacked: true,
  });
  const size = (item) => ({ bounds: { w: sizes[item.trace][0], h: sizes[item.trace][1] } });
  const panes = new Map([[0, { rect, legend: { x: 12, y: 12, w: 311, h: 86 } }]]);
  const out = stackLabels(['C1', 'C3'].map(label), panes, size);
  const boxes = out.map((item) => [rect.x + item.at.x * rect.w, rect.y + item.at.y * rect.h, ...sizes[item.trace]]);
  // Drawn inside the pane (describeIn keeps a label in it): flush with its right edge, one below
  // the other.
  const drawn = boxes.map(([x, y, w, h]) => [Math.min(x, rect.x + rect.w - w), y, w, h]);
  assert.deepEqual(drawn.map(([x, y]) => [Math.round(x), Math.round(y)]), [[308, 12], [295, 37]]);
});

test('narrow: a 3D axis title slides along its axis to a free spot in a small view', () => {
  const measure = (s) => 5 * chars(s);
  // The X axis of a small iso box (a 285 x 137 view): its title below the view; moved up into it,
  // it would sit on the tick labels under the box, so it slides along the axis to the left of them.
  const axis = { label: 'Motor phase U', make: (l) => `${l} [V]`, measure, x: 120, y: 118, nx: -0.5, ny: 0.866, tickExtent: 6, w: 285, h: 137 };
  const ticks = [[100, 118, 160, 137]];
  assert.equal(placeAxisTitle({ ...axis, taken: ticks }), null, 'not slid: no room');
  const slid = placeAxisTitle({ ...axis, taken: ticks, along: 30 });
  assert.equal(slid.text, 'Motor phase U [V]', 'whole');
  assert.ok(slid.box[0] >= 2 && slid.box[2] <= 100 - 4 && slid.box[3] <= 137 - 2, JSON.stringify(slid.box));
  assert.equal(slid.rotated, false);
});
