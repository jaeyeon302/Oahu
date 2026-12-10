import { test, assert } from './harness.js';
import { ascii, buildLss, buildXPortRecord, concat } from './fixtures.js';
import { decodeText, filetimeToDate, parseLss, parseXPortRecord } from '../js/lnb.js';
import { gridForMode, lssTimeWindow } from '../js/layout.js';
import { importScopeLabels } from '../js/annotate.js';
import { buildDescriptorModel } from '../js/descriptors.js';

function setup(options, lines = [], newline = '\r\n') {
  const bytes = concat([buildLss(options), ascii(lines.join('\r\n') + '\r\n')]);
  return decodeText(bytes).replace(/\r\n/g, newline);
}

test('lss edge: aliases resolve in file order and a child keeps the object it was assigned', () => {
  const { values, traces } = parseLss(setup({}, [
    'Set Parent = Acquisition',
    'Set Channel = pArEnT.C2',
    'Set A = cHaNnEl',
    'Set Parent = Math',
    'Set B = parent.F3',
    'A.View = True',
    'a.VerScale = 2.5',
    'B.View = False',
    'B.VerScale = 4',
  ]));
  assert.equal(values['XStreamDSO.Acquisition.C2.VerScale'], 2.5);
  assert.equal(values['XStreamDSO.Math.F3.VerScale'], 4);
  assert.equal(traces.C2.view, true);
  assert.equal(traces.F3.view, false);
});

test('lss edge: an OscilloSYNC remote scope exposes every channel from C9 through C16', () => {
  const lines = ['Set Slave = XStreamDSO.RemoteSlaveDSO'];
  const channels = Array.from({ length: 8 }, (_, index) => `C${index + 9}`);
  for (const [index, channel] of channels.entries()) {
    lines.push(`Set Input${index} = Slave.${channel}`, `Input${index}.VerScale = ${index + 1}`,
      `Input${index}.View = ${index % 2 === 0 ? 'True' : 'False'}`);
  }
  const { traces } = parseLss(setup({}, lines));
  assert.deepEqual(Object.keys(traces), channels);
  for (const [index, channel] of channels.entries()) {
    assert.equal(traces[channel].path, `XStreamDSO.RemoteSlaveDSO.${channel}`);
    assert.equal(traces[channel].verScale, index + 1);
    assert.equal(traces[channel].view, index % 2 === 0);
  }
});

test('lss edge: line endings, blank lines, comments, and escaped quotes preserve literal values', () => {
  const lines = [
    '', '  ', "' C1.VerScale = 90", 'Rem first comment: C1.VerScale = 91',
    'C1.VerScale = 2 : Rem remaining comment: C1.VerScale = 92',
    `C1.LabelsText = "A: it's ""quoted""" : C1.ViewLabels = true ' C1.VerScale = 93`,
    '',
  ];
  const options = { traces: { C1: {} } };
  const crlf = parseLss(setup(options, lines));
  for (const newline of ['\n', '\r']) assert.deepEqual(parseLss(setup(options, lines, newline)), crlf);
  assert.equal(crlf.traces.C1.verScale, 2);
  assert.equal(crlf.traces.C1.label, `A: it's "quoted"`);
  assert.equal(crlf.traces.C1.viewLabels, true);
});

test('lss edge: known and unknown GridMode strings survive parsing and reach the layout selector', () => {
  const modes = {
    Single: [1, 1], Dual: [2, 1], Triple: [3, 1], Triplex: [3, 1], Quad: [4, 1], Hex: [6, 1],
    Octal: [8, 1], Tandem: [1, 2], Quattro: [2, 2], Twelve: [4, 3], Sixteen: [8, 2], Twenty: [10, 2],
    XYSingle: [1, 1], XYDual: [2, 1], XY: [5, 1], Auto: [5, 1], FutureMode: [5, 1],
  };
  for (const [mode, [rows, cols]] of Object.entries(modes)) {
    const lss = parseLss(setup({ gridMode: mode }));
    assert.equal(lss.gridMode, mode);
    assert.deepEqual(gridForMode(lss.gridMode, 5), { rows, cols }, mode);
  }
});

