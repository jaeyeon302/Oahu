// Float trace drawing at the edges (synthetic data): dots of a float value equal to a code light the
// code's device pixels, a ±Infinity sample leaves the auto frame to the finite samples however short
// the trace, and Float64 data spanning more than Number.MAX_VALUE gets a finite frame and is drawn
// across the pane.
import { assert, test } from './harness.js';
import { floatClip, floatRawGeometry, floatVertex } from '../js/plot.js';
import { buildPyramid, PyramidBuilder } from '../js/lod.js';
import { topLevelFrame } from '../js/scope.js';
import { createFloatTraceBuilder } from '../js/trace-store.js';
import { recordingPlot } from './float-plot.test.js';

const f = Math.fround;

function floatTrace(samples, chunk = samples.length || 1) {
  const b = createFloatTraceBuilder({ count: samples.length, dt: 1, t0: 0, vUnit: 'V' });
  for (let i = 0; i < samples.length; i += chunk) b.push(samples.subarray(i, i + chunk));
  return b.finish();
}

test('float frames keep subnormal variation visible', () => {
  const min = Number.MIN_VALUE;
  const trace = floatTrace(Float64Array.of(-min, min));
  const frame = topLevelFrame(trace);
  assert.equal(frame.perDiv, min);
  const clip = floatClip({ ...frame, gain: 1, offset: 0 });
  assert.equal(clip(-min), -0.25);
  assert.equal(clip(min), 0.25);
});

/** Uniforms and uploaded values of one dots drawing through the recording renderer. */
function dotsDrawing(plot, calls, samples, scale, height) {
  calls.length = 0;
  const xs = Float32Array.from(samples, (_, i) => (i + 0.5) / samples.length);
  plot.drawRaw({ x: 0, y: 0, w: 100, h: height }, xs, samples, samples.length, scale, [], { mode: 'dots', width: 1 });
  const u = {};
  for (const [kind, name, value] of calls) if (kind === 'uniform') u[name.slice(2)] = value;
  const uploads = calls.filter(([kind]) => kind === 'upload').map(([, , array]) => [...array]);
  return { u, raw: uploads[1] };
}

test('float dots: a value equal to a code reaches the shader as the code does (same division, same device pixels)', () => {
  // The shader divides (v - center) by the half span in float32, and GPUs differ in how they round
  // that; at an exact half-pixel level (5000 here: y = 162.5 px) the dot box's floor flips with it.
  // Equal operands make the float dot follow the code's dot on any GPU.
  const G = 2 ** -12;
  const codes = Int16Array.from([-5000, -4999, -3000, -1, 0, 1, 2999, 3000, 4999, 5000, 7000]);
  const values = Float64Array.from(codes, (c) => c * G);
  const numerator = (u, raw) => f(f(f(f(u.gain) * raw) - f(u.offset)) - f(u.center));
  for (const frame of [{ center: 0, perDiv: 2000 * G }, { center: 0.5, perDiv: 0.3 }, { center: -1.25, perDiv: 0.07 }]) {
    const { plot, calls } = recordingPlot();
    const code = dotsDrawing(plot, calls, codes, { gain: G, offset: 0, ...frame }, 200);
    const float = dotsDrawing(plot, calls, values, { gain: 1, offset: 0, ...frame }, 200);
    assert.equal(float.u.halfSpan, code.u.halfSpan, JSON.stringify(frame));
    assert.equal(float.raw.length, 2 * code.raw.length);   // one box per sample: two equal ends
    code.raw.forEach((raw, i) => {
      const want = numerator(code.u, raw);
      assert.equal(numerator(float.u, float.raw[2 * i]), want, `${JSON.stringify(frame)} code ${codes[i]}`);
      assert.equal(numerator(float.u, float.raw[2 * i + 1]), want);
    });
  }
});

test('float vertices: the clip position, clamp and degenerate scales are as before; extreme scales stay finite in float32', () => {
  const old = (c, p) => (v) => { const y = (v - c) / (4 * p); return y > 1e6 ? 1e6 : y < -1e6 ? -1e6 : y; };
  const values = [0, 1, -1, 0.3, -2.5e-7, 1e-30, 1e30, 1e300, Infinity, -Infinity, NaN];
  for (const [c, p] of [[0, 0.25], [0.5, 0.3], [1e8, 0.5], [0, 1e-20], [3e-20, 2e-21], [0, 3e30], [0, 0], [0, -1], [0, NaN], [0, Infinity], [0, 1e-320]]) {
    const now = floatClip({ gain: 1, offset: 0, center: c, perDiv: p }), was = old(c, p);
    for (const v of values) {
      const a = now(v), b = was(v);
      assert.ok(Object.is(a, b) || Math.abs(a - b) <= 1e-12 * Math.abs(b), `center ${c} perDiv ${p} value ${v}: ${a} vs ${b}`);
    }
  }
  // A common scale divides by 4*perDiv itself (the code path's uniform); an extreme one by a
  // half span in [4, 8) with the values scaled by the same power of two.
  assert.equal(floatVertex({ gain: 1, offset: 0, center: 0, perDiv: 0.3 }).half, 1.2);
  for (const perDiv of [1e-30, 1e-300, 1e30, 1e300, 5e307, Number.MAX_VALUE]) {
    const { map, half } = floatVertex({ gain: 1, offset: 0, center: 0, perDiv });
    assert.ok(half >= 4 && half < 8, `half span for ${perDiv}`);
    for (const k of [-4, -1, 0.5, 4, 1e7]) {
      if (!Number.isFinite(k * perDiv)) continue;
      const y = f(map(k * perDiv));
      assert.ok(Number.isFinite(y) && Number.isFinite(f(y / f(half))), `${k} div at ${perDiv}/div`);
      assert.close(y / half, Math.max(-1e6, Math.min(1e6, k / 4)), 1e-6, `${k} div at ${perDiv}/div`);
    }
  }
});

