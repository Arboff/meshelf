import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { sniffStl } from '../shared/stl.ts';
import { UserError } from './errors.ts';

/** Goes through the corners of an STL piece by piece, nine numbers for each triangle. */
export async function* readTriangles(file: string, size: number): AsyncGenerator<Float64Array> {
  const handle = await open(file, 'r');
  try {
    const head = Buffer.alloc(1024);
    const { bytesRead } = await handle.read(head, 0, 1024, 0);
    const kind = sniffStl(head.subarray(0, bytesRead), size);
    if (!kind) throw new UserError(415, 'This is not a readable STL file. In AutoCAD, export with the STLOUT command.');
    if (kind === 'binary') {
      const count = head.readUInt32LE(80);
      const perChunk = 20_000;
      const chunk = Buffer.alloc(perChunk * 50);
      for (let done = 0; done < count; ) {
        const { bytesRead: got } = await handle.read(chunk, 0, Math.min(perChunk, count - done) * 50, 84 + done * 50);
        const whole = Math.floor(got / 50);
        if (whole === 0) break;
        const view = new DataView(chunk.buffer, chunk.byteOffset, got);
        const out = new Float64Array(whole * 9);
        for (let t = 0; t < whole; t++) {
          for (let k = 0; k < 9; k++) out[t * 9 + k] = view.getFloat32(t * 50 + 12 + k * 4, true);
        }
        yield out;
        done += whole;
      }
    } else {
      let corners: number[] = [];
      const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
      for await (const line of lines) {
        const match = /^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)/i.exec(line);
        if (!match) continue;
        corners.push(+match[1], +match[2], +match[3]);
        if (corners.length === 90_000) {
          yield new Float64Array(corners);
          corners = [];
        }
      }
      yield new Float64Array(corners.slice(0, corners.length - (corners.length % 9)));
    }
  } finally {
    await handle.close();
  }
}
