import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { usePath } from './router.ts';
import { folderInUrl } from './folders.ts';
import { addFiles, boot, getState, hideToast, useApp, watchSession } from './state.ts';
import { Library } from './ui/Library.tsx';
import { Login } from './ui/Login.tsx';
import { UploadDialog } from './ui/UploadDialog.tsx';
import { part } from './update.ts';

// The 3D parts are the larger half of the app, so the library does not wait for them.
const loadModelPage = () => part(() => import('./ui/ModelPage.tsx'));
const ModelPage = lazy(() => loadModelPage().then((m) => ({ default: m.ModelPage })));
const SharedPage = lazy(() => part(() => import('./ui/SharedPage.tsx')).then((m) => ({ default: m.SharedPage })));

/** Fetches what opening a model takes, once the library has been drawn. */
function prepare() {
  const run = async () => {
    await loadModelPage();
    const { warmViewer } = await import('./viewer/pool.ts');
    warmViewer(getState().settings.look);
  };
  const timer = setTimeout(() => void run().catch(() => {}), 400);
  return () => clearTimeout(timer);
}

/** Without this, one part that fails to load would leave a blank page. */
class Safe extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  render() {
    if (!this.state.failed) return <Suspense fallback={null}>{this.props.children}</Suspense>;
    return (
      <main className="missing">
        <div className="empty">
          <h1>This page did not open</h1>
          <p>Part of it could not be loaded. Check the connection to the server and try again.</p>
          <button type="button" className="button main" onClick={() => location.reload()}>
            Try again
          </button>
        </div>
      </main>
    );
  }
}

/** A shared link opens without signing in, so it never asks who is there. */
export function App() {
  const token = /^\/s\/([\w-]+)\/?$/.exec(usePath())?.[1];
  return <Safe>{token ? <SharedPage token={token} /> : <Site />}</Safe>;
}

function Site() {
  const session = useApp((s) => s.session);
  const models = useApp((s) => s.models);
  const bootError = useApp((s) => s.bootError);
  const path = usePath();
  const [uploading, setUploading] = useState(false);
  const [loose, setLoose] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const signedIn = Boolean(session?.signedIn && models);

  useEffect(() => {
    void boot();
    return watchSession();
  }, []);

  useEffect(() => (signedIn ? prepare() : undefined), [signedIn]);

  useEffect(() => {
    if (!signedIn) return;
    let depth = 0;
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
    const enter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth++;
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (hasFiles(event) && --depth <= 0) setDragging(false);
    };
    const over = (event: DragEvent) => hasFiles(event) && event.preventDefault();
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      setLoose(addFiles([...event.dataTransfer!.files]));
      setUploading(true);
    };
    addEventListener('dragenter', enter);
    addEventListener('dragleave', leave);
    addEventListener('dragover', over);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('dragover', over);
      removeEventListener('drop', drop);
    };
  }, [signedIn]);

  if (bootError) {
    return (
      <main className="missing">
        <div className="empty">
          <h1>The library did not open</h1>
          <p>{bootError}</p>
          <button type="button" className="button main" onClick={() => void boot()}>
            Try again
          </button>
        </div>
      </main>
    );
  }
  if (!session) return null;
  if (!session.signedIn) return <Login />;
  if (!models) return null;

  const id = /^\/model\/([0-9a-f-]{36})$/.exec(path)?.[1];
  return (
    <>
      {id ? <ModelPage id={id} /> : <Library folderId={folderInUrl(path)} onUpload={() => setUploading(true)} />}
      {uploading && <UploadDialog folder={folderInUrl(path) ?? models.find((m) => m.id === id)?.folder ?? null} loose={loose} onLoose={setLoose} onClose={() => setUploading(false)} />}
      {dragging && <div className="drop-veil">Drop to add</div>}
      <Toast />
    </>
  );
}

function Toast() {
  const toast = useApp((s) => s.toast);
  return (
    <div className="toast-place" role="status">
      {toast && (
        <div className="toast">
          {toast.text}
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                toast.action!.run();
                hideToast();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
