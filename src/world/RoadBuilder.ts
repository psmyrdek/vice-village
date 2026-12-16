import * as THREE from 'three';
import {
  ColliderBox,
  DINO_OSP_PLAZA,
  OSM_POLYLINES,
  OsmRoadPolyline,
  RaisedTop,
  ROAD_SURFACE_LIFT,
  ROADS,
  getBridgeDeckHeight,
  getRoadSurfaceHeight,
  getTerrainHeight,
  getTerrainNormal,
  isOnJunctionArea,
  isPointInPlaza,
  pointToSegmentDistance,
  registerJunctionArea,
  registerJunctionLayout,
  registerRaisedStrip,
} from './mapData';
import { createAsphaltMaterial, createPaverMaterial, makeMasonry } from './ProceduralSurfaces';
import { RoadCorner, RoadLayout, RoadNode, coreRoadNetwork, junctionPolygons } from './roadNetwork';
import { buildIslands, roadIslands } from './roadIslands';
import { buildRoadAreaGeometry, roadAreas } from './roadSurface';
import { BALLAST_HALF_W, RAIL_CROSSINGS } from './railLine';
import { createTerrainMaterial } from './TerrainMaterial';

/**
 * ul. Beskidzka arrives from OSM as several ways in no fixed order, and the way through the
 * village centre may gain vertices when the data is refreshed. This returns that way (the one
 * with a vertex at the origin) and the index of its centre vertex.
 */
export function findBeskidzkaThroughCentre(
  polylines: OsmRoadPolyline[]
): { poly: OsmRoadPolyline; centreIdx: number } | undefined {
  for (const poly of polylines) {
    if (!poly.name.includes('Beskidzka')) continue;
    const centreIdx = poly.points.findIndex(([x, z]) => Math.hypot(x, z) < 5);
    if (centreIdx >= 0) return { poly, centreIdx };
  }
  return undefined;
}

/**
 * The same way trimmed to start one vertex before the centre, so points[1] is always the
 * centre junction: roadside furniture below is laid out by vertex index from there.
 */
function beskidzkaFromCentre(polylines: OsmRoadPolyline[]): OsmRoadPolyline | undefined {
  const hit = findBeskidzkaThroughCentre(polylines);
  if (!hit || hit.centreIdx < 1) return polylines.find((p) => p.name.includes('Beskidzka'));
  return { ...hit.poly, points: hit.poly.points.slice(hit.centreIdx - 1) };
}

export interface SpeedBump {
  x: number;
  z: number;
  radius: number;
}

export interface RoadBuildResult {
  group: THREE.Group;
  colliders: ColliderBox[];
  speedBumps: SpeedBump[];
}

// Deterministic PRNG for procedural textures and placement
function makeRand(seedInit: number): () => number {
  let seed = seedInit;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

/**
 * Polish speed bump (próg zwalniający) alternating yellow & black segments texture.
 */
export function createSpeedBumpTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 512;
  const ctx = c.getContext('2d')!;

  const segs = 12;
  const sh = c.height / segs;
  for (let i = 0; i < segs; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#facc15' : '#18181b';
    ctx.fillRect(0, i * sh, c.width, sh);
  }

  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  for (let x = 6; x < c.width; x += 12) {
    ctx.fillRect(x, 0, 3, c.height);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Polish roadside delineator post U-1a texture: white post, angled black band, red/white reflector.
 */
export function createDelineatorTexture(reflectorColor: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, 64, 256);

  ctx.fillStyle = '#111827';
  ctx.beginPath();
  ctx.moveTo(0, 48);
  ctx.lineTo(64, 72);
  ctx.lineTo(64, 132);
  ctx.lineTo(0, 108);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = reflectorColor;
  ctx.fillRect(18, 72, 28, 36);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Authentic Polish road sign CanvasTextures: B-33 (50), D-6 (crosswalk), D-1 (priority), D-15 (bus stop).
 */
export function createRoadSignTexture(type: 'B33' | 'D6' | 'D1' | 'D15'): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;

  if (type === 'B33') {
    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S * 0.47, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S * 0.35, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.font = '900 108px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('50', S / 2, S / 2 + 6);
  } else if (type === 'D6') {
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, S - 16, S - 16);

    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(S / 2, 34);
    ctx.lineTo(S - 28, S - 28);
    ctx.lineTo(28, S - 28);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    for (let x = 66; x <= 174; x += 26) {
      ctx.fillRect(x, 198, 16, 18);
    }

    ctx.beginPath();
    ctx.arc(132, 108, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 11;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#0f172a';
    ctx.beginPath();
    ctx.moveTo(130, 124);
    ctx.lineTo(124, 162);
    ctx.lineTo(106, 192);
    ctx.moveTo(124, 162);
    ctx.lineTo(148, 192);
    ctx.moveTo(128, 134);
    ctx.lineTo(104, 152);
    ctx.moveTo(128, 134);
    ctx.lineTo(154, 148);
    ctx.stroke();
  } else if (type === 'D1') {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, S - 20, S - 20);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(36, 36, S - 72, S - 72);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 5;
    ctx.strokeRect(36, 36, S - 72, S - 72);
  } else if (type === 'D15') {
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, S - 16, S - 16);

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(34, 42, S - 68, S - 84);

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(54, 82, 148, 72);
    ctx.fillStyle = '#f8fafc';
    for (let x = 64; x <= 162; x += 32) {
      ctx.fillRect(x, 92, 24, 28);
    }
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(88, 158, 15, 0, Math.PI * 2);
    ctx.arc(168, 158, 15, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createBusShelterHeaderTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#1e3a5f';
  ctx.fillRect(0, 0, 512, 96);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 82, 512, 14);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '900 36px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ZARZECZE CENTRUM', 256, 44);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTimetableTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 320;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 256, 320);

  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 0, 256, 48);
  ctx.fillStyle = '#facc15';
  ctx.font = '800 22px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ROZKŁAD JAZDY', 128, 31);

  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.font = '700 16px monospace';
  const rows = [
    'LINIA 14  ŻYWIEC',
    '06:15  07:05  08:20',
    '10:10  12:30  14:45',
    '16:20  18:10  20:05',
    '',
    'LINIA 16  BIELSKO-B.',
    '06:40  08:00  11:15',
    '13:50  15:30  17:45',
  ];
  rows.forEach((line, idx) => {
    ctx.fillText(line, 16, 80 + idx * 28);
  });

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

type StripUvFn = (s: number, off: number) => [number, number];

/**
 * Accumulates world-space triangles into one indexed BufferGeometry.
 * Each triangle's winding is checked with a cross product against a hint direction,
 * so faces always point where intended (up for surfaces, outward for walls).
 */
export class GeoAccumulator {
  private pos: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];

  get isEmpty(): boolean {
    return this.idx.length === 0;
  }

  vertex(x: number, y: number, z: number, u: number, v: number): number {
    this.pos.push(x, y, z);
    this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number, hx: number, hy: number, hz: number): void {
    const p = this.pos;
    const e1x = p[b * 3] - p[a * 3];
    const e1y = p[b * 3 + 1] - p[a * 3 + 1];
    const e1z = p[b * 3 + 2] - p[a * 3 + 2];
    const e2x = p[c * 3] - p[a * 3];
    const e2y = p[c * 3 + 1] - p[a * 3 + 1];
    const e2z = p[c * 3 + 2] - p[a * 3 + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * hx + ny * hy + nz * hz < 0) this.idx.push(a, c, b);
    else this.idx.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number, hx: number, hy: number, hz: number): void {
    this.tri(a, b, c, hx, hy, hz);
    this.tri(a, c, d, hx, hy, hz);
  }

  /**
   * Terrain-draped strip from (x0, z0) along unit (ux, uz) for `len` metres, spanning lateral
   * offsets offA..offB along the right normal (uz, -ux). Vertex y = terrain + lift.
   */
  addStrip(
    x0: number,
    z0: number,
    ux: number,
    uz: number,
    len: number,
    offA: number,
    offB: number,
    cols: number,
    lift: number,
    uvFn: StripUvFn,
    maxStep = 2.5
  ): void {
    const nx = uz;
    const nz = -ux;
    const rows = Math.max(1, Math.ceil(len / maxStep));
    const base = this.pos.length / 3;
    for (let r = 0; r <= rows; r++) {
      const s = (len * r) / rows;
      for (let c = 0; c < cols; c++) {
        const off = offA + ((offB - offA) * c) / (cols - 1);
        const x = x0 + ux * s + nx * off;
        const z = z0 + uz * s + nz * off;
        const [u, v] = uvFn(s, off);
        this.vertex(x, getTerrainHeight(x, z) + lift, z, u, v);
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const i = base + r * cols + c;
        this.quad(i, i + 1, i + 1 + cols, i + cols, 0, 1, 0);
      }
    }
  }

  /**
   * Prism over a ribbon of cross-sections at absolute heights: top from a (y = ya) to b (y = yb),
   * the side walls down to fa / fb, end caps from the top down to them. Consecutive sections share
   * vertices, so the ribbon is seamless on bends. uv: metres / uvScale (along the top's length,
   * across its width, down the walls).
   */
  addPrismAbs(
    secs: Array<{ ax: number; az: number; bx: number; bz: number; s: number; ya: number; yb: number; fa: number; fb: number }>,
    width: number,
    uvScale: number,
    walls: { inner: boolean; outer: boolean }
  ): void {
    if (secs.length < 2) return;
    const uB = width / uvScale;
    let prev: [number, number] | null = null;
    for (const c of secs) {
      const v = c.s / uvScale;
      const cur: [number, number] = [this.vertex(c.ax, c.ya, c.az, 0, v), this.vertex(c.bx, c.yb, c.bz, uB, v)];
      if (prev) this.quad(prev[0], prev[1], cur[1], cur[0], 0, 1, 0);
      prev = cur;
    }
    const edge = (x: number, y: number, f: number, z: number, u: number): [number, number] => [
      this.vertex(x, y, z, u, (y - f) / uvScale),
      this.vertex(x, f, z, u, 0),
    ];
    for (const inner of [true, false]) {
      if (inner ? !walls.inner : !walls.outer) continue;
      let p: [number, number] | null = null;
      for (const c of secs) {
        const cur = inner ? edge(c.ax, c.ya, c.fa, c.az, c.s / uvScale) : edge(c.bx, c.yb, c.fb, c.bz, c.s / uvScale);
        const hx = inner ? c.ax - c.bx : c.bx - c.ax;
        const hz = inner ? c.az - c.bz : c.bz - c.az;
        if (p) this.quad(p[0], cur[0], cur[1], p[1], hx, 0, hz);
        p = cur;
      }
    }
    const n = secs.length;
    for (const [c, o] of [
      [secs[0], secs[1]],
      [secs[n - 1], secs[n - 2]],
    ]) {
      const [aTop, aBot] = edge(c.ax, c.ya, c.fa, c.az, 0);
      const [bTop, bBot] = edge(c.bx, c.yb, c.fb, c.bz, uB);
      this.quad(aTop, bTop, bBot, aBot, c.ax + c.bx - o.ax - o.bx, 0, c.az + c.bz - o.az - o.bz);
    }
  }

  /** A sloped strip over cross-sections from a (y = ya) to b (y = yb), facing up. */
  addSlope(secs: Array<{ ax: number; az: number; bx: number; bz: number; ya: number; yb: number }>): void {
    if (secs.length < 2) return;
    let prev: [number, number] | null = null;
    for (const c of secs) {
      const cur: [number, number] = [this.vertex(c.ax, c.ya, c.az, 0, 0), this.vertex(c.bx, c.yb, c.bz, 1, 0)];
      if (prev) this.quad(prev[0], prev[1], cur[1], cur[0], 0, 1, 0);
      prev = cur;
    }
  }

  /** `maskColors`: a zero vertex colour too (the terrain material reads it as a mask: plain ground). */
  toGeometry(maskColors = false): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (maskColors) geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(this.pos.length), 3));
    geo.setIndex(this.idx);
    geo.computeVertexNormals();
    return geo;
  }
}

