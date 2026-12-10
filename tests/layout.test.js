import { test, assert } from './harness.js';
import { buildLss } from './fixtures.js';
import { parseLss, decodeText } from '../js/lnb.js';
import {
  gridForMode, gridIndex, paneForGrid, paneRects, parsePreset, reassignPanes, choosePanes, wantedPanes,
  initialView, timePaneTraces,
  lssTimeWindow, headerVerticalFrame, niceStep, LAYOUT_PRESETS, copyFrame, horizontalDelay, timebaseView,
  zeroLevelMarkers, legendBox, legendLayout, LEGEND_CORNERS, LEGEND_FONT_RANGE, LEGEND_FONT_SIZE,
  LEGEND_ARRANGEMENTS, LEGEND_ARRANGEMENT, layoutChoice, legendLineRoom,
} from '../js/layout.js';

/** Panes in a new grid as scope.js setGrid puts them (before gatherOnTimePane): each trace to its
 * chosen pane (wantedPanes), then moved into the grid (reassignPanes). */
const restorePanes = (paneOf, chosen, paneCount) => reassignPanes(wantedPanes(paneOf, chosen), paneCount);
import { gatherOnTimePane, keepPaneKinds } from '../js/panes.js';

test('layout: MAUI grid modes (Quattro is 2x2, Quad is 4 stacked)', () => {
  assert.deepEqual(gridForMode('Quattro'), { rows: 2, cols: 2 });
  assert.deepEqual(gridForMode('Quad'), { rows: 4, cols: 1 });
  assert.deepEqual(gridForMode('Single'), { rows: 1, cols: 1 });
  assert.deepEqual(gridForMode('Octal'), { rows: 8, cols: 1 });
  assert.deepEqual(gridForMode('XYDual'), { rows: 2, cols: 1 });
  assert.deepEqual(gridForMode('Auto', 3), { rows: 3, cols: 1 });
  assert.deepEqual(gridForMode('SomethingNew', 0), { rows: 1, cols: 1 });
});

test('layout: UseGrid values and presets', () => {
  assert.equal(gridIndex('YT1'), 0);
  assert.equal(gridIndex('yt4'), 3);
  assert.equal(gridIndex('NotOnGrid'), -1);
  assert.equal(gridIndex(undefined), -1);
  for (const p of LAYOUT_PRESETS) assert.ok(parsePreset(p).rows >= 1);
  assert.deepEqual(parsePreset('4x2'), { rows: 4, cols: 2 });
  for (const p of ['1x2', '1x3', '1x4']) assert.ok(LAYOUT_PRESETS.includes(p), p); // side by side
  assert.deepEqual(parsePreset('1x4'), { rows: 1, cols: 4 });
  assert.throws(() => parsePreset('big'), /unknown layout/);
});

test('layout: pane rectangles tile the area in reading order', () => {
  const r = paneRects({ rows: 2, cols: 2 }, 808, 608, { gap: 8, labelHeight: 0 });
  assert.equal(r.length, 4);
  assert.deepEqual(r[0], { x: 8, y: 8, w: 392, h: 292 });
  assert.deepEqual(r[1], { x: 408, y: 8, w: 392, h: 292 });
  assert.deepEqual(r[2], { x: 8, y: 308, w: 392, h: 292 });
});

test('layout: traces whose pane disappears move to the last pane', () => {
  assert.deepEqual(reassignPanes({ C1: 0, C2: 3, F1: 7, X: -1 }, 2), { C1: 0, C2: 1, F1: 1, X: -1 });
});

test('layout: "Original" brings the notebook traces back to their own panes after a smaller grid', () => {
  const original = { C1: 0, C2: 0, C3: 0, C4: 1, F1: 2, F2: 3 };
  const collapsed = reassignPanes({ ...original, Zc1: 3 }, 1); // 1x1: all in pane 0
  assert.deepEqual(restorePanes(collapsed, original, 4), { C1: 0, C2: 0, C3: 0, C4: 1, F1: 2, F2: 3, Zc1: 0 });
  // A trace not in the chosen map keeps its pane, clamped to the grid as reassignPanes.
  assert.deepEqual(restorePanes({ C1: 1, Zc1: 5 }, { C1: 0 }, 4), { C1: 0, Zc1: 3 });
  assert.deepEqual(restorePanes({ C1: 1, X: -1 }, { C1: 3 }, 2), { C1: 1, X: -1 });
  // Chosen names no longer shown (a deleted zoom trace) are not added.
  assert.deepEqual(restorePanes({ C1: 0 }, { C1: 1, Zc9: 2 }, 4), { C1: 1 });
});

