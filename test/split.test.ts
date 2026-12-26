import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { scaleSplit } from '../shared/scale.ts';
import { parseStl } from '../shared/stl.ts';
import type { Vec3 } from '../shared/types.ts';
import { liftOf, spread } from '../src/split/apart.ts';
import type { Cut, Part, Split } from '../src/split/Split.ts';
import { zipParts } from '../src/split/stl.ts';
import { catMesh, looseEdges, splitter } from './sculpt.ts';
import { box, plateWithHole, sphere } from './shapes.ts';

const PEGS = { pegs: true, gap: 0.2 }, NONE = { pegs: false, gap: 0.2 };
const flat = (at: Vec3, normal: Vec3, more: Partial<Cut> = {}): Cut => ({ at, normal, whole: true, ...more });
const total = (parts: { volume: number }[]) => parts.reduce((sum, p) => sum + p.volume, 0);
const near = (a: number, b: number, by: number, what = '') => assert.ok(Math.abs(a - b) <= by, `${what} ${a} is not ${b}`);
const closed = (parts: Part[]) => parts.forEach((p, i) => assert.equal(looseEdges(p.positions), 0, `part ${i + 1} has open edges`));
const turned = (values: number[]) => {
  const out: number[] = [];
  for (let i = 0; i < values.length; i += 9) out.push(...values.slice(i, i + 3), ...values.slice(i + 6, i + 9), ...values.slice(i + 3, i + 6));
  return out;
};

/** How far a part reaches from the middle of a peg along both sides of its square, some way down. Its outside is left out. */
function reach({ positions: p }: Part, { at, way, square }: { at: Vec3; way: Vec3; square: Vec3[] }, down: number): [number, number] {
  const side = (a: Vec3, b: Vec3): Vec3 => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], long = Math.hypot(...d);
    return d.map((v) => v / long) as Vec3;
  };
  const u = side(square[0], square[1]), v = side(square[1], square[2]);
  const on = (axis: Vec3, i: number) => axis.reduce((sum, a, k) => sum + a * (p[i + k] - at[k]), 0);
  let x = 0, y = 0;
  for (let t = 0; t < p.length; t += 9) {
    for (const [a, b] of [[t, t + 3], [t + 3, t + 6], [t + 6, t]]) {
      const da = on(way, a) - down, db = on(way, b) - down;
      if (da > 0 === db > 0) continue;
      const k = da / (da - db), px = Math.abs(on(u, a) + (on(u, b) - on(u, a)) * k), py = Math.abs(on(v, a) + (on(v, b) - on(v, a)) * k);
      if (Math.max(px, py) > 12) continue;
      [x, y] = [Math.max(x, px), Math.max(y, py)];
    }
  }
  return [x, y];
}

test('a plane through a block leaves two closed parts that add up to it', () => {
  const s = splitter(box(40, 40, 80));
  const { parts, cuts } = s.run([flat([0, 0, 10], [0, 0, 1])], NONE);
  assert.equal(parts.length, 2);
  closed(parts);
  near(parts[0].volume, 40 * 40 * 50, 0.5);
  near(parts[1].volume, 40 * 40 * 30, 0.5);
  assert.equal(cuts[0].state, 'done');
  assert.equal(cuts[0].peg, null);
});

test('pegs are squares that get smaller, and the hole is 0.2 mm wider all around', () => {
  const s = splitter(box(40, 40, 80));
  const { parts, cuts, pegs } = s.run([flat([0, 0, 10], [0, 0, 1])], PEGS);
  closed(parts);
  assert.equal(pegs.length, 1);
  const [peg] = pegs;
  // The peg points from the part that has it into the other one.
  const male = parts.findIndex((p) => (peg.way[2] > 0 ? p.max[2] > 10 && p.min[2] < 0 : p.min[2] < 10 && p.max[2] > 10));
  const [a, b] = [parts[male], parts[1 - male]];
  const widths: number[] = [];
  for (const down of [peg.deep * 0.2, peg.deep * 0.5, peg.deep * 0.8]) {
    const inner = reach(a, peg, down), outer = reach(b, peg, down);
    near(inner[0], inner[1], 1e-3, 'the peg is square:');
    near(outer[0], outer[1], 1e-3, 'the hole is square:');
    near(outer[0] - inner[0], 0.2, 0.02, 'gap:');
    widths.push(inner[0]);
  }
  assert.ok(widths[0] > widths[1] && widths[1] > widths[2], 'it gets smaller towards its end');
  near(widths[0] - widths[1], widths[1] - widths[2], 1e-3, 'evenly:');
  assert.ok(total(parts) < 40 * 40 * 80);

  const other = s.run([flat([0, 0, 10], [0, 0, 1], { swap: cuts[0].peg === 'up' ? 'down' : 'up' })], PEGS);
  assert.notEqual(other.cuts[0].peg, cuts[0].peg);
  near(other.pegs[0].way[2], -peg.way[2], 1e-6);
  closed(other.parts);
  // A wider gap makes more room.
  const wide = s.run([flat([0, 0, 10], [0, 0, 1])], { pegs: true, gap: 0.4 });
  assert.ok(total(wide.parts) < total(parts));
});

