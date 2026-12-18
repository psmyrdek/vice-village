import { buildPolygonDistanceGrid, pointToSegmentDistance, samplePolyDistGrid, SHORE_DIST_CLAMP } from './shoreDistance';
export { pointToSegmentDistance } from './shoreDistance';
import osmData from './osmZarzecze.json';
import worldBounds from './worldBounds.json';
import lakeBasinMeta from './lakeBasinMeta.json';
import basinRailways from './basinRailways.json';
import { coreNmtWeight, sampleDemHeight } from './elevation';
import { applySchoolGround, schoolSurfaceLift } from './schoolGround';
import { EMBANKMENT, EMBANKMENT_CORE_DROP, EMBANKMENT_SAMPLES, embankmentGround, embankmentY, initEmbankment } from './zarzeczeEmbankment';
import {
  CORRIDOR_HALF_WIDTH,
  LOWER_LAKE_LEVEL,
  initRoadBedProfile,
  isBelowDam,
  readRoadBedY,
  roadBedWeight,
  signedLowerLakeDistance,
} from './przegibekCorridor';
import { SUMMITS, applySummitPads, CORRIDORS, initSummitPads, nearestCorridorPoint, summitPadY } from './corridors';
import { UPPER_RESERVOIR_LEVEL, signedUpperReservoirDistance } from './upperReservoir';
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
import { TRAIL_PLAY_HALF, initTrailSurfaces, nearestTrail, trailLiftAt, trailSurfaceAt } from './mtbTrails';
import { SPILLWAY_BRIDGE, damNmtWeight, spillwayOpenWeight } from './tresnaNmt';
import basinRoadIndex from './basinRoadIndex.json';
import { applyRoadGrading, gradedBedAlong, initRoadGrading } from './roadGrading';
import { terrainData } from './terrainData';
import {
  CHUTE_EAST_WALL,
  DAM_CREST_LINE,
  DAM_RAIL_OFFSET,
  applyDamUpstreamFace,
  isDryDamCrest,
} from './tresnaDam';
export { TRAIL_PLAY_HALF } from './mtbTrails';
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
  /** An expressway carriageway or ramp: closed to pedestrians (Villagers.ts walks none of it). */
  noWalk?: boolean;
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
  /**
   * Measured by scripts/bake-lidar.mjs from GUGiK LiDAR (NMPT − NMT) and the orthophoto:
   * [eave height m, roof height m, form (0 flat, 1 gable, 2 hip), ridge axis (0 along w, 1 along d),
   * roof colour 0xRRGGBB or -1]. Absent where LiDAR does not confirm the footprint.
   */
  l?: [number, number, number, number, number];
  /** OSM `building=*` when more specific than `yes` (apartments, church, school, garage...). */
  bt?: string;
  /** OSM `building:levels`. */
  lv?: number;
  /** What the building is used for: amenity, `shop:<kind>`, `tourism:<kind>`, `historic:<kind>`. */
  use?: string;
  /** OSM name. */
  n?: string;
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
  /** OSM crossing:barrier (full | half | no | unknown) and crossing:light, when known. */
  barrier?: string;
  lights?: string | null;
  /** Highway class of the road through it. */
  highway?: string;
}

export interface RailStation {
  id: string;
  name: string;
  kind: 'station' | 'halt';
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
  /** A flyover: its deck follows the way, at the height of the road's graded bed (FLYOVER_DECKS). */
  fly?: 1;
}

export type ColliderMaterial = 'building' | 'metal' | 'wood' | 'vehicle' | 'other';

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
  /** True once a breakable prop owning this box has been knocked down (skipped by all movers). */
  disabled?: boolean;
  /** ID of a registered BreakableProp; cars above breakSpeed knock it over without stopping. */
  breakableId?: number;
  /** Minimum car speed (m/s) required to knock this breakable prop over. */
  breakSpeed?: number;
  /** Fractional velocity loss (0..1) applied to the car when knocking this prop over. */
  breakDrag?: number;
  /** Surface material for impact dust, debris, sparks and audio. */
  hitMaterial?: ColliderMaterial;
}

export interface Landmark {
  id: string;
  name: string;
  x: number;
  z: number;
  color: string;
  icon: string;
  /** Small places (shops, cafés, hotels outside the core): the map labels them only when zoomed in. */
  minor?: boolean;
  /**
   * A place worth finding from afar (a pass, the dam, a beach or marina, the station, the game's
   * own venues): the only pins the zoomed-out map shows. Shops, offices, schools, fire stations
   * and churches wait until the streets are readable.
   */
  place?: boolean;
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
  minor?: number;
}

/**
 * The Jezioro Żywieckie basin rectangle. The playable area is this rectangle plus the mountain
 * road corridors (CORRIDOR_HALF_WIDTH either side of the roads to Przełęcz Przegibek, Góra Żar and
 * Przełęcz Kocierska, corridors.ts): clamp movers with clampToPlayableArea(), not with this
 * rectangle alone.
 */
export const WORLD_BOUNDS = { ...worldBounds.world };

/** Rectangle the streamed terrain tiles cover: the basin plus the mountains around the corridors. */
export const TERRAIN_TILE_BOUNDS = { ...worldBounds.terrainTile };

/**
 * Keeps (x, z) inside the playable area: the basin rectangle (inset by `margin`) or within
 * CORRIDOR_HALF_WIDTH of a corridor's route, whichever is nearer. Writes the result into `out`.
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
  const near = nearestCorridorPoint(x, z);
  if (near.d <= CORRIDOR_HALF_WIDTH) {
    out.x = x;
    out.z = z;
    return out;
  }
  // The MTB trails from the pass (mtbTrails.ts): a strip TRAIL_PLAY_HALF either side of each
  const trail = nearestTrail(x, z, TRAIL_PLAY_HALF + 2);
  if (trail.trail && trail.d <= TRAIL_PLAY_HALF) {
    out.x = x;
    out.z = z;
    return out;
  }
  const k = CORRIDOR_HALF_WIDTH / near.d;
  const cx = near.x + (x - near.x) * k;
  const cz = near.z + (z - near.z) * k;
  let bx = rx;
  let bz = rz;
  if (Math.hypot(cx - x, cz - z) < Math.hypot(rx - x, rz - z)) {
    bx = cx;
    bz = cz;
  }
  // Just past a trail's strip: back onto its edge, when that is the nearest way in
  if (trail.trail) {
    const kt = TRAIL_PLAY_HALF / trail.d;
    const tx = trail.x + (x - trail.x) * kt;
    const tz = trail.z + (z - trail.z) * kt;
    if (Math.hypot(tx - x, tz - z) < Math.hypot(bx - x, bz - z)) {
      bx = tx;
      bz = tz;
    }
  }
  out.x = bx;
  out.z = bz;
  return out;
}

const _edgeTmp = { x: 0, z: 0 };
/**
 * True when (x, z) is right against the outer boundary of the playable area (basin rectangle,
 * road corridor or MTB trail strip).
 */
export function isAtPlayableEdge(x: number, z: number, margin = 10, eps = 0.75): boolean {
  const rx = Math.min(WORLD_BOUNDS.maxX - margin - eps, Math.max(WORLD_BOUNDS.minX + margin + eps, x));
  const rz = Math.min(WORLD_BOUNDS.maxZ - margin - eps, Math.max(WORLD_BOUNDS.minZ + margin + eps, z));
  if (rx === x && rz === z) return false;
  const near = nearestCorridorPoint(x, z);
  if (near.d <= CORRIDOR_HALF_WIDTH - eps) return false;
  const trail = nearestTrail(x, z, TRAIL_PLAY_HALF + 2);
  if (trail.trail && trail.d <= TRAIL_PLAY_HALF - eps) return false;
  clampToPlayableArea(x, z, _edgeTmp, margin);
  return Math.hypot(_edgeTmp.x - x, _edgeTmp.z - z) <= eps;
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
/**
 * Furthest a bridge's polyline strays from the straight line between its ends. Every deck (its
 * mesh, height test, barriers, the road bed's "on a deck") runs straight from end to end, so a
 * deck whose way bends on it (Krakowska in Żywiec, 4 m) is widened by that much each side: the
 * road drawn along the way stays on the deck and inside its barriers.
 */
function bridgeBend(points: number[][]): number {
  const p0 = points[0];
  const p1 = points[points.length - 1];
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
  let dev = 0;
  for (const p of points) dev = Math.max(dev, Math.abs((p[0] - p0[0]) * (p1[1] - p0[1]) - (p[1] - p0[1]) * (p1[0] - p0[0])) / len);
  return dev > 0.5 ? Math.ceil(dev * 10) / 10 : 0;
}
export const BASIN_BRIDGES: OsmBridge[] = (
  lakeBasinMeta.bridges as Array<{ id: string; name: string; kind: string; width: number; points: number[][]; fly?: 1 }>
).map((b) => ({
  id: b.id,
  name: b.name,
  kind: b.kind === 'rail' ? 'rail' : 'road',
  width: widenedBridgeWidth(b.kind, b.width) + (b.fly ? 0 : 2 * bridgeBend(b.points)),
  points: b.points.map((pt): [number, number] => [pt[0], pt[1]]),
  ...(b.fly ? { fly: 1 as const } : {}),
}));
/** The bridges whose deck runs straight from end to end (every one but the flyovers). */
const STRAIGHT_ROAD_BRIDGES = BASIN_BRIDGES.filter((b) => b.kind === 'road' && !b.fly && b.points.length >= 2);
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
  unregisterJunctionAreas(chunkKey);
  // The chunk's splitter islands go with its roads (WorldStreamer registers them at go-live)
  unregisterRaisedStrips(`${chunkKey}#islands`);
  streamedRoadsRevision++;
}

/**
 * Junction polygons (roadNetwork.ts): the asphalt where ways meet, including the kerb fillets
 * in the corners that reach past both roads' edges. Registered by whoever draws them (RoadBuilder
 * as 'core', a streamed chunk under its key, dropped with unregisterStreamedRoads()), so every
 * "is this on the road" test agrees with what is drawn.
 */
interface JunctionArea {
  poly: Array<[number, number]>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
const JUNCTION_CELL = 16;
const junctionGrid = new Map<string, JunctionArea[]>();
const junctionAreasByOwner = new Map<string, Array<{ area: JunctionArea; keys: string[] }>>();
/**
 * Every junction of the streamed basin's layout, loaded or not (basinRoadNetwork()). Scenery
 * placement keeps off them (trees, sign posts) wherever the chunk is that draws them, so a chunk
 * is laid out the same whichever of its neighbours stream first; the movers' "on the road" tests
 * read only what is registered live (a chunk's junctions go live with its roads).
 */
const junctionLayoutGrid = new Map<string, JunctionArea[]>();

/** Adds a basin junction to the placement layout (not to the movers' road tests). */
export function registerJunctionLayout(poly: Array<[number, number]>): void {
  addJunctionArea(junctionLayoutGrid, poly);
}

export function registerJunctionArea(owner: string, poly: Array<[number, number]>): void {
  const { area, keys } = addJunctionArea(junctionGrid, poly);
  const owned = junctionAreasByOwner.get(owner);
  if (owned) owned.push({ area, keys });
  else junctionAreasByOwner.set(owner, [{ area, keys }]);
}

function addJunctionArea(grid: Map<string, JunctionArea[]>, poly: Array<[number, number]>): { area: JunctionArea; keys: string[] } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of poly) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const area: JunctionArea = { poly, minX, maxX, minZ, maxZ };
  const keys: string[] = [];
  // Cells padded by 2 m so near-miss queries (margins, sign clearance) find the polygon too
  for (let cx = Math.floor((minX - 2) / JUNCTION_CELL); cx <= Math.floor((maxX + 2) / JUNCTION_CELL); cx++) {
    for (let cz = Math.floor((minZ - 2) / JUNCTION_CELL); cz <= Math.floor((maxZ + 2) / JUNCTION_CELL); cz++) {
      const k = `${cx},${cz}`;
      keys.push(k);
      const list = grid.get(k);
      if (list) list.push(area);
      else grid.set(k, [area]);
    }
  }
  return { area, keys };
}

