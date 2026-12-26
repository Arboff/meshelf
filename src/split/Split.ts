import { Triangle, Vector3 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import type { Vec3 } from '../../shared/types.ts';
import { Bodies } from './bodies.ts';
import { cut, regionAt, sameRegion, slice, type Blade, type Region } from './cut.ts';
import { add, boxOf, cross, depthIn, dot, from, onto, roomiest, turns, unit, type Frame, type Ring } from './flat.ts';
import { LimbFinder, type Place } from './limb.ts';
import { makeSolid, type Mesh, type Solid, type Source } from './Mesh.ts';
import { addPegs, type Peg, type Swap } from './pegs.ts';

export interface Cut extends Blade {
  swap?: Swap;
}

export interface Part {
  /** Triangle corners in millimetres, as the part sits in the whole model. The first `skin` numbers are its surface, the rest is new. */
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  skin: number;
  min: Vec3;
  max: Vec3;
  volume: number;
}

export interface CutResult {
  /**
   * attached: the two sides are still joined somewhere else. missed: there is nothing where the cut is.
   * crumb: next to nothing would come off, as when a cut is made twice.
   */
  state: 'done' | 'attached' | 'missed' | 'crumb';
  /** Which side has the peg, or null when there is none. */
  peg: Swap | null;
  /** Middle of the cut and its direction, and the parts on both sides of it. */
  at: Vec3;
  normal: Vec3;
  sides: Sides;
  seams: Seam[];
}

/** One place that was cut: the parts around it, and lines along its edge with three numbers for each point. */
export interface Seam {
  parts: number[];
  lines: number[][];
}

/** Looking along a line. `from` is the eye, or a point far enough away when looking without perspective. */
export interface Sight {
  from: Vec3;
  way: Vec3;
}
export interface Hit {
  part: number;
  /** Where on the model, as if the parts were together. */
  point: Vec3;
  normal: Vec3;
}

export interface Result {
  parts: Part[];
  cuts: CutResult[];
  pegs: Peg[];
}

type Sides = { up: number; down: number }[];
/** A region that was cut, and the cut it belongs to. */
interface Made {
  cut: number;
  frame: Frame;
  region: Region;
}
interface Skipped {
  cut: number;
  middle: Vec3;
  area: number;
  crumb: boolean;
}

/** The model after all cuts, before pegs. */
interface Work {
  mesh: Mesh;
  partOf: Int32Array;
  volumes: number[];
  made: Made[];
  sides: Sides[];
  skip: Skipped[];
}

/** Less than this, in cubic millimetres, is not worth a part of its own; a cut straight through leaves out a little more. */
const CRUMB = { limb: 2, whole: 20 };

/** Cuts a model into parts that fit back together. */
export class Split {
  readonly solid: Solid;
  readonly bodies: Bodies;
  private source: Source;
  private normals: Float32Array;
  /** What the last run left: the triangles with their pegs, and the part each of them is in. */
  private last: { cuts: Cut[]; mesh: Mesh; part: Int32Array; count: number } | null = null;

  constructor(source: Source, normals: Float32Array, bvh: MeshBVH) {
    this.source = source;
    this.normals = normals;
    this.solid = makeSolid(source);
    this.bodies = new Bodies(this.solid, bvh, source.matrix);
  }

  /** Makes all cuts. The largest part comes first. */
  run(cuts: Cut[], { pegs, gap }: { pegs: boolean; gap: number }): Result {
    return this.finish(this.make(cuts), cuts, pegs, gap);
  }

  /** What is seen first along a line, when every part is moved aside by its offset. */
  hit({ from: eye, way }: Sight, offsets: Vec3[]): Hit | null {
    if (!this.last) return null;
    const { mesh, part, count } = this.last;
    const eyes = Array.from({ length: count }, (_, p) => add(eye, offsets[p] ?? [0, 0, 0], -1));
    let found = -1, near = Infinity;
    for (let t = 0; t < mesh.triangles; t++) {
      if (part[t] < 0) continue;
      const away = through(mesh, t, eyes[part[t]], way);
      if (away > 0 && away < near) [near, found] = [away, t];
    }
    if (found < 0) return null;
    return { part: part[found], point: add(eyes[part[found]], way, near), normal: normalOf(mesh, found) };
  }

  /**
   * A line drawn across the picture like a knife cuts what it can be seen to go across. The lines of sight go
   * from one end of the stroke to the other and lie in one plane; `eye` is false when they are all parallel.
   */
  stroke(sights: Sight[], eye: boolean, offsets: Vec3[]): Blade[] {
    if (!this.last || sights.length < 2) return [];
    const { mesh, part, count, cuts } = this.last;
    const a = sights[0], b = sights[sights.length - 1];
    const along = eye ? b.way : add(b.from, a.from, -1);
    const normal = cross(a.way, along);
    if (Math.hypot(...normal) < 1e-9 * Math.hypot(...along)) return [];
    const n = unit(normal);
    // Only triangles that the plane goes through can be met by any of these lines.
    const eyes = Array.from({ length: count }, (_, p) => add(a.from, offsets[p] ?? [0, 0, 0], -1));
    const levels = eyes.map((e) => dot(n, e));
    const crossed: number[] = [];
    for (let t = 0; t < mesh.triangles; t++) {
      const p = part[t];
      if (p < 0) continue;
      let up = false, down = false;
      for (let k = 0; k < 3; k++) {
        const v = mesh.tri[t * 3 + k] * 3;
        const away = n[0] * mesh.xyz[v] + n[1] * mesh.xyz[v + 1] + n[2] * mesh.xyz[v + 2] - levels[p];
        up ||= away >= 0;
        down ||= away <= 0;
      }
      if (up && down) crossed.push(t);
    }
    const seen = new Map<number, Vec3[]>();
    for (const { from: eyeHere, way } of sights) {
      let found = -1, near = Infinity;
      const shift = add(eyeHere, a.from, -1);
      for (const t of crossed) {
        const away = through(mesh, t, add(eyes[part[t]], shift), way);
        if (away > 0 && away < near) [near, found] = [away, t];
      }
      if (found < 0) continue;
      const p = part[found];
      if (!seen.has(p)) seen.set(p, []);
      seen.get(p)!.push(add(add(eyes[p], shift), way, near));
    }
    if (!seen.size) return [];

    // Where a point is along the stroke: 0 at its start and 1 at its end.
    const ahead = unit(a.way), beside = unit(cross(n, ahead));
    const sign = dot(along, beside) < 0 ? -1 : 1;
    const placeOf = (v: Vec3) => (eye ? Math.atan2(sign * dot(v, beside), dot(v, ahead)) : sign * dot(v, beside));
    const end = eye ? placeOf(b.way) : placeOf(along);

    const work = this.make(cuts);
    const number = numbersOf(work.volumes);
    const offers: { region: Region; frame: Frame; share: number; hits: number }[] = [];
    for (const [p, points] of seen) {
      const { frame, regions } = slice(work.mesh, { at: eyes[p], normal: n, whole: false }, this.solid.size);
      const mine = regions.filter((r) => number[work.partOf[(r.faces[0][0].into[0] / 3) | 0]] === p);
      for (const region of mine) {
        const hits = points.filter((point) => regionAt({ frame, regions: mine }, point) === region).length;
        let lo = Infinity, hi = -Infinity;
        for (const ring of region.rings) {
          for (let i = 0; i < ring.length; i += 2) {
            const t = placeOf(add(from(frame, ring[i], ring[i + 1]), eyes[p], -1)) / end;
            lo = Math.min(lo, t);
            hi = Math.max(hi, t);
          }
        }
        if (hits) offers.push({ region, frame, hits, share: (Math.min(hi, 1) - Math.max(lo, 0)) / (hi - lo) });
      }
    }
    // Clearly across, or else the one that comes closest to it.
    let chosen = offers.filter((o) => o.share > 0.7 && o.hits > sights.length * 0.02);
    if (!chosen.length) chosen = offers.filter((o) => o.share > 0.35).sort((x, y) => y.share - x.share).slice(0, 1);
    return chosen.map(({ region, frame }) => {
      const [spot] = roomiest((x, y) => depthIn(region.rings, x, y), boxOf(region.rings));
      return { at: from(frame, spot.x, spot.y), normal: n, whole: false };
    });
  }

  /**
   * Finds how to take off what was tapped. Usually that is one cut, where a limb meets the body. A handle needs two,
   * and something without any narrow place is cut right where it was tapped.
   */
  limb(point: Vec3, normal: Vec3, cuts: Cut[]): Blade[] {
    const before = this.make(cuts);
    const finder = new LimbFinder(this.solid, this.bodies, (a, b) => before.made.some((m) => crosses(m, a, b)));
    const whole = before.volumes[this.partAt(before, point)];
    const blade = ({ at, normal: n }: Place): Blade => ({ at, normal: n, whole: false });
    /** How much of what the point is on comes off with it, as a share. All of it when the cuts do not separate anything. */
    const share = (...blades: Blade[]) => {
      const work = this.make([...cuts, ...blades]);
      if (!blades.every((_, i) => work.made.some((m) => m.cut === cuts.length + i))) return 1;
      return work.volumes[this.partAt(work, point)] / whole;
    };
    const joints = finder.joints(point, normal).sort((a, b) => b.growth - a.growth).slice(0, 7);
    const off = joints.map((place) => ({ place, share: share(blade(place)) })).sort((a, b) => b.share - a.share);
    // The largest piece that is clearly a limb, so that tapping a paw takes the whole leg.
    const limb = off.find((o) => o.place.growth >= 1.8 && o.share < 0.28) ?? off.find((o) => o.place.growth >= 2.4 && o.share < 0.5);
    if (limb) return [blade(limb.place)];
    // Something like a handle has to be cut at both ends.
    const stuck = off.filter((o) => o.share === 1).map((o) => o.place);
    for (const [i, a] of stuck.entries()) {
      for (const b of stuck.slice(0, i)) if (share(blade(b), blade(a)) < 0.4) return [blade(b), blade(a)];
    }
    for (const place of finder.beside(point, normal)) {
      const work = this.make([...cuts, blade(place)]);
      const side = work.made.findIndex((m) => m.cut === cuts.length);
      if (side >= 0 && work.sides[side].some(({ up, down }) => Math.min(work.volumes[up], work.volumes[down]) < whole * 0.28)) return [blade(place)];
    }
    const last = off.find((o) => o.share < 0.5);
    if (last) return [blade(last.place)];

    const here = finder.here(point, normal);
    if (!here) return [];
    const ways = here.normals.map((n) => ({ n, area: regionAt(slice(before.mesh, { at: here.at, normal: n, whole: false }, this.solid.size), here.at)?.area ?? Infinity }));
    const straight = ways.slice(1).reduce((a, b) => (b.area < a.area ? b : a));
    const cut: Blade = { at: here.at, normal: straight.area < ways[0].area * 1.4 ? straight.n : ways[0].n, whole: false };
    return [share(cut) < 1 ? cut : { ...cut, whole: true }];
  }

  /** Where cuts would go around the parts there are, as lines with three numbers for each point. */
  linesAt(blades: Blade[]): number[][] {
    const { mesh } = this.make(this.last?.cuts ?? []);
    return blades.flatMap((blade) => {
      const found = slice(mesh, blade, this.solid.size);
      const regions = blade.whole ? found.regions : [regionAt(found, blade.at)].filter((r) => r !== null);
      return regions.flatMap((r) => r.faces.flat().map((l) => linesOf(found.frame, l.ring)));
    });
  }

  private partAt({ mesh, partOf }: Work, point: Vec3) {
    const p = new Vector3(...point), q = new Vector3(), triangle = new Triangle();
    let best = -1, least = Infinity;
    for (let t = 0; t < mesh.triangles; t++) {
      if (partOf[t] < 0 || mesh.tag[t]) continue;
      const a = mesh.tri[t * 3] * 3, { xyz } = mesh;
      // Far away triangles are ruled out by one corner, going by the longest edge there can be near the point.
      triangle.a.set(xyz[a], xyz[a + 1], xyz[a + 2]);
      const b = mesh.tri[t * 3 + 1] * 3, c = mesh.tri[t * 3 + 2] * 3;
      triangle.b.set(xyz[b], xyz[b + 1], xyz[b + 2]);
      triangle.c.set(xyz[c], xyz[c + 1], xyz[c + 2]);
      const d = triangle.closestPointToPoint(p, q).distanceToSquared(p);
      if (d < least) [least, best] = [d, partOf[t]];
    }
    return best;
  }

  private make(cuts: Cut[]): Work {
    const { size } = this.solid;
    // Regions that turn out not to separate anything are left alone, and everything is cut again without them.
    const skip: Skipped[] = [];
    for (;;) {
      const mesh = this.solid.mesh.copy();
      const made: Made[] = [];
      cuts.forEach((c, i) => {
        const found = slice(mesh, c, size);
        const near = c.whole ? found.regions : [regionAt(found, c.at)].filter((r) => r !== null);
        const regions = near.filter((r) => !skip.some((s) => s.cut === i && sameRegion(r, s, size)));
        cut(mesh, found, regions, made.length);
        made.push(...regions.map((region) => ({ cut: i, frame: found.frame, region })));
      });
      const pieces = mesh.pieces();
      const { of, count } = this.bodies.gather(mesh, pieces, (a, b) => made.some((m) => crosses(m, a, b)));
      const volumes = new Array<number>(count).fill(0);
      const partOf = new Int32Array(mesh.triangles).fill(-1);
      for (let t = 0; t < mesh.triangles; t++) {
        if (pieces.of[t] < 0) continue;
        partOf[t] = of[pieces.of[t]];
        volumes[partOf[t]] += mesh.under(t) / 6;
      }

      const sides = sidesOf(mesh, partOf, made.length);
      const before = skip.length;
      const small = made.map(({ cut: i }, r) => {
        const crumb = cuts[i].whole ? Math.min(CRUMB.whole, this.solid.volume * 2e-4) : Math.min(CRUMB.limb, this.solid.volume * 2e-5);
        return sides[r].some(({ up, down }) => Math.min(volumes[up], volumes[down]) < crumb);
      });
      // Two cuts at the same place leave a crumb between them, and then only the later one is too many.
      const last = Math.max(-1, ...made.filter((_, r) => small[r]).map((m) => m.cut));
      made.forEach(({ cut: i, region }, r) => {
        const loose = sides[r].some(({ up, down }) => up !== down);
        if (!loose || (small[r] && i === last)) skip.push({ cut: i, middle: region.middle, area: region.area, crumb: small[r] });
      });
      if (skip.length > before && skip.length < 400) continue;
      return { mesh, partOf, volumes, made, sides, skip };
    }
  }

  private finish({ mesh, partOf, volumes, made, sides, skip }: Work, cuts: Cut[], pegs: boolean, gap: number): Result {
    const number = numbersOf(volumes);

    let owner = partOf;
    let fitted: { pegs: Peg[]; sides: (Swap | null)[] } = { pegs: [], sides: made.map(() => null) };
    if (pegs) {
      const wishes = made.map(({ cut: i, frame }) => ({ frame, swap: cuts[i].swap }));
      const result = addPegs(mesh, partOf, wishes, volumes, gap, (at, most) => this.bodies.clearance(at, most));
      owner = result.partOf;
      fitted = result;
    }
    this.last = { cuts, mesh, part: Int32Array.from(owner, (p) => (p < 0 ? -1 : number[p])), count: volumes.length };
    const lists = volumes.map((): { skin: number[]; made: number[] } => ({ skin: [], made: [] }));
    for (let t = 0; t < mesh.triangles; t++) {
      if (owner[t] < 0) continue;
      const list = lists[number[owner[t]]];
      (mesh.tag[t] ? list.made : list.skin).push(t);
    }
    return {
      parts: lists.map((list) => this.build(mesh, list)),
      pegs: fitted.pegs,
      cuts: cuts.map((c, i) => {
        const mine = made.map((_, r) => r).filter((r) => made[r].cut === i);
        const main = mine.length ? mine.reduce((a, b) => (made[b].region.area > made[a].region.area ? b : a)) : -1;
        return {
          state: mine.length ? 'done' : (skip.filter((s) => s.cut === i).map((s): CutResult['state'] => (s.crumb ? 'crumb' : 'attached')).sort()[0] ?? 'missed'),
          peg: mine.map((r) => fitted.sides[r]).find((side) => side) ?? null,
          at: mine.length ? made[main].region.middle : c.at,
          normal: unit(c.normal),
          sides: mine.flatMap((r) => sides[r].map(({ up, down }) => ({ up: number[up], down: number[down] }))),
          seams: mine.map((r) => ({
            parts: [...new Set(sides[r].flatMap(({ up, down }) => [number[up], number[down]]))],
            lines: made[r].region.faces.flat().map((l) => linesOf(made[r].frame, l.ring)),
          })),
        };
      }),
    };
  }

  private build(mesh: Mesh, { skin, made }: { skin: number[]; made: number[] }): Part {
    const total = skin.length + made.length;
    const positions = new Float32Array(total * 9), normals = new Float32Array(total * 9);
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    const { tri, xyz, origin } = mesh;
    const { corner, matrix: m } = this.source;
    const whole = this.solid.mesh;
    const scale = Math.hypot(m[0], m[1], m[2]);
    let volume = 0, out = 0;
    const work = [0, 0, 0];
    for (const list of [skin, made]) {
      for (const t of list) {
        volume += mesh.under(t) / 6;
        const face = normalOf(mesh, t);
        const o = origin[t];
        // Faces that are as they were in the file keep its shading; the pieces of cut ones get what is in between.
        const flipped = o >= 0 && whole.tri[o * 3 + 1] !== corner[o * 3 + 1];
        for (let k = 0; k < 3; k++, out += 3) {
          const v = tri[t * 3 + k];
          for (let a = 0; a < 3; a++) {
            const p = xyz[v * 3 + a];
            positions[out + a] = p;
            if (p < min[a]) min[a] = p;
            if (p > max[a]) max[a] = p;
          }
          let nx = 0, ny = 0, nz = 0;
          if (o >= 0) {
            weights(whole, o, xyz, v, work);
            for (let c = 0; c < 3; c++) {
              const at = (o * 3 + (flipped && c ? 3 - c : c)) * 3;
              nx += this.normals[at] * work[c];
              ny += this.normals[at + 1] * work[c];
              nz += this.normals[at + 2] * work[c];
            }
            const sign = (flipped ? -1 : 1) / scale;
            [nx, ny, nz] = [
              (m[0] * nx + m[4] * ny + m[8] * nz) * sign,
              (m[1] * nx + m[5] * ny + m[9] * nz) * sign,
              (m[2] * nx + m[6] * ny + m[10] * nz) * sign,
            ];
          }
          const long = Math.hypot(nx, ny, nz);
          if (long > 0.2) {
            normals[out] = nx / long;
            normals[out + 1] = ny / long;
            normals[out + 2] = nz / long;
          } else normals.set(face, out);
        }
      }
    }
    return { positions, normals, skin: skin.length * 9, min, max, volume };
  }
}

/** Whether a straight way between two points goes through a region that was cut. */
export function crosses({ frame, region }: { frame: Frame; region: { rings: Ring[] } }, a: Vec3, b: Vec3) {
  const da = dot(frame.n, add(a, frame.at, -1)), db = dot(frame.n, add(b, frame.at, -1));
  if (da >= 0 === db >= 0) return false;
  const k = da / (da - db);
  const [x, y] = onto(frame, [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
  return turns(region.rings, x, y) > 0;
}

/** Numbers the parts by size, the largest first. */
function numbersOf(volumes: number[]) {
  const number = new Int32Array(volumes.length);
  volumes.map((_, i) => i).sort((a, b) => volumes[b] - volumes[a]).forEach((part, i) => (number[part] = i));
  return number;
}

/** How far along a line it meets a triangle, or -1. */
function through({ tri, xyz }: Mesh, t: number, eye: Vec3, way: Vec3) {
  const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
  const ax = xyz[a], ay = xyz[a + 1], az = xyz[a + 2];
  const ux = xyz[b] - ax, uy = xyz[b + 1] - ay, uz = xyz[b + 2] - az;
  const vx = xyz[c] - ax, vy = xyz[c + 1] - ay, vz = xyz[c + 2] - az;
  const px = way[1] * vz - way[2] * vy, py = way[2] * vx - way[0] * vz, pz = way[0] * vy - way[1] * vx;
  const d = ux * px + uy * py + uz * pz;
  if (d === 0) return -1;
  const sx = eye[0] - ax, sy = eye[1] - ay, sz = eye[2] - az;
  const u = (sx * px + sy * py + sz * pz) / d;
  if (u < 0 || u > 1) return -1;
  const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux;
  const v = (way[0] * qx + way[1] * qy + way[2] * qz) / d;
  if (v < 0 || u + v > 1) return -1;
  return (vx * qx + vy * qy + vz * qz) / d;
}

function linesOf(frame: Frame, ring: number[]) {
  const line: number[] = [];
  for (let i = 0; i < ring.length; i += 2) {
    for (let k = 0; k < 3; k++) line.push(frame.at[k] + frame.u[k] * ring[i] + frame.v[k] * ring[i + 1]);
  }
  return line;
}

function normalOf(mesh: Mesh, t: number): Vec3 {
  const { tri, xyz } = mesh;
  const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
  const ux = xyz[b] - xyz[a], uy = xyz[b + 1] - xyz[a + 1], uz = xyz[b + 2] - xyz[a + 2];
  const vx = xyz[c] - xyz[a], vy = xyz[c + 1] - xyz[a + 1], vz = xyz[c + 2] - xyz[a + 2];
  const n: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const long = Math.hypot(...n);
  return long > 0 ? [n[0] / long, n[1] / long, n[2] / long] : [0, 0, 1];
}

/** How much each corner of a triangle counts for a point on it. */
function weights(mesh: Mesh, t: number, xyz: Float64Array, v: number, out: number[]) {
  const a = mesh.tri[t * 3], b = mesh.tri[t * 3 + 1], c = mesh.tri[t * 3 + 2];
  out[0] = v === a ? 1 : 0;
  out[1] = v === b ? 1 : 0;
  out[2] = v === c ? 1 : 0;
  if (v === a || v === b || v === c) return;
  const x = mesh.xyz;
  let uu = 0, uv = 0, vv = 0, pu = 0, pv = 0;
  for (let k = 0; k < 3; k++) {
    const u = x[b * 3 + k] - x[a * 3 + k], w = x[c * 3 + k] - x[a * 3 + k], p = xyz[v * 3 + k] - x[a * 3 + k];
    uu += u * u;
    uv += u * w;
    vv += w * w;
    pu += p * u;
    pv += p * w;
  }
  const d = uu * vv - uv * uv;
  if (!(d > 0)) return void (out[0] = 1);
  out[1] = (vv * pu - uv * pv) / d;
  out[2] = (uu * pv - uv * pu) / d;
  out[0] = 1 - out[1] - out[2];
}

/** Which parts meet at each region. Later cuts can leave more than two there. */
function sidesOf(mesh: Mesh, partOf: Int32Array, regions: number): Sides[] {
  const up = Array.from({ length: regions }, () => new Set<number>()), down = up.map(() => new Set<number>());
  for (let t = 0; t < mesh.triangles; t++) {
    const tag = mesh.tag[t];
    if (tag > 0 && partOf[t] >= 0) (tag % 2 ? down : up)[(tag - 1) >> 1].add(partOf[t]);
  }
  return up.map((parts, i) => [...parts].flatMap((a) => [...down[i]].map((b) => ({ up: a, down: b }))));
}