test('a tilted plane cuts as cleanly as a straight one', () => {
  const s = splitter(box(40, 30, 80));
  for (const normal of [[0.4, 0, 0.9], [0.3, -0.5, 0.7], [1, 1, 1]] as Vec3[]) {
    const plain = s.run([flat([1, 2, 3], normal)], NONE);
    assert.equal(plain.parts.length, 2);
    closed(plain.parts);
    near(total(plain.parts), 40 * 30 * 80, 1);
    const { parts, pegs } = s.run([flat([1, 2, 3], normal)], PEGS);
    assert.equal(pegs.length, 1);
    closed(parts);
  }
});

const table = [...box(60, 60, 10, [0, 0, 35]), ...[[-25, -25], [25, -25], [25, 25], [-25, 25]].flatMap(([x, y]) => box(8, 8, 31, [x, y, 15]))];

test('a cut goes right through, or only where its point is', () => {
  const s = splitter(table);
  const all = s.run([flat([0, 0, 12], [0, 0, 1])], PEGS);
  assert.equal(all.parts.length, 5);
  closed(all.parts);
  const one = s.run([flat([20, 21, 12], [0, 0, 1], { whole: false })], PEGS);
  assert.equal(one.parts.length, 2);
  closed(one.parts);
  assert.ok(one.parts[1].min[0] > 20 && one.parts[1].min[1] > 20, 'the leg next to the point came off');
});

test('cuts that take nothing off say why', () => {
  const s = splitter(box(20, 20, 20));
  const twice = s.run([flat([0, 0, 0], [0, 0, 1]), flat([0, 0, 0], [0, 0, 1]), flat([0, 0, 50], [0, 0, 1])], PEGS);
  assert.deepEqual(twice.cuts.map((c) => c.state), ['done', 'crumb', 'missed']);
  assert.equal(twice.parts.length, 2);
  const ring = splitter(plateWithHole(60, 60, 8, 20));
  const once = ring.run([flat([25, 0, 4], [0, 1, 0], { whole: false })], PEGS);
  assert.equal(once.cuts[0].state, 'attached');
  assert.equal(once.parts.length, 1);
  const both = ring.run([flat([25, 0, 4], [0, 1, 0], { whole: false }), flat([-25, 0, 4], [0, 1, 0], { whole: false })], PEGS);
  assert.deepEqual(both.cuts.map((c) => c.state), ['done', 'done']);
  assert.equal(both.parts.length, 2);
  closed(both.parts);
});

test('hollow and overlapping bodies stay what they are', () => {
  const inner = sphere(14), outer = sphere(20);
  const shell = splitter([...outer, ...turned(inner)]);
  const halves = shell.run([flat([0, 0, 0.3], [0, 0, 1])], NONE);
  assert.equal(halves.parts.length, 2);
  closed(halves.parts);
  near(total(halves.parts), shell.solid.volume, 1);
  assert.ok(total(halves.parts) < (4 / 3) * Math.PI * (20 ** 3 - 14 ** 3));

  const cross = splitter([...box(60, 10, 10), ...box(10, 60, 11)]);
  const { parts } = cross.run([flat([0, 17, 0], [0, 1, 0])], PEGS);
  assert.equal(parts.length, 2);
  closed(parts);
});

const cat = splitter(catMesh(1.6));
/** Points at the cat from its right side, and gives back where to cut. */
function tap(s: Split, x: number, z: number, cuts: Cut[]): Cut[] {
  const hit = s.hit({ from: [x, -90, z], way: [0, 1, 0] }, []);
  assert.ok(hit, `nothing at ${x}, ${z}`);
  return s.limb(hit.point, hit.normal, cuts);
}

