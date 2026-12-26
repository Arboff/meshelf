import { ConeGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, Plane, PlaneGeometry, Quaternion, SphereGeometry, Vector3, type Material, type Ray } from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { Point } from './overlay.ts';

/** Something to drag: a ring to turn, an arrow to move along, or a knob to slide across the plane. */
export interface Grip {
  kind: 'ring' | 'arrow' | 'knob';
  axis: 0 | 1 | 2;
  color: string;
}

const ACTIVE = '#ffd84a', DARK = '#0c221e';
const STEPS = 72;
/** Smaller than this on screen, in pixels, it would be hard to get hold of. */
const LEAST = 78;
const axisOf = (k: number) => new Vector3().setComponent(k, 1);

/** Points on a circle around an axis, or along it in both directions, for a radius of one. */
function outline({ kind, axis }: Grip): Vector3[] {
  if (kind === 'knob') return [new Vector3()];
  if (kind === 'arrow') return [axisOf(axis).multiplyScalar(-1.12), axisOf(axis).multiplyScalar(1.12)];
  const u = axisOf((axis + 1) % 3), v = axisOf((axis + 2) % 3);
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const a = (i / STEPS) * Math.PI * 2;
    return new Vector3().addScaledVector(u, Math.cos(a)).addScaledVector(v, Math.sin(a));
  });
}

interface Shown {
  grip: Grip;
  points: Vector3[];
  materials: (LineMaterial | MeshBasicMaterial)[];
  lines: LineMaterial[];
}

/** Rings and arrows on the stage for moving and turning something by hand. They stay as thick as they are at any zoom. */
export class Handles {
  readonly group = new Group();
  private shown: Shown[] = [];
  private own: { dispose(): void }[] = [];
  private radius = 1;
  private lit: Grip | null = null;
  private start: { grip: Grip; axis: Vector3; at: Vector3; first: Vector3; along: Vector3 | null; angle: number; total: number } | null = null;