export function unregisterJunctionAreas(owner: string): void {
  const owned = junctionAreasByOwner.get(owner);
  if (!owned) return;
  for (const { area, keys } of owned) {
    for (const k of keys) {
      const list = junctionGrid.get(k);
      if (!list) continue;
      const i = list.indexOf(area);
      if (i >= 0) list.splice(i, 1);
      if (list.length === 0) junctionGrid.delete(k);
    }
  }
  junctionAreasByOwner.delete(owner);
}

/** Signed distance (m) from (x, z) to a junction polygon's outline: negative inside. */
function junctionSignedDistance(a: JunctionArea, x: number, z: number): number {
  const p = a.poly;
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, zi] = p[i];
    const [xj, zj] = p[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    const d = pointToSegmentDistance(x, z, xi, zi, xj, zj);
    if (d < best) best = d;
  }
  return inside ? -best : best;
}

/**
 * Gap (m) from (x, z) to the nearest junction polygon's edge, negative inside one; Infinity when
 * none is within ~2 m.
 */
export function junctionAreaGap(x: number, z: number): number {
  // Placement: live areas and the basin's layout alike
  const key = `${Math.floor(x / JUNCTION_CELL)},${Math.floor(z / JUNCTION_CELL)}`;
  const list = [...(junctionGrid.get(key) ?? []), ...(junctionLayoutGrid.get(key) ?? [])];
  if (!list.length) return Infinity;
  let gap = Infinity;
  for (const a of list) {
    if (x < a.minX - 2 || x > a.maxX + 2 || z < a.minZ - 2 || z > a.maxZ + 2) continue;
    gap = Math.min(gap, junctionSignedDistance(a, x, z));
  }
  return gap;
}

/** True on a live junction polygon's asphalt (core, loaded chunks), or within `margin` metres of its edge. */
export function isOnJunctionArea(x: number, z: number, margin = 0): boolean {
  return onJunctionIn(junctionGrid, x, z, margin);
}

/** Scenery placement: on any junction, live or in the basin's layout (see junctionLayoutGrid). */
export function isOnAnyJunction(x: number, z: number, margin = 0): boolean {
  return onJunctionIn(junctionGrid, x, z, margin) || onJunctionIn(junctionLayoutGrid, x, z, margin);
}

function onJunctionIn(grid: Map<string, JunctionArea[]>, x: number, z: number, margin: number): boolean {
  const list = grid.get(`${Math.floor(x / JUNCTION_CELL)},${Math.floor(z / JUNCTION_CELL)}`);
  if (!list) return false;
  for (const a of list) {
    if (x < a.minX - margin || x > a.maxX + margin || z < a.minZ - margin || z > a.maxZ + margin) continue;
    if (junctionSignedDistance(a, x, z) <= margin) return true;
  }
  return false;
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
 * Returns true if (x, z) is in standing water: Jezioro Żywieckie (excluding Halny pier, bridges, and
 * Tresna dam), Jezioro Międzybrodzkie or the upper reservoir on Żar (waterBodyAt() says which).
 */
export function isPointInLake(x: number, z: number): boolean {
  if (z >= -128 && z <= -120 && x >= 426 && x <= 518) {
    return false;
  }
  if (getBridgeDeckHeight(x, z) !== null) {
    return false;
  }
  // Zapora w Tresnej: the crest and the dry part of its paved upstream face
  if (isDryDamCrest(x, z)) return false;
  // The upper reservoir on Góra Żar: its paved sides drop steeply, so it is deep a metre out
  if (signedUpperReservoirDistance(x, z) > 1) return true;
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
  if (signedUpperReservoirDistance(x, z) > 0) return UPPER_RESERVOIR_LEVEL - depth;
  if (!isBelowDam(x, z)) return -depth;
  return signedLowerLakeDistance(x, z) > 0 ? LOWER_LAKE_LEVEL - depth : -Infinity;
}

export type WaterBody = 'zywieckie' | 'miedzybrodzkie' | 'zar';

/** The standing waters of the map: name, and how it reads after "w". */
export const WATER_BODIES: Record<WaterBody, { name: string; locative: string }> = {
  zywieckie: { name: 'Jezioro Żywieckie', locative: 'Jeziorze Żywieckim' },
  miedzybrodzkie: { name: 'Jezioro Międzybrodzkie', locative: 'Jeziorze Międzybrodzkim' },
  zar: { name: 'Zbiornik Porąbka-Żar', locative: 'zbiorniku Porąbka-Żar' },
};

/**
 * Which body the water at (x, z) belongs to, if there is any there (isPointInLake(),
 * getWaterFloorY()). isBelowDam() alone does not tell: the reservoir on Żar lies below the dam line
 * on the map, and above both lakes.
 */
export function waterBodyAt(x: number, z: number): WaterBody {
  if (signedUpperReservoirDistance(x, z) > 0) return 'zar';
  return isBelowDam(x, z) ? 'miedzybrodzkie' : 'zywieckie';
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

/**
 * In-game names of the businesses and clubs in the map data (keyed by landmark id; the data
 * keeps the OSM names). Every player-visible mention reads from here: map pins, the HUD
 * location line, Odkrycia, signboards, the boat's plate. `short` is the bare name for phrases
 * ("przystań „Flauta”"), `sign` the signboard / plate lettering.
 */
export const VENUES = {
  marina: { id: 'way-1165572779', name: 'Przystań żeglarska', short: 'Przystań żeglarska', sign: 'PRZYSTAŃ ŻEGLARSKA' },
  lakeHotel: { id: 'way-198142437', name: 'Hotel Wypoczynek', short: 'Wypoczynek', sign: 'HOTEL WYPOCZYNEK' },
  hillHotel: { id: 'way-101854042', name: 'Panorama Podbeskidzia', short: 'Panorama Podbeskidzia', sign: 'PANORAMA PODBESKIDZIA' },
  danceHall: { id: 'way-198143300', name: 'Szałas', short: 'Szałas', sign: 'SZAŁAS' },
  fishFry: { id: 'node-5485080783', name: 'Smażalnia', short: 'Smażalnia', sign: 'SMAŻALNIA' },
  tavern: { id: 'node-5485080784', name: 'Tawerna u Jerrego', short: 'Tawerna u Jerrego', sign: 'TAWERNA u JERREGO' },
  cemetery: { id: 'way-381328878', name: 'Cmentarz', short: 'Cmentarz', sign: 'CMENTARZ' },
} as const;

const VENUE_NAME_BY_ID = new Map<string, string>(Object.values(VENUES).map((v) => [v.id, v.name]));

/** Landmark types that are places on the map rather than businesses or institutions. */
const PLACE_TYPES = new Set(['pass', 'marina', 'station']);

/**
 * Pins of the hand-placed basin landmarks moved onto the place itself (the generated
 * positions put the dam pin on the Soła below it, Oczków and Zadziele inland, and the Soła
 * bridge 700 m off the river). Odkrycia use the same points.
 */
export const LANDMARK_POSITION_FIX: Record<string, readonly [number, number]> = {
  'lm-zapora-tresna': [2454, -3014],
  'lm-oczkow': [3490, -822],
  'lm-zadziele': [2925, 595],
  'lm-zywiec-sola': [870, 3036],
};

export const LANDMARKS: Landmark[] = [
  ...(osmData.landmarks as RawOsmLandmark[]),
  ...(lakeBasinMeta.landmarks as RawOsmLandmark[]),
].map((lm) => {
  const style = LANDMARK_STYLE[lm.type] ?? { color: '#e2e8f0', icon: '📍' };
  const fix = LANDMARK_POSITION_FIX[lm.id];
  return {
    id: lm.id,
    name: VENUE_NAME_BY_ID.get(lm.id) ?? lm.name,
    x: fix ? fix[0] : lm.x,
    z: fix ? fix[1] : lm.z,
    color: style.color,
    icon: style.icon,
    ...(lm.minor ? { minor: true } : {}),
    ...(PLACE_TYPES.has(lm.type) || lm.id.startsWith('lm-') || VENUE_NAME_BY_ID.has(lm.id) ? { place: true } : {}),
  };
});

/** Footprints OpenStreetMap has out of place, as measured on the orthophoto (keyed by their OSM centre). */
const BUILDING_FIX: Record<string, Partial<OsmBuilding>> = {
  // The school's annexe by ul. Staszica: OSM draws its corner across the running track
  '-447.6,141.1': { x: -447, z: 144, w: 22.3, d: 10 },
};
export const OSM_BUILDINGS: OsmBuilding[] = (osmData.buildings as OsmBuilding[]).map((b) => {
  const fix = BUILDING_FIX[`${b.x},${b.z}`];
  return fix ? { ...b, ...fix } : b;
});

// Railway line 139 across the whole map (basinRailways.json, scripts/fetch-basin-rail.mjs); the
// core extract (osmZarzecze.json) is a clipped piece of the same line, used only without it
const basinRail = basinRailways as unknown as {
  lines?: Array<{ id: string; name: string; points: number[][] }>;
  crossings?: LevelCrossing[];
  stations?: RailStation[];
};
const coreRailways = (osmData as unknown as { railways?: Array<{ id: string; name: string; points: number[][] }> }).railways ?? [];
export const OSM_RAILWAYS: OsmRailway[] = (basinRail.lines?.length ? basinRail.lines : coreRailways).map((r) => ({
  id: r.id,
  name: r.name,
  points: r.points.map((pt): [number, number] => [pt[0], pt[1]]),
}));

/** Level crossings on the line: the core's first (the opening scene's, on ul. Beskidzka), then the rest. */
export const LEVEL_CROSSINGS: LevelCrossing[] = (() => {
  const core = (osmData as unknown as { levelCrossings?: LevelCrossing[] }).levelCrossings ?? [];
  const out = core.map((c) => ({ ...(basinRail.crossings?.find((b) => b.id === c.id) ?? {}), ...c }));
  for (const c of basinRail.crossings ?? []) {
    if (!out.some((o) => o.id === c.id || Math.hypot(o.x - c.x, o.z - c.z) < 10)) out.push(c);
  }
  return out;
})();

/** Stations and halts on the line. */
export const RAIL_STATIONS: RailStation[] = basinRail.stations ?? [];

/** World Y of the terrain exactly on the shoreline (just above the animated water surface). */
export const SHORE_Y = 0.12;
/** Width (m) of the bank where the real DEM height blends down to the water's edge. */
const BANK_WIDTH = 30;
/**
 * Bank ease on the 5 m LiDAR ground (the Zarzecze core, elevation.ts, and Zapora w Tresnej,
 * tresnaNmt.ts), where the real bank is in the data (0-0.6 m at the OSM shoreline).
 */
const NMT_BANK_WIDTH = 4;
/** Dry land never drops below this, so the lake water plane cannot flood low meadows. */
const MIN_LAND_Y = 0.3;
const LAKEBED_DEPTH = 2.6;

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
  /**
   * Segment index by RIVER_CELL cell: every segment whose box, grown by carveHalf, touches the
   * cell. A segment that can be nearer than carveHalf to a point is in that point's cell, so
   * riverCarveDepth gets the same answer from the cell's few segments as from all of them.
   */
  cells: Map<number, number[]>;
}
const RIVER_CELL = 48;
const riverCellKey = (ix: number, iz: number): number => (ix + 32768) * 65536 + (iz + 32768);
const RIVER_METAS: RiverMeta[] = BASIN_RIVERS.map((river) => {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of river.points) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const flatHalf = river.width * 0.45;
  const carveHalf = flatHalf + 9;
  const cells = new Map<number, number[]>();
  const pts = river.points;
  for (let i = 0; i < pts.length - 1; i++) {
    const ix0 = Math.floor((Math.min(pts[i][0], pts[i + 1][0]) - carveHalf) / RIVER_CELL);
    const ix1 = Math.floor((Math.max(pts[i][0], pts[i + 1][0]) + carveHalf) / RIVER_CELL);
    const iz0 = Math.floor((Math.min(pts[i][1], pts[i + 1][1]) - carveHalf) / RIVER_CELL);
    const iz1 = Math.floor((Math.max(pts[i][1], pts[i + 1][1]) + carveHalf) / RIVER_CELL);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const key = riverCellKey(ix, iz);
        const list = cells.get(key);
        if (list) list.push(i);
        else cells.set(key, [i]);
      }
    }
  }
  return {
    river,
    minX: minX - carveHalf,
    maxX: maxX + carveHalf,
    minZ: minZ - carveHalf,
    maxZ: maxZ + carveHalf,
    carveHalf,
    cells,
  };
});

