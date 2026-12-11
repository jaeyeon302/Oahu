import { test, assert } from './harness.js';
import { buildLss } from './fixtures.js';
import { decodeText, parseLss } from '../js/lnb.js';
import { defaultColor } from '../js/colors.js';
import {
  I18N, bodyLines, buildDescriptorModel, drawDescriptorStrip, formatSI, layoutDescriptorStrip, stripHeight, mathText,
} from '../js/descriptors.js';

/** Setup.lss from the fixture builder plus extra VBScript lines (Horizontal, Trigger, Alias...). */
function setup(o, extra) {
  return parseLss(decodeText(buildLss(o)) + extra.join('\r\n') + '\r\n');
}

// An invented Quad notebook (synthetic values, SetMaximumMemory): one voltage channel and math currents.
const QUAD = setup({
  model: 'WR8058HD',
  gridMode: 'Quad',
  traces: {
    C3: { verScale: 5, verOffset: -7.4618 },
    F1: { label: 'Load current' },
    F2: {}, F3: {}, F4: {},
    F5: { label: 'Vbus' },
  },
}, [
  'Set Horizontal = Acquisition.Horizontal',
  'Horizontal.Maximize = "SetMaximumMemory"',
  'Horizontal.SampleRate = 100000',
  'Horizontal.HorScale = 0.005',
  'Horizontal.HorOffset = 0',
  'Horizontal.HorOffsetOrigin = 5',
  'Horizontal.MaxSamples = 1000000',
  'Acquisition.TriggerMode = "Stopped"',
  'Set Trigger = Acquisition.Trigger',
  'Trigger.Type = "Edge"',
  'Trigger.Edge.Source = "C3"',
  'Trigger.Edge.Level = 2.5',
  'Trigger.Edge.Slope = "Either"',
  'Trigger.Edge.Coupling = "AC"',
  'C3.Alias = "Vout"',
  'C3.Unit = "V"',
  'F1.Alias = "iu"',
  'F2.Alias = "iv"',
  'F3.Alias = "$i_{w}$"',
]);

const amps = { vUnit: 'A', count: 1000000, dt: 5e-8, t0: -0.025, header: { nominalBits: 12 } };

function quadModel(patch = {}) {
  return buildDescriptorModel({
    names: ['C3', 'F1', 'F2', 'F3', 'F4', 'F5'],
    lss: QUAD,
    traces: { F1: amps, F2: amps, F3: amps, F4: amps },
    frames: {
      C3: { center: 7.4618, perDiv: 5 },
      F1: { center: 0, perDiv: 10 }, F2: { center: 0, perDiv: 10 }, F3: { center: 0, perDiv: 10 },
      F4: { center: 0, perDiv: 2 },
    },
    colors: { C3: '#ff0080', F1: '#1D966B' },
    view: { tStart: -0.025, tEnd: 0.025 },
    selected: 'F3',
    ...patch,
  });
}

// An invented Quattro notebook (synthetic values, FixedSampleRate, delayed trigger).
const QUATTRO = setup({
  model: 'WR8208HD',
  gridMode: 'Quattro',
  traces: { C1: { verScale: 5, verOffset: 0 }, C2: { verScale: 1, verOffset: 0 } },
}, [
  'Set Horizontal = Acquisition.Horizontal',
  'Horizontal.Maximize = "FixedSampleRate"',
  'Horizontal.SampleRate = 10000000',
  'Horizontal.HorScale = 0.01',
  'Horizontal.HorOffset = -0.03',
  'Horizontal.MaxSamples = 2000000',
  'Acquisition.TriggerMode = "Stopped"',
  'Acquisition.Trigger.Type = "Edge"',
  'Acquisition.Trigger.Edge.Source = "C2"',
  'Acquisition.Trigger.Edge.Level = 0.75',
  'Acquisition.Trigger.Edge.Slope = "Positive"',
  'Acquisition.Trigger.Edge.Coupling = "DC"',
  'C1.Unit = "A"',
  'C2.Unit = "V"',
]);

