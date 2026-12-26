import {
  CanvasTexture,
  DoubleSide,
  FrontSide,
  MeshPhysicalMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  type Plane,
} from 'three';

export interface Choice {
  id: string;
  label: string;
}

/** Each background is a vertical gradient; `dark` decides whether lines and labels are drawn light. */
export const BACKGROUNDS: (Choice & { from: string; to: string; dark: boolean })[] = [
  { id: 'studio', label: 'Studio', from: '#f7faf9', to: '#d3dcd9', dark: false },
  { id: 'white', label: 'White', from: '#ffffff', to: '#ffffff', dark: false },
  { id: 'sky', label: 'Sky', from: '#eef5fb', to: '#bcd2e4', dark: false },
  { id: 'sand', label: 'Sand', from: '#faf3dd', to: '#e2cf9d', dark: false },
  { id: 'grey', label: 'Grey', from: '#a5aeac', to: '#838d8a', dark: false },
  { id: 'mat', label: 'Cutting mat', from: '#1b6a5c', to: '#0f4238', dark: true },
  { id: 'dark', label: 'Dark', from: '#3a4246', to: '#1b2023', dark: true },
];

/** What the studio looks like while the app is dark. */
const NIGHT = { id: 'studio', label: 'Studio', from: '#24453d', to: '#0d221e', dark: true };
export const backgroundOf = (id: string, night: boolean) => (night && id === 'studio' ? NIGHT : pick(BACKGROUNDS, id));

export const FINISHES: (Choice & { roughness: number; metalness: number; clearcoat: number; opacity: number; layers: boolean })[] = [
  { id: 'matte', label: 'Matte', roughness: 0.95, metalness: 0, clearcoat: 0, opacity: 1, layers: false },
  { id: 'satin', label: 'Satin', roughness: 0.5, metalness: 0, clearcoat: 0, opacity: 1, layers: false },
  { id: 'gloss', label: 'Glossy', roughness: 0.22, metalness: 0, clearcoat: 1, opacity: 1, layers: false },
  { id: 'metal', label: 'Metal', roughness: 0.3, metalness: 1, clearcoat: 0, opacity: 1, layers: false },
  { id: 'clear', label: 'Clear resin', roughness: 0.12, metalness: 0, clearcoat: 1, opacity: 0.6, layers: false },
  { id: 'printed', label: 'Printed layers', roughness: 0.55, metalness: 0, clearcoat: 0, opacity: 1, layers: true },
];

export const LIGHTS: (Choice & { environment: number; key: number; fill: number; shadow: number })[] = [
  { id: 'studio', label: 'Studio', environment: 0.75, key: 2.1, fill: 0.5, shadow: 0.24 },
  { id: 'soft', label: 'Soft', environment: 1.25, key: 0.7, fill: 0.3, shadow: 0.12 },
  { id: 'hard', label: 'Contrast', environment: 0.28, key: 3.6, fill: 0, shadow: 0.42 },
];

export const DISPLAYS: Choice[] = [
  { id: 'edges', label: 'With edges' },
  { id: 'solid', label: 'Solid' },
  { id: 'mesh', label: 'With mesh' },
  { id: 'wire', label: 'Wireframe' },
  { id: 'xray', label: 'See-through' },
  { id: 'overhang', label: 'Overhangs' },
];

export const pick = <T extends Choice>(list: T[], id: string): T => list.find((c) => c.id === id) ?? list[0];

export const layerUniforms = () => ({
  uOverhang: { value: 0 },
  uLayer: { value: 0 },
  uBed: { value: 0.01 },
});

/** One surface material for every look, with overhang marking and printed layer lines built in. */
export function surfaceMaterial(uniforms: ReturnType<typeof layerUniforms>, clip: Plane[]) {
  const material = new MeshPhysicalMaterial({
    side: FrontSide,
    clippingPlanes: clip,
    clipShadows: true,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPlate;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvPlate = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPlate;\nuniform float uOverhang, uLayer, uBed;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        if (uOverhang > 0.5) {
          vec3 face = normalize(cross(dFdx(vPlate), dFdy(vPlate)));
          float down = gl_FrontFacing ? -face.z : face.z;
          if (vPlate.z > uBed && down > 0.7081) diffuseColor.rgb = mix(vec3(0.86, 0.14, 0.05), vec3(0.75, 0.02, 0.02), down);
          else diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.66, 0.65), 0.8);
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (uLayer > 0.0) {
          float turns = vPlate.z / uLayer;
          // Fades out before the lines get too fine for the screen to show.
          float seen = 1.0 - smoothstep(0.18, 0.5, fwidth(turns));
          normal = normalize(normal + (viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz * cos(turns * 6.2831853) * 0.42 * seen);
        }`,
      );
  };
  return material;
}

/** Section faces get the 45 degree hatching used for cut material on technical drawings. */
export function hatchTexture(color: string) {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(12,34,30,0.75)';
  ctx.lineWidth = 5;
  for (const shift of [-size, 0, size]) {
    ctx.beginPath();
    ctx.moveTo(shift - 8, size + 8);
    ctx.lineTo(shift + size + 8, -8);
    ctx.stroke();
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export const bothSides = DoubleSide;
