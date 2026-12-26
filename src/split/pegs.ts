import { Triangle, Vector3 } from 'three';
import type { Vec3 } from '../../shared/types.ts';
import { drape, innerPoints, type Flat } from './bend.ts';
import { above, add, areaOf, boxOf, depthIn, distance, fill, from, onto, refine, riseOf, roomiest, thinned, turns, type Frame, type Ring, type Spot } from './flat.ts';
import { after, type Mesh } from './Mesh.ts';

/**
 * A peg is a square that gets smaller towards its end, and its hole is the same shape a little larger.
 * The slope guides the parts together, and the square keeps them from turning.
 */
export interface Peg {
  /** Number of the region that was cut. */
  region: number;
  /** Middle of the hole's mouth, in the cut. */
  at: Vec3;
  /** Where it points to. */
  way: Vec3;
  /** Half the width of the hole at its mouth and at its end, and how deep it is. */
  half: number;
  tip: number;
  deep: number;
  /** The four corners of the mouth, anticlockwise when looking against `way`. */
  square: [Vec3, Vec3, Vec3, Vec3];
  /** The level place it stands on, when the cut around it is not flat. */
  flat?: Flat;
}

/** Width at the end as a share of the width at the mouth. */
const TAPER = 0.65;
/** Half widths: smaller breaks off, larger only costs time. */
const SMALLEST = 1.1;
const LARGEST = 8;
/** Depth for each half width. */
const DEEP = 2.2;
/** The hole goes this much further down than the peg reaches, on top of the gap, so the parts close fully. */
const SPARE = 0.2;
/** How far a level place goes on around a peg. */
const LEDGE = 0.35;
/** What should stay of the part around a hole. */
const wall = (room: number) => Math.min(2, Math.max(0.8, room * 0.2));

export type Swap = 'up' | 'down' | undefined;

export interface PegWish {
  frame: Frame;
  /** The side that carries the peg, if it was chosen: the one the cut points to (up), or away from (down). */
  swap: Swap;
}

/** Faces that one part got where one region was cut, lying together. */
interface Patch {
  region: number;
  /** Whether the part is on the side that the cut points to. */
  up: boolean;
  part: number;
  triangles: number[];
  /** Vertices around it in the order of its own faces, and the same as lines in the plane of the cut, solid on their left. */
  edge: number[][];
  rings: Ring[];
  thin: Ring[];
  carve: { peg: Peg; male: boolean }[];
}

export interface PegResult {
  pegs: Peg[];
  /** For each region, which side has the pegs, or null when none would fit. */
  sides: (Swap | null)[];
}

/**
 * Adds pegs and holes to every place where two parts were cut from each other.
 * `partOf` has the part of each triangle; faces that are replaced get -1, and new ones are appended.
 */
export function addPegs(
  mesh: Mesh,
  partOf: number[] | Int32Array,
  wishes: PegWish[],
  volumes: number[],
  gap: number,
  clearance: (at: Vec3, most: number) => number,
): { partOf: Int32Array } & PegResult {
  const patches = patchesOf(mesh, partOf, wishes);
  const pegs: Peg[] = [];
  const sides: (Swap | null)[] = wishes.map(() => null);
  const spare = spaceAround(mesh, wishes, patches, pegs, clearance);

  for (const [region, { frame, swap }] of wishes.entries()) {
    for (const [up, down] of joints(patches.filter((p) => p.region === region))) {
      const above = up.flatMap((p) => p.thin), below = down.flatMap((p) => p.thin);
      const same = up.length === 1 && down.length === 1 && Math.abs(areaOfAll(above) - areaOfAll(below)) < 1e-6 * areaOfAll(above);
      const room = same ? (x: number, y: number) => depthIn(above, x, y) : (x: number, y: number) => Math.min(depthIn(above, x, y), depthIn(below, x, y));
      const spots = placesFor(room, above, below);
      if (!spots) continue;

      // Standing on its cut face, a part prints best with a hole in it, and a peg prints best pointing up.
      const usual: Swap = Math.abs(frame.n[2]) > 0.5 ? (frame.n[2] > 0 ? 'down' : 'up') : volumes[up[0].part] < volumes[down[0].part] ? 'up' : 'down';
      const first = swap ?? usual, second = first === 'up' ? 'down' : 'up';
      const plans = new Map<Swap, Peg[]>();
      for (const side of [first, second] as const) {
        const found = spots.spots.map((s) => shape(region, frame, s, spots.angle, side, room, spare, gap));
        // Two pegs look and fit best when they are the same size.
        const good = found.filter((p) => p !== null);
        const half = Math.min(...good.map((p) => p.half));
        plans.set(side, good.length > 1 ? spots.spots.map((s) => shape(region, frame, s, spots.angle, side, room, spare, gap, half)).filter((p) => p !== null) : good);
        if (swap && good.length) break;
      }
      const size = (side: Swap) => Math.max(0, ...(plans.get(side) ?? []).map((p) => p.half));
      const side = size(first) && (swap || size(first) >= size(second) * 0.7) ? first : second;
      for (const peg of plans.get(side) ?? []) {
        const [x, y] = onto(frame, peg.at);
        const [males, females] = side === 'up' ? [up, down] : [down, up];
        const male = males.find((p) => turns(p.rings, x, y) > 0);
        const holed = females.filter((p) => turns(p.rings, x, y) > 0);
        if (!male || !holed.length) continue;
        male.carve.push({ peg, male: true });
        // Where bodies overlap, the hole has to go into each of them.
        for (const p of holed) p.carve.push({ peg, male: false });
        pegs.push(peg);
        if (peg.flat) frame.bend!.flats.push(peg.flat);
        sides[region] = side;
      }
    }
  }

  const all: number[] = Array.from(partOf);
  for (const patch of patches) if (patch.carve.length) carve(mesh, all, patch, wishes[patch.region].frame, gap);
  return { partOf: Int32Array.from(all), pegs, sides };
}

