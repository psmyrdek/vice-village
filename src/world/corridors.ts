import lakeBasinMeta from './lakeBasinMeta.json';
import { CORRIDOR_HALF_WIDTH, PRZEGIBEK_ROUTE, PRZEGIBEK_SUMMIT, SUMMIT_PAD_RADIUS } from './przegibekCorridor';

/**
 * Every playable road outside the Jezioro Żywieckie basin rectangle: the one to Przełęcz Przegibek
 * (which keeps its own bed, przegibekCorridor.ts), the one up Góra Żar and the one to Przełęcz
 * Kocierska (ordinary chunk roads, graded by roadGrading.ts), and the second way up to Kocierska, ul.
 * Turystyczna and ul. Widokowa, which meet the rest of the map at both ends. Whatever is true of "any corridor"
 * (the playable area, solid trees, hikers at the top, maps, names) asks this module; only what is
 * about the Przegibek road itself reads przegibekCorridor.ts.
 *
 * No dependency on mapData: mapData reads this module (and gives the summit pads their height).
 */
export interface Corridor {
  id: string;
  /** Name of the road, for a road point that has no street name of its own. */
  name: string;
  /** From where it leaves the rest of the map up to its end. */
  route: Array<[number, number]>;
  /** None where the road goes on into another one instead of ending at the top. */
  summit?: Summit;
}

/** Where a corridor's road ends: a level, paved turnaround. */
export interface Summit {
  id: string;
  name: string;
  /** Second line on the HUD: its height. */
  detail: string;
  x: number;
  z: number;
  /** Radius (m) of the level, paved pad. */
  radius: number;
}

export interface CorridorTrafficBoost {
  /** Optional road name included in the boost even if its OSM rank is lower (e.g. one-way splitter). */
  roadName?: string;
  /** Minimum road rank promoted on this corridor's arterial carriageway. */
  minRank: number;
  /** Multiplier applied to edge traffic density. */
  scale: number;
  /** Floor density (cars/km) on matched edges. */
  minDensity: number;
}

interface CorridorRule {
  roadName?: string;
  summitDetail?: string;
  /** Where the road is closed to cars in reality (OSM motor_vehicle=private) from here to its end. */
  closedToCarsFrom?: [number, number];
  /** Higher NPC traffic density along a major arterial corridor. */
  trafficBoost?: CorridorTrafficBoost;
}

const CORRIDOR_RULES: Record<string, CorridorRule> = {
  skrzyczne: {
    roadName: 'Droga na Skrzyczne',
    summitDetail: '1257 m n.p.m.',
    closedToCarsFrom: [-8473.8, 6419.6],
  },
  zar: {
    roadName: 'Droga na Żar',
    summitDetail: '761 m n.p.m.',
    closedToCarsFrom: [4541.3, -7633.2],
  },
  kocierz: {
    roadName: 'Droga na Kocierz',
    summitDetail: '718 m n.p.m.',
  },
  zywiecka: {
    trafficBoost: { roadName: 'ul. Żywiecka', minRank: 4, scale: 2.8, minDensity: 20 },
  },
};

const RAW = (lakeBasinMeta as unknown as { corridors?: Array<{ id: string; name: string; route: number[][]; summit?: number[] }> }).corridors ?? [];

