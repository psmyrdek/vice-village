import { assetUrl } from '../assetUrl';
/**
 * Streets and roadside furniture for the whole map, one rule set for the Zarzecze core and every
 * streamed chunk (AGENTS.md rule 6: no "core" and "outside"):
 *   - kerbs and kostka pavements on the stretches streetPlan.json gives them (OSM sidewalk tags
 *     and mapped sidewalks, otherwise built-up main streets), with kerb returns at junctions and
 *     lowered kerbs at crossings (RoadBuilder.buildPavementSteps);
 *   - street lamps every 35–50 m on built-up streets (plus OSM street_lamp nodes), all of them
 *     light spots for the pooled PointLights (ZarzeczeWorld);
 *   - zebra crossings with D-6 signs (OSM highway=crossing), bus stops with shelters, benches and
 *     D-15 signs (highway=bus_stop), speed bumps (traffic_calming), town entry / exit signs where a
 *     road enters or leaves a place (name only), U-1a delineators along rural main roads, and
 *     guardrails on sharp bends and steep drops beside a road.
 *
 * Data: scripts/fetch-basin-furniture.mjs writes streetPlan.json (per road), coreFurniture.json
 * and public/chunks/f_{cx}_{cz}.json (point furniture per chunk). Everything is batched: one mesh
 * or InstancedMesh per material and owner, never one draw call per object.
 *
 * Lifetime: a build is made in slices (a generator) and goes live in one step: its raised strips
 * (pavements) for every mover, its colliders (lamp poles, sign posts, shelters), its guardrails
 * (BRIDGE_BARRIERS, oriented, for car, bikes and walker), its crossings, bus stops, speed bumps and
 * lamp spots. A streamed chunk's build is released with the chunk (releaseFurniture()).
 */
import * as THREE from 'three';
import { LOD_DISTANCES, applyDistanceFade } from './DistanceLod';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BRIDGE_BARRIERS,
  BridgeBarrierSegment,
  ColliderBox,
  OSM_POLYLINES,
  ROAD_SURFACE_LIFT,
  getBridgeDeckHeight,
  getTerrainHeight,
  getTerrainNormal,
  getTrailSurface,
  isPointInLake,
  liftFromStrips,
  signedLakeDistance,
  unregisterRaisedStrips,
} from './mapData';
import {
  BUS_STOP_SEATS,
  BenchSeat,
  GeoAccumulator,
  PEDESTRIAN_CROSSINGS,
  PavementOptions,
  PavementResult,
  PedestrianCrossing,
  RaisedStripArgs,
  SpeedBump,
  buildPavementSteps,
  createDelineatorTexture,
  createRoadSignTexture,
  createSpeedBumpTexture,
  pavementMaterials,
  pavementMeshes,
  registerRaisedStrips,
  runAll,
} from './RoadBuilder';
import { type NetworkRoad, RoadLayout, basinRoadNetwork, coreRoadNetwork, roadEdgeOffset, roadShapeKey } from './roadNetwork';
import { clearanceAt } from './roadClearance';
import { summitPadY } from './corridors';
import { type RoadAreas, asphaltTest, meshDraped, roadAreas } from './roadSurface';
import { tagFeature } from '../debug/features';
import { type BreakableRegistration, breakableProps } from './BreakableProps';
import streetPlan from './streetPlan.json';
import coreFurniture from './coreFurniture.json';

// ------------------------------------------------------------------------------------------
// Data
// ------------------------------------------------------------------------------------------

type Interval = [number, number];
interface PlanEntry {
  /** OSM highway class. */
  h: string;
  /** Pavement intervals (m along the OSM polyline) on side -1 and side +1. */
  p: [Interval[], Interval[]];
  /** Lamp intervals and the side the lamps stand on. */
  l: Array<[number, number, number]>;
  /** Delineator intervals (rural stretches of main roads). */
  d: Interval[];
}
const PLAN = streetPlan as unknown as Record<string, PlanEntry>;

interface FurnitureFile {
  crossings: Array<{ k: string; s: number; x: number; z: number }>;
  busStops: Array<{ k: string; s: number; side: number; name: string; shelter: number }>;
  lamps: Array<{ k: string; s: number; side: number }>;
  bumps: Array<{ k: string; s: number; kind: string }>;
  townSigns: Array<{ k: string; s: number; name: string; kind: string; dir: number }>;
  /** Houses another owner builds near this owner's roads: [x, z, w, d, rot] (footprint frame). */
  houses: Array<[number, number, number, number, number]>;
}
const EMPTY_FILE: FurnitureFile = { crossings: [], busStops: [], lamps: [], bumps: [], townSigns: [], houses: [] };
const chunkFiles = new Map<string, FurnitureFile>();

/** Downloads chunk `key`'s furniture sidecar (WorldStreamer waits for it with the chunk file). */
export function loadChunkFurniture(key: string): Promise<void> {
  if (chunkFiles.has(key)) return Promise.resolve();
  return fetch(assetUrl(`chunks/f_${key}.json`))
    .then((res) => (res.ok ? (res.json() as Promise<FurnitureFile>) : EMPTY_FILE))
    .catch(() => EMPTY_FILE)
    .then((f) => {
      chunkFiles.set(key, { ...EMPTY_FILE, ...f });
    });
}

// ------------------------------------------------------------------------------------------
// Public registries (what other systems read: WP-C villagers / traffic, the lamp pool)
// ------------------------------------------------------------------------------------------

/** A bus stop that exists right now: where people wait, which way they look, where they sit. */
export interface BusStop {
  /** Stop pole / shelter centre (world), on the side of the road the bus stops on. */
  x: number;
  z: number;
  /** Unit direction the buses at this stop travel. */
  ux: number;
  uz: number;
  /** Heading a waiting person faces (towards the road), as BenchSeat.heading. */
  heading: number;
  name: string;
  shelter: boolean;
  /** Places on the shelter's bench (empty without a shelter). */
  seats: BenchSeat[];
  owner: string;
}

/** Every street-lamp light spot of the core and the loaded chunks (the head of each lamp). */
const lampSpots: THREE.Vector3[] = [];
const LAMP_CELL = 64;
const lampGrid = new Map<string, THREE.Vector3[]>();
const busStops: BusStop[] = [];
let lampRevision = 0;

function indexLamps(): void {
  lampGrid.clear();
  for (const p of lampSpots) {
    const k = `${Math.floor(p.x / LAMP_CELL)},${Math.floor(p.z / LAMP_CELL)}`;
    const l = lampGrid.get(k);
    if (l) l.push(p);
    else lampGrid.set(k, [p]);
  }
  lampRevision++;
}

/** All street-lamp light spots that exist now (core + loaded chunks). Do not mutate. */
export function getLampSpots(): readonly THREE.Vector3[] {
  return lampSpots;
}

/** Changes whenever lamps come or go (a chunk loads or unloads). */
export function getLampRevision(): number {
  return lampRevision;
}

/** Extinguishes a single knocked-down street lamp from the light pool. */
export function removeLampSpot(spot: THREE.Vector3): void {
  const idx = lampSpots.indexOf(spot);
  if (idx >= 0) {
    lampSpots.splice(idx, 1);
    indexLamps();
  }
}

/** Street-lamp light spots within `r` m of (x, z), into `out` (cleared first). */
export function getLampSpotsNear(x: number, z: number, r: number, out: THREE.Vector3[] = []): THREE.Vector3[] {
  out.length = 0;
  const c0x = Math.floor((x - r) / LAMP_CELL);
  const c1x = Math.floor((x + r) / LAMP_CELL);
  const c0z = Math.floor((z - r) / LAMP_CELL);
  const c1z = Math.floor((z + r) / LAMP_CELL);
  const r2 = r * r;
  for (let cx = c0x; cx <= c1x; cx++) {
    for (let cz = c0z; cz <= c1z; cz++) {
      const l = lampGrid.get(`${cx},${cz}`);
      if (!l) continue;
      for (const p of l) if ((p.x - x) ** 2 + (p.z - z) ** 2 <= r2) out.push(p);
    }
  }
  return out;
}

/** Every bus stop that exists now (core + loaded chunks). Do not mutate. */
export function getBusStops(): readonly BusStop[] {
  return busStops;
}

/** Speed bumps the movers hop over: ZarzeczeWorld hands its list in once (bindSpeedBumps). */
let speedBumpSink: SpeedBump[] | null = null;
export function bindSpeedBumps(list: SpeedBump[]): void {
  speedBumpSink = list;
}

// ------------------------------------------------------------------------------------------
// Shared materials and geometry (one set for the whole map; prewarmed through standIns())
// ------------------------------------------------------------------------------------------

/**
 * Templates (non-indexed, in local coordinates) and the few materials all furniture shares. A
 * build bakes its items into a handful of world-space meshes (FurnitureBatch): every lamp, post,
 * shelter, guardrail and sign frame of a chunk is one mesh and one shadow caster.
 */