const areaOfAll = (rings: Ring[]) => rings.reduce((sum, r) => sum + areaOf(r), 0);

/** The parts that lie against each other where a region was cut: more than two if a later cut went through it as well. */
function joints(patches: Patch[]): [Patch[], Patch[]][] {
  const parts = (up: boolean) => [...new Set(patches.filter((p) => p.up === up).map((p) => p.part))];
  const of = (up: boolean, part: number) => patches.filter((p) => p.up === up && p.part === part);
  return parts(true).flatMap((a) => parts(false).filter((b) => a !== b).map((b): [Patch[], Patch[]] => [of(true, a), of(false, b)]));
}

/** Collects the faces of each cut, and the lines around them. */
function patchesOf(mesh: Mesh, partOf: ArrayLike<number>, wishes: PegWish[]): Patch[] {
  const { tri, twin, tag } = mesh;
  const patches: Patch[] = [];
  const patchAt = new Map<number, Patch>();
  for (let s = 0; s < mesh.triangles; s++) {
    if (tag[s] <= 0 || patchAt.has(s) || mesh.flat(s)) continue;
    const region = (tag[s] - 1) >> 1, up = tag[s] % 2 === 0;
    const patch: Patch = { region, up, part: partOf[s], triangles: [s], edge: [], rings: [], thin: [], carve: [] };
    patchAt.set(s, patch);
    for (let i = 0; i < patch.triangles.length; i++) {
      for (let k = 0; k < 3; k++) {
        const o = twin[patch.triangles[i] * 3 + k];
        if (o < 0) continue;
        const u = (o / 3) | 0;
        if (tag[u] !== tag[s] || patchAt.has(u)) continue;
        patchAt.set(u, patch);
        patch.triangles.push(u);
      }
    }
    patches.push(patch);
  }
  for (const patch of patches) {
    const next = new Map<number, number[]>();
    for (const t of patch.triangles) {
      for (let k = 0; k < 3; k++) {
        const h = t * 3 + k, o = twin[h];
        if (o >= 0 && patchAt.get((o / 3) | 0) === patch) continue;
        const list = next.get(tri[h]);
        if (list) list.push(tri[after(h)]);
        else next.set(tri[h], [tri[after(h)]]);
      }
    }
    for (const [start, ends] of next) {
      while (ends.length) {
        const way = [start];
        for (let v = ends.pop()!; v !== start; ) {
          way.push(v);
          const to = next.get(v)?.pop();
          if (to === undefined) break;
          v = to;
        }
        patch.edge.push(way);
      }
    }
    const { frame } = wishes[patch.region];
    patch.rings = patch.edge.map((way) => {
      const ring = way.map((v) => onto(frame, mesh.point(v)));
      return (patch.up ? ring.reverse() : ring).flat();
    });
    const box = boxOf(patch.rings);
    patch.thin = thinned(patch.rings, Math.max(box.r - box.l, box.t - box.b) / 220);
  }
  return patches;
}

