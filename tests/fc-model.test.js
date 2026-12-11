import { assert, test } from './harness.js';
import {
  FC_OPERATORS, I18N, deletePlan, dependencyOrder, dependents, eresFc, fcExportTitle, fcSummary,
  isFcName, nextFcName, parseFcs,
  resultMeta, serializeFcs, validateFcDefinition, wouldCycle,
} from '../js/fc-model.js';
import { createEresStream } from '../js/eres.js';
import { spectrum, spectrumBytes } from '../js/fft.js';
import { alignChunks } from '../js/functions.js';

const grid = (count, dt = 1, t0 = 0, vUnit = 'V', hUnit = 's', segments = []) =>
  ({ hUnit, vUnit, dt, t0, count, segments });
const binaryGrid = (source2Resampled, ...args) => ({ ...grid(...args), source2Resampled });
const def = (op, sources, params = {}, name = 'Fc1') => ({ name, op, sources, params });
const unary = (op, source, params, name) => def(op, [source], params, name);
const part = (first, count, t0) => ({ first, count, t0 });
const sweep = (parts, dt = 1, vUnit = 'V', hUnit = 's') =>
  grid(parts.reduce((n, s) => n + s.count, 0), dt, parts[0].t0, vUnit, hUnit, parts);
const trace = { A: grid(5, 0.5, -1), Amp: grid(5, 0.5, -1, 'A'), Spectral: grid(4, 2, 0, 'V', 'Hz') };
const ctx = { traces: trace };
const keys = (issues) => issues.map((e) => e.key);
const names = (defs) => defs.map((d) => d.name);

test('Fc names match the scope naming convention and fill gaps case-insensitively', () => {
  assert.equal(nextFcName(new Set(['fc1', 'FC2', 'Fc4', 'Zc3', 'F3'])), 'Fc3');
  assert.equal(nextFcName(['Fc9', 'Fc01', 'Fc0']), 'Fc1');
  assert.deepEqual(['Fc1', 'Fc42', 'Fc0', 'Fc01', 'fc1', 'Fc1.5', 'Fc1 ', 'F1', null].map(isFcName),
    [true, true, false, false, false, false, false, false, false]);
});

test('Fc allocation includes existing traces, recipes, zoom aliases and annotation targets', () => {
  const existing = unary('invert', 'A', {}, 'Fc3');
  const context = {
    traces: { ...trace, fc1: trace.A }, defs: [existing],
    zooms: { FC4: { source: 'A' } }, takenNames: new Set(['fC2', 'fc3']),
  };
  assert.equal(nextFcName(context), 'Fc5');
  assert.deepEqual(keys(validateFcDefinition(unary('square', 'A', {}, 'Fc2'), context).errors), ['fc.collision']);
  assert.equal(validateFcDefinition(existing, context).ok, true);
  const parsed = parseFcs({ version: 1, defs: [unary('invert', 'A', {}, 'Fc2')] }, context);
  assert.deepEqual(parsed.warnings, [{ key: 'fc.collision', vars: { name: 'Fc2' } }]);
  assert.deepEqual(parsed.defs, []);
});

test('Fc catalogue covers the feasible saved-sample operators, with named parameter schemas', () => {
  assert.deepEqual(Object.keys(FC_OPERATORS), [
    'sum', 'difference', 'product', 'ratio', 'absolute', 'invert', 'reciprocal', 'square', 'sqrt',
    'exp', 'exp10', 'ln', 'log10', 'rescale', 'derivative', 'integral', 'average', 'floor', 'roof',
    'envelope', 'fft', 'fftAverage', 'fir', 'iir', 'eres', 'zoom', 'deskew', 'segment', 'sparse',
    'interpolate', 'sinx', 'histogram', 'trend', 'track', 'correlate', 'phaseShift', 'spack',
  ]);
  for (const [id, op] of Object.entries(FC_OPERATORS)) {
    assert.equal(op.id, id);
    assert.equal(op.nameKey, 'fc.op.' + id);
    assert.ok([1, 2].includes(op.arity));
    assert.ok(['pointwise', 'stream', 'whole'].includes(op.kind));
    assert.ok(op.input.axes.length && op.input.formats.length);
    for (const spec of Object.values(op.params)) assert.ok(spec.type && Object.hasOwn(spec, 'default'));
  }
  assert.equal(FC_OPERATORS.sum.kind, 'pointwise');
  assert.equal(FC_OPERATORS.eres.kind, 'stream');
  assert.equal(FC_OPERATORS.fft.kind, 'whole');
  assert.deepEqual(FC_OPERATORS.eres.params.bits.choices, [0.5, 1, 1.5, 2, 2.5, 3]);
  assert.deepEqual(FC_OPERATORS.product.unit([{ hUnit: ' hz ', vUnit: 'V' }, { hUnit: 'HZ', vUnit: 'A' }]),
    { hUnit: 'Hz', vUnit: 'V·A' });
});

