// Minimal test harness that runs both in browsers (tests/index.html) and in macOS JavaScriptCore
// (tests/run-jsc.sh). No dependencies.

const tests = [];

/** Register a test. `fn` may be async. */
export function test(name, fn) {
  tests.push({ name, fn });
}

function show(v) {
  try { return typeof v === 'string' ? JSON.stringify(v) : String(v); } catch { return '[unprintable]'; }
}

export const assert = {
  ok(value, msg) {
    if (!value) throw new Error(msg || `expected a truthy value, got ${show(value)}`);
  },
  equal(actual, expected, msg) {
    if (!Object.is(actual, expected)) {
      throw new Error(`${msg ? msg + ': ' : ''}expected ${show(expected)}, got ${show(actual)}`);
    }
  },
  /** Relative-or-absolute closeness: |a-b| <= tol * max(1, |b|). */
  close(actual, expected, tol = 1e-12, msg) {
    if (!(Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)))) {
      throw new Error(`${msg ? msg + ': ' : ''}expected ${expected} ± ${tol}, got ${actual}`);
    }
  },
  deepEqual(actual, expected, msg) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) throw new Error(`${msg ? msg + ': ' : ''}expected ${b}, got ${a}`);
  },
  throws(fn, pattern, msg) {
    try { fn(); } catch (e) {
      if (pattern && !pattern.test(String(e && e.message))) {
        throw new Error(`${msg ? msg + ': ' : ''}error "${e && e.message}" does not match ${pattern}`);
      }
      return;
    }
    throw new Error(msg || 'expected an exception');
  },
  async rejects(fn, pattern, msg) {
    try { await fn(); } catch (e) {
      if (pattern && !pattern.test(String(e && e.message))) {
        throw new Error(`${msg ? msg + ': ' : ''}error "${e && e.message}" does not match ${pattern}`);
      }
      return;
    }
    throw new Error(msg || 'expected a rejection');
  },
};

/** Run every registered test in order. Returns {pass, fail}. */
export async function run(out) {
  let pass = 0;
  let fail = 0;
  for (const t of tests) {
    try {
      await t.fn();
      pass++;
      out(`ok   ${t.name}`);
    } catch (e) {
      fail++;
      out(`FAIL ${t.name}\n     ${(e && e.stack) || e}`);
    }
  }
  out(`\n${pass} passed, ${fail} failed`);
  return { pass, fail };
}
