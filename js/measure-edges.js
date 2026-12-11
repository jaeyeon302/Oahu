// Measurements of one uniformly sampled segment. The caller selects the gate and aligns sources.
// Pass 1: createLevelAccumulator(), push every chunk, then call result().
// Pass 2: createEdgeAccumulator(levels, {t0, dt, ...}), replay the same samples and clipping
// metadata in order, then call result(). Chunk boundaries can differ between passes.
// Pair two finished edge results with measureEdgePair(). Times are seconds relative to trigger.

const BIN_COUNT = 256;
const CENTER_BIN = BIN_COUNT / 2;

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

function binCoordinate(sample, origin, width) {
  const difference = sample - origin;
  return Number.isFinite(difference)
    ? Math.floor(difference / width)
    : Math.floor(sample / width - origin / width);
}

function addToBin(counts, centers, index, count, center) {
  const total = counts[index] + count;
  centers[index] = counts[index] ? weightedMean(centers[index], center, count / total) : center;
  counts[index] = total;
}

function peakCentroid(counts, centers, peak) {
  let count = 0;
  let center = 0;
  for (let i = Math.max(0, peak - 2); i <= Math.min(counts.length - 1, peak + 2); i++) {
    if (!counts[i]) continue;
    center = count ? weightedMean(center, centers[i], counts[i] / (count + counts[i])) : centers[i];
    count += counts[i];
  }
  return { count, center };
}

function findModes(counts, centers, finite) {
  const peaks = [];
  for (let i = 0; i < counts.length;) {
    const left = i++;
    while (i < counts.length && counts[i] === counts[left]) i++;
    const height = counts[left];
    if (height > (counts[left - 1] ?? 0) && height > (counts[i] ?? 0)) {
      const { count, center } = peakCentroid(counts, centers, left);
      if (count >= finite * 0.05) peaks.push({ bin: left, height, count, center });
    }
  }
  peaks.sort((a, b) => b.height - a.height || a.bin - b.bin);
  for (let i = 0; i < peaks.length; i++) {
    for (let j = i + 1; j < peaks.length; j++) {
      const a = peaks[i];
      const b = peaks[j];
      const [lower, upper] = a.bin < b.bin ? [a, b] : [b, a];
      if (upper.bin - lower.bin < 8) continue;
      // A pair of isolated bins on a sparsely sampled continuous wave is common.
      // Require the two neighborhoods together to account for a substantial mode mass.
      if (lower.count + upper.count < finite / 3) continue;
      const valleyLimit = Math.min(lower.height, upper.height) / 2;
      for (let k = lower.bin + 1; k < upper.bin; k++) {
        if (counts[k] <= valleyLimit) return { base: lower.center, top: upper.center };
      }
    }
  }
  return null;
}

