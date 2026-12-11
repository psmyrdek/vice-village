import { getPoisNear, type PoiKind } from './basinPois';
import { BEACHES, beachShore } from './LakeLife';
import type * as THREE from 'three';
import { DINO_OSP_PLAZA, HALNY_PIER, LANDMARKS } from './mapData';
import { getBusStops, getLampSpotsNear } from './StreetFurniture';
import { trafficGraph } from './trafficNetwork';

/**
 * Where people gather and where the streets are lit, for the villagers (Villagers.ts), map-wide.
 *
 * Other systems fill this in through two small source interfaces, so the villagers never test
 * where a place is or which dataset it came from:
 * - street lamps (`registerLampSource`): the street-furniture builder (lamps along built-up
 *   streets and main roads, in the core and in every streamed chunk);
 * - places (`registerPlaceSource`): bus stops with their benches (street furniture), churches,
 *   shops, schools, civic buildings, restaurants, beaches and piers. The named places of the whole
 *   map (`basinPois.ts`, core included) are registered below as the `pois` source; it has no
 *   beaches and no bus stops, so those still come from the fallback / street furniture.
 *
 * Until a real source for a kind is registered, a fallback derived from data every build already
 * has stands in for it (FALLBACK below): main-road junctions as village meeting points, the
 * basin's beaches from its landmarks, and "lit" = a built-up street (decided by the villagers
 * from the houses around, see `hasLampSource()`). A registered source for a kind replaces the
 * fallback for that kind everywhere, so nothing is counted twice.
 */

export type LifePlaceKind = 'busStop' | 'church' | 'shop' | 'school' | 'civic' | 'restaurant' | 'square' | 'beach' | 'pier';

export interface LifePlace {
  /** Stable across calls (spots are cached by it). */
  id: string;
  kind: LifePlaceKind;
  /** The place (a POI's building centroid or entrance, a stop's pole, a beach's middle). */
  x: number;
  z: number;
  /** Bus stop: the benches people sit on (world position, seat top, facing; heading 0 = -Z). */
  seats?: ReadonlyArray<{ x: number; z: number; y: number; heading: number }>;
  /** Bus stop: the way a waiting person faces (toward the road; heading 0 = -Z). */
  heading?: number;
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

// ---------------------------------------------------------------- street furniture (WP-A)

// Street lamps: every lamp that exists now, core and loaded chunks (StreetFurniture's grid)
const lampScratch: THREE.Vector3[] = [];
registerLampSource('street-furniture', {
  lampsNear(x, z, r, out) {
    for (const p of getLampSpotsNear(x, z, r, lampScratch)) out.push({ x: p.x, z: p.z });
  },
});

// Bus stops: every stop that exists now, with its bench seats (none without a shelter)
registerPlaceSource('bus-stops', {
  kinds: ['busStop'],
  placesNear(x, z, r, out) {
    for (const b of getBusStops()) {
      if (Math.abs(b.x - x) > r || Math.abs(b.z - z) > r) continue;
      out.push({ id: `bus:${b.owner}:${Math.round(b.x)}:${Math.round(b.z)}`, kind: 'busStop', x: b.x, z: b.z, seats: b.seats, heading: b.heading });
    }
  },
});

/** Is this bench seat one of a registered bus stop's (then the stop brings its sitters)? */
export function isBusStopSeat(seat: object): boolean {
  for (const b of getBusStops()) if (b.seats.includes(seat as (typeof b.seats)[number])) return true;
  return false;
}

// ---------------------------------------------------------------- named places (WP-B)

/** basinPois kinds people gather in front of, as life-place kinds (the rest draw nobody). */
const POI_KIND: Partial<Record<PoiKind, LifePlaceKind>> = {
  church: 'church',
  school: 'school',
  kindergarten: 'school',
  shop: 'shop',
  supermarket: 'shop',
  market: 'shop',
  service: 'shop',
  fuel: 'shop',
  civic: 'civic',
  fire_station: 'civic',
  restaurant: 'restaurant',
  cafe: 'restaurant',
  hotel: 'restaurant',
  marina: 'pier',
};
const POI_KINDS = Object.keys(POI_KIND) as PoiKind[];

/**
 * Places with a hand-built scene of their own, where the villagers already lay out bespoke spots
 * (Villagers.buildSpots: the anglers on the Halny pier, the shoppers on the Dino forecourt): the
 * POI there would put a second group beside them.
 */
const BESPOKE: Array<{ x: number; z: number; r: number }> = [
  { x: (HALNY_PIER.xStart + HALNY_PIER.xEnd) / 2, z: HALNY_PIER.z, r: 90 },
  (() => {
    const [x, z] = DINO_OSP_PLAZA.toWorld(0, 0);
    return { x, z, r: 45 };
  })(),
];

registerPlaceSource('pois', {
  kinds: ['church', 'shop', 'school', 'civic', 'restaurant', 'pier'],
  placesNear(x, z, r, out) {
    for (const p of getPoisNear(x, z, r, POI_KINDS)) {
      const kind = POI_KIND[p.kind];
      if (!kind) continue;
      if (BESPOKE.some((b) => Math.hypot(p.x - b.x, p.z - b.z) < b.r)) continue;
      out.push({ id: `poi:${p.kind}:${Math.round(p.x)}:${Math.round(p.z)}`, kind, x: p.x, z: p.z });
    }
  },
});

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
  // The basin's beaches: on the same shore as their swimming areas (LakeLife.beachShore)
  for (const b of BEACHES) {
    const shore = beachShore(b.x, b.z);
    if (shore) out.push({ id: b.id, kind: 'beach', x: shore.x, z: shore.z, waterX: shore.wx, waterZ: shore.wz });
  }
  for (const lm of LANDMARKS) {
    if (lm.id === 'lm-tresna') out.push({ id: lm.id, kind: 'square', x: lm.x, z: lm.z });
  }
  FALLBACK = out;
  return out;
}
