import osmData from './osmZarzecze.json';
import lakeBasinMeta from './lakeBasinMeta.json';
import { sampleDemHeight } from './elevation';
import { EMBANKMENT, EMBANKMENT_SAMPLES, embankmentY, initEmbankment } from './zarzeczeEmbankment';
import {
  CORRIDOR_HALF_WIDTH,
  LOWER_LAKE_LEVEL,
  PRZEGIBEK_ROUTE,
  PRZEGIBEK_SUMMIT,
  SUMMIT_PAD_RADIUS,
  initRoadBedProfile,
  isBelowDam,
  nearestRoutePoint,
  readRoadBedY,
  roadBedWeight,
  signedLowerLakeDistance,
} from './przegibekCorridor';
export {
  LOWER_LAKE_LEVEL,
  LOWER_LAKE_POLYGON,
  PRZEGIBEK_ROUTE,
  PRZEGIBEK_SUMMIT,
  SUMMIT_PAD_RADIUS,
  damLineZ,
  getDamCrestY,
  getSummitBedY,
  isBelowDam,
} from './przegibekCorridor';
export const sampleDemHeightSafe = sampleDemHeight;

export interface RoadSegment {
  id: string;
  name: string;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  width: number;
  isMain?: boolean;
}

export interface OsmRoadPolyline {
  id: string;
  name: string;
  highway: string;
  width: number;
  points: Array<[number, number]>;
  isMain: boolean;
}

export interface OsmBuilding {
  x: number;
  z: number;
  w: number;
  d: number;
  rot: number;
}

export interface OsmRailway {
  id: string;
  name: string;
  points: Array<[number, number]>;
}

export interface LevelCrossing {
  id: string;
  x: number;
  z: number;
}

export interface OsmRiver {
  id: string;
  name: string;
  width: number;
  points: Array<[number, number]>;
}

export interface OsmBridge {
  id: string;
  name: string;
  kind: 'road' | 'rail';
  width: number;
  points: Array<[number, number]>;
}

export interface ColliderBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  label?: string;
  /**
   * World Y of the top of this solid (buildings only). Used by the chase camera to keep
   * itself out of walls; movers ignore it, and boxes without it are invisible to the camera.
   */
  topY?: number;
}

export interface Landmark {
  id: string;
  name: string;
  x: number;
  z: number;
  color: string;
  icon: string;
}

interface RawOsmRoad {
  id: string;
  name: string;
  highway: string;
  width: number;
  points: number[][];
}

interface RawOsmLandmark {
  id: string;
  name: string;
  type: string;
  x: number;
  z: number;
}

/**
 * The Jezioro Żywieckie basin rectangle. The playable area is this rectangle plus the Przegibek
 * corridor (CORRIDOR_HALF_WIDTH either side of the road from Zapora w Tresnej up to Przełęcz
 * Przegibek): clamp movers with clampToPlayableArea(), not with this rectangle alone.
 */
export const WORLD_BOUNDS = {
  minX: -1250,
  maxX: 4750,
  minZ: -3550,
  maxZ: 3150,
  shoreX: 430,
};

/** Rectangle the streamed terrain tiles cover: the basin plus the mountains around the corridor. */
export const TERRAIN_TILE_BOUNDS = {
  minX: -5000,
  maxX: WORLD_BOUNDS.maxX + 400,
  minZ: -10400,
  maxZ: WORLD_BOUNDS.maxZ + 400,
};

/**
 * Keeps (x, z) inside the playable area: the basin rectangle (inset by `margin`) or within
 * CORRIDOR_HALF_WIDTH of the Przegibek route, whichever is nearer. Writes the result into `out`.
 */
export function clampToPlayableArea(
  x: number,
  z: number,
  out: { x: number; z: number },
  margin = 10
): { x: number; z: number } {
  const rx = Math.min(WORLD_BOUNDS.maxX - margin, Math.max(WORLD_BOUNDS.minX + margin, x));
  const rz = Math.min(WORLD_BOUNDS.maxZ - margin, Math.max(WORLD_BOUNDS.minZ + margin, z));
  if (rx === x && rz === z) {
    out.x = x;
    out.z = z;
    return out;
  }
  const near = nearestRoutePoint(x, z);
  if (near.d <= CORRIDOR_HALF_WIDTH) {
    out.x = x;
    out.z = z;
    return out;
  }
  const k = CORRIDOR_HALF_WIDTH / near.d;
  const cx = near.x + (x - near.x) * k;
  const cz = near.z + (z - near.z) * k;
  if (Math.hypot(cx - x, cz - z) < Math.hypot(rx - x, rz - z)) {
    out.x = cx;
    out.z = cz;
  } else {
    out.x = rx;
    out.z = rz;
  }
  return out;
}

export const CHUNK_SIZE: number = lakeBasinMeta.chunkSize;
export const AVAILABLE_CHUNKS: Set<string> = new Set(lakeBasinMeta.availableChunks as string[]);
export const LAKE_POLYGON: Array<[number, number]> = (lakeBasinMeta.lakePolygon as number[][]).map(
  (pt): [number, number] => [pt[0], pt[1]]
);
export const DAM_POLYGON: Array<[number, number]> = (lakeBasinMeta.damPolygon as number[][]).map(
  (pt): [number, number] => [pt[0], pt[1]]
);
export const BASIN_RIVERS: OsmRiver[] = (
  lakeBasinMeta.rivers as Array<{ id: string; name: string; width: number; points: number[][] }>
).map((r) => ({
  id: r.id,
  name: r.name,
  width: r.width,
  points: r.points.map((pt): [number, number] => [pt[0], pt[1]]),
}));
export const BASIN_BRIDGES: OsmBridge[] = (
  lakeBasinMeta.bridges as Array<{ id: string; name: string; kind: string; width: number; points: number[][] }>
).map((b) => ({
  id: b.id,
  name: b.name,
  kind: b.kind === 'rail' ? 'rail' : 'road',
  width: widenedBridgeWidth(b.kind, b.width),
  points: b.points.map((pt): [number, number] => [pt[0], pt[1]]),
}));
export const ZARZECZE_BRIDGES: OsmBridge[] = (
  ((osmData as unknown as { bridges?: Array<{ id: string; name: string; kind: string; width: number; points: number[][] }> }).bridges ?? [])
).map((b) => ({
  id: b.id,
  name: b.name,
  kind: b.kind === 'rail' ? 'rail' : 'road',
  width: widenedBridgeWidth(b.kind, b.width),
  points: b.points.map((pt): [number, number] => [pt[0], pt[1]]),
}));
export interface RadarRoad {
  name: string;
  width: number;
  points: Array<[number, number]>;
}

const rawMeta = lakeBasinMeta as unknown as {
  radarLoopRoads?: Array<{ name?: string; width: number; points: number[][] }>;
  radarLocalRoads?: Array<{ name?: string; width: number; points: number[][] }>;
};

export const RADAR_LOOP_ROADS: RadarRoad[] = (rawMeta.radarLoopRoads ?? []).map((r) => ({
  name: r.name ?? '',
  width: r.width,
  points: r.points.map((pt): [number, number] => [pt[0], pt[1]]),
}));