/**
 * Main builder for Zarzecze's real OpenStreetMap road network, sidewalks, markings, and Polish roadside furniture.
 */
/** A painted zebra crossing: centre, unit direction along the road, road width. Filled by buildRoadNetwork(). */
export interface PedestrianCrossing {
  x: number;
  z: number;
  ux: number;
  uz: number;
  roadWidth: number;
}
export const PEDESTRIAN_CROSSINGS: PedestrianCrossing[] = [];

/** A seat on a bench people can sit on: top of the seat (world), and the heading a sitter faces. */
export interface BenchSeat {
  x: number;
  y: number;
  z: number;
  heading: number;
}
/** Seats of the Zarzecze Centrum bus shelter bench. Filled by buildRoadNetwork(). */
export const BUS_STOP_SEATS: BenchSeat[] = [];
/** Where the hand-built Zarzecze Centrum shelter stands (OSM's stop there is this one). */
export const ZARZECZE_CENTRUM_SHELTER: Array<{ x: number; z: number }> = [];

export function buildRoadNetwork(): RoadBuildResult {
  const group = new THREE.Group();
  const colliders: ColliderBox[] = [];
  const speedBumps: SpeedBump[] = [];

  // 1. All real OSM road polylines as one non-overlapping layer of ribbons + junction polygons
  const { nodes: junctions } = buildOsmAsphaltRoads(group);

  // 1b. Paved drivable forecourt ("plac") in front of Dino & OSP Zarzecze off ul. Beskidzka
  buildDinoOspPlaza(group);

  // 2. Polish crosswalks (P-10) at village center (0, 0) & near ul. Plażowa. Kerbs and
  //    pavements (lowered where these meet them), the OSM crossings, lamps, delineators and the
  //    rest of the roadside furniture are built for the whole map by StreetFurniture.ts.
  buildCrosswalks(group, OSM_POLYLINES, junctions);

  // 3. Wiata przystankowa „Zarzecze Centrum” near (0, 0) on roadside shoulder
  const shelterInfo = buildBusShelter(group, OSM_POLYLINES, colliders);
  ZARZECZE_CENTRUM_SHELTER.length = 0;
  ZARZECZE_CENTRUM_SHELTER.push({ x: shelterInfo.x, z: shelterInfo.z });

  // 4. Polish road signs (B-33 50, D-6, D-1, D-15) along ul. Beskidzka
  buildRoadSigns(group, OSM_POLYLINES, shelterInfo);

  // 5. 2 yellow-and-black speed bumps on real ul. Plażowa & ul. Kościelna segments
  buildSpeedBumps(group, OSM_POLYLINES, speedBumps);

  return { group, colliders, speedBumps };
}

type RoadJunction = RoadNode;

function buildOsmAsphaltRoads(group: THREE.Group): { nodes: RoadJunction[]; centrelines: Array<Array<[number, number]>> } {
  // All asphalt shares one height and never overlaps, so no polygonOffset is needed.
  // Surface, cracks and painted lines are generated in the shader (ProceduralSurfaces.ts).
  const { layout, roads } = coreRoadNetwork();
  // The surface the movers drive on: terrain + lift, or the deck on a bridge (so the ribbon of a
  // bridge way lies on its deck instead of dipping into the river channel under it)
  // One surface carved into disjoint regions (roadSurface.ts), as in every streamed chunk
  const areas = roadAreas(layout, roads);
  const geo = buildRoadAreaGeometry(areas, [{ minX: -1e5, minZ: -1e5, maxX: 1e5, maxZ: 1e5 }], {
    groundForRoad: () => getRoadSurfaceHeight,
    groundForNode: () => getRoadSurfaceHeight,
  });
  if (geo) {
    const mesh = new THREE.Mesh(geo, createAsphaltMaterial());
    mesh.name = 'road-surface';
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  // A car, bike or walker on a junction's corner fillet is on asphalt too
  for (const node of layout.nodes) {
    for (const poly of junctionPolygons(node)) registerJunctionArea('core', poly);
  }
  // Splitter islands (the core's roads have no carriageway pairs today; the same rules apply)
  const islands = roadIslands(layout, roads);
  if (islands.length > 0) {
    const isl = buildIslands(islands, ROAD_SURFACE_LIFT.secondary);
    group.add(isl.group);
    registerRaisedStrips(isl.strips, 'core');
    for (const i of islands) registerJunctionLayout(i.outline);
  }
  return { nodes: layout.nodes, centrelines: layout.centrelines };
}

/** Pavement cross-section along a run: kerb inner edge (on the asphalt edge) and the unit
 *  direction away from the road. */
interface PavementStation {
  s: number;
  kx: number;
  kz: number;
  nx: number;
  nz: number;
  /** 0 = full height, 1 = lowered to `low` (crossings, ramped ends). */
  drop: number;
  low: number;
}

/** A raised strip the movers stand on (mapData registerRaisedStrip()), kept until it goes live. */
export interface RaisedStripArgs {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  half: number;
  height: number;
  squareStart: boolean;
  squareEnd: boolean;
  /** Absolute top (a pavement set on the asphalt), see mapData RaisedTop. */
  top?: RaisedTop;
}

export function registerRaisedStrips(strips: RaisedStripArgs[], owner: string): void {
  for (const r of strips) registerRaisedStrip(r.x1, r.z1, r.x2, r.z2, r.half, r.height, r.squareStart, r.squareEnd, owner, r.top);
}

/** What the generic pavement builder lays pavements along, and where. */
export interface PavementOptions {
  layout: RoadLayout;
  /** Carriageway width (m) of road `pi`, as drawn. */
  width: (pi: number) => number;
  /** Distance from the centreline to the drawn asphalt edge on `side` at s metres along the render
   *  centreline (point x, z): a tapered carriageway's kerb line. Default: half the width. */
  edge?: (pi: number, side: 1 | -1, s: number, x: number, z: number) => number;
  /** Roads whose runs are worked out: the ones drawn plus their neighbours at junctions (their
   *  runs decide whether a kerb return joins a pavement on the other road or ends lowered). */
  roads: Iterable<number>;
  /** Roads whose kerbs and pavements this build draws. */
  emit: (pi: number) => boolean;
  /** Kerb returns this build draws (each corner is drawn by exactly one owner). */
  emitCorner: (corner: RoadCorner) => boolean;
  /** Is there a pavement on `side` of road `pi` at `s` metres along its (render) centreline? */
  wanted: (pi: number, side: 1 | -1, s: number, len: number) => boolean;
  /** Zebra crossings over these roads: the kerb is lowered where they meet the pavement. */
  crossings: readonly PedestrianCrossing[];
  /** Height of the drawn asphalt at (x, z), as the road surface draws it (on the terrain mesh,
   *  roadSurface.meshDraped): the kerb's foot and the pavement's top are set from it, so anything
   *  that moves the road surface (grading, a different lift) moves the pavement with it. */
  surface: (x: number, z: number) => number;
  /** Height of the drawn terrain mesh at (x, z): the pavement never lies under it. */
  terrain: (x: number, z: number) => number;
  /** Is (x, z) on the drawn asphalt (roadSurface.asphaltTest)? The kerb stands on its edge. */
  onAsphalt: (x: number, z: number) => boolean;
  /** Something stands there (a house wall): the pavement stops. */
  blocked?: (x: number, z: number) => boolean;
}

export interface PavementResult {
  curbs: THREE.BufferGeometry | null;
  walks: THREE.BufferGeometry | null;
  /** Grass verges easing the pavements' outer edges down to the terrain (terrain material). */
  verges?: THREE.BufferGeometry | null;
  strips: RaisedStripArgs[];
  /** Metres of pavement drawn (each side counted). */
  metres: number;
  /** Validator only (roadCheck.ts): every drawn cross-section as built, when this list is given. */
  diag?: PavementDiag[];
}

/** One drawn pavement cross-section as built: the kerb's inner edge on the asphalt edge, the unit
 *  direction away from the road, and the absolute heights of the kerb and the pavement top. */
export interface PavementDiag {
  /** Road and side (-1 for a kerb return), and which run (cross-sections of one run follow each other). */
  pi: number;
  run: number;
  side: number;
  kx: number;
  kz: number;
  nx: number;
  nz: number;
  /** 0 full height, 1 lowered (crossing, ramped end). */
  drop: number;
  curbW: number;
  walkW: number;
  /** Kerb top and the kerb's lowest point (absolute). */
  kerbTop: number;
  kerbBottom: number;
  /** Pavement top at its inner (kerb) and outer edge (absolute). */
  paveIn: number;
  paveOut: number;
}

let kerbMaterial: THREE.MeshStandardMaterial | null = null;
let paverMaterial: THREE.MeshStandardMaterial | null = null;
let vergeMaterial: THREE.MeshStandardMaterial | null = null;
/** Kerb, kostka and verge materials, one set for the whole map (core and every chunk share them).
 *  The verge is the terrain's own ground (world-space, so it continues the meadow beside it). */
export function pavementMaterials(): { kerb: THREE.MeshStandardMaterial; paver: THREE.MeshStandardMaterial; verge: THREE.MeshStandardMaterial } {
  if (!vergeMaterial) {
    vergeMaterial = createTerrainMaterial();
    vergeMaterial.name = 'verge';
  }
  if (!kerbMaterial) {
    kerbMaterial = makeMasonry(new THREE.MeshStandardMaterial({ color: 0xb2b8c0, roughness: 0.86, metalness: 0.02 }), {
      grain: 0.2,
      streak: 0.12,
    });
    kerbMaterial.name = 'kerb';
  }
  if (!paverMaterial) {
    paverMaterial = createPaverMaterial();
    paverMaterial.name = 'paver';
  }
  return { kerb: kerbMaterial, paver: paverMaterial, verge: vergeMaterial };
}

/** Kerb and pavement meshes from a pavement build (shadows as in the core). */
export function pavementMeshes(res: PavementResult): THREE.Mesh[] {
  const { kerb, paver, verge } = pavementMaterials();
  const out: THREE.Mesh[] = [];
  if (res.curbs) {
    const m = new THREE.Mesh(res.curbs, kerb);
    m.name = 'kerbs';
    m.castShadow = true;
    m.receiveShadow = true;
    out.push(m);
  }
  if (res.walks) {
    const m = new THREE.Mesh(res.walks, paver);
    m.name = 'pavements';
    m.receiveShadow = true;
    out.push(m);
  }
  if (res.verges) {
    const m = new THREE.Mesh(res.verges, verge);
    m.name = 'pavement-verges';
    m.receiveShadow = true;
    out.push(m);
  }
  return out;
}

// The same immutable layout serves every chunk. Reject remote roads before
// walking all their segments for each new pavement.
function lineBounds(line: RoadLayout['centrelines'][number]) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of line) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}
const boundsByLayout = new WeakMap<RoadLayout, ReturnType<typeof lineBounds>[]>();

