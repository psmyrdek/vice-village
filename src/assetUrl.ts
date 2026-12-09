/** Public assets must follow the same deployment prefix as Vite's built JS/CSS. */
export function assetUrl(path: string): string {
  const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return `${base}${path.replace(/^\/+/, '')}`;
}
