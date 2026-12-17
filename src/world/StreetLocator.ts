/**
 * "Where am I?", answered once per frame for the active mover and shared by the HUD street
 * plate, the minimap (which street to highlight) and the debug state. Works everywhere the
 * player can be: on a named street, an unnamed track, a road number, the pier, the lake,
 * the pitch, a field, the mountain roads and the summits they end at.
 *
 * Venue names (the marina, shops, hotels) are never written here: they come from LANDMARKS
 * in mapData.ts, the one table of places the maps also read.
 */
import {
  DAM_POLYGON,
  HALNY_PIER,
  LANDMARKS,
  OSM_RAILWAYS,
  RAIL_STATIONS,
  RADAR_LOCAL_ROADS,
  RADAR_LOOP_ROADS,
  ROADS,
  RoadSegment,
  getStreamedRoadSegments,
  getStreamedRoadsRevision,
  damLineZ,
  isBelowDam,
  isOnHalnyPier,
  isPointInFootballPitch,
  isPointInLake,
  pointToSegmentDistance,
  WATER_BODIES,
  WORLD_BOUNDS,
  waterBodyAt,
} from './mapData';
import { StreetName, formatRouteNumber, isRouteNumber, splitStreetName } from './streetNames';
import { LOCALITY_DATA } from './basinPois';
import { SUMMITS, summitNear } from './corridors';
import { isInSchoolGround } from './schoolGround';

export type PlaceKind =
  | 'street' // a named street
  | 'route' // a road known only by its number (DW 948)
  | 'unnamed' // a road or track with no name
  | 'pier'
  | 'lake'
  | 'pitch'
  | 'summit'
  | 'rail'
  | 'offroad';

export interface PlayerLocation {
  kind: PlaceKind;
  /** Main line: "ul. Krakowska", "Jezioro Żywieckie". */
  title: string;
  /** Second line: locality, nearby street and its distance, landmark ("Żywiec", "ul. Spokojna • 60 m"). */
  detail: string;
  /** The street the mover is on, split for a plate; null off named streets. */
  street: StreetName | null;
  /** Raw data name of the road being followed (the minimap highlights every piece of it). */
  roadName: string | null;
  /** Village or town around the point, or '' where none is certain. */
  locality: string;
}

/**
 * Localities, as rough areas: the first one that contains the point wins. Deliberately
 * conservative: where it is not clear which village a point lies in, nothing is shown.
 */
const LOCALITIES: Array<{ name: string; test: (x: number, z: number) => boolean }> = [
  ...SUMMITS.map((s) => ({ name: s.name, test: (x: number, z: number) => Math.hypot(x - s.x, z - s.z) < 500 })),
  { name: 'Tresna', test: (x, z) => Math.hypot(x - 2685, z + 2645) < 850 },
  { name: 'Zarzecze', test: (x, z) => x > -1250 && x < 700 && z > -1150 && z < 860 },
  { name: 'Pietrzykowice', test: (x, z) => x > -1250 && x < 300 && z >= 860 && z < 1700 },
  { name: 'Żywiec', test: (x, z) => x > 200 && x < 2600 && z > 2000 && z < 3600 },
  { name: 'Zadziele', test: (x, z) => x > 2400 && x < 4000 && z > 0 && z < 1500 },
  { name: 'Oczków', test: (x, z) => x > 2900 && x < WORLD_BOUNDS.maxX && z > -2000 && z <= 0 },
];

/**
 * Everywhere the hand-drawn areas above do not decide: the OSM village boundaries
 * (fetch-basin-osm.mjs step 6c), and inside a town the nearest of its parts
 * (Żywiec: Moszczanica, Rędzina, Zabłocie...). Covers Pietrzykowice south of the line above,
 * Czernichów, both Międzybrodzia and the villages along the corridor.
 */