function riverCarveDepth(x: number, z: number): number {
  let maxDepth = 0;
  for (const rm of RIVER_METAS) {
    if (x < rm.minX || x > rm.maxX || z < rm.minZ || z > rm.maxZ) continue;
    const near = rm.cells.get(riverCellKey(Math.floor(x / RIVER_CELL), Math.floor(z / RIVER_CELL)));
    if (!near) continue;
    const pts = rm.river.points;
    let best = rm.carveHalf;
    for (const i of near) {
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

/**
 * Vertex height for a coarse (mid / far LOD) terrain tile with `cell`-metre cells. A river
 * channel is narrower than such a cell, so plain samples bridge over it and the water ribbon
 * disappears under the ground; every vertex within a cell of a river is pulled down to the
 * riverbed beside it instead, so each triangle the river runs through lies under its water.
 */
export function coarseTerrainHeight(x: number, z: number, cell: number): number {
  const h = computeTerrainHeight(x, z);
  let bed = Infinity;
  for (const rm of RIVER_METAS) {
    const reach = cell + rm.river.width * 0.5;
    if (x < rm.minX - reach || x > rm.maxX + reach || z < rm.minZ - reach || z > rm.maxZ + reach) continue;
    const pts = rm.river.points;
    let best = reach;
    let bx = 0;
    let bz = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const dx = pts[i + 1][0] - ax;
      const dz = pts[i + 1][1] - az;
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (d < best) {
        best = d;
        bx = ax + dx * t;
        bz = az + dz * t;
      }
    }
    if (best < reach) bed = Math.min(bed, computeTerrainHeight(bx, bz) - 0.3);
  }
  return Math.min(h, bed);
}

// ---------------------------------------------------------------------------------------------
// Road bridges over the rivers. OSM splits one bridge into several bridge ways (the Soła bridge
// in Żywiec is three, 91 m + 65 m + 309 m, with a joint 12 m from the river's centreline), so
// contiguous road bridges are chained and every chain that crosses a river gets one deck profile:
// flush with the road at both chain ends, level over the water with real clearance, eased ramps
// in between (see getBridgeDeckHeight). The loop road bed is not graded under such a chain, so
// the river keeps its carved channel and banks there (see computeTerrainHeight).
// ---------------------------------------------------------------------------------------------
interface RiverBridgeHump {
  lift: number;
  flatA: number;
  flatB: number;
  rampA: number;
  rampB: number;
}
interface RiverBridgeChain {
  /** Chain vertices (bridge ends, in order) and the arc length at each. */
  pts: Array<[number, number]>;
  s: number[];
  len: number;
  crossings: Array<{ s: number; river: OsmRiver; x: number; z: number; nx: number; nz: number }>;
  /** One per crossing; filled in once the terrain exists (see ROAD_BRIDGE_SPANS). */
  humps: RiverBridgeHump[];
  /**
   * Base line of the deck: road surface Y at the two chain ends, interpolated by arc length (the
   * joints between the OSM pieces lie over the valley, so their ground says nothing about the deck).
   */
  yA: number;
  yB: number;
}
/** Road bridge id -> its river chain and the chain arc length at its points[0] / points[last]. */
const riverBridgeOf = new Map<string, { chain: RiverBridgeChain; s0: number; s1: number }>();
const RIVER_BRIDGE_CHAINS: RiverBridgeChain[] = (() => {
  const roadBridges = STRAIGHT_ROAD_BRIDGES;
  const ends = roadBridges.map((b) => [b.points[0], b.points[b.points.length - 1]] as const);
  const same = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1;
  const used = new Set<number>();
  const chains: RiverBridgeChain[] = [];
  for (let i = 0; i < roadBridges.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    // Grow the chain at both ends with bridges that share an end point
    const order: Array<{ i: number; rev: boolean }> = [{ i, rev: false }];
    for (let grew = true; grew; ) {
      grew = false;
      const head = order[0].rev ? ends[order[0].i][1] : ends[order[0].i][0];
      const tail = order[order.length - 1].rev ? ends[order[order.length - 1].i][0] : ends[order[order.length - 1].i][1];
      for (let j = 0; j < roadBridges.length; j++) {
        if (used.has(j)) continue;
        const [a, b] = ends[j];
        if (same(a, tail) || same(b, tail)) order.push({ i: j, rev: same(b, tail) });
        else if (same(a, head) || same(b, head)) order.unshift({ i: j, rev: same(a, head) });
        else continue;
        used.add(j);
        grew = true;
      }
    }
    const pts: Array<[number, number]> = [];
    const s: number[] = [];
    const first = order[0];
    pts.push(first.rev ? ends[first.i][1] : ends[first.i][0]);
    s.push(0);
    for (const o of order) {
      const p = o.rev ? ends[o.i][0] : ends[o.i][1];
      const q = pts[pts.length - 1];
      s.push(s[s.length - 1] + Math.hypot(p[0] - q[0], p[1] - q[1]));
      pts.push(p);
    }
    const chain: RiverBridgeChain = { pts, s, len: s[s.length - 1], crossings: [], humps: [], yA: 0, yB: 0 };
    for (let k = 0; k < pts.length - 1; k++) {
      const [ax, az] = pts[k];
      const [bx, bz] = pts[k + 1];
      for (const river of BASIN_RIVERS) {
        const rp = river.points;
        for (let r = 0; r < rp.length - 1; r++) {
          const [cx, cz] = rp[r];
          const ex = rp[r + 1][0] - cx;
          const ez = rp[r + 1][1] - cz;
          const dx = bx - ax;
          const dz = bz - az;
          const den = dx * ez - dz * ex;
          if (Math.abs(den) < 1e-9) continue;
          const t = ((cx - ax) * ez - (cz - az) * ex) / den;
          const u = ((cx - ax) * dz - (cz - az) * dx) / den;
          if (t < 0 || t > 1 || u < 0 || u > 1) continue;
          const el = Math.hypot(ex, ez) || 1;
          chain.crossings.push({
            s: s[k] + t * (s[k + 1] - s[k]),
            river,
            x: ax + dx * t,
            z: az + dz * t,
            nx: -ez / el,
            nz: ex / el,
          });
        }
      }
    }
    if (chain.crossings.length === 0) continue;
    chains.push(chain);
    for (let k = 0; k < order.length; k++) {
      const o = order[k];
      riverBridgeOf.set(roadBridges[o.i].id, {
        chain,
        s0: o.rev ? s[k + 1] : s[k],
        s1: o.rev ? s[k] : s[k + 1],
      });
    }
  }
  return chains;
})();

/**
 * High-water height at centreline point (x, z), with (nx, nz) the unit
 * normal across the river and `halfWidth` the ribbon half width. Shared by the river mesh and
 * the bridge clearance. Narrow streams run shallower in normal flow, but their bridges
 * still clear this high-water mark.
 */
export function riverWaterSurfaceY(x: number, z: number, nx: number, nz: number, halfWidth: number): number {
  const centerBed = getTerrainHeight(x, z);
  const leftBed = getTerrainHeight(x - nx * halfWidth, z - nz * halfWidth);
  const rightBed = getTerrainHeight(x + nx * halfWidth, z + nz * halfWidth);
  return Math.max(getWaterFloorY(x, z, 0.28), centerBed + 1.25, Math.min(leftBed, rightBed) + 0.35);
}

/** Half width of a river's water ribbon (RiverAndBridgeBuilder draws it at this width). */
export function riverWaterHalfWidth(river: OsmRiver): number {
  return river.width * 0.52;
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
  /** Cut square across at (x1, z1) / (x2, z2) instead of rounded: the end of a pavement. */
  squareStart: boolean;
  squareEnd: boolean;
  /** Who built it: 'core', or a streamed chunk's key (dropped with unregisterRaisedStrips()). */
  owner: string;
  /** A surface at absolute heights (a pavement set on the asphalt): its top `y1` / `y2` at the
   *  two ends of the centre line, rising `cross` m per metre along the unit normal (nx, nz).
   *  `height` is then only the strip's typical lift (what other strips compare against). */
  top?: RaisedTop;
}

export interface RaisedTop {
  y1: number;
  y2: number;
  cross: number;
  nx: number;
  nz: number;
  /** Ground, not paving (the grass verge easing a pavement's outer edge down to the terrain):
   *  stood on like the rest, but not a hard surface (isOnPavement() is false there). */
  soft?: boolean;
}

/** Set by raisedStripLift(): the point lies across the strip's own length, not in a rounded end. */
let stripInSpan = false;

/**
 * Height above the terrain of raised strip `r` at (x, z), or -1 off it (`terrainY`: the terrain
 * there, read only for a strip with absolute heights). Shared by the movers' query and the road
 * validator (roadCheck.ts), which checks pavement strips before they are registered.
 */
export function raisedStripLift(
  r: { x1: number; z1: number; x2: number; z2: number; halfWidth: number; height: number; squareStart: boolean; squareEnd: boolean; top?: RaisedTop },
  x: number,
  z: number,
  terrainY: () => number
): number {
  if (pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) > r.halfWidth) return -1;
  const dx = r.x2 - r.x1;
  const dz = r.z2 - r.z1;
  const t = ((x - r.x1) * dx + (z - r.z1) * dz) / (dx * dx + dz * dz || 1);
  if ((r.squareStart && t < -1e-4) || (r.squareEnd && t > 1 + 1e-4)) return -1;
  stripInSpan = t >= -1e-4 && t <= 1 + 1e-4;
  if (!r.top) return r.height;
  // Along: the plane carries on past the ends (a neighbour's rounded end then reads the same
  // grade as the neighbour itself, not this strip's end height)
  const tc = t;
  // Across: signed distance from the centre line, positive towards (nx, nz)
  const len = Math.sqrt(dx * dx + dz * dz) || 1;
  let lat = ((x - r.x1) * -dz + (z - r.z1) * dx) / len;
  if (-dz * r.top.nx + dx * r.top.nz < 0) lat = -lat;
  const y = r.top.y1 + (r.top.y2 - r.top.y1) * tc + r.top.cross * lat;
  // Never under the ground the movers stand on (a strip that is there is a hard surface)
  return Math.max(0.005, y - terrainY());
}
const RAISED_CELL = 8;
const raisedStrips = new Map<string, RaisedStrip[]>();
const raisedCellsByOwner = new Map<string, Set<string>>();

export function registerRaisedStrip(
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  halfWidth: number,
  height: number,
  squareStart = false,
  squareEnd = false,
  owner = 'core',
  top?: RaisedTop
): void {
  const strip: RaisedStrip = { x1, z1, x2, z2, halfWidth, height, squareStart, squareEnd, owner, top };
  let cells = raisedCellsByOwner.get(owner);
  if (!cells) raisedCellsByOwner.set(owner, (cells = new Set()));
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
      cells.add(key);
    }
  }
}