export const RADAR_LOCAL_ROADS: RadarRoad[] = (rawMeta.radarLocalRoads ?? []).map((r) => ({
  name: r.name ?? '',
  width: r.width,
  points: r.points.map((pt): [number, number] => [pt[0], pt[1]]),
}));

// Streamed road segments from currently loaded outer-basin chunks (for HUD & road detection)
const streamedRoadMap = new Map<string, RoadSegment[]>();
let streamedRoadsRevision = 0;
export function registerStreamedRoads(chunkKey: string, segments: RoadSegment[]): void {
  streamedRoadMap.set(chunkKey, segments);
  streamedRoadsRevision++;
}
export function unregisterStreamedRoads(chunkKey: string): void {
  streamedRoadMap.delete(chunkKey);
  streamedRoadsRevision++;
}
/** Changes whenever a chunk's roads load or unload: cached "is this spot on a road" answers expire with it. */
export function getStreamedRoadsRevision(): number {
  return streamedRoadsRevision;
}
export function getStreamedRoadSegments(): IterableIterator<RoadSegment[]> {
  return streamedRoadMap.values();
}

export const HALNY_PIER = {
  xStart: 426,
  xEnd: 516,
  z: -124,
  halfWidth: 3.6,
};

const MAIN_ROAD_KEYWORDS = ['Beskidzka', 'Kopernika', 'Wyszyńskiego', 'Plażowa'];

function isMainOsmRoad(name: string, highway: string): boolean {
  if (highway === 'tertiary') return true;
  return MAIN_ROAD_KEYWORDS.some((kw) => name.includes(kw));
}

/**
 * Game width bonus on every drivable road & road bridge, so there is room to slide a car.
 * The OSM/JSON data keeps its real-world widths; this widens the built world a little.
 * Kerbs, kostka pavements, junction polygons, markings, street furniture, tree & house
 * clearance, NPC lanes and the physics on-road tests all derive from this single width,
 * so the whole cross-section (asphalt + curb + pavement) moves outward together and stays
 * aligned on bends and junctions.
 */
export function widenForDrift(width: number): number {
  if (width >= 8) return width + 1.0; // arterials: 8.5 → 9.5, 9 → 10 m
  if (width >= 6) return width + 0.8; // local residential streets
  return width + 0.5; // living streets & alleys
}

/** Widened width of a road bridge deck (rail bridges keep their structural width). */
export function widenedBridgeWidth(kind: string, width: number): number {
  return kind === 'road' ? widenForDrift(width) : width;
}

export const OSM_POLYLINES: OsmRoadPolyline[] = (osmData.roads as RawOsmRoad[]).map((r) => {
  const cleanName = r.name && r.name.trim().length > 0 ? r.name.trim() : 'Droga lokalna';
  const points: Array<[number, number]> = r.points.map((pt) => [pt[0], pt[1]]);
  return {
    id: r.id,
    name: cleanName,
    highway: r.highway,
    width: widenForDrift(r.width),
    points,
    isMain: isMainOsmRoad(cleanName, r.highway),
  };
});

export const ROADS: RoadSegment[] = [];
for (const poly of OSM_POLYLINES) {
  for (let i = 0; i < poly.points.length - 1; i++) {
    const [x1, z1] = poly.points[i];
    const [x2, z2] = poly.points[i + 1];
    if (Math.hypot(x2 - x1, z2 - z1) < 0.1) continue;
    ROADS.push({
      id: `${poly.id}-${i}`,
      name: poly.name,
      x1,
      z1,
      x2,
      z2,
      width: poly.width,
      isMain: poly.isMain,
    });
  }
}

// The OSM shoreline doubles back on itself (marina basin, spit, peninsula near Przystań „Halny”),
// so it is not a function x(z). The game models the lake as "everything east of shoreX(z)":
// take the westernmost crossing of the real polyline at each z, then low-pass it along z so the
// terrain bank and the water's edge never form cliffs or 1 m-wide notches.
const SHORE_STEP = 2;
const SHORE_SMOOTH_RADIUS = 8; // metres, applied twice (≈ triangular ±16 m window)
const RAW_SHORELINE = (osmData.shoreline as number[][]).map((pt): [number, number] => [pt[0], pt[1]]);
const SHORE_MIN_Z = Math.min(...RAW_SHORELINE.map((p) => p[1]));
const SHORE_MAX_Z = Math.max(...RAW_SHORELINE.map((p) => p[1]));

function buildShoreTable(): Float32Array {
  const count = Math.floor((SHORE_MAX_Z - SHORE_MIN_Z) / SHORE_STEP) + 1;
  let table = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const z = SHORE_MIN_Z + i * SHORE_STEP;
    let westmost = Infinity;
    for (let k = 0; k < RAW_SHORELINE.length - 1; k++) {
      const [x0, z0] = RAW_SHORELINE[k];
      const [x1, z1] = RAW_SHORELINE[k + 1];
      if ((z < z0 && z < z1) || (z > z0 && z > z1)) continue;
      const x = Math.abs(z1 - z0) < 1e-6 ? Math.min(x0, x1) : x0 + ((x1 - x0) * (z - z0)) / (z1 - z0);
      if (x < westmost) westmost = x;
    }
    table[i] = westmost;
  }
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(table[i])) table[i] = i > 0 ? table[i - 1] : WORLD_BOUNDS.shoreX;
  }
  const radius = Math.round(SHORE_SMOOTH_RADIUS / SHORE_STEP);
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += table[Math.min(count - 1, Math.max(0, i + k))];
      }
      next[i] = sum / (radius * 2 + 1);
    }
    table = next;
  }
  return table;
}

const SHORE_TABLE = buildShoreTable();

/**
 * Game shoreline X of Jezioro Żywieckie for any Z (smooth, single-valued; see note above).
 */
export function getShoreXAtZ(z: number): number {
  const g = (z - SHORE_MIN_Z) / SHORE_STEP;
  if (g <= 0) return SHORE_TABLE[0];
  const last = SHORE_TABLE.length - 1;
  if (g >= last) return SHORE_TABLE[last];
  const i = Math.floor(g);
  return SHORE_TABLE[i] + (SHORE_TABLE[i + 1] - SHORE_TABLE[i]) * (g - i);
}

/** The game shoreline as [x, z] points every 10 m, ordered north to south (radar outline). */
export const SHORELINE: Array<[number, number]> = [];
for (let z = SHORE_MIN_Z; z <= SHORE_MAX_Z; z += 10) {
  SHORELINE.push([getShoreXAtZ(z), z]);
}

/**
 * Returns true if (x, z) is in Jezioro Żywieckie (excluding Halny pier, bridges, and Tresna dam).
 */
export function isPointInLake(x: number, z: number): boolean {
  if (z >= -128 && z <= -120 && x >= 426 && x <= 518) {
    return false;
  }
  if (getBridgeDeckHeight(x, z) !== null) {
    return false;
  }
  // Tresna dam crest roadway
  if (x >= 2110 && x <= 2450 && z >= -3130 && z <= -3005) {
    return false;
  }
  if (isBelowDam(x, z)) {
    // Jezioro Międzybrodzkie: deep enough water, not the DW 948 embankment along its shore
    return signedLowerLakeDistance(x, z) > 3 && computeTerrainHeight(x, z) < LOWER_LAKE_LEVEL - 0.2;
  }
  // The slab slope of the wał runs out into the shallows: dry ground, not lake
  if (embankmentY(x, z) > 0.05) return false;
  return signedLakeDistance(x, z) > 3;
}

