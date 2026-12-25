import { shadeUniforms } from './GroundShade';
import { dustWithSnow, snowCover } from './SnowCover';
import { LOD_DISTANCES, applyDistanceFade } from './DistanceLod';
import { foliageMap, softenCrown } from './Foliage';
import { assetUrl } from '../assetUrl';
import * as THREE from 'three';
import { QUALITY } from '../quality';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BASIN_RIVERS,
  DINO_OSP_PLAZA,
  FOOTBALL_PITCH,
  HALNY_PIER,
  LAKE_POLYGON,
  OSM_BUILDINGS,
  OSM_POLYLINES,
  OSM_RAILWAYS,
  RADAR_LOCAL_ROADS,
  RADAR_LOOP_ROADS,
  ROADS,
  TERRAIN_SIZE,
  TERRAIN_TILE_BOUNDS,
  getShoreXAtZ,
  getTerrainHeight,
  signedLakeDistance,
} from './mapData';
import type { ColliderBox } from './mapData';
import { SUMMITS } from './corridors';
import * as SUMMIT from './summitFootprints';
import { UPPER_RESERVOIR_POLYGON } from './upperReservoir';
import { LOWER_LAKE_LEVEL, LOWER_LAKE_POLYGON, PRZEGIBEK_ROUTE, signedLowerLakeDistance } from './przegibekCorridor';
import { forEachTrailSegment } from './mtbTrails';
import { isOnDamStructure } from './tresnaDam';
import { loadBasinLandcover, sampleBasinLandcover } from './basinLandcover';
import { freezeStatic, unfreeze } from './sceneGraph';
import type { StreamJob, StreamScheduler } from './StreamScheduler';
import { basinRoadNetwork, coreRoadNetwork } from './roadNetwork';
import { TAVERN_FOOTPRINT, TAVERN_PATH } from './tavernTerrace';
import { SCHOOL_MOWN } from './schoolGround';
import { EMBANKMENT_FOOTPRINT } from './zarzeczeEmbankment';
import { terrainData } from './terrainData';
import { warmTexture } from './textureWarm';

/**
 * Low-poly vegetation for the whole map, by distance from the camera:
 *  - grass tufts / crop stubble / wildflowers that follow the camera (1 draw call, GPU-placed),
 *    reading their ground height and masks from a window that follows the camera;
 *  - instanced bushes, hedges & undergrowth, one mesh per 300 m cell near the camera;
 *  - reed stands along both lakes' shores, one mesh per cell that has shore.
 * The masks (roads, buildings, rails, rivers, lakes; field / woodland / built-up land) are
 * rasterised for each window and cell as sliced jobs on the StreamScheduler. The land cover is
 * the core's LiDAR + orthophoto map inside Zarzecze and the map-wide one (basinLandcover.ts)
 * everywhere else, so the same rules place the same vegetation in the core, the streamed basin,
 * the Przegibek corridor and below the dam.
 */

const HALF = TERRAIN_SIZE / 2;
const LANDCOVER_URL = assetUrl('textures/zarzecze-landcover.png');
/** The terrain meshes' vertex spacing (core lattice and streamed high-detail tiles alike). */
const LATTICE = 5;

/**
 * The grass reads its ground and masks from a window that follows the camera: GRASS_WIN metres
 * square, rebuilt (in slices, on the StreamScheduler) once the camera is WIN_RECENTRE metres from
 * its centre. GRASS_REACH is how far the tufts reach (rings plus the mobile tier's lead).
 */
const GRASS_WIN = 400;
const GRASS_PPM = QUALITY.name === 'mobile' ? 0.5 : 1;
const WIN_SNAP = 20;
const GRASS_REACH = QUALITY.name === 'mobile' ? 54 : 95;
const WIN_RECENTRE = GRASS_WIN / 2 - GRASS_REACH - 25;
/** Bushes and reeds: built per VEG_CELL cell within VEG_RADIUS of the camera, dropped VEG_DROP beyond. */
const VEG_CELL = 300;
const VEG_RADIUS = LOD_DISTANCES.bush.end + 60;
const VEG_DROP = 120;
const CELL_MARGIN = 10;
const CELL_PPM = QUALITY.name === 'mobile' ? 1024 / 2400 : 2048 / 2400;
/**
 * The old core-wide pass placed 2400 bushes over the core's 5.57 km² (its cap was what limited
 * it): the same density per cell, from the same number of attempts per square metre.
 */
const BUSHES_PER_CELL = Math.round((2400 * VEG_CELL * VEG_CELL) / ((TERRAIN_SIZE - 40) ** 2));
const BUSH_ATTEMPTS = Math.round((220000 * VEG_CELL * VEG_CELL) / ((TERRAIN_SIZE - 40) ** 2));
/**
 * Reeds: the old pass put 520 stands on the core's 2.4 km of shore (0.22 a metre, in patches).
 * A cell tries REED_ATTEMPTS random points and keeps REED_KEEP of those in the 9 m shore band.
 */
const REED_ATTEMPTS = 6000;
const REED_KEEP = 0.52;

/** Sand strip width (m) west of the shoreline that stays bare. */
const SAND_WIDTH = 11;
/** Grass-free shoulder (m) on each side of a road. */
const ROAD_SHOULDER = 1.5;

const REAL_TREES = terrainData().trees;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Double-sided foliage keeps its (mostly upward) normal on both faces so backfaces are not black. */
const NORMAL_NO_FLIP = THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', '');

// ---------------------------------------------------------------------------
// Masks: rasterised for any rectangle of the map (the grass window, a bush / reed cell)
// ---------------------------------------------------------------------------

/**
 * Per-pixel vegetation data over a square of the map, row 0 = north (−Z):
 *   combined: R = grass allowed (255) / excluded (0), G = woodland, B = built-up, A = ploughed field.
 *   exclusion: R = near a road/building, G = road/building, B = water/sand.
 */
interface MaskRect {
  minX: number;
  minZ: number;
  size: number;
  /** Pixels per metre. */
  ppm: number;
}

interface VegetationMasks extends MaskRect {
  res: number;
  combined: Uint8Array;
  exclusion: Uint8ClampedArray;
}

/**
 * Solid boxes of the streamed chunks around a point (their houses among them; the core's houses
 * come from OSM_BUILDINGS), see setSolidsSource(). One query covers at least 400 m around it.
 */
export type SolidsSource = (x: number, z: number) => ColliderBox[];

/** Where the data for the masks comes from: the two land cover maps and the streamed solids. */
interface MaskSources {
  /** Zarzecze core land cover (LiDAR + orthophoto, zarzecze-landcover.png): RGBA, CORE_LC_RES². */
  coreLc: Uint8ClampedArray;
  solids: SolidsSource | null;
}

const CORE_LC_RES = 1024;
/** Over this band inside the core's edge its land cover eases into the map-wide one. */
const CORE_LC_BLEND = 60;
const DAM_BOX = { minX: 1880, maxX: 2880, minZ: -3640, maxZ: -2400 };

type Pts = ReadonlyArray<readonly [number, number] | readonly number[]>;
/** Bounding boxes of the polylines and polygons the masks draw, computed once per array. */
const bboxCache = new WeakMap<object, [number, number, number, number]>();
function bboxOf(points: Pts): [number, number, number, number] {
  let b = bboxCache.get(points);
  if (b) return b;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of points) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1];
    if (p[1] > maxZ) maxZ = p[1];
  }
  b = [minX, maxX, minZ, maxZ];
  bboxCache.set(points, b);
  return b;
}

function polyTouches(points: Pts, r: MaskRect, pad: number): boolean {
  const [minX, maxX, minZ, maxZ] = bboxOf(points);
  return maxX >= r.minX - pad && minX <= r.minX + r.size + pad && maxZ >= r.minZ - pad && minZ <= r.minZ + r.size + pad;
}

/** Paved or built ground on the summits (Żar, Przełęcz Kocierska): no grass. */
const SUMMIT_AREAS = [
  SUMMIT.UPPER_STATION, SUMMIT.METEO_HOUSE, SUMMIT.INTAKE_BLOCK, SUMMIT.DOME, SUMMIT.LOWER_STATION, SUMMIT.KOCIERZ_HOTEL, SUMMIT.KOCIERZ_PASS_PARKING,
  SUMMIT.KOCIERZ_GATE_PARKING, SUMMIT.KOCIERZ_HOTEL_PARKING, SUMMIT.KOCIERZ_COURT_PARKING, SUMMIT.KOCIERZ_FORECOURT, SUMMIT.KOCIERZ_POOL_DECK,
  SUMMIT.KOCIERZ_TENNIS, SUMMIT.ZAR_PLAZA, SUMMIT.ZAR_TERRACE,
];

/** Where to ask for solids so the query covers the square. */
function solidProbes(minX: number, minZ: number, size: number): Array<[number, number]> {
  // The streamed query returns the 3×3 chunks (800 m) around its point: from the centre that
  // covers any square up to 800 m across
  return [[minX + size / 2, minZ + size / 2]];
}

/**
 * Everything the road layers of the masks draw, bucketed once on a 200 m grid so a window or a
 * cell only touches what lies near it (the map has thousands of roads, junctions and trail
 * segments; scanning them all per window was most of its cost on a phone).
 *   stroke: a polyline of width `w` (+ the layer's extra; `walk` more for main-road sidewalks;
 *           `half`: the trails take half the extra);
 *   fill: a junction polygon (stroked with the layer's extra too).
 */
