import { DoubleSide, Ray, Vector3 } from 'three';
import type { HitPointInfo, MeshBVH } from 'three-mesh-bvh';
import type { StlStats, Vec3 } from '../../shared/types.ts';
import { StatsBuilder } from '../../shared/stl.ts';

/** Two faces meeting more sharply than this form a visible edge; softer joins are shaded smooth. */
const CREASE = Math.cos((32 * Math.PI) / 180);
export const OVERHANG_COS = Math.cos(Math.PI / 4);

export interface CentredMesh {
  /** Triangle corners relative to the centre of the bounding box, which keeps 32-bit precision for far-off parts. */
  positions: Float32Array<ArrayBuffer>;
  center: Vec3;
  stats: StlStats;
}

export function centreMesh(corners: Float64Array): CentredMesh {
  const stats = new StatsBuilder();
  for (let i = 0; i < corners.length; i += 9) {
    stats.add(
      corners[i], corners[i + 1], corners[i + 2],
      corners[i + 3], corners[i + 4], corners[i + 5],
      corners[i + 6], corners[i + 7], corners[i + 8],
    );
  }
  const done = stats.finish();
  const center = done.min.map((lo, k) => (lo + done.max[k]) / 2) as Vec3;
  const positions = new Float32Array(corners.length);
  for (let i = 0; i < corners.length; i++) positions[i] = corners[i] - center[i % 3];
  return { positions, center, stats: done };
}

export interface Topology {
  /** Welded vertex number for every triangle corner. */
  corner: Uint32Array<ArrayBuffer>;
  /** One triangle corner for each welded vertex, to look its position up. */
  vertexCorner: Uint32Array<ArrayBuffer>;
  /** Bit 0, 1, 2 set when the triangle's edge 0-1, 1-2, 2-0 is a visible edge. */
  edgeFlags: Uint8Array<ArrayBuffer>;
  /** Welded vertex pairs of the visible edges. */
  edges: Uint32Array<ArrayBuffer>;
  /** The same edges as line segments, 6 numbers each. */
  edgePositions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  /** Edges that do not join exactly two faces. 0 means the mesh is watertight. */
  openEdges: number;
}

function tableSize(n: number) {
  let size = 16;
  while (size < n * 2) size *= 2;
  return size;
}