const nodesByRoad = new WeakMap<RoadLayout, Map<number, RoadNode[]>>();
function nodesOfRoad(layout: RoadLayout, pi: number): RoadNode[] {
  let m = nodesByRoad.get(layout);
  if (!m) {
    m = new Map();
    for (const node of layout.nodes) {
      for (const a of node.arms) {
        const l = m.get(a.pi);
        if (!l) m.set(a.pi, [node]);
        else if (!l.includes(node)) l.push(node);
      }
    }
    nodesByRoad.set(layout, m);
  }
  return m.get(pi) ?? [];
}

/**
 * Concrete kerbs and kostka brukowa pavements along any set of roads (the core's and every
 * streamed chunk's), on the stretches `wanted` says have them, turning the junction corners on
 * kerb returns and lowered at zebra crossings. Built in slices (up to 32 samples per step); the raised
 * strips are returned, not registered, so a streamed chunk registers them when it goes live.
 */
export function* buildPavementSteps(opts: PavementOptions, out: PavementResult): Generator<void, void, unknown> {
  const { layout } = opts;
  const centrelines = layout.centrelines;
  let bounds = boundsByLayout.get(layout);
  if (!bounds) {
    bounds = centrelines.map(lineBounds);
    boundsByLayout.set(layout, bounds);
  }
  const sidewalkW = 2.0;
  const curbW = 0.22;
  // Polish street: the kerb stands on the asphalt's edge, its face RISE high, and the pavement
  // top is level with the kerb's: RISE above the asphalt next to it, wherever the asphalt lies
  const RISE = 0.12;
  // The kerb's foot reaches this far below the asphalt, the pavement's outer face below the ground
  const KERB_FOOT = 0.18;
  const sink = 0.15;
  // The pavement never lies under the drawn terrain: at least this far above it
  const CLEAR = 0.03;
  // Where the ground beside the kerb climbs more than this across the pavement's width there is a
  // bank, not a pavement
  const MAX_CROSS = 0.2;
  const kostkaRepeat = 1.8;
  const sampleStep = 1.0;
  const minRun = 4;
  // A lowered kerb (crossing, ramped end) sits 2 cm proud of the asphalt
  const LOWERED = 0.02;
  const RAMP = 1.2;
  const CROSSING_HALF = 1.6; // half the zebra's length along the road, plus a little
  const CROSSING_RAMP = 1.2;
  // The kerb finds the asphalt's edge within this far of the line the road's width gives
  const SNAP_IN = 1.2;
  const SNAP_OUT = 0.6;
  // A verge eases an outer edge standing more than VERGE_MIN above the ground down to it
  const VERGE_MIN = 0.05;

  const curbs = new GeoAccumulator();
  const walks = new GeoAccumulator();
  const verges = new GeoAccumulator();
  out.strips = [];
  out.metres = 0;

  /**
   * Where the asphalt's edge is along the line from (x, z) in direction (nx, nz) (away from the
   * road): the offset t (-SNAP_IN..SNAP_OUT) where the drawn asphalt ends, or null when there is
   * no edge there (no asphalt nearby, or asphalt all the way out: a junction mouth).
   */
  const asphaltEdge = (x: number, z: number, nx: number, nz: number): number | null => {
    const on = (t: number) => opts.onAsphalt(x + nx * t, z + nz * t);
    let lo: number;
    let hi: number;
    if (on(0)) {
      // Asphalt runs on under the kerb line: the edge lies further out
      lo = 0;
      hi = -1;
      for (let t = 0.15; t <= SNAP_OUT + 1e-6; t += 0.15) {
        if (!on(t)) {
          hi = t;
          break;
        }
        lo = t;
      }
      if (hi < 0) return null;
    } else {
      // Ground between the kerb line and the asphalt: the edge lies further in
      hi = 0;
      lo = 1;
      for (let t = -0.1; t >= -SNAP_IN - 1e-6; t -= 0.1) {
        if (on(t)) {
          lo = t;
          break;
        }
        hi = t;
      }
      if (lo > 0) return null;
    }
    for (let i = 0; i < 6; i++) {
      const m = (lo + hi) / 2;
      if (on(m)) lo = m;
      else hi = m;
    }
    return lo;
  };

  /** Kerb and pavement prisms over a run of stations, and the raised strips the movers read. */
  let diagPi = -1;
  let diagSide = 0;
  let diagRun = 0;
  const emit = (full: PavementStation[], walkWidth = sidewalkW) => {
    // Stations every metre find the obstacles; the mesh needs one where the pavement bends,
    // ramps or its kerb line turns along the asphalt's edge, else every 2.5 m (the road
    // ribbon's own row step, on 5 m terrain cells)
    const run: PavementStation[] = [];
    for (let i = 0; i < full.length; i++) {
      const st = full[i];
      const prev = run[run.length - 1];
      const next = full[i + 1];
      let bent = false;
      if (prev && next) {
        // Off the straight line between the last kept station and the next one
        const dx = next.kx - prev.kx;
        const dz = next.kz - prev.kz;
        const l = Math.hypot(dx, dz) || 1;
        bent = Math.abs(((st.kx - prev.kx) * dz - (st.kz - prev.kz) * dx) / l) > 0.02;
      }
      if (
        !prev ||
        !next ||
        bent ||
        st.s - prev.s >= 2.5 ||
        st.drop !== prev.drop ||
        st.drop !== next.drop ||
        st.nx * next.nx + st.nz * next.nz < 0.9995 ||
        st.nx * prev.nx + st.nz * prev.nz < 0.9995
      ) {
        run.push(st);
      }
    }
    const at = (st: PavementStation, off: number): [number, number] => [st.kx + st.nx * off, st.kz + st.nz * off];
    // Heights of each cross-section, from the asphalt beside the kerb
    const sec = run.map((st) => {
      const road = opts.surface(st.kx - st.nx * 0.03, st.kz - st.nz * 0.03);
      const rise = RISE - (RISE - Math.min(RISE, st.low)) * st.drop;
      let yIn = road + rise;
      // The terrain mesh under the kerb and across the pavement: never above the top
      const tKerb = opts.terrain(...at(st, curbW * 0.5));
      yIn = Math.max(yIn, tKerb + CLEAR);
      const tOut = opts.terrain(...at(st, curbW + walkWidth));
      // Level across, unless the ground beside rises: then it climbs with it (a pavement cut
      // into a slope), so the ground never shows through the kostka anywhere across it (the
      // mesh may bend between its 5 m vertices: a quarter, half and three quarters across)
      let yOut = Math.max(yIn, tOut + CLEAR);
      for (const f of [0.25, 0.5, 0.75]) yOut = Math.max(yOut, yIn + (opts.terrain(...at(st, curbW + walkWidth * f)) + CLEAR - yIn) / f);
      return { road, yIn, yOut, tOut };
    });
    // A pavement standing above the ground beside it: a grass verge eases its outer edge down
    const vergeW = (i: number) => Math.min(1.2, Math.max(0.3, (sec[i].yOut - sec[i].tOut) * 3));
    const hasVerge = sec.some((c) => c.yOut - c.tOut > VERGE_MIN);
    const s0 = run[0].s;
    curbs.addPrismAbs(
      run.map((st, i) => {
        const [bx, bz] = at(st, curbW);
        return { ax: st.kx, az: st.kz, bx, bz, s: st.s - s0, ya: sec[i].yIn, yb: sec[i].yIn, fa: sec[i].road - KERB_FOOT, fb: sec[i].road - KERB_FOOT };
      }),
      curbW,
      kostkaRepeat,
      { inner: true, outer: false }
    );
    walks.addPrismAbs(
      run.map((st, i) => {
        const [ax, az] = at(st, curbW);
        const [bx, bz] = at(st, curbW + walkWidth);
        return { ax, az, bx, bz, s: st.s - s0, ya: sec[i].yIn, yb: sec[i].yOut, fa: sec[i].road - KERB_FOOT, fb: sec[i].tOut - sink };
      }),
      walkWidth,
      kostkaRepeat,
      { inner: false, outer: true }
    );
    if (hasVerge) {
      verges.addSlope(
        run.map((st, i) => {
          const [ax, az] = at(st, curbW + walkWidth);
          const [bx, bz] = at(st, curbW + walkWidth + vergeW(i));
          return { ax, az, bx, bz, ya: sec[i].yOut, yb: Math.min(sec[i].yOut, opts.terrain(bx, bz) - 0.02) };
        })
      );
    }
    out.metres += run[run.length - 1].s - run[0].s;
    if (out.diag) {
      diagRun++;
      run.forEach((st, i) => {
        out.diag!.push({
          pi: diagPi, side: diagSide, run: diagRun,
          kx: st.kx, kz: st.kz, nx: st.nx, nz: st.nz, drop: st.drop, curbW, walkW: walkWidth,
          kerbTop: sec[i].yIn, kerbBottom: sec[i].road - KERB_FOOT,
          paveIn: sec[i].yIn, paveOut: sec[i].yOut,
        });
      });
    }
    // Tell the movers where the raised kerb + pavement is, so feet stand on top of it (the same
    // plane as the drawn top); the run's own ends are cut square like the mesh, not rounded past it
    const half = (curbW + walkWidth) / 2;
    const plane = (i: number) => {
      const cross = (sec[i].yOut - sec[i].yIn) / walkWidth;
      // At the strip's centre line (half way across kerb + pavement)
      return { y: sec[i].yIn + cross * (half - curbW), cross };
    };
    for (let k = 0; k < run.length - 1; k++) {
      const [x1, z1] = at(run[k], half);
      const [x2, z2] = at(run[k + 1], half);
      const p1 = plane(k);
      const p2 = plane(k + 1);
      const nx = run[k].nx + run[k + 1].nx;
      const nz = run[k].nz + run[k + 1].nz;
      const nl = Math.hypot(nx, nz) || 1;
      out.strips.push({
        x1, z1, x2, z2, half,
        height: (p1.y + p2.y) / 2 - getTerrainHeight((x1 + x2) / 2, (z1 + z2) / 2),
        squareStart: k === 0,
        squareEnd: k === run.length - 2,
        top: { y1: p1.y, y2: p2.y, cross: (p1.cross + p2.cross) / 2, nx: nx / nl, nz: nz / nl },
      });
      // The verge beyond it: ground to stand on, not paving
      if (hasVerge) {
        const w1 = vergeW(k);
        const w2 = vergeW(k + 1);
        const wv = (w1 + w2) / 2;
        const [vx1, vz1] = at(run[k], curbW + walkWidth + wv / 2);
        const [vx2, vz2] = at(run[k + 1], curbW + walkWidth + wv / 2);
        const fall = (i: number, w: number) => {
          const [ex, ez] = at(run[i], curbW + walkWidth + w);
          return (Math.min(sec[i].yOut, opts.terrain(ex, ez) - 0.02) - sec[i].yOut) / w;
        };
        const c1 = fall(k, w1);
        const c2 = fall(k + 1, w2);
        out.strips.push({
          x1: vx1, z1: vz1, x2: vx2, z2: vz2, half: wv / 2,
          height: 0.05,
          squareStart: k === 0,
          squareEnd: k === run.length - 2,
          top: { y1: sec[k].yOut + (c1 * wv) / 2, y2: sec[k + 1].yOut + (c2 * wv) / 2, cross: (c1 + c2) / 2, nx: nx / nl, nz: nz / nl, soft: true },
        });
      }
    }
  };

  /** Lowers the first / last RAMP metres of a run to `low` (a ramped end, not a square block). */
  const rampEnds = (run: PavementStation[], startLow: number | null, endLow: number | null) => {
    const s0 = run[0].s;
    const s1 = run[run.length - 1].s;
    const len = s1 - s0;
    const ramp = Math.min(RAMP, len / 2);
    for (const st of run) {
      if (startLow !== null) {
        const d = Math.max(0, 1 - (st.s - s0) / ramp);
        if (d > st.drop) {
          st.drop = d;
          st.low = startLow;
        }
      }
      if (endLow !== null) {
        const d = Math.max(0, 1 - (s1 - st.s) / ramp);
        if (d > st.drop) {
          st.drop = d;
          st.low = endLow;
        }
      }
    }
  };

  // Which side of each corner a pavement run reaches (it then turns the corner on a kerb return)
  const reached = new Map<RoadCorner, { a: boolean; b: boolean }>();
  const PHI_STRAIGHT = (160 * Math.PI) / 180;

  for (const pi of opts.roads) {
    const drawn = opts.emit(pi);
    // Same render centreline as the asphalt ribbon, so the curb hugs the road edge on bends
    const line = centrelines[pi];
    if (!line || line.length < 2) continue;
    const last = line.length - 1;
    const halfW = opts.width(pi) / 2;
    const offCurbIn = halfW;
    const offWalkOut = halfW + curbW + sidewalkW;
    const junctions = nodesOfRoad(layout, pi);

    const cum = [0];
    for (let i = 1; i <= last; i++) {
      cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    }
    const lineLen = cum[last];
    // Nothing wanted anywhere along this road: skip all the work below
    let any = false;
    for (let s = 0; s <= lineLen && !any; s += 5) any = opts.wanted(pi, 1, s, lineLen) || opts.wanted(pi, -1, s, lineLen);
    if (!any) continue;
    // Level crossings on this road: the pavement stops short of the ballast (people cross on
    // the road's panel), so no kerb or kostka strip ever lies over the rails
    const { minX, maxX, minZ, maxZ } = bounds[pi];
    const railCrossings = RAIL_CROSSINGS.filter(
      (c) => c.x > minX - 30 && c.x < maxX + 30 && c.z > minZ - 30 && c.z < maxZ + 30
    );
    const onTrack = (x: number, z: number): boolean => {
      for (const c of railCrossings) {
        const dx = x - c.x;
        const dz = z - c.z;
        if (Math.abs(dx * c.railDirX + dz * c.railDirZ) > c.panelHalf + 12) continue;
        if (Math.abs(dx * c.railDirZ - dz * c.railDirX) < BALLAST_HALF_W + 1.2) return true;
      }
      return false;
    };
    const unit = (i: number): [number, number] => {
      const l = cum[i + 1] - cum[i];
      return [(line[i + 1][0] - line[i][0]) / l, (line[i + 1][1] - line[i][1]) / l];
    };

    // Left cross-section vector per vertex: perpendicular at the ends, mitred at bends
    const mitre: Array<[number, number]> = [];
    for (let k = 0; k <= last; k++) {
      const [u1x, u1z] = unit(Math.max(0, k - 1));
      const [u2x, u2z] = unit(Math.min(last - 1, k));
      let mx = -u1z - u2z;
      let mz = u1x + u2x;
      const ml = Math.hypot(mx, mz);
      let scale = 1;
      if (ml < 1e-3) {
        mx = -u1z;
        mz = u1x;
      } else {
        mx /= ml;
        mz /= ml;
        scale = Math.min(2, 1 / Math.max(1e-3, mx * -u1z + mz * u1x));
      }
      mitre.push([mx * scale, mz * scale]);
    }

    // Other roads' segments near this polyline
    const pad = offWalkOut * 2 + 12;
    const nearby: Array<{ qi: number; x1: number; z1: number; x2: number; z2: number; r: number }> = [];
    centrelines.forEach((other, qi) => {
      if (qi === pi) return;
      const box = bounds[qi];
      if (box.maxX < minX - pad || box.minX > maxX + pad || box.maxZ < minZ - pad || box.minZ > maxZ + pad) return;
      for (let j = 0; j < other.length - 1; j++) {
        const [x1, z1] = other[j];
        const [x2, z2] = other[j + 1];
        if (
          Math.max(x1, x2) < minX - pad ||
          Math.min(x1, x2) > maxX + pad ||
          Math.max(z1, z2) < minZ - pad ||
          Math.min(z1, z2) > maxZ + pad
        ) {
          continue;
        }
        nearby.push({ qi, x1, z1, x2, z2, r: opts.width(qi) / 2 + 0.5 });
      }
    });
    // In a 16 m grid: a long road's box holds thousands of other segments in a town
    const NEAR_CELL = 16;
    const nearGrid = new Map<string, typeof nearby>();
    for (const o of nearby) {
      for (let gx = Math.floor((Math.min(o.x1, o.x2) - o.r) / NEAR_CELL); gx <= Math.floor((Math.max(o.x1, o.x2) + o.r) / NEAR_CELL); gx++) {
        for (let gz = Math.floor((Math.min(o.z1, o.z2) - o.r) / NEAR_CELL); gz <= Math.floor((Math.max(o.z1, o.z2) + o.r) / NEAR_CELL); gz++) {
          const k = `${gx},${gz}`;
          const l = nearGrid.get(k);
          if (l) l.push(o);
          else nearGrid.set(k, [o]);
        }
      }
    }
    const onOtherRoad = (px: number, pz: number, skip: Set<number>): boolean => {
      const l = nearGrid.get(`${Math.floor(px / NEAR_CELL)},${Math.floor(pz / NEAR_CELL)}`);
      return !!l && l.some((o) => !skip.has(o.qi) && pointToSegmentDistance(px, pz, o.x1, o.z1, o.x2, o.z2) < o.r);
    };

    // Polylines that simply continue this road past its end (OSM way splits): not obstacles there
    const continuations = (vi: number, dir: 1 | -1): Set<number> => {
      const set = new Set<number>();
      for (const node of junctions) {
        const own = node.arms.find((a) => a.pi === pi && a.vi === vi && a.dir === dir);
        if (!own) continue;
        for (const a of node.arms) {
          if (a.pi !== pi && a.ux * own.ux + a.uz * own.uz < -0.8) set.add(a.pi);
        }
      }
      return set;
    };
    const contStart = continuations(0, 1);
    const contEnd = continuations(last, -1);
    /** Does a way continuing this one past its start / end carry the pavement on (on the same
     *  side of the street, at its own end there)? Else this run's end ramps down. */
    const paveContinues = (isEnd: boolean, side: 1 | -1): boolean => {
      const vi = isEnd ? last : 0;
      const dir = isEnd ? -1 : 1;
      for (const node of junctions) {
        const own = node.arms.find((a) => a.pi === pi && a.vi === vi && a.dir === dir);
        if (!own) continue;
        for (const a of node.arms) {
          if (a.pi === pi || a.ux * own.ux + a.uz * own.uz >= -0.8) continue;
          const q = centrelines[a.pi];
          if (!q || q.length < 2) continue;
          let qLen = 0;
          for (let i = 1; i < q.length; i++) qLen += Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]);
          // Travel directions at the node: this way's +u and the other way's +u
          const ou = own.dir === 1 ? 1 : -1;
          const au = a.dir === 1 ? 1 : -1;
          const same = ou * au * (own.ux * a.ux + own.uz * a.uz) > 0;
          const sQ = a.dir === 1 ? Math.min(1, qLen) : Math.max(0, qLen - 1);
          if (opts.wanted(a.pi, same ? side : (-side as 1 | -1), sQ, qLen)) return true;
        }
      }
      return false;
    };
    const endZone = halfW + 8;
    const startIsNode = junctions.some((n) => n.arms.some((a) => a.pi === pi && a.vi === 0));
    const endIsNode = junctions.some((n) => n.arms.some((a) => a.pi === pi && a.vi === last));

    // Zebra crossings over this road: the kerb is lowered where they meet the pavement
    const crossings: number[] = [];
    for (const cw of opts.crossings) {
      if (cw.x < minX - 2 || cw.x > maxX + 2 || cw.z < minZ - 2 || cw.z > maxZ + 2) continue;
      for (let i = 0; i < last; i++) {
        const [x1, z1] = line[i];
        const [x2, z2] = line[i + 1];
        if (pointToSegmentDistance(cw.x, cw.z, x1, z1, x2, z2) > 1.0) continue;
        const [ux, uz] = unit(i);
        if (Math.abs(ux * cw.ux + uz * cw.uz) < 0.9) continue;
        const t = Math.max(0, Math.min(cum[i + 1] - cum[i], (cw.x - x1) * ux + (cw.z - z1) * uz));
        crossings.push(cum[i] + t);
        break;
      }
    }
    const crossingDrop = (s: number): number => {
      let d = 0;
      for (const c of crossings) {
        const e = Math.abs(s - c);
        d = Math.max(d, e <= CROSSING_HALF ? 1 : Math.max(0, 1 - (e - CROSSING_HALF) / CROSSING_RAMP));
      }
      return d;
    };

    for (const side of [-1, 1] as const) {
      // Junction corners on this side: the pavement stops where the asphalt edge starts to curve
      // (the fillet's tangent point) and turns the corner on a kerb return built below
      const blocked: Array<[number, number]> = [];
      const stops: Array<{ s: number; corner: RoadCorner; role: 'a' | 'b' }> = [];
      const zones: Array<{ a: number; b: number; skip: Set<number> }> = [];
      for (const node of junctions) {
        if (node.kind !== 'junction') continue;
        const own = node.arms.filter((a) => a.pi === pi);
        if (own.length === 0) continue;
        let reach = 0;
        for (const arm of own) {
          // The side of the road that lies on the arm's left: +1 when the arm points forward
          const corner = side === (arm.dir === 1 ? 1 : -1) ? arm.left : arm.right;
          if (!corner || corner.phi > PHI_STRAIGHT) continue;
          const other = corner.a === arm ? corner.b : corner.a;
          if (other.pi !== pi && other.ux * arm.ux + other.uz * arm.uz < -0.8) continue;
          const f = corner.fillet;
          const dist = f ? (corner.a === arm ? f.tA : f.tB) : arm.setback + 0.5;
          reach = Math.max(reach, dist);
          const sNode = cum[arm.vi];
          if (arm.dir === 1) blocked.push([sNode - 0.01, sNode + dist]);
          else blocked.push([sNode - dist, sNode + 0.01]);
          if (f) stops.push({ s: arm.dir === 1 ? sNode + dist : sNode - dist, corner, role: corner.a === arm ? 'a' : 'b' });
        }
        // Near the node the kerb line is set by the corner geometry, not by the other roads
        const sNode = cum[own[0].vi];
        const skip = new Set(node.arms.map((a) => a.pi).filter((q) => q !== pi));
        zones.push({ a: sNode - reach - 3, b: sNode + reach + 3, skip });
      }

      /** kIn: the kerb's offset once free() has found the asphalt's edge. */
      type Station = { s: number; cx: number; cz: number; mx: number; mz: number; kIn?: number };
      const at = (st: Station, off: number): [number, number] => [
        st.cx + st.mx * off * side,
        st.cz + st.mz * off * side,
      ];
      /** The kerb's inner edge: on the asphalt's edge, wherever the carriageway's width goes. */
      const kerbOff = (st: Station): number => (opts.edge ? opts.edge(pi, side, st.s, st.cx, st.cz) : offCurbIn);
      const free = (st: Station): boolean => {
        if (!opts.wanted(pi, side, st.s, lineLen)) return false;
        if (blocked.some(([a, b]) => st.s > a + 1e-6 && st.s < b - 1e-6)) return false;
        // The pavement stops at a bridge: its deck has kerbs and railings of its own
        if (getBridgeDeckHeight(st.cx, st.cz) !== null) return false;
        const kIn = kerbOff(st);
        const kOut = kIn + (offWalkOut - offCurbIn);
        if (railCrossings.length > 0) {
          for (const off of [kIn, kOut]) {
            const [px, pz] = at(st, off);
            if (onTrack(px, pz)) return false;
          }
        }
        const cont = st.s < endZone ? contStart : st.s > cum[last] - endZone ? contEnd : null;
        const zone = zones.filter((z) => st.s >= z.a && st.s <= z.b);
        for (const off of [kIn, kOut]) {
          const skip = new Set<number>(cont ?? []);
          if (off === kIn) for (const z of zone) for (const q of z.skip) skip.add(q);
          const [px, pz] = at(st, off);
          if (onOtherRoad(px, pz, skip) || isPointInPlaza(px, pz, 1.2)) return false;
          if (opts.blocked?.(px, pz)) return false;
        }
        // The kerb stands on the drawn asphalt's edge (a chord of a junction polygon, a taper, a
        // fillet's facets), never a strip of ground away from it nor over it; no edge in reach
        // (no asphalt beside, or a junction mouth): no kerb
        const ml = Math.hypot(st.mx, st.mz) || 1;
        const [kx, kz] = at(st, kIn);
        const t = asphaltEdge(kx, kz, (st.mx / ml) * side, (st.mz / ml) * side);
        if (t === null) return false;
        st.kIn = kIn + t / ml;
        const [ex, ez] = at(st, st.kIn - 0.03 / ml);
        const top = opts.surface(ex, ez) + RISE;
        for (const f of [0.25, 0.5, 0.75, 1]) {
          if (opts.terrain(...at(st, st.kIn + (curbW + sidewalkW * f) / ml)) + CLEAR - top > MAX_CROSS * sidewalkW * f) return false;
        }
        return true;
      };

      // Arc-length samples every metre, plus the exact stops and crossing edges
      const samples: number[] = [];
      for (let i = 0; i < last; i++) {
        const segLen = cum[i + 1] - cum[i];
        const rows = Math.max(1, Math.ceil(segLen / sampleStep));
        for (let r = i === 0 ? 0 : 1; r <= rows; r++) samples.push(cum[i] + (segLen * r) / rows);
      }
      for (const st of stops) samples.push(st.s);
      for (const c of crossings) {
        for (const e of [-CROSSING_HALF - CROSSING_RAMP, -CROSSING_HALF, CROSSING_HALF, CROSSING_HALF + CROSSING_RAMP]) {
          samples.push(c + e);
        }
      }
      samples.sort((a, b) => a - b);

      let seg = 0;
      const station = (s: number): Station => {
        while (seg < last - 1 && cum[seg + 1] < s) seg++;
        const segLen = cum[seg + 1] - cum[seg];
        const t = segLen > 0 ? Math.max(0, Math.min(1, (s - cum[seg]) / segLen)) : 0;
        return {
          s,
          cx: line[seg][0] + (line[seg + 1][0] - line[seg][0]) * t,
          cz: line[seg][1] + (line[seg + 1][1] - line[seg][1]) * t,
          mx: mitre[seg][0] + (mitre[seg + 1][0] - mitre[seg][0]) * t,
          mz: mitre[seg][1] + (mitre[seg + 1][1] - mitre[seg][1]) * t,
        };
      };

      let run: Station[] = [];
      const flush = () => {
        if (run.length >= 2 && run[run.length - 1].s - run[0].s >= minRun) {
          const first = run[0];
          const lastSt = run[run.length - 1];
          const stopAt = (s: number) => stops.find((st) => Math.abs(st.s - s) < 1e-3);
          const startStop = stopAt(first.s);
          const endStop = stopAt(lastSt.s);
          for (const st of [startStop, endStop]) {
            if (!st) continue;
            const r = reached.get(st.corner) ?? { a: false, b: false };
            r[st.role] = true;
            reached.set(st.corner, r);
          }
          if (drawn) {
            const pav: PavementStation[] = run.map((st) => {
              const [kx, kz] = at(st, st.kIn ?? kerbOff(st));
              const ml = Math.hypot(st.mx, st.mz) || 1;
              return { s: st.s, kx, kz, nx: (st.mx / ml) * side, nz: (st.mz / ml) * side, drop: crossingDrop(st.s), low: LOWERED };
            });
            // Ends that turn a corner join their kerb return; a way split continues on the next
            // way; every other end ramps down to a lowered kerb (its verge meets the grass)
            const endLow = (s: number, stop: unknown, isEnd: boolean): number | null => {
              if (stop) return null;
              const atLineEnd = isEnd ? s > cum[last] - 0.01 : s < 0.01;
              if (atLineEnd) {
                const node = isEnd ? endIsNode : startIsNode;
                const cont = isEnd ? contEnd : contStart;
                if (node && cont.size > 0 && paveContinues(isEnd, side)) return null;
              }
              return LOWERED;
            };
            rampEnds(pav, endLow(first.s, startStop, false), endLow(lastSt.s, endStop, true));
            diagPi = pi;
            diagSide = side;
            emit(pav);
          }
        }
        run = [];
      };

      // One continuous pass over the whole polyline: runs only break at real obstacles
      let prevS = -Infinity;
      // A street can span kilometres. Keep the current run open across slices
      // so a scheduling boundary never creates a ramp or a seam.
      let checked = 0;
      for (const s of samples) {
        if (checked++ % 32 === 0) yield;
        if (s - prevS < 0.02) continue;
        prevS = s;
        const st = station(s);
        if (free(st)) run.push(st);
        else flush();
      }
      flush();
      yield;
    }
  }

  // Kerb returns: the kerb and pavement follow the corner's fillet from one road to the other.
  // Where the other road has no pavement on that side, the return ends in a lowered kerb at its
  // edge, where people cross the side street.
  for (const [corner, r] of reached) {
    if (!opts.emitCorner(corner)) continue;
    const f = corner.fillet;
    if (!f) continue;
    const walkWidth = Math.min(sidewalkW, f.r - curbW - 0.4);
    if (walkWidth < 0.6) continue;
    const steps = Math.max(2, Math.ceil((Math.abs(f.sweep) * (f.r - curbW)) / 0.7));
    const run: PavementStation[] = [];
    for (let j = 0; j <= steps; j++) {
      const ang = f.angA + (f.sweep * j) / steps;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      // On the drawn edge (the arc's facets), as along the roads
      const t = asphaltEdge(f.cx + ca * f.r, f.cz + sa * f.r, -ca, -sa) ?? 0;
      run.push({
        s: (Math.abs(f.sweep) * j * (f.r - curbW - walkWidth / 2)) / steps,
        kx: f.cx + ca * (f.r - t),
        kz: f.cz + sa * (f.r - t),
        nx: -ca,
        nz: -sa,
        drop: 0,
        low: LOWERED,
      });
    }
    rampEnds(run, r.a ? null : LOWERED, r.b ? null : LOWERED);
    diagPi = -1;
    diagSide = 0;
    emit(run, walkWidth);
    yield;
  }

  out.curbs = curbs.isEmpty ? null : curbs.toGeometry();
  out.walks = walks.isEmpty ? null : walks.toGeometry();
  out.verges = verges.isEmpty ? null : verges.toGeometry(true);
}

