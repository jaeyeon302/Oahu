import { assert, test } from './harness.js';
import { createPlotRenderer, floatRawGeometry, packTraceAttributes } from '../js/plot.js';

test('plot attributes: x is float32, ADC codes are signed 16-bit, float values are float32 relative to the centre', () => {
  const xs = new Float32Array([-0.125, 0.5, 1.25, 2]);
  const bytes = (array) => [...new Uint8Array(array.buffer, array.byteOffset, array.byteLength)];
  for (const raw of [new Int8Array([-128, 34, 127]), new Int16Array([-32768, 260, 32767])]) {
    const attrs = packTraceAttributes(xs, raw, 3);
    assert.equal(attrs.count, 3);
    assert.deepEqual(bytes(attrs.x.subarray(0, 3)), bytes(xs.subarray(0, 3)));
    assert.ok(attrs.y instanceof Int16Array);
    assert.deepEqual(bytes(attrs.y.subarray(0, 3)), bytes(Int16Array.from(raw)));
  }
  // Floats: gain*v - offset - center, computed in double, stored as float32 (half span 1 here).
  const scale = { gain: 1, offset: 0, center: 40000, perDiv: 0.25 };
  const g = floatRawGeometry(xs, new Float64Array([39999.875, 40000.5, 40000.2501]), 3, scale, { mode: 'dots', width: 1 });
  assert.ok(g.x instanceof Float32Array && g.y instanceof Float32Array);
  assert.equal(g.segments, 6);
  assert.deepEqual(bytes(g.y.subarray(0, 6)), bytes(new Float32Array([-0.125, -0.125, 0.5, 0.5, 0.2501, 0.2501])));
  assert.deepEqual(bytes(g.x.subarray(0, 6)), bytes(new Float32Array([-0.125, -0.125, 0.5, 0.5, 1.25, 1.25])));
  // NaN is a gap: no dot; a polyline keeps it out of every segment.
  const dots = floatRawGeometry(xs, new Float64Array([NaN, 0.25, NaN, -1.5]), 4, { ...scale, center: 0 }, { mode: 'dots', width: 1 });
  assert.deepEqual([...dots.x.subarray(0, dots.segments)], [0.5, 0.5, 2, 2]);
  assert.deepEqual([...dots.y.subarray(0, dots.segments)], [0.25, 0.25, -1.5, -1.5]);
});

// Record the renderer's buffer, uniform and draw arguments without a WebGL context.
export function recordingPlot() {
  const calls = [];
  const log = (name) => (...args) => calls.push([name, ...args]);
  const gl = new Proxy({
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getAttribLocation: (_, name) => name,
    getUniformLocation: (_, name) => name,
    drawingBufferHeight: 60,
    vertexAttribPointer: log('pointer'),
    bufferData: log('upload'),
    drawArrays: log('draw'),
    drawArraysInstanced: log('instances'),
    uniform1f: log('uniform'),
  }, {
    get(target, name) {
      if (Object.hasOwn(target, name)) return target[name];
      return /^[A-Z_]+$/.test(name) ? name : () => ({});
    },
  });
  const plot = createPlotRenderer({ getContext: () => gl });
  calls.length = 0;
  return { plot, calls };
}

const uploads = (calls) => calls.filter(([kind]) => kind === 'upload').map(([, , array]) => [...array]);

