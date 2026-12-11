// Measurements on binned counts. x0 is the first bin centre.
import { CompensatedSum, relativeTo } from './measure.js';
import { modesOfHistogram } from './measure-edges.js';

export const I18N = {
  en: {
    'compute.status.not-histogram': "Needs a histogram source",
    'compute.status.too-many-bins': "Too many bins to read",
    'compute.status.no-crossing': "The peak does not fall below the width level",
    'compute.status.no-peak': "No such peak",
    'compute.status.levels-estimated': "No two clear states; lowest and highest bins used",
    'compute.status.needs-setting': "Needs a setting that Setup.lss does not give",
    'measure.histogramBins': "Saved histogram traces are read with each sample at the centre of its bin (unconfirmed).",
    'measure.histogramArgs': "Unless set, pctl and fwxx use half and xapk the highest peak.",
  },
  ko: {
    'compute.status.not-histogram': "히스토그램 소스가 필요함",
    'compute.status.too-many-bins': "읽을 빈이 너무 많음",
    'compute.status.no-crossing': "봉우리가 폭 레벨 아래로 내려가지 않음",
    'compute.status.no-peak': "해당 봉우리 없음",
    'compute.status.levels-estimated': "뚜렷한 두 상태가 없어 최저·최고 빈을 씀",
    'compute.status.needs-setting': "Setup.lss에 없는 설정이 필요함",
    'measure.histogramBins': "저장된 히스토그램 트레이스는 각 샘플을 빈의 가운데로 읽습니다(추정).",
    'measure.histogramArgs': "따로 정하지 않으면 pctl과 fwxx는 절반, xapk는 가장 높은 봉우리를 씁니다.",
  },
};

export const MAX_HISTOGRAM_BINS = 2 ** 22;
export const HISTOGRAM_CODES = Object.freeze(['not-histogram', 'too-many-bins', 'no-crossing', 'no-peak', 'levels-estimated', 'needs-setting']);
const H = (label, count = false, field = null) => Object.freeze({ label, count, field });
export const HISTOGRAM_PARAMS = Object.freeze({
  hmean: H('hmean'), hmedian: H('hmedi'), hrms: H('hrms'), sigma: H('sigma'),
  low: H('low'), high: H('high'), range: H('range'), totp: H('totp', true),
  maxp: H('maxp', true), mode: H('mode'), popatx: H('popatx', true, 'x'),
  pctl: H('pctl', false, 'percent'), pks: H('pks', true), xapk: H('xapk', false, 'rank'),
  fwhm: H('fwhm'), fwxx: H('fwxx', false, 'percent'),
  hbase: H('hbase'), htop: H('htop'), hampl: H('hampl'),
});

export function isHistogramSource({ header, fcOp, mathOp }) {
  // Read either a parsed TRC header or a trace carrying that header.
  const descriptor = header?.header?.header ?? header?.header;
  return descriptor?.RECORD_TYPE_NAME === 'histogram' || fcOp === 'histogram' || mathOp === 'histogram';
}

export function histogramArgs(param, args) {
  const field = Object.hasOwn(HISTOGRAM_PARAMS, param) ? HISTOGRAM_PARAMS[param].field : null;
  const value = field && args?.[field];
  if (!Number.isFinite(value)) return null;
  if (field === 'percent' && (value < 0 || value > 100)) return null;
  if (field === 'rank' && (!Number.isSafeInteger(value) || value < 1)) return null;
  return { [field]: value };
}

function* peaks(counts) {
  for (let i = 0; i < counts.length;) {
    const first = i++, height = counts[first];
    while (i < counts.length && counts[i] === height) i++;
    if (height > (counts[first - 1] ?? 0) && height > (counts[i] ?? 0)) {
      yield { first, last: i - 1, height };
    }
  }
}

// Select by height without allocating a list proportional to the bin count.
function rankedPeak(counts, rank, maximum) {
  if (rank === 1) {
    for (const peak of peaks(counts)) if (peak.height === maximum) return peak;
    return null;
  }
  if (rank > Math.ceil(counts.length / 2)) return null;
  // Positive IEEE 754 values sort in byte order. Select one byte per scan.
  const bits = new DataView(new ArrayBuffer(8));
  const buckets = new Uint32Array(256);
  let high = 0, prefix = 0;
  for (let byte = 0; byte < 8; byte++) {
    if (byte === 4) { high = prefix; prefix = 0; }
    const shift = 8 * (3 - byte % 4);
    const offset = byte < 4 ? 0 : 4;
    buckets.fill(0);
    for (const { height } of peaks(counts)) {
      bits.setFloat64(0, height);
      if (offset && bits.getUint32(0) !== high) continue;
      const word = bits.getUint32(offset);
      if (byte % 4 && (word >>> (shift + 8)) !== prefix) continue;
      buckets[(word >>> shift) & 255]++;
    }
    let digit = 255;
    while (digit >= 0 && rank > buckets[digit]) rank -= buckets[digit--];
    if (digit < 0) return null;
    prefix = ((prefix << 8) | digit) >>> 0;
  }
  bits.setUint32(0, high);
  bits.setUint32(4, prefix);
  const height = bits.getFloat64(0);
  for (const peak of peaks(counts)) if (peak.height === height && --rank === 0) return peak;
  return null;
}

function peakWidth(counts, peak, percent) {
  const level = percent / 100, relativeHeight = (i) => counts[i] / peak.height;
  let left = peak.first - 1, right = peak.last + 1;
  while (left >= 0 && relativeHeight(left) >= level) left--;
  while (right < counts.length && relativeHeight(right) >= level) right++;
  if (left < 0 || right === counts.length) return null;
  const crossing = (outer, inner) => {
    const height = relativeHeight(outer);
    return (level - height) / (relativeHeight(inner) - height);
  };
  const lo = left + crossing(left, left + 1);
  const hi = right - crossing(right, right - 1);
  return hi - lo;
}

