export type Theme = 'light' | 'dark' | 'auto';
const KEY = 'meshelf-theme';
const dark = matchMedia('(prefers-color-scheme: dark)');

export const getTheme = (): Theme => (localStorage.getItem(KEY) as Theme | null) ?? 'light';

export function applyTheme() {
  const theme = getTheme();
  const on = theme === 'dark' || (theme === 'auto' && dark.matches);
  document.documentElement.dataset.theme = on ? 'dark' : 'light';
}
export function setTheme(theme: Theme) {
  localStorage.setItem(KEY, theme);
  applyTheme();
}
dark.addEventListener('change', applyTheme);
