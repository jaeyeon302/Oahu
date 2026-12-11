import { assert, test } from './harness.js';
import { exportFileName } from '../js/export.js';
import {
  MEASURE_CSV_VERSION, MEASURE_CSV_COLUMNS, MEASURE_CSV_MIME, MEASURE_CSV_PREFIX,
  csvNumber, csvText, encodeUtf8, validateMeasureSnapshot, buildMeasureCsv, measureCsvFileName,
} from '../js/measure-csv.js';

const A = {
  slot: 'P1', parameter: 'mean', engine: 'mean', engineMapping: 'manual', source1: 'C1', source1Signal: 'Sig A',
  range: { mode: 'window', unit: 's', start: -0.005, end: 0.005 }, segments: { mode: 'all', count: 1, index: null },
  value: -0.064, unit: 'V', mean: -0.064, min: -0.064, max: -0.064, sdev: null, num: 1, status: 'ok',
};
const B = {
  slot: 'P3', parameter: 'pkpk', engine: 'Peak to Peak', engineMapping: 'manual', source1: 'Zc1', source1Signal: '시험 신호 1, "A"',
  range: { mode: 'window', unit: 's', start: 1.5e-7, end: 2.5e-7 }, segments: { mode: 'all', count: 3, index: null },
  value: 6, unit: 'A', mean: 4.5, min: 3, max: 6, sdev: 1.224744871391589, num: 3, status: 'ok',
};
const C = {
  slot: 'P6', parameter: 'rms', engine: 'rms', engineMapping: 'manual', source1: '=1+2', status: 'missing-source',
  statusVars: { name: '=1+2' }, notes: ['cycle-rule-not-applied'],
};
const D = {
  slot: 'P5', parameter: null, engine: 'Skew', engineMapping: 'manual', source1: 'C1', source1Signal: 'Sig A',
  source2: 'C2', source2Signal: 'Sig B', status: 'not-computed',
};
const E = {
  slot: 'P9', parameter: 'thd', engine: 'THD', engineMapping: 'manual', source1: 'C1', source1Signal: 'Sig A',
  range: { mode: 'record', unit: 's', start: -0.5, end: 0.5 }, segments: { mode: 'one', count: 1, index: 0 },
  value: 10.000000000000002, unit: '%', mean: 10.000000000000002, min: 10.000000000000002, max: 10.000000000000002,
  sdev: null, num: 1, status: 'too-few-cycles',
  thd: { f0: 16, window: 'hann', f0Mode: 'manual', highestHarmonic: 3, f0Estimate: 16.0001, warnings: ['too-few-cycles'] },
};
const F = {
  slot: 'P2', parameter: 'pkpk', engine: 'pkpk', engineMapping: 'manual', source1: 'C1', source1Signal: 'Sig A',
  range: { mode: 'window', unit: 's', start: -0.003, end: 0.003 }, segments: { mode: 'all', count: 1, index: null },
  value: 9.999, unit: 'V', mean: 9.999, min: 9.999, max: 9.999, sdev: null, num: 1, status: 'computing',
};
const G = {
  slot: 'P4', parameter: 'xmax', engine: 'xmax', engineMapping: 'manual', source1: 'F1',
  range: { mode: 'window', unit: 'Hz', start: 0, end: 5000 }, segments: { mode: 'all', count: 1, index: null },
  unit: 'Hz', status: 'memory', statusVars: { bytes: 66608, available: 1000 },
};
const H = {
  slot: 'P7', parameter: 'mean', engine: 'mean', engineMapping: 'guess', source1: 'C2',
  range: { mode: 'fixed', unit: 's', start: -1, end: 1 }, gate: { start: -0.25, end: 0.5 }, segments: { mode: 'all', count: 4, index: null },
  value: NaN, unit: 'V', mean: Infinity, min: 1e-300, max: 1.7976931348623157e308, sdev: 5e-324, num: 3, status: 'ok',
  notes: ['gate-ignored', 'cycle-rule-not-applied'],
};

