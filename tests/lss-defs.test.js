import { HISTOGRAM_PARAMS } from '../js/histogram-params.js';
import { HEADER_PARAMS } from '../js/measure-derived.js';
import { test, assert } from './harness.js';
import { buildLss } from './fixtures.js';
import { decodeText, parseLss } from '../js/lnb.js';
import {
  MEASURE_ENGINES, channelDefs, fcRecipes, mathDefs, measureDefs, profileForModel,
} from '../js/lss-defs.js';
import { parseFcs, resultMeta, serializeFcs } from '../js/fc-model.js';
import { createMeasurementAccumulator } from '../js/measure.js';
import { createEdgeAccumulator, createLevelAccumulator, measureEdgePair } from '../js/measure-edges.js';

const setup = (extra) => parseLss(decodeText(buildLss({ extra })));
const emptyMeasure = {
  mode: null, show: null, statsOn: null, histoOn: null,
  gate: { start: null, stop: null }, levels: { pct: null, pct2: null }, slots: [],
};

test('compact model identifiers in Setup.lss select the measurement profile', () => {
  for (const model of ['WS4104HD', 'ws4024hd', 'WS3024Z', 'WaveSurfer 4104HD']) {
    const parsed = parseLss(decodeText(buildLss({ model })));
    assert.equal(parsed.model, model);
    assert.equal(profileForModel(parsed), 'wavesurfer');
  }
  for (const model of ['WR8108HD', 'HDO4104A', 'WScope', 'FutureScope']) {
    assert.equal(profileForModel(parseLss(decodeText(buildLss({ model })))), 'hdo');
  }
});

test('LSS model selects edge rules, and saved channel ERes remains unknown', () => {
  const notebook = (model) => parseLss(`' LECROY,${model},SYNTHETIC,0.0
    XStreamDSO.Acquisition.C1.View = True : XStreamDSO.Acquisition.C1.NoiseFilter = "Off"
    XStreamDSO.Acquisition.C2.View = False : XStreamDSO.Acquisition.C2.NoiseFilter = "1 bit"
    XStreamDSO.Acquisition.C3.View = True : XStreamDSO.Acquisition.C3.NoiseFilter = "2 bit"
    XStreamDSO.Math.F1.View = True`);
  const ws = notebook('wAvEsUrFeR 4321HD');
  assert.equal(ws.model, 'wAvEsUrFeR 4321HD');
  assert.equal(profileForModel(ws), 'wavesurfer');
  for (const lss of [notebook('HDO4321'), notebook('FutureScope'), parseLss(''), undefined, { model: 12 }]) {
    assert.equal(profileForModel(lss), 'hdo');
  }
  assert.deepEqual(channelDefs(ws), [
    { name: 'C1', acquisitionEres: 'unknown' }, { name: 'C2', acquisitionEres: 'unknown' },
    { name: 'C3', acquisitionEres: 'unknown' },
  ]);
  assert.deepEqual(channelDefs(), []);
});

test('LSS definitions: standard vertical slots, table flags, gate and levels', () => {
  const lss = setup([
    'Set Measure = XStreamDSO.Measure',
    'Measure.MeasureMode = "StdVertical"',
    'Measure.ShowMeasure = True : Measure.StatsOn = True : Measure.HistoOn = False',
    'Measure.StdGateStart = -4.25 : Measure.StdGateStop = 3.5',
    'Measure.StdLevelPercent = 40 : Measure.StdLevelPercent2 = 60',
    'Set Peak = Measure.P1',
    'Peak.ParamEngine = "pkpk" : Peak.View = True : Peak.Source1 = "C2"',
    'Set P3 = Measure.P3',
    'P3.ParamEngine = "Maximum" : P3.View = True : P3.Source1 = "C2"',
    'Set P7 = Measure.P7',
    'P7.ParamEngine = "SDEV" : P7.View = False : P7.Source1 = "C2"',
  ]);
  assert.deepEqual(measureDefs(lss), {
    mode: 'StdVertical', show: true, statsOn: true, histoOn: false,
    gate: { start: -4.25, stop: 3.5 }, levels: { pct: 40, pct2: 60 },
    slots: [
      { slot: 'P1', view: true, engine: 'pkpk', sources: ['C2'], param: 'peakToPeak', confidence: 'guess', engineConfidence: 'manual',
        raw: { ParamEngine: 'pkpk', View: true, Source1: 'C2' } },
      { slot: 'P3', view: true, engine: 'Maximum', sources: ['C2'], param: 'max', confidence: 'guess', engineConfidence: 'manual',
        raw: { ParamEngine: 'Maximum', View: true, Source1: 'C2' } },
      { slot: 'P7', view: false, engine: 'SDEV', sources: ['C2'], param: 'sdev', confidence: 'guess', engineConfidence: 'manual',
        raw: { ParamEngine: 'SDEV', View: false, Source1: 'C2' } },
    ],
  });
  assert.deepEqual(mathDefs(lss), []);
});

