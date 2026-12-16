import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  Color,
  CylinderGeometry,
  Group,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  Vector2,
  Vector3,
  type Plane,
} from 'three';
import { KIND_STEP, type FilamentPlan, type Kind } from './slice.ts';

/** Colours for telling the parts of a print apart. */
export const PART_COLORS: { kind: Kind; label: string; color: string }[] = [
  { kind: 'outer', label: 'Outer wall', color: '#e08a2e' },
  { kind: 'inner', label: 'Inner walls', color: '#f4cf7a' },
  { kind: 'skin', label: 'Top and bottom', color: '#b8443a' },
  { kind: 'infill', label: 'Infill', color: '#4f7fb8' },
  { kind: 'support', label: 'Supports', color: '#8fb9a8' },
];

/** What every simulation can do. */
export interface Show {
  group: Group;
  bounds: Box3;
  seconds: number;
  layers: number;
  /** Moves everything to a moment of the print. `rate` is how many of its seconds go by in one real second. */
  set(time: number, rate: number): number;
  /** The moment at which a layer is finished. */
  endOf(layer: number): number;
  paint(color: string, byPart: boolean): void;
  dispose(): void;
}

/**
 * Every stretch of the nozzle's way is one instance of a small bead with eight corners. It looks at
 * the points before and after it as well, so that beads meet at corners without gaps.
 */
const BEAD = /* glsl */ `
  attribute vec4 p0, p1, p2, p3;
  uniform float uLast, uTip, uThick, uByPart;
  uniform vec3 uParts[6];
  uniform vec3 uPlain;
  varying vec3 vTint;
  vec3 beadAt, beadOut;
  void bead() {
    vec3 a = p1.xyz, b = p2.xyz;
    float kind = floor(p2.w / ${KIND_STEP.toFixed(1)}), width = p2.w - kind * ${KIND_STEP.toFixed(1)};
    bool tip = float(gl_InstanceID) >= uLast;
    if (tip) b = mix(a, b, uTip);
    bool start = position.x < 0.5;
    vec2 along = b.xy - a.xy;
    float len = length(along);
    beadOut = vec3(0.0, 0.0, 1.0);
    beadAt = a;
    if (width <= 0.0 || len < 1e-6) return;
    along /= len;
    vec2 side = vec2(-along.y, along.x), miter = side;
    vec3 at = start ? a : b;
    vec2 next = start ? a.xy - p0.xy : p3.xy - p2.xy;
    float joined = start ? p1.w : p3.w;
    if (joined > 0.0 && !(tip && !start) && dot(next, next) > 1e-10) {
      next = normalize(next);
      vec2 both = side + vec2(-next.y, next.x);
      float c = dot(normalize(both + 1e-6), side);
      if (c > 0.5) miter = normalize(both) / c;
      else at.xy += along * width * (start ? -0.5 : 0.5);
    } else at.xy += along * width * (start ? -0.35 : 0.35);
    float corner = position.y;
    at.z -= uThick * 0.5;
    if (corner < 0.5) { at.z += uThick * 0.5; beadOut = vec3(0.0, 0.0, 1.0); }
    else if (corner < 1.5) { at.xy -= miter * width * 0.52; beadOut = vec3(-normalize(miter), 0.0); }
    else if (corner < 2.5) { at.z -= uThick * 0.5; beadOut = vec3(0.0, 0.0, -1.0); }
    else { at.xy += miter * width * 0.52; beadOut = vec3(normalize(miter), 0.0); }
    beadAt = at;
    // What lies inside gets less light than the walls around it.
    vTint = uByPart > 0.5 ? uParts[int(kind)] : kind > 4.5 ? mix(uPlain, vec3(0.75), 0.45) : uPlain * (kind > 3.5 ? 0.55 : kind > 1.5 && kind < 2.5 ? 0.85 : 1.0);
  }
`;

/** Less light gets in between two lines. Seen from so far that they blur together, all of it gets a little darker. */
const GROOVES = /* glsl */ `
  float facing = dot(normal, normalize(vViewPosition));
  float fine = length(fwidth(vViewPosition)) / uThick;
  diffuseColor.rgb *= mix(mix(0.3, 0.86, smoothstep(0.0, 0.8, facing)), 0.62, smoothstep(0.5, 1.6, fine));
`;

const black = () => new Color(0, 0, 0);

export class FilamentShow implements Show {
  readonly group = new Group();
  readonly bounds: Box3;
  readonly seconds: number;
  readonly layers: number;
  private plan: FilamentPlan;
  private beads: Mesh<InstancedBufferGeometry, MeshStandardMaterial>;
  private head = new Group();
  private thread: MeshStandardMaterial;
  private uniforms: Record<'uLast' | 'uTip' | 'uThick' | 'uByPart' | 'uPlain' | 'uParts', { value: unknown }>;

