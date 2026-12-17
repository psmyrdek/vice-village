import { dustWithSnow } from './SnowCover';
import { assetUrl } from '../assetUrl';
import * as THREE from 'three';
import { freezeStatic, unfreeze } from './sceneGraph';
import {
  BASIN_RIVERS,
  CHUNK_SIZE,
  ColliderBox,
  OSM_BUILDINGS,
  OSM_POLYLINES,
  RADAR_LOCAL_ROADS,
  RADAR_LOOP_ROADS,
  TERRAIN_TILE_BOUNDS,
  WORLD_BOUNDS,
  getTerrainHeight,
  isOnAnyJunction,
  isPointInLake,
  signedLakeDistance,
} from './mapData';
import { CORRIDOR_HALF_WIDTH, PRZEGIBEK_ROUTE } from './przegibekCorridor';
import { CORRIDORS, SUMMITS } from './corridors';
import { isOnSummitScenery } from './summitFootprints';
import { signedUpperReservoirDistance } from './upperReservoir';
import { basinRoadNetwork } from './roadNetwork';
import { TRAIL_PLAY_HALF, forEachTrailSegment } from './mtbTrails';
import { isOnDamStructure } from './tresnaDam';
import { forEachRailSegment } from './railLine';
import { loadBasinLandcover, sampleBasinLandcover } from './basinLandcover';
import {
  TreeInstance,
  TreeSpecies,
  pickTreeSpecies,
  treeMaterial,
  treeVariantGeometry,
  treeScale,
  treeVariantOf,
  treeVariants,
  writeTreeInstance,
} from './TreeBuilder';
import { type JobStep, StreamScheduler } from './StreamScheduler';
import { QUALITY } from '../quality';

/**
 * Trees everywhere outside the Zarzecze core (which has its own LiDAR trees, ZarzeczeWorld):
 *  - measured crowns from GUGiK LiDAR wherever the 1 m tiles exist (villages, gardens, hedgerows
 *    and riverbanks of the basin and the corridor: public/forest/basin-trees.json from
 *    scripts/bake-basin-trees.mjs), with their real height and crown;
 *  - woods from the land cover map (basin-landcover.png, OpenStreetMap forest) everywhere else,
 *    one tree per ~7.5 m, spruce taking over higher up as on the real Beskid slopes.
 * The same species, geometry, material and variety as the core's trees (TreeBuilder.ts), and
 * solid like them inside the playable area.
 *
 * Streamed per 800 m tile (the terrain tile grid) in the 3×3 tiles around the mover, each tile a
 * sliced job on the StreamScheduler. Drawn in two levels of detail by distance from the camera,
 * decided per tree in the vertex shader so the switch is a circle, not a cell edge:
 *  - near (NEAR_R): the full species models, per species variant per 200 m cell, casting shadows;
 *  - far (to FAR_R): one cheap crown per tree (a double cone for conifers, a lumpy ball for
 *    broadleaves) per 400 m cell, every other tree dropped past THIN_R and the rest made a little
 *    wider. Past FAR_R the terrain draws the canopy (TERRAIN_BODY, CANOPY_NEAR) and the distant
 *    relief continues it.
 * The mobile tier draws the same trees with shorter LOD radii.
 */

const MOBILE = QUALITY.name === 'mobile';
export const FOREST_NEAR_R = MOBILE ? 170 : 260;
export const FOREST_FAR_R = MOBILE ? 680 : 950;
const THIN_R = MOBILE ? 320 : 460;
const SPACING = 7.5;
const NEAR_CELL = 200;
/** One build job: a 400 m square (a quarter of a terrain tile), its far crowns one mesh per class. */
const UNIT = 400;
const FAR_CELL = UNIT;
const PLAY_RES = 10;
const CORE_HALF = 1200;
const CLEAR_RES = 2; // m per clearance cell
const COLLIDER_CELL = 50;