test('float raw rendering: one upload; segments, run ends and lone samples never reference a gap', () => {
  const { plot, calls } = recordingPlot();
  plot.resize(2);
  calls.length = 0;
  const rect = { x: 0, y: 0, w: 80, h: 60 };
  const scale = { gain: 1, offset: 0, center: 0, perDiv: 1 };   // vertex y = v, the shader divides by 4
  const xs = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
  const raw = new Float64Array([NaN, 0.125, NaN, -0.5, -0.25, 0.5, NaN, NaN]);
  plot.drawRaw(rect, xs, raw, 8, scale, []);
  // LINES for the run 3..5, the lone sample 1 as a dpr-sized point, the run's end as a 1 px point.
  assert.deepEqual(calls.filter(([kind]) => kind === 'draw'),
    [['draw', 'LINES', 0, 4], ['draw', 'POINTS', 5, 1], ['draw', 'POINTS', 4, 1]]);
  assert.deepEqual(calls.filter(([kind, name]) => kind === 'uniform' && name === 'u_pointSize').map(([, , v]) => v), [2, 1]);
  assert.deepEqual(uploads(calls), [[0.375, 0.5, 0.5, 0.625, 0.625, 0.125], [-0.5, -0.25, -0.25, 0.5, 0.5, 0.125]]);
  assert.ok(calls.some(([kind, attr, , type]) => kind === 'pointer' && attr === 'a_raw' && type === 'FLOAT'));
  // Vertices relative to the centre: the shader gets gain 1, offset 0, centre 0 and divides by the
  // pane's half span (4*perDiv) as it does for codes.
  assert.deepEqual(calls.filter(([kind, name]) => kind === 'uniform' && /^u_(gain|offset|center|halfSpan)$/.test(name)),
    [['uniform', 'u_gain', 1], ['uniform', 'u_offset', 0], ['uniform', 'u_center', 0], ['uniform', 'u_halfSpan', 4]]);

  calls.length = 0;
  plot.drawRaw(rect, xs, raw, 8, scale, [], { mode: 'line', width: 3 });
  // One instanced draw: the lone sample as a pair of equal ends, then the two segments.
  assert.deepEqual(calls.filter(([kind]) => kind === 'instances'), [['instances', 'TRIANGLE_STRIP', 0, 4, 3]]);
  assert.deepEqual(calls.filter(([kind, attr]) => kind === 'pointer' && ['a_ra', 'a_rb'].includes(attr)), [
    ['pointer', 'a_ra', 1, 'FLOAT', false, 8, 0],
    ['pointer', 'a_rb', 1, 'FLOAT', false, 8, 4],
  ]);
  assert.deepEqual(uploads(calls)[0], [0.125, 0.125, 0.375, 0.5, 0.5, 0.625]);

  calls.length = 0;
  plot.drawRaw(rect, xs, raw, 8, scale, [], { mode: 'dots', width: 1 });
  assert.deepEqual(calls.filter(([kind]) => kind === 'instances'), [['instances', 'TRIANGLE_STRIP', 0, 4, 4]]);
  assert.deepEqual(uploads(calls), [[0.125, 0.125, 0.375, 0.375, 0.5, 0.5, 0.625, 0.625],
    [0.125, 0.125, -0.5, -0.5, -0.25, -0.25, 0.5, 0.5]]);

  calls.length = 0;
  plot.drawRaw(rect, xs, new Int16Array([-32000, 31000]), 2, scale, []);
  assert.ok(calls.some(([kind, attr, , type]) => kind === 'pointer' && attr === 'a_raw' && type === 'SHORT'));
  assert.deepEqual(calls.filter(([kind]) => kind === 'draw'), [['draw', 'LINE_STRIP', 0, 2]]);
});

test('float envelope rendering: joined zig-zag like the code path, a 1 px point per run end, no join across a gap', () => {
  const { plot, calls } = recordingPlot();
  const rect = { x: 0, y: 0, w: 80, h: 60 };
  const scale = { gain: 1, offset: 0, center: 0, perDiv: 1 };
  const envelope = new Float64Array([-1.125, -0.25, Infinity, -Infinity, 0.125, 0.125, 0.25, 1.5]);
  plot.drawEnvelope(rect, envelope, 4, scale, []);
  // Column 0 alone (column 1 is empty); columns 2 and 3 joined; column 2 has no extent.
  assert.deepEqual(calls.filter(([kind]) => kind === 'draw'), [['draw', 'LINES', 0, 6], ['draw', 'POINTS', 6, 2]]);
  assert.deepEqual(uploads(calls), [[0.125, 0.125, 0.625, 0.875, 0.875, 0.875, 0.125, 0.875],
    [-1.125, -0.25, 0.125, 0.25, 0.25, 1.5, -0.25, 1.5]]);

  // Column 2 has no data at its last block: no join to column 3.
  calls.length = 0;
  plot.drawEnvelope(rect, envelope, 4, scale, [], 0, 1, null, new Uint8Array([3, 0, 1, 3]));
  assert.deepEqual(calls.filter(([kind]) => kind === 'draw'), [['draw', 'LINES', 0, 4], ['draw', 'POINTS', 4, 3]]);

  for (const [mode, instances] of [['line', 4], ['dots', 3]]) {
    calls.length = 0;
    plot.drawEnvelope(rect, envelope, 4, scale, [], 0, 1, { mode, width: 3 });
    assert.deepEqual(calls.filter(([kind]) => kind === 'instances'), [['instances', 'TRIANGLE_STRIP', 0, 4, instances]]);
    assert.deepEqual(calls.filter(([kind, attr]) => kind === 'pointer' && ['a_ra', 'a_rb'].includes(attr)), [
      ['pointer', 'a_ra', 1, 'FLOAT', false, 8, 0],
      ['pointer', 'a_rb', 1, 'FLOAT', false, 8, 4],
    ]);
  }
});