test('layout: a hand-made placement survives a layout round trip (chosen panes)', () => {
  // Quattro; the user dragged C4 to pane 3 (scope.js moveTrace sets its chosen pane).
  const chosen = { C1: 0, C2: 0, C3: 0, C4: 3, F1: 2 };
  const at4x4 = restorePanes({ C1: 0, C2: 0, C3: 0, C4: 3, F1: 2 }, chosen, 16);
  assert.deepEqual(at4x4, chosen);
  assert.deepEqual(restorePanes(at4x4, chosen, 4), chosen);            // back to Original: kept
  const at1x1 = restorePanes(at4x4, chosen, 1);
  assert.deepEqual(restorePanes(at1x1, chosen, 4), chosen);            // 1x1 and back: kept too
});

test('layout: the traces a pane shows as a time pane, also while a smaller layout sets it aside', () => {
  const names = ['C1', 'C2', 'F1', 'Zc1', 'X'];
  const on = { C1: true, C2: true, F1: true, Zc1: true, X: false };
  // Quattro: F1 dragged to pane 3, Zc1 made there; X (off) chosen there too.
  const chosen = { C1: 0, C2: 1, F1: 3, Zc1: 3, X: 3 };
  const quattro = { C1: 0, C2: 1, F1: 3, Zc1: 3, X: 3 };
  assert.deepEqual(timePaneTraces(names, on, quattro, chosen, 3, 4), ['F1', 'Zc1']);
  // 1x1: all in pane 0 (what it shows now); pane 3 is set aside and gets F1 and Zc1 back.
  const single = restorePanes(quattro, chosen, 1);
  assert.deepEqual(timePaneTraces(names, on, single, chosen, 0, 1), ['C1', 'C2', 'F1', 'Zc1']);
  assert.deepEqual(timePaneTraces(names, on, single, chosen, 3, 1), ['F1', 'Zc1']);
  assert.deepEqual(timePaneTraces(names, on, single, chosen, 1, 1), ['C2']);
  // ... and they are the ones Original puts there.
  const back = restorePanes(single, chosen, 4);
  assert.deepEqual(timePaneTraces(names, on, back, chosen, 3, 4), ['F1', 'Zc1']);
  // A trace with no chosen pane comes back to its pane now; a pane no trace is chosen for: none.
  assert.deepEqual(timePaneTraces(['C1', 'Zc2'], { C1: true, Zc2: true }, { C1: 0, Zc2: 5 }, { C1: 0 }, 5, 2), ['Zc2']);
  assert.deepEqual(timePaneTraces(names, on, single, chosen, 2, 1), []);
  // In the grid, the traces placed there, also in an XY or 3D pane (they show again with it as a time pane).
  assert.deepEqual(timePaneTraces(names, on, { ...quattro, C2: 3 }, chosen, 3, 4), ['C2', 'F1', 'Zc1']);
  // Prototype names are trace names like any other; a missing entry is not there.
  const odd = ['__proto__', 'constructor'];
  const map = (entries) => Object.fromEntries(entries);
  assert.deepEqual(timePaneTraces(odd, map([['__proto__', true], ['constructor', true]]),
    map([['__proto__', 0], ['constructor', 0]]), map([['__proto__', 2]]), 2, 1), ['__proto__']);
  assert.deepEqual(timePaneTraces(odd, {}, {}, {}, 0, 1), []);
});

test('layout: a session or preset changes the chosen panes only where it is more than a clamp', () => {
  const chosen = { C1: 0, C4: 1, F1: 2, F2: 3 };
  // A preset with a 1x1 layout (applyPreset: reassignPanes of the panes now): choices kept.
  assert.deepEqual(choosePanes(chosen, { C1: 0, C4: 0, F1: 0, F2: 0 }, 1), chosen);
  // A 2x1 layout: F1 and F2 in pane 1 is only the clamp; C4 already there.
  assert.deepEqual(choosePanes(chosen, { C1: 0, C4: 1, F1: 1, F2: 1 }, 2), chosen);
  // A session that put C4 in pane 3 and F2 in pane 0: those are new choices.
  assert.deepEqual(choosePanes(chosen, { C1: 0, C4: 3, F1: 2, F2: 0 }, 4), { C1: 0, C4: 3, F1: 2, F2: 0 });
  // In a 1x1 grid, C4 in pane 0 is the clamp; a trace not chosen yet (Zc1) gets its pane.
  assert.deepEqual(choosePanes(chosen, { C4: 0, Zc1: 0 }, 1), { ...chosen, Zc1: 0 });
  // -1 (not on a grid) is a choice.
  assert.deepEqual(choosePanes(chosen, { C1: -1 }, 4), { ...chosen, C1: -1 });
  assert.deepEqual(chosen, { C1: 0, C4: 1, F1: 2, F2: 3 }); // not modified
});

