import { test, assert } from './harness.js';
import { PyramidBuilder, buildPyramid, pairCount, pyramidBytes, chooseLevel, columnEnvelope } from '../js/lod.js';
import { planLoad, MAX_KEEP_FROM } from '../js/trace-store.js';

// Deterministic pseudo-random int16 samples (no Math.random so failures reproduce).
function samples(n, seed = 1) {
  const out = new Int16Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = ((s >>> 16) & 0xffff) - 32768;
  }
  return out;
}

function bruteMinMax(raw, a, b) {
  let mn = 32767, mx = -32768;
  for (let i = Math.max(0, a); i < Math.min(raw.length, b); i++) {
    if (raw[i] < mn) mn = raw[i];
    if (raw[i] > mx) mx = raw[i];
  }
  return [mn, mx];
}

test('lod: every level equals brute-force min/max of its blocks, including the partial last block', () => {
  const raw = samples(10007);
  const pyr = buildPyramid(raw, { topPairs: 2 });
  assert.ok(pyr.levelCount >= 4);
  for (let k = 1; k <= pyr.levelCount; k++) {
    const block = 8 ** k;
    const lv = pyr.levels[k];
    assert.equal(lv.length, 2 * pairCount(raw.length, k), `level ${k} size`);
    for (let p = 0; p < lv.length / 2; p++) {
      const [mn, mx] = bruteMinMax(raw, p * block, (p + 1) * block);
      assert.equal(lv[2 * p], mn, `level ${k} pair ${p} min`);
      assert.equal(lv[2 * p + 1], mx, `level ${k} pair ${p} max`);
    }
  }
});

test('lod: chunked pushes give the same pyramid as one push', () => {
  const raw = samples(5000, 7);
  const whole = buildPyramid(raw);
  const b = new PyramidBuilder(raw.length);
  for (let i = 0; i < raw.length; i += 333) b.push(raw.subarray(i, i + 333));
  const chunked = b.finish().result();
  for (let k = 1; k <= whole.levelCount; k++) {
    assert.deepEqual(Array.from(chunked.levels[k]), Array.from(whole.levels[k]), `level ${k}`);
  }
});

test('lod: keepFrom drops low levels but still builds the higher ones correctly', () => {
  const raw = samples(4096, 3);
  const full = buildPyramid(raw, { topPairs: 1 });
  const lean = buildPyramid(raw, { topPairs: 1, keepFrom: 2 });
  assert.equal(lean.levels[1], undefined);
  for (let k = 2; k <= full.levelCount; k++) {
    assert.deepEqual(Array.from(lean.levels[k]), Array.from(full.levels[k]), `level ${k}`);
  }
});

test('lod: chooseLevel keeps at least two pairs per column and returns 0 for raw drawing', () => {
  const pyr = buildPyramid(samples(100000), { topPairs: 1 });
  assert.equal(chooseLevel(pyr, 10), 0);
  assert.equal(chooseLevel(pyr, 16), 1);
  assert.equal(chooseLevel(pyr, 127), 1);
  assert.equal(chooseLevel(pyr, 128), 2);
  assert.equal(chooseLevel(pyr, 1e9), pyr.levelCount);
});

test('lod: column envelope contains the exact column range and stays within one block of it', () => {
  const raw = samples(200000, 11);
  const pyr = buildPyramid(raw);
  const views = [[0, 200000, 500], [12345.6, 98765.4, 333], [150000, 200000, 97]];
  for (const [start, end, columns] of views) {
    const level = chooseLevel(pyr, (end - start) / columns);
    assert.ok(level >= 1);
    const block = 8 ** level;
    const env = columnEnvelope(pyr, level, start, end, columns);
    const w = (end - start) / columns;
    for (let c = 0; c < columns; c++) {
      const a = start + c * w, b = start + (c + 1) * w;
      const [emn, emx] = bruteMinMax(raw, Math.floor(a), Math.ceil(b));
      const [omn, omx] = bruteMinMax(raw, Math.floor(a / block) * block, Math.ceil(b / block) * block);
      assert.ok(env[2 * c] <= emn && env[2 * c + 1] >= emx, `column ${c} misses data`);
      assert.ok(env[2 * c] >= omn && env[2 * c + 1] <= omx, `column ${c} exceeds block-expanded range`);
    }
  }
});

test('lod: empty columns outside the data are marked min > max', () => {
  const pyr = buildPyramid(samples(1000), { topPairs: 1 });
  const env = columnEnvelope(pyr, 1, 900, 1100, 10);
  assert.ok(env[2 * 9] > env[2 * 9 + 1]);
  assert.ok(env[0] <= env[1]);
});

