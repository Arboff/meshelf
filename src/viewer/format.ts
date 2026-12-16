import { MM_PER, type Unit } from '../../shared/types.ts';

export type DisplayUnit = 'mm' | 'in';

const trim = (value: number, digits: number) => {
  const text = value.toFixed(digits);
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
};

/** A length given in mm, written in the unit chosen for display. */
export function length(mm: number, unit: DisplayUnit, withUnit = true) {
  const value = unit === 'in' ? mm / 25.4 : mm;
  const digits = unit === 'in' ? 3 : Math.abs(value) >= 1000 ? 1 : 2;
  return trim(value, digits) + (withUnit ? ` ${unit}` : '');
}

export const degrees = (radians: number) => `${trim((radians * 180) / Math.PI, 1)}°`;

export function size(model: { units: Unit; stats: { min: number[]; max: number[] } }, unit: DisplayUnit) {
  const mm = MM_PER[model.units];
  const digits = unit === 'in' ? 2 : 1;
  const sides = model.stats.max.map((hi, k) => trim(((hi - model.stats.min[k]) * mm) / (unit === 'in' ? 25.4 : 1), digits));
  return `${sides.join(' × ')} ${unit}`;
}

/** Rounds to a sensible number of digits: 0.42, 4.2, 42. */
export const amount = (value: number) => (value === 0 ? '0' : trim(value, value < 1 ? 2 : value < 100 ? 1 : 0));

export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  return `${trim(n / 1024 ** 2, 1)} MB`;
}

/** How long something takes, as short as it can be said: 50 s, 45 min, 1 h 29 min, 2 days 3 h. */
export function duration(seconds: number) {
  if (seconds < 59.5) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60), hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes} min`;
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days ${hours % 24} h`;
}
