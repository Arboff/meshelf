export type Vec3 = [number, number, number];

/** STL files carry no unit, so each model remembers the one it was drawn in. */
export type Unit = 'mm' | 'cm' | 'm' | 'in' | 'ft';
export const UNITS: Unit[] = ['mm', 'cm', 'm', 'in', 'ft'];
export const MM_PER: Record<Unit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

export interface StlStats {
  triangles: number;
  /** Bounding box, volume and area are in the file's own units. */
  min: Vec3;
  max: Vec3;
  volume: number;
  area: number;
}

/**
 * Points are stored in file units, measured from the centre of the file's bounding box,
 * so they stay valid when the model is turned or its unit is changed.
 */
export type Measurement =
  | { id: string; kind: 'distance'; points: [Vec3, Vec3]; gap?: number }
  | { id: string; kind: 'thickness'; points: [Vec3, Vec3] }
  | { id: string; kind: 'angle'; points: [Vec3, Vec3, Vec3] }
  /** `arc` marks a rounded corner rather than a full circle, which is read as a radius. */
  | { id: string; kind: 'circle'; center: Vec3; normal: Vec3; radius: number; arc?: true };

export interface FilamentSettings {
  material: string;
  density: number; // g/cm3
  pricePerKg: number;
  diameter: number; // mm
  lineWidth: number; // mm
  walls: number;
  layerHeight: number; // mm
  topBottomLayers: number;
  infill: number; // 0..100
  supports: boolean;
}

export interface ResinSettings {
  material: string;
  density: number;
  pricePerL: number;
  hollow: boolean;
  wall: number; // mm
  supportPct: number; // 0..100
}

export interface PrintSettings {
  process: 'filament' | 'resin';
  filament: FilamentSettings;
  resin: ResinSettings;
}

export interface Attachment {
  name: string;
  size: number;
  addedAt: string;
}

export interface Folder {
  id: string;
  name: string;
  /** The folder this one is in, or null at the top. */
  parent: string | null;
}

export interface Model {
  id: string;
  name: string;
  fileName: string;
  size: number;
  sha256: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  private: boolean;
  folder: string | null;
  /** Whoever has this token can view the model without a password. */
  share: { token: string; createdAt: string } | null;
  tags: string[];
  notes: string;
  units: Unit;
  color: string;
  /** Quaternion that turns the file into the way it sits on the plate. */
  orientation: [number, number, number, number];
  stats: StlStats;
  print: PrintSettings | null;
  measurements: Measurement[];
  attachments: Attachment[];
  /** Changes whenever the thumbnail does; 0 means there is none yet. */
  thumb: number;
}

export type ModelPatch = Partial<
  Pick<Model, 'name' | 'private' | 'folder' | 'tags' | 'notes' | 'units' | 'color' | 'orientation' | 'print' | 'measurements'>
>;

/** What a shared link shows: the model itself, and nothing about the rest of the library. */
export interface SharedModel {
  model: Pick<Model, 'name' | 'fileName' | 'size' | 'units' | 'color' | 'orientation' | 'stats' | 'measurements'>;
  look: LookSettings;
  displayUnit: Settings['displayUnit'];
}

export interface Session {
  signedIn: boolean;
  privateEnabled: boolean;
  privateUnlocked: boolean;
  /** Largest accepted file, in bytes. */
  maxUpload: number;
  /** The address to put in shared links, when one is set in .env. */
  publicUrl: string;
}

export interface LookSettings {
  background: string;
  finish: string;
  light: string;
  display: string;
  smooth: boolean;
  shadow: boolean;
  plate: boolean;
  dims: boolean;
  perspective: boolean;
}

export interface Settings {
  look: LookSettings;
  print: PrintSettings;
  displayUnit: 'mm' | 'in';
  uploadUnit: Unit;
  currency: string;
}
