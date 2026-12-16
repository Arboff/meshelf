import { Color } from 'three';
import { drawStrip, finishPicture, stripHeight, stripReady } from '../picture.ts';
import { Builder } from './build.ts';
import { compose, ROOM, standModel, type ShapeId, type Stand } from './compose.ts';
import { buildScene, isSteep, SCENES, STUFFS, stuff, type DaylightId, type SceneId, type StuffId } from './scenes.ts';
import { Tracer, type Solid, type View } from './Tracer.ts';

/** Everything that decides what a picture looks like. */
export interface Shot {
  scene: SceneId;
  time: DaylightId;
  stuff: StuffId;
  color: string;
  shape: ShapeId;
  blur: number;
  yaw: number;
  /** Height of the camera in degrees; null leaves it to the scene. */
  pitch: number | null;
  room: number;
}

export interface Subject extends Solid {
  orientation: [number, number, number, number];
  mm: number;
}

export interface StudioEvents {
  /** Between 0 and 1 while the picture is getting clearer, null when it is as good as it gets. */
  onProgress?: (share: number | null) => void;
  onProblem?: (message: string) => void;
  /** Said once the model stands in the scene: how much larger than in reality it is shown. */
  onStand?: (enlarged: number) => void;
  /** Width by height, and how many pixels this device gets through in a second. */
  onMeasured?: (ratio: number, speed: number) => void;
}

export const ROOMS = { least: 0.04, usual: ROOM, most: 1.1 };
export const pitchOf = (shot: Shot) => shot.pitch ?? SCENES.find((s) => s.id === shot.scene)!.pitch;

/** Starting over costs a second or two, so it is kept for a while after leaving the panel. */
let kept: { tracer: Tracer; timer: number } | null = null;
function borrowTracer() {
  if (kept) clearTimeout(kept.timer);
  const tracer = kept?.tracer;
  kept = null;
  if (tracer && !tracer.lost) return tracer;
  tracer?.dispose();
  return new Tracer();
}
function returnTracer(tracer: Tracer) {
  tracer.stop();
  tracer.canvas.remove();
  if (tracer.lost) return tracer.dispose();
  kept?.tracer.dispose();
  kept = { tracer, timer: window.setTimeout(() => { tracer.dispose(); kept = null; }, 60_000) };
}

const TOUCH = matchMedia('(pointer: coarse)');
/** Rounds for a picture that is saved, by its longest side. Large ones have more pixels to even out the noise. */
const roundsFor = (longest: number) => (longest > 3000 ? 96 : longest > 1500 ? 160 : 200);
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function secondsFor(longest: number, ratio: number, speed: number) {
  return ((longest * longest * Math.min(ratio, 1 / ratio)) * roundsFor(longest)) / speed;
}

/** Keeps the picture on the stage in step with the settings: quick and rough while they change, then clearer and clearer. */
export class Studio {
  private tracer: Tracer | null = null;
  private host: HTMLElement;
  private events: StudioEvents;
  private frame = document.createElement('div');
  private strip = document.createElement('canvas');
  /** Covers the live picture while it is used for something else. */
  private still = document.createElement('canvas');
  private subject: Subject | null = null;
  private fresh = false;
  private stand: Stand | null = null;
  private shot: Shot | null = null;
  private built = '';
  private version = 0;
  private drawn = 0;
  private changedAt = 0;
  private moving = false;
  private ratio = 1;
  /** Pixels times rounds per second. */
  private speed = 0;
  private working: Promise<void> | null = null;
  private patient = false;
  private saving = false;
  private cancelled = false;
  private gone = false;
  private resize: ResizeObserver;

  constructor(host: HTMLElement, events: StudioEvents) {
    this.host = host;
    this.events = events;
    this.frame.className = 'photo';
    this.still.className = 'photo-still';
    this.strip.className = 'photo-strip';
    this.still.hidden = true;
    this.frame.append(this.still, this.strip);
    this.frame.hidden = true;
    host.prepend(this.frame);
    this.resize = new ResizeObserver(() => {
      if (!this.frame.hidden) this.layout(this.ratio);
      this.change();
    });
    this.resize.observe(host);
    void stripReady().then(() => !this.gone && !this.frame.hidden && this.layout(this.ratio));
  }

  dispose() {
    this.gone = true;
    this.cancelled = true;
    this.resize.disconnect();
    this.frame.remove();
    const { tracer } = this;
    this.tracer = null;
    tracer?.stop();
    if (tracer) void (this.working ?? Promise.resolve()).then(() => returnTracer(tracer));
  }

  setSubject(subject: Subject) {
    this.subject = subject;
    this.fresh = true;
    this.change();
  }

  /** `moving` is for changes that follow the hand: the picture keeps its shape until they stop. */
  setShot(shot: Shot, moving = false) {
    this.shot = shot;
    this.moving = moving;
    this.change();
  }