function weld(positions: Float32Array, step: number) {
  const n = positions.length / 3;
  let keys: Int32Array;
  if (step === 0) {
    const clean = new Float32Array(positions.length);
    for (let i = 0; i < clean.length; i++) clean[i] = positions[i] + 0; // turns -0 into 0
    keys = new Int32Array(clean.buffer);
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

function buildEdges(corner: Uint32Array) {
  const n = corner.length;
  const size = tableSize(n);
  const table = new Int32Array(size).fill(-1);
  const lo = new Uint32Array(n), hi = new Uint32Array(n);
  const uses = new Uint32Array(n);
  const triA = new Uint32Array(n), triB = new Uint32Array(n);
  const ofCorner = new Int32Array(n).fill(-1);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const t = (i / 3) | 0;
    const a = corner[i], b = corner[i % 3 === 2 ? i - 2 : i + 1];
    // Exporters leave triangles squashed to a line where a shape comes to a point; they join nothing.
    if (a === b || b === corner[t * 3 + ((i + 2) % 3)] || a === corner[t * 3 + ((i + 2) % 3)]) continue;
    const l = a < b ? a : b, r = a < b ? b : a;
    let h = (Math.imul(l, 0x9e3779b1) ^ Math.imul(r, 0x85ebca77)) >>> 0;
    h = (h ^ (h >>> 13)) & (size - 1);
    for (;;) {
      const e = table[h];
      if (e === -1) {
        table[h] = count;
        lo[count] = l;
        hi[count] = r;
        uses[count] = 1;
        triA[count] = t;
        ofCorner[i] = count++;
        break;
      }
      if (lo[e] === l && hi[e] === r) {
        if (uses[e] === 1) triB[e] = t;
        uses[e]++;
        ofCorner[i] = e;
        break;
      }
      h = (h + 1) & (size - 1);
    }
  }
  let open = 0;
  // An edge shared by 4 faces is two closed bodies touching, not a hole.
  for (let e = 0; e < count; e++) if (uses[e] % 2 === 1) open++;
  return { lo, hi, uses, triA, triB, ofCorner, count, open };
}

export function buildTopology(positions: Float32Array): Topology {
  let welded = weld(positions, 0);
  let edges = buildEdges(welded.corner);
  if (edges.open > 0) {
    // Some exporters round shared corners differently; try again with a small tolerance.
    let reach = 0;
    for (let i = 0; i < positions.length; i++) reach = Math.max(reach, Math.abs(positions[i]));
    const loose = weld(positions, Math.max(reach * 2e-6, 1e-12));
    const looseEdges = buildEdges(loose.corner);
    if (looseEdges.open < edges.open) {
      welded = loose;
      edges = looseEdges;
    }
  }
  const { corner, vertexCorner } = welded;
  const triangles = positions.length / 9;

  const faceNormal = new Float32Array(triangles * 3);
  const faceArea = new Float32Array(triangles);
  for (let t = 0; t < triangles; t++) {
    const p = t * 9;
    const ux = positions[p + 3] - positions[p], uy = positions[p + 4] - positions[p + 1], uz = positions[p + 5] - positions[p + 2];
    const vx = positions[p + 6] - positions[p], vy = positions[p + 7] - positions[p + 1], vz = positions[p + 8] - positions[p + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    faceArea[t] = length / 2;
    if (length > 0) {
      faceNormal[t * 3] = nx / length;
      faceNormal[t * 3 + 1] = ny / length;
      faceNormal[t * 3 + 2] = nz / length;
    }
  }
  const alike = (a: number, b: number) =>
    faceNormal[a * 3] * faceNormal[b * 3] + faceNormal[a * 3 + 1] * faceNormal[b * 3 + 1] + faceNormal[a * 3 + 2] * faceNormal[b * 3 + 2];

  const sharp = new Uint8Array(edges.count);
  let sharpCount = 0;
  for (let e = 0; e < edges.count; e++) {
    const a = edges.triA[e], b = edges.triB[e];
    const visible = edges.uses[e] !== 2 || (faceArea[a] > 0 && faceArea[b] > 0 && alike(a, b) < CREASE);
    if (visible) {
      sharp[e] = 1;
      sharpCount++;
    }
  }
  const edgeList = new Uint32Array(sharpCount * 2);
  const edgePositions = new Float32Array(sharpCount * 6);
  for (let e = 0, k = 0; e < edges.count; e++) {
    if (!sharp[e]) continue;
    edgeList[k * 2] = edges.lo[e];
    edgeList[k * 2 + 1] = edges.hi[e];
    const a = vertexCorner[edges.lo[e]] * 3, b = vertexCorner[edges.hi[e]] * 3;
    for (let c = 0; c < 3; c++) {
      edgePositions[k * 6 + c] = positions[a + c];
      edgePositions[k * 6 + 3 + c] = positions[b + c];
    }
    k++;
  }
  const edgeFlags = new Uint8Array(triangles);
  for (let i = 0; i < corner.length; i++) {
    const e = edges.ofCorner[i];
    if (e >= 0 && sharp[e]) edgeFlags[(i / 3) | 0] |= 1 << (i % 3);
  }

  return {
    corner,
    vertexCorner,
    edgeFlags,
    edges: edgeList,
    edgePositions,
    normals: smoothNormals(positions, corner, vertexCorner.length, faceNormal, faceArea, alike),
    openEdges: edges.open,
  };
}

/**
 * Blends normals across soft joins only. Weighting by area keeps large flat faces
 * flat where they run into a fillet.
 */
function smoothNormals(
  positions: Float32Array,
  corner: Uint32Array,
  vertices: number,
  faceNormal: Float32Array,
  faceArea: Float32Array,
  alike: (a: number, b: number) => number,
) {
  const start = new Uint32Array(vertices + 1);
  for (let i = 0; i < corner.length; i++) start[corner[i] + 1]++;
  for (let v = 0; v < vertices; v++) start[v + 1] += start[v];
  const fill = start.slice(0, vertices);
  const around = new Uint32Array(corner.length);
  for (let i = 0; i < corner.length; i++) around[fill[corner[i]]++] = i;

  const weight = new Float32Array(corner.length);
  for (let i = 0; i < corner.length; i++) {
    const t = (i / 3) | 0, k = i % 3;
    const p = i * 3, q = (t * 3 + ((k + 1) % 3)) * 3, r = (t * 3 + ((k + 2) % 3)) * 3;
    const ux = positions[q] - positions[p], uy = positions[q + 1] - positions[p + 1], uz = positions[q + 2] - positions[p + 2];
    const vx = positions[r] - positions[p], vy = positions[r + 1] - positions[p + 1], vz = positions[r + 2] - positions[p + 2];
    const lengths = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);
    weight[i] = lengths > 0 ? Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / lengths))) * faceArea[t] : 0;
  }

  const normals = new Float32Array(positions.length);
  for (let i = 0; i < corner.length; i++) {
    const t = (i / 3) | 0, v = corner[i];
    let x = 0, y = 0, z = 0;
    if (start[v + 1] - start[v] <= 400) {
      for (let k = start[v]; k < start[v + 1]; k++) {
        const j = around[k], other = (j / 3) | 0;
        if (alike(t, other) < CREASE) continue;
        x += faceNormal[other * 3] * weight[j];
        y += faceNormal[other * 3 + 1] * weight[j];
        z += faceNormal[other * 3 + 2] * weight[j];
      }
    }
    const length = Math.hypot(x, y, z);
    normals[i * 3] = length > 0 ? x / length : faceNormal[t * 3];
    normals[i * 3 + 1] = length > 0 ? y / length : faceNormal[t * 3 + 1];
    normals[i * 3 + 2] = length > 0 ? z / length : faceNormal[t * 3 + 2];
  }
  return normals;
}