const columns = [
  'slot', 'parameter', 'engine', 'engine_mapping', 'source1', 'source1_signal', 'source2', 'source2_signal',
  'profile', 'origin', 'range_mode', 'range_unit', 'range_start', 'range_end', 'gate_start', 'gate_end',
  'segment_mode', 'segment_number', 'segment_count', 'value', 'unit', 'mean', 'min', 'max', 'sdev', 'num',
  'status', 'status_detail', 'notes', 'thd_f0_hz', 'thd_window', 'thd_f0_mode', 'thd_highest_harmonic',
  'thd_f0_estimate_hz', 'thd_warnings',
];
const expectedRecords = [
  'P1,mean,mean,manual,C1,Sig A,,,hdo,recomputed,window,s,-0.005,0.005,,,all,,1,-0.064,V,-0.064,-0.064,-0.064,,1,ok,,,,,,,,',
  'P3,pkpk,Peak to Peak,manual,Zc1,"시험 신호 1, ""A""",,,hdo,recomputed,window,s,1.5e-7,2.5e-7,,,all,,3,6,A,4.5,3,6,1.224744871391589,3,ok,,,,,,,,',
  `P6,rms,rms,manual,'=1+2,,,,hdo,recomputed,,,,,,,,,,,,,,,,,missing-source,"{""name"":""=1+2""}",cycle-rule-not-applied,,,,,,`,
  'P5,,Skew,manual,C1,Sig A,C2,Sig B,hdo,recomputed,,,,,,,,,,,,,,,,,not-computed,,,,,,,,',
  'P9,thd,THD,manual,C1,Sig A,,,hdo,recomputed,record,s,-0.5,0.5,,,one,1,1,10.000000000000002,%,10.000000000000002,10.000000000000002,10.000000000000002,,1,too-few-cycles,,,16,hann,manual,3,16.0001,too-few-cycles',
  'P2,pkpk,pkpk,manual,C1,Sig A,,,hdo,recomputed,window,s,-0.003,0.003,,,all,,1,,V,,,,,,computing,,,,,,,,',
  'P4,xmax,xmax,manual,F1,,,,hdo,recomputed,window,Hz,0,5000,,,all,,1,,Hz,,,,,,memory,"{""available"":1000,""bytes"":66608}",,,,,,,',
  'P7,mean,mean,guess,C2,,,,hdo,recomputed,fixed,s,-1,1,-0.25,0.5,all,,4,,V,,1e-300,1.7976931348623157e+308,5e-324,3,non-finite,,gate-ignored;cycle-rule-not-applied,,,,,,',
];

const snapshot = (...rows) => ({ version: 1, profile: 'hdo', rows });
const fixture = snapshot(A, B, C, D, E, F, G, H);
const resultColumns = ['value', 'mean', 'min', 'max', 'sdev', 'num'];
const numericColumns = [
  'range_start', 'range_end', 'gate_start', 'gate_end', 'segment_number', 'segment_count',
  ...resultColumns, 'thd_f0_hz', 'thd_highest_harmonic', 'thd_f0_estimate_hz',
];
const numberPattern = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:e[+-][0-9]+)?$/;

function parseCsv(text) {
  const records = [];
  let i = text.startsWith('\ufeff') ? 1 : 0;
  while (i < text.length) {
    const record = [];
    for (;;) {
      if (text[i] === '"') {
        i++;
        let field = '';
        for (;;) {
          const quote = text.indexOf('"', i);
          if (quote < 0) throw new Error('unterminated quoted field');
          field += text.slice(i, quote);
          i = quote + 1;
          if (text[i] !== '"') break;
          field += '"';
          i++;
        }
        record.push(field);
      } else {
        const start = i;
        while (i < text.length && text[i] !== ',' && text[i] !== '\r' && text[i] !== '\n') {
          if (text[i] === '"') throw new Error('quote in unquoted field');
          i++;
        }
        record.push(text.slice(start, i));
      }
      if (text[i] === ',') {
        i++;
      } else {
        if (text.slice(i, i + 2) !== '\r\n') throw new Error('expected CRLF after record');
        i += 2;
        break;
      }
    }
    records.push(record);
  }
  return records;
}