/** Runs a sliced build to the end at once (the core builds during loading). */
export function runAll(it: Generator<void, void, unknown>): void {
  while (!it.next().done) {
    // all slices now
  }
}

function buildCrosswalks(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  junctions: RoadJunction[]
): void {
  interface OrientedCrosswalk {
    x: number;
    z: number;
    angle: number; // road direction atan2(dx, dz)
    roadWidth: number;
  }

  const crosswalks: OrientedCrosswalk[] = [];

  const beskidzka = beskidzkaFromCentre(polylines);
  if (beskidzka && beskidzka.points.length >= 3) {
    // Vertex 1 is (0, 0): place crosswalks on both approaches along ul. Beskidzka
    const [x0, z0] = beskidzka.points[0];
    const [x1, z1] = beskidzka.points[1];
    const [x2, z2] = beskidzka.points[2];

    const d01 = Math.hypot(x0 - x1, z0 - z1);
    if (d01 > 12) {
      const ux = (x0 - x1) / d01;
      const uz = (z0 - z1) / d01;
      crosswalks.push({
        x: x1 + ux * 9.5,
        z: z1 + uz * 9.5,
        angle: Math.atan2(ux, uz),
        roadWidth: beskidzka.width,
      });
    }

    const d12 = Math.hypot(x2 - x1, z2 - z1);
    if (d12 > 12) {
      const ux = (x2 - x1) / d12;
      const uz = (z2 - z1) / d12;
      crosswalks.push({
        x: x1 + ux * 9.5,
        z: z1 + uz * 9.5,
        angle: Math.atan2(ux, uz),
        roadWidth: beskidzka.width,
      });
    }
  }

  // ul. Wyszyńskiego starting at (0, 0)
  const wyszynskiego = polylines.find(
    (p) =>
      p.name.includes('Wyszyńskiego') &&
      p.points.length >= 2 &&
      Math.hypot(p.points[0][0], p.points[0][1]) < 5
  );
  if (wyszynskiego) {
    const [x0, z0] = wyszynskiego.points[0];
    const [x1, z1] = wyszynskiego.points[1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len > 12) {
      const ux = (x1 - x0) / len;
      const uz = (z1 - z0) / len;
      crosswalks.push({
        x: x0 + ux * 10.0,
        z: z0 + uz * 10.0,
        angle: Math.atan2(ux, uz),
        roadWidth: wyszynskiego.width,
      });
    }
  }

  // Near ul. Plażowa
  const plazowa = polylines.find((p) => p.name.includes('Plażowa') && p.points.length >= 3);
  if (plazowa) {
    const [x0, z0] = plazowa.points[0];
    const [x1, z1] = plazowa.points[1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len > 8) {
      const ux = (x1 - x0) / len;
      const uz = (z1 - z0) / len;
      crosswalks.push({
        x: (x0 + x1) / 2,
        z: (z0 + z1) / 2,
        angle: Math.atan2(ux, uz),
        roadWidth: plazowa.width,
      });
    }
  }

  const stripes = new GeoAccumulator();
  const stripeW = 0.46;
  const stripeLen = 3.0;

  // Keep crosswalks on ribbons: move any inside a junction setback to setback + 2 m
  for (const cw of crosswalks) {
    const ux = Math.sin(cw.angle);
    const uz = Math.cos(cw.angle);
    for (const node of junctions) {
      for (const arm of node.arms) {
        if (Math.abs(arm.ux * ux + arm.uz * uz) < 0.9) continue;
        const rx = cw.x - node.x;
        const rz = cw.z - node.z;
        const s = rx * arm.ux + rz * arm.uz;
        const lat = Math.abs(rx * arm.uz - rz * arm.ux);
        if (lat < arm.h && s > -0.1 && s < arm.setback + stripeLen / 2) {
          cw.x = node.x + arm.ux * (arm.setback + 2);
          cw.z = node.z + arm.uz * (arm.setback + 2);
        }
      }
    }
  }

  PEDESTRIAN_CROSSINGS.length = 0;
  for (const cw of crosswalks) {
    PEDESTRIAN_CROSSINGS.push({ x: cw.x, z: cw.z, ux: Math.sin(cw.angle), uz: Math.cos(cw.angle), roadWidth: cw.roadWidth });
  }

  const stripeLift = ROAD_SURFACE_LIFT.secondary + 0.02;
  for (const cw of crosswalks) {
    const usableW = cw.roadWidth - 1.0;
    const stripePitch = 0.95;
    const count = Math.max(3, Math.floor(usableW / stripePitch));
    const startOff = -((count - 1) * stripePitch) / 2;

    // Road direction (sin(angle), cos(angle)); crosswise normal is (cos(angle), -sin(angle))
    const ux = Math.sin(cw.angle);
    const uz = Math.cos(cw.angle);
    const nx = Math.cos(cw.angle);
    const nz = -Math.sin(cw.angle);

    for (let i = 0; i < count; i++) {
      const off = startOff + i * stripePitch;
      const sx = cw.x + nx * off - ux * (stripeLen / 2);
      const sz = cw.z + nz * off - uz * (stripeLen / 2);
      stripes.addStrip(
        sx,
        sz,
        ux,
        uz,
        stripeLen,
        -stripeW / 2,
        stripeW / 2,
        2,
        stripeLift,
        (s, o) => [o / stripeW + 0.5, s / stripeLen],
        1.0
      );
    }
  }

  if (stripes.isEmpty) return;

  const paintMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.65,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const mesh = new THREE.Mesh(stripes.toGeometry(), paintMat);
  mesh.receiveShadow = true;
  group.add(mesh);
}