test('descriptors: I18N has the same non-empty keys in English and Korean', () => {
  const en = Object.keys(I18N.en).sort();
  assert.deepEqual(Object.keys(I18N.ko).sort(), en);
  for (const key of en) assert.ok(I18N.en[key] && I18N.ko[key], key);
  // Instrument headings stay as on the scope; tooltips are translated.
  assert.equal(I18N.ko['descriptors.timebase'], 'Timebase');
  assert.equal(I18N.ko['descriptors.trigger'], 'Trigger');
  assert.ok(I18N.ko['descriptors.traceHint'] !== I18N.en['descriptors.traceHint']);
  // The on/off toggle's labels; the inline rename editor (and its strings) is gone.
  assert.equal(I18N.en['trace.on'], 'Turn {name} off');
  assert.equal(I18N.en['trace.off'], 'Turn {name} on');
  for (const key of en) assert.ok(!/rename/i.test(key), key);
  // American English (Center, not Centre).
  for (const key of en) assert.ok(!/centre|colour/i.test(I18N.en[key]), key);
});

test('descriptors: formatSI uses 3 significant digits and SI prefixes like MAUI', () => {
  const cases = [
    [[2.5, 'V'], '2.50\u202fV'], [[15, 'A'], '15.0\u202fA'], [[1, 'V'], '1.00\u202fV'], [[1.05, 'V'], '1.05\u202fV'],
    [[0.01, 's'], '10.0\u202fms'], [[100, 'V'], '100\u202fV'], [[-0.0025, 'V'], '-2.50\u202fmV'],
    [[0.99996, 'V'], '1.00\u202fV'], [[999.6e-6, 's'], '1.00\u202fms'], [[1e-6, 's'], '1.00\u202fµs'], [[1e-3, 's'], '1.00\u202fms'],
    [[15, ''], '15.0'], [[0.015, ''], '15.0\u202fm'], [[0, 'V'], '0\u202fV'], [[-0, 'A'], '0\u202fA'],
    [[NaN, 'V'], '—'], [[Infinity, 'V'], '—'], [[undefined, 'V'], '—'],
  ];
  for (const [[v, u], want] of cases) assert.equal(formatSI(v, u), want, `${v} ${u}`);
  const compact = [
    [[0.01, 's'], '10\u202fms'], [[4e-7, 's'], '400\u202fns'], [[0.0025, 's'], '2.5\u202fms'], [[0.02, 's'], '20\u202fms'],
    [[2.5e6, 'S'], '2.5\u202fMS'], [[1e7, 'S'], '10\u202fMS'], [[5e5, 'S'], '500\u202fkS'], [[1e6 + 2, 'S'], '1\u202fMS'],
    [[25e6, 'S/s'], '25\u202fMS/s'], [[50e6, 'S/s'], '50\u202fMS/s'], [[12.5e9, 'S/s'], '12.5\u202fGS/s'],
  ];
  for (const [[v, u], want] of compact) assert.equal(formatSI(v, u, { trim: true }), want, `${v} ${u}`);
});

test('descriptors: dB and percent scales have no prefix in the strip', () => {
  const model = buildDescriptorModel({
    names: ['C1', 'F1'],
    traces: { C1: { vUnit: '%' }, F1: { vUnit: 'dBm' } },
    frames: { C1: { perDiv: 0.4, center: 0.35 }, F1: { perDiv: 0.05 } },
    selected: 'F1',
  });
  assert.equal(model.traces[0].body[0], '0.400\u202f%');
  assert.equal(model.traces[0].body[1], '-0.35\u202f%');
  assert.equal(model.traces[1].body[0], '0.0500\u202fdBm/div');
  assert.equal(formatSI(1e-8, 'dB', { digits: 4, trim: true }), '1e-8\u202fdB');
});

test('descriptors: finite nonzero scales stay nonzero outside the SI prefix range', () => {
  const model = buildDescriptorModel({ names: ['C1'], traces: { C1: { vUnit: 'V' } },
    frames: { C1: { perDiv: 1e-20 } }, selected: 'C1' });
  assert.equal(model.traces[0].body[0], '1.00e-20\u202fV/div');
  assert.equal(formatSI(-1e-20, 's', { digits: 4 }), '-1.000e-20\u202fs');
  assert.equal(formatSI(Number.MAX_VALUE, 'V', { digits: 4 }), '1.798e+308\u202fV');
});