function built(input, options) {
  const result = buildMeasureCsv(input, options);
  assert.ok(result.ok, JSON.stringify(result.errors));
  return result;
}

const cell = (record, column) => record[columns.indexOf(column)];
const cells = (record, names) => names.map((name) => cell(record, name));
const recordOf = (row) => parseCsv(built(snapshot(row)).text)[1];
const blanks = (length) => Array(length).fill('');

function assertErrors(input, errors) {
  assert.deepEqual(validateMeasureSnapshot(input), { ok: false, errors });
  assert.deepEqual(buildMeasureCsv(input), { ok: false, errors });
}

function lcg(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
}

const alphabet = ['a', ',', '"', '\n', '\r', ' ', '\t', '=', '+', '-', '@', '＝', '한', '글', '😀', '\ud800',
  '\udc00', '\u0000', '\u3000', '·'];

function randomString(random) {
  let text = '';
  const length = random() % 13;
  for (let i = 0; i < length; i++) text += alphabet[random() % alphabet.length];
  return text;
}

test('measure CSV header and empty snapshot', () => {
  const header = columns.join(',') + '\r\n';
  assert.equal(MEASURE_CSV_VERSION, 1);
  assert.equal(MEASURE_CSV_MIME, 'text/csv;charset=utf-8');
  assert.equal(MEASURE_CSV_PREFIX, 'Measure');
  assert.ok(Object.isFrozen(MEASURE_CSV_COLUMNS));
  assert.equal(MEASURE_CSV_COLUMNS.length, 35);
  assert.deepEqual(MEASURE_CSV_COLUMNS, columns);
  assert.ok(MEASURE_CSV_COLUMNS.every((name) => /^[a-z][a-z0-9_]*$/.test(name)));
  const result = built(snapshot());
  assert.deepEqual(result, { ok: true, text: '\ufeff' + header, rowCount: 0 });
  assert.equal(built(snapshot(), { bom: false }).text, header);
  assert.equal(built(snapshot(), { bom: null }).text, result.text);
  assert.deepEqual([...encodeUtf8(result.text).slice(0, 3)], [0xef, 0xbb, 0xbf]);
});

test('measure CSV exact A–H records and snapshot order', () => {
  const result = built(fixture);
  assert.equal(result.text, '\ufeff' + [columns.join(','), ...expectedRecords, ''].join('\r\n'));
  assert.equal(result.rowCount, 8);
  const records = parseCsv(result.text);
  assert.equal(records.length, 9);
  assert.ok(records.every((record) => record.length === 35));
  assert.deepEqual(parseCsv(built(snapshot(H, A)).text).slice(1).map((record) => record[0]), ['P7', 'P1']);
  assert.deepEqual(parseCsv('\ufeffa,"b\n""c""",\r\n'), [['a', 'b\n"c"', '']]);
  for (const bad of ['a\r', 'a\n', 'a', 'a"\r\n', '"a"b\r\n', '"a\r\n']) {
    assert.throws(() => parseCsv(bad));
  }
});