interface Kit {
  /** Lamp poles and arms, sign poles and backs, shelters, guardrails, town-sign frames: vertex colours. */
  body: THREE.MeshStandardMaterial;
  /** Sign faces (D-6, D-15) and U-1a delineators: one atlas. */
  faces: THREE.MeshStandardMaterial;
  bulb: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  paint: THREE.MeshStandardMaterial;
  bump: THREE.MeshStandardMaterial;
  townSignStandIn: THREE.MeshStandardMaterial;
  lamp: THREE.BufferGeometry;
  lampBulb: THREE.BufferGeometry;
  signBody: THREE.BufferGeometry;
  faceD6: THREE.BufferGeometry;
  faceD15: THREE.BufferGeometry;
  deliRed: THREE.BufferGeometry;
  deliWhite: THREE.BufferGeometry;
  shelterBody: THREE.BufferGeometry;
  shelterGlass: THREE.BufferGeometry;
  townBody: THREE.BufferGeometry;
  bumpGeo: THREE.BufferGeometry;
}
let kit: Kit | null = null;

const SHELTER_W = 4.2; // along the road
const SHELTER_D = 1.65; // across
const SHELTER_H = 2.45;
const LAMP_H = 7.4;
const LAMP_ARM = 1.5;

function boxAt(w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

/** Non-indexed copy with one colour on every vertex (uv dropped): a body-batch template part. */
function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  g.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** Non-indexed copy with its uv squeezed into the atlas cell [u0, v0]..[u1, v1]: a face-batch part. */
function inCell(geo: THREE.BufferGeometry, u0: number, v0: number, u1: number, v1: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  return g;
}

const METAL = 0x5b6573;
const GALVANISED = 0xaab3bd;
const SIGN_BACK = 0x64748b;

function getKit(): Kit {
  if (kit) return kit;
  // Face atlas, 512 x 512: D-6 | D-15 on top, the two delineator posts below
  const atlas = document.createElement('canvas');
  atlas.width = 512;
  atlas.height = 512;
  const actx = atlas.getContext('2d')!;
  actx.fillStyle = '#f1f5f9';
  actx.fillRect(0, 0, 512, 512);
  const draw = (tex: THREE.CanvasTexture, x: number, y: number, w: number, h: number) => {
    actx.drawImage(tex.image as HTMLCanvasElement, x, y, w, h);
    tex.dispose();
  };
  draw(createRoadSignTexture('D6'), 0, 0, 256, 256);
  draw(createRoadSignTexture('D15'), 256, 0, 256, 256);
  draw(createDelineatorTexture('#ef4444'), 0, 256, 64, 256);
  draw(createDelineatorTexture('#f8fafc'), 64, 256, 64, 256);
  const atlasTex = new THREE.CanvasTexture(atlas);
  atlasTex.colorSpace = THREE.SRGBColorSpace;
  atlasTex.anisotropy = 4;
  // Canvas y runs down, uv v up: the top half of the canvas is v 0.5..1
  const cell = (x: number, y: number, w: number, h: number): [number, number, number, number] => [x / 512, 1 - (y + h) / 512, (x + w) / 512, 1 - y / 512];

  // Lamp: tapered steel pole, a bracket arm reaching over the road (+Z), an LED head
  const pole = new THREE.CylinderGeometry(0.075, 0.12, LAMP_H, 8).translate(0, LAMP_H / 2 - 0.2, 0);
  const lamp = mergeGeometries([
    tint(pole, METAL),
    tint(boxAt(0.07, 0.07, LAMP_ARM, 0, LAMP_H - 0.35, LAMP_ARM / 2 - 0.05, -0.12), METAL),
    tint(boxAt(0.32, 0.1, 0.62, 0, LAMP_H - 0.2, LAMP_ARM + 0.05), METAL),
  ])!;
  const lampBulb = boxAt(0.24, 0.03, 0.46, 0, LAMP_H - 0.265, LAMP_ARM + 0.05);

  // Sign facing +Z: pole and board (body), its face just in front of the board
  const signBody = mergeGeometries([
    tint(new THREE.CylinderGeometry(0.035, 0.035, 2.8, 6).translate(0, 1.25, 0), METAL),
    tint(boxAt(0.62, 0.62, 0.04, 0, 2.36, 0.05), SIGN_BACK),
  ])!;
  const facePlane = new THREE.PlaneGeometry(0.62, 0.62).translate(0, 2.36, 0.071);
  const faceD6 = inCell(facePlane, ...cell(0, 0, 256, 256));
  const faceD15 = inCell(facePlane, ...cell(256, 0, 256, 256));
  const deliPost = boxAt(0.11, 0.92, 0.06, 0, 0.41, 0);
  const deliRed = inCell(deliPost, ...cell(0, 256, 64, 256));
  const deliWhite = inCell(deliPost, ...cell(64, 256, 64, 256));

  // Shelter, local +Z = towards the road, X along it, origin on the pad's top
  const hw = SHELTER_W / 2;
  const hd = SHELTER_D / 2;
  const frameParts: THREE.BufferGeometry[] = [];
  for (const px of [-hw, hw]) for (const pz of [-hd, hd]) frameParts.push(boxAt(0.08, SHELTER_H, 0.08, px, SHELTER_H / 2, pz));
  frameParts.push(boxAt(0.08, SHELTER_H, 0.08, 0, SHELTER_H / 2, -hd));
  frameParts.push(boxAt(SHELTER_W + 0.3, 0.1, SHELTER_D + 0.5, 0, SHELTER_H + 0.05, 0.08, 0.05));
  frameParts.push(boxAt(SHELTER_W + 0.2, 0.3, 0.06, 0, SHELTER_H - 0.1, hd + 0.3));
  for (const lx of [-1.3, 1.3]) frameParts.push(boxAt(0.07, 0.46, 0.07, lx, 0.23, -hd + 0.34));
  const shelterBody = mergeGeometries([
    ...frameParts.map((g) => tint(g, 0x263238)),
    tint(boxAt(SHELTER_W - 0.7, 0.07, 0.45, 0, 0.48, -hd + 0.34), 0x9a6234),
    tint(boxAt(SHELTER_W - 0.7, 0.34, 0.06, 0, 0.78, -hd + 0.12), 0x9a6234),
    // Concrete pad, reaching 1.2 m down so it meets the ground on a slope
    tint(boxAt(SHELTER_W + 0.7, 1.2, SHELTER_D + 0.7, 0, -0.6, 0), 0x9ca3af),
  ])!;
  const shelterGlass = mergeGeometries([
    new THREE.PlaneGeometry(SHELTER_W - 0.12, SHELTER_H - 0.4).translate(0, SHELTER_H / 2 + 0.05, -hd + 0.02),
    new THREE.PlaneGeometry(SHELTER_D - 0.12, SHELTER_H - 0.4).rotateY(Math.PI / 2).translate(-hw + 0.02, SHELTER_H / 2 + 0.05, 0),
    new THREE.PlaneGeometry(SHELTER_D - 0.12, SHELTER_H - 0.4).rotateY(Math.PI / 2).translate(hw - 0.02, SHELTER_H / 2 + 0.05, 0),
  ])!;

  const townPole = (x: number) => tint(new THREE.CylinderGeometry(0.06, 0.06, 3.2, 6).translate(x, 1.45, -0.08), GALVANISED);
  const townBody = mergeGeometries([tint(boxAt(3.6, 1.35, 0.1, 0, 2.75, -0.01), GALVANISED), townPole(-1.2), townPole(1.2)])!;

  // Speed bump: half-cylinder across the road, unit span along X (scaled per bump)
  const bumpGeo = new THREE.CylinderGeometry(0.48, 0.48, 1, 12, 1, false, Math.PI / 2, Math.PI);
  bumpGeo.rotateZ(Math.PI / 2);
  bumpGeo.scale(1, 0.24, 1);
  // Chunk groups dispose their own geometry on unload, never the kit's
  bumpGeo.userData.shared = true;
  lampBulb.userData.shared = true;
  shelterGlass.userData.shared = true;

  kit = {
    body: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.45, roughness: 0.5 }),
    faces: new THREE.MeshStandardMaterial({ map: atlasTex, roughness: 0.42, metalness: 0.05 }),
    bulb: new THREE.MeshStandardMaterial({ color: 0xfff7d6, emissive: 0xffd27d, emissiveIntensity: 0.1 }),
    glass: new THREE.MeshStandardMaterial({
      color: 0x93c5fd,
      transparent: true,
      opacity: 0.36,
      roughness: 0.12,
      metalness: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    paint: new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.65,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    bump: new THREE.MeshStandardMaterial({ map: createSpeedBumpTexture(), roughness: 0.78, metalness: 0.05 }),
    townSignStandIn: new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(document.createElement('canvas')), roughness: 0.4 }),
    lamp,
    lampBulb,
    signBody,
    faceD6,
    faceD15,
    deliRed,
    deliWhite,
    shelterBody,
    shelterGlass,
    townBody,
    bumpGeo,
  };
  applyDistanceFade(kit.body, { ...LOD_DISTANCES.furniture, key: 'furn-body', instanced: false });
  applyDistanceFade(kit.faces, { ...LOD_DISTANCES.furniture, key: 'furn-faces', instanced: false });
  applyDistanceFade(kit.bump, { ...LOD_DISTANCES.furniture, key: 'furn-bump', instanced: false });
  return kit;
}

