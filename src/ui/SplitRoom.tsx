import { ArrowDownUp, Check, FileArchive, Move3d, Scissors, Slice, Spline, SquareSplitHorizontal, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MM_PER, type Model, type SplitCut, type SplitPlan, type Vec3 } from '../../shared/types.ts';
import { add } from '../split/flat.ts';
import { Splitter, type SplitState, type SplitTool } from '../split/Splitter.ts';
import { download } from '../picture.ts';
import { complain, getState, patchModel, toast } from '../state.ts';
import { isLight, partColors } from '../viewer/colors.ts';
import { length, size, type DisplayUnit } from '../viewer/format.ts';
import type { Viewer } from '../viewer/Viewer.ts';
import { Choices, Segments, Switch } from './controls.tsx';
import { coverStage, TOUCH, useWide, ViewButtons } from './stage.tsx';

const START: SplitPlan = { pegs: true, gap: 0.2, cuts: [] };
const GAPS = [
  { id: '0.1', label: '0.1 mm' },
  { id: '0.2', label: '0.2 mm' },
  { id: '0.3', label: '0.3 mm' },
] as const;
const AXES = [
  { id: '0', label: 'Left, right' },
  { id: '1', label: 'Front, back' },
  { id: '2', label: 'Top, bottom' },
] as const;
const REACHES = [
  { id: 'whole', label: 'Right through' },
  { id: 'here', label: 'Only at the dot' },
] as const;
const LINES = [
  { id: 'straight', label: 'Straight' },
  { id: 'shape', label: 'Along the shape' },
] as const;
/** `dots` is true while there is a seam on the stage that can be moved. */
const HINTS: Record<SplitTool, (dots: boolean) => { text: string; more?: string }> = {
  limb: () => ({ text: `${TOUCH.matches ? 'Tap' : 'Click'} a leg, an arm or anything that sticks out` }),
  seam: (dots) => ({
    text: dots ? 'Drag a dot, or draw another line' : 'Draw where it should come apart',
    more: dots ? 'Drag next to the model to turn it' : 'The line finds the crease and goes around',
  }),
  draw: () => ({ text: 'Draw a line across the part to cut', more: `Turn the model with ${TOUCH.matches ? 'two fingers' : 'the right mouse button'}` }),
};
const MISSES: Record<SplitTool, string> = {
  limb: 'There is nothing to cut off there.',
  seam: 'Nothing would come off there. Draw along the place where a part should come off, from one side of it to the other.',
  draw: 'Draw a line right across the part, from one side to the other.',
};