interface MaskItem {
  pts: Pts;
  w: number;
  walk: number;
  fill: boolean;
  half: boolean;
}
const ITEM_CELL = 200;
let itemGrid: Map<number, MaskItem[]> | null = null;
const itemKey = (gx: number, gz: number) => gx * 65536 + gz;
function maskItemGrid(): Map<number, MaskItem[]> {
  if (itemGrid) return itemGrid;
  const grid = new Map<number, MaskItem[]>();
  const add = (it: MaskItem) => {
    const [minX, maxX, minZ, maxZ] = bboxOf(it.pts);
    const pad = it.w + 20;
    for (let gz = Math.floor((minZ - pad) / ITEM_CELL); gz <= Math.floor((maxZ + pad) / ITEM_CELL); gz++) {
      for (let gx = Math.floor((minX - pad) / ITEM_CELL); gx <= Math.floor((maxX + pad) / ITEM_CELL); gx++) {
        const k = itemKey(gx, gz);
        let list = grid.get(k);
        if (!list) grid.set(k, (list = []));
        list.push(it);
      }
    }
  };
  for (const poly of OSM_POLYLINES) add({ pts: poly.points, w: poly.width, walk: poly.isMain ? 2.4 : 0, fill: false, half: false });
  if (OSM_POLYLINES.length === 0) for (const r of ROADS) add({ pts: [[r.x1, r.z1], [r.x2, r.z2]], w: r.width, walk: 0, fill: false, half: false });
  // Streamed roads of the basin and the corridor: the network the chunks draw, the lake-basin
  // loop / local roads (simplified polylines, hence the extra metre each side) and the
  // Przegibek road itself
  const basin = basinRoadNetwork();
  for (const r of basin.roads) add({ pts: r.points, w: r.width, walk: 0, fill: false, half: false });
  for (const list of [RADAR_LOOP_ROADS, RADAR_LOCAL_ROADS]) for (const r of list) add({ pts: r.points, w: r.width + 2, walk: 0, fill: false, half: false });
  // The route as one item per piece, so a window only strokes the pieces near it
  for (let i = 0; i < PRZEGIBEK_ROUTE.length - 1; i += 8) add({ pts: PRZEGIBEK_ROUTE.slice(i, i + 9), w: 9, walk: 0, fill: false, half: false });
  // The paved turnarounds at the ends of the other corridors (their roads are in the network above)
  for (const s of SUMMITS) if (s.id !== 'przegibek') add({ pts: [[s.x - 0.01, s.z], [s.x + 0.01, s.z]], w: s.radius * 2, walk: 0, fill: false, half: false });
  // Junction polygons: their kerb fillets reach past both roads' edges
  for (const nodes of [coreRoadNetwork().layout.nodes, basin.layout.nodes]) {
    for (const node of nodes) if (node.boundary.length >= 3) add({ pts: node.boundary, w: 0, walk: 0, fill: true, half: false });
  }
  // Railway ballast bed
  for (const rail of OSM_RAILWAYS) add({ pts: rail.points, w: 5.4, walk: 0, fill: false, half: false });
  // MTB trails: the ridden line, its berms and fill slopes
  forEachTrailSegment((ax, az, bx, bz, clear) => add({ pts: [[ax, az], [bx, bz]], w: clear * 2, walk: 0, fill: false, half: true }));
  itemGrid = grid;
  return grid;
}

function maskItemsNear(r: MaskRect, pad: number): MaskItem[] {
  const grid = maskItemGrid();
  const seen = new Set<MaskItem>();
  const out: MaskItem[] = [];
  for (let gz = Math.floor((r.minZ - pad) / ITEM_CELL); gz <= Math.floor((r.minZ + r.size + pad) / ITEM_CELL); gz++) {
    for (let gx = Math.floor((r.minX - pad) / ITEM_CELL); gx <= Math.floor((r.minX + r.size + pad) / ITEM_CELL); gx++) {
      for (const it of grid.get(itemKey(gx, gz)) ?? []) {
        if (seen.has(it) || !polyTouches(it.pts, r, it.w + pad)) continue;
        seen.add(it);
        out.push(it);
      }
    }
  }
  return out;
}

/**
 * Rasterises the masks of `rect` in slices (a job on the StreamScheduler): canvas strokes in a
 * few steps, then the land cover a band of rows at a time. Fills `out.masks` when done.
 */
function* rasteriseMasks(rect: MaskRect, src: MaskSources, out: { masks: VegetationMasks | null }): Generator<unknown, void, unknown> {
  const res = Math.round(rect.size * rect.ppm);
  const canvas = document.createElement('canvas');
  canvas.width = res;
  canvas.height = res;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, res, res);
  ctx.globalCompositeOperation = 'lighter';
  ctx.setTransform(rect.ppm, 0, 0, rect.ppm, -rect.minX * rect.ppm, -rect.minZ * rect.ppm);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const touches = (pts: ReadonlyArray<readonly [number, number] | readonly number[]>, pad: number) => polyTouches(pts, rect, pad);
  const stroke = (pts: ReadonlyArray<readonly [number, number] | readonly number[]>) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
    ctx.stroke();
  };
  const fillPoly = (pts: ReadonlyArray<readonly [number, number] | readonly number[]>, line: number) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
    ctx.closePath();
    ctx.fill();
    if (line > 0) {
      ctx.lineWidth = line;
      ctx.stroke();
    }
  };

  // Both lakes + their sand strip (blue): the exact polygons the terrain and minimap use
  ctx.fillStyle = 'rgb(0,0,255)';
  ctx.strokeStyle = 'rgb(0,0,255)';
  if (LAKE_POLYGON.length >= 3) {
    if (touches(LAKE_POLYGON, SAND_WIDTH)) fillPoly(LAKE_POLYGON, SAND_WIDTH * 2);
  } else {
    ctx.beginPath();
    ctx.moveTo(HALF + 50, -HALF - 50);
    for (let z = -HALF - 50; z <= HALF + 50; z += 4) ctx.lineTo(getShoreXAtZ(z) - SAND_WIDTH, z);
    ctx.lineTo(HALF + 50, HALF + 50);
    ctx.closePath();
    ctx.fill();
  }
  if (LOWER_LAKE_POLYGON.length >= 3 && touches(LOWER_LAKE_POLYGON, SAND_WIDTH)) fillPoly(LOWER_LAKE_POLYGON, SAND_WIDTH * 2);
  // The reservoir on Żar with its paved inner slope and crest
  if (UPPER_RESERVOIR_POLYGON.length >= 3 && touches(UPPER_RESERVOIR_POLYGON, 12)) fillPoly(UPPER_RESERVOIR_POLYGON, 24);
  // Rivers & pebble banks: no grass or bushes inside Żylica, Kalonka, Soła
  for (const river of BASIN_RIVERS) {
    if (river.points.length < 2 || !touches(river.points, river.width * 2 + 10)) continue;
    ctx.lineWidth = river.width * 1.35 + 4;
    stroke(river.points);
  }
  yield;

  const items = maskItemsNear(rect, 24);
  function* drawRoads(style: string, extra: number, includeSidewalk = false): Generator<unknown, void, unknown> {
    ctx.strokeStyle = style;
    ctx.fillStyle = style;
    let n = 0;
    for (const it of items) {
      if (it.fill) {
        ctx.lineWidth = extra;
        fillPoly(it.pts, extra);
      } else {
        ctx.lineWidth = it.half ? it.w + extra * 0.5 : it.w + extra + (includeSidewalk ? it.walk : 0);
        stroke(it.pts);
      }
      if (++n % 40 === 0) yield;
    }
  }
  const solids: ColliderBox[] = [];
  if (src.solids) {
    // Buildings of the streamed chunks (and whatever else is solid and big enough to be one)
    const seen = new Set<ColliderBox>();
    for (const [x, z] of solidProbes(rect.minX, rect.minZ, rect.size)) {
      for (const b of src.solids(x, z)) {
        if (seen.has(b) || b.label === 'Drzewo' || (b.maxX - b.minX) * (b.maxZ - b.minZ) < 8) continue;
        if (b.maxX < rect.minX - 8 || b.minX > rect.minX + rect.size + 8 || b.maxZ < rect.minZ - 8 || b.minZ > rect.minZ + rect.size + 8) continue;
        seen.add(b);
        solids.push(b);
      }
    }
  }
  const drawBuildings = (style: string, pad: number) => {
    ctx.fillStyle = style;
    for (const b of OSM_BUILDINGS) {
      const r = Math.hypot(b.w, b.d) / 2 + pad;
      if (b.x + r < rect.minX || b.x - r > rect.minX + rect.size || b.z + r < rect.minZ || b.z - r > rect.minZ + rect.size) continue;
      ctx.save();
      ctx.translate(b.x, b.z);
      // Footprint local x runs along (cos rot, sin rot) in (x, z) (houses use rotation.y = −rot)
      ctx.rotate(b.rot);
      ctx.fillRect(-b.w / 2 - pad, -b.d / 2 - pad, b.w + pad * 2, b.d + pad * 2);
      ctx.restore();
    }
    for (const b of solids) ctx.fillRect(b.minX - pad, b.minZ - pad, b.maxX - b.minX + pad * 2, b.maxZ - b.minZ + pad * 2);
  };

  // Near zone (red): where garden shrubs & hedges like to grow
  yield* drawRoads('rgb(255,0,0)', 16);
  yield;
  drawBuildings('rgb(255,0,0)', 7);
  // Hard exclusions (green): roads with shoulders & main-road sidewalks, building footprints + 1 m, Dino & OSP paved plac
  yield;
  yield* drawRoads('rgb(0,255,0)', ROAD_SHOULDER * 2, true);
  yield;
  drawBuildings('rgb(0,255,0)', 1);
  ctx.fillStyle = 'rgb(0,255,0)';
  ctx.strokeStyle = 'rgb(0,255,0)';
  if (touches(DINO_OSP_PLAZA.polygon, 4)) fillPoly(DINO_OSP_PLAZA.polygon, 2);
  // Keep tall meadow grass & bushes off the mowed football pitch
  if (touches(FOOTBALL_PITCH.polygon, 4)) fillPoly(FOOTBALL_PITCH.polygon, 2);
  if (touches(TAVERN_FOOTPRINT, 2)) fillPoly(TAVERN_FOOTPRINT, 1);
  if (touches(TAVERN_PATH, 2)) fillPoly(TAVERN_PATH, 0.5);
  for (const lawn of SCHOOL_MOWN) if (touches(lawn, 2)) fillPoly(lawn, 1.5);
  // The wał of Zarzecze: mown grass, slabs and a paved path (drawn by EmbankmentBuilder.ts)
  if (EMBANKMENT_FOOTPRINT.length >= 3 && touches(EMBANKMENT_FOOTPRINT, 6)) fillPoly(EMBANKMENT_FOOTPRINT, 6);
  for (const area of SUMMIT_AREAS) if (touches(area, 2)) fillPoly(area, 2);
  for (const line of [SUMMIT.FUNICULAR_LINE, SUMMIT.FUNICULAR_LOOP]) {
    if (!touches(line, 6)) continue;
    ctx.lineWidth = SUMMIT.FUNICULAR_STRIP_HALF * 2;
    stroke(line);
  }
  const exclusion = ctx.getImageData(0, 0, res, res).data;
  yield;

  // Land cover: the core's LiDAR map inside Zarzecze, the map-wide one everywhere else, eased
  // together along the core's edge. The map-wide one is coarse (12.5 m), so it is read on a
  // 4 px lattice and interpolated.
  const combined = new Uint8Array(res * res * 4);
  const L = 4;
  const lw = Math.floor(res / L) + 2;
  const lcF = new Float32Array(lw * lw);
  const lcW = new Float32Array(lw * lw);
  const lcB = new Float32Array(lw * lw);
  for (let r = 0; r < lw; r++) {
    for (let c = 0; c < lw; c++) {
      const lc = sampleBasinLandcover(rect.minX + (c * L) / rect.ppm, rect.minZ + (r * L) / rect.ppm);
      lcF[r * lw + c] = lc.field;
      lcW[r * lw + c] = lc.wood;
      lcB[r * lw + c] = lc.built;
    }
    if (r % 24 === 23) yield;
  }
  const coreScale = CORE_LC_RES / TERRAIN_SIZE;
  const damHit =
    rect.minX < DAM_BOX.maxX && rect.minX + rect.size > DAM_BOX.minX && rect.minZ < DAM_BOX.maxZ && rect.minZ + rect.size > DAM_BOX.minZ;
  for (let row = 0; row < res; row++) {
    const z = rect.minZ + (row + 0.5) / rect.ppm;
    const gr = row / L;
    const r0 = gr | 0;
    const tz = gr - r0;
    for (let col = 0; col < res; col++) {
      const x = rect.minX + (col + 0.5) / rect.ppm;
      const i = (row * res + col) * 4;
      const gc = col / L;
      const c0 = gc | 0;
      const tx = gc - c0;
      const k = r0 * lw + c0;
      const w00 = (1 - tx) * (1 - tz);
      const w10 = tx * (1 - tz);
      const w01 = (1 - tx) * tz;
      const w11 = tx * tz;
      let field = lcF[k] * w00 + lcF[k + 1] * w10 + lcF[k + lw] * w01 + lcF[k + lw + 1] * w11;
      let wood = lcW[k] * w00 + lcW[k + 1] * w10 + lcW[k + lw] * w01 + lcW[k + lw + 1] * w11;
      let built = lcB[k] * w00 + lcB[k + 1] * w10 + lcB[k + lw] * w01 + lcB[k + lw + 1] * w11;
      const edge = Math.min(x + HALF, HALF - x, z + HALF, HALF - z);
      if (edge > 0) {
        const ci = (Math.min(CORE_LC_RES - 1, Math.floor((z + HALF) * coreScale)) * CORE_LC_RES + Math.min(CORE_LC_RES - 1, Math.floor((x + HALF) * coreScale))) * 4;
        const t = Math.min(1, edge / CORE_LC_BLEND);
        const w = t * t * (3 - 2 * t);
        field += (src.coreLc[ci] / 255 - field) * w;
        wood += (src.coreLc[ci + 1] / 255 - wood) * w;
        built += (src.coreLc[ci + 2] / 255 - built) * w;
      }
      let blocked = exclusion[i + 1] > 110 || exclusion[i + 2] > 110;
      // Zapora w Tresnej: its paved and rip-rap faces and the spillway chute
      if (!blocked && damHit && isOnDamStructure(x, z)) blocked = true;
      combined[i] = blocked ? 0 : 255;
      combined[i + 1] = wood * 255;
      combined[i + 2] = built * 255;
      combined[i + 3] = field * 255;
    }
    if (row % 8 === 7) yield;
  }
  out.masks = { ...rect, res, combined, exclusion };
}

