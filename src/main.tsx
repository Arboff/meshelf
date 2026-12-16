import '@fontsource-variable/sofia-sans';
import '@fontsource-variable/sofia-sans-extra-condensed';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import './styles.css';
import { applyTheme } from './theme.ts';

applyTheme();
// The ruler and measurements are painted on a canvas, which does not wait for fonts by itself.
void document.fonts.load('600 14px "Sofia Sans Variable"');
createRoot(document.getElementById('root')!).render(<App />);
