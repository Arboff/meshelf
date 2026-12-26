import { Box3, DoubleSide, Line3, Matrix4, Ray, Triangle, Vector3 } from 'three';
import { ExtendedTriangle, type MeshBVH } from 'three-mesh-bvh';
import type { Vec3 } from '../../shared/types.ts';
import { add, cross, unit } from './flat.ts';
import type { Mesh, Solid } from './Mesh.ts';

/** A place where two separate bodies of a model touch, as a triangle and a point on each. */
interface Contact {
  a: number;
  at: Vec3;
  b: number;
  bt: Vec3;
}

/**
 * Many models are made of several bodies that overlap or touch, such as a leg pushed into a belly.
 * They print as one, so after cutting they have to stay together wherever they still meet.
 */
export class Bodies {
  private solid: Solid;
  private bvh: MeshBVH;
  private toFile: Matrix4;
  private toPlate: Matrix4;
  private touching: Contact[] | null = null;

  /** The search tree is in the coordinates of the file; `matrix` leads from there to the plate. */
  constructor(solid: Solid, bvh: MeshBVH, matrix: ArrayLike<number>) {
    this.solid = solid;
    this.bvh = bvh;
    this.toPlate = new Matrix4().fromArray(Array.from(matrix));
    this.toFile = this.toPlate.clone().invert();
  }

  private place(p: Vector3): Vec3 {
    const q = p.clone().applyMatrix4(this.toPlate);
    return [q.x, q.y, q.z];
  }

  private contacts(): Contact[] {
    if (this.touching) return this.touching;
    const found: Contact[] = [];
    this.touching = found;
    const { mesh, read, shells, size } = this.solid;
    if (shells < 2) return found;
    const count = new Int32Array(shells);
    const boxes = Array.from({ length: shells }, () => new Box3());
    const position = this.bvh.geometry.attributes.position;
    const p = new Vector3();
    for (let t = 0; t < read; t++) {
      if (mesh.shell[t] < 0) continue;
      count[mesh.shell[t]]++;
      for (let k = 0; k < 3; k++) boxes[mesh.shell[t]].expandByPoint(p.fromBufferAttribute(position, t * 3 + k));
    }
    // Each pair is looked at from the smaller of the two.
    const rank = new Int32Array(shells);
    [...count.keys()].sort((a, b) => count[b] - count[a]).forEach((s, i) => (rank[s] = i));
    const near = Math.max(0.005, size * 2e-5) / this.toPlate.getMaxScaleOnAxis();
    const reach = boxes.map((box, s) => {
      const around = box.clone().expandByScalar(near);
      return boxes.filter((other, o) => rank[o] < rank[s] && other.intersectsBox(around));
    });
    const mine = new ExtendedTriangle(), box = new Box3(), line = new Line3(), q = new Vector3();
    const every = Array.from(count, (n) => Math.ceil(n / 40_000)), seen = new Int32Array(shells);
    for (let t = 0; t < read; t++) {
      const s = mesh.shell[t];
      if (s < 0 || !reach[s].length || seen[s]++ % every[s]) continue;
      mine.a.fromBufferAttribute(position, t * 3);
      mine.b.fromBufferAttribute(position, t * 3 + 1);
      mine.c.fromBufferAttribute(position, t * 3 + 2);
      mine.needsUpdate = true;
      box.setFromPoints([mine.a, mine.b, mine.c]).expandByScalar(near);
      if (!reach[s].some((other) => other.intersectsBox(box))) continue;
      this.bvh.shapecast({
        intersectsBounds: (b) => b.intersectsBox(box),
        intersectsTriangle: (other, u) => {
          if (mesh.shell[u] === s || mesh.shell[u] < 0 || rank[mesh.shell[u]] >= rank[s]) return false;
          line.start.set(0, 0, 0);
          line.end.set(0, 0, 0);
          let meet = other.intersectsTriangle(mine, line, true);
          if (meet && line.distanceSq() > 0) line.getCenter(p);
          else {
            mine.getMidpoint(p);
            other.closestPointToPoint(p, p);
          }
          for (const corner of meet ? [] : [mine.a, mine.b, mine.c]) {
            other.closestPointToPoint(corner, q);
            if (q.distanceTo(corner) > near) continue;
            p.copy(q);
            meet = true;
          }
          if (!meet) return false;
          mine.closestPointToPoint(p, q);
          found.push({ a: t, at: this.place(q), b: u, bt: this.place(p) });
          return false;
        },
      });
    }
    return found;
  }

