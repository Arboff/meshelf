import { CatmullRomCurve3, Vector3 } from 'three';
import { BLADE, HEART, OVAL, type Builder } from './build.ts';

/** Everyday things that stand around the model. All of them are drawn here, at their real size in mm. */

const PAPER = { color: '#e9dfc9', roughness: 0.9, ridge: 0.22 } as const;
const COVERS = ['#7d2f2a', '#23424f', '#c9a14a', '#38513d', '#d8cfbd', '#8c4a2c', '#2c2f3a', '#a9b3a4'];

/** A hardback lying flat, spine towards -x. */
export function book(b: Builder, [w, d, t]: [number, number, number], color: string) {
  const cover = b.material({ color, roughness: 0.8, texture: 'linen', tile: 30, bump: 0.8 });
  const pages = b.material(PAPER);
  const board = 2.4;
  b.block([w, d, board], 0.8, cover);
  b.place([0, 0, t - board], [0, 0, 0], () => b.block([w, d, board], 0.8, cover));
  // The spine is slightly round.
  b.place([-w / 2 + 2, 0, 0], [0, 0, 0], () => b.block([5, d, t], 2.4, cover));
  b.place([1.5, 0, board - 0.2], [0, 0, 0], () => b.block([w - 8, d - 7, t - board * 2 + 0.4], 0.4, pages));
}

/** Books standing side by side from x = 0 to the right, backs towards -y. Returns where the row ends. */
export function bookRow(b: Builder, count: number, seed: number, lean = 0) {
  let x = 0;
  for (let i = 0; i < count; i++) {
    const t = b.between(15, 38), height = b.between(165, 235), depth = b.between(125, 160);
    const tilt = i === count - 1 ? lean : 0;
    b.place([x + Math.sin((tilt * Math.PI) / 180) * height * 0.5, depth / 2 + b.between(0, 6), 0], [0, tilt, 0], () => {
      // Stood up from lying, with the spine to the front.
      b.place([0, 0, height / 2], [90, 0, 90], () => book(b, [depth, height, t], COVERS[(i * 3 + seed) % COVERS.length]));
    });
    x += t + b.between(0.4, 1.6);
  }
  return x;
}

export function mug(b: Builder, color: string, inside = '#efe9dd') {
  const glaze = b.material({ color, roughness: 0.42, coat: 1, coatRoughness: 0.12 });
  const inner = b.material({ color: inside, roughness: 0.35, coat: 1, coatRoughness: 0.1 });
  const coffee = b.material({ color: [0.018, 0.008, 0.004], roughness: 0.05, coat: 0.6, coatRoughness: 0.04 });
  const R = 40, H = 92;
  b.turned([[0, 2.5], [R - 9, 2.5], [R - 7, 0], [R - 4, 0.4], [R - 1.2, 3], [R, 8], [R, H - 3], [R - 0.8, H - 1], [R - 2, H]], glaze, { segments: 96, crease: 50 });
  b.turned([[R - 2, H], [R - 3.4, H - 1.2], [R - 4, H - 4], [R - 4, 12], [R - 9, 6], [0, 6]], inner, { segments: 96, crease: 50 });
  b.turned([[R - 3.9, H - 16], [0, H - 16]], coffee, { segments: 64 });
  const path = new CatmullRomCurve3([new Vector3(R - 2, 0, H - 18), new Vector3(R + 16, 0, H - 17), new Vector3(R + 27, 0, H - 34), new Vector3(R + 24, 0, H - 56), new Vector3(R + 9, 0, H - 70), new Vector3(R - 2, 0, H - 72)]).getPoints(36);
  b.tube(path, (t) => 5.4 - 1.2 * Math.sin(t * Math.PI), glaze, 16);
}

export function pot(b: Builder, r: number, h: number, kind: 'clay' | 'white' | 'stone') {
  const skin = b.material(
    kind === 'clay' ? { color: '#a9613f', roughness: 0.85, texture: 'plaster', tile: 160, bump: 0.8 }
    : kind === 'white' ? { color: '#dcd8cf', roughness: 0.5, coat: 0.5, coatRoughness: 0.25 }
    : { color: '#b9b6ae', roughness: 0.85, texture: 'concrete', tile: 260, bump: 1 },
  );
  const soil = b.material({ color: '#5c4636', roughness: 1, texture: 'moss', tile: 170, bump: 1 });
  const rim = kind === 'clay' ? 4 : 0;
  b.turned([
    [0, 1], [r * 0.7 - 3, 1], [r * 0.7, 3], [r * 0.95, h * 0.78], ...(rim ? [[r + rim - 1, h * 0.78 + 0.5], [r + rim, h * 0.78 + 2]] as [number, number][] : []),
    [r + rim, h - 1.5], [r + rim - 1.5, h], [r - 3, h], [r - 4.5, h - 1.5], [r - 5, h * 0.84],
  ], skin, { segments: 80, crease: 35 });
  b.turned([[r - 4.5, h * 0.86], [0, h * 0.88]], soil, { segments: 40 });
}

const greens = (b: Builder, list: string[]) => list.map((color) => b.material({ color, roughness: 0.5, coat: 0.25, coatRoughness: 0.35, leaf: 0.35 }));

