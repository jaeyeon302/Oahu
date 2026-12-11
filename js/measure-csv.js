// Measurements CSV v1: one record per slot in snapshot order, with fixed ASCII columns and codes.
// UTF-8 (BOM by default), commas, and CRLF including the final record. Numbers use their shortest
// round-trip decimal in the original unit. Missing values are empty with a status code. Text is
// normalized, formula-guarded, and CSV-quoted. No notebook or runtime metadata is added. The file
// name uses only the Measure prefix and the Save Data title and counter.

import { exportFileName } from './export.js';

export const MEASURE_CSV_VERSION = 1;
export const MEASURE_CSV_MIME = 'text/csv;charset=utf-8';
export const MEASURE_CSV_PREFIX = 'Measure';
export const MEASURE_CSV_COLUMNS = Object.freeze([
  'slot', 'parameter', 'engine', 'engine_mapping', 'source1', 'source1_signal', 'source2',
  'source2_signal', 'profile', 'origin', 'range_mode', 'range_unit', 'range_start', 'range_end',
  'gate_start', 'gate_end', 'segment_mode', 'segment_number', 'segment_count', 'value', 'unit',
  'mean', 'min', 'max', 'sdev', 'num', 'status', 'status_detail', 'notes', 'thd_f0_hz',
  'thd_window', 'thd_f0_mode', 'thd_highest_harmonic', 'thd_f0_estimate_hz', 'thd_warnings',
]);

const SLOT = /^P[1-9][0-9]{0,5}$/;
const CODE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const STATUS_VAR_KEY = /^[A-Za-z][A-Za-z0-9]*$/;
const RESULT_FIELDS = ['value', 'mean', 'min', 'max', 'sdev', 'num'];
const MAX_ERRORS = 100;

export function csvNumber(x) {
  return Number.isFinite(x) ? String(x) : '';
}

// Read one scalar at a UTF-16 index. The caller advances two units only for a valid pair.
function scalarAt(text, index) {
  const unit = text.charCodeAt(index);
  if (unit < 0xd800 || unit > 0xdfff) return unit;
  if (unit <= 0xdbff) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) {
      return 0x10000 + (unit - 0xd800) * 0x400 + next - 0xdc00;
    }
  }
  return 0xfffd;
}