/**
 * Lowest Y a vehicle may sink to at (x, z) before it floats: `depth` below the water surface of
 * whichever lake is there. -Infinity where there is no standing water (e.g. the Soła valley below
 * Zapora w Tresnej, which lies lower than Jezioro Żywieckie).
 */
export function getWaterFloorY(x: number, z: number, depth: number): number {
  if (!isBelowDam(x, z)) return -depth;
  return signedLowerLakeDistance(x, z) > 0 ? LOWER_LAKE_LEVEL - depth : -Infinity;
}

const LANDMARK_STYLE: Record<string, { color: string; icon: string }> = {
  church: { color: '#facc15', icon: '✝' },
  fire_station: { color: '#ef4444', icon: '🚒' },
  school: { color: '#fb923c', icon: '🏫' },
  marina: { color: '#38bdf8', icon: '⚓' },
  shop: { color: '#22c55e', icon: '🛒' },
  restaurant: { color: '#f472b6', icon: '🍽' },
  venue: { color: '#c084fc', icon: '🎪' },
  hotel: { color: '#60a5fa', icon: '🏨' },
  station: { color: '#f59e0b', icon: '🚆' },
  pass: { color: '#84cc16', icon: '⛰' },
};

export const LANDMARKS: Landmark[] = [
  ...(osmData.landmarks as RawOsmLandmark[]),
  ...(lakeBasinMeta.landmarks as RawOsmLandmark[]),
].map((lm) => {
  const style = LANDMARK_STYLE[lm.type] ?? { color: '#e2e8f0', icon: '📍' };
  return {
    id: lm.id,
    name: lm.name,
    x: lm.x,
    z: lm.z,
    color: style.color,
    icon: style.icon,
  };
});

export const OSM_BUILDINGS: OsmBuilding[] = osmData.buildings as OsmBuilding[];

export const OSM_RAILWAYS: OsmRailway[] = (
  ((osmData as unknown as { railways?: Array<{ id: string; name: string; points: number[][] }> }).railways ?? [])
).map((r) => ({
  id: r.id,
  name: r.name,
  points: r.points.map((pt): [number, number] => [pt[0], pt[1]]),
}));

export const LEVEL_CROSSINGS: LevelCrossing[] =
  (osmData as unknown as { levelCrossings?: LevelCrossing[] }).levelCrossings ?? [];

/** World Y of the terrain exactly on the shoreline (just above the animated water surface). */
export const SHORE_Y = 0.12;
/** Width (m) of the bank where the real DEM height blends down to the water's edge. */
const BANK_WIDTH = 30;
/** Dry land never drops below this, so the lake water plane cannot flood low meadows. */
const MIN_LAND_Y = 0.3;
const LAKEBED_DEPTH = 2.6;

// Signed distance (m) to the closed Jezioro Żywieckie polygon (positive = lake, negative = land),
// clamped to ±SHORE_DIST_CLAMP. Both the 5 m Zarzecze core grid and the 15 m full-basin grid are
// built from LAKE_POLYGON so the 3D shoreline, water physics, and minimap match everywhere.
const SHORE_DIST_CLAMP = 45;

interface PolyDistGrid {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cell: number;
  cols: number;
  rows: number;
  data: Float32Array;
}

