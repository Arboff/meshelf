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
  /** Set speed in mm/s; walls are printed somewhat slower. */
  speed: number;
  acceleration: number; // mm/s2
}

export interface ResinSettings {
  material: string;
  density: number;
  pricePerL: number;
  hollow: boolean;
  wall: number; // mm
  supportPct: number; // 0..100
  layerHeight: number; // mm
  /** Seconds of light for each layer, and for the first few, which have to stick to the plate. */
  exposure: number;
  bottomExposure: number;
  bottomLayers: number;
  /** Seconds between two layers, for lifting the plate and letting the resin flow back. */
  lift: number;
}

export interface PrintSettings {
  process: 'filament' | 'resin';
  filament: FilamentSettings;
  resin: ResinSettings;
}

/** Where to cut a model in two. Its place is given like that of a measurement. */
export interface SplitCut {
  id: string;
  /** A point inside the limb to cut through, or anywhere on the plane for a cut through everything. */
  at: Vec3;
  normal: Vec3;
  /** Goes through everything the plane meets, not just what is around the point. */
  whole?: true;
  /** The side with the peg, if it was chosen: the one the normal points to, or the other. */
  peg?: 'up' | 'down';
  /** A closed line over the model that the cut goes through instead of straight on, so that it hides in creases. */
  seam?: Vec3[];
}

/** How a model is taken apart for printing, with square pegs and holes that fit it back together. */
export interface SplitPlan {
  pegs: boolean;
  /** Millimetres between a peg and its hole, on every side. */
  gap: number;
  cuts: SplitCut[];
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
  /** How much larger than the file the model is, along the file's own axes. The file itself is never changed. */
  scale: Vec3;
  /** At the saved size, so with `scale` already counted in. */
  stats: StlStats;
  print: PrintSettings | null;
  measurements: Measurement[];
  split: SplitPlan | null;
  attachments: Attachment[];
  /** Changes whenever the thumbnail does; 0 means there is none yet. */
  thumb: number;
}

export type ModelPatch = Partial<
  Pick<Model, 'name' | 'private' | 'folder' | 'tags' | 'notes' | 'units' | 'color' | 'orientation' | 'scale' | 'print' | 'measurements' | 'split'>
>;

/** What a shared link shows: the model itself, and nothing about the rest of the library. */
export interface SharedModel {
  model: Pick<Model, 'name' | 'fileName' | 'size' | 'sha256' | 'units' | 'color' | 'orientation' | 'scale' | 'stats' | 'measurements'>;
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
