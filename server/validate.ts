import { completePrint } from '../shared/defaults.ts';
import { MAX_SCALE, MIN_SCALE } from '../shared/scale.ts';
import { UNITS, type Measurement, type ModelPatch, type PrintSettings, type Settings, type SplitPlan, type Unit, type Vec3 } from '../shared/types.ts';
import { UserError } from './errors.ts';

const bad = (what: string): never => {
  throw new UserError(400, `${what} is not valid.`);
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number, what: string) => (typeof v === 'string' && v.length <= max ? v : bad(what));
const num = (v: unknown, min: number, max: number, what: string) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : bad(what);
const bool = (v: unknown, what: string) => (typeof v === 'boolean' ? v : bad(what));
const vec = (v: unknown, what: string): Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? (v as Vec3) : bad(what);

export const unit = (v: unknown): Unit => (UNITS.includes(v as Unit) ? (v as Unit) : bad('The unit'));

export function tags(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 50) return bad('The tag list');
  const seen = new Map<string, string>();
  for (const raw of v) {
    const tag = text(raw, 40, 'A tag').trim().replace(/\s+/g, ' ');
    if (tag && !seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  }
  return [...seen.values()];
}

function measurement(v: unknown): Measurement {
  if (!isObject(v)) return bad('A measurement');
  const id = text(v.id, 64, 'A measurement');
  const points = (n: number) =>
    Array.isArray(v.points) && v.points.length === n ? v.points.map((p) => vec(p, 'A measurement')) : bad('A measurement');
  switch (v.kind) {
    case 'distance':
      return {
        id,
        kind: 'distance',
        points: points(2) as [Vec3, Vec3],
        ...(v.gap === undefined ? {} : { gap: num(v.gap, 0, 1e12, 'A measurement') }),
      };
    case 'thickness':
      return { id, kind: 'thickness', points: points(2) as [Vec3, Vec3] };
    case 'angle':
      return { id, kind: 'angle', points: points(3) as [Vec3, Vec3, Vec3] };
    case 'circle':
      return {
        id,
        kind: 'circle',
        center: vec(v.center, 'A measurement'),
        normal: vec(v.normal, 'A measurement'),
        radius: num(v.radius, 0, 1e12, 'A measurement'),
        ...(v.arc === true ? { arc: true } : {}),
      };
    default:
      return bad('A measurement');
  }
}

function split(v: unknown): SplitPlan {
  const what = 'A cut';
  if (!isObject(v) || !Array.isArray(v.cuts) || v.cuts.length > 200) return bad('The list of cuts');
  return {
    pegs: bool(v.pegs, what),
    gap: num(v.gap, 0, 2, what),
    cuts: v.cuts.map((c) => {
      if (!isObject(c)) return bad(what);
      const normal = vec(c.normal, what), long = Math.hypot(...normal);
      if (!(long > 1e-9)) return bad(what);
      return {
        id: text(c.id, 64, what),
        at: vec(c.at, what),
        normal: normal.map((n) => n / long) as Vec3,
        ...(c.whole === true ? { whole: true as const } : {}),
        ...(c.peg === 'up' || c.peg === 'down' ? { peg: c.peg } : {}),
        ...(c.seam === undefined ? {} : { seam: Array.isArray(c.seam) && c.seam.length >= 8 && c.seam.length <= 400 ? c.seam.map((p) => vec(p, what)) : bad(what) }),
      };
    }),
  };
}

