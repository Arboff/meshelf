import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { DEFAULT_SETTINGS } from '../shared/defaults.ts';
import { centred, packMesh, unpackMesh, weld } from '../shared/mesh.ts';
import { parseStl, StatsBuilder } from '../shared/stl.ts';
import type { PrintSettings, Vec3 } from '../shared/types.ts';
import { estimate, solidVolume } from '../src/viewer/estimate.ts';
import { buildTopology, CircleFinder, sampleSolid } from '../src/viewer/mesh-core.ts';
import { asciiStl, binaryStl, box, cylinder, plateWithHole, sphere } from './shapes.ts';

const Z_UP: { x: Vec3; y: Vec3; z: Vec3 } = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const near = (actual: number, expected: number, percent: number, what = '') =>
  assert.ok(Math.abs(actual - expected) <= (Math.abs(expected) * percent) / 100, `${what} expected ${expected}, got ${actual}`);

function load(values: number[], bytes: Uint8Array<ArrayBuffer> = binaryStl(values)) {
  const corners = parseStl(bytes.buffer);
  const counted = new StatsBuilder();
  for (let i = 0; i < corners.length; i += 9) counted.add(...(corners.slice(i, i + 9) as unknown as Parameters<StatsBuilder['add']>));
  const mesh = { ...centred(corners), stats: counted.finish() };
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(mesh.positions, 3));
  const bvh = new MeshBVH(geometry, { indirect: true });
  const half = mesh.stats.max.map((hi, k) => (hi - mesh.stats.min[k]) / 2) as Vec3;
  const samples = sampleSolid(bvh, Z_UP, { min: half.map((v) => -v) as Vec3, max: half }, Infinity, false);
  return { ...mesh, samples, topology: buildTopology(mesh.positions), model: { units: 'mm' as const, stats: mesh.stats } };
}

const filament = (change: Partial<PrintSettings['filament']>): PrintSettings => ({
  ...DEFAULT_SETTINGS.print,
  process: 'filament',
  filament: { ...DEFAULT_SETTINGS.print.filament, ...change },
});
const resin = (change: Partial<PrintSettings['resin']>): PrintSettings => ({
  ...DEFAULT_SETTINGS.print,
  process: 'resin',
  resin: { ...DEFAULT_SETTINGS.print.resin, ...change },
});

test('binary and AutoCAD text files give the same size and volume', () => {
  const values = box(20, 30, 40, [100, 200, 300]);
  const text = new TextEncoder().encode(asciiStl(values)) as Uint8Array<ArrayBuffer>;
  for (const part of [load(values), load(values, text)]) {
    assert.equal(part.stats.triangles, 12);
    near(part.stats.volume, 24_000, 0.001);
    near(part.stats.area, 2 * (600 + 800 + 1200), 0.001);
    assert.deepEqual(part.center, [100, 200, 300]);
  }
});

test('a binary file whose header starts with "solid" is still read as binary', () => {
  const part = load([], binaryStl(box(10, 10, 10), 'solid made by some exporter, facet'));
  near(part.stats.volume, 1000, 0.001);
});

test('volume stays exact for parts drawn far from the origin', () => {
  near(load(box(16, 16, 16, [65536, -65536, 32768])).stats.volume, 4096, 0.001);
});

test('a solid box uses exactly its volume at 100% infill', () => {
  const part = load(box(20, 20, 20));
  const result = estimate(part.model, part.samples, filament({ infill: 100 }));
  near(result.volume, 8, 0.01);
  near(result.grams, 8 * 1.24, 0.01);
  near(result.metres, 8 / (Math.PI * 0.875 ** 2), 0.01);
  near(result.cost, (8 * 1.24 * 20) / 1000, 0.01);
});

test('shell of a box matches the exact geometry', () => {
  const part = load(box(20, 20, 20));
  const result = estimate(part.model, part.samples, filament({ infill: 0, walls: 2, lineWidth: 0.5, topBottomLayers: 5, layerHeight: 0.2 }));
  near(result.volume, (8000 - 18 * 18 * 18) / 1000, 2, 'box shell');
});

test('shell of a thin plate does not overshoot', () => {
  const part = load(box(60, 40, 1.2));
  const result = estimate(part.model, part.samples, filament({ infill: 10 }));
  near(result.volume, 2.88, 0.5, 'a plate thinner than its top and bottom layers is solid');
});

