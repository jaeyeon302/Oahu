import { test, assert } from './harness.js';
import { parseNumber, parseTime, parseQuantity, formatNumber, formatSINumber, popoverPlacement, fieldValue, idList,
  focusLeaveAction, submitForm, perDivWithin, givesWindow } from '../js/trace-editor.js';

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
  assert.deepEqual(popoverPlacement(rect(100, 600, 130, 22), size, view), { left: 100, top: 259 });
  assert.deepEqual(popoverPlacement(rect(100, 600, 130, 22), size, view, 'below'), { left: 100, top: 259 });
  // A legend at the top: below it (no room above), and below a taller one after a new arrangement.
  assert.deepEqual(popoverPlacement(rect(37, 145, 131, 22), size, view, 'below'), { left: 37, top: 173 });
  assert.deepEqual(popoverPlacement(rect(37, 145, 131, 102), size, view, 'below'), { left: 37, top: 253 });
  // Kept inside the view on the right.
  assert.deepEqual(popoverPlacement(rect(900, 600, 90, 22), size, view), { left: 776, top: 259 });
  // Neither above nor below fits (a tall legend): right of it, else left of it.
  assert.deepEqual(popoverPlacement(rect(37, 145, 131, 400), size, view, 'below'), { left: 174, top: 145 });
  assert.deepEqual(popoverPlacement(rect(700, 145, 280, 600), size, view), { left: 474, top: 145 });
  assert.deepEqual(popoverPlacement(rect(700, 300, 280, 300), size, view), { left: 474, top: 300 });
  // No room anywhere: as low as the view allows, never above its top.
  assert.deepEqual(popoverPlacement(rect(10, 100, 980, 600), size, view), { left: 10, top: 461 });
  assert.deepEqual(popoverPlacement(rect(10, 100, 980, 600), size, { width: 1000, height: 300 }), { left: 10, top: 4 });
  // A button at the right end of a toolbar (Display ▾): below it, right edges aligned, kept inside.
  assert.deepEqual(popoverPlacement(rect(900, 40, 70, 24), size, view, 'below', 'end'), { left: 750, top: 70 });
  assert.deepEqual(popoverPlacement(rect(20, 40, 70, 24), size, view, 'below', 'end'), { left: 4, top: 70 });
  assert.deepEqual(popoverPlacement(rect(900, 40, 70, 24), size, view, 'below'), { left: 776, top: 70 }, 'start: left edges');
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
