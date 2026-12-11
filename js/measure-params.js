// Parameters that can feed Trend, Track and Histogram Fc, and their units. Ids are measure.js value
// keys and measure-edges parameter keys. Labels: HDO pp.51–53 short names, else lower-case MAUI
// mnemonics (pp.7-60–7-63). Unconfirmed on screen (#44). B7 uses the same ids and labels.
import { combineUnits } from './functions.js';
import { horizontalUnit } from './zoom.js';
const P = (kind, label, unit) => Object.freeze({ kind, label, unit });
export const EVENT_PARAMS = Object.freeze({
  max: P('scalar', 'max', 'v'), min: P('scalar', 'min', 'v'), peakToPeak: P('scalar', 'pkpk', 'v'),
  mean: P('scalar', 'mean', 'v'), rms: P('scalar', 'rms', 'v'), sdev: P('scalar', 'sdev', 'v'),
  area: P('scalar', 'area', 'area'),
  top: P('gate', 'top', 'v'), base: P('gate', 'base', 'v'), amplitude: P('gate', 'ampl', 'v'),
  overshootPlus: P('gate', 'ovsp', '%'), overshootMinus: P('gate', 'ovsn', '%'),
  delay: P('gate', 'delay', 'h'), timeAtLevel: P('gate', 'time@lv', 'h'),
  edgeAtLevel: P('gate', 'edge@lv', 'count'), cycles: P('gate', 'cycl', 'count'),
  period: P('event', 'period', 'h'), frequency: P('event', 'freq', 'Hz'), width: P('event', 'width', 'h'),
  widthN: P('event', 'widn', 'h'), duty: P('event', 'duty', '%'), rise: P('event', 'rise', 'h'),
  fall: P('event', 'fall', 'h'), rise20To80: P('event', 'rise2080', 'h'), fall80To20: P('event', 'fall8020', 'h'),
  halfPeriod: P('event', 'hper', 'h'), periodAtLevel: P('event', 'per@lv', 'h'),
  freqAtLevel: P('event', 'freq@lv', 'Hz'), dutyAtLevel: P('event', 'duty@lv', '%'),
  widthAtLevel: P('event', 'widlv', 'h'),
});
export const AT_LEVEL = new Set(['timeAtLevel', 'edgeAtLevel', 'halfPeriod', 'periodAtLevel', 'freqAtLevel',
  'dutyAtLevel', 'widthAtLevel']);
export function eventParamUnit(param, vUnit = '', hUnit = 's') {
  const h = horizontalUnit(hUnit);
  switch ((Object.hasOwn(EVENT_PARAMS, param) ? EVENT_PARAMS[param].unit : null)) {
    case 'v': return vUnit;
    case 'h': return h;
    case 'Hz': return 'Hz';
    case '%': return '%';
    case 'area': try { return combineUnits(vUnit, h); } catch { return vUnit ? `${vUnit}·${h}` : h; }
    default: return '';
  }
}
/** The fc-model schema defaults of the level fields, under the recipe's non-null values. */
export const withDefaults = (p) => ({ level: 50, levelUnit: 'percent', slope: 'auto', hysteresis: 0,
  ...Object.fromEntries(Object.entries(p).filter(([, v]) => v != null)) });
/** measure-edges atLevel options from recipe params (after withDefaults). */
export function atLevelOf(param, p) {
  if (!AT_LEVEL.has(param)) return {};
  return { level: { value: p.level, unit: p.levelUnit }, slope: p.slope === 'auto' ? undefined : p.slope,
    hysteresis: { value: p.hysteresis, unit: 'percent' } };
}
/** Full-record snapshot to pass to resolveEventParams before creating an Fc. */
export function eventRecipeFromColumn({ op, col, source, profile, level = 50 }) {
  const selected = col.levels?.[0];
  const atLevel = AT_LEVEL.has(col.param);
  return {
    op, sources: [source],
    params: { param: col.param, profile,
      ...(op === 'histogram' && { mode: 'measurement', bins: 64 }),
      ...(atLevel && { level: selected?.value ?? level, levelUnit: selected?.unit ?? 'percent',
        slope: selected?.slope ?? 'auto', hysteresis: selected?.hysteresis ?? 0 }) },
  };
}

export const I18N = {
  en: {
    'measure.menu.trend': "Trend",
    'measure.menu.track': "Track",
    'measure.menu.histogram': "Histogram",
    'measure.menu.edit': "Edit…",
    'measure.menu.needsEvents': "Track needs a per-cycle parameter",
    'measure.menu.needsTime': "Needs a time-domain source",
    'measure.menu.notAvailable': "Not available for this parameter",
    'measure.menu.fcUnavailable': "Function trace creation is unavailable",
  },
  ko: {
    'measure.menu.trend': "추세",
    'measure.menu.track': "트랙",
    'measure.menu.histogram': "히스토그램",
    'measure.menu.edit': "편집…",
    'measure.menu.needsEvents': "트랙에는 주기별 파라미터가 필요합니다",
    'measure.menu.needsTime': "시간 영역 소스가 필요합니다",
    'measure.menu.notAvailable': "이 파라미터에는 쓸 수 없습니다",
    'measure.menu.fcUnavailable': "함수 트레이스를 만들 수 없습니다",
  },
};