/** World-space copies of templates, baked into one geometry (one draw call however many items). */
class FurnitureBatch {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly extra: number[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly nm = new THREE.Matrix3();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private static readonly UP = new THREE.Vector3(0, 1, 0);
  private static readonly ONE = new THREE.Vector3(1, 1, 1);
  constructor(private readonly kind: 'color' | 'uv') {}

  get isEmpty(): boolean {
    return this.pos.length === 0;
  }

  /** `t` at (x, y, z) turned `rot` about +Y. Returns the vertex slice in this batch. */
  add(t: THREE.BufferGeometry, x: number, y: number, z: number, rot: number): { vStart: number; vCount: number } {
    this.q.setFromAxisAngle(FurnitureBatch.UP, rot);
    this.m.compose(this.v.set(x, y, z), this.q, FurnitureBatch.ONE);
    this.nm.getNormalMatrix(this.m);
    const p = t.getAttribute('position');
    const n = t.getAttribute('normal');
    const e = t.getAttribute(this.kind === 'color' ? 'color' : 'uv');
    const vStart = this.pos.length / 3;
    const w = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      w.fromBufferAttribute(p, i).applyMatrix4(this.m);
      this.pos.push(w.x, w.y, w.z);
      w.fromBufferAttribute(n, i).applyMatrix3(this.nm).normalize();
      this.nor.push(w.x, w.y, w.z);
      if (this.kind === 'color') this.extra.push(e.getX(i), e.getY(i), e.getZ(i));
      else this.extra.push(e.getX(i), e.getY(i));
    }
    return { vStart, vCount: p.count };
  }

  /** Raw triangles already in world space (guardrail beams), one colour. */
  addTriangles(geo: THREE.BufferGeometry, hex: number): void {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const c = new THREE.Color(hex);
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      this.extra.push(c.r, c.g, c.b);
    }
    if (g !== geo) g.dispose();
  }

  toGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    if (this.kind === 'color') geo.setAttribute('color', new THREE.Float32BufferAttribute(this.extra, 3));
    else geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.extra, 2));
    geo.computeBoundingSphere();
    return geo;
  }
}

/** The lamp bulbs' glow material (ZarzeczeWorld raises its emissive at night). */
export function furnitureGlowMaterials(): THREE.MeshStandardMaterial[] {
  return [getKit().bulb];
}

/**
 * Hidden stand-ins for every material furniture uses, as the builds use them (plain or
 * instanced, with and without shadows): the boot's compile() builds their programs before the
 * first chunk streams in.
 */
export function furnitureStandIns(): THREE.Group {
  const k = getKit();
  const { kerb, paver, verge } = pavementMaterials();
  const g = new THREE.Group();
  g.name = 'street-furniture-prewarm';
  const tiny = new THREE.BoxGeometry(0.01, 0.01, 0.01);
  const tinyColored = tint(tiny, 0xffffff);
  const stand = (mesh: THREE.Mesh) => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
    const plain = mesh.clone();
    plain.castShadow = false;
    plain.receiveShadow = false;
    g.add(plain);
  };
  for (const m of [kerb, paver, k.paint, k.faces, k.townSignStandIn]) stand(new THREE.Mesh(tiny, m));
  stand(new THREE.Mesh(tinyColored, k.body));
  stand(new THREE.Mesh(tinyColored, verge));
  for (const m of [k.bulb, k.glass, k.bump]) stand(new THREE.InstancedMesh(tiny, m, 1));
  g.visible = false;
  return g;
}

// ------------------------------------------------------------------------------------------
// Roads a build works on
// ------------------------------------------------------------------------------------------

interface RoadSet {
  layout: RoadLayout;
  road: (pi: number) => NetworkRoad;
  width: (pi: number) => number;
  points: (pi: number) => Array<[number, number]>;
  index: Map<string, number>;
  plan: (pi: number) => PlanEntry | undefined;
  /** Side (-1 / +1, +1 = right of +u) facing the partner of a one-way carriageway pair, else 0:
   *  that side is the splitter island, no pavement. */
  innerSide: (pi: number) => number;
  /** The drawn asphalt of the network (the kerbs stand on its edge). */
  areas: () => RoadAreas;
}

interface RoadGeo {
  pts: Array<[number, number]>;
  cum: number[];
  len: number;
}
const geoCache = new WeakMap<RoadSet, Map<number, RoadGeo>>();
function roadGeo(set: RoadSet, pi: number): RoadGeo {
  let m = geoCache.get(set);
  if (!m) geoCache.set(set, (m = new Map()));
  let g = m.get(pi);
  if (!g) {
    const pts = set.points(pi);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    g = { pts, cum, len: cum[cum.length - 1] };
    m.set(pi, g);
  }
  return g;
}

/** Point on road `pi` at `s` m along its OSM polyline, and the unit direction there. */
function along(g: RoadGeo, s: number): { x: number; z: number; ux: number; uz: number } {
  let i = 0;
  while (i < g.pts.length - 2 && g.cum[i + 1] < s) i++;
  const l = g.cum[i + 1] - g.cum[i] || 1;
  const t = Math.max(0, Math.min(1, (s - g.cum[i]) / l));
  const [x1, z1] = g.pts[i];
  const [x2, z2] = g.pts[i + 1];
  return { x: x1 + (x2 - x1) * t, z: z1 + (z2 - z1) * t, ux: (x2 - x1) / l, uz: (z2 - z1) / l };
}

/** Turn (radians, signed: + towards side +1) of the road over ±`span` m around s. */
function turnAt(g: RoadGeo, s: number, span: number): number {
  const a = along(g, Math.max(0, s - span));
  const b = along(g, Math.min(g.len, s + span));
  return Math.atan2(a.ux * b.uz - a.uz * b.ux, a.ux * b.ux + a.uz * b.uz);
}

const inIntervals = (iv: Interval[] | undefined, s: number): boolean => !!iv && iv.some(([a, b]) => s >= a - 0.01 && s <= b + 0.01);

/** Right-hand traffic: the partner carriageway lies on the left of the direction of travel. */
function innerSideOf(road: NetworkRoad): number {
  if (!road.oneway || !road.flow) return 0;
  return road.flow === 1 ? -1 : 1;
}

let coreSet: RoadSet | null = null;
function coreRoads(): RoadSet {
  if (coreSet) return coreSet;
  const { layout } = coreRoadNetwork();
  const index = new Map<string, number>();
  OSM_POLYLINES.forEach((p, i) => index.set(roadShapeKey(p.points), i));
  coreSet = {
    layout,
    road: (pi) => coreRoadNetwork().roads[pi],
    width: (pi) => coreRoadNetwork().roads[pi].width,
    points: (pi) => OSM_POLYLINES[pi].points,
    index,
    plan: (pi) => PLAN[roadShapeKey(OSM_POLYLINES[pi].points)],
    innerSide: (pi) => innerSideOf(coreRoadNetwork().roads[pi]),
    // As RoadBuilder.buildOsmAsphaltRoads lays it out
    areas: () => roadAreas(layout, coreRoadNetwork().roads),
  };
  return coreSet;
}

let basinSet: RoadSet | null = null;
function basinRoads(): RoadSet {
  if (basinSet) return basinSet;
  const net = basinRoadNetwork();
  basinSet = {
    layout: net.layout,
    road: (pi) => net.roads[pi],
    width: (pi) => net.roads[pi].width,
    points: (pi) => net.roads[pi].points,
    index: net.byKey,
    plan: (pi) => PLAN[roadShapeKey(net.roads[pi].points)],
    innerSide: (pi) => innerSideOf(net.roads[pi]),
    // As WorldStreamer lays it out (bridges and roundabout rings are ribbons)
    areas: () => roadAreas(net.layout, net.roads, (pi) => net.bridge[pi] || !!net.roads[pi].ring),
  };
  return basinSet;
}

/** What the pavement builder lays along `own` roads of `set` (the build and the validator share it). */
function pavementOptions(set: RoadSet, own: Set<number>, crossings: readonly PedestrianCrossing[], roadLift: number): PavementOptions {
  // Neighbours at junctions: their runs decide whether this owner's kerb returns join a pavement
  const roads = new Set<number>(own);
  for (const node of set.layout.nodes) {
    if (node.kind !== 'junction' || !node.arms.some((a) => own.has(a.pi))) continue;
    for (const a of node.arms) roads.add(a.pi);
  }
  const lens = new Map<number, number>();
  return {
    layout: set.layout,
    width: set.width,
    edge: (pi, side, s, x, z) => roadEdgeOffset(set.road(pi), side, s, x, z),
    roads,
    emit: (pi) => own.has(pi),
    emitCorner: (corner) => own.has(corner.a.pi),
    wanted: (pi, side, s, len) => {
      const p = set.plan(pi);
      if (!p || side === set.innerSide(pi)) return false;
      let raw = lens.get(pi);
      if (raw === undefined) lens.set(pi, (raw = roadGeo(set, pi).len));
      return inIntervals(p.p[side < 0 ? 0 : 1], (s / (len || 1)) * raw);
    },
    crossings,
    // The asphalt as drawn (terrain mesh + lift; graded terrain moves both), the mesh under it
    surface: meshDraped((x, z) => {
      const g = getTerrainHeight(x, z);
      const deck = getBridgeDeckHeight(x, z, g);
      return deck !== null ? deck + roadLift - ROAD_SURFACE_LIFT.main : g + roadLift;
    }),
    terrain: meshDraped(getTerrainHeight),
    onAsphalt: asphaltTest(set.areas()),
  };
}