export const CORRIDORS: readonly Corridor[] = [
  {
    id: 'przegibek',
    name: 'Droga na Przegibek',
    route: PRZEGIBEK_ROUTE,
    summit: { id: 'przegibek', name: 'Przełęcz Przegibek', detail: '663 m n.p.m.', x: PRZEGIBEK_SUMMIT[0], z: PRZEGIBEK_SUMMIT[1], radius: SUMMIT_PAD_RADIUS },
  },
  ...RAW.filter((c) => c.route.length >= 2).map((c): Corridor => {
    const rule = CORRIDOR_RULES[c.id];
    return {
      id: c.id,
      name: rule?.roadName ?? c.name,
      route: c.route.map((p): [number, number] => [p[0], p[1]]),
      summit: c.summit && { id: c.id, name: c.name, detail: rule?.summitDetail ?? '', x: c.summit[0], z: c.summit[1], radius: SUMMIT_PAD_RADIUS },
    };
  }),
  // Węzeł Mikuszowice: links the north end of S1 to ul. Żywiecka via DW 942 (and the western
  // DW 942 interchange loop) so the whole interchange is seamlessly playable without an invisible
  // boundary cutting across the ramps and viaducts.
  {
    id: 'mikuszowice',
    name: 'Węzeł Mikuszowice',
    route: [
      [-7668.5, -7228.5],
      [-7689, -7295],
      [-7691, -7309],
      [-7646, -7501],
      [-7574, -7585],
      [-7498, -7577],
      [-7460, -7546],
      [-7413, -7552],
    ],
  },
  {
    id: 'mikuszowice-west',
    name: 'DW 942',
    route: [
      [-7624, -7590],
      [-7695, -7503],
      [-7793, -7496],
    ],
  },
];

export const SUMMITS: readonly Summit[] = CORRIDORS.flatMap((c) => c.summit ?? []);

export function corridorById(id: string): Corridor | undefined {
  return CORRIDORS.find((c) => c.id === id);
}

/**
 * The foot of a corridor's climb: the last point of its route that still lies in the lowest tenth of
 * the height between its lowest point and its summit. Null for a corridor the map does not have.
 */
export function climbStart(id: string, height: (x: number, z: number) => number): { x: number; z: number } | null {
  const c = corridorById(id);
  if (!c) return null;
  const ys = c.route.map(([x, z]) => height(x, z));
  const low = Math.min(...ys);
  const limit = low + 0.1 * (ys[ys.length - 1] - low);
  let i = ys.length - 1;
  while (i > 0 && ys[i] > limit) i--;
  return { x: c.route[i][0], z: c.route[i][1] };
}

/** The stretches of the corridors closed to cars, as polylines. */
export function closedToCars(): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  for (const c of CORRIDORS) {
    const from = CORRIDOR_RULES[c.id]?.closedToCarsFrom;
    if (!from) continue;
    let k = 0;
    let best = Infinity;
    c.route.forEach(([x, z], i) => {
      const d = Math.hypot(x - from[0], z - from[1]);
      if (d < best) {
        best = d;
        k = i;
      }
    });
    if (best < 30) out.push(c.route.slice(k));
  }
  return out;
}

/** Corridors whose main arterial carriageway carries higher NPC traffic density. */
export function trafficBoostCorridors(): Array<{ corridor: Corridor; boost: CorridorTrafficBoost }> {
  const out: Array<{ corridor: Corridor; boost: CorridorTrafficBoost }> = [];
  for (const c of CORRIDORS) {
    const boost = CORRIDOR_RULES[c.id]?.trafficBoost;
    if (boost && c.route.length >= 2) out.push({ corridor: c, boost });
  }
  return out;
}

