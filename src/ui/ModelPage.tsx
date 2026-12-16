import {
  ArrowLeft,
  BrickWall,
  Circle,
  Download,
  Info,
  LockKeyhole,
  Maximize,
  Palette,
  Printer,
  Ruler,
  TriangleRight,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Measurement, Model } from '../../shared/types.ts';
import { MM_PER } from '../../shared/types.ts';
import { api } from '../api.ts';
import { go, link } from '../router.ts';
import { complain, getState, patchModel, toast, useApp } from '../state.ts';
import { queueThumb } from '../thumbs.ts';
import { TOOLS, valueOf, type MeasureTool, type Tool } from '../viewer/measure.ts';
import type { Samples } from '../viewer/mesh-core.ts';
import { Viewer, type Section, type ViewName } from '../viewer/Viewer.ts';
import { DetailsPanel } from './DetailsPanel.tsx';
import { LookPanel } from './LookPanel.tsx';
import { MeasurePanel } from './MeasurePanel.tsx';
import { PrintPanel } from './PrintPanel.tsx';
import { UnlockDialog } from './UnlockDialog.tsx';

type Panel = 'print' | 'measure' | 'look' | 'details';
const PANELS: { id: Panel; label: string; icon: LucideIcon }[] = [
  { id: 'print', label: 'Print', icon: Printer },
  { id: 'measure', label: 'Measure', icon: Ruler },
  { id: 'look', label: 'Look', icon: Palette },
  { id: 'details', label: 'Details', icon: Info },
];
export const TOOL_ICONS: Record<MeasureTool, LucideIcon> = {
  distance: Ruler,
  thickness: BrickWall,
  angle: TriangleRight,
  circle: Circle,
};

const WIDE = matchMedia('(min-width: 900px)');
const TOUCH = matchMedia('(pointer: coarse)');

function useWide() {
  const [wide, setWide] = useState(WIDE.matches);
  useEffect(() => {
    const change = () => setWide(WIDE.matches);
    WIDE.addEventListener('change', change);
    return () => WIDE.removeEventListener('change', change);
  }, []);
  return wide;
}

export function ModelPage({ id }: { id: string }) {
  const model = useApp((s) => s.models?.find((m) => m.id === id));
  const session = useApp((s) => s.session)!;
  const [unlocking, setUnlocking] = useState(false);
  if (model) return <Workbench key={id} model={model} />;
  return (
    <main className="missing">
      <div className="empty">
        <h1>This model is not here</h1>
        <p>
          It may have been deleted{session.privateEnabled && !session.privateUnlocked ? ', or it is private and needs the private password' : ''}.
        </p>
        <div className="empty-actions">
          <a className="button main" {...link('/')}>
            Back to all models
          </a>
          {session.privateEnabled && !session.privateUnlocked && (
            <button type="button" className="button" onClick={() => setUnlocking(true)}>
              Show private models
            </button>
          )}
        </div>
      </div>
      {unlocking && <UnlockDialog onClose={() => setUnlocking(false)} />}
    </main>
  );
}

