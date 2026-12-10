import { test, assert } from './harness.js';
import { buildLss } from './fixtures.js';
import { parseLss, decodeText } from '../js/lnb.js';
import {
  gridForMode, gridIndex, paneRects, parsePreset, reassignPanes, initialView,
  lssTimeWindow, headerVerticalFrame, niceStep, LAYOUT_PRESETS,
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
      C1: { useGrid: 'YT1', label: 'I_alpha', verScale: 7.5, verOffset: -2 },
      C2: { useGrid: 'YT4', verScale: 1 },
      F1: { useGrid: 'YT3' },
      C3: { view: false, useGrid: 'YT2' },
      C4: { useGrid: 'NotOnGrid' },
    },
  }));
  const lss = parseLss(text);
  lss.values['XStreamDSO.Acquisition.Horizontal.HorScale'] = 0.02;
  lss.values['XStreamDSO.Acquisition.Horizontal.HorOffset'] = -0.06;
  lss.values['XStreamDSO.Acquisition.Horizontal.HorOffsetOrigin'] = 5;
  const v = initialView(lss, ['C1', 'C2', 'C3', 'C4', 'F1', 'C9']);
  assert.deepEqual(v.grid, { rows: 2, cols: 2 });
  assert.deepEqual(v.paneOf, { C1: 0, C2: 3, C3: 1, C4: 0, F1: 2, C9: 0 });
  assert.deepEqual(v.visible, { C1: true, C2: true, C3: false, C4: false, F1: true, C9: true });
  assert.deepEqual(v.labels, { C1: 'I_alpha' });
  assert.deepEqual(v.channelFrame.C1, { center: 2, perDiv: 7.5 });
  assert.close(v.time.tStart, -0.04, 1e-12);
  assert.close(v.time.tEnd, 0.16, 1e-12);
  assert.equal(v.time.perDiv, 0.02);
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