/** Finds a place for one peg, or two where the cut is wide enough. */
function placesFor(room: (x: number, y: number) => number, above: Ring[], below: Ring[]): { spots: Spot[]; angle: number } | null {
  if (!above.length || !below.length) return null;
  const a = boxOf(above), b = boxOf(below);
  const box = { l: Math.max(a.l, b.l), b: Math.max(a.b, b.b), r: Math.min(a.r, b.r), t: Math.min(a.t, b.t) };
  if (box.l >= box.r || box.b >= box.t) return null;
  const [best, ...rest] = roomiest(room, box);
  if (!(best.r > 0)) return null;

  let x = 0, y = 0;
  for (const s of rest) {
    x += s.x / rest.length;
    y += s.y / rest.length;
  }
  const enough = Math.min(best.r * 0.6, LARGEST * 2);
  const fit = rest.filter((s) => s.r >= enough);
  // Every so many are enough to compare each with each.
  const some = fit.filter((_, i) => i % Math.ceil(fit.length / 260 || 1) === 0);
  const least = Math.min(best.r, LARGEST * 2) * 2.3;
  let pair: [Spot, Spot] | null = null, most = -Infinity;
  for (let i = 0; i < some.length; i++) {
    for (let j = 0; j < i; j++) {
      const p = some[i], q = some[j];
      const apart = Math.hypot(p.x - q.x, p.y - q.y);
      if (apart < least) continue;
      const lopsided = Math.hypot((p.x + q.x) / 2 - x, (p.y + q.y) / 2 - y);
      const score = Math.min(p.r, q.r, LARGEST * 2) + 0.3 * Math.min(apart, best.r * 4) - 0.6 * lopsided;
      if (score > most) [most, pair] = [score, [p, q]];
    }
  }
  if (pair) {
    const spots = pair.map((s) => refine(room, s, best.r * 0.08));
    return { spots, angle: Math.atan2(pair[1].y - pair[0].y, pair[1].x - pair[0].x) };
  }
  // In line with the cut where it is longer than wide, otherwise level.
  let xx = 0, yy = 0, xy = 0;
  for (const s of rest) {
    xx += (s.x - x) ** 2;
    yy += (s.y - y) ** 2;
    xy += (s.x - x) * (s.y - y);
  }
  const spread = Math.hypot((xx - yy) / 2, xy), mean = (xx + yy) / 2;
  const long = mean > 0 && Math.sqrt((mean + spread) / Math.max(mean - spread, 1e-9)) > 1.2;
  return { spots: [best], angle: long ? Math.atan2(2 * xy, xx - yy) / 2 : 0 };
}

