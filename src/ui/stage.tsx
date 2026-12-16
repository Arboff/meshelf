import { BrickWall, Circle, Maximize, Ruler, TriangleRight, X, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { MM_PER, type Measurement, type Unit } from '../../shared/types.ts';
import type { DisplayUnit } from '../viewer/format.ts';
import { TOOLS, valueOf, type MeasureTool, type Tool } from '../viewer/measure.ts';
import type { Viewer, ViewName } from '../viewer/Viewer.ts';

export const TOUCH = matchMedia('(pointer: coarse)');
export const TOOL_ICONS: Record<MeasureTool, LucideIcon> = {
  distance: Ruler,
  thickness: BrickWall,
  angle: TriangleRight,
  circle: Circle,
};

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
  const views = stage.querySelector<HTMLElement>('.views');
  viewer?.setCovered({
    left: wide && tools ? tools.offsetLeft + tools.offsetWidth + 8 : 8,
    right: 8,
    top: 8,
    bottom: views ? stage.clientHeight - views.offsetTop + 4 : 8,
  });
}

const VIEWS: { id: ViewName; back: ViewName; label: string; other: string }[] = [
  { id: 'top', back: 'bottom', label: 'Top', other: 'Bottom' },
  { id: 'front', back: 'back', label: 'Front', other: 'Back' },
  { id: 'right', back: 'left', label: 'Right', other: 'Left' },
];

/** Pressing a view twice looks from the opposite side. */
export function ViewButtons({ viewer }: { viewer: React.RefObject<Viewer | null> }) {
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
    </div>
  );
}
