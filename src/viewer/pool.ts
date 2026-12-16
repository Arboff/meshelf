import type { LookSettings } from '../../shared/types.ts';
import { Viewer, type ViewerEvents } from './Viewer.ts';

/**
 * Starting 3D graphics takes longer than loading most models, so one viewer is kept and handed
 * from page to page. Its model is cleared in between, which gives the graphics memory back.
 */
let idle: Viewer | null = null;

export function borrowViewer(host: HTMLElement, events: ViewerEvents = {}): Viewer {
  const viewer = idle;
  idle = null;
  if (!viewer?.usable) {
    viewer?.dispose();
    return new Viewer(host, events);
  }
  viewer.attach(host, events);
  return viewer;
}

export function returnViewer(viewer: Viewer) {
  if (idle || !viewer.usable) return viewer.dispose();
  viewer.detach();
  idle = viewer;
}

/** Gets a viewer ready while the library is being looked at. */
export function warmViewer(look: LookSettings) {
  if (idle) return;
  try {
    const viewer = new Viewer(document.createElement('div'));
    viewer.warm(look);
    returnViewer(viewer);
  } catch {
    // No 3D graphics here; opening a model explains that.
  }
}
