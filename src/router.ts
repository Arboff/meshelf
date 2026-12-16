import { useSyncExternalStore } from 'react';

const changed = new Set<() => void>();
addEventListener('popstate', () => changed.forEach((f) => f()));

export function go(path: string, replace = false) {
  if (path === location.pathname) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  changed.forEach((f) => f());
}
export const usePath = () =>
  useSyncExternalStore(
    (f) => {
      changed.add(f);
      return () => changed.delete(f);
    },
    () => location.pathname,
  );

/** Lets links open in place while keeping middle-click and "open in new tab" working. */
export const link = (path: string) => ({
  href: path,
  onClick: (event: React.MouseEvent) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(path);
  },
});
