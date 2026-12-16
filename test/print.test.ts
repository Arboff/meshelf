import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completePrint, DEFAULT_SETTINGS } from '../shared/defaults.ts';
import { planMoves } from '../src/sim/motion.ts';
import { Cutter, findSupports, KIND_STEP, KINDS, overlap, sliceFilament, sliceResin, without, type Body, type FilamentPlan, type Region } from '../src/sim/slice.ts';
import { cropTo } from '../src/viewer/crop.ts';
import { buildTopology } from '../src/viewer/mesh-core.ts';
import { box, plateWithHole, sphere } from './shapes.ts';

const { filament, resin } = DEFAULT_SETTINGS.print;
const near = (actual: number, expected: number, percent: number, what = '') =>
  assert.ok(Math.abs(actual - expected) <= (Math.abs(expected) * percent) / 100, `${what} expected ${expected}, got ${actual}`);

/** Puts a shape on the plate. */
function stand(values: number[]): Body {
  const { corner, vertexCorner } = buildTopology(Float32Array.from(values));
  let low = Infinity;
  for (let i = 2; i < values.length; i += 3) low = Math.min(low, values[i]);
  const points = new Float64Array(vertexCorner.length * 3);
  vertexCorner.forEach((c, v) => points.set([values[c * 3], values[c * 3 + 1], values[c * 3 + 2] - low], v * 3));
  return { points, corner };
}

const raise = (values: number[], by: number) => values.map((v, i) => (i % 3 === 2 ? v + by : v));

function area({ xy, starts }: Region) {
  let sum = 0;
  for (let l = 0; l + 1 < starts.length; l++) {
    for (let i = starts[l], j = starts[l + 1] - 1; i < starts[l + 1]; j = i++) sum += (xy[j * 2] * xy[i * 2 + 1] - xy[i * 2] * xy[j * 2 + 1]) / 2;
  }
  return sum;
}

/** Cubic millimetres laid down for each kind of line. */
function laid({ path, thickness }: FilamentPlan) {
  const out: Record<string, number> = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (let i = 4; i < path.length; i += 4) {
    const kind = Math.floor(path[i + 3] / KIND_STEP);
    out[KINDS[kind]] += Math.hypot(path[i] - path[i - 4], path[i + 1] - path[i - 3]) * (path[i + 3] - kind * KIND_STEP) * thickness;
  }
  return out;
}
const total = (amounts: Record<string, number>) => Object.values(amounts).reduce((a, b) => a + b, 0);

test('cuts have the right area, with holes left open', () => {
  const [block] = new Cutter(stand(box(30, 20, 10))).cut([5]);
  near(area(block), 600, 0.1);
  const [plate] = new Cutter(stand(plateWithHole(40, 40, 6, 8, 64))).cut([3]);
  near(area(plate), 40 * 40 - Math.PI * 64, 1, 'plate with a hole');
  assert.equal(plate.starts.length - 1, 2, 'outline and hole');
});

test('a gap in the surface is closed instead of losing the layer', () => {
  // Without its last triangle, one side of the box is open.
  const open = box(30, 20, 10).slice(0, -9);
  for (const z of [2, 5, 8]) near(area(new Cutter(stand(open)).cut([z])[0]), 600, 2, `cut at ${z}`);
});

test('two parts that overlap count once', () => {
  const both = [...box(20, 20, 10), ...box(20, 20, 10).map((v, i) => (i % 3 === 0 ? v + 10 : v))];
  near(area(new Cutter(stand(both)).cut([5])[0]), 600, 0.1);
});

test('stretches of lines can be combined', () => {
  assert.deepEqual(overlap([0, 10, 20, 30], [5, 25]), [5, 10, 20, 25]);
  assert.deepEqual(without([0, 10, 20, 30], [5, 25]), [0, 5, 25, 30]);
  assert.deepEqual(without([0, 10], []), [0, 10]);
  assert.deepEqual(without([0, 10], [-1, 11]), []);
});