  /** `plate` also shows a see-through plane across the third axis. */
  constructor(grips: Grip[], plate = false) {
    const keep = <T extends { dispose(): void }>(item: T) => {
      this.own.push(item);
      return item;
    };
    const add = (geometry: LineSegmentsGeometry, material: Material, order: number) => {
      const line = new LineSegments2(geometry, material as LineMaterial);
      line.renderOrder = order;
      this.group.add(line);
    };
    /** Drawn twice: clearly where it is in front of the model, and faintly where it is behind. */
    const stroke = (points: Vector3[], color: string, width: number) => {
      const pairs: number[] = [];
      for (let i = 1; i < points.length; i++) pairs.push(...points[i - 1].toArray(), ...points[i].toArray());
      const geometry = keep(new LineSegmentsGeometry().setPositions(pairs));
      const make = (options: { color: string; linewidth: number; depthTest: boolean; opacity: number }) =>
        keep(new LineMaterial({ ...options, transparent: true, depthWrite: false }));
      const front = make({ color, linewidth: width, depthTest: true, opacity: 1 }), back = make({ color, linewidth: width, depthTest: false, opacity: 0.4 });
      add(geometry, back, 20);
      add(geometry, make({ color: DARK, linewidth: width + 3, depthTest: true, opacity: 0.75 }), 21);
      add(geometry, front, 22);
      return [front, back];
    };
    if (plate) {
      const sheet = new Mesh(
        keep(new PlaneGeometry(1.7, 1.7)),
        keep(new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.3, side: DoubleSide, depthWrite: false, toneMapped: false })),
      );
      sheet.renderOrder = 19;
      this.group.add(sheet);
      const h = 0.85;
      stroke([[-h, -h], [h, -h], [h, h], [-h, h], [-h, -h]].map(([x, y]) => new Vector3(x, y, 0)), '#ffffff', 1.5);
    }
    for (const grip of grips) {
      const points = outline(grip);
      const lines = grip.kind === 'knob' ? [] : stroke(points, grip.color, grip.kind === 'ring' ? 3.5 : 3);
      const materials: Shown['materials'] = [...lines];
      if (grip.kind !== 'ring') {
        const material = keep(new MeshBasicMaterial({ color: grip.color, depthTest: false, transparent: true, toneMapped: false }));
        const edge = keep(new MeshBasicMaterial({ color: DARK, depthTest: false, transparent: true, opacity: 0.75, toneMapped: false }));
        const shape = keep(grip.kind === 'knob' ? new SphereGeometry(0.055, 20, 14) : new ConeGeometry(0.075, 0.2, 20));
        for (const end of grip.kind === 'knob' ? [new Vector3()] : points) {
          for (const [m, size, order] of [[edge, 1.28, 23], [material, 1, 24]] as const) {
            const tip = new Mesh(shape, m);
            tip.position.copy(end);
            if (grip.kind === 'arrow') tip.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), end.clone().normalize());
            tip.scale.setScalar(size);
            tip.renderOrder = order;
            this.group.add(tip);
          }
        }
        materials.push(material);
      }
      this.shown.push({ grip, points, materials, lines });
    }
  }

  place(at: Vector3, turn: Quaternion, radius: number) {
    this.group.position.copy(at);
    this.group.quaternion.copy(turn);
    this.radius = radius;
    this.group.updateMatrixWorld(true);
  }

  /** Keeps it large enough to hold when the view is far away. Takes the size of a pixel there. */
  fit(pixel: number) {
    const size = Math.max(this.radius, LEAST * pixel);
    if (size === this.group.scale.x) return;
    this.group.scale.setScalar(size);
    this.group.updateMatrixWorld(true);
  }

  /** The handle closest to a point on screen, if there is one within reach. */
  over(at: Point, reach: number, project: (p: Vector3) => Point | null): Grip | null {
    let found: Grip | null = null, least = reach;
    const m = this.group.matrixWorld;
    for (const { grip, points } of this.shown) {
      const seen = points.map((p) => project(p.clone().applyMatrix4(m)));
      // The knob sits where arrows and rings cross, so it goes first.
      const bonus = grip.kind === 'knob' ? 6 : grip.kind === 'arrow' ? 2 : 0;
      for (let i = 0; i < seen.length; i++) {
        const a = seen[i], b = seen[Math.min(i + 1, seen.length - 1)];
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = Math.min(1, Math.max(0, ((at.x - a.x) * dx + (at.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const away = Math.hypot(at.x - a.x - dx * t, at.y - a.y - dy * t) - bonus;
        if (away < least) [least, found] = [away, grip];
      }
    }
    return found;
  }

  /** Marks the handle under the pointer. Returns whether that changed anything. */
  light(grip: Grip | null) {
    if (grip === this.lit) return false;
    this.lit = grip;
    for (const s of this.shown) {
      for (const m of s.materials) m.color.set(s.grip === grip ? ACTIVE : s.grip.color);
      for (const l of s.lines) l.linewidth = (s.grip.kind === 'ring' ? 3.5 : 3) + (s.grip === grip ? 2 : 0);
    }
    return true;
  }

  grab(grip: Grip, ray: Ray) {
    const at = this.group.position.clone();
    const axis = axisOf(grip.axis).applyQuaternion(this.group.quaternion);
    // A ring seen from its side is a line on screen, and is turned by dragging along that line.
    const flat = grip.kind === 'ring' && Math.abs(axis.dot(ray.direction)) < 0.2;
    const along = flat ? axis.clone().cross(ray.direction.clone().negate()).normalize() : null;
    this.start = { grip, axis, at, along, first: new Vector3(), angle: 0, total: 0 };
    this.start.first = this.reach(ray) ?? new Vector3();
    this.light(grip);
  }

  /** Where a line of sight meets what the handle moves along, seen from its middle. */
  private reach(ray: Ray): Vector3 | null {
    const { grip, axis, at, along } = this.start!;
    if (grip.kind === 'arrow') {
      const w = ray.origin.clone().sub(at), b = axis.dot(ray.direction), d = 1 - b * b;
      return d < 0.02 ? null : axis.clone().multiplyScalar((axis.dot(w) - b * ray.direction.dot(w)) / d);
    }
    const plane = new Plane().setFromNormalAndCoplanarPoint(along ? ray.direction : axis, at);
    if (Math.abs(plane.normal.dot(ray.direction)) < 0.05) return null;
    return ray.intersectPlane(plane, new Vector3())?.sub(at) ?? null;
  }

  /** How far it was dragged since it was grabbed. `step` rounds a turn, in degrees. */
  drag(ray: Ray, step = 0): { move: Vector3; turn: Quaternion } {
    const s = this.start!, move = new Vector3(), turn = new Quaternion();
    const now = this.reach(ray);
    if (now && s.grip.kind !== 'ring') move.copy(now).sub(s.first);
    if (s.grip.kind === 'ring') {
      if (now) {
        const angle = s.along
          ? now.clone().sub(s.first).dot(s.along) / this.group.scale.x
          : Math.atan2(s.first.clone().cross(now).dot(s.axis), s.first.dot(now));
        // Going around more than once goes on counting.
        s.total += s.along ? angle - s.angle : Math.atan2(Math.sin(angle - s.angle), Math.cos(angle - s.angle));
        s.angle = angle;
      }
      const rounded = step ? Math.round((s.total * 180) / Math.PI / step) * step * (Math.PI / 180) : s.total;
      turn.setFromAxisAngle(s.axis, rounded);
    }
    return { move, turn };
  }

  release() {
    this.start = null;
    this.light(null);
  }

  dispose() {
    for (const item of this.own) item.dispose();
  }
}