  /**
   * Puts pieces of the cut mesh together to parts. Returns the part of each piece, numbered from 0.
   * `apart` tells whether a cut lies between two points.
   */
  gather(mesh: Mesh, pieces: { of: Int32Array; count: number }, apart: (a: Vec3, b: Vec3) => boolean): { of: Int32Array; count: number } {
    const { read, shells } = this.solid;
    const group = Int32Array.from({ length: pieces.count }, (_, i) => i);
    const root = (i: number): number => {
      while (group[i] !== i) i = group[i] = group[group[i]];
      return i;
    };
    const join = (a: number, b: number) => {
      if (a >= 0 && b >= 0) group[root(a)] = root(b);
    };
    if (shells > 1) {
      const cutUp = new Map<number, number[]>();
      const hurt = new Set<number>();
      for (let t = read; t < mesh.triangles; t++) {
        if (mesh.tag[t] > 0) hurt.add(mesh.shell[t]);
        const from = mesh.origin[t];
        if (from < 0) continue;
        const list = cutUp.get(from);
        if (list) list.push(t);
        else cutUp.set(from, [from, t]);
      }
      // Without any cut there is one part, whatever it is made of.
      if (!hurt.size) return { of: new Int32Array(pieces.count), count: 1 };
      const pieceAt = (t: number, at: Vec3) => {
        const list = cutUp.get(t);
        if (!list) return pieces.of[t];
        const p = new Vector3(...at), q = new Vector3(), triangle = new Triangle();
        let best = -1, least = Infinity;
        for (const u of list) {
          triangle.set(new Vector3(...mesh.point(mesh.tri[u * 3])), new Vector3(...mesh.point(mesh.tri[u * 3 + 1])), new Vector3(...mesh.point(mesh.tri[u * 3 + 2])));
          const d = triangle.closestPointToPoint(p, q).distanceToSquared(p);
          if (d < least) [least, best] = [d, pieces.of[u]];
        }
        return best;
      };
      for (const { a, at, b, bt } of this.contacts()) join(pieceAt(a, at), pieceAt(b, bt));

      // A piece can also be all inside another body without touching its surface.
      const met = new Set<number>();
      for (let t = 0; t < read; t++) {
        const piece = pieces.of[t];
        if (piece < 0 || met.has(piece)) continue;
        met.add(piece);
        const inside = this.around(mesh, t, apart);
        if (inside) join(piece, pieceAt(inside.triangle, inside.at));
      }

      // What floats freely and was not cut, such as an eye that does not quite touch, goes with whatever is nearest.
      const settled = new Set<number>();
      const first = new Map<number, number>();
      for (let t = 0; t < read; t++) {
        const s = mesh.shell[t], piece = pieces.of[t];
        if (piece < 0) continue;
        if (hurt.has(s)) settled.add(root(piece));
        else if (!first.has(s)) first.set(s, t);
      }
      for (const t of first.values()) {
        if (settled.has(root(pieces.of[t]))) continue;
        const near = this.nearest(mesh.point(mesh.tri[t * 3]), (u) => hurt.has(mesh.shell[u]));
        if (near) join(pieces.of[t], pieceAt(near.triangle, near.at));
      }
    }
    const number = new Map<number, number>();
    const of = group.map((_, i) => {
      const r = root(i);
      if (!number.has(r)) number.set(r, number.size);
      return number.get(r)!;
    });
    return { of, count: number.size };
  }