/** Drops every raised strip `owner` registered (a streamed chunk's pavements when it unloads). */
export function unregisterRaisedStrips(owner: string): void {
  const cells = raisedCellsByOwner.get(owner);
  if (!cells) return;
  for (const key of cells) {
    const list = raisedStrips.get(key);
    if (!list) continue;
    const kept = list.filter((r) => r.owner !== owner);
    if (kept.length > 0) raisedStrips.set(key, kept);
    else raisedStrips.delete(key);
  }
  raisedCellsByOwner.delete(owner);
}

/**
 * Height above the terrain of whatever is built on it at (x, z), or 0 where there is nothing:
 * kerbs and kostka pavements (hard, see isOnPavement()) and the MTB trails' surface (benches,
 * berms, jumps, timber bridges and fill slopes, soft: see getTrailSurface()).
 */
export function getRaisedSurfaceLift(x: number, z: number): number {
  return Math.max(pavementLift(x, z, true), trailLiftAt(x, z, getTerrainHeight));
}

/** True on a kerb or a kostka pavement: a hard surface raised above the terrain. */
export function isOnPavement(x: number, z: number): boolean {
  return pavementLift(x, z, false) > 0;
}

/** The MTB trail surface at (x, z): 'dirt' or 'wood' (a trail bridge), null off the trails. */
export function getTrailSurface(x: number, z: number): 'dirt' | 'wood' | null {
  return trailSurfaceAt(x, z);
}

/**
 * Unit normal of the MTB trail surface at (x, z) (level across its bench, tipped by its berms,
 * rollers and jumps), or null off the trails: what a wheel or a foot on it is aligned to.
 */
export function getTrailNormal(x: number, z: number): { nx: number; ny: number; nz: number } | null {
  if (!trailSurfaceAt(x, z)) return null;
  const e = 0.6;
  const h = (px: number, pz: number): number => getTerrainHeight(px, pz) + getRaisedSurfaceLift(px, pz);
  const sx = (h(x + e, z) - h(x - e, z)) / (2 * e);
  const sz = (h(x, z + e) - h(x, z - e)) / (2 * e);
  const inv = 1 / Math.sqrt(sx * sx + 1 + sz * sz);
  return { nx: -sx * inv, ny: inv, nz: -sz * inv };
}

function pavementLift(x: number, z: number, soft: boolean): number {
  const base = isPointInPlaza(x, z) ? ROAD_SURFACE_LIFT.secondary - 0.008 : schoolSurfaceLift(x, z);
  const list = raisedStrips.get(`${Math.floor(x / RAISED_CELL)},${Math.floor(z / RAISED_CELL)}`);
  if (!list) return base;
  let g = NaN;
  return Math.max(base, liftFromStrips(list, x, z, () => (Number.isNaN(g) ? (g = getTerrainHeight(x, z)) : g), soft));
}

type StripLike = Parameters<typeof raisedStripLift>[0] & { top?: RaisedTop };

/**
 * Height above the terrain of the highest strip of `list` at (x, z), 0 off them all. A
 * pavement's top (absolute heights): the strip the point lies along wins over a neighbour's
 * rounded end (which only fills the wedge on the outside of a bend), so a steep or tilted
 * pavement reads its own plane. `soft`: count verges too.
 */
export function liftFromStrips(list: Iterable<StripLike>, x: number, z: number, terrainY: () => number, soft = true): number {
  let lift = 0;
  let along = -1;
  let ends = -1;
  for (const r of list) {
    if ((!r.top && r.height <= lift) || (!soft && r.top?.soft)) continue;
    const h = raisedStripLift(r, x, z, terrainY);
    if (h < 0) continue;
    if (!r.top) lift = Math.max(lift, h);
    else if (stripInSpan) along = Math.max(along, h);
    else ends = Math.max(ends, h);
  }
  return Math.max(lift, along >= 0 ? along : ends);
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
  h = applySummitPads(x, z, h);
  // The Przegibek bed first: every other road meets it at its height (roadGrading.ts)
  const pw = roadBedWeight(x, z, h);
  if (pw > 0) h += (readRoadBedY() - h) * pw;
  h = applyRoadGrading(x, z, h);
  // The school's sports ground in Zarzecze (court, track), a plane of its own
  h = applySchoolGround(x, z, h);
  // The paved upstream face of Zapora w Tresnej (a plane the 5 m NMT cells only approximate)
  return applyDamUpstreamFace(x, z, h);
}

/** Below Zapora w Tresnej: Soła valley and Jezioro Międzybrodzkie, around their own water level. */
const LOWER_LAKEBED_DEPTH = 5;

function belowDamTerrainHeight(x: number, z: number): number {
  const level = LOWER_LAKE_LEVEL;
  const dist = signedLowerLakeDistance(x, z);
  if (dist > 0) {
    // The outlet at Tresna has steep engineered banks. A 30 m beach on
    // either side would close the 14 m channel before it reaches the lake.
    const dam = damNmtWeight(x, z);
    const d = Math.min(1, dist / (30 - 18 * dam));
    const bed = level + SHORE_Y - d * d * (3 - 2 * d) * LOWER_LAKEBED_DEPTH;
    if (dam === 0 || bed < level - 1.1) return bed;
    return Math.max(level - 1.1, bed - riverCarveDepth(x, z) * dam);
  }
  const rawLand = Math.max(level + MIN_LAND_Y, sampleDemHeight(x, z));
  const t = Math.min(1, -dist / BANK_WIDTH);
  const bankH = level + SHORE_Y + (rawLand - level - SHORE_Y) * t * t * (3 - 2 * t);
  // A river carve that runs into Jezioro Międzybrodzkie bottoms out just under its water (as
  // above the dam), not in a dry pit below the lake beside the shore
  const carve = riverCarveDepth(x, z);
  return carve > 0 ? Math.max(level - 1.1, bankH - carve) : bankH;
}

/**
 * The upper reservoir on Żar, as measured on the 1 m NMT: the paved inner slope is 1:2, under the
 * water (to the flat bottom, whose depth no survey shows) and above it up to the embankment's
 * crest; the outer slope goes down 1:1.5 to the hilltop. The 25 m relief smears that narrow crest
 * and takes over where the outer slope meets it.
 */
const UPPER_RESERVOIR_DEPTH = 24;
/** The crest: metres above Jezioro Żywieckie (even all round), and its width. */
const UPPER_CREST_Y = 419.8;
const UPPER_CREST_WIDTH = 5;
const UPPER_OUTER_SLOPE = 0.67;

function upperReservoirGround(dist: number, ground: number): number {
  if (dist >= 0) return UPPER_RESERVOIR_LEVEL - Math.min(UPPER_RESERVOIR_DEPTH, dist / 2);
  const out = -dist;
  const crestOut = (UPPER_CREST_Y - UPPER_RESERVOIR_LEVEL) * 2;
  if (out < crestOut) return UPPER_RESERVOIR_LEVEL + out / 2;
  const beyond = out - crestOut - UPPER_CREST_WIDTH;
  if (beyond <= 0) return UPPER_CREST_Y;
  const bank = UPPER_CREST_Y - beyond * UPPER_OUTER_SLOPE;
  // The relief has the foot of the slope right; close to the crest it is too high and too round
  const t = Math.min(1, beyond / 20);
  return bank + (Math.max(bank, ground) - bank) * t * t * (3 - 2 * t) + (Math.min(0, ground - bank) * Math.max(0, out - 30)) / 14;
}

/** Terrain without the Przegibek road bed (see przegibekCorridor.ts). */
export function naturalTerrainHeight(x: number, z: number): number {
  const upper = signedUpperReservoirDistance(x, z);
  if (upper > -44) return upperReservoirGround(upper, belowDamTerrainHeight(x, z));
  if (isBelowDam(x, z)) return belowDamTerrainHeight(x, z);
  const dist = signedLakeDistance(x, z);
  if (dist > 0) {
    const d = Math.min(1, dist / 30);
    return SHORE_Y - d * d * (3 - 2 * d) * LAKEBED_DEPTH;
  }
  const rawLand = Math.max(MIN_LAND_Y, sampleDemHeight(x, z));
  // On the 5 m LiDAR ground (core, dam) the real bank is in the data: only a short ease to the water
  const bankWidth = BANK_WIDTH + (NMT_BANK_WIDTH - BANK_WIDTH) * Math.max(damNmtWeight(x, z), coreNmtWeight(x, z));
  const t = Math.min(1, -dist / bankWidth);
  const bankH = SHORE_Y + (rawLand - SHORE_Y) * t * t * (3 - 2 * t);
  const carve = riverCarveDepth(x, z);
  return carve > 0 ? Math.max(-1.1, bankH - carve) : bankH;
}

// The Przegibek road bed profile needs the natural terrain at the dam (see initRoadBedProfile)
initRoadBedProfile(naturalTerrainHeight);
initSummitPads(naturalTerrainHeight);

