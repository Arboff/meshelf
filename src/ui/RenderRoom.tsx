import { ImageDown, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Model } from '../../shared/types.ts';
import { download } from '../picture.ts';
import { SHAPES, type ShapeId } from '../render/compose.ts';
import desk from '../render/previews/desk.jpg';
import forest from '../render/previews/forest.jpg';
import garden from '../render/previews/garden.jpg';
import shelf from '../render/previews/shelf.jpg';
import studio from '../render/previews/studio.jpg';
import { DAYLIGHTS, SCENES, STUFFS, type DaylightId, type SceneId, type StuffId } from '../render/scenes.ts';
import { pitchOf, ROOMS, secondsFor, Studio, type Shot } from '../render/Studio.ts';
import { complain } from '../state.ts';
import type { Viewer } from '../viewer/Viewer.ts';
import { Choices, ModelColor } from './controls.tsx';
import { TOUCH } from './stage.tsx';

const PICTURES: Record<SceneId, string> = { desk, shelf, garden, forest, studio };
const BLURS = [
  { id: '0', label: 'Sharp' },
  { id: '1.2', label: 'Soft' },
  { id: '2.6', label: 'Strong' },
] as const;
const SIZES = [
  { id: '1280', label: 'Small' },
  { id: '1920', label: 'Medium' },
  { id: '3840', label: 'Large' },
] as const;
type Size = (typeof SIZES)[number]['id'];

interface Choice {
  scene: SceneId;
  time: DaylightId;
  stuff: StuffId;
  shape: ShapeId;
  blur: (typeof BLURS)[number]['id'];
  size: Size;
}

const STORE = 'meshelf-render';
function lastChoice(): Choice {
  const start: Choice = { scene: 'desk', time: 'day', stuff: 'pla', shape: 'fitted', blur: '1.2', size: TOUCH.matches ? '1280' : '1920' };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<Choice>;
    const lists = { scene: SCENES, time: DAYLIGHTS, stuff: STUFFS, shape: SHAPES, blur: BLURS, size: SIZES };
    for (const key of Object.keys(lists) as (keyof Choice)[]) {
      if (lists[key].some((o) => o.id === saved[key])) Object.assign(start, { [key]: saved[key] });
    }
  } catch {
    // Nothing usable was saved.
  }
  return start;
}

interface Pose {
  yaw: number;
  pitch: number | null;
  room: number;
}
/** How each model was last placed in front of the camera, for as long as its 3D view has not been turned since. */
const poses = new Map<string, Pose & { facing: string }>();

function startPose(id: string, viewer: Viewer | null): Pose & { facing: string } {
  const facing = viewer?.facing() ?? { yaw: -37, pitch: 30, usual: true };
  const key = `${facing.yaw.toFixed(1)} ${facing.pitch.toFixed(1)}`;
  const before = poses.get(id);
  if (before?.facing === key) return before;
  return { yaw: facing.yaw, pitch: facing.usual ? null : clampPitch(facing.pitch), room: ROOMS.usual, facing: key };
}
const clampPitch = (pitch: number) => Math.min(80, Math.max(1, pitch));

const nice = (seconds: number) =>
  seconds < 8 ? 'a few seconds' : seconds < 50 ? `${Math.round(seconds / 5) * 5} seconds` : seconds < 90 ? 'a minute' : seconds < 5400 ? `${Math.round(seconds / 60)} minutes` : `${Math.round(seconds / 3600)} hours`;