  private change() {
    this.version++;
    this.changedAt = performance.now();
    if (this.saving) return;
    if (this.patient) this.tracer?.stop();
    this.start();
  }

  private start() {
    if (this.working || this.saving || this.gone || !this.subject || !this.shot || !this.host.clientWidth) return;
    this.working = this.work()
      .catch((error: Error) => {
        this.drawn = this.version;
        if (!this.gone) this.events.onProblem?.(error.message);
      })
      .finally(() => {
        this.working = null;
        if (this.drawn !== this.version && !this.saving && !this.gone) this.start();
      });
  }

  private async work() {
    if (!this.tracer) {
      this.tracer = borrowTracer();
      this.frame.prepend(this.tracer.canvas);
      this.built = '';
      this.fresh = true;
      await this.tracer.ready();
    }
    const { tracer } = this;
    while (!this.gone && !this.saving && this.drawn !== this.version) {
      const version = this.version;
      await this.build(tracer);
      if (this.gone) return;
      const { view, ratio } = this.frameUp(this.moving ? this.ratio : undefined);
      if (!this.speed) {
        // The first drawing of all includes work of the graphics driver, so it is not counted.
        await tracer.render(view, 64, 64, 1);
        await this.measured(view, 160, Math.round(160 / ratio), 1);
      }
      // Something to look at right away, small enough to follow the hand.
      const rounds = this.speed > 12e6 ? 3 : 2;
      const pixels = Math.min(420_000, Math.max(14_000, (this.speed * 0.05) / rounds));
      await this.measured(view, Math.round(Math.sqrt(pixels * ratio)), Math.round(Math.sqrt(pixels / ratio)), rounds, ratio);
      if (version !== this.version || this.gone) continue;
      // While things still move there is no point in starting on the good one.
      const rest = 170 - (performance.now() - this.changedAt);
      if (this.moving && rest > 0) {
        await wait(Math.min(rest, 30));
        while (version === this.version && performance.now() - this.changedAt < 170) await wait(25);
        if (version !== this.version) continue;
      }
      if (await this.refine(tracer)) {
        if (version === this.version) this.drawn = version;
      }
    }
  }

  private async measured(view: View, width: number, height: number, rounds: number, ratio?: number) {
    const began = performance.now();
    await this.tracer!.render(view, width, height, rounds, { onProgress: () => ratio && this.present(ratio) });
    const speed = (width * height * rounds) / Math.max(0.004, (performance.now() - began) / 1000);
    this.speed = this.speed ? this.speed * 0.6 + speed * 0.4 : speed;
  }

  /** The good picture: as many pixels as the screen shows, unless that would take the device too long. */
  private async refine(tracer: Tracer) {
    this.moving = false;
    const { view, ratio } = this.frameUp();
    const box = this.fit(ratio);
    const full = box.width * box.height * Math.min(devicePixelRatio, 2) ** 2;
    const pixels = Math.min(full, 2_600_000, Math.max(90_000, this.speed * 0.4));
    const width = Math.round(Math.sqrt(pixels * ratio)), height = Math.round(Math.sqrt(pixels / ratio));
    const rounds = Math.round(Math.min(220, Math.max(32, (this.speed * 25) / pixels)));
    const began = performance.now();
    let told = 0;
    this.patient = true;
    try {
      const done = await tracer.render(view, width, height, rounds, {
        onProgress: (n) => {
          this.present(ratio);
          const seconds = (performance.now() - began) / 1000;
          if (n > 3) this.speed = (width * height * n) / seconds;
          // A picture can be saved without waiting for this one, which takes minutes on slow graphics.
          if (n > 3 && seconds - told > 2) {
            told = seconds;
            this.events.onMeasured?.(ratio, this.speed);
          }
          // Short waits need no announcement.
          if ((seconds / n) * rounds > 2.5) this.events.onProgress?.(n / rounds);
        },
      });
      if (done) {
        this.events.onProgress?.(null);
        this.events.onMeasured?.(ratio, this.speed);
      }
      return done;
    } finally {
      this.patient = false;
    }
  }

  private async build(tracer: Tracer) {
    const shot = this.shot!, subject = this.subject!;
    if (this.fresh) {
      this.fresh = false;
      this.built = '';
      tracer.setModel(subject);
      this.stand = standModel(subject.positions, subject.orientation, subject.mm);
      this.events.onStand?.(this.stand.enlarged);
    }
    const steep = isSteep(shot.scene, pitchOf(shot));
    const key = [shot.scene, shot.time, shot.stuff, shot.color, steep].join();
    if (key === this.built) return;
    const stand = this.stand!, builder = new Builder(7);
    const lighting = await buildScene(shot.scene, shot.time, builder, stand, shot.color, steep);
    const paint = new Color(shot.color).toArray() as [number, number, number];
    if (this.gone) return;
    await tracer.setScene(builder, stuff(shot.stuff, paint, Math.max(stand.height, stand.reach * 2)), lighting);
    this.built = key;
  }