test('LSS definitions: My Measure with mixed engines, aliases, reassignment and ordered sources', () => {
  const lss = setup([
    'Set m = xstreamdso.mEaSuRe',
    'm.measureMODE = "MyMeasure" : m.SHOWMEASURE = False : m.statson = False : m.histoON = True',
    'm.StdGateStart = 0',
    'Set Alias = m.p21',
    'Alias.pArAmEnGiNe = "Skew"',
    'Alias.Source2 = "C1" : Alias.source1 = "F3" : Alias.view = True',
    'Alias.Operator.Slope = "Positive" : Alias.Accept.Level = 0.25',
    'Set saved = Alias',
    'Set Alias = m.Measure("p3")',
    'alias.ParamEngine = "min" : Alias.Source1 = "C4"',
    'aLiAs.pArAmEnGiNe = "MeAn" : Alias.View = True',
    'Alias.ParamEngine = ComputedEngine()',
    'sAvEd.sOuRcE2 = "C8"',
    'm.P1.ParamEngine = "numPoints" : m.P1.View = True : m.P1.Source1 = "c2"',
    'm.P4.ParamEngine = "Null" : m.P4.View = False',
    'm.P5.ParamEngine = "FutureEngine" : m.P5.Source2 = "TP01"',
  ]);
  assert.deepEqual(measureDefs(lss), {
    mode: 'MyMeasure', show: false, statsOn: false, histoOn: true,
    gate: { start: 0, stop: null }, levels: { pct: null, pct2: null },
    slots: [
      { slot: 'P1', view: true, engine: 'numPoints', sources: ['c2'], param: 'numPoints', confidence: 'guess', engineConfidence: 'guess',
        raw: { ParamEngine: 'numPoints', View: true, Source1: 'c2' } },
      { slot: 'P3', view: true, engine: 'MeAn', sources: ['C4'], param: 'mean', confidence: 'guess', engineConfidence: 'manual',
        raw: { ParamEngine: 'MeAn', Source1: 'C4', View: true } },
      { slot: 'P4', view: false, engine: 'Null', sources: [], param: null, confidence: 'guess', engineConfidence: 'manual', empty: true,
        raw: { ParamEngine: 'Null', View: false } },
      { slot: 'P5', view: null, engine: 'FutureEngine', sources: ['TP01'], param: null, confidence: 'guess', engineConfidence: 'guess',
        raw: { ParamEngine: 'FutureEngine', Source2: 'TP01' } },
      { slot: 'P21', view: true, engine: 'Skew', sources: ['F3', 'C8'], param: 'skew', confidence: 'guess', engineConfidence: 'manual',
        raw: { pArAmEnGiNe: 'Skew', Source2: 'C8', source1: 'F3', view: true,
          'Operator.Slope': 'Positive', 'Accept.Level': 0.25 } },
    ],
  });
});