/** Takes a model apart for printing: the tools for it on the stage, and what they made in the panel. */
export default function SplitRoom({ model, viewer, ready, loadedAt, unit, display, wire, onWire, panel, onSize }: {
  model: Model;
  viewer: React.RefObject<Viewer | null>;
  ready: boolean;
  /** Changes when the model on screen is loaded anew. */
  loadedAt: string;
  unit: DisplayUnit;
  display: string;
  wire: boolean;
  onWire: (on: boolean) => void;
  /** False when the panel is folded away and only the stage shows. */
  panel: boolean;
  onSize: () => void;
}) {
  const [tool, setTool] = useState<SplitTool | null>('limb');
  const [{ shown, problem, ideas }, setState] = useState<SplitState>({ shown: null, problem: '', ideas: { count: 0, looking: true } });
  const [selected, setSelected] = useState<string | null>(null);
  /** Whether the plane of the selected cut is out, to be moved by hand. */
  const [moving, setMoving] = useState(false);
  const [apart, setApart] = useState(true);
  /** Changes that are on screen but not saved yet, as while a slider is being moved. */
  const [draft, setDraft] = useState<SplitPlan | null>(null);
  const [zipping, setZipping] = useState(false);
  const splitter = useRef<Splitter | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const wide = useWide();
  const { id } = model;
  const plan = draft ?? model.split ?? START;

  const waiting = useRef<{ timer: number; plan: SplitPlan } | null>(null);
  const save = (next: SplitPlan) => {
    clearTimeout(waiting.current?.timer);
    waiting.current = null;
    setDraft(null);
    const nothing = !next.cuts.length && next.pegs === START.pegs && next.gap === START.gap;
    void patchModel(id, { split: nothing ? null : next });
  };
  const saveSoon = (next: SplitPlan) => {
    clearTimeout(waiting.current?.timer);
    waiting.current = { plan: next, timer: window.setTimeout(() => save(next), 500) };
    setDraft(next);
  };
  /** The newest plan, for things that happen later than the last render. */
  const newest = () => waiting.current?.plan ?? getState().models?.find((m) => m.id === id)?.split ?? START;

  const select = (cut: string | null) => {
    setSelected(cut);
    splitter.current?.select(cut);
    if (!cut) setMoving(false);
  };
  const chooseTool = (next: SplitTool | null) => {
    setTool(next);
    if (next) setMoving(false);
  };
  // A seam has its dots out for as long as seams can be drawn.
  const chosen = plan.cuts.find((c) => c.id === selected);
  const grabbed = chosen && (chosen.seam ? tool === 'seam' : moving) ? chosen.id : null;
  const adjust = useRef<(place: Pick<SplitCut, 'at' | 'normal' | 'seam'>) => void>(() => {});
  adjust.current = (place) => {
    if (grabbed) saveSoon(change(grabbed, place));
  };

  useEffect(() => {
    const made = new Splitter(viewer.current!, {
      onState: setState,
      onCut: (cuts) => {
        const now = newest();
        save({ ...now, cuts: [...now.cuts, ...cuts] });
        select(cuts[cuts.length - 1].id);
      },
      onMiss: (missed) => {
        navigator.vibrate?.([10, 40, 10]);
        toast(MISSES[missed]);
      },
      onAdjust: (place) => adjust.current(place),
    });
    splitter.current = made;
    return () => {
      splitter.current = null;
      made.dispose();
      if (waiting.current) save(waiting.current.plan);
    };
  }, []);

  const key = JSON.stringify(plan);
  useEffect(() => splitter.current?.build(plan), [key]);
  useEffect(() => splitter.current?.paintColor(model.color), [model.color]);
  useEffect(() => splitter.current?.setTool(tool), [tool]);
  useEffect(() => splitter.current?.setDisplay(display), [display]);
  // A plane is moved through the model as a whole, and a seam is drawn on all of it.
  const whole = grabbed !== null || tool === 'seam';
  useEffect(() => splitter.current?.setApart(apart && !whole), [apart, whole]);
  useEffect(() => splitter.current?.adjust(grabbed), [grabbed, chosen?.seam !== undefined]);
  const place = model.orientation.join();
  useEffect(() => {
    if (!ready) return;
    // The stage puts the model in its place first.
    const timer = setTimeout(() => splitter.current?.open());
    return () => clearTimeout(timer);
  }, [ready, loadedAt, place, model.units]);

  useEffect(() => {
    const cover = () => coverStage(viewer.current, stage.current!, wide);
    cover();
    const watch = new ResizeObserver(cover);
    watch.observe(stage.current!);
    return () => watch.disconnect();
  }, [wide]);

  const change = (cut: string, patch: Partial<SplitCut>): SplitPlan => ({ ...plan, cuts: plan.cuts.map((c) => (c.id === cut ? { ...c, ...patch } : c)) });
  const undo = (before: SplitPlan) => ({ label: 'Undo', run: () => void patchModel(id, { split: before }) });
  const remove = (cut: string) => {
    save({ ...plan, cuts: plan.cuts.filter((c) => c.id !== cut) });
    select(null);
    toast('Cut removed.', undo(plan));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest('input:not([type=radio]):not([type=checkbox]):not([type=range]), textarea, select, dialog')) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Escape') {
        setTool(null);
        if (moving) setMoving(false);
        else select(null);
      } else if (event.key.toLowerCase() === 'f') viewer.current?.fit();
      else if ((event.key === 'Delete' || event.key === 'Backspace') && selected) remove(selected);
      else return;
      event.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const addPlane = () => {
    const cut = splitter.current!.straight();
    save({ ...plan, cuts: [...plan.cuts, cut] });
    setTool(null);
    select(cut.id);
    setMoving(true);
  };

  const cutAll = () => {
    const cuts = splitter.current!.all();
    save({ ...plan, cuts: [...plan.cuts, ...cuts] });
    select(null);
    setTool(null);
    toast(cuts.length === 1 ? 'One cut made.' : `${cuts.length} cuts made.`, undo(plan));
  };

  const downloadParts = async () => {
    setZipping(true);
    try {
      download(await splitter.current!.zip(model.name), `${model.name} parts`);
    } catch (error) {
      complain(error);
    }
    setZipping(false);
  };

  const parts = shown?.parts ?? [];
  const colors = partColors(model.color, parts.length);
  const chip = (part: number) => (
    <i key={part} className="part-number" style={{ background: colors[part], color: colors[part] && isLight(colors[part]) ? '#16302b' : '#fff' }}>
      {part + 1}
    </i>
  );
  const infoOf = (cut: string) => {
    const i = shown?.plan.cuts.findIndex((c) => c.id === cut) ?? -1;
    return i < 0 ? null : shown!.cuts[i];
  };
  const hint = tool && !problem ? HINTS[tool](grabbed !== null) : null;
  const suggestions = ideas.count > 0 && (
    <div className="ideas" role="status">
      <p>
        <b>{plan.cuts.length ? `${ideas.count} more good ${ideas.count === 1 ? 'place' : 'places'} to cut` : `${ideas.count} good ${ideas.count === 1 ? 'place' : 'places'} to cut`}</b>
        {ideas.looking ? 'Still looking for more.' : `They follow creases, so the seams hardly show. ${TOUCH.matches ? 'Tap' : 'Click'} a plus on the model to take one.`}
      </p>
      <button type="button" className="button small" onClick={cutAll}>
        <Scissors /> {ideas.count === 1 ? 'Cut there' : `Cut all ${ideas.count}`}
      </button>
    </div>
  );

  return (
    <>
      <div className="stage over" ref={stage}>
        {grabbed && !tool && (
          <div className="stage-hint" role="status">
            <span>
              Move and tilt the plane
              <small>Arrow to move, ring to tilt, dot to slide</small>
            </span>
            <button type="button" aria-label="Done" title="Done" onClick={() => setMoving(false)}>
              <Check />
            </button>
          </div>
        )}
        {hint && (
          <div className="stage-hint" role="status">
            <span>
              {hint.text}
              {hint.more && <small>{hint.more}</small>}
            </span>
            <button type="button" aria-label="Stop" onClick={() => setTool(null)}>
              <X />
            </button>
          </div>
        )}
        <div className="tools" role="toolbar" aria-label="Cutting tools">
          <button type="button" disabled={!shown} aria-pressed={tool === 'limb'} title="Take off what you click" onClick={() => chooseTool(tool === 'limb' ? null : 'limb')}>
            <Scissors />
            <span>Limb</span>
          </button>
          <button type="button" disabled={!shown} aria-pressed={tool === 'seam'} title="Draw a seam that follows the shape of the model" onClick={() => chooseTool(tool === 'seam' ? null : 'seam')}>
            <Spline />
            <span>Seam</span>
          </button>
          <button type="button" disabled={!shown} aria-pressed={tool === 'draw'} title="Cut straight through along a line you draw" onClick={() => chooseTool(tool === 'draw' ? null : 'draw')}>
            <Slice />
            <span>Knife</span>
          </button>
          <button type="button" disabled={!shown} title="Put a plane through the model and move it to where you want the cut" onClick={addPlane}>
            <SquareSplitHorizontal />
            <span>Plane</span>
          </button>
        </div>
        <ViewButtons viewer={viewer} wire={wire} onWire={onWire} />
      </div>

      {panel && (
        <section className="panel" aria-label="Split">
          {problem && (
            <p className="notice" role="alert">
              {problem}
            </p>
          )}
          {plan.cuts.length === 0 ? (
            <div className="panel-empty">
              <p>
                Take the model apart to print it bigger. {TOUCH.matches ? 'Tap' : 'Click'} a leg and it comes off, with a square peg on one side and a
                matching hole on the other.
              </p>
              <p>Download all parts as STL files when you are done.</p>
              {suggestions || (!problem && <p className="hint" role="status">{ideas.looking ? 'Looking for good places to cut.' : 'Nothing stands out to cut off. Draw your own line with Seam or Knife.'}</p>)}
            </div>
          ) : (
            <>
              <Segments
                label="Show the parts"
                value={apart && !whole ? 'apart' : 'together'}
                options={[
                  { id: 'apart', label: 'Apart' },
                  { id: 'together', label: 'Together' },
                ]}
                onChange={(value) => {
                  setApart(value === 'apart');
                  if (value !== 'apart') return;
                  setMoving(false);
                  if (tool === 'seam') setTool(null);
                }}
              />
              {suggestions}
              <ul className="measures">
                {plan.cuts.map((cut, i) => {
                  const on = cut.id === selected;
                  const info = infoOf(cut.id);
                  return (
                    <li key={cut.id} className={on ? 'on' : ''}>
                      <button type="button" className="measure" aria-expanded={on} onClick={() => select(on ? null : cut.id)}>
                        <Scissors aria-hidden />
                        <span>Cut {i + 1}</span>
                        <span className="cut-between">
                          {info && (info.state === 'done' ? [...new Set(info.sides.flatMap((s) => [s.up, s.down]))].sort((a, b) => a - b).map(chip) : 'No new part')}
                        </span>
                      </button>
                      <button type="button" className="icon-button" aria-label={`Remove cut ${i + 1}`} onClick={() => remove(cut.id)}>
                        <Trash2 />
                      </button>
                      {on && (
                        <CutEditor
                          cut={cut}
                          info={info}
                          pegs={plan.pegs}
                          mm={MM_PER[model.units]}
                          unit={unit}
                          splitter={splitter}
                          moving={grabbed === cut.id}
                          onGrab={(on) => {
                            if (cut.seam) return setTool(on ? 'seam' : null);
                            setMoving(on);
                            if (on) setTool(null);
                          }}
                          onLine={async (along) => {
                            if (!along) return save(change(cut.id, { seam: undefined }));
                            const better = await splitter.current!.hide(cut).catch(() => null);
                            if (better) save({ ...newest(), cuts: newest().cuts.map((c) => (c.id === cut.id ? { ...c, ...better } : c)) });
                            else toast('There is no crease close to this cut. Draw a line with Seam instead.');
                          }}
                          onMove={(at) => saveSoon(change(cut.id, { at }))}
                          onTurn={(normal) => save(change(cut.id, { normal }))}
                          onReach={(whole) => save(change(cut.id, { whole: whole || undefined }))}
                          onSwap={(peg) => save(change(cut.id, { peg }))}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
              {parts.length > 1 && (
                <ul className="parts" aria-label="Parts">
                  {parts.map((p, i) => (
                    <li key={i}>
                      {chip(i)}
                      <span>Part {i + 1}</span>
                      <b>{p.map((v) => length(v, unit, false).replace(/(\.\d)\d+$/, '$1')).join(' × ')} {unit}</b>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <div className="whole-size">
            <span>
              The whole model is <b>{size(model, unit)}</b>
            </span>
            <button type="button" className="button small" onClick={onSize}>
              Change size
            </button>
          </div>
          {plan.cuts.length > 0 && (
            <>
              <Switch
                label="Pegs and holes"
                hint="Square, and narrower at the tip, so the parts slide together."
                value={plan.pegs}
                onChange={(pegs) => save({ ...plan, pegs })}
              />
              {plan.pegs && (
                <div className="peg-gap">
                  <Choices label="Gap around the pegs" value={String(plan.gap)} options={GAPS} onChange={(gap) => save({ ...plan, gap: Number(gap) })} />
                  <p className="hint">0.2 mm fits on most printers. Take more if your parts come out tight.</p>
                </div>
              )}
              {plan.cuts.length > 1 && (
                <div className="row-actions">
                  <button
                    type="button"
                    className="button small"
                    onClick={() => {
                      save({ ...plan, cuts: [] });
                      select(null);
                      toast('All cuts removed.', undo(plan));
                    }}
                  >
                    Remove all cuts
                  </button>
                </div>
              )}
              <div className="panel-foot">
                <button type="button" className="button main" disabled={parts.length < 2 || zipping} onClick={downloadParts}>
                  <FileArchive /> {zipping ? 'Packing the parts' : 'Download parts'}
                </button>
                <span>{parts.length > 1 ? `ZIP with ${parts.length} STL files` : 'Nothing has come off yet'}</span>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}

const NOTES = {
  attached: 'The two sides still hang together somewhere else. Cut there too, and they come apart.',
  missed: 'There is nothing to cut here. Move it, or remove it.',
  crumb: 'Next to nothing would come off here. Move it, or remove it.',
};

function CutEditor({ cut, info, pegs, mm, unit, splitter, moving, onGrab, onLine, onMove, onTurn, onReach, onSwap }: {
  cut: SplitCut;
  info: NonNullable<SplitState['shown']>['cuts'][number] | null;
  pegs: boolean;
  mm: number;
  unit: DisplayUnit;
  splitter: React.RefObject<Splitter | null>;
  /** Whether the plane, or the dots on the seam, are out on the stage. */
  moving: boolean;
  onGrab: (on: boolean) => void;
  /** Whether it should follow the shape of the model, or go straight on. */
  onLine: (along: boolean) => Promise<void> | void;
  onMove: (at: Vec3) => void;
  onTurn: (normal: Vec3) => void;
  onReach: (whole: boolean) => void;
  onSwap: (peg: 'up' | 'down') => void;
}) {
  // The slider counts from where the cut was when it was opened or turned.
  const direction = cut.normal.join();
  const [start, setStart] = useState({ at: cut.at, direction });
  if (start.direction !== direction) setStart({ at: cut.at, direction });
  const moved = add(cut.at, start.at, -1).reduce((sum, v, k) => sum + v * cut.normal[k], 0) * mm;
  const [low, high] = splitter.current?.reach({ ...cut, at: start.at }) ?? [-1, 1];
  // By hand it can go further.
  const least = Math.min(low, moved), most = Math.max(high, moved);
  const axis = splitter.current?.axisOf(cut) ?? -1;
  const note =
    info && (info.state !== 'done' ? NOTES[info.state]
    : !pegs ? null
    : !info.peg ? 'Too thin for a peg. Glue these parts together.'
    : cut.peg && info.peg !== cut.peg ? 'The peg only fits on this side.'
    : null);
  const [looking, setLooking] = useState(false);
  return (
    <div className="cut-editor">
      {!cut.whole && (
        <Segments
          label="Seam"
          value={cut.seam || looking ? 'shape' : 'straight'}
          options={LINES}
          onChange={async (line) => {
            setLooking(line === 'shape');
            await onLine(line === 'shape');
            setLooking(false);
          }}
        />
      )}
      <button type="button" className="button small" aria-pressed={moving} onClick={() => onGrab(!moving)}>
        {cut.seam ? <Spline /> : <Move3d />} {cut.seam ? 'Move the line by hand' : 'Move and tilt by hand'}
      </button>
      {!cut.seam && (moving || cut.whole) && (
        <>
          {/* None of them is chosen while the plane stands at an angle. */}
          <Segments label="Direction" value={String(axis) as '0' | '1' | '2'} options={AXES} onChange={(next) => onTurn(splitter.current!.facing(Number(next)))} />
          <Segments label="How far it cuts" value={cut.whole ? 'whole' : 'here'} options={REACHES} onChange={(to) => onReach(to === 'whole')} />
        </>
      )}
      {!cut.seam && <label className="slider">
        <span>
          Move <b>{`${moved > 0.005 ? '+' : ''}${length(Math.abs(moved) < 0.005 ? 0 : moved, unit)}`}</b>
        </span>
        <input
          type="range"
          min={least}
          max={most}
          step={(most - least) / 500}
          value={moved}
          style={{ '--at': `${((moved - least) / (most - least)) * 100}%` } as React.CSSProperties}
          onChange={(event) => onMove(add(start.at, cut.normal, Number(event.target.value) / mm))}
        />
      </label>}
      {note && <p className="hint">{note}</p>}
      {info?.peg && (
        <button type="button" className="button small" onClick={() => onSwap(info.peg === 'up' ? 'down' : 'up')}>
          <ArrowDownUp /> Swap peg and hole
        </button>
      )}
    </div>
  );
}
