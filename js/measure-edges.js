// Measurements of one uniformly sampled segment. The caller selects the gate and aligns sources.
// Pass 1: createLevelAccumulator(), push every chunk, then call result().
// Pass 2: createEdgeAccumulator(levels, {t0, dt, ...}), replay the same samples and clipping
// metadata in order, then call result(). Chunk boundaries can differ between passes.
// Pair two finished edge results with measureEdgePair(). Times are seconds relative to trigger.

const BIN_COUNT = 256;
const FINE_BINS = 4096;
const MODE_RADIUS = 10;
export const LEVEL_ACCUMULATOR_BYTES = 4 * 8 * FINE_BINS + 32 * 1024;

function checkChunk(samples, { clipped = false, codes } = {}) {
  if (!(samples instanceof Float32Array || samples instanceof Float64Array)) {
    throw new TypeError('samples must be a Float32Array or Float64Array');
  }
  if (typeof clipped !== 'boolean' && clipped?.length !== samples.length) {
    throw new RangeError('clipping flags must cover the chunk');
  }
  if (codes !== undefined && codes?.length !== samples.length) {
    throw new RangeError('codes must cover the chunk');
  }
}

function isClipped(sample, index, { clipped, codes }, range) {
  if (clipped === true || clipped?.[index]) return true;
  if (!range) return false;
  const code = codes === undefined ? sample : codes[index];
  return code <= range.min || code >= range.max;
}

function weightedMean(a, b, fraction) {
  if (fraction === 0) return a;
  if (fraction === 1) return b;
  const difference = b - a;
  if (!Number.isFinite(difference)) return a * (1 - fraction) + b * fraction;
  return fraction <= 0.5 ? a + difference * fraction : b - difference * (1 - fraction);
}

function histogramWidth(min, max) {
  const halfSpan = max / 2 - min / 2;
  return Math.max(Number.MIN_VALUE, 2 ** (Math.ceil(Math.log2(halfSpan)) - 10));
}

function scaledDifference(sample, origin, width) {
  const difference = sample - origin;
  return Number.isFinite(difference) ? difference / width : sample / width - origin / width;
}

function addToBin(counts, centers, index, count, center) {
  const total = counts[index] + count;
  centers[index] = counts[index] ? weightedMean(centers[index], center, count / total) : center;
  counts[index] = total;
}

function peakCentroid(counts, centers, peak) {
  let count = 0;
  let center = 0;
  for (let i = Math.max(0, peak - MODE_RADIUS); i <= Math.min(counts.length - 1, peak + MODE_RADIUS); i++) {
    if (!counts[i]) continue;
    center = count ? weightedMean(center, centers[i], counts[i] / (count + counts[i])) : centers[i];
    count += counts[i];
  }
  return { count, center };
}

// Top and Base must dominate the histogram. Beyond the pair, only lighter structure near a level
// (overshoot, ringing, noise codes) may remain. Coherent sampling or few ADC codes give a comb of
// narrow peaks between the levels. Such a comb must hold less than the smaller level, or each
// level must outweigh every tooth of it by TOOTH_RATIO: a few-code pulse puts its plateau in one
// code, while equal comb teeth look heavier at a level only where several merge into one peak.
const NEAR_LEVEL = 0.3;
const FAR_PEAK = 0.4;
const COMB_PEAK = 0.25;
const COMB_MASS = 0.8;
const TOOTH_RATIO = 1.5;

function sharpest(counts, bin) {
  let most = 0;
  for (let i = Math.max(0, bin - MODE_RADIUS); i <= Math.min(counts.length - 1, bin + MODE_RADIUS); i++) {
    most = Math.max(most, counts[i]);
  }
  return most;
}

function dominates(peaks, counts, lower, upper) {
  const reach = NEAR_LEVEL * (upper.bin - lower.bin);
  const height = Math.min(lower.height, upper.height);
  let comb = 0;
  let tooth = 0;
  for (const peak of peaks) {
    if (peak.bin > lower.bin + reach && peak.bin < upper.bin - reach) {
      comb = Math.max(comb, peak.height);
      tooth = Math.max(tooth, peak.count);
    }
    if (peak.bin >= lower.bin && peak.bin <= upper.bin) continue;
    const level = peak.bin < lower.bin ? lower : upper;
    if (peak.height >= (Math.abs(peak.bin - level.bin) <= reach ? level.height : FAR_PEAK * height)) return false;
  }
  if (comb < COMB_PEAK * height) return true;
  let between = 0;
  let spike = 0;
  for (let i = Math.floor(lower.bin + reach) + 1; i < upper.bin - reach; i++) {
    between += counts[i];
    spike = Math.max(spike, counts[i]);
  }
  const level = Math.min(lower.count, upper.count);
  if (between < COMB_MASS * level) return true;
  // Compare like with like: peak sums, then single bins.
  return level >= TOOTH_RATIO * tooth
    && Math.min(sharpest(counts, lower.bin), sharpest(counts, upper.bin)) >= TOOTH_RATIO * spike;
}