/** The summit within `r` metres of (x, z), or null. */
export function summitNear(x: number, z: number, r: number): Summit | null {
  for (const s of SUMMITS) if (Math.hypot(x - s.x, z - s.z) < r) return s;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Nearest point of any route. Every mover asks every frame (clampToPlayableArea), so the segments
// lie in a grid that answers at once within REACH; farther off (a map click, a jump) all are read.
// ---------------------------------------------------------------------------------------------
const CELL = 100;
/** A route nearer than this (m) is always found through the grid. */
const REACH = CORRIDOR_HALF_WIDTH + 50;
const key = (cx: number, cz: number): number => cx * 100003 + cz;

/** Segments as ax, az, bx, bz, corridor index. */
const SEGS: number[] = [];
CORRIDORS.forEach((c, ci) => {
  for (let i = 0; i < c.route.length - 1; i++) SEGS.push(c.route[i][0], c.route[i][1], c.route[i + 1][0], c.route[i + 1][1], ci);
});
const grid = new Map<number, number[]>();
for (let o = 0; o < SEGS.length; o += 5) {
  const cx1 = Math.floor((Math.max(SEGS[o], SEGS[o + 2]) + REACH) / CELL);
  const cz1 = Math.floor((Math.max(SEGS[o + 1], SEGS[o + 3]) + REACH) / CELL);
  for (let cx = Math.floor((Math.min(SEGS[o], SEGS[o + 2]) - REACH) / CELL); cx <= cx1; cx++) {
    for (let cz = Math.floor((Math.min(SEGS[o + 1], SEGS[o + 3]) - REACH) / CELL); cz <= cz1; cz++) {
      const list = grid.get(key(cx, cz));
      if (list) list.push(o);
      else grid.set(key(cx, cz), [o]);
    }
  }
}
const ALL = Array.from({ length: SEGS.length / 5 }, (_, i) => i * 5);

export interface CorridorPoint {
  x: number;
  z: number;
  d: number;
  corridor: Corridor;
}

function nearestOf(list: readonly number[], x: number, z: number, out: CorridorPoint): void {
  let best = Infinity;
  for (const o of list) {
    const ax = SEGS[o];
    const az = SEGS[o + 1];
    const dx = SEGS[o + 2] - ax;
    const dz = SEGS[o + 3] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const px = ax + t * dx;
    const pz = az + t * dz;
    const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d2 < best) {
      best = d2;
      out.x = px;
      out.z = pz;
      out.corridor = CORRIDORS[SEGS[o + 4]];
    }
  }
  out.d = Math.sqrt(best);
}

const found: CorridorPoint = { x: 0, z: 0, d: Infinity, corridor: CORRIDORS[0] };

/** Nearest point of any corridor's route to (x, z). A shared object: copy what you keep. */
export function nearestCorridorPoint(x: number, z: number): CorridorPoint {
  const list = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (list) {
    nearestOf(list, x, z, found);
    if (found.d <= REACH) return found;
  }
  nearestOf(ALL, x, z, found);
  return found;
}

// ---------------------------------------------------------------------------------------------
// Summit pads of the corridors without a bed of their own: level ground at the road's end
// ---------------------------------------------------------------------------------------------
/** Cut / fill slope round a pad (m), as at Przełęcz Przegibek. */
const PAD_BLEND = 26;

interface SummitPad extends Summit {
  /** Height of the level ground (world Y; the asphalt lies 0.1 m above it). */
  y: number;
}
const PADS: SummitPad[] = SUMMITS.filter((s) => s.id !== 'przegibek').map((s) => ({ ...s, y: 0 }));

/** The level pad at the end of corridor `id` ("zar", "kocierz"): centre, radius and ground height. */
export function summitPad(id: string): Readonly<SummitPad> | undefined {
  return PADS.find((p) => p.id === id);
}

/** Sets the pads on the natural ground (mapData.ts, once that can be read). */
export function initSummitPads(natural: (x: number, z: number) => number): void {
  for (const p of PADS) {
    // The mean of the ground under it: as much cut as fill
    let sum = natural(p.x, p.z);
    let n = 1;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      for (const f of [0.45, 0.9]) {
        sum += natural(p.x + Math.cos(a) * p.radius * f, p.z + Math.sin(a) * p.radius * f);
        n++;
      }
    }
    p.y = sum / n;
  }
}

/** The ground `h` at (x, z) with the summit pads levelled into it. */
export function applySummitPads(x: number, z: number, h: number): number {
  for (const p of PADS) {
    const d = Math.hypot(x - p.x, z - p.z) - p.radius;
    if (d >= PAD_BLEND) continue;
    if (d <= 0) return p.y;
    const t = d / PAD_BLEND;
    h += (p.y - h) * (1 - t * t * (3 - 2 * t));
  }
  return h;
}

/** Height of the pad at (x, z) or within `margin` m of it, or null off every pad (its slope does not count). */
export function summitPadY(x: number, z: number, margin = 0): number | null {
  for (const p of PADS) if (Math.hypot(x - p.x, z - p.z) <= p.radius + margin) return p.y;
  return null;
}