test('descriptors: trace boxes of a Quad notebook read like the scope screen', () => {
  const m = quadModel();
  assert.deepEqual(m.traces.map((t) => t.name), ['C3', 'F1', 'F2', 'F3', 'F4', 'F5']);
  const [c3, f1, f2, f3, f4, f5] = m.traces;
  assert.deepEqual(c3.header, ['C3', 'Vout']);
  assert.deepEqual(c3.body, ['5.00\u202fV', '-7.5\u202fV']);           // V/div, offset (unit from C3.Unit)
  assert.equal(c3.color, '#FF0080');
  assert.deepEqual(f1.header, ['F1', 'iu']);                 // Alias wins over LabelsText
  assert.deepEqual(f1.body, ['10.0\u202fA', '5\u202fms']);             // V/div from the frame, time/div of the view
  assert.equal(f1.color, '#1D966B');
  assert.equal(f2.color, defaultColor('F2'));
  assert.deepEqual(f3, {
    name: 'F3', color: defaultColor('F3'), textColor: '#000000', header: ['F3', '$i_{w}$'],
    body: ['10.0\u202fA/div', '5.00\u202fms/div'], selected: true, off: false, progress: null, failed: false,
  });
  assert.deepEqual(f4.body, ['2.00\u202fA', '5\u202fms']);
  assert.equal(f4.header[1], '');
  assert.equal(f4.selected, false);
  assert.deepEqual(f5.header, ['F5', 'Vbus']);               // LabelsText when there is no Alias
  assert.deepEqual(f5.body, ['—', '5\u202fms']);                  // not loaded yet: no frame
});

test('descriptors: a non-channel trace with its own time window shows its own T/div (R15)', () => {
  const m = quadModel({
    names: ['C3', 'F1', 'F2', 'F3', 'Zc1'],
    windows: {
      F1: { tStart: 0, tEnd: 0.001 }, // 100 us/div
      F3: { tStart: -0.01, tEnd: 0.01 }, // selected: 2 ms/div
      Zc1: { tStart: 0, tEnd: 2e-5 },
      C3: { tStart: 0, tEnd: 1 },      // channels always follow the timebase
      F2: { tStart: 1, tEnd: 1 },      // not a window: follows
    },
    frames: { C3: { center: 7.4618, perDiv: 5 }, F1: { center: 0, perDiv: 10 }, F3: { center: 0, perDiv: 10 },
      Zc1: { center: 1, perDiv: 0.5 } },
    traces: { F1: amps, F3: amps, Zc1: amps },
  });
  const [c3, f1, f2, f3, zc1] = m.traces;
  assert.deepEqual(c3.body, ['5.00\u202fV', '-7.5\u202fV']);
  assert.deepEqual(f1.body, ['10.0\u202fA', '100\u202fµs']);
  assert.deepEqual(f2.body, ['—', '5\u202fms']);
  assert.deepEqual(f3.body, ['10.0\u202fA/div', '2.00\u202fms/div']);
  assert.deepEqual(zc1.body, ['500\u202fmA', '2\u202fµs']);
  assert.equal(m.timebase.perDiv, '5.00\u202fms/div', 'the Timebase box keeps the global view');
});

test('descriptors: a trace whose horizontal unit is not seconds (an FFT in Hz) shows its scale in that unit', () => {
  const m = quadModel({
    names: ['C3', 'F1', 'F2', 'F3', 'Zc1'],
    windows: { F2: { tStart: 0, tEnd: 1000 }, Zc1: { tStart: 0, tEnd: 2e-5 } },
    frames: { F1: { center: 0, perDiv: 10 }, F2: { center: 0, perDiv: 20 }, F3: { center: 0, perDiv: 10 },
      Zc1: { center: 0, perDiv: 20 } },
    traces: { F1: amps, F2: { ...amps, vUnit: 'dB' }, F3: { ...amps, vUnit: 'dB' }, Zc1: { ...amps, vUnit: 'dB' } },
    // As scope.js gives them (zoom.js horizontalUnit): F1 in seconds, F2 and F3 in Hz, the zoom
    // trace Zc1 its source's; C3 a channel (always the timebase's).
    hUnits: { C3: 'Hz', F1: 's', F2: 'Hz', F3: 'Hz', Zc1: 'Hz' },
  });
  const [c3, f1, f2, f3, zc1] = m.traces;
  assert.deepEqual(c3.body, ['5.00\u202fV', '-7.5\u202fV'], 'a channel: V/div and offset');
  assert.deepEqual(f1.body, ['10.0\u202fA', '5\u202fms']);
  assert.deepEqual(f2.body, ['20.0\u202fdB', '100\u202fHz'], 'its own window, in Hz');
  assert.deepEqual(f3.body, ['10.0\u202fdB/div', '—'], 'selected; no window of its own: never the view\'s seconds as Hz');
  assert.deepEqual(zc1.body, ['20.0\u202fdB', '2\u202fµHz']);
  assert.equal(m.timebase.perDiv, '5.00\u202fms/div', 'the Timebase box stays in seconds');
  // Without hUnits (unit not known yet) every box shows seconds, as before.
  assert.deepEqual(quadModel({ names: ['F2'], windows: { F2: { tStart: 0, tEnd: 1000 } }, selected: null,
    frames: { F2: { center: 0, perDiv: 20 } }, traces: { F2: amps } }).traces[0].body, ['20.0\u202fA', '100\u202fs']);
});

