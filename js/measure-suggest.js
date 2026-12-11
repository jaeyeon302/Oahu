// A THD suggestion shares the runner's memory pool and uses one read piece per task.
import { BUDGET_KEY } from './compute-jobs.js';
import { measurePart } from './measure-table.js';
import { checkAborted } from './range-decode.js';
import { planF0, f0Job } from './thd-f0.js';
import { isSecondsUnit, sameUnit } from './zoom.js';

export async function suggestThdF0({ h, window, segment = null, auto = false, read, reserve, release,
  signal, onProgress = () => {}, pause = () => new Promise((resolve) => setTimeout(resolve, 0)),
  f0 = { planF0, f0Job } }) {
  if (signal?.aborted) return { status: 'aborted' };
  if (!h || !isSecondsUnit(h.hUnit) || !Number.isFinite(h.dt) || !(h.dt > 0)) return { status: 'unavailable' };
  if (window && (!Number.isFinite(window.tStart) || !Number.isFinite(window.tEnd) || window.tStart >= window.tEnd ||
    (window.unit !== undefined && !sameUnit(window.unit, h.hUnit)))) return { status: 'unavailable' };
  const part = measurePart(h, window, Number.isInteger(segment) ? segment : null);
  if (!part?.count) return { status: 'unavailable' };
  let token, reserved = false, it;
  try {
    const plan = f0.planF0(part.count, h.dt);
    if (auto && plan.whole !== null) return { status: 'skipped' };
    token = reserve(plan.bytes);
    reserved = true;
    it = f0.f0Job((first, n, options) => read(part.first + first, n, options), plan, { signal });
    for (;;) {
      checkAborted(signal);
      const step = await it.next();
      checkAborted(signal);
      if (step.done) return { status: step.value.status, f0: step.value.f0, result: step.value };
      onProgress(step.value.done, step.value.total);
      await pause();
    }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') return { status: 'aborted' };
    if (error?.key === BUDGET_KEY) return { status: 'memory', vars: error.vars };
    return { status: 'failed', vars: { detail: error?.message ?? String(error) } };
  } finally {
    try { await it?.return?.(); }
    finally { if (reserved) release(token); }
  }
}
