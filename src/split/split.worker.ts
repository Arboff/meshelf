import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH, type SerializedBVH } from 'three-mesh-bvh';
import wasm from 'manifold-3d/manifold.wasm?url';
import type { Vec3 } from '../../shared/types.ts';
import type { Blade } from './cut.ts';
import type { Source } from './Mesh.ts';
import { Split, type Cut, type Idea, type Part, type Result, type Sight } from './Split.ts';
import { zipParts } from './stl.ts';
import { unite } from './unite.ts';

export type SplitRequest =
  | ({ type: 'open'; normals: Float32Array; bvh: SerializedBVH } & Source)
  | { type: 'build'; job: number; cuts: Cut[]; pegs: boolean; gap: number }
  | { type: 'limb'; job: number; sight: Sight; offsets: Vec3[]; cuts: Cut[] }
  | { type: 'stroke'; job: number; sights: Sight[]; eye: boolean; offsets: Vec3[] }
  /** Where a line would run that is still being drawn. `reach` is how far off it may be, in millimetres. */
  | { type: 'trace'; job: number; line: Vec3[]; reach: number }
  /** The whole seam for a line that was drawn by someone looking along `way`. */
  | { type: 'seam'; job: number; line: Vec3[]; reach: number; way: Vec3 }
  /** Moves one point of a seam somewhere else. */
  | { type: 'pull'; job: number; seam: Vec3[]; index: number; to: Vec3 }
  /** A line that hides well in the place of a straight cut. */
  | { type: 'hide'; job: number; blade: Blade; cuts: Cut[] }
  | { type: 'zip'; job: number; name: string };

export type SplitReply = { job: number } & (
  /** `ideas` has the part that each idea is on. */
  | { type: 'built'; result: Result; ideas: number[] }
  /** `lines` are where the cuts would go around `part`, or null when nothing was hit. */
  | { type: 'found'; found: { blades: Blade[]; lines: number[][]; part: number } | null }
  | { type: 'traced'; line: number[] }
  | { type: 'zipped'; file: Uint8Array<ArrayBuffer> }
  /** A good place for a cut, sent without being asked, one after the other. The last message has none. */
  | { type: 'idea'; idea: (Omit<Idea, 'takes'> & { part: number }) | null }
  | { type: 'error'; message: string }
);

const send = (reply: SplitReply, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(message: unknown, transfer: Transferable[]): void }).postMessage(reply, transfer);

let split: Split | null = null;
let built: { cuts: Cut[]; pegs: boolean; gap: number } = { cuts: [], pegs: true, gap: 0.2 };

const loadManifold = async () => {
  const module = await (await import('manifold-3d')).default({ locateFile: () => wasm });
  module.setup();
  return module;
};
const partsOf = (ideas: Pick<Idea, 'line'>[]) => split!.partsAt(ideas.map(({ line: [x, y, z] }): Vec3 => [x, y, z]));

async function open({ type: _, normals, bvh, ...source }: Extract<SplitRequest, { type: 'open' }>) {
  const geometry = (positions: Float32Array) => new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
  const one = await unite(source, normals, loadManifold).catch(() => null);
  split = one
    ? new Split(one.source, one.normals, new MeshBVH(geometry(one.source.positions), { indirect: true }))
    : new Split(source, normals, MeshBVH.deserialize(bvh, geometry(source.positions), { setIndex: false }));
}

/** Looks for good places one step at a time, so that whatever is asked for in the meantime goes first. */
function look(search: ReturnType<Split['search']>) {
  setTimeout(() =>
    after(() => {
      const { value, done } = search.next();
      if (done) return send({ job: 0, type: 'idea', idea: null });
      if (value) {
        const { blade, line, wide } = value;
        send({ job: 0, type: 'idea', idea: { blade, line, wide, part: partsOf([value])[0] } });
      }
      look(search);
    }),
  );
}

function answer(data: Exclude<SplitRequest, { type: 'open' }>) {
  if (!split) return;
  const { job } = data;
  const found = (blade: Blade | null) => send({ job, type: 'found', found: blade && { blades: [blade], lines: [], part: 0 } });
  if (data.type === 'build') {
    built = data;
    const result = split.run(built.cuts, built);
    // The whole model is on screen already.
    const parts: Part[] = built.cuts.length ? result.parts : [];
    send({ job, type: 'built', result: { ...result, parts }, ideas: partsOf(split.ideas) }, parts.flatMap((p) => [p.positions.buffer, p.normals.buffer]));
  } else if (data.type === 'limb') {
    const hit = split.hit(data.sight, data.offsets);
    const blades = hit ? split.limb(hit.point, hit.normal, data.cuts) : [];
    const lines = blades.every((b) => b.seam) ? blades.map((b) => b.seam!.flat()) : split.linesAt(blades);
    send({ job, type: 'found', found: hit && blades.length ? { blades, lines, part: hit.part } : null });
  } else if (data.type === 'stroke') {
    const blades = split.stroke(data.sights, data.eye, data.offsets);
    send({ job, type: 'found', found: blades.length ? { blades, lines: [], part: 0 } : null });
  } else if (data.type === 'trace') send({ job, type: 'traced', line: split.seams.trace(data.line, data.reach) });
  else if (data.type === 'seam') found(split.seams.close(data.line, data.reach, data.way));
  else if (data.type === 'pull') found(split.seams.pull(data.seam, data.index, data.to));
  else if (data.type === 'hide') found(split.hide(data.blade, data.cuts));
  else {
    const file = zipParts(split.run(built.cuts, built).parts, data.name);
    send({ job, type: 'zipped', file }, [file.buffer]);
  }
}

/** Everything happens one after the other, in the order it was asked for. */
let line: Promise<void> = Promise.resolve();
function after(work: () => void | Promise<void>, job = 0) {
  line = line.then(work).catch((error: Error) => {
    send({ job, type: 'error', message: error instanceof RangeError ? 'This model is too large to cut on this device.' : error.message });
  });
}
self.onmessage = ({ data }: MessageEvent<SplitRequest>) => {
  if (data.type !== 'open') return after(() => answer(data), data.job);
  after(() => open(data));
  after(() => look(split!.search()));
};
