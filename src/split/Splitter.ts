import { Group, Matrix4, Quaternion, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { SplitCut, SplitPlan, Vec3 } from '../../shared/types.ts';
import { part } from '../update.ts';
import { isLight, partColors } from '../viewer/colors.ts';
import { Handles } from '../viewer/Handles.ts';
import type { Point } from '../viewer/overlay.ts';
import type { Guest, Viewer } from '../viewer/Viewer.ts';
import type { Blade } from './cut.ts';
import { Dots } from './Dots.ts';
import { add, dot, frameOf, moved, sameSpot, unit, wideOf } from './flat.ts';
import { PartsShow } from './PartsShow.ts';
import type { Cut, CutResult, Result } from './Split.ts';
import type { SplitReply, SplitRequest } from './split.worker.ts';
import { Thread } from './Thread.ts';

export type SplitTool = 'limb' | 'seam' | 'draw';

export interface SplitState {
  /** What is on screen now, and the plan it was made from. Null until the model is ready. */
  shown: { plan: SplitPlan; cuts: Pick<CutResult, 'state' | 'peg' | 'sides'>[]; spans: number[]; parts: Vec3[] } | null;
  problem: string;
  /** Good places that were found and are not cut yet, and whether there may be more. */
  ideas: { count: number; looking: boolean };
}

interface Events {
  onState(state: SplitState): void;
  /** Something on the model was picked to be cut off. */
  onCut(cuts: SplitCut[]): void;
  onMiss(tool: SplitTool): void;
  /** The plane of the selected cut was dragged somewhere else. */
  onAdjust(cut: Pick<SplitCut, 'at' | 'normal' | 'seam'>): void;
}
type Suggested = NonNullable<Extract<SplitReply, { type: 'idea' }>['idea']>;
type Found = Extract<SplitReply, { type: 'found' }>['found'];
type Ask<T> = T extends { job: number } ? Omit<T, 'job'> : never;

const LINE = { samples: 90, dark: 'rgba(12,34,30,0.75)' };
/** How far a drawn line may be from the crease it is meant for, and the size of the badge on a suggestion, in pixels. */
const NEAR = { mouse: 16, touch: 26 };
const BADGE = 11;
const fingers = () => matchMedia('(pointer: coarse)').matches;
/** Looking for a limb under the pointer stops when it takes longer than this, in milliseconds. */
const SLOW = 450;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Cuts the model on the stage into parts, in the background, and shows them in its place. */
export class Splitter implements Guest {
  cursor = '';
  draws = false;
  readonly group = new Group();
  private viewer: Viewer;
  private events: Events;
  private worker: Worker | null = null;
  private jobs = new Map<number, { resolve: (reply: SplitReply) => void; reject: (error: Error) => void }>();
  private job = 0;
  private state: SplitState = { shown: null, problem: '', ideas: { count: 0, looking: true } };
  private show: PartsShow | null = null;
  private tool: SplitTool | null = null;
  private wanted: SplitPlan | null = null;
  private building = false;
  private apart = true;
  private selected: string | null = null;
  private color = '#e08a2e';
  private display = 'solid';
  /** The plane of the selected cut with its handles, while it is being moved. */
  private plane: { id: string; whole: boolean; handles: Handles; at: Vector3; turn: Quaternion; radius: number; held: boolean } | null = null;
  /** The dots on the selected seam, while it can be moved, and where they were moved to. */
  private dots: { id: string; dots: Dots; from: Vec3[]; moved: Blade | null; busy: boolean; next: Vec3 | null } | null = null;
  /** Good places for cuts, with a line for each and the badge that can be clicked. */
  private ideas: { idea: Suggested; thread: Thread; badge: Point | null }[] = [];
  private lit: Suggested | null = null;
  /** The line on the model that is being drawn, moved or cut along. */
  private thread = new Thread();
  private drawn: { last: Point; first: Point; line: Vec3[]; busy: boolean; late: boolean } | null = null;
  /** How large a pixel is on the model, in millimetres. */
  private pixel = 1;
  /** From the file's own units to millimetres on the plate. */
  private matrix: number[] = [];
  private size: Vec3 = [1, 1, 1];
  private frame = 0;
  private gone = false;

  /** The last thing that was pointed at, and what would be cut there. */
  private hover: { at: Point; view: string; found: Promise<Found>; lines: number[][]; part: number } | null = null;
  private pointer: Point | null = null;
  private looking = false;
  private slow = false;
  private line: { from: Point; to: Point } | null = null;

  constructor(viewer: Viewer, events: Events) {
    this.viewer = viewer;
    this.events = events;
    this.group.add(this.thread.group);
  }

  private tell(patch: Partial<SplitState>) {
    this.state = { ...this.state, ...patch };
    if (!this.gone) this.events.onState(this.state);
  }

  // --- The worker ----------------------------------------------------------------

  /** Takes the model the way it is on the stage now. */
  open() {
    const shape = this.viewer.shape(), solid = this.viewer.solid();
    if (!shape || !solid) return;
    this.close(new Error('The model has changed.'));
    const worker = new Worker(new URL('./split.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    const fail = () => {
      if (worker === this.worker) this.fail('The model could not be cut on this device.');
    };
    worker.onerror = (event) => {
      if (event.message) fail();
      else void part(() => Promise.reject(new Error())).catch(fail);
    };
    worker.onmessage = ({ data }: MessageEvent<SplitReply>) => {
      if (data.type === 'idea') return this.suggest(data.idea);
      const job = this.jobs.get(data.job);
      this.jobs.delete(data.job);
      if (data.type !== 'error') return job?.resolve(data);
      job?.reject(new Error(data.message));
      if (worker === this.worker) this.fail(data.message);
    };
    this.matrix = shape.matrix;
    this.size = shape.size.toArray();
    this.hover = null;
    this.slow = false;
    this.forget();
    const { positions, corner, vertexCorner, matrix } = shape;
    const bvh = MeshBVH.serialize(solid.bvh, { cloneBuffers: false });
    worker.postMessage({ type: 'open', positions, corner, vertexCorner, matrix, normals: solid.normals, bvh } satisfies SplitRequest);
    this.viewer.setGuest(this);
    this.tell({ problem: '', ideas: { count: 0, looking: true } });
    if (this.plane) this.adjust(this.plane.id);
    if (this.dots) this.adjust(this.dots.id);
    if (this.wanted) this.build(this.wanted);
  }

  private fail(problem: string) {
    this.close(new Error(problem));
    this.tell({ problem, ideas: { ...this.state.ideas, looking: false } });
  }

  private close(reason: Error) {
    this.worker?.terminate();
    this.worker = null;
    this.building = this.looking = false;
    for (const job of this.jobs.values()) job.reject(reason);
    this.jobs.clear();
  }

  private ask<T extends SplitReply['type']>(request: Ask<SplitRequest>): Promise<Extract<SplitReply, { type: T }>> {
    return new Promise((resolve, reject) => {
      if (!this.worker) return reject(new Error('The model is not ready yet.'));
      const job = ++this.job;
      this.jobs.set(job, { resolve: resolve as (reply: SplitReply) => void, reject });
      this.worker.postMessage({ ...request, job });
    });
  }

  // --- Cutting -------------------------------------------------------------------

  private toPlate = (c: SplitCut): Cut => ({
    at: moved(this.matrix, c.at),
    normal: unit(add(moved(this.matrix, c.normal), moved(this.matrix, [0, 0, 0]), -1)),
    whole: c.whole === true,
    swap: c.peg,
    seam: c.seam?.map((p) => moved(this.matrix, p)),
  });

  private toFile({ at, normal, whole, seam }: Blade): SplitCut {
    const m = this.matrix, scale = m[0] ** 2 + m[1] ** 2 + m[2] ** 2;
    const back = (v: Vec3): Vec3 => [0, 4, 8].map((c) => (m[c] * v[0] + m[c + 1] * v[1] + m[c + 2] * v[2]) / scale) as Vec3;
    const place = (p: Vec3) => back(add(p, [m[12], m[13], m[14]], -1));
    return {
      id: newId(),
      at: place(at),
      normal: unit(back(normal)),
      ...(whole ? { whole: true } : {}),
      // A seam has many points, and none of them needs all of its digits.
      ...(seam ? { seam: seam.map((p) => place(p).map((v) => Number(v.toPrecision(7))) as Vec3) } : {}),
    };
  }

  /** Makes the cuts of a plan. While it is busy only the newest plan waits. */
  build(plan: SplitPlan) {
    this.wanted = plan;
    this.follow();
    if (this.building || !this.worker) return;
    this.building = true;
    this.hover = null;
    this.ask<'built'>({ type: 'build', cuts: plan.cuts.map(this.toPlate), pegs: plan.pegs, gap: plan.gap }).then(
      ({ result, ideas }) => {
        this.building = false;
        if (this.gone) return;
        ideas.forEach((part, i) => {
          if (this.ideas[i]) this.ideas[i].idea.part = part;
        });
        if (!this.drawn && this.dots?.dots.held == null) this.thread.clear();
        this.stage(plan, result);
        if (this.wanted !== plan) this.build(this.wanted!);
        else this.look();
      },
      () => {},
    );
  }

  private stage(plan: SplitPlan, result: Result) {
    const count = this.show?.count ?? 0;
    if (!result.parts.length) {
      cancelAnimationFrame(this.frame);
      if (this.show) {
        this.viewer.setStandIn(null, false);
        this.show.dispose();
        this.show = null;
        // The view stays as it is while a plane is being moved through the model.
        if (this.plane) this.viewer.refresh();
        else this.viewer.reframe();
      }
    } else {
      const first = !this.show;
      const show = (this.show ??= new PartsShow(this.viewer.clipping));
      show.paint(this.color);
      show.setDisplay(this.display);
      show.set(result, plan.cuts.findIndex((c) => c.id === this.selected));
      show.aim(this.apart);
      show.step(0);
      if (first) this.viewer.setStandIn({ group: show.group, bounds: show.bounds, plate: true, low: false }, false);
      if (result.parts.length !== count && !this.plane) this.move();
      else {
        show.step(1);
        this.viewer.refresh();
      }
    }
    this.tell({
      ideas: { ...this.state.ideas, count: this.left(plan).length },
      shown: {
        plan,
        cuts: result.cuts.map(({ state, peg, sides }) => ({ state, peg, sides })),
        spans: result.cuts.map((c) => spanOf(c)),
        parts: result.parts.map((p) => add(p.max, p.min, -1)),
      },
    });
    this.resize();
  }

  /** Lets the parts glide to where they belong. */
  private move() {
    const { show } = this;
    if (!show) return;
    cancelAnimationFrame(this.frame);
    show.step(1);
    this.viewer.reframe();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / 420));
      show.step(1 - (1 - t) ** 3);
      this.viewer.refresh();
      if (t < 1) this.frame = requestAnimationFrame(step);
    };
    step(start);
  }

  setApart(apart: boolean) {
    if (apart === this.apart) return;
    this.apart = apart;
    this.hover = null;
    this.show?.aim(apart);
    this.move();
  }

  select(id: string | null) {
    this.selected = id;
    this.show?.select(this.state.shown?.plan.cuts.findIndex((c) => c.id === id) ?? -1);
    this.viewer.invalidate();
  }

  paintColor(color: string) {
    this.color = color;
    this.show?.paint(color);
    this.viewer.invalidate();
  }

  setDisplay(display: string) {
    this.display = display;
    this.show?.setDisplay(display);
    this.viewer.invalidate();
  }

  // --- Moving a cut by hand --------------------------------------------------------

  /** Shows the plane of a cut with handles, or the dots on its seam, or puts them away. */
  adjust(id: string | null) {
    if (this.plane || this.dots) this.viewer.setDragging(null);
    this.plane?.handles.dispose();
    this.plane = this.dots = null;
    const cut = this.wanted?.cuts.find((c) => c.id === id);
    if (!cut) return;
    if (cut.seam) return this.dot(cut);
    const color = '#ffffff';
    const handles = new Handles([{ kind: 'ring', axis: 0, color }, { kind: 'ring', axis: 1, color }, { kind: 'arrow', axis: 2, color }, { kind: 'knob', axis: 2, color }], true);
    const plane = { id: cut.id, whole: false, handles, at: new Vector3(), turn: new Quaternion(), radius: 0, held: false };
    this.plane = plane;
    this.follow();
    const start = { at: new Vector3(), turn: new Quaternion() };
    this.viewer.setDragging({
      handles,
      onGrab: () => {
        plane.held = true;
        start.at.copy(plane.at);
        start.turn.copy(plane.turn);
      },
      onDrag: (move, turn) => {
        plane.at.copy(start.at).add(move);
        plane.turn.copy(turn).multiply(start.turn).normalize();
        // Close to straight snaps to straight.
        const normal = new Vector3(0, 0, 1).applyQuaternion(plane.turn);
        const k = normal.toArray().findIndex((v) => Math.abs(v) > Math.cos(0.035));
        if (k >= 0) {
          const straight = new Vector3().setComponent(k, Math.sign(normal.getComponent(k)));
          plane.turn.premultiply(new Quaternion().setFromUnitVectors(normal, straight));
          normal.copy(straight);
        }
        handles.place(plane.at, plane.turn, plane.radius);
        this.viewer.invalidate();
        const { at, normal: n } = this.toFile({ at: plane.at.toArray(), normal: normal.toArray(), whole: false });
        this.events.onAdjust({ at, normal: n });
      },
      onDrop: () => {
        plane.held = false;
        this.resize();
      },
    });
  }

  /** Shows dots on a seam. Dragging one pulls the line along, and it is cut again once the dot is let go. */
  private dot({ id }: SplitCut) {
    const dots = new Dots();
    const own = { id, dots, from: [] as Vec3[], moved: null as Blade | null, busy: false, next: null as Vec3 | null };
    this.dots = own;
    this.follow();
    let index = 0;
    const pull = () => {
      const to = own.next;
      if (!to || own.busy) return;
      own.next = null;
      own.busy = true;
      this.ask<'found'>({ type: 'pull', seam: own.from, index, to }).then(
        ({ found }) => {
          own.busy = false;
          if (this.dots !== own) return;
          if (found) {
            own.moved = found.blades[0];
            this.thread.set(own.moved.seam!.flat(), true);
            this.viewer.invalidate();
          }
          if (own.next) pull();
          else if (dots.held === null) done();
        },
        () => {},
      );
    };
    const done = () => {
      const { moved: blade } = own;
      own.moved = null;
      if (!blade) return this.follow();
      dots.set(blade.seam!);
      const { at, normal, seam } = this.toFile(blade);
      this.events.onAdjust({ at, normal, seam });
    };
    this.viewer.setDragging({
      handles: dots,
      onGrab: () => {
        const cut = this.wanted?.cuts.find((c) => c.id === id);
        if (cut?.seam) own.from = this.toPlate(cut).seam!;
        this.show?.select(-1);
        this.thread.set(own.from.flat(), true);
      },
      onDrag: () => {
        const at = dots.ray && this.viewer.meet(dots.ray);
        if (!at || dots.held === null) return;
        index = dots.held;
        dots.at = own.next = at;
        this.viewer.invalidate();
        pull();
      },
      onDrop: () => {
        if (!own.busy && !own.next) done();
      },
    });
  }

  /** How far a line may be off, in millimetres. */
  private reachOf() {
    const size = Math.hypot(...this.size);
    return Math.min(size * 0.08, Math.max(size * 0.012, (fingers() ? NEAR.touch : NEAR.mouse) * this.pixel));
  }

  /** Keeps the plane or the dots where their cut is, however that was changed. */
  private follow() {
    if (this.dots && this.dots.dots.held === null && !this.dots.moved) {
      const own = this.wanted?.cuts.find((c) => c.id === this.dots!.id);
      if (own?.seam) this.dots.dots.set(this.toPlate(own).seam!);
    }
    const { plane } = this, cut = this.wanted?.cuts.find((c) => c.id === plane?.id);
    if (!plane || !cut || plane.held) return;
    const { at, normal, whole } = this.toPlate(cut);
    plane.whole = whole;
    plane.at.set(...at);
    const now = new Vector3(0, 0, 1).applyQuaternion(plane.turn);
    if (now.distanceTo(new Vector3(...normal)) > 1e-4) {
      const { u, v, n } = frameOf(at, normal);
      plane.turn.setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(...u), new Vector3(...v), new Vector3(...n)));
    }
    this.resize();
  }

  /** Makes the plane about as large as what it cuts through. */
  private resize() {
    const { plane, state: { shown } } = this;
    if (!plane || plane.held) return;
    const size = Math.hypot(...this.size);
    const span = shown?.spans[shown.plan.cuts.findIndex((c) => c.id === plane.id)] || plane.radius || size * 0.15;
    plane.radius = plane.whole ? Math.max(...this.size) * 0.5 : Math.min(Math.max(span, size * 0.05), size * 0.4);
    plane.handles.place(plane.at, plane.turn, plane.radius);
    this.viewer.invalidate();
  }

  setTool(tool: SplitTool | null) {
    this.tool = tool;
    this.draws = tool === 'draw' || tool === 'seam';
    this.cursor = tool ? 'crosshair' : '';
    this.hover = this.line = this.pointer = this.drawn = null;
    this.viewer.setGuest(this);
  }

  // --- Suggestions -----------------------------------------------------------------

  private suggest(idea: Suggested | null) {
    if (!idea) return this.tell({ ideas: { ...this.state.ideas, looking: false } });
    const thread = new Thread(true);
    thread.set(idea.line, true);
    this.group.add(thread.group);
    this.ideas.push({ idea, thread, badge: null });
    this.tell({ ideas: { looking: true, count: this.left(this.wanted).length } });
    this.viewer.invalidate();
  }

  private forget() {
    for (const { thread } of this.ideas) {
      this.group.remove(thread.group);
      thread.dispose();
    }
    this.ideas = [];
    this.lit = null;
    this.thread.clear();
  }

  /** The suggestions that no cut has been made at. */
  private left(plan: SplitPlan | null) {
    const cuts = plan?.cuts.map(this.toPlate) ?? [];
    return this.ideas.filter(({ idea: { blade, wide } }) => !cuts.some((c) => sameSpot(c.at, blade.at, Math.max(wide, wideOf(c.at, c.seam ?? [])))));
  }

  /** Cuts for all suggestions that are still open. */
  all = (): SplitCut[] => this.left(this.wanted).map(({ idea }) => this.toFile(idea.blade));

  private ideaAt(at: Point) {
    const reach = fingers() ? 28 : 16;
    const near = this.ideas.filter(({ badge }) => badge && Math.hypot(badge.x - at.x, badge.y - at.y) < reach);
    return near.sort((a, b) => Math.hypot(a.badge!.x - at.x, a.badge!.y - at.y) - Math.hypot(b.badge!.x - at.x, b.badge!.y - at.y))[0]?.idea ?? null;
  }

  private light(idea: Suggested | null) {
    if (idea === this.lit) return;
    this.lit = idea;
    for (const i of this.ideas) i.thread.mark(i.idea === idea);
    this.viewer.canvas.style.cursor = idea ? 'pointer' : this.cursor;
    this.viewer.invalidate();
  }

  /** The same cut along a line that hides better, or null when there is none close to it. */
  async hide(cut: SplitCut): Promise<Pick<SplitCut, 'at' | 'normal' | 'seam'> | null> {
    const cuts = this.wanted?.cuts.filter((c) => c.id !== cut.id).map(this.toPlate) ?? [];
    const { found } = await this.ask<'found'>({ type: 'hide', blade: this.toPlate(cut), cuts });
    if (!found) return null;
    const { at, normal, seam } = this.toFile(found.blades[0]);
    return { at, normal, seam };
  }

  /** Puts lines in front of the surface before each picture. */
  before(strength: number, pixel: number) {
    this.show?.setStrength(strength);
    this.pixel = pixel;
    const { clientWidth: w, clientHeight: h } = this.viewer.canvas;
    const sight = this.viewer.sightAt({ x: w / 2, y: h / 2 });
    // The share of the way to the eye that a pixel is worth.
    const share = 0.54 / Math.max(h, 1);
    this.thread.place([0, 0, 0], sight, share, pixel);
    const open = new Set(this.left(this.wanted).map((i) => i.idea));
    for (const { idea, thread } of this.ideas) {
      thread.group.visible = open.has(idea) && !this.drawn && this.dots?.dots.held == null;
      thread.place(this.show?.offsets[idea.part] ?? [0, 0, 0], sight, share, pixel);
    }
  }

  /** A plane through everything, halving the largest part across its longest side. */
  straight(): SplitCut {
    const { shown } = this.state;
    const middle: Vec3 = [0, 0, this.size[2] / 2];
    const largest = shown?.parts.length ? { size: shown.parts[0], middle: add(this.show!.middles()[0], this.show!.offsets[0], -1) } : { size: this.size, middle };
    const k = largest.size.indexOf(Math.max(...largest.size));
    const at = middle.slice() as Vec3;
    at[k] = largest.middle[k];
    return this.toFile({ at, normal: [0, 1, 2].map((i) => (i === k ? 1 : 0)) as Vec3, whole: true });
  }

  /** The direction of a cut that is straight on the plate: left to right, front to back, or upwards. */
  facing = (axis: number): Vec3 => this.toFile({ at: [0, 0, 0], normal: [0, 1, 2].map((i) => (i === axis ? 1 : 0)) as Vec3, whole: false }).normal;

  /** How far a cut can go along its direction and back, in millimetres. */
  reach(cut: SplitCut): [number, number] {
    const { at, normal, whole } = this.toPlate(cut);
    const [w, d, h] = this.size;
    const half = (Math.abs(normal[0]) * w + Math.abs(normal[1]) * d + Math.abs(normal[2]) * h) / 2;
    const here = dot(normal, add(at, [0, 0, h / 2], -1));
    const most = whole ? Infinity : Math.max(half * 0.35, 5);
    return [Math.max(-half - here, -most), Math.min(half - here, most)];
  }

  /** Which way a straight cut goes on the plate, or -1 when it is at an angle. */
  axisOf = (cut: SplitCut) => this.toPlate(cut).normal.findIndex((v) => Math.abs(v) > 0.9999);

  async zip(name: string): Promise<Blob> {
    const { file } = await this.ask<'zipped'>({ type: 'zip', name });
    return new Blob([file], { type: 'application/zip' });
  }

  // --- Pointing at the model -------------------------------------------------------

  /** Changes whenever the model is seen from somewhere else. */
  private get view() {
    const { from, way } = this.viewer.sightAt({ x: 0, y: 0 });
    return [...from, ...way].map((v) => v.toFixed(3)).join();
  }

  private find(at: Point): Promise<Found> {
    const { view } = this, { hover } = this;
    // A click takes what was found while pointing there.
    if (hover && hover.view === view && Math.hypot(hover.at.x - at.x, hover.at.y - at.y) < 5) return hover.found;
    const started = performance.now();
    const { from, way } = this.viewer.sightAt(at);
    const cuts = this.wanted?.cuts.map(this.toPlate) ?? [];
    const found = this.ask<'found'>({ type: 'limb', sight: { from, way }, offsets: this.show?.offsets ?? [], cuts }).then((r) => r.found);
    const now = { at, view, found, lines: [] as number[][], part: 0 };
    this.hover = now;
    found.then(
      (f) => {
        this.slow = performance.now() - started > SLOW;
        if (this.hover !== now) return;
        Object.assign(now, { lines: f?.lines ?? [], part: f?.part ?? 0 });
        this.viewer.invalidate();
      },
      () => {},
    );
    return found;
  }

  /** Shows what would come off under the pointer, one place at a time. */
  private look() {
    const { pointer } = this;
    if (!pointer || this.tool !== 'limb' || this.looking || this.building || this.slow) return;
    this.pointer = null;
    this.looking = true;
    const next = () => {
      this.looking = false;
      this.look();
    };
    this.find(pointer).then(next, next);
  }

  onHover(at: Point | null) {
    const idea = at && this.ideaAt(at);
    this.light(idea);
    if (idea) at = null;
    this.pointer = at;
    if (at) return this.look();
    this.hover = null;
    this.viewer.invalidate();
  }

  onTap(at: Point) {
    const idea = this.ideaAt(at);
    if (idea) {
      this.light(null);
      return this.offer({ blades: [idea.blade], lines: [], part: 0 }, 'limb');
    }
    if (this.tool === 'seam') return void (this.viewer.touch(at) && this.events.onMiss('seam'));
    if (this.tool === 'draw') return this.events.onMiss('draw');
    if (this.tool !== 'limb' || !this.worker) return;
    this.pointer = null;
    this.find(at).then((found) => this.offer(found, 'limb'), () => {});
  }

  starts = (at: Point) => this.tool !== 'seam' || this.viewer.touch(at) !== null;

  /** Follows a line that is drawn on the model, and shows where the seam would go. */
  private onSeam(from: Point, to: Point | null, done: boolean) {
    if (!to || !this.worker) {
      this.drawn = null;
      this.thread.clear();
      return this.viewer.invalidate();
    }
    const first = { x: from.x, y: from.y };
    if (this.drawn?.first.x !== first.x || this.drawn.first.y !== first.y) {
      const start = this.viewer.touch(first);
      this.drawn = { first, last: first, line: start ? [start] : [], busy: false, late: false };
    }
    const { drawn } = this, { last } = drawn!;
    const steps = Math.ceil(Math.hypot(to.x - last.x, to.y - last.y) / 5);
    for (let i = 1; i <= steps; i++) {
      const at = this.viewer.touch({ x: last.x + ((to.x - last.x) * i) / steps, y: last.y + ((to.y - last.y) * i) / steps });
      if (at) drawn!.line.push(at);
    }
    drawn!.last = to;
    if (!done) return this.trace(drawn!);
    this.drawn = null;
    const { way } = this.viewer.sightAt({ x: (first.x + to.x) / 2, y: (first.y + to.y) / 2 });
    this.ask<'found'>({ type: 'seam', line: drawn!.line, reach: this.reachOf(), way }).then(
      ({ found }) => {
        if (this.gone || this.drawn) return;
        if (found) this.thread.set(found.blades[0].seam!.flat(), true);
        else this.thread.clear();
        this.viewer.invalidate();
        this.offer(found, 'seam');
      },
      () => {},
    );
  }

  private trace(drawn: NonNullable<Splitter['drawn']>) {
    if (drawn.busy) return void (drawn.late = true);
    drawn.busy = true;
    drawn.late = false;
    this.ask<'traced'>({ type: 'trace', line: drawn.line, reach: this.reachOf() }).then(
      ({ line }) => {
        drawn.busy = false;
        if (this.drawn !== drawn) return;
        this.thread.set(line, false);
        this.viewer.invalidate();
        if (drawn.late) this.trace(drawn);
      },
      () => {},
    );
  }

  onLine(from: Point, to: Point | null, done: boolean) {
    if (this.tool === 'seam') return this.onSeam(from, to, done);
    this.line = to && !done ? { from: { x: from.x, y: from.y }, to } : null;
    this.viewer.invalidate();
    if (!to || !done || !this.worker || Math.hypot(to.x - from.x, to.y - from.y) < 12) return;
    const sights = Array.from({ length: LINE.samples }, (_, i) => {
      const k = i / (LINE.samples - 1);
      return this.viewer.sightAt({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k });
    });
    const { eye } = sights[0];
    this.ask<'found'>({ type: 'stroke', sights: sights.map(({ from: f, way }) => ({ from: f, way })), eye, offsets: this.show?.offsets ?? [] }).then(
      ({ found }) => this.offer(found, 'draw'),
      () => {},
    );
  }

  private offer(found: Found, tool: SplitTool) {
    if (this.gone) return;
    this.hover = null;
    if (found) this.events.onCut(found.blades.map((b) => this.toFile(b)));
    else this.events.onMiss(tool);
  }

  // --- Drawing on top of the picture -------------------------------------------------

  paint(ctx: CanvasRenderingContext2D) {
    const { viewer, show, hover, line } = this;
    ctx.save();
    ctx.lineJoin = ctx.lineCap = 'round';
    const stroke = (path: Path2D) => {
      for (const [color, width] of [[LINE.dark, 6], ['#fff', 3]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke(path);
      }
    };
    if (show && this.apart) {
      const colors = partColors(this.color, show.count);
      ctx.font = `700 15px "Sofia Sans Variable", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      show.middles().forEach((middle, i) => {
        const p = viewer.project(middle);
        if (!p) return;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 13, 0, Math.PI * 2);
        ctx.fillStyle = colors[i];
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
        ctx.fillStyle = isLight(colors[i]) ? '#16302b' : '#fff';
        ctx.fillText(String(i + 1), p.x, p.y + 1);
      });
    }
    if (hover?.lines.length && hover.view === this.view) {
      const path = new Path2D(), offset = show?.offsets[hover.part] ?? [0, 0, 0];
      for (const ring of hover.lines) {
        let on = false;
        for (let i = 0; i < ring.length; i += 3) {
          const p = viewer.project(add([ring[i], ring[i + 1], ring[i + 2]], offset));
          if (p) path[on ? 'lineTo' : 'moveTo'](p.x, p.y);
          on = p !== null;
        }
        if (on) path.closePath();
      }
      stroke(path);
    }
    if (line) {
      const path = new Path2D();
      path.moveTo(line.from.x, line.from.y);
      path.lineTo(line.to.x, line.to.y);
      stroke(path);
    }
    for (const item of this.ideas) {
      item.badge = item.thread.group.visible ? this.badgeOf(item.idea) : null;
      if (item.badge) plus(ctx, item.badge, item.idea === this.lit);
    }
    this.dots?.dots.paint(ctx, (p) => viewer.spot(p));
    ctx.restore();
  }

  /** Where the badge of a suggestion goes: in the middle of the part of its line that can be seen. */
  private badgeOf({ line, part }: Suggested): Point | null {
    const offset = this.show?.offsets[part] ?? [0, 0, 0], count = 24;
    const seen = Array.from({ length: count }, (_, i) => {
      const k = Math.floor(((i / count) * line.length) / 3) * 3;
      return this.viewer.spot([line[k], line[k + 1], line[k + 2]], offset);
    });
    let best = -1, most = 0;
    for (let i = 0; i < count; i++) {
      let n = 0;
      while (n < count && seen[(i + n) % count]) n++;
      if (n > most) [most, best] = [n, i];
    }
    return best < 0 ? null : seen[(best + (most >> 1)) % count];
  }

  dispose() {
    this.gone = true;
    cancelAnimationFrame(this.frame);
    this.close(new Error('Closed.'));
    this.adjust(null);
    this.viewer.setGuest(null);
    this.forget();
    this.thread.dispose();
    if (!this.show) return;
    this.viewer.setStandIn(null, false);
    this.viewer.reframe();
    this.show.dispose();
  }
}

function plus(ctx: CanvasRenderingContext2D, { x, y }: Point, lit: boolean) {
  ctx.beginPath();
  ctx.arc(x, y, lit ? BADGE + 2 : BADGE, 0, Math.PI * 2);
  ctx.fillStyle = lit ? '#ffd84a' : '#fff';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#0c221e';
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - 5, y);
  ctx.lineTo(x + 5, y);
  ctx.moveTo(x, y - 5);
  ctx.lineTo(x, y + 5);
  ctx.stroke();
}

/** How far a plane has to reach to stand out around what it cut. */
function spanOf({ seams }: CutResult) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const line of seams.flatMap((s) => s.lines)) {
    for (let i = 0; i < line.length; i++) {
      low[i % 3] = Math.min(low[i % 3], line[i]);
      high[i % 3] = Math.max(high[i % 3], line[i]);
    }
  }
  return low[0] > high[0] ? 0 : Math.hypot(...high.map((h, k) => h - low[k])) * 0.9;
}
