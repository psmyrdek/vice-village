declare const __VV_VERSION__: string;

// The Node terrain tools bundle these modules without Vite.
const version = typeof __VV_VERSION__ === 'undefined' ? 'dev' : __VV_VERSION__;

/** Public assets follow both the Pages prefix and the version of the running game. */
export function assetUrl(path: string): string {
  const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return `${base}${path.replace(/^\/+/, '')}?v=${version}`;
}
