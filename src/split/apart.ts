import type { Vec3 } from '../../shared/types.ts';
import { add, unit } from './flat.ts';
import type { Result } from './Split.ts';

/**
 * How far each part moves aside so that its pegs and holes can be seen. The largest part stays, and
 * the others move away from what they were cut from.
 */
export function spread({ parts, cuts, pegs }: Pick<Result, 'cuts' | 'pegs'> & { parts: { min: Vec3; max: Vec3 }[] }): Vec3[] {
  const lo = [0, 1, 2].map((k) => Math.min(...parts.map((p) => p.min[k]))), hi = [0, 1, 2].map((k) => Math.max(...parts.map((p) => p.max[k])));
  const size = Math.hypot(...hi.map((h, k) => h - lo[k]));
  const deepest = Math.max(0, ...pegs.map((p) => p.deep));
  // Two parts can meet in several places, as both ends of a handle do.
  const ways = new Map<string, { from: number; to: number; way: Vec3 }>();
  const join = (from: number, to: number, way: Vec3) => {
    const key = `${from} ${to}`, known = ways.get(key);
    ways.set(key, { from, to, way: known ? add(known.way, way) : way });
  };
  for (const { normal, sides } of cuts) {
    for (const { up, down } of sides) {
      if (up === down) continue;
      join(down, up, normal);
      join(up, down, add([0, 0, 0], normal, -1));
    }
  }
  const out: (Vec3 | null)[] = parts.map((_, i) => (i ? null : [0, 0, 0]));
  const queue = [0];
  for (const from of queue) {
    for (const { to, way } of [...ways.values()].filter((w) => w.from === from)) {
      if (out[to]) continue;
      out[to] = add(out[from]!, Math.hypot(...way) > 0.05 ? unit(way) : [0, 0, 1], deepest * 1.25 + size * 0.05);
      queue.push(to);
    }
  }
  return out.map((o) => o ?? [0, 0, 0]);
}

/** Lifts the parts so that none of them goes through the plate. */
export const liftOf = (parts: { min: Vec3 }[], offsets: Vec3[]) => -Math.min(0, ...parts.map((p, i) => p.min[2] + offsets[i][2]));
