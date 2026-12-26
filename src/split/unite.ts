import type { ManifoldToplevel } from 'manifold-3d';
import { makeSolid, type Source } from './Mesh.ts';
import { shadeAt } from './shade.ts';

/**
 * Many models are made of several bodies pushed into each other, such as a leg into a belly. This melts them into one, so
 * that what is hidden inside no longer gets in the way of cuts and pegs. Null when there is nothing to melt, or it failed.
 */
export async function unite(source: Source, normals: Float32Array, load: () => Promise<ManifoldToplevel>): Promise<{ source: Source; normals: Float32Array } | null> {
  const { mesh, shells } = makeSolid(source);
  // Hundreds of loose crumbs are not a model made of bodies.
  if (shells < 2 || shells > 400) return null;
  const volumes = new Float64Array(shells), lists = Array.from({ length: shells }, (): number[] => []);
  for (let t = 0; t < mesh.triangles; t++) {
    if (mesh.shell[t] < 0 || mesh.flat(t)) continue;
    volumes[mesh.shell[t]] += mesh.under(t);
    lists[mesh.shell[t]].push(t);
  }
  // The inside of something hollow is a body turned inside out.
  if (volumes.some((v) => v < 0)) return null;

  const { Manifold, Mesh } = await load();
  const own: { delete(): void }[] = [];
  try {
    const bodies = lists.map((list) => {
      const number = new Map<number, number>(), points: number[] = [], corners = new Uint32Array(list.length * 3);
      list.forEach((t, i) => {
        for (let k = 0; k < 3; k++) {
          const v = mesh.tri[t * 3 + k];
          let n = number.get(v);
          if (n === undefined) {
            number.set(v, (n = number.size));
            points.push(...mesh.point(v));
          }
          corners[i * 3 + k] = n;
        }
      });
      const body = new Manifold(new Mesh({ numProp: 3, vertProperties: new Float32Array(points), triVerts: corners, faceID: Uint32Array.from(list) }));
      own.push(body);
      return body;
    });
    const all = Manifold.union(bodies);
    own.push(all);
    const made = all.getMesh();
    const count = made.triVerts.length / 3;
    if (all.status() !== 'NoError' || !count) return null;

    // Corners at the same place on two bodies are one from now on.
    const same = Uint32Array.from({ length: made.vertProperties.length / made.numProp }, (_, i) => i);
    made.mergeFromVert?.forEach((v, i) => (same[v] = made.mergeToVert[i]));
    const positions = new Float32Array(count * 9), shades = new Float32Array(count * 9), corner = new Uint32Array(count * 3);
    const number = new Int32Array(same.length).fill(-1), first: number[] = [];
    for (let h = 0; h < corner.length; h++) {
      let v = made.triVerts[h];
      while (same[v] !== v) v = same[v];
      if (number[v] < 0) {
        number[v] = first.length;
        first.push(h);
      }
      corner[h] = number[v];
      for (let k = 0; k < 3; k++) positions[h * 3 + k] = made.vertProperties[v * made.numProp + k];
    }
    for (let t = 0; t < count; t++) {
      const from = made.faceID[t];
      const p = positions.subarray(t * 9, t * 9 + 9);
      const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2], vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
      const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], long = Math.hypot(...n) || 1;
      for (let k = 0; k < 3; k++) {
        const shade = from * 3 < source.corner.length ? shadeAt(mesh, source, normals, from, p.subarray(k * 3, k * 3 + 3)) : null;
        shades.set(shade ?? n.map((v) => v / long), t * 9 + k * 3);
      }
    }
    return { source: { positions, corner, vertexCorner: Uint32Array.from(first), matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, normals: shades };
  } catch {
    // Surfaces that go through themselves cannot always be melted. The bodies are then cut one by one.
    return null;
  } finally {
    for (const item of own) item.delete();
  }
}