function hash(a: number, b: number, c = 0): number {
  const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return s - Math.floor(s);
}
function valueNoise(x: number, z: number, cell: number, seed: number): number {
  const fx = x / cell, fz = z / cell;
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const tx = fx - ix, tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const a = hash(ix, iz, seed), b = hash(ix + 1, iz, seed), c = hash(ix, iz + 1, seed), d = hash(ix + 1, iz + 1, seed);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

interface BasinTreesFile {
  coverCell: number;
  tiles: Map<string, Array<[number, number, number, number, number]>>;
  covered: Map<string, Uint8Array>;
}

/** public/forest/basin-trees.bin, see scripts/bake-basin-trees.mjs for the layout. */
function parseBasinTrees(buf: ArrayBuffer): BasinTreesFile {
  const v = new DataView(buf);
  const out: BasinTreesFile = { coverCell: 50, tiles: new Map(), covered: new Map() };
  let o = 4;
  const tiles = v.getUint32(0, true);
  for (let t = 0; t < tiles; t++) {
    const cx = v.getInt16(o, true);
    const cz = v.getInt16(o + 2, true);
    const n = v.getUint32(o + 4, true);
    o += 8;
    const key = `${cx}_${cz}`;
    out.covered.set(key, new Uint8Array(buf.slice(o, o + 32)));
    o += 32;
    const list: Array<[number, number, number, number, number]> = [];
    for (let i = 0; i < n; i++, o += 7) {
      list.push([
        cx * CHUNK_SIZE + v.getUint16(o, true) / 2,
        cz * CHUNK_SIZE + v.getUint16(o + 2, true) / 2,
        v.getUint8(o + 6),
        v.getUint8(o + 4) / 2,
        v.getUint8(o + 5) / 2,
      ]);
    }
    out.tiles.set(key, list);
  }
  return out;
}

interface ForestTile {
  key: string;
  group: THREE.Group;
  nearCells: Array<{ cx: number; cz: number; group: THREE.Group }>;
  farCells: Array<{ cx: number; cz: number; group: THREE.Group }>;
  colliders: Map<number, ColliderBox[]>;
  trees: number;
}

// ---------------------------------------------------------------------------------------------
// Materials and the far LOD geometry
// ---------------------------------------------------------------------------------------------
const lodUniforms = {
  uNearR: { value: FOREST_NEAR_R },
  uThinR: { value: THIN_R },
};

/** `near`: drop instances past uNearR; `far`: drop them inside it, thin them past uThinR. */
function lodMaterial(base: THREE.MeshStandardMaterial, mode: 'near' | 'far', key: string): THREE.MeshStandardMaterial {
  const mat = base.clone();
  // Far proxies are already smaller than the leaf pattern. Match its mean tint.
  if (mode === 'far') {
    mat.map = null;
    mat.alphaTest = 0;
    mat.color.setRGB(0.49, 0.44, 0.52);
  }
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lodUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uNearR;\nuniform float uThinR;')
      .replace(
        '#include <begin_vertex>',
        mode === 'near'
          ? /* glsl */ `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  vec3 vvTree = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  if ( distance( vvTree.xz, cameraPosition.xz ) > uNearR ) transformed = vec3( 0.0 );
}
#endif`
          : /* glsl */ `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  vec3 vvTree = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  float vvD = distance( vvTree.xz, cameraPosition.xz );
  float vvPick = fract( sin( dot( vvTree.xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  if ( vvD < uNearR || ( vvD > uThinR && vvPick < 0.5 ) ) transformed = vec3( 0.0 );
  else if ( vvD > uThinR ) transformed.xz *= 1.3;
}
#endif`
      );
  };
  mat.customProgramCacheKey = () => key;
  dustWithSnow(mat);
  return mat;
}

let nearMat: THREE.MeshStandardMaterial | null = null;
let farMat: THREE.MeshStandardMaterial | null = null;
function materials(): { near: THREE.MeshStandardMaterial; far: THREE.MeshStandardMaterial } {
  if (!nearMat) nearMat = lodMaterial(treeMaterial(), 'near', 'vv-forest-near');
  if (!farMat) farMat = lodMaterial(treeMaterial(), 'far', 'vv-forest-far');
  return { near: nearMat, far: farMat };
}