function buildPolygonDistanceGrid(
  poly: Array<[number, number]>,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  cell: number
): PolyDistGrid {
  const cols = Math.ceil((maxX - minX) / cell) + 1;
  const rows = Math.ceil((maxZ - minZ) / cell) + 1;
  const data = new Float32Array(cols * rows);
  if (poly.length < 3) {
    data.fill(-SHORE_DIST_CLAMP);
    return { minX, maxX, minZ, maxZ, cell, cols, rows, data };
  }

  const n = poly.length;
  const segMinX = new Float32Array(n);
  const segMaxX = new Float32Array(n);
  const segMinZ = new Float32Array(n);
  const segMaxZ = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const a = poly[k];
    const b = poly[(k + 1) % n];
    segMinX[k] = Math.min(a[0], b[0]) - SHORE_DIST_CLAMP;
    segMaxX[k] = Math.max(a[0], b[0]) + SHORE_DIST_CLAMP;
    segMinZ[k] = Math.min(a[1], b[1]) - SHORE_DIST_CLAMP;
    segMaxZ[k] = Math.max(a[1], b[1]) + SHORE_DIST_CLAMP;
  }

  const crossings: number[] = [];
  const active: number[] = [];
  for (let r = 0; r < rows; r++) {
    const z = minZ + r * cell;
    crossings.length = 0;
    active.length = 0;
    for (let k = 0; k < n; k++) {
      const a = poly[k];
      const b = poly[(k + 1) % n];
      if ((a[1] > z) !== (b[1] > z)) {
        crossings.push(a[0] + ((z - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
      if (z >= segMinZ[k] && z <= segMaxZ[k]) {
        active.push(k);
      }
    }
    crossings.sort((u, v) => u - v);

    let ci = 0;
    let inside = false;
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const x = minX + c * cell;
      while (ci < crossings.length && crossings[ci] <= x) {
        inside = !inside;
        ci++;
      }
      let best = SHORE_DIST_CLAMP;
      for (let j = 0; j < active.length; j++) {
        const k = active[j];
        if (x >= segMinX[k] && x <= segMaxX[k]) {
          const a = poly[k];
          const b = poly[(k + 1) % n];
          const d = pointToSegmentDistance(x, z, a[0], a[1], b[0], b[1]);
          if (d < best) best = d;
        }
      }
      data[rowOff + c] = inside ? best : -best;
    }
  }

  return { minX, maxX, minZ, maxZ, cell, cols, rows, data };
}

function samplePolyDistGrid(g: PolyDistGrid, x: number, z: number): number {
  const gx = (x - g.minX) / g.cell;
  const gz = (z - g.minZ) / g.cell;
  const c = Math.min(g.cols - 2, Math.max(0, gx | 0));
  const r = Math.min(g.rows - 2, Math.max(0, gz | 0));
  const tx = gx - c;
  const tz = gz - r;
  const i = r * g.cols + c;
  const top = g.data[i] + (g.data[i + 1] - g.data[i]) * tx;
  const bottom = g.data[i + g.cols] + (g.data[i + g.cols + 1] - g.data[i + g.cols]) * tx;
  return top + (bottom - top) * tz;
}

// High-res 5 m grid over Zarzecze & Żylica bay, seamless with the 15 m full-basin grid
const coreLakeGrid = buildPolygonDistanceGrid(LAKE_POLYGON, -350, 1050, -1300, 1300, 5);
const basinLakeGrid = buildPolygonDistanceGrid(LAKE_POLYGON, -400, 4300, -3250, 2700, 15);

/**
 * Signed distance (m) to Jezioro Żywieckie across the entire basin (positive = lake, negative = land).
 */
export function signedLakeDistance(x: number, z: number): number {
  if (
    x >= coreLakeGrid.minX &&
    x <= coreLakeGrid.maxX &&
    z >= coreLakeGrid.minZ &&
    z <= coreLakeGrid.maxZ
  ) {
    return samplePolyDistGrid(coreLakeGrid, x, z);
  }
  if (
    x < basinLakeGrid.minX ||
    x > basinLakeGrid.maxX ||
    z < basinLakeGrid.minZ ||
    z > basinLakeGrid.maxZ
  ) {
    return -SHORE_DIST_CLAMP;
  }
  return samplePolyDistGrid(basinLakeGrid, x, z);
}

// Precomputed river bboxes for fast riverbed carving in computeTerrainHeight
interface RiverMeta {
  river: OsmRiver;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  carveHalf: number;
}
const RIVER_METAS: RiverMeta[] = BASIN_RIVERS.map((river) => {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of river.points) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const flatHalf = river.width * 0.45;
  const carveHalf = flatHalf + 9;
  return {
    river,
    minX: minX - carveHalf,
    maxX: maxX + carveHalf,
    minZ: minZ - carveHalf,
    maxZ: maxZ + carveHalf,
    carveHalf,
  };
});

function riverCarveDepth(x: number, z: number): number {
  let maxDepth = 0;
  for (const rm of RIVER_METAS) {
    if (x < rm.minX || x > rm.maxX || z < rm.minZ || z > rm.maxZ) continue;
    const pts = rm.river.points;
    let best = rm.carveHalf;
    for (let i = 0; i < pts.length - 1; i++) {
      const d = pointToSegmentDistance(x, z, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
      if (d < best) best = d;
    }
    if (best < rm.carveHalf) {
      const flatHalf = rm.river.width * 0.45;
      let depth: number;
      if (best <= flatHalf) {
        depth = 2.2;
      } else {
        const t = 1 - (best - flatHalf) / (rm.carveHalf - flatHalf);
        depth = 2.2 * t * t * (3 - 2 * t);
      }
      if (depth > maxDepth) maxDepth = depth;
    }
  }
  return maxDepth;
}

/** Asphalt is drawn this far above the terrain (secondary roads / main roads). */
export const ROAD_SURFACE_LIFT = { secondary: 0.1, main: 0.1 };

/**
 * Raised walkable strips (kerbs and kostka pavements) registered by RoadBuilder as it builds
 * their meshes, so anything on foot or two wheels stands on top of them instead of sinking
 * to the terrain underneath.
 */
interface RaisedStrip {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  halfWidth: number;
  height: number;
}
const RAISED_CELL = 8;
const raisedStrips = new Map<string, RaisedStrip[]>();

export function registerRaisedStrip(
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  halfWidth: number,
  height: number
): void {
  const strip: RaisedStrip = { x1, z1, x2, z2, halfWidth, height };
  const c0x = Math.floor((Math.min(x1, x2) - halfWidth) / RAISED_CELL);
  const c1x = Math.floor((Math.max(x1, x2) + halfWidth) / RAISED_CELL);
  const c0z = Math.floor((Math.min(z1, z2) - halfWidth) / RAISED_CELL);
  const c1z = Math.floor((Math.max(z1, z2) + halfWidth) / RAISED_CELL);
  for (let cx = c0x; cx <= c1x; cx++) {
    for (let cz = c0z; cz <= c1z; cz++) {
      const key = `${cx},${cz}`;
      const list = raisedStrips.get(key);
      if (list) list.push(strip);
      else raisedStrips.set(key, [strip]);
    }
  }
}

/** Height above the terrain of the kerb / pavement surface at (x, z), or 0 where there is none. */
export function getRaisedSurfaceLift(x: number, z: number): number {
  const list = raisedStrips.get(`${Math.floor(x / RAISED_CELL)},${Math.floor(z / RAISED_CELL)}`);
  if (!list) return 0;
  let lift = 0;
  for (const r of list) {
    if (r.height > lift && pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) <= r.halfWidth) {
      lift = r.height;
    }
  }
  return lift;
}

/**
 * Zarzecze football pitch off ul. Sportowa, south of the clubhouse (-396, 699) inside the flat
 * Żylica bend. `computeTerrainHeight` grades a level pad across this rectangle so turf, goals,
 * bleachers and vehicles all stand flat.
 */
export const FOOTBALL_PITCH = (() => {
  const cx = -418;
  const cz = 750;
  const rot = -0.114; // aligned parallel to ul. Sportowa
  const halfL = 50; // 100 m mowed turf apron (92 m playing field)
  const halfW = 32; // 64 m mowed turf apron (56 m playing field)
  const fieldLength = 92;
  const fieldWidth = 56;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const toWorld = (lx: number, lz: number): [number, number] => [
    cx + lx * cosR + lz * sinR,
    cz - lx * sinR + lz * cosR,
  ];
  const polygon: Array<[number, number]> = [
    toWorld(-halfL, -halfW),
    toWorld(halfL, -halfW),
    toWorld(halfL, halfW),
    toWorld(-halfL, halfW),
  ];
  const padY = Math.max(MIN_LAND_Y, sampleDemHeight(cx, cz));
  return { cx, cz, rot, cosR, sinR, halfL, halfW, fieldLength, fieldWidth, padY, toWorld, polygon };
})();

/** True when (x, z) lies inside the ul. Sportowa football pitch footprint (+ optional pad in m). */
export function isPointInFootballPitch(x: number, z: number, pad = 0): boolean {
  const dx = x - FOOTBALL_PITCH.cx;
  const dz = z - FOOTBALL_PITCH.cz;
  const lx = dx * FOOTBALL_PITCH.cosR - dz * FOOTBALL_PITCH.sinR;
  const lz = dx * FOOTBALL_PITCH.sinR + dz * FOOTBALL_PITCH.cosR;
  return Math.abs(lx) <= FOOTBALL_PITCH.halfL + pad && Math.abs(lz) <= FOOTBALL_PITCH.halfW + pad;
}

function footballPitchPadWeight(x: number, z: number): number {
  const blend = 14;
  const dx = x - FOOTBALL_PITCH.cx;
  const dz = z - FOOTBALL_PITCH.cz;
  const lx = Math.abs(dx * FOOTBALL_PITCH.cosR - dz * FOOTBALL_PITCH.sinR);
  const lz = Math.abs(dx * FOOTBALL_PITCH.sinR + dz * FOOTBALL_PITCH.cosR);
  const ox = Math.max(0, lx - FOOTBALL_PITCH.halfL);
  const oz = Math.max(0, lz - FOOTBALL_PITCH.halfW);
  const d = Math.hypot(ox, oz);
  if (d >= blend) return 0;
  if (d <= 0) return 1;
  const t = d / blend;
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Returns terrain elevation (Y, metres above the Jezioro Żywieckie water level) at world (x, z).
 * Land follows the real EU-DEM heightmap (see elevation.ts), eases down a bank to the shoreline,
 * and continues as a lakebed gently sloping below 0 east of getShoreXAtZ(z).
 */
export function computeTerrainHeight(x: number, z: number): number {
  let h = naturalTerrainHeight(x, z);
  const fw = footballPitchPadWeight(x, z);
  if (fw > 0) h += (FOOTBALL_PITCH.padY - h) * fw;
  const lw = loopRoadBedWeight(x, z);
  if (lw > 0) h += (lastLoopBedY - h) * lw;
  const pw = roadBedWeight(x, z);
  if (pw > 0) h += (readRoadBedY() - h) * pw;
  return h;
}

/** Below Zapora w Tresnej: Soła valley and Jezioro Międzybrodzkie, around their own water level. */
const LOWER_LAKEBED_DEPTH = 5;

function belowDamTerrainHeight(x: number, z: number): number {
  const level = LOWER_LAKE_LEVEL;
  const dist = signedLowerLakeDistance(x, z);
  if (dist > 0) {
    const d = Math.min(1, dist / 30);
    return level + SHORE_Y - d * d * (3 - 2 * d) * LOWER_LAKEBED_DEPTH;
  }
  const rawLand = Math.max(level + MIN_LAND_Y, sampleDemHeight(x, z));
  const t = Math.min(1, -dist / BANK_WIDTH);
  const bankH = level + SHORE_Y + (rawLand - level - SHORE_Y) * t * t * (3 - 2 * t);
  return bankH - riverCarveDepth(x, z);
}

/** Terrain without the Przegibek road bed (see przegibekCorridor.ts). */
function naturalTerrainHeight(x: number, z: number): number {
  if (isBelowDam(x, z)) return belowDamTerrainHeight(x, z);
  const dist = signedLakeDistance(x, z);
  if (dist > 0) {
    const d = Math.min(1, dist / 30);
    return SHORE_Y - d * d * (3 - 2 * d) * LAKEBED_DEPTH;
  }
  const rawLand = Math.max(MIN_LAND_Y, sampleDemHeight(x, z));
  const t = Math.min(1, -dist / BANK_WIDTH);
  const bankH = SHORE_Y + (rawLand - SHORE_Y) * t * t * (3 - 2 * t);
  const carve = riverCarveDepth(x, z);
  return carve > 0 ? Math.max(-1.1, bankH - carve) : bankH;
}

// The Przegibek road bed profile needs the natural terrain at the dam (see initRoadBedProfile)
initRoadBedProfile(naturalTerrainHeight);

// ---------------------------------------------------------------------------------------------
// Graded road bed for outer-basin loop roads (ul. Nad Jeziorem around Tresna, Zadziele, Oczków...)
// Keeps carriageways level across steep lakeside hillsides and limits longitudinal grade to <= 9%.
// ---------------------------------------------------------------------------------------------
const LOOP_FLAT_HALF = 6.5;
const LOOP_BLEND = 22;
const LOOP_REACH = LOOP_FLAT_HALF + LOOP_BLEND;
const LOOP_HASH_CELL = 50;

interface LoopSeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  ay: number;
  by: number;
}

const loopSegs: LoopSeg[] = [];
const loopHash = new Map<number, number[]>();
const loopHashKey = (cx: number, cz: number) => cx * 100003 + cz;
let loopMinX = Infinity;
let loopMaxX = -Infinity;
let loopMinZ = Infinity;
let loopMaxZ = -Infinity;
let lastLoopBedY = 0;

function initLoopRoadBed(): void {
  // 1. Deduplicate vertices on a 0.5 m grid so connected polylines share exact heights
  const vertIndex = new Map<string, number>();
  const vx: number[] = [];
  const vz: number[] = [];
  const vy: number[] = [];
  const locked: boolean[] = [];
  const edges: Array<[number, number, number]> = [];
  const adj: number[][] = [];

  const getVert = (x: number, z: number): number => {
    const key = `${Math.round(x * 2)},${Math.round(z * 2)}`;
    const existing = vertIndex.get(key);
    if (existing !== undefined) return existing;
    const id = vx.length;
    vertIndex.set(key, id);
    vx.push(x);
    vz.push(z);
    // Lock vertices that meet the Przegibek / Zapora w Tresnej road bed so junctions are flush
    if (roadBedWeight(x, z) > 0.5) {
      vy.push(readRoadBedY());
      locked.push(true);
    } else {
      const nat = naturalTerrainHeight(x, z);
      vy.push(isBelowDam(x, z) ? nat : Math.max(1.2, nat));
      locked.push(false);
    }
    adj.push([]);
    return id;
  };

  const rawEdges: Array<[number, number]> = [];
  for (const r of RADAR_LOOP_ROADS) {
    for (let i = 0; i < r.points.length - 1; i++) {
      const [x0, z0] = r.points[i];
      const [x1, z1] = r.points[i + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.2) continue;
      const u = getVert(x0, z0);
      const v = getVert(x1, z1);
      if (u === v) continue;
      rawEdges.push([u, v]);
      edges.push([u, v, len]);
      adj[u].push(v);
      adj[v].push(u);
    }
  }

  // 2. Relax longitudinal grade (<= 9%) across the connected road graph, pulling high hillside
  //    points down toward lakeside / dam anchors so shoreline roads never climb sheer cliffs
  const maxGrade = 0.09;
  for (let iter = 0; iter < 40; iter++) {
    let changed = false;
    for (let i = 0; i < edges.length; i++) {
      const [u, v, len] = edges[i];
      const maxDiff = maxGrade * len;
      if (vy[u] - vy[v] > maxDiff) {
        if (!locked[u]) {
          vy[u] = vy[v] + maxDiff;
          changed = true;
        } else if (!locked[v]) {
          vy[v] = vy[u] - maxDiff;
          changed = true;
        }
      } else if (vy[v] - vy[u] > maxDiff) {
        if (!locked[v]) {
          vy[v] = vy[u] + maxDiff;
          changed = true;
        } else if (!locked[u]) {
          vy[u] = vy[v] - maxDiff;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  // 3. Light smoothing pass on unlocked vertices for clean vertical curves
  const tmp = new Float64Array(vy.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < vy.length; i++) {
      if (locked[i] || adj[i].length === 0) {
        tmp[i] = vy[i];
        continue;
      }
      let sum = 0;
      for (const nb of adj[i]) sum += vy[nb];
      const next = vy[i] * 0.6 + (sum / adj[i].length) * 0.4;
      tmp[i] = isBelowDam(vx[i], vz[i]) ? next : Math.max(1.2, next);
    }
    for (let i = 0; i < vy.length; i++) vy[i] = tmp[i];
  }

  // 4. Populate spatial hash for O(1) terrain height lookups
  for (const [u, v] of rawEdges) {
    const idx = loopSegs.length;
    const ax = vx[u];
    const az = vz[u];
    const bx = vx[v];
    const bz = vz[v];
    loopSegs.push({ ax, az, bx, bz, ay: vy[u], by: vy[v] });

    const x0 = Math.min(ax, bx) - LOOP_REACH;
    const x1 = Math.max(ax, bx) + LOOP_REACH;
    const z0 = Math.min(az, bz) - LOOP_REACH;
    const z1 = Math.max(az, bz) + LOOP_REACH;
    if (x0 < loopMinX) loopMinX = x0;
    if (x1 > loopMaxX) loopMaxX = x1;
    if (z0 < loopMinZ) loopMinZ = z0;
    if (z1 > loopMaxZ) loopMaxZ = z1;
    for (let cx = Math.floor(x0 / LOOP_HASH_CELL); cx <= Math.floor(x1 / LOOP_HASH_CELL); cx++) {
      for (let cz = Math.floor(z0 / LOOP_HASH_CELL); cz <= Math.floor(z1 / LOOP_HASH_CELL); cz++) {
        const k = loopHashKey(cx, cz);
        let list = loopHash.get(k);
        if (!list) loopHash.set(k, (list = []));
        list.push(idx);
      }
    }
  }
}
initLoopRoadBed();

function loopRoadBedWeight(x: number, z: number): number {
  if (x < loopMinX || x > loopMaxX || z < loopMinZ || z > loopMaxZ) return 0;
  const list = loopHash.get(loopHashKey(Math.floor(x / LOOP_HASH_CELL), Math.floor(z / LOOP_HASH_CELL)));
  if (!list) return 0;
  let bestD2 = LOOP_REACH * LOOP_REACH;
  let bestY = 0;
  for (let i = 0; i < list.length; i++) {
    const seg = loopSegs[list[i]];
    const dx = seg.bx - seg.ax;
    const dz = seg.bz - seg.az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - seg.ax) * dx + (z - seg.az) * dz) / l2));
    const px = x - (seg.ax + t * dx);
    const pz = z - (seg.az + t * dz);
    const d2 = px * px + pz * pz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestY = seg.ay + (seg.by - seg.ay) * t;
    }
  }
  if (bestD2 >= LOOP_REACH * LOOP_REACH) return 0;
  lastLoopBedY = bestY;
  const d = Math.sqrt(bestD2);
  if (d <= LOOP_FLAT_HALF) return 1;
  const u = (d - LOOP_FLAT_HALF) / LOOP_BLEND;
  return 1 - u * u * (3 - 2 * u);
}

