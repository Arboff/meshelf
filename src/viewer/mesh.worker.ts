import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH, type SerializedBVH } from 'three-mesh-bvh';
import { parseStl } from '../../shared/stl.ts';
import type { StlStats, Vec3 } from '../../shared/types.ts';
import { buildTopology, centreMesh, sampleSolid, type Samples, type Topology } from './mesh-core.ts';

export type WorkerRequest =
  | { type: 'load'; buffer: ArrayBuffer; withSearch: boolean }
  | { type: 'sample'; key: string; axes: { x: Vec3; y: Vec3; z: Vec3 }; bounds: { min: Vec3; max: Vec3 }; reach: number };

export type WorkerReply =
  | { type: 'mesh'; positions: Float32Array<ArrayBuffer>; stats: StlStats; topology: Topology }
  | { type: 'search'; bvh: SerializedBVH }
  | { type: 'samples'; key: string; samples: Samples }
  | { type: 'error'; message: string };

const send = (reply: WorkerReply, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(message: unknown, transfer: Transferable[]): void }).postMessage(reply, transfer);

let bvh: MeshBVH | null = null;
let inverted = false;

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    if (data.type === 'load') load(data.buffer, data.withSearch);
    else if (bvh) {
      const samples = sampleSolid(bvh, data.axes, data.bounds, data.reach, inverted);
      send({ type: 'samples', key: data.key, samples });
    }
  } catch (error) {
    const message = error instanceof RangeError ? 'This model is too large for this device’s memory.' : (error as Error).message;
    send({ type: 'error', message });
  }
};

function load(buffer: ArrayBuffer, withSearch: boolean) {
  const { positions, stats } = centreMesh(parseStl(buffer));
  if (!positions.length) throw new Error('This STL has no triangles in it.');
  const topology = buildTopology(positions);
  const kept = withSearch ? positions.slice() : null;
  send({ type: 'mesh', positions, stats, topology }, [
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
  send({ type: 'search', bvh: MeshBVH.serialize(bvh) });
}