interface ShelterPlacement {
  x: number;
  z: number;
  ux: number;
  uz: number;
  nx: number;
  nz: number;
  angle: number;
}

/**
 * Wiata przystankowa „Zarzecze Centrum” near (0, 0), offset cleanly onto the roadside shoulder.
 */
function buildBusShelter(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  colliders: ColliderBox[]
): ShelterPlacement {
  const beskidzka = beskidzkaFromCentre(polylines);
  let cx = 14.5;
  let cz = -20.5;
  let ux = -0.449;
  let uz = 0.893;
  let nx = uz;
  let nz = -ux;
  let angle = Math.atan2(ux, uz);

  if (beskidzka && beskidzka.points.length >= 2) {
    // Segment from (123, -244.6) -> (0, 0): place 24m northeast of (0, 0) on the northwest shoulder
    const [x0, z0] = beskidzka.points[0];
    const [x1, z1] = beskidzka.points[1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    ux = (x1 - x0) / len;
    uz = (z1 - z0) / len;
    // local +X after rotation.y = atan2(ux, uz) points along (uz, -ux)
    nx = uz;
    nz = -ux;
    angle = Math.atan2(ux, uz);

    const distFromCenter = 24;
    const baseX = x1 - ux * distFromCenter;
    const baseZ = z1 - uz * distFromCenter;
    // Offset cleanly off the asphalt (halfWidth + curb + sidewalk + shelter half-depth)
    const shoulderOffset = beskidzka.width / 2 + 2.75;
    cx = baseX + nx * shoulderOffset;
    cz = baseZ + nz * shoulderOffset;
  }

  const widthZ = 4.2;
  const depthX = 1.65;
  const heightY = 2.45;

  // Level pad: sample terrain under its corners, sit on the highest, reach below the lowest
  const padX = depthX + 0.7;
  const padZ = widthZ + 1.6;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  let maxH = getTerrainHeight(cx, cz);
  let minH = maxH;
  for (const lx of [-padX / 2, padX / 2]) {
    for (const lz of [-padZ / 2, padZ / 2]) {
      const h = getTerrainHeight(cx + lx * cosA + lz * sinA, cz - lx * sinA + lz * cosA);
      maxH = Math.max(maxH, h);
      minH = Math.min(minH, h);
    }
  }

  const shelter = new THREE.Group();
  shelter.position.set(cx, maxH + 0.13, cz);
  shelter.rotation.y = angle;

  const padH = 0.13 + (maxH - minH) + 0.6;
  const pad = new THREE.Mesh(
    new THREE.BoxGeometry(padX, padH, padZ),
    new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.9, metalness: 0.02 })
  );
  pad.position.set(0, -padH / 2, 0);
  pad.castShadow = true;
  pad.receiveShadow = true;
  shelter.add(pad);

  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x263238,
    metalness: 0.6,
    roughness: 0.42,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x93c5fd,
    transparent: true,
    opacity: 0.36,
    roughness: 0.12,
    metalness: 0.25,
    side: THREE.DoubleSide,
  });
  const woodMat = new THREE.MeshStandardMaterial({
    color: 0x9a6234,
    roughness: 0.82,
  });

  const postGeo = new THREE.BoxGeometry(0.09, heightY, 0.09);
  for (const px of [-depthX / 2, depthX / 2]) {
    for (const pz of [-widthZ / 2, widthZ / 2]) {
      const p = new THREE.Mesh(postGeo, frameMat);
      p.position.set(px, heightY / 2, pz);
      p.castShadow = true;
      shelter.add(p);
    }
  }
  const midPost = new THREE.Mesh(postGeo, frameMat);
  midPost.position.set(depthX / 2, heightY / 2, 0);
  shelter.add(midPost);

  const roof = new THREE.Mesh(
    new THREE.BoxGeometry(depthX + 0.55, 0.12, widthZ + 0.3),
    frameMat
  );
  roof.position.set(-0.08, heightY + 0.05, 0);
  roof.rotation.z = -0.05;
  roof.castShadow = true;
  roof.receiveShadow = true;
  shelter.add(roof);

  const fasciaMat = new THREE.MeshStandardMaterial({
    map: createBusShelterHeaderTexture(),
    roughness: 0.35,
  });
  const fascia = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.42, widthZ + 0.2),
    [frameMat, fasciaMat, frameMat, frameMat, frameMat, frameMat]
  );
  fascia.position.set(-depthX / 2 - 0.16, heightY - 0.04, 0);
  shelter.add(fascia);

  const backGlass = new THREE.Mesh(new THREE.PlaneGeometry(widthZ - 0.14, heightY - 0.35), glassMat);
  backGlass.position.set(depthX / 2 - 0.02, heightY / 2 + 0.05, 0);
  backGlass.rotation.y = -Math.PI / 2;
  shelter.add(backGlass);

  for (const sz of [-widthZ / 2 + 0.02, widthZ / 2 - 0.02]) {
    const sideGlass = new THREE.Mesh(new THREE.PlaneGeometry(depthX - 0.14, heightY - 0.35), glassMat);
    sideGlass.position.set(0, heightY / 2 + 0.05, sz);
    shelter.add(sideGlass);
  }

  const benchSeat = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.07, widthZ - 0.7), woodMat);
  benchSeat.position.set(depthX / 2 - 0.34, 0.48, 0);
  benchSeat.castShadow = true;
  shelter.add(benchSeat);

  const benchBack = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.34, widthZ - 0.7), woodMat);
  benchBack.position.set(depthX / 2 - 0.12, 0.78, 0);
  shelter.add(benchBack);

  for (const lz of [-1.2, 1.2]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.46, 0.08), frameMat);
    leg.position.set(depthX / 2 - 0.34, 0.23, lz);
    shelter.add(leg);
  }

  const timetableMat = new THREE.MeshStandardMaterial({
    map: createTimetableTexture(),
    roughness: 0.45,
  });
  const timetable = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.85, 0.65),
    [frameMat, timetableMat, frameMat, frameMat, frameMat, frameMat]
  );
  timetable.position.set(depthX / 2 - 0.08, 1.48, -1.25);
  shelter.add(timetable);

  const bin = new THREE.Mesh(
    new THREE.CylinderGeometry(0.2, 0.18, 0.68, 10),
    new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.5 })
  );
  bin.position.set(-0.35, 0.34, widthZ / 2 + 0.45);
  bin.castShadow = true;
  shelter.add(bin);

  group.add(shelter);

  // Rotated AABB collider
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  const hx = (depthX * c + widthZ * s) / 2 + 0.2;
  const hz = (depthX * s + widthZ * c) / 2 + 0.2;
  colliders.push({
    minX: cx - hx,
    maxX: cx + hx,
    minZ: cz - hz,
    maxZ: cz + hz,
    label: 'Wiata przystankowa Zarzecze Centrum',
  });

  // Three places on the bench (seat top at 0.515 m above the pad), facing the road (-n)
  BUS_STOP_SEATS.length = 0;
  for (const along of [-1.05, 0, 1.05]) {
    BUS_STOP_SEATS.push({
      x: cx + nx * (depthX / 2 - 0.24) + ux * along,
      y: maxH + 0.13 + 0.515,
      z: cz + nz * (depthX / 2 - 0.24) + uz * along,
      // Facing -n: forward = (-sin h, -cos h) = (-nx, -nz)
      heading: Math.atan2(nx, nz),
    });
  }

  return { x: cx, z: cz, ux, uz, nx, nz, angle };
}