test('Fc validation emits field diagnostics with values, independent of the display language', () => {
  assert.deepEqual(validateFcDefinition(def('unknown', ['A']), ctx),
    { ok: false, errors: [{ key: 'fc.operator', vars: { name: 'Fc1', op: 'unknown' } }] });
  assert.deepEqual(validateFcDefinition(unary('product', 'A'), ctx),
    { ok: false, errors: [{ key: 'fc.arity', vars: { name: 'Fc1', expected: 2 } }] });
  assert.deepEqual(validateFcDefinition(unary('fft', 'missing'), ctx),
    { ok: false, errors: [{ key: 'fc.source', vars: { name: 'Fc1', source: 'missing' } }] });
  assert.deepEqual(validateFcDefinition(unary('fft', 'Spectral'), ctx),
    { ok: false, errors: [{ key: 'fc.domain', vars: { name: 'Fc1', source: 'Spectral' } }] });
  assert.deepEqual(validateFcDefinition(unary('eres', 'A', { bits: 1.25 }), ctx),
    { ok: false, errors: [{ key: 'fc.parameter', vars: { name: 'Fc1', param: 'bits' } }] });
  assert.deepEqual(validateFcDefinition(def('sum', ['A', 'Amp']), ctx),
    { ok: false, errors: [{ key: 'fc.units', vars: { name: 'Fc1' } }] });
  assert.deepEqual(validateFcDefinition(def('sum', ['A', 'Spectral']), ctx).errors,
    [{ key: 'fc.units', vars: { name: 'Fc1' } }]);
  assert.deepEqual(validateFcDefinition(unary('ln', 'A'), ctx).errors,
    [{ key: 'fc.units', vars: { name: 'Fc1' } }]);
  assert.deepEqual(validateFcDefinition(unary('absolute', 'A'), { traces: { ...trace, FC1: trace.A } }).errors,
    [{ key: 'fc.collision', vars: { name: 'Fc1' } }]);
  assert.deepEqual(validateFcDefinition(unary('absolute', 'Fc9'), {
    traces: { Fc9: trace.A },
  }), { ok: true, errors: [] }, 'a notebook Fc name is usable as a source');
});

test('Fc summaries and filename tags cover every operator', () => {
  const examples = {
    sum: ['C1 + C2', 'Sum'], difference: ['C1 − C2', 'Difference'], product: ['C1 × C2', 'Product'],
    ratio: ['C1 ÷ C2', 'Ratio'], absolute: ['Absolute C1', 'Absolute'], invert: ['Invert C1', 'Invert'],
    reciprocal: ['Reciprocal C1', 'Reciprocal'], square: ['Square C1', 'Square'], sqrt: ['Square Root C1', 'Sqrt'],
    exp: ['Exp C1', 'Exp'], exp10: ['Exp10 C1', 'Exp10'], ln: ['Ln C1', 'Ln'], log10: ['Log10 C1', 'Log10'],
    rescale: ['Rescale C1', 'Rescale'], derivative: ['Derivative C1', 'Derivative'], integral: ['Integral C1', 'Integral'],
    average: ['Average C1 · first 1 segments', 'Average'], floor: ['Floor C1', 'Floor'], roof: ['Roof C1', 'Roof'],
    envelope: ['Envelope C1 · first 1 segments', 'Envelope'], fft: ['FFT C1 · Rectangular · Magnitude', 'FFT-Rectangular-Mag'],
    fftAverage: ['FFT Average C1 · Rectangular · Power Spectrum', 'FFTAverage-Rectangular-Power'],
    fir: ['FIR C1', 'FIR'], iir: ['IIR C1', 'IIR'], eres: ['ERes +0.5 bit (approx.)', 'ERes-0p5bit'],
    zoom: ['Zoom C1', 'Zoom'], deskew: ['Deskew C1', 'Deskew'], segment: ['Segment 1 of C1', 'Segment'],
    sparse: ['Sparse C1', 'Sparse'], interpolate: ['Interpolate C1 · Linear ×2', 'Interpolate-Linear-x2'], sinx: ['Sin(x)/x C1', 'Sinx'],
    histogram: ['Histogram C1', 'Histogram'], trend: ['Trend period(C1)', 'Trend-period'], track: ['Track period(C1)', 'Track-period'],
    correlate: ['Correlate C1, C2', 'Correlate'], phaseShift: ['Phase Shift C1, C2 · 0°', 'PhaseShift-0deg'], spack: ['SPACK C1', 'SPACK'],
  };
  assert.deepEqual(Object.keys(examples), Object.keys(FC_OPERATORS));
  for (const [id, [summary, title]] of Object.entries(examples)) {
    const recipe = def(id, ['C1', 'C2'].slice(0, FC_OPERATORS[id].arity));
    assert.equal(fcSummary(recipe), summary);
    assert.equal(fcExportTitle(recipe), title);
  }
  const ko = (key, vars = {}) => I18N.ko[key].replace(/\{(\w+)\}/g, (_, id) => vars[id]);
  const fft = unary('fft', 'C1', { window: 'hann' });
  assert.equal(fcSummary(fft), 'FFT C1 · Hann · Magnitude');
  assert.equal(fcSummary(fft, ko), 'FFT C1 · Hann · 크기');
  assert.equal(fcExportTitle(fft), 'FFT-Hann-Mag');
  assert.equal(fcExportTitle(unary('fftAverage', '../../C1', { window: 'flatTop', output: 'powerDensity' })),
    'FFTAverage-FlatTop-PSD');
  assert.equal(fcSummary(unary('eres', 'C1', { bits: 1.5 }), ko), 'ERes +1.5 bit (근사)');
  assert.equal(fcSummary(unary('segment', 'C3', { index: 1 })), 'Segment 2 of C3');
  assert.equal(fcSummary(unary('segment', 'C3', { index: 1 }), ko), 'C3 세그먼트 2');
  assert.equal(fcSummary(unary('rescale', 'C1'), ko), '스케일 조정 C1');
});

test('Apply ERes creates an independent function trace with the selected bits', () => {
  const saved = Float64Array.of(2, 6, 10, 14);
  const traces = { C1: grid(saved.length) };
  const recipe = eresFc('C1', 0.5, { traces, takenNames: ['fc1'] });
  assert.deepEqual(recipe, unary('eres', 'C1', { bits: 0.5, model: 'noise-matched-v2' }, 'Fc2'));
  assert.deepEqual(resultMeta(recipe, { traces }), grid(2, 1, 0.5));
  assert.deepEqual([...createEresStream(recipe.params.bits, recipe.params.model).push(saved)], [4, 8]);
  assert.deepEqual([...saved], [2, 6, 10, 14]);
  const other = eresFc('C1', 1.5, ['Fc2']);
  assert.equal(fcSummary(other), 'ERes +1.5 bit (approx.)');
  assert.equal(fcExportTitle(other), 'ERes-1p5bit');
});

