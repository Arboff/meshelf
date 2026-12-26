import type { Vec3 } from '../../shared/types.ts';
import { add, areaOf, boxOf, depthIn, distance, dot, fill, frameOf, from, onto, turns, unit, type Frame, type Ring } from './flat.ts';
import { after, type Mesh } from './Mesh.ts';

/** Where to cut, in millimetres on the plate. */
export interface Blade {
  /** A point inside the limb to cut through, or anywhere on the plane for a cut through everything. */
  at: Vec3;
  normal: Vec3;
  /** Goes through everything the plane meets, not just the part around the point. */
  whole: boolean;
}

/** One closed line where a plane meets the surface. */
interface Loop {
  /** For each triangle on the way, the edge through which the line comes in. It leaves by the other crossed one. */
  into: number[];
  out: number[];
  ring: Ring;
  area: number;
  shell: number;
  /** Runs into a hole in the surface, so it has one point more than it has triangles. */
  open: boolean;
}

/** Everything one cut goes through in one place: an outline, holes in it, and bodies that overlap there. */
export interface Region {
  /** One list for each body: a line around it, then the lines around its holes and cavities. */
  faces: Loop[][];
  rings: Ring[];
  area: number;
  /** Middle of the outline, to know the same region again. */
  middle: Vec3;
}

export interface Slice {
  frame: Frame;
  regions: Region[];
}

/** Follows the lines where a plane meets the surface. */
export function slice(mesh: Mesh, blade: Blade, size: number): Slice {
  const { tri, twin, xyz } = mesh;
  const n = unit(blade.normal);
  const away = new Float64Array(mesh.vertices);
  const level = dot(n, blade.at);
  // A plane right through a corner or along a flat face has no clear answer, so it moves out of the way a little.
  const least = size * 1e-7;
  const close: number[] = [];
  for (let v = 0; v < mesh.vertices; v++) {
    const d = n[0] * xyz[v * 3] + n[1] * xyz[v * 3 + 1] + n[2] * xyz[v * 3 + 2] - level;
    away[v] = d;
    if (Math.abs(d) < least * 200) close.push(d);
  }
  let shift = 0;
  if (close.some((d) => Math.abs(d) < least)) {
    close.sort((a, b) => a - b);
    let best = Infinity;
    for (let i = 0; i <= close.length; i++) {
      const low = i ? close[i - 1] : -Infinity, high = i < close.length ? close[i] : Infinity;
      if (high - low < least * 2) continue;
      const to = Math.min(Math.max(0, low + least), high - least);
      if (Math.abs(to) < Math.abs(best)) best = to;
    }
    shift = Number.isFinite(best) ? best : least * 201;
    for (let v = 0; v < mesh.vertices; v++) away[v] -= shift;
  }
  const frame = frameOf(add(blade.at, n, shift), n);

  // Every crossed triangle has one edge where the line comes in, going down, and one where it leaves, going up.
  const seen = new Uint8Array(mesh.triangles);
  const edges = (t: number): [number, number] | null => {
    const h = t * 3;
    const a = away[tri[h]] >= 0, b = away[tri[h + 1]] >= 0, c = away[tri[h + 2]] >= 0;
    if (a === b && b === c) return null;
    const down = a && !b ? h : b && !c ? h + 1 : h + 2;
    const up = !a && b ? h : !b && c ? h + 1 : h + 2;
    return [down, up];
  };
  const crossing = (h: number): [number, number] => {
    // Always worked out from the same end, so that both triangles at this edge get the same point.
    let a = tri[h], b = tri[after(h)];
    if (a > b) [a, b] = [b, a];
    const k = away[a] / (away[a] - away[b]);
    return onto(frame, [
      xyz[a * 3] + (xyz[b * 3] - xyz[a * 3]) * k,
      xyz[a * 3 + 1] + (xyz[b * 3 + 1] - xyz[a * 3 + 1]) * k,
      xyz[a * 3 + 2] + (xyz[b * 3 + 2] - xyz[a * 3 + 2]) * k,
    ]);
  };
  const loops: Loop[] = [];
  const follow = (start: number) => {
    const into: number[] = [], out: number[] = [], ring: Ring = [];
    let t = start, open = false;
    while (!seen[t]) {
      const both = edges(t)!;
      seen[t] = 1;
      into.push(both[0]);
      out.push(both[1]);
      if (into.length === 1 && twin[both[0]] < 0) {
        open = true;
        ring.push(...crossing(both[0]));
      }
      ring.push(...crossing(both[1]));
      const next = twin[both[1]];
      if (next < 0) break;
      t = (next / 3) | 0;
    }
    loops.push({ into, out, ring, area: areaOf(ring), shell: mesh.shell[start], open });
  };
  const crossed: number[] = [];
  for (let t = 0; t < mesh.triangles; t++) if (!mesh.flat(t) && edges(t)) crossed.push(t);
  // Lines that start at a hole have to be followed from there.
  for (const t of crossed) if (!seen[t] && twin[edges(t)![0]] < 0) follow(t);
  for (const t of crossed) if (!seen[t]) follow(t);
  return { frame, regions: regionsOf(loops, frame, size) };
}