function buildRoadSigns(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  shelterInfo: ShelterPlacement
): void {
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    metalness: 0.65,
    roughness: 0.35,
  });
  const backMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    metalness: 0.5,
    roughness: 0.5,
  });

  const texB33 = createRoadSignTexture('B33');
  const texD6 = createRoadSignTexture('D6');
  const texD1 = createRoadSignTexture('D1');
  const texD15 = createRoadSignTexture('D15');

  const matB33 = new THREE.MeshStandardMaterial({
    map: texB33,
    transparent: true,
    alphaTest: 0.5,
    roughness: 0.4,
  });
  const matD6 = new THREE.MeshStandardMaterial({ map: texD6, roughness: 0.4 });
  const matD1 = new THREE.MeshStandardMaterial({ map: texD1, roughness: 0.4 });
  const matD15 = new THREE.MeshStandardMaterial({ map: texD15, roughness: 0.4 });

  const poleGeo = new THREE.CylinderGeometry(0.045, 0.045, 2.75, 8);
  const squareGeo = new THREE.BoxGeometry(0.76, 0.76, 0.05);
  const diamondGeo = new THREE.BoxGeometry(0.64, 0.64, 0.05);
  const circleGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.04, 24);
  circleGeo.rotateX(Math.PI / 2);
  // CylinderGeometry's top-cap UVs run 90° clockwise from upright after rotateX(PI/2)
  circleGeo.rotateZ(Math.PI / 2);

  type SignSpec = {
    type: 'B33' | 'D6' | 'D1' | 'D15';
    x: number;
    z: number;
    rotY: number;
  };

  const signs: SignSpec[] = [];

  // D-15 right next to the bus shelter
  signs.push({
    type: 'D15',
    x: shelterInfo.x - shelterInfo.nx * 1.15 - shelterInfo.ux * 3.2,
    z: shelterInfo.z - shelterInfo.nz * 1.15 - shelterInfo.uz * 3.2,
    rotY: shelterInfo.angle + Math.PI,
  });

  const isInsideOtherRoad = (px: number, pz: number, ownPolyId: string): boolean => {
    for (const r of ROADS) {
      if (r.id.startsWith(`${ownPolyId}-`)) continue;
      if (pointToSegmentDistance(px, pz, r.x1, r.z1, r.x2, r.z2) < r.width / 2 + 1.0) {
        return true;
      }
    }
    return false;
  };

  const beskidzka = beskidzkaFromCentre(polylines);
  if (beskidzka && beskidzka.points.length >= 5) {
    const placeOnSeg = (
      segIdx: number,
      t: number,
      side: 1 | -1,
      type: 'B33' | 'D6' | 'D1' | 'D15',
      flipFace = false
    ) => {
      const [x1, z1] = beskidzka.points[segIdx];
      const [x2, z2] = beskidzka.points[segIdx + 1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 1) return;
      const ux = dx / len;
      const uz = dz / len;
      const nx = uz;
      const nz = -ux;
      const off = beskidzka.width / 2 + 1.2;
      let sx = x1 + dx * t + nx * side * off;
      let sz = z1 + dz * t + nz * side * off;
      // Never on a junction's corner fillet: slide along the road to the nearest clear spot
      for (let k = 1; k <= 60 && isOnJunctionArea(sx, sz, 0.6); k++) {
        const step = (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * 0.5;
        const tx = x1 + dx * t + ux * step + nx * side * off;
        const tz = z1 + dz * t + uz * step + nz * side * off;
        if (!isOnJunctionArea(tx, tz, 0.6)) {
          sx = tx;
          sz = tz;
        }
      }
      if (isInsideOtherRoad(sx, sz, beskidzka.id)) return;
      signs.push({
        type,
        x: sx,
        z: sz,
        rotY: Math.atan2(ux, uz) + (flipFace ? 0 : Math.PI),
      });
    };

    // B-33 (50 km/h) on northern & southern approaches of ul. Beskidzka
    placeOnSeg(0, 0.15, 1, 'B33', false);
    placeOnSeg(3, 0.78, -1, 'B33', true);

    // D-6 (Crosswalk) near (0, 0) center
    placeOnSeg(0, 0.94, 1, 'D6', false);
    placeOnSeg(1, 0.32, -1, 'D6', true);

    // D-1 (Priority road) along ul. Beskidzka
    placeOnSeg(0, 0.55, 1, 'D1', false);
    placeOnSeg(2, 0.35, -1, 'D1', true);
    placeOnSeg(2, 0.72, 1, 'D1', false);
  }

  for (const s of signs) {
    const sg = new THREE.Group();
    // Sunk slightly so the pole doesn't float on slopes
    sg.position.set(s.x, getTerrainHeight(s.x, s.z) - 0.05, s.z);
    sg.rotation.y = s.rotY;

    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = 1.375;
    pole.castShadow = true;
    sg.add(pole);

    if (s.type === 'B33') {
      const disc = new THREE.Mesh(circleGeo, [backMat, matB33, backMat]);
      disc.position.set(0, 2.45, 0.04);
      disc.castShadow = true;
      sg.add(disc);
    } else if (s.type === 'D1') {
      const board = new THREE.Mesh(diamondGeo, [
        backMat,
        backMat,
        backMat,
        backMat,
        matD1,
        backMat,
      ]);
      board.position.set(0, 2.45, 0.04);
      board.rotation.z = Math.PI / 4;
      board.castShadow = true;
      sg.add(board);
    } else {
      const faceMat = s.type === 'D6' ? matD6 : matD15;
      const board = new THREE.Mesh(squareGeo, [
        backMat,
        backMat,
        backMat,
        backMat,
        faceMat,
        backMat,
      ]);
      board.position.set(0, 2.45, 0.04);
      board.castShadow = true;
      sg.add(board);
    }

    group.add(sg);
  }
}

