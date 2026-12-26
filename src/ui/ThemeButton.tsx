import { Moon, Sun } from 'lucide-react';
import { setTheme, useDark } from '../theme.ts';

/** Switches between the light and the dark appearance. */
export function ThemeButton({ className }: { className: string }) {
  const dark = useDark();
  const label = dark ? 'Light mode' : 'Dark mode';
  return (
    <button type="button" className={className} aria-label={label} title={label} onClick={() => setTheme(dark ? 'light' : 'dark')}>
      {dark ? <Sun /> : <Moon />}
    </button>
  );
}
