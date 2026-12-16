import type { Builder, Material } from './build.ts';
import type { Stand } from './compose.ts';
import { loadEnvironment, type EnvironmentName } from './environment.ts';
import { blades, book, bookRow, bush, fallenLeaf, mug, pencil, pot, spool } from './props.ts';
import type { Lamp, Lighting } from './Tracer.ts';

export type SceneId = 'studio' | 'desk' | 'shelf' | 'garden' | 'forest';
export type DaylightId = 'day' | 'golden' | 'evening';
type RGB = [number, number, number];

export const SCENES: { id: SceneId; label: string; pitch: number }[] = [
  { id: 'desk', label: 'Desk', pitch: 15 },
  { id: 'shelf', label: 'Shelf', pitch: 6 },
  { id: 'garden', label: 'Garden table', pitch: 9 },
  { id: 'forest', label: 'Forest', pitch: 11 },
  { id: 'studio', label: 'Studio', pitch: 18 },
];
export const DAYLIGHTS: { id: DaylightId; label: string }[] = [
  { id: 'day', label: 'Daylight' },
  { id: 'golden', label: 'Golden hour' },
  { id: 'evening', label: 'Evening' },
];

const scale = (c: RGB, by: number): RGB => [c[0] * by, c[1] * by, c[2] * by];
const DAY: RGB = [1, 0.95, 0.87], GOLD: RGB = [1, 0.62, 0.3], DUSK: RGB = [0.42, 0.56, 1], BULB: RGB = [1, 0.68, 0.38];

/** A rectangle that shines towards `to`. */
function lamp(at: RGB, to: RGB, width: number, height: number, light: RGB): Lamp {
  const n = [to[0] - at[0], to[1] - at[1], to[2] - at[2]];
  const length = Math.hypot(...n);
  const [x, y, z] = n.map((v) => v / length);
  const flat = Math.hypot(x, y) || 1;
  const side: RGB = flat > 1e-3 ? [-y / flat, x / flat, 0] : [1, 0, 0];
  const up: RGB = [y * side[2] - z * side[1], z * side[0] - x * side[2], x * side[1] - y * side[0]];
  const u = scale(side, width), v = scale(up, height);
  // The light leaves on the side that u x v points to.
  const facing = (u[1] * v[2] - u[2] * v[1]) * x + (u[2] * v[0] - u[0] * v[2]) * y + (u[0] * v[1] - u[1] * v[0]) * z;
  const w = facing < 0 ? scale(v, -1) : v;
  return { corner: [at[0] - u[0] / 2 - w[0] / 2, at[1] - u[1] / 2 - w[1] / 2, at[2] - u[2] / 2 - w[2] / 2], u, v: w, light };
}

/**
 * A wall with a window in it, standing between the sun and the model, so that light falls into the
 * room in panes. It is outside the picture; only its light is seen.
 */
function windowWall(b: Builder, sun: RGB, aim: RGB, distance: number, [w, h]: [number, number], panes: [number, number]) {
  const wall = b.material({ color: '#cfcac0', roughness: 0.9 });
  const length = Math.hypot(...sun);
  const at = sun.map((v, k) => aim[k] + (v / length) * distance) as RGB;
  const angle = (Math.atan2(sun[1], sun[0]) * 180) / Math.PI;
  // Built facing +x, then turned towards the sun around the vertical axis.
  b.place(at, [0, 0, angle], () => {
    const thick = 60, far = 2600;
    const bar = (y: number, z: number, d: number, tall: number) => b.place([0, y, z - tall / 2], [0, 0, 0], () => b.block([thick, d, tall], 3, wall));
    bar(0, h / 2 + far / 2, w + far * 2, far);
    bar(0, -h / 2 - far / 2, w + far * 2, far);
    bar(-w / 2 - far / 2, 0, far, h);
    bar(w / 2 + far / 2, 0, far, h);
    // Moved sideways so that the model stands in the light of a pane and not behind a bar.
    const off = panes[0] % 2 ? 0 : w / panes[0] / 2;
    for (let i = 1; i < panes[0]; i++) bar(-w / 2 + (w * i) / panes[0] + off, 0, 38, h);
    for (let i = 1; i < panes[1]; i++) bar(0, -h / 2 + (h * i) / panes[1], w, 38);
  });
  return { at, angle };
}

interface Setup {
  environment: EnvironmentName;
  light: Omit<Lighting, 'environment'>;
}

const BASE = { turn: 0, backdropBlur: 0.02, lamps: [], exposure: 1, contrast: 1.28, saturation: 1.22, vignette: 0.3 };