function findModes(counts, centers, finite) {
  const density = new Float64Array(BIN_COUNT);
  for (let i = 0; i < BIN_COUNT; i++) {
    for (let j = Math.max(0, i - MODE_RADIUS); j <= Math.min(BIN_COUNT - 1, i + MODE_RADIUS); j++) {
      const distance = (j - i) / (MODE_RADIUS + 1);
      density[i] += counts[j] * (1 - distance * distance) ** 2;
    }
  }
  const peaks = [];
  for (let i = 0; i < BIN_COUNT;) {
    const left = i++;
    while (i < BIN_COUNT && density[i] === density[left]) i++;
    const height = density[left];
    if (height > (density[left - 1] ?? 0) && height > (density[i] ?? 0)) {
      const bin = Math.floor((left + i - 1) / 2);
      const { count, center } = peakCentroid(counts, centers, bin);
      if (count >= finite * 0.01) peaks.push({ bin, height, count, center });
    }
  }
  peaks.sort((a, b) => b.height - a.height || a.bin - b.bin);
  for (let i = 0; i < peaks.length; i++) {
    for (let j = i + 1; j < peaks.length; j++) {
      const a = peaks[i];
      const b = peaks[j];
      const [lower, upper] = a.bin < b.bin ? [a, b] : [b, a];
      if (upper.bin - lower.bin <= 2 * MODE_RADIUS || lower.count + upper.count < finite * 0.15) continue;
      // A broad valley separates states even when a sparsely sampled ramp has empty bins.
      const third = Math.floor((upper.bin - lower.bin) / 3);
      let valley = 0;
      for (let k = 0; k < third; k++) valley += density[lower.bin + third + k];
      if (valley < third * Math.min(lower.height, upper.height) / 5 && dominates(peaks, counts, lower, upper)) {
        return { base: lower.center, top: upper.center };
      }
    }
  }
  return null;
}

/** Two-state levels of bins with counts at centres x0 + i * width. */
export function modesOfHistogram(counts, x0, width) {
  let first = -1, last = -1, maximum = 0;
  for (let i = 0; i < counts.length; i++) {
    if (!(counts[i] > 0)) continue;
    if (first < 0) first = i;
    last = i;
    maximum = Math.max(maximum, counts[i]);
  }
  if (first < 0 || first === last) return null;
  const rebinned = new Float64Array(BIN_COUNT), centroids = new Float64Array(BIN_COUNT);
  let total = 0;
  for (let i = first; i <= last; i++) {
    if (!(counts[i] > 0)) continue;
    const weight = counts[i] / maximum;
    const bin = Math.floor(BIN_COUNT * ((i - first + 0.5) / (last - first + 1)));
    addToBin(rebinned, centroids, bin, weight, x0 + i * width);
    total += weight;
  }
  return findModes(rebinned, centroids, total);
}

/**
 * Fine bins use a dyadic grid independent of the sample order. Rebin over the
 * observed range at result time before smoothing and locating the two modes.
 *
 * push(samples, {clipped, codes}): clipped is a boolean for the entire chunk or an array
 * of per-sample flags. clipRange gives inclusive rails of verified clipping in raw code
 * units. Supply matching codes for calibrated samples, or omit codes if samples are
 * already in code units. Finite clipped samples contribute their observed values.
 */