test('one tap takes a whole leg off a cat, and the parts come as STL files in a ZIP', () => {
  cat.run([], PEGS);
  const cuts: Cut[] = [];
  for (const [x, z] of [[21, 12], [-28, 14], [-53, 66]]) {
    const found = tap(cat, x, z, cuts);
    assert.equal(found.length, 1);
    cuts.push(...found);
    assert.equal(cat.run(cuts, PEGS).parts.length, cuts.length + 1);
  }
  const { parts, pegs } = cat.run(cuts, PEGS);
  closed(parts);
  assert.equal(pegs.length, 3);
  // All of the leg, not just the paw, and not the body with it.
  assert.ok(parts.slice(1).every((p) => p.max[2] - p.min[2] > 15 && p.volume < parts[0].volume * 0.2));

  const files = unzipSync(zipParts(parts, 'Cat: big/one'));
  assert.deepEqual(Object.keys(files), [1, 2, 3, 4].map((n) => `Cat- big-one part ${n}.stl`));
  Object.values(files).forEach((file, i) => {
    const corners = parseStl(file.slice().buffer);
    assert.equal(looseEdges(new Float32Array(corners)), 0);
    const low = [0, 1, 2].map((k) => Math.min(...corners.filter((_, j) => j % 3 === k))), high = [0, 1, 2].map((k) => Math.max(...corners.filter((_, j) => j % 3 === k)));
    near(low[2], 0, 1e-5, 'it stands on the plate:');
    near(low[0] + high[0], 0, 1e-4);
    [0, 1, 2].forEach((k) => near(high[k] - low[k], parts[i].max[k] - parts[i].min[k], 1e-3));
  });

  const offsets = spread(cat.run(cuts, PEGS));
  assert.deepEqual(offsets[0], [0, 0, 0]);
  assert.ok(offsets.slice(1).every((o) => Math.hypot(...o) > Math.max(...pegs.map((p) => p.deep))), 'pegs come all the way out');
  assert.ok(liftOf(parts, offsets) > 0);
});

test('a line drawn across the legs cuts what it goes across and nothing else', () => {
  cat.run([], PEGS);
  const line = (x0: number, z0: number, x1: number, z1: number) =>
    Array.from({ length: 60 }, (_, i) => ({ from: [x0 + ((x1 - x0) * i) / 59, -90, z0 + ((z1 - z0) * i) / 59] as Vec3, way: [0, 1, 0] as Vec3 }));
  const leg = cat.run(cat.stroke(line(12, 14, 34, 14), false, []), PEGS);
  assert.ok(leg.parts.length >= 2 && leg.parts.length <= 3);
  closed(leg.parts);
  assert.ok(leg.parts[0].min[0] < -40, 'the rest is still in one piece');
  cat.run([], PEGS);
  assert.deepEqual(cat.stroke(line(0, 90, 30, 90), false, []), []);
});

test('cuts move along when the model is resized', () => {
  const plan = { pegs: true, gap: 0.2, cuts: [{ id: 'a', at: [1, 2, 3] as Vec3, normal: [0, 0, 1] as Vec3 }, { id: 'b', at: [0, 0, 0] as Vec3, normal: [Math.SQRT1_2, 0, Math.SQRT1_2] as Vec3, whole: true as const }] };
  const double = scaleSplit(plan, [2, 2, 2])!;
  assert.deepEqual(double.cuts[0], { id: 'a', at: [2, 4, 6], normal: [0, 0, 1] });
  assert.equal(double.gap, 0.2);
  const tall = scaleSplit(plan, [1, 1, 2])!;
  // A plane at 45 degrees gets steeper, and (1, 0, -2) still lies in it.
  near(tall.cuts[1].normal[0] - 2 * tall.cuts[1].normal[2], 0, 1e-12);
  const seam = Array.from({ length: 8 }, (_, i): Vec3 => [i, 1, 2]);
  assert.deepEqual(scaleSplit({ ...plan, cuts: [{ ...plan.cuts[0], seam }] }, [2, 3, 4])!.cuts[0].seam, seam.map(([x]) => [x * 2, 3, 8]));
  assert.equal(scaleSplit(null, [2, 2, 2]), null);
});