function regionsOf(loops: Loop[], frame: Frame, size: number): Region[] {
  // Where the surface folds back on itself the plane leaves a line around nothing. It goes with what is next to it.
  const nothing = size * size * 1e-13;
  const outer = loops.filter((l) => l.area > nothing).sort((a, b) => b.area - a.area);
  const groups = outer.map((l) => [l]);
  for (const hole of loops) {
    if (hole.area > nothing) continue;
    // The smallest outline around it; without one it is a cavity of a body that lies further out.
    let best = -1;
    outer.forEach((o, i) => {
      if ((hole.shell === o.shell || best < 0) && o.area >= -hole.area && within(hole.ring, [o.ring], 0)) best = i;
    });
    if (best < 0 && hole.area >= -nothing) {
      let nearest = Infinity;
      outer.forEach((o, i) => {
        const away = Math.abs(depthIn([o.ring], hole.ring[0], hole.ring[1]));
        if (away < nearest) [nearest, best] = [away, i];
      });
    }
    if (best >= 0) groups[best].push(hole);
    else groups.push([hole]);
  }
  // Bodies that overlap where they are cut only come apart when both are cut.
  const group = groups.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  const boxes = groups.map((g) => boxOf([g[0].ring]));
  for (let i = 0; i < groups.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = groups[i], b = groups[j];
      if (a[0].shell === b[0].shell || root(i) === root(j)) continue;
      const p = boxes[i], q = boxes[j];
      if (p.l > q.r || q.l > p.r || p.b > q.t || q.b > p.t) continue;
      const ra = a.map((l) => l.ring), rb = b.map((l) => l.ring);
      if (within(a[0].ring, rb, size * 1e-4) || within(b[0].ring, ra, size * 1e-4)) group[root(i)] = root(j);
    }
  }
  const out = new Map<number, Loop[][]>();
  groups.forEach((g, i) => out.set(root(i), [...(out.get(root(i)) ?? []), g]));
  return [...out.values()].map((faces) => {
    const list = faces.flat();
    const rings = list.map((l) => l.ring);
    const main = list.reduce((a, b) => (b.area > a.area ? b : a)).ring;
    let x = 0, y = 0;
    for (let i = 0; i < main.length; i += 2) {
      x += main[i];
      y += main[i + 1];
    }
    return { faces, rings, area: list.reduce((s, l) => s + l.area, 0), middle: from(frame, (x * 2) / main.length, (y * 2) / main.length) };
  });
}

/** Whether any part of a line runs inside an outline, by more than a little. */
function within(ring: Ring, rings: Ring[], more: number) {
  const step = Math.max(1, Math.floor(ring.length / 2 / 60)) * 2;
  for (let i = 0; i < ring.length; i += step) {
    if (turns(rings, ring[i], ring[i + 1]) > 0 && (!more || depthIn(rings, ring[i], ring[i + 1]) > more)) return true;
  }
  return false;
}