  private frameUp(hold?: number) {
    const shot = this.shot!, stand = this.stand!;
    const layered = STUFFS.find((s) => s.id === shot.stuff)!.layers;
    const layer: [number, number] = layered ? [0.2 * stand.enlarged, 0.45 * stand.enlarged] : [0, 0];
    return compose(stand, { yaw: shot.yaw, pitch: pitchOf(shot), room: shot.room, shape: shot.shape, blur: shot.blur }, layer, hold);
  }

  // --- On the page ------------------------------------------------------------------

  /** The largest picture of this shape that fits the stage together with its strip. */
  private fit(ratio: number) {
    const space = this.host.clientWidth < 560 ? 12 : 28;
    const wide = this.host.clientWidth - space * 2, tall = this.host.clientHeight - space * 2;
    const strip = 0.056 / Math.sqrt(ratio);
    const width = Math.max(40, Math.min(wide, tall / (1 / ratio + strip)));
    return { width, height: width / ratio };
  }

  private layout(ratio: number) {
    this.ratio = ratio;
    const { width, height } = this.fit(ratio), dots = Math.min(devicePixelRatio, 2), low = stripHeight(width, height);
    this.frame.style.width = `${width}px`;
    this.frame.style.height = `${height + low}px`;
    this.strip.style.height = `${low}px`;
    const w = Math.round(width * dots), h = Math.round(low * dots);
    this.strip.width = w;
    this.strip.height = h;
    drawStrip(this.strip.getContext('2d')!, 0, w, h);
  }

  private present(ratio: number) {
    if (ratio !== this.ratio || this.frame.hidden) {
      this.frame.hidden = false;
      this.layout(ratio);
    }
    this.still.hidden = true;
  }

  private cover(picture: CanvasImageSource, width: number, height: number) {
    this.still.width = width;
    this.still.height = height;
    this.still.getContext('2d')!.drawImage(picture, 0, 0, width, height);
    this.still.hidden = false;
  }

  // --- Saving -------------------------------------------------------------------------

  cancel() {
    if (!this.saving) return;
    this.cancelled = true;
    this.tracer?.stop();
  }

  /** Renders the picture again at full size. Resolves to null when cancelled. */
  async save(longest: number, onProgress: (share: number, seconds: number | null) => void): Promise<Blob | null> {
    if (this.saving || !this.tracer) return null;
    this.saving = true;
    this.cancelled = false;
    const { tracer } = this;
    tracer.stop();
    try {
      await this.working;
      await this.build(tracer);
      this.cover(tracer.canvas, tracer.canvas.width, tracer.canvas.height);
      this.events.onProgress?.(null);
      const { view, ratio } = this.frameUp();
      const width = Math.round(ratio >= 1 ? longest : longest * ratio), height = Math.round(width / ratio);
      const picture = document.createElement('canvas');
      picture.width = width;
      picture.height = height;
      const ctx = picture.getContext('2d');
      if (!ctx) throw new Error('This picture is too large for this device. Try a smaller size.');

      // Large pictures are made in bands, each a little taller than needed, so they fit the graphics memory.
      const most = TOUCH.matches ? 1_300_000 : 4_200_000;
      const bands = Math.ceil((width * height) / most), rounds = roundsFor(longest), spare = bands > 1 ? 40 : 0;
      const [left, bottom, right, top] = view.frame;
      const began = performance.now();
      for (let band = 0; band < bands; band++) {
        const from = Math.round((height * band) / bands), to = Math.round((height * (band + 1)) / bands);
        const a = Math.max(0, from - spare), b = Math.min(height, to + spare), tall = (top - bottom) / height;
        const part: View = { ...view, frame: [left, top - b * tall, right, top - a * tall], window: [0, 1 - b / height, 1, (b - a) / height] };
        const done = await tracer.render(part, width, b - a, rounds, {
          seed: band + 1,
          onProgress: (n) => {
            const share = (band + n / rounds) / bands, seconds = (performance.now() - began) / 1000;
            onProgress(share, seconds > 1.5 ? (seconds / share) * (1 - share) : null);
          },
        });
        if (!done || this.cancelled) return null;
        ctx.drawImage(tracer.canvas, 0, from - a, width, to - from, 0, from, width, to - from);
      }
      if (this.gone) return null;
      this.speed = (width * height * rounds) / ((performance.now() - began) / 1000);
      const shown = Math.min(1, 2200 / longest);
      this.cover(picture, Math.round(width * shown), Math.round(height * shown));
      this.events.onMeasured?.(ratio, this.speed);
      return await finishPicture(width, height, 'image/jpeg', (out) => out.drawImage(picture, 0, 0));
    } finally {
      this.saving = false;
      if (this.cancelled && !this.gone) this.version++;
      this.start();
    }
  }
}
