/** Kit colours drawn for each match. No three.js: also run by scripts/check-match.mjs. */
import type { Rng } from './rng';

export interface Kit {
  shirt: number;
  shorts: number;
  socks: number;
  keeper: number;
}

/** No green (the grass) and no white (the snow). */
const SHIRTS = [0xd7263d, 0x1f4fd6, 0x6ec1f2, 0xf7d117, 0xf5821f, 0x7a1f3d, 0x6d3bbf, 0x1c1c22, 0xf27bb0, 0x17235c];
const SHORTS = [0xf2f2f2, 0x1c1c22, 0x17235c];
const KEEPERS = [0xf7d117, 0xf5821f, 0xf27bb0, 0x29d3e6, 0xb9c0c8, 0x6d3bbf, 0x1c1c22, 0xd7263d];
/** The turf's two stripes (FootballPitchBuilder.ts), and settled snow. */
export const GROUNDS = [0x448a32, 0x387629, 0xe9eef3];

/** CIE Lab of an sRGB colour. */
export function lab(hex: number): [number, number, number] {
  const lin = [16, 8, 0].map((s) => {
    const c = ((hex >> s) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * lin[0] + 0.3576 * lin[1] + 0.1805 * lin[2]) / 0.95047);
  const y = f(0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]);
  const z = f((0.0193 * lin[0] + 0.1192 * lin[1] + 0.9505 * lin[2]) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** Perceived difference of two colours (CIE76: 2 is just noticeable, 100 is black and white). */
export function colourDistance(a: number, b: number): number {
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

export const MIN_TEAMS = 50;
/** The shirts also differ in lightness, for colour-blind players and for floodlights. */
export const MIN_TEAMS_LIGHTNESS = 18;
export const MIN_KEEPER = 38;
export const MIN_GROUND = 34;

const offGround = (c: number): boolean => GROUNDS.every((g) => colourDistance(c, g) >= MIN_GROUND);

export function drawKits(rng: Rng): [Kit, Kit] {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)];
  const shirts = SHIRTS.filter(offGround);
  const home = pick(shirts);
  const away = pick(shirts.filter((c) => colourDistance(c, home) >= MIN_TEAMS && Math.abs(lab(c)[0] - lab(home)[0]) >= MIN_TEAMS_LIGHTNESS));
  const keepers = KEEPERS.filter((c) => offGround(c) && colourDistance(c, home) >= MIN_KEEPER && colourDistance(c, away) >= MIN_KEEPER);
  const homeKeeper = pick(keepers);
  const awayKeeper = pick(keepers.filter((c) => colourDistance(c, homeKeeper) >= MIN_KEEPER));
  const kit = (shirt: number, keeper: number): Kit => {
    const shorts = pick(SHORTS);
    return { shirt, shorts, socks: rng() < 0.5 ? shirt : shorts, keeper };
  };
  return [kit(home, homeKeeper), kit(away, awayKeeper)];
}
