import { test, assert } from './harness.js';
import { parseNumber, parseTime, parseQuantity, formatNumber, formatSINumber, popoverPlacement, popoverEdge,
  popoverKept, fieldValue, idList, focusLeaveAction, submitForm, perDivWithin, givesWindow } from '../js/trace-editor.js';

test('trace editor: numbers with SI prefixes', () => {
  assert.equal(parseNumber('0.5'), 0.5);
  assert.equal(parseNumber('-9.9'), -9.9);
  assert.equal(parseNumber(' 7.5 '), 7.5);
  assert.close(parseNumber('500m'), 0.5, 1e-15);
  assert.close(parseNumber('2.5k'), 2500, 1e-12);
  assert.close(parseNumber('2.5 k'), 2500, 1e-12);
  assert.close(parseNumber('10u'), 1e-5, 1e-15);
  assert.close(parseNumber('10µ'), 1e-5, 1e-15);
  assert.close(parseNumber('3M'), 3e6, 1e-12);       // M is mega
  assert.close(parseNumber('3m'), 3e-3, 1e-15);      // m is milli
  assert.close(parseNumber('1e-3'), 1e-3, 1e-15);
  assert.close(parseNumber('1E3'), 1000, 1e-12);
  assert.close(parseNumber('.25'), 0.25, 1e-15);
  assert.ok(Number.isNaN(parseNumber('')));
  assert.ok(Number.isNaN(parseNumber('abc')));
  assert.ok(Number.isNaN(parseNumber('1.2.3')));
  assert.ok(Number.isNaN(parseNumber('5 V')));
});

test('trace editor: display of numbers in the fields', () => {
  assert.equal(formatNumber(0.1 + 0.2), '0.3');
  assert.equal(formatNumber(7.5), '7.5');
  assert.equal(formatNumber(-180), '-180');
  assert.equal(formatNumber(NaN), '');
});

test('timebase editor: times with SI prefixes, with or without the unit, and back', () => {
  assert.close(parseTime('20m'), 0.02, 1e-15);
  assert.close(parseTime('20ms'), 0.02, 1e-15);
  assert.close(parseTime('500 us'), 5e-4, 1e-15);
  assert.close(parseTime('1e-3 s'), 1e-3, 1e-15);
  assert.close(parseTime('-1.5u'), -1.5e-6, 1e-18);
  assert.equal(parseTime('0'), 0);
  assert.equal(parseTime('2 s'), 2);
  assert.ok(Number.isNaN(parseTime('')));
  assert.ok(Number.isNaN(parseTime('s')));
  assert.ok(Number.isNaN(parseTime('5 V')));
  const cases = [[0.02, '20m'], [0.005, '5m'], [-0.03, '-30m'], [2e-7, '200n'], [1, '1'], [0, '0'],
    [1500, '1.5k'], [0.1 + 0.2, '300m'], [2.5e-13, '0.25p'], [NaN, '']];
  for (const [v, want] of cases) assert.equal(formatSINumber(v), want, String(v));
  for (const v of [0.02, -0.03, 2e-7, 1.234567e-5, 1500, 7.5]) assert.close(parseTime(formatSINumber(v)), v, Math.abs(v) * 1e-5);
});

test('trace editor: a window in Hz (an FFT): SI prefixes, with or without the unit in any case, and back', () => {
  assert.close(parseQuantity('5k', 'Hz'), 5000, 1e-12);
  assert.close(parseQuantity('5 kHz', 'Hz'), 5000, 1e-12);
  assert.close(parseQuantity('5kHz', 'Hz'), 5000, 1e-12);
  assert.close(parseQuantity('2.5 MHz', 'Hz'), 2.5e6, 1e-12);   // M is mega
  assert.close(parseQuantity('20 mHz', 'Hz'), 0.02, 1e-15);     // m is milli
  assert.close(parseQuantity('500 hz', 'Hz'), 500, 1e-12);
  assert.close(parseQuantity('-1.5e3 HZ', 'Hz'), -1500, 1e-12);
  assert.close(parseQuantity('3 V', 'V'), 3, 1e-15);
  assert.close(parseQuantity('3', ''), 3, 1e-15);
  assert.close(parseQuantity('4 a.u', 'a.u'), 4, 1e-15, 'a unit with a regex character');
  for (const bad of ['', 'Hz', '5 Hz Hz', '5 s', 'abc']) assert.ok(Number.isNaN(parseQuantity(bad, 'Hz')), bad);
  assert.close(parseQuantity(formatSINumber(5000), 'Hz'), 5000, 1e-12);
  assert.close(parseQuantity(formatSINumber(25000), 'Hz'), 25000, 1e-12);
});

