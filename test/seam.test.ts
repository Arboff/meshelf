import assert from 'node:assert/strict';
import { test } from 'node:test';
import Module from 'manifold-3d';
import type { Vec3 } from '../shared/types.ts';
import type { Cut, Idea, Part, Split } from '../src/split/Split.ts';
import { unite } from '../src/split/unite.ts';
import { buildTopology } from '../src/viewer/mesh-core.ts';
import { bearMesh, catMesh, figureMesh, looseEdges, splitter } from './sculpt.ts';
import { box, sphere } from './shapes.ts';

const PEGS = { pegs: true, gap: 0.2 }, NONE = { pegs: false, gap: 0.2 };
const { Manifold, Mesh, ...wasm } = await Module().then((m) => (m.setup(), m));
const far = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const search = (s: Split) => [...s.search()].filter((idea) => idea !== null) as Idea[];
const closed = (parts: Part[]) => parts.forEach((p, i) => assert.equal(looseEdges(p.positions), 0, `part ${i + 1} has open edges`));
const solid = ({ positions }: Part) => {
  const mesh = new Mesh({ numProp: 3, vertProperties: positions, triVerts: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) });
  const body = new Manifold(mesh.merge());
  assert.equal(body.status(), 'NoError');
  return body;
};
/** Where the outside is, looking straight at the model from the front. */
const front = (s: Split, x: number, z: number): Vec3 => {
  const [hit] = s.bodies.along([x, -200, z], [0, 1, 0]);
  assert.ok(hit, `nothing at ${x}, ${z}`);
  return [x, -200 + hit.away, z];
};

const figure = splitter(figureMesh());
const ideas = search(figure);

test('good places to cut are found without asking: neck, shoulders and hips', () => {
  const at = (x: number, y: number, z: number, by: number) => ideas.filter((i) => far(i.blade.at, [x, y, z]) < by).length;
  assert.equal(ideas.length, 5, ideas.map((i) => i.blade.at.map(Math.round).join('/')).join(' '));
  assert.equal(at(0, 0, 76, 6), 1, 'neck');
  for (const side of [1, -1]) {
    assert.equal(at(side * 12, 0, 66, 7), 1, 'shoulder');
    assert.equal(at(side * 6, 0, 42, 8), 1, 'hip');
  }
  assert.ok(ideas.every((i) => i.blade.seam), 'all of them follow a crease');
  assert.deepEqual(search(splitter(box(40, 30, 20))), [], 'a plain block has none');
});

test('parts cut along a curved line are closed, fit, and slide apart', () => {
  const blades = ideas.map((i) => i.blade);
  const plain = figure.run(blades, NONE);
  assert.equal(plain.parts.length, 6);
  closed(plain.parts);
  const sum = plain.parts.reduce((all, p) => all + p.volume, 0);
  assert.ok(Math.abs(sum / figure.solid.volume - 1) < 1e-4, 'nothing is lost');
  // The edge of the cut is where the line was.
  blades.forEach((blade, i) => {
    const edge = plain.cuts[i].seams.flatMap((s) => s.lines).flatMap((l) => Array.from({ length: l.length / 3 }, (_, k) => l.slice(k * 3, k * 3 + 3) as Vec3));
    for (const p of blade.seam!) assert.ok(Math.min(...edge.map((q) => far(p, q))) < 1.2, `cut ${i + 1} leaves its line`);
  });

  const { parts, cuts, pegs } = figure.run(blades, PEGS);
  closed(parts);
  assert.ok(cuts.every((c) => c.state === 'done' && c.peg));
  assert.equal(pegs.length, 5);
  const bodies = parts.map(solid);
  cuts.forEach((cut, i) => {
    const { up, down } = cut.sides[0], out = pegs[i].way;
    const [a, b] = [bodies[up], bodies[down]];
    assert.ok(Manifold.intersection(a, b).volume() < 0.1, `parts of cut ${i + 1} are in each other`);
    const way = out.map((v) => v * Math.sign(out.reduce((all, o, k) => all + o * cut.normal[k], 0))) as Vec3;
    for (const by of [0.5, 3, 12]) assert.ok(Manifold.intersection(a.translate(way.map((v) => v * by) as Vec3), b).volume() < 0.05, `cut ${i + 1} is stuck after ${by} mm`);
  });
});

