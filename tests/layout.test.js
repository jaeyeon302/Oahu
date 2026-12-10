import { test, assert } from './harness.js';
import { buildLss } from './fixtures.js';
import { parseLss, decodeText } from '../js/lnb.js';
import {
  gridForMode, gridIndex, paneForGrid, paneRects, parsePreset, reassignPanes, initialView,
  lssTimeWindow, headerVerticalFrame, niceStep, LAYOUT_PRESETS, copyFrame, horizontalDelay, timebaseView,
  zeroLevelMarkers, legendBox, LEGEND_CORNERS, LEGEND_FONT_RANGE, LEGEND_FONT_SIZE,
} from '../js/layout.js';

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
  for (const [perDiv, center] of [[0, 0], [-1, 0], [NaN, 0], [Infinity, 0], [1, NaN], [1, Infinity]]) {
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

test('layout: pane rectangles without a label row give the panes the full height', () => {
  const [a, b] = paneRects({ rows: 2, cols: 1 }, 808, 608, { gap: 8, labelHeight: 0 });
  assert.deepEqual([a.h, b.y, b.h], [292, 308, 292]);
});