function desk(b: Builder, { reach, height, edge }: Stand, time: DaylightId, color: string): Setup {
  const back = reach + 420;
  const oak = b.material({ color: '#ffffff', roughness: 0.9, coat: 0.25, coatRoughness: 0.35, texture: 'oak', tile: 430, bump: 1 });
  const wall = b.material({ color: '#cbc4b4', roughness: 0.95, texture: 'plaster', tile: 520, bump: 0.6 });
  b.place([80, back - 450, -32], [0, 0, 0], () => b.block([1900, 900, 32], 2.5, oak, { grain: 0, shift: 137 }));
  b.sheet([-2200, back + 8, -700], [4400, 0, 0], [0, 0, 2600], wall);

  // Each thing starts where it clears the model and still shows in the picture.
  const left = (behind: number) => -Math.max(reach * 1.1 + 6, edge(behind) * 0.42), right = (behind: number) => Math.max(reach * 1.1 + 6, edge(behind) * 0.5);
  b.place([left(reach + 150) - 78, reach + 165, 0], [0, 0, 9], () => {
    book(b, [152, 216, 27], '#23424f');
    b.place([6, -4, 27], [0, 0, -7], () => book(b, [140, 204, 19], '#c08f3c'));
    b.place([2, 2, 46], [0, 0, 5], () => book(b, [128, 190, 23], '#7d2f2a'));
  });
  b.place([right(reach + 110) + 42, reach + 110, 0], [0, 0, -38], () => mug(b, '#e4ded2'));
  b.place([right(reach + 300) + 110, reach + 300, 0], [0, 0, 0], () => {
    pot(b, 62, 108, 'white');
    b.place([0, 0, 92], [0, 0, 0], () => blades(b, 15, 330, 30));
  });
  b.place([left(reach + 300) - 235, reach + 300, 0], [0, 0, 34], () => spool(b, color));
  b.place([reach + 24, -reach * 0.35 - 34, 0], [0, 0, 62], () => pencil(b, 120, '#d9a521'));

  const sun: RGB = time === 'golden' ? [-0.86, -0.5, 0.36] : [-0.74, -0.46, 0.58];
  const { at } = windowWall(b, sun, [0, 60, height * 0.5], 1150, [760, 900], [2, 3]);
  const glow = lamp([at[0] * 0.97, at[1] * 0.97, at[2]], [0, 0, height * 0.5], 760, 900, time === 'evening' ? scale(DUSK, 0.5) : scale(time === 'golden' ? [1, 0.78, 0.56] : [0.82, 0.92, 1], 2.6));
  if (time === 'evening') {
    return {
      environment: 'apartment',
      light: {
        ...BASE, turn: 30, ambient: [0.2, 0.18, 0.17], backdrop: [0.1, 0.09, 0.08], exposure: 1.3, saturation: 1.1,
        lamps: [glow, lamp([-reach - 220, 120, 520 + height * 0.4], [0, 40, 0], 190, 190, scale([1, 0.76, 0.5], 62))],
      },
    };
  }
  return {
    environment: 'apartment',
    light: {
      ...BASE, turn: 30, ambient: [0.3, 0.3, 0.31], backdrop: [0.3, 0.3, 0.3], exposure: time === 'golden' ? 0.95 : 0.85, lamps: [glow],
      sun: { direction: sun, light: scale(time === 'golden' ? GOLD : DAY, time === 'golden' ? 9 : 8), size: 0.6 },
    },
  };
}

