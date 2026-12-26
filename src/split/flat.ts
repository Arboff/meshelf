import earcut from 'earcut';
import type { Vec3 } from '../../shared/types.ts';
import type { Bend } from './bend.ts';

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const add = (a: Vec3, b: Vec3, by = 1): Vec3 => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
export const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** Which points a matrix moves to where; the matrix is a list the way three.js keeps it. */
export const moved = (m: ArrayLike<number>, [x, y, z]: Vec3): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];
export const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A plane with two directions in it. Seen from the side that `n` points to, `v` is a quarter turn left of `u`. */
export interface Frame {
  at: Vec3;
  n: Vec3;
  u: Vec3;
  v: Vec3;
  /** Set for a cut that is not flat: it lies above or below the plane. */
  bend?: Bend;
}
/** How far above its plane a cut lies at x, y. */
export const riseOf = (f: Frame, x: number, y: number) => f.bend?.at(x, y) ?? 0;
/** How far a point is above a cut, measured across its plane. */
export const above = (f: Frame, p: Vec3) => dot(f.n, add(p, f.at, -1)) - (f.bend ? f.bend.at(...onto(f, p)) : 0);

/** Half the width of a closed line around a point, about. */
export const wideOf = (at: Vec3, line: Vec3[]) => line.reduce((sum, p) => sum + distance(p, at) / line.length, 0);

/** Whether two cuts are at the same place on a limb, going by their middles and how wide they are. */
export const sameSpot = (a: Vec3, b: Vec3, wide: number) => distance(a, b) < wide * 1.2;

export function frameOf(at: Vec3, normal: Vec3): Frame {
  const n = unit(normal);
  // The first direction is level, or along x for a level plane, so that pegs line up with the part.
  const u = Math.abs(n[2]) < 0.999 ? unit([-n[1], n[0], 0]) : unit([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]);
  return { at, n, u, v: cross(n, u) };
}
export const onto = (f: Frame, p: Vec3): [number, number] => {
  const d: Vec3 = [p[0] - f.at[0], p[1] - f.at[1], p[2] - f.at[2]];
  return [dot(d, f.u), dot(d, f.v)];
};
/** The point at x, y in the plane, and a distance away from it. */
export const from = (f: Frame, x: number, y: number, away = 0): Vec3 => [
  f.at[0] + f.u[0] * x + f.v[0] * y + f.n[0] * away,
  f.at[1] + f.u[1] * x + f.v[1] * y + f.n[1] * away,
  f.at[2] + f.u[2] * x + f.v[2] * y + f.n[2] * away,
];

/** A closed line through x0, y0, x1, y1 and so on. Solid is on its left, so holes run the other way round. */
export type Ring = number[];

export function areaOf(ring: Ring) {
  let twice = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) twice += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
  return twice / 2;
}

/** How many times the rings go round a point; more than 0 is inside. */
export function turns(rings: Ring[], x: number, y: number) {
  let count = 0;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const ay = ring[j + 1], by = ring[i + 1];
      if (ay <= y === by <= y) continue;
      const side = (ring[i] - ring[j]) * (y - ay) - (x - ring[j]) * (by - ay);
      if (by > ay ? side > 0 : side < 0) count += by > ay ? 1 : -1;
    }
  }
  return count;
}

/** Distance to the nearest line, negative outside. */
export function depthIn(rings: Ring[], x: number, y: number) {
  let nearest = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const dx = ring[i] - ring[j], dy = ring[i + 1] - ring[j + 1];
      const px = x - ring[j], py = y - ring[j + 1];
      const long = dx * dx + dy * dy;
      const t = long > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / long)) : 0;
      const ex = px - dx * t, ey = py - dy * t;
      nearest = Math.min(nearest, ex * ex + ey * ey);
    }
  }
  return Math.sqrt(nearest) * (turns(rings, x, y) > 0 ? 1 : -1);
}

