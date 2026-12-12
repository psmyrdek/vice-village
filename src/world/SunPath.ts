/** Southward component of the solar arc. Keep the sky disc and both
 * shadow cascades aligned as the sun climbs above the eastern ridge. */
export function sunSouth(sunY: number): number {
  return (85 + 92 * Math.max(0, sunY)) / 220;
}