test('lss edge: absent horizontal scale gives no time window and omitted offsets use defaults', () => {
  const missing = parseLss(setup({}, ['Set Horizontal = Acquisition.Horizontal', 'Horizontal.HorOffset = 2']));
  assert.equal(missing.values['XStreamDSO.Acquisition.Horizontal.HorScale'], undefined);
  assert.equal(lssTimeWindow(missing.values), null);
  const partial = parseLss(setup({}, ['Set Horizontal = Acquisition.Horizontal', 'Horizontal.HorScale = 0.25']));
  assert.deepEqual(lssTimeWindow(partial.values), { tStart: -1.25, tEnd: 1.25, perDiv: 0.25 });
});

test('lss edge: labels retain visibility, text, and numeric or serialized positions', () => {
  const lss = parseLss(setup({ traces: {
    C1: { label: 'Shown' }, C2: { label: 'Hidden' }, C3: { label: 'Invalid time' },
    C4: { label: 'Unplaced' }, C5: {},
  } }, [
    'C1.LabelsPosition = "-2.5e-6|saved coordinate"',
    'C2.ViewLabels = False',
    'C2.LabelsPosition = 0',
    'C3.LabelsPosition = "bad|saved coordinate"',
    'C5.ViewLabels = True',
  ]));
  assert.equal(lss.values['XStreamDSO.Acquisition.C1.LabelsPosition'], '-2.5e-6|saved coordinate');
  assert.equal(lss.values['XStreamDSO.Acquisition.C2.LabelsPosition'], 0);
  const paneOf = { C1: 0, C2: 0, C3: 0, C4: 0, C5: 0 };
  const labels = importScopeLabels(lss, paneOf, {});
  assert.deepEqual(labels.map(({ trace, text, t, hidden }) => [trace, text, t, hidden === true]), [
    ['C1', 'Shown', -2.5e-6, false], ['C3', 'Invalid time', null, false],
    ['C4', 'Unplaced', null, false], ['C2', 'Hidden', 0, true],
  ]);
});

test('lss edge: trigger properties use the selected type and fall back per source', () => {
  const lines = [
    'Set Trigger = Acquisition.Trigger', 'Trigger.Edge.Source = "C1"', 'Trigger.Edge.Level = 9',
    'Trigger.Width.Source = "C4"', 'Trigger.Width.Level = 0', 'Trigger.Width.Coupling = "AC"',
    'Trigger.C4Level = -0.25', 'Trigger.C4Slope = "Negative"', 'Trigger.C4Coupling = "DC"',
    'Trigger.Glitch.Source = "C4"', 'Acquisition.TriggerMode = "Stopped"',
  ];
  const cases = [
    ['Edge', { source: 'C1', coupling: '—', mode: 'Stop', level: '9.00\u202fV', type: 'Edge', slope: '—' }],
    ['Width', { source: 'C4', coupling: 'AC', mode: 'Stop', level: '0\u202fV', type: 'Width', slope: 'Negative' }],
    ['Glitch', { source: 'C4', coupling: 'DC', mode: 'Stop', level: '-250\u202fmV', type: 'Glitch', slope: 'Negative' }],
  ];
  for (const [type, expected] of cases) {
    const lss = parseLss(setup({}, [...lines, `Trigger.Type = "${type}"`]));
    assert.equal(lss.values['XStreamDSO.Acquisition.Trigger.C4Level'], -0.25);
    assert.deepEqual(buildDescriptorModel({ lss }).trigger, expected, type);
  }
});

test('lss edge: a one-mebibyte setup reaches its final assignment within four seconds', () => {
  const limit = 4_000;
  const size = 1_048_576; // One mebibyte in bytes.
  const initial = buildLss({ traces: { C1: { verScale: 2 } } });
  const final = ascii('C1.VerScale = 17\r\n');
  const filler = 'C1.VerOffset = -3.25 : Rem benign repeated setting\r\n';
  const available = size - initial.length - final.length;
  const lines = filler.repeat(Math.floor(available / filler.length));
  const padding = ascii(lines + ' '.repeat(available - lines.length));
  const bytes = concat([initial, padding, final]);
  assert.equal(bytes.length, size);
  const text = decodeText(bytes);
  const start = Date.now();
  const { traces } = parseLss(text);
  const elapsed = Date.now() - start;
  assert.equal(traces.C1.verScale, 17);
  assert.equal(traces.C1.verOffset, -3.25);
  assert.ok(elapsed < limit, `parse took ${elapsed} ms (limit ${limit} ms)`);
});