// The wał of Zarzecze stands on the finished ground (see zarzeczeEmbankment.ts); its crest
// path counts as road (grip, location name)
initEmbankment(computeTerrainHeight);
{
  const S = EMBANKMENT_SAMPLES;
  const segments: RoadSegment[] = [];
  const stride = 5; // 10 m pieces
  for (let i = 0; i + stride < S.count; i += stride) {
    const j = i + stride;
    if (S.toeLand[i] === 0 || S.toeLand[j] === 0) continue;
    segments.push({
      id: `wal-zarzecze-${i}`,
      name: EMBANKMENT.name,
      x1: S.x[i],
      z1: S.z[i],
      x2: S.x[j],
      z2: S.z[j],
      width: EMBANKMENT.pathHalf * 2,
      isMain: false,
    });
  }
  registerStreamedRoads('wal-zarzecze', segments);
}

// The paved turnaround at Przełęcz Przegibek counts as road (grip, location name)
registerStreamedRoads('przegibek-summit-pad', [
  {
    id: 'przegibek-summit-pad',
    name: 'Parking',
    x1: PRZEGIBEK_SUMMIT[0] - 0.01,
    z1: PRZEGIBEK_SUMMIT[1],
    x2: PRZEGIBEK_SUMMIT[0] + 0.01,
    z2: PRZEGIBEK_SUMMIT[1],
    width: SUMMIT_PAD_RADIUS * 2,
    isMain: false,
  },
]);