test('LSS definitions: HalfPeriod maps and Null stays distinguishable from unknown engines', () => {
  const lss = setup([
    'Measure.P2.ParamEngine = "HalfPeriod" : Measure.P2.Source1 = "C8"',
    'Measure.P3.ParamEngine = "Null" : Measure.P3.View = True : Measure.P3.Source1 = "C1"',
    'Measure.P4.ParamEngine = "InventedEngine"',
    'Measure.P5.ParamEngine = "None"',
  ]);
  const [period, empty, unknown, none] = measureDefs(lss).slots;
  assert.equal(period.param, 'halfPeriod');
  assert.equal(period.confidence, 'guess');
  assert.equal(period.engineConfidence, 'manual');
  assert.equal(empty.empty, true);
  assert.equal(empty.param, null);
  assert.equal(empty.raw.Source1, 'C1');
  assert.equal(unknown.empty, undefined);
  assert.equal(unknown.param, null);
  assert.equal(unknown.confidence, 'guess');
  // HDO "None" is a cleared slot, like Null (PLAN §4.1).
  assert.equal(none.empty, true);
  assert.equal(none.param, null);
});

test('LSS definitions: level, edge and two-source engines map to measure-edges ids', () => {
  const engines = [
    'Rise', 'Fall 80-20%', 'Overshoot+', 'WidthN', 'Time@level', 'DTLEV', 'Setup', 'HOLDTIME', 'DDLY',
    'TimeAtLevel', 'OvershootPositive', 'Mean', 'AMPL', 'per@lv', 'Phase', 'Rise Time 20% to 80%',
  ];
  const lss = setup([
    'Set Measure = XStreamDSO.Measure',
    ...engines.map((engine, i) => `Measure.Measure("P${i + 1}").ParamEngine = "${engine}"`),
    'Measure.P6.Source1 = "C1" : Measure.P6.Source2 = "C2"',
  ]);
  assert.deepEqual(measureDefs(lss).slots.map(({ slot, param, engineConfidence }) => [slot, param, engineConfidence]), [
    ['P1', 'rise', 'manual'], ['P2', 'fall80To20', 'manual'], ['P3', 'overshootPlus', 'manual'],
    ['P4', 'widthN', 'manual'], ['P5', 'timeAtLevel', 'manual'], ['P6', 'dtimeAtLevel', 'manual'],
    ['P7', 'setup', 'manual'], ['P8', 'hold', 'manual'], ['P9', null, 'manual'],
    ['P10', 'timeAtLevel', 'guess'], ['P11', 'overshootPlus', 'guess'], ['P12', 'mean', 'manual'],
    ['P13', 'amplitude', 'manual'], ['P14', 'periodAtLevel', 'manual'], ['P15', 'phase', 'manual'],
    ['P16', 'rise20To80', 'manual'],
  ]);
  assert.deepEqual(measureDefs(lss).slots[5].sources, ['C1', 'C2']);
  const aliasForm = setup([
    'Set Measure = XStreamDSO.Measure',
    ...engines.map((engine, i) => `Set P${i + 1} = Measure.P${i + 1}\r\nP${i + 1}.ParamEngine = "${engine}"`),
    'Set P6 = Measure.P6', 'P6.Source1 = "C1" : P6.Source2 = "C2"',
  ]);
  assert.deepEqual(measureDefs(lss), measureDefs(aliasForm), 'direct and alias forms read the same');
});