test('xport edge: entities decode once in report and nested trace fields', () => {
  const bytes = buildXPortRecord({
    title: '&quot;A&quot; &amp; B &lt;2&gt;', description: '  &#233;&#x1F600; &apos;x&apos; &amp;lt;  ',
    traces: ['C&#52;&amp;X'],
  });
  const record = parseXPortRecord(decodeText(bytes));
  assert.equal(record.title, '"A" & B <2>');
  assert.equal(record.description, "é😀 'x' &lt;");
  assert.deepEqual(record.steps[0].traces, [{ filename: 'C4&X.trc', source: 'C4&X' }]);
});

test('xport edge: absent report and step fields yield empty values and derive the step count', () => {
  const fixture = decodeText(buildXPortRecord());
  const edited = ascii(fixture.replace(/<ReportEntry>[\s\S]*?<\/ReportEntry>/, '')
    .replace(/<(?:ScreenDumps|Setup|Source)\b[^>]*>[\s\S]*?<\/(?:ScreenDumps|Setup|Source)>/g, ''));
  const record = parseXPortRecord(decodeText(edited));
  assert.deepEqual(record, {
    title: '', description: '', reportTime: '', numSteps: 1,
    steps: [{ screenDumps: [], setup: '', traces: [{ filename: 'C1.trc', source: '' }] }],
  });
});

test('xport edge: FILETIME conversion preserves whole milliseconds at both epochs', () => {
  const cases = [
    ['0', '1601-01-01T00:00:00.000Z'],
    ['0000009999', '1601-01-01T00:00:00.000Z'],
    ['10000', '1601-01-01T00:00:00.001Z'],
    ['116444735999999999', '1969-12-31T23:59:59.999Z'],
    ['116444736000000000', '1970-01-01T00:00:00.000Z'],
    ['116444736000010000', '1970-01-01T00:00:00.001Z'],
  ];
  for (const [ticks, iso] of cases) assert.equal(filetimeToDate(ticks).toISOString(), iso, ticks);
  assert.equal(filetimeToDate('18446744073709551615').getTime(), 1_833_029_933_770_955);
  for (const invalid of ['', '-1', '1.5', '123junk', '9'.repeat(32)]) {
    assert.ok(Number.isNaN(filetimeToDate(invalid).getTime()), `invalid tick value ${invalid}`);
  }
});

// Not registered: the fix (REPORT of Codex task 07) also changes lssTimeWindow in js/layout.js and
// importScopeLabels in js/annotate.js, so it is applied after R15. Call KNOWN_FAILURES[i].fn() to check.
export const KNOWN_FAILURES = [
  {
    name: 'lss edge: dotted identifiers are case insensitive and mixed-case reassignment keeps the last value',
    why: 'Visual Basic Scripting Edition treats identifier case as insignificant even after the root or alias.',
    expected: 'Mixed-case paths update the grid, standard channels, horizontal window, and the selected trace label.',
    actual: 'GridMode stays Single, the original C1 visibility stays true, and differently cased assignments have separate keys.',
    fn() {
      const lss = parseLss(setup({ traces: { C1: {} } }, [
        'xstreamdso.disPLAY.griDMODE = "Quad"',
        'c1.vIeW = False',
        'xstreamdso.acquisition.c1.verscale = 2.5',
        'C1.VERSCALE = 4',
        'xstreamdso.remoteslavedso.c9.VIEW = True',
        'Set Other = XStreamDSO.Math.C1',
        'Other.LabelsPosition = 5',
        'Other.View = True',
        'Other.UseGrid = "YT1"',
        'c1.VIEWLABELS = True',
        'c1.labelstext = "Mixed case"',
        'c1.labelsposition = 0.5',
        'Acquisition.HORIZONTAL.horscale = 0.25',
        'Acquisition.Horizontal.HorOffset = 1',
      ]));
      assert.equal(lss.gridMode, 'Quad');
      assert.deepEqual(Object.keys(lss.traces), ['C1', 'C9']);
      assert.equal(lss.traces.C1.view, false);
      assert.equal(lss.traces.C1.verScale, 4);
      assert.equal(lss.traces.C9.path, 'XStreamDSO.RemoteSlaveDSO.C9');
      assert.equal(lss.traces.C9.view, true);
      assert.equal(importScopeLabels(lss, { C1: 0 }, {})[0].t, 0.5);
      assert.deepEqual(lssTimeWindow(lss.values), { tStart: -2.25, tEnd: 0.25, perDiv: 0.25 });
      const matches = Object.keys(lss.values).filter((path) => path.toLowerCase() === 'xstreamdso.acquisition.c1.verscale');
      assert.equal(matches.length, 1);
      assert.equal(lss.values[matches[0]], 4);
    },
  },
];