/** The region around a point, or the nearest one. */
export function regionAt({ frame, regions }: Slice, at: Vec3): Region | null {
  const [x, y] = onto(frame, at);
  let best: Region | null = null, most = -Infinity;
  for (const region of regions) {
    // Of regions inside each other the smallest counts.
    const depth = depthIn(region.rings, x, y), score = depth > 0 ? 1e9 - region.area * 1e-3 : depth;
    if (score <= most) continue;
    most = score;
    best = region;
  }
  return best;
}

/** Cuts through some regions, which leaves a closed face on both sides of each. They are numbered from `first`. */
export function cut(mesh: Mesh, { frame }: Slice, regions: Region[], first: number) {
  const { origin, tag, shell } = mesh;
  const loose = new Set<number>();
  const pieces: number[] = [];
  const caps: { region: number; loops: Loop[]; low: number[][]; high: number[][]; shell: number }[] = [];
  const cutting = new Set<number>();
  for (const region of regions) for (const loop of region.faces.flat()) for (const h of loop.into) cutting.add((h / 3) | 0);
  for (const t of cutting) {
    for (let k = 0; k < 3; k++) {
      const o = mesh.twin[t * 3 + k];
      if (o < 0 || cutting.has((o / 3) | 0)) continue;
      mesh.twin[o] = -1;
      loose.add(o);
    }
  }
  for (const [i, region] of regions.entries()) {
    // Each body gets a face of its own, so that it stays closed by itself.
    for (const loops of region.faces) {
      const cap = { region: first + i, loops, low: [] as number[][], high: [] as number[][], shell: loops[0].shell };
      caps.push(cap);
      for (const { into, out, ring, open } of loops) {
        const low: number[] = [], high: number[] = [];
        for (let i = 0; i < ring.length; i += 2) {
          const p = from(frame, ring[i], ring[i + 1]);
          low.push(mesh.addVertex(p));
          high.push(mesh.addVertex(p));
        }
        cap.low.push(low);
        cap.high.push(high);
        for (let i = 0; i < into.length; i++) {
          const t = (into[i] / 3) | 0;
          const d = open ? i : (i + low.length - 1) % low.length, u = open ? i + 1 : i;
          // The corner that is alone on its side of the plane is where both crossed edges meet.
          const above = after(out[i]) === into[i];
          const h = above ? into[i] : out[i];
          const a = mesh.tri[h], b = mesh.tri[after(h)], c = mesh.tri[after(after(h))];
          const more = (x: number, y: number, z: number) => pieces.push(mesh.addTriangle(x, y, z, origin[t], tag[t], shell[t]));
          if (above) {
            mesh.set(t, a, high[d], high[u]);
            more(low[d], b, c);
            more(low[d], c, low[u]);
          } else {
            mesh.set(t, a, low[u], low[d]);
            more(high[u], b, c);
            more(high[u], c, high[d]);
          }
          pieces.push(t);
        }
      }
    }
  }
  for (const { region, loops, low, high, shell: of } of caps) {
    const made = fill(loops.map((l) => l.ring));
    const a = low.flat(), b = high.flat();
    for (let i = 0; i < made.length; i += 3) {
      pieces.push(mesh.addTriangle(a[made[i]], a[made[i + 1]], a[made[i + 2]], -1, region * 2 + 1, of));
      pieces.push(mesh.addTriangle(b[made[i]], b[made[i + 2]], b[made[i + 1]], -1, region * 2 + 2, of));
    }
  }
  for (const t of pieces) for (let k = 0; k < 3; k++) loose.add(t * 3 + k);
  mesh.join(loose);
}

/** Whether this is the region that was found at a place before. */
export const sameRegion = (a: Region, b: { middle: Vec3; area: number }, size: number) =>
  distance(a.middle, b.middle) < size * 2e-3 && Math.abs(a.area - b.area) <= Math.max(a.area, b.area) * 0.02;
