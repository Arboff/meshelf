import type { Vec3 } from '../../shared/types.ts';
import type { Bodies } from './bodies.ts';
import { add, dot, frameOf, unit } from './flat.ts';
import { after, type Solid } from './Mesh.ts';

/** What a plane through a point inside the model cuts through around that point. */
interface Section {
  at: Vec3;
  normal: Vec3;
  area: number;
  middle: Vec3;
  /** How far along the limb it is. */
  far: number;
}

/** A good place for a cut. */
export interface Place {
  at: Vec3;
  normal: Vec3;
  area: number;
  /** How much thicker it gets right behind this place. Large where a limb meets a body. */
  growth: number;
}

/** Follows a limb from a point inside it, looking for the place where it meets something larger. */
export class LimbFinder {
  private solid: Solid;
  private bodies: Bodies;
  /** Whether a cut lies between two points. The limb ends there. */
  private apart: (a: Vec3, b: Vec3) => boolean;

  constructor(solid: Solid, bodies: Bodies, apart: (a: Vec3, b: Vec3) => boolean) {
    this.solid = solid;
    this.bodies = bodies;
    this.apart = apart;
  }

  /** The places where what was tapped can come off. */
  joints(point: Vec3, normal: Vec3): Place[] {
    const start = this.inside(point, unit(normal));
    return start ? this.around(start.at) : [];
  }

  /** Places next to the tapped point, for when it is on the body right where a limb starts. */
  beside(point: Vec3, normal: Vec3): Place[] {
    const start = this.inside(point, unit(normal));
    if (!start) return [];
    const found: Place[] = [];
    for (let i = 0; i < 22; i++) {
      const z = 1 - (i + 0.5) / 11, r = Math.sqrt(1 - z * z), a = i * 2.399963;
      const way: Vec3 = [r * Math.cos(a), r * Math.sin(a), z];
      const at = add(start.at, way, start.room * 1.8);
      if (this.apart(start.at, at) || !this.section(at, way)) continue;
      for (const place of this.around(at)) {
        // Close by, and not tiny next to where the tap was.
        const close = Math.hypot(...add(place.at, point, -1)) < start.room * 1.5;
        if (place.growth >= 1.8 && close && place.area > start.room ** 2) found.push(place);
      }
    }
    return found.sort((a, b) => b.growth - a.growth).slice(0, 6);
  }

  /** Ways to cut right where it was tapped: as short as possible, or straight. */
  here(point: Vec3, normal: Vec3): { at: Vec3; normals: Vec3[] } | null {
    const start = this.inside(point, unit(normal));
    if (!start) return null;
    const best = this.straighten(start.middle);
    return { at: start.middle, normals: [best.normal, [1, 0, 0], [0, 1, 0], [0, 0, 1]] };
  }

  /** The smallest cut through a point inside the model. */
  narrow(at: Vec3): { at: Vec3; normal: Vec3 } | null {
    const { normal, area } = this.straighten(at);
    return area ? { at, normal } : null;
  }

  private around(start: Vec3): Place[] {
    const first = this.straighten(start);
    return first.area ? [1, -1].flatMap((sign) => this.joins(this.trace(first, sign))) : [];
  }

  /** The middle of the largest ball that touches the surface from inside at a point, and of the material there. */
  private inside(point: Vec3, normal: Vec3): { at: Vec3; room: number; middle: Vec3 } | null {
    const nudge = this.solid.size * 1e-5;
    const start = add(point, normal, -nudge);
    const down: Vec3 = [-normal[0], -normal[1], -normal[2]];
    const through = this.bodies.along(start, down).find((h) => h.out);
    if (!through) return null;
    const middle = add(start, down, through.away / 2);
    let room = through.away / 2;
    while (room > through.away * 0.02 && this.bodies.clearance(add(start, down, room), room) < room * 0.86) room *= 0.9;
    return { at: add(start, down, room), room, middle };
  }

