import { Matrix4, Quaternion, Vector3 } from 'three';
import type { View } from './Tracer.ts';

/** Sizes of real things only look right next to other real things, so tiny and huge parts are shown within this range, in mm. */
const SMALLEST = 45, LARGEST = 320;

/** Where the model stands and what it needs in the picture. */
export interface Stand {
  /** How much larger than in reality the model is shown; 1 for anything that fits on a desk. */
  enlarged: number;
  /** Farthest reach from the middle on the table, and the height, in mm as shown. */
  reach: number;
  height: number;
  /** How far to each side the usual picture reaches at some distance behind the model, to place things where they are seen. */
  edge: (behind: number) => number;
  /** From the model's own coordinates to standing upright on z = 0, before it is turned. */
  upright: Matrix4;
  /** The outermost points of the model in the same place. */
  hull: Vector3[];
}

/** Finds the points that stick out furthest, which is all the framing needs to know about the shape. */
export function standModel(positions: Float32Array, orientation: [number, number, number, number], mm: number): Stand {
  const turn = new Quaternion(...orientation);
  const directions: Vector3[] = [];
  for (let i = 0; i < 180; i++) {
    const z = 1 - (2 * (i + 0.5)) / 180, r = Math.sqrt(1 - z * z), a = i * 2.399963;
    directions.push(new Vector3(r * Math.cos(a), r * Math.sin(a), z));
  }
  for (const axis of [0, 1, 2]) for (const side of [-1, 1]) directions.push(new Vector3().setComponent(axis, side));
  const inModel = directions.map((d) => d.clone().applyQuaternion(turn.clone().invert()));
  const best = inModel.map(() => ({ reach: -Infinity, at: 0 }));
  // Every corner for small models, an even selection for large ones.
  const step = Math.max(1, Math.floor(positions.length / 3 / 60_000)) * 3;
  for (let i = 0; i < positions.length; i += step) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    for (let k = 0; k < inModel.length; k++) {
      const d = inModel[k], reach = d.x * x + d.y * y + d.z * z;
      if (reach > best[k].reach) best[k] = { reach, at: i };
    }
  }
  const raw = [...new Set(best.map((b) => b.at))].map((i) => new Vector3(positions[i], positions[i + 1], positions[i + 2]).applyQuaternion(turn));
  const min = new Vector3(Infinity, Infinity, Infinity), max = min.clone().negate();
  for (let i = 0; i < 6; i++) {
    const axis = Math.floor(i / 2), reach = best[180 + i].reach;
    if (i % 2) max.setComponent(axis, reach);
    else min.setComponent(axis, -reach);
  }
  const size = Math.max(...max.clone().sub(min).toArray()) * mm;
  const enlarged = size < SMALLEST ? SMALLEST / size : size > LARGEST ? LARGEST / size : 1;
  const scale = mm * enlarged;
  const move = new Vector3(-(min.x + max.x) / 2, -(min.y + max.y) / 2, -min.z).multiplyScalar(scale);
  const upright = new Matrix4().compose(move, turn, new Vector3(scale, scale, scale));
  const hull = raw.map((p) => p.multiplyScalar(scale).add(move));
  const reach = Math.max(...hull.map((p) => Math.hypot(p.x, p.y))), height = (max.z - min.z) * scale;
  const margin = ROOM * Math.max(height, reach * 2);
  const half = Math.max(reach + margin, (NARROWEST / 2) * (height + margin * 2)), distance = distanceFor(reach, height);
  return { enlarged, reach, height, upright, hull, edge: (behind) => (half * (distance + behind)) / distance };
}

/** Space around the model as a share of its size, unless something else is wanted. */
export const ROOM = 0.28;
const NARROWEST = 0.8, WIDEST = 1.5;
const distanceFor = (reach: number, height: number) => Math.max(height, reach * 2) * 3.6 + 60;

export const SHAPES = [
  { id: 'fitted', label: 'Fitted' },
  { id: 'square', label: 'Square', ratio: 1 },
  { id: 'portrait', label: 'Portrait', ratio: 4 / 5 },
  { id: 'wide', label: 'Wide', ratio: 16 / 9 },
] as const;
export type ShapeId = (typeof SHAPES)[number]['id'];

export interface Pose {
  /** Turn of the model on the table and height of the camera above it, in degrees. */
  yaw: number;
  pitch: number;
  /** Room around the model as a share of its size in the picture. */
  room: number;
  shape: ShapeId;
  /** 0 keeps everything sharp. */
  blur: number;
}

/**
 * Places the camera for a pose. The room stays where it is and the model turns in front of it, so
 * the light and the background work from every side. The picture is cut to what the model covers
 * plus the wanted room, which leaves no empty space however the model is turned. `hold` keeps the
 * picture at one shape while the model is being turned.
 */
export function compose(stand: Stand, pose: Pose, layer: [number, number], hold?: number): { view: View; ratio: number } {
  const size = Math.max(stand.height, stand.reach * 2);
  const middle = new Vector3(0, 0, stand.height * 0.5);
  const pitch = (pose.pitch * Math.PI) / 180, yaw = (pose.yaw * Math.PI) / 180;
  const distance = distanceFor(stand.reach, stand.height);
  const forward = new Vector3(0, Math.cos(pitch), -Math.sin(pitch));
  const right = new Vector3(1, 0, 0), up = new Vector3().crossVectors(right, forward);
  const eye = middle.clone().addScaledVector(forward, -distance);

  const turn = new Matrix4().makeRotationZ(yaw);
  let [l, b, r, t] = [Infinity, Infinity, -Infinity, -Infinity], nearest = Infinity;
  const p = new Vector3();
  for (const point of stand.hull) {
    p.copy(point).applyMatrix4(turn).sub(eye);
    const depth = p.dot(forward), x = p.dot(right) / depth, y = p.dot(up) / depth;
    nearest = Math.min(nearest, depth);
    l = Math.min(l, x);
    r = Math.max(r, x);
    b = Math.min(b, y);
    t = Math.max(t, y);
  }
  const margin = Math.max(r - l, t - b) * pose.room;
  // A little more above than below: things stand on the ground, and shadows need some of it.
  l -= margin;
  r += margin;
  b -= margin * 0.85;
  t += margin * 1.05;
  const shape = SHAPES.find((s) => s.id === pose.shape)!;
  const own = (r - l) / (t - b);
  const ratio = 'ratio' in shape ? shape.ratio : (hold ?? Math.min(WIDEST, Math.max(NARROWEST, own)));
  if (own < ratio) {
    const more = ((t - b) * ratio - (r - l)) / 2;
    l -= more;
    r += more;
  } else if (own > ratio) {
    const more = (r - l) / ratio - (t - b);
    b -= more * 0.45;
    t += more * 0.55;
  }
  const focus = nearest + (distance - nearest) * 0.55;
  return {
    ratio,
    view: {
      eye, right, up, forward,
      frame: [l, b, r, t],
      lens: pose.blur * size * 0.012,
      focus,
      model: turn.clone().multiply(stand.upright),
      yaw,
      layer,
    },
  };
}