/** Stiff upright leaves, as on a snake plant. */
export function blades(b: Builder, count: number, height: number, radius: number) {
  const skins = greens(b, ['#33502f', '#41613a', '#2a4529', '#5a7440']);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * 360 + b.between(-25, 25), out = b.between(0, radius), tall = height * b.between(0.55, 1);
    b.place([Math.cos((a * Math.PI) / 180) * out, Math.sin((a * Math.PI) / 180) * out, 0], [0, -90 + b.between(3, 17), a], () => {
      b.leaf(tall, height * 0.16 * b.between(0.8, 1.15), skins[i % skins.length], { outline: BLADE, droop: -0.12, fold: 0.35, twist: b.between(-0.9, 0.9), steps: 14 });
    });
  }
}

/** Round leaves on thin stalks in all directions. */
export function bush(b: Builder, count: number, size: number, { leafSize = 0.3, hang = 0, from: first = 0, to: last = 360 }: { leafSize?: number; hang?: number; from?: number; to?: number } = {}) {
  const skins = greens(b, ['#6b8f52', '#587c46', '#88a860', '#4a6c40']);
  const stalk = b.material({ color: '#6d8a4a', roughness: 0.6 });
  for (let i = 0; i < count; i++) {
    const a = first + ((i * 0.381966) % 1) * (last - first) + b.between(-12, 12), rise = b.between(0.35, 1.25) - hang * b.between(0, 1);
    const length = size * b.between(0.45, 1);
    const from = new Vector3(0, 0, 0), to = new Vector3(Math.cos(rise) * length, 0, Math.sin(rise) * length);
    const path = new CatmullRomCurve3([from, new Vector3(to.x * 0.35, 0, to.z * 0.62 + length * 0.12), to]).getPoints(10);
    b.place([0, 0, 0], [0, 0, a], () => {
      b.tube(path, (t) => size * 0.008 * (1.3 - t * 0.6), stalk, 7);
      b.place([to.x, to.y, to.z], [b.between(-28, 28), b.between(-10, 42), b.between(-35, 35)], () => {
        b.leaf(size * leafSize * b.between(0.75, 1.2), size * leafSize * b.between(0.72, 0.95), skins[i % skins.length], { outline: HEART, droop: b.between(0.3, 0.9), fold: 0.16, steps: 9 });
      });
    });
  }
}

/** A six-sided pencil lying along x, its point towards +x. */
export function pencil(b: Builder, length: number, color: string) {
  const paint = b.material({ color, roughness: 0.4, coat: 1, coatRoughness: 0.1 });
  const wood = b.material({ color: '#d9ae78', roughness: 0.7 });
  const lead = b.material({ color: '#2a2a2c', roughness: 0.35, metal: 0.3 });
  const brass = b.material({ color: '#c9a860', roughness: 0.3, metal: 1 });
  const rubber = b.material({ color: '#c77a72', roughness: 0.85 });
  const R = 3.7;
  b.place([0, 0, R * 0.866], [0, 90, 0], () => {
    b.turned([[R, 0], [R, length]], paint, { segments: 6, crease: 5 });
    b.turned([[R * 0.93, length], [1.1, length + 15]], wood, { segments: 36 });
    b.turned([[1.1, length + 15], [0.25, length + 19], [0, length + 19.2]], lead, { segments: 20 });
    b.turned([[0, -14], [R * 0.9, -14], [R, -13], [R, 0]], rubber, { segments: 28, crease: 60 });
    b.turned([[R + 0.25, -8], [R + 0.35, -6], [R + 0.1, -5], [R + 0.35, -4], [R + 0.1, -3], [R + 0.3, 2]], brass, { segments: 36, crease: 80 });
  });
}

/** A spool of filament standing on its rim, axis along y. */
export function spool(b: Builder, color: string) {
  const plastic = b.material({ color: '#26292b', roughness: 0.45 });
  const thread = b.material({ color, roughness: 0.38, ridge: 1.75 });
  const R = 100, W = 66, hub = 27;
  b.place([0, 0, R], [90, 0, 0], () => {
    b.place([0, 0, -W / 2], [0, 0, 0], () => {
      for (const z of [0, W - 3.5]) {
        b.place([0, 0, z], [0, 0, 0], () => b.turned([[hub, 0], [R - 1, 0], [R, 1], [R, 2.5], [R - 1, 3.5], [hub, 3.5], [hub, 0]], plastic, { segments: 120, crease: 50 }));
      }
      b.turned([[hub, 0], [hub, W]], plastic, { segments: 60 });
      b.turned([[84, 3.5], [84, W - 3.5]], thread, { segments: 120 });
    });
  });
}

/** A single dry leaf on the ground. */
export function fallenLeaf(b: Builder, size: number) {
  const skin = b.material({ color: ['#9c5a24', '#b5832f', '#7a3f1f', '#8a7433'][Math.floor(b.between(0, 4))], roughness: 0.75, leaf: 0.25 });
  b.leaf(size, size * b.between(0.5, 0.7), skin, { outline: OVAL, droop: b.between(-0.35, 0.1), fold: b.between(0.08, 0.28), twist: b.between(-0.4, 0.4), steps: 26 });
}