test('measure CSV numbers preserve the shortest round-trip decimal', () => {
  const cases = [
    [0, '0'], [-0, '0'], [2.468, '2.468'], [-0.064, '-0.064'], [1e-15, '1e-15'],
    [1.5e-7, '1.5e-7'], [1.5e-6, '0.0000015'], [0.1 + 0.2, '0.30000000000000004'],
    [123456789012, '123456789012'], [1e21, '1e+21'], [2 ** 53, '9007199254740992'],
    [Number.MAX_VALUE, '1.7976931348623157e+308'], [Number.MIN_VALUE, '5e-324'], [-1e-300, '-1e-300'],
  ];
  for (const [value, expected] of cases) assert.equal(csvNumber(value), expected);
  for (const value of [null, undefined, NaN, Infinity, -Infinity, '1']) assert.equal(csvNumber(value), '');

  const random = lcg(0xf934ab);
  const view = new DataView(new ArrayBuffer(8));
  let checked = 0;
  let subnormals = 0;
  while (checked < 2000) {
    view.setUint32(0, random());
    view.setUint32(4, random());
    const value = view.getFloat64(0);
    if (!Number.isFinite(value)) continue;
    if (value !== 0 && Math.abs(value) < 2 ** -1022) subnormals++;
    const field = csvNumber(value);
    assert.ok(Number(field) === value, field);
    assert.ok(numberPattern.test(field), field);
    checked++;
  }
  assert.ok(subnormals > 0);
});

test('measure CSV is locale independent', () => {
  const before = built(fixture).text;
  const numberLocale = Number.prototype.toLocaleString;
  const dateLocale = Date.prototype.toLocaleString;
  const intl = typeof Intl === 'undefined' ? null : Intl;
  const numberFormat = intl?.NumberFormat;
  const fail = () => { throw new Error('locale-dependent formatting'); };
  try {
    Number.prototype.toLocaleString = fail;
    Date.prototype.toLocaleString = fail;
    if (intl) intl.NumberFormat = fail;
    assert.equal(built(fixture).text, before);
  } finally {
    Number.prototype.toLocaleString = numberLocale;
    Date.prototype.toLocaleString = dateLocale;
    if (intl) intl.NumberFormat = numberFormat;
  }
  const [, first, ...rest] = parseCsv(before);
  for (const record of [first, ...rest]) {
    for (const field of cells(record, numericColumns)) {
      assert.ok(!/[, \u00a0\u202f]|[a-df-z]/i.test(field), field);
    }
  }
  assert.deepEqual(cells(first, ['unit', 'value']), ['V', '-0.064']);
});

test('measure CSV text normalizes and escapes deterministic random strings', () => {
  const cases = [
    ['plain', 'plain'], ['', ''], [null, ''], [undefined, ''], ['a,b', '"a,b"'],
    ['say "hi"', '"say ""hi"""'], ['line1\nline2', '"line1\nline2"'],
    ['a\r\nb', '"a\nb"'], ['a\rb', '"a\nb"'], [' lead', '" lead"'], ['trail ', '"trail "'],
    ['x\u0000y', 'x�y'], ['\ud800x', '�x'], ['x\udc00', 'x�'], ['😀', '😀'],
    ['My "fast", mean', '"My ""fast"", mean"'],
  ];
  for (const [input, expected] of cases) assert.equal(csvText(input), expected);

  const random = lcg(0x1dc96a);
  for (let i = 0; i < 3000; i++) {
    const engine = randomString(random);
    const normalized = Array.from(engine.split(/\r\n|\r/).join('\n'), (character) =>
      character.length === 1 && /[\u0000\ud800-\udfff]/.test(character) ? '\ufffd' : character).join('');
    const firstNonSpace = [...normalized].find((char) => ![' ', '\t', '\u3000'].includes(char));
    const guarded = ['\t', '\n'].includes(normalized[0]) ||
      ['=', '+', '-', '@', '＝', '＋', '－', '＠'].includes(firstNonSpace);
    const record = recordOf({ ...A, engine });
    assert.equal(record.length, 35);
    assert.equal(cell(record, 'engine'), (guarded ? "'" : '') + normalized);
  }
});

