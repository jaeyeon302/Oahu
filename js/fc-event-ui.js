// Browser-facing adapters for event-derived function traces. A saved recipe contains only the
// source and settings; the measurement pass fills automatic sizes and bin limits before commit.
import { codesToValues, checkAborted, windowSampleBounds } from './range-decode.js';
import { eventRecipeFromColumn, EVENT_PARAMS, AT_LEVEL } from './measure-params.js';
import { resolveEventParams } from './fc-events.js';
import { parseNumber, parseTime } from './trace-editor.js';

export const EVENT_FC_OPERATORS = ['trend', 'track', 'histogram'];
export const isEventFc = (op) => EVENT_FC_OPERATORS.includes(op);

function keyed(key, vars) {
  return Object.assign(new Error(key), { key, vars });
}

function measurementParts({ count, t0, segments, fcSequencePart }) {
  return segments?.parts ?? (segments?.sequence && segments.starts
    ? Array.from(segments.starts, (origin, index) => ({ first: index * segments.P, count: segments.P, t0: origin }))
    : [{ first: 0, count, t0, triggerTime: fcSequencePart?.triggerTime }]);
}

export function fcMeasurementHeader(trace) {
  const { count, dt, t0, vUnit, hUnit } = trace;
  const parts = measurementParts(trace);
  return { count, dt, t0, vUnit, hUnit, segmentCount: parts.length, segments: parts };
}

/** Read a real Fc as physical samples. Unequal sequence parts stay on their own time grids. */
export function fcMeasurementSource(trace, window) {
  if (!trace) return null;
  const { count, dt, t0, hUnit, vUnit, domain } = trace;
  const table = measurementParts(trace);
  const parts = table.map(({ first: base, count, t0, triggerTime }) => {
    const [first, end] = window ? windowSampleBounds(t0, dt, window) : [0, count];
    const lo = Math.max(0, Math.min(count, first));
    const hi = Math.max(lo, Math.min(count, end));
    return { first: base + lo, base, count: hi - lo, t0, triggerTime };
  });
  return {
    count, dt, t0, hUnit, vUnit, domain, segments: parts,
    async read(first, length, { signal } = {}) {
      checkAborted(signal);
      const samples = await trace.readRawRange(first, first + length, { signal });
      checkAborted(signal);
      if (samples?.length !== length) throw keyed('compute.status.read-failed', { name: trace.name });
      return samples instanceof Int16Array || samples instanceof Int8Array
        ? { values: codesToValues(samples, trace) }
        : { values: samples };
    },
  };
}

export function eventFieldsNeeded({ op, params = {} }) {
  if (op === 'trend') return params.values == null;
  return op === 'histogram' && (params.min == null || params.max == null);
}

/** Reuse the table runner, with separate ids and explicit lifetime for editor resolve jobs. */
export function createEventFcActions({ runner, sourceOf, readySource, describeSource, create, table, t }) {
  let nextId = 0;
  let busy = false;
  let disposed = false;
  const active = new Set();

  async function resolve(recipe, { signal } = {}) {
    checkAborted(signal);
    if (disposed) throw keyed('fcEditor.cancelled');
    return resolveEventParams(recipe, async (spec) => {
      const source = sourceOf(spec.source);
      if (!await readySource(source)) throw keyed('compute.status.read-failed', { name: spec.source });
      checkAborted(signal);
      if (disposed) throw keyed('fcEditor.cancelled');
      const id = `event-fc-${++nextId}`;
      const cancel = () => runner.cancel(id);
      active.add(id);
      signal?.addEventListener?.('abort', cancel);
      try {
        return await runner.submit({ id, generation: 0, kind: 'measure', spec: { ...spec, source } });
      } finally {
        signal?.removeEventListener?.('abort', cancel);
        active.delete(id);
      }
    });
  }

  function errorText(err) {
    const { key, vars, message } = err ?? {};
    return key ? t(key, vars) : t('compute.status.failed', { detail: message ?? String(err) });
  }

  async function make({ op, col, profile, level }) {
    if (busy || disposed || !isEventFc(op) || !Object.hasOwn(EVENT_PARAMS, col?.param ?? '')) return;
    const input = describeSource(col.source);
    if (input.status) return;
    const recipe = eventRecipeFromColumn({ op, col, source: input.src, profile, level });
    busy = true;
    table().setBusy({ param: EVENT_PARAMS[col.param].label, source: input.name });
    try {
      const hydrated = await resolve(recipe);
      if (disposed) return;
      const result = await create(hydrated);
      if (!disposed && result?.issue) table().flash(result.text ?? errorText(result.issue));
      return result;
    } catch (error) {
      if (!disposed && error?.name !== 'AbortError') table().flash(errorText(error));
    } finally {
      busy = false;
      if (!disposed) table().setBusy(null);
    }
  }

  return {
    resolve, make, errorText,
    dispose() {
      disposed = true;
      for (const id of active) runner.cancel(id);
      active.clear();
    },
  };
}