export function histogramParameter(param, { counts, x0, width }, args = {}) {
  const result = (value, status = 'ok') => Number.isFinite(value) || value === null
    ? { value, status } : { value: null, status: 'numeric-overflow' };
  const center = (i) => x0 + i * width;
  let first = -1, last = -1, mode = -1, maximum = 0;
  const population = new CompensatedSum();
  for (let i = 0; i < counts.length; i++) {
    const n = counts[i];
    if (!Number.isFinite(n) || n < 0) return result(null, 'not-histogram');
    if (n === 0) continue;
    if (first < 0) first = i;
    last = i;
    if (n > maximum) { maximum = n; mode = i; }
    population.add(n);
  }
  if (first < 0) return result(null, 'no-data');
  const total = population.value();
  const rankBin = (r) => {
    const rank = Math.min(total, Math.max(1, r));
    const sum = new CompensatedSum();
    for (let i = first; i <= last; i++) {
      sum.add(counts[i]);
      if (sum.value() >= rank) return center(i);
    }
    return center(last);
  };
  const arg = histogramArgs(param, args);
  switch (param) {
    case 'hmean':
    case 'hrms':
    case 'sigma': {
      const scale = Math.max(Math.abs(center(first)), Math.abs(center(last)));
      if (!scale) return result(0);
      const sum = new CompensatedSum(), mass = new CompensatedSum();
      const anchor = center(first);
      const normalized = (i) => param === 'sigma' ? relativeTo(center(i), anchor, scale) : center(i) / scale;
      for (let i = first; i <= last; i++) {
        const weight = counts[i] / maximum, x = normalized(i);
        mass.add(weight);
        sum.add(weight * (param === 'hrms' ? x * x : x));
      }
      const mean = sum.value() / mass.value();
      if (param === 'hrms') return result(Math.min(1, Math.sqrt(mean)) * scale);
      if (param === 'hmean') return result(mean * scale);
      const variance = new CompensatedSum();
      for (let i = first; i <= last; i++) {
        variance.add(counts[i] / maximum * (normalized(i) - mean) ** 2);
      }
      return result(Math.min(1, Math.sqrt(variance.value() / mass.value())) * scale);
    }
    case 'hmedian': {
      if (!Number.isFinite(total)) return result(null, 'numeric-overflow');
      if (total < 1) return result(center(first));
      const rank = (total + 1) / 2;
      const lo = rankBin(Math.floor(rank)), hi = rankBin(Math.ceil(rank));
      return result(Number.isFinite(lo + hi) ? (lo + hi) / 2 : lo / 2 + hi / 2);
    }
    case 'pctl':
      return Number.isFinite(total) ? result(rankBin(Math.ceil((arg?.percent ?? 50) / 100 * total)))
        : result(null, 'numeric-overflow');
    case 'low': return result(center(first) - width / 2);
    case 'high': return result(center(last) + width / 2);
    case 'range': return result((last - first + 1) * width);
    case 'totp': return result(total);
    case 'maxp': return result(maximum);
    case 'mode': return result(center(mode));
    case 'popatx': {
      if (!arg) return result(null, 'needs-setting');
      const left = x0 - width / 2, right = center(counts.length - 1) + width / 2;
      if (arg.x < left || arg.x > right) return result(0);
      let lo = 0, hi = counts.length - 1;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (arg.x < center(mid) + width / 2) hi = mid;
        else lo = mid + 1;
      }
      return result(counts[lo]);
    }
    case 'pks': {
      let n = 0;
      for (const peak of peaks(counts)) if (peak) n++;
      return result(n);
    }
    case 'xapk': {
      const peak = rankedPeak(counts, arg?.rank ?? 1, maximum);
      return peak ? result(center((peak.first + peak.last) / 2)) : result(null, 'no-peak');
    }
    case 'fwhm':
    case 'fwxx': {
      const peak = rankedPeak(counts, 1, maximum);
      const span = peakWidth(counts, peak, arg?.percent ?? 50);
      return span === null ? result(null, 'no-crossing') : result(span * width);
    }
    case 'hbase':
    case 'htop':
    case 'hampl': {
      const modes = modesOfHistogram(counts, x0, width);
      const base = modes?.base ?? center(first), top = modes?.top ?? center(last);
      return result(param === 'hbase' ? base : param === 'htop' ? top : top - base, modes ? 'ok' : 'levels-estimated');
    }
    default: return result(null, 'not-computed');
  }
}

/** Summarize one histogram value per segment using the table's scalar statistics. */
export function histogramSummary(result, param, args, count, last, summarize) {
  let lastStatus = null;
  const segments = [];
  for (const segment of result?.segments ?? []) {
    if (!segment.histogram) continue;
    const { value, status } = histogramParameter(param, segment.histogram, args);
    if (segment.segment === last) lastStatus = status;
    segments.push({ segment: segment.segment, measurements: { ...segment.measurements, values: { [param]: value } } });
  }
  const summary = summarize({ segments }, param, count, last);
  if (lastStatus && lastStatus !== 'ok') summary.status = lastStatus;
  return summary;
}

export function histogramSummaryCache(fn) {
  const memo = new WeakMap();
  return (result, param, args, count, last) => {
    let byParam = memo.get(result);
    if (!byParam) memo.set(result, byParam = new Map());
    const key = JSON.stringify([param, args, count, last]);
    if (!byParam.has(key)) byParam.set(key, fn(result, param, args, count, last));
    return byParam.get(key);
  };
}
