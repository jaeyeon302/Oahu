import { test, assert } from './harness.js';
import {
  I18N,
  backPlaneSides,
  decimateXYZ,
  distanceFromViewHeight,
  formatSI,
  formatTick,
  nearestPoint,
  niceTicks,
  siScale,
  viewHeightFromDistance,
} from '../js/plot3d.js';

test('plot3d: imports without a renderer and exposes matching locale keys', () => {
  const english = Object.keys(I18N.en).sort();
  assert.ok(english.length > 0);
  assert.ok(english.every((key) => key.startsWith('plot3d.')));
  assert.deepEqual(Object.keys(I18N.ko).sort(), english);
});

test('plot3d: returns every index inside the vertex budget', () => {
  const axis = new Float32Array(100);
  const result = decimateXYZ(axis, axis, axis, 1000);
  assert.ok(result instanceof Uint32Array);
  assert.deepEqual([...result], Array.from({ length: 100 }, (_, i) => i));
});

test('plot3d: decimates a million points while keeping first global extrema and endpoints', () => {
  const n = 1000000;
  const spike = 777777;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const z = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = Math.sin(i * 0.001);
    y[i] = Math.cos(i * 0.001);
    z[i] = i === spike ? 100 : 0;
  }
  const result = decimateXYZ(x, y, z, 10000);
  assert.ok(result.length <= 10000);
  assert.equal(result[0], 0);
  assert.equal(result.at(-1), n - 1);
  for (let i = 1; i < result.length; i++) assert.ok(result[i - 1] < result[i]);

  for (const channel of [x, y, z]) {
    let minimum = 0;
    let maximum = 0;
    for (let i = 1; i < n; i++) {
      if (channel[i] < channel[minimum]) minimum = i;
      if (channel[i] > channel[maximum]) maximum = i;
    }
    assert.ok(result.includes(minimum));
    assert.ok(result.includes(maximum));
  }
  assert.ok(result.includes(spike));
});

test('plot3d: respects bucket boundaries and keeps the first of tied extrema', () => {
  const x = Float64Array.of(0, 6, 6, -4, 0, -7, 9, -7, 9, 0, 0, 0, 11, 11, -9);
  const flat = new Float32Array(x.length);
  // For 15 samples and two buckets the right-hand bucket starts at index 7.
  assert.deepEqual([...decimateXYZ(x, flat, flat, 14)], [0, 5, 6, 7, 12, 14]);
});

test('plot3d: rejects vertex budgets below eight', () => {
  const axis = Float32Array.of(0, 1);
  assert.throws(() => {
    try {
      decimateXYZ(axis, axis, axis, 7);
    } catch (error) {
      assert.ok(error instanceof RangeError);
      throw error;
    }
  }, /maxVertices/);
});

test('plot3d: returns the smallest allowed tick steps', () => {
  assert.deepEqual(niceTicks(0, 1), {
    lo: 0, hi: 1, step: 0.2, values: [0, 0.2, 0.4, 0.6, 0.8, 1],
  });
  assert.deepEqual(niceTicks(-0.1, 0.1), {
    lo: -0.1, hi: 0.1, step: 0.05, values: [-0.1, -0.05, 0, 0.05, 0.1],
  });
  assert.deepEqual(niceTicks(-3.7, 12.2), {
    lo: -5, hi: 15, step: 5, values: [-5, 0, 5, 10, 15],
  });
  assert.deepEqual(niceTicks(0, 0.3).values, [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3]);
});

test('plot3d: expands constant and nearly constant axes', () => {
  const { lo, hi, values } = niceTicks(5, 5);
  assert.ok(lo < 5 && hi > 5);
  assert.ok(values.length >= 2 && values.length <= 7);
  const tiny = niceTicks(1e-14, 3e-14);
  assert.ok(tiny.lo <= 1e-14 && tiny.hi >= 3e-14);
});

test('plot3d: uses the tick step for fixed precision and normalizes negative zero', () => {
  assert.equal(formatTick(0.15, 0.05), '0.15');
  assert.equal(formatTick(-0, 1), '0');
  assert.equal(formatTick(10, 5), '10');
  assert.equal(formatTick(0.30000000000000004, 0.1), '0.3');
  assert.equal(formatTick(-1e-10, 0.1), '0.0');
});

test('plot3d: selects International System of Units prefixes', () => {
  assert.deepEqual(siScale(0.004), { factor: 1000, prefix: 'm' });
  assert.equal(siScale(250e-9).prefix, 'n');
  assert.equal(siScale(1e-6).prefix, 'µ');
  assert.equal(siScale(12).prefix, '');
  assert.equal(siScale(1500).prefix, 'k');
  assert.deepEqual(siScale(0), { factor: 1, prefix: '' });
  assert.equal(siScale(1e-15).prefix, 'p');
  assert.equal(siScale(1e12).prefix, 'G');
});

test('plot3d: formats values to significant digits with optional units', () => {
  assert.equal(formatSI(0.00125, 'A'), '1.25\u202fmA');
  assert.equal(formatSI(-2.5e-8, 's'), '-25\u202fns');
  assert.equal(formatSI(12, 'V'), '12\u202fV');
  assert.equal(formatSI(3, ''), '3');
  assert.equal(formatSI(1.23e18, 'A'), '1.23e+9\u202fGA');
});

test('plot3d: picks the nearest visible point and breaks a distance tie by depth', () => {
  const points = Float32Array.of(10, 10, 0, 20, 20, 0.5, 20, 20, -0.5, 12, 10, 2);
  assert.equal(nearestPoint(points, 4, 20, 21, 8), 2);
  assert.equal(nearestPoint(points, 4, 12, 10, 8), 0);
  assert.equal(nearestPoint(points, 4, 100, 100, 8), -1);
  assert.equal(nearestPoint(points, 4, 2, 10, 8), 0);
});

test('plot3d: chooses the back sides from the camera direction', () => {
  assert.deepEqual(backPlaneSides({ x: 0.577, y: -0.577, z: -0.577 }), { x: 1, y: -1, z: -1 });
  assert.deepEqual(backPlaneSides({ x: 0, y: 0, z: 0 }), { x: 1, y: 1, z: 1 });
});

test('plot3d: converts between view height and distance', () => {
  assert.close(distanceFromViewHeight(viewHeightFromDistance(7, 35), 35), 7, 1e-12);
  assert.close(viewHeightFromDistance(1, 90), 2, 1e-12);
});
