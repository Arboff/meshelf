import type { Measurement, SplitPlan, Vec3 } from './types.ts';

export const MIN_SCALE = 0.001;
export const MAX_SCALE = 1000;
export const ORIGINAL: Vec3 = [1, 1, 1];

export const isOriginal = (scale: Vec3) => scale.every((s) => s === 1);
/** Whether a model lies the way it was drawn. */
export const isUnturned = (turn: readonly number[]) => Math.abs(turn[3]) > 1 - 1e-12;
export const isEven = (scale: Vec3) => Math.abs(scale[0] - scale[1]) < 1e-9 * scale[0] && Math.abs(scale[0] - scale[2]) < 1e-9 * scale[0];

/**
 * Moves measurements along when a model is resized; `by` is the change from the size they were taken at.
 * Stretching a model in one direction turns round holes oval, and those diameters are left out.
 */
export function scaleMeasurements(list: Measurement[], by: Vec3): Measurement[] {
  const even = isEven(by);
  const move = (p: Vec3): Vec3 => [p[0] * by[0], p[1] * by[1], p[2] * by[2]];
  const out: Measurement[] = [];
  for (const m of list) {
    if (m.kind === 'circle') {
      // Across the circle both directions have to grow by the same amount, or it is no circle any more.
      const flat = [0, 1, 2].filter((k) => Math.abs(m.normal[k]) < 1e-4);
      if (!even && !(flat.length === 2 && Math.abs(by[flat[0]] - by[flat[1]]) < 1e-9 * by[flat[0]])) continue;
      out.push({ ...m, center: move(m.center), radius: m.radius * (even ? by[0] : by[flat[0]]) });
    } else if (m.kind === 'distance') {
      const { gap, ...rest } = m;
      out.push({ ...rest, points: m.points.map(move) as [Vec3, Vec3], ...(gap !== undefined && even ? { gap: gap * by[0] } : {}) });
    } else if (m.kind === 'thickness') out.push({ ...m, points: m.points.map(move) as [Vec3, Vec3] });
    else out.push({ ...m, points: m.points.map(move) as [Vec3, Vec3, Vec3] });
  }
  return out;
}

/** Moves cuts along when a model is resized, so that they go through the same places. The gap around pegs stays as it is. */
export function scaleSplit(plan: SplitPlan | null, by: Vec3): SplitPlan | null {
  if (!plan) return null;
  const cuts = plan.cuts.map((c) => {
    // Stretching a model tilts the planes in it.
    const n = c.normal.map((v, k) => v / by[k]) as Vec3;
    const long = Math.hypot(...n);
    const move = (p: Vec3) => p.map((v, k) => v * by[k]) as Vec3;
    return { ...c, at: move(c.at), normal: n.map((v) => v / long) as Vec3, ...(c.seam ? { seam: c.seam.map(move) } : {}) };
  });
  return { ...plan, cuts };
}