/** The largest peg that fits at a place, or null if none would be strong enough. */
function shape(
  region: number,
  frame: Frame,
  spot: Spot,
  angle: number,
  side: 'up' | 'down',
  room: (x: number, y: number) => number,
  spare: (at: Vec3, most: number, region: number) => number,
  gap: number,
  most = LARGEST,
): Peg | null {
  const leave = wall(spot.r);
  // The peg belongs to one side and points to the other.
  const sign = side === 'up' ? -1 : 1;
  const corner = (half: number, i: number): [number, number] => {
    const [a, b] = [[-1, -1], [1, -1], [1, 1], [-1, 1]][i];
    const c = Math.cos(angle) * half, s = Math.sin(angle) * half;
    return [spot.x + a * c - b * s, spot.y + a * s + b * c];
  };
  const start = Math.min(most, spot.r * 0.5);
  for (let half = start; half >= Math.min(SMALLEST, start); half *= 0.9) {
    if (half < SMALLEST) return null;
    let fits = true;
    for (let i = 0; i < 4 && fits; i++) {
      const [ax, ay] = corner(half, i), [bx, by] = corner(half, (i + 1) % 4);
      fits = room(ax, ay) >= leave && room((ax + bx) / 2, (ay + by) / 2) >= leave;
    }
    if (!fits) continue;
    const flat = frame.bend ? levelAt(frame, spot, angle, half, room) : undefined;
    if (flat === null) continue;
    const height = flat?.height ?? 0;
    /** How high the cut lies around the peg, with its level place. */
    const rise = (x: number, y: number) => {
      const c = Math.cos(angle), s = Math.sin(angle), dx = x - spot.x, dy = y - spot.y;
      const t = Math.min(1, Math.max(0, (Math.max(Math.abs(dx * c + dy * s), Math.abs(dy * c - dx * s)) - flat!.half) / flat!.blend));
      return height + (riseOf(frame, x, y) - height) * t * t * (3 - 2 * t);
    };
    if (flat) {
      // Making a place level must not bring the cut close to the outside.
      const around = [flat.half, flat.half + flat.blend / 2].flatMap((r) => [0, 1, 2, 3].flatMap((i) => {
        const [ax, ay] = corner(r, i), [bx, by] = corner(r, (i + 1) % 4);
        return [[ax, ay], [(ax + bx) / 2, (ay + by) / 2]];
      }));
      if (!around.every(([x, y]) => spare(from(frame, x, y, rise(x, y)), leave * 0.6, region) >= leave * 0.6)) continue;
    }
    for (let deep = half * DEEP + gap + SPARE; deep >= Math.max(half * 1.25, 1.6) + gap; deep *= 0.88) {
      let free = true;
      const steps = Math.max(3, Math.ceil(deep / half) * 2);
      for (let s = 1; s <= steps && free; s++) {
        const down = (deep * s) / steps, wide = half * (1 - ((1 - TAPER) * s) / steps);
        const points = [[spot.x, spot.y]];
        for (let i = 0; i < 4; i++) {
          const [ax, ay] = corner(wide, i), [bx, by] = corner(wide, (i + 1) % 4);
          points.push([ax, ay], [(ax + bx) / 2, (ay + by) / 2]);
        }
        free = points.every(([x, y]) => spare(from(frame, x, y, height + down * sign), leave, region) >= leave);
        // A bent cut can come back towards the hole from the side.
        for (let i = 0; i < 4 && free && flat; i++) {
          const [ax, ay] = corner(wide + leave / 2, i), [bx, by] = corner(wide + leave / 2, (i + 1) % 4);
          free = [[ax, ay], [(ax + bx) / 2, (ay + by) / 2]].every(([x, y]) => sign * (rise(x, y) - height) < down);
        }
      }
      if (!free) continue;
      const square = [0, 1, 2, 3].map((i) => from(frame, ...corner(half, i), height)) as Peg['square'];
      if (sign < 0) square.reverse();
      return { ...(flat ? { flat } : {}), region, at: from(frame, spot.x, spot.y, height), way: [frame.n[0] * sign, frame.n[1] * sign, frame.n[2] * sign], half, tip: half * TAPER, deep, square };
    }
  }
  return null;
}

/** Where a bent cut can be made level for a peg, or null if there is not enough room to do that gently. */
function levelAt(frame: Frame, spot: Spot, angle: number, half: number, room: (x: number, y: number) => number): Flat | null {
  const c = Math.cos(angle), s = Math.sin(angle);
  const around = (r: number) => [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([a, b]) => [spot.x + (a * c - b * s) * r, spot.y + (a * s + b * c) * r]);
  const wide = half + LEDGE, edge = around(wide);
  const heights = [...edge, ...around(half / 2), [spot.x, spot.y]].map(([x, y]) => riseOf(frame, x, y));
  const height = heights.reduce((sum, h) => sum + h, 0) / heights.length;
  const free = Math.min(...edge.map(([x, y]) => room(x, y)));
  const step = Math.max(...heights.map((h) => Math.abs(h - height)));
  if (free < 0.25 || free < step * 0.8) return null;
  return { x: spot.x, y: spot.y, angle, half: wide, blend: Math.min(free, Math.max(0.6, step * 2)), height };
}

/** How much of the solid is left around a point: up to the surface, the faces of other cuts and other holes. */
function spaceAround(mesh: Mesh, wishes: PegWish[], patches: Patch[], pegs: Peg[], clearance: (at: Vec3, most: number) => number) {
  const triangle = new Triangle(), p = new Vector3(), q = new Vector3();
  return (at: Vec3, most: number, region: number) => {
    for (const peg of pegs) {
      // Holes taper, so a round rod around them is on the safe side.
      const along = Math.min(peg.deep, Math.max(0, (at[0] - peg.at[0]) * peg.way[0] + (at[1] - peg.at[1]) * peg.way[1] + (at[2] - peg.at[2]) * peg.way[2]));
      if (distance(at, add(peg.at, peg.way, along)) < peg.half * Math.SQRT2 + most) return 0;
    }
    const near = clearance(at, most);
    if (near < most) return near;
    for (const patch of patches) {
      if (patch.region === region) continue;
      const { frame } = wishes[patch.region];
      // Next to a steep bend it can be a good deal closer than straight above or below.
      if (Math.abs(above(frame, at)) >= most * (frame.bend ? 3 : 1)) continue;
      p.set(...at);
      for (const t of patch.triangles) {
        triangle.a.set(...mesh.point(mesh.tri[t * 3]));
        triangle.b.set(...mesh.point(mesh.tri[t * 3 + 1]));
        triangle.c.set(...mesh.point(mesh.tri[t * 3 + 2]));
        if (triangle.closestPointToPoint(p, q).distanceTo(p) < most) return 0;
      }
    }
    return most;
  };
}

