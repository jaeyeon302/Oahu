// Two-source measurements for the measure table (B8): definitions, segment pairing (#45) and the
// table numbers. Edge times come from measure-edges.js; this module only pairs them.
import { measureEdgePair, mergeEdgeMetrics } from './measure-edges.js';
import { isHistogramSource } from './histogram-params.js';
import { horizontalUnit } from './zoom.js';
import { UNIT_SPACE } from './format.js';

// Retained crossings per source job. With default levels each cycle keeps 2 crossings × 88 B and
// 1 period × 112 B ≈ 288 B, so ≈ 230k cycles; when the first edge falls the reference periods are
// kept too (≈ 400 B, ≈ 168k cycles). Above it: 'too-many-edges'.
export const PAIR_EDGE_BYTES = 64 * 2 ** 20;
export const DEFAULT_PAIR_LEVEL = Object.freeze({ value: 50, unit: 'percent', slope: 'rising', hysteresis: 0 });
export const PAIR_SLOT = '\u0000b';                       // the second source's job slot
const P = (label, extra = {}) => Object.freeze({ label, ...extra });
export const PAIR_PARAMS = Object.freeze({
  skew: P('skew'), phase: P('phase'),
  dtimeAtLevel: P('dt@lv', { atLevel: true }), setup: P('setup', { atLevel: true }), hold: P('holdlev', { atLevel: true }),
});
export const PAIR_CODES = Object.freeze(['needs-time', 'unpaired-segments', 'trigger-differs', 'no-overlap',
  'no-pairs', 'no-edges', 'too-few-cycles', 'flat', 'too-many-edges']);
export const I18N = {
  en: {
    'compute.status.needs-time': "Needs time-domain sources",
    'compute.status.unpaired-segments': "Segments not confirmed to come from the same acquisitions",
    'compute.status.trigger-differs': "Trigger times differ: the sources may come from different acquisitions",
    'compute.status.no-overlap': "The two sources' ranges do not overlap",
    'compute.status.no-pairs': "No matching edge pairs",
    'compute.status.too-many-edges': "Too many edges in range; zoom in",
    'measure.pairs': "Two-source values pair edges inside the overlap of both sources' ranges; value is the last pair.",
    'measure.skew.hdo': "skew follows the HDO rule: Source 1 edge minus the nearest Source 2 edge.",
    'measure.skew.wavesurfer': "skew follows the WaveSurfer rule: Source 2 edge minus the previous Source 1 edge.",
    'measure.phase': "phase is in degrees of Source 2's period; positive when Source 1 leads.",
    'measure.pairLevels': "Two-source parameters use the half-amplitude level and rising edges; level settings in Setup.lss are not read.",
  },
  ko: {
    'compute.status.needs-time': "시간 영역 소스가 필요함",
    'compute.status.unpaired-segments': "세그먼트가 같은 획득에서 왔는지 확인되지 않음",
    'compute.status.trigger-differs': "트리거 시각이 다름: 서로 다른 획득의 소스일 수 있음",
    'compute.status.no-overlap': "두 소스의 범위가 겹치지 않음",
    'compute.status.no-pairs': "짝이 맞는 에지 없음",
    'compute.status.too-many-edges': "범위 안 에지가 너무 많음. 확대하세요",
    'measure.pairs': "두 소스 값은 두 소스 범위가 겹치는 구간의 에지를 짝지어 구하며, value는 마지막 짝입니다.",
    'measure.skew.hdo': "skew는 HDO 규칙을 따릅니다: 소스 1 에지에서 가장 가까운 소스 2 에지를 뺀 값.",
    'measure.skew.wavesurfer': "skew는 WaveSurfer 규칙을 따릅니다: 소스 2 에지에서 직전 소스 1 에지를 뺀 값.",
    'measure.phase': "phase는 소스 2 주기에 대한 도 단위 값이며, 소스 1이 앞서면 양수입니다.",
    'measure.pairLevels': "두 소스 파라미터는 진폭의 절반 레벨과 상승 에지를 씁니다. Setup.lss의 레벨 설정은 읽지 않습니다.",
  },
};