test('float frame: a ±Infinity sample leaves the frame to the finite samples, however short the trace', () => {
  for (const N of [2, 3, 9, 16, 63, 64, 1000]) {
    for (const Type of [Float32Array, Float64Array]) {
      for (const special of [-Infinity, Infinity]) {
        for (const at of new Set([0, 1, N - 1])) {
          const samples = Type.from({ length: N }, (_, i) => (i === at ? special : 10 * i / (N - 1)));
          const finite = Type.from(samples.filter((v) => Number.isFinite(v)));
          const want = topLevelFrame(floatTrace(finite));
          for (const chunk of [1, 3, N]) {
            assert.deepEqual(topLevelFrame(floatTrace(samples, chunk)), want, `${Type.name} N ${N} ${special} at ${at} chunk ${chunk}`);
          }
        }
      }
    }
  }
  // The 16-sample ramp of the finding: -Infinity at index 1 no longer moves the frame.
  const ramp = Float64Array.from({ length: 16 }, (_, i) => 10 * i / 15);
  const clean = topLevelFrame(floatTrace(ramp));
  assert.deepEqual(clean, { center: 5, perDiv: 2 });
  ramp[1] = -Infinity;
  assert.deepEqual(topLevelFrame(floatTrace(ramp)), clean);
  // Only NaN and ±Infinity: the default frame.
  assert.deepEqual(topLevelFrame(floatTrace(new Float64Array([NaN, Infinity, -Infinity]))), topLevelFrame(floatTrace(new Float64Array([0]))));
  // Float pyramids carry the finite extremes; code pyramids are as before.
  assert.deepEqual(buildPyramid(new Float32Array([NaN, -Infinity, 2, -3, Infinity, 0.5])).finite, [-3, 2]);
  assert.deepEqual(buildPyramid(new Float64Array([NaN, Infinity])).finite, [Infinity, -Infinity]);
  assert.deepEqual(Object.keys(buildPyramid(new Int16Array([1, -2, 3]))), ['count', 'factor', 'keepFrom', 'levelCount', 'levels']);
  assert.deepEqual(Object.keys(new PyramidBuilder(3).finish().result()), ['count', 'factor', 'keepFrom', 'levelCount', 'levels']);
});

test('float frame past Number.MAX_VALUE: a finite frame, and the trace is drawn across the pane', () => {
  const sine = Float64Array.from({ length: 1000 }, (_, i) => 1e308 * Math.sin(i / 50));
  const frame = topLevelFrame(floatTrace(sine));
  assert.ok(Number.isFinite(frame.center) && Math.abs(frame.center) < 1e303);
  assert.equal(frame.perDiv, 5e307);   // niceStep of span*1.1/8 for every span over MAX_VALUE/1.1
  const extreme = topLevelFrame(floatTrace(new Float64Array([-Number.MAX_VALUE, 0, Number.MAX_VALUE])));
  assert.deepEqual(extreme, { center: 0, perDiv: 5e307 });
  // Two large values of one sign: their sum passes MAX_VALUE, the span does not.
  const high = topLevelFrame(floatTrace(new Float64Array([1e308, 1.7e308])));
  assert.close(high.center, 1.35e308, 1e-15);
  assert.close(high.perDiv, 1e307, 1e-15);
  // Drawn: every vertex finite in float32, from a quarter pane below the centre to a quarter above.
  const g = floatRawGeometry(Float32Array.from(sine, (_, i) => i / 1000), sine, 1000, { gain: 1, offset: 0, ...frame }, null);
  const ys = [...g.y.subarray(0, g.segments + g.ends + g.singles)].map((y) => y / g.half);
  assert.ok(Number.isFinite(f(g.half)) && ys.every((y) => Number.isFinite(y)));
  assert.close(Math.min(...ys), -0.5, 1e-3);
  assert.close(Math.max(...ys), 0.5, 1e-3);
  const { plot, calls } = recordingPlot();
  plot.drawRaw({ x: 0, y: 0, w: 100, h: 60 }, Float32Array.from(sine, (_, i) => i / 1000), sine, 1000, { gain: 1, offset: 0, ...frame }, []);
  const halfSpan = calls.find(([kind, name]) => kind === 'uniform' && name === 'u_halfSpan')[2];
  assert.ok(Number.isFinite(f(halfSpan)) && halfSpan > 0);
});
