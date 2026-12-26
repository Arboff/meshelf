import { Group } from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { Vec3 } from '../../shared/types.ts';
import { add } from './flat.ts';

/** How far lines are held in front of the surface, in pixels, so that a slope does not cut their edge off. */
const LIFT = 6;

/** A line along the model: clear where it can be seen, and faint where it runs behind. With dashes it is only a suggestion. */
export class Thread {
  readonly group = new Group();
  private geometry: LineSegmentsGeometry | null = null;
  private dashed: boolean;
  private dark: LineMaterial;
  private light: LineMaterial;
  private behind: LineMaterial;

  constructor(dashed = false) {
    this.dashed = dashed;
    const make = (color: string, linewidth: number, opacity: number, depthTest: boolean, dashes = dashed) =>
      new LineMaterial({ color, linewidth, opacity, depthTest, transparent: true, depthWrite: false, dashed: dashes });
    this.behind = make('#ffffff', dashed ? 1.5 : 2.5, dashed ? 0.45 : 0.4, false);
    this.dark = make('#0c221e', 6, 0.75, true, false);
    this.light = make('#ffffff', 3, 1, true);
  }

  /** Three numbers for each point. A round line goes back to its start. */
  set(line: number[], round: boolean) {
    this.clear();
    if (line.length < 6) return;
    const points: number[] = [], end = round ? line.length : line.length - 3;
    let long = 0;
    for (let i = 0; i < end; i += 3) {
      const a = line.slice(i, i + 3), b = [0, 1, 2].map((k) => line[(i + 3 + k) % line.length]);
      points.push(...a, ...b);
      long += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    }
    this.geometry = new LineSegmentsGeometry().setPositions(points);
    [this.behind, this.dark, this.light].forEach((material, i) => {
      // An even number of dashes, so that the last one ends where the first begins.
      material.dashSize = (long / 30) * 0.62;
      material.gapSize = (long / 30) * 0.38;
      const part = new LineSegments2(this.geometry!, material);
      if (this.dashed) part.computeLineDistances();
      part.renderOrder = 10 + i;
      this.group.add(part);
    });
  }

  /** Makes a suggestion that is pointed at look like a line that is there. */
  mark(on: boolean) {
    if (this.light.dashed !== on) return;
    this.light.dashed = !on;
    this.light.needsUpdate = true;
  }

  /** Holds it a little in front of the surface, seen from where the camera is. `offset` is how far the part it is on was moved. */
  place(offset: Vec3, { from, way, eye }: { from: Vec3; way: Vec3; eye: boolean }, share: number, pixel: number) {
    // Towards the eye every point stays where it is in the picture.
    const by = eye ? share * LIFT : 0;
    const at = eye ? add(offset.map((v) => v * (1 - by)) as Vec3, from, by) : add(offset, way, -pixel * LIFT);
    this.group.scale.setScalar(1 - by);
    this.group.position.set(...at);
    this.group.updateMatrixWorld(true);
  }

  clear() {
    this.group.clear();
    this.geometry?.dispose();
    this.geometry = null;
  }

  dispose() {
    this.clear();
    for (const m of [this.behind, this.dark, this.light]) m.dispose();
  }
}