test('descriptors: a zoom trace whose source is not loaded yet takes the unit from the source\'s Setup.lss entry', () => {
  const model = (patch) => quadModel({
    names: ['C3', 'Zc1'], traces: {}, frames: { Zc1: { center: 0, perDiv: 0.5 } },
    windows: { Zc1: { tStart: 0, tEnd: 2e-5 } }, selected: null, ...patch,
  });
  assert.deepEqual(model({ sources: { Zc1: 'C3' } }).traces[1].body, ['500\u202fmV', '2\u202fµs']);
  // Without its source the name alone has no Setup.lss entry; a loaded unit always wins.
  assert.deepEqual(model({}).traces[1].body, ['500\u202fm', '2\u202fµs']);
  assert.deepEqual(model({ sources: { Zc1: 'C3' }, traces: { Zc1: amps } }).traces[1].body, ['500\u202fmA', '2\u202fµs']);
});

test('descriptors: HD, Timebase and Trigger of a SetMaximumMemory notebook', () => {
  const m = quadModel();
  assert.deepEqual(m.hd, { title: 'HD', body: '12\u202fBits' });
  assert.deepEqual(m.timebase, { delay: '0.0\u202fms', perDiv: '5.00\u202fms/div', points: '1\u202fMS', rate: '20\u202fMS/s' });
  assert.deepEqual(m.trigger, { source: 'C3', coupling: 'AC', mode: 'Stop', level: '2.50\u202fV', type: 'Edge', slope: 'Either' });
});

test('descriptors: FixedSampleRate notebook, delayed timebase, selected channel', () => {
  const m = buildDescriptorModel({
    names: ['C1', 'C2'],
    lss: QUATTRO,
    traces: { C2: { vUnit: 'V', count: 1e6, dt: 1e-7, header: { nominalBits: 12 } } },
    frames: { C1: { center: 0, perDiv: 5 } },
    view: { tStart: -0.02, tEnd: 0.08 },
    selected: 'C1',
  });
  assert.deepEqual(m.traces[0].body, ['5.00\u202fA/div', '0\u202fA']);   // selected channel: units, offset
  assert.deepEqual(m.traces[1].body, ['1.00\u202fV', '0\u202fV']);       // from Setup.lss (no frame yet)
  assert.deepEqual(m.timebase, { delay: '-30.0\u202fms', perDiv: '10.0\u202fms/div', points: '1\u202fMS', rate: '10\u202fMS/s' });
  assert.deepEqual(m.trigger, { source: 'C2', coupling: 'DC', mode: 'Stop', level: '750\u202fmV', type: 'Edge', slope: 'Positive' });
});

test('descriptors: the Timebase box shows the current view (MAUI delay rule), the record stays', () => {
  const tb = (view, lss = QUATTRO) => buildDescriptorModel({ names: ['C1', 'C2'], lss, view }).timebase;
  // The window the notebook opens with gives back Setup.lss HorScale and HorOffset.
  assert.deepEqual(tb({ tStart: -0.02, tEnd: 0.08 }), { delay: '-30.0\u202fms', perDiv: '10.0\u202fms/div', points: '1\u202fMS', rate: '10\u202fMS/s' });
  // Zoomed in 4x around the trigger: 2.5 ms/div, delay 0 in the prefix of the time/div.
  assert.deepEqual(tb({ tStart: -0.0125, tEnd: 0.0125 }), { delay: '0.0\u202fms', perDiv: '2.50\u202fms/div', points: '1\u202fMS', rate: '10\u202fMS/s' });
  // Panned right by 1 ms: the trigger moves left, delay -1 ms.
  assert.equal(tb({ tStart: -0.0115, tEnd: 0.0135 }).delay, '-1.00\u202fms');
  // HorOffsetOrigin: the trigger sits that many divisions from the left edge when the delay is 0.
  const origin2 = { ...QUATTRO, values: { ...QUATTRO.values, 'XStreamDSO.Acquisition.Horizontal.HorOffsetOrigin': 2 } };
  assert.equal(tb({ tStart: -0.02, tEnd: 0.08 }, origin2).delay, '0.0\u202fms');
  assert.equal(tb({ tStart: -0.03, tEnd: 0.07 }, origin2).delay, '10.0\u202fms');
  // No view: the Setup.lss values.
  assert.deepEqual(tb(null), { delay: '-30.0\u202fms', perDiv: '10.0\u202fms/div', points: '1\u202fMS', rate: '10\u202fMS/s' });
  // No Setup.lss (bare .trc files): the view still gives time/div and delay (origin 5).
  assert.deepEqual(tb({ tStart: 0, tEnd: 1e-3 }, null), { delay: '-500\u202fµs', perDiv: '100\u202fµs/div', points: '—', rate: '—' });
});

