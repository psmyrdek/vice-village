import { captureException, dedupeIntegration, eventFiltersIntegration, globalHandlersIntegration, init } from '@sentry/browser';

declare const __VV_VERSION__: string;

type CrashKind = import('./CrashDialog').CrashKind;

// The browser DSN is a public ingest identifier, not a Sentry API token.
const productionDsn = 'https://6d9e20b10bfb268ec1f653792909012b@o4512607695142912.ingest.de.sentry.io/4512607697633360';
const productionHosts = new Set(['vicevillage.pl', 'www.vicevillage.pl']);

let enabled = false;

export function startErrorMonitoring(): void {
  const env = (import.meta as ImportMeta & { env: { PROD: boolean; VITE_SENTRY_DSN?: string } }).env;
  if (!env.PROD) return;
  const dsn = env.VITE_SENTRY_DSN === undefined
    ? (productionHosts.has(location.hostname) ? productionDsn : '')
    : env.VITE_SENTRY_DSN.trim();
  if (!dsn) return;

  try {
    init({
      dsn,
      release: `vice-village@${__VV_VERSION__}`,
      environment: 'production',
      defaultIntegrations: false,
      integrations: [eventFiltersIntegration(), dedupeIntegration(), globalHandlersIntegration()],
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
      transportOptions: { fetchOptions: { credentials: 'omit', referrerPolicy: 'no-referrer' } },
      sendClientReports: false,
      maxBreadcrumbs: 0,
      beforeSend(event) {
        delete event.user;
        delete event.request;
        delete event.breadcrumbs;
        delete event.extra;
        for (const exception of event.exception?.values ?? []) {
          // Browser exception text can include asset or page URLs.
          if (exception.value) {
            exception.value = exception.value.replace(/https?:\/\/[^\s"'<>]+/g, (url) => url.split(/[?#]/, 1)[0]);
          }
          for (const frame of exception.stacktrace?.frames ?? []) {
            if (frame.filename) frame.filename = frame.filename.split(/[?#]/, 1)[0];
            if (frame.abs_path) frame.abs_path = frame.abs_path.split(/[?#]/, 1)[0];
          }
        }
        return event;
      },
    });
    enabled = true;
  } catch {
    // Monitoring must not prevent the game from starting.
  }
}

export function recordGameCrash(kind: CrashKind, error: unknown, graphics?: Record<string, string>): void {
  if (!enabled) return;
  try {
    // Don't serialize arbitrary thrown objects (they could contain game or user data).
    captureException(error instanceof Error ? error : new Error('Non-Error value thrown'), {
      tags: { ...graphics, crash_kind: kind },
    });
  } catch {
    // The local crash dialog still works if monitoring fails.
  }
}