test('measure CSV guards spreadsheet formulas in text fields', () => {
  const cases = [
    ['=SUM(A1:A2)', "'=SUM(A1:A2)"], ['+1', "'+1"], ['-1', "'-1"], ['@cmd', "'@cmd"],
    ['=', "'="], ['-전류', "'-전류"], ['\t=1', "'\t=1"], ['\t', `"'\t"`],
    ['\r=1', `"'\n=1"`], ['\n=1', `"'\n=1"`], ['  =1', "'  =1"], ['　=1', "'　=1"],
    ['＝1', "'＝1"], ['＋1', "'＋1"], ['－1', "'－1"], ['＠x', "'＠x"],
    ['=HYPERLINK("http://example.invalid","x")', `"'=HYPERLINK(""http://example.invalid"",""x"")"`],
  ];
  for (const [input, expected] of cases) assert.equal(csvText(input), expected);
  for (const input of ['a=1', 'C1', 'Zc1', 'V·s', '시험 신호 1', 'P1']) assert.equal(csvText(input), input);

  const formula = '=1+1';
  const record = recordOf({
    ...A, parameter: formula, engine: formula, source1: formula, source1Signal: formula,
    source2: formula, source2Signal: formula, unit: formula, range: { ...A.range, unit: formula },
    statusVars: { name: formula },
  });
  for (const column of ['parameter', 'engine', 'source1', 'source1_signal', 'source2', 'source2_signal', 'unit', 'range_unit']) {
    assert.equal(cell(record, column), "'=1+1", column);
  }
  assert.equal(cell(record, 'status_detail'), '{"name":"=1+1"}');
  for (const [i, field] of record.entries()) {
    if (/^[=+\-@＝＋－＠\t\n]/.test(field)) {
      assert.ok(numericColumns.includes(columns[i]) && numberPattern.test(field), field);
    }
  }
  assert.equal(cell(recordOf(A), 'value'), '-0.064');
});

test('measure CSV preserves Korean text and encodes UTF-8 without a platform encoder', () => {
  const { text } = built(fixture);
  assert.ok(text.includes('시험 신호 1, ""A""'));
  assert.equal(cell(parseCsv(text)[2], 'source1_signal'), B.source1Signal);
  const cases = [
    ['A', [0x41]], ['모', [0xeb, 0xaa, 0xa8]], ['전', [0xec, 0xa0, 0x84]],
    ['·', [0xc2, 0xb7]], ['😀', [0xf0, 0x9f, 0x98, 0x80]], ['\ud800', [0xef, 0xbf, 0xbd]], ['', []],
  ];
  for (const [input, bytes] of cases) assert.deepEqual([...encodeUtf8(input)], bytes);
  if (typeof TextEncoder !== 'undefined') {
    const encoder = new TextEncoder();
    assert.deepEqual([...encodeUtf8(text)], [...encoder.encode(text)]);
    const random = lcg(0xc10ffe);
    for (let i = 0; i < 1000; i++) {
      const input = randomString(random);
      assert.deepEqual([...encodeUtf8(input)], [...encoder.encode(input)]);
    }
  }
});

test('measure CSV keeps missing and stale values distinct from their statuses', () => {
  const [, a, , c, d, , f, g] = parseCsv(built(fixture).text);
  assert.deepEqual(cells(c, resultColumns), blanks(resultColumns.length));
  assert.deepEqual(cells(c, ['status', 'status_detail']), ['missing-source', '{"name":"=1+2"}']);
  assert.deepEqual(d.slice(10, 19), blanks(9));
  assert.deepEqual(cells(d, ['parameter', 'status']), ['', 'not-computed']);
  assert.deepEqual(cells(f, resultColumns), blanks(resultColumns.length));
  assert.equal(cell(f, 'status'), 'computing');
  assert.equal(cell(g, 'status_detail'), '{"available":1000,"bytes":66608}');
  assert.deepEqual(cells(a, ['sdev', 'num', 'status']), ['', '1', 'ok']);

  const lastEmpty = recordOf({ slot: 'P1', status: 'last-segment-empty', value: null, mean: 4.5, num: 2 });
  assert.deepEqual(cells(lastEmpty, ['value', 'mean', 'status']), ['', '4.5', 'last-segment-empty']);
  assert.equal(cell(recordOf({ ...A, statusVars: {} }), 'status_detail'), '');
  assert.equal(built(snapshot({ slot: 'P10', status: 'empty' }), { bom: false }).text,
    columns.join(',') + '\r\nP10,,,,,,,,hdo,recomputed,,,,,,,,,,,,,,,,,empty,,,,,,,,\r\n');

  const computingThd = recordOf({
    slot: 'P1', status: 'computing', parameter: 'thd',
    thd: { f0: 50, window: 'hann', f0Mode: 'manual', highestHarmonic: 3, f0Estimate: 50.01, warnings: ['f0-off-peak'] },
  });
  assert.deepEqual(computingThd.slice(29), ['50', 'hann', 'manual', '', '', '']);
  assertErrors(snapshot({ ...A, statusVars: { bytes: NaN } }), [{ code: 'type', path: 'rows[0].statusVars.bytes' }]);
});

