import { reportCrash } from './crash/CrashDialog';
import { startErrorMonitoring } from './crash/ErrorMonitoring';

declare global {
  interface Window {
    __vvCheckRelease?: () => Promise<boolean>;
  }
}

startErrorMonitoring();

async function loadGame(): Promise<void> {
  try {
    await import('./main');
  } catch (error) {
    // The deployment may have changed since the HTML's first check.
    if (error instanceof Error && error.message.startsWith('Unable to preload CSS for ') &&
        await window.__vvCheckRelease?.()) return;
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