/** #45 / M5: a waveform on a time axis. s: a sourceInput result without status. */
export function timeSource(s, ctx) {
  return horizontalUnit(s.unit) === 's' && ctx.fcDomain?.(s.src) !== 'other'
    && !isHistogramSource({ header: s.h, mathOp: ctx.mathOp?.(s.src), fcOp: ctx.fcOp?.(s.src) });
}

const STAMP = ['seconds', 'minutes', 'hours', 'days', 'months', 'year'];
/** Finite, strictly increasing TRIGTIME series of a parsed TRC header, else null (fc-model.js:509–514). */
export function triggerTimes(h) {
  const n = Math.max(1, h?.segmentCount | 0), list = h?.segments, out = [];
  if (n < 2 || !Array.isArray(list) || list.length < n) return null;
  for (let i = 0; i < n; i++) {
    const t = list[i]?.triggerTime;
    if (!Number.isFinite(t) || (i && !(t > out[i - 1]))) return null;
    out.push(t);
  }
  return out;
}
/** Same WAVEDESC TRIGGER_TIME, or either is missing. */
export function sameTrigger(h1, h2) {
  const a = h1?.header?.TRIGGER_TIME, b = h2?.header?.TRIGGER_TIME;
  return !a || !b || STAMP.every((k) => Object.is(a[k], b[k]));
}
/** #45. {pairs: [[i, i]…], warning: null | 'trigger-differs'} or {status: 'unpaired-segments'}. */
export function segmentPairs(h1, h2, { sameSource = false, pairing = 'verified' } = {}) {
  const n1 = Math.max(1, h1.segmentCount | 0), n2 = Math.max(1, h2.segmentCount | 0);
  const all = (n) => Array.from({ length: n }, (_, i) => [i, i]);
  if (n1 === 1 && n2 === 1) return { pairs: all(1), warning: sameSource || sameTrigger(h1, h2) ? null : 'trigger-differs' };
  if (n1 !== n2) return { status: 'unpaired-segments' };
  if (sameSource || pairing === 'byIndex') return { pairs: all(n1), warning: null };
  const t1 = triggerTimes(h1), t2 = triggerTimes(h2);
  return t1 && t2 && t1.every((t, i) => t === t2[i]) ? { pairs: all(n1), warning: null } : { status: 'unpaired-segments' };
}
const pairLevel = (l) => l ? { level: { value: l.value, unit: l.unit }, slope: l.slope,
  hysteresis: { value: l.hysteresis ?? 0, unit: 'percent' } } : {};
