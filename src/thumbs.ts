import type { LookSettings, Model } from '../shared/types.ts';
import { api } from './api.ts';
import { fetchMesh } from './meshes.ts';
import { getState, putModel } from './state.ts';
import { part } from './update.ts';

const LOOK: LookSettings = {
  // Not the studio, which turns dark with the app.
  background: 'white',
  finish: 'satin',
  light: 'studio',
  display: 'edges',
  smooth: true,
  shadow: true,
  plate: false,
  dims: false,
  perspective: true,
};

const queue = new Map<string, Blob | null>();
let running = false;

/** Draws a preview picture in the background. Pass the file when it is at hand, to save a download. */
export function queueThumb(model: Pick<Model, 'id'>, file: Blob | null = null) {
  queue.set(model.id, file);
  if (!running) void run();
}

async function run() {
  running = true;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-2000px;top:0;width:560px;height:420px;visibility:hidden';
  document.body.append(host);
  try {
    const { borrowViewer, returnViewer } = await part(() => import('./viewer/pool.ts'));
    while (queue.size) {
      const [id, file] = queue.entries().next().value!;
      queue.delete(id);
      const model = getState().models?.find((m) => m.id === id);
      if (!model) continue;
      let viewer: ReturnType<typeof borrowViewer> | null = null;
      try {
        // The file is fetched first, so the viewer is free again as soon as possible.
        const mesh = file ? { buffer: await file.arrayBuffer(), packed: false } : await fetchMesh(api.mesh(model));
        viewer = borrowViewer(host);
        viewer.setLook(LOOK, 'mm', 0.2);
        viewer.setPlacement(model);
        await viewer.load(mesh, { scale: model.scale, withSearch: false });
        const image = await viewer.thumbnail(1.25, 'image/webp');
        const { thumb } = await api.saveThumb(id, image);
        const now = getState().models?.find((m) => m.id === id);
        if (now) putModel({ ...now, thumb });
      } catch (error) {
        console.warn(`No preview for ${model.name}:`, error);
      } finally {
        if (viewer) returnViewer(viewer);
      }
    }
  } finally {
    host.remove();
    running = false;
  }
}
