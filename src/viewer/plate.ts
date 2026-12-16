import { CanvasTexture, Group, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, ShadowMaterial, SRGBColorSpace } from 'three';

/** Picks a ruler spacing that gives a readable number of squares at any model size. */
function spacing(reach: number) {
  let major = 1e-3;
  for (;;) {
    if (reach / major <= 12) return { major, minor: major / 10 };
    if (reach / (major * 5) <= 12) return { major: major * 5, minor: major };
    major *= 10;
  }
}

/**
 * The build plate doubles as a ruler: real graduations with numbers, measured from the
 * front left corner, so the size of a part can be read straight off the floor.
 */
export class Plate extends Group {
  private sheet = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
  private shade = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ opacity: 0.2, depthWrite: false }));
  private drawn = '';
  /** Distance from the middle to the far corner, in mm. */
  reach = 100;

  constructor() {
    super();
    this.sheet.renderOrder = -2;
    this.shade.renderOrder = -1;
    this.shade.receiveShadow = true;
    this.add(this.sheet, this.shade);
  }

  set lines(visible: boolean) {
    this.sheet.visible = visible;
  }
  set shadow(opacity: number) {
    this.shade.visible = opacity > 0;
    (this.shade.material as ShadowMaterial).opacity = opacity;
  }

  /** Sizes are in mm; `unit` is the length of one ruler unit. */
  draw(width: number, depth: number, height: number, options: { dark: boolean; unit: number; fine: boolean }) {
    const { dark, unit, fine } = options;
    const key = [width, depth, height, dark, unit, fine].join();
    if (key === this.drawn) return;
    this.drawn = key;

    const widest = Math.max(width, depth, height * 0.5, 1e-6) / unit;
    const { major, minor } = spacing(widest * 1.7);
    const cells = (size: number) => Math.ceil(Math.max((size / unit) * 1.35, widest * 0.85) / major / 2) * 2;
    const nx = cells(width), ny = cells(depth);
    const w = nx * major, d = ny * major;

    const longest = fine ? 4096 : 2048;
    const px = longest / Math.max(w, d);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * px);
    canvas.height = Math.round(d * px);
    const ctx = canvas.getContext('2d')!;
    const ink = dark ? '255,255,255' : '18,72,62';
    const line = (x0: number, y0: number, x1: number, y1: number, alpha: number, thick: number) => {
      ctx.strokeStyle = `rgba(${ink},${alpha})`;
      ctx.lineWidth = (thick * longest) / 2048;
      ctx.beginPath();
      ctx.moveTo(x0 * px, canvas.height - y0 * px);
      ctx.lineTo(x1 * px, canvas.height - y1 * px);
      ctx.stroke();
    };
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.35)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const perMajor = Math.round(major / minor);
    // Follows the numbers on a real ruler, but never outgrows a small model.
    const type = Math.min(major * 0.27, widest * 0.05);
    const tick = type * 0.6;
    for (let i = 0; i <= nx * perMajor; i++) {
      const x = i * minor;
      const whole = i % perMajor === 0;
      const half = !whole && perMajor === 10 && i % 5 === 0;
      line(x, 0, x, whole ? d : half ? tick * 1.6 : tick, whole ? 0.3 : 0.45, whole ? 2.4 : 1.6);
      if (!whole) line(x, tick, x, d, 0.075, 1.3);
    }
    for (let i = 0; i <= ny * perMajor; i++) {
      const y = i * minor;
      const whole = i % perMajor === 0;
      const half = !whole && perMajor === 10 && i % 5 === 0;
      line(0, y, whole ? w : half ? tick * 1.6 : tick, y, whole ? 0.3 : 0.45, whole ? 2.4 : 1.6);
      if (!whole) line(tick, y, w, y, 0.075, 1.3);
    }
    ctx.strokeStyle = `rgba(${ink},0.55)`;
    ctx.lineWidth = (5 * longest) / 2048;
    ctx.strokeRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = `rgba(${ink},0.8)`;
    ctx.font = `600 ${type * px}px "Sofia Sans Variable", sans-serif`;
    const label = (n: number) => String(+(n * major).toPrecision(6));
    const pad = type * 0.3;
    ctx.textBaseline = 'bottom';
    for (let i = 1; i < nx; i++) ctx.fillText(label(i), (i * major + pad) * px, canvas.height - tick * 1.1 * px);
    for (let i = 1; i < ny; i++) ctx.fillText(label(i), (tick + pad) * px, canvas.height - (i * major + pad * 0.4) * px);

    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 16;
    texture.minFilter = LinearMipmapLinearFilter;
    const material = this.sheet.material as MeshBasicMaterial;
    material.map?.dispose();
    material.map = texture;
    material.needsUpdate = true;

    this.sheet.scale.set(w * unit, d * unit, 1);
    this.shade.scale.set(w * unit * 4, d * unit * 4, 1);
    this.reach = Math.hypot(w, d) * unit / 2;
    this.position.z = -Math.max(width, depth, height) * 0.0012;
    this.shade.position.z = Math.max(width, depth, height) * 0.0004;
  }

  dispose() {
    (this.sheet.material as MeshBasicMaterial).map?.dispose();
    for (const mesh of [this.sheet, this.shade]) {
      mesh.geometry.dispose();
      (mesh.material as MeshBasicMaterial).dispose();
    }
  }
}