/** The model in a real surrounding: the picture takes the place of the 3D view, and this panel directs it. */
export default function RenderRoom({ model, viewer, ready, loadedAt, problem, panel }: {
  model: Model;
  viewer: React.RefObject<Viewer | null>;
  ready: boolean;
  /** Changes when the model on screen is loaded anew. */
  loadedAt: string;
  problem: string;
  /** False when the panel is folded away and only the picture shows. */
  panel: boolean;
}) {
  const [choice, setChoice] = useState(lastChoice);
  const [pose, setPose] = useState(() => startPose(model.id, viewer.current));
  const [share, setShare] = useState<number | null>(0);
  const [shown, setShown] = useState(false);
  const [trouble, setTrouble] = useState('');
  const [enlarged, setEnlarged] = useState(1);
  const [measured, setMeasured] = useState<{ ratio: number; speed: number } | null>(null);
  const [saving, setSaving] = useState<{ share: number; seconds: number | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<Studio | null>(null);
  const moving = useRef(false);

  const change = (patch: Partial<Choice>) => {
    const next = { ...choice, ...patch };
    setChoice(next);
    try {
      localStorage.setItem(STORE, JSON.stringify(next));
    } catch {
      // Private windows may refuse; the choice then lasts as long as the page.
    }
  };

  useEffect(() => {
    const made = new Studio(host.current!, {
      onProgress: (s) => {
        setShare(s);
        setShown(true);
      },
      onProblem: setTrouble,
      onStand: setEnlarged,
      onMeasured: (ratio, speed) => setMeasured({ ratio, speed }),
    });
    view.current = made;
    setTrouble('');
    return () => {
      view.current = null;
      made.dispose();
    };
  }, [attempt]);

  const place = model.orientation.join();
  useEffect(() => {
    const solid = ready ? viewer.current?.solid() : null;
    if (solid) view.current?.setSubject(solid);
  }, [ready, loadedAt, place, model.units, attempt]);

  useEffect(() => {
    poses.set(model.id, pose);
    const shot: Shot = { ...choice, blur: Number(choice.blur), color: model.color, yaw: pose.yaw, pitch: pose.pitch, room: pose.room };
    view.current?.setShot(shot, moving.current);
    moving.current = false;
  }, [choice.scene, choice.time, choice.stuff, choice.shape, choice.blur, model.color, pose, attempt]);

  // Dragging turns the model and tilts the camera; the wheel and two fingers change the room around it.
  const scene = choice.scene;
  useEffect(() => {
    const el = host.current!;
    const fingers = new Map<number, { x: number; y: number }>();
    let spread = 0;
    const move = (patch: (p: typeof pose) => Partial<Pose>) => {
      moving.current = true;
      setPose((now) => ({ ...now, ...patch(now) }));
    };
    const zoom = (by: number) => move((p) => ({ room: Math.min(ROOMS.most, Math.max(ROOMS.least, (p.room + 0.5) * by - 0.5)) }));
    const turn = (dx: number, dy: number) =>
      move((p) => ({ yaw: (p.yaw + dx * 0.45) % 360, pitch: clampPitch((p.pitch ?? pitchOf({ scene, pitch: null } as Shot)) + dy * 0.3) }));
    const gap = () => {
      const [a, b] = [...fingers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const down = (event: PointerEvent) => {
      if (event.button || (event.target as HTMLElement).closest('button, a')) return;
      el.setPointerCapture(event.pointerId);
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (fingers.size === 2) spread = gap();
    };
    const drag = (event: PointerEvent) => {
      const last = fingers.get(event.pointerId);
      if (!last) return;
      const dx = event.clientX - last.x, dy = event.clientY - last.y;
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (fingers.size === 1) turn(dx, dy);
      else if (fingers.size === 2) {
        const now = gap();
        if (spread > 0 && now > 0) zoom(spread / now);
        spread = now;
      }
    };
    const up = (event: PointerEvent) => {
      fingers.delete(event.pointerId);
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      zoom(Math.exp(Math.min(120, Math.max(-120, event.deltaY * (event.deltaMode ? 30 : 1))) * 0.0012));
    };
    const key = (event: KeyboardEvent) => {
      const step = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, 10], ArrowDown: [0, -10] }[event.key];
      if (step) turn(step[0], step[1]);
      else if (event.key === '+' || event.key === '=') zoom(0.93);
      else if (event.key === '-') zoom(1.08);
      else return;
      event.preventDefault();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', drag);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('keydown', key);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', drag);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('keydown', key);
    };
  }, [scene]);

  const save = async () => {
    setSaving({ share: 0, seconds: null });
    try {
      const file = await view.current!.save(Number(choice.size), (done, seconds) => setSaving({ share: done, seconds }));
      if (file) download(file, `${model.name} ${SCENES.find((s) => s.id === choice.scene)!.label.toLowerCase()}`);
    } catch (error) {
      complain(error);
    }
    setSaving(null);
  };

  const failed = problem || trouble;
  const ratio = measured?.ratio ?? 1;
  const longest = Number(choice.size);
  const [w, h] = ratio >= 1 ? [longest, longest / ratio] : [longest * ratio, longest];

  return (
    <>
      <div
        className="stage darkroom"
        ref={host}
        tabIndex={0}
        role="application"
        aria-label={`Picture of ${model.name}. Arrow keys turn the model, plus and minus change the space around it.`}
        onDoubleClick={() => setPose((p) => ({ ...p, room: ROOMS.usual, pitch: null }))}
      >
        {failed ? (
          <div className="stage-note" role="alert">
            <strong>The picture could not be made</strong>
            {failed}
            {!problem && (
              <div className="stage-note-actions">
                <button type="button" className="button main" onClick={() => setAttempt((n) => n + 1)}>
                  Try again
                </button>
              </div>
            )}
          </div>
        ) : (
          !shown && (
            <div className="stage-note waiting" role="status">
              {ready ? 'Setting up the scene' : 'Preparing the model'}
            </div>
          )
        )}
        {saving ? (
          <div className="photo-progress" role="status">
            <span>
              Rendering {Math.round(saving.share * 100)}%{saving.seconds !== null && saving.seconds > 1 && `, about ${nice(saving.seconds)} left`}
            </span>
            <progress value={saving.share} />
            <button type="button" className="button small" onClick={() => view.current?.cancel()}>
              <X /> Cancel
            </button>
          </div>
        ) : (
          shown && share !== null && share > 0 && !failed && <progress className="photo-clearing" value={share} aria-label="The picture is getting clearer" />
        )}
      </div>

      {panel && (
        <section className="panel" aria-label="Render">
          <fieldset className="scenes" disabled={saving !== null}>
            <legend>Place</legend>
            <div>
              {SCENES.map((s) => (
                <label key={s.id} className={s.id === choice.scene ? 'on' : ''}>
                  <input type="radio" name="scene" checked={s.id === choice.scene} onChange={() => change({ scene: s.id })} />
                  <img src={PICTURES[s.id]} alt="" width={160} height={120} draggable={false} />
                  <span>{s.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="plain" disabled={saving !== null}>
            <Choices label="Light" value={choice.time} options={DAYLIGHTS} onChange={(time) => change({ time })} />
            <Choices label="Made of" value={choice.stuff} options={STUFFS} onChange={(stuff) => change({ stuff })} />
            <ModelColor model={model} />
            <Choices label="Background" value={choice.blur} options={BLURS} onChange={(blur) => change({ blur })} />
            <Choices label="Shape" value={choice.shape} options={SHAPES} onChange={(shape) => change({ shape })} />
            <Choices label="Size" value={choice.size} options={SIZES} onChange={(size) => change({ size })} />
          </fieldset>
          <p className="hint">
            {TOUCH.matches ? 'Drag the picture to turn the model. Use two fingers' : 'Drag the picture to turn the model. Scroll'} to change the space around it.
            {Math.abs(enlarged - 1) > 0.01 &&
              ` The model is shown ${enlarged > 1 ? `${+enlarged.toPrecision(2)} times larger` : `${+(1 / enlarged).toPrecision(2)} times smaller`} than it is, so that it suits its surroundings.`}
          </p>
          <div className="panel-foot">
            <button type="button" className="button main" disabled={!measured || saving !== null || failed !== ''} onClick={save}>
              <ImageDown /> Save picture
            </button>
            {measured && (
              <span>
                {Math.round(w)} × {Math.round(h)}, takes {nice(secondsFor(longest, ratio, measured.speed))}
              </span>
            )}
          </div>
        </section>
      )}
    </>
  );
}
