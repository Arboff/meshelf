import { areaOf, boxOf, depthIn, fill, type Ring } from './flat.ts';

/** A square place in a bent cut that is level, so that a peg can stand on it. */
export interface Flat {
  x: number;
  y: number;
  /** Direction of its sides, half its width, and the width around it over which it joins the rest. */
  angle: number;
  half: number;
  blend: number;
  height: number;
}

/**
 * A cut that is not flat. It goes exactly through a closed line on the model, and lies above or below its
 * plane by one height at each place. So it never folds over itself, and the parts always slide apart.
 */
export class Bend {
  readonly ring: Ring;
  private rise: ArrayLike<number>;
  private slope: ArrayLike<number>;
  /** How far inside and outside the line the slope at the line goes on. */
  private inner: number;
  private outer: number;
  readonly low: number;
  readonly high: number;
  flats: Flat[] = [];

  /**
   * `ring` runs anticlockwise in the plane, with the height of each of its points. `slope` is how much the cut rises
   * outwards there, which makes it leave the model straight through the surface.
   */
  constructor(ring: Ring, rise: ArrayLike<number>, slope: ArrayLike<number>) {
    this.ring = ring;
    this.rise = rise;
    this.slope = slope;
    const radius = Math.sqrt(Math.abs(areaOf(ring)) / Math.PI);
    this.inner = radius * 0.2;
    this.outer = radius * 0.6;
    const steep = Math.max(...Array.from(slope, Math.abs));
    this.low = Math.min(...Array.from(rise)) - steep * this.outer;
    this.high = Math.max(...Array.from(rise)) + steep * this.outer;
  }

  /** The same line for another run, without places for pegs yet. */
  again() {
    return new Bend(this.ring, this.rise, this.slope);
  }

  /** How far above the plane it lies at a place in the plane. */
  at(x: number, y: number): number {
    const { ring, rise, slope } = this;
    const count = ring.length / 2;
    let weight = 0, height = 0, lean = 0, nearest = Infinity, round = 0;
    // An average over the whole line in which near parts count far more, worked out exactly for each piece of it.
    for (let i = 0, j = count - 1; i < count; j = i++) {
      const ax = ring[j * 2], ay = ring[j * 2 + 1], bx = ring[i * 2], by = ring[i * 2 + 1];
      const dx = bx - ax, dy = by - ay, long = Math.sqrt(dx * dx + dy * dy);
      if (long < 1e-12) continue;
      const px = x - ax, py = y - ay;
      const along = (px * dx + py * dy) / long, side = (px * dy - py * dx) / long;
      const off = Math.max(side * side, long * long * 1e-8);
      const s = -along, e = long - along;
      const rs = Math.sqrt(off + s * s), re = Math.sqrt(off + e * e);
      const w = (e / re - s / rs) / off, m = 1 / rs - 1 / re;
      const up = (rise[i] - rise[j]) / long, more = (slope[i] - slope[j]) / long;
      weight += w;
      height += (rise[j] + along * up) * w + up * m;
      lean += (slope[j] + along * more) * w + more * m;
      const t = Math.min(long, Math.max(0, along));
      const ex = px - (dx / long) * t, ey = py - (dy / long) * t;
      nearest = Math.min(nearest, ex * ex + ey * ey);
      if (ay <= y !== by <= y) {
        const c = dx * py - px * dy;
        if (by > ay ? c > 0 : c < 0) round += by > ay ? 1 : -1;
      }
    }
    const away = Math.sqrt(nearest);
    const reach = round > 0 ? -away * Math.exp(-away / this.inner) : this.outer * (1 - Math.exp(-away / this.outer));
    let z = height / weight + (lean / weight) * reach;
    for (const f of this.flats) {
      const k = nearness(f, x, y);
      if (k) z += (f.height - z) * k;
    }
    return z;
  }
}

/** 1 on a level place, 0 away from it, and in between next to it. */
function nearness({ x: fx, y: fy, angle, half, blend }: Flat, x: number, y: number) {
  const c = Math.cos(angle), s = Math.sin(angle), dx = x - fx, dy = y - fy;
  const away = Math.max(Math.abs(dx * c + dy * s), Math.abs(dy * c - dx * s)) - half;
  if (away <= 0) return 1;
  if (away >= blend) return 0;
  const t = 1 - away / blend;
  return t * t * (3 - 2 * t);
}

/** Points spread inside an outline, x and y in turns, so that a face through them can follow a bend. */
export function innerPoints(rings: Ring[], flats: Flat[]): number[] {
  const area = rings.reduce((sum, r) => sum + areaOf(r), 0);
  if (!(area > 0)) return [];
  const step = Math.sqrt(area / Math.PI) / 11;
  const box = boxOf(rings);
  const points: number[] = [];
  const put = (x: number, y: number, room: number) => {
    if (depthIn(rings, x, y) > room) points.push(x, y);
  };
  // The edges of level places first: everything within them has to stay level.
  for (const { x, y, angle, half } of flats) {
    const c = Math.cos(angle), s = Math.sin(angle), n = Math.max(2, Math.ceil((half * 2) / step));
    for (let i = 0; i < n * 4; i++) {
      const k = ((i % n) / n) * 2 - 1;
      const [a, b] = [[k, -1], [1, k], [-k, 1], [-1, -k]][Math.floor(i / n)].map((v) => v * half * 1.0001);
      put(x + a * c - b * s, y + a * s + b * c, step * 0.02);
    }
  }
  const rows = Math.ceil((box.t - box.b) / (step * 0.866)), columns = Math.ceil((box.r - box.l) / step) + 1;
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= columns; i++) {
      // Slightly uneven, because points on one circle can be joined in more than one way.
      const x = box.l + (i + (j % 2) / 2 + 0.03 * Math.sin(i * 7.1 + j * 3.3)) * step;
      const y = box.b + (j * 0.866 + 0.03 * Math.sin(i * 2.7 + j * 5.9)) * step;
      if (flats.every((f) => nearness({ ...f, blend: step * 0.35 }, x, y) === 0)) put(x, y, step * 0.45);
    }
  }
  return points;
}

