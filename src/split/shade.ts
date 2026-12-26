import type { Vec3 } from '../../shared/types.ts';
import type { Mesh, Source } from './Mesh.ts';

/** How much each corner of a triangle counts for a point on it. */
function weights(mesh: Mesh, t: number, at: ArrayLike<number>, vertex: number, out: number[]) {
  const a = mesh.tri[t * 3] * 3, b = mesh.tri[t * 3 + 1] * 3, c = mesh.tri[t * 3 + 2] * 3, v = vertex * 3;
  if (v === a || v === b || v === c) {
    out[0] = v === a ? 1 : 0;
    out[1] = v === b ? 1 : 0;
    out[2] = v === c ? 1 : 0;
    return;
  }
  const x = mesh.xyz;
  let uu = 0, uv = 0, vv = 0, pu = 0, pv = 0;
  for (let k = 0; k < 3; k++) {
    const u = x[b + k] - x[a + k], w = x[c + k] - x[a + k], p = at[k] - x[a + k];
    uu += u * u;
    uv += u * w;
    vv += w * w;
    pu += p * u;
    pv += p * w;
  }
  const d = uu * vv - uv * uv;
  out[1] = d > 0 ? (vv * pu - uv * pv) / d : 0;
  out[2] = d > 0 ? (uu * pv - uv * pu) / d : 0;
  out[0] = 1 - out[1] - out[2];
}

const work = [0, 0, 0];

/**
 * The way a point on a triangle of the file faces, so that pieces of it are shaded as it was: `whole` is the model as it
 * was read, and `normals` belong to the corners of the file. Null where the file has nothing to go by. `vertex` saves
 * time when it is one of the triangle's own.
 */
export function shadeAt(whole: Mesh, { corner, matrix: m }: Source, normals: Float32Array, t: number, at: ArrayLike<number>, vertex = -1): Vec3 | null {
  weights(whole, t, at, vertex, work);
  // Faces that looked the wrong way have been turned since.
  const flipped = whole.tri[t * 3 + 1] !== corner[t * 3 + 1];
  let x = 0, y = 0, z = 0;
  for (let c = 0; c < 3; c++) {
    const n = (t * 3 + (flipped && c ? 3 - c : c)) * 3;
    x += normals[n] * work[c];
    y += normals[n + 1] * work[c];
    z += normals[n + 2] * work[c];
  }
  const sign = flipped ? -1 : 1;
  const nx = m[0] * x + m[4] * y + m[8] * z, ny = m[1] * x + m[5] * y + m[9] * z, nz = m[2] * x + m[6] * y + m[10] * z;
  const long = Math.sqrt(nx * nx + ny * ny + nz * nz);
  return long > 0.2 * Math.hypot(m[0], m[1], m[2]) ? [(nx / long) * sign, (ny / long) * sign, (nz / long) * sign] : null;
}
