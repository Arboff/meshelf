import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Vector3, type Plane } from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { Vec3 } from '../../shared/types.ts';
import { partColors } from '../viewer/colors.ts';
import { liftOf, spread } from './apart.ts';
import { add } from './flat.ts';
import type { Result } from './Split.ts';

interface Piece {
  group: Group;
  skin: MeshStandardMaterial;
  /** The faces that cutting made, with pegs and holes. */
  fresh: MeshStandardMaterial;
  min: Vec3;
  max: Vec3;
}

/** The parts of a cut model on the stage, together or moved apart. */
export class PartsShow {
  readonly group = new Group();
  readonly bounds = { min: new Vector3(), max: new Vector3() };
  private pieces: Piece[] = [];
  /** How far each part goes when they are moved apart. */
  private apart: Vec3[] = [];
  /** Where the parts come from, go to and are, without the lift that keeps them above the plate. */
  private start: Vec3[] = [];
  private goal: Vec3[] = [];
  private now: Vec3[] = [];
  /** How far each part is moved on screen. */
  offsets: Vec3[] = [];
  private seams: { cut: number; line: LineSegments2 }[] = [];
  private color = '#e08a2e';
  private clip: Plane[];
  private display = 'solid';
  private strength = 1;
  private grid: Mesh[] = [];
  private gridMaterial: MeshBasicMaterial;
  private thin: LineMaterial;
  private dark: LineMaterial;
  private light: LineMaterial;

  constructor(clip: Plane[]) {
    this.clip = clip;
    const line = (color: string, linewidth: number) => new LineMaterial({ color, linewidth, clippingPlanes: clip });
    this.gridMaterial = new MeshBasicMaterial({ color: '#0c221e', wireframe: true, transparent: true, opacity: 0.4, clippingPlanes: clip });
    this.thin = line('#0c221e', 1.5);
    this.dark = line('#0c221e', 6);
    // The white line lies in the middle of the dark one, at the same depth.
    this.dark.depthWrite = false;
    this.light = line('#ffffff', 3);
  }

  get count() {
    return this.pieces.length;
  }

  /** Shows new parts, each where the part it came from was. */
  set(result: Result, selected: number) {
    const before = this.pieces.map(({ min, max }, i) => ({ min, max, at: this.now[i] }));
    this.clear();
    this.apart = spread(result);
    this.now = result.parts.map(({ min, max }) => {
      const inside = before.filter((b) => [0, 1, 2].every((k) => (min[k] + max[k]) / 2 >= b.min[k] && (min[k] + max[k]) / 2 <= b.max[k]));
      const size = (b: { min: Vec3; max: Vec3 }) => Math.hypot(...add(b.max, b.min, -1));
      return inside.length ? inside.reduce((a, b) => (size(b) < size(a) ? b : a)).at : [0, 0, 0];
    });
    this.pieces = result.parts.map(({ positions, normals, skin, min, max }) => {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(positions, 3));
      geometry.setAttribute('normal', new BufferAttribute(normals, 3));
      geometry.addGroup(0, skin / 3, 0);
      geometry.addGroup(skin / 3, (positions.length - skin) / 3, 1);
      const material = () =>
        new MeshStandardMaterial({ roughness: 0.6, metalness: 0, clippingPlanes: this.clip, clipShadows: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
      const piece: Piece = { group: new Group(), skin: material(), fresh: material(), min, max };
      const mesh = new Mesh(geometry, [piece.skin, piece.fresh]);
      mesh.castShadow = mesh.receiveShadow = true;
      const grid = new Mesh(geometry, this.gridMaterial);
      this.grid.push(grid);
      piece.group.add(mesh, grid);
      this.group.add(piece.group);
      return piece;
    });
    result.cuts.forEach(({ seams }, cut) => {
      for (const { parts, lines } of seams) {
        const points: number[] = [];
        for (const line of lines) {
          for (let i = 0; i < line.length; i += 3) for (const j of [i, (i + 3) % line.length]) points.push(line[j], line[j + 1], line[j + 2]);
        }
        const geometry = new LineSegmentsGeometry().setPositions(points);
        for (const part of parts) {
          for (const [material, order] of [[this.thin, 3], [this.dark, 4], [this.light, 5]] as const) {
            const line = new LineSegments2(geometry, material);
            line.renderOrder = order;
            this.pieces[part].group.add(line);
            this.seams.push({ cut, line });
          }
        }
      }
    });
    this.select(selected);
    this.paint(this.color);
    this.setDisplay(this.display);
  }

  /** Follows the way the whole model is shown. */
  setDisplay(display: string) {
    this.display = display;
    const see = display === 'xray', wire = display === 'wire';
    for (const grid of this.grid) grid.visible = display === 'mesh';
    for (const { skin, fresh } of this.pieces) {
      skin.wireframe = wire;
      for (const m of [skin, fresh]) {
        const clear = see || (wire && m === skin);
        m.opacity = see ? 0.35 : 1;
        if (m.transparent !== clear) m.needsUpdate = true;
        m.transparent = clear;
        m.depthWrite = !clear;
      }
    }
    this.setStrength(this.strength);
  }

  /** How strong the lines of the mesh are. */
  setStrength(strength: number) {
    this.strength = strength;
    this.gridMaterial.opacity = strength * 0.6;
    if (this.display === 'wire') for (const { skin } of this.pieces) skin.opacity = strength;
  }

  /** Sets where the parts go from here: apart or together. */
  aim(apart: boolean) {
    this.start = this.now;
    this.goal = this.apart.map((o) => (apart ? o : [0, 0, 0]));
  }

  /** Marks one cut. */
  select(cut: number) {
    for (const s of this.seams) s.line.visible = (s.line.material === this.thin) === (s.cut !== cut);
  }

  paint(color: string) {
    this.color = color;
    const colors = partColors(color, this.pieces.length);
    this.pieces.forEach(({ skin, fresh }, i) => {
      skin.color.set(colors[i]);
      fresh.color.set(colors[i]).lerp(new Color('#ffffff'), 0.45);
    });
  }

  /** Moves the parts, from 0 at the start of the way to 1 at its end. */
  step(k: number) {
    this.now = this.start.map((s, i) => add(s, add(this.goal[i], s, -1), k));
    const lift = liftOf(this.pieces, this.now);
    this.offsets = this.now.map((o) => add(o, [0, 0, lift]));
    const { min, max } = this.bounds;
    min.setScalar(Infinity);
    max.setScalar(-Infinity);
    this.pieces.forEach((p, i) => {
      p.group.position.set(...this.offsets[i]);
      min.min(new Vector3(...p.min).add(p.group.position));
      max.max(new Vector3(...p.max).add(p.group.position));
    });
  }

  /** The middle of each part, where its number goes. */
  middles(): Vec3[] {
    return this.pieces.map((p, i) => add(add(p.min, p.max).map((v) => v / 2) as Vec3, this.offsets[i]));
  }

  private clear() {
    for (const { group, skin, fresh } of this.pieces) {
      for (const child of group.children) (child as Mesh).geometry.dispose();
      skin.dispose();
      fresh.dispose();
    }
    this.group.clear();
    this.grid = [];
    this.pieces = [];
    this.seams = [];
  }

  dispose() {
    this.clear();
    for (const m of [this.gridMaterial, this.thin, this.dark, this.light]) m.dispose();
  }
}
