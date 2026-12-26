import { ArrowLeft, Aperture, Download, Info, Link2, LockKeyhole, Palette, Printer, Ruler, Scissors, type LucideIcon } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { isOriginal, isUnturned } from '../../shared/scale.ts';
import type { Measurement, Model, Vec3 } from '../../shared/types.ts';
import { api } from '../api.ts';
import { folderUrl, lastFolder } from '../folders.ts';
import { fetchMesh } from '../meshes.ts';
import { download } from '../picture.ts';
import { go, link } from '../router.ts';
import { changeSettings, complain, getState, patchModel, toast, useApp } from '../state.ts';
import { useDark } from '../theme.ts';
import { queueThumb } from '../thumbs.ts';
import { part } from '../update.ts';
import { TOOLS, type Tool } from '../viewer/measure.ts';
import type { Samples } from '../viewer/mesh-core.ts';
import { borrowViewer, returnViewer } from '../viewer/pool.ts';
import type { Section, Viewer } from '../viewer/Viewer.ts';
import { DetailsPanel } from './DetailsPanel.tsx';
import { LookPanel } from './LookPanel.tsx';
import { MeasurePanel } from './MeasurePanel.tsx';
import { PrintPanel } from './PrintPanel.tsx';
import type { Printing } from './PrintShow.tsx';
import type { Turn } from './RotateField.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { coverStage, MeasureTools, StageHint, StageNote, TOUCH, useWide, ViewButtons, WIDE } from './stage.tsx';
import { ThemeButton } from './ThemeButton.tsx';
import { UnlockDialog } from './UnlockDialog.tsx';

const RenderRoom = lazy(() => part(() => import('./RenderRoom.tsx')));
const SplitRoom = lazy(() => part(() => import('./SplitRoom.tsx')));
const PrintShow = lazy(() => part(() => import('./PrintShow.tsx')));