function shelf(b: Builder, { reach, height, edge }: Stand, time: DaylightId, color: string, steep: boolean): Setup {
  const depth = Math.max(230, reach * 2 + 110), front = -reach - Math.max(34, reach * 0.35), wallAt = front + depth;
  const oak = b.material({ color: '#e8d3bd', roughness: 0.9, coat: 0.3, coatRoughness: 0.3, texture: 'oak', tile: 430, bump: 1 });
  const wall = b.material({ color: '#6d7f70', roughness: 0.95, texture: 'plaster', tile: 520, bump: 0.7 });
  const board = (z: number, shift: number) => b.place([120, (front + wallAt) / 2, z - 26], [0, 0, 0], () => b.block([2400, depth, 26], 1.6, oak, { grain: 0, shift }));
  board(0, 60);
  // From further up, the next board would be in the way.
  if (!steep) board(Math.max(height + 130, 330) + 26, 220);
  board(-380, 310);
  b.sheet([-2200, wallAt, -1500], [4400, 0, 0], [0, 0, 3600], wall);

  const behind = wallAt - 90, side = Math.max(reach, 34);
  b.place([Math.max(reach * 1.12 + 10, edge(behind) * 0.6), wallAt - 168, 0], [0, 0, 0], () => bookRow(b, 11, 2, 0));
  b.place([-Math.max(reach * 1.1 + 54, edge(behind) * 0.82), wallAt - 76, 0], [0, 0, 0], () => {
    pot(b, 46, 80, 'stone');
    // It grows away from the model, so that no leaf ends up in front of it.
    b.place([0, 0, 68], [0, 0, 0], () => bush(b, 42, 150, { leafSize: 0.3, hang: 0.55, from: 75, to: 285 }));
  });
  b.place([-Math.max(reach * 1.1 + 54, edge(behind) * 0.82) - 200, wallAt - 160, 0], [0, 0, 4], () => {
    book(b, [140, 205, 30], '#8c4a2c');
    b.place([2, 0, 30], [0, 0, -5], () => book(b, [132, 196, 22], '#d8cfbd'));
    b.place([0, 0, 52], [0, 0, 20], () => mug(b, color));
  });
  b.place([40, wallAt - 170, -380], [0, 0, 0], () => bookRow(b, 9, 5, 9));

  const sun: RGB = time === 'golden' ? [-0.72, -0.78, 0.3] : [-0.6, -0.85, 0.62];
  if (time === 'evening') {
    return {
      environment: 'apartment',
      light: {
        ...BASE, turn: 200, ambient: [0.3, 0.26, 0.23], backdrop: [0.1, 0.1, 0.1], exposure: 1.3, saturation: 1.1,
        lamps: [lamp([-side - 300, -560, height + 260], [0, 60, height * 0.4], 320, 320, scale([1, 0.78, 0.54], 22)), lamp([1000, -900, 500], [0, 0, 60], 900, 1100, scale(DUSK, 0.9))],
      },
    };
  }
  const { at } = windowWall(b, sun, [0, 0, height * 0.5], 1500, [980, 1150], [2, 3]);
  return {
    environment: 'apartment',
    light: {
      ...BASE, turn: 200, ambient: [0.34, 0.34, 0.35], backdrop: [0.3, 0.3, 0.3], exposure: time === 'golden' ? 0.95 : 0.9,
      lamps: [lamp([at[0] * 0.97, at[1] * 0.97, at[2]], [0, 0, height * 0.5], 980, 1150, scale(time === 'golden' ? [1, 0.78, 0.56] : [0.82, 0.92, 1], 2.6))],
      sun: { direction: sun, light: scale(time === 'golden' ? GOLD : DAY, time === 'golden' ? 8 : 7), size: 0.6 },
    },
  };
}

function garden(b: Builder, { reach, height, edge }: Stand, time: DaylightId): Setup {
  const deep = reach + 400, board = 94, gap = 6;
  const wood = b.material({ color: '#ffffff', roughness: 1, texture: 'weathered', tile: 640, bump: 1 });
  for (let y = -reach - 500, i = 0; y < deep; y += board + gap, i++) {
    b.place([b.between(-60, 60), y + board / 2 + 22, -27], [b.between(-0.15, 0.15), 0, b.between(-0.08, 0.08)], () => b.block([2300, board, 27], 3, wood, { grain: 0, shift: i * 173 }));
  }
  const side = Math.max(reach, 34);
  b.place([-Math.max(reach * 1.1 + 84, edge(reach + 200) * 0.86), reach + 200, 0], [0, 0, 0], () => {
    pot(b, 74, 122, 'clay');
    b.place([0, 0, 102], [0, 0, 0], () => bush(b, 80, 230, { leafSize: 0.24, hang: 0.25 }));
  });
  b.place([Math.max(reach * 1.1 + 90, edge(reach + 290) * 0.95), reach + 290, 0], [0, 0, 0], () => {
    pot(b, 54, 92, 'clay');
    b.place([0, 0, 78], [0, 0, 0], () => bush(b, 46, 190, { leafSize: 0.26, hang: 0.1 }));
  });
  for (const [x, y, a] of [[side + 30, reach * 0.2 - 18, 40], [-side - 46, -reach * 0.5, 160], [side * 0.5 + 20, reach + 60, 250]] as const) {
    b.place([x, y, 2.5], [0, b.between(-8, 4), a], () => fallenLeaf(b, b.between(26, 38)));
  }
  const sun: RGB = time === 'golden' ? [-0.86, -0.22, 0.34] : [-0.74, -0.42, 0.62];
  if (time !== 'evening') {
    // Branches overhead break the sunlight up.
    const skin = b.material({ color: '#4b7a3a', roughness: 0.6, leaf: 0.3 });
    const l = Math.hypot(...sun), high = 900 + height;
    for (let i = 0; i < 170; i++) {
      const spread = 1000, x = b.between(-spread, spread), y = b.between(-spread, spread);
      // An opening keeps the model itself mostly in the sun.
      if (Math.hypot(x, y) < Math.max(side, height) * 1.5 + 70) continue;
      const z = high + b.between(-120, 260), t = z / (sun[2] / l);
      b.place([(sun[0] / l) * t + x, (sun[1] / l) * t + y, z], [b.between(-35, 35), b.between(-35, 35), b.between(0, 360)], () => b.leaf(b.between(60, 105), b.between(38, 62), skin, { steps: 3 }));
    }
  }
  const evening = time === 'evening';
  return {
    environment: time === 'day' ? 'park' : 'sunrise',
    light: {
      ...BASE, turn: time === 'day' ? -150 : evening ? -165 : -119,
      ambient: evening ? [0.42, 0.42, 0.48] : time === 'golden' ? [1.6, 1.3, 1.05] : [2.1, 1.75, 1.3],
      backdrop: evening ? [0.34, 0.4, 0.55] : time === 'golden' ? [1.9, 1.5, 1.15] : [2.1, 2, 1.9],
      backdropBlur: 0.035, exposure: evening ? 1.35 : time === 'golden' ? 1 : 0.78, vignette: 0.3,
      lamps: evening ? [lamp([-side - 260, -160, 420 + height], [0, 0, height * 0.3], 120, 120, scale(BULB, 70))] : [],
      ...(evening ? {} : { sun: { direction: sun, light: scale(time === 'golden' ? GOLD : DAY, time === 'golden' ? 8 : 5.5), size: 0.5 } }),
    },
  };
}