/**
 * 2 yellow-and-black speed bumps (progi zwalniające) placed on actual ul. Plażowa & ul. Kościelna midpoints.
 */
function buildSpeedBumps(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  speedBumps: SpeedBump[]
): void {
  const bumpMat = new THREE.MeshStandardMaterial({
    map: createSpeedBumpTexture(),
    roughness: 0.78,
    metalness: 0.05,
  });

  const placeBumpOnRoad = (roadKeyword: string, segIndex: number) => {
    const poly = polylines.find((p) => p.name.includes(roadKeyword) && p.points.length > segIndex + 1);
    if (!poly) return;

    const [x1, z1] = poly.points[segIndex];
    const [x2, z2] = poly.points[segIndex + 1];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 2) return;

    const mx = (x1 + x2) / 2;
    const mz = (z1 + z2) / 2;
    const bumpWidth = Math.max(4.6, poly.width - 0.6);

    // Half-cylinder dome arching upward (+Y) and spanning across the road width
    const geo = new THREE.CylinderGeometry(
      0.48,
      0.48,
      bumpWidth,
      12,
      1,
      false,
      Math.PI / 2,
      Math.PI
    );
    geo.rotateX(Math.PI / 2);
    geo.scale(1, 0.24, 1);

    const mesh = new THREE.Mesh(geo, bumpMat);
    mesh.position.set(mx, getTerrainHeight(mx, mz) + ROAD_SURFACE_LIFT.secondary, mz);
    // Yaw: cylinder span perpendicular to road segment direction; then tilt to the terrain normal
    const up = new THREE.Vector3(0, 1, 0);
    const yaw = new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(dx, dz) - Math.PI / 2);
    const n = getTerrainNormal(mx, mz);
    mesh.quaternion
      .setFromUnitVectors(up, new THREE.Vector3(n.nx, n.ny, n.nz))
      .multiply(yaw);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    speedBumps.push({ x: mx, z: mz, radius: bumpWidth * 0.55 });
  };

  placeBumpOnRoad('Plażowa', 1);
  placeBumpOnRoad('Kościelna', 1);
}

