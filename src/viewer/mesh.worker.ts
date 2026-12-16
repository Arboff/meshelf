import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH, type SerializedBVH } from 'three-mesh-bvh';
import { centred, unpackMesh, type Welded } from '../../shared/mesh.ts';
import { parseStl } from '../../shared/stl.ts';
import type { Vec3 } from '../../shared/types.ts';
import { buildTopology, sampleSolid, type Samples, type Topology } from './mesh-core.ts';

export type WorkerRequest =
  | { type: 'load'; job: number; buffer: ArrayBuffer; packed: boolean; scale: Vec3; withSearch: boolean }
  | { type: 'sample'; job: number; key: string; axes: { x: Vec3; y: Vec3; z: Vec3 }; bounds: { min: Vec3; max: Vec3 }; reach: number };

export type WorkerReply = { job: number } & (
  | { type: 'mesh'; positions: Float32Array<ArrayBuffer>; topology: Topology }
  | { type: 'search'; bvh: SerializedBVH }
  | { type: 'samples'; key: string; samples: Samples }
  | { type: 'error'; message: string }
);

const send = (reply: WorkerReply, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(message: unknown, transfer: Transferable[]): void }).postMessage(reply, transfer);

let bvh: MeshBVH | null = null;
let inverted = false;

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    if (data.type === 'load') load(data);
    else if (bvh) {
      const samples = sampleSolid(bvh, data.axes, data.bounds, data.reach, inverted);
      send({ job: data.job, type: 'samples', key: data.key, samples });
    }
  } catch (error) {
    const message = error instanceof RangeError ? 'This model is too large for this device’s memory.' : (error as Error).message;
    send({ job: data.job, type: 'error', message });
  }
};

function load({ job, buffer, packed, scale, withSearch }: Extract<WorkerRequest, { type: 'load' }>) {
  bvh = null;
  const { positions, ...rest }: { positions: Float32Array<ArrayBuffer> } & Partial<Welded> = packed ? unpackMesh(buffer) : centred(parseStl(buffer));
  if (!positions.length) throw new Error('This STL has no triangles in it.');
  if (scale.some((s) => s !== 1)) for (let i = 0; i < positions.length; i++) positions[i] *= scale[i % 3];
  const topology = buildTopology(positions, rest.corner && rest.vertexCorner ? (rest as Welded) : undefined);
  const kept = withSearch ? positions.slice() : null;
  send({ job, type: 'mesh', positions, topology }, [
    positions.buffer,
    topology.corner.buffer,
    topology.vertexCorner.buffer,
    topology.edgeFlags.buffer,
    topology.edges.buffer,
    topology.edgePositions.buffer,
    topology.normals.buffer,
  ]);
  if (!kept) return;

  let volume = 0;
  for (let i = 0; i < kept.length; i += 9) {
    const bx = kept[i + 3], by = kept[i + 4], bz = kept[i + 5];
    const cx = kept[i + 6], cy = kept[i + 7], cz = kept[i + 8];
    volume += kept[i] * (by * cz - bz * cy) - kept[i + 1] * (bx * cz - bz * cx) + kept[i + 2] * (bx * cy - by * cx);
  }
  inverted = volume < 0;
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(kept, 3));
  bvh = new MeshBVH(geometry, { indirect: true });
  send({ job, type: 'search', bvh: MeshBVH.serialize(bvh) });
}
