/** Optional audience measurement, independent of gameplay and crash reporting. */
const measurementId = 'G-HQNXXWQ062'; // Public identifier for the Vice Village GA4 web stream.
const productionHosts = new Set(['vicevillage.pl', 'www.vicevillage.pl']);
const preferenceKey = 'vv.analytics-consent.v1';
const cookiePrefix = 'vv_analytics';
const page = { page_location: 'https://vicevillage.pl/', page_title: 'Vice Village', page_referrer: '', ignore_referrer: true };

type Choice = 'granted' | 'denied';
type AnalyticsWindow = Window & { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void } & Partial<Record<`ga-disable-${string}`, boolean>>;
const toChoice = (value: string | null): Choice | null => value === 'granted' || value === 'denied' ? value : null;

function readPreference(): Choice | null {
  try { return toChoice(localStorage.getItem(preferenceKey)); }
  catch { return null; }
}

function savePreference(choice: Choice): void {
  try { localStorage.setItem(preferenceKey, choice); }
  catch { /* Private browsing may prevent persistence; the current choice still applies. */ }
}

/** Clear only cookies created by this integration (never gameplay saves or other cookies). */
function clearAnalyticsCookies(): void {
  try {
    for (const cookie of document.cookie.split(';')) {
      const name = cookie.trim().split('=', 1)[0];
      if (name !== `${cookiePrefix}_ga` && !name.startsWith(`${cookiePrefix}_ga_`)) continue;
      document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax; Secure`;
    }
  } catch { /* Cookie access is optional and may be blocked by the browser. */ }
}

/** No Google script, requests or cookies are created until the visitor grants analytics consent. */
export function installAnalytics(id: string): void {
  if (!/^G-[A-Z0-9]+$/.test(id)) return;
  const win = window as unknown as AnalyticsWindow;
  const disableKey = `ga-disable-${id}` as const;
  win[disableKey] = true;
  const banner = document.getElementById('analytics-consent');
  const accept = document.getElementById('analytics-accept') as HTMLButtonElement | null;
  const refuse = document.getElementById('analytics-refuse') as HTMLButtonElement | null;
  const close = document.getElementById('analytics-close') as HTMLButtonElement | null;
  const status = document.getElementById('analytics-status');
  if (!banner || !accept || !refuse || !close || !status) return;
  let choice: Choice | null = null;
  let tag: HTMLScriptElement | undefined;
  let loaded = false;
  let configured = false;
  let opener: HTMLElement | null = null;

  function gtag(..._args: unknown[]): void { win.dataLayer!.push(arguments); }

  function configure(): void {
    if (!loaded || choice !== 'granted' || configured) return;
    configured = true;
    // Strip position/debug/retry parameters, raw referrers and hashes; no player state or user ID.
    gtag('config', id, {
      ...page, send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
      cookie_prefix: cookiePrefix, cookie_domain: 'none', cookie_expires: 60 * 60 * 24 * 180,
      cookie_update: false, cookie_flags: 'SameSite=Lax;Secure',
    });
    gtag('event', 'page_view', { ...page, send_to: id });
  }

  function enable(): void {
    win[disableKey] = false;
    if (loaded) { configure(); return; }
    if (tag) return;
    // gtag.js needs the command queue to exist before the async tag loads.
    win.dataLayer = win.dataLayer ?? [];
    win.gtag = gtag;
    // Queue the privacy defaults before Google can execute the tag. Even this happens only after consent.
    gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    gtag('set', 'ads_data_redaction', true);
    gtag('set', 'url_passthrough', false);
    gtag('js', new Date());
    const script = document.createElement('script');
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
    script.addEventListener('load', () => {
      // Consent can be withdrawn while the request is in flight.
      if (tag !== script) return;
      loaded = true;
      configure();
    }, { once: true });
    script.addEventListener('error', () => {
      if (tag !== script) return;
      script.remove();
      tag = undefined;
    }, { once: true });
    tag = script;
    document.head.appendChild(script);
  }

  function disable(): void {
    // Google's documented disable flag stops measurement even if gtag.js is already loaded.
    // Do not send a consent-update command here: denying must not send a cookieless ping.
    win[disableKey] = true;
    if (tag && !loaded) {
      tag.remove();
      tag = undefined;
    }
    clearAnalyticsCookies();
  }

  function apply(next: Choice | null): void {
    if (next === 'granted') { choice = next; enable(); }
    else { choice = next; disable(); }
    status!.textContent = choice === 'granted' ? 'Analityka jest włączona.' : choice === 'denied' ? 'Analityka jest wyłączona.' : 'Analityka jest wyłączona do czasu Twojej zgody.';
    close!.hidden = choice === null;
  }
  function hide(): void {
    banner!.hidden = true;
    // Restore the settings trigger for keyboard and assistive-technology users.
    if (opener?.isConnected) opener.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  }
  function choose(next: Choice): void {
    if (choice !== next || (next === 'granted' && !tag)) apply(next);
    savePreference(next);
    hide();
  }
  accept.addEventListener('click', () => choose('granted'));
  refuse.addEventListener('click', () => choose('denied'));
  close.addEventListener('click', hide);
  for (const button of document.querySelectorAll<HTMLElement>('[data-analytics-settings]')) {
    button.hidden = false;
    button.addEventListener('click', () => {
      opener = button;
      if (button.closest('#mobile-menu')) {
        // The mobile menu is modal; close it before opening the separate consent controls.
        document.getElementById('mobile-menu-close')?.click();
        opener = document.getElementById('mobile-more');
      }
      banner.hidden = false;
      // Both choices have equal appearance; when returning to settings, focus the heading, not consent.
      document.getElementById('analytics-title')?.focus();
    });
    button.addEventListener('keydown', (event) => { if (event.code === 'Space' || event.code === 'Enter') event.stopPropagation(); });
    button.addEventListener('keyup', (event) => { if (event.code === 'Space' || event.code === 'Enter') event.stopPropagation(); });
  }
  banner.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.code === 'Escape' && choice !== null) hide();
  });
  banner.addEventListener('keyup', (event) => event.stopPropagation());
  window.addEventListener('storage', (event) => {
    if (event.key !== preferenceKey && event.key !== null) return;
    apply(readPreference());
    banner.hidden = choice !== null;
  });
  apply(readPreference());
  banner.hidden = choice !== null;
}

export function startAnalytics(): void {
  // Preview/test origins cannot send data to the real property. The env override is useful for
  // controlled production-build tests where the Google tag is intercepted, never for a dev origin.
  const env = (import.meta as ImportMeta & { env: { PROD: boolean; VITE_GA_MEASUREMENT_ID?: string } }).env;
  if (!env.PROD || location.protocol !== 'https:' || !productionHosts.has(location.hostname)) return;
  installAnalytics((env.VITE_GA_MEASUREMENT_ID ?? measurementId).trim());
}
