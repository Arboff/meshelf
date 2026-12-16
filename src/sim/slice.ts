import { EndType, FillRule, inflatePaths, intersect, JoinType, simplifyPaths, union, type Path64, type Paths64 } from 'clipper2-ts';
import type { FilamentSettings, ResinSettings } from '../../shared/types.ts';
import { planMoves } from './motion.ts';

/** Clipper works with whole numbers; thousandths of a millimetre are finer than any printer. */
const FINE = 1000;
/** Surfaces that lean out further than this need something under them. */
const OVERHANG = Math.SQRT1_2 + 1e-3;

export const KINDS = ['travel', 'outer', 'inner', 'skin', 'infill', 'support'] as const;
export type Kind = (typeof KINDS)[number];
const KIND = Object.fromEntries(KINDS.map((k, i) => [k, i])) as Record<Kind, number>;
/** A point's last number says how the nozzle got there: kind times this, plus the width of the line. */
export const KIND_STEP = 8;

export interface Body {
  /** Corners of the model in mm, standing on z = 0. */
  points: Float64Array;
  /** Three corners for each triangle. */
  corner: Uint32Array;
}

/** Loops around solid ground, as x and y pairs in mm; a hole runs the other way round. */
export interface Region {
  xy: Float64Array;
  /** Where each loop begins, and the end of the last one. */
  starts: number[];
}

export interface FilamentPlan {
  process: 'filament';
  /** x, y, top of the line, and the kind and width of the line that leads here. */
  path: Float32Array;
  /** Seconds from the start at which the nozzle reaches each point. */
  clock: Float64Array;
  /** Index of the point after the last one of each layer. */
  ends: Uint32Array;
  layers: number;
  /** How many real layers each layer here stands for, to keep very large prints manageable. */
  every: number;
  thickness: number;
  seconds: number;
}

export interface ResinPlan {
  process: 'resin';
  /** What the screen shows for each layer. */
  masks: { xy: Float32Array; loops: Uint32Array; ends: Uint32Array };
  /** x, y, foot and top of each support, from the plate up. */
  pillars: Float32Array;
  /** How far the model hangs below the plate when it stands on supports. */
  lift: number;
  raft: number;
  layers: number;
  every: number;
  thickness: number;
  height: number;
  seconds: number;
  /** Seconds each layer here takes, and how many of these are spent on light. */
  steps: Float32Array;
  lit: Float32Array;
}

export type Plan = FilamentPlan | ResinPlan;
type Progress = (share: number) => void;

// --- From triangles to outlines -----------------------------------------------------------

const after = (s: number) => (s % 3 === 2 ? s - 2 : s + 1);

/** Cuts a model into outlines. Neighbouring triangles are found once, so every cut only has to walk along them. */
export class Cutter {
  readonly height: number;
  private body: Body;
  private twin: Int32Array;
  private rule: FillRule;
  private low: Float32Array;
  private high: Float32Array;
  private stamp: Int32Array;
  private cuts = 0;

