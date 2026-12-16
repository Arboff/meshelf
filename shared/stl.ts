import type { StlStats, Vec3 } from './types.ts';

export type StlKind = 'binary' | 'ascii';

/**
 * Decides what an STL is from its first bytes and its length.
 * Some exporters start binary files with the word "solid", so the triangle
 * count is trusted before the text header is.
 */
export function sniffStl(head: Uint8Array, size: number): StlKind | null {
  if (size >= 84 && head.length >= 84) {
    const count = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(80, true);
    const expected = 84 + count * 50;
    if (count > 0 && size === expected) return 'binary';
    // Trailing padding is legal enough to appear in the wild; text never matches this closely.
    if (count > 0 && size > expected && size - expected < 1024 && !looksAscii(head)) return 'binary';
  }
  return looksAscii(head) ? 'ascii' : null;
}

function looksAscii(head: Uint8Array): boolean {
  let text = '';
  for (let i = 0; i < Math.min(head.length, 1024); i++) text += String.fromCharCode(head[i]);
  return /^\s*solid\b/i.test(text) && /\bfacet\b/i.test(text);
}

/** Adds up size, area and volume one triangle at a time, so files never need to fit in memory. */
export class StatsBuilder {
  private min: Vec3 = [Infinity, Infinity, Infinity];
  private max: Vec3 = [-Infinity, -Infinity, -Infinity];
  private origin: Vec3 | null = null;
  private volume6 = 0;
  private area2 = 0;
  triangles = 0;
  skipped = 0;

  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
    if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) {
      this.skipped++;
      return;
    }
    this.triangles++;
    this.grow(ax, ay, az);
    this.grow(bx, by, bz);
    this.grow(cx, cy, cz);
    // Volume is summed around the first vertex: CAD parts often sit far from 0,0,0.
    this.origin ??= [ax, ay, az];
    const [ox, oy, oz] = this.origin;
    const x1 = ax - ox, y1 = ay - oy, z1 = az - oz;
    const x2 = bx - ox, y2 = by - oy, z2 = bz - oz;
    const x3 = cx - ox, y3 = cy - oy, z3 = cz - oz;
    this.volume6 += x1 * (y2 * z3 - z2 * y3) - y1 * (x2 * z3 - z2 * x3) + z1 * (x2 * y3 - y2 * x3);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    this.area2 += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }

  private grow(x: number, y: number, z: number) {
    const { min, max } = this;
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }

  finish(): StlStats {
    return {
      triangles: this.triangles,
      min: this.min,
      max: this.max,
      volume: Math.abs(this.volume6) / 6,
      area: this.area2 / 2,
    };
  }
}

/** Reads a whole STL into a flat array of triangle corners (9 numbers per triangle). */
export function parseStl(buffer: ArrayBuffer): Float64Array {
  const bytes = new Uint8Array(buffer);
  const kind = sniffStl(bytes.subarray(0, 1024), buffer.byteLength);
  if (kind === 'binary') {
    const view = new DataView(buffer);
    const count = view.getUint32(80, true);
    const out = new Float64Array(count * 9);
    let n = 0;
    for (let t = 0; t < count; t++) {
      const at = 84 + t * 50 + 12;
      let sum = 0;
      for (let k = 0; k < 9; k++) sum += out[n + k] = view.getFloat32(at + k * 4, true);
      if (Number.isFinite(sum)) n += 9;
    }
    return out.slice(0, n);
  }
  if (kind === 'ascii') {
    const text = new TextDecoder().decode(bytes);
    const vertex = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
    const values: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = vertex.exec(text))) values.push(+match[1], +match[2], +match[3]);
    const out = new Float64Array(values.length - (values.length % 9));
    let n = 0;
    for (let t = 0; t < out.length; t += 9) {
      let sum = 0;
      for (let k = 0; k < 9; k++) sum += out[n + k] = values[t + k];
      if (Number.isFinite(sum)) n += 9;
    }
    return out.slice(0, n);
  }
  throw new Error('This file is not a readable STL.');
}