test('descriptors: channel offsets use 2 significant digits below 100, and the frame wins', () => {
  const body = (center, perDiv = 1) => buildDescriptorModel({
    names: ['C1'], traces: { C1: { vUnit: 'V' } }, frames: { C1: { center, perDiv } },
  }).traces[0].body;
  assert.deepEqual(body(4.8372, 2.5), ['2.50\u202fV', '-4.8\u202fV']);
  assert.deepEqual(body(-0.123), ['1.00\u202fV', '123\u202fmV']);
  assert.deepEqual(body(99.4), ['1.00\u202fV', '-99\u202fV']);
  assert.deepEqual(body(-150), ['1.00\u202fV', '150\u202fV']);
  assert.deepEqual(body(-0.05), ['1.00\u202fV', '50\u202fmV']);
  assert.deepEqual(body(0), ['1.00\u202fV', '0\u202fV']);
  // A rescale in Oahu (frame) shows instead of the Setup.lss value.
  const m = quadModel({ frames: { C3: { center: 0, perDiv: 2 } } });
  assert.deepEqual(m.traces[0].body, ['2.00\u202fV', '0\u202fV']);
});

test('descriptors: header text is black as on the scope, white on very dark trace colours', () => {
  const text = (color) => buildDescriptorModel({ names: ['C1'], colors: { C1: color } }).traces[0].textColor;
  for (const c of ['#FF0000', '#5C5BFF', '#5C5BA5', '#995000', '#00DBDB']) assert.equal(text(c), '#000000', c);
  for (const c of ['#000000', '#004488', '#800000', '#2F4F4F', '#880088']) assert.equal(text(c), '#FFFFFF', c);
  const c7 = buildDescriptorModel({ names: ['C7'] }).traces[0]; // default C7 is black
  assert.deepEqual([c7.color, c7.textColor], ['#000000', '#FFFFFF']);
});

test('descriptors: user names override the scope alias; a blank name restores it', () => {
  assert.equal(quadModel({ aliases: { C3: 'Phase $a$' } }).traces[0].header[1], 'Phase $a$');
  assert.equal(quadModel({ aliases: { C3: '  ' } }).traces[0].header[1], 'Vout');
  assert.equal(quadModel({ aliases: { C3: '' } }).traces[0].header[1], 'Vout');
});

test('descriptors: without a view the trace boxes show the Setup.lss time/div', () => {
  const m = quadModel({ view: null, selected: null });
  assert.deepEqual(m.traces[1].body, ['10.0\u202fA', '5\u202fms']);
  assert.deepEqual(m.traces[3].body, ['10.0\u202fA', '5\u202fms']);
});

test('descriptors: Setup.lss keys are read case-insensitively', () => {
  const lss = {
    model: 'WR8108HD',
    traces: {},
    values: {
      'xstreamdso.acquisition.trigger.TYPE': 'Edge',
      'XStreamDSO.ACQUISITION.Trigger.edge.SOURCE': 'C2',
      'XStreamDSO.Acquisition.Trigger.Edge.level': -0.025,
      'XStreamDSO.Acquisition.Trigger.Edge.Slope': 'Negative',
      'XStreamDSO.Acquisition.triggermode': 'normal',
      'XSTREAMDSO.acquisition.horizontal.horscale': 4e-7,
      'XStreamDSO.Acquisition.Horizontal.HorOffset': 2e-7,
    },
  };
  const m = buildDescriptorModel({ names: [], lss, traces: { C2: { vUnit: 'A' } } });
  assert.deepEqual(m.trigger, {
    source: 'C2', coupling: '—', mode: 'Normal', level: '-25.0\u202fmA', type: 'Edge', slope: 'Negative',
  });
  assert.equal(m.timebase.perDiv, '400\u202fns/div');
  assert.equal(m.timebase.delay, '200\u202fns');
});

