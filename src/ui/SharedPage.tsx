import { Download, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MM_PER, type Measurement, type SharedModel } from '../../shared/types.ts';
import { api, ApiError } from '../api.ts';
import { amount, size } from '../viewer/format.ts';
import { TOOLS, type Tool } from '../viewer/measure.ts';
import { Viewer } from '../viewer/Viewer.ts';
import { Credit } from './Credit.tsx';
import { useWide } from './ModelPage.tsx';
import { coverStage, MeasureTools, StageHint, TOUCH, ViewButtons } from './stage.tsx';

/** What someone sees who was sent a link. Nothing done here is saved. */
export function SharedPage({ token }: { token: string }) {
  const [shared, setShared] = useState<SharedModel | null>(null);
  const [problem, setProblem] = useState<{ gone: boolean; text: string } | null>(null);
  useEffect(() => {
    api.shared(token).then(setShared, (error: Error) =>
      setProblem({ gone: error instanceof ApiError && error.status === 404, text: error.message }),
    );
  }, [token]);

  if (shared) return <SharedStage token={token} shared={shared} />;
  if (!problem) return null;
  return (
    <main className="missing">
      <div className="empty">
        <h1>{problem.gone ? 'This link does not work any more' : 'The model did not open'}</h1>
        <p>{problem.gone ? 'The model was removed or is no longer shared. Ask whoever sent you the link for a new one.' : problem.text}</p>
        {!problem.gone && (
          <button type="button" className="button main" onClick={() => location.reload()}>
            Try again
          </button>
        )}
      </div>
    </main>
  );
}

function SharedStage({ token, shared: { model, look, displayUnit } }: { token: string; shared: SharedModel }) {
  const wide = useWide();
  const [tool, setTool] = useState<Tool | null>(null);
  const [draft, setDraft] = useState<{ step: number; preview: Measurement | null }>({ step: 0, preview: null });
  const [mine, setMine] = useState<Measurement[]>([]);
  const [loading, setLoading] = useState<number | null>(0);
  const [problem, setProblem] = useState('');
  const [ready, setReady] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const file = api.sharedFileUrl(token);

  useEffect(() => {
    document.title = `${model.name} - Meshelf`;
    let gone = false;
    let v: Viewer;
    try {
      v = new Viewer(host.current!, {
        onDraft: setDraft,
        onMeasure: (measurement) => setMine((all) => [...all, measurement]),
        onMiss: () => TOUCH.matches && navigator.vibrate?.([10, 40, 10]),
      });
    } catch {
      setLoading(null);
      setProblem('This browser cannot show 3D graphics. Turn on hardware acceleration in its settings, or try another browser.');
      return;
    }
    viewer.current = v;
    v.setLook(look, displayUnit, 0.2);
    v.setPlacement(model);
    coverStage(v, host.current!.parentElement!, wide);
    api
      .download(file, model.size, (share) => !gone && setLoading(share))
      .then((buffer) => (gone ? null : v.load(buffer)))
      .then(async (loaded) => {
        if (!loaded || gone) return;
        setLoading(null);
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
  }, [token]);

  useEffect(() => coverStage(viewer.current, host.current!.parentElement!, wide), [wide]);
  useEffect(() => viewer.current?.setTool(tool), [tool]);
  useEffect(() => viewer.current?.setMeasurements([...model.measurements, ...mine], null), [mine]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const shortcut = TOOLS.find((t) => t.key.toLowerCase() === event.key.toLowerCase());
      if (shortcut && ready) setTool((now) => (now === shortcut.id ? null : shortcut.id));
      else if (event.key === 'Escape') {
        if (!viewer.current?.undoPoint()) setTool(null);
      } else if (event.key.toLowerCase() === 'f') viewer.current?.fit();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [ready]);

  return (
    <div className="workbench shared">
      <header className="bench-head">
        <h1>
          <span>{model.name}</span>
        </h1>
        <p className="shared-size">
          <span>{size(model, displayUnit)}</span>
          <span>{amount((model.stats.volume * MM_PER[model.units] ** 3) / 1000)} cm³</span>
        </p>
        {mine.length > 0 && (
          <button type="button" className="button" onClick={() => setMine([])}>
            <Trash2 /> <span className="roomy">Clear measurements</span>
          </button>
        )}
        <a className="button main" aria-label="Download the STL file" href={file} download={model.fileName}>
          <Download /> <span>Download</span>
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
          </div>
        )}
        <StageHint tool={tool} draft={draft} units={model.units} displayUnit={displayUnit} onStop={() => setTool(null)} />
        <MeasureTools tool={tool} ready={ready} onTool={(next) => setTool((now) => (now === next ? null : next))} />
        <ViewButtons viewer={viewer} />
      </div>
      <footer className="shared-foot">
        <Credit />
      </footer>
    </div>
  );
}