test('LSS definitions: every mapped engine id has a measurement implementation', () => {
  const samples = Float64Array.from({ length: 64 }, (_, i) => (i % 16 < 8 ? 1 : -1));
  const scalar = createMeasurementAccumulator();
  scalar.push(samples);
  const level = createLevelAccumulator();
  level.push(samples);
  const edges = createEdgeAccumulator(level.result());
  edges.push(samples);
  const single = edges.result();
  const kernels = new Set([
    ...Object.keys(scalar.result().values), 'thd',
    ...Object.keys(single.parameters), ...Object.keys(measureEdgePair(single, single)), ...Object.keys(HISTOGRAM_PARAMS),
    ...Object.keys(HEADER_PARAMS),
  ]);
  const mapped = new Set();
  for (const [key, { id, confidence }] of Object.entries(MEASURE_ENGINES)) {
    assert.ok(['manual', 'guess'].includes(confidence), key);
    if (id === null) continue;
    assert.ok(kernels.has(id), `${key} -> ${id}`);
    if (confidence === 'manual') mapped.add(id);
  }
  for (const id of [...Object.keys(single.parameters), ...Object.keys(measureEdgePair(single, single))]) {
    assert.ok(mapped.has(id), `${id} has a documented engine name`);
  }
  const scalarIds = new Set(Object.keys(scalar.result().values));
  assert.deepEqual(Object.entries(MEASURE_ENGINES).filter(([, { id }]) => scalarIds.has(id))
    .map(([key, { id, confidence }]) => `${key}:${id}:${confidence}`), [
    'area:area:manual', 'max:max:manual', 'maximum value:max:manual', 'mean:mean:manual',
    'mean value:mean:manual', 'min:min:manual', 'minimum value:min:manual', 'pkpk:peakToPeak:manual',
    'peak to peak:peakToPeak:manual', 'rms:rms:manual', 'root mean square:rms:manual', 'sdev:sdev:manual',
    'standard deviation:sdev:manual', 'frst:first:manual', 'first:first:manual', 'last:last:manual',
    'pnts:numPoints:manual', 'number of points:numPoints:manual', 'xmax:xMax:manual',
    'pos of max. data value:xMax:manual', 'xmin:xMin:manual', 'pos of min. data value:xMin:manual',
    'maximum:max:manual', 'minimum:min:manual', 'npoints:numPoints:manual', 'num points:numPoints:manual',
    'std dev:sdev:manual', 'ac rms:sdev:manual', 'numpoints:numPoints:guess', 'peaktopeak:peakToPeak:guess',
    'stddev:sdev:guess',
  ], 'the scalar mappings the measure table computes are unchanged');
});

test('LSS definitions: MathMode activates only the chosen stages and groups named settings', () => {
  const lss = setup([
    'Set F = Math.F2',
    'F.MathMode = "OneOperator" : F.Operator1 = "RESC" : F.Operator2 = "Zoom"',
    'F.Source1 = "C7" : F.Rescale.Multiplier = 2.75 : F.Rescale.Adder = -1.5',
    'F.Rescale.Unit = "Custom" : F.Rescale.CustomUnit = "cm"',
    'F.Zoom.HorZoom = 9 : F.Operator2Setup.HorPos = 2.1',
    'Set G = Math.Functions("F8")',
    'G.MathMode = "TwoOperators" : G.Operator1 = "Rescale" : G.Operator2 = "ZoomOnly"',
    'G.Source1 = "F2" : G.Rescale.Multiplier = 0.125',
    'Set ZoomSetup = G.Zoom',
    'ZoomSetup.HorZoom = 4 : ZoomSetup.HorPos = -3 : ZoomSetup.VerZoom = 2 : ZoomSetup.VerPos = 0.25',
    'G.Equation = "Zoom(Rescale(F2))"',
    'Math.F9.MathMode = "TwoOperators" : Math.F9.Operator1 = "Sum"',
    'Math.F10.MathMode = "OneOperator" : Math.F10.Operator2 = "Rescale"',
  ]);
  const [single, chained, incomplete, staleOnly] = mathDefs(lss);
  assert.equal(single.mathMode, 'OneOperator');
  assert.deepEqual(single.operators, ['RESC']);
  assert.deepEqual(single.sources, ['C7']);
  assert.equal(single.op, 'rescale');
  assert.deepEqual(single.setup, {
    Operator1Setup: { Multiplier: 2.75, Adder: -1.5, Unit: 'Custom', CustomUnit: 'cm' },
  });
  assert.equal(single.raw.Operator2, 'Zoom');
  assert.equal(single.raw['Zoom.HorZoom'], 9);
  assert.equal(chained.mathMode, 'TwoOperators');
  assert.deepEqual(chained.operators, ['Rescale', 'ZoomOnly']);
  assert.deepEqual(chained.setup, {
    Operator1Setup: { Multiplier: 0.125 },
    Operator2Setup: { HorZoom: 4, HorPos: -3, VerZoom: 2, VerPos: 0.25 },
  });
  assert.equal(chained.equation, 'Zoom(Rescale(F2))');
  assert.equal(chained.op, null);
  assert.equal(chained.confidence, 'manual');
  assert.equal(incomplete.op, null);
  assert.equal(incomplete.confidence, 'guess');
  assert.deepEqual(staleOnly.operators, []);
  assert.equal(staleOnly.op, null);
});

