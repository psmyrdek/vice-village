import { reportCrash } from './crash/CrashDialog';
import { startErrorMonitoring } from './crash/ErrorMonitoring';

startErrorMonitoring();
// An import or top-level asset failure happens before main.ts can run its own boot handler.
void import('./main').catch((error: unknown) => reportCrash('boot', error));