/** Canonical edge options of source `which` (0 | 1). Equal options share one job. */
export function edgeOptions(col, which, profile) {
  const enabled = PAIR_PARAMS[col.param]?.atLevel || (col.param === 'skew' && col.skewAtLevel);
  const level = enabled ? col.levels?.[which] : null;
  const custom = level && Object.keys(DEFAULT_PAIR_LEVEL).some((key) => level[key] !== DEFAULT_PAIR_LEVEL[key]);
  return { profile, aggregation: 'last', atLevel: pairLevel(custom ? level : null), retainEvents: false, retainCrossings: true };
}
/** Returns a status, or the pairs and two job parts, for two validated time sources. */
export function pairInput(col, one, two, profile) {
  const names = [one.name, two.name];
  const paired = segmentPairs(one.h, two.h, { sameSource: one.src === two.src, pairing: col.pairing ?? 'verified' });
  if (paired.status) return { names, status: paired.status };
  const segment = Number.isInteger(col.segment) ? col.segment : null;
  if (segment !== null && !paired.pairs[segment]) {
    return { names, status: 'no-segment', vars: { name: one.name, segment: segment + 1 } };
  }
  const pairs = segment === null ? paired.pairs : [paired.pairs[segment]];
  const jobs = [one, two].map((s, k) => {
    const edges = edgeOptions(col, k, profile);
    return { range: { source: s.src, unit: s.unit, window: s.window, revision: s.revision, segment: col.segment },
      tag: JSON.stringify(['pair', profile, edges.atLevel]),
      spec: { source: s.src, window: s.window, edges, edgeBytes: PAIR_EDGE_BYTES,
        ...(segment !== null && { range: { segment } }) } };
  });
  return { names, name: one.name, unit: 's', pairs, warning: paired.warning, jobs, window: one.window,
    stable: Boolean(col.range && col.range.mode !== 'window'), segmentCount: Math.max(one.segmentCount, two.segmentCount) };
}
/** Population statistics over all events of all pairs (Chan merge of per-pair metrics). */
export function mergeStats(metrics) {
  const stats = mergeEdgeMetrics(metrics);
  const { mean, min, max, sdev, count } = stats;
  return { mean, min, max, sdev: count > 1 ? sdev : null, count };
}
/** Per-segment metrics in acquisition order. The runner results and pairs are already ordered. */
export function* pairSegmentMetrics(col, input, result1, result2, profile) {
  const s1 = result1?.segments ?? [], s2 = result2?.segments ?? [];
  let x = 0, y = 0;
  for (const [i, j] of input.pairs) {
    while (s1[x]?.segment < i) x++;
    while (s2[y]?.segment < j) y++;
    const a = s1[x]?.segment === i ? s1[x].edges : null;
    const b = s2[y]?.segment === j ? s2[y].edges : null;
    if (a && b) yield { segment: i, metric: measureEdgePair(a, b,
      { profile, aggregation: 'last', skewAtLevel: Boolean(col.skewAtLevel), retainEvents: false, param: col.param })[col.param] };
  }
}

/** Table numbers from the two settled runner results (compute-jobs `measure`, :206–247). */
export function pairSummary(col, input, result1, result2, profile) {
  const lastSegment = input.pairs.at(-1)?.[0];
  let any = false, last = null, quality = null, earlier = null;
  function* metrics() {
    for (const { segment, metric } of pairSegmentMetrics(col, input, result1, result2, profile)) {
      any = true;
      if (segment === lastSegment) last = metric;
      if (!quality && ['partial-data', 'clipped', 'numeric-overflow'].includes(metric.status)) quality = metric.status;
      if (!earlier && metric.status !== 'ok' && metric.status !== 'no-data') earlier = metric.status;
      yield metric;
    }
  }
  const stats = mergeStats(metrics());
  const value = last?.value ?? null;
  const status = !any ? 'no-data' : !last ? 'last-segment-empty'
    : value === null ? (last.status === 'ok' ? 'no-pairs' : last.status)
    : input.warning ?? (last.status !== 'ok' ? last.status : quality ?? earlier ?? 'ok');
  return { value, ...stats, status };
}
/** Memo: WeakMap(result1) → WeakMap(result2) → Map(settings key), like B1's summaryCache. */
export function pairSummaryCache(fn = pairSummary) {
  const memo = new WeakMap();
  return (col, input, r1, r2, profile) => {
    let byR2 = memo.get(r1);
    if (!byR2) memo.set(r1, byR2 = new WeakMap());
    let m = byR2.get(r2);
    if (!m) byR2.set(r2, m = new Map());
    const k = JSON.stringify([col.param, col.levels ?? null, Boolean(col.skewAtLevel), col.pairing ?? 'verified', profile]);
    if (!m.has(k)) m.set(k, fn(col, input, r1, r2, profile));
    return m.get(k);
  };
}
export const formatDegrees = (v) => Number.isFinite(v) ? `${(Math.abs(v) < 0.005 ? 0 : v).toFixed(2)}${UNIT_SPACE}°` : '—';