test('lod: pyramidBytes bounds what the builder keeps', () => {
  for (const [count, keepFrom] of [[1, 1], [1000, 1], [100_000, 1], [100_000, 2], [3_000_000, 3]]) {
    const built = new PyramidBuilder(count, { keepFrom }).levels.reduce((sum, l) => sum + (l?.byteLength ?? 0), 0);
    assert.ok(pyramidBytes(count, keepFrom) >= built, `${count} samples from level ${keepFrom}`);
  }
  assert.equal(pyramidBytes(64, 1), 4 * (8 + 1));
  assert.equal(pyramidBytes(64, 2), 4);
  // keepFrom never drops the top level.
  assert.equal(new PyramidBuilder(100, { keepFrom: 5 }).keepFrom, 1);
  assert.ok(new PyramidBuilder(100, { keepFrom: 5 }).levels[1]);
});

test('trace store: pyramids count towards the memory budget', () => {
  const MiB = 2 ** 20;
  // Room for all: raw codes kept, every pyramid level.
  assert.deepEqual(planLoad(MiB, 0, 512 * MiB), { keepFrom: 1, keepRaw: true, pyramid: pyramidBytes(MiB, 1), raw: MiB, overBudget: false });
  // Raw codes no longer fit: only the pyramid is reserved.
  const p = planLoad(100 * MiB, 450 * MiB, 512 * MiB);
  assert.equal(p.keepRaw, false);
  assert.equal(p.raw, 0);
  assert.equal(p.keepFrom, 1);
  // The pyramid does not fit either: its lowest levels are dropped first.
  const q = planLoad(100 * MiB, 500 * MiB, 512 * MiB);
  assert.equal(q.keepFrom, 2);
  assert.equal(q.overBudget, false);
  // Even the leanest pyramid does not fit: over budget, at MAX_KEEP_FROM.
  const r = planLoad(100 * MiB, 512 * MiB, 512 * MiB);
  assert.equal(r.keepFrom, MAX_KEEP_FROM);
  assert.equal(r.overBudget, true);
  // Very large traces start from level 2.
  assert.equal(planLoad(300 * MiB, 0, 4096 * MiB).keepFrom, 2);
  // A sequence trace's overlay is reserved with its pyramid: raw codes that would fit without it
  // are not kept, and it counts towards dropping pyramid levels and the budget.
  const overlay = 18 * MiB;
  const fits = planLoad(100 * MiB, 340 * MiB, 512 * MiB, 1);
  assert.equal(fits.keepRaw, true);
  const seq = planLoad(100 * MiB, 340 * MiB, 512 * MiB, 1, overlay);
  assert.equal(seq.keepRaw, false);
  assert.equal(seq.raw, 0);
  assert.equal(seq.pyramid, fits.pyramid + overlay);
  assert.deepEqual([440, 500].map((used) => planLoad(100 * MiB, used * MiB, 512 * MiB, 1).keepFrom), [1, 2]);
  assert.deepEqual([440, 500].map((used) => planLoad(100 * MiB, used * MiB, 512 * MiB, 1, overlay).keepFrom), [2, MAX_KEEP_FROM]);
  assert.equal(planLoad(100 * MiB, 500 * MiB, 512 * MiB, 1).overBudget, false);
  assert.equal(planLoad(100 * MiB, 500 * MiB, 512 * MiB, 1, overlay).overBudget, true);
});

test('trace store: 16-bit traces reserve the pyramid of their real sample count', () => {
  const MiB = 2 ** 20;
  // Eight 16-bit traces of 42.5 MiB loaded together (as the scope does): pyramids plus raw codes
  // fit 512 MiB, so every trace keeps its raw codes and the reservation matches what is built.
  const size = 42.5 * MiB;
  const built = new PyramidBuilder(size / 2).levels.reduce((sum, l) => sum + (l?.byteLength ?? 0), 0);
  let used = 0;
  for (let i = 0; i < 8; i++) {
    const plan = planLoad(size, used, 512 * MiB, 2);
    assert.equal(plan.keepRaw, true, `trace ${i + 1}`);
    assert.equal(plan.overBudget, false);
    assert.ok(plan.pyramid >= built && plan.pyramid < built * 1.01, `reserved ${plan.pyramid}, built ${built}`);
    used += plan.pyramid + plan.raw;
  }
  assert.ok(used <= 512 * MiB);
  // Counted as 1-byte samples, the same traces would not all keep their raw codes.
  used = 0;
  const keep = [];
  for (let i = 0; i < 8; i++) {
    const plan = planLoad(size, used, 512 * MiB);
    keep.push(plan.keepRaw);
    used += plan.pyramid + plan.raw;
  }
  assert.equal(keep.includes(false), true);
});