function print(v: unknown): PrintSettings {
  if (!isObject(v) || !isObject(v.filament) || !isObject(v.resin)) return bad('The print settings');
  const { filament: f, resin: r } = completePrint(v);
  const what = 'A print setting';
  return {
    process: v.process === 'resin' ? 'resin' : 'filament',
    filament: {
      material: text(f.material, 60, what),
      density: num(f.density, 0.1, 25, what),
      pricePerKg: num(f.pricePerKg, 0, 1e6, what),
      diameter: num(f.diameter, 0.5, 10, what),
      lineWidth: num(f.lineWidth, 0.05, 5, what),
      walls: num(f.walls, 0, 100, what),
      layerHeight: num(f.layerHeight, 0.01, 5, what),
      topBottomLayers: num(f.topBottomLayers, 0, 100, what),
      infill: num(f.infill, 0, 100, what),
      supports: bool(f.supports, what),
      speed: num(f.speed, 1, 2000, what),
      acceleration: num(f.acceleration, 10, 100_000, what),
    },
    resin: {
      material: text(r.material, 60, what),
      density: num(r.density, 0.1, 25, what),
      pricePerL: num(r.pricePerL, 0, 1e6, what),
      hollow: bool(r.hollow, what),
      wall: num(r.wall, 0.1, 100, what),
      supportPct: num(r.supportPct, 0, 200, what),
      layerHeight: num(r.layerHeight, 0.005, 1, what),
      exposure: num(r.exposure, 0.1, 600, what),
      bottomExposure: num(r.bottomExposure, 0.1, 600, what),
      bottomLayers: num(r.bottomLayers, 0, 100, what),
      lift: num(r.lift, 0, 600, what),
    },
  };
}

export function folderName(v: unknown): string {
  const name = text(v, 80, 'The folder name').trim().replace(/\s+/g, ' ');
  return name || bad('The folder name');
}

export const folderId = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : text(v, 36, 'The folder'));

export function folderPatch(body: unknown): { name?: string; parent?: string | null } {
  const { name, parent } = object(body);
  return { ...(name === undefined ? {} : { name: folderName(name) }), ...(parent === undefined ? {} : { parent: folderId(parent) }) };
}

const color = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : bad('The colour'));

export function modelPatch(body: unknown): ModelPatch {
  if (!isObject(body)) return bad('The change');
  const patch: ModelPatch = {};
  if ('name' in body) {
    const name = text(body.name, 120, 'The name').trim();
    patch.name = name || bad('The name');
  }
  if ('private' in body) patch.private = bool(body.private, 'The private setting');
  if ('folder' in body) patch.folder = folderId(body.folder);
  if ('tags' in body) patch.tags = tags(body.tags);
  if ('notes' in body) patch.notes = text(body.notes, 20_000, 'The note');
  if ('units' in body) patch.units = unit(body.units);
  if ('color' in body) patch.color = color(body.color);
  if ('orientation' in body) {
    const q = body.orientation;
    if (!Array.isArray(q) || q.length !== 4 || !q.every((n) => typeof n === 'number' && Number.isFinite(n))) return bad('The orientation');
    const length = Math.hypot(...(q as number[]));
    if (length < 1e-6) return bad('The orientation');
    patch.orientation = q.map((n) => n / length) as [number, number, number, number];
  }
  if ('scale' in body) {
    const scale = vec(body.scale, 'The size');
    if (!scale.every((s) => s >= MIN_SCALE && s <= MAX_SCALE)) return bad('The size');
    patch.scale = scale;
  }
  if ('print' in body) patch.print = body.print === null ? null : print(body.print);
  if ('measurements' in body) {
    if (!Array.isArray(body.measurements) || body.measurements.length > 500) return bad('The measurement list');
    patch.measurements = body.measurements.map(measurement);
  }
  if ('split' in body) patch.split = body.split === null ? null : split(body.split);
  return patch;
}

export const object = (body: unknown) => (isObject(body) ? body : bad('The request'));

export function settings(body: unknown): Settings {
  if (!isObject(body) || !isObject(body.look)) return bad('The settings');
  const look = body.look;
  const what = 'A look setting';
  return {
    look: {
      background: text(look.background, 30, what),
      finish: text(look.finish, 30, what),
      light: text(look.light, 30, what),
      display: text(look.display, 30, what),
      smooth: bool(look.smooth, what),
      shadow: bool(look.shadow, what),
      plate: bool(look.plate, what),
      dims: bool(look.dims, what),
      perspective: bool(look.perspective, what),
    },
    print: print(body.print),
    displayUnit: body.displayUnit === 'in' ? 'in' : 'mm',
    uploadUnit: unit(body.uploadUnit),
    currency: text(body.currency, 4, 'The currency'),
  };
}
