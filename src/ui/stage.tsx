import { BrickWall, Circle, Grid3x3, Maximize, Ruler, TriangleRight, X, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { MM_PER, type Measurement, type Unit } from '../../shared/types.ts';
import type { DisplayUnit } from '../viewer/format.ts';
import { TOOLS, valueOf, type MeasureTool, type Tool } from '../viewer/measure.ts';
import type { Viewer, ViewName } from '../viewer/Viewer.ts';

export const TOUCH = matchMedia('(pointer: coarse)');
export const WIDE = matchMedia('(min-width: 900px)');

export function useWide() {
  const [wide, setWide] = useState(WIDE.matches);
  useEffect(() => {
    const change = () => setWide(WIDE.matches);
    WIDE.addEventListener('change', change);
    return () => WIDE.removeEventListener('change', change);
  }, []);
  return wide;
}

export const TOOL_ICONS: Record<MeasureTool, LucideIcon> = {
  distance: Ruler,
  thickness: BrickWall,
  angle: TriangleRight,
  circle: Circle,
};

/** What stands in for the model until it is there, or says why it is not. */
export function StageNote({ loading, problem, picture, file, onRetry }: {
  loading: number | null;
  problem: string;
  picture?: string;
  file?: string;
  onRetry?: () => void;
}) {
  if (problem) {
    return (
      <div className="stage-note" role="alert">
        <strong>The model could not be shown</strong>
        {problem}
        <div className="stage-note-actions">
          {onRetry && (
            <button type="button" className="button main" onClick={onRetry}>
              Try again
            </button>
          )}
          {file && (
            <a className="button" href={file} download>
              Download the STL
            </a>
          )}
        </div>
      </div>
    );
  }
  if (loading === null) return null;
  return (
    <>
      {picture && <img className="stage-picture" src={picture} alt="" />}
      <div className="stage-note waiting" role="status">
        {loading < 1 ? `Loading ${Math.round(loading * 100)}%` : 'Preparing the model'}
      </div>
    </>
  );
}

/** Says what to pick next, and shows the size while the last point is being placed. */
export function StageHint({ tool, draft, units, displayUnit, onStop }: {
  tool: Tool | null;
  draft: { step: number; preview: Measurement | null };
  units: Unit;
  displayUnit: DisplayUnit;
  onStop: () => void;
}) {
  const shown = TOOLS.find((t) => t.id === tool);
  const hint = tool === 'lay' ? 'Pick the face that should lie on the plate' : shown?.hint[Math.min(draft.step, shown.hint.length - 1)];
  if (!hint) return null;
  return (
    <div className="stage-hint" role="status">
      <span>
        {draft.preview ? <strong>{valueOf(draft.preview, MM_PER[units], displayUnit)}</strong> : hint}
        {TOUCH.matches && !draft.preview && tool !== 'lay' && <small>Hold your finger down for a magnifier</small>}
      </span>
      <button type="button" aria-label="Stop" onClick={onStop}>
        <X />
      </button>
    </div>
  );
}

export function MeasureTools({ tool, ready, onTool }: { tool: Tool | null; ready: boolean; onTool: (tool: MeasureTool) => void }) {
  return (
    <div className="tools" role="toolbar" aria-label="Measuring tools">
      {TOOLS.map((t) => {
        const Icon = TOOL_ICONS[t.id];
        return (
          <button key={t.id} type="button" disabled={!ready} aria-pressed={tool === t.id} title={`${t.label} (${t.key})`} onClick={() => onTool(t.id)}>
            <Icon />
            <span>{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Tells the viewer which edges are under buttons, so the model is centred in what is left. */
export function coverStage(viewer: Viewer | null, stage: HTMLElement, wide: boolean) {
  const tools = stage.querySelector<HTMLElement>('.tools');
  const views = stage.querySelector<HTMLElement>('.views, .player');
  // On a narrow screen a card in the corner takes up most of the width.
  const card = wide ? null : stage.querySelector<HTMLElement>('.lcd, .legend');
  // Beside it there is more room than below it once a panel takes half of the screen.
  const beside = card !== null && card.offsetWidth < stage.clientWidth / 2 && stage.clientHeight < 500;
  viewer?.setCovered({
    left: beside ? card.offsetLeft + card.offsetWidth : wide && tools ? tools.offsetLeft + tools.offsetWidth + 8 : 8,
    right: 8,
    top: card && !beside ? card.offsetTop + card.offsetHeight + 4 : 8,
    bottom: views ? stage.clientHeight - views.offsetTop + 4 : 8,
  });
}

const VIEWS: { id: ViewName; back: ViewName; label: string; other: string }[] = [
  { id: 'top', back: 'bottom', label: 'Top', other: 'Bottom' },
  { id: 'front', back: 'back', label: 'Front', other: 'Back' },
  { id: 'right', back: 'left', label: 'Right', other: 'Left' },
];

/** Pressing a view twice looks from the opposite side. */
export function ViewButtons({ viewer, wire, onWire }: { viewer: React.RefObject<Viewer | null>; wire: boolean; onWire: (on: boolean) => void }) {
  const [flipped, setFlipped] = useState<ViewName | null>(null);
  const [last, setLast] = useState<ViewName | null>(null);
  return (
    <div className="views" role="toolbar" aria-label="Views">
      <button
        type="button"
        onClick={() => {
          viewer.current?.view('iso');
          setLast(null);
          setFlipped(null);
        }}
      >
        3D
      </button>
      {VIEWS.map((v) => {
        const back = flipped === v.id;
        return (
          <button
            key={v.id}
            type="button"
            title={last === v.id ? `Press again for ${back ? v.label : v.other}` : undefined}
            onClick={() => {
              const other = last === v.id && !back;
              viewer.current?.view(other ? v.back : v.id);
              setFlipped(other ? v.id : null);
              setLast(v.id);
            }}
          >
            {back ? v.other : v.label}
          </button>
        );
      })}
      <button type="button" aria-label="Fit the model in view" title="Fit (F)" onClick={() => viewer.current?.fit()}>
        <Maximize />
      </button>
      <button type="button" aria-label="Wireframe" aria-pressed={wire} title="Wireframe (W)" onClick={() => onWire(!wire)}>
        <Grid3x3 />
      </button>
    </div>
  );
}