  constructor(body: Body) {
    this.body = body;
    const { points, corner } = body;
    const count = corner.length / 3;
    this.low = new Float32Array(count);
    this.high = new Float32Array(count);
    this.stamp = new Int32Array(count).fill(-1);
    let top = 0;
    for (let t = 0; t < count; t++) {
      const a = points[corner[t * 3] * 3 + 2], b = points[corner[t * 3 + 1] * 3 + 2], c = points[corner[t * 3 + 2] * 3 + 2];
      this.low[t] = Math.min(a, b, c);
      this.high[t] = Math.max(a, b, c);
      top = Math.max(top, this.high[t]);
    }
    this.height = top;

    // Each side of a triangle is paired with the same side of its neighbour, which runs the other way.
    const sides = corner.length;
    let size = 1;
    while (size < sides * 2) size *= 2;
    const table = new Int32Array(size).fill(-1);
    const twin = (this.twin = new Int32Array(sides).fill(-1));
    let odd = 0;
    for (let s = 0; s < sides; s++) {
      const from = corner[s], to = corner[after(s)];
      const lo = Math.min(from, to), hi = Math.max(from, to);
      let at = (Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca6b)) >>> 0;
      at = (at ^ (at >>> 15)) & (size - 1);
      for (; ; at = (at + 1) & (size - 1)) {
        const other = table[at];
        if (other === -1) {
          table[at] = s;
          break;
        }
        if (other === -2) continue;
        const f = corner[other], g = corner[after(other)];
        if (Math.min(f, g) !== lo || Math.max(f, g) !== hi) continue;
        if (f === from) odd++;
        twin[s] = other;
        twin[other] = s;
        table[at] = -2;
        break;
      }
    }
    // Triangles that face both ways cannot tell inside from outside by their direction; counting crossings can.
    this.rule = odd > sides * 0.002 ? FillRule.EvenOdd : FillRule.NonZero;
  }

  /** The triangles that each of these heights goes through. */
  private spread(heights: number[]) {
    const { low, high } = this, n = heights.length;
    const starts = new Uint32Array(n + 1);
    const first = (z: number) => {
      let a = 0, b = n;
      while (a < b) {
        const m = (a + b) >> 1;
        if (heights[m] <= z) a = m + 1;
        else b = m;
      }
      return a;
    };
    const from = new Uint32Array(low.length), to = new Uint32Array(low.length);
    for (let t = 0; t < low.length; t++) {
      from[t] = first(low[t]);
      to[t] = first(high[t]);
      for (let k = from[t]; k < to[t]; k++) starts[k + 1]++;
    }
    for (let k = 0; k < n; k++) starts[k + 1] += starts[k];
    const list = new Uint32Array(starts[n]), fill = starts.slice();
    for (let t = 0; t < low.length; t++) for (let k = from[t]; k < to[t]; k++) list[fill[k]++] = t;
    return { starts, list };
  }

  /** Outlines at every height, lowest first. Heights have to be in order. */
  cut(heights: number[], each?: (k: number) => void): Region[] {
    const { starts, list } = this.spread(heights);
    return heights.map((z, k) => {
      const region = this.outline(list.subarray(starts[k], starts[k + 1]), z);
      each?.(k);
      return region;
    });
  }

  private outline(triangles: Uint32Array, z: number): Region {
    const { points, corner } = this.body, { twin, stamp } = this;
    const cut = ++this.cuts;
    const loops: Paths64 = [];
    const below = (s: number) => points[corner[s] * 3 + 2] < z;
    const crossing = (s: number) => {
      let a = corner[s] * 3, b = corner[after(s)] * 3;
      // Always worked out from the same end, so both neighbours get exactly the same point.
      if (a > b) [a, b] = [b, a];
      const k = (z - points[a + 2]) / (points[b + 2] - points[a + 2]);
      return {
        x: Math.round((points[a] + (points[b] - points[a]) * k) * FINE),
        y: Math.round((points[a + 1] + (points[b + 1] - points[a + 1]) * k) * FINE),
      };
    };
    /** The side where the cut goes up through a triangle, which leads on with the solid on the left, or down, which leads back. */
    const exit = (t: number, up: boolean) => {
      for (let s = t * 3; s < t * 3 + 3; s++) if (below(s) === up && below(after(s)) !== up) return s;
      return -1;
    };
    const opposite = (t: number, s: number) => {
      for (let o = t * 3; o < t * 3 + 3; o++) if (o !== s && below(o) !== below(after(o))) return o;
      return -1;
    };
    /** Follows the surface from triangle to triangle. Returns whether it came back to where it began. */
    const follow = (first: number, up: boolean, path: Path64) => {
      for (let side = exit(first, up); side >= 0; ) {
        path.push(crossing(side));
        const across = twin[side];
        if (across < 0) return false;
        const t = Math.floor(across / 3);
        if (stamp[t] === cut) return t === first;
        stamp[t] = cut;
        side = opposite(t, across);
      }
      return false;
    };
    for (const first of triangles) {
      if (stamp[first] === cut) continue;
      stamp[first] = cut;
      const path: Path64 = [];
      if (!follow(first, true, path)) {
        // The surface has a gap here: follow it the other way too, then close the outline straight across.
        const back: Path64 = [];
        follow(first, false, back);
        path.unshift(...back.reverse());
      }
      if (path.length > 2) loops.push(path);
    }
    return toRegion(loops.length ? simplifyPaths(union(loops, this.rule), 0.02 * FINE) : []);
  }
}

function toRegion(paths: Paths64): Region {
  let n = 0;
  for (const p of paths) n += p.length;
  const xy = new Float64Array(n * 2), starts = [0];
  let o = 0;
  for (const path of paths) {
    for (const p of path) {
      xy[o++] = p.x / FINE;
      xy[o++] = p.y / FINE;
    }
    starts.push(o / 2);
  }
  return { xy, starts };
}

