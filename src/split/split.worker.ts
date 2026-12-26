import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH, type SerializedBVH } from 'three-mesh-bvh';
import type { Vec3 } from '../../shared/types.ts';
import type { Blade } from './cut.ts';
import type { Source } from './Mesh.ts';
import { Split, type Cut, type Part, type Result, type Sight } from './Split.ts';
import { zipParts } from './stl.ts';

export interface Build {
  cuts: Cut[];
  pegs: boolean;
  gap: number;
}
export type SplitRequest =
  | ({ type: 'open'; normals: Float32Array; bvh: SerializedBVH } & Source)
  | ({ type: 'build'; job: number } & Build)
  | { type: 'limb'; job: number; sight: Sight; offsets: Vec3[]; cuts: Cut[] }
  | { type: 'stroke'; job: number; sights: Sight[]; eye: boolean; offsets: Vec3[] }
  | { type: 'zip'; job: number; name: string };

export type SplitReply = { job: number } & (
  | { type: 'built'; result: Result }
  /** `lines` are where the cuts would go around `part`, or null when nothing was hit. */
  | { type: 'found'; found: { blades: Blade[]; lines: number[][]; part: number } | null }
  | { type: 'zipped'; file: Uint8Array<ArrayBuffer> }
  | { type: 'error'; message: string }
);

const send = (reply: SplitReply, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(message: unknown, transfer: Transferable[]): void }).postMessage(reply, transfer);

let split: Split | null = null;
let built: Build = { cuts: [], pegs: true, gap: 0.2 };

self.onmessage = ({ data }: MessageEvent<SplitRequest>) => {
  const job = data.type === 'open' ? 0 : data.job;
  try {
    if (data.type === 'open') {
      const { type: _, normals, bvh, ...source } = data;
      const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(source.positions, 3));
      split = new Split(source, normals, MeshBVH.deserialize(bvh, geometry, { setIndex: false }));
      return;
    }
    if (!split) return;
    if (data.type === 'build') {
      built = { cuts: data.cuts, pegs: data.pegs, gap: data.gap };
      const result = split.run(built.cuts, built);
      // The whole model is on screen already.
      const parts: Part[] = built.cuts.length ? result.parts : [];
      send({ job, type: 'built', result: { ...result, parts } }, parts.flatMap((p) => [p.positions.buffer, p.normals.buffer]));
    } else if (data.type === 'limb') {
      const hit = split.hit(data.sight, data.offsets);
      const blades = hit ? split.limb(hit.point, hit.normal, data.cuts) : [];
      send({ job, type: 'found', found: hit && blades.length ? { blades, lines: split.linesAt(blades), part: hit.part } : null });
    } else if (data.type === 'stroke') {
      const blades = split.stroke(data.sights, data.eye, data.offsets);
      send({ job, type: 'found', found: blades.length ? { blades, lines: [], part: 0 } : null });
    } else {
      const file = zipParts(split.run(built.cuts, built).parts, data.name);
      send({ job, type: 'zipped', file }, [file.buffer]);
    }
  } catch (error) {
    send({ job, type: 'error', message: error instanceof RangeError ? 'This model is too large to cut on this device.' : (error as Error).message });
  }
};