interface LocalityArea {
  name: string;
  poly: Array<[number, number]>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
const OSM_LOCALITY_AREAS: LocalityArea[] = LOCALITY_DATA.areas.map((a) => {
  const poly = a.poly.map((p): [number, number] => [p[0], p[1]]);
  return {
    name: a.name,
    poly,
    minX: Math.min(...poly.map((p) => p[0])),
    maxX: Math.max(...poly.map((p) => p[0])),
    minZ: Math.min(...poly.map((p) => p[1])),
    maxZ: Math.max(...poly.map((p) => p[1])),
  };
});
/** Town parts that name themselves (a town's centre point is named after the town). */
const TOWN_PARTS = LOCALITY_DATA.places.filter((p) => p.kind === 'suburb' && p.name !== 'Śródmieście');
const TOWN_PART_RADIUS = 1300;

function osmLocalityAt(x: number, z: number): string {
  for (const a of OSM_LOCALITY_AREAS) {
    if (x < a.minX || x > a.maxX || z < a.minZ || z > a.maxZ) continue;
    if (!pointInPolygon(x, z, a.poly)) continue;
    // A town's own parts, the nearest one within reach
    let part = '';
    let bestD = TOWN_PART_RADIUS;
    for (const p of TOWN_PARTS) {
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < bestD && pointInPolygon(p.x, p.z, a.poly)) {
        bestD = d;
        part = p.name;
      }
    }
    return part || a.name;
  }
  return '';
}

/** Never-empty fallback: the landscape around, where no village or street is close. */
function regionAt(x: number, z: number): string {
  if (x > WORLD_BOUNDS.maxX) return 'Beskid Mały';
  if (!isBelowDam(x, z)) return 'Kotlina Żywiecka';
  return z < -6000 ? 'Beskid Mały' : 'Dolina Soły';
}

export function localityAt(x: number, z: number): string {
  for (const l of LOCALITIES) if (l.test(x, z)) return l.name;
  return osmLocalityAt(x, z);
}

