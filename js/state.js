// Tiny observable store: the whole app state is one plain object that is replaced, never
// mutated, so subscribers can compare old and new values by reference. (Undo/redo is the scope
// view's, js/history.js.)

/**
 * @template S
 * @param {S} initial
 * @returns {{
 *   get: () => S,
 *   set: (partial: Partial<S> | ((state: S) => Partial<S>)) => void,
 *   subscribe: (fn: (state: S, prev: S) => void) => () => void,
 * }}
 */
export function createStore(initial) {
  let state = { ...initial };
  const listeners = new Set();

  return {
    get() {
      return state;
    },

    /** Shallow-merge `partial` (or the object returned by `partial(state)`) and notify. */
    set(partial) {
      const prev = state;
      const patch = typeof partial === 'function' ? partial(prev) : partial;
      state = { ...prev, ...patch };
      // Copy so that a listener may unsubscribe itself while we iterate.
      for (const fn of [...listeners]) fn(state, prev);
    },

    /** Call `fn(state, prev)` after every change. Returns the unsubscribe function. */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
