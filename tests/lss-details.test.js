import { assert, test } from './harness.js';
import { parseLss } from '../js/lnb.js';
import { savedMathDefinition, savedTraceDefinitions } from '../js/lss-details.js';

test('Traces details omit empty instrument definitions', () => {
  for (const setup of [null, parseLss(`
    XStreamDSO.Math.F1.View = True
    XStreamDSO.Math.F1.VerScale = 0.5
    XStreamDSO.Measure.ShowMeasure = True
    XStreamDSO.Measure.P1.View = False
    XStreamDSO.Measure.P2.ParamEngine = "Null" : XStreamDSO.Measure.P2.Source1 = "C2"
  `)]) {
    const { math, measurements } = savedTraceDefinitions(setup);
    assert.equal(math.size, 0);
    assert.deepEqual(measurements, []);
  }
});

test('Traces details retain the saved math stages and match only instrument F rows', () => {
  const { math } = savedTraceDefinitions(parseLss(`
    Set F = XStreamDSO.Math.Functions("F1")
    F.MathMode = "TwoOperators" : F.Operator1 = "FFT" : F.Operator2 = "FutureMath"
    F.Source2 = "C2" : F.Source1 = "C1" : F.Equation = "FutureMath(FFT(C1), C2)"
    F.FFT.Window = "VonHann" : F.Operator2Setup.Scale = 0 : F.FutureMath.Invert = False
    Set F2 = XStreamDSO.Math.F2
    F2.MathMode = "OneOperator" : F2.Operator1 = "Sum" : F2.Operator2 = "Unused"
    F2.Operator2Setup.Value = 99
  `));
  const first = {
    operators: ['FFT', 'FutureMath'],
    sources: ['C1', 'C2'],
    equation: 'FutureMath(FFT(C1), C2)',
    settings: [
      { stage: '1', setting: 'Window', value: 'VonHann' },
      { stage: '2', setting: 'Scale', value: 0 },
      { stage: '2', setting: 'Invert', value: false },
    ],
  };
  assert.deepEqual(savedMathDefinition(math, 'F1'), first);
  assert.deepEqual(savedMathDefinition(math, 'f001'), first);
  assert.deepEqual(savedMathDefinition(math, 'F2'), {
    operators: ['Sum'], sources: [], equation: null, settings: [],
  });
  for (const name of ['C1', 'Fc1', 'F1 (2)', 'F3']) assert.equal(savedMathDefinition(math, name), undefined);
});

test('Traces details show P slots in order with their original engine names and saved view flags', () => {
  const { measurements } = savedTraceDefinitions(parseLss(`
    Set Measure = XStreamDSO.Measure
    Set Slot = Measure.P10
    Slot.ParamEngine = "FutureEngine" : Slot.Source2 = "C2" : Slot.Source1 = "C1" : Slot.View = False
    Measure.Measure("P1").ParamEngine = "PkPk" : Measure.Measure("P1").View = True
    Measure.P2.ParamEngine = "Null"
    Measure.P3.ParamEngine = "Area"
    Measure.P4.Source1 = "F1"
  `));
  assert.deepEqual(measurements, [
    { slot: 'P1', engine: 'PkPk', sources: [], view: true },
    { slot: 'P3', engine: 'Area', sources: [], view: null },
    { slot: 'P4', engine: null, sources: ['F1'], view: null },
    { slot: 'P10', engine: 'FutureEngine', sources: ['C1', 'C2'], view: false },
  ]);
});