test('LSS recipes: Rescale creates one Fc and a two-stage FFT uses a hidden intermediate', () => {
  const [single, chained, binary, explicit] = mathDefs(setup([
    'Math.F1.MathMode = "OneOperator" : Math.F1.Operator1 = "Rescale" : Math.F1.Operator2 = "Unknown"',
    'Math.F1.Source1 = "C1" : Math.F1.View = True',
    'Math.F1.Rescale.Multiplier = 2.75 : Math.F1.Rescale.Adder = -1.5',
    'Math.F1.Rescale.Unit = "Custom" : Math.F1.Rescale.CustomUnit = "A"',
    'Math.F2.MathMode = "TwoOperators" : Math.F2.Operator2 = "FFT" : Math.F2.Operator1 = "ERes"',
    'Math.F2.Source1 = "C1" : Math.F2.View = True',
    'Math.F2.Operator1Setup.Bits = 1.5 : Math.F2.FFT.Window = "VonHann" : Math.F2.FFT.OutputType = "PowerSpectrum"',
    'Math.F3.MathMode = "TwoOperators" : Math.F3.Operator1 = "Sum" : Math.F3.Operator2 = "Difference"',
    'Math.F3.Source1 = "C1" : Math.F3.Source2 = "C2" : Math.F3.Source3 = "C3"',
    'Math.F4.MathMode = "TwoOperators" : Math.F4.Operator01 = "Abs" : Math.F4.Operator2 = "Difference"',
    'Math.F4.Source01 = "C1" : Math.F4.Operator2Setup.Source2 = "Fc1"',
  ]));
  const traces = { C1: { count: 16, dt: 1, t0: 0, hUnit: 's', vUnit: 'V' } };
  const scaled = fcRecipes(single, new Set(['fc1']));
  assert.deepEqual(scaled, { defs: [
    { name: 'Fc2', op: 'rescale', sources: ['C1'], params: { multiplier: 2.75, adder: -1.5, override: 'A' }, visible: true },
  ], reasonKey: null });
  assert.equal(resultMeta(scaled.defs[0], { traces }).vUnit, 'A');
  assert.equal(traces.C1.vUnit, 'V');
  const fft = fcRecipes(chained, { traces, defs: scaled.defs, takenNames: ['fC1', 'Fc4'] });
  assert.deepEqual(fft, { defs: [
    { name: 'Fc3', op: 'eres', sources: ['C1'], params: { bits: 1.5, model: 'noise-matched-v2' }, visible: false },
    { name: 'Fc5', op: 'fft', sources: ['Fc3'], params: { window: 'hann', output: 'powerSpectrum', lengthMode: 'scope' }, visible: true },
  ], reasonKey: null });
  const session = serializeFcs(fft.defs);
  const restored = parseFcs(session, { traces });
  assert.deepEqual(restored, { defs: session.defs, warnings: [] });
  assert.deepEqual(resultMeta(fft.defs[1], { traces, defs: fft.defs }), {
    hUnit: 'Hz', vUnit: 'W', dt: 1 / 6, t0: 0, count: 4, segments: [],
    fft: { length: 6, used: 6, bytes: 736, capped: false },
  });
  assert.deepEqual(fcRecipes(binary), { defs: [
    { name: 'Fc1', op: 'sum', sources: ['C1', 'C2'], params: {}, visible: false },
    { name: 'Fc2', op: 'difference', sources: ['Fc1', 'C3'], params: {} },
  ], reasonKey: null });
  assert.deepEqual(fcRecipes(explicit), { defs: [
    { name: 'Fc2', op: 'absolute', sources: ['C1'], params: {}, visible: false },
    { name: 'Fc3', op: 'difference', sources: ['Fc2', 'Fc1'], params: {} },
  ], reasonKey: null });
});

