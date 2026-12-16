import {
  AdditiveBlending,
  Box3,
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Plane,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import type { Show } from './FilamentShow.ts';
import type { ResinPlan } from './slice.ts';

const SCREEN = 640;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * A resin printer at work: a screen lights up in the shape of one layer, the layer hardens between
 * the film and the part, and the plate pulls the part up out of the resin, upside down.
 */
export class ResinShow implements Show {
  readonly group = new Group();
  readonly bounds: Box3;
  readonly seconds: number;
  readonly layers: number;
  /** What the printer's screen shows at the moment. */
  readonly screen = document.createElement('canvas');
  private plan: ResinPlan;
  private starts: Float64Array;
  private carrier = new Group();
  private cut = new Plane(new Vector3(0, 0, 1), 0);
  private texture: CanvasTexture;
  private shown = -1;
  private resin: MeshStandardMaterial;
  private liquid: MeshStandardMaterial;
  private lcd: MeshBasicMaterial;
  private glow: Mesh<PlaneGeometry, MeshBasicMaterial>[] = [];
  private own: BufferGeometry[] = [];
  private lift: number;
  private field: { w: number; d: number };

  /** `stand` places the model upright on z = 0. */
  constructor(plan: ResinPlan, size: Vector3, geometry: BufferGeometry, stand: Matrix4) {
    this.plan = plan;
    this.seconds = plan.seconds;
    this.layers = plan.steps.length;
    const { thickness, height, steps } = plan;
    this.starts = new Float64Array(this.layers + 1);
    for (let k = 0; k < this.layers; k++) this.starts[k + 1] = this.starts[k] + steps[k];

    const s = Math.min(3, Math.max(0.25, Math.max(size.x, size.y, size.z) / 110));
    const margin = 12 * s;
    const w = size.x + margin * 2, d = size.y + margin * 2;
    this.field = { w, d };
    this.lift = 7 * s;
    const add = (mesh: Mesh, x: number, y: number, z: number, to: Group = this.group) => {
      this.own.push(mesh.geometry);
      mesh.position.set(x, y, z);
      to.add(mesh);
      return mesh;
    };

    // The part hangs from the plate, turned over, and only as far as it has been printed.
    this.resin = new MeshStandardMaterial({ roughness: 0.32, side: DoubleSide, clippingPlanes: [this.cut] });
    const over = new Matrix4().makeRotationX(Math.PI);
    const part = new Mesh(geometry, this.resin);
    part.matrixAutoUpdate = false;
    part.matrix.copy(over).multiply(new Matrix4().makeTranslation(0, 0, plan.lift)).multiply(stand);
    this.carrier.add(part);
    this.addSupports(over);

    const metal = new MeshStandardMaterial({ color: '#8d9896', metalness: 0.9, roughness: 0.42 });
    const dark = new MeshStandardMaterial({ color: '#20292a', metalness: 0.3, roughness: 0.55 });
    const thick = 7 * s;
    add(new Mesh(new BoxGeometry(size.x + margin, size.y + margin, thick), metal), 0, 0, thick / 2, this.carrier);
    const neck = add(new Mesh(new CylinderGeometry(6 * s, 8 * s, 10 * s, 32), dark), 0, 0, thick + 5 * s, this.carrier);
    neck.rotation.x = Math.PI / 2;
    this.group.add(this.carrier);

    // The printer below: a body with the screen in its top, and the vat with a clear film for a floor.
    const low = 10 * s, rim = 2.4 * s, wall = 20 * s;
    add(new Mesh(new BoxGeometry(w + margin * 1.6, d + margin * 1.6, low), dark), 0, 0, -low / 2 - 1.2 * s);
    this.screen.width = w >= d ? SCREEN : Math.round((SCREEN * w) / d);
    this.screen.height = w >= d ? Math.round((SCREEN * d) / w) : SCREEN;
    this.texture = new CanvasTexture(this.screen);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.lcd = new MeshBasicMaterial({ map: this.texture, toneMapped: false });
    add(new Mesh(new PlaneGeometry(w, d), this.lcd), 0, 0, -1.1 * s);
    for (let i = 0; i < 4; i++) {
      const light = new MeshBasicMaterial({ map: this.texture, color: '#7c6cff', transparent: true, blending: AdditiveBlending, depthWrite: false, toneMapped: false });
      const sheet = new Mesh(new PlaneGeometry(w, d), light);
      sheet.renderOrder = 6 + i;
      this.glow.push(sheet);
      add(sheet, 0, 0, (0.1 + i * 1.3) * s);
    }
    const glass = new MeshStandardMaterial({ color: '#9fb6b4', transparent: true, opacity: 0.2, roughness: 0.1, depthWrite: false, side: DoubleSide });
    for (const [x, y, sx, sy] of [[0, d / 2, w + rim, rim], [0, -d / 2, w + rim, rim], [w / 2, 0, rim, d], [-w / 2, 0, rim, d]]) {
      add(new Mesh(new BoxGeometry(sx, sy, 2.4 * s), dark), x, y, 0);
      const pane = add(new Mesh(new BoxGeometry(sx, sy, wall), glass), x, y, wall / 2 + 1.2 * s);
      pane.renderOrder = 8;
    }
    this.liquid = new MeshStandardMaterial({ transparent: true, opacity: 0.62, roughness: 0.08, depthWrite: false });
    const level = Math.max(9 * s, thickness * 4);
    const pool = add(new Mesh(new BoxGeometry(w - rim * 0.5, d - rim * 0.5, level), this.liquid), 0, 0, level / 2);
    pool.renderOrder = 7;

    const x = w / 2 + margin * 0.8, y = d / 2 + margin * 0.8;
    this.bounds = new Box3(new Vector3(-x, -y, -low), new Vector3(x, y, height + thick + 10 * s));
  }

  private addSupports(over: Matrix4) {
    const { pillars, raft } = this.plan, count = pillars.length / 4;
    if (!count) return;
    const upright = new Matrix4().makeRotationX(Math.PI / 2);
    const shaft = new CylinderGeometry(0.55, 0.55, 1, 10).applyMatrix4(upright), tip = new CylinderGeometry(0.2, 0.55, 1, 10).applyMatrix4(upright);
    const shafts = new InstancedMesh(shaft, this.resin, count), tips = new InstancedMesh(tip, this.resin, count);
    const turn = new Quaternion(), m = new Matrix4();
    for (let i = 0; i < count; i++) {
      const [x, y, foot, top] = pillars.subarray(i * 4, i * 4 + 4);
      const neck = Math.max(foot, top - 2.5);
      shafts.setMatrixAt(i, m.compose(new Vector3(x, y, (foot + neck) / 2), turn, new Vector3(1, 1, Math.max(0.01, neck - foot))));
      tips.setMatrixAt(i, m.compose(new Vector3(x, y, (neck + top) / 2), turn, new Vector3(1, 1, top - neck)));
    }
    const held = new Group();
    held.matrixAutoUpdate = false;
    held.matrix.copy(over);
    for (const mesh of [shafts, tips]) {
      mesh.frustumCulled = false;
      this.own.push(mesh.geometry);
      held.add(mesh);
    }
    // The raft is made of overlapping discs, like its outline on the screen.
    if (raft) {
      const feet: [number, number][] = [];
      for (let i = 0; i < count; i++) if (pillars[i * 4 + 2] === 0) feet.push([pillars[i * 4], pillars[i * 4 + 1]]);
      const discs = new InstancedMesh(new CylinderGeometry(3.6, 3.6, raft, 24).applyMatrix4(upright), this.resin, feet.length);
      feet.forEach(([x, y], i) => discs.setMatrixAt(i, m.makeTranslation(x, y, raft / 2)));
      discs.frustumCulled = false;
      this.own.push(discs.geometry);
      held.add(discs);
    }
    this.carrier.add(held);
  }

  private drawMask(layer: number) {
    if (layer === this.shown) return;
    this.shown = layer;
    const { xy, loops, ends } = this.plan.masks, { screen, field } = this;
    const ctx = screen.getContext('2d')!, k = screen.width / field.w;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, screen.width, screen.height);
    ctx.beginPath();
    for (let l = layer ? ends[layer - 1] : 0; l < ends[layer]; l++) {
      for (let i = loops[l]; i < loops[l + 1]; i++) {
        // Seen from above, and the part hangs upside down, so front and back change places.
        const x = (xy[i * 2] + field.w / 2) * k, y = (xy[i * 2 + 1] + field.d / 2) * k;
        if (i === loops[l]) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fillStyle = '#fff';
    ctx.fill('nonzero');
    this.texture.needsUpdate = true;
  }

  set(time: number, rate: number): number {
    const { starts, plan } = this, { thickness, lit, steps, layers: real } = plan;
    let a = 0, b = this.layers - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (starts[m] <= time) a = m;
      else b = m - 1;
    }
    const done = time >= this.seconds;
    // Several real layers may share one step here; the plate still goes up and down once for each of them.
    const each = Math.max(1, Math.round(real / this.layers));
    const inStep = ((time - starts[a]) / steps[a]) * each, cycle = Math.min(each - 1, Math.floor(inStep));
    const share = done ? 1 : inStep - cycle, light = lit[a] / steps[a];
    const exposing = !done && share < light;
    // Played fast, the lifting would only be a blur, so it fades out.
    const calm = rate > 0 ? smooth(0.12, 0.7, steps[a] / each / rate) : 1;
    const up = exposing || done ? 0 : Math.sin(Math.PI * ((share - light) / Math.max(1e-6, 1 - light))) ** 0.8 * this.lift * calm;
    const solid = done ? plan.height : Math.max(0, (a + (cycle + (exposing ? 0 : 1)) / each) * thickness);
    const plate = (done ? plan.height : (a + (cycle + 1) / each) * thickness) + up;
    this.carrier.position.z = done ? plate + this.lift : plate;
    this.cut.constant = -(this.carrier.position.z - solid) + 1e-3;
    this.drawMask(a);
    const bright = done ? 0 : exposing ? 1 : (1 - calm) * 0.8;
    this.lcd.color.setRGB(0.05 + bright * 0.75, 0.06 + bright * 0.72, 0.1 + bright * 0.95);
    this.glow.forEach((sheet, i) => {
      sheet.visible = bright > 0.01;
      sheet.material.opacity = bright * 0.5 * 0.62 ** i;
    });
    return a;
  }

  endOf(layer: number) {
    return layer < 0 ? 0 : this.starts[Math.min(this.layers, layer + 1)];
  }

  paint(color: string) {
    this.resin.color.set(color);
    this.liquid.color.set(color).lerp(new Color('#ffffff'), 0.12);
  }

  dispose() {
    const materials = new Set<Material>();
    this.group.traverse((o) => o instanceof Mesh && materials.add(o.material as Material));
    for (const m of materials) m.dispose();
    for (const g of this.own) g.dispose();
    this.texture.dispose();
  }
}