test('Fc binary metadata matches exact endpoint inclusion and trimming on the Source1 grid', () => {
  const traces = { Left: grid(4), Right: grid(2, 2, 0.5, 'A'), Touch: grid(1, 1, 3), Beyond: grid(1, 1, 4) };
  assert.deepEqual(resultMeta(def('product', ['Left', 'Right']), { traces }), binaryGrid(true, 2, 1, 1, 'V·A'));
  assert.deepEqual(resultMeta(def('product', ['Right', 'Left']), { traces }), binaryGrid(true, 2, 2, 0.5, 'A·V'));
  assert.deepEqual(resultMeta(def('sum', ['Left', 'Touch']), { traces }), binaryGrid(false, 1, 1, 3));
  assert.deepEqual(resultMeta(def('difference', ['Left', 'Beyond']), { traces }), binaryGrid(false, 0, 1, null));
  const a = { samples: [0, 1, 2, 3], t0: 0.1, dt: 0.2 };
  const b = { samples: [4, 5], t0: 0.3, dt: 0.4 };
  const expected = alignChunks(a, b);
  assert.deepEqual(resultMeta(def('ratio', ['Left', 'Right']), {
    traces: { Left: grid(4, a.dt, a.t0), Right: grid(2, b.dt, b.t0) },
  }), binaryGrid(true, expected.count, expected.dt, expected.t0, ''));
  const aligned = { traces: { Coarse: grid(3, 2), Fine: grid(5) } };
  assert.equal(resultMeta(def('sum', ['Coarse', 'Fine']), aligned).source2Resampled, false);
  assert.equal(resultMeta(def('sum', ['Fine', 'Coarse']), aligned).source2Resampled, true);
  const shifted = { traces: { Left: grid(8, 0.1, 0.1), Right: grid(9, 0.1) } };
  assert.deepEqual(resultMeta(def('sum', ['Left', 'Right']), shifted), binaryGrid(true, 8, 0.1, 0.1));
  assert.equal(alignChunks({ samples: new Float64Array(8), t0: 0.1, dt: 0.1 },
    { samples: new Float64Array(9), t0: 0, dt: 0.1 }).source2Resampled, true);
});

test('Fc validation and metadata handle a large grid without reading or allocating samples', () => {
  const count = 3_000_000_000;
  const traces = { Long: grid(count, 1, -2), Short: grid(2, 1, count - 4) };
  Object.defineProperty(traces.Long, 'samples', { get() { throw new Error('sample access'); } });
  assert.deepEqual(resultMeta(def('sum', ['Long', 'Short']), { traces }), binaryGrid(false, 2, 1, count - 4));
  assert.deepEqual(resultMeta(unary('sparse', 'Long', { factor: 10, phase: 8 }), { traces }),
    grid(300_000_000, 10, 6));
  assert.equal(resultMeta(unary('square', 'Bad'), { traces: { Bad: grid(2, 1, 1e20) } }), null);
});

test('Fc metadata handles exact and rounded integer strides on a common grid origin', () => {
  const count = 3_000_000_000;
  const fine = 1 + 2 ** -51;
  const recipe = def('sum', ['Coarse', 'Fine']);
  const exact = { traces: { Coarse: grid(count, 3 * fine), Fine: grid(3 * count, fine) } };
  assert.deepEqual(resultMeta(recipe, exact), binaryGrid(false, count, 3 * fine));
  const rounded = 1 + 2 ** -52;
  const rounding = { traces: { Coarse: grid(20, 3 * rounded), Fine: grid(60, rounded) } };
  assert.deepEqual(resultMeta(recipe, rounding), binaryGrid(true, 20, 3 * rounded));
});

test('Fc preserves horizontal units for Hz arithmetic and computes vertical unit algebra', () => {
  assert.deepEqual(resultMeta(unary('square', 'Spectral'), ctx), grid(4, 2, 0, 'V^2', 'Hz'));
  assert.deepEqual(resultMeta(unary('rescale', 'A', { override: '' }), ctx), grid(5, 0.5, -1, ''));
  assert.deepEqual(resultMeta(unary('sqrt', 'A'), ctx), grid(5, 0.5, -1, 'V^0.5'));
  assert.deepEqual(resultMeta(unary('reciprocal', 'A'), ctx), grid(5, 0.5, -1, '1/V'));
});

test('Fc sequence alignment verifies acquisition or requires an explicit pairing', () => {
  const left = [part(0, 4, 0), part(4, 5, -3), part(9, 4, 8)];
  const right = [part(0, 3, 0.5), part(3, 2, -3), part(5, 2, 30)];
  const traces = { Left: sweep(left), Right: sweep(right), Single: grid(4, 1, -3) };
  const compute = (params) => resultMeta(def('sum', ['Left', 'Right'], params), { traces });
  assert.equal(compute({}), null);
  for (const parts of [left, right]) parts.forEach((s) => { s.triggerTime = 0; });
  assert.deepEqual(keys(validateFcDefinition(def('sum', ['Left', 'Right']), { traces }).errors), ['fc.pairing']);
  const expected = { ...sweep([part(0, 2, 1), part(2, 2, -3)]), source2Resampled: true };
  assert.deepEqual(compute({ pairing: 'byIndex' }), expected);
  for (const parts of [left, right]) parts.forEach((s, i) => { s.triggerTime = i + 10; });
  assert.deepEqual(compute({}), expected);
  right[1].triggerTime = 100;
  assert.equal(compute({}), null);
  assert.deepEqual(compute({ source1Segment: 1, source2Segment: 1 }), binaryGrid(false, 2, 1, -3));
  assert.deepEqual(resultMeta(def('sum', ['Left', 'Single'], { source1Segment: 1 }), { traces }),
    binaryGrid(false, 4, 1, -3));
  assert.deepEqual(resultMeta(def('sum', ['Left', 'Left']), { traces }),
    { ...sweep(left.map(({ first, count, t0 }) => part(first, count, t0))), source2Resampled: false });
});