test('LSS recipes: missing or unsupported stages, sources and parameters give one reason', () => {
  const recipes = mathDefs(setup([
    'Math.F1.Operator1 = "FutureMath" : Math.F1.Source1 = "C1"',
    'Math.F2.MathMode = "TwoOperators" : Math.F2.Operator1 = "Abs" : Math.F2.Operator2 = "Filter"',
    'Math.F2.Source1 = "C1"',
    'Math.F3.MathMode = "TwoOperators" : Math.F3.Operator1 = "Abs" : Math.F3.Operator3 = "Square"',
    'Math.F3.Source1 = "C1"',
    'Math.F4.Operator1 = "Sum" : Math.F4.Source2 = "C1" : Math.F4.Source3 = "C2"',
    'Math.F5.Operator1 = "ERes" : Math.F5.Source1 = "C1" : Math.F5.ERes.Bits = 1.25',
    'Math.F6.Operator1 = "FIR" : Math.F6.Source1 = "C2"',
    'Math.F7.Operator1 = "Rescale" : Math.F7.Source1 = "C3" : Math.F7.Rescale.Unit = "Custom"',
  ]));
  assert.deepEqual(recipes.map((recipe) => fcRecipes(recipe)),
    ['operator', 'operator', 'stages', 'sources', 'settings', 'settings', 'settings']
      .map((reason) => ({ defs: null, reasonKey: 'lss.fc-' + reason })));
});

test('LSS definitions: FFT, sum, rescale, ERes and a chained function', () => {
  const lss = setup([
    'Set smooth = Math.F23',
    'smooth.Operator1 = "ERes" : smooth.View = True : smooth.Source1 = "F3"',
    'smooth.Operator1Setup.Bits = 1.5',
    'Set spectrum = Math.Functions("f1")',
    'spectrum.View = True : spectrum.Operator1 = "fFt" : spectrum.Source1 = "C1"',
    'spectrum.OPERATOR1SETUP.Window = "VonHann"',
    'spectrum.Operator1Setup.OutputType = "PowerSpectrum"',
    'spectrum.operator1setup.window = "Hamming"',
    'spectrum.Equation = "FFT(C1)"',
    'Set summed = Math.F2',
    'summed.Operator1 = "Sum" : summed.Source2 = "C4" : summed.Source1 = "C3"',
    'summed.View = False : summed.EquationRemote = "C3+C4"',
    'Set scaled = Math.F3',
    'scaled.Operator1 = "RESC" : scaled.Source1 = "F2" : scaled.View = True',
    'Set Adjust = scaled.Operator1Setup',
    'Adjust.Multiplier = 2.5 : Adjust.Adder = -0.75 : Adjust.Unit = "A"',
    'scaled.Equation = "Rescale(F2)"',
    'Set chain = Math.F11',
    'chain.Operator2 = "Average" : chain.Operator2Setup.Sweeps = 20',
    'chain.Operator1 = "FFT" : chain.Operator1Setup.Window = "Rectangular"',
    'chain.Source1 = "Z1" : chain.Equation = "Average(FFT(Z1))"',
  ]);
  assert.deepEqual(mathDefs(lss), [
    { name: 'F1', view: true, operators: ['fFt'], sources: ['C1'],
      setup: { Operator1Setup: { Window: 'Hamming', OutputType: 'PowerSpectrum' } },
      equation: 'FFT(C1)', op: 'fft', confidence: 'manual',
      raw: { View: true, Operator1: 'fFt', Source1: 'C1', 'OPERATOR1SETUP.Window': 'Hamming',
        'Operator1Setup.OutputType': 'PowerSpectrum', Equation: 'FFT(C1)' } },
    { name: 'F2', view: false, operators: ['Sum'], sources: ['C3', 'C4'], setup: {},
      equation: 'C3+C4', op: 'sum', confidence: 'manual',
      raw: { Operator1: 'Sum', Source2: 'C4', Source1: 'C3', View: false, EquationRemote: 'C3+C4' } },
    { name: 'F3', view: true, operators: ['RESC'], sources: ['F2'],
      setup: { Operator1Setup: { Multiplier: 2.5, Adder: -0.75, Unit: 'A' } },
      equation: 'Rescale(F2)', op: 'rescale', confidence: 'manual',
      raw: { Operator1: 'RESC', Source1: 'F2', View: true, 'Operator1Setup.Multiplier': 2.5,
        'Operator1Setup.Adder': -0.75, 'Operator1Setup.Unit': 'A', Equation: 'Rescale(F2)' } },
    { name: 'F11', view: null, operators: ['FFT', 'Average'], sources: ['Z1'],
      setup: { Operator2Setup: { Sweeps: 20 }, Operator1Setup: { Window: 'Rectangular' } },
      equation: 'Average(FFT(Z1))', op: null, confidence: 'manual',
      raw: { Operator2: 'Average', 'Operator2Setup.Sweeps': 20, Operator1: 'FFT',
        'Operator1Setup.Window': 'Rectangular', Source1: 'Z1', Equation: 'Average(FFT(Z1))' } },
    { name: 'F23', view: true, operators: ['ERes'], sources: ['F3'],
      setup: { Operator1Setup: { Bits: 1.5 } }, equation: null, op: 'eres', confidence: 'manual',
      raw: { Operator1: 'ERes', View: true, Source1: 'F3', 'Operator1Setup.Bits': 1.5 } },
  ]);
});