/** The terrain mesh is a TERRAIN_SIZE square centred on the origin with TERRAIN_SEGMENTS cells per side. */
export const TERRAIN_SIZE = 2400;
export const TERRAIN_SEGMENTS = 480;
const T_CELL = TERRAIN_SIZE / TERRAIN_SEGMENTS;
const T_HALF = TERRAIN_SIZE / 2;
const T_STRIDE = TERRAIN_SEGMENTS + 1;
const terrainLattice = new Float32Array(T_STRIDE * T_STRIDE);
for (let iz = 0; iz < T_STRIDE; iz++) {
  for (let ix = 0; ix < T_STRIDE; ix++) {
    terrainLattice[iz * T_STRIDE + ix] = computeTerrainHeight(-T_HALF + ix * T_CELL, -T_HALF + iz * T_CELL);
  }
}

/**
 * Terrain elevation (Y) at world (x, z). Inside the terrain mesh this interpolates the mesh's own
 * vertex lattice with the same triangle split THREE.PlaneGeometry uses, so the returned height is
 * exactly the rendered ground: anything placed at getTerrainHeight + offset sits that far above it.
 * On the wał of Zarzecze it is the wał's own surface (drawn by EmbankmentBuilder.ts).
 */
export function getTerrainHeight(x: number, z: number): number {
  const h = latticeTerrainHeight(x, z);
  const e = embankmentY(x, z);
  return e > h ? e : h;
}

/** How far the terrain mesh stays under the wał's own mesh, so the two never z-fight. */
const EMBANKMENT_CORE_DROP = 0.35;

/**
 * Height for the vertices of the high-detail terrain mesh: the ground, bulged up under the wał
 * to just below its surface so the terrain never shows through it.
 */
export function getTerrainMeshHeight(x: number, z: number): number {
  const h = latticeTerrainHeight(x, z);
  const e = embankmentY(x, z) - EMBANKMENT_CORE_DROP;
  return e > h ? e : h;
}

function latticeTerrainHeight(x: number, z: number): number {
  const gx = (x + T_HALF) / T_CELL;
  const gz = (z + T_HALF) / T_CELL;
  if (gx < 0 || gz < 0 || gx > TERRAIN_SEGMENTS || gz > TERRAIN_SEGMENTS) {
    return computeTerrainHeight(x, z);
  }
  const ix = Math.min(TERRAIN_SEGMENTS - 1, gx | 0);
  const iz = Math.min(TERRAIN_SEGMENTS - 1, gz | 0);
  const fx = gx - ix;
  const fz = gz - iz;
  const i = iz * T_STRIDE + ix;
  const hB = terrainLattice[i + T_STRIDE]; // (ix, iz + 1)
  const hD = terrainLattice[i + 1]; // (ix + 1, iz)
  if (fx + fz <= 1) {
    const hA = terrainLattice[i];
    return hA + (hD - hA) * fx + (hB - hA) * fz;
  }
  const hC = terrainLattice[i + T_STRIDE + 1];
  return hC + (hB - hC) * (1 - fx) + (hD - hC) * (1 - fz);
}

/** Unit normal of the terrain surface at (x, z); ny is up. */
export function getTerrainNormal(x: number, z: number): { nx: number; ny: number; nz: number } {
  const e = 3; // spans more than half a lattice cell so facets don't make the normal jump
  const sx = (getTerrainHeight(x + e, z) - getTerrainHeight(x - e, z)) / (2 * e);
  const sz = (getTerrainHeight(x, z + e) - getTerrainHeight(x, z - e)) / (2 * e);
  const inv = 1 / Math.sqrt(sx * sx + 1 + sz * sz);
  return { nx: -sx * inv, ny: inv, nz: -sz * inv };
}

