import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { FloatType } from 'three';
import apartment from './hdri/apartment.exr?url';
import forest from './hdri/forest.exr?url';
import park from './hdri/park.exr?url';
import studio from './hdri/studio.exr?url';
import sunrise from './hdri/sunrise.exr?url';

/** Photographed surroundings from Poly Haven (CC0), reduced to 512 x 256 by the @pmndrs/assets project. */
const FILES = { apartment, forest, park, studio, sunrise };
export type EnvironmentName = keyof typeof FILES;

export interface Environment {
  width: number;
  height: number;
  /** Radiance, and in the fourth place the chance density with which that direction is picked. */
  pixels: Float32Array<ArrayBuffer>;
  /** Pixel coordinates, each pixel appearing as often as it is bright. */
  picks: Float32Array<ArrayBuffer>;
}

export const PICKS = 256;
/** Brighter spots than this are the sun itself, which the scene adds separately and sharply. */
const BRIGHTEST = 40;

const loaded = new Map<EnvironmentName, Promise<Environment>>();

export function loadEnvironment(name: EnvironmentName): Promise<Environment> {
  const known = loaded.get(name);
  if (known) return known;
  const work = read(FILES[name]);
  loaded.set(name, work);
  work.catch(() => loaded.delete(name));
  return work;
}

async function read(url: string): Promise<Environment> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('The surroundings for this scene could not be loaded.');
  const { width = 0, height = 0, data } = new EXRLoader().setDataType(FloatType).parse(await response.arrayBuffer());
  const source = data as Float32Array;
  const channels = source.length / (width * height);
  const pixels = new Float32Array(width * height * 4);
  const weight = new Float64Array(width * height);
  let total = 0;
  for (let y = 0; y < height; y++) {
    // The loader hands the rows over from the bottom up.
    const from = (height - 1 - y) * width * channels;
    const ring = Math.sin(((y + 0.5) / height) * Math.PI);
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const light = [0, 1, 2].map((c) => {
        const v = source[from + x * channels + c];
        return Number.isFinite(v) && v > 0 ? v : 0;
      });
      // The sun is stored as a block with damaged colours, so it is simply made white.
      const sun = Math.max(...light) > BRIGHTEST;
      for (let c = 0; c < 3; c++) pixels[i * 4 + c] = sun ? BRIGHTEST : light[c];
      weight[i] = (0.2126 * pixels[i * 4] + 0.7152 * pixels[i * 4 + 1] + 0.0722 * pixels[i * 4 + 2]) * ring;
      total += weight[i];
    }
  }
  // A little evenness keeps dim corners from being missed altogether.
  const even = (total / weight.length) * 0.15;
  total += even * weight.length;
  const picks = new Float32Array(PICKS * PICKS * 2);
  let sum = 0, k = 0;
  for (let i = 0; i < weight.length; i++) {
    const share = weight[i] + even;
    const ring = Math.sin(((Math.floor(i / width) + 0.5) / height) * Math.PI);
    pixels[i * 4 + 3] = (share / total) * ((width * height) / (2 * Math.PI * Math.PI * ring));
    sum += share;
    while (k < PICKS * PICKS && (k + 0.5) / (PICKS * PICKS) <= sum / total) {
      picks[k * 2] = i % width;
      picks[k * 2 + 1] = Math.floor(i / width);
      k++;
    }
  }
  for (; k < PICKS * PICKS; k++) {
    picks[k * 2] = width - 1;
    picks[k * 2 + 1] = height - 1;
  }
  return { width, height, pixels, picks };
}