test('LSS definitions: broken types, missing fields and prototype names are safe', () => {
  const lss = setup([
    'Set Measure = XStreamDSO.Measure',
    'Measure.MeasureMode = 1 : Measure.ShowMeasure = "True" : Measure.StatsOn = -1',
    'Measure.StdGateStart = "0" : Measure.StdGateStop = 1e999 : Measure.StdLevelPercent2 = True',
    'Set __proto__ = Measure.P3',
    '__proto__.view = "False" : __proto__.ParamEngine = True : __proto__.Source1 = 4',
    '__proto__.__proto__ = "slot" : __proto__.constructor = "literal"',
    'Measure.P2.ParamEngine = "__proto__" : Measure.P2.Source1 = ""',
    'Measure.P0.View = True : Measure.Pn.View = True : Measure.constructor.View = True',
    'Math.F3.Operator1 = "constructor" : Math.F3.View = 1 : Math.F3.Equation = False',
    'Math.F3.Source3 = "M1" : Math.F3.Source1 = True',
    'Math.F3.Operator1Setup.__proto__ = 2 : Math.F3.Operator1Setup.Nested.Value = "setting"',
    'Math.F4.Operator1 = 4 : Math.F4.Operator2 = "Sum" : Math.F4.Source1 = FunctionCall()',
    'Math.F5.Operator1 = "SquareRoot" : Math.F5.Operator2 = ""',
    'Other.Math.F6.View = True : XStreamDSO.Math.Zoom.F7.View = True',
    'Set unused = Measure.P6',
  ]);
  const measure = measureDefs(lss);
  const math = mathDefs(lss);
  assert.deepEqual(measure, {
    ...emptyMeasure,
    slots: [
      { slot: 'P2', view: null, engine: '__proto__', sources: [], param: null, confidence: 'guess', engineConfidence: 'guess',
        raw: { ParamEngine: '__proto__', Source1: '' } },
      { slot: 'P3', view: null, engine: null, sources: [], param: null, confidence: 'guess', engineConfidence: 'guess',
        raw: { view: 'False', ParamEngine: true, Source1: 4, ['__proto__']: 'slot', constructor: 'literal' } },
    ],
  });
  assert.deepEqual(math, [
    { name: 'F3', view: null, operators: ['constructor'], sources: ['M1'],
      setup: { Operator1Setup: { ['__proto__']: 2, 'Nested.Value': 'setting' } },
      equation: null, op: null, confidence: 'guess',
      raw: { Operator1: 'constructor', View: 1, Equation: false, Source3: 'M1', Source1: true,
        'Operator1Setup.__proto__': 2, 'Operator1Setup.Nested.Value': 'setting' } },
    { name: 'F4', view: null, operators: ['Sum'], sources: [], setup: {},
      equation: null, op: null, confidence: 'guess', raw: { Operator1: 4, Operator2: 'Sum' } },
    { name: 'F5', view: null, operators: ['SquareRoot'], sources: [], setup: {},
      equation: null, op: 'sqrt', confidence: 'guess', raw: { Operator1: 'SquareRoot', Operator2: '' } },
  ]);
  assert.equal(Object.getPrototypeOf(measure.slots[1].raw), null);
  assert.equal(Object.getPrototypeOf(math[0].setup.Operator1Setup), null);
  assert.equal(measure.gate.stop, null);
});