function toPaths({ xy, starts }: Region): Paths64 {
  const paths: Paths64 = [];
  for (let l = 0; l + 1 < starts.length; l++) {
    const path: Path64 = [];
    for (let i = starts[l]; i < starts[l + 1]; i++) path.push({ x: Math.round(xy[i * 2] * FINE), y: Math.round(xy[i * 2 + 1] * FINE) });
    paths.push(path);
  }
  return paths;
}

const grow = (paths: Paths64, by: number): Paths64 =>
  paths.length ? simplifyPaths(inflatePaths(paths, by * FINE, JoinType.Miter, EndType.Polygon, 2), 0.012 * FINE) : [];

// --- Lines through regions ---------------------------------------------------------------------

/** Stretches of parallel lines that lie inside a region: for each line, pairs of where they begin and end. */
type Spans = number[][];

/** `ux, uy` is the direction of the lines; line number j lies at (j + 0.5) * gap across it. */
export function scan(region: Region, ux: number, uy: number, gap: number, first: number, count: number): Spans {
  const spans: Spans = Array.from({ length: count }, () => []);
  const { xy, starts } = region;
  for (let l = 0; l + 1 < starts.length; l++) {
    const end = starts[l + 1], p = end - 1;
    let pu = xy[p * 2] * ux + xy[p * 2 + 1] * uy, pv = -xy[p * 2] * uy + xy[p * 2 + 1] * ux;
    for (let i = starts[l]; i < end; i++) {
      const u = xy[i * 2] * ux + xy[i * 2 + 1] * uy, v = -xy[i * 2] * uy + xy[i * 2 + 1] * ux;
      const lo = Math.min(pv, v), hi = Math.max(pv, v);
      for (let j = Math.ceil(lo / gap - 0.5); (j + 0.5) * gap < hi; j++) {
        const at = (j + 0.5) * gap;
        if (at < lo || j < first || j >= first + count) continue;
        spans[j - first].push(pu + ((at - pv) / (v - pv)) * (u - pu));
      }
      pu = u;
      pv = v;
    }
  }
  for (const s of spans) {
    s.sort((a, b) => a - b);
    if (s.length % 2) s.pop();
  }
  return spans;
}

export function overlap(a: number[], b: number[]) {
  const out: number[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const from = Math.max(a[i], b[j]), to = Math.min(a[i + 1], b[j + 1]);
    if (to > from) out.push(from, to);
    if (a[i + 1] < b[j + 1]) i += 2;
    else j += 2;
  }
  return out;
}

export function without(a: number[], b: number[]) {
  const out: number[] = [];
  for (let i = 0; i < a.length; i += 2) {
    let from = a[i];
    for (let k = 0; k < b.length && b[k] < a[i + 1]; k += 2) {
      if (b[k + 1] <= from) continue;
      if (b[k] > from) out.push(from, b[k]);
      from = b[k + 1];
    }
    if (from < a[i + 1]) out.push(from, a[i + 1]);
  }
  return out;
}

interface Line {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

/** Chains lines that lie next to each other, so that the nozzle goes back and forth instead of jumping around. */
function weave(spans: Spans, ux: number, uy: number, gap: number, first: number, shortest: number): Line[][] {
  const done: Line[][] = [];
  let open: { lines: Line[]; from: number; to: number }[] = [];
  for (let j = 0; j < spans.length; j++) {
    const v = (first + j + 0.5) * gap, s = spans[j];
    const fresh: typeof open = [];
    for (let i = 0; i < s.length; i += 2) {
      const from = s[i], to = s[i + 1];
      if (to - from < shortest) continue;
      const line = { ax: from * ux - v * uy, ay: from * uy + v * ux, bx: to * ux - v * uy, by: to * uy + v * ux };
      const at = open.findIndex((c) => c.from < to && c.to > from);
      if (at < 0) {
        fresh.push({ lines: [line], from, to });
        continue;
      }
      const [{ lines }] = open.splice(at, 1), last = lines[lines.length - 1];
      const flip = Math.hypot(last.bx - line.bx, last.by - line.by) < Math.hypot(last.bx - line.ax, last.by - line.ay);
      lines.push(flip ? { ax: line.bx, ay: line.by, bx: line.ax, by: line.ay } : line);
      fresh.push({ lines, from, to });
    }
    for (const c of open) done.push(c.lines);
    open = fresh;
  }
  return [...done, ...open.map((c) => c.lines)];
}

function extent(region: Region, ux: number, uy: number) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < region.xy.length; i += 2) {
    const v = -region.xy[i] * uy + region.xy[i + 1] * ux;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return [lo, hi];
}