export function createLevelAccumulator({ clipRange = null } = {}) {
  if (clipRange && !(Number.isFinite(clipRange.min) && Number.isFinite(clipRange.max)
      && clipRange.min < clipRange.max)) {
    throw new RangeError('clipRange must have finite min and max rails in increasing order');
  }
  let counts = new Float64Array(FINE_BINS);
  let centers = new Float64Array(FINE_BINS);
  let width = 0;
  let min = Infinity;
  let max = -Infinity;
  let origin = 0;
  let points = 0;
  let finite = 0;
  let clipped = 0;
  const range = clipRange ? { min: clipRange.min, max: clipRange.max } : null;
  const slot = (coordinate) => coordinate & (FINE_BINS - 1);

  function resize(nextWidth, previousMin, previousMax) {
    // A grid boundary near the data keeps indices precise even at a large DC offset.
    const reference = width ? origin : previousMin;
    const nextOrigin = reference - reference % nextWidth;
    if (width) {
      const nextCounts = new Float64Array(FINE_BINS);
      const nextCenters = new Float64Array(FINE_BINS);
      const start = Math.floor(scaledDifference(previousMin, origin, width));
      const end = Math.floor(scaledDifference(previousMax, origin, width));
      const shift = scaledDifference(origin, nextOrigin, nextWidth);
      for (let bin = start; bin <= end; bin++) {
        const i = slot(bin);
        if (!counts[i]) continue;
        const destination = slot(Math.floor(shift + bin * (width / nextWidth)));
        addToBin(nextCounts, nextCenters, destination, counts[i], centers[i]);
      }
      counts = nextCounts;
      centers = nextCenters;
    } else {
      addToBin(counts, centers, slot(Math.floor(scaledDifference(reference, nextOrigin, nextWidth))),
        finite - 1, reference);
    }
    width = nextWidth;
    origin = nextOrigin;
  }

  function modesOverRange() {
    const rebinned = new Float64Array(BIN_COUNT);
    const centroids = new Float64Array(BIN_COUNT);
    const lo = scaledDifference(min, origin, width);
    const hi = scaledDifference(max, origin, width);
    for (let bin = Math.floor(lo); bin <= Math.floor(hi); bin++) {
      const i = slot(bin);
      if (!counts[i]) continue;
      const coordinate = Math.floor(BIN_COUNT * ((bin + 0.5 - lo) / (hi - lo)));
      const destination = Math.max(0, Math.min(BIN_COUNT - 1, coordinate));
      addToBin(rebinned, centroids, destination, counts[i], centers[i]);
    }
    return findModes(rebinned, centroids, finite);
  }

  return {
    push(samples, options = {}) {
      checkChunk(samples, options);
      points += samples.length;
      for (let i = 0; i < samples.length; i++) {
        const sample = samples[i];
        if (isClipped(sample, i, options, range)) clipped++;
        if (!Number.isFinite(sample)) continue;
        finite++;
        if (sample < min || sample > max) {
          const previousMin = min;
          const previousMax = max;
          min = Math.min(min, sample);
          max = Math.max(max, sample);
          if (min < max) {
            const nextWidth = histogramWidth(min, max);
            if (nextWidth > width) resize(nextWidth, previousMin, previousMax);
          }
        }
        if (width) addToBin(counts, centers, slot(Math.floor(scaledDifference(sample, origin, width))), 1, sample);
      }
    },

    result() {
      const modes = width ? modesOverRange() : null;
      const base = finite ? (modes?.base ?? min) : null;
      const top = finite ? (modes?.top ?? max) : null;
      const span = finite ? top - base : null;
      const flags = [];
      if (clipped) flags.push('clipped');
      if (finite !== points) flags.push('partial-data');
      if (span === Infinity) flags.push('numeric-overflow');
      const method = modes ? 'bimodal' : !finite ? 'no-data' : min === max ? 'flat' : 'min-max';
      return {
        base, top, amplitude: span === Infinity ? null : span, method,
        levelsEstimated: method === 'min-max',
        min: finite ? min : null, max: finite ? max : null,
        points, finite, clipped, clipRange: range ? { ...range } : null,
        flags, status: finite ? (flags[0] ?? (method === 'flat' ? 'flat' : 'ok')) : 'no-data',
      };
    },
  };
}

function resolveLevel(levels, { value, unit = 'percent' }, isWidth = false) {
  const description = isWidth ? 'hysteresis' : 'level';
  if (!Number.isFinite(value) || (isWidth && value < 0)) {
    throw new RangeError(`${description} must have a finite value`);
  }
  if (unit === 'absolute') return value;
  if (unit !== 'percent' || value < 0 || value > 100) {
    throw new RangeError(`${description} must be absolute or from 0 to 100 percent`);
  }
  if (!levels.finite) return isWidth ? 0 : null;
  const fraction = value / 100;
  if (!isWidth) return weightedMean(levels.base, levels.top, fraction);
  // This returns a half-width so a very large finite waveform span need not overflow.
  const amplitude = levels.top - levels.base;
  return Number.isFinite(amplitude) ? amplitude * (fraction / 2)
    : levels.top * (fraction / 2) - levels.base * (fraction / 2);
}

function halfBand(levels, hysteresis) {
  const resolved = resolveLevel(levels, hysteresis, true);
  return hysteresis.unit === 'absolute' ? resolved / 2 : resolved;
}

function fractionBetween(level, a, b) {
  const span = b - a;
  return Number.isFinite(span) ? (level - a) / span : (level / 2 - a / 2) / (b / 2 - a / 2);
}

// A crossing candidate retains its interpolated center time while awaiting confirmation.
// Contacts at the exact level retain the first contact index until the exit side is known.
class CrossingDetector {
  closed = null;
  previousEdge = null;
  olderEdge = null;
  firstRising = null;
  firstFalling = null;
  firstValid = null;
  valid = 0;
  selectedCount = 0;
  listeners = [];
  previous = null;
  previousClipped = false;
  contact = null;
  candidate = null;
  armed = null;

  constructor(level, halfWidth) {
    this.level = level;
    this.low = level - halfWidth;
    this.high = level + halfWidth;
  }

  gap() {
    this.previous = this.contact = this.candidate = this.armed = null;
  }

  push(sample, index, clipped, run) {
    this.closed = null;
    const { level, previous, previousClipped } = this;
    if (sample === level) {
      if (previous !== null && this.contact === null) {
        this.contact = { index, clipped: clipped || previousClipped };
      } else if (this.contact && clipped) {
        this.contact.clipped = true;
      }
      return;
    }

    const side = sample > level ? 'high' : 'low';
    if (previous !== null && (previous > level) !== (side === 'high')) {
      this.candidate = null;
      if (this.armed !== null && side !== this.armed) {
        const contact = this.contact;
        this.candidate = {
          index: contact?.index ?? (index - 1 + fractionBetween(level, previous, sample)),
          slope: side === 'high' ? 'rising' : 'falling',
          valid: !(clipped || previousClipped || contact?.clipped),
          run,
        };
      }
    }
    if (side === 'high' ? sample >= this.high : sample <= this.low) {
      if (this.candidate) this.close(this.candidate);
      this.candidate = null;
      this.armed = side;
    }
    this.previous = sample;
    this.previousClipped = clipped;
    this.contact = null;
  }