// ---------------------------------------------------------------------------------------------
// Graded road beds for every road on the map (roadGrading.ts): the core's streets, every chunk
// road of the basin and the corridor, and the streets on the dam's LiDAR ground. They meet the
// Przegibek bed (and the dam crest) at its height and level crossings at the natural ground.
// ---------------------------------------------------------------------------------------------
/** Road bridges as straight decks (as findBridgeSpanAt sees them), for the bed's "on a deck" test. */
const GRADING_BRIDGES = STRAIGHT_ROAD_BRIDGES.map((b) => {
  const p0 = b.points[0];
  const p1 = b.points[b.points.length - 1];
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
  return { x0: p0[0], z0: p0[1], ux: (p1[0] - p0[0]) / len, uz: (p1[1] - p0[1]) / len, len, halfW: b.width / 2 + 0.8 };
});
function onRoadBridge(x: number, z: number, dx: number, dz: number): boolean {
  for (const b of GRADING_BRIDGES) {
    // The joints of a chain of decks count (a viaduct's pieces meet over the valley)
    const s = (x - b.x0) * b.ux + (z - b.z0) * b.uz;
    if (s < -0.5 || s > b.len + 0.5) continue;
    if (Math.abs((x - b.x0) * b.uz - (z - b.z0) * b.ux) > b.halfW) continue;
    // Along the deck, not a road passing under it
    if (Math.abs(b.ux * dx + b.uz * dz) >= 0.7) return true;
  }
  return false;
}
/** The ground the road beds start from: natural, the pitch and summit pads and the Przegibek bed. */
function paddedNaturalHeight(x: number, z: number): number {
  let h = naturalTerrainHeight(x, z);
  const fw = footballPitchPadWeight(x, z);
  if (fw > 0) h += (FOOTBALL_PITCH.padY - h) * fw;
  h = applySummitPads(x, z, h);
  const pw = roadBedWeight(x, z, h);
  if (pw > 0) h += (readRoadBedY() - h) * pw;
  return h;
}
/** A road of the index that is (a piece of) a flyover's deck: its own vertices lie on the deck's line. */
function isFlyoverWay(points: number[][]): boolean {
  const on = (x: number, z: number, b: OsmBridge): boolean =>
    b.points.some((p, i) => i > 0 && pointToSegmentDistance(x, z, b.points[i - 1][0], b.points[i - 1][1], p[0], p[1]) < 0.5);
  return BASIN_BRIDGES.some((b) => b.fly && points.every((p) => on(p[0], p[1], b)));
}
/** Measured height of the flyover's driving surface at (x, z) heading (dx, dz) (GUGiK NMPT), or null. */
function measuredDeckY(x: number, z: number, dx: number, dz: number): number | null {
  let best: number | null = null;
  let bestD = 1.5;
  for (const b of BASIN_BRIDGES) {
    const ys = b.fly ? terrainData().expressway.decks[b.id] : undefined;
    if (!ys) continue;
    const cum = [0];
    for (let i = 1; i < b.points.length; i++) cum.push(cum[i - 1] + Math.hypot(b.points[i][0] - b.points[i - 1][0], b.points[i][1] - b.points[i - 1][1]));
    for (let i = 1; i < b.points.length; i++) {
      const [ax, az] = b.points[i - 1];
      const l = cum[i] - cum[i - 1] || 1;
      const ux = (b.points[i][0] - ax) / l;
      const uz = (b.points[i][1] - az) / l;
      if (Math.abs(ux * dx + uz * dz) < 0.9) continue;
      const t = Math.max(0, Math.min(l, (x - ax) * ux + (z - az) * uz));
      const d = Math.hypot(x - ax - ux * t, z - az - uz * t);
      if (d >= bestD) continue;
      bestD = d;
      const f = ((cum[i - 1] + t) / cum[cum.length - 1]) * (ys.length - 1);
      const k = Math.min(ys.length - 2, Math.floor(f));
      best = ys[k] + (ys[k + 1] - ys[k]) * (f - k);
    }
  }
  return best;
}
initRoadGrading({
  ways: [
    ...OSM_POLYLINES.map((p) => ({ points: p.points, width: p.width })),
    // At the width they are drawn at (basinRoadNetwork widens them as OSM_POLYLINES are)
    ...(basinRoadIndex as unknown as Array<[string, number, number[][], number?]>).map((r) => ({ points: r[2], width: widenForDrift(r[1]),
      deck: ((r[3] ?? 0) & 2) !== 0 && isFlyoverWay(r[2]),
      deckY: (x: number, z: number, dx: number, dz: number) => {
        const y = measuredDeckY(x, z, dx, dz);
        return y === null ? null : y - ROAD_SURFACE_LIFT.main;
      },
      apart: ((r[3] ?? 0) & 8) !== 0,
    })),
  ],
  natural: paddedNaturalHeight,
  fixedAt: (x, z) => {
    // On the Przegibek carriageway (and the dam crest) a way takes the bed's height
    if (roadBedWeight(x, z) > 0.98) return readRoadBedY();
    // The level turnaround at the end of the road up Żar and to Przełęcz Kocierska
    const pad = summitPadY(x, z);
    if (pad !== null) return pad;
    // Level crossings: the rails lie on the natural ground
    for (const c of LEVEL_CROSSINGS) {
      if (Math.abs(c.x - x) < 6 && Math.abs(c.z - z) < 6) return paddedNaturalHeight(x, z);
    }
    return null;
  },
  onBridge: onRoadBridge,
  wet: (x, z) => signedUpperReservoirDistance(x, z) > 0 || !isDryDamCrest(x, z) && (isBelowDam(x, z) ? signedLowerLakeDistance(x, z) > 3 : signedLakeDistance(x, z) > 3),
  floor: (x, z) => (isBelowDam(x, z) ? LOWER_LAKE_LEVEL + 1 : 1),
  open: (x, z) => (damNmtWeight(x, z) > 0 ? spillwayOpenWeight(x, z) : 0),
  baked: terrainData().grading,
});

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

// The paved turnarounds at the corridors' ends count as road (grip, location name)
for (const p of SUMMITS) {
  const id = `${p.id}-summit-pad`;
  registerStreamedRoads(id, [{ id, name: 'Parking', x1: p.x - 0.01, z1: p.z, x2: p.x + 0.01, z2: p.z, width: p.radius * 2, isMain: false }]);
}