test('timebase editor: a time/div past the zoom-out limit is refused; the limit as shown (rounded) is the limit', () => {
  assert.equal(perDivWithin(0.5, 2), 0.5);
  assert.equal(perDivWithin(2, 2), 2);
  assert.equal(perDivWithin(0.5), 0.5, 'no limit known');
  assert.equal(perDivWithin(5, Infinity), 5);
  assert.equal(perDivWithin(1.24, 1.2356), 1.2356, '"1.24 s/div" as shown: the limit itself');
  assert.ok(Number.isNaN(perDivWithin(1.3, 1.2356)));
  assert.ok(Number.isNaN(perDivWithin(1e9, 2)));
});

test('popovers: placed above or below the anchor, beside it when neither fits', () => {
  const view = { width: 1000, height: 800 };
  const size = { w: 220, h: 335 };
  const rect = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h });
  // A short legend low in the view: above it; asked for below, also above when below has no room.
  assert.deepEqual(popoverPlacement(rect(100, 600, 130, 22), size, view), { left: 100, top: 259, side: 'above' });
  assert.deepEqual(popoverPlacement(rect(100, 600, 130, 22), size, view, 'below'), { left: 100, top: 259, side: 'above' });
  // A legend at the top: below it (no room above), and below a taller one after a new arrangement.
  assert.deepEqual(popoverPlacement(rect(37, 145, 131, 22), size, view, 'below'), { left: 37, top: 173, side: 'below' });
  assert.deepEqual(popoverPlacement(rect(37, 145, 131, 102), size, view, 'below'), { left: 37, top: 253, side: 'below' });
  // Kept inside the view on the right.
  assert.deepEqual(popoverPlacement(rect(900, 600, 90, 22), size, view), { left: 776, top: 259, side: 'above' });
  // Neither above nor below fits (a tall legend): right of it, else left of it.
  assert.deepEqual(popoverPlacement(rect(37, 145, 131, 400), size, view, 'below'), { left: 174, top: 145, side: 'right' });
  assert.deepEqual(popoverPlacement(rect(700, 145, 280, 600), size, view), { left: 474, top: 145, side: 'left' });
  assert.deepEqual(popoverPlacement(rect(700, 300, 280, 300), size, view), { left: 474, top: 300, side: 'left' });
  // No room anywhere: as low as the view allows, never above its top.
  assert.deepEqual(popoverPlacement(rect(10, 100, 980, 600), size, view), { left: 10, top: 461, side: 'over' });
  assert.deepEqual(popoverPlacement(rect(10, 100, 980, 600), size, { width: 1000, height: 300 }), { left: 10, top: 4, side: 'over' });
  // A button at the right end of a toolbar (Display ▾): below it, right edges aligned, kept inside.
  assert.deepEqual(popoverPlacement(rect(900, 40, 70, 24), size, view, 'below', { align: 'end' }), { left: 750, top: 70, side: 'below' });
  assert.deepEqual(popoverPlacement(rect(20, 40, 70, 24), size, view, 'below', { align: 'end' }), { left: 4, top: 70, side: 'below' });
  assert.deepEqual(popoverPlacement(rect(900, 40, 70, 24), size, view, 'below'), { left: 776, top: 70, side: 'below' }, 'start: left edges');
});