  close(edge) {
    this.closed = edge;
    if (edge.valid) {
      this.valid++;
      this.firstValid ??= edge;
      if (edge.slope === 'rising') this.firstRising ??= edge;
      else this.firstFalling ??= edge;
    }
    for (const listener of this.listeners) listener(edge, this.previousEdge, this.olderEdge);
    this.olderEdge = this.previousEdge;
    this.previousEdge = edge;
  }

  status(otherwise) {
    return this.valid > 1 ? otherwise : this.valid ? 'one-edge' : 'no-edges';
  }
}

function consecutive(a, b) {
  return a?.valid && b.valid && a.run === b.run && a.slope !== b.slope && a.index < b.index;
}

// Include array slots, result snapshots and headroom above the retained object sizes.
const EVENT_BYTES = 112;
const CROSSING_BYTES = 88;
const RANGE_BYTES = 88;
// At most one record for each of the 15 metrics, both crossing lists, and a coverage record
// can be retained on a sample. The worker buys at least this much credit before resuming.
export const EDGE_SAMPLE_BYTES = 15 * EVENT_BYTES + 2 * CROSSING_BYTES + RANGE_BYTES;

class EventMetric {
  count = 0;
  last = null;
  mean = null;
  scale = 0;
  variance = 0;
  min = Infinity;
  max = -Infinity;
  overflow = false;

  constructor(retain, account, observe = null) {
    this.events = retain ? [] : null;
    this.account = account;
    this.observe = observe;
  }

  add(value, start, end) {
    if (!Number.isFinite(value)) {
      this.overflow = true;
      return;
    }
    this.observe?.(value, start, end);
    if (this.events) {
      this.account(EVENT_BYTES);
      this.events.push({ value, start, end });
    }
    this.merge({ count: 1, min: value, max: value, mean: value, last: value, sdev: 0 });
  }

  merge({ count, min, max, mean, last, sdev }) {
    if (!count) return;
    const scale = Math.max(this.scale, Math.abs(min), Math.abs(max));
    const fraction = count / (this.count + count);
    if (scale) {
      const delta = scaledDifference(mean, this.mean ?? mean, scale);
      this.variance = (1 - fraction) * (this.variance * (this.scale / scale) ** 2 + fraction * delta ** 2)
        + fraction * (sdev / scale) ** 2;
    }
    this.scale = scale;
    this.count += count;
    this.mean = this.count === count ? mean : weightedMean(this.mean, mean, fraction);
    this.last = last;
    this.min = Math.min(this.min, min);
    this.max = Math.max(this.max, max);
  }

  result(aggregation, status, warning) {
    const { last, mean, count, min, max } = this;
    return {
      value: aggregation === 'last' ? last : mean, mean, last, count,
      min: count ? min : null, max: count ? max : null,
      sdev: count ? this.scale * Math.min(1, Math.sqrt(this.variance)) : null,
      events: this.events ? this.events.slice() : [],
      status: warning ?? (this.overflow ? 'numeric-overflow' : count ? 'ok' : status),
    };
  }
}

export function mergeEdgeMetrics(metrics) {
  const metric = new EventMetric(false);
  for (const entry of metrics) if (entry) metric.merge(entry);
  return metric.result('last', 'no-data');
}

function transitionTracker(lower, upper, rise, fall) {
  if (!(lower.level < upper.level)) return () => {};
  let riseStart = null;
  let fallStart = null;

  function low(edge) {
    if (edge.slope === 'rising') riseStart = edge.valid ? edge : null;
    else {
      riseStart = null;
      if (completes(fallStart, edge)) fall(fallStart, edge);
      fallStart = null;
    }
  }

  function high(edge) {
    if (edge.slope === 'falling') fallStart = edge.valid ? edge : null;
    else {
      fallStart = null;
      if (completes(riseStart, edge)) rise(riseStart, edge);
      riseStart = null;
    }
  }

  function completes(start, end) {
    return start?.valid && end.valid && start.run === end.run && start.index < end.index;
  }

  return () => {
    const a = lower.closed;
    const b = upper.closed;
    if (!a && !b) return;
    if (!b || (a && (a.index < b.index || (a.index === b.index && a.slope === 'rising')))) {
      low(a);
      if (b) high(b);
    } else {
      high(b);
      if (a) low(a);
    }
  };
}

function validateOptions(profile, aggregation, slope) {
  if (profile !== 'hdo' && profile !== 'wavesurfer') throw new RangeError('unknown profile');
  if (aggregation !== 'mean' && aggregation !== 'last') throw new RangeError('unknown aggregation');
  if (slope !== undefined && slope !== 'rising' && slope !== 'falling') {
    throw new RangeError('slope must be rising or falling');
  }
}