function maskIndex(m: VegetationMasks, x: number, z: number): number {
  const col = Math.floor((x - m.minX) * m.ppm);
  const row = Math.floor((z - m.minZ) * m.ppm);
  if (col < 0 || row < 0 || col >= m.res || row >= m.res) return -1;
  return (row * m.res + col) * 4;
}

// ---------------------------------------------------------------------------
// Grass tufts (GPU-wrapped around the camera)
// ---------------------------------------------------------------------------

interface GrassLayer {
  cell: number;
  radius: number;
  fadeStart: number;
  salt: number;
}

// Two draws share the terrain mask. Crossed cutouts carry dense fine
// blades, with true geometry for seed heads and flowering stems nearby.
// The mobile rings lead the camera to avoid spending vertices behind it.
const GRASS_AHEAD = QUALITY.name === 'mobile' ? 0.4 : 0;
const GRASS_LAYERS: Array<GrassLayer & { plants: boolean }> = QUALITY.name === 'mobile'
  ? [
      { cell: 0.72, radius: 13, fadeStart: 8, salt: 17.0, plants: true },
      { cell: 1.52, radius: 34, fadeStart: 22, salt: 113.0, plants: false },
    ]
  : [
      { cell: 0.48, radius: 22, fadeStart: 14, salt: 17.0, plants: true },
      { cell: 0.9, radius: 52, fadeStart: 36, salt: 113.0, plants: true },
      { cell: 1.85, radius: 92, fadeStart: 66, salt: 271.0, plants: false },
    ];
interface TuftParts { blades: number; stalks: number; flowers: number }
/** Blades of one grass tuft, and the seed stalks and flowers of one plant set. */
const TUFT_PARTS: TuftParts = QUALITY.name === 'mobile' ? { blades: 3, stalks: 0, flowers: 0 } : { blades: 4, stalks: 0, flowers: 0 };
const PLANT_PARTS: TuftParts = QUALITY.name === 'mobile' ? { blades: 0, stalks: 1, flowers: 1 } : { blades: 0, stalks: 1, flowers: 2 };
/** Reed clumps (bushes and reeds are built per cell, not drawn per frame: unchanged). */
const REED_BLADES = QUALITY.name === 'mobile' ? 6 : 9;

// One mipmapped mask per meadow. The grey channel shades blades within
// the clump. A second channel is unnecessary because the tips are cut out.
function grassSpray(): THREE.CanvasTexture {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 256;
  const ctx = tile.getContext('2d')!;
  const random = mulberry32(8473);
  for (let i = 0; i < 49; i++) {
    const x = 15 + random() * 226;
    const spread = (x - 128) / 110;
    const tip = THREE.MathUtils.clamp(x + 27 * spread + 47 * (random() - 0.5), 2, 254);
    const y = 13 + random() * 168 + 69 * spread * spread;
    const w = 0.9 + random() * 2.0;
    const curve = x + (random() - 0.5) * 29;
    const light = 178 + Math.floor(random() * 77);
    ctx.fillStyle = `rgb(${light},${light},${light})`;
    ctx.beginPath();
    ctx.moveTo(x-w, 256);
    ctx.quadraticCurveTo(curve-w, y + 34, tip, y);
    ctx.quadraticCurveTo(curve+w, y + 28, x+w, 256);
    ctx.fill();
  }
  const map = new THREE.CanvasTexture(tile);
  map.name = 'meadow-spray';
  return map;
}