/**
 * Histogram pass (HDO pp. 55–56, WaveSurfer pp. 64, 66). The adaptive, power-of-two bins
 * are centered on the first finite sample. Doubling their width merges adjacent bins and
 * preserves their counts and centroids. Memory is fixed even when a later sample extends
 * the range. See REPORT.md for the mode test and the Min/Max fallback.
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
  const counts = new Float64Array(BIN_COUNT);
  const centers = new Float64Array(BIN_COUNT);
  let width = 0;
  let min = Infinity;
  let max = -Infinity;
  let origin;
  let points = 0;
  let finite = 0;
  let clipped = 0;
  const range = clipRange ? { min: clipRange.min, max: clipRange.max } : null;

  return {
    push(samples, options = {}) {
      checkChunk(samples, options);
      points += samples.length;
      for (let i = 0; i < samples.length; i++) {
        const sample = samples[i];
        if (isClipped(sample, i, options, range)) clipped++;
        if (!Number.isFinite(sample)) continue;
        if (finite++ === 0) origin = sample;
        min = Math.min(min, sample);
        max = Math.max(max, sample);
        if (!width && sample !== origin) {
          const distance = Math.abs(sample / CENTER_BIN - origin / CENTER_BIN);
          width = Math.max(Number.MIN_VALUE, 2 ** Math.ceil(Math.log2(distance)));
        }
        let coordinate = width ? binCoordinate(sample, origin, width) : 0;
        while (coordinate < -CENTER_BIN || coordinate >= CENTER_BIN) {
          width *= 2;
          // Read from the center outward, so each destination has already been read.
          for (let offset = 0; offset < CENTER_BIN; offset += 2) {
            const negative = CENTER_BIN - offset - 2;
            const positive = CENTER_BIN + offset;
            for (const index of [negative, positive]) {
              const destination = CENTER_BIN + (index - CENTER_BIN) / 2;
              const count = counts[index];
              const nextCount = counts[index + 1];
              centers[destination] = count && nextCount
                ? weightedMean(centers[index], centers[index + 1], nextCount / (count + nextCount))
                : centers[count ? index : index + 1];
              counts[destination] = count + nextCount;
            }
          }
          counts.fill(0, 0, CENTER_BIN / 2);
          counts.fill(0, CENTER_BIN + CENTER_BIN / 2);
          coordinate = binCoordinate(sample, origin, width);
        }
        addToBin(counts, centers, CENTER_BIN + coordinate, 1, sample);
      }
    },

    result() {
      const modes = finite && min < max ? findModes(counts, centers, finite) : null;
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
  edges = [];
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
      if (this.candidate) this.edges.push(this.candidate);
      this.candidate = null;
      this.armed = side;
    }
    this.previous = sample;
    this.previousClipped = clipped;
    this.contact = null;
  }
}

function durationEvent(a, b, axis, value = (b.index - a.index) * axis.dt) {
  return { value, start: axis.time(a.index), end: axis.time(b.index) };
}

function consecutive(a, b) {
  return a.valid && b.valid && a.run === b.run && a.slope !== b.slope && a.index < b.index;
}

function pulseEvents(edges, axis, slope) {
  const events = [];
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i - 1];
    const b = edges[i];
    if ((!slope || a.slope === slope) && consecutive(a, b)) events.push(durationEvent(a, b, axis));
  }
  return events;
}

function cycleEvents(edges, axis, slope, dutySide) {
  const periods = [];
  const duties = [];
  for (let i = 2; i < edges.length; i++) {
    const a = edges[i - 2];
    const middle = edges[i - 1];
    const b = edges[i];
    if (a.slope !== slope || !consecutive(a, middle) || !consecutive(middle, b)) continue;
    periods.push(durationEvent(a, b, axis));
    if (!dutySide) continue;
    const highFirst = a.slope === 'rising';
    const firstPart = highFirst === (dutySide === 'high');
    const width = firstPart ? middle.index - a.index : b.index - middle.index;
    duties.push(durationEvent(a, b, axis, 100 * (width / (b.index - a.index))));
  }
  return { periods, duties };
}

function transitionEvents(lower, upper, axis) {
  const rises = [];
  const falls = [];
  let riseStart = null;
  let fallStart = null;
  let i = 0;
  let j = 0;
  while (i < lower.length || j < upper.length) {
    const low = j === upper.length || (i < lower.length
      && (lower[i].index < upper[j].index
        || (lower[i].index === upper[j].index && lower[i].slope === 'rising')));
    const edge = low ? lower[i++] : upper[j++];
    if (low) {
      if (edge.slope === 'rising') {
        riseStart = edge.valid ? edge : null;
      } else {
        riseStart = null;
        if (fallStart && edge.run === fallStart.run && edge.valid && edge.index > fallStart.index) {
          falls.push(durationEvent(fallStart, edge, axis));
        }
        fallStart = null;
      }
    } else if (edge.slope === 'falling') {
      fallStart = edge.valid ? edge : null;
    } else {
      fallStart = null;
      if (riseStart && edge.run === riseStart.run && edge.valid && edge.index > riseStart.index) {
        rises.push(durationEvent(riseStart, edge, axis));
      }
      riseStart = null;
    }
  }
  return { rises, falls };
}

function firstSlope(edges) {
  return edges.find((edge) => edge.valid)?.slope;
}

function edgeStatus(edges, otherwise) {
  let count = 0;
  for (const edge of edges) if (edge.valid && ++count === 2) return otherwise;
  return count ? 'one-edge' : 'no-edges';
}

function metric(events, aggregation, status, warning) {
  let mean = null;
  let last = null;
  let overflow = false;
  let valid = events;
  if (events.some((event) => !Number.isFinite(event.value))) {
    overflow = true;
    valid = events.filter((event) => Number.isFinite(event.value));
  }
  for (let i = 0; i < valid.length; i++) {
    last = valid[i].value;
    mean = i ? weightedMean(mean, last, 1 / (i + 1)) : last;
  }
  return {
    value: aggregation === 'last' ? last : mean, mean, last, events: valid,
    status: warning ?? (overflow ? 'numeric-overflow' : valid.length ? 'ok' : status),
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
 * result().parameters contains {value, mean, last, events, status} for every parameter.
 * Only complete events are returned. Count and level measurements have one gate-wide
 * event per acquisition. thresholds reports the calibrated crossing levels, and
 * crossings reports both polarities with interpolated times.
 */