/** The terrain mesh is a TERRAIN_SIZE square centred on the origin with TERRAIN_SEGMENTS cells per side. */
export const TERRAIN_SIZE = 2400;
export const TERRAIN_SEGMENTS = 480;
const T_CELL = TERRAIN_SIZE / TERRAIN_SEGMENTS;
const T_HALF = TERRAIN_SIZE / 2;
const T_STRIDE = TERRAIN_SEGMENTS + 1;
const terrainLattice = new Float32Array(T_STRIDE * T_STRIDE);
for (let iz = 0; iz < T_STRIDE; iz++) {
  for (let ix = 0; ix < T_STRIDE; ix++) {
    const x = -T_HALF + ix * T_CELL;
    const z = -T_HALF + iz * T_CELL;
    terrainLattice[iz * T_STRIDE + ix] = embankmentGround(x, z, computeTerrainHeight(x, z));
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

/**
 * Height for the vertices of the high-detail terrain mesh: the ground, bulged up under the wał
 * to just below its surface so the terrain never shows through it.
 */
export function getTerrainMeshHeight(x: number, z: number): number {
  const h = latticeTerrainHeight(x, z);
  const e = embankmentY(x, z) - EMBANKMENT_CORE_DROP;
  return e > h ? e : h;
}

/**
 * Outside the core lattice the ground is what the streamed high tiles draw: their 5 m vertices
 * carry computeTerrainHeight() and the triangles between them are planar (the same diagonal as
 * PlaneGeometry and the core lattice). Every mover, road ribbon and draped object reads these
 * triangles too, so nothing floats over or sinks into the drawn ground where the relief or a road
 * bed curves within a cell (it did by up to 0.8 m on the 25 m relief). Vertex heights are static,
 * so they are cached in a fixed direct-mapped table (3 MB; a collision just recomputes).
 */
const OUTER_CACHE_BITS = 18;
const OUTER_CACHE_MASK = (1 << OUTER_CACHE_BITS) - 1;
const outerCacheKey = new Float64Array(1 << OUTER_CACHE_BITS).fill(NaN);
const outerCacheH = new Float32Array(1 << OUTER_CACHE_BITS);
function outerVertexHeight(ix: number, iz: number): number {
  const key = ix * 1_048_576 + iz;
  const slot = (Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663)) & OUTER_CACHE_MASK;
  if (outerCacheKey[slot] === key) return outerCacheH[slot];
  const h = computeTerrainHeight(ix * T_CELL, iz * T_CELL);
  outerCacheKey[slot] = key;
  outerCacheH[slot] = h;
  // Match a cache hit on the first query too. A cold vertex must not change a replay.
  return outerCacheH[slot];
}
function outerMeshHeight(x: number, z: number): number {
  const gx = x / T_CELL;
  const gz = z / T_CELL;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const hB = outerVertexHeight(ix, iz + 1);
  const hD = outerVertexHeight(ix + 1, iz);
  if (fx + fz <= 1) {
    const hA = outerVertexHeight(ix, iz);
    return hA + (hD - hA) * fx + (hB - hA) * fz;
  }
  const hC = outerVertexHeight(ix + 1, iz + 1);
  return hC + (hB - hC) * (1 - fx) + (hD - hC) * (1 - fz);
}

function latticeTerrainHeight(x: number, z: number): number {
  const gx = (x + T_HALF) / T_CELL;
  const gz = (z + T_HALF) / T_CELL;
  if (gx < 0 || gz < 0 || gx > TERRAIN_SEGMENTS || gz > TERRAIN_SEGMENTS) {
    return outerMeshHeight(x, z);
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
  id: string;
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

const ROAD_BRIDGE_SPANS: BridgeSpan[] = STRAIGHT_ROAD_BRIDGES.map(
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
      id: b.id,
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
      // The dam's spillway bridge carries the level crest road: no artificial arch hump
      archH: b.id === SPILLWAY_BRIDGE.id ? 0 : 0.35,
      minX: Math.min(p0[0], p1[0]) - halfW - 2,
      maxX: Math.max(p0[0], p1[0]) + halfW + 2,
      minZ: Math.min(p0[1], p1[1]) - halfW - 2,
      maxZ: Math.max(p0[1], p1[1]) + halfW + 2,
    };
  }
);

/**
 * Flyovers: the S1 over the roads it crosses, the Rybarzowice loop over the S1, the whole
 * Mikuszowice interchange, and the streets over the S1. A deck follows its way round bends (one
 * piece per stretch of the line, joints covered) and stands at the height of the road's graded bed,
 * so decks that join or branch in the air meet at one height; it has no arch, and at an end where it
 * lands it is flush with the drawn ground.
 */
interface FlyoverDeck {
  id: string;
  pts: Array<[number, number]>;
  /** Arc length at each point of `pts`. */
  s: number[];
  len: number;
  /** Half the carriageway (the deck reaches 0.8 m on). */
  hw: number;
  /** Height every FLY_STEP m. */
  y: Float64Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
const FLY_STEP = 2;
/** Over this much of a landing the deck comes from the bed's height to the drawn ground's (m). */
const FLY_LANDING = 12;
/** The way without the vertices that lie on the line between their neighbours (within 15 cm). */
function deckLine(points: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [points[0]];
  for (let i = 0; i < points.length - 1; ) {
    let j = i + 1;
    while (
      j + 1 < points.length &&
      points.slice(i + 1, j + 1).every((p) => pointToSegmentDistance(p[0], p[1], points[i][0], points[i][1], points[j + 1][0], points[j + 1][1]) < 0.15)
    ) j++;
    out.push(points[j]);
    i = j;
  }
  return out;
}
/** Point and unit direction at arc length s of a line. */
function alongLine(pts: ReadonlyArray<readonly [number, number]>, cum: ReadonlyArray<number>, s: number): { x: number; z: number; ux: number; uz: number; i: number } {
  let i = 0;
  while (i < pts.length - 2 && cum[i + 1] < s) i++;
  const l = cum[i + 1] - cum[i] || 1;
  const ux = (pts[i + 1][0] - pts[i][0]) / l;
  const uz = (pts[i + 1][1] - pts[i][1]) / l;
  return { x: pts[i][0] + ux * (s - cum[i]), z: pts[i][1] + uz * (s - cum[i]), ux, uz, i };
}
const FLYOVER_DECKS: FlyoverDeck[] = BASIN_BRIDGES.filter((b) => b.fly && b.points.length >= 2).map((b) => {
  const pts = deckLine(b.points);
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const len = s[s.length - 1];
  const n = Math.max(2, Math.ceil(len / FLY_STEP));
  const y = new Float64Array(n + 1);
  for (let k = 0; k <= n; k++) {
    const p = alongLine(pts, s, (len * k) / n);
    y[k] = (gradedBedAlong(p.x, p.z, p.ux, p.uz) ?? (k > 0 ? y[k - 1] - ROAD_SURFACE_LIFT.main : getTerrainHeight(p.x, p.z))) + ROAD_SURFACE_LIFT.main;
  }
  const joins = (p: [number, number]): boolean =>
    BASIN_BRIDGES.some((o) => o.fly && o.id !== b.id && [o.points[0], o.points[o.points.length - 1]].some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1));
  for (const [end, at] of [[pts[0], 0], [pts[pts.length - 1], n]] as const) {
    if (joins(end)) continue;
    // To the road just past the end: the terrain triangle under the end itself may already dip below the deck
    const next = at === 0 ? pts[1] : pts[pts.length - 2];
    const l = Math.hypot(end[0] - next[0], end[1] - next[1]) || 1;
    const off = getTerrainHeight(end[0] + ((end[0] - next[0]) / l) * 2.5, end[1] + ((end[1] - next[1]) / l) * 2.5) + ROAD_SURFACE_LIFT.main - y[at];
    for (let k = 0; k <= n; k++) {
      const w = 1 - Math.min(1, (Math.abs(k - at) * len) / n / Math.min(FLY_LANDING, len / 3));
      if (w > 0) y[k] += off * w * w * (3 - 2 * w);
    }
  }
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  const pad = b.width / 2 + 3;
  return { id: b.id, pts, s, len, hw: b.width / 2, y, minX: Math.min(...xs) - pad, maxX: Math.max(...xs) + pad, minZ: Math.min(...zs) - pad, maxZ: Math.max(...zs) + pad };
});

function flyoverY(d: FlyoverDeck, s: number): number {
  const n = d.y.length - 1;
  const f = Math.max(0, Math.min(1, s / d.len)) * n;
  const k = Math.min(n - 1, Math.floor(f));
  return d.y[k] + (d.y[k + 1] - d.y[k]) * (f - k);
}

/** The flyover deck nearest to (x, z) there (any but `not`; along (dx, dz) when given), and where on it. */
function findFlyoverAt(x: number, z: number, dx = 0, dz = 0, reach = 0.8, not = ''): { deck: FlyoverDeck; s: number; d: number; ux: number; uz: number } | null {
  let best: { deck: FlyoverDeck; s: number; d: number; ux: number; uz: number } | null = null;
  for (const deck of FLYOVER_DECKS) {
    if (x < deck.minX || x > deck.maxX || z < deck.minZ || z > deck.maxZ || deck.id === not) continue;
    const last = deck.pts.length - 2;
    for (let i = 0; i <= last; i++) {
      const [ax, az] = deck.pts[i];
      const l = deck.s[i + 1] - deck.s[i] || 1;
      const ux = (deck.pts[i + 1][0] - ax) / l;
      const uz = (deck.pts[i + 1][1] - az) / l;
      if ((dx !== 0 || dz !== 0) && Math.abs(ux * dx + uz * dz) < 0.9) continue;
      const t = (x - ax) * ux + (z - az) * uz;
      // Square at the deck's ends, round over a bend's joint
      if ((i === 0 && t < -0.01) || (i === last && t > l + 0.01)) continue;
      const tc = Math.max(0, Math.min(l, t));
      const d = Math.hypot(x - ax - ux * tc, z - az - uz * tc);
      if (d > deck.hw + reach || (best && d >= best.d)) continue;
      best = { deck, s: deck.s[i] + tc, d, ux, uz };
    }
  }
  return best;
}

/** A deck's cross section: the axis point, the deck's height, and the unit vector across (right). */
export interface FlyoverSection {
  x: number;
  z: number;
  y: number;
  s: number;
  rx: number;
  rz: number;
}

/**
 * What a flyover's mesh is built on (RiverAndBridgeBuilder.ts): its sections about every `step` m
 * (and at every bend), and per side the runs of them that carry a kerb and railing. Where a deck
 * lies against another one (a ramp leaving the carriageway) there is none: BRIDGE_BARRIERS has the same.
 */
export function flyoverSections(id: string, step = 1.5): { secs: FlyoverSection[]; rails: Array<{ side: 1 | -1; secs: FlyoverSection[] }>; hw: number; lands: [boolean, boolean] } | null {
  const deck = FLYOVER_DECKS.find((d) => d.id === id);
  if (!deck) return null;
  const at: number[] = [];
  for (let i = 0; i < deck.pts.length - 1; i++) {
    const n = Math.max(1, Math.ceil((deck.s[i + 1] - deck.s[i]) / step));
    for (let k = 0; k < n; k++) at.push(deck.s[i] + ((deck.s[i + 1] - deck.s[i]) * k) / n);
  }
  at.push(deck.len);
  const secs = at.map((s): FlyoverSection => {
    const a = alongLine(deck.pts, deck.s, Math.max(0, s - 0.01));
    const b = alongLine(deck.pts, deck.s, Math.min(deck.len, s + 0.01));
    const p = alongLine(deck.pts, deck.s, s);
    const l = Math.hypot(a.ux + b.ux, a.uz + b.uz) || 1;
    const ux = (a.ux + b.ux) / l;
    const uz = (a.uz + b.uz) / l;
    const mitre = Math.max(0.7, ux * a.ux + uz * a.uz);
    return { x: p.x, z: p.z, y: flyoverY(deck, s), s, rx: uz / mitre, rz: -ux / mitre };
  });
  const rails: Array<{ side: 1 | -1; secs: FlyoverSection[] }> = [];
  for (const side of [-1, 1] as const) {
    let run: FlyoverSection[] = [];
    for (const c of secs) {
      const o = side * (deck.hw + 0.36);
      const x = c.x + c.rx * o;
      const z = c.z + c.rz * o;
      const other = findFlyoverAt(x, z, 0, 0, 0.3, id);
      if (other && Math.abs(flyoverY(other.deck, other.s) - c.y) < 2) {
        if (run.length > 1) rails.push({ side, secs: run });
        run = [];
      } else run.push(c);
    }
    if (run.length > 1) rails.push({ side, secs: run });
  }
  const free = (p: [number, number]): boolean => !FLYOVER_DECKS.some((d) => d !== deck && [d.pts[0], d.pts[d.pts.length - 1]].some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1));
  return { secs, rails, hw: deck.hw, lands: [free(deck.pts[0]), free(deck.pts[deck.pts.length - 1])] };
}

/** From a flyover's driving surface to the underside of its girder (m). */
export const FLY_GIRDER = 0.95;
/** Piers of a flyover about this far apart (m), moved off whatever road passes there. */
const FLY_PIER_SPACING = 24;

/** Every road on the ground (not a flyover itself), for the piers of the flyovers over them. */
const GROUND_UNDER_FLYOVERS = (basinRoadIndex as unknown as Array<[string, number, number[][], number?]>)
  .filter((r) => !(((r[3] ?? 0) & 2) !== 0 && isFlyoverWay(r[2])))
  .flatMap((r) => r[2].slice(1).map((b, i) => ({ a: r[2][i], b, half: widenForDrift(r[1]) / 2 })))
  .filter(({ a, b }) => FLYOVER_DECKS.some((d) => Math.max(a[0], b[0]) > d.minX && Math.min(a[0], b[0]) < d.maxX && Math.max(a[1], b[1]) > d.minZ && Math.min(a[1], b[1]) < d.maxZ));

export interface FlyoverSupport {
  x: number;
  z: number;
  /** Deck height over it. */
  y: number;
  /** Unit vector across the deck. */
  rx: number;
  rz: number;
  abutment: boolean;
}

/** What holds a flyover up: abutments where it lands, piers between, never on a road. */
export function flyoverSupports(id: string): FlyoverSupport[] {
  const deck = FLYOVER_DECKS.find((d) => d.id === id);
  const f = flyoverSections(id);
  if (!deck || !f) return [];
  const out: FlyoverSupport[] = [];
  const at = (s: number, abutment: boolean): FlyoverSupport => {
    const p = alongLine(deck.pts, deck.s, s);
    return { x: p.x, z: p.z, y: flyoverY(deck, s), rx: p.uz, rz: -p.ux, abutment };
  };
  if (f.lands[0]) out.push(at(0, true));
  if (f.lands[1]) out.push(at(deck.len, true));
  const n = Math.floor(deck.len / FLY_PIER_SPACING);
  let last = -Infinity;
  for (let k = 1; k <= n; k++) {
    const want = (deck.len * k) / (n + 1);
    for (const o of [0, 2, -2, 4, -4, 6, -6, 8, -8, 10, -10]) {
      const s = want + o;
      if (s < 7 || s > deck.len - 7 || s - last < 10) continue;
      const p = at(s, false);
      const column = (side: number): [number, number] => [p.x + p.rx * side * deck.hw * 0.5, p.z + p.rz * side * deck.hw * 0.5];
      if ([column(-1), column(1)].some(([x, z]) => GROUND_UNDER_FLYOVERS.some((r) => pointToSegmentDistance(x, z, r.a[0], r.a[1], r.b[0], r.b[1]) < r.half + 1.6))) continue;
      last = s;
      // Not where the deck is about to land
      if (p.y - FLY_GIRDER - getTerrainHeight(p.x, p.z) > 2) out.push(p);
      break;
    }
  }
  return out;
}

/** Ids and line of every flyover (scripts/check-flyovers.mjs). */
export const FLYOVERS: ReadonlyArray<{ id: string; pts: Array<[number, number]>; hw: number }> = FLYOVER_DECKS;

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
  /**
   * A bridge's rail: the height of the deck it stands on at t (0 at a, 1 at b). A mover more than
   * DECK_UNDER_CLEARANCE below it passes under the bridge (isBelowBarrier). Rails on the ground
   * (street guardrails, the dam) have none and stop everyone.
   */
  footY?: (t: number) => number;
  /** A flyover's pier or abutment: it stops who is under the deck; whoever drives over its top (this height) does not meet it. */
  topY?: number;
}