  /** Follows the outline around a point in a plane. Null when the point is outside. */
  section(at: Vec3, normal: Vec3): Section | null {
    const { u, v, n } = frameOf(at, normal);
    // Another direction is tried when a line happens to run along an edge.
    for (const turn of [0.13, 2.3, 4.4]) {
      const way = add([u[0] * Math.cos(turn), u[1] * Math.cos(turn), u[2] * Math.cos(turn)], v, Math.sin(turn));
      const hits = this.bodies.along(at, way);
      let depth = Math.max(0, hits.reduce((sum, h) => sum + (h.out ? 1 : -1), 0));
      let failed = false;
      for (const hit of hits) {
        depth += hit.out ? -1 : 1;
        if (depth !== 0 || !hit.out) continue;
        const found = this.follow(hit.triangle, at, u, v, n);
        if (found) return found;
        failed ||= found === undefined;
      }
      if (!failed) return null;
    }
    return null;
  }

  /** Walks around the outline that starts at a triangle. Null if the point is not inside it, undefined if that failed. */
  private follow(start: number, at: Vec3, u: Vec3, v: Vec3, n: Vec3): Section | null | undefined {
    const { tri, twin, xyz } = this.solid.mesh;
    const away = (p: number) => n[0] * (xyz[p * 3] - at[0]) + n[1] * (xyz[p * 3 + 1] - at[1]) + n[2] * (xyz[p * 3 + 2] - at[2]);
    let t = start, fx = 0, fy = 0, px = 0, py = 0, twice = 0, mx = 0, my = 0, turns = 0, steps = 0;
    const edge = (x: number, y: number, ex: number, ey: number) => {
      const c = x * ey - ex * y;
      twice += c;
      mx += (x + ex) * c;
      my += (y + ey) * c;
      if (y <= 0 !== ey <= 0) turns += ey > y ? (c > 0 ? 1 : 0) : c < 0 ? -1 : 0;
    };
    do {
      const h = t * 3, a = away(tri[h]), b = away(tri[h + 1]), c = away(tri[h + 2]);
      const A = a >= 0, B = b >= 0, C = c >= 0;
      if (A === B && B === C) return undefined;
      const up = !A && B ? h : !B && C ? h + 1 : h + 2;
      const p = tri[up], q = tri[after(up)], dp = up === h ? a : up === h + 1 ? b : c, dq = up === h ? b : up === h + 1 ? c : a;
      const k = dp / (dp - dq);
      const x = xyz[p * 3] + (xyz[q * 3] - xyz[p * 3]) * k - at[0];
      const y = xyz[p * 3 + 1] + (xyz[q * 3 + 1] - xyz[p * 3 + 1]) * k - at[1];
      const z = xyz[p * 3 + 2] + (xyz[q * 3 + 2] - xyz[p * 3 + 2]) * k - at[2];
      const X = u[0] * x + u[1] * y + u[2] * z, Y = v[0] * x + v[1] * y + v[2] * z;
      if (steps++) edge(px, py, X, Y);
      else [fx, fy] = [X, Y];
      [px, py] = [X, Y];
      if (twin[up] < 0 || steps > 200_000) return undefined;
      t = (twin[up] / 3) | 0;
    } while (t !== start);
    edge(px, py, fx, fy);
    if (turns <= 0 || !(twice > 0)) return null;
    const middle = add(add(at, u, mx / (3 * twice)), v, my / (3 * twice));
    return { at, normal: n, area: twice / 2, middle, far: 0 };
  }

  /** The same cut exactly level or upright, if it nearly is already. */
  private level(section: Section): Section {
    const axis = section.normal.findIndex((n) => Math.abs(n) > 0.995);
    if (axis < 0) return section;
    const straight = this.section(section.middle, [0, 1, 2].map((k) => (k === axis ? Math.sign(section.normal[k]) : 0)) as Vec3);
    return straight && straight.area < section.area * 1.03 ? straight : section;
  }

  /** The way through a point that cuts the least: straight across the limb it is in. */
  private straighten(at: Vec3): Section {
    const tries: Section[] = [];
    const count = 46;
    for (let i = 0; i < count; i++) {
      const z = (i + 0.5) / count, r = Math.sqrt(1 - z * z), a = i * 2.399963;
      const found = this.section(at, [r * Math.cos(a), r * Math.sin(a), z]);
      if (found) tries.push(found);
    }
    if (!tries.length) return { at, normal: [0, 0, 1], area: 0, middle: at, far: 0 };
    tries.sort((a, b) => a.area - b.area);
    const best = tries.slice(0, 3).map((s) => this.tilt(s, [0.2, 0.1, 0.05, 0.025], 0));
    return best.reduce((a, b) => (b.area < a.area ? b : a));
  }

