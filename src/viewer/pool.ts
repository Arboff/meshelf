import type { LookSettings } from '../../shared/types.ts';
import { Viewer, type ViewerEvents } from './Viewer.ts';

/**
 * Starting 3D graphics takes longer than loading most models, so one viewer is kept and handed
 * from page to page. Its model is cleared in between, which gives the graphics memory back.
 */
let idle: Viewer | null = null;
let lent = 0;

export function borrowViewer(host: HTMLElement, events: ViewerEvents = {}): Viewer {
  const kept = idle;
  idle = null;
  if (kept?.usable) kept.attach(host, events);
  else kept?.dispose();
  const viewer = kept?.usable ? kept : new Viewer(host, events);
  lent++;
  return viewer;
}

export function returnViewer(viewer: Viewer) {
  lent--;
  if (idle || !viewer.usable) return viewer.dispose();
  viewer.detach();
  idle = viewer;
}

/** Gets a viewer ready while the library is being looked at. */
export function warmViewer(look: LookSettings) {
  // One that is in use comes back later, already warm.
  if (idle || lent) return;
  try {
    const viewer = borrowViewer(document.createElement('div'));
    viewer.warm(look);
    returnViewer(viewer);
  } catch {
    // No 3D graphics here; opening a model explains that.
  }
}