function Workbench({ model }: { model: Model }) {
  const settings = useApp((s) => s.settings);
  const wide = useWide();
  const [panel, setPanel] = useState<Panel | null>(WIDE.matches ? 'print' : null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [draft, setDraft] = useState<{ step: number; preview: Measurement | null }>({ step: 0, preview: null });
  const [selected, setSelected] = useState<string | null>(null);
  const [section, setSection] = useState<Section | null>(null);
  const [loading, setLoading] = useState<number | null>(0);
  const [problem, setProblem] = useState('');
  const [ready, setReady] = useState(false);
  const [openEdges, setOpenEdges] = useState(0);
  const [samples, setSamples] = useState<Samples | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const print = model.print ?? settings.print;
  const { id } = model;

  useEffect(() => {
    document.title = `${model.name} - Meshelf`;
  }, [model.name]);

  // The viewer lives as long as the page; everything after this only updates it.
  useEffect(() => {
    let gone = false;
    let v: Viewer;
    try {
      v = new Viewer(host.current!, {
        onDraft: setDraft,
        onMeasure: (measurement) => {
          const now = getState().models?.find((m) => m.id === id);
          if (now) void patchModel(id, { measurements: [...now.measurements, measurement] });
          setSelected(measurement.id);
        },
        onLay: (orientation) => {
          void patchModel(id, { orientation });
          setTool(null);
        },
        onMiss: () => TOUCH.matches && navigator.vibrate?.([10, 40, 10]),
      });
    } catch {
      setLoading(null);
      setProblem('This browser cannot show 3D graphics. Turn on hardware acceleration in its settings, or try another browser.');
      return;
    }
    viewer.current = v;
    const s = getState().settings;
    v.setLook(s.look, s.displayUnit, (model.print ?? s.print).filament.layerHeight);
    v.setPlacement(model);
    v.setMeasurements(model.measurements, null);
    api
      .file(id, model.size, (share) => !gone && setLoading(share))
      .then((buffer) => (gone ? null : v.load(buffer)))
      .then(async (loaded) => {
        if (!loaded || gone) return;
        setLoading(null);
        setOpenEdges(loaded.openEdges);
        await loaded.searchable;
        if (!gone) setReady(true);
      })
      .catch((error: Error) => {
        if (gone) return;
        setLoading(null);
        setProblem(error.message);
      });
    return () => {
      gone = true;
      viewer.current = null;
      v.dispose();
    };
  }, [id]);

  const placement = model.orientation.join();
  const measuring = panel === 'measure';
  useEffect(() => {
    const stage = host.current!.parentElement!;
    const tools = stage.querySelector<HTMLElement>('.tools');
    const views = stage.querySelector<HTMLElement>('.views');
    viewer.current?.setCovered({
      left: wide && tools ? tools.offsetLeft + tools.offsetWidth + 8 : 8,
      right: 8,
      top: 8,
      bottom: views ? stage.clientHeight - views.offsetTop + 4 : 8,
    });
  }, [wide, measuring]);
  useEffect(() => viewer.current?.setPlacement(model), [placement, model.units, model.color]);
  useEffect(
    () => viewer.current?.setLook(settings.look, settings.displayUnit, print.filament.layerHeight),
    [settings.look, settings.displayUnit, print.filament.layerHeight],
  );
  useEffect(() => viewer.current?.setMeasurements(model.measurements, selected), [model.measurements, selected]);
  useEffect(() => viewer.current?.setTool(tool), [tool]);
  useEffect(() => viewer.current?.setSection(section), [section]);

  useEffect(() => {
    if (!ready) return;
    let stale = false;
    setSamples(null);
    viewer.current?.samples().then((s) => !stale && setSamples(s), () => {});
    return () => {
      stale = true;
    };
  }, [ready, placement, model.units]);

  // The picture in the library follows the colour and position, once you are done changing them.
  const pictured = useRef(`${placement}|${model.color}`);
  const current = `${placement}|${model.color}`;
  const latest = useRef(current);
  latest.current = current;
  useEffect(
    () => () => {
      if (latest.current !== pictured.current) queueThumb({ id });
    },
    [id],
  );

  const choosePanel = (next: Panel) => {
    const value = !wide && panel === next ? null : next;
    setPanel(value);
    if (value !== 'measure' && !wide) setTool(null);
  };
  const chooseTool = useCallback((next: Tool | null) => {
    setTool((now) => (now === next ? null : next));
    setSelected(null);
  }, []);

  const removeMeasurement = (mid: string) => {
    const gone = model.measurements.find((m) => m.id === mid);
    void patchModel(id, { measurements: model.measurements.filter((m) => m.id !== mid) });
    setSelected(null);
    if (gone) {
      toast('Measurement removed.', {
        label: 'Undo',
        run: () => {
          const now = getState().models?.find((m) => m.id === id);
          if (now) void patchModel(id, { measurements: [...now.measurements, gone] });
        },
      });
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest('input:not([type=radio]):not([type=checkbox]):not([type=range]), textarea, select, dialog')) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const shortcut = TOOLS.find((t) => t.key.toLowerCase() === event.key.toLowerCase());
      if (shortcut && ready) {
        chooseTool(shortcut.id);
        if (wide) setPanel('measure');
      } else if (event.key === 'Escape') {
        if (!viewer.current?.undoPoint()) {
          setTool(null);
          setSelected(null);
        }
      } else if (event.key.toLowerCase() === 'f') viewer.current?.fit();
      else if ((event.key === 'Delete' || event.key === 'Backspace') && selected) removeMeasurement(selected);
      else return;
      event.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const saveImage = async (transparent: boolean, overlay: boolean) => {
    try {
      const longest = Math.max(host.current!.clientWidth, host.current!.clientHeight);
      const image = await viewer.current!.snapshot({ scale: 3840 / longest, transparent, overlay, type: 'image/png' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(image);
      a.download = `${model.name.replace(/[\\/:*?"<>|]/g, '-')}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (error) {
      complain(error);
    }
  };

  const shown = TOOLS.find((t) => t.id === tool);
  const hint = tool === 'lay' ? 'Pick the face that should lie on the plate' : shown?.hint[Math.min(draft.step, shown.hint.length - 1)];

  return (
    <div className={panel ? 'workbench' : 'workbench closed'}>
      <header className="bench-head">
        <a className="icon-button" aria-label="Back to all models" {...link('/')}>
          <ArrowLeft />
        </a>
        <h1>
          {model.private && <LockKeyhole aria-label="Private" />}
          <span>{model.name}</span>
        </h1>
        <ul className="bench-tags">
          {model.tags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
        <a className="icon-button" aria-label="Download the STL file" href={api.fileUrl(id)} download={model.fileName}>
          <Download />
        </a>
      </header>

      <div className="stage" data-busy={loading !== null || undefined}>
        <div className="stage-view" ref={host} role="img" aria-label={`3D view of ${model.name}`} />
        {loading !== null && (
          <div className="stage-note" role="status">
            {loading < 1 ? `Loading ${Math.round(loading * 100)}%` : 'Preparing the model'}
          </div>
        )}
        {problem && (
          <div className="stage-note" role="alert">
            <strong>The model could not be shown</strong>
            {problem}
            <a className="button" href={api.fileUrl(id)} download={model.fileName}>
              Download the STL instead
            </a>
          </div>
        )}

        {hint && (
          <div className="stage-hint" role="status">
            <span>
              {draft.preview ? <strong>{valueOf(draft.preview, MM_PER[model.units], settings.displayUnit)}</strong> : hint}
              {TOUCH.matches && !draft.preview && tool !== 'lay' && <small>Hold your finger down for a magnifier</small>}
            </span>
            <button type="button" aria-label="Stop" onClick={() => setTool(null)}>
              <X />
            </button>
          </div>
        )}

        {(wide || panel === 'measure') && (
          <div className="tools" role="toolbar" aria-label="Measuring tools">
            {TOOLS.map((t) => {
              const Icon = TOOL_ICONS[t.id];
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={!ready}
                  aria-pressed={tool === t.id}
                  title={`${t.label} (${t.key})`}
                  onClick={() => {
                    chooseTool(t.id);
                    if (wide && tool !== t.id) setPanel('measure');
                  }}
                >
                  <Icon />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        )}
        <ViewButtons viewer={viewer} />
      </div>

      <nav className="panel-tabs" aria-label="Panels">
        {PANELS.map(({ id: p, label, icon: Icon }) => (
          <button key={p} type="button" aria-pressed={panel === p} onClick={() => choosePanel(p)}>
            <Icon />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {panel && (
        <section className="panel" aria-label={PANELS.find((p) => p.id === panel)!.label}>
          {panel === 'print' && <PrintPanel model={model} print={print} samples={samples} openEdges={openEdges} failed={problem !== ''} />}
          {panel === 'measure' && (
            <MeasurePanel
              model={model}
              unit={settings.displayUnit}
              selected={selected}
              onSelect={(mid) => setSelected(mid === selected ? null : mid)}
              onRemove={removeMeasurement}
              onClear={() => {
                const before = model.measurements;
                void patchModel(id, { measurements: [] });
                setSelected(null);
                toast('All measurements removed.', { label: 'Undo', run: () => void patchModel(id, { measurements: before }) });
              }}
            />
          )}
          {panel === 'look' && <LookPanel model={model} section={section} onSection={setSection} onSaveImage={saveImage} ready={ready} />}
          {panel === 'details' && (
            <DetailsPanel
              model={model}
              openEdges={openEdges}
              samples={samples}
              laying={tool === 'lay'}
              ready={ready}
              onLay={() => chooseTool('lay')}
              onTrashed={() => go('/')}
            />
          )}
        </section>
      )}
    </div>
  );
}

const VIEWS: { id: ViewName; back: ViewName; label: string; other: string }[] = [
  { id: 'top', back: 'bottom', label: 'Top', other: 'Bottom' },
  { id: 'front', back: 'back', label: 'Front', other: 'Back' },
  { id: 'right', back: 'left', label: 'Right', other: 'Left' },
];

/** Pressing a view twice looks from the opposite side. */
function ViewButtons({ viewer }: { viewer: React.RefObject<Viewer | null> }) {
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