  /** Tilts a plane around its point for as long as that makes the cut smaller. `stay` holds it back. */
  private tilt(from: Section, steps: number[], stay: number): Section {
    const cost = (s: Section) => s.area * (1 + stay * (1 - dot(s.normal, from.normal)));
    let best = from;
    for (const step of steps) {
      for (let round = 0; round < 6; round++) {
        const { u, v, n } = frameOf(best.at, best.normal);
        let better = best;
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3;
          const found = this.section(best.at, unit(add(add(n, u, Math.cos(a) * step), v, Math.sin(a) * step)));
          if (found && cost(found) < cost(better)) better = found;
        }
        if (better === best) break;
        best = better;
      }
    }
    return best;
  }

  /** Goes along the limb until it ends or gets much thicker. */
  private trace(first: Section, sign: number): Section[] {
    const { size } = this.solid;
    let now: Section = { ...first, normal: [first.normal[0] * sign, first.normal[1] * sign, first.normal[2] * sign] };
    const way = [now];
    let turns = 0, more = 7;
    while (way.length < 220) {
      const step = Math.min(size * 0.03, Math.max(size * 0.004, Math.sqrt(now.area) * 0.2));
      const to = add(now.at, now.normal, step);
      let next = this.section(to, now.normal);
      if (next && this.apart(now.at, to)) break;
      if (!next) {
        // The end of the limb, or a bend as sharp as an elbow.
        const on = turns++ < 4 ? this.bend(way) : null;
        if (!on) break;
        now = { ...on, far: now.far + step };
        way.push(now);
        continue;
      }
      const middle = this.section(next.middle, now.normal);
      if (middle && !this.apart(now.at, middle.at)) next = middle;
      next = this.tilt(next, [0.12, 0.05], 0.6);
      // Walking on needs the same direction as before; planes themselves have none.
      if (dot(next.normal, now.normal) < 0) break;
      now = { ...next, far: now.far + step };
      way.push(now);
      // A little further on it is well inside what the limb is attached to.
      if ((more < 7 || way.some((s) => s.area * 6 < now.area && now.far - s.far < Math.sqrt(s.area) * 1.4)) && !--more) break;
    }
    return way;
  }

  /** Looks for a way on that does not lead back. */
  private bend(way: Section[]): Section | null {
    const { at, normal, area } = way.at(-1)!;
    const across = Math.sqrt(area);
    // A little back from the end, where there is material on all sides.
    const from = this.section(add(at, normal, -across * 0.35), normal);
    if (!from) return null;
    const found = this.straighten(from.middle);
    if (!found.area || Math.abs(dot(found.normal, normal)) > 0.8) return null;
    let best: Section | null = null, most = 0;
    for (const sign of [1, -1]) {
      const n: Vec3 = [found.normal[0] * sign, found.normal[1] * sign, found.normal[2] * sign];
      const far = this.bodies.along(found.at, n).find((h) => h.out)?.away ?? 0;
      const to = add(found.at, n, Math.min(far * 0.8, across));
      if (far <= most || far < across * 0.7 || way.some((s) => Math.hypot(...add(s.at, to, -1)) < across * 0.45)) continue;
      most = far;
      best = { ...found, normal: n };
    }
    return best;
  }

  /** The places on the way after which it gets a good deal thicker. */
  private joins(way: Section[]): Place[] {
    const growth = way.map((s, i) => {
      let most = s.area;
      for (let j = i + 1; j < way.length && way[j].far - s.far <= Math.sqrt(s.area); j++) most = Math.max(most, way[j].area);
      return s.area > 0 ? most / s.area : 0;
    });
    const out: Place[] = [];
    growth.forEach((g, i) => {
      if (g < 1.5 || growth.slice(Math.max(0, i - 3), i + 4).some((other, k) => other > g || (other === g && k < Math.min(i, 3)))) return;
      // Limbs often flare out where they start, and the cut belongs in front of that.
      const wide = (j: number) => Math.sqrt(way[j].area / Math.PI);
      let at = i;
      while (at > 0 && way[i].far - way[at].far < wide(i) && wide(at) - wide(at - 1) > 0.6 * (way[at].far - way[at - 1].far)) at--;
      const { normal, area } = this.level(way[at]);
      out.push({ at: way[at].middle, normal, area, growth: g });
    });
    return out;
  }
}

