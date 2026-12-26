import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark' | 'auto';
const KEY = 'meshelf-theme';
const device = matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

export function getTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Some private windows keep nothing.
  }
  return 'auto';
}

export const isDark = () => document.documentElement.dataset.theme === 'dark';

export function applyTheme() {
  const theme = getTheme(), before = isDark();
  const dark = theme === 'dark' || (theme === 'auto' && device.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (dark !== before) for (const tell of listeners) tell();
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // It then lasts as long as the page.
  }
  applyTheme();
  if (isDark() === (theme === 'dark') || theme === 'auto') return;
  document.documentElement.dataset.theme = theme;
  for (const tell of listeners) tell();
}
device.addEventListener('change', applyTheme);

/** Whether the app is dark at the moment. */
export const useDark = () =>
  useSyncExternalStore((tell) => {
    listeners.add(tell);
    return () => void listeners.delete(tell);
  }, isDark);