function rampColors(geo: THREE.BufferGeometry, low: string, high: string): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position;
  const a = new THREE.Color(low);
  const b = new THREE.Color(high);
  const c = new THREE.Color();
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    c.copy(a).lerp(b, THREE.MathUtils.clamp(pos.getY(i), 0, 1));
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** Far crowns in unit size: instance scale = (crown radius, height, crown radius). */
let farGeos: { conifer: THREE.BufferGeometry; broad: THREE.BufferGeometry } | null = null;
function farGeometry(): { conifer: THREE.BufferGeometry; broad: THREE.BufferGeometry } {
  if (farGeos) return farGeos;
  const lower = new THREE.ConeGeometry(1, 0.62, 6, 1);
  lower.translate(0, 0.12 + 0.31, 0);
  const upper = new THREE.ConeGeometry(0.66, 0.5, 6, 1);
  upper.translate(0, 0.5 + 0.25, 0);
  const merged = new THREE.BufferGeometry();
  const a = lower.toNonIndexed();
  const b = upper.toNonIndexed();
  const pos = new Float32Array(a.attributes.position.array.length + b.attributes.position.array.length);
  pos.set(a.attributes.position.array as Float32Array, 0);
  pos.set(b.attributes.position.array as Float32Array, a.attributes.position.array.length);
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const conifer = rampColors(merged, '#163f27', '#3a7a4c');
  const ball = new THREE.IcosahedronGeometry(1, 0);
  ball.scale(1, 0.5, 1);
  ball.translate(0, 0.6, 0);
  const broad = rampColors(ball, '#2f6a2b', '#78ac48');
  for (const g of [conifer, broad]) {
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
  farGeos = { conifer, broad };
  return farGeos;
}

const isConiferSpecies = (s: TreeSpecies) => s === 'spruce' || s === 'pine';

// ---------------------------------------------------------------------------------------------

/** Marks the cells of a `n`×`n` raster (cell `res`, corner x0, z0) within `r` of segment a–b. */
function stampSegment(grid: Uint8Array, n: number, res: number, x0: number, z0: number, ax: number, az: number, bx: number, bz: number, r: number): void {
  const size = n * res;
  if (Math.max(ax, bx) < x0 - r || Math.min(ax, bx) > x0 + size + r) return;
  if (Math.max(az, bz) < z0 - r || Math.min(az, bz) > z0 + size + r) return;
  const c0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - x0) / res));
  const c1 = Math.min(n - 1, Math.floor((Math.max(ax, bx) + r - x0) / res));
  const r0 = Math.max(0, Math.floor((Math.min(az, bz) - r - z0) / res));
  const r1 = Math.min(n - 1, Math.floor((Math.max(az, bz) + r - z0) / res));
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz || 1;
  const rr = r * r;
  for (let row = r0; row <= r1; row++) {
    const pz = z0 + (row + 0.5) * res;
    for (let col = c0; col <= c1; col++) {
      const i = row * n + col;
      if (grid[i]) continue;
      const px = x0 + (col + 0.5) * res;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
      const ex = px - ax - t * dx;
      const ez = pz - az - t * dz;
      if (ex * ex + ez * ez < rr) grid[i] = 1;
    }
  }
}

/** Every segment that keeps trees off it, with its clearance radius, bucketed per unit (built once). */
let clearSegs: Map<string, number[]> | null = null;
function clearSegmentsFor(x0: number, z0: number): number[] {
  if (!clearSegs) {
    clearSegs = new Map();
    const all: number[] = [];
    const line = (pts: ReadonlyArray<readonly number[]>, r: number) => {
      for (let i = 0; i < pts.length - 1; i++) all.push(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r);
    };
    // Every chunk's roads at once (basinRoadIndex.json), so a road stored in a neighbouring chunk clears too
    for (const road of basinRoadNetwork().roads) line(road.points, road.width * 0.5 + 4.5);
    for (const p of OSM_POLYLINES) line(p.points, p.width * 0.5 + 4.5);
    for (const r of RADAR_LOOP_ROADS) line(r.points, r.width * 0.5 + 4.5);
    for (const r of RADAR_LOCAL_ROADS) line(r.points, r.width * 0.5 + 4);
    // (the other corridors are chunk roads, in the network above)
    line(PRZEGIBEK_ROUTE, 11);
    for (const s of SUMMITS) if (s.id !== 'przegibek') all.push(s.x - 0.01, s.z, s.x + 0.01, s.z, s.radius + 5);
    for (const rv of BASIN_RIVERS) line(rv.points, rv.width * 0.6 + 4);
    forEachTrailSegment((ax, az, bx, bz) => all.push(ax, az, bx, bz, TRAIL_PLAY_HALF + 2));
    // Line 139's track bed, its embankment and the overhead line's masts, map-wide (railLine.ts)
    forEachRailSegment((ax, az, bx, bz) => all.push(ax, az, bx, bz, 8));
    for (let k = 0; k < all.length; k += 5) {
      const r = all[k + 4];
      const u0 = Math.floor((Math.min(all[k], all[k + 2]) - r) / UNIT);
      const u1 = Math.floor((Math.max(all[k], all[k + 2]) + r) / UNIT);
      const v0 = Math.floor((Math.min(all[k + 1], all[k + 3]) - r) / UNIT);
      const v1 = Math.floor((Math.max(all[k + 1], all[k + 3]) + r) / UNIT);
      for (let u = u0; u <= u1; u++) {
        for (let v = v0; v <= v1; v++) {
          const key = `${u}_${v}`;
          const list = clearSegs.get(key) ?? clearSegs.set(key, []).get(key)!;
          list.push(all[k], all[k + 1], all[k + 2], all[k + 3], r);
        }
      }
    }
  }
  return clearSegs.get(`${Math.round(x0 / UNIT)}_${Math.round(z0 / UNIT)}`) ?? [];
}

