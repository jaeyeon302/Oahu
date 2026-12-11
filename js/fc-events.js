// Streaming sinks and sample-free recipe resolution for measurement traces.
import { histogramChunk } from './functions.js';
import { EVENT_PARAMS, atLevelOf, withDefaults } from './measure-params.js';

export const MAX_TREND = 2 ** 20;
export const MAX_TRACK = 2 ** 20;

export const I18N = {
  en: {
    'fc.events.none': 'No {param} values in {source}.',
    'fc.events.noSamples': 'No samples in {source}.',
    'fc.events.counting': 'Counting {param} values in {source}…',
    'fc.events.truncated': 'Shows the last {shown} of {total} values.',
    'fc.events.short': '{total} values. The rest of the trend is empty.',
    'fc.events.outside': '{count} values fell outside the bins.',
  },
  ko: {
    'fc.events.none': '{source}에 {param} 값이 없습니다.',
    'fc.events.noSamples': '{source}에 샘플이 없습니다.',
    'fc.events.counting': '{source}의 {param} 값을 세는 중…',
    'fc.events.truncated': '값 {total}개 중 마지막 {shown}개를 보입니다.',
    'fc.events.short': '값 {total}개, 추세의 나머지는 비어 있습니다.',
    'fc.events.outside': '값 {count}개가 빈 범위 밖에 있습니다.',
  },
};

export function eventInfoText(info, t) {
  if (info?.kind === 'truncated') return t('fc.events.truncated', { shown: info.shown, total: info.total });
  if (info?.kind === 'short') return t('fc.events.short', { total: info.total });
  if (info?.kind === 'histogram' && info.under + info.over > 0) {
    return t('fc.events.outside', { count: info.under + info.over });
  }
  return null;
}

export function createEventSink(op, p, meta) {
  const skipSegment = () => {};
  if (op === 'trend') {
    const ring = new Float64Array(p.values), n = ring.length;
    let total = 0;
    return {
      segment: skipSegment,
      event(v) { if (Number.isFinite(v)) ring[total++ % n] = v; },
      result() {
        const shown = Math.min(total, n), first = total > n ? total % n : 0;
        const values = new Float64Array(n);
        values.set(ring.subarray(first, shown));
        if (first) values.set(ring.subarray(0, first), n - first);
        values.fill(NaN, shown);
        const kind = total > n ? 'truncated' : total < n ? 'short' : 'exact';
        return { values, info: { kind, total, shown } };
      },
    };
  }
  if (op === 'histogram') {
    const batch = new Float64Array(4096), opts = { ...p, maxEvents: p.maxEvents ?? Infinity };
    let used = 0, state = histogramChunk([], opts);
    const flush = () => {
      state = histogramChunk(batch.subarray(0, used), opts, state, { reuse: true });
      used = 0;
    };
    return {
      segment: skipSegment,
      event(v) {
        if (!Number.isFinite(v) || state.events + used >= opts.maxEvents) return;
        batch[used++] = v;
        if (used === batch.length) flush();
      },
      result() {
        if (used) flush();
        const { values, events, under, over } = state;
        return { values, info: { kind: 'histogram', total: events, under, over } };
      },
    };
  }
  if (op !== 'track') throw new RangeError('Unknown event operation');
  const values = new Float64Array(meta.count).fill(NaN), { dt } = meta;
  const parts = meta.segments?.length ? meta.segments : [{ first: 0, count: meta.count, t0: meta.t0 }];
  let part = parts[0], index = 0, previousTime = null, previousValue = 0, total = 0;
  return {
    segment(i) { part = parts[i]; index = 0; previousTime = null; },
    event(v, t) {
      if (!part?.count || !Number.isFinite(v) || !Number.isFinite(t) || (previousTime !== null && t <= previousTime)) return;
      for (; index < part.count; index++) {
        const time = part.t0 + index * dt;
        if (time > t) break;
        if (time === t) values[part.first + index] = v;
        else if (previousTime !== null && time >= previousTime) {
          const span = t - previousTime;
          const fraction = Number.isFinite(span) ? (time - previousTime) / span
            : (time / 2 - previousTime / 2) / (t / 2 - previousTime / 2);
          values[part.first + index] = (1 - fraction) * previousValue + fraction * v;
        }
      }
      previousTime = t;
      previousValue = v;
      total++;
    },
    result: () => ({ values, info: { kind: 'track', total } }),
  };
}

export function histogramRange(min, max) {
  if (max > min) return { min, max };
  const d = Math.max(Math.abs(min) * 1e-3, 1e-12);
  return { min: Math.max(-Number.MAX_VALUE, min - d), max: Math.min(Number.MAX_VALUE, min + d), bins: 1 };
}

export async function resolveEventParams(recipe, submit) {
  const p = withDefaults(recipe.params ?? {}), { op, sources: [source] } = recipe;
  const trend = op === 'trend' && p.values == null;
  const histogram = op === 'histogram' && (p.min == null || p.max == null);
  if (!trend && !histogram) return recipe;
  const samples = histogram && (p.mode ?? 'samples') === 'samples';
  const param = p.param ?? 'period', { kind, label } = EVENT_PARAMS[param];
  const response = await submit({
    source, window: p.tStart == null ? null : { tStart: p.tStart, tEnd: p.tEnd },
    edges: !samples && kind !== 'scalar' && {
      profile: p.profile ?? 'hdo', aggregation: 'mean', atLevel: atLevelOf(param, p), retainEvents: false,
    },
  });
  let count = 0, min = Infinity, max = -Infinity;
  for (const segment of response.segments) {
    const values = segment.measurements.values;
    const stats = samples ? { count: 1, min: values.min, max: values.max }
      : kind === 'scalar' ? { count: 1, min: values[param], max: values[param] } : segment.edges?.parameters[param];
    if (!stats?.count || !Number.isFinite(stats.min) || !Number.isFinite(stats.max)) continue;
    count += stats.count;
    min = Math.min(min, stats.min);
    max = Math.max(max, stats.max);
  }
  if (!count) {
    const key = samples ? 'fc.events.noSamples' : 'fc.events.none';
    throw Object.assign(new Error(key), { key, vars: { param: label, source } });
  }
  if (trend) return { ...recipe, params: { ...recipe.params, values: Math.min(count, MAX_TREND) } };
  const found = histogramRange(min, max);
  const limits = p.min == null && p.max == null ? found : { min: p.min ?? found.min, max: p.max ?? found.max };
  return { ...recipe, params: { ...recipe.params, ...limits } };
}