test('LSS definitions: absent or malformed parser results yield empty definitions', () => {
  for (const input of [undefined, null, 3, {}, { values: null }, { values: 'bad' },
    Object.create({ values: { 'XStreamDSO.Measure.P1.View': true } }),
    { values: Object.create({ 'XStreamDSO.Math.F1.View': true }) }]) {
    assert.deepEqual(measureDefs(input), emptyMeasure);
    assert.deepEqual(mathDefs(input), []);
  }
});

test('LSS definitions: large input with sparse and very long numeric indices', () => {
  const count = 20_000;
  const lines = ['Set measurement = XStreamDSO.Measure'];
  for (let i = count; i >= 1; i--) lines.push(`measurement.P${i * 3}.ParamEngine = "PNTS"`);
  lines.push('measurement.P3.paramengine = "FRST"');
  const firstLarge = '9007199254740992';
  const secondLarge = '9007199254740993';
  lines.push(
    `Math.F${secondLarge}.Operator1 = "ABS"`,
    `Math.F${firstLarge}.Operator1 = "SQR"`,
    'Math.F1.Operator1 = "DESKEW"',
  );
  const lss = setup(lines);
  const { slots } = measureDefs(lss);
  assert.deepEqual(slots, Array.from({ length: count }, (_, i) => ({
    slot: `P${(i + 1) * 3}`, view: null, engine: i === 0 ? 'FRST' : 'PNTS', sources: [],
    param: i === 0 ? 'first' : 'numPoints', confidence: 'guess', engineConfidence: 'manual', raw: { ParamEngine: i === 0 ? 'FRST' : 'PNTS' },
  })));
  assert.deepEqual(mathDefs(lss).map(({ name, op }) => [name, op]),
    [['F1', 'deskew'], [`F${firstLarge}`, 'square'], [`F${secondLarge}`, 'absolute']]);
});

test('measure level percentages accept both Setup.lss spellings', () => {
  const levels = (...lines) => measureDefs(setup(lines)).levels;
  assert.deepEqual(levels('Measure.StdPercentLevel = 30', 'Measure.StdPercentLevel2 = 70'), { pct: 30, pct2: 70 });
  assert.deepEqual(levels('Measure.StdPercentLevel = 30', 'Measure.StdLevelPercent = 40',
    'Measure.StdLevelPercent2 = 60'), { pct: 40, pct2: 60 });
});

test('LSS identifies two-source and histogram mnemonics', () => {
  for (const [key, id] of Object.entries({ dtlev: 'dtimeAtLevel', holdlev: 'hold', setup: 'setup',
    avg: 'hmean', hmedi: 'hmedian', fwxx: 'fwxx' })) {
    assert.deepEqual(MEASURE_ENGINES[key], { id, confidence: 'manual' });
  }
});

test('saved channel ERes uses the documented channel enum, including collection aliases', () => {
  const lss = parseLss(`
    XStreamDSO.Acquisition.C1.EnhanceResType = "None"
    Set signal = XStreamDSO.Acquisition.Channels("C2")
    signal.EnhanceResType = "1bits"
    xstreamdso.acquisition.c2.enhancerestype = "1.5bits"
    XStreamDSO.Acquisition.Channels("C3").EnhanceResType = " 0.5 bits "
    XStreamDSO.Acquisition.C4.EnhanceResType = "4bits"
    XStreamDSO.Acquisition.C5.EnhanceResType = 2
    XStreamDSO.RemoteSlaveDSO.C9.EnhanceResType = "3bits"
    XStreamDSO.Math.F1.EnhanceResType = "3bits"
  `);
  assert.deepEqual(channelDefs(lss), [
    { name: 'C1', acquisitionEres: 'off' },
    { name: 'C2', acquisitionEres: 1.5 },
    { name: 'C3', acquisitionEres: 0.5 },
    { name: 'C4', acquisitionEres: 'unknown' },
    { name: 'C5', acquisitionEres: 'unknown' },
    { name: 'C9', acquisitionEres: 3 },
  ]);
});