test('Fc automatic pairing still checks identity when a sequence operation leaves one segment', () => {
  const traces = {
    C1: sweep([part(0, 4, 0), part(4, 4, 8)]),
    C2: sweep([part(0, 4, 0), part(4, 4, 8)]),
  };
  const defs = ['C1', 'C2'].map((source, i) => unary('integral', source, { start: 8 }, `Fc${i + 1}`));
  const recipe = def('sum', ['Fc1', 'Fc2'], {}, 'Fc3');
  assert.deepEqual(keys(validateFcDefinition(recipe, { traces, defs }).errors), ['fc.pairing']);
  traces.C1.segments.forEach((segment, i) => { segment.triggerTime = i; });
  traces.C2.segments.forEach((segment, i) => { segment.triggerTime = i; });
  assert.deepEqual(resultMeta(recipe, { traces, defs }), binaryGrid(false, 4, 1, 8, 'V·s'));
});

test('Fc sequence metadata accepts explicit starts and native TRC trigger offsets', () => {
  const traces = { Saved: grid(10, 0.5, 9, 'V', 'S', [{ triggerOffset: -1 }, { triggerOffset: 2 }]) };
  assert.deepEqual(resultMeta(unary('derivative', 'Saved'), { traces }),
    sweep([part(0, 4, -1), part(4, 4, 2)], 0.5, 'V/s'));
  assert.deepEqual(resultMeta(unary('integral', 'Saved', { start: -0.25, printedFormula: true }), { traces }),
    sweep([part(0, 3, 0), part(3, 5, 2)], 0.5, 'V·s'));
  assert.deepEqual(resultMeta(unary('segment', 'Saved', { index: 1 }), { traces }), grid(5, 0.5, 2));
});

test('Fc ERes applies prototype trim and delay independently to each segment', () => {
  const lengths = [2, 5, 10, 24, 51, 117];
  const samples = new Float64Array(130);
  for (const [i, bits] of FC_OPERATORS.eres.params.bits.choices.entries()) {
    const count = createEresStream(bits).push(samples).length;
    const t0 = -4 + (lengths[i] - 1) * 0.25;
    assert.equal(count, 130 - lengths[i]);
    assert.deepEqual(resultMeta(unary('eres', 'Input', { bits }), { traces: { Input: grid(130, 0.5, -4) } }),
      grid(count, 0.5, t0));
  }
  const traces = { Seq: sweep([part(0, 4, -1), part(4, 6, 2)], 0.5) };
  assert.deepEqual(resultMeta(unary('eres', 'Seq'), { traces }), sweep([part(0, 2, -0.75), part(2, 4, 2.25)], 0.5));
  assert.deepEqual(keys(validateFcDefinition(unary('eres', 'Seq', { bits: 1 }), { traces }).errors), ['fc.short-segment']);
});

test('Fc resampling, deskew and zoom keep the intended sample geometry', () => {
  assert.deepEqual(resultMeta(unary('deskew', 'A', { seconds: 2 }), ctx), grid(5, 0.5, 1));
  assert.deepEqual(resultMeta(unary('zoom', 'A', { tStart: 0, tEnd: 0.5 }), ctx), trace.A);
  assert.deepEqual(resultMeta(unary('sparse', 'A', { factor: 3, phase: 1 }), ctx), grid(2, 1.5, -0.5));
  assert.deepEqual(resultMeta(unary('interpolate', 'A', { factor: 2, method: 'quadratic' }), ctx), grid(9, 0.25, -1));
  assert.deepEqual(resultMeta(unary('sinx', 'A'), ctx), grid(41, 0.05, -1));
  assert.equal(resultMeta(unary('sparse', 'A', { factor: 3, phase: 3 }), ctx), null);
  assert.equal(resultMeta(unary('zoom', 'A', { tStart: 0 }), ctx), null);
});

test('Fc saved sweeps aggregate on the first sweep grid and restart state across segments', () => {
  const traces = { Seq: sweep([part(0, 5, 0), part(5, 4, 0.5), part(9, 2, 2)], 0.5) };
  const meta = (op, params) => resultMeta(unary(op, 'Seq', params), { traces });
  for (const op of ['floor', 'roof', 'envelope', 'average']) {
    assert.deepEqual(meta(op, { sweeps: 2 }), grid(4, 0.5, 0.5), op);
  }
  assert.deepEqual(meta('average', { sweeps: 2, mode: 'continuous' }), grid(1, 0.5, 2));
  assert.deepEqual(meta('fir', { b: [0.5, 0.5] }), traces.Seq);
  assert.deepEqual(meta('iir', { sections: [{ b: [1], a: [2, 0.5] }, { b: [1], a: [1] }] }), traces.Seq);
  assert.deepEqual(validateFcDefinition(unary('iir', 'Seq', { a: [0] }), { traces }).errors,
    [{ key: 'fc.parameter', vars: { name: 'Fc1', param: 'a' } }]);
});