test('layout: chosen panes with an XY or 3D last pane (scope.js setGrid: wantedPanes, then gatherOnTimePane)', () => {
  const setGrid = (paneOf, chosen, kinds, count, aside) => {
    const wanted = wantedPanes(paneOf, chosen);
    return gatherOnTimePane(wanted, reassignPanes(wanted, count), keepPaneKinds(kinds, count, aside), count);
  };
  // Quattro, C1..C4 chosen in panes 0..3, pane 1 an XY pane. 2x1: C3 and C4 would land on the XY
  // pane, so they go to the last time pane (0); C2 stays on its XY pane (hidden there, as before).
  const chosen = { C1: 0, C2: 1, C3: 2, C4: 3 };
  const aside = {};
  const two = setGrid(chosen, chosen, { 1: { kind: 'xy', x: 'C1', y: 'C2' } }, 2, aside);
  assert.deepEqual(two.paneOf, { C1: 0, C2: 1, C3: 0, C4: 0 });
  assert.equal(two.paneKind[1].kind, 'xy');
  // Back to four panes: every trace to its chosen pane again, not left on pane 0.
  const four = setGrid(two.paneOf, chosen, two.paneKind, 4, aside);
  assert.deepEqual(four.paneOf, chosen);
  assert.equal(four.paneKind[1].kind, 'xy');
  // A 1x1 layout with that XY pane gone: one time pane, everything on it; and back.
  const one = setGrid(four.paneOf, chosen, four.paneKind, 1, aside);
  assert.deepEqual(one.paneOf, { C1: 0, C2: 0, C3: 0, C4: 0 });
  assert.deepEqual(setGrid(one.paneOf, chosen, one.paneKind, 4, aside).paneOf, chosen);
});

test('layout: chosen panes keep a trace named __proto__ (wantedPanes, restorePanes, choosePanes)', () => {
  const map = (entries) => Object.fromEntries(entries);
  const now = map([['C1', 0], ['__proto__', 0]]);
  const chosen = map([['__proto__', 3]]);
  const wanted = wantedPanes(now, chosen);
  assert.ok(Object.hasOwn(wanted, '__proto__'));
  assert.equal(wanted.__proto__, 3); // an own key: no prototype
  assert.deepEqual(Object.entries(restorePanes(now, chosen, 2)), [['C1', 0], ['__proto__', 1]]);
  const next = choosePanes(map([['C1', 0]]), map([['__proto__', 2]]), 4);
  assert.deepEqual(Object.entries(next), [['C1', 0], ['__proto__', 2]]);
  assert.ok(Object.getPrototypeOf(next) === Object.prototype);
});

test('layout: GridMode Auto puts each grid in use on its own pane, in YT order, even with gaps', () => {
  const auto = (traces) => initialView({ gridMode: 'Auto', values: {}, traces }, Object.keys(traces));
  let v = auto({ C1: { useGrid: 'YT2', view: true }, C2: { useGrid: 'YT3', view: true } });
  assert.deepEqual(v.grid, { rows: 2, cols: 1 });
  assert.deepEqual(v.paneOf, { C1: 0, C2: 1 });
  // A hidden trace on a grid no visible trace uses goes where that grid would be.
  v = auto({ C1: { useGrid: 'YT1', view: false }, C2: { useGrid: 'YT2', view: true }, C3: { useGrid: 'YT4', view: true } });
  assert.deepEqual(v.grid, { rows: 2, cols: 1 });
  assert.deepEqual(v.paneOf, { C1: 0, C2: 0, C3: 1 });
  // Unknown modes (and a bare "XY") follow the same rule; more than 8 grids share the last pane.
  const many = Object.fromEntries([...Array(10).keys()].map((i) => [`F${i + 1}`, { useGrid: `YT${i + 1}`, view: true }]));
  v = initialView({ gridMode: 'XY', values: {}, traces: many }, Object.keys(many));
  assert.deepEqual(v.grid, { rows: 8, cols: 1 });
  assert.deepEqual(Object.values(v.paneOf), [0, 1, 2, 3, 4, 5, 6, 7, 7, 7]);
  // Named modes keep the YT number as the pane.
  v = initialView({ gridMode: 'Quad', values: {}, traces: { C1: { useGrid: 'YT2', view: true } } }, ['C1']);
  assert.deepEqual(v.paneOf, { C1: 1 });
});

