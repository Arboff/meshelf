import type { Vec3 } from '../../shared/types.ts';
import type { Bodies } from './bodies.ts';
import type { Blade } from './cut.ts';
import { add, areaOf, boxOf, cross, depthIn, distance, dot, frameOf, from, onto, roomiest, unit } from './flat.ts';
import { after, type Mesh, type Solid } from './Mesh.ts';

/** What a seam should run along: creases, or the crests of edges when the line was drawn on one. */
type Liking = 'crease' | 'crest';

/** A cut along a line that was found, and how much of that line shows: near 0 all in a crease, 1 all in plain sight. */
export interface Hidden {
  blade: Blade;
  shows: number;
}

/** A flat line around the model, and how far along it each corner near it is, from 0 to 1. */
interface Band {
  long: number;
  reach: number;
  /** The corners within reach. */
  near: number[];
  has(v: number): boolean;
}

/** Sizes as a share of the whole model: the longest edge to walk along, and how wide a crease looks. */
const EDGE = 0.012;
const CREASE = 0.01;
/** How far a hidden line may be from a flat one, as shares of the way around. */
export const REACH = [0.4, 0.17];
/** How many triangles may be added to make long edges short. */
const MORE = 60_000;

/** Finds lines on the surface that hide well: they keep to creases, and go around where it is smooth. */
export class SeamFinder {
  private bodies: Bodies;
  private size: number;
  /** The model with its long triangles divided, so that there are corners to walk along everywhere. */
  private mesh: Mesh;
  private read: number;
  /** For triangles of the file that were divided, all their pieces. */
  private pieces = new Map<number, number[]>();
  /** The corners next to each corner: those of corner v are at start[v] to start[v + 1], with the edge that leads there. */
  private start: Int32Array;
  private to: Int32Array;
  private edge: Int32Array;
  /** How the surface bends around each corner, as a symmetric matrix of six numbers. */
  private bends: Float32Array;
  private ways: Float32Array;
  /** Shortest ways found in the current search. A corner counts only when it has the number of this search. */
  private cost: Float64Array;
  private back: Int32Array;
  private seen: Int32Array;
  private search = 0;
  /** For the corners of the newest band: which band that was, how far along its line, and how far away from it. */
  private member: Int32Array;
  private along: Float64Array;
  private away: Float64Array;
  private bands = 0;