export function createEdgeAccumulator(levels, {
  t0 = 0, dt = 1, profile = 'hdo', aggregation = 'last', dutySide = 'high',
  hysteresis, atLevel = {},
} = {}) {
  validateOptions(profile, aggregation, atLevel.slope);
  if (!Number.isFinite(t0) || !Number.isFinite(dt) || dt <= 0) {
    throw new RangeError('t0 must be finite and dt must be positive and finite');
  }
  if (dutySide !== 'high' && dutySide !== 'low') throw new RangeError('dutySide must be high or low');
  const time = (index) => t0 + index * dt;
  const axis = { dt, time };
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
  const coverage = [];
  let points = 0;
  let finite = 0;
  let clipped = 0;
  let run = 0;
  let runStart = null;

  return {
    push(samples, options = {}) {
      checkChunk(samples, options);
      if (points + samples.length > levels.points) throw new RangeError('edge replay exceeds level pass length');
      for (let i = 0; i < samples.length; i++) {
        const index = points++;
        const sample = samples[i];
        const flagged = isClipped(sample, i, options, levels.clipRange);
        if (flagged) clipped++;
        if (!Number.isFinite(sample)) {
          if (runStart !== null) {
            if (index - runStart >= 2) coverage.push({ start: time(runStart), end: time(index - 1) });
            runStart = null;
            run++;
            for (const entry of detectors) entry.gap();
          }
          continue;
        }
        finite++;
        runStart ??= index;
        for (const entry of detectors) entry.push(sample, index, flagged, run);
      }
    },

    result() {
      if (points !== levels.points || finite !== levels.finite || clipped !== levels.clipped) {
        throw new RangeError('edge replay must match the level pass');
      }
      // HDO pp. 51–53 use the first crossing's slope; WaveSurfer pp. 65–66 start rising.
      const opening = (edges) => profile === 'wavesurfer' ? 'rising' : firstSlope(edges);
      const standardOpening = opening(standard.edges);
      const { periods, duties: standardDuties } = cycleEvents(standard.edges, axis, standardOpening,
        pulse === standard ? dutySide : undefined);
      const duties = pulse === standard ? standardDuties
        : cycleEvents(pulse.edges, axis, opening(pulse.edges), dutySide).duties;
      const customOpening = atLevelSlope ?? opening(custom.edges);
      const customDutySide = atLevelSlope === undefined ? dutySide : atLevelSlope === 'rising' ? 'high' : 'low';
      const customCycles = cycleEvents(custom.edges, axis, customOpening, customDutySide);
      const riseFall = (a, b) => a.level < b.level
        ? transitionEvents(a.edges, b.edges, axis)
        : { rises: [], falls: [] };
      const outer = riseFall(low10, high90);
      const inner = riseFall(low20, high80);
      const flat = levels.method === 'flat';
      const warning = !finite ? 'no-data' : levels.flags.find((flag) => flag !== 'numeric-overflow');
      const result = (events, status = 'no-edges') => metric(events, aggregation, flat ? 'flat' : status, warning);
      const gate = (value) => value === null ? [] : [{ value, start: t0, end: gateEnd }];
      const levelResult = (value) => result(gate(value), 'numeric-overflow');
      const trigger = (edges, slope) => {
        const first = edges.find((edge) => edge.valid && (!slope || slope === edge.slope));
        if (!first) return result([]);
        const value = time(first.index);
        return result([{ value, start: Math.min(0, value), end: Math.max(0, value) }]);
      };
      const reciprocal = (events) => events.map((event) => ({ ...event, value: 1 / event.value }));
      const cycleStatus = (edges) => edgeStatus(edges, 'too-few-cycles');
      const widthStatus = (edges) => edgeStatus(edges, 'no-pulses');
      const count = (value, emptyStatus) => {
        const entry = result(finite ? gate(value) : [], emptyStatus);
        if (!warning && value === 0) entry.status = flat ? 'flat' : emptyStatus;
        return entry;
      };
      const edgeCount = custom.edges.reduce((total, edge) =>
        total + Number(edge.valid && edge.slope === (atLevelSlope ?? 'rising')), 0);
      const { min, max, base, top } = levels;
      const ranges = coverage.slice();
      if (runStart !== null && points - runStart >= 2) {
        ranges.push({ start: time(runStart), end: gateEnd });
      }
      const publicCrossings = (edges) => edges.filter((edge) => edge.valid)
        .map((edge) => ({ time: time(edge.index), slope: edge.slope }));
      return {
        profile, aggregation, atLevelSlope, levels, coverage: ranges,
        thresholds: {
          p10: low10.level, p20: low20.level, p50: standard.level,
          p80: high80.level, p90: high90.level, atLevel: custom.level,
        },
        crossings: { standard: publicCrossings(standard.edges), atLevel: publicCrossings(custom.edges) },
        referencePeriods: standardOpening === 'rising' ? periods
          : cycleEvents(standard.edges, axis, 'rising').periods,
        parameters: {
          base: levelResult(base),
          top: levelResult(top),
          amplitude: levelResult(levels.amplitude),
          rise: result(outer.rises, 'incomplete-transition'),
          fall: result(outer.falls, 'incomplete-transition'),
          rise20To80: result(inner.rises, 'incomplete-transition'),
          fall80To20: result(inner.falls, 'incomplete-transition'),
          period: result(periods, cycleStatus(standard.edges)),
          frequency: result(reciprocal(periods), cycleStatus(standard.edges)),
          halfPeriod: result(pulseEvents(custom.edges, axis, atLevelSlope), widthStatus(custom.edges)),
          width: result(pulseEvents(pulse.edges, axis, opening(pulse.edges)), widthStatus(pulse.edges)),
          widthN: result(pulseEvents(pulse.edges, axis, 'falling'), widthStatus(pulse.edges)),
          duty: result(duties, cycleStatus(pulse.edges)),
          overshootPlus: result(top > base ? gate(overshoot(max, top, base, top)) : []),
          overshootMinus: result(top > base ? gate(overshoot(base, min, base, top)) : []),
          delay: trigger(standard.edges),
          timeAtLevel: trigger(custom.edges, atLevelSlope),
          edgeAtLevel: count(edgeCount, 'no-edges'),
          cycles: count(periods.length, cycleStatus(standard.edges)),
          periodAtLevel: result(customCycles.periods, cycleStatus(custom.edges)),
          freqAtLevel: result(reciprocal(customCycles.periods), cycleStatus(custom.edges)),
          dutyAtLevel: result(customCycles.duties, cycleStatus(custom.edges)),
          widthAtLevel: result(pulseEvents(custom.edges, axis, customOpening), widthStatus(custom.edges)),
        },
      };
    },
  };
}