test('layout: initial view from Setup.lss (grid, panes, visibility, labels, channel frames, time)', () => {
  const text = decodeText(buildLss({
    gridMode: 'Quattro',
    traces: {
      C1: { useGrid: 'YT1', label: 'I_u', verScale: 5, verOffset: -2 },
      C2: { useGrid: 'YT4', verScale: 1 },
      F1: { useGrid: 'YT3' },
      C3: { view: false, useGrid: 'YT2' },
      C4: { useGrid: 'NotOnGrid' },
    },
  }));
  const lss = parseLss(text);
  lss.values['XStreamDSO.Acquisition.Horizontal.HorScale'] = 0.01;
  lss.values['XStreamDSO.Acquisition.Horizontal.HorOffset'] = -0.03;
  lss.values['XStreamDSO.Acquisition.Horizontal.HorOffsetOrigin'] = 5;
  const v = initialView(lss, ['C1', 'C2', 'C3', 'C4', 'F1', 'C9']);
  assert.deepEqual(v.grid, { rows: 2, cols: 2 });
  assert.deepEqual(v.paneOf, { C1: 0, C2: 3, C3: 1, C4: 0, F1: 2, C9: 0 });
  assert.deepEqual(v.visible, { C1: true, C2: true, C3: false, C4: false, F1: true, C9: true });
  assert.deepEqual(v.labels, { C1: 'I_u' });
  assert.deepEqual(v.channelFrame.C1, { center: 2, perDiv: 5 });
  assert.close(v.time.tStart, -0.02, 1e-12);
  assert.close(v.time.tEnd, 0.08, 1e-12);
  assert.equal(v.time.perDiv, 0.01);
});

test('layout: Twelve is 4 rows x 3 columns and MAUI numbers its grids column by column', () => {
  assert.deepEqual(gridForMode('Twelve'), { rows: 4, cols: 3 });
  const g = { rows: 4, cols: 3 };
  // YT1..YT12 (zero-based 0..11) -> reading-order panes.
  assert.deepEqual([...Array(12).keys()].map((i) => paneForGrid('Twelve', g, i)), [0, 3, 6, 9, 1, 4, 7, 10, 2, 5, 8, 11]);
  assert.equal(paneForGrid('Twelve', g, -1), -1);
  assert.equal(paneForGrid('Quattro', { rows: 2, cols: 2 }, 1), 1); // other modes keep reading order
  const text = decodeText(buildLss({
    gridMode: 'Twelve',
    traces: {
      C1: { useGrid: 'YT1' }, C2: { useGrid: 'YT2' }, C3: { useGrid: 'YT4' },
      C4: { useGrid: 'YT5' }, F1: { useGrid: 'YT9' }, F2: { useGrid: 'YT12' },
    },
  }));
  const v = initialView(parseLss(text), ['C1', 'C2', 'C3', 'C4', 'F1', 'F2']);
  assert.deepEqual(v.grid, { rows: 4, cols: 3 });
  assert.deepEqual(v.paneOf, { C1: 0, C2: 3, C3: 9, C4: 1, F1: 2, F2: 11 });
});

test('layout: initial view without Setup.lss shows every trace on one pane', () => {
  const v = initialView(null, ['C1', 'TP01']);
  assert.deepEqual(v.grid, { rows: 1, cols: 1 });
  assert.deepEqual(v.visible, { C1: true, TP01: true });
  assert.equal(v.time, null);
});

test('layout: time window and vertical frames', () => {
  assert.equal(lssTimeWindow({}), null);
  const f = headerVerticalFrame({ gain: 0.01, offset: -180, header: { MAX_VALUE: 18000, MIN_VALUE: -18000 } });
  assert.close(f.center, 180, 1e-9);
  assert.close(f.perDiv, 45, 1e-9);
  assert.equal(headerVerticalFrame({ gain: 1, offset: 0, header: {} }), null);
  assert.equal(niceStep(0.37), 0.5);
  assert.equal(niceStep(3), 5);
  assert.equal(niceStep(120), 200);
});

test('layout: dropping a trace box on another copies the scale and center', () => {
  const frames = { C1: { center: -4.5, perDiv: 2, extra: 1 }, F1: { center: 0, perDiv: 15 } };
  // The numbers are copied even when the units differ (V onto A); a new object, nothing else.
  assert.deepEqual(copyFrame(frames, 'C1', 'F1'), { center: -4.5, perDiv: 2 });
  assert.ok(copyFrame(frames, 'C1', 'F1') !== frames.C1);
  assert.deepEqual(copyFrame(frames, 'C1', 'C3'), { center: -4.5, perDiv: 2 }); // target not loaded yet
  assert.equal(copyFrame(frames, 'C1', 'C1'), null);                             // dropped on itself
  // A channel not loaded yet has the Setup.lss frame; other traces without a frame give nothing.
  assert.deepEqual(copyFrame(frames, 'C2', 'F1', { C2: { center: 0, perDiv: 7.5 } }), { center: 0, perDiv: 7.5 });
  assert.equal(copyFrame(frames, 'F2', 'F1'), null);
  assert.equal(copyFrame({ F2: { center: 0, perDiv: 0 } }, 'F2', 'F1'), null);
  assert.equal(copyFrame(frames, 'toString', 'F1'), null);
});