function forest(b: Builder, { reach, height }: Stand, time: DaylightId): Setup {
  const R = Math.max(reach * 1.28, reach + 26, 70), tall = Math.max(90, R * 0.7);
  const top = b.material({ color: '#ffffff', roughness: 1, texture: 'rings', tile: R * 2.14, bump: 1 });
  const bark = b.material({ color: '#ffffff', roughness: 1, texture: 'bark', tile: 260, bump: 1 });
  const ground = b.material({ color: '#ffffff', roughness: 1, texture: 'moss', tile: 520, bump: 1 });
  const outline = (a: number) => 1 + 0.035 * Math.sin(a * 2 + 1) + 0.022 * Math.sin(a * 5 + 2.2) + 0.012 * Math.sin(a * 9);
  b.stump(R, tall, outline, top, bark);
  b.sheet([-2500, -1500, -tall], [5000, 0, 0], [0, 5000, 0], ground);

  const fern = b.material({ color: '#7f9a52', roughness: 0.6, leaf: 0.45 });
  for (let i = 0; i < 9; i++) {
    const a = b.between(10, 170), far = R + b.between(120, 520);
    b.place([Math.cos((a * Math.PI) / 180) * far, Math.sin((a * Math.PI) / 180) * far, -tall], [0, 0, b.between(0, 360)], () => {
      for (let k = 0; k < 9; k++) {
        b.place([0, 0, 0], [0, -b.between(38, 72), k * 40 + b.between(-12, 12)], () => b.frond(b.between(180, 330), fern));
      }
    });
  }
  for (let i = 0; i < 30; i++) {
    const a = b.between(0, Math.PI * 2), far = R + 20 + b.between(0, 420);
    b.place([Math.cos(a) * far, Math.sin(a) * far, -tall + 5], [b.between(-15, 15), b.between(-15, 10), b.between(0, 360)], () => fallenLeaf(b, b.between(38, 62)));
  }
  for (const [a, at] of [[-28, 0.9], [205, 0.88], [64, 0.86]] as const) {
    const far = Math.max(R * at, reach + 12);
    b.place([Math.cos((a * Math.PI) / 180) * far, Math.sin((a * Math.PI) / 180) * far, 2.5], [0, b.between(-8, 2), a * 2.3], () => fallenLeaf(b, b.between(26, 36)));
  }
  const sun: RGB = time === 'golden' ? [0.78, 0.5, 0.34] : [-0.55, -0.4, 0.72];
  const evening = time === 'evening';
  return {
    environment: 'forest',
    light: {
      ...BASE, turn: 170,
      ambient: evening ? [0.36, 0.4, 0.5] : time === 'golden' ? [1.1, 0.95, 0.8] : [1.35, 1.35, 1.3],
      backdrop: evening ? [0.3, 0.4, 0.6] : time === 'golden' ? [1.25, 1, 0.75] : [1.2, 1.2, 1.15],
      backdropBlur: 0.03, exposure: evening ? 1.4 : 1, vignette: 0.35,
      lamps: evening ? [lamp([-R - 180, -200, 300 + height], [0, 0, height * 0.3], 110, 110, scale(BULB, 60))] : [],
      ...(evening ? {} : { sun: { direction: sun, light: scale(time === 'golden' ? GOLD : DAY, time === 'golden' ? 7 : 5), size: 0.7 } }),
    },
  };
}