/**
 * Builds the paved drivable forecourt ("plac") in front of Dino & OSP Zarzecze:
 *  - Terrain-conforming kostka brukowa paving seamlessly connected to ul. Beskidzka
 *  - Painted white customer parking bays in front of Dino
 *  - Yellow "WYJAZD POŻAROWY" no-parking zone in front of OSP Zarzecze's garage doors
 *  - Flush concrete edging along the outer grass perimeter (open driveway on ul. Beskidzka)
 */
function buildDinoOspPlaza(group: THREE.Group): void {
  const { front, ospApron, toWorld } = DINO_OSP_PLAZA;
  const surfaceLift = ROAD_SURFACE_LIFT.secondary - 0.008;
  const lineLift = ROAD_SURFACE_LIFT.secondary + 0.012;

  const paverMat = createPaverMaterial();
  paverMat.color.setHex(0xc8cdd4); // slightly darker parking-lot kostka brukowa
  paverMat.polygonOffset = true;
  paverMat.polygonOffsetFactor = -1;
  paverMat.polygonOffsetUnits = -1;

  const whitePaintMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.72,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const yellowPaintMat = new THREE.MeshStandardMaterial({
    color: 0xfacc15,
    roughness: 0.68,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const edgeCurbMat = makeMasonry(
    new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.88, metalness: 0.02 }),
    { grain: 0.2, streak: 0.1 }
  );

  /** Builds a terrain-conforming subdivided quad in plaza (u, v) coordinates. */
  const addPavedQuad = (
    u0: number,
    u1: number,
    v0: number,
    v1: number,
    lift: number,
    mat: THREE.Material,
    step = 2.0,
    uvScale = 0.55
  ) => {
    const nu = Math.max(1, Math.round((u1 - u0) / step));
    const nv = Math.max(1, Math.round((v1 - v0) / step));
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iv = 0; iv <= nv; iv++) {
      const v = v0 + ((v1 - v0) * iv) / nv;
      for (let iu = 0; iu <= nu; iu++) {
        const u = u0 + ((u1 - u0) * iu) / nu;
        const [wx, wz] = toWorld(u, v);
        const wy = getTerrainHeight(wx, wz) + lift;
        const n = getTerrainNormal(wx, wz);
        positions.push(wx, wy, wz);
        normals.push(n.nx, n.ny, n.nz);
        uvs.push(u * uvScale, v * uvScale);
      }
    }

    const row = nu + 1;
    for (let iv = 0; iv < nv; iv++) {
      for (let iu = 0; iu < nu; iu++) {
        const a = iv * row + iu;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, b, d, a, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  // 1. Main paved forecourt (Dino parking + entrance off ul. Beskidzka) & OSP apron
  addPavedQuad(front.uMin, front.uMax, front.vMin, front.vMax, surfaceLift, paverMat, 2.0, 0.55);
  addPavedQuad(
    ospApron.uMin,
    ospApron.uMax,
    front.vMax, // starts cleanly where front ends so no double-layer overlap
    ospApron.vMax,
    surfaceLift,
    paverMat,
    2.0,
    0.55
  );

  // 2. Painted white customer parking bays facing Dino's storefront (6 stalls, 2.7m wide x 5.2m deep)
  const stallStartU = -10.8;
  const stallWidth = 2.7;
  const stallCount = 6;
  const stallV0 = 12.6;
  const stallV1 = 17.8;
  const lineW = 0.14;
  for (let i = 0; i <= stallCount; i++) {
    const u = stallStartU + i * stallWidth;
    addPavedQuad(u - lineW / 2, u + lineW / 2, stallV0, stallV1, lineLift, whitePaintMat, 2.5, 1);
  }
  // Front wheel-stop baseline along the stalls
  addPavedQuad(
    stallStartU - lineW / 2,
    stallStartU + stallCount * stallWidth + lineW / 2,
    stallV1 - lineW / 2,
    stallV1 + lineW / 2,
    lineLift,
    whitePaintMat,
    2.5,
    1
  );

  // 3. Yellow "WYJAZD POŻAROWY" safety box in front of OSP Zarzecze's two red garage doors
  const ospBoxU0 = 11.4;
  const ospBoxU1 = 24.6;
  const ospBoxV0 = 36.2;
  const ospBoxV1 = 42.6;
  const yw = 0.18;
  addPavedQuad(ospBoxU0, ospBoxU1, ospBoxV0, ospBoxV0 + yw, lineLift, yellowPaintMat, 2.5, 1);
  addPavedQuad(ospBoxU0, ospBoxU1, ospBoxV1 - yw, ospBoxV1, lineLift, yellowPaintMat, 2.5, 1);
  addPavedQuad(ospBoxU0, ospBoxU0 + yw, ospBoxV0, ospBoxV1, lineLift, yellowPaintMat, 2.5, 1);
  addPavedQuad(ospBoxU1 - yw, ospBoxU1, ospBoxV0, ospBoxV1, lineLift, yellowPaintMat, 2.5, 1);
  // Subtle yellow stripes inside the fire-truck staging box
  for (let u = ospBoxU0 + 2.2; u < ospBoxU1 - 1.2; u += 2.2) {
    addPavedQuad(u - 0.08, u + 0.08, ospBoxV0 + 0.3, ospBoxV1 - 0.3, lineLift, yellowPaintMat, 3.0, 1);
  }

  // 4. Low flush concrete border edging along outer grass edges (leaving ul. Beskidzka open)
  const cw = 0.24;
  const curbLift = ROAD_SURFACE_LIFT.secondary + 0.025;
  addPavedQuad(front.uMin - cw, front.uMin, front.vMin + 1.0, front.vMax, curbLift, edgeCurbMat, 2.5, 0.5);
  addPavedQuad(front.uMax, front.uMax + cw, front.vMin + 1.0, ospApron.vMax, curbLift, edgeCurbMat, 2.5, 0.5);
  addPavedQuad(ospApron.uMin - cw, ospApron.uMin, front.vMax, ospApron.vMax, curbLift, edgeCurbMat, 2.5, 0.5);
  addPavedQuad(ospApron.uMin - cw, ospApron.uMax + cw, ospApron.vMax, ospApron.vMax + cw, curbLift, edgeCurbMat, 2.5, 0.5);
}