/**
 * Points spread evenly through the solid, each with its distance to the nearest
 * top/bottom surface and to the nearest wall. Any wall, layer or infill setting can
 * then be costed by counting points, without slicing the model again.
 */
export interface Samples {
  /** Distance straight up or down to the surface, whichever is nearer. */
  vertical: Float32Array<ArrayBuffer>;
  /** Distance sideways to the nearest wall. */
  sideways: Float32Array<ArrayBuffer>;
  /** Shortest distance to the surface in any direction. */
  nearest: Float32Array<ArrayBuffer>;
  /** Empty space below overhangs steeper than 45 degrees, in cubic file units. */
  supportSpace: number;
  /** Real solid volume divided by the summed volume of the bodies; below 1 when bodies overlap. */
  unionRatio: number;
}

export function sampleSolid(
  bvh: MeshBVH,
  axes: { x: Vec3; y: Vec3; z: Vec3 },
  bounds: { min: Vec3; max: Vec3 },
  reach: number,
  inverted: boolean,
  columns = 6000,
  wanted = 24_000,
): Samples {
  const ex = new Vector3(...axes.x), ey = new Vector3(...axes.y), ez = new Vector3(...axes.z);
  const w = bounds.max[0] - bounds.min[0], d = bounds.max[1] - bounds.min[1], h = bounds.max[2] - bounds.min[2];
  const random = mulberry(0x5eed);
  const aspect = Math.sqrt(Math.max(w, 1e-12) / Math.max(d, 1e-12));
  const nx = Math.max(1, Math.min(columns, Math.round(Math.sqrt(columns) * aspect)));
  const ny = Math.max(1, Math.round(columns / nx));
  const cell = (w / nx) * (d / ny);
  const ray = new Ray(new Vector3(), ez.clone());
  const below = h * 0.01 + 1e-9;

  // Solid stretches of each column: x, y, bottom, top.
  const spans: number[] = [];
  let solid = 0, summed = 0, supportSpace = 0;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const x = bounds.min[0] + ((ix + random()) / nx) * w;
      const y = bounds.min[1] + ((iy + random()) / ny) * d;
      ray.origin.set(0, 0, 0).addScaledVector(ex, x).addScaledVector(ey, y).addScaledVector(ez, bounds.min[2] - below);
      const hits = bvh.raycast(ray, DoubleSide).sort((a, b) => a.distance - b.distance);
      let depth = 0, from = 0, bottomFacing = 0, lastZ = 0, ceiling = bounds.min[2], lastSign = 0;
      for (const hit of hits) {
        const z = bounds.min[2] - below + hit.distance;
        const facing = hit.face!.normal.dot(ez) * (inverted ? -1 : 1);
        if (facing === 0) continue;
        const sign = facing < 0 ? 1 : -1;
        if (depth > 0) summed += (z - lastZ) * depth;
        if (sign > 0 && depth === 0) {
          from = z;
          bottomFacing = -facing;
        }
        depth = Math.max(0, depth + sign);
        if (sign < 0 && depth === 0 && z > from && lastSign !== 0) {
          solid += z - from;
          spans.push(x, y, from, z);
          if (bottomFacing > OVERHANG_COS + 1e-3 && from - ceiling > h * 1e-4) supportSpace += (from - ceiling) * cell;
          ceiling = z;
        }
        lastZ = z;
        lastSign = sign;
      }
    }
  }

  const count = solid > 0 ? wanted : 0;
  const vertical = new Float32Array(count), sideways = new Float32Array(count), nearest = new Float32Array(count);
  const step = solid / Math.max(count, 1);
  const point = new Vector3();
  const target: HitPointInfo = { point: new Vector3(), distance: 0, faceIndex: 0 };
  let n = 0, carry = step * random();
  for (let s = 0; s < spans.length && n < count; s += 4) {
    const x = spans[s], y = spans[s + 1], lo = spans[s + 2], hi = spans[s + 3];
    let z = lo + carry;
    for (; z < hi && n < count; z += step) {
      point.set(0, 0, 0).addScaledVector(ex, x).addScaledVector(ey, y).addScaledVector(ez, z);
      const found = bvh.closestPointToPoint(point, target, 0, reach);
      const distance = found ? found.distance : Infinity;
      let side = Infinity;
      if (found && distance > 0) {
        const up = (target.point.x - point.x) * ez.x + (target.point.y - point.y) * ez.y + (target.point.z - point.z) * ez.z;
        const flat = Math.sqrt(Math.max(0, 1 - (up / distance) ** 2));
        if (flat > 0.05) side = distance / flat;
      }
      vertical[n] = Math.min(z - lo, hi - z);
      sideways[n] = side;
      nearest[n] = distance;
      n++;
    }
    carry = z - hi;
  }
  return {
    vertical: vertical.slice(0, n),
    sideways: sideways.slice(0, n),
    nearest: nearest.slice(0, n),
    supportSpace,
    unionRatio: summed > 0 ? Math.min(1, solid / summed) : 1,
  };
}