test('hollow resin sphere matches the exact shell', () => {
  const part = load(sphere(15, 128));
  const result = estimate(part.model, part.samples, resin({ hollow: true, wall: 2, supportPct: 0 }));
  near(result.volume, ((4 / 3) * Math.PI * (15 ** 3 - 13 ** 3)) / 1000, 2, 'sphere shell');
});

test('space under an overhang is counted for supports', () => {
  // A table: 40x40x2 top, 20 mm up, on a 10x10 leg that runs into it.
  const part = load([...box(40, 40, 2, [0, 0, 21]), ...box(10, 10, 20, [0, 0, 10])]);
  near(part.samples.supportSpace, (1600 - 100) * 20, 2, 'space under the table');
  assert.equal(load(box(20, 20, 20)).samples.supportSpace, 0);
});

test('overlapping bodies are counted once', () => {
  const part = load([...box(20, 20, 20), ...box(20, 20, 20, [10, 0, 0])]);
  near(solidVolume(part.model, part.samples), 12, 1.5, 'two boxes sharing half their volume');
  near(solidVolume(load(box(5, 6, 7)).model), 0.21, 0.001);
});

test('units scale the volume', () => {
  const part = load(box(1, 1, 1));
  near(solidVolume({ ...part.model, units: 'in' }), 16.387, 0.01);
});

test('closed and open meshes are told apart', () => {
  assert.equal(load(box(10, 10, 10)).topology.openEdges, 0);
  assert.equal(load(plateWithHole(40, 30, 5, 6)).topology.openEdges, 0);
  assert.equal(load(box(10, 10, 10).slice(9)).topology.openEdges, 3);
});

test('a box shows its 12 edges and a cylinder only its two rims', () => {
  assert.equal(load(box(10, 10, 10)).topology.edges.length / 2, 12);
  assert.equal(load(cylinder(10, 5, 64)).topology.edges.length / 2, 128);
});

test('triangles squashed to a line are ignored', () => {
  const line = [5, 5, 5, -5, 5, 5, 5, 5, 5];
  const { topology } = load([...box(10, 10, 10), ...line, ...line]);
  assert.equal(topology.openEdges, 0);
  assert.equal(topology.edges.length / 2, 12);
});

test('smooth shading leaves flat faces flat', () => {
  const { topology, positions } = load(cylinder(10, 5, 64));
  for (let i = 0; i < positions.length; i += 9) {
    if (positions[i + 2] !== positions[i + 5] || positions[i + 2] !== positions[i + 8]) continue;
    assert.ok(Math.abs(topology.normals[i + 2]) > 0.999);
  }
});

test('one click on a hole finds its diameter', () => {
  const { topology, positions } = load(plateWithHole(40, 30, 5, 6, 48));
  const finder = new CircleFinder(topology, positions);
  let holes = 0;
  for (let i = 0; i < topology.edges.length; i += 2) {
    const circle = finder.find(topology.edges[i], topology.edges[i + 1]);
    if (!circle) continue;
    holes++;
    near(circle.radius, 6, 0.01);
    near(circle.sweep, Math.PI * 2, 0.01);
    assert.ok(Math.abs(circle.normal.z) > 0.9999);
  }
  assert.equal(holes, 96, 'both rims, and none of the straight edges');
});

test('the compact copy for the viewer gives back every triangle exactly', () => {
  for (const values of [box(20, 30, 40, [100, 200, 300]), sphere(17.3), plateWithHole(40, 40, 5, 8), cylinder(5, 9)]) {
    const { positions, center } = centred(parseStl(binaryStl(values).buffer));
    const packed = packMesh(positions, center);
    const back = unpackMesh(packed.buffer);
    assert.deepEqual(back.positions, positions);
    assert.deepEqual(back.center, center);
    const direct = weld(positions, 0);
    assert.deepEqual(back.corner, direct.corner);
    assert.deepEqual(back.vertexCorner, direct.vertexCorner);
    assert.ok(packed.length < binaryStl(values).length / 2);
  }
  assert.throws(() => unpackMesh(packMesh(new Float32Array(9), [0, 0, 0]).buffer.slice(0, 50)), /incomplete/);
});