test('popovers: one that scrolls inside (the Pane types map) opens on its side of the button, not over the toolbar', () => {
  // "Pane types…" at the top right of a 1440 x 900 window; the map of six 3D panes is taller than
  // the window (the style sheet keeps it at 100vh - 8 px).
  const view = { width: 1440, height: 900 };
  const button = { left: 1326, top: 56, right: 1416, bottom: 83 };
  const tall = { w: 194, h: 892 };
  // Without minH it would go beside the button, over the Layout menu and the drawing tools.
  assert.deepEqual(popoverPlacement(button, tall, view, 'below'), { left: 1126, top: 4, side: 'left' });
  // With it: below the button, from 6 px under it; popoverKept makes it as tall as the room there.
  const at = popoverPlacement(button, tall, view, 'below', { minH: 200 });
  assert.deepEqual(at, { left: 1242, top: 89, side: 'below' });
  const edge = popoverEdge(at.side, at, tall.w, button);
  assert.equal(edge, 89);
  assert.deepEqual(popoverKept({ side: at.side, edge }, { left: 1242, top: 89, right: 1436, bottom: 89 + 892 }, 892, view),
    { left: 1242, top: 89, maxHeight: 807, edge: 89 });
  // A wide map (4 columns) at 1024 x 650: below, moved left to stay inside the window.
  const small = { width: 1024, height: 650 };
  const b2 = { left: 918, top: 81, right: 1008, bottom: 109 };
  assert.deepEqual(popoverPlacement(b2, { w: 716, h: 642 }, small, 'below', { minH: 200 }), { left: 304, top: 115, side: 'below' });
  // One that fits goes there as before; with too little room below, above (here: neither, beside).
  assert.deepEqual(popoverPlacement(b2, { w: 716, h: 300 }, small, 'below', { minH: 200 }), { left: 304, top: 115, side: 'below' });
  assert.deepEqual(popoverPlacement({ left: 300, top: 500, right: 390, bottom: 528 }, { w: 300, h: 600 }, small, 'below', { minH: 200 }),
    { left: 300, top: 4, side: 'above' });
  assert.deepEqual(popoverPlacement({ left: 300, top: 150, right: 390, bottom: 528 }, { w: 300, h: 600 }, small, 'below', { minH: 200 }),
    { left: 396, top: 46, side: 'right' });
});