function overshoot(upper, lower, base, top) {
  const difference = upper - lower;
  const amplitude = top - base;
  if (Number.isFinite(difference) && Number.isFinite(amplitude)) return 100 * (difference / amplitude);
  return 100 * ((upper / 2 - lower / 2) / (top / 2 - base / 2));
}

/**
 * Edge pass. Defaults: HDO profile, last-event aggregation, 50% at-level, Duty above 50%.
 * A level or hysteresis is {value, unit: 'percent' | 'absolute'}. Hysteresis is the
 * full band width. Supply an absolute width for PACU DIV after converting with the
 * source's vertical units per division. Standard hysteresis defaults to zero except
 * WaveSurfer Width/WidthN/Duty (22% of amplitude, pp. 64, 66).
 *
 * atLevel: {level, slope, hysteresis} controls the @level parameters and Half period.
 * The optional slope fixes cycle/width opening polarity, chooses high/low Duty@level,
 * and filters Time/Edge@level. Time@level otherwise takes the first edge of either
 * slope, Edge@level counts rising edges, and Half period uses both starting slopes.
 * Rise/Fall use their fixed 10/90 and 20/80 boundaries with zero hysteresis.
 *
 * Every parameter reports its value, statistics, status and optional events.
 * Set retainEvents to false for a table that only needs statistics.
 * retainCrossings keeps the crossing lists, coverage and phase reference periods.
 * observe(name, value) and onEvent(name, value, start, end) receive finite cycle events.
 * cycleLimit > 0 reports cycleSpan, the first run of up to that many whole 50% cycles.
 * Only complete events are returned. Count and level measurements have one gate-wide
 * event per acquisition. thresholds reports the calibrated crossing levels, and
 * crossings reports both polarities with interpolated times.
 */
