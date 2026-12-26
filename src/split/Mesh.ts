import { tableSize } from '../../shared/mesh.ts';
import type { Vec3 } from '../../shared/types.ts';
import { cross, fill, frameOf, onto, unit, type Ring } from './flat.ts';

/** The corner after this one in the same triangle. Corner numbers also stand for the edge that starts there. */
export const after = (h: number) => (h % 3 === 2 ? h - 2 : h + 1);

export interface Source {
  positions: Float32Array;
  /** Vertex number for each corner, and one corner of each vertex. */
  corner: Uint32Array;
  vertexCorner: Uint32Array;
  /** Turns, scales and moves the model so that it stands on the plate, in millimetres. */
  matrix: ArrayLike<number>;
}

/** Triangles that know their neighbours, with room to add more. */
export class Mesh {
  /** Three vertices for each triangle, anticlockwise seen from outside. */
  tri: Int32Array;
  /** For each edge, the same edge in the triangle next to it, or -1 where there is none. */
  twin: Int32Array;
  /** The triangle of the file that this one is a piece of, or -1. */
  origin: Int32Array;
  /** 0 for the surface of the model. Faces where region i was cut have 2i+1 on the side the cut points away from, 2i+2 on the other. */
  tag: Int32Array;
  /** Which separate body it belongs to. */
  shell: Int32Array;
  xyz: Float64Array;
  triangles: number;
  vertices: number;

  constructor(triangles: number, vertices: number, room = 0) {
    this.triangles = triangles;
    this.vertices = vertices;
    this.tri = new Int32Array((triangles + room) * 3);
    this.twin = new Int32Array((triangles + room) * 3).fill(-1);
    this.origin = new Int32Array(triangles + room).fill(-1);
    this.tag = new Int32Array(triangles + room);
    this.shell = new Int32Array(triangles + room);
    this.xyz = new Float64Array((vertices + room) * 3);
  }

  copy(): Mesh {
    const room = 4096 + (this.triangles >> 4);
    const to = new Mesh(this.triangles, this.vertices, room);
    to.tri.set(this.tri.subarray(0, this.triangles * 3));
    to.twin.set(this.twin.subarray(0, this.triangles * 3));
    to.origin.set(this.origin.subarray(0, this.triangles));
    to.tag.set(this.tag.subarray(0, this.triangles));
    to.shell.set(this.shell.subarray(0, this.triangles));
    to.xyz.set(this.xyz.subarray(0, this.vertices * 3));
    return to;
  }

  private grow() {
    const more = (old: Int32Array, length: number) => {
      const made = new Int32Array(length);
      made.set(old);
      return made;
    };
    if (this.origin.length === this.triangles) {
      const room = this.triangles + Math.max(4096, this.triangles >> 2);
      this.tri = more(this.tri, room * 3);
      this.twin = more(this.twin, room * 3);
      this.origin = more(this.origin, room);
      this.tag = more(this.tag, room);
      this.shell = more(this.shell, room);
    }
    if (this.xyz.length < (this.vertices + 1) * 3) {
      const old = this.xyz;
      this.xyz = new Float64Array(old.length + Math.max(4096, this.vertices >> 2) * 3);
      this.xyz.set(old);
    }
  }

