import { reportCrash } from './crash/CrashDialog';
import { startErrorMonitoring } from './crash/ErrorMonitoring';
import { installCanvasCompat } from './crash/compat';
import { startAnalytics } from './analytics/Analytics';

declare global {
  interface Window {
    __vvCheckRelease?: () => Promise<boolean>;
  }
}

startErrorMonitoring();
installCanvasCompat();
startAnalytics();

async function loadGame(): Promise<void> {
  try {
    await import('./main');
  } catch (error) {
    // The deployment may have changed since the HTML's first check: its chunks are gone
    // ("Importing a module script failed.", "Failed to fetch dynamically imported module",
    // "Unable to preload CSS"). Reload into the current release once; else it is a real crash.
    if (await window.__vvCheckRelease?.()) return;
    reportCrash('boot', error);
    return;
  }
  const url = new URL(location.href);
  if (url.searchParams.has('vvRetry')) {
    url.searchParams.delete('vvRetry');
    history.replaceState(history.state, '', url.href);
  }
}

void loadGame();