test('measure CSV blanks non-finite results and rejects non-finite context', () => {
  assert.deepEqual(cells(recordOf(H), ['value', 'mean', 'status']), ['', '', 'non-finite']);
  const partial = recordOf({ ...A, mean: -Infinity, status: 'partial-data' });
  assert.deepEqual(cells(partial, ['mean', 'status']), ['', 'partial-data']);
  const computing = recordOf({ ...F, value: NaN });
  assert.deepEqual(cells(computing, ['value', 'status']), ['', 'computing']);
  const thd = recordOf({ ...E, status: 'ok', thd: { ...E.thd, f0Estimate: NaN } });
  assert.deepEqual(cells(thd, ['thd_f0_estimate_hz', 'status']), ['', 'non-finite']);
  const num = recordOf({ ...A, num: Infinity });
  assert.deepEqual(cells(num, ['num', 'status']), ['', 'non-finite']);
  assertErrors(snapshot({ ...A, range: { ...A.range, start: -Infinity } }), [{ code: 'range', path: 'rows[0].range' }]);
  assertErrors(snapshot({ ...E, thd: { ...E.thd, f0: NaN } }), [{ code: 'thd', path: 'rows[0].thd.f0' }]);
  assertErrors(snapshot({ ...E, thd: { ...E.thd, highestHarmonic: 2 ** 53 } }),
    [{ code: 'thd', path: 'rows[0].thd.highestHarmonic' }]);
});

test('measure CSV retains very small, subnormal, and very large results', () => {
  const record = recordOf(H);
  assert.equal(Number(cell(record, 'min')), H.min);
  assert.equal(Number(cell(record, 'sdev')), H.sdev);
  assert.equal(Number(cell(record, 'max')), H.max);
});

test('measure CSV writes one-based segment numbers only for a chosen segment', () => {
  const segmentRecord = (segments) => recordOf({ ...A, segments });
  assert.deepEqual(cells(segmentRecord({ mode: 'one', index: 2, count: 3 }), ['segment_number', 'segment_count']), ['3', '3']);
  assert.equal(cell(segmentRecord({ mode: 'all', count: 3, index: null }), 'segment_number'), '');
  assert.deepEqual(cells(segmentRecord({ mode: 'all' }), ['segment_number', 'segment_count']), ['', '']);
  assert.deepEqual(cells(segmentRecord({ mode: 'one', index: 0 }), ['segment_number', 'segment_count']), ['1', '']);
  for (const [segments, field] of [
    [{ mode: 'one', index: 3, count: 3 }, 'index'],
    [{ mode: 'one', index: -1 }, 'index'],
    [{ mode: 'one', index: 1.5 }, 'index'],
    [{ mode: 'one' }, 'index'],
    [{ mode: 'last' }, 'mode'],
    [{ mode: 'all', index: 0 }, 'index'],
    [{ mode: 'all', count: 2 ** 53 }, 'count'],
  ]) assertErrors(snapshot({ ...A, segments }), [{ code: 'segments', path: `rows[0].segments.${field}` }]);
});