  addVertex(p: Vec3) {
    this.grow();
    this.xyz.set(p, this.vertices * 3);
    return this.vertices++;
  }
  addTriangle(a: number, b: number, c: number, origin: number, tag: number, shell: number) {
    this.grow();
    const t = this.triangles++;
    this.set(t, a, b, c);
    this.origin[t] = origin;
    this.tag[t] = tag;
    this.shell[t] = shell;
    return t;
  }
  set(t: number, a: number, b: number, c: number) {
    const h = t * 3;
    this.tri[h] = a;
    this.tri[h + 1] = b;
    this.tri[h + 2] = c;
    this.twin[h] = this.twin[h + 1] = this.twin[h + 2] = -1;
  }
  point(v: number): Vec3 {
    return [this.xyz[v * 3], this.xyz[v * 3 + 1], this.xyz[v * 3 + 2]];
  }
  /** Puts a new point in the middle of an edge, which makes two triangles of each one next to it. Returns those that are new. */
  halve(h: number): number[] {
    const o = this.twin[h], made: number[] = [];
    const a = this.tri[h], b = this.tri[after(h)];
    const p = this.point(a), q = this.point(b);
    const m = this.addVertex([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
    const pair = (x: number, y: number) => {
      this.twin[x] = y;
      if (y >= 0) this.twin[y] = x;
    };
    const split = (e: number, end: number) => {
      const t = (e / 3) | 0, f = after(e), beyond = this.twin[f];
      const n = this.addTriangle(m, end, this.tri[after(f)], this.origin[t], this.tag[t], this.shell[t]) * 3;
      this.tri[f] = m;
      pair(n + 1, beyond);
      pair(n + 2, f);
      made.push(n / 3);
      return n;
    };
    const n = split(h, b);
    if (o >= 0) {
      const u = split(o, a);
      pair(o, n);
      pair(h, u);
    }
    return made;
  }
  /** The longest edge of a triangle, and its length squared. */
  longest(t: number): [number, number] {
    let best = -1, most = -1;
    for (let k = 0; k < 3; k++) {
      const h = t * 3 + k, a = this.tri[h] * 3, b = this.tri[after(h)] * 3, x = this.xyz;
      const long = (x[a] - x[b]) ** 2 + (x[a + 1] - x[b + 1]) ** 2 + (x[a + 2] - x[b + 2]) ** 2;
      if (long > most) [most, best] = [long, h];
    }
    return [best, most];
  }

  /** Exporters leave triangles squashed to a line where a shape comes to a point; they join nothing. */
  flat(t: number) {
    const a = this.tri[t * 3], b = this.tri[t * 3 + 1], c = this.tri[t * 3 + 2];
    return a === b || b === c || a === c;
  }

  /** Six times the volume under one triangle. */
  under(t: number) {
    const { tri, xyz } = this;
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    return (
      xyz[a] * (xyz[b + 1] * xyz[c + 2] - xyz[b + 2] * xyz[c + 1]) -
      xyz[a + 1] * (xyz[b] * xyz[c + 2] - xyz[b + 2] * xyz[c]) +
      xyz[a + 2] * (xyz[b] * xyz[c + 1] - xyz[b + 1] * xyz[c])
    );
  }

  /** Finds the neighbours of these edges among themselves. */
  join(edges: Iterable<number>) {
    const { tri, twin } = this;
    const waiting = new Map<number, number[]>();
    const key = (a: number, b: number) => a * 134217728 + b;
    for (const h of edges) {
      const a = tri[h], b = tri[after(h)];
      if (a === b) continue;
      const other = waiting.get(key(b, a))?.pop();
      if (other !== undefined) {
        twin[h] = other;
        twin[other] = h;
      } else {
        const list = waiting.get(key(a, b));
        if (list) list.push(h);
        else waiting.set(key(a, b), [h]);
      }
    }
  }

  /** Finds all neighbours. Returns how many edges have none. */
  joinAll() {
    const { tri, twin } = this;
    const n = this.triangles * 3;
    const size = tableSize(n >> 1);
    const first = new Int32Array(size).fill(-1), next = new Int32Array(n);
    twin.fill(-1);
    let open = 0;
    for (let h = 0; h < n; h++) {
      if (h % 3 === 0 && this.flat(h / 3)) {
        h += 2;
        continue;
      }
      const a = tri[h], b = tri[after(h)];
      const lo = a < b ? a : b, hi = a < b ? b : a;
      let k = (Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca77)) >>> 0;
      k = (k ^ (k >>> 13)) & (size - 1);
      let e = first[k];
      while (e >= 0 && !(twin[e] < 0 && tri[e] === b && tri[after(e)] === a)) e = next[e];
      if (e >= 0) {
        twin[e] = h;
        twin[h] = e;
        open--;
      } else {
        next[h] = first[k];
        first[k] = h;
        open++;
      }
    }
    return open;
  }

  /** Numbers the pieces that hang together. */
  pieces() {
    const { twin } = this;
    const of = new Int32Array(this.triangles).fill(-1);
    const stack = new Int32Array(this.triangles);
    let count = 0;
    for (let s = 0; s < this.triangles; s++) {
      if (of[s] >= 0 || this.flat(s)) continue;
      let top = 0;
      stack[top++] = s;
      of[s] = count;
      while (top) {
        const t = stack[--top];
        for (let k = 0; k < 3; k++) {
          const o = twin[t * 3 + k];
          if (o < 0) continue;
          const u = (o / 3) | 0;
          if (of[u] >= 0) continue;
          of[u] = count;
          stack[top++] = u;
        }
      }
      count++;
    }
    return { of, count };
  }
}

export interface Solid {
  mesh: Mesh;
  /** Triangles of the file come first, in its order; those that close holes come after. */
  read: number;
  shells: number;
  volume: number;
  /** Edges that are still open after closing holes. 0 means every part will be watertight. */
  open: number;
  /** Edges that were open in the file. */
  holes: number;
  /** Corner to corner. */
  size: number;
}

/** Reads the model as it stands on the plate, turns all faces outwards and closes its holes. */
export function makeSolid({ corner, vertexCorner, positions, matrix: m }: Source): Solid {
  const read = corner.length / 3;
  const mesh = new Mesh(read, vertexCorner.length);
  const { tri, xyz } = mesh;
  tri.set(corner);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < vertexCorner.length; v++) {
    const i = vertexCorner[v] * 3, x = positions[i], y = positions[i + 1], z = positions[i + 2];
    for (let k = 0; k < 3; k++) {
      const p = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
      xyz[v * 3 + k] = p;
      min[k] = Math.min(min[k], p);
      max[k] = Math.max(max[k], p);
    }
  }
  for (let t = 0; t < read; t++) mesh.origin[t] = t;
  const size = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);

  let open = mesh.joinAll();
  if (open && turnAlike(mesh)) open = mesh.joinAll();
  const total = () => {
    let sum = 0;
    for (let t = 0; t < mesh.triangles; t++) sum += mesh.under(t);
    return sum / 6;
  };
  if (total() < 0) {
    for (let t = 0; t < read; t++) turn(mesh, t);
    open = mesh.joinAll();
  }
  const holes = open;
  if (open && open < 300_000) open -= closeHoles(mesh);
  const { of, count } = mesh.pieces();
  mesh.shell.set(of);
  return { mesh, read, shells: count, volume: total(), open, holes, size };
}