function commonCoverage(first, second) {
  const ranges = [];
  let i = 0;
  let j = 0;
  while (i < first.length && j < second.length) {
    const a = first[i];
    const b = second[j];
    const start = Math.max(a.start, b.start);
    const end = Math.min(a.end, b.end);
    if (start <= end) ranges.push({ start, end });
    if (a.end <= b.end) i++;
    if (b.end <= a.end) j++;
  }
  return ranges;
}

function pairEvents(anchors, candidates, coverage, rule, valueFor) {
  const events = [];
  let anchorIndex = 0;
  let first = 0;
  for (const { start, end } of coverage) {
    while (first < candidates.length && candidates[first].time < start) first++;
    let cursor = first;
    while (anchorIndex < anchors.length && anchors[anchorIndex].time < start) anchorIndex++;
    while (anchorIndex < anchors.length && anchors[anchorIndex].time <= end) {
      const { time } = anchors[anchorIndex++];
      while (cursor < candidates.length && (candidates[cursor].time < time
        || (rule === 'next' && candidates[cursor].time === time))) cursor++;
      const previous = cursor > first ? candidates[cursor - 1] : null;
      const next = candidates[cursor]?.time <= end ? candidates[cursor] : null;
      let partner = previous;
      if (rule === 'next' || (rule === 'nearest' && next
        && (!previous || next.time - time < time - previous.time))) partner = next;
      if (partner) {
        events.push({
          value: valueFor(time, partner),
          start: Math.min(time, partner.time),
          end: Math.max(time, partner.time),
        });
      }
    }
    // Anchors stop at end, so cursor cannot have advanced past the next range.
    first = cursor;
  }
  return events;
}

