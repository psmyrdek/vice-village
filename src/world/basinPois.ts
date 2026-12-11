/**
 * Named places of the whole playable area (core, basin and the Przegibek corridor), from OSM via
 * fetch-basin-osm.mjs step 6c: churches, schools, shops, cafés, hotels, parks... Used for the map
 * pins (LANDMARKS in mapData.ts takes the major ones) and open to anything that needs to know
 * where people go: villagers' gathering spots, signs, discoveries.
 */
import lakeBasinMeta from './lakeBasinMeta.json';

export type PoiKind =
  | 'church'
  | 'school'
  | 'kindergarten'
  | 'civic'
  | 'fire_station'
  | 'restaurant'
  | 'cafe'
  | 'service'
  | 'market'
  | 'fuel'
  | 'bus'
  | 'supermarket'
  | 'shop'
  | 'hotel'
  | 'museum'
  | 'viewpoint'
  | 'castle'
  | 'shrine'
  | 'marina'
  | 'park'
  | 'sport'
  | 'beach';

export interface Poi {
  kind: PoiKind;
  name: string;
  x: number;
  z: number;
}

const meta = lakeBasinMeta as unknown as {
  pois?: Array<[string, string, number, number]>;
  localities?: {
    areas: Array<{ name: string; poly: number[][] }>;
    places: Array<{ name: string; kind: string; x: number; z: number }>;
  };
};

export const BASIN_POIS: readonly Poi[] = (meta.pois ?? []).map(([kind, name, x, z]) => ({ kind: kind as PoiKind, name, x, z }));

/** Village boundaries and town-part points (StreetLocator's locality line). */
export const LOCALITY_DATA = meta.localities ?? { areas: [], places: [] };

const CELL = 200;
const grid = new Map<string, Poi[]>();
for (const p of BASIN_POIS) {
  const key = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`;
  const list = grid.get(key);
  if (list) list.push(p);
  else grid.set(key, [p]);
}

/**
 * Named places within `r` metres of (x, z), nearest first; `kinds` keeps only those kinds.
 * Example (villagers gathering at church, the shop and the bus stop):
 *   getPoisNear(x, z, 300, ['church', 'shop', 'supermarket', 'cafe'])
 */
export function getPoisNear(x: number, z: number, r: number, kinds?: readonly PoiKind[]): Poi[] {
  const out: Array<{ p: Poi; d: number }> = [];
  const c0x = Math.floor((x - r) / CELL);
  const c1x = Math.floor((x + r) / CELL);
  const c0z = Math.floor((z - r) / CELL);
  const c1z = Math.floor((z + r) / CELL);
  for (let cx = c0x; cx <= c1x; cx++) {
    for (let cz = c0z; cz <= c1z; cz++) {
      for (const p of grid.get(`${cx},${cz}`) ?? []) {
        if (kinds && !kinds.includes(p.kind)) continue;
        const d = Math.hypot(p.x - x, p.z - z);
        if (d <= r) out.push({ p, d });
      }
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out.map((o) => o.p);
}