test('Fc FFT geometry and units match the kernel for each length and output policy', () => {
  const dt = 0.125;
  const traces = { Signal: grid(5, dt, -2), Current: grid(5, dt, -2, 'A') };
  for (const [name, unit] of [['Signal', 'V'], ['Current', 'A']]) {
    for (const options of [{}, { length: 6 }, { length: 2 }, { lengthMode: 'truncate' }, { lengthMode: 'zeroFill' }]) {
      for (const output of FC_OPERATORS.fft.params.output.choices) {
        const settings = { ...options, output };
        const expected = spectrum([0, 1, 2, 3, 4], dt, { ...settings, unit });
        const { fft, ...meta } = resultMeta(unary('fft', name, settings), { traces });
        assert.deepEqual(meta, grid(expected.values.length, expected.dt, 0, expected.unit, 'Hz'));
        assert.deepEqual(fft, { length: expected.length, used: expected.used,
          bytes: spectrumBytes(5, options) + 8 * expected.used, capped: false });
      }
    }
  }
  assert.deepEqual(resultMeta(unary('fft', 'Signal', { lengthMode: 'zeroFill', output: 'powerDensity' }), { traces }),
    { ...grid(5, 1, 0, 'W/Hz', 'Hz'), fft: { length: 8, used: 5, bytes: 248, capped: false } });
  assert.equal(resultMeta(unary('fft', 'Signal', { lengthMode: 'zeroFill', length: 8 }), { traces }), null);
  const Seq = sweep([part(0, 5, 0), part(5, 5, 2), part(10, 6, 4)], dt);
  assert.deepEqual(resultMeta(unary('fftAverage', 'Seq', { sweeps: 2 }), { traces: { Seq } }),
    { ...grid(3, 1.6, 0, 'W', 'Hz'), fft: { length: 5, used: 5, bytes: 696, capped: false } });
  assert.deepEqual(keys(validateFcDefinition(unary('fftAverage', 'Seq', { sweeps: 3 }), { traces: { Seq } }).errors),
    ['fc.fft-segments']);
});

test('Fc default FFT caps input at one million samples and exact mode reports the full estimate', () => {
  const dt = 1 / 4;
  const count = 12_500_000;
  const context = { traces: { Long: grid(count, dt) } };
  const capped = resultMeta(unary('fft', 'Long'), context);
  const exact = resultMeta(unary('fft', 'Long', { lengthMode: 'exact' }), context);
  assert.deepEqual(capped, {
    ...grid(500_001, 0.000004, 0, 'V', 'Hz'),
    fft: { length: 1_000_000, used: 1_000_000, bytes: 103_633_160, capped: true },
  });
  assert.deepEqual(exact, {
    ...grid(6_250_001, 0.00000032, 0, 'V', 'Hz'),
    fft: { length: count, used: count, bytes: 1_524_266_120, capped: false },
  });
});

test('Fc histograms, Trend, Track, Correlate and complex operators describe their grids', () => {
  const Seq = sweep([part(0, 6, 0), part(6, 6, -1)], 0.5);
  const traces = { ...trace, Seq, Later: grid(5, 0.5, -0.5), TimeValues: grid(4, 1, 0, 's') };
  const base = { traces };
  assert.deepEqual(resultMeta(unary('histogram', 'Seq', { min: -2, max: 2, bins: 4, mode: 'measurement' }), base),
    { ...grid(4, 1, -1.5, 'count', 's'), domain: 'other' });
  assert.deepEqual(resultMeta(unary('trend', 'Seq', { values: 3 }), base),
    { ...grid(3, 1, 1, 's', 'measurement'), domain: 'other' });
  assert.deepEqual(resultMeta(unary('track', 'Seq'), base), sweep(Seq.segments, 0.5, 's'));
  assert.equal(resultMeta(unary('track', 'Seq', { param: 'mean' }), base), null);
  assert.deepEqual(resultMeta(def('correlate', ['A', 'Later'], { length: 2, start: 1 }), base),
    binaryGrid(false, 2, 0.5, 0.5, 'V^2'));
  const complex = def('phaseShift', ['A', 'Later'], { degrees: 90 });
  const span = grid(4, 0.5, -0.5);
  assert.deepEqual(resultMeta(complex, base), { ...span, source2Resampled: false });
  assert.deepEqual(resultMeta(unary('spack', 'Fc1', {}, 'Fc2'), { ...base, defs: [complex] }), span);
  assert.equal(resultMeta(unary('absolute', 'Fc1', {}, 'Fc2'), { ...base, defs: [complex] }), null);
  const histogram = unary('histogram', 'TimeValues', { min: 0, max: 1 });
  assert.equal(resultMeta(unary('integral', 'Fc1', {}, 'Fc2'), { ...base, defs: [histogram] }), null);
});

test('Resolved measurement Fc recipes round-trip with their explicit grids and settings', () => {
  const settings = { param: 'periodAtLevel', level: 40, levelUnit: 'percent', slope: 'falling',
    hysteresis: 5, profile: 'wavesurfer', tStart: -0.5, tEnd: 1 };
  const defs = [unary('trend', 'A', { ...settings, values: 3 }, 'Fc1'),
    unary('track', 'A', settings, 'Fc2'),
    unary('histogram', 'A', { ...settings, mode: 'measurement', min: 0.5, max: 1.5, bins: 64 }, 'Fc3')];
  const session = serializeFcs(defs);
  const restored = parseFcs(JSON.parse(JSON.stringify(session)), ctx);
  assert.deepEqual(restored.warnings, []);
  assert.deepEqual(serializeFcs(restored.defs), session);
  assert.deepEqual(restored.defs.map((definition) => resultMeta(definition, ctx).count), [3, 5, 64]);
});

test('Fc dependencies are stable and follow zoom names in both directions', () => {
  const A = unary('square', 'A', {}, 'Fc1');
  const B = unary('absolute', 'Zc2', {}, 'Fc2');
  const C = unary('invert', 'Fc2', {}, 'Fc3');
  const D = unary('invert', 'Amp', {}, 'Fc4');
  const defs = [C, B, A, D];
  const zooms = { Zc1: { source: 'Fc1' }, Zc2: { source: 'Zc1' } };
  assert.deepEqual(dependencyOrder(defs, zooms), [A, B, C, D]);
  assert.deepEqual(dependents(defs, 'A', zooms), ['Fc3', 'Fc2', 'Fc1']);
  assert.deepEqual(dependents(defs, 'Fc1', zooms), ['Fc3', 'Fc2']);
  assert.deepEqual(dependents(defs, 'Zc1', zooms), ['Fc3', 'Fc2']);
  assert.deepEqual(dependents(defs, 'Amp', zooms), ['Fc4']);
  assert.equal(wouldCycle(defs, 'Fc1', ['Fc3'], zooms), true);
  assert.equal(wouldCycle(defs, 'Fc1', ['Zc2'], zooms), true);
  assert.equal(wouldCycle(defs, 'Fc1', ['Amp'], zooms), false);
  assert.deepEqual(resultMeta(C, { ...ctx, defs, zooms }), grid(5, 0.5, -1, 'V^2'));
  assert.deepEqual(keys(validateFcDefinition(unary('square', 'Zc2'), { ...ctx, defs, zooms }).errors), ['fc.cycle']);
  const badAliases = { Zc1: { source: 'Zc2' }, Zc2: { source: 'Zc1' }, Zc3: {} };
  const keyFor = (source) => keys(validateFcDefinition(unary('square', source), { ...ctx, zooms: badAliases }).errors);
  assert.deepEqual(keyFor('Zc1'), ['fc.cycle']);
  assert.deepEqual(keyFor('Zc3'), ['fc.source']);
});