test('a print full of material uses as much as the part is made of', () => {
  const plan = sliceFilament(stand(box(30, 20, 10)), { ...filament, infill: 100, layerHeight: 0.2 }, 1e6);
  assert.equal(plan.layers, 50);
  assert.equal(plan.every, 1);
  near(total(laid(plan)), 6000, 5);
  assert.equal(laid(plan).support, 0);
});

test('infill and solid layers follow the settings', () => {
  const body = stand(box(40, 40, 20));
  const usual = laid(sliceFilament(body, { ...filament, infill: 20, topBottomLayers: 4, walls: 2, layerHeight: 0.2, lineWidth: 0.4 }, 1e6));
  // Two walls of 0.4 mm leave 38.4 mm square inside; 8 of 100 layers are solid.
  near(usual.skin, 38.4 * 38.4 * 1.6, 6, 'solid layers');
  near(usual.infill, 38.4 * 38.4 * 18.4 * 0.2, 8, 'infill');
  near(usual.outer + usual.inner, (4 * 39.6 + 4 * 38.8) * 0.4 * 20, 2, 'walls');
  const hollow = laid(sliceFilament(body, { ...filament, infill: 0, topBottomLayers: 0 }, 1e6));
  assert.equal(hollow.infill + hollow.skin, 0);
});

test('only what hangs in the air is supported', () => {
  assert.equal(findSupports(stand(box(30, 30, 30)), 2.6, 0.6, 0.5).length, 0, 'a box stands by itself');
  for (const size of [10, 17.3, 40, 61]) assert.equal(findSupports(stand(box(size, size, size)), 2.6, 0.6, 0.5).length, 0, `${size} mm box`);
  const inwards = stand(box(30, 30, 30));
  for (let i = 0; i < inwards.corner.length; i += 3) [inwards.corner[i], inwards.corner[i + 1]] = [inwards.corner[i + 1], inwards.corner[i]];
  assert.equal(findSupports(inwards, 2.6, 0.6, 0.5).length, 0, 'also with its faces pointing inwards');
  // A wide top on a narrow foot.
  const table = stand([...box(10, 10, 20), ...raise(box(40, 40, 4), 12)]);
  const held = findSupports(table, 2.5, 0.5, 0.5).flat();
  near(held.length * 2.5 * 0.5, 40 * 40 - 10 * 10, 10, 'area held up');
  for (const c of held) {
    assert.equal(c.foot, 0);
    near(c.top, 20, 1);
  }
  assert.ok(laid(sliceFilament(table, { ...filament, supports: true }, 1e6)).support > 0);
  assert.equal(laid(sliceFilament(table, { ...filament, supports: false }, 1e6)).support, 0);
});

test('a print that is too large to show gets thicker layers, not a shorter time', () => {
  const body = stand(sphere(20, 48));
  const full = sliceFilament(body, filament, 1e6), small = sliceFilament(body, filament, 6000);
  assert.ok(small.every > 1);
  assert.ok(small.path.length / 4 < 9000, `${small.path.length / 4} points`);
  assert.equal(small.layers, full.layers);
  near(small.seconds, full.seconds, 20, 'time');
});

test('time runs forward and includes speeding up and slowing down', () => {
  const plan = sliceFilament(stand(sphere(15, 32)), filament, 1e6);
  for (let i = 1; i < plan.clock.length; i++) assert.ok(plan.clock[i] >= plan.clock[i - 1], `point ${i}`);
  assert.equal(plan.clock.length, plan.path.length / 4);
  assert.equal(plan.ends[plan.ends.length - 1], plan.clock.length);

  // 100 mm from rest to rest at 100 mm/s and 1000 mm/s² take 1.1 s.
  const line = Float32Array.of(0, 0, 0.2, 0, 0, 0, 0.2, 0, 100, 0, 0.2, 4 * KIND_STEP + 0.4);
  // The first layer is slow, so the line is in the second one.
  const clock = planMoves(line, Uint32Array.of(1, 3), { speed: 100, acceleration: 1000 });
  near(clock[2], 6, 1, 'stretched to the time a layer needs to cool');
  const long = planMoves(line.map((v) => (v === 100 ? 1000 : v)), Uint32Array.of(1, 3), { speed: 100, acceleration: 1000 });
  near(long[2], 10.1, 0.5);
});