/** Building footprints `[x, z, w, d, rot]` keeping trees `BUILDING_PAD` off them, bucketed per unit. */
const BUILDING_PAD = 3;
let footprints: Map<string, number[][]> | null = null;
function indexFootprints(rows: ReadonlyArray<readonly number[]>): void {
  footprints = new Map();
  const all: number[][] = rows.map((r) => [r[0], r[1], r[2], r[3], r[4]]);
  // The core's own footprints too: units on the core's edge reach into it
  for (const b of OSM_BUILDINGS) all.push([b.x, b.z, b.w, b.d, b.rot]);
  for (const b of all) {
    const r = Math.hypot(b[2], b[3]) * 0.5 + BUILDING_PAD;
    for (let u = Math.floor((b[0] - r) / UNIT); u <= Math.floor((b[0] + r) / UNIT); u++) {
      for (let v = Math.floor((b[1] - r) / UNIT); v <= Math.floor((b[1] + r) / UNIT); v++) {
        const key = `${u}_${v}`;
        (footprints.get(key) ?? footprints.set(key, []).get(key)!).push(b);
      }
    }
  }
}

/** Marks the cells of the raster inside footprint b (local x along (cos rot, sin rot)) grown by `pad`. */
function stampFootprint(grid: Uint8Array, n: number, res: number, x0: number, z0: number, b: number[], pad: number): void {
  const [bx, bz, w, d, rot] = b;
  const hw = w * 0.5 + pad, hd = d * 0.5 + pad;
  const r = Math.hypot(hw, hd);
  const c0 = Math.max(0, Math.floor((bx - r - x0) / res)), c1 = Math.min(n - 1, Math.floor((bx + r - x0) / res));
  const r0 = Math.max(0, Math.floor((bz - r - z0) / res)), r1 = Math.min(n - 1, Math.floor((bz + r - z0) / res));
  const cs = Math.cos(rot), sn = Math.sin(rot);
  for (let row = r0; row <= r1; row++) {
    const dz = z0 + (row + 0.5) * res - bz;
    for (let col = c0; col <= c1; col++) {
      const dx = x0 + (col + 0.5) * res - bx;
      if (Math.abs(dx * cs + dz * sn) < hw && Math.abs(-dx * sn + dz * cs) < hd) grid[row * n + col] = 1;
    }
  }
}

export class ForestStreamer {
  public readonly group = new THREE.Group();
  private readonly tiles = new Map<string, ForestTile>();
  private readonly jobs = new Set<string>();
  private lidar: BasinTreesFile | null = null;
  private ready = false;
  private lastCx = Number.NaN;
  private lastCz = Number.NaN;
  private lastCamX = Number.NaN;
  private lastCamZ = Number.NaN;
  /** Hidden stand-ins for the programs the forest draws with (compiled by the boot prewarm). */
  private readonly prewarm = new THREE.Group();

  constructor(private readonly scheduler: StreamScheduler) {
    this.group.name = 'forest';
    // The clearance index once, behind the loading screen
    clearSegmentsFor(0, 0);
    const { near, far } = materials();

    for (const [mat, shadow] of [[near, true], [far, false]] as const) {
      for (const receive of [true, false]) {
        // The near shader needs crown UVs and both variants use instance tint.
        const geo = shadow ? treeVariantGeometry('spruce', 0) : farGeometry().conifer;
        const m = new THREE.InstancedMesh(geo, mat, 1);
        m.setColorAt(0, WHITE);
        m.castShadow = shadow;
        m.receiveShadow = receive;
        this.prewarm.add(m);
      }
    }
    this.prewarm.visible = false;
    this.prewarm.name = 'forest-prewarm';
    this.group.add(this.prewarm);
    void Promise.all([
      loadBasinLandcover(),
      fetch(assetUrl('forest/basin-trees.bin'))
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((b) => (b ? parseBasinTrees(b) : null))
        .catch(() => null),
      // Every building on the map (the chunks' and the outer villages'), not only a chunk's own
      fetch(assetUrl('chunks/map-buildings.json'))
        .then((r) => (r.ok ? (r.json() as Promise<number[][]>) : []))
        .catch(() => [] as number[][]),
    ]).then(([, lidar, buildings]) => {
      indexFootprints(Array.isArray(buildings) ? buildings : []);
      this.lidar = lidar ?? { coverCell: 50, tiles: new Map(), covered: new Map() };
      this.ready = true;
      this.lastCx = Number.NaN;
    });
  }