export function createEdgeAccumulator(levels, {
  t0 = 0, dt = 1, profile = 'hdo', aggregation = 'last', dutySide = 'high',
  hysteresis, atLevel = {}, retainEvents = true, retainCrossings = retainEvents, account = () => {},
  cycleLimit = 0, observe = null, onEvent = null,
} = {}) {
  validateOptions(profile, aggregation, atLevel.slope);
  if (!Number.isSafeInteger(cycleLimit) || cycleLimit < 0) throw new RangeError('cycleLimit must be a whole number');
  if (observe !== null && typeof observe !== 'function') throw new TypeError('observe must be a function');
  if (!Number.isFinite(t0) || !Number.isFinite(dt) || dt <= 0) {
    throw new RangeError('t0 must be finite and dt must be positive and finite');
  }
  if (dutySide !== 'high' && dutySide !== 'low') throw new RangeError('dutySide must be high or low');
  const time = (index) => t0 + index * dt;
  const gateEnd = time(Math.max(0, levels.points - 1));
  if (!Number.isFinite(gateEnd)) throw new RangeError('segment end time must be finite');

  const detectors = [];
  function detector(level, halfWidth = 0) {
    const existing = detectors.find((entry) => entry.level === level
      && entry.low === level - halfWidth && entry.high === level + halfWidth);
    if (existing) return existing;
    const entry = new CrossingDetector(level, halfWidth);
    detectors.push(entry);
    return entry;
  }
  const percent = (value) => resolveLevel(levels, { value });
  const standard = detector(percent(50), hysteresis ? halfBand(levels, hysteresis) : 0);
  const pulse = detector(percent(50), halfBand(levels, hysteresis ?? { value: profile === 'wavesurfer' ? 22 : 0 }));
  const custom = detector(resolveLevel(levels, atLevel.level ?? { value: 50 }),
    halfBand(levels, atLevel.hysteresis ?? hysteresis ?? { value: 0 }));
  const atLevelSlope = atLevel.slope;
  const low10 = detector(percent(10));
  const low20 = detector(percent(20));
  const high80 = detector(percent(80));
  const high90 = detector(percent(90));
  const makeMetric = (name, retain = retainEvents) => new EventMetric(retain, account,
    (observe || onEvent) && ((value, start, end) => {
      observe?.(name, value);
      onEvent?.(name, value, start, end);
    }));
  const duration = (metric) => (a, b, value = (b.index - a.index) * dt) => {
    metric.add(value, time(a.index), time(b.index));
  };
  const periods = makeMetric('period', retainEvents || retainCrossings);
  const frequencies = makeMetric('frequency');
  const duties = makeMetric('duty');
  const widths = makeMetric('width');
  const negativeWidths = makeMetric('widthN');
  const customPeriods = makeMetric('periodAtLevel');
  const customFrequencies = makeMetric('freqAtLevel');
  const customDuties = makeMetric('dutyAtLevel');
  const customWidths = makeMetric('widthAtLevel');
  const halfPeriods = makeMetric('halfPeriod');
  const rises = makeMetric('rise');
  const falls = makeMetric('fall');
  const rises20To80 = makeMetric('rise20To80');
  const falls80To20 = makeMetric('fall80To20');
  const reference = new EventMetric(retainEvents || retainCrossings, account);
  const outer = transitionTracker(low10, high90, duration(rises), duration(falls));
  const inner = transitionTracker(low20, high80, duration(rises20To80), duration(falls80To20));

  // HDO uses the first valid crossing's slope. WaveSurfer starts rising.
  const opening = (detector) => profile === 'wavesurfer' ? 'rising' : detector.firstValid?.slope;
  const customOpening = () => atLevelSlope ?? opening(custom);
  const customDutySide = atLevelSlope === undefined ? dutySide : atLevelSlope === 'rising' ? 'high' : 'low';
  const dutyFor = (a, middle, b, side) => {
    const firstPart = (a.slope === 'rising') === (side === 'high');
    return 100 * ((firstPart ? middle.index - a.index : b.index - middle.index) / (b.index - a.index));
  };
  let cycleSpan = null;
  let cycleEnd = null;
  let cycleOpen = cycleLimit > 0;
  // HDO RMS/Sdev: consecutive whole cycles from the first, up to cycleLimit (HDO p. 52).
  const trackCycle = (a, b) => {
    if (!cycleOpen) return;
    if (!cycleSpan) cycleSpan = { start: a.index, end: b.index, count: 1 };
    else if (a !== cycleEnd) { cycleOpen = false; return; }
    else { cycleSpan.end = b.index; cycleSpan.count++; }
    cycleEnd = b;
    if (cycleSpan.count >= cycleLimit) cycleOpen = false;
  };
  const addPeriod = duration(periods);
  const addFrequency = duration(frequencies);
  const addReference = duration(reference);
  standard.listeners.push((b, middle, a) => {
    if (!middle || !consecutive(a, middle) || !consecutive(middle, b)) return;
    const slope = opening(standard);
    if (a.slope === slope) {
      const value = (b.index - a.index) * dt;
      addPeriod(a, b, value);
      addFrequency(a, b, 1 / value);
      trackCycle(a, b);
    } else if (retainCrossings && a.slope === 'rising') addReference(a, b);
  });

  const addWidth = duration(widths);
  const addNegativeWidth = duration(negativeWidths);
  const addDuty = duration(duties);
  pulse.listeners.push((b, middle, a) => {
    if (!consecutive(middle, b)) return;
    const slope = opening(pulse);
    if (middle.slope === slope) addWidth(middle, b);
    if (middle.slope === 'falling') addNegativeWidth(middle, b);
    if (a?.slope === slope && consecutive(a, middle)) addDuty(a, b, dutyFor(a, middle, b, dutySide));
  });

  const addHalfPeriod = duration(halfPeriods);
  const addCustomWidth = duration(customWidths);
  const addCustomPeriod = duration(customPeriods);
  const addCustomFrequency = duration(customFrequencies);
  const addCustomDuty = duration(customDuties);
  custom.listeners.push((b, middle, a) => {
    if (b.valid && b.slope === (atLevelSlope ?? 'rising')) custom.selectedCount++;
    if (!consecutive(middle, b)) return;
    const slope = customOpening();
    if (!atLevelSlope || middle.slope === atLevelSlope) addHalfPeriod(middle, b);
    if (middle.slope === slope) addCustomWidth(middle, b);
    if (a?.slope !== slope || !consecutive(a, middle)) return;
    const value = (b.index - a.index) * dt;
    addCustomPeriod(a, b, value);
    addCustomFrequency(a, b, 1 / value);
    addCustomDuty(a, b, dutyFor(a, middle, b, customDutySide));
  });

  function crossings(detector) {
    const events = [];
    if (retainCrossings) {
      detector.listeners.push((edge) => {
        if (!edge.valid) return;
        account(CROSSING_BYTES);
        events.push({ time: time(edge.index), slope: edge.slope });
      });
    }
    return events;
  }
  const standardCrossings = crossings(standard);
  const customCrossings = custom === standard ? standardCrossings : crossings(custom);
  const coverage = [];
  let points = 0;
  let finite = 0;
  let clipped = 0;
  let run = 0;
  let runStart = null;

  return {
    push(samples, options = {}, first = 0, stop = null) {
      checkChunk(samples, options);
      if (points + samples.length - first > levels.points) throw new RangeError('edge replay exceeds level pass length');
      let i = first;
      for (; i < samples.length && !stop?.(); i++) {
        const index = points++;
        const sample = samples[i];
        const flagged = isClipped(sample, i, options, levels.clipRange);
        if (flagged) clipped++;
        if (!Number.isFinite(sample)) {
          if (runStart !== null) {
            if (retainCrossings && index - runStart >= 2) {
              account(RANGE_BYTES);
              coverage.push({ start: time(runStart), end: time(index - 1) });
            }
            runStart = null;
            run++;
            for (const entry of detectors) entry.gap();
          }
          continue;
        }
        finite++;
        runStart ??= index;
        for (const entry of detectors) entry.push(sample, index, flagged, run);
        outer();
        inner();
      }
      return i;
    },

    result() {
      if (points !== levels.points || finite !== levels.finite || clipped !== levels.clipped) {
        throw new RangeError('edge replay must match the level pass');
      }
      const flat = levels.method === 'flat';
      const warning = !finite ? 'no-data' : levels.flags.find((flag) => flag !== 'numeric-overflow');
      const result = (metric, status = 'no-edges') => metric.result(aggregation, flat ? 'flat' : status, warning);
      const gate = (value, status = 'no-edges', emptyCount = false) => {
        // Gate events and the final range have fixed size in the runner's base reservation.
        const metric = new EventMetric(retainEvents, () => {});
        if (value !== null) metric.add(value, t0, gateEnd);
        const entry = result(metric, status);
        if (!warning && emptyCount && value === 0) entry.status = flat ? 'flat' : status;
        return entry;
      };
      const trigger = (detector, slope) => {
        const first = slope === 'rising' ? detector.firstRising
          : slope === 'falling' ? detector.firstFalling : detector.firstValid;
        const metric = new EventMetric(retainEvents, () => {});
        if (first) {
          const value = time(first.index);
          metric.add(value, Math.min(0, value), Math.max(0, value));
        }
        return result(metric);
      };
      const cycleStatus = (detector) => detector.status('too-few-cycles');
      const widthStatus = (detector) => detector.status('no-pulses');
      const { min, max, base, top } = levels;
      const ranges = coverage.slice();
      if (retainCrossings && runStart !== null && points - runStart >= 2) {
        ranges.push({ start: time(runStart), end: gateEnd });
      }
      const period = result(periods, cycleStatus(standard));
      return {
        profile, aggregation, atLevelSlope, levels, coverage: ranges,
        cycleSpan: cycleSpan && { ...cycleSpan },
        thresholds: {
          p10: low10.level, p20: low20.level, p50: standard.level,
          p80: high80.level, p90: high90.level, atLevel: custom.level,
        },
        crossings: { standard: standardCrossings.slice(), atLevel: customCrossings.slice() },
        referencePeriods: retainCrossings
          ? (opening(standard) === 'rising' ? period.events : reference.events?.slice() ?? []) : [],
        parameters: {
          base: gate(base, 'numeric-overflow'),
          top: gate(top, 'numeric-overflow'),
          amplitude: gate(levels.amplitude, 'numeric-overflow'),
          rise: result(rises, 'incomplete-transition'),
          fall: result(falls, 'incomplete-transition'),
          rise20To80: result(rises20To80, 'incomplete-transition'),
          fall80To20: result(falls80To20, 'incomplete-transition'),
          period: retainEvents ? period : { ...period, events: [] },
          frequency: result(frequencies, cycleStatus(standard)),
          halfPeriod: result(halfPeriods, widthStatus(custom)),
          width: result(widths, widthStatus(pulse)),
          widthN: result(negativeWidths, widthStatus(pulse)),
          duty: result(duties, cycleStatus(pulse)),
          overshootPlus: gate(top > base ? overshoot(max, top, base, top) : null),
          overshootMinus: gate(top > base ? overshoot(base, min, base, top) : null),
          delay: trigger(standard),
          timeAtLevel: trigger(custom, atLevelSlope),
          edgeAtLevel: gate(finite ? custom.selectedCount : null, 'no-edges', true),
          cycles: gate(finite ? periods.count : null, cycleStatus(standard), true),
          periodAtLevel: result(customPeriods, cycleStatus(custom)),
          freqAtLevel: result(customFrequencies, cycleStatus(custom)),
          dutyAtLevel: result(customDuties, cycleStatus(custom)),
          widthAtLevel: result(customWidths, widthStatus(custom)),
        },
      };
    },
  };
}

