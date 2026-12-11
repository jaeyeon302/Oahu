// One undo timeline for the scope view (DOM-free): annotation edits (annotate.js) and the scope's
// own undoable commands (a trace's own time window, trace colours, the zoom traces) push steps
// here, so Ctrl/⌘+Z always undoes the most recent action of either kind first.
//
// A step is a change that is already applied: {undo(), redo()}. Pushing one clears the redo list.
// Steps pushed while a step is being undone or redone are ignored (the replay re-applies state; it
// must not record it again). transaction(fn) joins every step fn pushes into one undo step.
// perform(step) does a step that is not applied yet (its redo), recording only that step.
// restoring() tells listeners of what a step changes whether undo() or redo() is running it.

/** Undo steps kept (the oldest is dropped beyond this). */
export const HISTORY_LIMIT = 200;

/**
 * @param {{limit?: number}} [o]
 * @returns {{
 *   push: (step: {undo: () => void, redo: () => void}) => void,
 *   perform: (step: {undo: () => void, redo: () => void}) => void,
 *   transaction: <T>(fn: () => T) => T,
 *   undo: () => boolean, redo: () => boolean,
 *   canUndo: () => boolean, canRedo: () => boolean,
 *   restoring: () => boolean,
 *   clear: () => void,
 *   subscribe: (fn: () => void) => () => void,
 * }}
 */
export function createHistory({ limit = HISTORY_LIMIT } = {}) {
  if (!(Number.isInteger(limit) && limit > 0)) throw new TypeError('history: limit must be a positive integer');
  const past = [];
  const future = [];
  const listeners = new Set();
  let replaying = false;
  let restoring = false; // undo() or redo() is running a step (perform's first run is not)
  let depth = 0;       // nesting of transaction() calls
  let collected = null; // steps of the open transaction

  function notify() {
    for (const listener of [...listeners]) listener();
  }

  function record(step) {
    past.push(step);
    if (past.length > limit) past.shift();
    future.length = 0;
    notify();
  }

  /** Several steps as one: undone in reverse order, redone in order. */
  function compound(steps) {
    return {
      undo() { for (let i = steps.length - 1; i >= 0; i--) steps[i].undo(); },
      redo() { for (const step of steps) step.redo(); },
    };
  }

  function replay(from, to, run) {
    if (depth > 0 || replaying || !from.length) return false;
    const step = from.pop();
    to.push(step);
    replaying = restoring = true;
    try {
      run(step);
    } catch (error) {
      to.pop();
      from.push(step);
      throw error;
    } finally {
      replaying = restoring = false;
    }
    notify();
    return true;
  }

  return {
    push(step) {
      if (!step || typeof step.undo !== 'function' || typeof step.redo !== 'function') {
        throw new TypeError('history: a step needs undo() and redo()');
      }
      if (replaying) return;
      if (depth > 0) collected.push(step);
      else record(step);
    },
    /**
     * Do a step that is not applied yet: run step.redo() now, as a replay (steps it pushes, e.g.
     * annotation edits, are ignored: the step undoes and redoes them itself), then record it like
     * push. Its redo can then work out its change from the state at the time it is redone. During
     * a replay the step only runs. A step whose redo throws is not recorded.
     */
    perform(step) {
      if (!step || typeof step.undo !== 'function' || typeof step.redo !== 'function') {
        throw new TypeError('history: a step needs undo() and redo()');
      }
      if (replaying) { step.redo(); return; }
      replaying = true;
      try {
        step.redo();
      } finally {
        replaying = false;
      }
      if (depth > 0) collected.push(step);
      else record(step);
    },
    /**
     * Run fn; every step it pushes becomes one undo step (none: nothing is recorded; one: that
     * step). A transaction inside another joins the outer one. Returns what fn returns; steps
     * pushed before fn throws are still recorded (they were applied).
     */
    transaction(fn) {
      if (typeof fn !== 'function') throw new TypeError('history: transaction needs a function');
      if (replaying) return fn();
      const outer = depth === 0;
      if (outer) collected = [];
      depth++;
      try {
        return fn();
      } finally {
        depth--;
        if (outer) {
          const steps = collected;
          collected = null;
          if (steps.length === 1) record(steps[0]);
          else if (steps.length > 1) record(compound(steps));
        }
      }
    },
    undo: () => replay(past, future, (step) => step.undo()),
    redo: () => replay(future, past, (step) => step.redo()),
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    /** True while undo() or redo() runs a step: a change made then puts back an earlier state. */
    restoring: () => restoring,
    clear() {
      if (!past.length && !future.length) return;
      past.length = 0;
      future.length = 0;
      notify();
    },
    subscribe(fn) {
      if (typeof fn !== 'function') throw new TypeError('history: subscriber must be a function');
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
