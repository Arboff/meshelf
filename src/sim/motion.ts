import type { FilamentSettings } from '../../shared/types.ts';

/** Share of the set speed for each kind of line: travel, outer wall, inner wall, skin, infill, support. */
const PACE = [1.7, 0.55, 0.85, 0.8, 1, 0.9];
const KIND_STEP = 8;
/** Speed in mm/s at which a head can take a right angle without stopping. */
const CORNER = 8;
/** A layer needs this long to cool, so small ones are printed more slowly, though never slower than this speed. */
const COOLING = 6, SLOWEST = 15;

/**
 * Works out when the nozzle reaches each point. A head takes time to speed up and has to slow down
 * for corners, which is why small parts take much longer than their length suggests.
 */
export function planMoves(path: Float32Array, ends: Uint32Array, { speed, acceleration }: Pick<FilamentSettings, 'speed' | 'acceleration'>): Float64Array {
  const n = path.length / 4;
  const clock = new Float64Array(n);
  const length = new Float32Array(n), limit = new Float32Array(n), entry = new Float32Array(n + 1);
  const turn = (CORNER * CORNER * (Math.SQRT2 - 1)) / acceleration;
  for (let i = 0, layer = 0; i < n; i++) {
    while (layer < ends.length - 1 && i >= ends[layer]) layer++;
    const o = i * 4, kind = Math.floor(path[o + 3] / KIND_STEP);
    length[i] = i ? Math.hypot(path[o] - path[o - 4], path[o + 1] - path[o - 3]) : 0;
    limit[i] = speed * PACE[kind] * (layer === 0 && kind ? 0.45 : 1);
  }
  // The highest speed at which each corner can be taken.
  for (let i = 1; i < n - 1; i++) {
    const a = i * 4, la = length[i], lb = length[i + 1];
    let v2 = Math.min(limit[i], limit[i + 1]) ** 2;
    if (la > 1e-6 && lb > 1e-6) {
      const cos = -((path[a] - path[a - 4]) * (path[a + 4] - path[a]) + (path[a + 1] - path[a - 3]) * (path[a + 5] - path[a + 1])) / (la * lb);
      const half = Math.sqrt(Math.max(0, 0.5 * (1 - Math.min(1, Math.max(-1, cos)))));
      if (half < 0.9999) {
        const tan = half / Math.sqrt(1 - half * half);
        v2 = Math.min(v2, (turn * half * acceleration) / (1 - half), 0.5 * Math.min(la, lb) * tan * acceleration);
      }
    }
    entry[i + 1] = Math.sqrt(v2);
  }
  // It also has to be able to slow down in time, and to get up to speed first.
  for (let i = n - 1; i > 0; i--) entry[i] = Math.min(entry[i], Math.sqrt(entry[i + 1] ** 2 + 2 * acceleration * length[i]));
  for (let i = 1; i < n; i++) entry[i + 1] = Math.min(entry[i + 1], Math.sqrt(entry[i] ** 2 + 2 * acceleration * length[i]));

  let time = 0, from = 0;
  for (const end of ends) {
    let spent = 0, way = 0;
    for (let i = from; i < end; i++) {
      const v0 = entry[i], v1 = entry[i + 1], top = Math.max(limit[i], v0, v1), d = length[i];
      const ramps = (2 * top * top - v0 * v0 - v1 * v1) / (2 * acceleration);
      const peak = d >= ramps ? top : Math.sqrt((2 * acceleration * d + v0 * v0 + v1 * v1) / 2);
      const t = (2 * peak - v0 - v1) / acceleration + Math.max(0, d - ramps) / top;
      clock[i] = Math.max(0, t) || 0;
      spent += clock[i];
      way += d;
    }
    const slower = spent > 0 && spent < COOLING ? Math.max(1, Math.min(COOLING / spent, way / spent / SLOWEST)) : 1;
    for (let i = from; i < end; i++) {
      time += clock[i] * slower;
      clock[i] = time;
    }
    from = end;
  }
  return clock;
}