test('descriptors: trigger level, slope and coupling fall back to the per-source keys', () => {
  // MAUI writes Trigger.<Source>Level/Slope/Coupling for every source next to Trigger.Edge.*;
  // other trigger types may have no Level/Slope/Coupling of their own.
  const values = {
    'XStreamDSO.Acquisition.Trigger.Type': 'Width',
    'XStreamDSO.Acquisition.Trigger.Width.Source': 'C4',
    'xstreamdso.acquisition.trigger.c4level': 0.75,
    'XStreamDSO.Acquisition.Trigger.C4Slope': 'Positive',
    'XStreamDSO.Acquisition.Trigger.C4Coupling': 'DC',
    'XStreamDSO.Acquisition.Trigger.C1Level': 5,
    'XStreamDSO.Acquisition.Trigger.C1Coupling': 'HFREJ',
  };
  const trigger = (patch = {}) => {
    const v = { ...values, ...patch };
    for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k];
    return buildDescriptorModel({ names: [], lss: { model: '', traces: {}, values: v } }).trigger;
  };
  assert.deepEqual(trigger(), { source: 'C4', coupling: 'DC', mode: '—', level: '750\u202fmV', type: 'Width', slope: 'Positive' });
  // The type's own property wins.
  assert.equal(trigger({ 'XStreamDSO.Acquisition.Trigger.Width.Level': 0.5 }).level, '500\u202fmV');
  // No source: nothing to fall back to.
  assert.deepEqual(trigger({ 'XStreamDSO.Acquisition.Trigger.Width.Source': undefined }),
    { source: '—', coupling: '—', mode: '—', level: '—', type: 'Width', slope: '—' });
});

test('descriptors: missing data shows dashes, 8 bits and no HD title', () => {
  const m = buildDescriptorModel({ names: ['C1', 'F1'] });
  assert.deepEqual(m.traces.map((t) => t.body), [['—', '—'], ['—', '—']]);
  assert.deepEqual(m.traces.map((t) => t.header), [['C1', ''], ['F1', '']]);
  assert.deepEqual(m.hd, { title: '', body: '8\u202fBits' });
  assert.deepEqual(m.timebase, { delay: '—', perDiv: '—', points: '—', rate: '—' });
  assert.deepEqual(m.trigger, { source: '—', coupling: '—', mode: '—', level: '—', type: '—', slope: '—' });
  assert.deepEqual(buildDescriptorModel().traces, []);
});

test('descriptors: without Setup.lss, a sequence trace shows the points of one segment', () => {
  const seq = { vUnit: 'V', count: 6 * 40000, dt: 1e-9, segments: { sequence: true, S: 6, P: 40000 }, header: {} };
  const m = buildDescriptorModel({ names: ['C1'], traces: { C1: seq } });
  assert.equal(m.timebase.points, '40\u202fkS');
});

test('descriptors: without Setup.lss, record and bits come from the traces', () => {
  const ch = (bits, dt = 1e-9) => ({ vUnit: 'V', count: 1e6, dt, header: { nominalBits: bits, header: { TIMEBASE_PER_DIV: 1e-4 } } });
  const m = buildDescriptorModel({ names: ['C1', 'C2'], traces: { C1: ch(8), C2: ch(12), C3: ch(12) } });
  assert.deepEqual(m.hd, { title: 'HD', body: '12\u202fBits' });       // most common channel NOMINAL_BITS
  assert.deepEqual(m.timebase, { delay: '—', perDiv: '100\u202fµs/div', points: '1\u202fMS', rate: '1\u202fGS/s' });
  assert.equal(m.traces[0].body[1], '—');                          // no offset known
  const trc = { nominalBits: 10, vUnit: 'V', count: 5e5, dt: 2e-9, header: { NOMINAL_BITS: 10 } }; // a parseTrc Trace
  assert.deepEqual(buildDescriptorModel({ names: ['C1'], traces: { C1: trc } }).hd, { title: '', body: '10\u202fBits' });
});

