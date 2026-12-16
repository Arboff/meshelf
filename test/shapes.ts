import { BoxGeometry, BufferGeometry, CylinderGeometry, ExtrudeGeometry, Matrix4, Path, Shape, SphereGeometry } from 'three';

/** Test solids as flat corner lists, 9 numbers per triangle. */
export function corners(geometry: BufferGeometry): number[] {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  return Array.from(flat.attributes.position.array);
}

export const box = (x: number, y: number, z: number, at = [0, 0, 0]) =>
  corners(new BoxGeometry(x, y, z).translate(at[0], at[1], at[2]));
export const sphere = (r: number, detail = 96) => corners(new SphereGeometry(r, detail, detail / 2));
/** Upright cylinder; three.js builds them along Y. */
export const cylinder = (r: number, h: number, sides = 64) =>
  corners(new CylinderGeometry(r, r, h, sides).applyMatrix4(new Matrix4().makeRotationX(Math.PI / 2)));

export function plateWithHole(w: number, d: number, h: number, r: number, sides = 48) {
  const shape = new Shape().moveTo(-w / 2, -d / 2).lineTo(w / 2, -d / 2).lineTo(w / 2, d / 2).lineTo(-w / 2, d / 2).closePath();
  const hole = new Path();
  for (let i = 0; i <= sides; i++) {
    const a = (-i / sides) * Math.PI * 2;
    hole[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
  }
  shape.holes.push(hole);
  return corners(new ExtrudeGeometry(shape, { depth: h, bevelEnabled: false }));
}

export function binaryStl(values: number[], header = 'binary test'): Uint8Array<ArrayBuffer> {
  const count = values.length / 9;
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(header).subarray(0, 80));
  view.setUint32(80, count, true);
  for (let t = 0; t < count; t++) for (let k = 0; k < 9; k++) view.setFloat32(84 + t * 50 + 12 + k * 4, values[t * 9 + k], true);
  return bytes;
}

/** The layout AutoCAD's STLOUT writes in text mode. */
export function asciiStl(values: number[]): string {
  const lines = ['solid AutoCAD'];
  for (let t = 0; t < values.length; t += 9) {
    lines.push('   facet normal 0.0 0.0 0.0', '      outer loop');
    for (let k = 0; k < 9; k += 3) lines.push(`         vertex ${values.slice(t + k, t + k + 3).map((n) => n.toExponential(8)).join(' ')}`);
    lines.push('      endloop', '   endfacet');
  }
  lines.push('endsolid AutoCAD');
  return lines.join('\r\n');
}