  constructor(plan: FilamentPlan, size: Vector3, clip: Plane[]) {
    this.plan = plan;
    this.seconds = plan.seconds;
    this.layers = plan.ends.length;
    const reach = Math.max(size.x, size.y, size.z);
    const { path } = plan, n = path.length / 4;

    // One spare point in front and two behind, because each bead looks one point further both ways.
    const all = new Float32Array((n + 3) * 4);
    all.set(path, 4);
    const buffer = new InstancedInterleavedBuffer(all, 4, 1);
    const geometry = new InstancedBufferGeometry();
    const corners = new Float32Array(24);
    for (let i = 0; i < 8; i++) corners.set([i >> 2, i % 4, 0], i * 3);
    geometry.setAttribute('position', new BufferAttribute(corners, 3));
    const index: number[] = [];
    for (let s = 0; s < 4; s++) index.push(s, (s + 1) % 4, s + 4, (s + 1) % 4, ((s + 1) % 4) + 4, s + 4);
    index.push(0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7);
    geometry.setIndex(index);
    for (let i = 0; i < 4; i++) geometry.setAttribute(`p${i}`, new InterleavedBufferAttribute(buffer, 4, i * 4));
    geometry.instanceCount = 0;

    this.uniforms = {
      uLast: { value: 0 },
      uTip: { value: 1 },
      uThick: { value: plan.thickness },
      uByPart: { value: 0 },
      uPlain: { value: black() },
      uParts: { value: [black(), ...PART_COLORS.map((p) => new Color(p.color))] },
    };
    const material = new MeshStandardMaterial({ roughness: 0.5, clippingPlanes: clip });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${BEAD}`)
        .replace('#include <beginnormal_vertex>', 'bead();\nvec3 objectNormal = beadOut;')
        .replace('#include <begin_vertex>', 'vec3 transformed = beadAt;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTint;\nuniform float uThick;')
        .replace('#include <color_fragment>', 'diffuseColor.rgb = vTint;')
        .replace('#include <normal_fragment_maps>', GROOVES);
    };
    this.beads = new Mesh(geometry, material);
    this.beads.frustumCulled = false;

    // A hot end at its real size, except over prints so small or large that it would hide them or get lost.
    this.thread = new MeshStandardMaterial({ roughness: 0.5 });
    const brass = new MeshStandardMaterial({ color: '#c9973f', metalness: 1, roughness: 0.32 });
    const steel = new MeshStandardMaterial({ color: '#b9c2c0', metalness: 1, roughness: 0.38 });
    const sock = new MeshStandardMaterial({ color: '#2d5f9e', roughness: 0.7 });
    const turned = (profile: [number, number][], m: MeshStandardMaterial) => {
      const mesh = new Mesh(new LatheGeometry(profile.map(([r, z]) => new Vector2(r, z)), 32), m);
      mesh.rotation.x = Math.PI / 2;
      return mesh;
    };
    const block = new Mesh(new BoxGeometry(13, 11, 7), sock);
    block.position.set(2, 0, 9.5);
    const fins: [number, number][] = [[0, 15]];
    for (let i = 0; i < 6; i++) fins.push([7.5, 15 + i * 3], [7.5, 16.4 + i * 3], [4, 16.4 + i * 3], [4, 18 + i * 3]);
    fins.push([0, 33]);
    const line = new Mesh(new CylinderGeometry(0.875, 0.875, 26, 16), this.thread);
    line.rotation.x = Math.PI / 2;
    line.position.z = 46;
    this.head.add(turned([[0, 0], [0.45, 0], [2.7, 3.2], [3.4, 3.2], [3.4, 6], [0, 6]], brass), block, turned([[1.6, 12], [1.6, 15.5]], steel), turned(fins, steel), line);
    this.head.scale.setScalar(Math.min(4, Math.max(0.3, reach / 110)));

    this.group.add(this.beads, this.head);
    const half = new Vector3(size.x / 2, size.y / 2, 0);
    this.bounds = new Box3(half.clone().negate(), new Vector3(half.x, half.y, size.z));
  }

  set(time: number): number {
    const { clock, path, ends } = this.plan, n = clock.length;
    let a = 0, b = n - 1;
    while (a < b) {
      const m = (a + b) >> 1;
      if (clock[m] < time) a = m + 1;
      else b = m;
    }
    const before = a ? clock[a - 1] : 0, span = clock[a] - before;
    const tip = a === 0 ? 1 : span > 0 ? Math.min(1, Math.max(0, (time - before) / span)) : 1;
    // Instance i is the stretch that leads to point i, which is one further on in the padded list.
    this.beads.geometry.instanceCount = a + 1;
    this.uniforms.uLast.value = a;
    this.uniforms.uTip.value = tip;
    const o = a * 4, p = Math.max(0, a - 1) * 4;
    this.head.position.set(path[p] + (path[o] - path[p]) * tip, path[p + 1] + (path[o + 1] - path[p + 1]) * tip, path[o + 2]);
    if (time >= this.seconds) this.head.position.z += this.bounds.max.z * 0.2 + 10;
    let layer = 0;
    while (layer < ends.length - 1 && ends[layer] <= a) layer++;
    return layer;
  }

  endOf(layer: number) {
    const end = this.plan.ends[Math.min(this.layers - 1, Math.max(0, layer))];
    return layer < 0 || !end ? 0 : this.plan.clock[end - 1];
  }

  paint(color: string, byPart: boolean) {
    (this.uniforms.uPlain.value as Color).set(color);
    this.uniforms.uByPart.value = byPart ? 1 : 0;
    this.thread.color.set(color);
  }

  dispose() {
    this.group.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      o.geometry.dispose();
      (o.material as MeshStandardMaterial).dispose();
    });
  }
}