// Value is the last segment's Value under its aggregation; the statistics cover every segment.
export function sequenceEdgeStatistics(segments) {
  const last = segments.at(-1)?.edges?.parameters;
  if (!last) return null;
  return Object.fromEntries(Object.entries(last).map(([name, entry]) => {
    const metric = new EventMetric(false);
    for (const { edges } of segments) metric.merge(edges.parameters[name]);
    const stats = metric.result('last', entry.status);
    return [name, { ...stats, value: entry.value, last: entry.last, status: entry.status }];
  }));
}

function* commonCoverage(first, second) {
  let i = 0;
  let j = 0;
  while (i < first.length && j < second.length) {
    const a = first[i];
    const b = second[j];
    const start = Math.max(a.start, b.start);
    const end = Math.min(a.end, b.end);
    if (start <= end) yield { start, end };
    if (a.end <= b.end) i++;
    if (b.end <= a.end) j++;
  }
}

function* slopeEdges(crossings, slope) {
  for (const edge of crossings) if (edge.slope === slope) yield edge;
}

function pairEvents(anchors, candidates, coverage, rule, valueFor, metric) {
  let anchor = anchors.next().value, candidate = candidates.next().value;
  for (const { start, end } of coverage) {
    while (candidate && candidate.time < start) candidate = candidates.next().value;
    while (anchor && anchor.time < start) anchor = anchors.next().value;
    let previous = null;
    while (anchor && anchor.time <= end) {
      const { time } = anchor;
      anchor = anchors.next().value;
      while (candidate && (candidate.time < time ||
        ((rule === 'next' || rule === 'atOrBefore') && candidate.time === time))) {
        previous = candidate;
        candidate = candidates.next().value;
      }
      const next = candidate?.time <= end ? candidate : null;
      let partner = previous;
      if (rule === 'next' || (rule === 'nearest' && next &&
          (!previous || next.time - time < time - previous.time))) partner = next;
      if (partner) metric.add(valueFor(time, partner), Math.min(time, partner.time), Math.max(time, partner.time));
    }
  }
}

