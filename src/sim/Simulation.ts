import { Matrix4, Vector3 } from 'three';
import type { PrintSettings } from '../../shared/types.ts';
import { part } from '../update.ts';
import type { Viewer } from '../viewer/Viewer.ts';
import { FilamentShow, PART_COLORS, type Show } from './FilamentShow.ts';
import { ResinShow } from './ResinShow.ts';
import { KIND_STEP, KINDS, type Plan } from './slice.ts';
import type { SliceReply, SliceRequest } from './slice.worker.ts';

export interface SimulationState {
  /** Between 0 and 1 while the print is being worked out, null once it can be played. */
  slicing: number | null;
  problem: string;
  process: PrintSettings['process'];
  /** Seconds the print has been running, and takes altogether. */
  time: number;
  seconds: number;
  /** Number of the layer that is being printed, counted from one. */
  layer: number;
  layers: number;
  /** Larger than one when some layers were merged to keep a huge print manageable. */
  every: number;
  playing: boolean;
  /** Seconds of printing per second on screen. */
  rate: number;
  /** The picture on the screen of a resin printer. */
  screen: HTMLCanvasElement | null;
  /** The kinds of lines in this print and their colours. */
  parts: typeof PART_COLORS;
}

export const RATES = [1, 5, 20, 60, 120, 300, 600, 1200, 3600];
const TOUCH = matchMedia('(pointer: coarse)');
/** A whole print plays in about this many seconds unless another speed is picked. */
const USUAL = 45;

/** Works out how a model is printed and plays it on the stage, in place of the model. */
export class Simulation {
  private viewer: Viewer;
  private tell: (state: SimulationState) => void;
  private worker: Worker | null = null;
  private show: Show | null = null;
  private state: SimulationState = {
    slicing: 0, problem: '', process: 'filament', time: 0, seconds: 0, layer: 0, layers: 0, every: 1, playing: false, rate: 60, screen: null, parts: [],
  };
  /** The layer being shown, counted from zero; one of these can stand for several real ones. */
  private at = 0;
  private look = { color: '#e08a2e', byPart: false };
  private frame = 0;
  private last = 0;
  private told = 0;
  private gone = false;

  constructor(viewer: Viewer, tell: (state: SimulationState) => void) {
    this.viewer = viewer;
    this.tell = tell;
  }

  private change(patch: Partial<SimulationState>) {
    this.state = { ...this.state, ...patch };
    if (!this.gone) this.tell(this.state);
  }

  /** Slices the model as it lies on the plate. What was shown before stays until the new one is ready. */
  plan(print: PrintSettings) {
    const shape = this.viewer.shape();
    if (!shape) return;
    this.worker?.terminate();
    const worker = new Worker(new URL('./slice.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    this.change({ slicing: 0, problem: '' });
    const fail = (message: string) => {
      worker.terminate();
      if (worker === this.worker) this.change({ slicing: null, problem: message, playing: false });
    };
    worker.onerror = (event) => {
      if (event.message) fail('The print could not be worked out on this device.');
      else void part(() => Promise.reject(new Error())).catch(() => fail('The print could not be worked out on this device.'));
    };
    worker.onmessage = ({ data }: MessageEvent<SliceReply>) => {
      if (worker !== this.worker || this.gone) return;
      if (data.type === 'progress') this.change({ slicing: data.share });
      else if (data.type === 'error') fail(data.message);
      else {
        worker.terminate();
        this.worker = null;
        this.stage(data.plan, new Matrix4().fromArray(shape.matrix), shape.size);
      }
    };
    const most = TOUCH.matches ? { points: 180_000, layers: 300 } : { points: 520_000, layers: 600 };
    worker.postMessage({ ...shape, size: undefined, print, most } as SliceRequest);
  }

  private stage(plan: Plan, stand: Matrix4, size: Vector3) {
    const before = this.show, { state } = this;
    const same = before !== null && state.process === plan.process;
    const show = plan.process === 'resin' ? new ResinShow(plan, size, this.viewer.geometry!, stand) : new FilamentShow(plan, size, this.viewer.clipping);
    this.show = show;
    show.paint(this.look.color, this.look.byPart);
    this.viewer.setStandIn({ group: show.group, bounds: show.bounds, plate: plan.process === 'filament', low: plan.process === 'resin' }, !same);
    before?.dispose();
    // After a change of settings it goes on from the same point of the print.
    const time = same && state.seconds ? (state.time / state.seconds) * plan.seconds : 0;
    const kinds = new Set<string>();
    if (plan.process === 'filament') for (let i = 3; i < plan.path.length; i += 4) kinds.add(KINDS[Math.floor(plan.path[i] / KIND_STEP)]);
    const rate = same ? state.rate : RATES.reduce((a, b) => (Math.abs(Math.log((b * USUAL) / plan.seconds)) < Math.abs(Math.log((a * USUAL) / plan.seconds)) ? b : a));
    this.change({
      slicing: null, process: plan.process, seconds: plan.seconds, layers: plan.layers, every: plan.every, rate,
      parts: PART_COLORS.filter((p) => kinds.has(p.kind)),
      screen: show instanceof ResinShow ? show.screen : null,
    });
    this.seek(time);
    if (!same) this.play(true);
  }

  paint(color: string, byPart: boolean) {
    this.look = { color, byPart };
    this.show?.paint(color, byPart);
    this.viewer.invalidate();
  }

  play(playing: boolean) {
    cancelAnimationFrame(this.frame);
    if (playing && this.state.time >= this.state.seconds) this.seek(0);
    this.change({ playing });
    if (!playing) return this.draw(0);
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    if (this.gone || !this.show) return;
    const passed = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.state.time = Math.min(this.state.seconds, this.state.time + passed * this.state.rate);
    this.draw(this.state.rate);
    if (this.state.time >= this.state.seconds) return this.change({ playing: false });
    // The picture moves with every frame; the numbers next to it need not.
    if (now - this.told > 90) {
      this.told = now;
      this.change({});
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  private draw(rate: number) {
    if (!this.show) return;
    this.at = this.show.set(this.state.time, rate);
    this.state.layer = this.at + 1 >= this.show.layers ? this.state.layers : Math.round(((this.at + 1) / this.show.layers) * this.state.layers);
    this.viewer.invalidate();
  }

  seek(time: number) {
    this.state.time = Math.min(this.state.seconds, Math.max(0, time));
    this.draw(0);
    this.change({});
  }

  /** Goes to the end of the next layer, or of the one before. */
  step(by: 1 | -1) {
    if (!this.show) return;
    this.play(false);
    const { time } = this.state, layer = this.at;
    const end = this.show.endOf(layer);
    this.seek(by > 0 ? (time < end - 1e-3 ? end : this.show.endOf(layer + 1)) : this.show.endOf(layer - 1 - (time <= this.show.endOf(layer - 1) + 1e-3 ? 1 : 0)));
  }

  setRate(rate: number) {
    this.change({ rate });
  }

  dispose() {
    this.gone = true;
    cancelAnimationFrame(this.frame);
    this.worker?.terminate();
    this.viewer.setStandIn(null);
    this.show?.dispose();
  }
}