function phaseReferences(periods, coverage) {
  const references = [];
  let i = 0;
  for (const { start, end } of coverage) {
    while (i < periods.length && periods[i].start < start) i++;
    while (i < periods.length && periods[i].end <= end) {
      const period = periods[i++];
      const opening = { time: period.start, period: period.value };
      const closing = { time: period.end, period: period.value };
      if (references.at(-1)?.time === opening.time) references[references.length - 1] = opening;
      else references.push(opening);
      references.push(closing);
    }
  }
  return references;
}

function phaseDifference(time, reference) {
  const degrees = (360 * ((reference.time - time) / reference.period)) % 360;
  if (degrees >= 180) return degrees - 360;
  if (degrees < -180) return degrees + 360;
  return degrees || 0;
}

/**
 * Compare results on a common trigger-relative time axis. Sample intervals may differ.
 * Pair within the intersection of contiguous valid coverage, in anchor order. Matches may
 * reuse a candidate. Nearest ties go to the earlier edge. Previous/next are strict.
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
  profile = first.profile, aggregation = first.aggregation, skewAtLevel = false,
} = {}) {
  validateOptions(profile, aggregation);
  const coverage = commonCoverage(first.coverage, second.coverage);
  const rising = (source) => source.crossings.standard.filter((edge) => edge.slope === 'rising');
  const selected = (source) => source.crossings.atLevel.filter((edge) =>
    edge.slope === (source.atLevelSlope ?? 'rising'));
  const rises1 = rising(first);
  const rises2 = rising(second);
  const custom1 = selected(first);
  const custom2 = selected(second);
  const skew1 = skewAtLevel ? custom1 : rises1;
  const skew2 = skewAtLevel ? custom2 : rises2;
  const references = phaseReferences(second.referencePeriods, coverage);
  const noData = !first.levels.finite || !second.levels.finite;
  const flat = first.levels.method === 'flat' || second.levels.method === 'flat';
  const flags = [...first.levels.flags, ...second.levels.flags];
  const warning = noData ? 'no-data' : flags.includes('clipped') ? 'clipped'
    : flags.includes('partial-data') ? 'partial-data' : undefined;
  const result = (events, a, b, absent = 'no-pairs') => {
    let status = absent;
    if (flat) status = 'flat';
    else if (!coverage.length) status = 'no-overlap';
    else if (!a.length || !b.length) status = 'no-edges';
    return metric(events, aggregation, status, warning);
  };
  const pairs = (a, b, rule, valueFor) => pairEvents(a, b, coverage, rule, valueFor);
  const afterAnchor = (anchor, partner) => partner.time - anchor;
  const beforeAnchor = (anchor, partner) => anchor - partner.time;
  const skew = profile === 'hdo'
    ? pairs(skew1, skew2, 'nearest', beforeAnchor)
    : pairs(skew2, skew1, 'previous', beforeAnchor);
  return {
    phase: result(pairs(rises1, references, 'nearest', phaseDifference), rises1, rises2,
      references.length ? 'no-pairs' : 'too-few-cycles'),
    skew: result(skew, skew1, skew2),
    dtimeAtLevel: result(pairs(custom1, custom2, 'nearest', afterAnchor), custom1, custom2),
    setup: result(pairs(custom1, custom2, 'previous', beforeAnchor), custom1, custom2),
    hold: result(pairs(custom1, custom2, 'next', afterAnchor), custom1, custom2),
  };
}