function studio(b: Builder, { reach, height }: Stand, time: DaylightId): Setup {
  const size = Math.max(height, reach * 2);
  const tone = time === 'day' ? '#d9dcda' : time === 'golden' ? '#e0cdb6' : '#3b4547';
  const paper = b.material({ color: tone, roughness: 0.7 });
  b.sweep(size * 16, size * 4 + 400, reach + size * 1.8 + 100, size * 1.4 + 80, size * 8 + 400, paper);
  const far = size * 2.4 + 120, dim = time === 'evening' ? 0.75 : 1;
  const key: RGB = time === 'golden' ? [1, 0.86, 0.68] : [1, 0.98, 0.95];
  const aim: RGB = [0, 0, height * 0.45];
  const strength = 9 * dim;
  return {
    environment: 'studio',
    light: {
      ...BASE, ambient: scale([1, 1, 1], time === 'evening' ? 0.12 : 0.2), backdrop: [0.4, 0.4, 0.4], exposure: time === 'evening' ? 1.1 : 1.15, vignette: 0.2,
      lamps: [
        lamp([-far * 0.95, -far * 0.55, height * 0.5 + far * 0.95], aim, far * 0.8, far * 0.8, scale(key, strength)),
        lamp([far * 1.15, far * 0.1, height * 0.5 + far * 0.45], aim, far * 0.3, far * 1.3, scale(time === 'evening' ? DUSK : [0.95, 0.97, 1], strength * 0.5)),
        lamp([0, far * 0.55, height + far * 1.15], aim, far * 1.1, far * 0.5, scale([1, 1, 1], strength * 0.4)),
      ],
    },
  };
}

const BUILD = { studio, desk, shelf, garden, forest };

/** Camera angles from which a scene has to make room for the view. */
export const isSteep = (id: SceneId, pitch: number) => id === 'shelf' && pitch > 18;

export async function buildScene(id: SceneId, time: DaylightId, b: Builder, stand: Stand, color: string, steep = false): Promise<Lighting> {
  const { environment, light } = BUILD[id](b, stand, time, color, steep);
  return { ...light, environment: await loadEnvironment(environment) };
}

// --- What the model is made of ---------------------------------------------------

export type StuffId = 'pla' | 'silk' | 'petg' | 'resin' | 'clear' | 'painted' | 'metal';
/** `layers` says whether it comes from a filament printer and shows its layer lines. */
export const STUFFS: { id: StuffId; label: string; layers: boolean }[] = [
  { id: 'pla', label: 'PLA', layers: true },
  { id: 'silk', label: 'Silk PLA', layers: true },
  { id: 'petg', label: 'PETG', layers: true },
  { id: 'resin', label: 'Resin', layers: false },
  { id: 'clear', label: 'Clear resin', layers: false },
  { id: 'painted', label: 'Glossy paint', layers: false },
  { id: 'metal', label: 'Metal', layers: false },
];

export function stuff(id: StuffId, color: RGB, size: number): Material & { clear?: number; absorb?: RGB } {
  switch (id) {
    case 'pla': return { color, roughness: 0.52 };
    case 'silk': return { color, roughness: 0.3, metal: 0.55, coat: 0.6, coatRoughness: 0.22 };
    case 'petg': return { color, roughness: 0.34, coat: 0.8, coatRoughness: 0.14 };
    case 'resin': return { color, roughness: 0.44, coat: 0.25, coatRoughness: 0.3 };
    case 'painted': return { color, roughness: 0.5, coat: 1, coatRoughness: 0.05 };
    case 'metal': return { color: color.map((c) => 0.25 + c * 0.7) as RGB, roughness: 0.28, metal: 1 };
    case 'clear':
      // The colour builds up with the distance light travels inside, relative to the size of the part.
      return { color: color.map((c) => 0.72 + 0.28 * Math.sqrt(c)) as RGB, roughness: 0.1, clear: 1, absorb: color.map((c) => (-Math.log(Math.min(0.97, 0.15 + c * 0.82)) * 4) / size) as RGB };
  }
}