test('layout: Timebase delay of a shown window (inverse of the Setup.lss window) and the editor window', () => {
  for (const [scale, origin, offset] of [[0.02, 5, -0.04], [0.01, 5, 0], [1e-6, 2, 3e-7], [0.5, 9, -1.25]]) {
    const values = {
      'XStreamDSO.Acquisition.Horizontal.HorScale': scale,
      'XStreamDSO.Acquisition.Horizontal.HorOffsetOrigin': origin,
      'XStreamDSO.Acquisition.Horizontal.HorOffset': offset,
    };
    const w = lssTimeWindow(values);
    assert.close(horizontalDelay(w, origin), offset, Math.abs(scale) * 1e-9 + 1e-15, `${scale} ${origin}`);
  }
  // Rounding of the window ends is not a delay.
  assert.equal(horizontalDelay({ tStart: -0.1 + 1e-17, tEnd: 0.1 }), 0);
  assert.equal(horizontalDelay({ tStart: 0.3, tEnd: 0.5 }), -0.4);   // mid 0.4, origin 5
  assert.ok(Number.isNaN(horizontalDelay(null)));
  assert.ok(Number.isNaN(horizontalDelay({ tStart: 1, tEnd: 1 })));
  // The Timebase editor: 10 divisions around the center time.
  const z = timebaseView(0.005, 0.03);
  assert.close(z.tStart, 0.005, 1e-15);
  assert.close(z.tEnd, 0.055, 1e-15);
  assert.deepEqual(timebaseView(2, -1), { tStart: -11, tEnd: 9 });
  for (const [perDiv, center] of [[0, 0], [-1, 0], [NaN, 0], [Infinity, 0], [1, NaN], [1, Infinity], [1e-15, 12445]]) {
    assert.equal(timebaseView(perDiv, center), null, `${perDiv} ${center}`);
  }
  const v = timebaseView(0.01, 0.03);
  assert.close((v.tEnd - v.tStart) / 10, 0.01, 1e-15);
  assert.close(horizontalDelay(v), -0.03, 1e-15);
});

test('layout: zero-level markers use the trace mapping, clamp to the edges and share rows when close', () => {
  const rect = { x: 10, y: 20, w: 400, h: 320 }; // 40 px per division
  const m = zeroLevelMarkers(rect, [
    { name: 'C1', center: 0, perDiv: 5 },          // 0 in the middle: y = 180
    { name: 'C2', center: 10, perDiv: 5 },         // 0 two divisions below the middle: y = 260
    { name: 'C3', center: 0.5, perDiv: 5 },        // 0.1 division below C1: 4 px, same row of names
    { name: 'F1', center: -100, perDiv: 5 },       // 0 is 20 divisions above the middle: arrow up
    { name: 'F2', center: 100, perDiv: 5 },        // arrow down
    { name: 'F3', center: 0, perDiv: 0 },          // no valid frame: no marker
    { name: 'F4', center: NaN, perDiv: 1 },
  ]);
  assert.deepEqual(m, [
    { name: 'F1', y: 20, dir: 'up', slot: 0 },
    { name: 'C1', y: 180, dir: 'level', slot: 0 },
    { name: 'C3', y: 184, dir: 'level', slot: 1 },
    { name: 'C2', y: 260, dir: 'level', slot: 0 },
    { name: 'F2', y: 340, dir: 'down', slot: 0 },
  ]);
  // Same level: the drawing order is kept and the names follow each other.
  const same = zeroLevelMarkers(rect, [{ name: 'C1', center: 1, perDiv: 2 }, { name: 'C2', center: 1, perDiv: 2 }, { name: 'C4', center: 1, perDiv: 2 }]);
  assert.deepEqual(same.map((x) => [x.name, x.slot]), [['C1', 0], ['C2', 1], ['C4', 2]]);
  // On the edge itself the level is still inside the pane.
  assert.equal(zeroLevelMarkers(rect, [{ name: 'C1', center: -20, perDiv: 5 }])[0].dir, 'level');
  assert.deepEqual(zeroLevelMarkers(rect, []), []);
});

