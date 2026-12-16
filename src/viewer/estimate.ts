import { MM_PER, type Model, type PrintSettings } from '../../shared/types.ts';
import type { Samples } from './mesh-core.ts';

/** Share of the space under an overhang that a typical support structure fills. */
const SUPPORT_DENSITY = 0.15;

export interface Estimate {
  process: 'filament' | 'resin';
  /** Material used, in cm3 (the same number in ml). */
  volume: number;
  grams: number;
  /** Filament length in metres; 0 for resin. */
  metres: number;
  cost: number;
  parts: { label: string; volume: number }[];
}

/** Volume of the solid in cm3, with overlapping bodies counted once. */
export function solidVolume(model: Pick<Model, 'units' | 'stats'>, samples?: Samples) {
  return (model.stats.volume * MM_PER[model.units] ** 3 * (samples?.unionRatio ?? 1)) / 1000;
}

export function estimate(model: Pick<Model, 'units' | 'stats'>, samples: Samples, print: PrintSettings): Estimate {
  const mm = MM_PER[model.units];
  const solid = solidVolume(model, samples);
  const total = samples.nearest.length;
  const share = (test: (i: number) => boolean) => {
    let inside = 0;
    for (let i = 0; i < total; i++) if (test(i)) inside++;
    return total ? inside / total : 1;
  };

  if (print.process === 'resin') {
    const { density, pricePerL, hollow, wall, supportPct } = print.resin;
    const part = solid * (hollow ? share((i) => samples.nearest[i] * mm < wall) : 1);
    const supports = (part * supportPct) / 100;
    const volume = part + supports;
    return {
      process: 'resin',
      volume,
      grams: volume * density,
      metres: 0,
      cost: (volume / 1000) * pricePerL,
      parts: [
        { label: hollow ? 'Shell' : 'Part', volume: part },
        { label: 'Supports', volume: supports },
      ],
    };
  }

  const f = print.filament;
  const cap = f.topBottomLayers * f.layerHeight;
  const side = f.walls * f.lineWidth;
  const shellShare = share((i) => samples.vertical[i] * mm < cap || samples.sideways[i] * mm < side);
  const shell = solid * shellShare;
  const infill = (solid * (1 - shellShare) * f.infill) / 100;
  const supports = f.supports ? ((samples.supportSpace * mm ** 3) / 1000) * SUPPORT_DENSITY : 0;
  const volume = shell + infill + supports;
  const grams = volume * f.density;
  return {
    process: 'filament',
    volume,
    grams,
    metres: volume / (Math.PI * (f.diameter / 2) ** 2),
    cost: (grams / 1000) * f.pricePerKg,
    parts: [
      { label: 'Walls, top and bottom', volume: shell },
      { label: 'Infill', volume: infill },
      { label: 'Supports', volume: supports },
    ],
  };
}

export const MATERIALS = {
  filament: [
    { name: 'PLA', density: 1.24 },
    { name: 'PETG', density: 1.27 },
    { name: 'ABS', density: 1.04 },
    { name: 'ASA', density: 1.07 },
    { name: 'TPU', density: 1.21 },
    { name: 'Nylon (PA)', density: 1.14 },
    { name: 'Polycarbonate', density: 1.2 },
    { name: 'PLA-CF', density: 1.3 },
  ],
  resin: [
    { name: 'Standard resin', density: 1.12 },
    { name: 'ABS-like resin', density: 1.13 },
    { name: 'Water-washable resin', density: 1.1 },
    { name: 'Flexible resin', density: 1.08 },
    { name: 'Castable resin', density: 1.07 },
  ],
} as const;
