import { test, assert } from './harness.js';
import { createHistory, HISTORY_LIMIT } from '../js/history.js';
import { createAnnotations } from '../js/annotate.js';

/** A tiny undoable "document": set(v) applies v and pushes the step to `history`. */
function cell(history, value = 0) {
  const c = { value };
  c.set = (next) => {
    const before = c.value;
    c.value = next;
    history.push({ undo: () => { c.value = before; }, redo: () => { c.value = next; } });
  };
  return c;
}

const pane = (x, y) => ({ space: 'pane', pane: 0, x, y });
const arrow = (id) => ({ id, kind: 'arrow', from: pane(0.1, 0.1), to: pane(0.5, 0.5) });

test('history: undo and redo in order, then nothing more', () => {
  const h = createHistory();
  const c = cell(h);
  assert.equal(h.canUndo(), false);
  assert.equal(h.undo(), false);
  for (const v of [1, 2, 3]) c.set(v);
  assert.equal(h.canUndo(), true);
  assert.equal(h.canRedo(), false);
  assert.equal(h.undo(), true); assert.equal(c.value, 2);
  assert.equal(h.undo(), true); assert.equal(c.value, 1);
  assert.equal(h.canRedo(), true);
  assert.equal(h.redo(), true); assert.equal(c.value, 2);
  assert.equal(h.undo(), true);
  assert.equal(h.undo(), true); assert.equal(c.value, 0);
  assert.equal(h.undo(), false);
  assert.equal(h.canUndo(), false);
  for (const v of [1, 2, 3]) { assert.equal(h.redo(), true); assert.equal(c.value, v); }
  assert.equal(h.redo(), false);
});

test('history: a new change clears the redo list', () => {
  const h = createHistory();
  const c = cell(h);
  c.set(1); c.set(2);
  h.undo();
  assert.equal(h.canRedo(), true);
  c.set(5);
  assert.equal(h.canRedo(), false);
  assert.equal(h.redo(), false);
  h.undo();
  assert.equal(c.value, 1);
});

test('history: keeps at most 200 steps (the oldest is dropped), or the given limit', () => {
  assert.equal(HISTORY_LIMIT, 200);
  const h = createHistory();
  const c = cell(h);
  for (let i = 1; i <= 205; i++) c.set(i);
  let n = 0;
  while (h.undo()) n++;
  assert.equal(n, 200);
  assert.equal(c.value, 5);
  const small = createHistory({ limit: 2 });
  const d = cell(small);
  d.set(1); d.set(2); d.set(3);
  small.undo(); small.undo();
  assert.equal(small.undo(), false);
  assert.equal(d.value, 1);
  assert.throws(() => createHistory({ limit: 0 }), /limit/);
  assert.throws(() => h.push({ undo() {} }), /undo\(\) and redo\(\)/);
});

test('history: transactions join steps; nested ones join the outer; empty ones record nothing', () => {
  const h = createHistory();
  const order = [];
  const step = (name) => ({ undo: () => order.push(`-${name}`), redo: () => order.push(`+${name}`) });
  let fired = 0;
  h.subscribe(() => fired++);
  assert.equal(h.transaction(() => 7), 7);
  assert.equal(h.canUndo(), false, 'empty transaction');
  assert.equal(fired, 0);
  h.transaction(() => {
    h.push(step('a'));
    h.transaction(() => { h.push(step('b')); h.push(step('c')); });
    assert.equal(h.canUndo(), false, 'nothing recorded before the outer transaction ends');
    assert.equal(h.undo(), false, 'no undo inside a transaction');
  });
  assert.equal(fired, 1, 'one notification for the whole transaction');
  h.transaction(() => h.push(step('d'))); // one step: recorded as it is
  assert.equal(h.undo(), true);
  assert.deepEqual(order, ['-d']);
  assert.equal(h.undo(), true);
  assert.deepEqual(order, ['-d', '-c', '-b', '-a'], 'compound undone in reverse');
  assert.equal(h.undo(), false);
  h.redo();
  assert.deepEqual(order.slice(4), ['+a', '+b', '+c'], 'redone in order');
});

test('history: steps pushed while undoing or redoing are ignored; subscribers are told', () => {
  const h = createHistory();
  let calls = 0;
  const off = h.subscribe(() => calls++);
  const c = cell(h);
  // A step whose undo itself makes a change that would push (e.g. an annotation set inside a
  // scope command's undo): it must not be recorded.
  h.push({ undo: () => c.set(-1), redo: () => c.set(1) });
  assert.equal(calls, 1);
  h.undo();
  assert.equal(c.value, -1);
  assert.equal(h.canUndo(), false, 'the push during undo was ignored');
  assert.equal(h.canRedo(), true);
  h.redo();
  assert.equal(c.value, 1);
  assert.equal(h.canRedo(), false);
  assert.equal(calls, 3);
  h.clear();
  assert.equal(calls, 4);
  assert.equal(h.canUndo() || h.canRedo(), false);
  h.clear(); // nothing to clear: no notification
  assert.equal(calls, 4);
  off();
  c.set(2);
  assert.equal(calls, 4);
});