test('Fc deletion plans the transitive Fc and zoom cascade and every shared reference', () => {
  const defs = [unary('invert', 'Zc2', {}, 'Fc2'), unary('absolute', 'C2', {}, 'Fc3'), unary('rescale', 'Zc1')];
  const refs = {
    zooms: { Zc2: { source: 'Fc1' }, Zc1: { source: 'C1' }, Zc9: { source: 'C2' } },
    measureSlots: [{ slot: 'P1', sources: ['Fc2', 'C2'] }, { slot: 'P2', sources: ['Zc9'] },
      { slot: 'P3', sources: ['C1'] }],
    paneAxes: { 0: { kind: 'xy', x: 'Zc2', y: 'Fc3' }, 2: { kind: 'xyz', x: 't', y: 'Fc2', z: 'C1' } },
    annotations: [
      { id: 'scope-label-Zc2', kind: 'scopelabel', trace: 'Zc2' },
      { id: 'scale', kind: 'divlabel', trace: 'Fc1' },
      { id: 'cross', kind: 'line', from: { space: 'data', pane: 1, trace: 'Fc2', t: 1, v: 2 },
        to: { space: 'time', pane: 1, window: 'Zc2', t: 4, y: 0.25 } },
      { id: 'keep', kind: 'scopelabel', trace: 'C2' },
    ],
  };
  const original = JSON.stringify({ defs, refs });
  assert.deepEqual(deletePlan(defs, 'Zc1', refs), {
    fcNames: ['Fc1', 'Fc2'], zoomNames: ['Zc1', 'Zc2'],
    deleteOrder: ['Fc2', 'Zc2', 'Fc1', 'Zc1'], restoreOrder: ['Zc1', 'Fc1', 'Zc2', 'Fc2'],
    measureSlots: ['P1'], paneAxes: [[0, 'x'], [2, 'y']],
    annotationEdits: [
      { id: 'scale', patch: { trace: null } },
      { remove: 'scope-label-Zc2' },
      { id: 'cross', patch: {
        to: { space: 'pane', pane: 1, x: 0.5, y: 0.25 },
        from: { space: 'pane', pane: 1, x: 0.5, y: 0.5 },
      } },
    ],
  });
  const stored = deletePlan(defs, 'C1', refs);
  assert.deepEqual(stored.restoreOrder, ['Zc1', 'Fc1', 'Zc2', 'Fc2']);
  assert.deepEqual(stored.measureSlots, ['P1', 'P3']);
  assert.deepEqual(stored.paneAxes, [[0, 'x'], [2, 'y'], [2, 'z']]);
  assert.equal(JSON.stringify({ defs, refs }), original);
});

test('Fc session restore skips a different notebook with one warning', () => {
  const recipe = unary('rescale', 'A', { multiplier: 2 });
  const session = serializeFcs([recipe]);
  const expected = { defs: [], warnings: [{ key: 'fc.session-notebook', vars: {} }] };
  for (const json of [session, {}, null]) assert.deepEqual(parseFcs(json, { ...ctx, sameNotebook: false }), expected);
  assert.deepEqual(parseFcs(session, { ...ctx, sameNotebook: true }), { defs: [recipe], warnings: [] });
});

test('Fc sessions keep only usable definitions and propagate drop warnings to their users', () => {
  const A = unary('square', 'A', {}, 'Fc1');
  const B = unary('absolute', 'Fc1', {}, 'Fc2');
  const D = unary('fft', 'Gone', {}, 'Fc4');
  const C = unary('absolute', 'Fc4', {}, 'Fc3');
  const E = unary('absolute', 'Fc6', {}, 'Fc5');
  const F = unary('absolute', 'Fc5', {}, 'Fc6');
  const G = unary('absolute', 'Fc6', {}, 'Fc7');
  const H = unary('Slice', 'A', {}, 'Fc8');
  const J = unary('absolute', 'A', {}, 'Fc9');
  const context = { traces: { ...trace, FC9: trace.A } };
  const r = parseFcs({ version: 1, defs: [B, D, A, C, E, F, G, H, J] }, context);
  assert.deepEqual(r.defs, [A, B]);
  assert.deepEqual(r.warnings, [
    { key: 'fc.operator', vars: { name: 'Fc8', op: 'Slice' } },
    { key: 'fc.collision', vars: { name: 'Fc9' } },
    { key: 'fc.source', vars: { name: 'Fc4', source: 'Gone' } },
    { key: 'fc.source', vars: { name: 'Fc3', source: 'Fc4' } },
    { key: 'fc.cycle', vars: { name: 'Fc5' } },
    { key: 'fc.cycle', vars: { name: 'Fc6' } },
    { key: 'fc.source', vars: { name: 'Fc7', source: 'Fc6' } },
  ]);
  assert.deepEqual(parseFcs(serializeFcs(r.defs), context), { defs: [A, B], warnings: [] });
  assert.deepEqual(dependencyOrder([E, G, F, A]), [A]);
});