test('layout: pane legend box in each corner, cut to the pane', () => {
  const rect = { x: 10, y: 20, w: 400, h: 200 };
  const widths = [60, 90, 75];                    // "20 ms/div", "$i_a$ 7.5 A/div", "C2 5 V/div"
  const o = { lineHeight: 16, pad: 3, inset: 4, ellipsisWidth: 10 };
  const at = (corner) => {
    const b = legendBox(rect, widths, { ...o, corner });
    return [b.x, b.y, b.w, b.h];
  };
  assert.deepEqual(LEGEND_CORNERS, ['tl', 'tr', 'bl', 'br']);
  assert.deepEqual([LEGEND_FONT_RANGE, LEGEND_FONT_SIZE], [{ min: 8, max: 24 }, 12]);
  // 4 px from the pane's edges, 3 px around the text, as wide as the widest line.
  assert.deepEqual(at('tr'), [310, 24, 96, 54]);
  assert.deepEqual(at('tl'), [14, 24, 96, 54]);
  assert.deepEqual(at('bl'), [14, 162, 96, 54]);
  assert.deepEqual(at('br'), [310, 162, 96, 54]);
  assert.deepEqual(at(undefined), at('tr'));      // default: top right
  assert.deepEqual(at('middle'), at('tr'));
  assert.deepEqual(legendBox(rect, widths, o), { x: 310, y: 24, w: 96, h: 54, lines: 3, more: false, textWidth: 90 });
  // A narrow pane: the text is cut to the room there is (the caller ends the lines with "…").
  const narrow = legendBox({ ...rect, w: 60 }, widths, o);
  assert.deepEqual([narrow.x, narrow.w, narrow.textWidth], [14, 52, 46]);
  // A short pane: the lines that fit, then a line "…".
  assert.deepEqual(legendBox({ ...rect, h: 62 }, widths, o).more, false); // exactly three lines
  const short = legendBox({ ...rect, h: 50 }, widths, o);
  assert.deepEqual([short.lines, short.more, short.h, short.textWidth], [1, true, 38, 60]);
  const tiny = legendBox({ ...rect, h: 20 }, widths, o);
  assert.deepEqual([tiny.lines, tiny.more, tiny.h, tiny.textWidth], [0, true, 22, 10]);
  // Whole pixels for crisp edges; nothing to show without lines.
  const frac = legendBox({ x: 10.4, y: 20.6, w: 400, h: 200 }, widths, { ...o, corner: 'tl' });
  assert.deepEqual([frac.x, frac.y], [14, 25]);
  assert.equal(legendBox(rect, [], o), null);
});

test('layout: legend arrangements 1 x N, 2 x N/2 and N x 1 for 1 to 9 items, row by row', () => {
  assert.deepEqual([LEGEND_ARRANGEMENTS, LEGEND_ARRANGEMENT], [['1xN', '2xN', 'Nx1'], 'Nx1']);
  const rect = { x: 0, y: 0, w: 2000, h: 1000 };    // room for every table
  const o = { lineHeight: 16, pad: 3, inset: 4, gap: 12, ellipsisWidth: 10 };
  for (let n = 1; n <= 9; n++) {
    const widths = Array.from({ length: n }, (_, i) => 40 + 7 * i); // all different
    for (const [arrangement, rows, cols] of [['1xN', 1, n], ['2xN', Math.min(2, n), Math.ceil(n / 2)], ['Nx1', n, 1]]) {
      const l = legendLayout(rect, widths, { ...o, arrangement });
      const what = `${arrangement} n=${n}`;
      assert.deepEqual([l.rows, l.cols, l.lines, l.more], [rows, cols, n, false], what);
      // Row by row: item i in row floor(i / C), column i % C; a column as wide as its widest item.
      const colWidths = Array.from({ length: cols }, (_, c) => Math.max(...widths.filter((_, i) => i % cols === c)));
      assert.deepEqual(l.colWidths, colWidths, what);
      const textWidth = colWidths.reduce((a, b) => a + b, 0) + 12 * (cols - 1);
      assert.deepEqual([l.textWidth, l.w, l.h], [textWidth, textWidth + 6, rows * 16 + 6], what);
      assert.deepEqual([l.x, l.y], [2000 - 4 - l.w, 4], what); // default corner: top right
      l.cells.forEach((cell, i) => {
        const c = i % cols;
        const left = l.x + 3 + colWidths.slice(0, c).reduce((a, b) => a + b + 12, 0);
        assert.deepEqual(cell, { item: i, x: left, y: 4 + 3 + Math.floor(i / cols) * 16, w: colWidths[c] }, `${what} cell ${i}`);
      });
    }
  }
  // N x 1 is the one-column box of before; an unknown arrangement is N x 1.
  const widths = [60, 90, 75];
  const one = legendLayout(rect, widths, { ...o, arrangement: 'Nx1' });
  assert.deepEqual([one.x, one.y, one.w, one.h], [1900, 4, 96, 54]);
  assert.deepEqual(legendLayout(rect, widths, { ...o, arrangement: 'diagonal' }), one);
  assert.deepEqual(legendLayout(rect, widths, o), one);
  assert.equal(legendLayout(rect, [], o), null);
  // 2 x N/2 with five items: 3 + 2.
  const five = legendLayout(rect, [50, 20, 30, 70, 10], { ...o, arrangement: '2xN' });
  assert.deepEqual([five.rows, five.cols, five.colWidths], [2, 3, [70, 20, 30]]);
  assert.deepEqual(five.cells.map((c) => [c.item, (c.y - 7) / 16]), [[0, 0], [1, 0], [2, 0], [3, 1], [4, 1]]);
});

