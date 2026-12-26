import { Group, Quaternion, Vector3, type Ray } from 'three';
import type { Vec3 } from '../../shared/types.ts';
import type { Point } from '../viewer/overlay.ts';
import type { Grips } from '../viewer/Viewer.ts';

const COUNT = 8;
/** Closer together than this, in pixels, only one of them is shown. */
const ROOM = 26;
const STILL = { move: new Vector3(), turn: new Quaternion() };

/** One that can be seen: which point of the seam it is on, and where in the picture. */
interface Dot extends Point {
  index: number;
}

/** Dots along a seam, for moving it by hand. */
export class Dots implements Grips<Dot> {
  /** They are drawn on top of the picture, so there is nothing on the stage. */
  readonly group = new Group();
  /** Where the one that is being dragged was let go or is now. */
  at: Vec3 | null = null;
  held: number | null = null;
  ray: Ray | null = null;
  private seam: Vec3[] = [];
  private lit: number | null = null;
  private shown: Dot[] = [];

  set(seam: Vec3[]) {
    this.seam = seam;
    this.at = null;
  }

  over(at: Point, reach: number) {
    let found: Dot | null = null, least = reach + 6;
    for (const dot of this.shown) {
      const away = Math.hypot(at.x - dot.x, at.y - dot.y);
      if (away < least) [least, found] = [away, dot];
    }
    return found;
  }

  light(dot: Dot | null) {
    const index = dot?.index ?? null;
    if (index === this.lit) return false;
    this.lit = index;
    return true;
  }

  grab({ index }: Dot, ray: Ray) {
    this.held = this.lit = index;
    this.ray = ray;
  }

  drag(ray: Ray) {
    this.ray = ray;
    return STILL;
  }

  release() {
    this.held = this.lit = null;
  }

  fit() {}
  dispose() {}

  /** `place` tells where a point is in the picture, or null when it cannot be seen. */
  paint(ctx: CanvasRenderingContext2D, place: (p: Vec3) => Point | null) {
    const { seam, held, at } = this;
    this.shown = [];
    for (let i = 0; i < COUNT; i++) {
      const index = Math.round((i / COUNT) * seam.length);
      if (held !== null && index !== held) continue;
      const p = index < seam.length ? place(index === held && at ? at : seam[index]) : null;
      if (!p || this.shown.some((d) => Math.hypot(d.x - p.x, d.y - p.y) < ROOM)) continue;
      this.shown.push({ index, ...p });
      ctx.beginPath();
      ctx.arc(p.x, p.y, index === this.lit ? 9 : 7, 0, Math.PI * 2);
      ctx.fillStyle = index === this.lit ? '#ffd84a' : '#fff';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#0c221e';
      ctx.stroke();
    }
  }
}
