import { assert } from './harness.js';

export function concatenate(parts) {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let start = 0;
  for (const part of parts) {
    bytes.set(part, start);
    start += part.length;
  }
  return bytes;
}

export const ascii = (bytes) => String.fromCharCode(...bytes);

// Read just the Level 5 element types in the exporter ABI, checking padding along the way.
export function readMat(bytes) {
  const view = new DataView(bytes.buffer);
  const word = (i) => view.getUint32(i, true);
  function element(pos, limit) {
    assert.equal(pos % 8, 0);
    assert.ok(pos + 8 <= limit);
    const tag = word(pos);
    const small = tag >>> 16;
    const size = small || word(pos + 4);
    const data = pos + (small ? 4 : 8);
    const end = small ? pos + 8 : data + Math.ceil(size / 8) * 8;
    assert.ok(small <= 4 && end <= limit);
    assert.equal(Boolean(small), size >= 1 && size <= 4);
    for (let i = data + size; i < end; i++) assert.equal(bytes[i], 0);
    return { type: tag & 0xffff, size, data, end, bytes: bytes.subarray(data, data + size) };
  }
  function matrix(start, limit) {
    const matrixTag = element(start, limit);
    assert.equal(matrixTag.type, 14);
    let pos = matrixTag.data;
    const next = (type) => {
      const entry = element(pos, matrixTag.end);
      assert.equal(entry.type, type);
      pos = entry.end;
      return entry;
    };
    const flags = next(6);
    assert.equal(flags.size, 8);
    assert.equal(word(flags.data + 4), 0);
    const cls = word(flags.data);
    const dims = next(5);
    assert.equal(dims.size, 8);
    const shape = [word(dims.data), word(dims.data + 4)];
    const name = ascii(next(1).bytes);
    let value;
    if (cls === 2) {
      assert.deepEqual(shape, [1, 1]);
      const width = next(5);
      assert.equal(width.size, 4);
      assert.equal(word(width.data), 32);
      const names = next(1).bytes;
      value = {};
      assert.ok(names.length > 0 && names.length % 32 === 0);
      for (let i = 0; i < names.length; i += 32) {
        const slot = names.subarray(i, i + 32);
        const zero = slot.indexOf(0);
        assert.ok(zero > 0 && slot.subarray(zero).every((byte) => byte === 0));
        const field = matrix(pos, matrixTag.end);
        assert.equal(field.name, '');
        value[ascii(slot.subarray(0, zero))] = field;
        pos = field.end;
      }
    } else if (cls === 6) {
      const data = next(9);
      assert.equal(data.size, shape[0] * shape[1] * 8);
      value = Array.from({ length: data.size / 8 }, (_, i) => view.getFloat64(data.data + i * 8, true));
    } else {
      assert.equal(cls, 4);
      const encoded = Array.from(next(16).bytes, (byte) => '%' + byte.toString(16).padStart(2, '0')).join('');
      value = decodeURIComponent(encoded);
      assert.deepEqual(shape, [1, value.length]);
    }
    assert.equal(pos, matrixTag.end);
    return { name, shape, value, end: pos };
  }
  const variables = [];
  for (let pos = 128; pos < bytes.length;) {
    const variable = matrix(pos, bytes.length);
    variables.push(variable);
    pos = variable.end;
  }
  return variables;
}
