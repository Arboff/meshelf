import type { PrintSettings } from '../../shared/types.ts';
import { sliceFilament, sliceResin, type Plan } from './slice.ts';

export interface SliceRequest {
  positions: Float32Array;
  /** Vertex number for each corner, and one corner of each vertex. */
  corner: Uint32Array;
  vertexCorner: Uint32Array;
  /** Turns, scales and moves the model so that it stands on the plate. */
  matrix: number[];
  print: PrintSettings;
  /** How much can be shown well: points on the way of the nozzle, or resin layers. */
  most: { points: number; layers: number };
}
export type SliceReply = { type: 'progress'; share: number } | { type: 'done'; plan: Plan } | { type: 'error'; message: string };

const send = (reply: SliceReply, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(message: unknown, transfer: Transferable[]): void }).postMessage(reply, transfer);

self.onmessage = ({ data }: MessageEvent<SliceRequest>) => {
  try {
    const { positions, corner, vertexCorner, matrix: m, print, most } = data;
    const points = new Float64Array(vertexCorner.length * 3);
    for (let v = 0; v < vertexCorner.length; v++) {
      const i = vertexCorner[v] * 3, x = positions[i], y = positions[i + 1], z = positions[i + 2];
      points[v * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
      points[v * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      points[v * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    let said = 0;
    const progress = (share: number) => {
      if (share - said < 0.02) return;
      said = share;
      send({ type: 'progress', share });
    };
    const body = { points, corner };
    if (print.process === 'resin') {
      const plan = sliceResin(body, print.resin, most.layers, progress);
      send({ type: 'done', plan }, [plan.masks.xy.buffer, plan.masks.loops.buffer, plan.masks.ends.buffer, plan.pillars.buffer, plan.steps.buffer, plan.lit.buffer]);
    } else {
      const plan = sliceFilament(body, print.filament, most.points, progress);
      send({ type: 'done', plan }, [plan.path.buffer, plan.clock.buffer, plan.ends.buffer]);
    }
  } catch (error) {
    send({ type: 'error', message: error instanceof RangeError ? 'This print is too large to simulate on this device.' : (error as Error).message });
  }
};
