import type { LookSettings, Model } from '../shared/types.ts';
import { api } from './api.ts';
import { getState, putModel } from './state.ts';
import { Viewer } from './viewer/Viewer.ts';

const LOOK: LookSettings = {
  background: 'studio',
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
    while (queue.size) {
      const [id, file] = queue.entries().next().value!;
      queue.delete(id);
      const model = getState().models?.find((m) => m.id === id);
      if (!model) continue;
      // A fresh viewer each time gives its graphics memory back, which phones need.
      let viewer: Viewer | null = null;
      try {
        viewer = new Viewer(host);
        viewer.setLook(LOOK, 'mm', 0.2);
        viewer.setPlacement(model);
        await viewer.load(file ? await file.arrayBuffer() : await api.download(api.fileUrl(id), model.size), false);
        const image = await viewer.snapshot({ scale: 1.25, transparent: true, type: 'image/webp', overlay: false });
        const { thumb } = await api.saveThumb(id, image);
        const now = getState().models?.find((m) => m.id === id);
        if (now) putModel({ ...now, thumb });
      } catch (error) {
        console.warn(`No preview for ${model.name}:`, error);
      } finally {
        viewer?.dispose();
      }
    }
  } finally {
    host.remove();
    running = false;
  }
}