export function boxOf(rings: Ring[]) {
  const box = { l: Infinity, b: Infinity, r: -Infinity, t: -Infinity };
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 2) {
      box.l = Math.min(box.l, ring[i]);
      box.r = Math.max(box.r, ring[i]);
      box.b = Math.min(box.b, ring[i + 1]);
      box.t = Math.max(box.t, ring[i + 1]);
    }
  }
  return box;
}

/** The same outline with fewer points: near ones are left out, which is plenty for finding room in it. */
export function thinned(rings: Ring[], step: number): Ring[] {
  const out: Ring[] = [];
  for (const ring of rings) {
    const kept: Ring = [];
    for (let i = 0; i < ring.length; i += 2) {
      const n = kept.length;
      if (!n || Math.hypot(ring[i] - kept[n - 2], ring[i + 1] - kept[n - 1]) >= step) kept.push(ring[i], ring[i + 1]);
    }
    if (kept.length >= 6) out.push(kept);
  }
  return out;
}

/**
 * Covers an outline with triangles. The numbers returned count the points of all rings in order.
 * The edge of the result is exactly the rings, with every one of their points, whatever they look like:
 * a face made from it always closes the solid it belongs to.
 */
export function fill(rings: Ring[]): number[] {
  const start: number[] = [];
  let total = 0;
  for (const ring of rings) {
    start.push(total);
    total += ring.length / 2;
  }
  const areas = rings.map(areaOf);
  const holes = new Map<number, number[]>(rings.flatMap((_, i) => (areas[i] > 0 ? [[i, []]] : [])));
  const alone: number[] = [];
  rings.forEach((ring, i) => {
    if (areas[i] > 0) return;
    let around = -1;
    for (const j of holes.keys()) {
      if ((around < 0 || areas[j] < areas[around]) && areas[j] >= -areas[i] && mostlyIn(ring, rings[j])) around = j;
    }
    if (around < 0) alone.push(i);
    else holes.get(around)!.push(i);
  });

  const triangles: number[] = [];
  const cover = (outer: number, inner: number[], turn: boolean) => {
    const order = [outer, ...inner];
    const points: number[] = [], number: number[] = [], cuts: number[] = [];
    for (const i of order) {
      if (points.length) cuts.push(points.length / 2);
      for (let k = 0; k < rings[i].length; k += 2) {
        points.push(rings[i][k], rings[i][k + 1]);
        number.push(start[i] + k / 2);
      }
    }
    const found = earcut(points, cuts);
    let twice = 0;
    for (let k = 0; k < found.length; k += 3) {
      const a = found[k] * 2, b = found[k + 1] * 2, c = found[k + 2] * 2;
      twice += (points[b] - points[a]) * (points[c + 1] - points[a + 1]) - (points[c] - points[a]) * (points[b + 1] - points[a + 1]);
    }
    const flip = twice < 0 !== turn;
    for (let k = 0; k < found.length; k += 3) {
      triangles.push(number[found[k]], number[found[k + (flip ? 2 : 1)]], number[found[k + (flip ? 1 : 2)]]);
    }
  };
  for (const [outer, inner] of holes) cover(outer, inner, false);
  for (const i of alone) cover(i, [], true);
  return closed(triangles, start, total);
}

function mostlyIn(ring: Ring, other: Ring) {
  let inside = 0, tried = 0;
  const step = Math.max(2, Math.floor(ring.length / 2 / 9) * 2);
  for (let i = 0; i < ring.length; i += step, tried++) if (turns([other], ring[i], ring[i + 1]) > 0) inside++;
  return inside * 2 > tried;
}

