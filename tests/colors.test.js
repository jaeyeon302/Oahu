import { test, assert } from './harness.js';
import { defaultColor, generatedColor, recoverColors } from '../js/colors.js';

test('colors: default palette for C, F, M, Z and other names', () => {
  assert.equal(defaultColor('C1'), '#00DBDB');
  assert.equal(defaultColor('C16'), '#005800');
  assert.equal(defaultColor('F12'), '#40C0A0');
  assert.equal(defaultColor('Z3'), defaultColor('C3'));
  assert.equal(defaultColor('M9'), defaultColor('F1'));
  assert.equal(defaultColor('TP01'), generatedColor('TP01'));
  assert.ok(/^#[0-9A-F]{6}$/.test(defaultColor('ACInSync')));
  assert.equal(defaultColor('ACInSync'), defaultColor('ACInSync'));
  assert.ok(defaultColor('ACInSync') !== defaultColor('DrvOutSync'));
});

// Synthetic print-colour screen dump: white, a grid line, and a descriptor strip at the bottom.
function screenDump(boxColors, { selected = -1, cluster = true, clusterAt = 700 } = {}) {
  const width = 900, height = 200;
  const data = new Uint8Array(width * height * 4).fill(255);
  const fill = (x0, y0, x1, y1, hex) => {
    const n = parseInt(hex.slice(1), 16);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = 4 * (y * width + x);
      data[i] = n >> 16; data[i + 1] = (n >> 8) & 255; data[i + 2] = n & 255; data[i + 3] = 255;
    }
  };
  fill(0, 60, width, 62, '#666666');                       // grid frame above the strip
  let x = 4;
  boxColors.forEach((c, i) => {
    const w = i === selected ? 197 : 85;
    fill(x, 130, x + w, 160, c);                            // header in trace colour
    fill(x + 5, 136, x + 20, 140, '#000000');               // header text (not on the top row)
    fill(x, 160, x + w, 195, i === selected ? '#2B4E6A' : '#444444');
    x += w + 3;
  });
  if (cluster) {
    const c = clusterAt ?? x;                               // null: the cluster right after the boxes
    fill(c, 130, c + 80, 160, '#00FF00'); fill(c + 84, 130, c + 196, 160, '#C8C8C8');
  }
  return { width, height, data };
}

test('colors: trace colours equal to the HD badge or Timebase grey do not end the strip', () => {
  // Real case: a notebook whose C4 is #00FF00 (same as the HD badge) lost all its colours.
  const boxes = ['#3A7D44', '#B0306A', '#2850C8', '#00FF00', '#C8C8C8', '#D07020'];
  const names = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'];
  const want = Object.fromEntries(names.map((n, i) => [n, boxes[i]]));
  assert.deepEqual(recoverColors(screenDump(boxes), names), want);
  // Cluster directly after the last box (no wide gap): its runs are trimmed off the end.
  assert.deepEqual(recoverColors(screenDump(boxes, { clusterAt: null }), names), want);
});

test('colors: recover trace colours from the descriptor strip (incl. black and a selected box)', () => {
  const img = screenDump(['#1D966B', '#CD521D', '#000000', '#5C5BFF'], { selected: 2 });
  assert.deepEqual(recoverColors(img, ['C1', 'C2', 'F1', 'F2']),
    { C1: '#1D966B', C2: '#CD521D', F1: '#000000', F2: '#5C5BFF' });
});

test('colors: count mismatch or no strip returns null (caller falls back to defaults)', () => {
  const img = screenDump(['#1D966B', '#CD521D']);
  assert.equal(recoverColors(img, ['C1']), null);
  assert.equal(recoverColors({ width: 100, height: 100, data: new Uint8Array(40000).fill(255) }, ['C1']), null);
  assert.equal(recoverColors(img, []), null);
});