test('descriptors: SetMaximumMemory rate is capped by the recorded channel rate', () => {
  const lss = { model: 'WR8108HD', traces: {}, values: {
    'XStreamDSO.Acquisition.Horizontal.Maximize': 'SetMaximumMemory',
    'XStreamDSO.Acquisition.Horizontal.MaxSamples': 2500000,
    'XStreamDSO.Acquisition.Horizontal.HorScale': 1e-6,
  } };
  const capped = buildDescriptorModel({ names: ['C1'], lss, traces: { C1: { count: 1e5, dt: 1e-10 } } });
  assert.deepEqual([capped.timebase.points, capped.timebase.rate], ['100\u202fkS', '10\u202fGS/s']);
  const notLoaded = buildDescriptorModel({ names: ['C1'], lss });
  assert.deepEqual([notLoaded.timebase.points, notLoaded.timebase.rate], ['2.5\u202fMS', '250\u202fGS/s']);
});

test('descriptors: names that are Object members are handled as plain trace names', () => {
  const m = buildDescriptorModel({ names: ['constructor', 'toString'], colors: {}, frames: {}, aliases: {} });
  assert.deepEqual(m.traces.map((t) => [t.header[1], t.body[0], /^#[0-9A-F]{6}$/.test(t.color)]),
    [['', '—', true], ['', '—', true]]);
});

test('descriptors: one-row layout matches stripHeight and aligns the cluster right', () => {
  const m = quadModel();
  const l = layoutDescriptorStrip(m, 1400);
  assert.equal(stripHeight(), 88);
  assert.equal(l.height, stripHeight());
  assert.deepEqual(l.traces.map((b) => [b.x, b.w]), [[4, 85], [92, 85], [180, 85], [268, 125], [396, 85], [484, 85]]);
  assert.deepEqual(Object.keys(l).sort(), ['hd', 'height', 'timebase', 'traces', 'trigger']); // no empty box
  assert.equal(l.trigger.x + l.trigger.w, 1400 - 4);
  assert.equal(l.timebase.x + l.timebase.w + 3, l.trigger.x);
  assert.equal(l.hd.x + l.hd.w + 3, l.timebase.x);
  assert.deepEqual([l.hd.y, l.hd.h], [4, 62]);
});

test('descriptors: trace boxes wrap instead of running under the right cluster', () => {
  const names = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'F1', 'F2'];
  const m = buildDescriptorModel({ names, selected: 'C3' });
  const l = layoutDescriptorStrip(m, 700);
  const first = l.traces.filter((b) => b.y === 4);
  for (const b of first) assert.ok(b.x + b.w <= l.hd.x - 8, `box at ${b.x} overlaps the cluster`);
  const rows = new Set(l.traces.map((b) => b.y));
  assert.ok(rows.size >= 2);
  const last = l.traces.at(-1);
  assert.equal(l.height, last.y + last.h + 4);
  for (const b of l.traces) assert.ok(b.x + b.w <= 700 - 4);
  // A row is never started for nothing: the boxes that fit beside the cluster stay on one row.
  const fits = layoutDescriptorStrip(buildDescriptorModel({ names: ['C1', 'C2', 'C3'] }), 4 + 3 * 88 + 8 + 353 + 4);
  assert.deepEqual([fits.traces.map((b) => b.y), fits.height], [[4, 4, 4], stripHeight()]);
  // Too narrow for any box beside the cluster: boxes start below it.
  const narrow = layoutDescriptorStrip(m, 300);
  assert.ok(narrow.traces[0].y >= narrow.hd.y + narrow.hd.h);
});

test('descriptors: every trace has a box; traces that are off are flagged (drawn 80% transparent)', () => {
  const names = ['C1', 'C2', 'F1', 'F2'];
  const m = buildDescriptorModel({ names, visible: { C1: true, C2: false, F1: true } });
  assert.deepEqual(m.traces.map((t) => t.name), names);            // hidden ones keep their box, in order
  assert.deepEqual(m.traces.map((t) => t.off), [false, true, false, true]); // F2 missing from the map: off
  // Without a visibility map every trace is on.
  assert.deepEqual(buildDescriptorModel({ names }).traces.map((t) => t.off), [false, false, false, false]);
  // Off does not change the strings (the box only fades).
  const on = quadModel({ visible: { C3: true } }).traces[0];
  const off = quadModel({ visible: { C3: false } }).traces[0];
  assert.deepEqual([off.header, off.body, off.color], [on.header, on.body, on.color]);
});

test('descriptors: a trace whose samples could not be read says so in its box (EN/KO)', async () => {
  const m = quadModel({ failed: { F1: true, F2: true, F4: false }, progress: { F2: 0.5 } });
  const [c3, f1, f2, , f4] = m.traces;
  assert.equal(f1.failed, true);
  assert.deepEqual(f1.body, ['10.0\u202fA', '5\u202fms']); // the values stay in the model
  assert.equal(f2.failed, false, 'loading again: the progress shows');
  assert.equal(f4.failed, false);
  assert.equal(c3.failed, false);
  assert.equal(I18N.en['descriptors.readFailed'], 'read failed');
  assert.equal(I18N.ko['descriptors.readFailed'], '읽기 실패');
  // The PNG export's strip draws the failure instead of F1's values, in the language given.
  const drawn = [];
  const ctx = new Proxy({ canvas: { width: 1200, height: 200 } }, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return (text) => ({ width: 6 * String(text).length });
      if (key === 'fillText') return (text) => { drawn.push(String(text)); };
      return () => {};
    },
    set(target, key, value) { target[key] = value; return true; },
  });
  const ko = (key) => I18N.ko[key] ?? key;
  await drawDescriptorStrip(ctx, m, { width: 1200, t: ko });
  assert.ok(drawn.includes('읽기 실패'), drawn.join('|'));
  assert.ok(!drawn.includes('10.0\u202fA'));
  assert.ok(drawn.includes('2.00\u202fA'), 'the other boxes show their values');
});