  /** Trees standing (debug). */
  public get stats(): { tiles: number; trees: number; meshes: number } {
    let trees = 0;
    let meshes = 0;
    for (const t of this.tiles.values()) {
      trees += t.trees;
      t.group.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) meshes++;
      });
    }
    return { tiles: this.tiles.size, trees, meshes };
  }

  /** Plans the tiles around the mover; shows the cells the camera needs. Once a frame. */
  public update(moverX: number, moverZ: number, camX: number, camZ: number): void {
    if (!this.ready) return;
    const pcx = Math.floor(moverX / CHUNK_SIZE);
    const pcz = Math.floor(moverZ / CHUNK_SIZE);
    if (pcx !== this.lastCx || pcz !== this.lastCz) {
      this.lastCx = pcx;
      this.lastCz = pcz;
      this.plan(pcx, pcz);
      this.lastCamX = Number.NaN;
    }
    if (!(Math.hypot(camX - this.lastCamX, camZ - this.lastCamZ) < 15)) {
      this.lastCamX = camX;
      this.lastCamZ = camZ;
      for (const t of this.tiles.values()) this.showCells(t, camX, camZ);
    }
  }

  /** Tree colliders within `pad` of (x, z) (inside the playable area only). */
  public collect(x: number, z: number, pad: number, out: ColliderBox[]): void {
    const c0 = Math.floor((x - pad) / COLLIDER_CELL), c1 = Math.floor((x + pad) / COLLIDER_CELL);
    const r0 = Math.floor((z - pad) / COLLIDER_CELL), r1 = Math.floor((z + pad) / COLLIDER_CELL);
    for (const t of this.tiles.values()) {
      if (t.colliders.size === 0) continue;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const list = t.colliders.get(c * 100003 + r);
          if (list) for (const b of list) out.push(b);
        }
      }
    }
  }

  private plan(pcx: number, pcz: number): void {
    // The 400 m units of the 3×3 terrain tiles around the mover
    const wanted = new Set<string>();
    const per = CHUNK_SIZE / UNIT;
    for (let uz = (pcz - 1) * per; uz < (pcz + 2) * per; uz++) {
      for (let ux = (pcx - 1) * per; ux < (pcx + 2) * per; ux++) {
        const x0 = ux * UNIT;
        const z0 = uz * UNIT;
        if (x0 + UNIT <= TERRAIN_TILE_BOUNDS.minX || x0 >= TERRAIN_TILE_BOUNDS.maxX) continue;
        if (z0 + UNIT <= TERRAIN_TILE_BOUNDS.minZ || z0 >= TERRAIN_TILE_BOUNDS.maxZ) continue;
        // Entirely inside the core: its own LiDAR trees
        if (x0 >= -CORE_HALF && x0 + UNIT <= CORE_HALF && z0 >= -CORE_HALF && z0 + UNIT <= CORE_HALF) continue;
        wanted.add(`${ux}_${uz}`);
      }
    }
    for (const [key, t] of [...this.tiles.entries()]) {
      if (wanted.has(key)) continue;
      this.group.remove(t.group);
      unfreeze(t.group);
      t.group.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
      });
      this.tiles.delete(key);
    }
    for (const id of [...this.jobs]) {
      if (!wanted.has(id.slice('forest:'.length))) {
        this.scheduler.cancel(id);
        this.jobs.delete(id);
      }
    }
    for (const key of wanted) {
      const id = `forest:${key}`;
      if (this.tiles.has(key) || this.jobs.has(id)) continue;
      const [ux, uz] = key.split('_').map(Number);
      const x0 = ux * UNIT;
      const z0 = uz * UNIT;
      const pad = CORRIDOR_HALF_WIDTH + 20;
      const touchesPlay =
        (x0 < WORLD_BOUNDS.maxX && x0 + UNIT > WORLD_BOUNDS.minX && z0 < WORLD_BOUNDS.maxZ && z0 + UNIT > WORLD_BOUNDS.minZ) ||
        CORRIDORS.some((c) => c.route.some(([x, z]) => x > x0 - pad && x < x0 + UNIT + pad && z > z0 - pad && z < z0 + UNIT + pad));
      this.jobs.add(id);
      this.scheduler.add({
        id,
        kind: 'forest',
        event: 'scenery',
        minX: x0,
        minZ: z0,
        maxX: x0 + UNIT,
        maxZ: z0 + UNIT,
        // Its trees are solid inside the playable area
        solid: touchesPlay,
        rank: 3,
        start: () => this.buildUnit(ux, uz, id),
        cancel: () => this.jobs.delete(id),
      });
    }
  }

  private showCells(t: ForestTile, camX: number, camZ: number): void {
    const dist = (cx: number, cz: number, size: number) =>
      Math.hypot(Math.max(cx - camX, 0, camX - (cx + size)), Math.max(cz - camZ, 0, camZ - (cz + size)));
    for (const c of t.nearCells) c.group.visible = dist(c.cx, c.cz, NEAR_CELL) < FOREST_NEAR_R + 20;
    for (const c of t.farCells) c.group.visible = dist(c.cx, c.cz, FAR_CELL) < FOREST_FAR_R;
  }

  /** Clearance raster of the unit (2 m): roads, the Przegibek road, rivers, the MTB trails, the railway, buildings. */
  private *clearance(x0: number, z0: number, out: { grid: Uint8Array | null }): JobStep {
    const n = UNIT / CLEAR_RES;
    const grid = new Uint8Array(n * n);
    const segs = clearSegmentsFor(x0, z0);
    for (let k = 0; k < segs.length; k += 5) {
      stampSegment(grid, n, CLEAR_RES, x0, z0, segs[k], segs[k + 1], segs[k + 2], segs[k + 3], segs[k + 4]);
      if (k % 200 === 195) yield;
    }
    const houses = footprints?.get(`${Math.round(x0 / UNIT)}_${Math.round(z0 / UNIT)}`) ?? [];
    for (let k = 0; k < houses.length; k++) {
      stampFootprint(grid, n, CLEAR_RES, x0, z0, houses[k], BUILDING_PAD);
      if (k % 60 === 59) yield;
    }
    out.grid = grid;
  }

  /** Where the movers can go within the unit (10 m cells): the basin rectangle, the corridors, the trails. */
  private *playable(x0: number, z0: number, out: { grid: Uint8Array | null }): JobStep {
    const n = UNIT / PLAY_RES;
    const grid = new Uint8Array(n * n);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const x = x0 + (c + 0.5) * PLAY_RES;
        const z = z0 + (r + 0.5) * PLAY_RES;
        if (x >= WORLD_BOUNDS.minX && x <= WORLD_BOUNDS.maxX && z >= WORLD_BOUNDS.minZ && z <= WORLD_BOUNDS.maxZ) grid[r * n + c] = 1;
      }
    }
    // Whole cells count: a tree in a cell that touches a corridor or a trail is solid
    for (const { route } of CORRIDORS) {
      for (let i = 0; i < route.length - 1; i++) {
        stampSegment(grid, n, PLAY_RES, x0, z0, route[i][0], route[i][1], route[i + 1][0], route[i + 1][1], CORRIDOR_HALF_WIDTH + PLAY_RES * 0.75);
      }
    }
    yield;
    let k = 0;
    const trails: number[] = [];
    forEachTrailSegment((ax, az, bx, bz) => trails.push(ax, az, bx, bz));
    for (; k < trails.length; k += 4) {
      stampSegment(grid, n, PLAY_RES, x0, z0, trails[k], trails[k + 1], trails[k + 2], trails[k + 3], TRAIL_PLAY_HALF + PLAY_RES * 0.75);
      if (k % 400 === 396) yield;
    }
    out.grid = grid;
  }

  private *buildUnit(ux: number, uz: number, id: string): JobStep {
    const key = `${ux}_${uz}`;
    const x0 = ux * UNIT;
    const z0 = uz * UNIT;
    const clearOut: { grid: Uint8Array | null } = { grid: null };
    yield* this.clearance(x0, z0, clearOut);
    const clear = clearOut.grid!;
    const cn = UNIT / CLEAR_RES;
    yield;
    const playOut: { grid: Uint8Array | null } = { grid: null };
    yield* this.playable(x0, z0, playOut);
    const play = playOut.grid!;
    const pn = UNIT / PLAY_RES;
    yield;

    // The LiDAR file is per 800 m terrain tile
    const tcx = Math.floor(x0 / CHUNK_SIZE);
    const tcz = Math.floor(z0 / CHUNK_SIZE);
    const tx0 = tcx * CHUNK_SIZE;
    const tz0 = tcz * CHUNK_SIZE;
    const lidarTrees = (this.lidar?.tiles.get(`${tcx}_${tcz}`) ?? []).filter(
      (t) => t[0] >= x0 && t[0] < x0 + UNIT && t[1] >= z0 && t[1] < z0 + UNIT
    );
    const cover = this.lidar?.covered.get(`${tcx}_${tcz}`) ?? null;
    const coverCell = this.lidar?.coverCell ?? 50;
    const coverN = CHUNK_SIZE / coverCell;
    const covered = (x: number, z: number): boolean => {
      if (!cover) return false;
      const c = Math.floor((x - tx0) / coverCell);
      const r = Math.floor((z - tz0) / coverCell);
      if (c < 0 || r < 0 || c >= coverN || r >= coverN) return false;
      const i = r * coverN + c;
      return (cover[i >> 3] & (1 << (i & 7))) !== 0;
    };
    const blocked = (x: number, z: number): boolean => {
      if (Math.abs(x) < CORE_HALF && Math.abs(z) < CORE_HALF) return true;
      const c = Math.floor((x - x0) / CLEAR_RES);
      const r = Math.floor((z - z0) / CLEAR_RES);
      if (c >= 0 && r >= 0 && c < cn && r < cn && clear[r * cn + c]) return true;
      if (isPointInLake(x, z) || signedLakeDistance(x, z) > -8) return true;
      // The paved inner slope and the crest road of the reservoir on Żar
      if (signedUpperReservoirDistance(x, z) > -14 || isOnSummitScenery(x, z, 2)) return true;
      if (isOnAnyJunction(x, z, 2.5) || isOnDamStructure(x, z)) return true;
      return false;
    };

    const trees: TreeInstance[] = [];
    // 1. Measured crowns
    for (let i = 0; i < lidarTrees.length; i++) {
      const [x, z, conifer, h, crown] = lidarTrees[i];
      if (blocked(x, z)) continue;
      const lc = sampleBasinLandcover(x, z);
      const species = pickTreeSpecies(x, z, {
        conifer: conifer === 1,
        nearWater: signedLakeDistance(x, z) > -45,
        nearBuilding: lc.built > 0.3,
        height: h,
      });
      trees.push({ x, y: getTerrainHeight(x, z), z, species, h, crown });
      if (i % 80 === 79) yield;
    }
    yield;

    // 2. Woods from the land cover map, where the LiDAR did not look
    // A global lattice, so neighbouring units meet without a seam. A point belongs to the unit its
    // jittered position falls in (one row and column either side are looked at): the clearance
    // raster covers only this unit, so a point jittered over its edge would miss the roads and
    // trails there
    const i0 = Math.ceil(x0 / SPACING - 0.5) - 1;
    const i1 = Math.ceil((x0 + UNIT) / SPACING - 0.5) + 1;
    const j0 = Math.ceil(z0 / SPACING - 0.5) - 1;
    const j1 = Math.ceil((z0 + UNIT) / SPACING - 0.5) + 1;
    for (let j = j0; j < j1; j++) {
      for (let i = i0; i < i1; i++) {
        const x = (i + 0.5 + (hash(i, j, 1) - 0.5) * 0.8) * SPACING;
        const z = (j + 0.5 + (hash(i, j, 2) - 0.5) * 0.8) * SPACING;
        if (x < x0 || x >= x0 + UNIT || z < z0 || z >= z0 + UNIT) continue;
        const lc = sampleBasinLandcover(x, z);
        if (lc.wood < 0.2) continue;
        // Ragged, natural edges and the odd clearing
        const edge = 0.5 + (valueNoise(x, z, 38, 5) - 0.5) * 0.45;
        if (lc.wood < edge || valueNoise(x, z, 90, 9) < 0.08) continue;
        if (covered(x, z) || blocked(x, z)) continue;
        const y = getTerrainHeight(x, z);
        const r = hash(x, z, 3);
        // Beech and fir lower down, spruce taking over the higher slopes
        const coniferShare = 0.35 + 0.45 * THREE.MathUtils.smoothstep(y, 80, 380) + (valueNoise(x, z, 160, 11) - 0.5) * 0.4;
        const conifer = hash(x, z, 4) < coniferShare;
        const species = pickTreeSpecies(x, z, { conifer, nearWater: false, nearBuilding: false });
        const h = isConiferSpecies(species) ? 17 + 10 * r : species === 'birch' ? 12 + 6 * r : 14 + 9 * r;
        const crown = isConiferSpecies(species) ? 2.3 + 1.0 * hash(x, z, 5) : 3.0 + 1.6 * hash(x, z, 5);
        trees.push({ x, y, z, species, h, crown });
      }
      yield;
    }

    // 3. Meshes: near species models per 200 m cell, far crowns per 400 m cell
    const tile: ForestTile = { key, group: new THREE.Group(), nearCells: [], farCells: [], colliders: new Map(), trees: trees.length };
    tile.group.name = `forest-${key}`;
    const { near, far } = materials();
    const fg = farGeometry();
    const nearBuckets = new Map<string, TreeInstance[]>();
    const farBuckets = new Map<string, TreeInstance[]>();
    for (const t of trees) {
      const nc = `${Math.floor((t.x - x0) / NEAR_CELL)}_${Math.floor((t.z - z0) / NEAR_CELL)}`;
      const nk = `${nc}|${t.species}|${treeVariantOf(t.species, t.x, t.z)}`;
      (nearBuckets.get(nk) ?? nearBuckets.set(nk, []).get(nk)!).push(t);
      const fk = `${Math.floor((t.x - x0) / FAR_CELL)}_${Math.floor((t.z - z0) / FAR_CELL)}|${isConiferSpecies(t.species) ? 'c' : 'b'}`;
      (farBuckets.get(fk) ?? farBuckets.set(fk, []).get(fk)!).push(t);
    }
    yield;
    const cellGroup = (list: ForestTile['nearCells'], size: number, cellKey: string): THREE.Group => {
      const [ci, cj] = cellKey.split('_').map(Number);
      const gx = x0 + ci * size;
      const gz = z0 + cj * size;
      let c = list.find((e) => e.cx === gx && e.cz === gz);
      if (!c) {
        c = { cx: gx, cz: gz, group: new THREE.Group() };
        c.group.visible = false;
        list.push(c);
        tile.group.add(c.group);
      }
      return c.group;
    };
    let k = 0;
    for (const [bk, items] of nearBuckets) {
      const [cellKey, species, variant] = bk.split('|');
      const mesh = new THREE.InstancedMesh(treeVariantGeometry(species as TreeSpecies, Number(variant)), near, items.length);
      mesh.name = `trees-forest-${species}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let i = 0; i < items.length; i++) {
        writeTreeInstance(mesh, i, items[i]);
        if (++k % 200 === 0) yield;
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      cellGroup(tile.nearCells, NEAR_CELL, cellKey).add(mesh);
    }
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    for (const [bk, items] of farBuckets) {
      const [cellKey, cls] = bk.split('|');
      const mesh = new THREE.InstancedMesh(cls === 'c' ? fg.conifer : fg.broad, far, items.length);
      mesh.name = 'trees-forest-far';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      for (let i = 0; i < items.length; i++) {
        const t = items[i];
        // The same size as its near model (treeScale), so the switch keeps its proportions
        const geo = treeVariantGeometry(t.species, treeVariantOf(t.species, t.x, t.z));
        const bb = geo.boundingBox ?? (geo.computeBoundingBox(), geo.boundingBox!);
        const { sxz, sy } = treeScale(t, geo);
        const crown = ((bb.max.x - bb.min.x + bb.max.z - bb.min.z) / 4) * sxz;
        const h = bb.max.y * sy;
        dummy.position.set(t.x, t.y - 0.3, t.z);
        dummy.rotation.set(0, hash(t.x, t.z, 33) * Math.PI * 2, 0);
        dummy.scale.set(crown, h, crown);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tint.setHSL(0.27 + (hash(t.x, t.z, 33) - 0.5) * 0.1, 0.22, 0.78 + hash(t.x, t.z, 31) * 0.2).lerp(WHITE, 0.45);
        mesh.setColorAt(i, tint);
        if (++k % 400 === 0) yield;
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      cellGroup(tile.farCells, FAR_CELL, cellKey).add(mesh);
    }

    // 4. Colliders: trees the movers can reach (playable area: basin rectangle, corridors, trails)
    for (const t of trees) {
      const pc = Math.min(pn - 1, Math.max(0, Math.floor((t.x - x0) / PLAY_RES)));
      const pr = Math.min(pn - 1, Math.max(0, Math.floor((t.z - z0) / PLAY_RES)));
      if (!play[pr * pn + pc]) continue;
      const half = t.species === 'oak' || t.species === 'willow' ? 0.7 : t.species === 'birch' || t.species === 'apple' ? 0.35 : 0.5;
      const box: ColliderBox = { minX: t.x - half, maxX: t.x + half, minZ: t.z - half, maxZ: t.z + half, label: 'Drzewo' };
      const ck = Math.floor(t.x / COLLIDER_CELL) * 100003 + Math.floor(t.z / COLLIDER_CELL);
      (tile.colliders.get(ck) ?? tile.colliders.set(ck, []).get(ck)!).push(box);
    }

    this.jobs.delete(id);
    freezeStatic(tile.group);
    this.group.add(tile.group);
    this.tiles.set(key, tile);
    if (Number.isFinite(this.lastCamX)) this.showCells(tile, this.lastCamX, this.lastCamZ);
  }
}

const WHITE = new THREE.Color(1, 1, 1);
// Keep every species' geometry ready before the first tile (and for the prewarm)
for (const [species, variants] of treeVariants()) for (let v = 0; v < variants; v++) treeVariantGeometry(species, v);