// Field descriptions used by the function editor's existing field renderer.
export function eventEditorFields(op, params = {}, profile = 'hdo') {
  const mode = params.mode ?? 'samples';
  const measuring = op !== 'histogram' || mode === 'measurement';
  const param = params.param ?? 'period';
  const fixed = params.eventRange === 'fixed' || (params.eventRange == null && params.tStart != null);
  const fields = [];
  const text = (key, value = params[key]) => fields.push({ key, type: 'text', value: String(value ?? ''), decimal: true });
  const choice = (key, value, options, choiceText) => fields.push({ key, type: 'select', value, options, choiceText });
  if (op === 'histogram') choice('mode', mode, ['samples', 'measurement']);
  if (measuring) {
    const options = Object.keys(EVENT_PARAMS).filter((id) => op !== 'track' || EVENT_PARAMS[id].kind === 'event');
    choice('param', param, options, (id) => EVENT_PARAMS[id].label);
    if (EVENT_PARAMS[param]?.kind !== 'scalar') choice('profile', params.profile ?? profile, ['hdo', 'wavesurfer']);
    if (AT_LEVEL.has(param)) {
      text('level', params.level ?? 50);
      choice('levelUnit', params.levelUnit ?? 'percent', ['percent', 'absolute']);
      choice('slope', params.slope ?? 'auto', ['auto', 'rising', 'falling']);
      text('hysteresis', params.hysteresis ?? 0);
    }
  }
  choice('eventRange', fixed ? 'fixed' : 'record', ['record', 'fixed']);
  if (fixed) { text('tStart'); text('tEnd'); }
  if (op === 'trend') text('values');
  if (op === 'histogram') {
    text('bins', params.bins ?? 100);
    text('min');
    text('max');
    text('maxEvents');
  }
  return fields;
}

export function readEventEditorFields(op, values, schema) {
  const params = {};
  const issue = (field, key, vars) => ({ field, key, vars });
  for (const [key, raw] of Object.entries(values)) {
    const rule = schema[key];
    if (!rule) continue;
    if ((key === 'tStart' || key === 'tEnd') && values.eventRange !== 'fixed') continue;
    if (!String(raw).trim() && ['values', 'min', 'max', 'maxEvents'].includes(key)) continue;
    let value;
    if (rule.type === 'choice') {
      value = raw;
      if (!rule.choices.includes(value)) return issue(key, 'fcEditor.eventChoice');
    } else {
      const whole = rule.type === 'integer';
      value = whole ? (/^\d+$/.test(String(raw).trim()) ? Number(raw) : NaN)
        : key === 'tStart' || key === 'tEnd' ? parseTime(raw) : parseNumber(raw);
      if (!String(raw).trim() || !Number.isFinite(value)) return issue(key, 'trace.invalidNumber');
      if ((whole && !Number.isSafeInteger(value)) || (rule.min != null && value < rule.min) ||
          (rule.max != null && value > rule.max)) {
        return issue(key, whole ? 'fcEditor.range' : 'trace.invalidNumber', whole && { min: rule.min, max: rule.max });
      }
    }
    params[key] = value;
  }
  if (values.eventRange === 'fixed' && (!(params.tStart < params.tEnd))) return issue('tEnd', 'fcEditor.eventRangeOrder');
  return { params };
}

const labels = {
  'group.measurements': ['Measurements', '측정'],
  'param.param': ['Parameter', '파라미터'],
  'param.profile': ['Rules', '규칙'],
  'param.level': ['Level', '레벨'],
  'param.levelUnit': ['Level unit', '레벨 단위'],
  'param.slope': ['Slope', '기울기'],
  'param.hysteresis': ['Hysteresis (percent of amplitude)', '히스테리시스 (진폭의 퍼센트)'],
  'param.eventRange': ['Range', '범위'],
  'param.tStart': ['From', '시작'],
  'param.tEnd': ['To', '끝'],
  'param.values': ['Number of values', '값 개수'],
  'param.bins': ['Bins', '빈 개수'],
  'param.min': ['Lowest bin edge', '최저 빈 경계'],
  'param.max': ['Highest bin edge', '최고 빈 경계'],
  'param.maxEvents': ['Max events', '최대 이벤트 수'],
  'param.mode': ['Data', '데이터'],
  'choice.profile.hdo': ['HDO', 'HDO'],
  'choice.profile.wavesurfer': ['WaveSurfer', 'WaveSurfer'],
  'choice.levelUnit.percent': ['Percent of amplitude', '진폭의 퍼센트'],
  'choice.levelUnit.absolute': ['Absolute', '절댓값'],
  'choice.slope.auto': ['By rules', '규칙대로'],
  'choice.slope.rising': ['Rising', '상승'],
  'choice.slope.falling': ['Falling', '하강'],
  'choice.mode.samples': ['Samples', '샘플'],
  'choice.mode.measurement': ['Parameter values', '파라미터 값'],
  'choice.eventRange.record': ['Full record', '전체 기록'],
  'choice.eventRange.fixed': ['Fixed range', '고정 범위'],
  eventChoice: ['Choose a value from the list.', '목록에서 값을 선택하세요.'],
  eventRangeOrder: ['Enter an end after the start.', '끝을 시작보다 크게 입력하세요.'],
  eventFind: ['Find from data', '데이터에서 찾기'],
  eventUseWindow: ['Use the current range', '현재 표시 범위 사용'],
};

export const EVENT_EDITOR_I18N = Object.fromEntries(['en', 'ko'].map((lang, i) =>
  [lang, Object.fromEntries(Object.entries(labels).map(([key, label]) => ['fcEditor.' + key, label[i]]))]));