  constructor(solid: Solid, bodies: Bodies) {
    this.bodies = bodies;
    this.size = solid.size;
    this.read = solid.mesh.triangles;
    const mesh = (this.mesh = solid.mesh.copy());
    const work: number[] = [];
    for (let step = this.size * EDGE; ; step *= 1.5) {
      // Large flat models get longer edges, so that this stays quick.
      let more = 0;
      for (let t = 0; t < mesh.triangles; t++) {
        const long = mesh.flat(t) ? 0 : mesh.longest(t)[1] / (step * step);
        if (long > 1) more += long * 0.7;
      }
      if (more > MORE) continue;
      for (let t = 0; t < mesh.triangles; t++) if (!mesh.flat(t) && mesh.longest(t)[1] > step * step) work.push(t);
      while (work.length) {
        const t = work.pop()!, [h, long] = mesh.longest(t);
        if (long <= step * step) continue;
        const o = mesh.twin[h];
        work.push(t, ...mesh.halve(h));
        if (o >= 0) work.push((o / 3) | 0);
      }
      break;
    }
    for (let t = this.read; t < mesh.triangles; t++) {
      const o = mesh.origin[t], list = this.pieces.get(o);
      if (list) list.push(t);
      else this.pieces.set(o, [o, t]);
    }

    const { tri, twin, xyz, vertices } = mesh, corners = mesh.triangles * 3;
    const start = (this.start = new Int32Array(vertices + 1));
    for (let h = 0; h < corners; h++) {
      start[tri[h] + 1]++;
      if (twin[h] < 0) start[tri[after(h)] + 1]++;
    }
    for (let v = 0; v < vertices; v++) start[v + 1] += start[v];
    const at = start.slice(0, vertices);
    this.to = new Int32Array(start[vertices]);
    this.edge = new Int32Array(start[vertices]);
    const put = (a: number, b: number, h: number) => {
      this.to[at[a]] = b;
      this.edge[at[a]++] = h;
    };
    for (let h = 0; h < corners; h++) {
      put(tri[h], tri[after(h)], h);
      if (twin[h] < 0) put(tri[after(h)], tri[h], h);
    }

    // Each edge bends the surface across itself, by the angle between its two sides.
    const faces = new Float32Array(corners);
    let bends = new Float32Array(vertices * 7), total = 0, count = 0;
    this.ways = new Float32Array(vertices * 3);
    for (let t = 0; t < mesh.triangles; t++) {
      const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
      const ux = xyz[b] - xyz[a], uy = xyz[b + 1] - xyz[a + 1], uz = xyz[b + 2] - xyz[a + 2];
      const vx = xyz[c] - xyz[a], vy = xyz[c + 1] - xyz[a + 1], vz = xyz[c + 2] - xyz[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const long = Math.sqrt(nx * nx + ny * ny + nz * nz);
      for (const v of [a, b, c]) {
        this.ways[v] += nx;
        this.ways[v + 1] += ny;
        this.ways[v + 2] += nz;
        bends[(v / 3) * 7 + 6] += long / 6;
      }
      if (long > 0) {
        faces[t * 3] = nx / long;
        faces[t * 3 + 1] = ny / long;
        faces[t * 3 + 2] = nz / long;
      }
    }
    for (let v = 0; v < vertices * 3; v += 3) {
      const l = Math.hypot(this.ways[v], this.ways[v + 1], this.ways[v + 2]) || 1;
      for (let k = 0; k < 3; k++) this.ways[v + k] /= l;
    }
    for (let h = 0; h < corners; h++) {
      const o = twin[h];
      if (o < h) continue;
      const p = ((h / 3) | 0) * 3, q = ((o / 3) | 0) * 3, a = tri[h], b = tri[after(h)];
      const ex = xyz[b * 3] - xyz[a * 3], ey = xyz[b * 3 + 1] - xyz[a * 3 + 1], ez = xyz[b * 3 + 2] - xyz[a * 3 + 2];
      const long = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (!(long > 0)) continue;
      total += long;
      count++;
      const cx = faces[p + 1] * faces[q + 2] - faces[p + 2] * faces[q + 1];
      const cy = faces[p + 2] * faces[q] - faces[p] * faces[q + 2];
      const cz = faces[p] * faces[q + 1] - faces[p + 1] * faces[q];
      const turn = Math.atan2((cx * ex + cy * ey + cz * ez) / long, faces[p] * faces[q] + faces[p + 1] * faces[q + 1] + faces[p + 2] * faces[q + 2]);
      const by = turn / long / 2;
      for (const v of [a * 7, b * 7]) {
        bends[v] += ex * ex * by;
        bends[v + 1] += ey * ey * by;
        bends[v + 2] += ez * ez * by;
        bends[v + 3] += ex * ey * by;
        bends[v + 4] += ey * ez * by;
        bends[v + 5] += ez * ex * by;
      }
    }
    // A fine mesh is looked at over a wider area, or every small bump would count as a crease.
    const rounds = Math.min(24, Math.round(((this.size * CREASE) / (total / Math.max(1, count))) ** 2 * 0.7));
    let next = new Float32Array(bends.length);
    for (let i = 0; i < rounds; i++) {
      for (let v = 0; v < vertices; v++) {
        const s = start[v], e = start[v + 1], n = v * 7, by = 1 / (e - s + 1);
        let a = bends[n], b = bends[n + 1], c = bends[n + 2], d = bends[n + 3], f = bends[n + 4], g = bends[n + 5], w = bends[n + 6];
        for (let k = s; k < e; k++) {
          const m = this.to[k] * 7;
          a += bends[m];
          b += bends[m + 1];
          c += bends[m + 2];
          d += bends[m + 3];
          f += bends[m + 4];
          g += bends[m + 5];
          w += bends[m + 6];
        }
        next[n] = a * by;
        next[n + 1] = b * by;
        next[n + 2] = c * by;
        next[n + 3] = d * by;
        next[n + 4] = f * by;
        next[n + 5] = g * by;
        next[n + 6] = w * by;
      }
      [bends, next] = [next, bends];
    }
    this.bends = bends;
    this.cost = new Float64Array(vertices);
    this.back = new Int32Array(vertices);
    this.seen = new Int32Array(vertices);
    this.member = new Int32Array(vertices);
    this.along = new Float64Array(vertices);
    this.away = new Float64Array(vertices);
  }

  /** How much the surface bends across the way from one corner to a neighbour: above 0 on a crest, below 0 in a crease. */
  private bendAlong(a: number, b: number, long: number) {
    const { bends, mesh: { xyz } } = this;
    const x = (xyz[b * 3] - xyz[a * 3]) / long, y = (xyz[b * 3 + 1] - xyz[a * 3 + 1]) / long, z = (xyz[b * 3 + 2] - xyz[a * 3 + 2]) / long;
    const p = a * 7, q = b * 7, w = bends[p + 6] + bends[q + 6];
    if (!(w > 0)) return 0;
    const straight = x * x * (bends[p] + bends[q]) + y * y * (bends[p + 1] + bends[q + 1]) + z * z * (bends[p + 2] + bends[q + 2]);
    const mixed = x * y * (bends[p + 3] + bends[q + 3]) + y * z * (bends[p + 4] + bends[q + 4]) + z * x * (bends[p + 5] + bends[q + 5]);
    return ((straight + 2 * mixed) / w) * this.size * CREASE;
  }

  private step(a: number, b: number) {
    const { xyz } = this.mesh;
    return Math.sqrt((xyz[a * 3] - xyz[b * 3]) ** 2 + (xyz[a * 3 + 1] - xyz[b * 3 + 1]) ** 2 + (xyz[a * 3 + 2] - xyz[b * 3 + 2]) ** 2);
  }

  /** The length of a step, made shorter where it hides well. */
  private price(a: number, b: number, liking: Liking) {
    const long = this.step(a, b);
    if (!(long > 0)) return 0;
    const bend = this.bendAlong(a, b, long);
    const crease = Math.min(1, Math.max(0, -bend)), crest = Math.min(1, Math.max(0, bend - 0.2));
    const good = liking === 'crest' ? crest + crease * 0.3 : crease + crest * 0.15;
    return long / (1 + 14 * good);
  }

  /** The cheapest way from one corner to another, or null. `weight` makes a corner dearer, or closes it with Infinity. */
  private route(source: number, target: number, liking: Liking, weight: (v: number) => number, open?: (a: number, b: number) => boolean): number[] | null {
    const { cost, back, seen, start, to } = this;
    const search = ++this.search;
    const heap: number[] = [], keys: number[] = [];
    const push = (v: number, key: number) => {
      let i = heap.length;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (keys[p] <= key) break;
        heap[i] = heap[p];
        keys[i] = keys[p];
        i = p;
      }
      heap[i] = v;
      keys[i] = key;
    };
    const pop = () => {
      const top = heap[0], v = heap.pop()!, key = keys.pop()!;
      if (heap.length) {
        let i = 0;
        for (;;) {
          let c = i * 2 + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && keys[c + 1] < keys[c]) c++;
          if (keys[c] >= key) break;
          heap[i] = heap[c];
          keys[i] = keys[c];
          i = c;
        }
        heap[i] = v;
        keys[i] = key;
      }
      return top;
    };
    seen[source] = search;
    cost[source] = 0;
    back[source] = -1;
    push(source, 0);
    while (heap.length) {
      const key = keys[0], v = pop();
      if (key > cost[v]) continue;
      if (v === target) {
        const way = [v];
        for (let u = back[v]; u >= 0; u = back[u]) way.push(u);
        return way.reverse();
      }
      for (let k = start[v]; k < start[v + 1]; k++) {
        const u = to[k];
        if (open && !open(v, u)) continue;
        const w = u === target ? 1 : weight(u);
        if (w === Infinity) continue;
        const sum = key + this.price(v, u, liking) * w;
        if (seen[u] === search && cost[u] <= sum) continue;
        seen[u] = search;
        cost[u] = sum;
        back[u] = v;
        push(u, sum);
      }
    }
    return null;
  }

  /** The corner nearest to a place on the surface. */
  private corner(at: Vec3): number {
    const face = this.bodies.touch(at)?.triangle ?? 0;
    let best = 0, least = Infinity;
    for (const t of this.pieces.get(face) ?? [face]) {
      for (let k = 0; k < 3; k++) {
        const v = this.mesh.tri[t * 3 + k], d = distance(this.mesh.point(v), at);
        if (d < least) [least, best] = [d, v];
      }
    }
    return best;
  }

  private wayOf = (v: number): Vec3 => [this.ways[v * 3], this.ways[v * 3 + 1], this.ways[v * 3 + 2]];

  // --- Lines that were drawn -----------------------------------------------------------

  /** Pulls a drawn line into the crease next to it. `reach` is how far off it may have been drawn, in millimetres. */
  private follow(line: Vec3[], reach: number, liking: Liking): number[] | null {
    // More points than this do not say more about where it was drawn.
    const points: Vec3[] = [];
    for (const p of line) if (!points.length || distance(points.at(-1)!, p) > reach * 0.25) points.push(p);
    if (points.length > 1) points.push(line.at(-1)!);
    const corners = points.map((p) => this.corner(p)), last = corners.at(-1)!;
    if (corners[0] === last) return null;
    const ways = corners.map(this.wayOf);
    const { xyz } = this.mesh;
    const far = new Map<number, number>();
    const weight = (v: number) => {
      let w = far.get(v);
      if (w !== undefined) return w;
      const x = xyz[v * 3], y = xyz[v * 3 + 1], z = xyz[v * 3 + 2];
      let least = Infinity, near = 0;
      for (let i = 0; i < points.length; i++) {
        const a = points[Math.max(0, i - 1)], b = points[i];
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = dx * dx + dy * dy + dz * dz;
        const t = l > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / l)) : 0;
        const d = (x - a[0] - dx * t) ** 2 + (y - a[1] - dy * t) ** 2 + (z - a[2] - dz * t) ** 2;
        if (d < least) [least, near] = [d, i];
      }
      const away = Math.sqrt(least) / reach;
      // The other side of something thin is close by as well.
      w = away > 1.6 || dot(this.wayOf(v), ways[near]) < -0.25 ? Infinity : 1 + 4 * away * away;
      far.set(v, w);
      return w;
    };
    return this.route(corners[0], last, liking, weight);
  }

  /** What kind of place a line mostly runs along. */
  private likingOf(way: number[]): Liking {
    let crease = 0, crest = 0;
    for (let i = 1; i < way.length; i++) {
      const long = this.step(way[i - 1], way[i]);
      if (!(long > 0)) continue;
      const bend = this.bendAlong(way[i - 1], way[i], long);
      crease += Math.min(1, Math.max(0, -bend)) * long;
      crest += Math.min(1, Math.max(0, bend - 0.2)) * long;
    }
    return crest > crease * 2 ? 'crest' : 'crease';
  }

  /** The part of a drawn line that stays on one piece of the surface. A line across two legs jumps between them. */
  private steady(line: Vec3[], reach: number): Vec3[] {
    const runs: Vec3[][] = [];
    line.forEach((p, i) => {
      if (!i || distance(p, line[i - 1]) > Math.max(reach * 2.5, this.size * 0.03)) runs.push([]);
      runs.at(-1)!.push(p);
    });
    return runs.reduce((a, b) => (b.length > a.length ? b : a), []);
  }

  /** Where a line runs that is still being drawn. */
  trace(line: Vec3[], reach: number): number[] {
    const steady = this.steady(line, reach);
    if (steady.length < 2) return [];
    const way = this.follow(steady, reach, 'crease');
    if (!way) return [];
    const liking = this.likingOf(way);
    const better = liking === 'crest' ? (this.follow(steady, reach, liking) ?? way) : way;
    return this.smooth(better.map((v) => this.mesh.point(v)), false).flat();
  }

  /** Completes a drawn line to one that goes all the way around, along the same kind of place. `sight` is the way it was looked at. */
  close(line: Vec3[], reach: number, sight: Vec3): Blade | null {
    const steady = this.steady(line, reach);
    if (steady.length < 2) return null;
    let front = this.follow(steady, reach, 'crease');
    if (!front) return null;
    const liking = this.likingOf(front);
    if (liking === 'crest') front = this.follow(steady, reach, liking) ?? front;
    const a = this.mesh.point(front[0]), b = this.mesh.point(front.at(-1)!);
    const long = this.lengthOf(front), gap = distance(a, b);

    // Drawn all the way around something: only the ends have to meet.
    if (long > gap * 4 && gap < Math.max(reach * 1.5, long * 0.12)) {
      const rest = this.route(front.at(-1)!, front[0], liking, (v) => (distance(this.mesh.point(v), a) < gap * 2 + reach ? 1 : Infinity));
      return rest && this.blade([...front, ...rest.slice(1, -1)]);
    }
    const loop = this.shortest(front[0], front.at(-1)!, sight);
    if (!loop) return null;
    const band = this.bandOf(loop, REACH[1]);
    const at = (v: number) => (band.has(v) ? this.along[v] : undefined);
    // Which way around the line was drawn.
    let ahead = 0;
    const end = at(front.at(-1)!) ?? 0.5;
    for (const v of front) {
      const t = at(v);
      if (t !== undefined) ahead += t > 0 && t < end ? 1 : -1;
    }
    // The ends of a drawn line are the least exact part of it, so the line around the back may choose its own.
    const cut = this.trim(front, 0.14);
    const s = at(cut[0]), e = at(cut.at(-1)!);
    if (s === undefined || e === undefined) return null;
    const turn = (t: number) => (((ahead >= 0 ? t - s : s - t) % 1) + 1) % 1;
    const span = turn(e);
    const open = (v: number) => {
      const t = at(v);
      if (t === undefined) return Infinity;
      const u = turn(t) / span;
      return u > 0.12 && u < 0.88 ? Infinity : 1 + 1.5 * (this.away[v] / band.reach) ** 2;
    };
    const rest = this.route(cut.at(-1)!, cut[0], liking, open);
    return rest && this.blade([...cut, ...rest.slice(1, -1)]);
  }

  /** The best hidden line close to a flat cut, all the way around. `share` is how far off it may be, as a share of the way around. */
  hide(at: Vec3, normal: Vec3, share: number): Hidden | null {
    const loop = this.outline(at, normal);
    if (!loop) return null;
    const band = this.bandOf(loop, share);
    const { along, away } = this;
    const weight = (v: number) => (band.has(v) ? 1 + 1.5 * (away[v] / band.reach) ** 2 : Infinity);
    /** Once around from a corner and back to it. */
    const circle = (from: number) => {
      const zero = along[from];
      const turn = (v: number) => (along[v] < zero ? along[v] - zero + 1 : along[v] - zero);
      const gate = (a: number, b: number) => band.has(b) && Math.abs(turn(a) - turn(b)) < 0.5;
      for (let k = this.start[from]; k < this.start[from + 1]; k++) {
        const v = this.to[k];
        const way = band.has(v) && turn(v) >= 0.5 ? this.route(from, v, 'crease', weight, gate) : null;
        if (way) return way;
      }
      return null;
    };
    let first = -1, least = Infinity;
    for (const v of band.near) {
      const d = away[v] + along[v] * band.long;
      if (along[v] <= 0.1 && d < least) [least, first] = [d, v];
    }
    if (first < 0) return null;
    // Where it starts is a guess. Halfway around it is free to be in the best place, so a second time starts there.
    let way = circle(first);
    for (let i = 0; i < 2 && way; i++) {
      const middle = way.length >> 1;
      for (let k = 0; k < Math.min(12, middle); k++) {
        const better = circle(way[middle + (k % 2 ? -k : k)]);
        if (!better) continue;
        way = better;
        break;
      }
    }
    const blade = way && this.blade(way);
    if (!blade) return null;
    let price = 0;
    for (let i = 1; i < way!.length; i++) price += this.price(way![i - 1], way![i], 'crease');
    return { blade, shows: price / this.lengthOf(way!) };
  }

  /** Places that are as far as possible from each other over the surface, starting from the middle: the ends of whatever sticks out. */
  tips(count: number): { at: Vec3; normal: Vec3 }[] {
    const { start, mesh } = this, { vertices, xyz } = mesh;
    const far = new Float64Array(vertices).fill(Infinity);
    const spread = (source: number) => {
      far[source] = 0;
      this.spread([source], far);
    };
    const middle = [0, 0, 0];
    for (let v = 0; v < vertices * 3; v++) middle[v % 3] += xyz[v] / vertices;
    let first = 0, least = Infinity;
    for (let v = 0; v < vertices; v++) {
      const d = (xyz[v * 3] - middle[0]) ** 2 + (xyz[v * 3 + 1] - middle[1]) ** 2 + (xyz[v * 3 + 2] - middle[2]) ** 2;
      if (d < least && start[v] < start[v + 1]) [least, first] = [d, v];
    }
    spread(first);
    const found: { at: Vec3; normal: Vec3 }[] = [];
    while (found.length < count) {
      let best = -1, most = this.size * 0.06;
      for (let v = 0; v < vertices; v++) if (far[v] > most && far[v] < Infinity) [most, best] = [far[v], v];
      if (best < 0) break;
      found.push({ at: mesh.point(best), normal: this.wayOf(best) });
      spread(best);
    }
    return found;
  }

  /**
   * Goes on over the surface from some corners, whose `far` is known, and lowers that of all others that are closer than theirs.
   * Sorted only roughly, which is a lot quicker and exact enough. `reached` gets each corner and the one before it.
   */
  private spread(sources: number[], far: Float64Array, most = Infinity, reached?: (v: number, from: number) => void) {
    const { start, to } = this, wide = this.size * 0.004;
    const waiting: number[][] = [];
    const wait = (v: number) => (waiting[Math.floor(far[v] / wide)] ??= []).push(v);
    sources.forEach(wait);
    for (let i = 0; i < waiting.length; i++) {
      const list = waiting[i];
      if (!list) continue;
      for (let k = 0; k < list.length; k++) {
        const v = list[k], d = far[v];
        if (d < i * wide - 1e-9) continue;
        for (let e = start[v]; e < start[v + 1]; e++) {
          const u = to[e], sum = d + this.step(v, u);
          if (sum > most || sum >= far[u] - 1e-9) continue;
          far[u] = sum;
          reached?.(u, v);
          wait(u);
        }
      }
    }
  }

  /** Pulls one point of a line somewhere else. What is next to it follows like a rubber band, and stays on the surface. */
  pull(seam: Vec3[], index: number, to: Vec3): Blade | null {
    const n = seam.length, by = add(to, seam[index], -1), far = Math.hypot(...by);
    const step = seam.reduce((sum, p, i) => sum + distance(p, seam[(i + 1) % n]) / n, 0);
    const wide = Math.min(n * 0.4, Math.max(n / 8, (far / step) * 1.6));
    const line = seam.map((p, i) => {
      const off = Math.min((i - index + n) % n, (index - i + n) % n);
      if (off >= wide) return p;
      return this.bodies.touch(add(p, by, Math.cos((off / wide) * (Math.PI / 2)) ** 2))?.at ?? p;
    });
    return this.bladeOf(line, 2);
  }

  /** Makes a cut of a line, with the plane that lies in it best. */
  private bladeOf(line: Vec3[], passes = 6): Blade | null {
    const seam = this.smooth(line, true, passes);
    let normal: Vec3 = [0, 0, 0];
    seam.forEach((p, i) => (normal = add(normal, cross(add(p, seam[0], -1), add(seam[(i + 1) % seam.length], seam[0], -1)))));
    if (!(Math.hypot(...normal) > 0)) return null;
    const middle = seam.reduce<Vec3>((sum, p) => add(sum, p, 1 / seam.length), [0, 0, 0]);
    const frame = frameOf(middle, unit(normal));
    const ring = seam.flatMap((p) => onto(frame, p));
    if (!(areaOf(ring) > 0)) return null;
    const [spot] = roomiest((x, y) => depthIn([ring], x, y), boxOf([ring]));
    return { at: from(frame, spot.x, spot.y), normal: frame.n, whole: false, seam };
  }

  private blade(way: number[]) {
    return this.bladeOf(this.untangled(way, true).map((v) => this.mesh.point(v)));
  }

  // --- Helpers ----------------------------------------------------------------------------

  private lengthOf = (way: number[]) => way.reduce((sum, v, i) => sum + (i ? this.step(way[i - 1], v) : 0), 0);

  /** Leaves out a share of the length at both ends. */
  private trim(way: number[], share: number) {
    const off = this.lengthOf(way) * share;
    let s = 0, e = way.length - 1;
    for (let gone = 0; s < e - 2 && gone < off; s++) gone += this.step(way[s], way[s + 1]);
    for (let gone = 0; e > s + 2 && gone < off; e--) gone += this.step(way[e], way[e - 1]);
    return way.slice(s, e + 1);
  }

  /** Takes out the loops of a line that goes over the same corner twice. */
  private untangled(way: number[], round: boolean): number[] {
    const out: number[] = [], place = new Map<number, number>();
    for (const v of way) {
      const met = place.get(v);
      if (met === undefined) {
        place.set(v, out.length);
        out.push(v);
        continue;
      }
      // Of a closed line the longer part stays, whichever that is.
      const loop = out.slice(met);
      if (round && this.lengthOf(loop) > this.lengthOf(out.slice(0, met + 1)) + this.size * 0.02) {
        out.splice(0, met);
        place.clear();
        out.forEach((u, i) => place.set(u, i));
      } else for (const u of out.splice(met + 1)) place.delete(u);
    }
    return out;
  }

  /** Evens out the steps from corner to corner, and keeps the line on the surface. */
  private smooth(line: Vec3[], round: boolean, passes = 6): Vec3[] {
    const count = line.length, end = round ? count : count - 1;
    let long = 0;
    for (let i = 0; i < end; i++) long += distance(line[i], line[(i + 1) % count]);
    const n = Math.max(round ? 40 : 8, Math.min(180, Math.round(long / (this.size * 0.006))));
    let points: Vec3[] = [];
    let i = 0, gone = 0;
    for (let k = 0; k < (round ? n : n + 1); k++) {
      const to = (k / n) * long;
      let step = distance(line[i % count], line[(i + 1) % count]);
      while (i < end - 1 && gone + step < to) {
        gone += step;
        i++;
        step = distance(line[i % count], line[(i + 1) % count]);
      }
      points.push(add(line[i % count], add(line[(i + 1) % count], line[i % count], -1), step > 0 ? Math.min(1, (to - gone) / step) : 0));
    }
    for (let pass = 0; pass < passes; pass++) {
      const m = points.length;
      points = points.map((p, k) => {
        if (!round && (k === 0 || k === m - 1)) return p;
        const a = points[(k - 1 + m) % m], b = points[(k + 1) % m];
        return [0, 1, 2].map((c) => p[c] / 2 + (a[c] + b[c]) / 4) as Vec3;
      });
      if (pass % 2) points = points.map((p) => this.bodies.touch(p)?.at ?? p);
    }
    return points;
  }

  /** Walks around the model in a plane, starting next to a corner that lies in it. */
  private circuit(v: number, n: Vec3): Vec3[] | null {
    const { tri, twin, xyz } = this.mesh;
    // Moved a little, so that it does not go exactly through the corner.
    const level = dot(n, this.mesh.point(v)) + this.size * 1e-6;
    const away = (p: number) => n[0] * xyz[p * 3] + n[1] * xyz[p * 3 + 1] + n[2] * xyz[p * 3 + 2] - level;
    let first = -1;
    for (let k = this.start[v]; k < this.start[v + 1] && first < 0; k++) {
      const t = ((this.edge[k] / 3) | 0) * 3, a = away(tri[t]) >= 0, b = away(tri[t + 1]) >= 0, c = away(tri[t + 2]) >= 0;
      if (a !== b || b !== c) first = t;
    }
    if (first < 0) return null;
    return this.walk(first, away, tri, twin);
  }

  private walk(first: number, away: (p: number) => number, tri: Int32Array, twin: Int32Array): Vec3[] | null {
    const loop: Vec3[] = [];
    let t = first;
    do {
      const a = away(tri[t]), b = away(tri[t + 1]), c = away(tri[t + 2]);
      const A = a >= 0, B = b >= 0, C = c >= 0;
      if (A === B && B === C) return null;
      const up = !A && B ? t : !B && C ? t + 1 : t + 2;
      const p = tri[up], q = tri[after(up)], dp = away(p), dq = away(q);
      loop.push(add(this.mesh.point(p), add(this.mesh.point(q), this.mesh.point(p), -1), dp / (dp - dq)));
      if (twin[up] < 0 || loop.length > 200_000) return null;
      t = twin[up] - (twin[up] % 3);
    } while (t !== first);
    return loop;
  }

  /** The line where a plane through a point inside the model meets the surface around that point. */
  private outline(at: Vec3, normal: Vec3): Vec3[] | null {
    const frame = frameOf(at, normal), n = frame.n, level = dot(n, at) + this.size * 1e-6;
    const { tri, twin, xyz } = this.mesh;
    const away = (p: number) => n[0] * xyz[p * 3] + n[1] * xyz[p * 3 + 1] + n[2] * xyz[p * 3 + 2] - level;
    let best: Vec3[] | null = null, least = Infinity;
    for (const turn of [0.13, 2.3, 4.4]) {
      const way = add([frame.u[0] * Math.cos(turn), frame.u[1] * Math.cos(turn), frame.u[2] * Math.cos(turn)], frame.v, Math.sin(turn));
      for (const hit of this.bodies.along(at, way)) {
        if (!hit.out) continue;
        const start = (this.pieces.get(hit.triangle) ?? [hit.triangle]).find((t) => {
          const [a, b, c] = [0, 1, 2].map((k) => away(tri[t * 3 + k]) >= 0);
          return a !== b || b !== c;
        });
        const loop = start === undefined ? null : this.walk(start * 3, away, tri, twin);
        if (!loop) continue;
        const ring = loop.flatMap((p) => onto(frame, p)), area = Math.abs(areaOf(ring));
        if (area >= least || depthIn([areaOf(ring) < 0 ? reversed(ring) : ring], 0, 0) < 0) continue;
        least = area;
        best = loop;
      }
      if (best) break;
    }
    return best;
  }

  /** The shortest flat line around the model through two corners, not far from straight ahead. */
  private shortest(a: number, b: number, sight: Vec3): Vec3[] | null {
    const p = this.mesh.point(a), q = this.mesh.point(b), axis = unit(add(q, p, -1));
    const straight = unit(cross(sight, axis)), up = cross(axis, straight);
    let best: Vec3[] | null = null, least = Infinity;
    for (let i = -7; i <= 7; i++) {
      const angle = (i * Math.PI) / 20;
      const n = unit(add([straight[0] * Math.cos(angle), straight[1] * Math.cos(angle), straight[2] * Math.cos(angle)], up, Math.sin(angle)));
      const loop = this.circuit(a, n);
      if (!loop || reachOf(loop, q) > this.size * EDGE * 1.5) continue;
      const long = loop.reduce((sum, v, k) => sum + distance(v, loop[(k + 1) % loop.length]), 0) * (1 + 0.25 * Math.abs(angle));
      if (long < least) [least, best] = [long, loop];
    }
    return best;
  }

  /** Everything close to a line around the model, and where along that line it is. */
  private bandOf(line: Vec3[], share: number): Band {
    // Outlines of few large faces have long straight pieces, and need points along those as well.
    const loop = line.flatMap((p, i) => {
      const q = line[(i + 1) % line.length], n = Math.max(1, Math.ceil(distance(p, q) / (this.size * EDGE)));
      return Array.from({ length: n }, (_, k) => add(p, add(q, p, -1), k / n));
    });
    const at: number[] = [];
    let long = 0;
    loop.forEach((p, i) => {
      at.push(long);
      long += distance(p, loop[(i + 1) % loop.length]);
    });
    const reach = Math.max(long * share, this.size * EDGE * 2);
    const { member, along, away } = this, id = ++this.bands, near: number[] = [], n = loop.length;
    const join = (v: number) => {
      if (member[v] === id) return;
      member[v] = id;
      near.push(v);
    };
    // Spreads from the line over the surface. Corners remember the point of the line that they were reached from.
    away.fill(Infinity);
    loop.forEach((p, i) => {
      const v = this.corner(p), d = distance(this.mesh.point(v), p);
      if (d > reach || d >= away[v]) return;
      join(v);
      away[v] = d;
      along[v] = i;
    });
    this.spread(near.slice(), away, reach, (v, from) => {
      join(v);
      along[v] = along[from];
    });
    // From there to the one that is really nearest, and exactly how far along that is.
    for (const v of near) {
      const p = this.mesh.point(v);
      let i = along[v], least = distance(loop[i], p);
      for (let side = 1; side >= -1; side -= 2) {
        for (let k = (i + side + n) % n, d = distance(loop[k], p); d < least; k = (k + side + n) % n, d = distance(loop[k], p)) [i, least] = [k, d];
      }
      const a = loop[(i - 1 + n) % n], b = loop[(i + 1) % n], way = add(b, a, -1), wide = dot(way, way);
      const t = wide > 0 ? dot(add(p, loop[i], -1), way) / wide : 0;
      const step = (distance(a, loop[i]) + distance(loop[i], b)) * Math.max(-0.5, Math.min(0.5, t));
      along[v] = ((at[i] + step) / long + 1) % 1;
    }
    return { long, reach, near, has: (v) => member[v] === id };
  }
}

/** How far a point is from a closed line. */
function reachOf(loop: Vec3[], p: Vec3) {
  let least = Infinity;
  loop.forEach((a, i) => {
    const d = add(loop[(i + 1) % loop.length], a, -1), long = dot(d, d);
    const t = long > 0 ? Math.min(1, Math.max(0, dot(add(p, a, -1), d) / long)) : 0;
    least = Math.min(least, distance(p, add(a, d, t)));
  });
  return least;
}

const reversed = (ring: number[]) => ring.map((_, i) => ring[ring.length - 2 - i + (i % 2) * 2]);