function buildTuftGeometry(parts: TuftParts): THREE.InstancedBufferGeometry {
  const pos: number[] = [];
  const kind: number[] = [];
  const uv: number[] = [];
  const rnd = mulberry32(4242);
  const indices: number[] = [];
  for (let i = 0; i < parts.blades; i++) {
    const a = i * Math.PI / parts.blades + rnd() * 0.2;
    const x = Math.cos(a), z = Math.sin(a);
    const v = kind.length;
    const width = 0.36 + rnd() * 0.18;
    const height = 0.55 + rnd() * 0.54;
    const bend = (i % 2 ? -1 : 1) * (0.09 + 0.09 * rnd());
    for (const t of [0, 1]) {
      for (const side of [-1, 1]) {
        const d = side * width * (0.72 + 0.28 * t);
        pos.push(x*d - z*bend*t, height*t, z*d + x*bend*t);
        uv.push((side+1)/2, t);
        kind.push(0);
      }
    }
    indices.push(v,v+1,v+2, v+1,v+3,v+2);
  }
  const firstPlant = kind.length;

  // 2 tall slender meadow seed-head stalks (shown on taller tussocks)
  for (let s = 0; s < parts.stalks; s++) {
    const a = rnd() * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const px = -sa;
    const pz = ca;
    const r0 = 0.03 + rnd() * 0.04;
    const sh = 1.15 + rnd() * 0.22;
    const lean = 0.14 + rnd() * 0.1;
    const sw = 0.014;
    // Stalk triangle
    pos.push(ca * r0 - px * sw, 0, sa * r0 - pz * sw);
    pos.push(ca * r0 + px * sw, 0, sa * r0 + pz * sw);
    pos.push(ca * (r0 + lean), sh, sa * (r0 + lean));
    kind.push(2, 2, 2);
    // Seed plume diamond at the top of the stalk
    const tx = ca * (r0 + lean);
    const tz = sa * (r0 + lean);
    const pw = 0.036;
    const ph = 0.14;
    pos.push(tx - px * pw, sh - ph * 0.5, tz - pz * pw);
    pos.push(tx + px * pw, sh - ph * 0.5, tz + pz * pw);
    pos.push(tx + ca * 0.04, sh + ph * 0.65, tz + sa * 0.04);
    kind.push(2, 2, 2);
  }

  // 3 staggered 3D cupped wildflower blossoms on slender stems (shown in flowering drifts)
  const flowerSpecs: Array<[number, number, number, number]> = [
    [0.04, 0.02, 0.86, 0.056],
    [-0.08, 0.06, 0.72, 0.046],
    [0.05, -0.08, 0.64, 0.042],
  ];
  for (const [fx, fz, fy, fr] of flowerSpecs.slice(0, parts.flowers)) {
    // Thin stem
    pos.push(fx * 0.4 - 0.01, 0, fz * 0.4);
    pos.push(fx * 0.4 + 0.01, 0, fz * 0.4);
    pos.push(fx, fy, fz);
    kind.push(0, 0, 0);

    // 3 cupped petal triangles around the blossom centre (reads as a real flower from all angles)
    const petals = 3;
    for (let p = 0; p < petals; p++) {
      const pa = (p / petals) * Math.PI * 2 + fx * 11.0;
      const c0 = Math.cos(pa - 0.52);
      const s0 = Math.sin(pa - 0.52);
      const c1 = Math.cos(pa + 0.52);
      const s1 = Math.sin(pa + 0.52);
      pos.push(fx, fy - 0.015, fz);
      pos.push(fx + c0 * fr, fy + 0.024, fz + s0 * fr);
      pos.push(fx + c1 * fr, fy + 0.024, fz + s1 * fr);
      kind.push(1, 1, 1);
    }
  }

  const geo = new THREE.InstancedBufferGeometry();
  if (indices.length) {
    for (let i = firstPlant; i < kind.length; i++) indices.push(i);
    geo.setIndex(indices);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const normals = new Float32Array(pos.length);
  for (let i = 0; i < normals.length; i += 3) normals[i + 1] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (uv.length) geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  return geo;
}

const GRASS_VERTEX_HEAD = /* glsl */ `
attribute vec4 aGrid;   // base x, base z, cell size, wrap period
attribute vec3 aLayer;  // fade start, radius, salt
attribute float aKind;  // 0 blade, 1 flower blossom, 2 seed stalk
uniform vec2 uCam;
uniform vec2 uWind;
uniform float uTime;
uniform vec2 uGrassAhead; // view direction on the ground * share of the ring radius
uniform sampler2D uHeight;
uniform sampler2D uMask;
uniform sampler2D uContact;
uniform vec3 uContactWindow;
uniform vec3 uWin;
uniform vec3 uMeadowBase;
uniform vec3 uMeadowTipA;
uniform vec3 uMeadowTipB;
uniform vec3 uMeadowDryTip;
uniform vec3 uWoodBase;
uniform vec3 uWoodTip;
uniform vec3 uFieldBase;
uniform vec3 uFieldTip;
uniform vec3 uFlowerA;
uniform vec3 uFlowerB;
uniform vec3 uFlowerC;
uniform vec3 uFlowerD;
uniform float uSnow;
varying vec3 vGrassColor;

vec4 vvHash42(vec2 p) {
  vec4 p4 = fract(vec4(p.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
  p4 += dot(p4, p4.wzxy + 33.33);
  return fract((p4.xxyz + p4.yzzw) * p4.zywx);
}

float vvHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vvNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = vvHash21(i);
  float b = vvHash21(i + vec2(1.0, 0.0));
  float c = vvHash21(i + vec2(0.0, 1.0));
  float d = vvHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Same 5 m lattice + triangle split as the terrain meshes (THREE.PlaneGeometry diagonal): the
// core's and every streamed high-detail tile's vertices sit on multiples of 5 m. uHeight holds
// that lattice over the window (uWin.xy = its north-west corner, uWin.z = its size in m).
float vvTerrainHeight(vec2 p) {
  vec2 g = clamp((p - uWin.xy) / ${LATTICE.toFixed(1)},
                 vec2(0.0), vec2(uWin.z / ${LATTICE.toFixed(1)} - 0.001));
  ivec2 i = ivec2(floor(g));
  vec2 f = g - vec2(i);
  float hA = texelFetch(uHeight, i, 0).r;
  float hD = texelFetch(uHeight, i + ivec2(1, 0), 0).r;
  float hB = texelFetch(uHeight, i + ivec2(0, 1), 0).r;
  if (f.x + f.y <= 1.0) return hA + (hD - hA) * f.x + (hB - hA) * f.y;
  float hC = texelFetch(uHeight, i + ivec2(1, 1), 0).r;
  return hC + (hB - hC) * (1.0 - f.x) + (hD - hC) * (1.0 - f.y);
}
`;

const GRASS_BEGIN_VERTEX = /* glsl */ `
vec3 transformed = vec3(0.0);
vGrassColor = vec3(0.0);
{
  float cell = aGrid.z;
  float period = aGrid.w;
  vec2 centre = uCam + uGrassAhead * aLayer.y;
  vec2 wrapped = aGrid.xy + period * floor((centre - aGrid.xy) / period + 0.5);
  vec2 cellId = floor(wrapped / cell + 0.5);
  vec4 h = vvHash42(cellId + aLayer.z);
  vec4 h2 = vvHash42(cellId * 1.37 + aLayer.z + 71.0);
  vec2 wp = (cellId + (h.xy - 0.5) * 0.94) * cell;
  float dist = distance(wp, centre);
  float fade = 1.0 - smoothstep(aLayer.x, aLayer.y, dist);

  vec2 uv = (wp - uWin.xy) / uWin.z;
  vec4 m = textureLod(uMask, uv, 0.0);
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  float wood = m.g;
  float built = m.b;
  float isField = step(h2.x * 0.6 + 0.2, m.a);

  float density = mix(mix(0.96, 0.62, built), 0.44, wood);
  density = mix(density, 0.9, isField);
  float keep = step(0.5, m.r) * step(h.z, density) * inside * step(0.02, fade);

  // Keep the decorative tufts off worn paths, short on lawns. Same
  // world-space sample and window falloff as the terrain fragment shader.
  vec2 yardUV = (wp - uContactWindow.xy) * uContactWindow.z;
  float edge = max(abs(yardUV.x), abs(yardUV.y));
  if (keep > 0.5 && uContactWindow.z > 0.0 && edge < 0.5) {
    vec4 yard = textureLod(uContact, yardUV + 0.5, 0.0) * (1.0 - smoothstep(0.31, 0.5, edge));
    fade *= (1.0 - smoothstep(0.04, 0.4, max(yard.g, yard.a))) * (1.0 - 0.64 * yard.b);
  }
  if (keep > 0.5 && fade > 0.02) {
    // World-space organic meadow patches (tall lush tussocks vs shorter turf vs dry golden patches)
    float macro = vvNoise2(wp * 0.045);
    float clump = vvNoise2(wp * 0.22 + 19.3);
    float flowerPatch = smoothstep(0.42, 0.78, vvNoise2(wp * 0.11 + 53.7));
    float flowerSpecies = vvNoise2(wp * 0.065 + 107.1);
    float heightK = mix(mix(1.0, 0.65, built), 0.82, wood);
    heightK = mix(heightK, 0.78, isField);
    float patchH = 0.36 + 1.05 * clump + 0.31 * macro;
    float scale = (0.72 + 0.55 * h.w) * fade;
    float H = (1.0 - 0.78 * uSnow) * 0.47 * heightK * patchH * scale;
    float W = (0.79 + 0.32 * h2.y) * scale * mix(1.0, 0.72, isField);

    float ang = h2.z * 6.2831853;
    float ca = cos(ang);
    float sa = sin(ang);
    vec3 lp = position;

    float isFlowerKind = step(0.5, aKind) * step(aKind, 1.5);
    float isSeedKind = step(1.5, aKind);

    // Wildflowers cluster naturally in meadow drifts
    float flowerChance = (1.0 - isField) * (1.0 - wood) * (1.0 - built * 0.65) * (0.04 + 0.34 * flowerPatch);
    float showFlower = step(h2.w, flowerChance);
    // Tall seed-head stalks appear on taller meadow tussocks
    float seedChance = (1.0 - isField) * (1.0 - wood) * (1.0 - built * 0.7) * smoothstep(0.45, 0.85, clump) * 0.48;
    float showSeed = step(h.z, seedChance);

    float partVis = mix(1.0, showFlower, isFlowerKind);
    partVis = mix(partVis, showSeed, isSeedKind);
    lp *= partVis;

    vec2 xz = vec2(ca * lp.x - sa * lp.z, sa * lp.x + ca * lp.z) * W;
    float y = lp.y * H;
    float hf = clamp(lp.y, 0.0, 1.2);

    // A coherent gust travels with the wind, leaving every root fixed.
    float gust = 0.72 + 0.28 * sin(dot(wp, uWind) * 0.31 - uTime * 2.45 + h.y);
    xz += uWind * (0.018 * gust * hf * hf * scale * (1.0 - uSnow));
    float ground = vvTerrainHeight(wp);
    transformed = vec3(wp.x + xz.x, ground - 0.04 + y, wp.y + xz.y);

    // Rich vertical gradient: shaded root AO -> vibrant sunlit meadow tips
    vec3 meadowTip = mix(uMeadowTipA, uMeadowTipB, clamp(macro * 0.75 + h.x * 0.35, 0.0, 1.0));
    meadowTip = mix(meadowTip, uMeadowDryTip, smoothstep(0.62, 0.92, macro) * 0.55);
    vec3 base = mix(uMeadowBase, uWoodBase, wood);
    vec3 tip = mix(meadowTip, uWoodTip, wood);
    base = mix(base, uFieldBase, isField);
    tip = mix(tip, mix(uFieldTip, uFieldBase, h.y * 0.45), isField);

    float ao = 0.58 + 0.42 * smoothstep(0.0, 0.65, hf);
    vec3 col = mix(base, tip, smoothstep(0.05, 0.98, hf)) * ao * (0.85 + 0.3 * h2.y);
    col += vec3(0.07, 0.085, 0.015) * 0.5 * hf * hf * (1.0 - wood * 0.6);

    // Golden-tan seed stalks
    vec3 seedCol = mix(tip * 0.95, uFieldTip * 1.08, smoothstep(0.55, 1.05, hf));
    col = mix(col, seedCol, isSeedKind);

    // Clustered wildflower palette: daisies, buttercups/dandelions, meadow clover, rare field poppies
    float fSel = fract(flowerSpecies * 1.65 + h.y * 0.32);
    vec3 flower = fSel < 0.36 ? uFlowerA : (fSel < 0.70 ? uFlowerB : (fSel < 0.91 ? uFlowerC : uFlowerD));
    flower *= 0.88 + 0.24 * h2.y;
    vGrassColor = mix(mix(col, flower, isFlowerKind), vec3(0.66, 0.75, 0.85), uSnow * (0.5 + 0.46 * clump));
  }
}
`;

function createGrass(win: { uHeight: { value: THREE.Texture }; uMask: { value: THREE.Texture }; uWin: { value: THREE.Vector3 } }, uniforms: GrassUniforms): THREE.Group {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const shaderUniforms = { ...uniforms, ...win, ...shadeUniforms, uSnow: snowCover };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shaderUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GRASS_VERTEX_HEAD}`)
      .replace('#include <begin_vertex>', GRASS_BEGIN_VERTEX);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGrassColor;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vGrassColor;')
      .replace('#include <normal_fragment_begin>', NORMAL_NO_FLIP);
  };
  mat.customProgramCacheKey = () => 'vv-grass-tufts';

  // Blade tufts in every ring, meadow plants (stalks, flowers) only in the rings marked `plants`.
  // Both share the material and the per-cell hash, so a plant set grows out of its tuft.
  const group = new THREE.Group();
  group.name = 'vegetation-grass';
  const parts: Array<[string, TuftParts, typeof GRASS_LAYERS]> = [
    ['vegetation-grass-blades', TUFT_PARTS, GRASS_LAYERS],
    ['vegetation-grass-plants', PLANT_PARTS, GRASS_LAYERS.filter((L) => L.plants)],
  ];
  for (const [name, tuft, layers] of parts) {
    const geo = buildTuftGeometry(tuft);
    const grid: number[] = [];
    const layer: number[] = [];
    for (const L of layers) {
      const n = Math.ceil((2 * (L.radius + L.cell)) / L.cell);
      const period = n * L.cell;
      for (let iz = 0; iz < n; iz++) {
        for (let ix = 0; ix < n; ix++) {
          grid.push((ix - n / 2) * L.cell, (iz - n / 2) * L.cell, L.cell, period);
          layer.push(L.fadeStart, L.radius, L.salt);
        }
      }
    }
    geo.setAttribute('aGrid', new THREE.InstancedBufferAttribute(new Float32Array(grid), 4));
    geo.setAttribute('aLayer', new THREE.InstancedBufferAttribute(new Float32Array(layer), 3));
    geo.instanceCount = grid.length / 4;
    // Separate material so stems and petals stay fully opaque.
    const material = tuft.blades ? mat.clone() : mat;
    if (tuft.blades) {
      material.map = grassSpray();
      material.alphaTest = 0.39;
      material.onBeforeCompile = (shader, renderer) => {
        mat.onBeforeCompile(shader, renderer);
        // Keep the coverage in alpha. Sampling black transparent texels at
        // coarse mip levels would otherwise turn blades into dark stubble.
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
          vec4 spray = texture2D(map, vMapUv);
          diffuseColor.a *= spray.a;
          diffuseColor.rgb *= mix(1.0, spray.r, spray.a * spray.a);
        `);
      };
      material.customProgramCacheKey = () => 'vv-meadow-spray';
    }
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.name = name;
    group.add(mesh);
  }
  return group;
}

