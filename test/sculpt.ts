import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { weld } from '../shared/mesh.ts';
import type { Vec3 } from '../shared/types.ts';
import { Split } from '../src/split/Split.ts';
import { buildTopology } from '../src/viewer/mesh-core.ts';

/** Gets triangles ready for cutting, the way the viewer does. */
export function splitter(values: number[], matrix = new Matrix4()) {
  const positions = new Float32Array(values);
  const { corner, vertexCorner, normals } = buildTopology(positions);
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
  return new Split({ positions, corner, vertexCorner, matrix: matrix.toArray() }, normals, new MeshBVH(geometry, { indirect: true }));
}

/** Edges that are not used as often in one direction as in the other. A closed solid has none. */
export function looseEdges(positions: Float32Array) {
  const { corner } = weld(positions, 0);
  const uses = new Map<number, number>();
  for (let i = 0; i < corner.length; i++) {
    const a = corner[i], b = corner[i % 3 === 2 ? i - 2 : i + 1];
    if (a === b) continue;
    const key = a < b ? a * 1e8 + b : b * 1e8 + a;
    uses.set(key, (uses.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  return [...uses.values()].filter((n) => n !== 0).length;
}

/** Shapes described by the distance to them, joined softly the way sculpted models are. */
export type Shape = (x: number, y: number, z: number) => number;

/** A rod between two points, thicker at one end if wanted. */
export const rod = (a: Vec3, b: Vec3, ra: number, rb = ra): Shape => {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const long = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  return (x, y, z) => {
    const px = x - a[0], py = y - a[1], pz = z - a[2];
    const t = Math.min(1, Math.max(0, (px * d[0] + py * d[1] + pz * d[2]) / long));
    return Math.hypot(px - d[0] * t, py - d[1] * t, pz - d[2] * t) - (ra + (rb - ra) * t);
  };
};
export const ball = (c: Vec3, r: number, squash: Vec3 = [1, 1, 1]): Shape => (x, y, z) => {
  const k = Math.hypot((x - c[0]) / squash[0], (y - c[1]) / squash[1], (z - c[2]) / squash[2]);
  return (k - r) * Math.min(...squash);
};
/** Joins shapes with a fillet of about this size between them. */
export const soft = (k: number, ...shapes: Shape[]): Shape => (x, y, z) => {
  let d = Infinity;
  for (const s of shapes) {
    const e = s(x, y, z);
    if (d === Infinity) d = e;
    else {
      const h = Math.max(k - Math.abs(d - e), 0) / k;
      d = Math.min(d, e) - (h * h * k) / 4;
    }
  }
  return d;
};

/** Turns a shape into triangles, 9 numbers each, without gaps. */
export function mesh(shape: Shape, min: Vec3, max: Vec3, step: number): number[] {
  const n = [0, 1, 2].map((k) => Math.ceil((max[k] - min[k]) / step) + 1);
  const at = (i: number, j: number, k: number) => (i * n[1] + j) * n[2] + k;
  const value = new Float32Array(n[0] * n[1] * n[2]);
  for (let i = 0; i < n[0]; i++) for (let j = 0; j < n[1]; j++) for (let k = 0; k < n[2]; k++) {
    value[at(i, j, k)] = shape(min[0] + i * step, min[1] + j * step, min[2] + k * step) || 1e-6;
  }
  const out: number[] = [];
  const point = (id: number): Vec3 => {
    const k = id % n[2], j = Math.floor(id / n[2]) % n[1], i = Math.floor(id / n[2] / n[1]);
    return [min[0] + i * step, min[1] + j * step, min[2] + k * step];
  };
  const between = (a: number, b: number): Vec3 => {
    if (a > b) [a, b] = [b, a];
    const p = point(a), q = point(b), t = value[a] / (value[a] - value[b]);
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
  };
  const face = (a: Vec3, b: Vec3, c: Vec3, inside: Vec3) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const out1 = normal[0] * (a[0] - inside[0]) + normal[1] * (a[1] - inside[1]) + normal[2] * (a[2] - inside[2]) > 0;
    out.push(...a, ...(out1 ? b : c), ...(out1 ? c : b));
  };
  // Six tetrahedra around the long diagonal of each cube.
  const steps = [[1, 2, 4], [1, 4, 2], [2, 1, 4], [2, 4, 1], [4, 1, 2], [4, 2, 1]];
  for (let i = 0; i + 1 < n[0]; i++) for (let j = 0; j + 1 < n[1]; j++) for (let k = 0; k + 1 < n[2]; k++) {
    const corner = (c: number) => at(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1));
    for (const [a, b] of steps) {
      const four = [corner(0), corner(a), corner(a | b), corner(7)];
      const inside = four.filter((c) => value[c] < 0), outside = four.filter((c) => value[c] >= 0);
      if (!inside.length || !outside.length) continue;
      const deep = point(inside[0]);
      if (inside.length === 1) face(between(inside[0], outside[0]), between(inside[0], outside[1]), between(inside[0], outside[2]), deep);
      else if (outside.length === 1) face(between(inside[0], outside[0]), between(inside[1], outside[0]), between(inside[2], outside[0]), deep);
      else {
        const p = between(inside[0], outside[0]), q = between(inside[0], outside[1]), r = between(inside[1], outside[1]), s = between(inside[1], outside[0]);
        face(p, q, r, deep);
        face(p, r, s, deep);
      }
    }
  }
  return out;
}

/** A standing cat, about 90 mm long with its tail up. Its head is at +x. */
export const cat: Shape = soft(
  5,
  rod([-26, 0, 36], [22, 0, 37], 12.5, 11.5),
  rod([22, 0, 40], [36, 0, 54], 8, 7.5),
  ball([40, 0, 59], 11, [1.05, 1, 0.95]),
  ball([50, 0, 56], 4.6),
  rod([37, 6.5, 66], [36, 8.5, 74], 3.6, 1.2),
  rod([37, -6.5, 66], [36, -8.5, 74], 3.6, 1.2),
  rod([20, 7, 32], [22, 7.5, 5], 5.4, 3.7),
  rod([20, -7, 32], [22, -7.5, 5], 5.4, 3.7),
  rod([22, 7.5, 3.5], [27, 7.5, 3], 3.8, 3.4),
  rod([22, -7.5, 3.5], [27, -7.5, 3], 3.8, 3.4),
  rod([-24, 7.5, 32], [-29, 8, 17], 7.8, 4.6),
  rod([-24, -7.5, 32], [-29, -8, 17], 7.8, 4.6),
  rod([-29, 8, 17], [-25, 8, 4], 4.4, 3.5),
  rod([-29, -8, 17], [-25, -8, 4], 4.4, 3.5),
  rod([-25, 8, 3.5], [-20, 8, 3], 3.7, 3.3),
  rod([-25, -8, 3.5], [-20, -8, 3], 3.7, 3.3),
  rod([-36, 0, 40], [-50, 0, 52], 4.2, 3.6),
  rod([-50, 0, 52], [-54, 0, 74], 3.6, 2.8),
);
export const catMesh = (step = 1.2) => mesh(cat, [-64, -20, -4], [62, 20, 80], step);

const both = (shapes: (side: number) => Shape[]) => [...shapes(1), ...shapes(-1)];
/** A standing figure, 98 mm tall, with creases at its neck, shoulders and hips. It looks to -y. */
export const figure: Shape = soft(
  2.2,
  rod([0, 0, 47], [0, 0, 66], 10, 12),
  rod([0, 0, 72], [0, 0, 80], 4.6),
  ball([0, 0, 88], 9.5, [1, 1, 1.1]),
  ...both((s) => [
    rod([s * 15, 0, 69], [s * 27, 1, 52], 5.2, 4.2),
    rod([s * 27, 1, 52], [s * 31, -7, 37], 4.1, 3.4),
    ball([s * 31.5, -8, 33], 4.4),
    rod([s * 6, 0, 45], [s * 9, 0, 24], 6.6, 5),
    rod([s * 9, 0, 24], [s * 10, 1, 4], 4.9, 4.2),
    ball([s * 10, -4, 3], 5, [1, 1.8, 1]),
  ]),
);
export const figureMesh = (step = 1.5) => mesh(figure, [-40, -18, -4], [40, 18, 102], step);

/** A bear of eight closed bodies pushed into each other, the way many models are put together. */
export const bearMesh = (step = 1.7) =>
  [
    ball([0, 0, 32], 20, [1, 1, 1.2]),
    ball([0, 0, 64], 14),
    ...both((s) => [rod([s * 12, 0, 18], [s * 15, 0, 1], 6.5), rod([s * 16, 0, 47], [s * 32, 0, 36], 5), ball([s * 10, 0, 75], 5)]),
  ].flatMap((shape) => mesh(shape, [-42, -24, -8], [42, 24, 84], step));
