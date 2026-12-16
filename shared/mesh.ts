import type { Vec3 } from './types.ts';

/**
 * A compact copy of an STL for showing it on screen. Shared corners are stored once and
 * neighbours are stored as differences, which after gzip is around a tenth of the STL's size
 * without changing a single coordinate. The STL itself is always kept as it was uploaded.
 */
const MAGIC = 0x3148534d; // "MSH1"
const HEADER = 40;

export interface Welded {
  /** Vertex number for every triangle corner. */
  corner: Uint32Array<ArrayBuffer>;
  /** One triangle corner for each vertex, to look its position up. */
  vertexCorner: Uint32Array<ArrayBuffer>;
}

export function tableSize(n: number) {
  let size = 16;
  while (size < n * 2) size *= 2;
  return size;
}

/** Finds corners at the same spot: exactly the same for a step of 0, or rounded to the step. */
export function weld(positions: Float32Array, step: number): Welded {
  const n = positions.length / 3;
  let keys: Int32Array;
  if (step === 0) {
    keys = new Int32Array(positions.buffer, positions.byteOffset, positions.length);
    // -0 and 0 are the same place but look different, so a copy without the first is needed if there is any.
    if (keys.includes(-0x80000000)) keys = new Int32Array(positions.map((v) => v + 0).buffer);
  } else {
    keys = new Int32Array(positions.length);
    for (let i = 0; i < keys.length; i++) keys[i] = Math.round(positions[i] / step);
  }
  const size = tableSize(n);
  const table = new Int32Array(size).fill(-1);
  const corner = new Uint32Array(n);
  const first = new Uint32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const x = keys[i * 3], y = keys[i * 3 + 1], z = keys[i * 3 + 2];
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
    h = (Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0) & (size - 1);
    for (;;) {
      const v = table[h];
      if (v === -1) {
        table[h] = count;
        first[count] = i;
        corner[i] = count++;
        break;
      }
      const j = first[v] * 3;
      if (keys[j] === x && keys[j + 1] === y && keys[j + 2] === z) {
        corner[i] = v;
        break;
      }
      h = (h + 1) & (size - 1);
    }
  }
  return { corner, vertexCorner: first.slice(0, count) };
}

/** Moves the middle of the bounding box to 0,0,0, which keeps 32-bit precision for parts drawn far from the origin. */
export function centred(corners: Float64Array): { positions: Float32Array<ArrayBuffer>; center: Vec3 } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < corners.length; i++) {
    const k = i % 3, v = corners[i];
    if (v < min[k]) min[k] = v;
    if (v > max[k]) max[k] = v;
  }
  const center = min.map((lo, k) => (lo + max[k]) / 2) as Vec3;
  const positions = new Float32Array(corners.length);
  for (let i = 0; i < corners.length; i++) positions[i] = corners[i] - center[i % 3] + 0; // turns -0 into 0
  return { positions, center };
}

export function packMesh(positions: Float32Array, center: Vec3): Uint8Array<ArrayBuffer> {
  const { corner, vertexCorner } = weld(positions, 0);
  const vertices = vertexCorner.length;
  const index = new Uint8Array(corner.length * 5);
  let used = 0, next = 0;
  for (let i = 0; i < corner.length; i++) {
    // Counted back from the newest vertex: 0 is a new one, and most others are only a few steps away.
    let back = next - corner[i];
    if (back === 0) next++;
    while (back > 127) {
      index[used++] = (back & 127) | 128;
      back >>>= 7;
    }
    index[used++] = back;
  }

  const out = new Uint8Array(HEADER + used + vertices * 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, vertices, true);
  view.setUint32(8, corner.length, true);
  view.setUint32(12, used, true);
  center.forEach((value, k) => view.setFloat64(16 + k * 8, value, true));
  out.set(index.subarray(0, used), HEADER);

  const bits = new Int32Array(positions.buffer, positions.byteOffset, positions.length);
  for (let k = 0; k < 3; k++) {
    let before = 0;
    for (let v = 0; v < vertices; v++) {
      const value = bits[vertexCorner[v] * 3 + k];
      const step = (value - before) | 0;
      const code = (step << 1) ^ (step >> 31);
      before = value;
      for (let b = 0; b < 4; b++) out[HEADER + used + (k * 4 + b) * vertices + v] = (code >>> (b * 8)) & 255;
    }
  }
  return out;
}

export function unpackMesh(buffer: ArrayBuffer): Welded & { positions: Float32Array<ArrayBuffer>; center: Vec3 } {
  const view = new DataView(buffer);
  if (buffer.byteLength < HEADER || view.getUint32(0, true) !== MAGIC) throw new Error('The prepared model is damaged.');
  const vertices = view.getUint32(4, true), corners = view.getUint32(8, true), used = view.getUint32(12, true);
  if (buffer.byteLength !== HEADER + used + vertices * 12) throw new Error('The prepared model is incomplete.');
  const center = [0, 1, 2].map((k) => view.getFloat64(16 + k * 8, true)) as Vec3;
  const bytes = new Uint8Array(buffer);

  const corner = new Uint32Array(corners), vertexCorner = new Uint32Array(vertices);
  let at = HEADER, next = 0;
  for (let i = 0; i < corners; i++) {
    let back = 0, shift = 0, byte = 128;
    while (byte & 128) {
      byte = bytes[at++];
      back |= (byte & 127) << shift;
      shift += 7;
    }
    if (back === 0) vertexCorner[next] = i;
    corner[i] = next - back;
    if (back === 0) next++;
  }

  const bits = new Int32Array(vertices * 3);
  for (let k = 0; k < 3; k++) {
    let value = 0;
    const p = HEADER + used + k * 4 * vertices;
    for (let v = 0; v < vertices; v++) {
      const code = bytes[p + v] | (bytes[p + vertices + v] << 8) | (bytes[p + 2 * vertices + v] << 16) | (bytes[p + 3 * vertices + v] << 24);
      value = (value + ((code >>> 1) ^ -(code & 1))) | 0;
      bits[v * 3 + k] = value;
    }
  }
  const vertex = new Float32Array(bits.buffer);
  const positions = new Float32Array(corners * 3);
  for (let i = 0, o = 0; i < corners; i++) {
    const v = corner[i] * 3;
    positions[o++] = vertex[v];
    positions[o++] = vertex[v + 1];
    positions[o++] = vertex[v + 2];
  }
  return { positions, corner, vertexCorner, center };
}