/** True when a mover at height `y` is under the bridge whose rail `bar` is, at t along the rail (or on the deck over a pier). */
export function isBelowBarrier(bar: BridgeBarrierSegment, t: number, y: number): boolean {
  if (bar.topY !== undefined) return y > bar.topY;
  return bar.footY !== undefined && y < bar.footY(t) - DECK_UNDER_CLEARANCE;
}

/**
 * `pts` moved `off` metres to the left of its direction of travel (negative: right), each vertex
 * along the mean of its two segments' normals (mitred, so parallel offsets keep their spacing).
 */
export function offsetPolyline(pts: ReadonlyArray<readonly [number, number]>, off: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const p = pts[i];
    // Left normal of a segment heading (dx, dz) is (dz, -dx) / len in this world (+x east, +z south)
    const n1 = i > 0 ? segNormal(a, p) : segNormal(p, b);
    const n2 = i < pts.length - 1 ? segNormal(p, b) : n1;
    let nx = n1[0] + n2[0];
    let nz = n1[1] + n2[1];
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    const mitre = Math.max(0.5, nx * n1[0] + nz * n1[1]);
    out.push([p[0] + (nx * off) / mitre, p[1] + (nz * off) / mitre]);
  }
  return out;
}

function segNormal(a: readonly [number, number], b: readonly [number, number]): [number, number] {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l = Math.hypot(dx, dz) || 1;
  return [dz / l, -dx / l];
}

/** Railing along the top of the Tresna spillway chute's east wall, on the ul. Spacerowa bench. */
export function damChuteRailLine(): Array<[number, number]> {
  // The wall runs downstream (north-west): its right-hand side is the bench, away from the chute
  return offsetPolyline(CHUTE_EAST_WALL.slice(0, 13), -1.3);
}

/**
 * Oriented line-segment collision barriers for all road & railroad bridge guardrails/trusses
 * across the basin (exact match with `buildBridgeMesh` in RiverAndBridgeBuilder.ts).
 */
export const BRIDGE_BARRIERS: BridgeBarrierSegment[] = (() => {
  const out: BridgeBarrierSegment[] = [];
  for (const b of BASIN_BRIDGES) {
    if (!b.fly) continue;
    const f = flyoverSections(b.id, 6);
    for (const { side, secs } of f?.rails ?? []) {
      const o = side * (f!.hw + 0.36);
      for (let k = 1; k < secs.length; k++) {
        const p = secs[k - 1];
        const q = secs[k];
        const ax = p.x + p.rx * o;
        const az = p.z + p.rz * o;
        const bx = q.x + q.rx * o;
        const bz = q.z + q.rz * o;
        const pad = 0.22 + 1.5;
        out.push({
          ax, az, bx, bz, halfThick: 0.22,
          minX: Math.min(ax, bx) - pad, maxX: Math.max(ax, bx) + pad, minZ: Math.min(az, bz) - pad, maxZ: Math.max(az, bz) + pad,
          footY: (t) => p.y + (q.y - p.y) * t,
        });
      }
    }
    for (const p of flyoverSupports(b.id)) {
      const hw = f!.hw;
      const halfThick = p.abutment ? 0.8 : 0.5;
      const pad = halfThick + 1.5;
      // An abutment across the whole deck, else a short stub per column
      for (const [from, to] of p.abutment ? [[-hw - 0.3, hw + 0.3]] : [[-hw * 0.5 - 0.1, -hw * 0.5 + 0.1], [hw * 0.5 - 0.1, hw * 0.5 + 0.1]]) {
        const ax = p.x + p.rx * from;
        const az = p.z + p.rz * from;
        const bx = p.x + p.rx * to;
        const bz = p.z + p.rz * to;
        out.push({ ax, az, bx, bz, halfThick, topY: p.y - 1.5, minX: Math.min(ax, bx) - pad, maxX: Math.max(ax, bx) + pad, minZ: Math.min(az, bz) - pad, maxZ: Math.max(az, bz) + pad });
      }
    }
  }
  for (const b of BASIN_BRIDGES) {
    if (b.points.length < 2 || b.fly) continue;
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
    // The deck (road) or track bed (rail) the rails stand on, t from p0 to p1 like the rail itself
    const id = b.id;
    const footY = b.kind === 'road'
      ? (t: number): number => { const sp = ROAD_BRIDGE_SPAN_BY_ID.get(id); return sp ? spanDeckY(sp, t) : -Infinity; }
      : (t: number): number => getRailBridgeProfileY(id, t) ?? -Infinity;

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
        footY,
      });
    }
  }
  // Zapora w Tresnej: guard rails on both crest edges (the lake side's parapet, the valley
  // side's railing), joined to the spillway bridge's own rails, and the railing on the top of
  // the chute's east wall along ul. Spacerowa (all drawn by buildTresnaDam)
  const seg = (ax: number, az: number, bx: number, bz: number, halfThick: number) => {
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
  };
  for (const side of [-1, 1]) {
    const line = offsetPolyline(DAM_CREST_LINE, side * DAM_RAIL_OFFSET);
    for (let k = 0; k < line.length - 1; k++) seg(line[k][0], line[k][1], line[k + 1][0], line[k + 1][1], 0.22);
    const join = offsetPolyline(DAM_CREST_LINE.slice(0, 2), side * 4.86);
    seg(join[0][0], join[0][1], line[0][0], line[0][1], 0.22);
  }
  const chuteRail = damChuteRailLine();
  for (let k = 0; k < chuteRail.length - 1; k++) seg(chuteRail[k][0], chuteRail[k][1], chuteRail[k + 1][0], chuteRail[k + 1][1], 0.15);
  return out;
})();

const ROAD_BRIDGE_SPAN_BY_ID = new Map(ROAD_BRIDGE_SPANS.map((s) => [s.id, s]));

/** Deck rise needed over a river: the deck top clears the water ribbon by this much. */
function riverDeckClearance(river: OsmRiver): number {
  return 1.6 + 0.12 * river.width; // Kalonka 2.8 m, Żylica 3.3 m, Soła 4.5 m
}

/**
 * Steepest grade a river bridge ramp may reach (mid-ramp; smoothstep, so 1.5x the average). A
 * short chain (ul. Żywiecka over the Kalonka is 41 m) has little room to climb: its hump is
 * lowered rather than turned into a kerb-like jump at the joints, but never below
 * MIN_BRIDGE_CLEARANCE over the water (the deck's soffit then still clears it by about 1 m).
 */
const MAX_BRIDGE_RAMP_GRADE = 0.1;
const MIN_BRIDGE_CLEARANCE = 1.6;

/** Sizes the humps of `chain` (yA / yB set) so its line clears each river it crosses by `clearance`. */
function sizeRiverBridgeHumps(chain: RiverBridgeChain, clearance: (river: OsmRiver) => number): void {
  const baseAt = (s: number): number => chain.yA + ((chain.yB - chain.yA) * s) / chain.len;
  for (const c of chain.crossings) {
    const need = riverWaterSurfaceY(c.x, c.z, c.nx, c.nz, riverWaterHalfWidth(c.river)) + clearance(c.river);
    // Level over the water and both banks, never closer than 4 m to a chain end
    const half = c.river.width * 0.5 + 6;
    const edge = Math.min(4, chain.len / 4);
    const flatA = Math.max(edge, Math.min(c.s - half, chain.len - edge));
    const flatB = Math.min(chain.len - edge, Math.max(c.s + half, flatA));
    let lift = 0;
    for (let s = flatA; s <= flatB + 0.01; s += 1) lift = Math.max(lift, need - baseAt(s));
    // About 4.5 % average grade on the ramps (smoothstep: 1.5x that at its steepest)
    const ramp = Math.max(20, lift * 22);
    const rampA = Math.min(ramp, flatA);
    const rampB = Math.min(ramp, chain.len - flatB);
    const gradeLift = (MAX_BRIDGE_RAMP_GRADE / 1.5) * Math.min(rampA, rampB);
    const minLift = lift - Math.max(0, clearance(c.river) - MIN_BRIDGE_CLEARANCE);
    lift = Math.min(lift, Math.max(gradeLift, minLift));
    if (lift < 0.15) continue;
    chain.humps.push({ lift, flatA, flatB, rampA, rampB });
  }
}

// Size each river bridge chain's hump now that the terrain (and so the road heights at the
// chain's ends and the river's water surface) exists
for (const chain of RIVER_BRIDGE_CHAINS) {
  const end = chain.pts[chain.pts.length - 1];
  chain.yA = getTerrainHeight(chain.pts[0][0], chain.pts[0][1]) + ROAD_SURFACE_LIFT.main;
  chain.yB = getTerrainHeight(end[0], end[1]) + ROAD_SURFACE_LIFT.main;
  sizeRiverBridgeHumps(chain, riverDeckClearance);
}

/** Rise of a river bridge chain's deck above its base line at arc length s. */
function riverBridgeHumpAt(chain: RiverBridgeChain, s: number): number {
  let out = 0;
  for (const h of chain.humps) {
    let w: number;
    if (s >= h.flatA && s <= h.flatB) w = 1;
    else if (s < h.flatA) w = h.rampA > 0 ? Math.max(0, 1 - (h.flatA - s) / h.rampA) : 0;
    else w = h.rampB > 0 ? Math.max(0, 1 - (s - h.flatB) / h.rampB) : 0;
    const y = h.lift * w * w * (3 - 2 * w);
    if (y > out) out = y;
  }
  return out;
}

/** Deck top Y of road bridge span `span` at t (0..1 from points[0] to points[last]). */
function spanDeckY(span: BridgeSpan, t: number): number {
  const rb = riverBridgeOf.get(span.id);
  if (rb) {
    const s = rb.s0 + (rb.s1 - rb.s0) * t;
    const c = rb.chain;
    return c.yA + ((c.yB - c.yA) * s) / c.len + riverBridgeHumpAt(c, s);
  }
  const sn = Math.sin(t * Math.PI);
  return span.y0 + (span.y1 - span.y0) * t + span.archH * sn * sn;
}

/**
 * Deck top Y of a road bridge at t (0..1 from its points[0] to points[last]): what
 * getBridgeDeckHeight reports along its axis. Null for rail bridges and unknown ids.
 */
export function getBridgeDeckProfileY(bridgeId: string, t: number): number | null {
  const span = ROAD_BRIDGE_SPAN_BY_ID.get(bridgeId);
  return span ? spanDeckY(span, t) : null;
}

/** True for a road bridge that is part of a chain over a river (its deck clears the water). */
export function isRiverBridgeSpan(bridgeId: string): boolean {
  return riverBridgeOf.has(bridgeId);
}