test('measure CSV validates field types and reports exact paths in order', () => {
  for (const [input, code, path] of [
    [null, 'not-object', ''],
    [[], 'not-object', ''],
    ['x', 'not-object', ''],
    [{ ...snapshot(A), version: 2 }, 'version', 'version'],
    [{ ...snapshot(A), rows: {} }, 'type', 'rows'],
    [snapshot(5), 'not-object', 'rows[0]'],
    [snapshot(A, A), 'duplicate-slot', 'rows[1].slot'],
    [{ ...snapshot(A), profile: 'HDO' }, 'code', 'profile'],
  ]) assertErrors(input, [{ code, path }]);

  for (const [patch, code, field] of [
    ...['P0', 'p1', 'X1', 'P1234567', 'P1\n'].map((slot) => [{ slot }, 'slot', 'slot']),
    [{ engine: 5 }, 'type', 'engine'],
    [{ value: '1' }, 'type', 'value'],
    [{ num: 1.5 }, 'integer', 'num'],
    [{ num: 2 ** 53 }, 'integer', 'num'],
    [{ status: 'OK' }, 'code', 'status'],
    [{ status: undefined }, 'code', 'status'],
    [{ origin: null }, 'code', 'origin'],
    [{ notes: ['Gate Ignored'] }, 'code', 'notes[0]'],
    [{ notes: 'x' }, 'type', 'notes'],
    [{ notes: null }, 'type', 'notes'],
    [{ range: { ...A.range, mode: 'view' } }, 'range', 'range.mode'],
    [{ range: { ...A.range, end: A.range.start } }, 'range', 'range'],
    [{ range: { ...A.range, start: undefined } }, 'range', 'range'],
    [{ range: { mode: 'record', end: 1 } }, 'range', 'range'],
    [{ range: [] }, 'not-object', 'range'],
    [{ range: { mode: 'record', unit: 5 } }, 'type', 'range.unit'],
    [{ gate: { start: 1, end: 0 } }, 'gate', 'gate'],
    [{ gate: { start: 0 } }, 'gate', 'gate'],
    [{ statusVars: { x: {} } }, 'type', 'statusVars.x'],
    [{ statusVars: JSON.parse('{"__proto__":1}') }, 'type', 'statusVars.__proto__'],
    [{ thd: { ...E.thd, window: 'flattop' } }, 'thd', 'thd.window'],
    [{ thd: { ...E.thd, f0Mode: undefined } }, 'thd', 'thd.f0Mode'],
    [{ thd: { ...E.thd, highestHarmonic: -1 } }, 'thd', 'thd.highestHarmonic'],
    [{ thd: { ...E.thd, f0Estimate: '1' } }, 'type', 'thd.f0Estimate'],
    [{ thd: { ...E.thd, warnings: null } }, 'type', 'thd.warnings'],
    [{ thd: { ...E.thd, warnings: ['Bad Warning'] } }, 'thd', 'thd.warnings[0]'],
  ]) assertErrors(snapshot({ ...A, ...patch }), [{ code, path: `rows[0].${field}` }]);
  assertErrors(snapshot({ ...A, engine: 5 }, { ...B, num: -1 }), [
    { code: 'type', path: 'rows[0].engine' }, { code: 'integer', path: 'rows[1].num' },
  ]);
  assertErrors(snapshot({ ...A, source1: 1, source2: 1, source1Signal: 1, origin: null, num: -1, unit: 1 }), [
    { code: 'type', path: 'rows[0].source1' }, { code: 'type', path: 'rows[0].source2' },
    { code: 'type', path: 'rows[0].source1Signal' }, { code: 'code', path: 'rows[0].origin' },
    { code: 'integer', path: 'rows[0].num' }, { code: 'type', path: 'rows[0].unit' },
  ]);
  assertErrors(snapshot(...Array(150).fill(5)), Array.from({ length: 100 }, (_, i) => ({ code: 'not-object', path: `rows[${i}]` })));

  const withExtras = { ...snapshot({ ...A, range: { ...A.range, extra: 1 }, extra: 1 }), extra: 1 };
  assert.equal(built(withExtras).text, built(snapshot(A)).text);
  assert.equal(built(snapshot({ ...G, statusVars: { available: 1000, bytes: 66608 } })).text, built(snapshot(G)).text);
  assert.deepEqual(validateMeasureSnapshot(snapshot(A)), { ok: true, errors: [] });
  assert.deepEqual(cells(recordOf({ ...A, range: { mode: 'record' } }), ['range_mode', 'range_unit', 'range_start', 'range_end']),
    ['record', '', '', '']);
  const future = { version: 1, profile: 'future.2', rows: [{ slot: 'P1', status: 'new-status', origin: 'future' }] };
  assert.deepEqual(cells(parseCsv(built(future).text)[1], ['profile', 'status', 'origin']), ['future.2', 'new-status', 'future']);
});

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, clone(field)]));
}