interface GrassUniforms {
  [name: string]: { value: unknown };
  uCam: { value: THREE.Vector2 };
  uGrassAhead: { value: THREE.Vector2 };
  uWind: { value: THREE.Vector2 };
  uTime: { value: number };
}

function srgb(hex: number): THREE.Color {
  return new THREE.Color(hex);
}

// ---------------------------------------------------------------------------
// Bushes
// ---------------------------------------------------------------------------

function buildBushGeometry(): THREE.BufferGeometry {
  const blobs: Array<[number, number, number, number, number]> = [
    // x, y, z, radius, y-squash
    [-0.055, 0.53, 0.025, 0.55, 0.99],
    [0.36, 0.34, 0.14, 0.4, 0.8],
    [-0.32, 0.32, -0.18, 0.42, 0.8],
    [0.05, 0.3, -0.38, 0.34, 0.85],
  ];
  const parts: THREE.BufferGeometry[] = [];
  blobs.forEach(([x, y, z, r, sq], i) => {
    const g = i % 2 === 0 ? new THREE.IcosahedronGeometry(r, 0) : new THREE.DodecahedronGeometry(r, 0);
    g.scale(1, sq, 1);
    g.rotateY(i * 1.3);
    g.translate(x, y, z);
    // Break up the rounded silhouette above the roots. Shared corners
    // get the same displacement on all faces of each non-indexed lobe.
    const p = g.attributes.position;
    for (let j = 0; j < p.count; j++) {
      const h = p.getY(j);
      const growth = THREE.MathUtils.smoothstep(h, 0.12, 0.7);
      p.setY(j, h + growth * 0.085 * Math.sin(13 * p.getX(j) + 7 * p.getZ(j)));
    }
    g.computeVertexNormals();
    softenCrown(g, x, y, z);
    parts.push(g);
  });
  const geo = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());

  // Cool shade under the bush, yellow-green new growth at the tips.
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const t = THREE.MathUtils.clamp(pos.getY(i) / 0.95, 0, 1);
    colors[i * 3] = 0.36 + 0.98 * t;
    colors[i * 3 + 1] = 0.48 + 0.63 * t;
    colors[i * 3 + 2] = 0.7 + 0.12 * t;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** Real (LiDAR) core trees bucketed by vegetation cell, for the undergrowth around them. */
const treesByCell = new Map<string, Array<[number, number]>>();
for (const [tx, tz] of REAL_TREES) {
  const key = `${Math.floor(tx / VEG_CELL)}_${Math.floor(tz / VEG_CELL)}`;
  let list = treesByCell.get(key);
  if (!list) treesByCell.set(key, (list = []));
  list.push([tx, tz]);
}