type Panel = 'print' | 'measure' | 'split' | 'look' | 'render' | 'details';
const PANELS: { id: Panel; label: string; icon: LucideIcon }[] = [
  { id: 'print', label: 'Print', icon: Printer },
  { id: 'measure', label: 'Measure', icon: Ruler },
  { id: 'split', label: 'Split', icon: Scissors },
  { id: 'look', label: 'Look', icon: Palette },
  { id: 'render', label: 'Render', icon: Aperture },
  { id: 'details', label: 'Details', icon: Info },
];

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
  /** The picture stays when its panel is folded away on a phone, to see it larger. */
  const [rendering, setRendering] = useState(false);
  /** The same goes for a model that is being taken apart. */
  const [splitting, setSplitting] = useState(false);
  /** Whether the print is being simulated, and how long it takes once that is known. */
  const [simulating, setSimulating] = useState(false);
  const [printing, setPrinting] = useState<Printing | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [draft, setDraft] = useState<{ step: number; preview: Measurement | null }>({ step: 0, preview: null });
  const [selected, setSelected] = useState<string | null>(null);
  const [section, setSection] = useState<Section | null>(null);
  const [loading, setLoading] = useState<number | null>(0);
  const [problem, setProblem] = useState('');
  const [sharing, setSharing] = useState(false);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** A size that is being tried out, and the one the model on screen was loaded at. */
  const [trying, setTrying] = useState<Vec3 | null>(null);
  /** The same for a rotation, and whether there are rings around the model to turn it with. */
  const [turning, setTurning] = useState<Turn | null>(null);
  const [rings, setRings] = useState(false);
  const [loadedAt, setLoadedAt] = useState<Vec3 | null>(null);
  const [openEdges, setOpenEdges] = useState(0);
  const [samples, setSamples] = useState<Samples | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const print = model.print ?? settings.print;
  const { id } = model;
  const back = lastFolder.url ?? folderUrl(model.folder);

  useEffect(() => {
    document.title = `${model.name} - Meshelf`;
  }, [model.name]);

  // The viewer stays for as long as the page does; everything after this only updates it.
  useEffect(() => {
    let v: Viewer;
    try {
      v = borrowViewer(host.current!, {
        onDraft: setDraft,
        onMeasure: (measurement) => {
          const now = getState().models?.find((m) => m.id === id);
          if (now) void patchModel(id, { measurements: [...now.measurements, measurement] });
          setSelected(measurement.id);
        },
        onLay: (orientation) => {
          setTurning(orientation);
          setTool(null);
        },
        onTurn: setTurning,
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
    return () => {
      viewer.current = null;
      returnViewer(v);
    };
  }, [id]);

  const scale = model.scale.join();
  const shown = useRef(false);
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    let gone = false;
    setReady(false);
    setProblem('');
    if (!shown.current) setLoading(0);
    fetchMesh(api.mesh(model), (share) => !gone && !shown.current && setLoading(share))
      .then((mesh) => (gone ? null : v.load(mesh, { scale: model.scale, keepView: shown.current })))
      .then(async (loaded) => {
        if (!loaded || gone) return;
        shown.current = true;
        setLoading(null);
        setLoadedAt(model.scale);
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
    };
  }, [id, scale, attempt]);

  const placement = model.orientation.join();
  const position = (turning ?? model.orientation).join();
  const dark = useDark();
  const measuring = panel === 'measure';
  useEffect(() => coverStage(viewer.current, host.current!.parentElement!, wide), [wide, measuring, simulating, splitting]);
  const wanted = (trying ?? model.scale).join();
  useEffect(() => {
    const target = trying ?? model.scale;
    const same = !loadedAt || target.every((s, k) => s === loadedAt[k]);
    viewer.current?.setPlacement({ ...model, orientation: turning ?? model.orientation, stretch: same ? undefined : (target.map((s, k) => s / loadedAt[k]) as Vec3) });
  }, [position, model.units, model.color, wanted, loadedAt]);
  // Points picked while a size is only being tried would belong to neither.
  const usable = ready && !trying && !simulating && !splitting;
  useEffect(
    () => viewer.current?.setLook(settings.look, settings.displayUnit, print.filament.layerHeight),
    [settings.look, settings.displayUnit, print.filament.layerHeight, dark],
  );
  const showRings = rings && ready && panel === 'details' && tool !== 'lay';
  useEffect(() => viewer.current?.setRings(showRings), [showRings]);
  const lastDisplay = useRef('edges');
  const wire = settings.look.display === 'wire';
  const setWire = (on: boolean) => {
    if (on) lastDisplay.current = settings.look.display;
    changeSettings((s) => ({ ...s, look: { ...s.look, display: on ? 'wire' : lastDisplay.current } }));
  };
  useEffect(() => viewer.current?.setMeasurements(model.measurements, selected), [model.measurements, selected]);
  useEffect(() => viewer.current?.setTool(tool), [tool]);
  useEffect(() => viewer.current?.setSection(splitting ? null : section), [section, splitting]);

  useEffect(() => {
    if (!ready) return;
    let stale = false;
    setSamples(null);
    viewer.current?.samples().then((s) => !stale && setSamples(s), () => {});
    return () => {
      stale = true;
    };
  }, [ready, placement, model.units, scale]);

  // The picture in the library follows the colour and position, once you are done changing them.
  const proportions = model.scale.map((s) => (s / model.scale[0]).toFixed(4)).join();
  const current = `${placement}|${model.color}|${proportions}`;
  const pictured = useRef(current);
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
    if (value !== 'details') {
      setTrying(null);
      setTurning(null);
      setRings(false);
    }
    if (value) {
      setRendering(value === 'render');
      setSplitting(value === 'split');
    }
    if (value === 'render' || value === 'split') setTool(null);
    if (value && value !== 'print' && value !== 'look') setSimulating(false);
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
      if (event.key.toLowerCase() === 'w' && !rendering && !simulating) {
        setWire(!wire);
        event.preventDefault();
        return;
      }
      if (rendering || splitting || (simulating && event.key !== 'f')) return;
      const shortcut = TOOLS.find((t) => t.key.toLowerCase() === event.key.toLowerCase());
      if (shortcut && usable) {
        chooseTool(shortcut.id);
        if (wide) setPanel('measure');
      } else if (event.key === 'Escape') {
        if (!viewer.current?.undoPoint()) {
          setTool(null);
          setSelected(null);
          setRings(false);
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
      download(await viewer.current!.picture({ longest: TOUCH.matches ? 2560 : 3840, transparent, overlay }), model.name);
    } catch (error) {
      complain(error);
    }
  };

  return (
    <div className={panel ? 'workbench' : 'workbench closed'}>
      <header className="bench-head">
        <a className="icon-button" aria-label="Back to the library" {...link(back)}>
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
        <ThemeButton className="icon-button" />
        <button
          type="button"
          className={model.share ? 'icon-button lit' : 'icon-button'}
          aria-label={model.share ? 'Shared with a link' : 'Share with a link'}
          title={model.share ? 'Shared with a link' : 'Share with a link'}
          onClick={() => setSharing(true)}
        >
          <Link2 />
        </button>
        <a className="icon-button" aria-label="Download the STL file" title="Download the STL file" href={isOriginal(model.scale) && isUnturned(model.orientation) ? api.fileUrl(id) : api.savedUrl(id)} download>
          <Download />
        </a>
      </header>

      <div className="stage" data-busy={loading !== null || undefined}>
        <div className="stage-view" ref={host} role="img" aria-label={`3D view of ${model.name}`} />
        <StageNote
          loading={loading}
          problem={problem}
          picture={model.thumb ? api.thumbUrl(model) : undefined}
          file={api.fileUrl(id)}
          onRetry={viewer.current ? () => setAttempt((n) => n + 1) : undefined}
        />

        <StageHint tool={tool} draft={draft} units={model.units} displayUnit={settings.displayUnit} onStop={() => setTool(null)} />
        {(wide || panel === 'measure') && !simulating && !splitting && (
          <MeasureTools
            tool={tool}
            ready={usable}
            onTool={(next) => {
              chooseTool(next);
              if (wide && tool !== next) setPanel('measure');
            }}
          />
        )}
        {!simulating && !splitting && <ViewButtons viewer={viewer} wire={wire} onWire={setWire} />}
        {simulating && (
          <Suspense fallback={null}>
            <PrintShow
              model={model}
              print={print}
              viewer={viewer}
              ready={ready}
              loadedAt={loadedAt?.join() ?? ''}
              onPlan={setPrinting}
              onClose={() => setSimulating(false)}
            />
          </Suspense>
        )}
      </div>

      <nav className="panel-tabs" aria-label="Panels">
        {PANELS.map(({ id: p, label, icon: Icon }) => (
          <button key={p} type="button" aria-pressed={panel === p} onClick={() => choosePanel(p)}>
            <Icon />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {rendering && (
        <Suspense fallback={panel === 'render' && <section className="panel" aria-label="Render" />}>
          <RenderRoom model={model} viewer={viewer} ready={ready} loadedAt={loadedAt?.join() ?? ''} problem={problem} panel={panel === 'render'} />
        </Suspense>
      )}
      {splitting && (
        <Suspense fallback={panel === 'split' && <section className="panel" aria-label="Split" />}>
          <SplitRoom
            model={model}
            viewer={viewer}
            ready={ready}
            loadedAt={loadedAt?.join() ?? ''}
            unit={settings.displayUnit}
            display={settings.look.display}
            wire={wire}
            onWire={setWire}
            panel={panel === 'split'}
            onSize={() => choosePanel('details')}
          />
        </Suspense>
      )}
      {panel && panel !== 'render' && panel !== 'split' && (
        <section className="panel" aria-label={PANELS.find((p) => p.id === panel)!.label}>
          {panel === 'print' && (
            <PrintPanel
              model={model}
              print={print}
              samples={samples}
              openEdges={openEdges}
              failed={problem !== ''}
              ready={ready}
              simulating={simulating}
              printing={printing}
              onSimulate={(on) => {
                setSimulating(on);
                setTool(null);
                // On a phone the print gets the whole screen.
                if (on && !wide) setPanel(null);
              }}
            />
          )}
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
              trying={trying}
              turning={turning}
              rings={rings}
              onTry={(scale) => {
                setTrying(scale);
                setTool(null);
              }}
              onTurn={setTurning}
              onRings={(on) => {
                setRings(on);
                setTool(null);
              }}
              onLay={() => {
                setRings(false);
                chooseTool('lay');
              }}
              onTrashed={() => go(back)}
            />
          )}
        </section>
      )}
      {sharing && <ShareDialog model={model} onClose={() => setSharing(false)} />}
    </div>
  );
}