// --- What has to be held up -------------------------------------------------------------------------

export interface Column {
  x: number;
  y: number;
  /** Where the support stands, and the surface it holds. */
  foot: number;
  top: number;
}

/**
 * Looks for free space below leaning surfaces, in columns `step` apart along rows `gap` apart.
 * With `fromPlate`, what lies flat on the plate counts too, as it does once the part is lifted off it.
 */
export function findSupports({ points, corner }: Body, gap: number, step: number, least: number, fromPlate = false): Column[][] {
  const cells = new Map<number, Map<number, number[]>>();
  let volume = 0;
  for (let t = 0; t < corner.length; t += 3) {
    const a = corner[t] * 3, b = corner[t + 1] * 3, c = corner[t + 2] * 3;
    const ux = points[b] - points[a], uy = points[b + 1] - points[a + 1], uz = points[b + 2] - points[a + 2];
    const wx = points[c] - points[a], wy = points[c + 1] - points[a + 1], wz = points[c + 2] - points[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    volume += nz * (points[a + 2] + points[b + 2] + points[c + 2]);
    if (Math.abs(nz) < 1e-12) continue;
    const lean = nz / Math.hypot(nx, ny, nz);
    const lo = Math.min(points[a + 1], points[b + 1], points[c + 1]), hi = Math.max(points[a + 1], points[b + 1], points[c + 1]);
    for (let row = Math.ceil(lo / gap - 0.5); (row + 0.5) * gap < hi; row++) {
      const y = (row + 0.5) * gap;
      let from = Infinity, to = -Infinity;
      for (let side = 0; side < 3; side++) {
        let p = side === 0 ? a : side === 1 ? b : c, q = side === 0 ? b : side === 1 ? c : a;
        // Always worked out from the same end, so a column on a shared edge belongs to exactly one triangle.
        if (p > q) [p, q] = [q, p];
        const py = points[p + 1], qy = points[q + 1];
        if (py <= y === qy <= y) continue;
        const x = points[p] + ((y - py) / (qy - py)) * (points[q] - points[p]);
        from = Math.min(from, x);
        to = Math.max(to, x);
      }
      for (let col = Math.ceil(from / step - 0.5); (col + 0.5) * step < to; col++) {
        const x = (col + 0.5) * step;
        const z = points[a + 2] - (nx * (x - points[a]) + ny * (y - points[a + 1])) / nz;
        let line = cells.get(row);
        if (!line) cells.set(row, (line = new Map()));
        const cell = line.get(col);
        if (cell) cell.push(z, lean);
        else line.set(col, [z, lean]);
      }
    }
  }
  // In some files all faces point inwards.
  const sign = volume < 0 ? -1 : 1;
  const rows: Column[][] = [];
  for (const [row, line] of [...cells].sort((a, b) => a[0] - b[0])) {
    const found: Column[] = [];
    for (const [col, cell] of [...line].sort((a, b) => a[0] - b[0])) {
      const hits: [number, number][] = [];
      for (let i = 0; i < cell.length; i += 2) hits.push([cell[i], cell[i + 1]]);
      hits.sort((a, b) => a[0] - b[0]);
      let depth = 0, floor = 0;
      for (const [z, lean] of hits) {
        const down = -lean * sign;
        if (down <= 0) {
          depth = Math.max(0, depth - 1);
          if (depth === 0) floor = Math.max(floor, z);
          continue;
        }
        const held = down > OVERHANG && z - floor > least;
        if (depth === 0 && (held || (fromPlate && floor === 0 && z < least && down > 0.2))) {
          found.push({ x: (col + 0.5) * step, y: (row + 0.5) * gap, foot: floor, top: z });
        }
        depth++;
      }
    }
    if (found.length) rows.push(found);
  }
  return rows;
}

// --- Filament -----------------------------------------------------------------------------------------

/** Collects the way of the nozzle. */
class Way {
  points: number[] = [];
  x = 0;
  y = 0;
  z = 0;
  moveTo(x: number, y: number) {
    if (Math.hypot(x - this.x, y - this.y) > 1e-4) this.push(x, y, 0);
  }
  lineTo(x: number, y: number, kind: Kind, width: number) {
    this.push(x, y, KIND[kind] * KIND_STEP + width);
  }
  private push(x: number, y: number, how: number) {
    this.points.push(x, y, this.z, how);
    this.x = x;
    this.y = y;
  }
}

/** Lines for holding up the print are further apart than its walls and easy to break off. */
const SUPPORT_GAP = 2.6, SUPPORT_STEP = 0.6;

interface Slicer {
  regions: Region[];
  settings: FilamentSettings;
  thickness: number;
  supports: Column[][];
  /** How many layers of this thickness make up a solid top or bottom. */
  skin: number;
}

function addLoops(way: Way, loops: Paths64, kind: Kind, width: number) {
  const left = loops.filter((l) => l.length > 2);
  // Each loop starts at its rearmost corner, so that the seams line up.
  const seams = left.map((loop) => {
    let at = 0;
    for (let i = 1; i < loop.length; i++) {
      if (loop[i].y > loop[at].y + 5 || (loop[i].y > loop[at].y - 5 && loop[i].x < loop[at].x)) at = i;
    }
    return at;
  });
  while (left.length) {
    let best = 0, near = Infinity;
    for (let i = 0; i < left.length; i++) {
      const p = left[i][seams[i]], d = (p.x / FINE - way.x) ** 2 + (p.y / FINE - way.y) ** 2;
      if (d < near) {
        near = d;
        best = i;
      }
    }
    const [loop] = left.splice(best, 1), [seam] = seams.splice(best, 1);
    way.moveTo(loop[seam].x / FINE, loop[seam].y / FINE);
    for (let i = 1; i <= loop.length; i++) {
      const p = loop[(seam + i) % loop.length];
      way.lineTo(p.x / FINE, p.y / FINE, kind, width);
    }
  }
}

/** Lines of a chain that end less than `joined` from where the next one starts are printed in one go. */
function addLines(way: Way, chains: Line[][], kind: Kind, width: number, joined: number) {
  const left = chains.filter((c) => c.length);
  while (left.length) {
    let best = 0, near = Infinity, back = false;
    for (let i = 0; i < left.length; i++) {
      const a = left[i][0], b = left[i][left[i].length - 1];
      const da = (a.ax - way.x) ** 2 + (a.ay - way.y) ** 2, db = (b.bx - way.x) ** 2 + (b.by - way.y) ** 2;
      if (Math.min(da, db) < near) {
        near = Math.min(da, db);
        best = i;
        back = db < da;
      }
    }
    let [chain] = left.splice(best, 1);
    if (back) chain = chain.reverse().map((l) => ({ ax: l.bx, ay: l.by, bx: l.ax, by: l.ay }));
    chain.forEach((l, i) => {
      if (i && Math.hypot(l.ax - way.x, l.ay - way.y) < joined) way.lineTo(l.ax, l.ay, kind, width);
      else way.moveTo(l.ax, l.ay);
      way.lineTo(l.bx, l.by, kind, width);
    });
  }
}

function printSupports(way: Way, { supports, settings, thickness }: Slicer, middle: number) {
  const near = SUPPORT_STEP * 1.5;
  for (const row of supports) {
    const runs: Line[][] = [];
    let from = NaN, last = NaN;
    const finish = () => {
      if (last - from > near) runs.push([{ ax: from, ay: row[0].y, bx: last, by: row[0].y }]);
      from = NaN;
    };
    for (const c of row) {
      if (middle < c.foot || middle > c.top - thickness) continue;
      if (!(c.x - last < near)) finish();
      if (Number.isNaN(from)) from = c.x;
      last = c.x;
    }
    finish();
    addLines(way, runs, 'support', settings.lineWidth, 0);
  }
}

function printLayer(way: Way, slicer: Slicer, k: number) {
  const { regions, settings, thickness, skin } = slicer;
  const width = settings.lineWidth, region = regions[k];
  way.z = (k + 1) * thickness;
  printSupports(way, slicer, (k + 0.5) * thickness);
  if (!region.xy.length) return;

  const paths = toPaths(region);
  const walls = Math.round(settings.walls);
  const rings: Paths64[] = [];
  for (let w = 0; w < walls; w++) {
    const ring = grow(paths, -(w + 0.5) * width);
    if (!ring.length) break;
    rings.push(ring);
  }
  for (let w = rings.length - 1; w >= 0; w--) addLoops(way, rings[w], w ? 'inner' : 'outer', width);
  if (rings.length < walls) return;

  const inside = walls ? toRegion(grow(paths, -(walls - 0.1) * width)) : region;
  if (!inside.xy.length) return;
  const dense = settings.infill >= 99;
  const fill = (angle: number, gap: number, solid: boolean) => {
    const ux = Math.cos(angle), uy = Math.sin(angle);
    const [lo, hi] = extent(inside, ux, uy);
    const first = Math.ceil(lo / gap - 0.5), count = Math.max(0, Math.ceil(hi / gap - 0.5) - first);
    const spans = scan(inside, ux, uy, gap, first, count);
    if (dense) return weave(spans, ux, uy, gap, first, width);
    // Where solid layers above and below cover this one, it only needs infill.
    let covered: Spans | null = null;
    for (let d = 1; d <= skin; d++) {
      for (const side of [k - d, k + d]) {
        const there = regions[side];
        const s: Spans = there ? scan(there, ux, uy, gap, first, count) : spans.map(() => []);
        covered = covered ? covered.map((c, j) => overlap(c, s[j])) : s;
      }
    }
    const part = spans.map((s, j) => {
      if (!covered) return solid ? [] : s;
      return solid ? without(s, covered[j]) : overlap(s, covered[j]);
    });
    return weave(part, ux, uy, gap, first, solid ? width * 0.8 : width * 2);
  };
  addLines(way, fill(k % 2 ? Math.PI / 4 : -Math.PI / 4, width, true), 'skin', width, width * 3);
  if (!dense && settings.infill > 0) {
    const gap = (2 * width * 100) / settings.infill;
    addLines(way, fill(Math.PI / 4, gap, false), 'infill', width, 0);
    addLines(way, fill(-Math.PI / 4, gap, false), 'infill', width, 0);
  }
}

/** `most` is the number of points that can be shown well; a print with more gets thicker layers. */
export function sliceFilament(body: Body, settings: FilamentSettings, most: number, progress: Progress = () => {}): FilamentPlan {
  const cutter = new Cutter(body);
  const layers = Math.max(1, Math.round(cutter.height / settings.layerHeight));
  if (layers > 60_000) throw new Error('This print would have too many layers to simulate. Check the size of the model and the layer height.');
  progress(0.04);
  const supports = settings.supports ? findSupports(body, SUPPORT_GAP, SUPPORT_STEP, settings.layerHeight * 2.5) : [];
  const prepare = (every: number, shown: number, each?: (k: number) => void): Slicer => {
    const thickness = settings.layerHeight * every;
    const heights = Array.from({ length: shown }, (_, k) => (k + 0.5) * thickness + 1e-5);
    const skin = settings.topBottomLayers > 0 ? Math.max(1, Math.round(settings.topBottomLayers / every)) : 0;
    return { regions: cutter.cut(heights, each), settings, thickness, supports, skin };
  };

  // A few layers tried out first tell how much there will be to show.
  let every = 1;
  if (layers > 30) {
    const coarse = Math.max(1, Math.floor(layers / 24));
    const trial = prepare(coarse, Math.max(1, Math.floor(layers / coarse)));
    const way = new Way();
    for (let k = 0; k < trial.regions.length; k++) printLayer(way, trial, k);
    every = Math.max(1, Math.ceil(((way.points.length / 4) * coarse) / most));
  }
  const shown = Math.max(1, Math.round(layers / every));
  progress(0.1);
  const slicer = prepare(every, shown, (k) => k % 8 === 0 && progress(0.1 + (0.35 * k) / shown));

  const way = new Way();
  const ends = new Uint32Array(shown);
  for (let k = 0; k < shown; k++) {
    printLayer(way, slicer, k);
    ends[k] = way.points.length / 4;
    if (k % 8 === 0) progress(0.45 + (0.5 * k) / shown);
  }
  const path = new Float32Array(way.points);
  const clock = planMoves(path, ends, settings);
  if (every > 1) for (let i = 0; i < clock.length; i++) clock[i] *= every;
  progress(1);
  return { process: 'filament', path, clock, ends, layers, every, thickness: slicer.thickness, seconds: clock[clock.length - 1] ?? 0 };
}

// --- Resin ------------------------------------------------------------------------------------------------

const PILLAR = { gap: 4.5, radius: 0.55, lift: 5, raft: 1 };

const circle = (x: number, y: number, r: number): Path64 =>
  Array.from({ length: 12 }, (_, i) => ({
    x: Math.round((x + r * Math.cos((i / 6) * Math.PI)) * FINE),
    y: Math.round((y + r * Math.sin((i / 6) * Math.PI)) * FINE),
  }));

/** `most` is the number of layers worth showing; a print with more gets thicker ones. */
export function sliceResin(body: Body, settings: ResinSettings, most: number, progress: Progress = () => {}): ResinPlan {
  const cutter = new Cutter(body);
  let pillars: Column[] = [];
  if (settings.supportPct > 0) {
    // Once anything needs support, the whole part is lifted off the plate and stands on supports.
    const needed = findSupports(body, PILLAR.gap, PILLAR.gap, 1).some((row) => row.length);
    if (needed) pillars = findSupports(body, PILLAR.gap, PILLAR.gap, 1, true).flat();
  }
  progress(0.08);
  const lift = pillars.length ? PILLAR.lift : 0;
  const height = cutter.height + lift;
  const layers = Math.max(1, Math.round(height / settings.layerHeight));
  if (layers > 200_000) throw new Error('This print would have too many layers to simulate. Check the size of the model and the layer height.');
  const every = Math.max(1, Math.ceil(layers / most)), shown = Math.max(1, Math.round(layers / every));
  const thickness = height / shown;
  const heights = Array.from({ length: shown }, (_, k) => (k + 0.5) * thickness + 1e-5);
  const solid = heights.filter((z) => z > lift).map((z) => z - lift);
  const regions = cutter.cut(solid, (k) => k % 8 === 0 && progress(0.08 + (0.5 * k) / solid.length));
  const skipped = shown - solid.length;

  const xy: number[] = [], loops: number[] = [], ends = new Uint32Array(shown);
  const raft = pillars.length ? union(pillars.filter((p) => p.foot === 0).map((p) => circle(p.x, p.y, PILLAR.gap * 0.8)), FillRule.NonZero) : [];
  const deep = Math.max(1, Math.round(settings.wall / thickness));
  for (let k = 0; k < shown; k++) {
    const here = regions[k - skipped], z = heights[k];
    const paths: Paths64 = here ? toPaths(here) : [];
    if (settings.hollow && paths.length) {
      // Hollow where the wall is thick enough sideways as well as above and below.
      const above = regions[k - skipped + deep], below = regions[k - skipped - deep];
      if (above?.xy.length && below?.xy.length) {
        const core = [here, above, below]
          .map((r) => grow(toPaths(r), -settings.wall))
          .reduce((a, b) => (a.length && b.length ? intersect(a, b, FillRule.NonZero) : []));
        paths.push(...core.map((p) => [...p].reverse()));
      }
    }
    if (z < PILLAR.raft && raft.length) paths.push(...raft);
    else {
      for (const p of pillars) {
        const top = p.top + lift, foot = p.foot ? p.foot + lift : 0;
        if (z > foot && z < top) paths.push(circle(p.x, p.y, PILLAR.radius * Math.min(1, 0.45 + (top - z) / 2.5)));
      }
    }
    for (const path of paths) {
      loops.push(xy.length / 2);
      for (const p of path) xy.push(p.x / FINE, p.y / FINE);
    }
    ends[k] = loops.length;
    if (k % 8 === 0) progress(0.6 + (0.4 * k) / shown);
  }
  loops.push(xy.length / 2);

  const steps = new Float32Array(shown), lit = new Float32Array(shown);
  let seconds = 0;
  for (let i = 0; i < layers; i++) {
    const k = Math.min(shown - 1, Math.floor((i * shown) / layers));
    const light = i < settings.bottomLayers ? settings.bottomExposure : settings.exposure;
    lit[k] += light;
    steps[k] += light + settings.lift;
    seconds += light + settings.lift;
  }
  progress(1);
  return {
    process: 'resin',
    masks: { xy: new Float32Array(xy), loops: new Uint32Array(loops), ends },
    pillars: new Float32Array(pillars.flatMap((p) => [p.x, p.y, p.foot ? p.foot + lift : 0, p.top + lift])),
    lift, raft: pillars.length ? PILLAR.raft : 0, layers, every, thickness, height, seconds, steps, lit,
  };
}