test('history: annotations share one timeline with scope commands (most recent first)', () => {
  const h = createHistory();
  const notes = createAnnotations([], { history: h });
  const scope = cell(h, 'follow');
  notes.add(arrow('a1'));                                  // 1: annotation add
  scope.set('own');                                        // 2: scope command (own window)
  notes.update('a1', { color: '#ff0000' });                // 3: annotation update
  assert.equal(notes.canUndo(), true);
  assert.equal(notes.undo(), true);                        // undoes 3
  assert.equal(notes.get('a1').color, '#212121');
  assert.equal(scope.value, 'own');
  assert.equal(h.undo(), true);                            // undoes 2 (via the shared history)
  assert.equal(scope.value, 'follow');
  assert.equal(notes.list().length, 1);
  assert.equal(notes.undo(), true);                        // undoes 1
  assert.equal(notes.list().length, 0);
  assert.equal(notes.undo(), false);
  assert.equal(notes.redo(), true);                        // redo 1
  assert.equal(notes.list().length, 1);
  assert.equal(notes.redo(), true);                        // redo 2: a scope step, through notes.redo
  assert.equal(scope.value, 'own');
  assert.equal(h.canRedo(), true);
  scope.set('other');                                      // a new change clears both kinds of redo
  assert.equal(notes.canRedo(), false);
  assert.equal(h.redo(), false);
  assert.equal(notes.get('a1').color, '#212121');
  // A session load starts a new timeline for both kinds.
  notes.load({ schema: 'oahu.annotations/1', items: [] });
  assert.equal(h.canUndo(), false);
  assert.equal(notes.canUndo(), false);
});

test('history: a transaction with annotation and scope steps is one undo step', () => {
  const h = createHistory();
  const notes = createAnnotations([arrow('a1')], { history: h });
  const scope = cell(h, null);
  let notified = 0;
  notes.subscribe(() => notified++);
  h.transaction(() => {
    scope.set({ tStart: 0, tEnd: 1 });
    notes.update('a1', { width: 3 });
    notes.add(arrow('a2'));
  });
  assert.equal(notified, 2);
  assert.equal(h.undo(), true);
  assert.equal(scope.value, null);
  assert.equal(notes.get('a1').width, 1.5);
  assert.equal(notes.get('a2'), undefined);
  assert.equal(h.canUndo(), false);
  assert.equal(h.redo(), true);
  assert.deepEqual(scope.value, { tStart: 0, tEnd: 1 });
  assert.equal(notes.list().length, 2);
});

test('history: standalone annotations keep a private history', () => {
  const a = createAnnotations();
  const b = createAnnotations();
  a.add(arrow('x'));
  assert.equal(a.canUndo(), true);
  assert.equal(b.canUndo(), false);
  b.add(arrow('y'));
  assert.equal(a.undo(), true);
  assert.equal(a.list().length, 0);
  assert.equal(b.list().length, 1);
});

test('history: perform runs a step now, records only it, and its redo works from the state then', () => {
  const h = createHistory();
  const notes = createAnnotations([arrow('a'), arrow('b')], { history: h });
  const c = cell(h);
  let calls = 0;
  h.subscribe(() => calls++);
  // A step like "delete a zoom trace": its own annotation edits (pushed inside, ignored) and a
  // change it works out from the state of the moment (here: c.value + 1).
  let before = null;
  let added = null;
  h.perform({
    redo: () => {
      before = notes.list();
      notes.remove('a');
      added = c.value + 1;
      c.value = added;
    },
    undo: () => {
      c.value = added - 1;
      notes.replace(before);
    },
  });
  assert.deepEqual(notes.list().map((item) => item.id), ['b']);
  assert.equal(c.value, 1);
  assert.equal(calls, 1, 'recorded once');
  assert.equal(h.undo(), true);
  assert.deepEqual(notes.list().map((item) => item.id), ['a', 'b'], 'annotations back, in order');
  assert.equal(c.value, 0);
  assert.equal(h.canUndo(), false, 'the annotation edits were not steps of their own');
  c.value = 5; // a change that is no undo step, made after the undo
  assert.equal(h.redo(), true);
  assert.equal(c.value, 6, 'redone from the state at that time');
  assert.deepEqual(notes.list().map((item) => item.id), ['b']);
  assert.equal(h.canRedo(), false);
  // In a transaction it joins the other steps; a step that throws records nothing.
  h.transaction(() => {
    c.set(10);
    h.perform({ redo: () => { c.value = 11; }, undo: () => { c.value = 10; } });
  });
  assert.equal(c.value, 11);
  h.undo();
  assert.equal(c.value, 6, 'one undo step for both');
  assert.throws(() => h.perform({ redo: () => { throw new Error('boom'); }, undo: () => {} }), /boom/);
  h.redo();
  assert.equal(c.value, 11, 'the failed step did not clear the redo list');
  assert.throws(() => h.perform({ redo: () => {} }), /undo\(\) and redo\(\)/);
});

test('history: restoring() is true only while undo() or redo() runs a step; annotations tell listeners so', () => {
  const h = createHistory();
  const notes = createAnnotations([], { history: h });
  const seen = [];
  notes.subscribe((change) => seen.push([change, h.restoring()]));
  assert.equal(h.restoring(), false);
  notes.add(arrow('a'));
  // A scope step whose undo puts the annotations back with replace (as deleting a zoom trace does);
  // its first run (perform) is a new change.
  let before = null;
  h.perform({
    redo: () => { before = notes.list(); notes.remove('a'); },
    undo: () => notes.replace(before),
  });
  h.undo();
  h.redo();
  h.undo();
  h.undo();
  notes.adjust([arrow('b')]);
  notes.load({ schema: notes.serialize().schema, items: [arrow('c')] });
  assert.deepEqual(seen, [
    ['edit', false], ['edit', false], ['restore', true], ['restore', true], ['restore', true], ['restore', true],
    ['adjust', false], ['load', false],
  ]);
  assert.equal(h.restoring(), false);
  assert.throws(() => h.perform({ redo: () => { throw new Error('boom'); }, undo: () => {} }), /boom/);
  assert.equal(h.restoring(), false, 'after a step that throws');
});
