import { assert, test } from './harness.js';
import { createPlotRenderer, packTraceAttributes } from '../js/plot.js';

test('plot attributes: x and physical values are float32, while ADC codes are signed 16-bit', () => {
  const xs = new Float32Array([-0.125, 0.5, 1.25, 2]);
  const bytes = (array) => [...new Uint8Array(array.buffer, array.byteOffset, array.byteLength)];
  for (const raw of [new Int8Array([-128, 34, 127]), new Int16Array([-32768, 260, 32767]),
    new Float32Array([-0.125, 0.5, 40000.25]), new Float64Array([-0.125, 0.5, 40000.2501])]) {
    const attrs = packTraceAttributes(xs, raw, 3);
    assert.equal(attrs.count, 3);
    assert.deepEqual(bytes(attrs.x), bytes(xs.subarray(0, 3)));
    if (raw.BYTES_PER_ELEMENT <= 2) {
      assert.ok(attrs.y instanceof Int16Array);
      assert.deepEqual(bytes(attrs.y), bytes(Int16Array.from(raw)));
    } else {
      assert.ok(attrs.y instanceof Float32Array);
      assert.deepEqual(bytes(attrs.y), bytes(new Float32Array([-0.125, 0.5, 40000.25])));
    }
  }
  const raw = new Float64Array([NaN, 0.25, NaN, -1.5]);
  const line = packTraceAttributes(xs, raw, 4);
  assert.equal(line.count, 4);
  assert.equal(line.y[0], NaN);
  assert.equal(line.y[2], NaN);
  const dots = packTraceAttributes(xs, raw, 4, undefined, true);
  assert.equal(dots.count, 2);
  assert.deepEqual([...dots.x.subarray(0, dots.count)], [0.5, 2]);
  assert.deepEqual([...dots.y.subarray(0, dots.count)], [0.25, -1.5]);
});

// Record the renderer's buffer and draw arguments without a WebGL context.
function recordingPlot() {
  const calls = [];
  const log = (name) => (...args) => calls.push([name, ...args]);
  const gl = new Proxy({
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getAttribLocation: (_, name) => name,
    drawingBufferHeight: 60,
    vertexAttribPointer: log('pointer'),
    bufferData: log('upload'),
    drawArrays: log('draw'),
    drawArraysInstanced: log('instances'),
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

test('float raw rendering: hairline and wide runs do not reference gap vertices and dots compact', () => {
  const { plot, calls } = recordingPlot();
  const rect = { x: 0, y: 0, w: 80, h: 60 };
  const scale = { gain: 1, offset: 0, center: 0, perDiv: 1 };
  const xs = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
  const raw = new Float64Array([NaN, 0.125, NaN, -0.5, -0.25, 0.5, NaN, NaN]);
  plot.drawRaw(rect, xs, raw, 8, scale, []);
  assert.deepEqual(calls.filter(([kind]) => kind === 'draw'),
    [['draw', 'POINTS', 1, 1], ['draw', 'LINE_STRIP', 3, 3]]);
  assert.ok(calls.some(([kind, attr, , type]) => kind === 'pointer' && attr === 'a_raw' && type === 'FLOAT'));

  calls.length = 0;
  plot.drawRaw(rect, xs, raw, 8, scale, [], { mode: 'line', width: 3 });
  assert.deepEqual(calls.filter(([kind]) => kind === 'instances'),
    [['instances', 'TRIANGLE_STRIP', 0, 4, 1], ['instances', 'TRIANGLE_STRIP', 0, 4, 2]]);
  assert.deepEqual(calls.filter(([kind, attr]) => kind === 'pointer' && ['a_ra', 'a_rb'].includes(attr)), [
    ['pointer', 'a_ra', 1, 'FLOAT', false, 4, 4],
    ['pointer', 'a_rb', 1, 'FLOAT', false, 4, 4],
    ['pointer', 'a_ra', 1, 'FLOAT', false, 4, 12],
    ['pointer', 'a_rb', 1, 'FLOAT', false, 4, 16],
  ]);

  calls.length = 0;
  plot.drawRaw(rect, xs, raw, 8, scale, [], { mode: 'dots', width: 1 });
  assert.deepEqual(calls.filter(([kind]) => kind === 'instances'), [['instances', 'TRIANGLE_STRIP', 0, 4, 4]]);
  const uploads = calls.filter(([kind]) => kind === 'upload').map(([, , array]) => [...array]);
  assert.deepEqual(uploads, [[0.125, 0.375, 0.5, 0.625], [0.125, -0.5, -0.25, 0.5]]);

  calls.length = 0;
  plot.drawRaw(rect, xs, new Int16Array([-32000, 31000]), 2, scale, []);
  assert.ok(calls.some(([kind, attr, , type]) => kind === 'pointer' && attr === 'a_raw' && type === 'SHORT'));
  assert.deepEqual(calls.filter(([kind]) => kind === 'draw'), [['draw', 'LINE_STRIP', 0, 2]]);
});

test('float envelope rendering: independent vertical strokes, singleton points and four-byte quad offsets', () => {
  const { plot, calls } = recordingPlot();
  const rect = { x: 0, y: 0, w: 80, h: 60 };
  const scale = { gain: 1, offset: 0, center: 0, perDiv: 1 };
  const envelope = new Float64Array([-1.125, -0.25, Infinity, -Infinity, 0.125, 0.125, 0.25, 1.5]);
  plot.drawEnvelope(rect, envelope, 4, scale, []);
  assert.deepEqual(calls.filter(([kind]) => kind === 'draw'),
    [['draw', 'LINES', 0, 4], ['draw', 'POINTS', 4, 1]]);
  const uploads = calls.filter(([kind]) => kind === 'upload').map(([, , array]) => [...array]);
  assert.deepEqual(uploads, [[0.125, 0.125, 0.875, 0.875, 0.625], [-1.125, -0.25, 0.25, 1.5, 0.125]]);

  for (const mode of ['line', 'dots']) {
    calls.length = 0;
    plot.drawEnvelope(rect, envelope, 4, scale, [], 0, 1, { mode, width: 3 });
    assert.deepEqual(calls.filter(([kind]) => kind === 'instances'), [['instances', 'TRIANGLE_STRIP', 0, 4, 3]]);
    assert.deepEqual(calls.filter(([kind, attr]) => kind === 'pointer' && ['a_ra', 'a_rb'].includes(attr)), [
      ['pointer', 'a_ra', 1, 'FLOAT', false, 8, 0],
      ['pointer', 'a_rb', 1, 'FLOAT', false, 8, 4],
    ]);
  }
});