/** One cell's bushes, hedges and undergrowth, by the same rules everywhere on the map. */
function* buildBushCell(
  cx: number,
  cz: number,
  masks: VegetationMasks,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  out: { mesh: THREE.InstancedMesh | null }
): Generator<unknown, void, unknown> {
  const rnd = mulberry32(90210 + (cx + 4096) * 7919 + (cz + 4096) * 104729);
  const x0 = cx * VEG_CELL;
  const z0 = cz * VEG_CELL;
  const xs: number[] = [];
  const zs: number[] = [];
  const ss: number[] = [];
  const kinds: number[] = []; // 0 meadow/garden, 1 woodland
  const { combined, exclusion } = masks;

  const woodAt = (x: number, z: number): number => {
    const i = maskIndex(masks, x, z);
    return i < 0 ? 0 : combined[i + 1] / 255;
  };
  const clearAt = (x: number, z: number, r: number): boolean => {
    const probe = (px: number, pz: number) => {
      const i = maskIndex(masks, px, pz);
      return i >= 0 && combined[i] > 127 && combined[i + 3] < 128;
    };
    return probe(x, z) && probe(x + r, z) && probe(x - r, z) && probe(x, z + r) && probe(x, z - r);
  };
  const tryPlace = (x: number, z: number, size: number, kind: number): void => {
    if (xs.length >= BUSHES_PER_CELL) return;
    if (x < x0 || x >= x0 + VEG_CELL || z < z0 || z >= z0 + VEG_CELL) return;
    if (!clearAt(x, z, size * 0.5)) return;
    xs.push(x);
    zs.push(z);
    ss.push(size);
    kinds.push(kind);
  };

  // Undergrowth around a share of the real (LiDAR-measured) trees
  for (const [tx, tz] of treesByCell.get(`${cx}_${cz}`) ?? []) {
    if (rnd() > 0.32) continue;
    const a = rnd() * Math.PI * 2;
    const d = 2 + rnd() * 3;
    tryPlace(tx + Math.cos(a) * d, tz + Math.sin(a) * d, 0.8 + rnd() * 1.2, woodAt(tx, tz) > 0.5 ? 1 : 0);
  }
  yield;

  // Land-cover-driven scatter: hedges along roads and gardens, the edges of woods, undergrowth
  for (let n = 0; n < BUSH_ATTEMPTS && xs.length < BUSHES_PER_CELL; n++) {
    if (n % 600 === 599) yield;
    const x = x0 + rnd() * VEG_CELL;
    const z = z0 + rnd() * VEG_CELL;
    const i = maskIndex(masks, x, z);
    if (i < 0 || combined[i] < 128 || combined[i + 3] > 127) continue;
    const wood = combined[i + 1] / 255;
    const built = combined[i + 2] / 255;
    const near = exclusion[i] > 127;
    const e = 7;
    const w1 = woodAt(x + e, z);
    const w2 = woodAt(x - e, z);
    const w3 = woodAt(x, z + e);
    const w4 = woodAt(x, z - e);
    const edge = wood > 0.5 ? Math.min(w1, w2, w3, w4) < 0.5 : Math.max(w1, w2, w3, w4) > 0.5;
    let p: number;
    if (edge) p = 0.4;
    else if (wood > 0.5) p = 0.1;
    else if (near && built > 0.35) p = 0.022;
    else if (near) p = 0.012;
    else p = 0.0035;
    if (rnd() > p) continue;
    const size = edge || wood > 0.5 ? 1.0 + rnd() * 1.2 : 0.8 + rnd() * 0.9;
    tryPlace(x, z, size, wood > 0.5 || edge ? 1 : 0);
  }
  yield;

  const count = xs.length;
  if (count === 0) return;
  const tones = [srgb(0x3e6b2f), srgb(0x4b7a33), srgb(0x5b8a3b), srgb(0x6a8f3e)];
  const woodTones = [srgb(0x2f5a2a), srgb(0x3a6630), srgb(0x456f31)];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  for (let k = 0; k < count; k++) {
    if (k % 24 === 23) yield;
    const size = ss[k];
    p.set(xs[k], getTerrainHeight(xs[k], zs[k]) - 0.12 * size, zs[k]);
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    s.set(size * (0.9 + rnd() * 0.3), size * (0.75 + rnd() * 0.3), size * (0.9 + rnd() * 0.3));
    m.compose(p, q, s);
    const palette = kinds[k] === 1 ? woodTones : tones;
    c.copy(palette[Math.floor(rnd() * palette.length)]);
    c.offsetHSL((rnd() - 0.5) * 0.03, 0, (rnd() - 0.5) * 0.05);
    mesh.setMatrixAt(k, m);
    mesh.setColorAt(k, c);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.castShadow = QUALITY.name === 'desktop';
  mesh.receiveShadow = true;
  mesh.name = `vegetation-bushes-${cx}_${cz}`;
  out.mesh = mesh;
}

// ---------------------------------------------------------------------------
// Reeds
// ---------------------------------------------------------------------------

function buildReedGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const rnd = mulberry32(777);
  const base = srgb(0x4a6a32);
  const tip = srgb(0xa9ad63);
  const head = srgb(0x5a3b22);
  const pushV = (x: number, y: number, z: number, c: THREE.Color) => {
    pos.push(x, y, z);
    col.push(c.r, c.g, c.b);
  };
  const tmp = new THREE.Color();
  const blades = REED_BLADES;
  for (let i = 0; i < blades; i++) {
    const a = rnd() * Math.PI * 2;
    const r = rnd() * 0.35;
    const bx = Math.cos(a) * r;
    const bz = Math.sin(a) * r;
    const la = rnd() * Math.PI * 2;
    const lean = 0.05 + rnd() * 0.25;
    const h = 0.7 + rnd() * 0.3;
    const hw = 0.025 + rnd() * 0.015;
    const wa = rnd() * Math.PI;
    const wx = Math.cos(wa) * hw;
    const wz = Math.sin(wa) * hw;
    tmp.copy(tip).lerp(base, rnd() * 0.3);
    pushV(bx - wx, 0, bz - wz, base);
    pushV(bx + wx, 0, bz + wz, base);
    pushV(bx + Math.cos(la) * lean, h, bz + Math.sin(la) * lean, tmp);
    // Cattail head on some stems: a slim 3-sided spindle just below the tip
    if (i % 3 === 0) {
      const t0 = 0.72;
      const t1 = 0.86;
      const cx0 = bx + Math.cos(la) * lean * t0;
      const cz0 = bz + Math.sin(la) * lean * t0;
      const cx1 = bx + Math.cos(la) * lean * t1;
      const cz1 = bz + Math.sin(la) * lean * t1;
      const rr = 0.035;
      for (let k = 0; k < 3; k++) {
        const a0 = (k / 3) * Math.PI * 2;
        const a1 = ((k + 1) / 3) * Math.PI * 2;
        const p0 = [Math.cos(a0) * rr, Math.sin(a0) * rr];
        const p1 = [Math.cos(a1) * rr, Math.sin(a1) * rr];
        pushV(cx0 + p0[0], h * t0, cz0 + p0[1], head);
        pushV(cx0 + p1[0], h * t0, cz0 + p1[1], head);
        pushV(cx1 + p1[0], h * t1, cz1 + p1[1], head);
        pushV(cx0 + p0[0], h * t0, cz0 + p0[1], head);
        pushV(cx1 + p1[0], h * t1, cz1 + p1[1], head);
        pushV(cx1 + p0[0], h * t1, cz1 + p0[1], head);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const normals = new Float32Array(pos.length);
  for (let i = 0; i < normals.length; i += 3) normals[i + 1] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geo;
}

function createReedMaterial(uniforms: GrassUniforms): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.9,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWind = uniforms.uWind;
    shader.uniforms.uTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uWind;\nuniform float uTime;')
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
        vec4 mvPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        {
          float hf = clamp(transformed.y, 0.0, 1.0);
          float windLen = length(uWind);
          vec2 wdir = windLen > 0.01 ? uWind / windLen : vec2(0.8, 0.6);
          float gust = sin(dot(mvPosition.xz, wdir) * 0.25 - uTime * (1.2 + windLen * 0.1)) * 0.5 + 0.5;
          float amp = clamp(0.06 + windLen * 0.035, 0.06, 0.7);
          vec2 bend = wdir * amp * (0.4 + 0.6 * gust);
          bend += vec2(sin(uTime * 1.7 + mvPosition.x), cos(uTime * 1.3 + mvPosition.z)) * 0.04;
          mvPosition.xz += bend * hf * hf;
        }
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;
        `
      );
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', NORMAL_NO_FLIP);
  };
  mat.customProgramCacheKey = () => 'vv-reeds';
  return mat;
}

/** Where ul. Plażowa comes closest to the water there is a bathing beach: kept open. */
const BEACH = (() => {
  let beachX = Number.NaN;
  let beachZ = Number.NaN;
  let gap = Infinity;
  for (const poly of OSM_POLYLINES) {
    if (!poly.name.includes('Plażowa')) continue;
    for (const [x, z] of poly.points) {
      const g = Math.abs(getShoreXAtZ(z) - x);
      if (g < gap) {
        gap = g;
        beachX = getShoreXAtZ(z);
        beachZ = z;
      }
    }
  }
  return { x: beachX, z: beachZ };
})();

/**
 * Signed distance to the nearest lake shore (positive = water): Jezioro Żywieckie anywhere along
 * its shore, and Jezioro Międzybrodzkie below the dam.
 */
function shoreDistance(x: number, z: number): number {
  return Math.max(signedLakeDistance(x, z), signedLowerLakeDistance(x, z));
}

/** One cell's reed stands along the water's edge, by the same rules on every shore of both lakes. */
function* buildReedCell(
  cx: number,
  cz: number,
  masks: VegetationMasks,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  out: { mesh: THREE.InstancedMesh | null }
): Generator<unknown, void, unknown> {
  const rnd = mulberry32(31337 + (cx + 4096) * 6271 + (cz + 4096) * 92821);
  const x0 = cx * VEG_CELL;
  const z0 = cz * VEG_CELL;
  // Quick reject: no shore within the cell
  let near = false;
  for (let iz = 0; iz <= 6 && !near; iz++) {
    for (let ix = 0; ix <= 6 && !near; ix++) {
      if (Math.abs(shoreDistance(x0 + (ix * VEG_CELL) / 6, z0 + (iz * VEG_CELL) / 6)) < VEG_CELL / 6 + 10) near = true;
    }
  }
  if (!near) return;
  const xs: number[] = [];
  const zs: number[] = [];
  for (let n = 0; n < REED_ATTEMPTS; n++) {
    if (n % 1500 === 1499) yield;
    const x = x0 + rnd() * VEG_CELL;
    const z = z0 + rnd() * VEG_CELL;
    const d = shoreDistance(x, z);
    if (d < -5 || d > 4) continue;
    if (rnd() > REED_KEEP) continue;
    // Patchy stands rather than a uniform fringe
    const patch = Math.sin((x + z) * 0.045) + Math.sin((z - 0.6 * x) * 0.11 + 1.7) * 0.6;
    if (patch < -0.25) continue;
    if (Math.abs(z - HALNY_PIER.z) < HALNY_PIER.halfWidth + 9 && x > HALNY_PIER.xStart - 60 && x < HALNY_PIER.xEnd + 20) continue;
    if (Number.isFinite(BEACH.z) && Math.abs(z - BEACH.z) < 35 && Math.abs(x - BEACH.x) < 60) continue;
    if (isOnDamStructure(x, z)) continue;
    const i = maskIndex(masks, x, z);
    if (i < 0) continue;
    // Not on roads / buildings or right next to them (promenades, marina)
    if (masks.exclusion[i + 1] > 60) continue;
    const ground = getTerrainHeight(x, z);
    const level = signedLowerLakeDistance(x, z) > signedLakeDistance(x, z) ? LOWER_LAKE_LEVEL : 0;
    if (ground < level - 0.9) continue;
    xs.push(x);
    zs.push(z);
  }
  const count = xs.length;
  if (count === 0) return;
  yield;
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();
  for (let k = 0; k < count; k++) {
    if (k % 40 === 39) yield;
    const h = 1.4 + rnd() * 1.0;
    const w = 0.8 + rnd() * 0.7;
    p.set(xs[k], getTerrainHeight(xs[k], zs[k]) - 0.05, zs[k]);
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    s.set(w, h, w);
    m.compose(p, q, s);
    mesh.setMatrixAt(k, m);
    c.setRGB(1, 1, 1).offsetHSL((rnd() - 0.5) * 0.04, 0, (rnd() - 0.5) * 0.12);
    mesh.setColorAt(k, c);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.name = `vegetation-reeds-${cx}_${cz}`;
  out.mesh = mesh;
}

// ---------------------------------------------------------------------------

export class Vegetation {
  public readonly group = new THREE.Group();
  /** The grass window has been built at least once. */
  public ready = false;

  private readonly uniforms: GrassUniforms = {
    uCam: { value: new THREE.Vector2() },
    uGrassAhead: { value: new THREE.Vector2() },
    uWind: { value: new THREE.Vector2() },
    uTime: { value: 0 },
    uMeadowBase: { value: srgb(0x283c1b) },
    uMeadowTipA: { value: srgb(0x729049) },
    uMeadowTipB: { value: srgb(0xb6b95d) },
    uMeadowDryTip: { value: srgb(0xd2b976) },
    uWoodBase: { value: srgb(0x24461e) },
    uWoodTip: { value: srgb(0x557d34) },
    uFieldBase: { value: srgb(0x8a7844) },
    uFieldTip: { value: srgb(0xd4be78) },
    uFlowerA: { value: srgb(0xfaf7ec) },
    uFlowerB: { value: srgb(0xf5c82e) },
    uFlowerC: { value: srgb(0xb388d9) },
    uFlowerD: { value: srgb(0xe04a38) },
  };
  private readonly win = {
    uHeight: { value: emptyTexture(THREE.RedFormat, THREE.FloatType) as THREE.Texture },
    uMask: { value: emptyTexture(THREE.RGBAFormat, THREE.UnsignedByteType) as THREE.Texture },
    uWin: { value: new THREE.Vector3(0, 0, 1) },
  };
  private readonly grass: THREE.Group;
  private readonly bushGeo = buildBushGeometry();
  private readonly bushMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.9,
    metalness: 0,
    map: foliageMap(),
    alphaTest: 0.48,
  });
  private readonly reedGeo = buildReedGeometry();
  private readonly reedMat: THREE.MeshStandardMaterial;

  private src: MaskSources | null = null;
  private solids: SolidsSource | null = null;
  /** Centre of the window the grass uses now, and of the one being built. */
  private winX = Number.NaN;
  private winZ = Number.NaN;
  private winSolids = -1;
  private pendingX = Number.NaN;
  private pendingZ = Number.NaN;
  private readonly cells = new Map<string, { cx: number; cz: number; meshes: THREE.InstancedMesh[]; solids: number; built: boolean }>();
  private lastSolidsCheck = 0;
  private solidsCursor = 0;

  constructor(scene: THREE.Scene, private readonly scheduler: StreamScheduler | null = null) {
    this.group.name = 'vegetation';
    applyDistanceFade(this.bushMat, { ...LOD_DISTANCES.bush, key: 'bush' });
    dustWithSnow(this.bushMat);
    scene.add(this.group);
    this.reedMat = createReedMaterial(this.uniforms);
    applyDistanceFade(this.reedMat, { ...LOD_DISTANCES.reed, key: 'reed' });
    this.grass = createGrass(this.win, this.uniforms);
    this.grass.visible = false;
    this.group.add(this.grass);

    // Stand-ins, hidden, so the boot's shader prewarm compiles the bush and reed programs
    // before the first cell is built (a phone stalls on a program built mid-ride)
    const prewarm = new THREE.Group();
    prewarm.name = 'vegetation-prewarm';
    const tiny = new THREE.BoxGeometry(0.01, 0.01, 0.01);
    for (const mat of [this.bushMat, this.reedMat]) {
      for (const shadows of [true, false]) {
        const mesh = new THREE.InstancedMesh(tiny, mat, 1);
        mesh.setColorAt(0, new THREE.Color(1, 1, 1));
        mesh.castShadow = shadows && mat === this.bushMat;
        mesh.receiveShadow = shadows;
        prewarm.add(mesh);
      }
    }
    prewarm.visible = false;
    this.group.add(prewarm);

    // Registered with the shared loading manager so the loading screen waits for the land cover
    const manager = THREE.DefaultLoadingManager;
    manager.itemStart(LANDCOVER_URL);
    const img = new Image();
    const done = (coreLc: Uint8ClampedArray) => {
      maskItemGrid(); // the road index, once, behind the loading screen
      void loadBasinLandcover().then(() => {
        this.src = { coreLc, solids: this.solids };
        manager.itemEnd(LANDCOVER_URL);
      });
    };
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = CORE_LC_RES;
      canvas.height = CORE_LC_RES;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0, CORE_LC_RES, CORE_LC_RES);
      done(ctx.getImageData(0, 0, CORE_LC_RES, CORE_LC_RES).data);
    };
    img.onerror = () => {
      console.warn(`Vegetation: could not load ${LANDCOVER_URL}`);
      done(new Uint8ClampedArray(CORE_LC_RES * CORE_LC_RES * 4));
    };
    img.src = LANDCOVER_URL;
  }

  /**
   * Where the masks find the streamed chunks' buildings (and anything else big and solid):
   * the world's collider query (main.ts). Without it only the core's footprints are known.
   */
  public setSolidsSource(fn: SolidsSource): void {
    this.solids = fn;
    if (this.src) this.src.solids = fn;
  }

  /** Grass window, bush and reed cells built and queued (debug read-out). */
  public get stats(): { window: [number, number] | null; cells: number; bushes: number; reeds: number } {
    let bushes = 0;
    let reeds = 0;
    for (const c of this.cells.values()) {
      for (const m of c.meshes) {
        if (m.name.startsWith('vegetation-bushes')) bushes += m.count;
        else reeds += m.count;
      }
    }
    return { window: Number.isFinite(this.winX) ? [this.winX, this.winZ] : null, cells: this.cells.size, bushes, reeds };
  }

  /** `focus`: where to plan the grass window and the cells instead of the camera (a jump's destination while it holds). */
  update(_dt: number, elapsed: number, camera: THREE.Camera, wind: THREE.Vector2, focus: { x: number; z: number } | null = null): void {
    const cameraPos = camera.position;
    this.uniforms.uCam.value.set(cameraPos.x, cameraPos.z);
    if (GRASS_AHEAD > 0) {
      // Not normalised on purpose: a camera looking straight down gets the rings back around it
      const e = camera.matrixWorld.elements;
      this.uniforms.uGrassAhead.value.set(-e[8], -e[10]).multiplyScalar(GRASS_AHEAD);
    }
    this.uniforms.uWind.value.copy(wind);
    this.uniforms.uTime.value = elapsed;
    // Switched off (feature switch `grass`): nothing planned or built either
    if (!this.src || !this.group.visible) return;
    const at = focus ?? cameraPos;
    this.planWindow(at.x, at.z, elapsed);
    this.planCells(at.x, at.z, cameraPos.x, cameraPos.z);
    // Streamed buildings arrive after the masks were drawn: redraw what they now stand in
    if (elapsed - this.lastSolidsCheck > 2) {
      this.lastSolidsCheck = elapsed;
      this.recheckSolids();
    }
  }

  private solidsCount(minX: number, minZ: number, size: number): number {
    if (!this.solids) return 0;
    const seen = new Set<ColliderBox>();
    for (const [x, z] of solidProbes(minX, minZ, size)) {
      for (const b of this.solids(x, z)) {
        if (b.label === 'Drzewo' || (b.maxX - b.minX) * (b.maxZ - b.minZ) < 8) continue;
        if (b.maxX < minX || b.minX > minX + size || b.maxZ < minZ || b.minZ > minZ + size) continue;
        seen.add(b);
      }
    }
    return seen.size;
  }

  private recheckSolids(): void {
    if (Number.isFinite(this.winX) && !Number.isFinite(this.pendingX)) {
      const n = this.solidsCount(this.winX - GRASS_WIN / 2, this.winZ - GRASS_WIN / 2, GRASS_WIN);
      if (n !== this.winSolids) this.queueWindow(this.winX, this.winZ);
    }
    // One cell a check, round-robin
    const list = [...this.cells.entries()].filter(([, c]) => c.built);
    if (list.length === 0) return;
    const [key, cell] = list[this.solidsCursor++ % list.length];
    const n = this.solidsCount(cell.cx * VEG_CELL - CELL_MARGIN, cell.cz * VEG_CELL - CELL_MARGIN, VEG_CELL + 2 * CELL_MARGIN);
    if (n !== cell.solids) this.queueCell(key, cell.cx, cell.cz);
  }

  // ---- Grass window --------------------------------------------------------------------------

  private planWindow(x: number, z: number, _elapsed: number): void {
    const cx = Math.round(x / WIN_SNAP) * WIN_SNAP;
    const cz = Math.round(z / WIN_SNAP) * WIN_SNAP;
    const curOk = Number.isFinite(this.winX) && Math.max(Math.abs(x - this.winX), Math.abs(z - this.winZ)) < WIN_RECENTRE;
    const pendOk = Number.isFinite(this.pendingX) && Math.max(Math.abs(x - this.pendingX), Math.abs(z - this.pendingZ)) < WIN_RECENTRE;
    if (curOk || pendOk) {
      // Far outside the window (a jump): no grass until the new one is there
      if (!curOk) this.grass.visible = false;
      return;
    }
    if (Number.isFinite(this.winX) && Math.max(Math.abs(x - this.winX), Math.abs(z - this.winZ)) > GRASS_WIN / 2 - GRASS_REACH) {
      this.grass.visible = false;
    }
    this.queueWindow(cx, cz);
  }

  private queueWindow(cx: number, cz: number): void {
    const src = this.src!;
    this.scheduler?.cancel('vegetation:grass');
    this.pendingX = cx;
    this.pendingZ = cz;
    const rect: MaskRect = { minX: cx - GRASS_WIN / 2, minZ: cz - GRASS_WIN / 2, size: GRASS_WIN, ppm: GRASS_PPM };
    const self = this;
    const job = function* (): Generator<unknown, void, unknown> {
      const solids = self.solidsCount(rect.minX, rect.minZ, rect.size);
      const holder: { masks: VegetationMasks | null } = { masks: null };
      yield* rasteriseMasks(rect, src, holder);
      const m = holder.masks!;
      // Heights on the terrain meshes' 5 m lattice
      const n = GRASS_WIN / LATTICE + 1;
      const heights = new Float32Array(n * n);
      for (let iz = 0; iz < n; iz++) {
        for (let ix = 0; ix < n; ix++) heights[iz * n + ix] = getTerrainHeight(rect.minX + ix * LATTICE, rect.minZ + iz * LATTICE);
        yield;
      }
      const heightTex = new THREE.DataTexture(heights, n, n, THREE.RedFormat, THREE.FloatType);
      heightTex.minFilter = THREE.NearestFilter;
      heightTex.magFilter = THREE.NearestFilter;
      heightTex.generateMipmaps = false;
      heightTex.needsUpdate = true;
      const maskTex = new THREE.DataTexture(m.combined, m.res, m.res, THREE.RGBAFormat);
      maskTex.minFilter = THREE.LinearFilter;
      maskTex.magFilter = THREE.LinearFilter;
      maskTex.generateMipmaps = false;
      maskTex.needsUpdate = true;
      // Uploaded here, in the job (behind the veil after a jump), not in the first frame drawn with them
      warmTexture(heightTex);
      warmTexture(maskTex);
      self.win.uHeight.value.dispose();
      self.win.uMask.value.dispose();
      self.win.uHeight.value = heightTex;
      self.win.uMask.value = maskTex;
      self.win.uWin.value.set(rect.minX, rect.minZ, GRASS_WIN);
      self.winX = cx;
      self.winZ = cz;
      self.winSolids = solids;
      self.pendingX = Number.NaN;
      self.pendingZ = Number.NaN;
      self.grass.visible = true;
      self.ready = true;
    };
    this.run({
      id: 'vegetation:grass',
      kind: 'vegetation:grass',
      event: 'scenery',
      minX: rect.minX + GRASS_WIN / 2 - GRASS_REACH,
      minZ: rect.minZ + GRASS_WIN / 2 - GRASS_REACH,
      maxX: rect.minX + GRASS_WIN / 2 + GRASS_REACH,
      maxZ: rect.minZ + GRASS_WIN / 2 + GRASS_REACH,
      start: job,
      cancel: () => {
        // Only if no newer window has taken its place (a replacing add() cancels this one after
        // the new centre is set)
        if (this.pendingX === cx && this.pendingZ === cz) {
          this.pendingX = Number.NaN;
          this.pendingZ = Number.NaN;
        }
      },
    });
  }

  // ---- Bush & reed cells ---------------------------------------------------------------------

  private planCells(x: number, z: number, camX: number, camZ: number): void {
    const r = VEG_RADIUS;
    const c0 = Math.floor((x - r) / VEG_CELL);
    const c1 = Math.floor((x + r) / VEG_CELL);
    const r0 = Math.floor((z - r) / VEG_CELL);
    const r1 = Math.floor((z + r) / VEG_CELL);
    const distFrom = (cx: number, cz: number, px: number, pz: number) => {
      const dx = Math.max(cx * VEG_CELL - px, 0, px - (cx + 1) * VEG_CELL);
      const dz = Math.max(cz * VEG_CELL - pz, 0, pz - (cz + 1) * VEG_CELL);
      return Math.hypot(dx, dz);
    };
    const dist = (cx: number, cz: number) => distFrom(cx, cz, x, z);
    for (let cz = r0; cz <= r1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const key = `${cx}_${cz}`;
        if (this.cells.has(key) || dist(cx, cz) > r) continue;
        if (cx * VEG_CELL > TERRAIN_TILE_BOUNDS.maxX || (cx + 1) * VEG_CELL < TERRAIN_TILE_BOUNDS.minX) continue;
        if (cz * VEG_CELL > TERRAIN_TILE_BOUNDS.maxZ || (cz + 1) * VEG_CELL < TERRAIN_TILE_BOUNDS.minZ) continue;
        this.cells.set(key, { cx, cz, meshes: [], solids: -1, built: false });
        this.queueCell(key, cx, cz);
      }
    }
    const bushLim = LOD_DISTANCES.bush.end + 16;
    const reedLim = LOD_DISTANCES.reed.end + 16;
    for (const [key, cell] of this.cells) {
      if (dist(cell.cx, cell.cz) > r + VEG_DROP) {
        this.scheduler?.cancel(`vegetation:cell:${key}`);
        this.disposeCell(cell);
        this.cells.delete(key);
        continue;
      }
      const dCam = distFrom(cell.cx, cell.cz, camX, camZ);
      for (const m of cell.meshes) {
        m.visible = dCam < (m.material === this.reedMat ? reedLim : bushLim);
      }
    }
  }

  private disposeCell(cell: { meshes: THREE.InstancedMesh[] }): void {
    for (const m of cell.meshes) {
      unfreeze(m);
      this.group.remove(m);
      m.dispose();
    }
    cell.meshes = [];
  }

  private queueCell(key: string, cx: number, cz: number): void {
    const src = this.src!;
    const self = this;
    const rect: MaskRect = {
      minX: cx * VEG_CELL - CELL_MARGIN,
      minZ: cz * VEG_CELL - CELL_MARGIN,
      size: VEG_CELL + 2 * CELL_MARGIN,
      ppm: CELL_PPM,
    };
    const job = function* (): Generator<unknown, void, unknown> {
      const solids = self.solidsCount(rect.minX, rect.minZ, rect.size);
      const holder: { masks: VegetationMasks | null } = { masks: null };
      yield* rasteriseMasks(rect, src, holder);
      const bush: { mesh: THREE.InstancedMesh | null } = { mesh: null };
      yield* buildBushCell(cx, cz, holder.masks!, self.bushGeo, self.bushMat, bush);
      const reed: { mesh: THREE.InstancedMesh | null } = { mesh: null };
      yield* buildReedCell(cx, cz, holder.masks!, self.reedGeo, self.reedMat, reed);
      const cell = self.cells.get(key);
      if (!cell) {
        bush.mesh?.dispose();
        reed.mesh?.dispose();
        return;
      }
      self.disposeCell(cell);
      for (const m of [bush.mesh, reed.mesh]) {
        if (!m) continue;
        freezeStatic(m);
        self.group.add(m);
        cell.meshes.push(m);
      }
      cell.solids = solids;
      cell.built = true;
    };
    this.run({
      id: `vegetation:cell:${key}`,
      kind: 'vegetation:cell',
      event: 'scenery',
      minX: cx * VEG_CELL,
      minZ: cz * VEG_CELL,
      maxX: (cx + 1) * VEG_CELL,
      maxZ: (cz + 1) * VEG_CELL,
      // After the terrain and chunks at the same distance: bushes are the finishing touch
      bias: 60,
      start: job,
    });
  }

  private run(job: StreamJob): void {
    if (this.scheduler) {
      this.scheduler.add(job);
      return;
    }
    const it = job.start();
    while (!it.next().done) {
      // no scheduler: all at once
    }
  }
}

function emptyTexture(format: THREE.PixelFormat, type: THREE.TextureDataType): THREE.DataTexture {
  const data = type === THREE.FloatType ? new Float32Array(4) : new Uint8Array(16);
  const tex = new THREE.DataTexture(data, format === THREE.RedFormat ? 2 : 2, 2, format, type);
  tex.needsUpdate = true;
  return tex;
}