const turn = (mesh: Mesh, t: number) => {
  const b = mesh.tri[t * 3 + 1];
  mesh.tri[t * 3 + 1] = mesh.tri[t * 3 + 2];
  mesh.tri[t * 3 + 2] = b;
};

/** Some files have faces that look the wrong way. Neighbours tell which ones. Returns whether any were turned. */
function turnAlike(mesh: Mesh): boolean {
  const { tri, twin } = mesh;
  const same = new Map<number, number>();
  const partner = new Map<number, number>();
  for (let h = 0; h < mesh.triangles * 3; h++) {
    if (twin[h] >= 0 || mesh.flat((h / 3) | 0)) continue;
    const key = tri[h] * 134217728 + tri[after(h)];
    const other = same.get(key);
    if (other === undefined) same.set(key, h);
    else {
      partner.set(h, other);
      partner.set(other, h);
      same.delete(key);
    }
  }
  if (!partner.size) return false;
  const way = new Int8Array(mesh.triangles);
  let any = false;
  for (let s = 0; s < mesh.triangles; s++) {
    if (way[s] || mesh.flat(s)) continue;
    const found = [s];
    way[s] = 1;
    let turned = 0;
    for (let i = 0; i < found.length; i++) {
      const t = found[i];
      if (way[t] < 0) turned++;
      for (let k = 0; k < 3; k++) {
        const h = t * 3 + k, o = twin[h] >= 0 ? twin[h] : partner.get(h);
        if (o === undefined) continue;
        const u = (o / 3) | 0;
        if (way[u]) continue;
        way[u] = twin[h] >= 0 ? way[t] : -way[t];
        found.push(u);
      }
    }
    if (!turned) continue;
    // The larger part of it is taken to be right, unless that turns the body inside out.
    let volume = 0;
    for (const t of found) volume += mesh.under(t) * way[t];
    const flip = Math.abs(volume) > 1e-9 ? volume < 0 : turned * 2 > found.length;
    for (const t of found) if (way[t] < 0 !== flip) turn(mesh, t);
    any = true;
  }
  return any;
}

/** Covers holes in the surface. Returns how many edges found a neighbour that way. */
function closeHoles(mesh: Mesh): number {
  const { twin } = mesh;
  const from = new Map<number, number[]>();
  const loose: number[] = [];
  for (let h = 0; h < mesh.triangles * 3; h++) {
    if (twin[h] >= 0 || mesh.flat((h / 3) | 0)) continue;
    // The face that is missing has this edge the other way round.
    const b = mesh.tri[after(h)];
    const list = from.get(b);
    if (list) list.push(mesh.tri[h]);
    else from.set(b, [mesh.tri[h]]);
    loose.push(h);
  }
  const close = (way: number[]) => {
    if (way.length < 3) return;
    const points = way.map((v) => mesh.point(v));
    const n: Vec3 = [0, 0, 0];
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      const c = cross([p[0] - points[0][0], p[1] - points[0][1], p[2] - points[0][2]], [q[0] - points[0][0], q[1] - points[0][1], q[2] - points[0][2]]);
      for (let k = 0; k < 3; k++) n[k] += c[k];
    });
    const frame = frameOf(points[0], Math.hypot(...n) > 0 ? unit(n) : [0, 0, 1]);
    const ring: Ring = points.flatMap((p) => onto(frame, p));
    const made = fill([ring]);
    for (let i = 0; i < made.length; i += 3) {
      const t = mesh.addTriangle(way[made[i]], way[made[i + 1]], way[made[i + 2]], -1, 0, 0);
      loose.push(t * 3, t * 3 + 1, t * 3 + 2);
    }
  };
  for (const [start, ends] of from) {
    while (ends.length) {
      const way = [start], place = new Map([[start, 0]]);
      for (;;) {
        const to = from.get(way.at(-1)!)?.pop();
        if (to === undefined) break;
        const met = place.get(to);
        if (met === undefined) {
          place.set(to, way.length);
          way.push(to);
          continue;
        }
        // Back at a point it went through before: that much is a hole of its own.
        const hole = way.splice(met + 1);
        for (const v of hole) place.delete(v);
        close([to, ...hole]);
        if (!met) break;
      }
    }
  }
  mesh.join(loose);
  let closed = 0;
  for (const h of loose) if (mesh.twin[h] >= 0 && h < mesh.triangles * 3 && mesh.origin[(h / 3) | 0] >= 0) closed++;
  return closed;
}
