import { zipSync } from 'fflate';
import type { Part } from './Split.ts';

/** A part as a binary STL file in millimetres, standing in the middle of the plate. */
export function partStl({ positions, min, max }: Pick<Part, 'positions' | 'min' | 'max'>): Uint8Array<ArrayBuffer> {
  const shift = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
  const bytes = new Uint8Array(84 + (positions.length / 9) * 50);
  bytes.set(new TextEncoder().encode('Made with Meshelf, in millimetres'));
  const view = new DataView(bytes.buffer);
  const p = new Float32Array(9);
  let count = 0, at = 84;
  for (let i = 0; i < positions.length; i += 9) {
    for (let k = 0; k < 9; k++) p[k] = positions[i + k] + shift[k % 3];
    const same = (a: number, b: number) => p[a] === p[b] && p[a + 1] === p[b + 1] && p[a + 2] === p[b + 2];
    // Too thin for the numbers in an STL file. Its neighbours meet without it.
    if (same(0, 3) || same(3, 6) || same(6, 0)) continue;
    const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2], vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, long = Math.hypot(nx, ny, nz) || 1;
    [nx / long, ny / long, nz / long, ...p].forEach((value, k) => view.setFloat32(at + k * 4, value, true));
    at += 50;
    count++;
  }
  view.setUint32(80, count, true);
  return bytes.slice(0, at);
}

/** Characters that some system does not allow in file names are left out. */
export const fileName = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[ .]+|[ .]+$/g, '').slice(0, 100) || 'Model';

/** One STL file for each part, numbered like the parts on screen. */
export function zipParts(parts: Part[], name: string): Uint8Array<ArrayBuffer> {
  const digits = String(parts.length).length;
  return zipSync(Object.fromEntries(parts.map((p, i) => [`${fileName(name)} part ${String(i + 1).padStart(digits, '0')}.stl`, partStl(p)])), { level: 5 });
}