export function csvText(s) {
  if (s == null) return '';
  const text = String(s).replace(/\r\n?/g, '\n');
  let field = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const point = scalarAt(text, i);
    if (point > 0xffff) {
      i++;
    } else if (point === 0 || point !== text.charCodeAt(i)) {
      field += text.slice(start, i) + '\ufffd';
      start = i + 1;
    }
  }
  field += text.slice(start);
  if (/^(?:[\t\n]|[ \t\u3000]*[=+\-@＝＋－＠])/.test(field)) field = "'" + field;
  if (/[",\n]|^[ \t]|[ \t]$/.test(field)) return '"' + field.replace(/"/g, '""') + '"';
  return field;
}

export function encodeUtf8(text) {
  const bytes = new Uint8Array(3 * text.length);
  let end = 0;
  for (let i = 0; i < text.length; i++) {
    const point = scalarAt(text, i);
    if (point < 0x80) {
      bytes[end++] = point;
    } else if (point < 0x800) {
      bytes[end++] = 0xc0 | (point >> 6);
      bytes[end++] = 0x80 | (point & 0x3f);
    } else if (point < 0x10000) {
      bytes[end++] = 0xe0 | (point >> 12);
      bytes[end++] = 0x80 | ((point >> 6) & 0x3f);
      bytes[end++] = 0x80 | (point & 0x3f);
    } else {
      bytes[end++] = 0xf0 | (point >> 18);
      bytes[end++] = 0x80 | ((point >> 12) & 0x3f);
      bytes[end++] = 0x80 | ((point >> 6) & 0x3f);
      bytes[end++] = 0x80 | (point & 0x3f);
      i++;
    }
  }
  return bytes.slice(0, end);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const isCode = (value) => typeof value === 'string' && CODE.test(value);
const isIndex = (value) => Number.isSafeInteger(value) && value >= 0;
const isNonFiniteNumber = (value) => typeof value === 'number' && !Number.isFinite(value);

export function validateMeasureSnapshot(snapshot) {
  const errors = [];
  const add = (code, path) => {
    if (errors.length < MAX_ERRORS) errors.push({ code, path });
  };
  const validateText = (value, path) => {
    if (value != null && typeof value !== 'string') add('type', path);
  };
  const validateResult = (value, path) => {
    if (value != null && typeof value !== 'number') add('type', path);
  };

  function validateCodes(list, path, itemError) {
    if (list === undefined) return;
    if (!Array.isArray(list)) {
      add('type', path);
      return;
    }
    for (let i = 0; i < list.length && errors.length < MAX_ERRORS; i++) {
      if (!isCode(list[i])) add(itemError, `${path}[${i}]`);
    }
  }

  function validateRange(range, path) {
    if (range == null) return;
    if (!isPlainObject(range)) return add('not-object', path);
    const { mode, start = null, end = null } = range;
    const modeValid = mode === 'window' || mode === 'fixed' || mode === 'record';
    if (!modeValid) add('range', `${path}.mode`);
    validateText(range.unit, `${path}.unit`);
    if (!modeValid || (mode === 'record' && start === null && end === null)) return;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end ||
        (mode !== 'record' && start === end)) add('range', path);
  }

  function validateGate(gate, path) {
    if (gate == null) return;
    if (!isPlainObject(gate)) return add('not-object', path);
    if (!Number.isFinite(gate.start) || !Number.isFinite(gate.end) || gate.start > gate.end) {
      add('gate', path);
    }
  }

  function validateSegments(segments, path) {
    if (segments == null) return;
    if (!isPlainObject(segments)) return add('not-object', path);
    const { mode, count = null, index = null } = segments;
    if (mode !== 'all' && mode !== 'one') add('segments', `${path}.mode`);
    const countValid = isIndex(count);
    if (count !== null && !countValid) add('segments', `${path}.count`);
    if ((index !== null && !isIndex(index)) || (mode === 'all' && index !== null) ||
        (mode === 'one' && (index === null || (countValid && index >= count)))) {
      add('segments', `${path}.index`);
    }
  }

  function validateStatusVars(vars, path) {
    if (vars == null || errors.length === MAX_ERRORS) return;
    if (!isPlainObject(vars)) return add('not-object', path);
    for (const key of Object.keys(vars).sort()) {
      if (errors.length === MAX_ERRORS) break;
      const value = vars[key];
      if (!STATUS_VAR_KEY.test(key) || !(value === null || typeof value === 'string' ||
          Number.isFinite(value) || typeof value === 'boolean')) add('type', `${path}.${key}`);
    }
  }

  function validateThd(thd, path) {
    if (thd == null) return;
    if (!isPlainObject(thd)) return add('not-object', path);
    const { f0, window, f0Mode, highestHarmonic } = thd;
    if (!Number.isFinite(f0) || f0 <= 0) add('thd', `${path}.f0`);
    if (window !== 'hann' && window !== 'rectangular') add('thd', `${path}.window`);
    if (f0Mode !== 'manual' && f0Mode !== 'auto') add('thd', `${path}.f0Mode`);
    if (highestHarmonic != null && (!Number.isInteger(highestHarmonic) || highestHarmonic < 0)) {
      add('thd', `${path}.highestHarmonic`);
    }
    validateResult(thd.f0Estimate, `${path}.f0Estimate`);
    validateCodes(thd.warnings, `${path}.warnings`, 'thd');
  }

  function validateRow(row, path, slots) {
    if (!isPlainObject(row)) return add('not-object', path);
    const { slot, engineMapping, origin, num, status } = row;
    if (typeof slot !== 'string' || !SLOT.test(slot)) add('slot', `${path}.slot`);
    else if (slots.has(slot)) add('duplicate-slot', `${path}.slot`);
    else slots.add(slot);
    validateText(row.parameter, `${path}.parameter`);
    validateText(row.engine, `${path}.engine`);
    if (engineMapping != null && !isCode(engineMapping)) add('code', `${path}.engineMapping`);
    for (const field of ['source1', 'source2', 'source1Signal', 'source2Signal']) {
      validateText(row[field], `${path}.${field}`);
    }
    if (origin !== undefined && !isCode(origin)) add('code', `${path}.origin`);
    validateRange(row.range, `${path}.range`);
    validateGate(row.gate, `${path}.gate`);
    validateSegments(row.segments, `${path}.segments`);
    for (const field of RESULT_FIELDS) validateResult(row[field], `${path}.${field}`);
    if (Number.isFinite(num) && !isIndex(num)) add('integer', `${path}.num`);
    validateText(row.unit, `${path}.unit`);
    if (!isCode(status)) add('code', `${path}.status`);
    validateStatusVars(row.statusVars, `${path}.statusVars`);
    validateCodes(row.notes, `${path}.notes`, 'code');
    validateThd(row.thd, `${path}.thd`);
  }

  if (!isPlainObject(snapshot)) {
    add('not-object', '');
  } else {
    const { version, profile, rows } = snapshot;
    if (version !== MEASURE_CSV_VERSION) add('version', 'version');
    if (!isCode(profile)) add('code', 'profile');
    if (!Array.isArray(rows)) {
      add('type', 'rows');
    } else {
      const slots = new Set();
      for (let i = 0; i < rows.length && errors.length < MAX_ERRORS; i++) {
        validateRow(rows[i], `rows[${i}]`, slots);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function statusDetail(vars) {
  if (vars == null) return '';
  const keys = Object.keys(vars).sort();
  return keys.length ? csvText(JSON.stringify(vars, keys)) : '';
}

function csvRow(row, profile) {
  const { range, gate, segments, thd } = row;
  const computing = row.status === 'computing';
  const currentNumber = (value) => computing ? '' : csvNumber(value);
  const hasNonFinite = RESULT_FIELDS.some((field) => isNonFiniteNumber(row[field])) ||
    isNonFiniteNumber(thd?.f0Estimate);
  const status = row.status === 'ok' && hasNonFinite ? 'non-finite' : row.status;
  return [
    csvText(row.slot), csvText(row.parameter), csvText(row.engine), row.engineMapping,
    csvText(row.source1), csvText(row.source1Signal), csvText(row.source2), csvText(row.source2Signal),
    profile, row.origin ?? 'recomputed', range?.mode, csvText(range?.unit),
    csvNumber(range?.start), csvNumber(range?.end), csvNumber(gate?.start), csvNumber(gate?.end),
    segments?.mode, segments?.mode === 'one' ? csvNumber(segments.index + 1) : '',
    csvNumber(segments?.count), currentNumber(row.value), csvText(row.unit),
    currentNumber(row.mean), currentNumber(row.min), currentNumber(row.max), currentNumber(row.sdev),
    currentNumber(row.num), status, statusDetail(row.statusVars), row.notes?.join(';'),
    csvNumber(thd?.f0), thd?.window, thd?.f0Mode, currentNumber(thd?.highestHarmonic),
    currentNumber(thd?.f0Estimate), computing ? '' : thd?.warnings?.join(';'),
  ].join(',');
}

export function buildMeasureCsv(snapshot, { bom = true } = {}) {
  const validation = validateMeasureSnapshot(snapshot);
  if (!validation.ok) return validation;
  const { profile, rows } = snapshot;
  const records = [MEASURE_CSV_COLUMNS.join(',')];
  for (const row of rows) records.push(csvRow(row, profile));
  const text = (bom === false ? '' : '\ufeff') + records.join('\r\n') + '\r\n';
  return { ok: true, text, rowCount: rows.length };
}

export function measureCsvFileName({ title = '', counter = 0 } = {}) {
  return exportFileName({ source: MEASURE_CSV_PREFIX, title, counter, ext: 'csv' });
}