test('popovers: the edge facing the anchor stays as it grows, and moves only clear of an anchor that grew into it', () => {
  const view = { width: 1024, height: 650 };
  const box = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h });
  // The settings of a bottom-left legend open above it; choosing 3D adds 60 px of axis rows: it grows
  // up, its bottom staying 6 px above the legend, as far as 4 px under the window's top; the rest
  // scrolls inside it. Never over its legend.
  const legend = box(29, 441, 87, 54);
  const at = popoverPlacement(legend, { w: 220, h: 401 }, view);
  assert.deepEqual(at, { left: 29, top: 34, side: 'above' });
  const spot = { side: 'above', edge: popoverEdge('above', at, 220, legend) };
  assert.equal(spot.edge, 435);
  assert.deepEqual(popoverKept(spot, box(29, 34, 220, 401), 401, view), { left: 29, top: 34, maxHeight: 431, edge: 435 });
  const grown = popoverKept(spot, box(29, 34, 220, 431), 431, view); // as tall as maxHeight lets it
  assert.deepEqual(grown, { left: 29, top: 4, maxHeight: 431, edge: 435 });
  assert.ok(grown.top + 431 <= legend.top, 'clear of its legend');
  // Back to Time: it shrinks towards its legend again.
  assert.deepEqual(popoverKept(spot, box(29, 4, 220, 401), 401, view).top, 34);
  // A legend that grew up into it (a larger font): it moves up just clear of it, same side.
  const taller = box(29, 420, 93, 75);
  assert.deepEqual(popoverKept(spot, box(29, 4, 220, 431), 461, view, taller, 120), { left: 29, top: 4, maxHeight: 410, edge: 414 });
  // One that did not reach it: nothing moves (a smaller font, a shorter arrangement).
  assert.deepEqual(popoverKept(spot, box(29, 34, 220, 401), 401, view, box(29, 438, 93, 57), 120),
    { left: 29, top: 34, maxHeight: 431, edge: 435 });
  // No room left above it: placed anew.
  assert.equal(popoverKept(spot, box(29, 4, 220, 431), 461, view, box(29, 100, 93, 395), 120), null);

  // Below a top-right legend: it grows down to 4 px above the window's bottom, then scrolls; a
  // legend that grew down into it moves it down just clear of it.
  const below = { side: 'below', edge: 190 };
  assert.deepEqual(popoverKept(below, box(446, 190, 220, 459), 459, view), { left: 446, top: 190, maxHeight: 456, edge: 190 });
  assert.deepEqual(popoverKept(below, box(446, 190, 220, 456), 459, view, box(441, 130, 63, 70), 120),
    { left: 446, top: 206, maxHeight: 440, edge: 206 });
  // Left of a legend (no room above or below): its right edge stays 6 px from the legend; one that
  // widened into it (2 x N) moves it left by as much, its top staying (not up beside the legend).
  const left = { side: 'left', edge: 906 };
  assert.deepEqual(popoverKept(left, box(686, 355, 220, 409), 459, { width: 1024, height: 768 }, box(827, 355, 168, 40), 120),
    { left: 601, top: 355, maxHeight: 409, edge: 821 });
  assert.equal(popoverKept(left, box(686, 355, 220, 409), 459, { width: 1024, height: 768 }, box(100, 355, 895, 40), 120), null,
    'no room left of it: placed anew');
  // Right of its anchor: a wider anchor moves it right; past the window's edge, placed anew.
  const right = { side: 'right', edge: 174 };
  assert.deepEqual(popoverKept(right, box(174, 145, 220, 335), 335, { width: 1000, height: 800 }, box(37, 145, 160, 400)),
    { left: 203, top: 145, maxHeight: 651, edge: 203 });
  assert.equal(popoverKept(right, box(174, 145, 220, 335), 335, { width: 1000, height: 800 }, box(37, 145, 800, 400)), null);
  // On its anchor (no room anywhere): placed anew when the anchor changes under it.
  assert.equal(popoverKept({ side: 'over', edge: 4 }, box(10, 4, 220, 300), 300, view, box(10, 100, 980, 600)), null);
  // It widened past the window's right edge (the Pane types map): moved left just enough.
  assert.deepEqual(popoverKept(below, box(900, 190, 300, 200), 200, view), { left: 720, top: 190, maxHeight: 456, edge: 190 });
  // Its anchor lies below the window (a short window, the page scrolls): it still ends 4 px inside.
  const short = { width: 1024, height: 500 };
  const tb = box(725, 512, 140, 40);
  const above = popoverPlacement(tb, { w: 240, h: 226 }, short);
  assert.deepEqual(above, { left: 725, top: 280, side: 'above' });
  assert.deepEqual(popoverKept({ side: 'above', edge: popoverEdge('above', above, 240, tb) }, box(725, 280, 240, 226), 226, short),
    { left: 725, top: 270, maxHeight: 492, edge: 506 });
  // and one below an anchor above the window starts 4 px inside it.
  assert.deepEqual(popoverKept({ side: 'below', edge: -20 }, box(100, -20, 220, 300), 300, short),
    { left: 100, top: 4, maxHeight: 492, edge: -20 });
});

test('trace editor: an untouched field keeps its exact value, a typed one is parsed', () => {
  const center = 0.0123456789;
  const shown = formatSINumber(center);
  assert.equal(shown, '12.3457m');
  assert.equal(fieldValue(shown, shown, center, parseTime), center, 'not rounded to the 6 digits shown');
  assert.close(fieldValue('50n', shown, center, parseTime), 5e-8, 1e-22);
  assert.close(fieldValue('12.3457m', '12.3456m', 0.0123456, parseTime), 0.0123457, 1e-15, 'typed: parsed');
  assert.ok(Number.isNaN(fieldValue('x', shown, center, parseTime)));
  assert.equal(fieldValue('0.5', '0.5', 0.5000001), 0.5000001, 'parseNumber by default');
  assert.ok(Number.isNaN(fieldValue('', '', NaN)), 'no exact value: the text is parsed');
});