test('descriptors: a loading trace shows its progress in the body', () => {
  const m = quadModel({ progress: { F1: 0.424, F2: 0, F4: 1.7, F5: NaN } });
  const [, f1, f2, , f4, f5] = m.traces;
  assert.deepEqual([f1.body, f1.progress], [['42%', ''], 0.424]);
  assert.deepEqual([f2.body, f2.progress], [['0%', ''], 0]);
  assert.deepEqual([f4.body, f4.progress], [['100%', ''], 1]);    // clamped
  assert.deepEqual([f5.body, f5.progress], [['—', '5\u202fms'], null]);  // not a number: not loading
  assert.equal(m.traces[0].progress, null);
  assert.deepEqual(m.traces[0].body, ['5.00\u202fV', '-7.5\u202fV']);
});

test('descriptors: formulas of signal names read as plain text in accessible names', () => {
  assert.equal(mathText('i_{\\alpha}'), 'i_α');
  assert.equal(mathText('i_{cs}^{ref}'), 'i_cs^ref');
  assert.equal(mathText('v_{a}'), 'v_a');
  assert.equal(mathText('\\frac{d i}{d t}'), 'd i/d t');
  assert.equal(mathText('\\mathrm{V}_{DC} \\cdot 2'), 'V_DC ·2');   // a command takes the space after it
  assert.equal(mathText('\\Omega\\,\\{x\\}'), 'Ω {x}');      // spacing commands, escaped braces
  assert.equal(mathText('\\unknowncmd{a}b'), 'ab');
  assert.equal(mathText(''), '');
});

test('descriptor Fc summaries yield to aliases and status distinguishes calculation from a read', () => {
  const status = { level: 'error', text: 'Synthetic calculation failed' };
  const base = { names: ['Fc1', 'C1'], summaries: { Fc1: 'C1 + C1' },
    failed: { Fc1: true, C1: true }, status: { Fc1: status } };
  const [fc, channel] = buildDescriptorModel(base).traces;
  const en = (key) => I18N.en[key];
  const ko = (key) => I18N.ko[key];
  assert.deepEqual(fc.header, ['Fc1', 'C1 + C1']);
  assert.equal(fc.status, status);
  assert.deepEqual(bodyLines(fc, en), ['calc failed', '']);
  assert.deepEqual(bodyLines(fc, ko), ['계산 실패', '']);
  assert.deepEqual(bodyLines(channel, en), ['read failed', '']);
  const withLss = { ...base, lss: { traces: { Fc1: { alias: 'Saved alias' } } } };
  assert.equal(buildDescriptorModel(withLss).traces[0].header[1], 'Saved alias');
  assert.equal(buildDescriptorModel({ ...withLss, aliases: { Fc1: 'Edited alias' } }).traces[0].header[1], 'Edited alias');
  const pending = buildDescriptorModel({ ...base, progress: { Fc1: 0.42 } }).traces[0];
  assert.deepEqual(bodyLines(pending, en), ['42%', '']);
});