/**
 * Validator (roadCheck.ts): every pavement of the core or of the whole streamed basin, built as
 * the game builds it (without OSM zebra crossings, whose lowered kerbs the checks skip anyway),
 * with its cross-sections as built.
 */
export function pavementsForCheck(kind: 'core' | 'basin', roadLift: number): PavementResult {
  const set = kind === 'core' ? coreRoads() : basinRoads();
  const own = new Set<number>();
  for (let i = 0; i < set.layout.centrelines.length; i++) own.add(i);
  const out: PavementResult = { curbs: null, walks: null, strips: [], metres: 0, diag: [] };
  runAll(buildPavementSteps(pavementOptions(set, own, kind === 'core' ? PEDESTRIAN_CROSSINGS : [], roadLift), out));
  out.curbs?.dispose();
  out.walks?.dispose();
  return out;
}

// ------------------------------------------------------------------------------------------
// The build
// ------------------------------------------------------------------------------------------

/** What one owner (the core or a chunk) built; goes live and is released as a whole. */
export interface FurnitureBuild {
  owner: string;
  group: THREE.Group;
  colliders: ColliderBox[];
  strips: RaisedStripArgs[];
  lamps: THREE.Vector3[];
  busStops: BusStop[];
  crossings: PedestrianCrossing[];
  bumps: SpeedBump[];
  barriers: BridgeBarrierSegment[];
  breakables: BreakableRegistration[];
  /** Per-owner GPU resources (the town-sign atlas). */
  disposables: Array<{ dispose(): void }>;
  live: boolean;
  stats: FurnitureStats;
}

export interface FurnitureStats {
  pavementM: number;
  lamps: number;
  crossings: number;
  busStops: number;
  townSigns: number;
  delineators: number;
  guardrailM: number;
  bumps: number;
}

interface BuildCtx {
  owner: string;
  set: RoadSet;
  /** Roads this owner draws furniture along. */
  own: Set<number>;
  file: FurnitureFile;
  /** Height of the asphalt above the terrain. */
  roadLift: number;
  /** Solid things already there (houses), which furniture keeps out of. */
  solids: ColliderBox[];
  /** Crossings someone else painted already (the core's hand-placed ones). */
  existingCrossings: readonly PedestrianCrossing[];
  /** Bus shelters that already stand (Zarzecze Centrum): an OSM stop this close is that one. */
  existingStops: ReadonlyArray<{ x: number; z: number }>;
}

const POST_CELL = 16;