const next = (h: number) => (h % 3 === 2 ? h - 2 : h + 1);

/** Covers an outline with triangles as `fill` does, but also through points inside it. Those are numbered after all rings. */
export function drape(rings: Ring[], inner: number[]): number[] {
  const tri = fill(rings);
  if (!tri.length) return tri;
  const xy = [...rings.flat(), ...inner];
  const total = xy.length / 2, first = total - inner.length / 2;
  // Edges of the outline have no neighbour, so they are never touched.
  const twin = new Array<number>(tri.length).fill(-1);
  const waiting = new Map<number, number>();
  for (let h = 0; h < tri.length; h++) {
    const a = tri[h], b = tri[next(h)], other = waiting.get(b * total + a);
    if (other !== undefined && twin[other] < 0) {
      twin[h] = other;
      twin[other] = h;
      waiting.delete(b * total + a);
    } else waiting.set(a * total + b, h);
  }
  const side = (a: number, b: number, c: number) =>
    (xy[b * 2] - xy[a * 2]) * (xy[c * 2 + 1] - xy[a * 2 + 1]) - (xy[c * 2] - xy[a * 2]) * (xy[b * 2 + 1] - xy[a * 2 + 1]);
  const pair = (h: number, o: number) => {
    twin[h] = o;
    if (o >= 0) twin[o] = h;
  };
  const box = boxOf(rings);
  const least = Math.max(box.r - box.l, box.t - box.b) ** 2 * 1e-10;

  /** Turns the edge between two triangles if they are better shaped that way. */
  const better = (h: number) => {
    const o = twin[h];
    if (o < 0) return false;
    const a = tri[h], b = tri[next(h)], c = tri[next(next(h))], d = tri[next(next(o))];
    if (c === d || !(side(a, d, c) > least) || !(side(d, b, c) > least)) return false;
    const ax = xy[a * 2] - xy[d * 2], ay = xy[a * 2 + 1] - xy[d * 2 + 1];
    const bx = xy[b * 2] - xy[d * 2], by = xy[b * 2 + 1] - xy[d * 2 + 1];
    const cx = xy[c * 2] - xy[d * 2], cy = xy[c * 2 + 1] - xy[d * 2 + 1];
    const aa = ax * ax + ay * ay, bb = bx * bx + by * by, cc = cx * cx + cy * cy;
    const inside = aa * (bx * cy - cx * by) - bb * (ax * cy - cx * ay) + cc * (ax * by - bx * ay);
    if (!(inside > least * Math.max(aa, bb, cc))) return false;
    const h1 = next(h), o1 = next(o), p = twin[o1], q = twin[h1];
    tri[h1] = d;
    tri[o] = b;
    tri[o1] = c;
    pair(h, p);
    pair(o, q);
    pair(h1, o1);
    return true;
  };
  const tidy = (edges: number[]) => {
    for (let left = 60 * edges.length + 400; edges.length && left; left--) {
      const h = edges.pop()!, o = twin[h];
      if (better(h)) edges.push(h, o, next(next(h)), next(next(o)));
    }
  };

  let at = 0;
  for (let p = first; p < total; p++) {
    const within = (t: number) => {
      for (let k = 0; k < 3; k++) if (side(tri[t + k], tri[next(t + k)], p) <= least) return k;
      return -1;
    };
    // Walks towards the point, and looks everywhere if that ends at an edge.
    let found = -1;
    for (let steps = 0; steps < 200; steps++) {
      const k = within(at);
      if (k < 0) {
        found = at;
        break;
      }
      const o = side(tri[at + k], tri[next(at + k)], p) < 0 ? twin[at + k] : -1;
      if (o < 0) break;
      at = o - (o % 3);
    }
    for (let t = 0; found < 0 && t < tri.length; t += 3) if (within(t) < 0) found = t;
    if (found < 0) continue;
    const [a, b, c] = [tri[found], tri[found + 1], tri[found + 2]];
    const [, bc, ca] = [twin[found], twin[found + 1], twin[found + 2]];
    const u = tri.length, v = u + 3;
    tri[found + 2] = p;
    tri.push(b, c, p, c, a, p);
    twin.push(-1, -1, -1, -1, -1, -1);
    pair(u, bc);
    pair(v, ca);
    pair(found + 1, u + 2);
    pair(u + 1, v + 2);
    pair(v + 1, found + 2);
    at = found;
    tidy([found, u, v]);
  }
  tidy(tri.map((_, h) => h).filter((h) => twin[h] > h));
  return tri;
}
