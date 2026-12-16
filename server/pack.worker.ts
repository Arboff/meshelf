import { createWriteStream } from 'node:fs';
import { rename, rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { workerData } from 'node:worker_threads';
import { createGzip } from 'node:zlib';
import { packMesh } from '../shared/mesh.ts';
import type { Vec3 } from '../shared/types.ts';
import { readTriangles } from './stl.ts';

/**
 * Runs beside the server, so preparing a large model never holds up anyone else. The file is read
 * piece by piece and twice, first for its middle: on a small server memory is scarcer than time.
 */
const { from, to } = workerData as { from: string; to: string };
const { size } = await stat(from);

/** Triangles with a damaged corner are left out, as they are when a browser reads the STL itself. */
async function* sound(): AsyncGenerator<Float64Array> {
  for await (const corners of readTriangles(from, size)) {
    let n = 0;
    for (let t = 0; t + 8 < corners.length; t += 9) {
      let sum = 0;
      for (let k = 0; k < 9; k++) sum += corners[n + k] = corners[t + k];
      if (Number.isFinite(sum)) n += 9;
    }
    yield corners.subarray(0, n);
  }
}

const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
let count = 0;
for await (const corners of sound()) {
  count += corners.length;
  for (let i = 0; i < corners.length; i++) {
    const k = i % 3, v = corners[i];
    if (v < min[k]) min[k] = v;
    if (v > max[k]) max[k] = v;
  }
}
const center = min.map((lo, k) => (lo + max[k]) / 2) as Vec3;
const positions = new Float32Array(count);
let at = 0;
for await (const corners of sound()) {
  for (let i = 0; i < corners.length; i++) positions[at++] = corners[i] - center[i % 3] + 0; // turns -0 into 0
}

const packed = packMesh(positions, center);
const temp = `${to}.tmp`;
try {
  const file = createWriteStream(temp, { flush: true });
  // The unpacked size goes in front, so the page can show how far along the download is.
  const head = Buffer.alloc(4);
  head.writeUInt32LE(packed.length);
  file.write(head);
  const pieces = function* () {
    for (let o = 0; o < packed.length; o += 1 << 20) yield packed.subarray(o, o + (1 << 20));
  };
  await pipeline(Readable.from(pieces()), createGzip({ level: 6 }), file);
  await rename(temp, to);
} finally {
  await rm(temp, { force: true });
}