test('resin layers add up to the part and to the time on the settings', () => {
  const plan = sliceResin(stand(box(30, 20, 10)), { ...resin, layerHeight: 0.05, exposure: 2, bottomExposure: 30, bottomLayers: 5, lift: 6 }, 500);
  assert.equal(plan.layers, 200);
  assert.equal(plan.pillars.length, 0, 'flat on the plate');
  near(plan.seconds, 195 * 8 + 5 * 36, 0.01);
  near(plan.steps.reduce((a, b) => a + b, 0), plan.seconds, 0.01);
  const fewer = sliceResin(stand(box(30, 20, 10)), { ...resin, layerHeight: 0.05, exposure: 2, bottomExposure: 30, bottomLayers: 5, lift: 6 }, 40);
  assert.equal(fewer.masks.ends.length, 40);
  near(fewer.seconds, plan.seconds, 0.01);
});

test('a hollow resin part has a skin and a closed floor', () => {
  const mask = (plan: ReturnType<typeof sliceResin>, k: number) => {
    const { xy, loops, ends } = plan.masks;
    const starts = [...loops.subarray(k ? ends[k - 1] : 0, ends[k] + 1)];
    return area({ xy: Float64Array.from(xy), starts });
  };
  const plan = sliceResin(stand(box(30, 30, 30)), { ...resin, hollow: true, wall: 2 }, 300);
  near(mask(plan, 150), 30 * 30 - 26 * 26, 1);
  near(mask(plan, 3), 900, 0.1);
  near(mask(plan, 297), 900, 0.1);
});

test('a resin part that hangs in the air is lifted onto supports', () => {
  const plan = sliceResin(stand(sphere(15, 32)), resin, 400);
  assert.ok(plan.pillars.length > 0);
  assert.equal(plan.lift, 5);
  near(plan.height, 35, 1);
  assert.equal(sliceResin(stand(sphere(15, 32)), { ...resin, supportPct: 0 }, 400).lift, 0);
});

test('print settings saved by an earlier version are completed', () => {
  const { speed: _s, acceleration: _a, ...oldFilament } = { ...filament, infill: 35 };
  const { layerHeight: _l, exposure: _e, ...oldResin } = { ...resin, wall: 3 };
  const print = completePrint({ process: 'resin', filament: oldFilament, resin: oldResin });
  assert.equal(print.process, 'resin');
  assert.equal(print.filament.infill, 35);
  assert.equal(print.filament.speed, filament.speed);
  assert.equal(print.resin.wall, 3);
  assert.equal(print.resin.layerHeight, resin.layerHeight);
  assert.deepEqual(completePrint(), DEFAULT_SETTINGS.print);
});

test('a saved picture keeps the subject with a little room around it', () => {
  const { x, y, w, h } = cropTo({ l: 400, t: 300, r: 800, b: 600 }, 1600, 900);
  assert.ok(x < 400 && y < 300 && x + w > 800 && y + h > 600);
  assert.ok(w < 400 * 1.25 && h < 300 * 1.35, `${w} x ${h}`);
  near(400 - x, x + w - 800, 0.1, 'same room left and right');

  // Zoomed in on a detail: the picture ends where the view does.
  const detail = cropTo({ l: -500, t: -200, r: 2500, b: 1400 }, 1600, 900);
  assert.deepEqual(detail, { x: 0, y: 0, w: 1600, h: 900 });

  const rod = cropTo({ l: 100, t: 440, r: 1500, b: 460 }, 1600, 900);
  near(rod.w / rod.h, 2.4, 0.1, 'a long rod');
});