/** "60 m" below a kilometre (10 m steps), "1.2 km" above. */
export function formatMetres(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`;
}

interface Seg {
  name: string;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  half: number;
}

// Basin-wide roads that never unload: the core streets plus the lake-loop and local roads the
// minimap draws (so far shores have names even before their chunks stream in)
const STATIC_SEGS: Seg[] = [];
for (const r of ROADS) STATIC_SEGS.push({ name: r.name, x1: r.x1, z1: r.z1, x2: r.x2, z2: r.z2, half: r.width / 2 });
for (const r of [...RADAR_LOOP_ROADS, ...RADAR_LOCAL_ROADS]) {
  for (let i = 0; i < r.points.length - 1; i++) {
    const [x1, z1] = r.points[i];
    const [x2, z2] = r.points[i + 1];
    STATIC_SEGS.push({ name: r.name, x1, z1, x2, z2, half: r.width / 2 });
  }
}

// 100 m grid over the static segments: a query looks at its own cell and the ring around it
const CELL = 100;
const grid = new Map<string, Seg[]>();
for (const s of STATIC_SEGS) {
  const minX = Math.floor(Math.min(s.x1, s.x2) / CELL);
  const maxX = Math.floor(Math.max(s.x1, s.x2) / CELL);
  const minZ = Math.floor(Math.min(s.z1, s.z2) / CELL);
  const maxZ = Math.floor(Math.max(s.z1, s.z2) / CELL);
  for (let cx = minX; cx <= maxX; cx++) {
    for (let cz = minZ; cz <= maxZ; cz++) {
      const key = `${cx},${cz}`;
      let list = grid.get(key);
      if (!list) grid.set(key, (list = []));
      list.push(s);
    }
  }
}

function forEachStaticSeg(x: number, z: number, radius: number, fn: (s: Seg) => void): void {
  const r = Math.ceil(radius / CELL);
  const cx = Math.floor(x / CELL);
  const cz = Math.floor(z / CELL);
  const seen = new Set<Seg>();
  for (let ix = cx - r; ix <= cx + r; ix++) {
    for (let iz = cz - r; iz <= cz + r; iz++) {
      const list = grid.get(`${ix},${iz}`);
      if (!list) continue;
      for (const s of list) {
        if (seen.has(s)) continue;
        seen.add(s);
        fn(s);
      }
    }
  }
}

function forEachStreamedSeg(fn: (s: RoadSegment) => void): void {
  for (const segs of getStreamedRoadSegments()) for (const s of segs) fn(s);
}

function pointInPolygon(x: number, z: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Heading (0 = north / -Z, positive towards west) along a segment. */
function segHeading(x1: number, z1: number, x2: number, z2: number): number {
  return Math.atan2(-(x2 - x1), -(z2 - z1));
}

/** Within this of a summit's turnaround the place is the summit itself (m). */
const SUMMIT_REACH = SUMMITS[0].radius + 25;

/** Middle of Zapora w Tresnej's crest (world metres). */
const DAM_CENTRE: [number, number] = [2454, -3014];

const MARINA = (() => {
  let best: (typeof LANDMARKS)[number] | null = null;
  let bestD = 40;
  for (const lm of LANDMARKS) {
    const d = Math.hypot(lm.x - HALNY_PIER.xStart, lm.z - HALNY_PIER.z);
    if (d < bestD) {
      bestD = d;
      best = lm;
    }
  }
  return best;
})();

/**
 * The second line without repeats: drops parts that say again what the main line or an
 * earlier part says ("Tresna • DW 948 • Tresna" under "DW 948" becomes "Tresna").
 */
function dedupeDetail(title: string, detail: string): string {
  const seen = new Set(title.split(' • ').map((p) => p.trim().toLowerCase()));
  const out: string[] = [];
  for (const raw of detail.split(' • ')) {
    const part = raw.trim();
    const key = part.toLowerCase();
    if (!part || seen.has(key)) continue;
    seen.add(key);
    out.push(part);
  }
  return out.join(' • ');
}

export class StreetLocator {
  private last: PlayerLocation = {
    kind: 'offroad',
    title: '',
    detail: '',
    street: null,
    roadName: null,
    locality: '',
  };
  private lastX = NaN;
  private lastZ = NaN;
  private lastHeading = NaN;
  private lastRevision = -1;
  private lastForce = '';

  /** The last answer (what the HUD shows). */
  public get current(): PlayerLocation {
    return this.last;
  }

  /**
   * Where (x, z) is for a mover facing `heading`. Recomputed only after ~1.5 m of travel, a
   * turn, or when streamed roads load or unload; otherwise the last answer is returned.
   * `context` lets a caller force a recompute when the mover changes ("boat", "foot", ...).
   */
  public update(x: number, z: number, heading: number, context = ''): PlayerLocation {
    const rev = getStreamedRoadsRevision();
    const turned = Math.abs(Math.atan2(Math.sin(heading - this.lastHeading), Math.cos(heading - this.lastHeading)));
    if (
      Math.abs(x - this.lastX) + Math.abs(z - this.lastZ) < 1.5 &&
      !(turned > 0.35) &&
      rev === this.lastRevision &&
      context === this.lastForce
    ) {
      return this.last;
    }
    this.lastX = x;
    this.lastZ = z;
    this.lastHeading = heading;
    this.lastRevision = rev;
    this.lastForce = context;
    this.last = this.locate(x, z, heading);
    return this.last;
  }

  /** A fresh answer for any point (no caching, no hysteresis): map pins, debug. */
  public locate(x: number, z: number, heading = NaN): PlayerLocation {
    const locality = localityAt(x, z);
    const make = (kind: PlaceKind, title: string, detail: string, street: StreetName | null = null, roadName: string | null = null): PlayerLocation =>
      ({ kind, title, detail: dedupeDetail(title, detail), street, roadName, locality });

    // The paved turnaround at the end of a mountain road
    const summit = summitNear(x, z, SUMMIT_REACH);
    if (summit) return make('summit', summit.name, summit.detail);
    if (isOnHalnyPier(x, z)) {
      return make('pier', MARINA?.name ?? 'Jezioro Żywieckie', MARINA ? 'Jezioro Żywieckie' : '');
    }
    if (isPointInLake(x, z)) {
      const lake = WATER_BODIES[waterBodyAt(x, z)].name;
      const near = this.nearestNamed(x, z, 1500);
      const shore = near ? `${near.name.full} • ${formatMetres(near.d)}` : locality;
      return make('lake', lake, shore);
    }

    // The road under the mover: near enough to be on it, and at a junction the one whose
    // direction matches the heading (so crossing a side street does not flip the name)
    let best: { name: string; score: number } | null = null;
    const consider = (name: string, x1: number, z1: number, x2: number, z2: number, half: number) => {
      const d = pointToSegmentDistance(x, z, x1, z1, x2, z2);
      if (d > half + 2.5) return;
      let score = d;
      if (Number.isFinite(heading)) {
        const diff = segHeading(x1, z1, x2, z2) - heading;
        score += 6 * (1 - Math.abs(Math.cos(diff)));
      }
      // Keep the road already shown unless another one is clearly better
      if (name === this.last.roadName) score -= 2;
      // A name beats no name when both are under the wheels
      if (!splitStreetName(name) && !isRouteNumber(name)) score += 1.5;
      if (!best || score < best.score) best = { name, score };
    };
    forEachStaticSeg(x, z, 30, (s) => consider(s.name, s.x1, s.z1, s.x2, s.z2, s.half));
    forEachStreamedSeg((s) => {
      if (Math.abs(s.x1 - x) > 400 && Math.abs(s.x2 - x) > 400) return;
      if (Math.abs(s.z1 - z) > 400 && Math.abs(s.z2 - z) > 400) return;
      consider(s.name, s.x1, s.z1, s.x2, s.z2, s.width / 2);
    });

    const landmark = this.nearestLandmark(x, z, 40);
    // On Zapora w Tresnej: the dam body, or the crest road along the dam line
    const onDam =
      pointInPolygon(x, z, DAM_POLYGON) ||
      (Math.hypot(x - DAM_CENTRE[0], z - DAM_CENTRE[1]) < 330 && Math.abs(z - damLineZ(x)) < 25);
    const extras = (...parts: string[]) => parts.filter((p) => p).join(' • ');

    if (isPointInFootballPitch(x, z, 4) || isInSchoolGround(x, z)) {
      return make('pitch', 'Boisko', extras(landmark ?? '', locality));
    }

    const found = best as { name: string; score: number } | null;
    if (found) {
      const raw = found.name;
      const street = splitStreetName(raw);
      const place = extras(onDam ? 'Zapora w Tresnej' : '', landmark ?? '', locality);
      if (street) return make('street', street.full, place, street, raw);
      if (isRouteNumber(raw)) return make('route', formatRouteNumber(raw), place, null, raw);
      if (raw === 'Parking') return make('unnamed', 'Parking', place, null, raw);
      if (raw && raw !== 'Droga lokalna' && raw !== 'Droga wokół jeziora') {
        // A named path that is not a street (the wał)
        return make('unnamed', raw, place, null, raw);
      }
      // No name of its own: the nearest street and how far it is, as off the road
      return this.offRoad('unnamed', x, z, landmark, locality, onDam ? 'Zapora w Tresnej' : '', raw);
    }

    // Off every road: on line 139 (the whole line, core to Żywiec), at a halt when by its platform
    for (const rail of OSM_RAILWAYS) {
      for (let i = 0; i < rail.points.length - 1; i++) {
        const [x1, z1] = rail.points[i];
        const [x2, z2] = rail.points[i + 1];
        if (pointToSegmentDistance(x, z, x1, z1, x2, z2) < 6) {
          const stop = RAIL_STATIONS.find((st) => Math.hypot(st.x - x, st.z - z) < 60);
          return make('rail', rail.name || 'Linia kolejowa nr 139', extras(stop ? `Przystanek ${stop.name}` : '', locality));
        }
      }
    }
    return this.offRoad('offroad', x, z, landmark, locality, '', null);
  }

  /**
   * Off any named road the main line says where the player IS: a landmark when one is close,
   * otherwise the village, otherwise the landscape. The nearest street within 600 m, with its
   * distance, is only the second line.
   */
  private offRoad(kind: PlaceKind, x: number, z: number, landmark: string | null, locality: string, extra: string, roadName: string | null): PlayerLocation {
    const near = this.nearestNamed(x, z, 600);
    const title = landmark ?? (locality || regionAt(x, z));
    const street = near ? `${near.name.full} • ${formatMetres(near.d)}` : '';
    const detail = [extra, landmark ? locality : '', street].filter((p) => p).join(' • ');
    return { kind, title, detail: dedupeDetail(title, detail), street: null, roadName, locality };
  }

  /** Nearest named street within `radius` metres (static roads and loaded chunks). */
  public nearestNamed(x: number, z: number, radius: number): { name: StreetName; raw: string; d: number } | null {
    let bestD = radius;
    let bestRaw: string | null = null;
    const test = (name: string, x1: number, z1: number, x2: number, z2: number) => {
      const d = pointToSegmentDistance(x, z, x1, z1, x2, z2);
      if (d >= bestD || !splitStreetName(name)) return;
      bestD = d;
      bestRaw = name;
    };
    forEachStaticSeg(x, z, radius, (s) => test(s.name, s.x1, s.z1, s.x2, s.z2));
    forEachStreamedSeg((s) => test(s.name, s.x1, s.z1, s.x2, s.z2));
    if (bestRaw === null) return null;
    return { name: splitStreetName(bestRaw)!, raw: bestRaw, d: bestD };
  }

  /**
   * For the minimap: every named street within `radius` of (x, z), with its point nearest
   * to (x, z) and that distance; and the pieces of road `highlight` (raw name) in reach.
   */
  public streetsAround(
    x: number,
    z: number,
    radius: number,
    highlight: string | null
  ): { labels: Array<{ raw: string; name: StreetName; x: number; z: number; d: number }>; pieces: number[] } {
    const best = new Map<string, { x: number; z: number; d: number }>();
    const pieces: number[] = [];
    const test = (name: string, x1: number, z1: number, x2: number, z2: number) => {
      if (Math.min(x1, x2) > x + radius || Math.max(x1, x2) < x - radius) return;
      if (Math.min(z1, z2) > z + radius || Math.max(z1, z2) < z - radius) return;
      if (highlight !== null && name === highlight) pieces.push(x1, z1, x2, z2);
      const dx = x2 - x1;
      const dz = z2 - z1;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / l2)) : 0;
      const px = x1 + t * dx;
      const pz = z1 + t * dz;
      const d = Math.hypot(px - x, pz - z);
      if (d > radius) return;
      const prev = best.get(name);
      if (prev && d >= prev.d) return;
      // The label sits a little way along the street, away from the player: at the nearest
      // point it would land on the junction with the road being followed
      const far = Math.hypot(x2 - x, z2 - z) > Math.hypot(x1 - x, z1 - z) ? 1 : 0;
      const ex = far ? x2 : x1;
      const ez = far ? z2 : z1;
      const run = Math.hypot(ex - px, ez - pz);
      const k = run > 0 ? Math.min(35, run * 0.6) / run : 0;
      best.set(name, { x: px + (ex - px) * k, z: pz + (ez - pz) * k, d });
    };
    forEachStaticSeg(x, z, radius, (s) => test(s.name, s.x1, s.z1, s.x2, s.z2));
    forEachStreamedSeg((s) => test(s.name, s.x1, s.z1, s.x2, s.z2));
    const labels: Array<{ raw: string; name: StreetName; x: number; z: number; d: number }> = [];
    for (const [raw, at] of best) {
      const name = splitStreetName(raw);
      if (name) labels.push({ raw, name, ...at });
    }
    labels.sort((a, b) => a.d - b.d);
    return { labels, pieces };
  }

  private nearestLandmark(x: number, z: number, radius: number): string | null {
    let best: string | null = null;
    let bestD = radius;
    for (const lm of LANDMARKS) {
      const d = Math.hypot(x - lm.x, z - lm.z);
      if (d < bestD) {
        bestD = d;
        best = lm.name;
      }
    }
    return best;
  }
}