test('layout: legend arrangement in each corner, inside the pane', () => {
  const rect = { x: 10, y: 20, w: 400, h: 200 };
  const widths = [60, 90, 75, 40];                // 1 x N: 60 + 90 + 75 + 40 + 3 gaps of 12 = 301
  const o = { lineHeight: 16, pad: 3, inset: 4, gap: 12, arrangement: '1xN' };
  const at = (corner) => {
    const b = legendLayout(rect, widths, { ...o, corner });
    return [b.x, b.y, b.w, b.h, b.cells[0].x, b.cells[0].y];
  };
  assert.deepEqual(at('tr'), [99, 24, 307, 22, 102, 27]);
  assert.deepEqual(at('tl'), [14, 24, 307, 22, 17, 27]);
  assert.deepEqual(at('bl'), [14, 194, 307, 22, 17, 197]);
  assert.deepEqual(at('br'), [99, 194, 307, 22, 102, 197]);
  assert.deepEqual(at('middle'), at('tr'));
  const two = legendLayout(rect, widths, { ...o, arrangement: '2xN', corner: 'bl' });
  assert.deepEqual([two.x, two.y, two.w, two.h, two.rows, two.cols], [14, 178, 183, 38, 2, 2]); // 75|40 + 12 + 90 + 6
  // Whole pixels for crisp edges.
  const frac = legendLayout({ x: 10.4, y: 20.6, w: 400, h: 200 }, widths, { ...o, corner: 'tl' });
  assert.deepEqual([frac.x, frac.y], [14, 25]);
});

test('layout: a legend too wide for its pane wraps to more rows; one item wider is cut', () => {
  const widths = [60, 90, 75, 40, 50];
  const o = { lineHeight: 16, pad: 3, inset: 4, gap: 12, arrangement: '1xN' };
  const room = (w) => ({ x: 0, y: 0, w, h: 400 });
  // One row needs 60 + 90 + 75 + 40 + 50 + 4 x 12 = 363 px of text (+ 14 for pad and inset).
  assert.deepEqual([legendLayout(room(377), widths, o).rows, legendLayout(room(377), widths, o).cols], [1, 5]);
  // 2 rows (3 columns: 60|40, 90|50, 75): 60 + 90 + 75 + 24 = 249.
  const two = legendLayout(room(376), widths, o);
  assert.deepEqual([two.rows, two.cols, two.textWidth], [2, 3, 249]);
  assert.ok(two.w <= 376 - 8);
  // 3 rows (2 columns: 60|75|50, 90|40): 75 + 90 + 12 = 177; reading order is kept.
  const three = legendLayout(room(200), widths, o);
  assert.deepEqual([three.rows, three.cols, three.textWidth], [3, 2, 177]);
  assert.deepEqual(three.cells.map((c) => c.item), [0, 1, 2, 3, 4]);
  assert.deepEqual(three.cells.map((c) => (c.y - 7) / 16), [0, 0, 1, 1, 2]);
  // 2 x N/2 wraps the same way; it never gets fewer rows than asked for.
  assert.deepEqual([legendLayout(room(200), widths, { ...o, arrangement: '2xN' }).rows], [3]);
  assert.deepEqual([legendLayout(room(377), widths, { ...o, arrangement: '2xN' }).rows], [2]);
  // Down to one column, cut to the pane's width (the caller ends the lines with "…").
  const one = legendLayout(room(100), widths, o);
  assert.deepEqual([one.rows, one.cols, one.textWidth, one.w, one.x], [5, 1, 86, 92, 4]);
  const narrow = legendLayout(room(60), widths, o);
  assert.deepEqual([narrow.cols, narrow.textWidth, narrow.cells[1].w], [1, 46, 46]);
  // Fits exactly: no wrap.
  assert.equal(legendLayout(room(363 + 14), widths, o).cols, 5);
});