test('Fc session entries carry zoom-style display values and preserve legacy FFT and ERes choices', () => {
  const context = { traces: { Input: grid(30, 0.1) }, zooms: { Zc1: { source: 'Fc1' } } };
  const filter = unary('eres', 'Input', { bits: 1 });
  const recipe = unary('fft', 'Zc1', {}, 'Fc2');
  const display = {
    window: { tStart: 0, tEnd: 4 }, home: { tStart: 0, tEnd: 5 }, frame: { center: 0, perDiv: 2 },
    pane: 1, chosen: 4, visible: false, color: '#AABBCC', alias: 'Invented spectrum', lineWidth: 2,
    mode: 'dots', follow: true,
  };
  const session = serializeFcs([filter, { ...recipe, ...display, color: '#abc' }]);
  const expected = [
    { ...filter, params: { bits: 1, model: 'noise-matched-v2' } },
    { ...recipe, params: { lengthMode: 'scope' }, ...display },
  ];
  assert.deepEqual(session.defs, expected);
  assert.deepEqual(parseFcs(JSON.parse(JSON.stringify(session)), context), { defs: expected, warnings: [] });
  const legacy = parseFcs({ version: 1, defs: [recipe, filter] }, context);
  assert.deepEqual(legacy, { defs: [
    { ...filter, params: { bits: 1, model: 'gaussian-v1' } },
    { ...recipe, params: { lengthMode: 'exact' } },
  ], warnings: [] });
  assert.deepEqual(serializeFcs(legacy.defs).defs, legacy.defs);
  const partial = parseFcs({ version: 1, defs: [
    filter, { ...recipe, pane: 1000, color: 'wrong', window: { tStart: -1e308, tEnd: 1e308 }, visible: false },
  ] }, context);
  assert.deepEqual(partial.defs[1], { ...recipe, params: { lengthMode: 'exact' }, visible: false });
  assert.deepEqual(partial.warnings, ['window', 'pane', 'color'].map((field) =>
    ({ key: 'fc.session-display', vars: { name: 'Fc2', field } })));
});

test('Fc sessions bound counts and ignore unknown, inherited and dangerous fields', () => {
  const dirty = JSON.parse(`{"version":1,"__proto__":{"polluted":true},"defs":[
    {"name":"Fc1","op":"iir","sources":["A"],"constructor":{"polluted":true},
     "params":{"sections":[{"b":[1],"a":[1],"__proto__":{"polluted":true}}],
       "__proto__":{"polluted":true},"constructor":{"polluted":true},"irrelevant":[123]}},
    {"name":"Fc2","op":"absolute","sources":["__proto__"]},
    {"name":"Fc3","op":"absolute","sources":["constructor"]},
    {"name":"Fc4","op":"rescale","sources":["A"],"params":{"multiplier":1e400}}
  ]}`);
  const kept = unary('iir', 'A', { sections: [{ b: [1], a: [1] }] });
  const expected = { version: 1, defs: [kept] };
  assert.deepEqual(serializeFcs(dirty.defs), expected);
  const parsed = parseFcs(dirty, ctx);
  assert.deepEqual(keys(parsed.warnings), ['fc.source-name', 'fc.source-name', 'fc.parameter']);
  assert.deepEqual(parsed.defs, [kept]);
  assert.equal(Object.hasOwn(parsed.defs[0].params, '__proto__'), false);
  assert.equal(Object.hasOwn(parsed.defs[0].params, 'constructor'), false);
  assert.equal(Object.hasOwn(parsed.defs[0].params.sections[0], '__proto__'), false);
  assert.deepEqual(parseFcs(Object.create(dirty), ctx).defs, []);
  assert.deepEqual(keys(parseFcs({ version: 2, defs: [] }, ctx).warnings), ['fc.session-version']);
  assert.deepEqual(parseFcs(undefined, ctx), { defs: [], warnings: [] });
  assert.deepEqual(serializeFcs([{ name: 'Fc1' }, kept]), expected);
  const longList = Array.from({ length: 1001 }, (_, i) => unary('absolute', 'A', {}, 'Fc' + (i + 1)));
  const bounded = parseFcs({ version: 1, defs: longList }, ctx);
  assert.deepEqual(bounded.warnings, [{ key: 'fc.session-limit', vars: { limit: 1000 } }]);
  assert.equal(bounded.defs.length, 1000);
  assert.equal(bounded.defs.at(-1).name, 'Fc1000');
  assert.deepEqual(keys(parseFcs({ version: 1, defs: [unary('rescale', 'A', { override: 'V'.repeat(256) })] }, ctx)
    .warnings), ['fc.parameter']);
});

const fuzzSeed = 0x189e27a1;
function randomFor(i) {
  let state = (fuzzSeed ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0;
  return (n) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % n;
  };
}

const fuzzKeys = ['defs', 'version', 'name', 'op', 'params', 'sources', 'bits', 'constructor', '__proto__', 'polluted'];
const atoms = [null, true, false, 0, 1, -3, 1e200, '', 'Fc1', 'Fc2', 'A', 'eres', 'absolute', '__proto__', 'constructor'];
function randomJson(random, depth = 3) {
  if (depth === 0 || random(3) === 0) return atoms[random(atoms.length)];
  const size = random(6);
  if (random(2)) return Array.from({ length: size }, () => randomJson(random, depth - 1));
  return Object.fromEntries(Array.from({ length: size }, () => [
    fuzzKeys[random(fuzzKeys.length)], randomJson(random, depth - 1),
  ]));
}

function randomSession(i) {
  const random = randomFor(i);
  if (i % 3 === 0) return randomJson(random);
  const A = unary('square', 'A');
  const B = unary(random(2) ? 'absolute' : 'eres', 'Fc1', { bits: 0.5 }, 'Fc2');
  const C = Object.fromEntries(fuzzKeys.filter(() => random(2)).map((key) => [key, randomJson(random)]));
  const defs = random(2) ? [B, C, A] : [C, A, B];
  return {
    version: i % 3 === 1 ? 1 : randomJson(random), defs: random(9) ? defs : randomJson(random),
    ['__proto__']: { polluted: true }, constructor: { prototype: { polluted: true } },
  };
}

