import {
  AlwaysStencilFunc,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  DecrementWrapStencilOp,
  DirectionalLight,
  DoubleSide,
  FrontSide,
  Group,
  IncrementWrapStencilOp,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NeutralToneMapping,
  NotEqualStencilFunc,
  OrthographicCamera,
  PCFShadowMap,
  MOUSE,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Ray,
  ReplaceStencilOp,
  Scene,
  Sphere,
  TOUCH,
  Vector3,
  WebGLRenderer,
  type Intersection,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { MeshBVH } from 'three-mesh-bvh';
import { MM_PER, type LookSettings, type Measurement, type Unit, type Vec3 } from '../../shared/types.ts';
import type { MeshFile } from '../meshes.ts';
import type { DisplayUnit } from './format.ts';
import { isDark } from '../theme.ts';
import { backgroundOf, FINISHES, hatchTexture, layerUniforms, LIGHTS, pick as choose, surfaceMaterial } from './look.ts';
import { finishPicture, toFile } from '../picture.ts';
import { RING_COLORS } from './colors.ts';
import { cropTo } from './crop.ts';
import { Handles, type Grip } from './Handles.ts';
import { tuple, type Tool } from './measure.ts';
import { buildTopology, CircleFinder, circleThrough, type Samples, type Topology } from './mesh-core.ts';
import type { WorkerReply, WorkerRequest } from './mesh.worker.ts';
import { Overlay, type Point, type SnapKind } from './overlay.ts';
import { Plate } from './plate.ts';
import { part } from '../update.ts';

export type ViewName = 'iso' | 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right';

const VIEW_DIRECTIONS: Record<ViewName, Vec3> = {
  iso: [0.75, -1, 0.72],
  top: [0, -0.0001, 1],
  bottom: [0, -0.0001, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
};

export interface Placement {
  units: Unit;
  orientation: [number, number, number, number];
  color: string;
  /** A size being tried out, on top of the one the model was loaded at. */
  stretch?: Vec3;
}

export interface Section {
  axis: 'x' | 'y' | 'z';
  /** Position along the axis, 0 to 1 across the model. */
  at: number;
  flip: boolean;
}

export interface ViewerEvents {
  /** How many points are down, and the live value if there is one. */
  onDraft?: (draft: { step: number; preview: Measurement | null }) => void;
  onMeasure?: (measurement: Measurement) => void;
  onLay?: (orientation: [number, number, number, number]) => void;
  onMiss?: () => void;
  /** The model is being turned with the rings around it, and `done` once they are let go. */
  onTurn?: (orientation: [number, number, number, number], done: boolean) => void;
}

/** Things on the stage to get hold of. */
export interface Grips<G> {
  readonly group: Group;
  /** The one closest to a point on screen, if there is one within reach. */
  over(at: Point, reach: number, project: (p: Vector3) => Point | null): G | null;
  /** Marks the one under the pointer. Returns whether that changed anything. */
  light(grip: G | null): boolean;
  grab(grip: G, ray: Ray): void;
  drag(ray: Ray, step?: number): { move: Vector3; turn: Quaternion };
  release(): void;
  /** Gets the size of a pixel. */
  fit(pixel: number): void;
}

/** Handles on the stage, and what to do when one is dragged. Both values count from where it was grabbed. */
export interface Dragging {
  /** Whatever comes out of `over` goes back in. */
  handles: Grips<any>;
  /** Turns go in steps of this many degrees. */
  step?: number;
  onGrab(): void;
  onDrag(move: Vector3, turn: Quaternion): void;
  onDrop(): void;
}

interface Pick {
  /** In centred file units. */
  point: Vector3;
  normal: Vector3;
  kind: SnapKind;
  circle: Measurement | null;
}

export interface StandIn {
  group: Group;
  bounds: { min: Vector3; max: Vector3 };
  /** Whether it stands on the build plate that is there anyway. */
  plate: boolean;
  /** Whether it is better seen from the side than from above. */
  low: boolean;
}

/** A tool that lives outside the viewer and takes over what pointing at the stage does. */
export interface Guest {
  cursor: string;
  /** Whether dragging draws a line. The model is then turned with the right button or two fingers. */
  draws: boolean;
  onTap(at: Point): void;
  onHover(at: Point | null): void;
  /** Whether a line can start at a point. Where it cannot, dragging turns the model. */
  starts?(at: Point): boolean;
  /** `to` is null when the line was given up. */
  onLine(from: Point, to: Point | null, done: boolean): void;
  /** What it adds to the stage. */
  readonly group?: Group;
  /**
   * Comes before every picture. `strength` is how strong the lines of a mesh should be, so that a fine one does not
   * turn into a solid colour, and `pixel` the size of a pixel in millimetres.
   */
  before?(strength: number, pixel: number): void;
  /** Draws on top of the picture. Not used for pictures that are saved. */
  paint(ctx: CanvasRenderingContext2D): void;
}

const FOV = 30;
const TAN = Math.tan((FOV * Math.PI) / 360);
const LOUPE = { size: 132, zoom: 2.6, gap: 46 };
/** The average over a few thousand edges spread over the whole model. */
function typicalEdge(p: Float32Array) {
  const step = Math.max(1, Math.floor(p.length / 9 / 4000)) * 9;
  let sum = 0, count = 0;
  for (let i = 0; i < p.length; i += step, count++) sum += Math.hypot(p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]);
  return count ? sum / count : 0;
}
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

export class Viewer {
  readonly canvas = document.createElement('canvas');
  private overlayCanvas = document.createElement('canvas');
  private host: HTMLElement;
  private events: ViewerEvents;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private perspective = new PerspectiveCamera(FOV, 1, 1, 1000);
  private orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  private controls: OrbitControls;
  private worker: Worker | null = null;
  private job = 0;
  /** True while the worker is busy with a model. */
  private working = false;
  private lost: (error: Error) => void = () => {};
  private heard: (data: WorkerReply) => void = () => {};
  private resize: ResizeObserver;
  /** False once the browser has taken the graphics away from this viewer. */
  usable = true;

  private root = new Group();
  private body: Mesh | null = null;
  private wire: Mesh | null = null;
  /** About how long the edges of the triangles are, as in the file. */
  private edge = 0;
  /** Fills in depth before a see-through finish is drawn, so hidden inner faces do not show up at random. */
  private veil: Mesh | null = null;
  private lines: LineSegments2 | null = null;
  private stencils: Mesh[] = [];
  private cap: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private plate = new Plate();
  private keyLight = new DirectionalLight('#ffffff', 2);
  private fillLight = new DirectionalLight('#ffffff', 0.4);
  private cut = new Plane(new Vector3(0, 0, -1), 0);
  private clip: Plane[] = [];
  private uniforms = layerUniforms();
  private surface = surfaceMaterial(this.uniforms, this.clip);
  private wireMaterial = new MeshBasicMaterial({ wireframe: true, transparent: true, opacity: 0.55, clippingPlanes: this.clip });
  private veilMaterial = new MeshBasicMaterial({
    colorWrite: false,
    clippingPlanes: this.clip,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  private lineMaterial = new LineMaterial({ linewidth: 1.25, transparent: true, clippingPlanes: this.clip });

  private positions: Float32Array | null = null;
  private topology: Topology | null = null;
  private bvh: MeshBVH | null = null;
  private circles: CircleFinder | null = null;
  private bounds: { min: Vector3; max: Vector3 } | null = null;
  /** Shown instead of the model, such as a simulation of how it is printed. */
  private standIn: StandIn | null = null;
  private guest: Guest | null = null;
  private dragging: Dragging | null = null;
  /** The handle that is being dragged. */
  private grip: Grip | null = null;
  private rings: Handles | null = null;
  /** The angle the model was seen from before something took its place. */
  private before: Vector3 | null = null;
  private radius = 50;
  /** Strips at the sides and at top and bottom that buttons cover, in pixels. */
  private covered = { left: 0, right: 0, top: 0, bottom: 0 };
  /** True until the view is moved by hand: such a view is fitted again when the window changes shape. */
  private fitted = true;
  private held = false;

  private placement: Placement = { units: 'mm', orientation: [0, 0, 0, 1], color: '#e08a2e' };
  private look: LookSettings | null = null;
  private layerHeight = 0.2;
  private layered = false;
  private unit: DisplayUnit = 'mm';
  private section: Section | null = null;
  private measurements: Measurement[] = [];
  private selected: string | null = null;

  private tool: Tool | null = null;
  private points: Pick[] = [];
  private hover: Pick | null = null;
  private loupe: { x: number; y: number } | null = null;

  private frame = 0;
  private motion = 0;
  private aimed = 0;
  private disposed = false;
  private press: { id: number; x: number; y: number; moved: boolean; given: boolean; timer: number } | null = null;
  private waiting = new Map<string, { resolve: (s: Samples) => void; reject: (e: Error) => void; promise: Promise<Samples> }>();

  constructor(host: HTMLElement, events: ViewerEvents = {}) {
    this.host = host;
    this.events = events;
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, stencil: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.toneMapping = NeutralToneMapping;
    // Checking shaders means waiting for them; they were checked while this was built.
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.setClearColor(0, 0);
    this.canvas.className = 'stage-model';
    this.overlayCanvas.className = 'stage-overlay';
    host.append(this.canvas, this.overlayCanvas);

    const pmrem = new PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(room, 0.04).texture;
    this.scene.environmentRotation.set(Math.PI / 2, 0, 0);
    room.dispose();
    pmrem.dispose();

    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.radius = 4;
    this.keyLight.shadow.bias = -0.0006;
    this.scene.add(this.root, this.plate, this.keyLight, this.keyLight.target, this.fillLight);

    this.cap = new Mesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({
        side: DoubleSide,
        toneMapped: false,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: NotEqualStencilFunc,
        stencilFail: ReplaceStencilOp,
        stencilZFail: ReplaceStencilOp,
        stencilZPass: ReplaceStencilOp,
      }),
    );
    this.cap.renderOrder = 1.1;
    this.cap.visible = false;
    this.cap.onAfterRender = (renderer) => renderer.clearStencil();
    this.scene.add(this.cap);

    for (const camera of [this.perspective, this.orthographic]) camera.up.set(0, 0, 1);
    this.perspective.position.set(75, -100, 72);
    this.controls = new OrbitControls(this.perspective, this.canvas);
    this.controls.enableDamping = !reducedMotion();
    this.controls.dampingFactor = 0.14;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', this.invalidate);
    this.controls.addEventListener('start', () => {
      this.stopMotion();
      this.held = true;
    });
    this.controls.addEventListener('end', () => {
      this.held = false;
    });
    this.controls.addEventListener('change', () => {
      if (this.held) this.fitted = false;
    });

    this.canvas.addEventListener('pointerdown', this.onStart, { capture: true });
    this.canvas.addEventListener('pointerdown', this.onDown);
    this.canvas.addEventListener('pointermove', this.onMove);
    this.canvas.addEventListener('pointerup', this.onUp);
    this.canvas.addEventListener('pointercancel', this.onCancel);
    this.canvas.addEventListener('pointerleave', this.onLeave);
    this.canvas.addEventListener('dblclick', this.onDouble);
    this.canvas.addEventListener('webglcontextlost', () => {
      this.usable = false;
    });
    this.canvas.addEventListener('webglcontextrestored', this.invalidate);
    this.startWorker();

    this.resize = new ResizeObserver(() => this.fitCanvas());
    this.resize.observe(host);
    this.fitCanvas();
  }

  private get camera(): PerspectiveCamera | OrthographicCamera {
    return this.controls.object as PerspectiveCamera | OrthographicCamera;
  }
  private get mm() {
    return MM_PER[this.placement.units];
  }
  private get background() {
    return backgroundOf(this.look?.background ?? 'studio', isDark());
  }

  // --- Loading ---------------------------------------------------------------

  private startWorker() {
    this.worker?.terminate();
    const worker = new Worker(new URL('./mesh.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    this.working = false;
    worker.onerror = (event) => {
      if (worker !== this.worker) return;
      this.worker = null;
      const failed = () => this.lost(new Error('The model could not be prepared on this device.'));
      // Without a message, the script itself did not arrive. That happens to a tab left open over an update.
      if (event.message) failed();
      else void part(() => Promise.reject(new Error())).catch(failed);
    };
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.job === this.job) this.heard(data);
    };
  }

  /** Resolves once the model is on screen. Measuring works once `searchable` settles. */
  async load(
    { buffer, packed }: MeshFile,
    { scale = [1, 1, 1], withSearch = true, keepView = false }: { scale?: Vec3; withSearch?: boolean; keepView?: boolean } = {},
  ): Promise<{ searchable: Promise<void>; openEdges: number }> {
    // Still busy with a model nobody is waiting for: a new worker is quicker than its leftovers.
    if (!this.worker || this.working) this.startWorker();
    const worker = this.worker!;
    const job = ++this.job;
    this.working = true;
    let found!: () => void, lost!: (e: Error) => void;
    const searchable = new Promise<void>((resolve, reject) => {
      found = resolve;
      lost = reject;
    });
    searchable.catch(() => {});
    const openEdges = await new Promise<number>((resolve, reject) => {
      const fail = (message: string) => {
        const error = new Error(message);
        this.working = false;
        reject(error);
        lost(error);
        for (const w of this.waiting.values()) w.reject(error);
        this.waiting.clear();
      };
      this.lost = (error) => fail(error.message);
      this.heard = (data) => {
        if (this.disposed) return;
        if (data.type === 'mesh') {
          this.working = withSearch;
          this.setMesh(data.positions, data.topology, keepView);
          resolve(data.topology.openEdges);
        } else if (data.type === 'search') {
          this.working = false;
          this.bvh = MeshBVH.deserialize(data.bvh, this.body!.geometry, { setIndex: false });
          found();
        } else if (data.type === 'samples') {
          this.waiting.get(data.key)?.resolve(data.samples);
          this.waiting.delete(data.key);
        } else fail(data.message);
      };
      worker.postMessage({ type: 'load', job, buffer, packed, scale, withSearch } satisfies WorkerRequest, [buffer]);
    });
    return { searchable, openEdges };
  }

  private setMesh(positions: Float32Array<ArrayBuffer>, topology: Topology, keepView: boolean) {
    this.clearMesh();
    this.positions = positions;
    this.topology = topology;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(topology.normals, 3));

    this.body = new Mesh(geometry, this.surface);
    this.body.castShadow = this.body.receiveShadow = true;
    this.body.renderOrder = 2;
    this.wire = new Mesh(geometry, this.wireMaterial);
    this.wire.visible = false;
    this.edge = typicalEdge(positions);
    this.veil = new Mesh(geometry, this.veilMaterial);
    this.veil.renderOrder = 1.9;
    this.root.add(this.veil, this.body, this.wire);

    if (topology.edgePositions.length) {
      this.lines = new LineSegments2(new LineSegmentsGeometry().setPositions(topology.edgePositions), this.lineMaterial);
      this.lines.renderOrder = 3;
      this.root.add(this.lines);
    }
    // Counting the surfaces crossed on the way to the cut tells solid from empty, which is where the hatching goes.
    for (const side of [BackSide, FrontSide] as const) {
      const operation = side === BackSide ? IncrementWrapStencilOp : DecrementWrapStencilOp;
      const material = new MeshBasicMaterial({
        side,
        depthWrite: false,
        depthTest: false,
        colorWrite: false,
        stencilWrite: true,
        stencilFunc: AlwaysStencilFunc,
        stencilFail: operation,
        stencilZFail: operation,
        stencilZPass: operation,
        clippingPlanes: this.clip,
      });
      const mesh = new Mesh(geometry, material);
      mesh.renderOrder = 1;
      mesh.visible = false;
      this.stencils.push(mesh);
      this.root.add(mesh);
    }
    this.placement = { ...this.placement, stretch: undefined };
    this.applyPlacement();
    this.applyLook();
    if (keepView) this.fit(false);
    else this.view('iso', false);
  }

  private clearMesh() {
    this.positions = this.topology = this.bounds = null;
    this.bvh = null;
    this.circles = null;
    this.body?.geometry.dispose();
    this.lines?.geometry.dispose();
    for (const mesh of this.stencils) (mesh.material as MeshBasicMaterial).dispose();
    this.stencils = [];
    this.root.clear();
    this.body = this.wire = this.veil = null;
    this.lines = null;
  }

  /** Puts the viewer into a page. */
  attach(host: HTMLElement, events: ViewerEvents) {
    this.host = host;
    this.events = events;
    this.covered = { left: 0, right: 0, top: 0, bottom: 0 };
    this.fitted = true;
    host.append(this.canvas, this.overlayCanvas);
    this.resize.observe(host);
    this.fitCanvas();
  }

  /** Takes it out again and lets go of the model, ready for the next one. */
  detach() {
    this.stopMotion();
    cancelAnimationFrame(this.aimed);
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.press) clearTimeout(this.press.timer);
    this.press = null;
    this.controls.enabled = true;
    this.events = {};
    this.job++;
    if (this.working) this.startWorker();
    this.waiting.clear();
    this.tool = null;
    this.points = [];
    this.hover = null;
    this.loupe = null;
    this.setGuest(null);
    this.setRings(false);
    this.setDragging(null);
    this.measurements = [];
    this.selected = null;
    this.section = null;
    if (this.standIn) this.scene.remove(this.standIn.group);
    this.standIn = this.before = null;
    this.root.visible = true;
    this.clearMesh();
    this.applySection();
    this.resize.disconnect();
    this.host = document.createElement('div');
    this.host.append(this.canvas, this.overlayCanvas);
  }

  /** Has the graphics card prepare everything a first model will need. */
  warm(look: LookSettings) {
    const positions = new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    this.look = look;
    this.setMesh(positions, buildTopology(positions), false);
    this.renderer.compile(this.scene, this.camera);
  }

  // --- State from the interface ------------------------------------------------

  setPlacement(next: Placement) {
    // While it is held by its rings, the model is ahead of what the page knows.
    if (this.grip && this.rings) return;
    const before = this.placement;
    this.placement = next;
    const turned = before.orientation.some((v, i) => v !== next.orientation[i]);
    if (before.units !== next.units) {
      this.applyPlacement();
      if (this.bounds) this.view('iso', false);
    } else if (turned) {
      this.applyPlacement();
      this.reframe();
    } else if (before.stretch?.join() !== next.stretch?.join()) {
      this.applyPlacement();
      if (this.bounds) this.fit(false);
    }
    this.applyLook();
  }

  setLook(look: LookSettings, unit: DisplayUnit, layerHeight: number) {
    this.look = look;
    this.unit = unit;
    this.layerHeight = layerHeight;
    if (look.perspective !== (this.camera === this.perspective)) this.swapCamera(look.perspective);
    this.applyLook();
  }

  setMeasurements(list: Measurement[], selected: string | null) {
    this.measurements = list;
    this.selected = selected;
    this.invalidate();
  }

  setTool(tool: Tool | null) {
    if (tool === this.tool) return;
    this.tool = tool;
    this.canvas.style.cursor = tool ? 'crosshair' : '';
    this.clearDraft();
  }

  clearDraft() {
    this.points = [];
    this.hover = null;
    this.loupe = null;
    this.report();
    this.invalidate();
  }

  /** Takes back the last point. Returns false when there was none. */
  undoPoint() {
    if (!this.points.length) return false;
    this.points.pop();
    this.report();
    this.invalidate();
    return true;
  }

  setSection(section: Section | null) {
    this.section = section;
    this.applySection();
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }

  /** Pixels along each edge that buttons sit on; the model is centred in what is left. */
  setCovered(edges: { left: number; right: number; top: number; bottom: number }) {
    this.covered = edges;
    this.fitCanvas();
  }

  private applyPlacement() {
    const { root, positions, topology } = this;
    if (!positions || !topology) return;
    root.quaternion.fromArray(this.placement.orientation);
    root.scale.setScalar(this.mm);
    if (this.placement.stretch) root.scale.multiply(new Vector3(...this.placement.stretch));
    root.position.set(0, 0, 0);
    root.updateMatrixWorld(true);
    const min = new Vector3(Infinity, Infinity, Infinity), max = min.clone().negate();
    const p = new Vector3();
    for (let v = 0; v < topology.vertexCorner.length; v++) {
      p.fromArray(positions, topology.vertexCorner[v] * 3).applyMatrix4(root.matrixWorld);
      min.min(p);
      max.max(p);
    }
    // Centre it on the plate, standing on z = 0.
    root.position.set(-(min.x + max.x) / 2, -(min.y + max.y) / 2, -min.z);
    root.updateMatrixWorld(true);
    min.add(root.position);
    max.add(root.position);
    this.bounds = { min, max };
    this.uniforms.uBed.value = Math.max((max.z - min.z) * 1e-3, 1e-6);
    this.setLights();
    this.applySection();
    this.placeRings();
  }

  /** Shows rings around the model for turning it by hand. */
  setRings(on: boolean) {
    if (on === (this.rings !== null)) return;
    if (!on) {
      this.setDragging(null);
      this.rings!.dispose();
      this.rings = null;
      return;
    }
    this.rings = new Handles(RING_COLORS.map((color, axis) => ({ kind: 'ring', axis: axis as Grip['axis'], color })));
    const { root } = this;
    const middle = new Vector3(), centre = new Vector3(), start = new Quaternion();
    this.setDragging({
      handles: this.rings,
      step: 5,
      onGrab: () => {
        const { min, max } = this.bounds!;
        centre.copy(min).add(max).multiplyScalar(0.5);
        middle.copy(root.worldToLocal(centre.clone()));
        start.copy(root.quaternion);
      },
      onDrag: (_, turn) => {
        root.quaternion.copy(turn).multiply(start).normalize();
        root.position.set(0, 0, 0);
        root.updateMatrixWorld(true);
        root.position.copy(centre).sub(root.localToWorld(middle.clone()));
        root.updateMatrixWorld(true);
        this.events.onTurn?.(root.quaternion.toArray() as Placement['orientation'], false);
        this.refresh();
      },
      // Puts it back on the plate.
      onDrop: () => {
        const orientation = root.quaternion.toArray() as Placement['orientation'];
        this.setPlacement({ ...this.placement, orientation });
        this.events.onTurn?.(orientation, true);
      },
    });
    this.placeRings();
  }

  private placeRings() {
    if (!this.rings || !this.bounds) return;
    const { min, max } = this.bounds;
    this.rings.place(min.clone().add(max).multiplyScalar(0.5), new Quaternion(), Math.max(...max.clone().sub(min).toArray()) * 0.54);
    this.invalidate();
  }

  setDragging(dragging: Dragging | null) {
    if (this.dragging) this.scene.remove(this.dragging.handles.group);
    this.dragging = dragging;
    this.grip = null;
    this.controls.enabled = true;
    if (dragging) this.scene.add(dragging.handles.group);
    this.invalidate();
  }

  /** What there is to look at: the model, or what stands in for it. */
  private get framed() {
    return this.standIn?.bounds ?? this.bounds;
  }

  private setLights() {
    const { min, max } = this.framed!;
    this.radius = Math.max(max.distanceTo(min) / 2, 1e-6);
    const r = this.radius;
    const center = min.clone().add(max).multiplyScalar(0.5);
    this.keyLight.position.copy(center).add(new Vector3(-0.55, -0.75, 1.5).multiplyScalar(r * 3));
    this.keyLight.target.position.copy(center);
    this.fillLight.position.set(r * 3, r * 2, r);
    const s = this.keyLight.shadow.camera;
    s.left = s.bottom = -r * 1.5;
    s.right = s.top = r * 1.5;
    s.near = r * 0.5;
    s.far = r * 9;
    s.updateProjectionMatrix();
    this.keyLight.shadow.normalBias = r * 0.004;
  }

  /** Puts something in the place of the model, or with null brings the model back. */
  setStandIn(next: StandIn | null, fit = true) {
    if (this.standIn) this.scene.remove(this.standIn.group);
    this.standIn = next;
    this.root.visible = !next;
    if (next) this.scene.add(next.group);
    if (this.bounds) {
      this.setLights();
      this.applySection();
      if (fit) {
        const angle = (this.before ??= this.direction).clone();
        if (next?.low) angle.setZ(Math.min(angle.z, 0.3 * Math.hypot(angle.x, angle.y) || 0.3));
        this.flyTo(angle.normalize(), false);
        if (!next) this.before = null;
      }
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }

  /** What is shown has another size now. The view follows, unless it was moved by hand. */
  reframe() {
    if (!this.bounds) return;
    this.setLights();
    if (this.fitted) this.flyTo(this.direction, true);
    this.refresh();
  }

  /** Draws again after something in the stand-in has moved. */
  refresh() {
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }

  setGuest(guest: Guest | null) {
    if (this.guest?.group) this.scene.remove(this.guest.group);
    if (guest?.group) this.scene.add(guest.group);
    this.guest = guest;
    this.drawing(guest?.draws === true);
    this.canvas.style.cursor = guest ? guest.cursor : this.tool ? 'crosshair' : '';
    this.invalidate();
  }

  /** Chooses what one finger or the left button does: draw a line, or turn the model. */
  private drawing(draws: boolean) {
    const always = this.guest?.draws === true;
    this.controls.mouseButtons = { LEFT: draws ? null : MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: always ? MOUSE.ROTATE : MOUSE.PAN };
    this.controls.touches = { ONE: draws ? null : TOUCH.ROTATE, TWO: always ? TOUCH.DOLLY_ROTATE : TOUCH.DOLLY_PAN };
  }

  /** Comes before the camera hears of it. */
  private onStart = (event: PointerEvent) => {
    if (this.press || !this.guest?.draws || !this.guest.starts) return;
    const at = this.at(event);
    this.begins = this.guest.starts(at) || this.gripAt(at, event) !== null;
    this.drawing(this.begins);
  };
  /** Whether the line that is being drawn started where it can. */
  private begins = true;

  /** The first thing a line of sight meets, above the plate. */
  meet(ray: Ray): Vec3 | null {
    const hit = this.surfaceOn(ray);
    return hit && tuple(this.root.localToWorld(hit.point));
  }

  /** The place on the model at a point of the picture, above the plate. */
  touch({ x, y }: Point): Vec3 | null {
    return this.meet(this.rayAt(x, y));
  }

  /** Where a point on the model is in the picture, or null when something is in front of it. `offset` is how far it was moved from its place. */
  spot(point: Vec3, offset: Vec3 = [0, 0, 0]): Point | null {
    const moved = new Vector3(...point).add(new Vector3(...offset)), at = this.project(tuple(moved));
    if (!at) return null;
    const ray = this.rayAt(at.x, at.y);
    ray.origin.sub(new Vector3(...offset));
    const hit = this.meet(ray);
    return !hit || new Vector3(...hit).sub(new Vector3(...point)).dot(ray.direction) > -this.radius * 0.012 ? at : null;
  }

  /** Where a point above the plate is in the picture, or null when it is behind the camera. */
  project(point: Vec3): Point | null {
    const v = new Vector3(...point).applyMatrix4(this.camera.matrixWorldInverse);
    if (this.camera === this.perspective && v.z > -this.camera.near) return null;
    v.applyMatrix4(this.camera.projectionMatrix);
    // The picture is shifted to keep clear of the buttons, and so is the projection.
    return { x: ((v.x + 1) / 2) * this.host.clientWidth, y: ((1 - v.y) / 2) * this.host.clientHeight };
  }

  /** The line of sight through a point of the picture. Without perspective they are all parallel. */
  sightAt({ x, y }: Point): { from: Vec3; way: Vec3; eye: boolean } {
    const eye = this.camera === this.perspective;
    const { origin, direction } = this.rayAt(x, y);
    return { from: tuple(eye ? this.camera.position : origin), way: tuple(direction), eye };
  }

  get clipping() {
    return this.clip;
  }
  get geometry() {
    return this.body?.geometry ?? null;
  }

  /** The model as it lies on the plate, for working on it elsewhere. Nothing here may be changed. */
  shape() {
    const { positions, topology, bounds } = this;
    if (!positions || !topology || !bounds) return null;
    const { corner, vertexCorner } = topology;
    return { positions, corner, vertexCorner, matrix: this.root.matrixWorld.toArray(), size: bounds.max.clone().sub(bounds.min) };
  }

  private applyLook() {
    const { look, surface, placement } = this;
    if (!look) return;
    const { dark, from, to } = this.background;
    this.host.style.background = `linear-gradient(${from}, ${to})`;
    const finish = choose(FINISHES, look.finish);
    const light = choose(LIGHTS, look.light);
    const display = look.display;
    const see = display === 'xray';

    surface.color.set(placement.color);
    surface.roughness = finish.roughness;
    surface.metalness = display === 'overhang' ? 0 : finish.metalness;
    surface.clearcoat = finish.clearcoat;
    surface.clearcoatRoughness = 0.08;
    const opacity = see ? 0.2 : display === 'overhang' ? 1 : finish.opacity;
    surface.opacity = opacity;
    surface.transparent = opacity < 1;
    surface.depthWrite = !see;
    surface.side = see || this.section ? DoubleSide : FrontSide;
    surface.flatShading = !look.smooth;
    surface.needsUpdate = true;
    this.uniforms.uOverhang.value = display === 'overhang' ? 1 : 0;
    this.layered = finish.layers && display !== 'overhang';

    const color = new Color(placement.color);
    const bright = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
    const lightLines = see ? dark : bright < 0.03 && display !== 'overhang';
    this.lineMaterial.color.set(lightLines ? '#ffffff' : '#0c221e');
    this.lineMaterial.opacity = lightLines ? 0.5 : 0.72;
    this.wireMaterial.color.set(display === 'mesh' ? (bright < 0.03 ? '#ffffff' : '#0c221e') : dark ? '#d5ebe4' : '#14594d');

    if (this.body && this.wire && this.veil) {
      this.veil.visible = display !== 'wire' && !see && opacity < 1;
      this.body.visible = display !== 'wire';
      this.body.castShadow = !see;
      this.wire.visible = display === 'wire' || display === 'mesh';
      if (this.lines) this.lines.visible = display === 'edges' || see || display === 'overhang';
    }
    this.scene.environmentIntensity = light.environment;
    this.keyLight.intensity = light.key;
    this.fillLight.intensity = light.fill;
    this.plate.lines = look.plate;
    this.plate.shadow = look.shadow && !see && display !== 'wire' ? light.shadow * (dark ? 1.6 : 1) : 0;
    this.keyLight.castShadow = look.shadow;
    if (this.bounds) {
      const size = this.bounds.max.clone().sub(this.bounds.min);
      const fine = this.renderer.capabilities.maxTextureSize >= 8192 && !matchMedia('(pointer: coarse)').matches;
      this.plate.draw(size.x, size.y, size.z, { dark, unit: this.unit === 'in' ? 25.4 : 1, fine });
    }
    const cap = this.cap.material;
    if (cap.userData.color !== placement.color) {
      cap.map?.dispose();
      cap.map = hatchTexture(placement.color);
      cap.userData.color = placement.color;
      cap.needsUpdate = true;
    }
    this.applySection();
    this.renderer.shadowMap.needsUpdate = true;
    this.invalidate();
  }

  private applySection() {
    const { section, bounds, cap, cut, clip } = this;
    const display = this.look?.display;
    const on = section !== null && bounds !== null;
    const changed = on !== clip.length > 0;
    clip.length = 0;
    const filled = on && display !== 'wire' && display !== 'xray' && !this.standIn;
    cap.visible = filled;
    for (const mesh of this.stencils) mesh.visible = filled;
    if (on) {
      const { axis, flip } = section;
      const lo = bounds.min[axis], hi = bounds.max[axis];
      // Stops just short of both ends, where cutting exactly on a face would flicker.
      const at = lo + (hi - lo) * Math.min(0.9995, Math.max(0.0005, section.at));
      cut.normal.set(0, 0, 0)[axis] = flip ? 1 : -1;
      cut.constant = flip ? -at : at;
      clip.push(cut);
      const span = this.radius * 2.5;
      cap.position.copy(bounds.min).add(bounds.max).multiplyScalar(0.5);
      cap.position[axis] = at;
      cap.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), cut.normal);
      cap.scale.set(span, span, 1);
      cap.material.map?.repeat.set(34, 34);
    }
    if (changed) {
      this.surface.side = on || display === 'xray' ? DoubleSide : FrontSide;
      for (const material of [this.surface, this.veilMaterial, this.lineMaterial, this.wireMaterial]) material.needsUpdate = true;
    }
  }

  // --- Camera ------------------------------------------------------------------

  view(name: ViewName, animate = true) {
    if (this.framed) this.flyTo(new Vector3(...VIEW_DIRECTIONS[name]).normalize(), animate);
  }

  /** Keeps the angle and brings the whole model back into view. */
  fit(animate = true) {
    if (this.framed) this.flyTo(this.direction, animate);
  }

  private get direction() {
    return this.camera.position.clone().sub(this.controls.target).normalize();
  }

  /** How far a perspective camera would stand to see the same height of scene. */
  private get viewDistance() {
    if (this.camera === this.perspective) return this.camera.position.distanceTo(this.controls.target);
    return 1 / (2 * TAN * this.orthographic.zoom);
  }

  private flyTo(direction: Vector3, animate: boolean) {
    const { min, max } = this.framed!;
    const target = min.clone().add(max).multiplyScalar(0.5);
    const distance = this.framing(direction, target);
    this.stopMotion();
    this.fitted = true;
    if (!animate || reducedMotion()) return this.place(direction, target, distance);
    const from = { direction: this.direction, target: this.controls.target.clone(), distance: this.viewDistance };
    const turn = new Quaternion().setFromUnitVectors(from.direction, direction);
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / 380));
      const k = 1 - (1 - t) ** 3;
      const d = t === 1 ? direction : from.direction.clone().applyQuaternion(new Quaternion().slerp(turn, k));
      this.place(d, from.target.clone().lerp(target, k), from.distance + (distance - from.distance) * k);
      this.motion = t < 1 ? requestAnimationFrame(step) : 0;
    };
    this.motion = requestAnimationFrame(step);
  }

  private stopMotion = () => {
    cancelAnimationFrame(this.motion);
    this.motion = 0;
  };

  private place(direction: Vector3, target: Vector3, distance: number) {
    const { camera, controls } = this;
    controls.target.copy(target);
    controls.minDistance = this.radius * 0.05;
    controls.maxDistance = this.radius * 30;
    controls.minZoom = 1 / (2 * TAN * controls.maxDistance);
    controls.maxZoom = 1 / (2 * TAN * controls.minDistance);
    if (camera === this.perspective) camera.position.copy(target).addScaledVector(direction, distance);
    else {
      this.orthographic.zoom = 1 / (2 * TAN * distance);
      camera.position.copy(target).addScaledVector(direction, this.radius * 12);
      camera.updateProjectionMatrix();
    }
    controls.update();
    this.invalidate();
  }

  /** Distance at which every corner of the model, plus room for its dimensions, fits the window. */
  private framing(direction: Vector3, target: Vector3) {
    const { min, max } = this.framed!;
    const up = Math.abs(direction.z) > 0.9999 ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
    const inverse = new Matrix4().lookAt(direction, new Vector3(), up).invert();
    const { clientWidth: w, clientHeight: h } = this.host;
    const margin = this.look?.dims ? 1.2 : 1.1;
    const { left, right, top, bottom } = this.covered;
    const tall = TAN * Math.max(0.4, 1 - (top + bottom) / h);
    const broad = (TAN * Math.max(0.4, 1 - (left + right) / w) * w) / Math.max(h, 1);
    let distance = 0;
    for (let i = 0; i < 8; i++) {
      const corner = new Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).sub(target).applyMatrix4(inverse);
      const towards = this.camera === this.perspective ? corner.z : 0;
      distance = Math.max(distance, towards + (Math.abs(corner.y) * margin) / tall, towards + (Math.abs(corner.x) * margin) / broad);
    }
    return Math.max(distance, this.radius * 0.2);
  }

  private swapCamera(perspective: boolean) {
    const { controls, direction } = this;
    const distance = this.viewDistance;
    controls.object = perspective ? this.perspective : this.orthographic;
    this.place(direction, controls.target.clone(), distance);
  }

  private fitCanvas() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h || this.disposed) return;
    const before = this.perspective.aspect;
    this.renderer.setSize(w, h, false);
    const ratio = this.renderer.getPixelRatio();
    this.overlayCanvas.width = Math.round(w * ratio);
    this.overlayCanvas.height = Math.round(h * ratio);
    this.setAspect(w / h);
    // Opening a panel changes the shape of the window; keep the model filling it by the same amount.
    const { framed } = this;
    if (framed && this.fitted && !this.motion) {
      const center = framed.min.clone().add(framed.max).multiplyScalar(0.5);
      this.place(this.direction, center, this.framing(this.direction, center));
    } else if (framed && !this.motion) {
      const room = (aspect: number) => Math.min(aspect, 1.25);
      this.place(this.direction, this.controls.target.clone(), (this.viewDistance * room(before)) / room(w / h));
    }
    this.render();
  }

  private get shift() {
    const { left, right, top, bottom } = this.covered;
    return { x: (right - left) / 2, y: (bottom - top) / 2 };
  }

  /** Slides the picture so that the middle of the view is the middle of the uncovered part. */
  private centre() {
    const { clientWidth: w, clientHeight: h } = this.host;
    const { x, y } = this.shift;
    for (const camera of [this.perspective, this.orthographic]) camera.setViewOffset(w, h, x, y, w, h);
  }

  private setAspect(aspect: number) {
    this.perspective.aspect = aspect;
    this.perspective.updateProjectionMatrix();
    Object.assign(this.orthographic, { left: -aspect / 2, right: aspect / 2, top: 0.5, bottom: -0.5 });
    this.orthographic.updateProjectionMatrix();
    this.centre();
  }

  // --- Drawing -------------------------------------------------------------------

  invalidate = () => {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.controls.update();
      this.render();
    });
  };

  private prepareCamera() {
    const { camera, controls } = this;
    const reach = Math.max(this.radius, this.plate.reach);
    if (camera === this.perspective) {
      const distance = camera.position.distanceTo(controls.target);
      camera.near = Math.max((distance - reach * 1.5) * 0.9, distance * 0.004);
      camera.far = distance + reach * 6;
    } else {
      camera.near = -reach * 6;
      camera.far = this.radius * 12 + reach * 6;
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    // Layer lines are true to size up close; from further away they are drawn coarser so they stay visible.
    const pixel = (2 * TAN * this.viewDistance) / Math.max(this.host.clientHeight, 1);
    this.dragging?.handles.fit(pixel);
    const strength = Math.min(1, Math.max(0.12, (this.edge * this.mm) / pixel / 14));
    this.wireMaterial.opacity = strength * (this.look?.display === 'mesh' ? 0.6 : 0.9);
    this.guest?.before?.(strength, pixel);
    this.uniforms.uLayer.value = this.layered ? Math.max(this.layerHeight, pixel * 4.5) : 0;
    // Seen from below, the plate would hide the part.
    const above = camera === this.perspective ? camera.position.z > 0 : this.direction.z > -0.001;
    this.plate.visible = above && this.standIn?.plate !== false;
  }

  private render() {
    if (this.disposed) return;
    this.prepareCamera();
    const ratio = this.renderer.getPixelRatio();
    const ctx = this.overlayCanvas.getContext('2d')!;
    const { clientWidth: w, clientHeight: h } = this.host;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const magnified = this.loupe ? this.renderLoupe(this.loupe, w, h) : null;
    this.renderer.render(this.scene, this.camera);
    this.drawOverlay(ctx, w, h, true);
    this.guest?.paint(ctx);
    if (magnified && this.loupe) this.drawLoupe(ctx, magnified, this.loupe, w, h);
  }

  private drawOverlay(ctx: CanvasRenderingContext2D, width: number, height: number, withDraft: boolean) {
    // Its size on the plate is not known while it is being turned.
    if (!this.bounds || !this.look || this.standIn || (this.grip && this.rings)) return null;
    const active = withDraft && this.tool !== null && (this.points.length > 0 || this.hover !== null);
    const overlay = new Overlay(ctx, {
      camera: this.camera,
      width,
      height,
      dark: this.background.dark,
      unit: this.unit,
      mm: this.mm,
      toWorld: (p) => this.root.localToWorld(p.clone()),
      bounds: this.bounds,
      dims: this.look.dims,
      // Their values belong to the saved size, so they wait while another one is being tried.
      measurements: this.placement.stretch ? [] : this.measurements,
      selected: this.selected,
      draft: active
        ? {
            points: this.points.map((p) => p.point),
            preview: this.preview(),
            snap: this.hover ? { at: this.hover.point, kind: this.hover.kind } : null,
          }
        : null,
    });
    overlay.draw();
    return overlay.seen;
  }

  /** Draws the patch under the finger enlarged into a corner of the canvas, and copies it out. */
  private renderLoupe(at: { x: number; y: number }, w: number, h: number) {
    const { size, zoom } = LOUPE;
    const { renderer, camera } = this;
    const part = size / zoom;
    const { x, y } = this.shift;
    camera.setViewOffset(w, h, x + at.x - part / 2, y + at.y - part / 2, part, part);
    renderer.setViewport(0, 0, size, size);
    renderer.setScissor(0, 0, size, size);
    renderer.setScissorTest(true);
    renderer.render(this.scene, camera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
    this.centre();
    const px = Math.round(size * renderer.getPixelRatio());
    const copy = document.createElement('canvas');
    copy.width = copy.height = px;
    copy.getContext('2d')!.drawImage(this.canvas, 0, this.canvas.height - px, px, px, 0, 0, px, px);
    return copy;
  }

  private drawLoupe(ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, at: { x: number; y: number }, w: number, h: number) {
    const { size, zoom, gap } = LOUPE;
    const r = size / 2;
    // Above the finger; near the top, where the hint sits, beside it instead. Never below, under the hand.
    const top = r + 64;
    let x = at.x;
    const y = Math.min(Math.max(at.y - gap - r, top), h - r - 6);
    if (at.y - y < r + gap * 0.6) x += (at.x < w / 2 ? 1 : -1) * (r + gap);
    x = Math.min(Math.max(x, r + 6), w - r - 6);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = this.background.to;
    ctx.fillRect(x - r, y - r, size, size);
    ctx.drawImage(image, x - r, y - r, size, size);
    const mark = { x, y };
    if (this.hover) {
      const p = this.toScreen(this.hover.point);
      mark.x += (p.x - at.x) * zoom;
      mark.y += (p.y - at.y) * zoom;
    }
    ctx.strokeStyle = this.background.dark ? '#ff6fa8' : '#c8195f';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(mark.x - 14, mark.y);
    ctx.lineTo(mark.x + 14, mark.y);
    ctx.moveTo(mark.x, mark.y - 14);
    ctx.lineTo(mark.x, mark.y + 14);
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(12,34,30,0.4)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  /** Draws the current view into an image, at any size. */
  /** The whole view as it is, for the small pictures in the library. */
  thumbnail(scale: number, type: string): Promise<Blob> {
    const { clientWidth: w, clientHeight: h } = this.host;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    this.shoot({ x: 0, y: 0, w, h }, { x: 0, y: 0 }, scale, () => canvas.getContext('2d')!.drawImage(this.canvas, 0, 0, canvas.width, canvas.height));
    return toFile(canvas, type);
  }

  /**
   * The model the way it is positioned, cut to what there is to see plus a little room, with the
   * longest side as many pixels as asked for.
   */
  async picture({ longest, transparent, overlay }: { longest: number; transparent: boolean; overlay: boolean }): Promise<Blob> {
    const crop = this.subject(overlay);
    // Square pictures have many more pixels than wide ones, and every one of them is smoothed several times over.
    const scale = Math.min(
      Math.min(longest, this.renderer.capabilities.maxTextureSize) / Math.max(crop.w, crop.h),
      Math.sqrt((longest * longest * 0.8) / (crop.w * crop.h)),
    );
    const width = Math.round(crop.w * scale), height = Math.round(crop.h * scale);
    const layer = document.createElement('canvas');
    layer.width = width;
    layer.height = height;
    const ctx = layer.getContext('2d');
    if (!ctx) throw new Error('This picture is too large for this device.');
    this.shoot(crop, this.shift, scale, () => {
      if (!transparent) {
        const gradient = ctx.createLinearGradient(0, 0, 0, height);
        gradient.addColorStop(0, this.background.from);
        gradient.addColorStop(1, this.background.to);
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(this.canvas, 0, 0, width, height);
      if (overlay) {
        ctx.scale(scale, scale);
        this.drawOverlay(ctx, crop.w, crop.h, false);
      }
    });
    return finishPicture(width, height, 'image/png', (out) => out.drawImage(layer, 0, 0));
  }

  /** Draws one part of the view at another size, hands it over, and puts everything back. */
  private shoot(part: { x: number; y: number; w: number; h: number }, shift: Point, scale: number, use: () => void) {
    const { clientWidth: w, clientHeight: h } = this.host;
    const ratio = this.renderer.getPixelRatio();
    this.renderer.setPixelRatio(scale);
    this.renderer.setSize(part.w, part.h, false);
    this.camera.setViewOffset(w, h, shift.x + part.x, shift.y + part.y, part.w, part.h);
    this.prepareCamera();
    this.renderer.shadowMap.needsUpdate = true;
    // Handles and lines to click on are not part of the picture.
    const tools = [this.dragging?.handles.group, this.guest?.group].filter((g) => g?.visible);
    for (const group of tools) group!.visible = false;
    this.renderer.render(this.scene, this.camera);
    for (const group of tools) group!.visible = true;
    use();
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.centre();
    this.render();
  }

  /** The part of the view that the model and its labels take up, with room around it where the view goes on. */
  private subject(overlay: boolean) {
    const { clientWidth: w, clientHeight: h } = this.host;
    const box = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    const add = (l: number, t: number, r = l, b = t) => {
      box.l = Math.min(box.l, l);
      box.t = Math.min(box.t, t);
      box.r = Math.max(box.r, r);
      box.b = Math.max(box.b, b);
    };
    this.prepareCamera();
    if (overlay) {
      const canvas = document.createElement('canvas');
      const seen = this.drawOverlay(canvas.getContext('2d')!, w, h, false);
      if (seen && seen.r > seen.l) add(seen.l, seen.t, seen.r, seen.b);
    }
    // Every corner that a cut leaves over, and the points where it goes through the faces.
    const { positions, root, camera } = this, cut = this.clip[0];
    const m = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(root.matrixWorld).elements;
    const spot = (x: number, y: number, z: number) => {
      const k = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (k <= 0) return;
      add(((m[0] * x + m[4] * y + m[8] * z + m[12]) / k + 1) * 0.5 * w, (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / k) * 0.5 * h);
    };
    if (this.standIn) {
      const { min, max } = this.standIn.bounds;
      m.splice(0, 16, ...new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements);
      for (let i = 0; i < 8; i++) spot(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z);
    } else if (positions) {
      const e = root.matrixWorld.elements;
      const keep = (i: number) => {
        if (!cut) return 1;
        const x = positions[i], y = positions[i + 1], z = positions[i + 2], n = cut.normal;
        return n.x * (e[0] * x + e[4] * y + e[8] * z + e[12]) + n.y * (e[1] * x + e[5] * y + e[9] * z + e[13]) + n.z * (e[2] * x + e[6] * y + e[10] * z + e[14]) + cut.constant;
      };
      for (let t = 0; t < positions.length; t += 9) {
        for (let c = 0; c < 3; c++) {
          const i = t + c * 3, a = keep(i);
          if (a >= 0) spot(positions[i], positions[i + 1], positions[i + 2]);
          if (!cut) continue;
          const j = t + ((c + 1) % 3) * 3, b = keep(j);
          if (a < 0 === b < 0) continue;
          const k = a / (a - b);
          spot(positions[i] + (positions[j] - positions[i]) * k, positions[i + 1] + (positions[j + 1] - positions[i + 1]) * k, positions[i + 2] + (positions[j + 2] - positions[i + 2]) * k);
        }
      }
    }
    return cropTo(box, w, h);
  }

  // --- For other renderers ------------------------------------------------------------

  /** The shape itself, once `searchable` has settled. Everything is shared, so nothing may be changed. */
  solid() {
    const { positions, topology, bvh, placement } = this;
    if (!positions || !topology || !bvh) return null;
    let volume = 0;
    for (let i = 0; i < positions.length; i += 9) {
      const bx = positions[i + 3], by = positions[i + 4], bz = positions[i + 5];
      const cx = positions[i + 6], cy = positions[i + 7], cz = positions[i + 8];
      volume += positions[i] * (by * cz - bz * cy) - positions[i + 1] * (bx * cz - bz * cx) + positions[i + 2] * (bx * cy - by * cx);
    }
    return { positions, normals: topology.normals, bvh, inverted: volume < 0, orientation: placement.orientation, mm: this.mm };
  }

  /** From where the model is being looked at, as a turn of the model in front of a camera that faces +y. */
  facing() {
    const d = this.direction, usual = new Vector3(...VIEW_DIRECTIONS.iso).normalize();
    return {
      yaw: -90 - (Math.atan2(d.y, d.x) * 180) / Math.PI,
      pitch: (Math.asin(Math.min(1, Math.max(-1, d.z))) * 180) / Math.PI,
      usual: d.distanceTo(usual) < 0.01,
    };
  }

  // --- Estimating ------------------------------------------------------------------

  /** Points through the solid in its current position, used to work out material. */
  samples(): Promise<Samples> {
    if (!this.worker || !this.bounds) return Promise.reject(new Error('No model is loaded.'));
    const key = [...this.placement.orientation, this.placement.units].join();
    const running = this.waiting.get(key);
    if (running) return running.promise;
    let resolve!: (s: Samples) => void, reject!: (e: Error) => void;
    const promise = new Promise<Samples>((a, b) => {
      resolve = a;
      reject = b;
    });
    this.waiting.set(key, { resolve, reject, promise });
    const back = new Quaternion().fromArray(this.placement.orientation).invert();
    const axis = (x: number, y: number, z: number) => tuple(new Vector3(x, y, z).applyQuaternion(back));
    // The same box, but around the file's centre and in file units, which is how the worker sees the model.
    const at = (v: Vector3) => tuple(v.clone().sub(this.root.position).divideScalar(this.mm));
    this.worker.postMessage({
      type: 'sample',
      job: this.job,
      key,
      axes: { x: axis(1, 0, 0), y: axis(0, 1, 0), z: axis(0, 0, 1) },
      bounds: { min: at(this.bounds.min), max: at(this.bounds.max) },
      // No printed wall is thicker than this, so there is no need to look further.
      reach: 25 / this.mm,
    } satisfies WorkerRequest);
    return promise;
  }

  // --- Picking ---------------------------------------------------------------------

  private toScreen(local: Vector3) {
    const v = this.root.localToWorld(local.clone()).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.host.clientWidth, y: ((1 - v.y) / 2) * this.host.clientHeight };
  }

  private rayAt(x: number, y: number): Ray {
    const nx = (x / this.host.clientWidth) * 2 - 1, ny = 1 - (y / this.host.clientHeight) * 2;
    const near = new Vector3(nx, ny, -1).unproject(this.camera);
    const far = new Vector3(nx, ny, 1).unproject(this.camera);
    return new Ray(near, far.sub(near).normalize());
  }

  /** First visible surface under a screen point, in file coordinates. */
  private surfaceAt = (x: number, y: number) => this.surfaceOn(this.rayAt(x, y));

  private surfaceOn(world: Ray): { point: Vector3; normal: Vector3; face: number } | null {
    if (!this.bvh) return null;
    const inverse = this.root.matrixWorld.clone().invert();
    const ray = new Ray(world.origin.clone().applyMatrix4(inverse), world.direction.clone().transformDirection(inverse));
    let hit: Intersection | null;
    if (!this.clip.length) hit = this.bvh.raycastFirst(ray, DoubleSide);
    else {
      const visible = (h: Intersection) => this.cut.distanceToPoint(this.root.localToWorld(h.point.clone())) >= 0;
      hit = this.bvh.raycast(ray, DoubleSide).sort((a, b) => a.distance - b.distance).find(visible) ?? null;
      // Arriving at the inside of a surface means the ray went in through the cut face.
      if (hit && this.cap.visible && hit.face!.normal.dot(ray.direction) > 0) {
        const point = world.intersectPlane(this.cut, new Vector3());
        if (point) return { point: point.applyMatrix4(inverse), normal: this.cut.normal.clone().negate().transformDirection(inverse), face: -1 };
      }
    }
    return hit ? { point: hit.point.clone(), normal: hit.face!.normal.clone(), face: hit.faceIndex! } : null;
  }

  private pickAt(x: number, y: number, reach: number): Pick | null {
    const snapping = this.tool === 'distance' || this.tool === 'angle' || this.tool === 'circle';
    const direct = this.surfaceAt(x, y);
    if (direct) return snapping ? this.snap(direct, x, y, reach) : { ...direct, kind: 'face', circle: null };
    if (!snapping) return null;
    // Just off the side of the model: look around for a corner or edge to hold on to.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const beside = this.surfaceAt(x + Math.cos(a) * reach * 0.7, y + Math.sin(a) * reach * 0.7);
      const found = beside && this.snap(beside, x, y, reach);
      if (found && found.kind !== 'face') return found;
    }
    return null;
  }

  private snap(hit: { point: Vector3; normal: Vector3; face: number }, x: number, y: number, reach: number): Pick {
    const { bvh, topology, camera } = this;
    const plain: Pick = { ...hit, kind: 'face', circle: null };
    if (!bvh || !topology || hit.face < 0) return plain;

    const world = this.root.localToWorld(hit.point.clone());
    const height =
      camera === this.perspective
        ? 2 * TAN * world.sub(camera.position).dot(new Vector3(0, 0, -1).applyQuaternion(camera.quaternion))
        : 1 / camera.zoom;
    const radius = ((height / this.host.clientHeight) * reach) / this.mm;
    const sphere = new Sphere(hit.point, radius * 1.6);

    type Found = { at: Vector3; away: number; edge: [number, number] };
    const best: Partial<Record<'vertex' | 'midpoint' | 'edge', Found>> = {};
    const offer = (kind: keyof typeof best, at: Vector3, limit: number, edge: [number, number]) => {
      const p = this.toScreen(at);
      const away = Math.hypot(p.x - x, p.y - y);
      if (away <= limit && away < (best[kind]?.away ?? Infinity)) best[kind] = { at: at.clone(), away, edge };
    };
    const along = new Vector3();
    bvh.shapecast({
      intersectsBounds: (box) => box.intersectsSphere(sphere),
      intersectsTriangle: (triangle, index) => {
        const flags = topology.edgeFlags[index];
        if (!flags) return;
        const corners = [triangle.a, triangle.b, triangle.c];
        for (let e = 0; e < 3; e++) {
          if (!(flags & (1 << e))) continue;
          const a = corners[e], b = corners[(e + 1) % 3];
          const ids: [number, number] = [topology.corner[index * 3 + e], topology.corner[index * 3 + ((e + 1) % 3)]];
          offer('vertex', a, reach, ids);
          offer('vertex', b, reach, ids);
          along.copy(b).sub(a);
          const size = along.length();
          if (size > radius * 4) offer('midpoint', a.clone().addScaledVector(along, 0.5), reach * 0.8, ids);
          const t = size > 0 ? Math.min(1, Math.max(0, hit.point.clone().sub(a).dot(along) / (size * size))) : 0;
          offer('edge', a.clone().addScaledVector(along, t), reach * 0.75, ids);
        }
      },
    });

    if (this.tool === 'circle' && this.points.length === 0) {
      const edges: [number, number][] = [];
      for (const found of [best.edge, best.vertex]) if (found) edges.push(found.edge);
      // Pointing at the wall of a hole counts too: its triangles touch the rim.
      for (let e = 0; e < 3; e++) {
        if (topology.edgeFlags[hit.face] & (1 << e)) edges.push([topology.corner[hit.face * 3 + e], topology.corner[hit.face * 3 + ((e + 1) % 3)]]);
      }
      this.circles ??= new CircleFinder(topology, this.positions!);
      for (const [a, b] of edges) {
        const circle = this.circles.find(a, b);
        if (!circle) continue;
        // On the wall of a hole or pin, show the circle at the height being pointed at, not at a hidden rim.
        const rise = hit.point.clone().sub(circle.center).dot(circle.normal);
        const fromAxis = hit.point.clone().addScaledVector(circle.normal, -rise).distanceTo(circle.center);
        if (Math.abs(fromAxis / circle.radius - 1) < 0.04 && Math.abs(hit.normal.dot(circle.normal)) < 0.05) {
          circle.center.addScaledVector(circle.normal, rise);
        }
        return {
          point: hit.point,
          normal: hit.normal,
          kind: 'round',
          circle: {
            id: '',
            kind: 'circle',
            center: tuple(circle.center),
            normal: tuple(circle.normal),
            radius: circle.radius,
            ...(circle.sweep < Math.PI * 1.98 ? { arc: true as const } : {}),
          },
        };
      }
    }
    for (const kind of ['vertex', 'midpoint', 'edge'] as const) {
      const found = best[kind];
      if (found) return { point: found.at, normal: hit.normal, kind, circle: null };
    }
    return plain;
  }

  /** The measurement that the points so far, plus the pointer, would make. */
  private preview(): Measurement | null {
    return this.build(this.hover ? [...this.points, this.hover] : this.points);
  }

  private build(picks: Pick[]): Measurement | null {
    const [a, b, c] = picks;
    if (!a) return null;
    switch (this.tool) {
      case 'distance': {
        if (!b || a.point.distanceToSquared(b.point) === 0) return null;
        const parallel = a.kind === 'face' && b.kind === 'face' && Math.abs(a.normal.dot(b.normal)) > 0.99995;
        const gap = parallel ? Math.abs(b.point.clone().sub(a.point).dot(a.normal)) : 0;
        return { id: newId(), kind: 'distance', points: [tuple(a.point), tuple(b.point)], ...(gap * this.mm > 0.005 ? { gap } : {}) };
      }
      case 'thickness': {
        if (!this.bvh) return null;
        const inward = a.normal.clone().negate();
        const start = a.point.clone().addScaledVector(inward, (this.radius / this.mm) * 1e-5);
        const through = this.bvh.raycastFirst(new Ray(start, inward), DoubleSide);
        return through ? { id: newId(), kind: 'thickness', points: [tuple(a.point), tuple(through.point)] } : null;
      }
      case 'angle': {
        if (!b || !c || !a.point.distanceTo(b.point) || !c.point.distanceTo(b.point)) return null;
        return { id: newId(), kind: 'angle', points: [tuple(a.point), tuple(b.point), tuple(c.point)] };
      }
      case 'circle': {
        if (a.circle && picks.length === 1) return { ...a.circle, id: newId() };
        if (!b || !c) return null;
        const circle = circleThrough(a.point, b.point, c.point);
        return circle && { id: newId(), kind: 'circle', center: tuple(circle.center), normal: tuple(circle.normal), radius: circle.radius };
      }
      default:
        return null;
    }
  }

  private commit(x: number, y: number, reach: number) {
    const pick = this.pickAt(x, y, reach);
    if (!pick) {
      this.events.onMiss?.();
      return;
    }
    if (this.tool === 'lay') {
      const down = pick.normal.clone().applyQuaternion(this.root.quaternion);
      const turn = new Quaternion().setFromUnitVectors(down, new Vector3(0, 0, -1)).multiply(this.root.quaternion).normalize();
      this.events.onLay?.(turn.toArray() as [number, number, number, number]);
      return;
    }
    this.points.push(pick);
    this.hover = null;
    const done = this.build(this.points);
    const needed = this.tool === 'thickness' ? 1 : this.tool === 'distance' ? 2 : 3;
    if (done) {
      this.points = [];
      this.events.onMeasure?.(done);
    } else if (this.points.length >= needed) {
      // The points coincide or line up, so they measure nothing: take the last one back.
      this.points.pop();
      this.events.onMiss?.();
    }
    this.report();
    this.invalidate();
  }

  private report() {
    this.events.onDraft?.({ step: this.points.length, preview: this.preview() });
  }

  // --- Pointer ---------------------------------------------------------------------

  private at(event: PointerEvent | MouseEvent) {
    const box = this.canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }
  private reachOf(event: PointerEvent) {
    return event.pointerType === 'mouse' ? 11 : 20;
  }

  private gripAt(at: Point, event: PointerEvent) {
    return this.dragging?.handles.over(at, event.pointerType === 'mouse' ? 9 : 24, (p) => this.project(tuple(p))) ?? null;
  }

  private drop() {
    if (!this.grip) return;
    this.grip = null;
    this.controls.enabled = true;
    this.dragging!.handles.release();
    this.dragging!.onDrop();
    this.refresh();
  }

  private onDown = (event: PointerEvent) => {
    if (this.grip) return;
    const grip = event.button === 0 && !this.press ? this.gripAt(this.at(event), event) : null;
    if (grip) {
      const { x, y } = this.at(event);
      this.stopMotion();
      this.press = { id: event.pointerId, x, y, moved: true, given: true, timer: 0 };
      this.controls.enabled = false;
      this.dragging!.onGrab();
      this.dragging!.handles.grab(grip, this.rayAt(x, y));
      this.grip = grip;
      this.invalidate();
      return;
    }
    if (this.press) {
      // A second finger means zooming, not picking.
      clearTimeout(this.press.timer);
      if (this.guest?.draws && this.press.moved && !this.press.given) this.guest.onLine(this.press, null, true);
      this.press.moved = true;
      this.press.given = true;
      this.endLoupe();
      return;
    }
    if (event.button !== 0) return;
    const { x, y } = this.at(event);
    const press = { id: event.pointerId, x, y, moved: false, given: this.guest?.starts !== undefined && !this.begins, timer: 0 };
    this.press = press;
    if (event.pointerType === 'mouse' || !this.tool) return;
    press.timer = window.setTimeout(() => {
      if (press.moved || this.press !== press) return;
      this.controls.enabled = false;
      navigator.vibrate?.(8);
      this.loupe = { x: press.x, y: press.y };
      this.aim(press.x, press.y, 20);
      this.invalidate();
    }, 240);
  };

  private onMove = (event: PointerEvent) => {
    const { x, y } = this.at(event);
    const { press } = this;
    if (this.grip) {
      if (press?.id !== event.pointerId) return;
      const { move, turn } = this.dragging!.handles.drag(this.rayAt(x, y), this.dragging!.step);
      this.dragging!.onDrag(move, turn);
      return;
    }
    if (press && press.id === event.pointerId) {
      if (this.loupe) {
        this.loupe = { x, y };
        this.aim(x, y, this.reachOf(event));
      } else if (Math.hypot(x - press.x, y - press.y) > (event.pointerType === 'mouse' ? 4 : 10)) {
        press.moved = true;
        clearTimeout(press.timer);
      }
      if (this.guest?.draws && press.moved && !press.given) this.guest.onLine(press, { x, y }, false);
      return;
    }
    if (this.dragging && event.pointerType === 'mouse' && !event.buttons) {
      const over = this.gripAt({ x, y }, event);
      if (this.dragging.handles.light(over)) this.invalidate();
      this.canvas.style.cursor = over ? 'grab' : (this.guest?.cursor ?? '');
      if (over) return;
    }
    if (this.guest) {
      if (event.pointerType === 'mouse' && !event.buttons) this.guest.onHover({ x, y });
      return;
    }
    if (this.tool && event.pointerType === 'mouse' && !event.buttons) this.aim(x, y, this.reachOf(event));
  };

  private aim(x: number, y: number, reach: number) {
    cancelAnimationFrame(this.aimed);
    this.aimed = requestAnimationFrame(() => {
      if (this.disposed || !this.tool) return;
      this.hover = this.pickAt(x, y, reach);
      this.report();
      this.invalidate();
    });
  }

  private onUp = (event: PointerEvent) => {
    const { press } = this;
    if (!press || press.id !== event.pointerId) return;
    clearTimeout(press.timer);
    this.press = null;
    if (this.grip) return this.drop();
    const aiming = this.loupe !== null;
    this.endLoupe();
    const { x, y } = this.at(event);
    if (this.guest) {
      if (!press.moved) this.guest.onTap({ x, y });
      else if (this.guest.draws && !press.given) this.guest.onLine(press, { x, y }, true);
      return;
    }
    if (!this.tool || (press.moved && !aiming)) return;
    cancelAnimationFrame(this.aimed);
    this.commit(x, y, this.reachOf(event));
  };

  private onCancel = (event: PointerEvent) => {
    if (this.press?.id !== event.pointerId) return;
    if (this.grip) {
      this.press = null;
      return this.drop();
    }
    clearTimeout(this.press.timer);
    if (this.guest?.draws && this.press.moved && !this.press.given) this.guest.onLine(this.press, null, true);
    this.press = null;
    this.endLoupe();
  };

  private endLoupe() {
    this.controls.enabled = true;
    if (!this.loupe) return;
    cancelAnimationFrame(this.aimed);
    this.loupe = null;
    this.hover = null;
    this.invalidate();
  }

  private onLeave = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') this.guest?.onHover(null);
    if (event.pointerType !== 'mouse' || !this.hover) return;
    cancelAnimationFrame(this.aimed);
    this.hover = null;
    this.report();
    this.invalidate();
  };

  /** Double-click makes that spot the centre of rotation. */
  private onDouble = (event: MouseEvent) => {
    if (this.tool || this.guest) return;
    const { x, y } = this.at(event);
    const hit = this.surfaceAt(x, y);
    if (hit) this.place(this.direction, this.root.localToWorld(hit.point.clone()), this.viewDistance * 0.7);
  };

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.aimed);
    this.stopMotion();
    if (this.press) clearTimeout(this.press.timer);
    this.worker?.terminate();
    this.resize.disconnect();
    this.controls.dispose();
    this.rings?.dispose();
    this.clearMesh();
    this.plate.dispose();
    this.cap.material.map?.dispose();
    for (const item of [this.cap.geometry, this.cap.material, this.surface, this.veilMaterial, this.wireMaterial, this.lineMaterial]) item.dispose();
    this.scene.environment?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
    this.overlayCanvas.remove();
  }
}
