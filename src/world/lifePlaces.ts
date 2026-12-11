import { LANDMARKS } from './mapData';
import { trafficGraph } from './trafficNetwork';

/**
 * Where people gather and where the streets are lit, for the villagers (Villagers.ts), map-wide.
 *
 * Other systems fill this in through two small source interfaces, so the villagers never test
 * where a place is or which dataset it came from:
 * - street lamps (`registerLampSource`): the street-furniture builder (lamps along built-up
 *   streets and main roads, in the core and in every streamed chunk);
 * - places (`registerPlaceSource`): bus stops with their benches (street furniture), churches,
 *   shops, schools, restaurants, beaches and piers (settlement / POI data).
 *
 * Until a real source for a kind is registered, a fallback derived from data every build already
 * has stands in for it (FALLBACK below): main-road junctions as village meeting points, the
 * basin's beaches from its landmarks, and "lit" = a built-up street (decided by the villagers
 * from the houses around, see `hasLampSource()`). A registered source for a kind replaces the
 * fallback for that kind everywhere, so nothing is counted twice.
 */

export type LifePlaceKind = 'busStop' | 'church' | 'shop' | 'school' | 'restaurant' | 'square' | 'beach' | 'pier';

export interface LifePlace {
  /** Stable across calls (spots are cached by it). */
  id: string;
  kind: LifePlaceKind;
  /** The place (a POI's building centroid or entrance, a stop's pole, a beach's middle). */
  x: number;
  z: number;
  /** Bus stop: the benches people sit on (world position, seat top, facing; heading 0 = -Z). */
  seats?: ReadonlyArray<{ x: number; z: number; y: number; heading: number }>;
  /** Beach / pier: unit direction from the place toward open water, if the source knows it. */
  waterX?: number;
  waterZ?: number;
}

export interface LifePlaceSource {
  /** Kinds this source provides (their fallback is then switched off). */
  readonly kinds: readonly LifePlaceKind[];
  /** Appends the places within `r` m of (x, z) to `out`. */
  placesNear(x: number, z: number, r: number, out: LifePlace[]): void;
}

export interface LampSource {
  /** Appends the street lamps (light position on the ground) within `r` m of (x, z) to `out`. */
  lampsNear(x: number, z: number, r: number, out: Array<{ x: number; z: number }>): void;
}

const placeSources = new Map<string, LifePlaceSource>();
const lampSources = new Map<string, LampSource>();
let revision = 0;

export function registerPlaceSource(name: string, src: LifePlaceSource): void {
  placeSources.set(name, src);
  revision++;
}

export function registerLampSource(name: string, src: LampSource): void {
  lampSources.set(name, src);
  revision++;
}

/** Changes whenever a source is added (cached spots expire with it). */
export function lifePlacesRevision(): number {
  return revision;
}

/** A real lamp source exists: "lit" means near a lamp. Otherwise the villagers use built-up streets. */
export function hasLampSource(): boolean {
  return lampSources.size > 0;
}

export function lampsNear(x: number, z: number, r: number, out: Array<{ x: number; z: number }>): void {
  for (const src of lampSources.values()) src.lampsNear(x, z, r, out);
}

export function placesNear(x: number, z: number, r: number, out: LifePlace[]): void {
  const covered = new Set<LifePlaceKind>();
  for (const src of placeSources.values()) {
    src.placesNear(x, z, r, out);
    for (const k of src.kinds) covered.add(k);
  }
  for (const p of fallbackPlaces()) {
    if (covered.has(p.kind)) continue;
    if (Math.abs(p.x - x) > r || Math.abs(p.z - z) > r) continue;
    out.push(p);
  }
}

// ---------------------------------------------------------------- fallback

let FALLBACK: LifePlace[] | null = null;

function fallbackPlaces(): LifePlace[] {
  if (FALLBACK) return FALLBACK;
  const out: LifePlace[] = [];
  // Junctions on a main road (or four ways meeting): where a village's people stop to talk. The
  // villagers keep only those with houses around (a junction out in the fields stays empty).
  for (const n of trafficGraph().nodes) {
    if (!n.junction) continue;
    if (n.rank < 3 && n.ends.length < 4) continue;
    out.push({ id: `jn${n.id}`, kind: 'square', x: n.x, z: n.z });
  }
  // The basin's beaches (lakeBasinMeta landmarks)
  for (const lm of LANDMARKS) {
    if (lm.id === 'lm-oczkow' || lm.id === 'lm-zadziele') out.push({ id: lm.id, kind: 'beach', x: lm.x, z: lm.z });
    if (lm.id === 'lm-tresna') out.push({ id: lm.id, kind: 'square', x: lm.x, z: lm.z });
  }
  FALLBACK = out;
  return out;
}