test('Fc fuzz: 6000 seeded JSON values, prototype safety, and canonical session round trips', () => {
  const prototypes = [Object.prototype, Array.prototype, Function.prototype, String.prototype];
  const before = prototypes.map((p) => Object.getOwnPropertyDescriptors(p));
  let accepted = 0;
  let warned = 0;
  let branches = 0;
  for (let i = 0; i < 6000; i++) {
    const json = JSON.stringify(randomSession(i));
    const input = JSON.parse(json);
    try {
      const parsed = parseFcs(input, ctx);
      const saved = serializeFcs(parsed.defs);
      const restored = parseFcs(JSON.parse(JSON.stringify(saved)), ctx);
      assert.deepEqual(restored, { defs: parsed.defs, warnings: [] });
      assert.deepEqual(serializeFcs(restored.defs), saved);
      assert.equal(JSON.stringify(input), json);
      assert.equal(({}).polluted, undefined);
      assert.equal([].polluted, undefined);
      assert.equal(Object.getPrototypeOf(parsed), Object.prototype);
      assert.equal(Object.getPrototypeOf(parsed.defs), Array.prototype);
      for (const recipe of parsed.defs) {
        assert.equal(Object.getPrototypeOf(recipe.params), Object.prototype);
        assert.deepEqual(Object.keys(recipe), ['name', 'op', 'sources', 'params']);
      }
      if (parsed.defs.length) accepted++;
      if (parsed.warnings.length) warned++;
      if (names(parsed.defs).join() === 'Fc1,Fc2') branches++;
    } catch (error) {
      throw new Error(`seed 0x${fuzzSeed.toString(16)}, iteration ${i}: ${json}\n${error.message}`);
    }
  }
  prototypes.forEach((prototype, i) => {
    assert.deepEqual(Reflect.ownKeys(prototype), Reflect.ownKeys(before[i]));
    for (const key of Reflect.ownKeys(prototype)) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
      for (const field of Object.keys(descriptor)) assert.equal(descriptor[field], before[i][key][field]);
    }
  });
  assert.ok(accepted > 1000 && warned > 3000 && branches > 1000);
});

test('Event Fc metadata validates ranges and domains before requiring resolved settings', () => {
  const traces = { ...trace, Big: grid(2 ** 20 + 1), Frequency: sweep([part(0, 3, 0), part(3, 3, 1)], 1, 'V', 'Hz') };
  const check = (op, source, params, key, param) => {
    const { errors } = validateFcDefinition(unary(op, source, params), { traces });
    assert.equal(errors[0].key, key);
    assert.equal(errors[0].vars.param, param);
  };
  check('trend', 'A', {}, 'fc.resolve', 'values');
  check('histogram', 'A', { max: 1 }, 'fc.resolve', 'max');
  check('trend', 'A', { values: 3, level: 120 }, 'fc.parameter', 'level');
  check('trend', 'A', { values: 3, tStart: 0 }, 'fc.parameter', 'tEnd');
  check('track', 'A', { param: 'mean' }, 'fc.parameter', 'param');
  check('trend', 'Frequency', { values: 2 }, 'fc.domain');
  assert.deepEqual(resultMeta(unary('trend', 'Frequency', { param: 'max', values: 2 }), { traces }),
    { ...grid(2, 1, 1, 'V', 'measurement'), domain: 'other' });
  assert.deepEqual(resultMeta(unary('track', 'Big'), { traces }), grid(2 ** 19 + 1, 2, 0, 's'));
  assert.equal(fcExportTitle(unary('histogram', 'A', { mode: 'measurement', param: 'periodAtLevel' })), 'Histogram-perlv');
});

test('FFT Scope is capped and may need more work than an adjacent full radix-2 transform', () => {
  const count = 1_048_576;
  const context = { traces: { C1: { count, dt: 0.25, t0: 0, hUnit: 's', vUnit: 'V' } } };
  const small = resultMeta(unary('fft', 'C1'), context);
  const full = resultMeta(unary('fft', 'C1', { lengthMode: 'exact' }), context);
  assert.equal(small.count, 500_001);
  assert.equal(small.fft.bytes, 103_633_160);
  assert.equal(spectrumBytes(count), 95_633_160);
  assert.equal(full.fft.used, count);
  assert.equal(full.fft.length, count);
  assert.ok(full.fft.bytes < small.fft.bytes);
});

test('FFT rejects invalid format, impossible grids, impedance and sweep selections', () => {
  const trace = { count: 10, dt: 1, t0: 0, hUnit: 's', vUnit: 'V' };
  const check = (params, like = {}, op = 'fft') =>
    validateFcDefinition(unary(op, 'C1', params), { traces: { C1: { ...trace, ...like } } }).errors[0];
  for (const impedance of [0, -1, NaN, Infinity]) assert.equal(check({ impedance }).vars.param, 'impedance');
  assert.equal(check({ length: 8, lengthMode: 'scope' }).vars.param, 'length');
  assert.equal(check({ segment: 1 }).vars.param, 'segment');
  assert.equal(check({}, { format: 'complex' }).key, 'fc.domain');
  assert.equal(check({}, { format: 'envelope' }).key, 'fc.domain');
  assert.equal(check({}, { dt: Number.MIN_VALUE }).key, 'fc.grid');
  assert.equal(check({ sweeps: 1 }, {}, 'fftAverage').key, 'fc.domain');
  const sequence = { segments: [{ count: 5, t0: 0 }, { count: 5, t0: 4 }] };
  assert.equal(check({ sweeps: 3 }, sequence, 'fftAverage').vars.param, 'sweeps');
  const result = resultMeta(unary('fft', 'C1', { lengthMode: 'truncate' }),
    { traces: { C1: { ...trace, count: 5 } } });
  assert.equal(result.fft.used, 4);
  assert.equal(result.fft.length, 4);
});