function* buildFurnitureSteps(ctx: BuildCtx, out: FurnitureBuild): Generator<void, void, unknown> {
  const k = getKit();
  const { set } = ctx;
  const group = out.group;
  const extra = ctx.roadLift - ROAD_SURFACE_LIFT.secondary;
  const PAVE_H = 0.13 + extra;

  // Solid things (houses, and every post placed so far) in a grid, so nothing stands in another
  const solidGrid = new Map<string, ColliderBox[]>();
  const addSolid = (c: ColliderBox) => {
    for (let gx = Math.floor(c.minX / POST_CELL); gx <= Math.floor(c.maxX / POST_CELL); gx++) {
      for (let gz = Math.floor(c.minZ / POST_CELL); gz <= Math.floor(c.maxZ / POST_CELL); gz++) {
        const key = `${gx},${gz}`;
        const l = solidGrid.get(key);
        if (l) l.push(c);
        else solidGrid.set(key, [c]);
      }
    }
  };
  // Houses of the neighbouring chunks and the core next to this owner's roads (built by them, so
  // not in ctx.solids): their bounds, like the owner's own house colliders
  const houses = ctx.solids.slice();
  for (const [hx, hz, w, d, rot] of ctx.file.houses ?? []) {
    const c = Math.abs(Math.cos(rot));
    const s = Math.abs(Math.sin(rot));
    const ex = (w / 2) * c + (d / 2) * s;
    const ez = (w / 2) * s + (d / 2) * c;
    houses.push({ minX: hx - ex, maxX: hx + ex, minZ: hz - ez, maxZ: hz + ez });
  }
  for (const c of houses) addSolid(c);
  // The houses alone (no posts): a guardrail never fences off a house that fronts the road
  const houseGrid = new Map<string, ColliderBox[]>();
  for (const c of houses) {
    for (let gx = Math.floor(c.minX / POST_CELL); gx <= Math.floor(c.maxX / POST_CELL); gx++) {
      for (let gz = Math.floor(c.minZ / POST_CELL); gz <= Math.floor(c.maxZ / POST_CELL); gz++) {
        const key = `${gx},${gz}`;
        const l = houseGrid.get(key);
        if (l) l.push(c);
        else houseGrid.set(key, [c]);
      }
    }
  }
  const houseNear = (x: number, z: number, m: number): boolean => {
    for (let gx = Math.floor((x - m) / POST_CELL); gx <= Math.floor((x + m) / POST_CELL); gx++) {
      for (let gz = Math.floor((z - m) / POST_CELL); gz <= Math.floor((z + m) / POST_CELL); gz++) {
        for (const c of houseGrid.get(`${gx},${gz}`) ?? []) {
          if (x > c.minX - m && x < c.maxX + m && z > c.minZ - m && z < c.maxZ + m) return true;
        }
      }
    }
    return false;
  };
  const hitsSolid = (x: number, z: number, m: number): boolean => {
    const l = solidGrid.get(`${Math.floor(x / POST_CELL)},${Math.floor(z / POST_CELL)}`);
    if (!l) return false;
    for (const c of l) if (x > c.minX - m && x < c.maxX + m && z > c.minZ - m && z < c.maxZ + m) return true;
    return false;
  };
  const postCollider = (x: number, z: number, half: number, label: string): ColliderBox => {
    const c: ColliderBox = { minX: x - half, maxX: x + half, minZ: z - half, maxZ: z + half, label };
    out.colliders.push(c);
    addSolid(c);
    return c;
  };
  /** Ground for a post beside a road: dry land, off every carriageway, track and river, clear of solids. */
  const postOk = (x: number, z: number, minGap: number, solidMargin = 0.4): boolean => {
    if (isPointInLake(x, z) || signedLakeDistance(x, z) > -1.5) return false;
    if (getBridgeDeckHeight(x, z) !== null) return false;
    // Not on the turning place at the end of a summit road
    if (summitPadY(x, z, 1) !== null) return false;
    // Not on an MTB trail where it meets a road (riders come through there)
    if (getTrailSurface(x, z) !== null || getTrailSurface(x + 2, z) !== null || getTrailSurface(x - 2, z) !== null || getTrailSurface(x, z + 2) !== null || getTrailSurface(x, z - 2) !== null) return false;
    if (clearanceAt(x, z, 20).gap < minGap) return false;
    return !hitsSolid(x, z, solidMargin);
  };

  const pavementAt = (pi: number, side: 1 | -1, s: number): boolean =>
    side !== set.innerSide(pi) && inIntervals(set.plan(pi)?.p[side < 0 ? 0 : 1], s);
  /** Ground under a post: the top of this build's pavement (or verge) where it stands on one, as
   *  the movers will read it once the build is live (its raised strips). */
  const STRIP_CELL = 8;
  const stripGrid = new Map<string, Array<RaisedStripArgs & { halfWidth: number }>>();
  const groundAt = (x: number, z: number): number => {
    const g = getTerrainHeight(x, z);
    return g + liftFromStrips(stripGrid.get(`${Math.floor(x / STRIP_CELL)},${Math.floor(z / STRIP_CELL)}`) ?? [], x, z, () => g);
  };

  const resolve = (key: string): number | undefined => {
    const pi = set.index.get(key);
    return pi !== undefined && ctx.own.has(pi) ? pi : undefined;
  };

  // ---- 1. Zebra crossings (P-10) with D-6 signs on both approaches -----------------------
  const stripes = new GeoAccumulator();
  const d6Spots: Array<{ x: number; z: number; y: number; rot: number; collider: ColliderBox }> = [];
  for (const c of ctx.file.crossings) {
    const pi = resolve(c.k);
    if (pi === undefined) continue;
    const g = roadGeo(set, pi);
    let { x, z } = along(g, c.s);
    const { ux, uz } = along(g, c.s);
    const w = set.width(pi);
    // Off the junction polygons: a zebra lies on the ribbon, 2 m past the setback
    for (const node of set.layout.nodes) {
      if (Math.abs(node.x - x) > 40 || Math.abs(node.z - z) > 40) continue;
      for (const arm of node.arms) {
        if (Math.abs(arm.ux * ux + arm.uz * uz) < 0.9) continue;
        const rx = x - node.x;
        const rz = z - node.z;
        const sAlong = rx * arm.ux + rz * arm.uz;
        const lat = Math.abs(rx * arm.uz - rz * arm.ux);
        if (lat < arm.h && sAlong > -0.1 && sAlong < arm.setback + 1.5) {
          x = node.x + arm.ux * (arm.setback + 2);
          z = node.z + arm.uz * (arm.setback + 2);
        }
      }
    }
    if (getBridgeDeckHeight(x, z) !== null) continue;
    if ([...ctx.existingCrossings, ...out.crossings].some((o) => Math.hypot(o.x - x, o.z - z) < 12)) continue;
    out.crossings.push({ x, z, ux, uz, roadWidth: w });
    const stripeW = 0.46;
    const stripeLen = 3.0;
    const pitch = 0.95;
    const count = Math.max(3, Math.floor((w - 1.0) / pitch));
    const nx = -uz;
    const nz = ux;
    for (let i = 0; i < count; i++) {
      const off = -((count - 1) * pitch) / 2 + i * pitch;
      stripes.addStrip(
        x + nx * off - ux * (stripeLen / 2),
        z + nz * off - uz * (stripeLen / 2),
        ux,
        uz,
        stripeLen,
        -stripeW / 2,
        stripeW / 2,
        2,
        ctx.roadLift + 0.02,
        (s, o) => [o / stripeW + 0.5, s / stripeLen],
        1.0
      );
    }
    // D-6 on the right of each approach, at the crossing, facing the oncoming driver
    for (const side of [1, -1] as const) {
      const pave = pavementAt(pi, side, c.s);
      const off = w / 2 + (pave ? 0.22 + 0.45 : 0.9);
      const sx = x + nx * off * side;
      const sz = z + nz * off * side;
      if (!postOk(sx, sz, 0.3)) continue;
      // side +1 is on the right of travel along +u: that driver comes along +u, the face looks back at him
      const fx = -ux * side;
      const fz = -uz * side;
      const col = postCollider(sx, sz, 0.1, 'Znak D-6');
      d6Spots.push({ x: sx, z: sz, y: 0, rot: Math.atan2(fx, fz), collider: col });
    }
  }
  if (!stripes.isEmpty) {
    const m = new THREE.Mesh(stripes.toGeometry(), k.paint);
    m.name = 'zebra-crossings';
    m.receiveShadow = true;
    group.add(m);
  }
  out.stats.crossings = out.crossings.length;
  yield;

  // ---- 2. Kerbs and kostka pavements ------------------------------------------------------
  const ownList = [...ctx.own];
  const pave: PavementResult = { curbs: null, walks: null, strips: [], metres: 0 };
  yield* buildPavementSteps(pavementOptions(set, ctx.own, [...ctx.existingCrossings, ...out.crossings], ctx.roadLift), pave);
  for (const m of pavementMeshes(pave)) group.add(m);
  out.strips.push(...pave.strips);
  for (const r of pave.strips) {
    for (let gx = Math.floor((Math.min(r.x1, r.x2) - r.half) / STRIP_CELL); gx <= Math.floor((Math.max(r.x1, r.x2) + r.half) / STRIP_CELL); gx++) {
      for (let gz = Math.floor((Math.min(r.z1, r.z2) - r.half) / STRIP_CELL); gz <= Math.floor((Math.max(r.z1, r.z2) + r.half) / STRIP_CELL); gz++) {
        const key = `${gx},${gz}`;
        const l = stripGrid.get(key);
        const e = { ...r, halfWidth: r.half };
        if (l) l.push(e);
        else stripGrid.set(key, [e]);
      }
    }
  }
  // The D-6 posts placed before the pavements: on them
  for (const d of d6Spots) d.y = groundAt(d.x, d.z);
  out.stats.pavementM = pave.metres;
  yield;

  // ---- 3. Speed bumps -----------------------------------------------------------------------
  const bumpSpots: Array<{ x: number; z: number; rot: number; w: number; n: { nx: number; ny: number; nz: number } }> = [];
  for (const b of ctx.file.bumps) {
    const pi = resolve(b.k);
    if (pi === undefined) continue;
    const p = along(roadGeo(set, pi), b.s);
    const w = Math.max(4.6, set.width(pi) - 0.6);
    bumpSpots.push({ x: p.x, z: p.z, rot: Math.atan2(p.ux, p.uz), w, n: getTerrainNormal(p.x, p.z) });
    out.bumps.push({ x: p.x, z: p.z, radius: w * 0.55 });
  }
  yield;

  // ---- 4. Street lamps ----------------------------------------------------------------------
  const lampPosts: Array<{ x: number; z: number; y: number; rot: number; collider: ColliderBox; spot: THREE.Vector3 }> = [];
  const osmLamps: Array<[number, number]> = [];
  const tryLamp = (pi: number, s: number, side: 1 | -1, slide: boolean): boolean => {
    const g = roadGeo(set, pi);
    const w = set.width(pi);
    for (const ds of slide ? [0, 3, -3, 6, -6] : [0]) {
      const ss = Math.max(0, Math.min(g.len, s + ds));
      const p = along(g, ss);
      // Not beside a bridge deck: a pole on the ground below would light nothing up there
      if (getBridgeDeckHeight(p.x, p.z) !== null) continue;
      const pave = pavementAt(pi, side, ss);
      const off = w / 2 + (pave ? 0.22 + 2.0 - 0.4 : 1.1);
      const nx = -p.uz * side;
      const nz = p.ux * side;
      const x = p.x + nx * off;
      const z = p.z + nz * off;
      if (!postOk(x, z, 0.5)) continue;
      const y = groundAt(x, z);
      // The arm reaches back over the road: towards -n
      const spot = new THREE.Vector3(x - nx * (LAMP_ARM + 0.05), y + LAMP_H - 0.45, z - nz * (LAMP_ARM + 0.05));
      out.lamps.push(spot);
      const col = postCollider(x, z, 0.16, 'Latarnia');
      lampPosts.push({ x, z, y, rot: Math.atan2(-nx, -nz), collider: col, spot });
      return true;
    }
    return false;
  };
  for (const l of ctx.file.lamps) {
    const pi = resolve(l.k);
    if (pi === undefined) continue;
    if (tryLamp(pi, l.s, l.side < 0 ? -1 : 1, true)) {
      const p = along(roadGeo(set, pi), l.s);
      osmLamps.push([p.x, p.z]);
    }
  }
  for (const pi of ownList) {
    const p = set.plan(pi);
    if (!p || p.l.length === 0) continue;
    const g = roadGeo(set, pi);
    const spacing = p.h === 'residential' || p.h === 'living_street' ? 45 : 38;
    for (const [a, b, side] of p.l) {
      const n = Math.max(1, Math.round((b - a) / spacing));
      const step = (b - a) / n;
      for (let i = 0; i <= n; i++) {
        const s = Math.min(g.len, a + i * step);
        const q = along(g, s);
        if (osmLamps.some(([x, z]) => Math.hypot(x - q.x, z - q.z) < 18)) continue;
        tryLamp(pi, s, side < 0 ? -1 : 1, true);
      }
    }
    yield;
  }
  out.stats.lamps = lampPosts.length;

  // ---- 5. Bus stops: shelter (unless mapped without one), bench, D-15 ---------------------
  const shelters: Array<{ x: number; z: number; y: number; rot: number }> = [];
  const d15Spots: Array<{ x: number; z: number; y: number; rot: number; collider: ColliderBox }> = [];
  for (const st of ctx.file.busStops) {
    const pi = resolve(st.k);
    if (pi === undefined) continue;
    const g = roadGeo(set, pi);
    const side: 1 | -1 = st.side < 0 ? -1 : 1;
    const w = set.width(pi);
    const p0 = along(g, st.s);
    if (ctx.existingStops.some((e) => Math.hypot(e.x - p0.x, e.z - p0.z) < 40)) continue;
    for (const ds of [0, 4, -4, 8, -8, 12, -12, 16, -16]) {
      const s = Math.max(2, Math.min(g.len - 2, st.s + ds));
      const p = along(g, s);
      const pave = pavementAt(pi, side, s);
      const nx = -p.uz * side;
      const nz = p.ux * side;
      // Travel direction of the buses stopping here (on the right of the road)
      const tx = p.ux * side;
      const tz = p.uz * side;
      const shelter = st.shelter !== 0;
      const edge = w / 2 + (pave ? 0.22 + 2.0 : 1.2);
      const cx = p.x + nx * (edge + SHELTER_D / 2 + 0.15);
      const cz = p.z + nz * (edge + SHELTER_D / 2 + 0.15);
      if (shelter) {
        // The whole footprint must be clear (corners and centre)
        let ok = postOk(cx, cz, edge - w / 2 + 0.2, 0.3);
        for (const [a, b] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const) {
          const qx = cx + tx * a * (SHELTER_W / 2 + 0.2) + nx * b * (SHELTER_D / 2 + 0.1);
          const qz = cz + tz * a * (SHELTER_W / 2 + 0.2) + nz * b * (SHELTER_D / 2 + 0.1);
          if (!postOk(qx, qz, 0.6, 0.2)) ok = false;
        }
        if (!ok) continue;
      }
      // D-15 at the stop's head, on the kerb side, facing the oncoming bus
      const signOff = w / 2 + (pave ? 0.22 + 0.45 : 0.9);
      const sx = p.x + nx * signOff + tx * (SHELTER_W / 2 + 1.0);
      const sz = p.z + nz * signOff + tz * (SHELTER_W / 2 + 1.0);
      if (!postOk(sx, sz, 0.3)) continue;
      const d15Col = postCollider(sx, sz, 0.1, 'Znak D-15');
      d15Spots.push({ x: sx, z: sz, y: groundAt(sx, sz), rot: Math.atan2(-tx, -tz), collider: d15Col });
      const heading = Math.atan2(nx, nz); // facing -n: towards the road
      const stop: BusStop = { x: cx, z: cz, ux: tx, uz: tz, heading, name: st.name, shelter, seats: [], owner: ctx.owner };
      if (shelter) {
        // Level pad: it sits on the highest corner (its body reaches 1.2 m down to the lowest)
        let maxH = -Infinity;
        for (const a of [-1, 1]) for (const b of [-1, 1]) {
          const h = getTerrainHeight(cx + tx * a * (SHELTER_W / 2 + 0.35) + nx * b * (SHELTER_D / 2 + 0.35), cz + tz * a * (SHELTER_W / 2 + 0.35) + nz * b * (SHELTER_D / 2 + 0.35));
          maxH = Math.max(maxH, h);
        }
        // ... and at least level with the pavement in front of it
        const top = Math.max(maxH + PAVE_H, pave ? groundAt(p.x + nx * (edge - 0.4), p.z + nz * (edge - 0.4)) : -Infinity);
        shelters.push({ x: cx, z: cz, y: top, rot: Math.atan2(-nx, -nz) });
        // Rotated footprint as an axis-aligned box
        const hx = (Math.abs(tx) * SHELTER_W + Math.abs(nx) * SHELTER_D) / 2 + 0.15;
        const hz = (Math.abs(tz) * SHELTER_W + Math.abs(nz) * SHELTER_D) / 2 + 0.15;
        const c: ColliderBox = { minX: cx - hx, maxX: cx + hx, minZ: cz - hz, maxZ: cz + hz, label: st.name ? `Przystanek ${st.name}` : 'Wiata przystankowa' };
        out.colliders.push(c);
        addSolid(c);
        for (const a of [-1.05, 0, 1.05]) {
          stop.seats.push({
            x: cx - nx * (SHELTER_D / 2 - 0.4) + tx * a,
            y: top + 0.515,
            z: cz - nz * (SHELTER_D / 2 - 0.4) + tz * a,
            heading,
          });
        }
      } else {
        stop.x = sx;
        stop.z = sz;
      }
      out.busStops.push(stop);
      break;
    }
  }
  out.stats.busStops = out.busStops.length;
  yield;

  // ---- 6. U-1a delineators along rural main roads ----------------------------------------
  const delRed: Array<{ x: number; z: number; y: number; rot: number }> = [];
  const delWhite: Array<{ x: number; z: number; y: number; rot: number }> = [];
  for (const pi of ownList) {
    const p = set.plan(pi);
    if (!p || p.d.length === 0) continue;
    const g = roadGeo(set, pi);
    const w = set.width(pi);
    for (const [a, b] of p.d) {
      let s = a + 10;
      while (s <= b - 5) {
        const q = along(g, s);
        const rot = Math.atan2(q.ux, q.uz);
        for (const side of [1, -1] as const) {
          if (pavementAt(pi, side, s)) continue;
          const x = q.x - q.uz * side * (w / 2 + 1.05);
          const z = q.z + q.ux * side * (w / 2 + 1.05);
          if (!postOk(x, z, 0.8, 0.2)) continue;
          // Red reflectors on the right of the way's direction, white on the left
          (side > 0 ? delRed : delWhite).push({ x, z, y: getTerrainHeight(x, z), rot });
        }
        // 50 m on straights, closer through bends
        s += Math.abs(turnAt(g, s, 15)) > 0.2 ? 25 : 50;
      }
    }
  }
  out.stats.delineators = delRed.length + delWhite.length;
  yield;

  // ---- 7. Guardrails: sharp bends and steep drops beside rural roads ---------------------
  const rail = new GeoAccumulator();
  for (const pi of ownList) {
    const p = set.plan(pi);
    if (!p || (p.h !== 'primary' && p.h !== 'secondary' && p.h !== 'tertiary' && p.h !== 'unclassified' && p.h !== 'residential')) continue;
    const g = roadGeo(set, pi);
    if (g.len < 20) continue;
    const w = set.width(pi);
    const STEP = 2;
    const n = Math.floor(g.len / STEP);
    for (const side of [1, -1] as const) {
      const flags: boolean[] = [];
      for (let i = 0; i <= n; i++) {
        const s = i * STEP;
        const q = along(g, s);
        const nx = -q.uz * side;
        const nz = q.ux * side;
        if (pavementAt(pi, side, s)) {
          flags.push(false);
          continue;
        }
        const y0 = getTerrainHeight(q.x, q.z);
        const drop5 = y0 - getTerrainHeight(q.x + nx * (w / 2 + 4), q.z + nz * (w / 2 + 4));
        const drop12 = y0 - getTerrainHeight(q.x + nx * (w / 2 + 12), q.z + nz * (w / 2 + 12));
        // Outer side of a sharp bend (a hairpin): turning away from this side
        const turn = turnAt(g, s, 12) * -side;
        const outerBend = turn > 0.45 && drop12 > 0.8;
        flags.push(drop5 > 1.6 || drop12 > 4.5 || outerBend);
      }
      // Close gaps up to 10 m, keep runs of 16 m and more, carried 4 m past each end
      for (let i = 0; i <= n; i++) {
        if (flags[i]) continue;
        let j = i;
        while (j <= n && !flags[j]) j++;
        if (i > 0 && j <= n && (j - i) * STEP <= 10) for (let q = i; q < j; q++) flags[q] = true;
        i = j;
      }
      let i = 0;
      while (i <= n) {
        if (!flags[i]) {
          i++;
          continue;
        }
        let j = i;
        while (j <= n && flags[j]) j++;
        const s0 = Math.max(0, i * STEP - 4);
        const s1 = Math.min(g.len, (j - 1) * STEP + 4);
        i = j;
        if (s1 - s0 < 16) continue;
        // Sample the run: beam follows the smooth road level (not the noisy embankment lip),
        // while each post reaches down into the actual ground under it so nothing ever floats
        let run: Array<{ x: number; z: number; y: number; gy: number; ux: number; uz: number }> = [];
        const flush = () => {
          if (run.length >= 5) {
            // One gentle pass along the run removes any 5 m terrain-triangle ripple in the beam
            const ys = run.map((r) => r.y);
            for (let k = 1; k < run.length - 1; k++) run[k].y = 0.25 * ys[k - 1] + 0.5 * ys[k] + 0.25 * ys[k + 1];
            emitRail(run);
          }
          run = [];
        };
        for (let s = s0; s <= s1 + 0.01; s += STEP) {
          const q = along(g, s);
          const nx = -q.uz * side;
          const nz = q.ux * side;
          const off = w / 2 + 0.75;
          const x = q.x + nx * off;
          const z = q.z + nz * off;
          // Breaks at a junction, a side road, a house, and where a house stands within 12 m
          // behind the rail (its gate and drive come out onto the road there)
          if (!postOk(x, z, 0.45, 0.2) || houseNear(x + nx * 6, z + nz * 6, 6)) {
            flush();
            continue;
          }
          const gy = getTerrainHeight(x, z);
          const roadY = getTerrainHeight(q.x, q.z);
          run.push({ x, z, y: Math.max(roadY, gy), gy, ux: q.ux, uz: q.uz });
        }
        flush();
      }
    }
    yield;
  }
  function emitRail(run: Array<{ x: number; z: number; y: number; gy: number; ux: number; uz: number }>): void {
    // Box-section beam 0.45–0.76 m above the road edge on posts every 2 m planted into the slope
    const T = 0.05;
    let prev: number[] | null = null;
    let len = 0;
    for (let i = 0; i < run.length; i++) {
      const r = run[i];
      if (i > 0) len += Math.hypot(r.x - run[i - 1].x, r.z - run[i - 1].z);
      // Normal of the run (either side): across the road
      const nx = -r.uz;
      const nz = r.ux;
      const lo = r.y + 0.45;
      const hi = r.y + 0.76;
      const v = (dx: number, y: number) => rail.vertex(r.x + nx * dx, y, r.z + nz * dx, len / 4, y - r.y);
      const cur = [v(-T, lo), v(-T, hi), v(T, hi), v(T, lo)];
      if (prev) {
        rail.quad(prev[0], prev[1], cur[1], cur[0], -nx, 0, -nz);
        rail.quad(prev[3], prev[2], cur[2], cur[3], nx, 0, nz);
        rail.quad(prev[1], prev[2], cur[2], cur[1], 0, 1, 0);
        rail.quad(prev[0], prev[3], cur[3], cur[0], 0, -1, 0);
      }
      prev = cur;
      // A post every 2 m, in the same mesh as the beam, planted below the slope ground
      const px = r.x + nx * 0.1;
      const pz = r.z + nz * 0.1;
      const c = [
        [-0.05, -0.06],
        [0.05, -0.06],
        [0.05, 0.06],
        [-0.05, 0.06],
      ].map(([a, b]) => [px + r.ux * a + nx * b, pz + r.uz * a + nz * b]);
      const postBot = Math.min(r.y, r.gy) - 0.5;
      const bot = c.map(([x, z]) => rail.vertex(x, postBot, z, 0, 0));
      const tp = c.map(([x, z]) => rail.vertex(x, r.y + 0.72, z, 0, 0.9));
      for (let e = 0; e < 4; e++) {
        const e1 = (e + 1) % 4;
        const hx = (c[e][0] + c[e1][0]) / 2 - px;
        const hz = (c[e][1] + c[e1][1]) / 2 - pz;
        rail.quad(bot[e], bot[e1], tp[e1], tp[e], hx, 0, hz);
      }
    }
    out.stats.guardrailM += len;
    // Solid for every mover: oriented segments every ~6 m (car, bikes and walker read BRIDGE_BARRIERS)
    for (let i = 0; i < run.length - 1; i += 3) {
      const a = run[i];
      const b = run[Math.min(run.length - 1, i + 3)];
      const ht = 0.12;
      out.barriers.push({
        ax: a.x,
        az: a.z,
        bx: b.x,
        bz: b.z,
        halfThick: ht,
        minX: Math.min(a.x, b.x) - 2,
        maxX: Math.max(a.x, b.x) + 2,
        minZ: Math.min(a.z, b.z) - 2,
        maxZ: Math.max(a.z, b.z) + 2,
      });
    }
  }
  const railGeo = rail.isEmpty ? null : rail.toGeometry();
  yield;

  // ---- 8. Town entry (E-17a) and exit (E-18a) signs: the place's name only ---------------
  const towns: Array<{ x: number; z: number; y: number; rot: number; cell: number; colliders: ColliderBox[] }> = [];
  const cells: Array<{ name: string; exit: boolean }> = [];
  for (const t of ctx.file.townSigns) {
    const pi = resolve(t.k);
    if (pi === undefined) continue;
    const g = roadGeo(set, pi);
    const w = set.width(pi);
    const dir = t.dir < 0 ? -1 : 1;
    for (const ds of [0, 5, -5, 10, -10, 15, -15]) {
      const s = Math.max(1, Math.min(g.len - 1, t.s + ds));
      const q = along(g, s);
      const tx = q.ux * dir;
      const tz = q.uz * dir;
      // On the right of travel (-tz, tx), beyond the pavement if there is one
      const sideOfRoad: 1 | -1 = dir;
      const pave = pavementAt(pi, sideOfRoad, s);
      const off = w / 2 + (pave ? 0.22 + 2.0 + 0.9 : 2.2);
      const x = q.x - tz * off;
      const z = q.z + tx * off;
      // Both poles, 1.2 m either side of the centre, must stand clear
      const p1x = x + tx * 1.2;
      const p1z = z + tz * 1.2;
      const p2x = x - tx * 1.2;
      const p2z = z - tz * 1.2;
      if (!postOk(p1x, p1z, 0.6) || !postOk(p2x, p2z, 0.6)) continue;
      const exit = t.kind === 'exit';
      let cell = cells.findIndex((c) => c.name === t.name && c.exit === exit);
      if (cell < 0) {
        cell = cells.length;
        cells.push({ name: t.name, exit });
      }
      const c1 = postCollider(p1x, p1z, 0.09, 'Tablica miejscowości');
      const c2 = postCollider(p2x, p2z, 0.09, 'Tablica miejscowości');
      towns.push({ x, z, y: Math.min(getTerrainHeight(p1x, p1z), getTerrainHeight(p2x, p2z)), rot: Math.atan2(-tx, -tz), cell, colliders: [c1, c2] });
      break;
    }
  }
  out.stats.townSigns = towns.length;
  yield;

  // ---- 9. Meshes: everything solid in one body mesh (the only shadow caster besides the
  //      kerbs), sign faces and delineators in one atlas mesh, bulbs and glass instanced -----
  const m4 = new THREE.Matrix4();
  const q4 = new THREE.Quaternion();
  const v4 = new THREE.Vector3();
  const s4 = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const body = new FurnitureBatch('color');
  const faces = new FurnitureBatch('uv');
  const lampBodySlices = lampPosts.map((p) => body.add(k.lamp, p.x, p.y, p.z, p.rot));
  const d6BodySlices = d6Spots.map((p) => body.add(k.signBody, p.x, p.y, p.z, p.rot));
  const d15BodySlices = d15Spots.map((p) => body.add(k.signBody, p.x, p.y, p.z, p.rot));
  const d6FaceSlices = d6Spots.map((p) => faces.add(k.faceD6, p.x, p.y, p.z, p.rot));
  const d15FaceSlices = d15Spots.map((p) => faces.add(k.faceD15, p.x, p.y, p.z, p.rot));
  for (const p of shelters) body.add(k.shelterBody, p.x, p.y, p.z, p.rot);
  const townBodySlices = towns.map((p) => body.add(k.townBody, p.x, p.y, p.z, p.rot));
  const delRedSlices = delRed.map((p) => faces.add(k.deliRed, p.x, p.y, p.z, p.rot));
  const delWhiteSlices = delWhite.map((p) => faces.add(k.deliWhite, p.x, p.y, p.z, p.rot));
  if (railGeo) {
    body.addTriangles(railGeo, 0xaab3bd);
    railGeo.dispose();
  }
  yield;
  let bodyMesh: THREE.Mesh | null = null;
  if (!body.isEmpty) {
    bodyMesh = new THREE.Mesh(body.toGeometry(), k.body);
    bodyMesh.name = 'furniture-body';
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    group.add(bodyMesh);
  }
  let facesMesh: THREE.Mesh | null = null;
  if (!faces.isEmpty) {
    // The faces sit on the boards, whose backs cast the shadow
    facesMesh = new THREE.Mesh(faces.toGeometry(), k.faces);
    facesMesh.name = 'furniture-faces';
    facesMesh.receiveShadow = true;
    group.add(facesMesh);
  }
  const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, list: Array<{ x: number; z: number; y: number; rot: number }>, name: string): THREE.InstancedMesh | null => {
    if (list.length === 0) return null;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((p, i) => {
      q4.setFromAxisAngle(up, p.rot);
      m4.compose(v4.set(p.x, p.y, p.z), q4, s4.set(1, 1, 1));
      inst.setMatrixAt(i, m4);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.receiveShadow = true;
    inst.name = name;
    group.add(inst);
    return inst;
  };
  const bulbInst = instanced(k.lampBulb, k.bulb, lampPosts, 'lamp-bulbs');
  instanced(k.shelterGlass, k.glass, shelters, 'shelter-glass');
  if (bumpSpots.length > 0) {
    const inst = new THREE.InstancedMesh(k.bumpGeo, k.bump, bumpSpots.length);
    const n3 = new THREE.Vector3();
    const yaw = new THREE.Quaternion();
    bumpSpots.forEach((b, i) => {
      yaw.setFromAxisAngle(up, b.rot);
      q4.setFromUnitVectors(up, n3.set(b.n.nx, b.n.ny, b.n.nz)).multiply(yaw);
      m4.compose(v4.set(b.x, getTerrainHeight(b.x, b.z) + ctx.roadLift, b.z), q4, s4.set(b.w, 1, 1));
      inst.setMatrixAt(i, m4);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = true;
    inst.receiveShadow = true;
    inst.name = 'speed-bumps';
    group.add(inst);
  }
  out.stats.bumps = bumpSpots.length;
  if (towns.length > 0) {
    const atlas = townSignAtlas(cells);
    const mat = new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.4 });
    out.disposables.push(atlas, mat);
    // Fronts: one quad per sign with its atlas cell, merged into one mesh
    const pos: number[] = [];
    const uv: number[] = [];
    const nor: number[] = [];
    const idx: number[] = [];
    for (const t of towns) {
      const fx = Math.sin(t.rot);
      const fz = Math.cos(t.rot);
      const ax = fz; // board local +X in world
      const az = -fx;
      const cx = t.x + fx * 0.045;
      const cz = t.z + fz * 0.045;
      const v0 = 1 - (t.cell + 1) / cells.length;
      const v1 = 1 - t.cell / cells.length;
      const base = pos.length / 3;
      for (const [lx, ly, u, vv] of [
        [-1.8, 2.075, 0, v0],
        [1.8, 2.075, 1, v0],
        [1.8, 3.425, 1, v1],
        [-1.8, 3.425, 0, v1],
      ] as const) {
        pos.push(cx + ax * lx, t.y + ly, cz + az * lx);
        uv.push(u, vv);
        nor.push(fx, 0, fz);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const fronts = new THREE.Mesh(geo, mat);
    fronts.name = 'town-sign-faces';
    fronts.receiveShadow = true;
    group.add(fronts);
    if (bodyMesh) {
      towns.forEach((t, i) => {
        out.breakables.push({
          owner: ctx.owner,
          kind: 'townSign',
          x: t.x,
          y: t.y,
          z: t.z,
          colliders: t.colliders,
          slices: [
            { mesh: bodyMesh!, ...townBodySlices[i] },
            { mesh: fronts, vStart: i * 4, vCount: 4, iStart: i * 6, iCount: 6 },
          ],
        });
      });
    }
  }

  // Register breakable lamps, signs and delineators (activated in goLiveFurniture)
  if (bodyMesh) {
    lampPosts.forEach((p, i) => {
      out.breakables.push({
        owner: ctx.owner,
        kind: 'lamp',
        x: p.x,
        y: p.y,
        z: p.z,
        colliders: [p.collider],
        slices: [{ mesh: bodyMesh!, ...lampBodySlices[i] }],
        bulb: bulbInst ? { mesh: bulbInst, index: i } : undefined,
        onKnockDown: () => removeLampSpot(p.spot),
      });
    });
    if (facesMesh) {
      d6Spots.forEach((p, i) => {
        out.breakables.push({
          owner: ctx.owner,
          kind: 'sign',
          x: p.x,
          y: p.y,
          z: p.z,
          colliders: [p.collider],
          slices: [
            { mesh: bodyMesh!, ...d6BodySlices[i] },
            { mesh: facesMesh!, ...d6FaceSlices[i] },
          ],
        });
      });
      d15Spots.forEach((p, i) => {
        out.breakables.push({
          owner: ctx.owner,
          kind: 'sign',
          x: p.x,
          y: p.y,
          z: p.z,
          colliders: [p.collider],
          slices: [
            { mesh: bodyMesh!, ...d15BodySlices[i] },
            { mesh: facesMesh!, ...d15FaceSlices[i] },
          ],
        });
      });
    }
  }
  if (facesMesh) {
    delRed.forEach((p, i) => {
      out.breakables.push({
        owner: ctx.owner,
        kind: 'delineator',
        x: p.x,
        y: p.y,
        z: p.z,
        colliders: [],
        slices: [{ mesh: facesMesh!, ...delRedSlices[i] }],
      });
    });
    delWhite.forEach((p, i) => {
      out.breakables.push({
        owner: ctx.owner,
        kind: 'delineator',
        x: p.x,
        y: p.y,
        z: p.z,
        colliders: [],
        slices: [{ mesh: facesMesh!, ...delWhiteSlices[i] }],
      });
    });
  }
}

/** One canvas with every board this build needs (E-17a entry, E-18a exit with the red slash). */
function townSignAtlas(cells: Array<{ name: string; exit: boolean }>): THREE.CanvasTexture {
  const W = 512;
  const H = 192;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H * cells.length;
  const ctx = canvas.getContext('2d')!;
  cells.forEach((c, i) => {
    const y0 = i * H;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, y0, W, H);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 10;
    ctx.strokeRect(10, y0 + 10, W - 20, H - 20);
    ctx.fillStyle = '#0f172a';
    const title = c.name.toUpperCase();
    let size = 68;
    ctx.font = `900 ${size}px sans-serif`;
    while (ctx.measureText(title).width > W - 60 && size > 28) {
      size -= 2;
      ctx.font = `900 ${size}px sans-serif`;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, W / 2, y0 + 98);
    if (c.exit) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(15, y0 + 15, W - 30, H - 30);
      ctx.clip();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 22;
      ctx.beginPath();
      ctx.moveTo(14, y0 + 178);
      ctx.lineTo(498, y0 + 14);
      ctx.stroke();
      ctx.restore();
    }
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function newBuild(owner: string): FurnitureBuild {
  const group = new THREE.Group();
  group.name = `street-furniture-${owner}`;
  tagFeature(group, 'furniture');
  const stats = { pavementM: 0, lamps: 0, crossings: 0, busStops: 0, townSigns: 0, delineators: 0, guardrailM: 0, bumps: 0 };
  // Read by debug scripts (--eval): what each loaded owner built
  group.userData.furniture = stats;
  return {
    owner,
    group,
    colliders: [],
    strips: [],
    lamps: [],
    busStops: [],
    crossings: [],
    bumps: [],
    barriers: [],
    breakables: [],
    disposables: [],
    live: false,
    stats,
  };
}

// ------------------------------------------------------------------------------------------
// Going live and away
// ------------------------------------------------------------------------------------------

const liveBuilds = new Map<string, FurnitureBuild>();

/** Makes a finished build exist for every system: movers, villagers, the lamp pool, physics. */
export function goLiveFurniture(build: FurnitureBuild | null): void {
  if (!build || build.live) return;
  const old = liveBuilds.get(build.owner);
  if (old) releaseFurniture(old);
  build.live = true;
  liveBuilds.set(build.owner, build);
  registerRaisedStrips(build.strips, build.owner);
  lampSpots.push(...build.lamps);
  indexLamps();
  busStops.push(...build.busStops);
  PEDESTRIAN_CROSSINGS.push(...build.crossings);
  speedBumpSink?.push(...build.bumps);
  BRIDGE_BARRIERS.push(...build.barriers);
  for (const b of build.breakables) breakableProps.register(b);
}

const removeAll = <T>(list: T[], items: readonly T[]): void => {
  if (items.length === 0) return;
  const drop = new Set(items);
  let w = 0;
  for (let r = 0; r < list.length; r++) if (!drop.has(list[r])) list[w++] = list[r];
  list.length = w;
};

/** Undoes goLiveFurniture() and frees the build's own GPU resources (its group is disposed by its owner). */
export function releaseFurniture(build: FurnitureBuild | null): void {
  if (!build) return;
  if (build.live) {
    build.live = false;
    if (liveBuilds.get(build.owner) === build) liveBuilds.delete(build.owner);
    unregisterRaisedStrips(build.owner);
    removeAll(lampSpots, build.lamps);
    indexLamps();
    removeAll(busStops, build.busStops);
    removeAll(PEDESTRIAN_CROSSINGS, build.crossings);
    if (speedBumpSink) removeAll(speedBumpSink, build.bumps);
    removeAll(BRIDGE_BARRIERS, build.barriers);
    breakableProps.unregisterOwner(build.owner);
  }
  for (const d of build.disposables) d.dispose();
  build.disposables.length = 0;
}

/** Furniture of every owner that is live now (debug read-out). */
export function furnitureStats(): Record<string, FurnitureStats> {
  const out: Record<string, FurnitureStats> = {};
  for (const [owner, b] of liveBuilds) out[owner] = { ...b.stats };
  return out;
}

// ------------------------------------------------------------------------------------------
// Entry points
// ------------------------------------------------------------------------------------------

/**
 * The core's furniture, built at once during loading (after the houses, before trees and street
 * name posts, which keep clear of it) and live at once. `existing*`: the hand-built Zarzecze
 * Centrum shelter and the core's hand-placed crossings, which OSM data must not duplicate.
 */
export function buildCoreFurniture(solids: ColliderBox[], existingStops: ReadonlyArray<{ x: number; z: number }>): FurnitureBuild {
  const set = coreRoads();
  const own = new Set<number>(OSM_POLYLINES.map((_, i) => i));
  const build = newBuild('core');
  runAll(
    buildFurnitureSteps(
      {
        owner: 'core',
        set,
        own,
        file: { ...EMPTY_FILE, ...(coreFurniture as unknown as Partial<FurnitureFile>) },
        roadLift: ROAD_SURFACE_LIFT.secondary,
        solids,
        existingCrossings: PEDESTRIAN_CROSSINGS.slice(),
        existingStops,
      },
      build
    )
  );
  // The core's bench seats are where villagers already look for them
  for (const st of build.busStops) BUS_STOP_SEATS.push(...st.seats);
  goLiveFurniture(build);
  return build;
}

/**
 * A streamed chunk's furniture, in slices of the chunk's job (WorldStreamer.buildChunkScene,
 * after the houses). Its meshes go into `group`, its solids into `colliders` (both live with
 * the chunk); the rest goes live with goLiveFurniture() when the chunk does.
 */
export function* buildChunkFurniture(
  key: string,
  roads: ReadonlyArray<{ points: Array<[number, number]> }>,
  group: THREE.Group,
  colliders: ColliderBox[],
  roadLift: number
): Generator<void, FurnitureBuild, unknown> {
  const set = basinRoads();
  const own = new Set<number>();
  for (const r of roads) {
    if (r.points.length < 2) continue;
    const gi = set.index.get(roadShapeKey(r.points));
    if (gi !== undefined) own.add(gi);
  }
  const build = newBuild(key);
  yield* buildFurnitureSteps(
    {
      owner: key,
      set,
      own,
      file: chunkFiles.get(key) ?? EMPTY_FILE,
      roadLift,
      solids: colliders.slice(),
      existingCrossings: [],
      existingStops: [],
    },
    build
  );
  group.add(build.group);
  colliders.push(...build.colliders);
  return build;
}