/** Puts back the points that were left out because they are in line with their neighbours, and closes what is left. */
function closed(triangles: number[], start: number[], total: number): number[] {
  const next = new Int32Array(total);
  for (let r = 0; r < start.length; r++) {
    const end = r + 1 < start.length ? start[r + 1] : total;
    for (let i = start[r]; i < end; i++) next[i] = i + 1 < end ? i + 1 : start[r];
  }
  // For each pair of points, how much more often the triangles run from the lower to the higher than they should.
  const extra = new Map<number, number>();
  const count = (a: number, b: number, by: number) => {
    const key = a < b ? a * total + b : b * total + a;
    const now = (extra.get(key) ?? 0) + (a < b ? by : -by);
    if (now) extra.set(key, now);
    else extra.delete(key);
  };
  const excess = (a: number, b: number) => (a < b ? (extra.get(a * total + b) ?? 0) : -(extra.get(b * total + a) ?? 0));
  for (let i = 0; i < triangles.length; i += 3) {
    for (let k = 0; k < 3; k++) count(triangles[i + k], triangles[i + ((k + 1) % 3)], 1);
  }
  for (let i = 0; i < total; i++) count(i, next[i], -1);
  if (!extra.size) return triangles;

  const out: number[] = [];
  const work = triangles;
  while (work.length) {
    const c = work.pop()!, b = work.pop()!, a = work.pop()!;
    let split = false;
    for (const [p, q, r] of [[a, b, c], [b, c, a], [c, a, b]]) {
      if (excess(p, q) <= 0) continue;
      const way = [p];
      while (way.at(-1) !== q && way.length <= total && excess(way.at(-1)!, next[way.at(-1)!]) < 0) way.push(next[way.at(-1)!]);
      if (way.at(-1) !== q || way.length < 3) continue;
      count(p, q, -1);
      for (let i = 1; i < way.length; i++) {
        count(way[i - 1], way[i], 1);
        work.push(way[i - 1], way[i], r);
      }
      split = true;
      break;
    }
    if (!split) out.push(a, b, c);
  }
  // Whatever is still missing forms closed lines, however thin: a fan closes each of them.
  const missing = new Map<number, number[]>();
  for (const [key, by] of extra) {
    const a = Math.floor(key / total), b = key % total;
    const [p, q] = by < 0 ? [a, b] : [b, a];
    for (let i = 0; i < Math.abs(by); i++) missing.set(p, [...(missing.get(p) ?? []), q]);
  }
  for (const [first, ends] of missing) {
    while (ends.length) {
      let at = ends.pop()!;
      while (at !== first) {
        const to = missing.get(at)?.pop();
        if (to === undefined) break;
        if (to !== first) out.push(first, at, to);
        at = to;
      }
    }
  }
  return out;
}

export interface Spot {
  x: number;
  y: number;
  /** How far the nearest edge is. */
  r: number;
}

/** The places with the most room around them, best first, on a grid that is refined around each. */
export function roomiest(room: (x: number, y: number) => number, box: { l: number; b: number; r: number; t: number }, grid = 26): Spot[] {
  const wide = box.r - box.l, tall = box.t - box.b;
  const cell = Math.max(wide, tall) / grid;
  const spots: Spot[] = [];
  const nx = Math.max(3, Math.round(wide / cell)), ny = Math.max(3, Math.round(tall / cell));
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const x = box.l + ((i + 0.5) / nx) * wide, y = box.b + ((j + 0.5) / ny) * tall;
      spots.push({ x, y, r: room(x, y) });
    }
  }
  spots.sort((a, b) => b.r - a.r);
  const best = spots.slice(0, 5).map((s) => refine(room, s, cell));
  const top = best.reduce((a, b) => (b.r > a.r ? b : a));
  return [top, ...spots.filter((s) => s.r > 0)];
}

export function refine(room: (x: number, y: number) => number, spot: Spot, reach: number): Spot {
  let best = spot;
  for (let step = reach; step > reach * 0.02; ) {
    let better = best;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) {
      const x = best.x + dx * step, y = best.y + dy * step, r = room(x, y);
      if (r > better.r) better = { x, y, r };
    }
    if (better === best) step /= 2;
    best = better;
  }
  return best;
}