/** True on the drivable deck of the Przystań KŻ „Halny” pier (including its landward boardwalk). */
export function isOnHalnyPier(x: number, z: number): boolean {
  return (
    x >= HALNY_PIER.xStart &&
    x <= HALNY_PIER.xEnd &&
    Math.abs(z - HALNY_PIER.z) <= HALNY_PIER.halfWidth
  );
}

/** Deck height of the pier over open water. */
export const PIER_DECK_Y = 0.55;

/**
 * Top surface Y of the Halny pier at world x: a boardwalk lying on the bank where the pier
 * crosses dry land, levelling out at PIER_DECK_Y once the ground drops to the water.
 */
export function getPierDeckHeight(x: number): number {
  const hw = HALNY_PIER.halfWidth;
  const ground = Math.max(
    getTerrainHeight(x, HALNY_PIER.z - hw),
    getTerrainHeight(x, HALNY_PIER.z),
    getTerrainHeight(x, HALNY_PIER.z + hw)
  );
  return Math.max(PIER_DECK_Y, ground + 0.12);
}

// Precomputed road bridge spans for fast drivable bridge deck queries
interface BridgeSpan {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  ux: number;
  uz: number;
  len: number;
  halfW: number;
  y0: number;
  y1: number;
  archH: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const ROAD_BRIDGE_SPANS: BridgeSpan[] = BASIN_BRIDGES.filter((b) => b.kind === 'road' && b.points.length >= 2).map(
  (b) => {
    const p0 = b.points[0];
    const p1 = b.points[b.points.length - 1];
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz) || 1;
    const halfW = b.width / 2 + 0.8;
    // Match the exact road surface height at both bridge ends so transitions are 100% flush
    const y0 = getTerrainHeight(p0[0], p0[1]) + ROAD_SURFACE_LIFT.main;
    const y1 = getTerrainHeight(p1[0], p1[1]) + ROAD_SURFACE_LIFT.main;
    return {
      x0: p0[0],
      z0: p0[1],
      x1: p1[0],
      z1: p1[1],
      ux: dx / len,
      uz: dz / len,
      len,
      halfW,
      y0,
      y1,
      archH: 0.35,
      minX: Math.min(p0[0], p1[0]) - halfW - 2,
      maxX: Math.max(p0[0], p1[0]) + halfW + 2,
      minZ: Math.min(p0[1], p1[1]) - halfW - 2,
      maxZ: Math.max(p0[1], p1[1]) + halfW + 2,
    };
  }
);

export interface BridgeBarrierSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfThick: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Oriented line-segment collision barriers for all road & railroad bridge guardrails/trusses
 * across the basin (exact match with `buildBridgeMesh` in RiverAndBridgeBuilder.ts).
 */
export const BRIDGE_BARRIERS: BridgeBarrierSegment[] = (() => {
  const out: BridgeBarrierSegment[] = [];
  for (const b of BASIN_BRIDGES) {
    if (b.points.length < 2) continue;
    const p0 = b.points[0];
    const p1 = b.points[b.points.length - 1];
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    if (len < 6) continue;

    const ux = dx / len;
    const uz = dz / len;
    // Perpendicular right vector matching buildBridgeMesh's local +X
    const rx = uz;
    const rz = -ux;
    const hw = b.width / 2;
    const railOffset = b.kind === 'road' ? hw + 0.36 : hw + 0.25;
    const halfThick = b.kind === 'road' ? 0.22 : 0.2;

    for (const side of [-1, 1]) {
      const ox = side * railOffset * rx;
      const oz = side * railOffset * rz;
      const ax = p0[0] + ox;
      const az = p0[1] + oz;
      const bx = p1[0] + ox;
      const bz = p1[1] + oz;
      const pad = halfThick + 1.5;
      out.push({
        ax,
        az,
        bx,
        bz,
        halfThick,
        minX: Math.min(ax, bx) - pad,
        maxX: Math.max(ax, bx) + pad,
        minZ: Math.min(az, bz) - pad,
        maxZ: Math.max(az, bz) + pad,
      });
    }
  }
  return out;
})();

function findBridgeSpanAt(x: number, z: number): { span: BridgeSpan; t: number } | null {
  for (const s of ROAD_BRIDGE_SPANS) {
    if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
    const t = ((x - s.x0) * s.ux + (z - s.z0) * s.uz) / s.len;
    if (t < 0 || t > 1) continue;
    const px = s.x0 + t * s.len * s.ux;
    const pz = s.z0 + t * s.len * s.uz;
    if (Math.hypot(x - px, z - pz) <= s.halfW) {
      return { span: s, t };
    }
  }
  return null;
}

/**
 * If (x, z) lies on a road bridge (over Żylica, Soła, etc.), returns the exact bridge asphalt Y
 * (flush with the connecting road at t = 0 and t = 1 via a C1-smooth sin² arch); otherwise null.
 */
export function getBridgeDeckHeight(x: number, z: number): number | null {
  const hit = findBridgeSpanAt(x, z);
  if (!hit) return null;
  const { span, t } = hit;
  const s = Math.sin(t * Math.PI);
  return span.y0 + (span.y1 - span.y0) * t + span.archH * s * s;
}

/** Analytic unit surface normal of the bridge deck at (x, z), or null if not on a bridge. */
export function getBridgeDeckNormal(x: number, z: number): { nx: number; ny: number; nz: number } | null {
  const hit = findBridgeSpanAt(x, z);
  if (!hit) return null;
  const { span, t } = hit;
  // dY/ds along bridge axis (ux, uz): linear grade + derivative of archH * sin²(pi * t)
  const dYdt = (span.y1 - span.y0) + span.archH * Math.PI * Math.sin(2 * Math.PI * t);
  const slope = dYdt / span.len;
  const sx = slope * span.ux;
  const sz = slope * span.uz;
  const inv = 1 / Math.sqrt(sx * sx + 1 + sz * sz);
  return { nx: -sx * inv, ny: inv, nz: -sz * inv };
}

/**
 * Paved drivable forecourt ("plac") in front of Dino & OSP Zarzecze off ul. Beskidzka.
 * Local frame is aligned with ul. Beskidzka at (-248.9, 195.5):
 *   u = along ul. Beskidzka SW (tx, tz), v = perpendicular SE toward Dino & OSP (nx, nz).
 * L-shaped union of two connected paved zones:
 *   - front: Dino parking + wide driveway entrance directly off ul. Beskidzka
 *   - ospApron: deep fire-station apron reaching OSP Zarzecze's garage bays
 */
export const DINO_OSP_PLAZA = (() => {
  const ox = -248.9;
  const oz = 195.5;
  const rawTx = -282.9 - ox;
  const rawTz = 219.6 - oz;
  const len = Math.hypot(rawTx, rawTz);
  const tx = rawTx / len;
  const tz = rawTz / len;
  const nx = tz;
  const nz = -tx;

  const front = { uMin: -13.5, uMax: 28.0, vMin: 3.4, vMax: 22.0 };
  const ospApron = { uMin: 9.2, uMax: 28.0, vMin: 21.0, vMax: 46.2 };

  const toWorld = (u: number, v: number): [number, number] => [
    ox + u * tx + v * nx,
    oz + u * tz + v * nz,
  ];

  // Outer 6-vertex L-polygon (clockwise) for vegetation exclusion & minimap painting
  const polygon: Array<[number, number]> = [
    toWorld(front.uMin, front.vMin),
    toWorld(front.uMax, front.vMin),
    toWorld(ospApron.uMax, ospApron.vMax),
    toWorld(ospApron.uMin, ospApron.vMax),
    toWorld(ospApron.uMin, front.vMax),
    toWorld(front.uMin, front.vMax),
  ];

  return { ox, oz, tx, tz, nx, nz, front, ospApron, toWorld, polygon };
})();

