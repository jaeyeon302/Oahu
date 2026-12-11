// Draft-only THD suggestion controls. The editor's Apply is the history step.
import { formatSI } from './descriptors.js';
import { decimalBytes } from './format.js';
import { f0From } from './measure-slots.js';
import { createAbort } from './range-decode.js';

const SUGGEST_STATUS = new Set(['ambiguous', 'too-few-cycles', 'no-peak', 'near-nyquist', 'too-short', 'partial-data', 'unavailable']);

export function bindF0Suggestion(form, { t, record, request, onUse }) {
  const f0 = form.elements.f0;
  const button = form.querySelector('[data-act="suggest-f0"]');
  const use = form.querySelector('[data-act="use-f0"]');
  const output = form.querySelector('.measure-f0-suggestion');
  let running = null, pending = null, suggested = null, from = f0From(record?.thd?.f0From);
  function show(message = '') {
    output.textContent = message;
    use.hidden = suggested === null;
  }
  function stop() {
    running?.abort();
    running = suggested = null;
    button.textContent = t('measure.thd.suggest');
    show();
  }
  function statusText({ status, vars }) {
    if (status === 'aborted' || status === 'skipped') return '';
    if (status === 'memory') return t('compute.memory-budget', {
      bytes: decimalBytes(vars.bytes), available: decimalBytes(vars.available),
    });
    if (status === 'failed') return t('compute.status.failed', vars);
    if (SUGGEST_STATUS.has(status)) return t(`measure.thd.suggest.${status}`);
    return t('measure.thd.other', { detail: status });
  }
  async function start(auto) {
    stop();
    const controller = createAbort();
    running = controller;
    button.textContent = t('measure.thd.stop');
    const progress = () => {
      if (running === controller && output.textContent === '') show(t('measure.thd.suggesting'));
    };
    if (!auto) progress();
    // The aborted reader still owns its reservation until it returns.
    if (pending) await pending;
    if (running !== controller) return;
    const task = (async () => {
      try { return await request({ auto, signal: controller.signal, onProgress: progress }); }
      catch (error) { return { status: 'failed', vars: { detail: error?.message ?? String(error) } }; }
    })();
    pending = task;
    const result = await task;
    if (pending === task) pending = null;
    if (running !== controller) return;
    running = null;
    button.textContent = t('measure.thd.suggest');
    if (result.status === 'ok' && Number.isFinite(result.f0)) {
      suggested = result.f0;
      show(t('measure.thd.suggested', { f0: formatSI(suggested, 'Hz', { digits: 6, trim: true }) }));
    } else show(statusText(result));
  }
  button.addEventListener('click', () => { if (running) stop(); else void start(false); });
  use.addEventListener('click', () => {
    if (suggested === null) return;
    f0.value = String(Number(suggested.toPrecision(10)));
    from = 'suggested';
    onUse?.();
  });
  f0.addEventListener('input', () => { from = 'entered'; });
  return { start, stop, from: () => from, sourceChanged() { from = 'entered'; } };
}