function* phaseReferences(periods, coverage) {
  let i = 0;
  for (const { start, end } of coverage) {
    let closing = null;
    while (i < periods.length && periods[i].start < start) i++;
    while (i < periods.length && periods[i].end <= end) {
      const period = periods[i++];
      if (closing && closing.time !== period.start) yield closing;
      yield { time: period.start, period: period.value };
      closing = { time: period.end, period: period.value };
    }
    if (closing) yield closing;
  }
}

function phaseDifference(time, reference) {
  const { period } = reference, delta = reference.time - time;
  const cycles = Number.isFinite(delta) ? (delta % period) / period
    : (reference.time % period) / period - (time % period) / period;
  const degrees = (cycles % 1) * 360;
  if (degrees >= 180) return degrees - 360;
  if (degrees < -180) return degrees + 360;
  return degrees === 0 ? 0 : degrees;
}

/**
 * Compare results on a common trigger-relative time axis. Sample intervals may differ.
 * Pair within the intersection of contiguous valid coverage, in anchor order. Matches may
 * reuse a candidate. Nearest ties go to the earlier edge.
 * Setup and hold are strict. WaveSurfer skew's previous edge includes an equal time.
 *
 * Phase (HDO p. 52, WaveSurfer p. 65): each Source1 50% rise to nearest Source2 50% rise
 * with a complete local Source2 reference cycle. Use the following cycle if available,
 * otherwise the preceding cycle. Return 360*(t2-t1)/Tref wrapped to [-180, 180).
 * Skew (HDO p. 52, WaveSurfer p. 66): t1-nearest(t2) or t2-previous(t1), respectively.
 * Skew uses 50% rising edges unless skewAtLevel selects the two configured @level edges.
 * Dtime@level (HDO p. 51, MAUI p. 7-61): t2-t1, anchored on Source1 and paired to nearest.
 * Setup/Hold (MAUI pp. 7-62–7-63): Source1 is clock, Source2 is data. At each clock
 * crossing, Setup measures from preceding data, Hold to following data.
 * Dtime/Setup/Hold use each source's level, hysteresis and slope, defaulting to rising.
 */
export function measureEdgePair(first, second, {
  profile = first.profile, aggregation = first.aggregation, skewAtLevel = false, retainEvents = true, param = null,
} = {}) {
  validateOptions(profile, aggregation);
  const coverage = () => commonCoverage(first.coverage, second.coverage);
  const hasOverlap = !coverage().next().done;
  const rising = (source) => () => slopeEdges(source.crossings.standard, 'rising');
  const selected = (source) => () => slopeEdges(source.crossings.atLevel, source.atLevelSlope ?? 'rising');
  const rises1 = rising(first), rises2 = rising(second);
  const custom1 = selected(first), custom2 = selected(second);
  const skew1 = skewAtLevel ? custom1 : rises1, skew2 = skewAtLevel ? custom2 : rises2;
  const references = () => phaseReferences(second.referencePeriods, coverage());
  const noData = !first.levels.finite || !second.levels.finite;
  const flat = first.levels.method === 'flat' || second.levels.method === 'flat';
  const flags = [...first.levels.flags, ...second.levels.flags];
  const warning = noData ? 'no-data' : flags.includes('clipped') ? 'clipped'
    : flags.includes('partial-data') ? 'partial-data' : undefined;
  const hasEdge = (edges) => !edges().next().done;
  const pairs = (a, b, rule, valueFor, phase = false) => {
    const metric = new EventMetric(retainEvents, () => {});
    pairEvents(a(), phase ? references() : b(), coverage(), rule, valueFor, metric);
    const status = metric.count ? 'ok' : flat ? 'flat' : !hasOverlap ? 'no-overlap'
      : !hasEdge(a) || !hasEdge(b) ? 'no-edges' : phase && !hasEdge(references) ? 'too-few-cycles' : 'no-pairs';
    return metric.result(aggregation, status, warning);
  };
  const afterAnchor = (anchor, partner) => partner.time - anchor;
  const beforeAnchor = (anchor, partner) => anchor - partner.time;
  const ops = {
    phase: () => pairs(rises1, rises2, 'nearest', phaseDifference, true),
    skew: () => profile === 'hdo' ? pairs(skew1, skew2, 'nearest', beforeAnchor)
      : pairs(skew2, skew1, 'atOrBefore', beforeAnchor),
    dtimeAtLevel: () => pairs(custom1, custom2, 'nearest', afterAnchor),
    setup: () => pairs(custom1, custom2, 'previous', beforeAnchor),
    hold: () => pairs(custom1, custom2, 'next', afterAnchor),
  };
  return param === null ? Object.fromEntries(Object.entries(ops).map(([key, run]) => [key, run()]))
    : { [param]: ops[param]() };
}