/** True when (x, z) lies on the paved Dino & OSP Zarzecze forecourt ("plac"). */
export function isPointInPlaza(x: number, z: number, pad = 0): boolean {
  const dx = x - DINO_OSP_PLAZA.ox;
  const dz = z - DINO_OSP_PLAZA.oz;
  const u = dx * DINO_OSP_PLAZA.tx + dz * DINO_OSP_PLAZA.tz;
  const v = dx * DINO_OSP_PLAZA.nx + dz * DINO_OSP_PLAZA.nz;
  const { front, ospApron } = DINO_OSP_PLAZA;
  const inFront =
    u >= front.uMin - pad &&
    u <= front.uMax + pad &&
    v >= front.vMin - pad &&
    v <= front.vMax + pad;
  const inOsp =
    u >= ospApron.uMin - pad &&
    u <= ospApron.uMax + pad &&
    v >= ospApron.vMin - pad &&
    v <= ospApron.vMax + pad;
  return inFront || inOsp;
}

/** Unified drivable road surface Y (honors bridges identically to regular roads). */
export function getRoadSurfaceHeight(x: number, z: number): number {
  const bridgeY = getBridgeDeckHeight(x, z);
  if (bridgeY !== null) return bridgeY;
  return getTerrainHeight(x, z) + ROAD_SURFACE_LIFT.secondary;
}

/** Unified drivable road surface normal (honors bridges identically to regular roads). */
export function getRoadSurfaceNormal(x: number, z: number): { nx: number; ny: number; nz: number } {
  const bn = getBridgeDeckNormal(x, z);
  if (bn !== null) return bn;
  return getTerrainNormal(x, z);
}

/**
 * Finds the closest point on any drivable road across the entire playable area (Zarzecze core,
 * outer lake basin loop/local roads, and the Przegibek corridor), aligned to the road axis in
 * whichever direction is closest to `preferredHeading`.
 */
export function findNearestRoadPoint(
  tx: number,
  tz: number,
  preferredHeading = 0
): { x: number; z: number; heading: number; dist: number; name: string } {
  let bestD2 = Infinity;
  let bestX = tx;
  let bestZ = tz;
  let bestHeading = preferredHeading;
  let bestName = '';

  const testSeg = (x1: number, z1: number, x2: number, z2: number, name: string) => {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-4) return;
    const t = Math.max(0, Math.min(1, ((tx - x1) * dx + (tz - z1) * dz) / l2));
    const px = x1 + t * dx;
    const pz = z1 + t * dz;
    const d2 = (tx - px) * (tx - px) + (tz - pz) * (tz - pz);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestX = px;
      bestZ = pz;
      const segHeading = Math.atan2(-dx, -dz);
      const diff = Math.atan2(
        Math.sin(segHeading - preferredHeading),
        Math.cos(segHeading - preferredHeading)
      );
      bestHeading = Math.abs(diff) <= Math.PI / 2 ? segHeading : segHeading + Math.PI;
      bestName = name;
    }
  };

  for (const r of ROADS) testSeg(r.x1, r.z1, r.x2, r.z2, r.name);
  for (const r of RADAR_LOOP_ROADS) {
    for (let i = 0; i < r.points.length - 1; i++) {
      testSeg(r.points[i][0], r.points[i][1], r.points[i + 1][0], r.points[i + 1][1], r.name);
    }
  }
  for (const r of RADAR_LOCAL_ROADS) {
    for (let i = 0; i < r.points.length - 1; i++) {
      testSeg(r.points[i][0], r.points[i][1], r.points[i + 1][0], r.points[i + 1][1], r.name);
    }
  }
  for (let i = 0; i < PRZEGIBEK_ROUTE.length - 1; i++) {
    testSeg(
      PRZEGIBEK_ROUTE[i][0],
      PRZEGIBEK_ROUTE[i][1],
      PRZEGIBEK_ROUTE[i + 1][0],
      PRZEGIBEK_ROUTE[i + 1][1],
      'Droga na Przegibek'
    );
  }

  return {
    x: bestX,
    z: bestZ,
    heading: bestHeading,
    dist: Math.sqrt(bestD2),
    name: bestName,
  };
}

/**
 * Finds the nearest street or landmark name for HUD display.
 */
export function getLocationName(x: number, z: number): string {
  if (isPointInFootballPitch(x, z, 8)) {
    return 'Boisko • ul. Sportowa';
  }
  if (z >= -128 && z <= -120 && x >= 426 && x <= 518) {
    return 'Przystań KŻ „Halny” • Jezioro Żywieckie';
  }
  if (isPointInLake(x, z)) {
    return isBelowDam(x, z) ? 'Jezioro Międzybrodzkie' : 'Jezioro Żywieckie';
  }

  let bestRoad: string | null = null;
  let bestRoadDist = 24;

  for (const r of ROADS) {
    const dist = pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2);
    if (dist < bestRoadDist) {
      bestRoadDist = dist;
      bestRoad = r.name;
    }
  }
  for (const segs of streamedRoadMap.values()) {
    for (const r of segs) {
      const dist = pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2);
      if (dist < bestRoadDist) {
        bestRoadDist = dist;
        bestRoad = r.name;
      }
    }
  }

  let bestLandmark: string | null = null;
  let bestLandmarkDist = 35;

  for (const lm of LANDMARKS) {
    const d = Math.hypot(x - lm.x, z - lm.z);
    if (d < bestLandmarkDist) {
      bestLandmarkDist = d;
      bestLandmark = lm.name;
    }
  }

  for (const lc of LEVEL_CROSSINGS) {
    if (Math.hypot(x - lc.x, z - lc.z) < 22) {
      return bestRoad ? `Przejazd kolejowy • ${bestRoad}` : 'Przejazd kolejowy • Linia nr 139';
    }
  }

  if (bestLandmark && bestRoad) {
    return `${bestLandmark} • ${bestRoad}`;
  }
  if (bestLandmark) {
    return bestLandmark;
  }
  if (bestRoad) {
    return bestRoad;
  }

  for (const rail of OSM_RAILWAYS) {
    for (let i = 0; i < rail.points.length - 1; i++) {
      const [x1, z1] = rail.points[i];
      const [x2, z2] = rail.points[i + 1];
      if (pointToSegmentDistance(x, z, x1, z1, x2, z2) < 20) {
        return 'Linia kolejowa nr 139 • Zarzecze';
      }
    }
  }
  return 'Zarzecze (okolica)';
}

export function pointToSegmentDistance(
  px: number,
  pz: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number
): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq === 0) return Math.hypot(px - x1, pz - z1);
  let t = ((px - x1) * dx + (pz - z1) * dz) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projZ = z1 + t * dz;
  return Math.hypot(px - projX, pz - projZ);
}