test('trace editor: an error message joins and leaves a field\'s description list', () => {
  assert.equal(idList(null, 'err-1', true), 'err-1');
  assert.equal(idList('note', 'err-1', true), 'note err-1');            // the field's own note is kept
  assert.equal(idList('note err-1', 'err-1', true), 'note err-1');      // never twice
  assert.equal(idList('  note   err-1 ', 'err-1', false), 'note');
  assert.equal(idList('err-1', 'err-1', false), '');                   // empty: remove the attribute
});

test('popovers: where the focus went decides whether one closes', () => {
  const leave = (o) => focusLeaveAction({ to: true, inForm: false, onAnchor: false, tabbing: false, ...o });
  assert.equal(leave({ to: false }), 'stay');                      // window blur, a removed node
  assert.equal(leave({ to: false, tabbing: true }), 'back');       // Tab past the page's last control (Safari)
  assert.equal(leave({ inForm: true, tabbing: true }), 'stay');     // Tab between its fields
  assert.equal(leave({ onAnchor: true }), 'stay');                  // a click on the anchor: the host's
  assert.equal(leave({ onAnchor: true, tabbing: true }), 'close');  // Shift+Tab onto the anchor: focus is there
  assert.equal(leave({ tabbing: true }), 'back');                   // Tab past the last field
  assert.equal(leave({}), 'close');                                 // a click elsewhere: the focus stays there
});

test('popovers: Enter on a radio button, a list or a slider submits, with or without form.requestSubmit', () => {
  // Chrome, Edge, Firefox, Safari 16+: requestSubmit (the submit handler runs).
  const calls = [];
  submitForm({ requestSubmit: () => calls.push('requestSubmit'), dispatchEvent: () => calls.push('event') });
  assert.deepEqual(calls, ['requestSubmit']);
  // Safari 15 has no requestSubmit: a submit event that bubbles and can be cancelled, from the
  // form's own window.
  class FakeEvent { constructor(type, init) { this.type = type; this.init = init; } }
  const sent = [];
  submitForm({ ownerDocument: { defaultView: { Event: FakeEvent } }, dispatchEvent: (e) => sent.push(e) });
  assert.equal(sent.length, 1);
  assert.ok(sent[0] instanceof FakeEvent);
  assert.equal(sent[0].type, 'submit');
  assert.deepEqual(sent[0].init, { bubbles: true, cancelable: true });
});

test('time fields: a per-div too small to give a window at its centre is refused (givesWindow)', () => {
  assert.ok(givesWindow(0.02, 0));
  assert.ok(givesWindow(1e-9, 12500), '1 ns/div at 12.5 kHz: 10 ns, the numbers there tell it apart');
  assert.ok(givesWindow(1e-15, 0), 'near 0 any positive per-div gives one');
  // The window's edges are the same number that far from 0: no window (it used to be ignored).
  assert.ok(!givesWindow(1e-15, 12500), '1 f/div at 12.5 kHz');
  assert.ok(!givesWindow(1e-18, 1000), '1 a/div at 1 ks');
  assert.ok(!givesWindow(1e-20, 1000));
  // A window 1 ulp wide (it exists: the editors made it) gives none from its fields left as shown
  // (span / 10, the rounded centre), so the editors check only values typed in.
  for (const w of [{ tStart: 8192 - 2 ** -40, tEnd: 8192 }, { tStart: 12000, tEnd: 12000 + 2 ** -39 }]) {
    assert.ok(w.tEnd > w.tStart);
    assert.ok(!givesWindow((w.tEnd - w.tStart) / 10, (w.tStart + w.tEnd) / 2), `${w.tStart} to ${w.tEnd}`);
  }
  // As layout.js timebaseView: not positive or not finite is no window either.
  for (const [p, c] of [[0, 0], [-1, 0], [NaN, 0], [Infinity, 0], [1, NaN], [1, Infinity]]) {
    assert.ok(!givesWindow(p, c), `${p} at ${c}`);
  }
});