  /** The nearest surface of another body that this triangle is inside of. */
  private around(mesh: Mesh, t: number, apart: (a: Vec3, b: Vec3) => boolean) {
    const [a, b, c] = [0, 1, 2].map((k) => mesh.point(mesh.tri[t * 3 + k]));
    const at: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    const own = mesh.shell[t], shell = this.solid.mesh.shell;
    let best: { triangle: number; at: Vec3 } | null = null, least = Infinity;
    // Slightly off the axes, so that a line does not run along the edges of a box.
    for (const way of [[1, 0.013, 0.007], [-1, 0.011, -0.009], [0.012, 1, 0.008], [-0.007, -1, 0.012], [0.009, 0.013, 1], [0.011, -0.008, -1]] as Vec3[]) {
      const direction = unit(way);
      const depth = new Map<number, number>();
      const hits = this.along(at, direction).filter((h) => shell[h.triangle] !== own);
      for (const h of hits) depth.set(shell[h.triangle], (depth.get(shell[h.triangle]) ?? 0) + (h.out ? 1 : -1));
      const hit = hits.find((h) => h.out && depth.get(shell[h.triangle])! > 0);
      // Outside in one direction is outside in all.
      if (!hit) return null;
      const to = add(at, direction, hit.away);
      if (hit.away >= least || apart(at, to)) continue;
      least = hit.away;
      best = { triangle: hit.triangle, at: to };
    }
    return best;
  }

  private nearest(at: Vec3, wanted: (triangle: number) => boolean) {
    const p = new Vector3(...at).applyMatrix4(this.toFile), q = new Vector3(), best = new Vector3();
    let least = Infinity, triangle = -1;
    this.bvh.shapecast({
      boundsTraverseOrder: (box) => box.distanceToPoint(p),
      intersectsBounds: (_box, _leaf, score) => score! < least,
      intersectsTriangle: (other, u) => {
        if (!wanted(u)) return false;
        const d = other.closestPointToPoint(p, q).distanceTo(p);
        if (d < least) {
          least = d;
          triangle = u;
          best.copy(q);
        }
        return false;
      },
    });
    return triangle < 0 ? null : { triangle, at: this.place(best) };
  }

  /** How far the surface of the model is from a point, or `most` if it is further than that. */
  clearance(at: Vec3, most: number) {
    const scale = this.toPlate.getMaxScaleOnAxis();
    const hit = this.bvh.closestPointToPoint(new Vector3(...at).applyMatrix4(this.toFile), {} as never, 0, most / scale);
    return hit ? Math.min(most, hit.distance * scale) : most;
  }

  /** The nearest place on the surface: its triangle in the file, and the point. */
  touch(at: Vec3): { triangle: number; at: Vec3 } | null {
    const hit = this.bvh.closestPointToPoint(new Vector3(...at).applyMatrix4(this.toFile));
    return hit ? { triangle: hit.faceIndex, at: this.place(hit.point) } : null;
  }

  /** Which way the surface faces around a point. On an edge or in a crease that is halfway between its two sides. */
  facing(at: Vec3, reach: number): Vec3 {
    let sum: Vec3 = [0, 0, 0];
    for (const way of [[0, 0, 0], [1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1], [1, 1, -1], [1, -1, 1], [-1, 1, 1], [-1, -1, -1]] as Vec3[]) {
      const found = this.touch(add(at, way, reach * 0.577));
      if (!found) continue;
      const [a, b, c] = [0, 1, 2].map((k) => this.solid.mesh.point(this.solid.mesh.tri[found.triangle * 3 + k]));
      const n = cross(add(b, a, -1), add(c, a, -1)), long = Math.hypot(...n);
      if (long > 0) sum = add(sum, n, 1 / long);
    }
    return unit(sum);
  }

  /** All surfaces on a line through the model, nearest first. `out` tells whether it leaves the solid there. */
  along(at: Vec3, direction: Vec3): { away: number; out: boolean; triangle: number }[] {
    const scale = this.toPlate.getMaxScaleOnAxis();
    const ray = new Ray(new Vector3(...at).applyMatrix4(this.toFile), new Vector3(...direction).transformDirection(this.toFile));
    const { mesh } = this.solid;
    const hits = this.bvh.raycast(ray, DoubleSide);
    const out = [];
    for (const hit of hits) {
      const t = hit.faceIndex!;
      const a = mesh.tri[t * 3] * 3, b = mesh.tri[t * 3 + 1] * 3, c = mesh.tri[t * 3 + 2] * 3, x = mesh.xyz;
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
      const facing = (uy * vz - uz * vy) * direction[0] + (uz * vx - ux * vz) * direction[1] + (ux * vy - uy * vx) * direction[2];
      if (facing) out.push({ away: hit.distance * scale, out: facing > 0, triangle: t });
    }
    return out.sort((p, q) => p.away - q.away);
  }
}
