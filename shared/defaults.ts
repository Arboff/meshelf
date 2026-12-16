import type { PrintSettings, Settings } from './types.ts';

export const DEFAULT_COLOR = '#e08a2e';

export const DEFAULT_SETTINGS: Settings = {
  look: {
    background: 'studio',
    finish: 'satin',
    light: 'studio',
    display: 'edges',
    smooth: true,
    shadow: true,
    plate: true,
    dims: true,
    perspective: true,
  },
  print: {
    process: 'filament',
    filament: {
      material: 'PLA',
      density: 1.24,
      pricePerKg: 20,
      diameter: 1.75,
      lineWidth: 0.45,
      walls: 2,
      layerHeight: 0.2,
      topBottomLayers: 4,
      infill: 15,
      supports: true,
      speed: 120,
      acceleration: 3000,
    },
    resin: {
      material: 'Standard resin',
      density: 1.12,
      pricePerL: 35,
      hollow: false,
      wall: 2,
      supportPct: 12,
      layerHeight: 0.05,
      exposure: 2.5,
      bottomExposure: 30,
      bottomLayers: 5,
      lift: 6,
    },
  },
  displayUnit: 'mm',
  uploadUnit: 'mm',
  currency: '€',
};

/** Print settings saved by an earlier version lack what was added since. */
export const completePrint = (saved?: { process?: unknown; filament?: object; resin?: object }): PrintSettings => ({
  ...DEFAULT_SETTINGS.print,
  ...(saved as Partial<PrintSettings>),
  filament: { ...DEFAULT_SETTINGS.print.filament, ...saved?.filament },
  resin: { ...DEFAULT_SETTINGS.print.resin, ...saved?.resin },
});