function freezeDeep(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

function fieldPaths(object, parent = []) {
  const paths = [];
  for (const [key, value] of Object.entries(object)) {
    const path = [...parent, key];
    paths.push(path);
    if (value !== null && typeof value === 'object') paths.push(...fieldPaths(value, path));
  }
  return paths;
}

test('measure CSV does not mutate or throw on JSON-like inputs and keeps full records', () => {
  const frozen = freezeDeep(clone(fixture));
  const before = JSON.stringify(frozen);
  const expected = built(fixture).text;
  assert.equal(built(frozen).text, expected);
  assert.equal(JSON.stringify(frozen), before);

  const longText = 'a'.repeat(100_000);
  let nested = [];
  for (let i = 1; i < 50; i++) nested = [nested];
  const random = lcg(0x2bc11);
  const paths = fieldPaths(fixture);
  const values = [undefined, null, NaN, '', '=x', [], {}, -1, 1e309, longText, nested];
  for (let i = 0; i < 2000; i++) {
    const input = clone(fixture);
    const path = paths[(random() >>> 8) % paths.length];
    const parent = path.slice(0, -1).reduce((value, key) => value[key], input);
    const key = path[path.length - 1];
    const action = i % (values.length + 1);
    if (action === values.length) delete parent[key];
    else parent[key] = values[action];
    const validation = validateMeasureSnapshot(input);
    const result = buildMeasureCsv(input);
    assert.equal(result.ok, validation.ok);
    if (result.ok) assert.ok(parseCsv(result.text).every((record) => record.length === 35));
  }
  assert.equal(cell(recordOf({ ...A, engine: longText }), 'engine'), longText);
  const rows = Array.from({ length: 5000 }, (_, i) => ({ slot: `P${i + 1}`, status: 'empty' }));
  const large = built(snapshot(...rows));
  assert.equal(large.rowCount, 5000);
  const records = parseCsv(large.text);
  assert.equal(records.length, 5001);
  assert.ok(records.every((record) => record.length === 35));
});

test('measure CSV file name reuses the Save Data naming rules', () => {
  assert.equal(measureCsvFileName(), 'Measure--Trace--00000.csv');
  for (const [title, counter, expected] of [
    ['', 0, 'Measure--Trace--00000.csv'],
    ['Bench run', 7, 'Measure--Bench run--00007.csv'],
    ['a/b:c*?', 12, 'Measure--a_b_c__--00012.csv'],
    [' . ', undefined, 'Measure--Trace--00000.csv'],
    ['시험 측정', undefined, 'Measure--시험 측정--00000.csv'],
  ]) {
    assert.equal(measureCsvFileName({ title, counter }), expected);
    assert.equal(measureCsvFileName({ title, counter }), exportFileName({ source: 'Measure', title, counter, ext: 'csv' }));
  }
  for (const counter of [100000, -1, 1.5]) {
    assert.throws(() => {
      try {
        measureCsvFileName({ counter });
      } catch (error) {
        assert.ok(error instanceof RangeError);
        throw error;
      }
    }, /counter/);
  }
});