// ---------------------------------------------------------------------------------------------
// Rail bridges. The OSM bridge ends lie on the carved river banks (Most kolejowy over the Kalonka
// starts 1.4 m down the channel side), so a track draped on the ground would dip into the channel
// under its own deck. The track bed instead runs straight from the uncarved ground on one bank to
// the other (the axis is extended past each bridge end until the river carve stops, at most 30 m)
// and rises over a river like a road chain does (sizeRiverBridgeHumps). Ballast, rails, sleepers,
// the deck and the train all read it through getRailBedHeight / getRailBridgeProfileY.
// ---------------------------------------------------------------------------------------------
/** Track bed (ballast foot) above the water of a river a rail bridge crosses. */
const RAIL_BED_CLEARANCE = 1.0;
/** Half width of a rail bridge's track bed beyond the deck's own half width (ballast toes). */
const RAIL_BED_SIDE = 0.6;
interface RailBridgeSpan {
  id: string;
  x0: number;
  z0: number;
  ux: number;
  uz: number;
  len: number;
  /** Approach lengths before points[0] and after points[last] that the track bed also covers. */
  eA: number;
  eB: number;
  halfW: number;
  chain: RiverBridgeChain;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
const RAIL_BRIDGE_SPANS: RailBridgeSpan[] = BASIN_BRIDGES.filter((b) => b.kind === 'rail' && b.points.length >= 2).map(
  (b) => {
    const p0 = b.points[0];
    const p1 = b.points[b.points.length - 1];
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    const ux = (p1[0] - p0[0]) / len;
    const uz = (p1[1] - p0[1]) / len;
    const reach = (x: number, z: number, dir: number): number => {
      let e = 0;
      while (e < 30 && riverCarveDepth(x + ux * dir * e, z + uz * dir * e) > 0) e += 1;
      return e;
    };
    const eA = reach(p0[0], p0[1], -1);
    const eB = reach(p1[0], p1[1], 1);
    const A: [number, number] = [p0[0] - ux * eA, p0[1] - uz * eA];
    const B: [number, number] = [p1[0] + ux * eB, p1[1] + uz * eB];
    const L = len + eA + eB;
    const chain: RiverBridgeChain = {
      pts: [A, B],
      s: [0, L],
      len: L,
      crossings: [],
      humps: [],
      yA: getTerrainHeight(A[0], A[1]),
      yB: getTerrainHeight(B[0], B[1]),
    };
    for (const river of BASIN_RIVERS) {
      const rp = river.points;
      for (let r = 0; r < rp.length - 1; r++) {
        const [cx, cz] = rp[r];
        const ex = rp[r + 1][0] - cx;
        const ez = rp[r + 1][1] - cz;
        const dx = B[0] - A[0];
        const dz = B[1] - A[1];
        const den = dx * ez - dz * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((cx - A[0]) * ez - (cz - A[1]) * ex) / den;
        const u = ((cx - A[0]) * dz - (cz - A[1]) * dx) / den;
        if (t < 0 || t > 1 || u < 0 || u > 1) continue;
        const el = Math.hypot(ex, ez) || 1;
        chain.crossings.push({ s: t * L, river, x: A[0] + dx * t, z: A[1] + dz * t, nx: -ez / el, nz: ex / el });
      }
    }
    sizeRiverBridgeHumps(chain, () => RAIL_BED_CLEARANCE);
    const halfW = b.width / 2 + RAIL_BED_SIDE;
    return {
      id: b.id,
      x0: p0[0],
      z0: p0[1],
      ux,
      uz,
      len,
      eA,
      eB,
      halfW,
      chain,
      minX: Math.min(A[0], B[0]) - halfW - 1,
      maxX: Math.max(A[0], B[0]) + halfW + 1,
      minZ: Math.min(A[1], B[1]) - halfW - 1,
      maxZ: Math.max(A[1], B[1]) + halfW + 1,
    };
  }
);
const RAIL_BRIDGE_SPAN_BY_ID = new Map(RAIL_BRIDGE_SPANS.map((s) => [s.id, s]));

/** Track bed Y of rail span `span` at arc length s from its points[0] (negative on the approach). */
function railSpanBedY(span: RailBridgeSpan, s: number): number {
  const c = span.chain;
  const u = Math.max(0, Math.min(c.len, s + span.eA));
  return c.yA + ((c.yB - c.yA) * u) / c.len + riverBridgeHumpAt(c, u);
}

/**
 * Track bed Y (the ground the ballast stands on) of rail bridge `bridgeId` at t (0..1 from its
 * points[0] to points[last]): what getRailBedHeight reports along its axis. Null for road bridges.
 */
export function getRailBridgeProfileY(bridgeId: string, t: number): number | null {
  const span = RAIL_BRIDGE_SPAN_BY_ID.get(bridgeId);
  return span ? railSpanBedY(span, t * span.len) : null;
}

/**
 * Ground under a railway's ballast at (x, z): the terrain, except on a rail bridge and its
 * approaches, where the track bed runs bank to bank over the river (see RAIL_BRIDGE_SPANS).
 */
export function getRailBedHeight(x: number, z: number): number {
  for (const sp of RAIL_BRIDGE_SPANS) {
    if (x < sp.minX || x > sp.maxX || z < sp.minZ || z > sp.maxZ) continue;
    const s = (x - sp.x0) * sp.ux + (z - sp.z0) * sp.uz;
    if (s < -sp.eA || s > sp.len + sp.eB) continue;
    const lat = Math.abs((x - sp.x0) * sp.uz - (z - sp.z0) * sp.ux);
    if (lat <= sp.halfW) return railSpanBedY(sp, s);
  }
  return getTerrainHeight(x, z);
}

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
 * With `levelY` (the height of the mover asking), null too when the mover is more than
 * DECK_UNDER_CLEARANCE below the deck: it is passing under it.
 */
export function getBridgeDeckHeight(x: number, z: number, levelY?: number): number | null {
  const hit = findBridgeSpanAt(x, z);
  const fly = hit ? null : findFlyoverAt(x, z);
  if (!hit && !fly) return null;
  const y = hit ? spanDeckY(hit.span, hit.t) : flyoverY(fly!.deck, fly!.s);
  // A mover well below the deck is under it (a road, the railway or a field beneath a viaduct)
  return levelY !== undefined && levelY < y - DECK_UNDER_CLEARANCE ? null : y;
}

/**
 * A mover whose own height is more than this below a deck is under the deck, not on it. A deck's
 * footprint is a plan shape with no levels: the DW 945/946 viaduct at Pietrzykowice stands 9.7 m
 * over ul. Łączki and the railway, and every mover there must stand on the ground under it. Near
 * a deck's ends, where it meets its approach road, the deck is within this of the ground and
 * counts for everyone.
 */
export const DECK_UNDER_CLEARANCE = 2.5;

/**
 * The level (a height to pass as `levelY`) of a mover put down at (x, z) heading (dx, dz) with no
 * height of its own yet (a spawn, a teleport, NPC cars every frame): the deck if it runs along one
 * (it is on the bridge's road), else the ground (a road crossing under a deck). The same rule the
 * road beds (onRoadBridge) and the drawn roads (a bridge way lies on its deck) follow.
 */
export function deckLevelAt(x: number, z: number, dx: number, dz: number): number {
  return getBridgeDeckAlong(x, z, dx, dz) ?? getTerrainHeight(x, z);
}

/**
 * The level a mover's reset puts it on at (x, z), heading `heading` (0 = north, -Z): `levelY` if
 * the caller knows it (stepping out of a vehicle: the vehicle's height), else its own height when
 * the reset leaves it where it stands (parking, halting, a rack slot), else deckLevelAt.
 */
export function moverResetLevel(
  prev: { x: number; y: number; z: number },
  x: number,
  z: number,
  heading: number,
  levelY?: number
): number {
  if (levelY !== undefined) return levelY;
  if (Math.hypot(prev.x - x, prev.z - z) < 8) return prev.y;
  return deckLevelAt(x, z, -Math.sin(heading), -Math.cos(heading));
}

/**
 * Deck height at (x, z) for a road heading (dx, dz) (unit) along the deck, null off a deck or for
 * a road passing under it (roadSteps.ts).
 */
export function getBridgeDeckAlong(x: number, z: number, dx: number, dz: number): number | null {
  const hit = findBridgeSpanAt(x, z);
  if (hit) return Math.abs(hit.span.ux * dx + hit.span.uz * dz) < 0.7 ? null : spanDeckY(hit.span, hit.t);
  const fly = findFlyoverAt(x, z, dx, dz);
  return fly ? flyoverY(fly.deck, fly.s) : null;
}

/** Analytic unit surface normal of the bridge deck at (x, z), or null if not on a bridge (or under it: `levelY`, see getBridgeDeckHeight). */
export function getBridgeDeckNormal(x: number, z: number, levelY?: number): { nx: number; ny: number; nz: number } | null {
  const hit = findBridgeSpanAt(x, z);
  if (!hit) {
    const fly = findFlyoverAt(x, z);
    if (!fly) return null;
    const y = flyoverY(fly.deck, fly.s);
    if (levelY !== undefined && levelY < y - DECK_UNDER_CLEARANCE) return null;
    const a = Math.max(0, fly.s - 1);
    const b = Math.min(fly.deck.len, fly.s + 1);
    const g = (flyoverY(fly.deck, b) - flyoverY(fly.deck, a)) / (b - a || 1);
    const inv = 1 / Math.sqrt(g * g + 1);
    return { nx: -g * fly.ux * inv, ny: inv, nz: -g * fly.uz * inv };
  }
  const { span, t } = hit;
  if (levelY !== undefined && levelY < spanDeckY(span, t) - DECK_UNDER_CLEARANCE) return null;
  // dY/ds along bridge axis (ux, uz): linear grade + derivative of archH * sin²(pi * t)
  let dYdt = (span.y1 - span.y0) + span.archH * Math.PI * Math.sin(2 * Math.PI * t);
  if (riverBridgeOf.has(span.id)) {
    const e = Math.min(0.5 / span.len, 0.01);
    const ta = Math.max(0, t - e);
    const tb = Math.min(1, t + e);
    dYdt = (spanDeckY(span, tb) - spanDeckY(span, ta)) / (tb - ta || 1);
  }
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

/**
 * The height a wheel stands on at (x, z) on land: a bridge deck, else the terrain plus whatever
 * is built on it (kerbs, kostka pavements and splitter islands as raised strips) or, on a road,
 * the asphalt's own lift. The player's car (CarPhysics) and every NPC car (TrafficSystem) stand
 * their wheels on this, so they agree everywhere: core, chunks, corridor, bridges, islands.
 * `levelY`: the mover's own height, so one passing under a deck stands on the ground
 * (getBridgeDeckHeight); without it a deck's footprint is always the deck.
 */
export function getWheelSurfaceY(x: number, z: number, onRoad = true, levelY?: number): number {
  const bridgeY = getBridgeDeckHeight(x, z, levelY);
  if (bridgeY !== null) return bridgeY;
  return getTerrainHeight(x, z) + Math.max(getRaisedSurfaceLift(x, z), onRoad ? ROAD_SURFACE_LIFT.secondary : 0);
}

/** Unified drivable road surface Y (honors bridges identically to regular roads). */
export function getRoadSurfaceHeight(x: number, z: number, levelY?: number): number {
  const bridgeY = getBridgeDeckHeight(x, z, levelY);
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
 * outer lake basin loop/local roads, and the mountain road corridors), aligned to the road axis in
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
  for (const c of CORRIDORS) {
    for (let i = 0; i < c.route.length - 1; i++) testSeg(c.route[i][0], c.route[i][1], c.route[i + 1][0], c.route[i + 1][1], c.name);
  }

  return {
    x: bestX,
    z: bestZ,
    heading: bestHeading,
    dist: Math.sqrt(bestD2),
    name: bestName,
  };
}

// The MTB trails' surface is built from the finished terrain (see mtbTrails.ts)
initTrailSurfaces(getTerrainHeight);