test('one tap uses the place that was found', () => {
  figure.run([], NONE);
  const hand = front(figure, 31, 34);
  const [blade] = figure.limb(hand, [0, -1, 0], []);
  assert.ok(ideas.some((i) => i.blade === blade));
  assert.equal(figure.partsAt([hand])[0], 0);
});

test('a line drawn roughly finds the crease and goes all the way around', () => {
  // Wobbling by 2 mm, across the front of the neck only.
  const drawn = Array.from({ length: 24 }, (_, i) => front(figure, -4 + (i / 23) * 8, 77.5 + Math.sin(i) * 1));
  const seen = figure.seams.trace(drawn, 3);
  assert.ok(seen && seen.length > 3);
  const blade = figure.seams.close(drawn, 3, [0, 1, 0]);
  assert.ok(blade?.seam);
  assert.ok(blade.seam.some((p) => p[1] > 3), 'the back too');
  const neck = ideas.find((i) => far(i.blade.at, [0, 0, 76]) < 6)!;
  assert.ok(far(blade.at, neck.blade.at) < 3);
  const { parts, cuts } = figure.run([blade], PEGS);
  assert.equal(cuts[0].state, 'done');
  assert.equal(parts.length, 2);
  closed(parts);
});

test('a point of the line can be dragged, and what is on the other side stays', () => {
  const seam = ideas.find((i) => far(i.blade.at, [0, 0, 76]) < 6)!.blade.seam!;
  const index = seam.reduce((best, p, i) => (p[1] < seam[best][1] ? i : best), 0);
  const to = front(figure, seam[index][0], seam[index][2] - 3);
  const blade = figure.seams.pull(seam, index, to);
  assert.ok(blade?.seam);
  assert.ok(Math.min(...blade.seam.map((p) => far(p, to))) < 1);
  const back = seam.reduce((best, p) => (p[1] > best[1] ? p : best));
  assert.ok(Math.min(...blade.seam.map((p) => far(p, back))) < 1);
  closed(figure.run([blade], PEGS).parts);
});

test('a straight cut can follow the shape instead, and takes off about the same', () => {
  const cat = splitter(catMesh(1.6));
  cat.run([], NONE);
  const hit = cat.hit({ from: [21, -90, 12], way: [0, 1, 0] }, [])!;
  const flat: Cut = cat.limb(hit.point, hit.normal, [])[0];
  assert.equal(flat.seam, undefined);
  const bent = cat.hide(flat, []);
  assert.ok(bent?.seam);
  const [a, b] = [flat, bent].map((cut) => cat.run([cut], PEGS).parts);
  closed(b);
  assert.ok(b[1].volume > a[1].volume * 0.6 && b[1].volume < a[1].volume * 1.8);
});

test('bodies pushed into each other are melted into one, and then a limb comes off whole', async () => {
  const load = async () => ({ Manifold, Mesh, ...wasm }) as Awaited<ReturnType<typeof Module>>;
  const melt = (values: number[]) => {
    const positions = new Float32Array(values), { corner, vertexCorner, normals } = buildTopology(positions);
    return unite({ positions, corner, vertexCorner, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, normals, load);
  };
  const one = await melt(bearMesh());
  assert.ok(one);
  assert.equal(looseEdges(one.source.positions as Float32Array), 0);
  const bear = splitter(Array.from(one.source.positions));
  assert.equal(bear.solid.shells, 1);
  const found = search(bear);
  assert.ok(found.length >= 5, `${found.length} places`);
  const { parts, cuts } = bear.run(found.map((i) => i.blade), PEGS);
  assert.equal(parts.length, found.length + 1);
  assert.ok(cuts.every((c) => c.state === 'done'));
  closed(parts);

  assert.equal(await melt(box(10, 10, 10)), null, 'there is only one');
  const inside = sphere(5);
  const turned = Array.from({ length: inside.length / 9 }, (_, t) => [0, 1, 2, 6, 7, 8, 3, 4, 5].map((k) => inside[t * 9 + k])).flat();
  assert.equal(await melt([...sphere(9), ...turned]), null, 'hollow stays hollow');
});
