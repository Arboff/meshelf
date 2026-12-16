import { Quaternion, Vector3 } from 'three';
import type { Measurement, Vec3 } from '../../shared/types.ts';
import { degrees, length, type DisplayUnit } from './format.ts';

export type MeasureTool = Measurement['kind'];
export type Tool = MeasureTool | 'lay';

export const TOOLS: { id: MeasureTool; label: string; key: string; hint: string[] }[] = [
  { id: 'distance', label: 'Distance', key: 'D', hint: ['Pick the first point', 'Pick the second point'] },
  { id: 'thickness', label: 'Thickness', key: 'T', hint: ['Pick a wall to see how thick it is'] },
  { id: 'angle', label: 'Angle', key: 'A', hint: ['Pick a point on the first side', 'Pick the corner', 'Pick a point on the second side'] },
  {
    id: 'circle',
    label: 'Diameter',
    key: 'C',
    hint: ['Pick a round edge or hole, or 3 points on a curve', 'Pick a second point on the curve', 'Pick a third point on the curve'],
  },
];

export const vec = (v: Vec3) => new Vector3(v[0], v[1], v[2]);
export const tuple = (v: Vector3): Vec3 => [v.x, v.y, v.z];

/** The text for a measurement. `mm` is the length of one file unit. */
export function valueOf(m: Measurement, mm: number, unit: DisplayUnit): string {
  switch (m.kind) {
    case 'distance':
    case 'thickness':
      return length(vec(m.points[0]).distanceTo(vec(m.points[1])) * mm, unit);
    case 'angle': {
      const [a, corner, b] = m.points.map(vec);
      return degrees(a.sub(corner).angleTo(b.sub(corner)));
    }
    case 'circle':
      return m.arc ? `R ${length(m.radius * mm, unit)}` : `⌀ ${length(m.radius * 2 * mm, unit)}`;
  }
}

export const labelOf = (m: Measurement) => (m.kind === 'circle' && m.arc ? 'Radius' : TOOLS.find((t) => t.id === m.kind)!.label);

/** Extra facts shown next to a measurement in the list. */
export function detailsOf(m: Measurement, mm: number, unit: DisplayUnit, orientation: Quaternion): [string, string][] {
  if (m.kind === 'circle') return [m.arc ? ['Diameter', length(m.radius * 2 * mm, unit)] : ['Radius', length(m.radius * mm, unit)]];
  if (m.kind === 'angle') return [['Other side', degrees(Math.PI * 2 - anglePart(m))]];
  if (m.kind === 'thickness') return [];
  const delta = vec(m.points[1]).sub(vec(m.points[0])).applyQuaternion(orientation).multiplyScalar(mm);
  const rows: [string, string][] = [
    ['X', length(Math.abs(delta.x), unit)],
    ['Y', length(Math.abs(delta.y), unit)],
    ['Z', length(Math.abs(delta.z), unit)],
  ];
  if (m.gap !== undefined) rows.unshift(['Between faces', length(m.gap * mm, unit)]);
  return rows;
}

function anglePart(m: Extract<Measurement, { kind: 'angle' }>) {
  const [a, corner, b] = m.points.map(vec);
  return a.sub(corner).angleTo(b.sub(corner));
}