/** Small repeatable random source, so the same model always gives the same estimate. */
function mulberry(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Circle {
  center: Vector3;
  normal: Vector3;
  radius: number;
  /** Angle covered by the edge, in radians; a full hole covers 2 pi. */
  sweep: number;
}

export function circleThrough(a: Vector3, b: Vector3, c: Vector3): Circle | null {
  const ab = b.clone().sub(a), ac = c.clone().sub(a);
  const normal = ab.clone().cross(ac);
  const n2 = normal.lengthSq();
  if (n2 <= 1e-12 * ab.lengthSq() * ac.lengthSq()) return null;
  const center = normal.clone().cross(ab).multiplyScalar(ac.lengthSq())
    .add(ac.clone().cross(normal).multiplyScalar(ab.lengthSq()))
    .divideScalar(2 * n2)
    .add(a);
  return { center, normal: normal.normalize(), radius: center.distanceTo(a), sweep: Math.PI * 2 };
}

/** Finds the round edge that an edge segment belongs to, by walking along the visible edges. */
export class CircleFinder {
  private start: Uint32Array;
  private next: Uint32Array;
  private topology: Topology;
  private positions: Float32Array;

  constructor(topology: Topology, positions: Float32Array) {
    this.topology = topology;
    this.positions = positions;
    const { edges, vertexCorner } = topology;
    this.start = new Uint32Array(vertexCorner.length + 1);
    for (const v of edges) this.start[v + 1]++;
    for (let v = 0; v < vertexCorner.length; v++) this.start[v + 1] += this.start[v];
    const fill = this.start.slice(0, vertexCorner.length);
    this.next = new Uint32Array(edges.length);
    for (let i = 0; i < edges.length; i += 2) {
      this.next[fill[edges[i]]++] = edges[i + 1];
      this.next[fill[edges[i + 1]]++] = edges[i];
    }
  }

  position(v: number) {
    const p = this.topology.vertexCorner[v] * 3;
    return new Vector3(this.positions[p], this.positions[p + 1], this.positions[p + 2]);
  }

  private neighbours(v: number) {
    return this.next.subarray(this.start[v], this.start[v + 1]);
  }

  find(a: number, b: number): Circle | null {
    let best: Circle | null = null;
    for (const [from, to] of [[a, b], [b, a]]) {
      for (const c of this.neighbours(to)) {
        if (c === from) continue;
        const found = this.walk(from, to, c);
        if (found && found.sweep > (best?.sweep ?? 0)) best = found;
      }
      if (best) break;
    }
    return best;
  }

  private walk(a: number, b: number, c: number): Circle | null {
    const pa = this.position(a), pb = this.position(b), pc = this.position(c);
    const turn = pb.clone().sub(pa).angleTo(pc.clone().sub(pb));
    if (turn > (41 * Math.PI) / 180 || turn < 0.002) return null;
    const seed = circleThrough(pa, pb, pc);
    if (!seed) return null;
    const tolerance = seed.radius * 0.004;
    const chain = [a, b, c];
    const seen = new Set(chain);
    const follow = (previous: number, current: number, push: (v: number) => void): boolean => {
      for (let guard = 0; guard < 4096; guard++) {
        const here = this.position(current), back = this.position(previous);
        let found = -1;
        for (const v of this.neighbours(current)) {
          if (v === previous) continue;
          const p = this.position(v).sub(seed.center);
          if (Math.abs(p.length() - seed.radius) > tolerance || Math.abs(p.dot(seed.normal)) > tolerance) continue;
          const bend = here.clone().sub(back).angleTo(this.position(v).sub(here));
          if (bend > (41 * Math.PI) / 180) continue;
          found = v;
          break;
        }
        if (found < 0) return false;
        if (seen.has(found)) return true;
        seen.add(found);
        push(found);
        previous = current;
        current = found;
      }
      return false;
    };
    const closed = follow(b, c, (v) => chain.push(v));
    if (!closed) follow(b, a, (v) => chain.unshift(v));
    if (chain.length < 5) return null;
    // Three points far apart pin the circle down better than three neighbours.
    const at = (f: number) => this.position(chain[Math.floor(f * (chain.length - 1))]);
    const circle = circleThrough(at(0), at(closed ? 0.33 : 0.5), at(closed ? 0.67 : 1));
    if (!circle) return null;
    let sweep = 0;
    for (let i = 1; i < chain.length; i++) {
      sweep += this.position(chain[i - 1]).sub(circle.center).angleTo(this.position(chain[i]).sub(circle.center));
    }
    circle.sweep = closed ? Math.PI * 2 : sweep;
    return circle.sweep > 0.6 ? circle : null;
  }
}