/** The four corners of a peg or hole where it starts and where it ends, both anticlockwise when looking against `way`. */
export function corners(peg: Peg, male: boolean, gap: number): { mouth: Vec3[]; end: Vec3[] } {
  const slope = (peg.half - peg.tip) / peg.deep;
  // Moving a sloped side in by the gap makes the square smaller by a little more than the gap.
  const less = male ? gap * Math.hypot(1, slope) : 0;
  const deep = male ? peg.deep - gap - SPARE : peg.deep;
  const at = (half: number, down: number) =>
    peg.square.map((c): Vec3 => {
      const k = half / peg.half;
      return add([peg.at[0] + (c[0] - peg.at[0]) * k, peg.at[1] + (c[1] - peg.at[1]) * k, peg.at[2] + (c[2] - peg.at[2]) * k], peg.way, down);
    });
  return { mouth: at(peg.half - less, 0), end: at(peg.half - less - slope * deep, deep) };
}

/** Makes the face of a cut anew with openings in it, and builds the pegs and holes that start there. */
function carve(mesh: Mesh, partOf: number[], patch: Patch, frame: Frame, gap: number) {
  const tag = mesh.tag[patch.triangles[0]], shell = mesh.shell[patch.triangles[0]];
  const put = (a: number, b: number, c: number) => {
    mesh.addTriangle(a, b, c, -1, tag, shell);
    partOf.push(patch.part);
  };
  // Seen from outside the part, which for one of the two sides means from behind the plane.
  const flat = (p: Vec3): [number, number] => {
    const [x, y] = onto(frame, p);
    return patch.up ? [-x, y] : [x, y];
  };
  const loops = patch.edge.map((way) => [...way]);
  for (const { peg, male } of patch.carve) {
    const { mouth, end } = corners(peg, male, gap);
    // Anticlockwise seen from outside: a peg points out of its part, a hole into it.
    if (!male) {
      mouth.reverse();
      end.reverse();
    }
    const m = mouth.map((p) => mesh.addVertex(p)), e = end.map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      put(m[i], m[j], e[j]);
      put(m[i], e[j], e[i]);
    }
    put(e[0], e[1], e[2]);
    put(e[0], e[2], e[3]);
    loops.push([...m].reverse());
  }
  const rings = loops.map((way) => way.flatMap((v) => flat(mesh.point(v))));
  const vertex = loops.flat();
  for (const t of patch.triangles) partOf[t] = -1;
  if (frame.bend) {
    // Both sides get the same points, so that they lie flush on each other.
    const inner = innerPoints(patch.rings, frame.bend.flats).flatMap((v, i, all) => (i % 2 ? [] : [[v, all[i + 1]]]));
    const free = inner.filter(([x, y]) => patch.carve.every(({ peg }) => {
      const c = Math.cos(peg.flat!.angle), s = Math.sin(peg.flat!.angle), dx = x - peg.flat!.x, dy = y - peg.flat!.y;
      return Math.max(Math.abs(dx * c + dy * s), Math.abs(dy * c - dx * s)) > peg.half + LEDGE / 2;
    }));
    vertex.push(...free.map(([x, y]) => mesh.addVertex(from(frame, x, y, riseOf(frame, x, y)))));
    const made = drape(rings, free.flatMap(([x, y]) => [patch.up ? -x : x, y]));
    for (let i = 0; i < made.length; i += 3) put(vertex[made[i]], vertex[made[i + 1]], vertex[made[i + 2]]);
    return;
  }
  const made = fill(rings);
  for (let i = 0; i < made.length; i += 3) put(vertex[made[i]], vertex[made[i + 1]], vertex[made[i + 2]]);
}
