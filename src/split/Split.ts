import { Triangle, Vector3 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import type { Vec3 } from '../../shared/types.ts';
import { Bend } from './bend.ts';
import { Bodies } from './bodies.ts';
import { cut, regionAt, sameRegion, slice, type Blade, type Region } from './cut.ts';
import { above, add, areaOf, boxOf, cross, depthIn, dot, frameOf, from, onto, roomiest, sameSpot, turns, unit, wideOf, type Frame, type Ring } from './flat.ts';
import { LimbFinder, type Place } from './limb.ts';
import { makeSolid, type Mesh, type Solid, type Source } from './Mesh.ts';
import { addPegs, type Peg, type Swap } from './pegs.ts';
import { REACH, SeamFinder, type Hidden } from './seam.ts';
import { shadeAt } from './shade.ts';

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

/** A good place for a cut that was found without being asked. */
export interface Idea {
  blade: Blade;
  /** The line around the model, with three numbers for each point, and half its width. */
  line: number[];
  wide: number;
  /** Which triangles of the model come off there. */
  takes: Uint8Array;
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
  /** What was worked out for each line that a cut goes through. */
  private bent = new Map<string, Frame>();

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
    const idea = this.ideaAt(point, cuts);
    if (idea) return [idea.blade];
    const { before, finder, whole, share, off, limb } = this.limbAt(point, normal, cuts);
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

  // --- Seams that hide -----------------------------------------------------------

  private finder: SeamFinder | null = null;
  /** Finds lines that keep to creases. Getting ready takes a moment, so that is left until it is needed. */
  get seams() {
    return (this.finder ??= new SeamFinder(this.solid, this.bodies));
  }

  /** The same cut along a line that hides well, or null if there is none that takes off about the same. */
  hide(blade: Blade, cuts: Cut[]): Blade | null {
    if (blade.whole) return null;
    const off = (b: Blade) => {
      const { made, sides, volumes } = this.make([...cuts, b]);
      const mine = made.findIndex((m) => m.cut === cuts.length);
      return mine < 0 ? 0 : Math.min(...sides[mine].map(({ up, down }) => Math.min(volumes[up], volumes[down])));
    };
    const flat = off(blade);
    // The best crease may be a good bit closer to the body. The line is free to move there, unless something else comes off then.
    for (const reach of REACH) {
      const found = this.seams.hide(blade.at, blade.normal, reach), bent = found ? off(found.blade) : 0;
      if (bent > flat * 0.6 && bent < flat * 1.8) return found!.blade;
    }
    return null;
  }

  /** Good places to take the model apart, found by itself. Gives null in between, so that other work can go first. */
  *search(): Generator<Idea | null> {
    const found: Blade[] = [];
    /** The model without the pieces that were found so far. */
    let now = this.uncut;
    /** Whether every cut took a piece of its own off the same body. */
    const apart = ({ made, sides, volumes }: Work, count: number) => {
      const body = volumes.indexOf(Math.max(...volumes));
      return Array.from({ length: count }, (_, i) => i).every((i) => made.some((m, k) => m.cut === i && sides[k].some(({ up, down }) => up === body || down === body)));
    };
    for (const { at, normal } of this.seams.tips(14)) {
      yield null;
      // Several ends belong to one limb, as toes do.
      if (found.length && now.volumes[this.partAt(now, at)] < Math.max(...now.volumes)) continue;
      const { finder, share, limb } = this.limbAt(at, normal, []);
      // Next to nothing is not worth a cut of its own, and neither is the corner of a box.
      if (!limb || limb.share < 0.004 || limb.share * this.solid.volume < limb.place.area ** 1.5 * 0.6) continue;
      yield null;
      const { place } = limb, wide = Math.sqrt(place.area / Math.PI);
      const lines: Hidden[] = [];
      const good = (l: Hidden) => {
        const off = share(l.blade);
        return off > limb.share * 0.6 && off < Math.max(limb.share * 1.3, Math.min(0.28, limb.share * 3.5));
      };
      let best: Hidden | undefined;
      for (const reach of REACH) {
        const line = this.seams.hide(place.at, place.normal, reach);
        if (line) lines.push(line);
        if (line && line.shows < 0.3 && good(line)) best = line;
        if (best) break;
        yield null;
      }
      // An arm that hangs down is best cut at the shoulder, further in than where it is free on all sides.
      for (let k = 1; k <= 4 && !best; k++) {
        const deeper = finder.narrow(add(place.at, place.normal, wide * 0.8 * k));
        const line = deeper && this.seams.hide(deeper.at, deeper.normal, REACH[0]);
        if (line) lines.push(line);
        yield null;
      }
      best ??= lines.sort((a, b) => a.shows - b.shows).find(good);
      yield null;
      const idea = best?.blade ?? blade(place);
      const reach = Math.max(wide, wideOf(idea.at, idea.seam ?? []));
      if (this.ideas.some((i) => sameSpot(i.blade.at, idea.at, Math.max(i.wide, reach)))) continue;
      const next = this.make([...found, idea]);
      if (!apart(next, found.length + 1)) continue;
      now = next;
      found.push(idea);
      // What came off is the side that is not the body.
      const mine = next.made.findIndex((m) => m.cut === found.length - 1), body = next.volumes.indexOf(Math.max(...next.volumes));
      const { up, down } = next.sides[mine].find((s) => s.up === body || s.down === body)!;
      const takes = new Uint8Array(this.solid.mesh.triangles), { mesh, partOf } = next;
      for (let t = 0; t < mesh.triangles; t++) if (partOf[t] === (up === body ? down : up) && !mesh.tag[t]) takes[mesh.origin[t]] = 1;
      const line = idea.seam?.flat() ?? linesOf(next.made[mine].frame, next.made[mine].region.faces.flat()[0]);
      this.ideas.push({ blade: idea, line, wide: reach, takes });
      yield this.ideas.at(-1)!;
    }
  }
  /** What the search has found so far. */
  readonly ideas: Idea[] = [];

  /** The place that was found for what a point is on, if it can still be cut there. */
  private ideaAt(point: Vec3, cuts: Cut[]) {
    const t = this.bodies.touch(point)?.triangle ?? -1;
    return this.ideas.find(({ blade: { at }, line, wide, takes }) => {
      if (!takes[t] || cuts.some((c) => sameSpot(c.at, at, Math.max(wide, wideOf(c.at, c.seam ?? []))))) return false;
      const [here, there] = this.partsAt([point, [line[0], line[1], line[2]]]);
      return here === there;
    });
  }

  /** The part that each of these points on the surface belongs to since the last run. */
  partsAt(points: Vec3[]): number[] {
    if (!this.last) return points.map(() => 0);
    const { mesh, part } = this.last;
    const near = points.map((p) => ({ from: this.bodies.touch(p)?.triangle ?? -1, part: 0, least: Infinity }));
    const wanted = new Set(near.map((n) => n.from));
    const triangle = new Triangle(), p = new Vector3(), q = new Vector3();
    for (let t = 0; t < mesh.triangles; t++) {
      if (part[t] < 0 || !wanted.has(mesh.origin[t])) continue;
      triangle.set(new Vector3(...mesh.point(mesh.tri[t * 3])), new Vector3(...mesh.point(mesh.tri[t * 3 + 1])), new Vector3(...mesh.point(mesh.tri[t * 3 + 2])));
      near.forEach((n, i) => {
        if (n.from !== mesh.origin[t]) return;
        const d = triangle.closestPointToPoint(p.set(...points[i]), q).distanceToSquared(p);
        if (d < n.least) [n.least, n.part] = [d, part[t]];
      });
    }
    return near.map((n) => n.part);
  }

  /** Follows what a point is on in all directions, and picks the place where it comes off as a whole, if it is a limb. */
  private limbAt(point: Vec3, normal: Vec3, cuts: Cut[]) {
    const before = cuts.length ? this.make(cuts) : this.uncut;
    const finder = new LimbFinder(this.solid, this.bodies, (a, b) => before.made.some((m) => crosses(m, a, b)));
    const whole = before.volumes[this.partAt(before, point)];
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
    return { before, finder, whole, share, off, limb };
  }

  /** Where cuts would go around the parts there are, as lines with three numbers for each point. */
  linesAt(blades: Blade[]): number[][] {
    const { mesh } = this.make(this.last?.cuts ?? []);
    return blades.flatMap((blade) => {
      const found = this.slice(mesh, blade);
      const regions = blade.whole ? found.regions : [regionAt(found, blade.at)].filter((r) => r !== null);
      return regions.flatMap((r) => r.faces.flat().map((l) => linesOf(found.frame, l)));
    });
  }

  /** The bent surface of a cut that goes through a line on the model, or undefined for a flat one. */
  private bentOf({ at, normal, seam }: Blade): Frame | undefined {
    if (!seam) return undefined;
    const key = `${at} ${normal} ${seam}`;
    let frame = this.bent.get(key);
    if (!frame) {
      if (this.bent.size > 100) this.bent.clear();
      frame = frameOf(at, normal);
      let line = seam.map((p) => ({ p, xy: onto(frame!, p) }));
      if (areaOf(line.flatMap((l) => l.xy)) < 0) line = line.reverse();
      const ring = line.flatMap((l) => l.xy);
      // It should leave the model straight through the surface, so it follows the way that the surface faces there.
      const reach = this.solid.size * 0.008;
      const slopes = line.map(({ p }, i) => {
        const a = line[(i + line.length - 1) % line.length].xy, b = line[(i + 1) % line.length].xy;
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const out: Vec3 = add([0, 0, 0], add(add([0, 0, 0], frame!.u, (b[1] - a[1]) / long), frame!.v, -(b[0] - a[0]) / long));
        const face = this.bodies.facing(p, reach);
        const up = dot(face, frame!.n), away = dot(face, out);
        return Math.min(1.2, Math.max(-1.2, up / Math.max(away, 0.35)));
      });
      const smooth = slopes.map((_, i) => {
        let sum = 0;
        for (let k = -4; k <= 4; k++) sum += slopes[(i + k + slopes.length * 5) % slopes.length] * (5 - Math.abs(k));
        return sum / 25;
      });
      frame.bend = new Bend(ring, line.map(({ p }) => dot(frame!.n, add(p, frame!.at, -1))), smooth);
      this.bent.set(key, frame);
    }
    return { ...frame, bend: frame.bend!.again() };
  }

  private slice(mesh: Mesh, blade: Blade) {
    return slice(mesh, blade, this.solid.size, this.bentOf(blade));
  }

  private first: Work | null = null;
  /** The model as it came. */
  private get uncut() {
    return (this.first ??= this.make([]));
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
        const found = this.slice(mesh, c);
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
            lines: made[r].region.faces.flat().map((l) => linesOf(made[r].frame, l)),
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
    const whole = this.solid.mesh;
    let volume = 0, out = 0;
    for (const list of [skin, made]) {
      for (const t of list) {
        volume += mesh.under(t) / 6;
        const face = normalOf(mesh, t);
        const o = origin[t];
        for (let k = 0; k < 3; k++, out += 3) {
          const v = tri[t * 3 + k];
          for (let a = 0; a < 3; a++) {
            const p = xyz[v * 3 + a];
            positions[out + a] = p;
            if (p < min[a]) min[a] = p;
            if (p > max[a]) max[a] = p;
          }
          // Faces that are as they were in the file keep its shading; the pieces of cut ones get what is in between.
          normals.set((o >= 0 && shadeAt(whole, this.source, this.normals, o, xyz.subarray(v * 3, v * 3 + 3), v)) || face, out);
        }
      }
    }
    return { positions, normals, skin: skin.length * 9, min, max, volume };
  }
}

const blade = ({ at, normal }: Place): Blade => ({ at, normal, whole: false });

/** Whether a straight way between two points goes through a region that was cut. */
export function crosses({ frame, region }: { frame: Frame; region: { rings: Ring[] } }, a: Vec3, b: Vec3): boolean {
  if (frame.bend) {
    // A straight way can go through a bent cut more than once.
    const { low, high } = frame.bend, za = dot(frame.n, add(a, frame.at, -1)), zb = dot(frame.n, add(b, frame.at, -1));
    if (Math.min(za, zb) > high || Math.max(za, zb) < low) return false;
    const point = (k: number): Vec3 => add(a, add(b, a, -1), k);
    const steps = 12;
    let times = 0, before = above(frame, a);
    for (let i = 1; i <= steps; i++) {
      const now = above(frame, point(i / steps));
      if (now >= 0 !== before >= 0) {
        const [x, y] = onto(frame, point((i - 1 + before / (before - now)) / steps));
        if (turns(region.rings, x, y) > 0) times++;
      }
      before = now;
    }
    return times % 2 === 1;
  }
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

function linesOf(frame: Frame, { ring, rise }: { ring: number[]; rise?: number[] }) {
  const line: number[] = [];
  for (let i = 0; i < ring.length; i += 2) line.push(...from(frame, ring[i], ring[i + 1], rise?.[i / 2] ?? 0));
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

/** Which parts meet at each region. Later cuts can leave more than two there. */
function sidesOf(mesh: Mesh, partOf: Int32Array, regions: number): Sides[] {
  const up = Array.from({ length: regions }, () => new Set<number>()), down = up.map(() => new Set<number>());
  for (let t = 0; t < mesh.triangles; t++) {
    const tag = mesh.tag[t];
    if (tag > 0 && partOf[t] >= 0) (tag % 2 ? down : up)[(tag - 1) >> 1].add(partOf[t]);
  }
  return up.map((parts, i) => [...parts].flatMap((a) => [...down[i]].map((b) => ({ up: a, down: b }))));
}
