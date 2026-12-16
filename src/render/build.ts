import { Matrix4, Quaternion, Vector3 } from 'three';

export interface Material {
  color: string | [number, number, number];
  roughness: number;
  metal?: number;
  coat?: number;
  coatRoughness?: number;
  /** Share of the light that shines through, for leaves and paper. */
  leaf?: number;
  texture?: TextureName;
  /** Size of one tile of the texture in mm. */
  tile?: number;
  bump?: number;
  glow?: [number, number, number];
  /** Distance between ridges, such as the pages of a book or wound filament. */
  ridge?: number;
}

export const TEXTURES = ['oak', 'weathered', 'plaster', 'linen', 'rings', 'bark', 'moss', 'concrete'] as const;
export type TextureName = (typeof TEXTURES)[number];

export type Spot = [number, number, number];

/** Collects the triangles of a scene, with smooth normals and positions on the texture in mm. */
export class Builder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  ids: number[] = [];
  materials: Material[] = [];
  private at = new Matrix4();
  private turn = new Matrix4();
  private random: () => number;

  constructor(seed: number) {
    this.random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  between(a: number, b: number) {
    return a + (b - a) * this.random();
  }

  material(m: Material) {
    this.materials.push(m);
    return this.materials.length - 1;
  }

  /** Everything built inside is moved and turned together; angles in degrees, around x, then y, then z. */
  place(spot: Spot, angles: Spot, build: () => void, scale = 1) {
    const before = this.at.clone();
    const q = new Quaternion();
    for (const [k, axis] of [[0, new Vector3(1, 0, 0)], [1, new Vector3(0, 1, 0)], [2, new Vector3(0, 0, 1)]] as const) {
      q.premultiply(new Quaternion().setFromAxisAngle(axis, (angles[k] * Math.PI) / 180));
    }
    this.at.multiply(new Matrix4().compose(new Vector3(...spot), q, new Vector3(scale, scale, scale)));
    this.turn.extractRotation(this.at);
    build();
    this.at = before;
    this.turn.extractRotation(this.at);
  }

  /** A surface given point by point: `point(i, j)` returns position, normal and place on the texture. */
  grid(columns: number, rows: number, id: number, point: (i: number, j: number) => { p: Vector3; n: Vector3; u: number; v: number }) {
    const line = (j: number) =>
      Array.from({ length: columns + 1 }, (_, i) => {
        const q = point(i, j);
        return { p: q.p.applyMatrix4(this.at), n: q.n.transformDirection(this.turn), u: q.u, v: q.v };
      });
    let before = line(0);
    for (let j = 1; j <= rows; j++) {
      const now = line(j);
      for (let i = 0; i < columns; i++) {
        const [a, b, c, d] = [before[i], before[i + 1], now[i + 1], now[i]];
        this.triangle([a, b, c], id);
        this.triangle([a, c, d], id);
      }
      before = now;
    }
  }

  private triangle(corners: { p: Vector3; n: Vector3; u: number; v: number }[], id: number) {
    const [a, b, c] = corners.map((q) => q.p);
    const face = new Vector3().crossVectors(new Vector3().subVectors(b, a), new Vector3().subVectors(c, a));
    if (face.lengthSq() < 1e-12) return;
    // The winding follows the normals, so shapes can be described in whatever direction is handy.
    const ordered = face.dot(corners[0].n) + face.dot(corners[1].n) + face.dot(corners[2].n) < 0 ? [corners[0], corners[2], corners[1]] : corners;
    for (const q of ordered) {
      this.positions.push(q.p.x, q.p.y, q.p.z);
      this.normals.push(q.n.x, q.n.y, q.n.z);
      this.uvs.push(q.u, q.v);
    }
    this.ids.push(id);
  }

  /** A flat rectangle, large ones for floors and walls. */
  sheet(corner: Spot, u: Spot, v: Spot, id: number) {
    const o = new Vector3(...corner), a = new Vector3(...u), b = new Vector3(...v);
    const n = new Vector3().crossVectors(a, b).normalize();
    this.grid(1, 1, id, (i, j) => ({ p: o.clone().addScaledVector(a, i).addScaledVector(b, j), n: n.clone(), u: i * a.length(), v: j * b.length() }));
  }

  /**
   * A block with rounded edges standing on z = 0, centred on x and y. The texture runs along `grain`.
   * Nothing in the real world has perfectly sharp edges; the light they catch is what makes it look real.
   */
  block([w, d, h]: Spot, radius: number, id: number, { grain = 0, shift = 0 }: { grain?: 0 | 1 | 2; shift?: number } = {}) {
    const half = [w / 2, d / 2, h / 2];
    const r = Math.min(radius, ...half);
    const steps = 3;
    const stops = (size: number) => {
      const edge = Array.from({ length: steps + 1 }, (_, i) => -size + r - r * Math.tan(((steps - i) / steps) * (Math.PI / 4)));
      return [...edge, ...edge.map((v) => -v).reverse()];
    };
    for (let axis = 0; axis < 3; axis++) {
      const a = (axis + 1) % 3, b = (axis + 2) % 3;
      const sa = stops(half[a]), sb = stops(half[b]);
      for (const side of [-1, 1]) {
        this.grid(sa.length - 1, sb.length - 1, id, (i, j) => {
          const q = [0, 0, 0];
          q[axis] = side * half[axis];
          q[a] = sa[i];
          q[b] = sb[j];
          const inner = q.map((v, k) => Math.max(-half[k] + r, Math.min(half[k] - r, v)));
          const n = new Vector3(q[0] - inner[0], q[1] - inner[1], q[2] - inner[2]).normalize();
          const along = a === grain ? a : b === grain ? b : a;
          const across = along === a ? b : a;
          return {
            p: new Vector3(inner[0], inner[1], inner[2]).addScaledVector(n, r).add(new Vector3(0, 0, half[2])),
            n,
            u: q[along] + shift,
            v: q[across] + shift * 0.37 + axis * 61,
          };
        });
      }
    }
  }

  /** Spins a profile of [radius, height] points around the z axis. Points closer than `crease` degrees are shaded smooth. */
  turned(profile: [number, number][], id: number, { segments = 72, crease = 40, wobble = 0 }: { segments?: number; crease?: number; wobble?: number } = {}) {
    const directions = profile.slice(1).map(([r, z], i) => new Vector3(z - profile[i][1], 0, -(r - profile[i][0])).normalize());
    let along = 0;
    for (let k = 0; k < directions.length; k++) {
      const [[r0, z0], [r1, z1]] = [profile[k], profile[k + 1]];
      const step = Math.hypot(r1 - r0, z1 - z0);
      if (!step) continue;
      const soft = (other?: Vector3) => other && other.dot(directions[k]) > Math.cos((crease * Math.PI) / 180);
      const n0 = soft(directions[k - 1]) ? directions[k].clone().add(directions[k - 1]).normalize() : directions[k];
      const n1 = soft(directions[k + 1]) ? directions[k].clone().add(directions[k + 1]).normalize() : directions[k];
      const start = along;
      this.grid(segments, 1, id, (i, j) => {
        const angle = (i / segments) * Math.PI * 2;
        const bend = 1 + wobble * (Math.sin(angle * 3 + 1) * 0.5 + Math.sin(angle * 5 + 2.2) * 0.3 + Math.sin(angle * 11) * 0.12);
        const r = (j ? r1 : r0) * bend, n = j ? n1 : n0;
        return {
          p: new Vector3(Math.cos(angle) * r, Math.sin(angle) * r, j ? z1 : z0),
          n: new Vector3(Math.cos(angle) * n.x, Math.sin(angle) * n.x, n.z),
          u: (i / segments) * Math.PI * 2 * Math.max(r0, r1),
          v: start + j * step,
        };
      });
      along += step;
    }
  }

  /** A tree stump with its top at z = 0. */
  stump(radius: number, height: number, outline: (angle: number) => number, top: number, bark: number) {
    const around = 160, flare = (z: number) => 1 + 0.32 * Math.max(0, (-z / height) * 1.5 - 0.5) ** 2;
    this.grid(around, 24, top, (i, j) => {
      const a = (i / around) * Math.PI * 2, r = (j / 24) * radius * outline(a);
      const p = new Vector3(Math.cos(a) * r, Math.sin(a) * r, j === 24 ? -2 : j === 23 ? -0.4 : 0);
      return { p, n: new Vector3(0, 0, 1), u: p.x + radius * 1.07, v: p.y + radius * 1.07 };
    });
    this.grid(around, 30, bark, (i, j) => {
      const a = (i / around) * Math.PI * 2, z = -2 - (j / 30) * (height - 2);
      const bulge = 1 + 0.018 * Math.sin(a * 23 + z * 0.05) + 0.012 * Math.sin(a * 41 - z * 0.08);
      const r = radius * outline(a) * flare(z) * (1 + (bulge - 1) * Math.min(1, j / 3)) + Math.min(j, 2) * 1.2;
      return { p: new Vector3(Math.cos(a) * r, Math.sin(a) * r, z), n: new Vector3(Math.cos(a), Math.sin(a), 0.1), u: a * radius, v: z };
    });
  }

  /** One fern leaf growing along x: a stalk with leaflets that get shorter towards the tip. */
  frond(length: number, id: number) {
    const count = 22;
    for (let k = 1; k < count; k++) {
      const t = k / count, x = t * length, z = -0.55 * length * t * t, long = length * 0.26 * Math.sin(Math.PI * Math.min(1, t * 0.85 + 0.2)) ** 0.9;
      for (const side of [-1, 1]) {
        this.place([x, 0, z], [0, t * 50, side * (72 - t * 25)], () => this.leaf(long, long * 0.2, id, { outline: BLADE, droop: 0.5, fold: 0.1, steps: 3 }));
      }
    }
  }

  /** Background paper: flat towards the front, then curving up into a wall without an edge. */
  sweep(width: number, front: number, back: number, radius: number, height: number, id: number) {
    const path: [number, number, number, number][] = [[-front, 0, 0, 1]];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * (Math.PI / 2);
      path.push([back - radius + Math.sin(a) * radius, radius - Math.cos(a) * radius, -Math.sin(a), Math.cos(a)]);
    }
    path.push([back, height, -1, 0]);
    this.grid(1, path.length - 1, id, (i, j) => {
      const [y, z, ny, nz] = path[j];
      return { p: new Vector3((i - 0.5) * width, y, z), n: new Vector3(0, ny, nz), u: i * width, v: j };
    });
  }

  /** A round bar that follows a path. */
  tube(path: Vector3[], radius: number | ((t: number) => number), id: number, around = 14) {
    const size = typeof radius === 'number' ? () => radius : radius;
    const last = path.length - 1;
    const frames = path.map((p, i) => {
      const t = new Vector3().subVectors(path[Math.min(last, i + 1)], path[Math.max(0, i - 1)]).normalize();
      return { p, t, a: new Vector3(), b: new Vector3() };
    });
    let side = Math.abs(frames[0].t.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    for (const f of frames) {
      f.a.copy(side).addScaledVector(f.t, -side.dot(f.t)).normalize();
      f.b.crossVectors(f.t, f.a);
      side = f.a;
    }
    this.grid(around, last, id, (i, j) => {
      const angle = (i / around) * Math.PI * 2, f = frames[j];
      const n = f.a.clone().multiplyScalar(Math.cos(angle)).addScaledVector(f.b, Math.sin(angle));
      return { p: f.p.clone().addScaledVector(n, size(j / last)), n, u: (i / around) * Math.PI * 2 * size(j / last), v: j * 4 };
    });
  }

  /**
   * One leaf, starting at the origin and growing along x. `outline` gives the half width along its
   * length, `droop` bends it towards the ground and `fold` raises its edges.
   */
  leaf(length: number, width: number, id: number, { outline = OVAL, droop = 0.6, fold = 0.25, twist = 0, steps = 10 }: {
    outline?: (t: number) => number;
    droop?: number;
    fold?: number;
    twist?: number;
    steps?: number;
  } = {}) {
    const rib: { x: number; z: number; a: number }[] = [{ x: 0, z: 0, a: 0 }];
    for (let j = 1; j <= steps; j++) {
      const before = rib[j - 1], a = -droop * (j / steps) ** 1.3;
      rib.push({ x: before.x + (Math.cos(a) * length) / steps, z: before.z + (Math.sin(a) * length) / steps, a });
    }
    const spot = (i: number, j: number) => {
      const across = i / 2 - 1, half = outline(j / steps) * width * 0.5, q = rib[j];
      const roll = twist * (j / steps);
      const y = across * half, up = Math.abs(across) ** 1.4 * half * fold * 2;
      return new Vector3(q.x - Math.sin(q.a) * up, y * Math.cos(roll) - up * Math.sin(roll), q.z + Math.cos(q.a) * up + y * Math.sin(roll));
    };
    this.grid(4, steps, id, (i, j) => {
      const e = new Vector3().subVectors(spot(Math.min(4, i + 1), j), spot(Math.max(0, i - 1), j));
      const f = new Vector3().subVectors(spot(i, Math.min(steps, j + 1)), spot(i, Math.max(0, j - 1)));
      const n = new Vector3().crossVectors(f, e).normalize();
      return { p: spot(i, j), n: n.lengthSq() > 0.5 ? n : new Vector3(0, 0, 1), u: (j / steps) * length, v: (i / 2 - 1) * width * 0.5 };
    });
  }
}

export const OVAL = (t: number) => Math.sin(Math.PI * Math.min(1, t * 0.96 + 0.02)) ** 0.75 * (1 - t * 0.25);
export const HEART = (t: number) => (t < 0.18 ? Math.sqrt(t / 0.18) * 0.95 : Math.cos(((t - 0.18) / 0.82) * (Math.PI / 2)) ** 0.8);
export const BLADE = (t: number) => Math.min(1, 0.55 + t * 2) * Math.max(0, 1 - t ** 4) ** 0.6;