test('layout: a legend too tall for its pane ends with a "…" cell', () => {
  const widths = [60, 90, 75, 40, 50, 30, 20];
  const o = { lineHeight: 16, pad: 3, inset: 4, gap: 12, ellipsisWidth: 10 };
  // Room for 2 rows (2 x 16 + 14 = 46 px).
  const rect = { x: 0, y: 0, w: 1000, h: 46 };
  const col = legendLayout(rect, widths, { ...o, arrangement: 'Nx1' });
  assert.deepEqual([col.rows, col.cols, col.lines, col.more, col.h], [2, 1, 1, true, 38]);
  assert.deepEqual(col.cells.map((c) => c.item), [0, -1]);
  // 2 x N/2: 4 columns x 2 rows = 8 cells for 7 items: all fit.
  const two = legendLayout(rect, widths, { ...o, arrangement: '2xN' });
  assert.deepEqual([two.rows, two.cols, two.lines, two.more], [2, 4, 7, false]);
  // Narrower: 2 rows of 4 do not fit the width (301 px), 3 rows of 3 do not fit the height: the
  // last cell shown (row 2, column 3) is "…".
  const tight = legendLayout({ ...rect, w: 270 }, widths, { ...o, arrangement: '2xN' });
  assert.deepEqual([tight.rows, tight.cols, tight.lines, tight.more], [2, 3, 5, true]);
  assert.deepEqual(tight.cells.map((c) => c.item), [0, 1, 2, 3, 4, -1]);
  assert.deepEqual(tight.colWidths, [60, 90, 75]);
  assert.ok(tight.w <= 270 - 8 && tight.h <= 46 - 8);
  // Narrower still: 3 columns with the "…" need 249 px: 2 columns of 3 items and "…".
  const tighter = legendLayout({ ...rect, w: 260 }, widths, { ...o, arrangement: '2xN' });
  assert.deepEqual([tighter.rows, tighter.cols, tighter.lines, tighter.more, tighter.colWidths], [2, 2, 3, true, [75, 90]]);
  // Only one row of room: the whole table needs 2 columns to fit the width (3 need 249 px), so
  // the one row shows the first item and "…". The columns are chosen before the height cut, so a
  // larger font never shows more items than a smaller one.
  const flat = legendLayout({ x: 0, y: 0, w: 260, h: 30 }, widths, { ...o, arrangement: '1xN' });
  assert.deepEqual([flat.rows, flat.cols, flat.lines, flat.more, flat.h], [1, 2, 1, true, 22]);
  assert.deepEqual(flat.cells.map((c) => c.item), [0, -1]);
  // No room at all: just the "…" cell.
  const tiny = legendLayout({ x: 0, y: 0, w: 1000, h: 20 }, widths, { ...o, arrangement: 'Nx1' });
  assert.deepEqual([tiny.lines, tiny.more, tiny.h, tiny.textWidth], [0, true, 22, 10]);
});

test('layout: pane rectangles without a label row give the panes the full height', () => {
  const [a, b] = paneRects({ rows: 2, cols: 1 }, 808, 608, { gap: 8, labelHeight: 0 });
  assert.deepEqual([a.h, b.y, b.h], [292, 308, 292]);
});

test('layout: a larger legend font never shows more items than a smaller one', () => {
  // Invented item widths per px of font size (time/div first, then six traces).
  const perPx = [5, 6, 7, 6, 5, 7, 6];
  for (const [w, h] of [[280, 111.25], [295, 117.5], [231.5, 87.25], [180, 60], [320, 70], [140, 120], [400, 45]]) {
    const rect = { x: 0, y: 0, w, h };
    for (const arrangement of ['1xN', '2xN', 'Nx1']) {
      let before = Infinity;
      for (let size = 8; size <= 24; size++) {
        const l = legendLayout(rect, perPx.map((k) => k * size), {
          arrangement, lineHeight: (size * 4) / 3, gap: size, ellipsisWidth: size,
        });
        const shown = l ? l.lines : 0;
        assert.ok(shown <= before, `${w}x${h} ${arrangement}: font ${size} shows ${shown} items, font ${size - 1} showed ${before}`);
        before = shown;
      }
    }
  }
});

test('layout: the Layout menu follows the grid a preset or session set', () => {
  const quattro = { rows: 2, cols: 2 };
  // The scope's own grid is "original", unless the menu already names the same grid.
  assert.equal(layoutChoice(quattro, quattro, '4x1'), 'original');
  assert.equal(layoutChoice(quattro, quattro, 'original'), 'original');
  assert.equal(layoutChoice(quattro, quattro, '2x2'), '2x2');
  // Another grid: its preset name, also when "original" was shown before.
  assert.equal(layoutChoice({ rows: 4, cols: 1 }, quattro, 'original'), '4x1');
  assert.equal(layoutChoice({ rows: 4, cols: 1 }, quattro, '2x2'), '4x1');
  // A session grid that no preset has keeps its "RxC" name (main.js adds an entry for it).
  assert.equal(layoutChoice({ rows: 3, cols: 3 }, quattro, 'original'), '3x3');
  assert.equal(layoutChoice({ rows: 1, cols: 1 }, null, ''), '1x1');
});

test('layout: a legend line too long cuts the signal name, never the per-div value', () => {
  assert.deepEqual(legendLineRoom(80, 40, 200), { name: 80, value: 40 });   // fits
  assert.deepEqual(legendLineRoom(300, 40, 200), { name: 160, value: 40 }); // name cut to the rest
  assert.deepEqual(legendLineRoom(300, 40, 40), { name: 0, value: 40 });
  assert.deepEqual(legendLineRoom(300, 40, 30), { name: 0, value: 30 });    // only then the value
  assert.deepEqual(legendLineRoom(10, 40, -5), { name: 0, value: 0 });
});
