import { Vector3, type Camera } from 'three';
import type { Measurement } from '../../shared/types.ts';
import type { Box } from './crop.ts';
import { length, type DisplayUnit } from './format.ts';
import { valueOf, vec } from './measure.ts';

/** Measurements, and nothing else in the app, are drawn in this colour. */
export const SCRIBE = '#c8195f';
const SCRIBE_ON_DARK = '#ff6fa8';

export type SnapKind = 'vertex' | 'midpoint' | 'edge' | 'face' | 'round';

export interface OverlayScene {
  camera: Camera;
  width: number;
  height: number;
  dark: boolean;
  unit: DisplayUnit;
  mm: number;
  toWorld: (local: Vector3) => Vector3;
  bounds: { min: Vector3; max: Vector3 } | null;
  dims: boolean;
  measurements: Measurement[];
  selected: string | null;
  draft: { points: Vector3[]; preview: Measurement | null; snap: { at: Vector3; kind: SnapKind } | null } | null;
}

export interface Point {
  x: number;
  y: number;
}

/** Draws dimensions and measurements the way they look on a technical drawing. */
export class Overlay {
  private ctx: CanvasRenderingContext2D;
  private s: OverlayScene;
  /** Where the dimension texts are, so that measurements keep off them. */
  private texts: { x: number; y: number; w: number; h: number }[] = [];
  private labels: { text: string; at: Point; strong: boolean; faded: boolean }[] = [];
  /** The box around everything drawn. */
  readonly seen: Box = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };

  constructor(ctx: CanvasRenderingContext2D, scene: OverlayScene) {
    this.ctx = ctx;
    this.s = scene;
  }

  draw() {
    const { s, ctx } = this;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (s.dims && s.bounds) this.dimensions(s.bounds.min, s.bounds.max);
    const list = [...s.measurements].sort((a, b) => Number(a.id === s.selected) - Number(b.id === s.selected));
    for (const m of list) this.measurement(m, m.id === s.selected, s.selected !== null && m.id !== s.selected);
    if (s.draft) this.draft(s.draft);
    this.drawLabels();
  }

  private mark(x: number, y: number, rx = 2, ry = rx) {
    const { seen } = this;
    seen.l = Math.min(seen.l, x - rx);
    seen.t = Math.min(seen.t, y - ry);
    seen.r = Math.max(seen.r, x + rx);
    seen.b = Math.max(seen.b, y + ry);
  }

  private project(world: Vector3): Point | null {
    const v = world.clone().project(this.s.camera);
    if (v.z > 1 || v.z < -1) return null;
    return { x: ((v.x + 1) / 2) * this.s.width, y: ((1 - v.y) / 2) * this.s.height };
  }
  private local(p: Vector3) {
    return this.project(this.s.toWorld(p));
  }

  private get accent() {
    return this.s.dark ? SCRIBE_ON_DARK : SCRIBE;
  }
  private get ink() {
    return this.s.dark ? '#e6f2ee' : '#16302b';
  }

  private line(points: (Point | null)[], color: string, width: number, dash: number[] = []) {
    const { ctx } = this;
    if (points.some((p) => !p)) return;
    ctx.beginPath();
    points.forEach((p, i) => {
      if (i) ctx.lineTo(p!.x, p!.y);
      else ctx.moveTo(p!.x, p!.y);
      this.mark(p!.x, p!.y);
    });
    ctx.setLineDash(dash);
    ctx.strokeStyle = this.s.dark ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.7)';
    ctx.lineWidth = width + 2.5;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private arrow(tip: Point, from: Point, color: string, size = 9) {
    const { ctx } = this;
    const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(tip.x - size * Math.cos(angle - 0.2), tip.y - size * Math.sin(angle - 0.2));
    ctx.lineTo(tip.x - size * Math.cos(angle + 0.2), tip.y - size * Math.sin(angle + 0.2));
    ctx.fill();
  }

  private dot(p: Point | null, color: string, r = 3.5) {
    if (!p) return;
    const { ctx } = this;
    this.mark(p.x, p.y, r + 1);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  /** Labels go on last, above every line, and step aside for each other; the selected one gets its place first. */
  private drawLabels() {
    const { ctx, s } = this;
    const placed = [...this.texts];
    const order = [...this.labels].sort((a, b) => Number(b.strong) - Number(a.strong));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const { text, at, strong, faded } of order) {
      ctx.font = `600 ${strong ? 15 : 13}px "Sofia Sans Variable", sans-serif`;
      const w = ctx.measureText(text).width + 14, h = strong ? 25 : 22;
      const x = Math.min(Math.max(at.x, w / 2 + 4), s.width - w / 2 - 4);
      const clear = (y: number) =>
        y > h / 2 && y < s.height - h / 2 && !placed.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 + 2 && Math.abs(p.y - y) < (p.h + h) / 2 + 2);
      const shift = [0, 1, -1, 2, -2, 3, -3, 4, -4].find((n) => clear(at.y + n * 13)) ?? 0;
      const y = Math.min(Math.max(at.y + shift * 13, h / 2 + 4), s.height - h / 2 - 4);
      placed.push({ x, y, w, h });
      this.mark(x, y, w / 2, h / 2);
      ctx.globalAlpha = faded ? 0.55 : 1;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h / 2, w, h, 4);
      ctx.fillStyle = SCRIBE;
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(text, x, y + 1);
    }
    ctx.globalAlpha = 1;
  }

  measurement(m: Measurement, strong: boolean, faded: boolean) {
    const { ctx, s } = this;
    const color = this.accent;
    const width = strong ? 2.5 : 1.75;
    const label = (at: Point) => this.labels.push({ text: valueOf(m, s.mm, s.unit), at, strong, faded });
    ctx.globalAlpha = faded ? 0.45 : 1;
    if (m.kind === 'distance' || m.kind === 'thickness') {
      const [a, b] = m.points.map((p) => this.local(vec(p)));
      if (a && b) {
        this.line([a, b], color, width);
        if (Math.hypot(a.x - b.x, a.y - b.y) > 26) {
          this.arrow(a, b, color);
          this.arrow(b, a, color);
        } else {
          this.dot(a, color, 3);
          this.dot(b, color, 3);
        }
        label(this.besideLine(a, b));
      }
    } else if (m.kind === 'angle') {
      const [p, corner, q] = m.points.map(vec);
      const u = p.clone().sub(corner), v = q.clone().sub(corner);
      const reach = Math.min(u.length(), v.length()) * 0.45;
      const arc: (Point | null)[] = [];
      const total = u.angleTo(v);
      const axis = u.clone().cross(v).normalize();
      for (let i = 0; i <= 28; i++) {
        arc.push(this.local(u.clone().normalize().applyAxisAngle(axis, (total * i) / 28).multiplyScalar(reach).add(corner)));
      }
      this.line([this.local(p), this.local(corner), this.local(q)], color, width);
      this.line(arc, color, width);
      const middle = arc[14];
      if (middle) label(middle);
    } else {
      const center = vec(m.center), normal = vec(m.normal);
      const side = new Vector3(Math.abs(normal.x) < 0.8 ? 1 : 0, Math.abs(normal.x) < 0.8 ? 0 : 1, 0).cross(normal).normalize();
      const ring = Array.from({ length: 73 }, (_, i) =>
        this.local(side.clone().applyAxisAngle(normal, (i / 72) * Math.PI * 2).multiplyScalar(m.radius).add(center)),
      );
      this.line(ring, color, width);
      // The diameter line runs across the screen, whichever way the circle is seen.
      let best = 0, span = -1;
      for (let i = 0; i < 36; i++) {
        const a = ring[i], b = ring[i + 36];
        if (a && b && Math.hypot(a.x - b.x, a.y - b.y) > span) {
          span = Math.hypot(a.x - b.x, a.y - b.y);
          best = i;
        }
      }
      const a = ring[best], b = ring[best + 36];
      if (a && b) {
        this.line([a, b], color, width * 0.8);
        this.arrow(a, b, color);
        this.arrow(b, a, color);
        label({ x: (a.x + b.x) / 2, y: span > 90 ? (a.y + b.y) / 2 : Math.min(a.y, b.y) - 20 });
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Long lines carry their label in the middle; short ones get it alongside so they stay visible. */
  private besideLine(a: Point, b: Point): Point {
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const span = Math.hypot(a.x - b.x, a.y - b.y);
    if (span > 120) return middle;
    let nx = -(b.y - a.y) / (span || 1), ny = (b.x - a.x) / (span || 1);
    if (ny > 0 || (ny === 0 && nx < 0)) {
      nx = -nx;
      ny = -ny;
    }
    if (span < 1) {
      nx = 0;
      ny = -1;
    }
    return { x: middle.x + nx * 34, y: middle.y + ny * 24 };
  }

  private draft(draft: NonNullable<OverlayScene['draft']>) {
    const color = this.accent;
    if (draft.preview) this.measurement(draft.preview, true, false);
    else if (draft.points.length && draft.snap) {
      this.line([...draft.points, draft.snap.at].map((p) => this.local(p)), color, 1.75, [5, 5]);
    }
    for (const p of draft.points) this.dot(this.local(p), color);
    if (draft.snap) this.snap(this.local(draft.snap.at), draft.snap.kind, color);
  }

  /** The same marks AutoCAD uses for object snaps: square for an end, triangle for a midpoint. */
  private snap(p: Point | null, kind: SnapKind, color: string) {
    if (!p) return;
    const { ctx } = this;
    const r = 7;
    ctx.beginPath();
    if (kind === 'vertex') ctx.rect(p.x - r, p.y - r, r * 2, r * 2);
    else if (kind === 'midpoint') {
      ctx.moveTo(p.x, p.y - r - 1);
      ctx.lineTo(p.x + r + 1, p.y + r - 1);
      ctx.lineTo(p.x - r - 1, p.y + r - 1);
      ctx.closePath();
    } else if (kind === 'edge') {
      ctx.moveTo(p.x - r, p.y - r);
      ctx.lineTo(p.x + r, p.y - r);
      ctx.lineTo(p.x - r, p.y + r);
      ctx.lineTo(p.x + r, p.y + r);
      ctx.closePath();
    } else ctx.arc(p.x, p.y, kind === 'round' ? r : 4, 0, Math.PI * 2);
    ctx.strokeStyle = this.s.dark ? 'rgba(0,0,0,0.5)' : '#fff';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.25;
    ctx.stroke();
    if (kind === 'face') {
      ctx.fillStyle = color;
      ctx.fill();
    }
  }

  /** Overall width, depth and height, placed on the sides facing the viewer. */
  private dimensions(min: Vector3, max: Vector3) {
    const { camera, unit } = this.s;
    const center = min.clone().add(max).multiplyScalar(0.5);
    const toEye = camera.position.clone().sub(center);
    const view = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const size = max.clone().sub(min);
    const off = Math.max(size.x, size.y, size.z) * 0.07;
    const nearX = toEye.x >= 0 ? max.x : min.x, farX = toEye.x >= 0 ? min.x : max.x;
    const nearY = toEye.y > 0 ? max.y : min.y, farY = toEye.y > 0 ? min.y : max.y;
    const outX = toEye.x >= 0 ? off : -off, outY = toEye.y > 0 ? off : -off;

    if (Math.abs(view.x) < 0.96 && size.x > 0) {
      this.dimension(new Vector3(min.x, nearY, min.z), new Vector3(max.x, nearY, min.z), new Vector3(0, outY, 0), length(size.x, unit));
    }
    if (Math.abs(view.y) < 0.96 && size.y > 0) {
      this.dimension(new Vector3(nearX, min.y, min.z), new Vector3(nearX, max.y, min.z), new Vector3(outX, 0, 0), length(size.y, unit));
    }
    if (Math.abs(view.z) < 0.96 && size.z > 0) {
      const sides = [
        { x: nearX, y: farY, out: new Vector3(outX, 0, 0) },
        { x: farX, y: nearY, out: new Vector3(0, outY, 0) },
      ].map((side) => ({ ...side, screen: this.project(new Vector3(side.x, side.y, center.z).add(side.out))?.x ?? 0 }));
      const side = sides[0].screen < sides[1].screen ? sides[0] : sides[1];
      this.dimension(new Vector3(side.x, side.y, min.z), new Vector3(side.x, side.y, max.z), side.out, length(size.z, unit));
    }
  }

  private dimension(a: Vector3, b: Vector3, out: Vector3, text: string) {
    const { ctx, s } = this;
    const on = (p: Vector3, k: number) => this.project(p.clone().addScaledVector(out, k));
    const p = on(a, 1), q = on(b, 1), a0 = on(a, 0.15), a1 = on(a, 1.25), b0 = on(b, 0.15), b1 = on(b, 1.25);
    if (!p || !q || !a0 || !a1 || !b0 || !b1) return;
    const span = Math.hypot(q.x - p.x, q.y - p.y);
    if (span < 4) return;
    for (const end of [p, q, a1, b1]) this.mark(end.x, end.y);
    const color = this.ink;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.65;
    ctx.beginPath();
    ctx.moveTo(a0.x, a0.y);
    ctx.lineTo(a1.x, a1.y);
    ctx.moveTo(b0.x, b0.y);
    ctx.lineTo(b1.x, b1.y);
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (span > 24) {
      this.arrow(p, q, color, 8);
      this.arrow(q, p, color, 8);
    }
    ctx.save();
    ctx.font = '600 14px "Sofia Sans Variable", sans-serif';
    let angle = Math.atan2(q.y - p.y, q.x - p.x);
    if (angle > Math.PI / 2 + 0.01) angle -= Math.PI;
    if (angle <= -Math.PI / 2 + 0.01) angle += Math.PI;
    const wide = ctx.measureText(text).width;
    let at: Point = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    if (wide + 26 >= span) {
      // Too short to hold its text: set the text level, just outside the line.
      at = this.project(a.clone().add(b).multiplyScalar(0.5).addScaledVector(out, 1.8)) ?? at;
      angle = 0;
    }
    ctx.translate(at.x, at.y);
    ctx.rotate(angle);
    const c = Math.abs(Math.cos(angle)), d = Math.abs(Math.sin(angle));
    this.texts.push({ ...at, w: wide * c + 14 * d, h: wide * d + 14 * c });
    this.mark(at.x, at.y, (wide * c + 14 * d) / 2 + 3, (wide * d + 14 * c) / 2 + 3);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = s.dark ? 'rgba(20,50,44,0.92)' : 'rgba(240,245,243,0.95)';
    ctx.lineWidth = 7;
    ctx.strokeText(text, 0, 1);
    ctx.fillStyle = color;
    ctx.fillText(text, 0, 1);
    ctx.restore();
  }
}
