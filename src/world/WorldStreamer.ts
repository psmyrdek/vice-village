import { orderInstances } from './instanceRanges';
import { dustWithSnow } from './SnowCover';
import { foliageMap } from './Foliage';
import { assetUrl } from '../assetUrl';
import * as THREE from 'three';
import { warmTextures } from './textureWarm';
import { freezeStatic, unfreeze } from './sceneGraph';
import {
  AVAILABLE_CHUNKS,
  BASIN_RIVERS,
  CHUNK_SIZE,
  ColliderBox,
  OsmBridge,
  OsmBuilding,
  RADAR_LOCAL_ROADS,
  RADAR_LOOP_ROADS,
  ROAD_SURFACE_LIFT,
  RoadSegment,
  TERRAIN_TILE_BOUNDS,
  coarseTerrainHeight,
  computeTerrainHeight,
  getBridgeDeckHeight,
  getTerrainMeshHeight,
  getTerrainHeight,
  isPointInLake,
  isOnAnyJunction,
  registerJunctionArea,
  registerStreamedRoads,
  signedLakeDistance,
  unregisterStreamedRoads,
  widenForDrift,
  widenedBridgeWidth,
} from './mapData';
import { buildStreamedHouses } from './BuildingBuilder';
import { FurnitureBuild, buildChunkFurniture, goLiveFurniture, loadChunkFurniture, releaseFurniture } from './StreetFurniture';
import { createAsphaltMaterial } from './ProceduralSurfaces';
import { RoadNode, basinRoadNetwork, junctionPolygons, roadShapeKey } from './roadNetwork';
import { buildRoadAreaSteps, chunkSquares, roadAreas } from './roadSurface';
import { type IslandBuild, buildIslandsSteps, roadIslands } from './roadIslands';
import { type RaisedStripArgs, registerRaisedStrips } from './RoadBuilder';
import { buildBridgeMesh } from './RiverAndBridgeBuilder';
import { buildRoundabouts } from './RoundaboutBuilder';
import { tagTreePair } from './TreeBuilder';
import { StreetSignInfo, buildStreetSigns, findBasinJunctionSigns } from './StreetSigns';
import { TRAIL_PLAY_HALF, forEachTrailSegment } from './mtbTrails';
import { forEachRailSegment } from './railLine';
import { FEATURES, tagFeature } from '../debug/features';
import { type JobStep, StreamScheduler } from './StreamScheduler';
import { isOnDamStructure } from './tresnaDam';
import { damNmtWeight } from './tresnaNmt';
import { replacesFootprint } from './summitFootprints';

interface ChunkRoadData {
  id: string;
  name: string;
  highway: string;
  width: number;
  points: Array<[number, number]>;
  isMain: boolean;
}

interface ChunkJson {
  cx: number;
  cz: number;
  roads: ChunkRoadData[];
  buildings: OsmBuilding[];
  bridges: OsmBridge[];
}

interface TerrainTile {
  cx: number;
  cz: number;
  lod: 'high' | 'mid' | 'far';
  mesh: THREE.Mesh;
  bounds: THREE.Box3;
}

interface StaticBatch {
  node: THREE.Mesh;
  box: THREE.Box3;
}

interface LoadedChunk {
  batches: StaticBatch[];
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  colliders: ColliderBox[];
  /** Street name posts of this chunk, and how to free their mesh. */
  signs: StreetSignInfo[];
  goLiveSigns: (() => void) | null;
  disposeSigns: (() => void) | null;
  /** Its road segments and the junction polygons it draws: registered when it goes live. */
  roads: RoadSegment[];
  junctions: Array<Array<[number, number]>>;
  /** Raised strips of the splitter islands this chunk draws (owner `${key}#islands`). */
  islandStrips: RaisedStripArgs[];
  /** Pavements, lamps, crossings, stops, signs, guardrails (StreetFurniture.ts): live with the chunk. */
  furniture: FurnitureBuild | null;
}

// Terrain tiles cover the basin and the mountains around the road corridors
const MIN_CX = Math.floor(TERRAIN_TILE_BOUNDS.minX / CHUNK_SIZE);
const MAX_CX = Math.floor(TERRAIN_TILE_BOUNDS.maxX / CHUNK_SIZE);
const MIN_CZ = Math.floor(TERRAIN_TILE_BOUNDS.minZ / CHUNK_SIZE);
const MAX_CZ = Math.floor(TERRAIN_TILE_BOUNDS.maxZ / CHUNK_SIZE);

// Same procedural asphalt as the village: painted edge lines + dashed centre on the lake loop,
// worn unmarked tarmac on local streets
const withRoadOffset = (mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial => {
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -1;
  return mat;
};
// One asphalt material for every streamed road, ribbons and junctions alike (roadNetwork.ts);
// roundabout rings use it too
const sharedRoadMat = withRoadOffset(createAsphaltMaterial('asphalt-streamed'));
/** The same lift as the core's roads: the one every mover stands on (getWheelSurfaceY). */
const STREAMED_ROAD_LIFT = ROAD_SURFACE_LIFT.main;
const sharedTrunkMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.9 });
// The tiered crowns on roundabouts have open skirts, visible from below.
const sharedPineMat = new THREE.MeshStandardMaterial({
  color: 0x326e48, roughness: 0.94, map: foliageMap(), alphaTest: 0.48, side: THREE.DoubleSide,
});
dustWithSnow(sharedPineMat);

function disposeGroup(group: THREE.Object3D): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
    // Kit geometries (houses) are shared across chunks and must outlive this one
    if (obj instanceof THREE.Mesh && !obj.geometry.userData.shared) {
      obj.geometry.dispose();
    }
  });
}

type Lod = 'high' | 'mid' | 'far';
const SEGS: Record<Lod, number> = { high: 160, mid: 32, far: 16 };
// Cover up to 5 chunks (~4 km) so the entire Jezioro Żywieckie & opposite shore stay visible
const TERRAIN_RADIUS = 5;
const LOAD_RADIUS = 1; // content: 3x3 chunks (~2.4 km x 2.4 km) around the mover
const UNLOAD_RADIUS = 2; // dispose beyond 2 chunks away
/** Rise of content that is mounted within the fog's reach (it comes up out of the ground). */
const APPEAR_S = 0.7;
const APPEAR_DEPTH = 7;
/** Content on a hillside is in clear view well past the fog's reach on the level (heightFog.ts). */
const APPEAR_SEEN = 1600;
/** Nearer than this content is not risen (it would come up under the mover). */
const APPEAR_MIN_DIST = 120;

interface TileJobInfo {
  key: string;
  lod: Lod;
  /** A coarse tile that only fills a hole until the wanted one is built. */
  placeholder: boolean;
}

/** Where an object is being brought up out of the ground (soft appearance). */
interface Appearing {
  obj: THREE.Object3D;
  t: number;
}

/**
 * Streams chunked terrain tiles (with 3 LOD levels) and lazy-loads outer-basin JSON chunks
 * (roads, roadside buildings, bridges, trees) around Jezioro Żywieckie on demand.
 *
 * Nothing is built here directly: every tile and chunk is a job of the StreamScheduler, built in
 * slices (rows of a tile; roads, bridges, houses, trees and signs of a chunk) within the frame's
 * budget, nearest to where the mover is heading first. A tile that is wanted where there is no
 * tile at all gets a coarse placeholder first, so there is never a hole while the detailed one
 * is built. A chunk's roads, colliders and meshes all arrive together when its job ends;
 * whatever is mounted within the fog's reach comes up out of the ground instead of popping in
 * (beyond the fog it cannot be seen appear, and that is where streaming normally works).
 */
export class WorldStreamer {
  public readonly group = new THREE.Group();
  private readonly terrainGroup = new THREE.Group();
  private readonly contentGroup = new THREE.Group();

  private readonly terrainMat: THREE.MeshStandardMaterial;
  // PlaneGeometry builds several temporary JS arrays. Cache one rotated grid
  // per resolution and copy its typed buffers so each tile can be disposed independently.
  private readonly grids = new Map<Lod, THREE.PlaneGeometry>();
  private readonly terrainTiles = new Map<string, TerrainTile>();
  private readonly tileJobs = new Map<string, TileJobInfo>();
  public colliderRevision = 0;
  private readonly loadedChunks = new Map<string, LoadedChunk>();
  /** Chunk files being downloaded for a chunk that is wanted. */
  private readonly pendingChunks = new Set<string>();
  /** Downloads ahead of a fast mover (not waited for). */
  private readonly prefetching = new Set<string>();
  /** Chunk files downloaded so far (small; a chunk that comes back needs no new download). */
  private readonly chunkData = new Map<string, ChunkJson>();
  private readonly appearing: Appearing[] = [];
  private lastAppearAt = performance.now();

  private lastPlayerCx = Number.NaN;
  private lastPlayerCz = Number.NaN;
  private lastAheadCx = Number.NaN;
  private lastAheadCz = Number.NaN;
  /** Fog reach (m) of the last frame: content mounted nearer than this rises into view. */
  public fogReach = 620;
  /** Set while a jump runs: whatever is mounted is simply there when the view clears. */
  public instantAppear = false;
  /** A terrain tile was built at a level of detail, or dropped (null): scenery draped on it follows (MtbTrailsBuilder). */
  public onTileLod?: (cx: number, cz: number, lod: 'high' | 'mid' | 'far' | null) => void;
  /** Debug counters: tiles mounted nearer than the fog's reach, content brought up out of the ground. */
  public readonly appearStats = { tilesInFog: 0, risen: 0 };

  /** Every terrain tile standing now, with its level of detail. */
  public forEachTile(fn: (cx: number, cz: number, lod: 'high' | 'mid' | 'far') => void): void {
    for (const t of this.terrainTiles.values()) fn(t.cx, t.cz, t.lod);
  }

  constructor(
    terrainMat: THREE.MeshStandardMaterial,
    private readonly scheduler: StreamScheduler,
    initX = 0,
    initZ = 0
  ) {
    this.terrainMat = terrainMat;
    this.group.add(this.terrainGroup);
    this.group.add(this.contentGroup);
    // Roundabout pines use a non-instanced version of the crown material.
    const pine = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 7), sharedPineMat);
    pine.castShadow = true;
    pine.visible = false;
    this.group.add(pine);
    // Only fixed containers and the stand-in exist here. Rising chunks stay dynamic.
    freezeStatic(this.group);
    // Plan the tiles & start chunk fetches around the actual spawn/resume spot; boot() runs the
    // scheduler in slices behind the loading screen.
    this.update(initX, initZ);
  }

  private readonly permanent: StaticBatch[] = [];
  private readonly casterBounds = new WeakMap<THREE.Object3D, THREE.Box3>();
  private readonly casterInstances = new WeakMap<THREE.Object3D, THREE.Box3[]>();

  /**
   * Three tests each caster against a sphere. On hills and flat, wide street
   * batches that sphere often touches both light volumes while the geometry
   * lies outside. Refine the positive hits using the same conservative world
   * boxes as the main camera. Only specialize the two sun frustums, leaving
   * moving objects, animated vertices and every other camera alone.
   */
  public refineSunCulling(light: THREE.DirectionalLight): void {
    const frustum = light.shadow.getFrustum();
    const intersects = frustum.intersectsObject.bind(frustum);
    frustum.intersectsObject = (obj) => {
      if (!intersects(obj)) return false;
      const box = FEATURES.chunkCull && this.casterBounds.get(obj);
      if (!box) return true;
      if (!frustum.intersectsBox(box)) return false;
      const instances = this.casterInstances.get(obj);
      if (!instances) return true;
      for (const bounds of instances) {
        if (frustum.intersectsBox(bounds)) return true;
      }
      return false;
    };
  }

  public registerStaticBatches(root: THREE.Object3D, batches = this.permanent): void {
    root.updateWorldMatrix(true, true);
    root.traverse(node => {
      if (!(node instanceof THREE.Mesh) || !node.frustumCulled) return;
      const box = new THREE.Box3().setFromObject(node);
      if (box.isEmpty()) return;
      box.min.y -= APPEAR_DEPTH;
      batches.push({ node, box });
      if (node.castShadow) this.casterBounds.set(node, box);
      // One facade or roof material can span a whole chunk while every house
      // misses the light. Cache individual bounds once, including the full
      // vertical travel of a rising chunk. A single hit keeps the whole draw.
      if (node.castShadow && node instanceof THREE.InstancedMesh && node.count > 1) {
        const geometry = node.geometry;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const matrix = new THREE.Matrix4();
        const instances: THREE.Box3[] = [];
        for (let i = 0; i < node.count; i++) {
          node.getMatrixAt(i, matrix);
          const bounds = geometry.boundingBox!.clone().applyMatrix4(matrix.premultiply(node.matrixWorld));
          bounds.min.y -= APPEAR_DEPTH;
          instances.push(bounds);
        }
        this.casterInstances.set(node, instances);
      }
    });
  }

  private readonly view = new THREE.Frustum();
  private readonly clip = new THREE.Matrix4();
  private readonly clippedTiles: THREE.BufferGeometry[] = [];
  private readonly band = new THREE.Box3();
  private readonly culled: THREE.Object3D[] = [];

  // Use each actual view, including mirrors and fixed debug cameras. The
  // default mesh spheres are very loose around flat 800 m road batches.
  public cullBatches(camera: THREE.Camera, fog: THREE.Fog | THREE.FogExp2 | null): void {
    if (!FEATURES.chunkCull) return;
    this.view.setFromProjectionMatrix(this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // Tiles receive shadows but never cast them. Their actual bounds are much
    // flatter than the default spheres. Test before shortening the view for fog.
    for (const { mesh, bounds, lod } of this.terrainTiles.values()) {
      if (!mesh.visible) continue;
      if (!this.view.intersectsBox(bounds)) {
        mesh.visible = false;
        this.culled.push(mesh);
      } else if (lod === 'high') {
        this.clipRows(mesh.geometry, bounds);
      }
    }
    // Fog is linear in eye depth, not radial distance. Keep a margin past
    // full coverage for silhouettes, and keep terrain and relief throughout.
    if (fog instanceof THREE.Fog && camera instanceof THREE.PerspectiveCamera) {
      this.view.planes[4].constant -= Math.max(0, camera.far - fog.far - 60);
    }
    const x = this.scheduler.moverX, z = this.scheduler.moverZ;
    this.testBatches(this.permanent, x, z);
    for (const chunk of this.loadedChunks.values()) this.testBatches(chunk.batches, x, z);
  }

  // Plane indices run north to south. Trim only complete 40 m bands at
  // either end, keeping the full tile height envelope and a seam margin.
  // One contiguous draw preserves triangle order and costs no extra calls.
  private clipRows(geo: THREE.BufferGeometry, bounds: THREE.Box3): void {
    const rows = 8;
    const bands = SEGS.high / rows;
    const depth = CHUNK_SIZE / bands;
    const indices = rows * SEGS.high * 6;
    const band = this.band.copy(bounds);
    let first = 0, end = bands;
    while (first < end) {
      band.min.z = bounds.min.z + depth * first;
      band.max.z = bounds.max.z - depth * (bands - first - 1);
      if (this.view.intersectsBox(band)) break;
      first++;
    }
    while (end > first + 1) {
      band.min.z = bounds.min.z + depth * (end - 1);
      band.max.z = bounds.max.z - depth * (bands - end);
      if (this.view.intersectsBox(band)) break;
      end--;
    }
    if (first || end < bands) {
      geo.setDrawRange(first * indices, (end - first) * indices);
      this.clippedTiles.push(geo);
    }
  }

  private testBatches(batches: StaticBatch[], x: number, z: number): void {
    for (const {node, box} of batches) {
      if (!node.visible) continue;
      if (node instanceof THREE.InstancedMesh) orderInstances(node, x, z);
      if (this.view.intersectsBox(box)) continue;
      // The larger light box extends 300 m down its axis from its
      // target, 185 m on each side. Its corners fit in a 400 m ball.
      const dx = Math.max(box.min.x - x, 0, x - box.max.x);
      const dz = Math.max(box.min.z - z, 0, z - box.max.z);
      if ((node.castShadow || node.children.length) && dx * dx + dz * dz < 420 * 420) continue;
      node.visible = false;
      this.culled.push(node);
    }
  }

  public restoreBatches(): void {
    for (const node of this.culled) node.visible = true;
    this.culled.length = 0;
    for (const geo of this.clippedTiles) geo.setDrawRange(0, Infinity);
    this.clippedTiles.length = 0;
  }

  /** Returns colliders from currently loaded outer-basin chunks near (x, z). */
  public getStreamedColliders(x: number, z: number, out: ColliderBox[] = [], pad = Infinity): ColliderBox[] {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const ch = this.loadedChunks.get(`${cx + dx}_${cz + dz}`);
        if (ch && ch.colliders.length > 0) {
          for (const c of ch.colliders) {
            if (c.disabled) continue;
            if (c.maxX >= x - pad && c.minX <= x + pad && c.maxZ >= z - pad && c.minZ <= z + pad) out.push(c);
          }
        }
      }
    }
    return out;
  }

  /** Street name posts of the loaded chunks (debug read-out). */
  public getStreamedSigns(): StreetSignInfo[] {
    const out: StreetSignInfo[] = [];
    for (const ch of this.loadedChunks.values()) out.push(...ch.signs);
    return out;
  }

  /**
   * Debug audit: the street name posts of EVERY chunk, loaded or not. A chunk that is not
   * loaded is built exactly as streaming would build it, its posts read, and thrown away.
   */
  public async allChunkSigns(): Promise<Array<StreetSignInfo & { chunk: string }>> {
    const out: Array<StreetSignInfo & { chunk: string }> = [];
    for (const key of [...AVAILABLE_CHUNKS].sort()) {
      const loaded = this.loadedChunks.get(key);
      if (loaded) {
        for (const s of loaded.signs) out.push({ ...s, chunk: key });
        continue;
      }
      const data = await this.fetchChunk(key);
      if (!data || this.loadedChunks.has(key) || this.scheduler.has(`chunk:${key}`)) continue;
      const built = { chunk: null as LoadedChunk | null };
      const it = this.buildChunkScene(key, data, built);
      while (!it.next().done) {
        // all of it now
      }
      const chunk = built.chunk!;
      for (const s of chunk.signs) out.push({ ...s, chunk: key });
      disposeGroup(chunk.group);
      chunk.disposeSigns?.();
      releaseFurniture(chunk.furniture);
      unregisterStreamedRoads(key);
    }
    return out;
  }

  /** True while terrain tiles or chunks are still to be built, or chunk files still downloading. */
  public get busy(): boolean {
    return this.scheduler.size > 0 || this.pendingChunks.size > 0 || this.appearing.length > 0;
  }

  /** Chunk files still downloading for chunks within `r` m of (x, z). */
  public downloadsWithin(x: number, z: number, r: number): number {
    let n = 0;
    for (const key of this.pendingChunks) {
      const [cx, cz] = key.split('_').map(Number);
      const dx = Math.max(cx * CHUNK_SIZE - x, 0, x - (cx + 1) * CHUNK_SIZE);
      const dz = Math.max(cz * CHUNK_SIZE - z, 0, z - (cz + 1) * CHUNK_SIZE);
      if (Math.hypot(dx, dz) <= r) n++;
    }
    return n;
  }

  /** Debug: plan the tiles and chunks around the player again on the next update (a feature switch changed). */
  public debugRefresh(): void {
    this.lastPlayerCx = Number.NaN;
    this.lastPlayerCz = Number.NaN;
  }

  /** Debug: builds one terrain tile as streaming would, throws it away, and returns how long it took (ms). */
  public debugTileCost(cx: number, cz: number, lod: 'high' | 'mid' | 'far'): number {
    const t0 = performance.now();
    const holder: { geo: THREE.BufferGeometry | null; mesh: THREE.Mesh | null } = { geo: null, mesh: null };
    const it = this.buildTerrainTile(cx, cz, lod, holder);
    while (!it.next().done) {
      // all slices at once
    }
    const ms = performance.now() - t0;
    holder.geo?.dispose();
    return ms;
  }

  /**
   * Debug: builds the content of chunk `key` (`cx_cz`) as streaming would, all at once, throws it
   * away and returns how long the build took (ms), or null for a chunk that is loaded now or has no data.
   */
  public async debugChunkCost(key: string): Promise<number | null> {
    if (this.loadedChunks.has(key) || !AVAILABLE_CHUNKS.has(key) || this.scheduler.has(`chunk:${key}`)) return null;
    const data = await this.fetchChunk(key);
    if (!data || this.loadedChunks.has(key)) return null;
    const t0 = performance.now();
    const built = { chunk: null as LoadedChunk | null };
    const it = this.buildChunkScene(key, data, built);
    while (!it.next().done) {
      // all slices at once
    }
    const ms = performance.now() - t0;
    disposeGroup(built.chunk!.group);
    built.chunk!.disposeSigns?.();
    releaseFurniture(built.chunk!.furniture);
    unregisterStreamedRoads(key);
    return ms;
  }

  /** Plans what the mover at (x, z) needs (the scheduler builds it: ZarzeczeWorld.stream()). */
  public update(playerX: number, playerZ: number): void {
    this.scheduler.setMover(playerX, playerZ);
    const pcx = Math.floor(playerX / CHUNK_SIZE);
    const pcz = Math.floor(playerZ / CHUNK_SIZE);
    if (pcx !== this.lastPlayerCx || pcz !== this.lastPlayerCz) {
      this.lastPlayerCx = pcx;
      this.lastPlayerCz = pcz;
      this.refreshTerrain(pcx, pcz);
      this.updateContentChunks(pcx, pcz);
    }
    // At speed, the chunk files of where the mover will be in a few seconds are downloaded early
    const ahead = this.scheduler.lookAhead();
    const acx = Math.floor(ahead.x / CHUNK_SIZE);
    const acz = Math.floor(ahead.z / CHUNK_SIZE);
    if (acx !== this.lastAheadCx || acz !== this.lastAheadCz) {
      this.lastAheadCx = acx;
      this.lastAheadCz = acz;
      if (FEATURES.chunks) {
        for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
          for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
            const key = `${acx + dx}_${acz + dz}`;
            if (!AVAILABLE_CHUNKS.has(key) || this.chunkData.has(key) || this.pendingChunks.has(key) || this.prefetching.has(key)) continue;
            this.prefetching.add(key);
            void this.fetchChunk(key).finally(() => this.prefetching.delete(key));
          }
        }
      }
    }
    this.updateAppearing();
  }

  private refreshTerrain(pcx: number, pcz: number): void {
    const wanted = new Map<string, { cx: number; cz: number; lod: Lod }>();
    for (let dz = -TERRAIN_RADIUS; dz <= TERRAIN_RADIUS; dz++) {
      for (let dx = -TERRAIN_RADIUS; dx <= TERRAIN_RADIUS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (cx < MIN_CX || cx > MAX_CX || cz < MIN_CZ || cz > MAX_CZ) continue;
        const cheb = Math.max(Math.abs(dx), Math.abs(dz));
        const lod: Lod = cheb <= 1 ? 'high' : cheb === 2 ? 'mid' : 'far';
        if (lod === 'far' && !FEATURES.farTerrain) continue;
        wanted.set(`${cx}_${cz}`, { cx, cz, lod });
      }
    }

    // Drop tiles no longer wanted at all right away. Wrong-LOD tiles keep standing (a
    // blurry far tile beats a hole) until their replacement is built.
    for (const [key, tile] of this.terrainTiles.entries()) {
      if (!wanted.has(key)) {
        this.terrainGroup.remove(tile.mesh);
        unfreeze(tile.mesh);
        tile.mesh.geometry.dispose();
        this.terrainTiles.delete(key);
        this.onTileLod?.(tile.cx, tile.cz, null);
      }
    }
    // Jobs for a level of detail nobody wants any more go (a placeholder stays while its hole does)
    for (const [id, info] of [...this.tileJobs.entries()]) {
      const w = wanted.get(info.key);
      const keep = w && (info.placeholder ? !this.terrainTiles.has(info.key) && w.lod !== info.lod : w.lod === info.lod);
      if (!keep) this.scheduler.cancel(id);
    }

    for (const [key, spec] of wanted.entries()) {
      const cur = this.terrainTiles.get(key);
      if (cur && cur.lod === spec.lod) continue;
      this.queueTile(spec.cx, spec.cz, spec.lod, false);
      // Nothing there at all (a jump, the start): a coarse tile first, so there is never a hole
      if (!cur && spec.lod === 'high') this.queueTile(spec.cx, spec.cz, 'mid', true);
    }
  }

  private queueTile(cx: number, cz: number, lod: Lod, placeholder: boolean): void {
    const key = `${cx}_${cz}`;
    const id = `tile:${key}:${lod}${placeholder ? ':ph' : ''}`;
    if (this.scheduler.has(id)) return;
    const holder: { geo: THREE.BufferGeometry | null; mesh: THREE.Mesh | null } = { geo: null, mesh: null };
    this.tileJobs.set(id, { key, lod, placeholder });
    this.scheduler.add({
      id,
      kind: `tile:${lod}`,
      event: 'tile',
      minX: cx * CHUNK_SIZE,
      minZ: cz * CHUNK_SIZE,
      maxX: (cx + 1) * CHUNK_SIZE,
      maxZ: (cz + 1) * CHUNK_SIZE,
      rank: lod === 'far' ? 0 : lod === 'mid' ? 1 : 2,
      // Placeholders are cheap and fill holes: before any detailed tile
      bias: placeholder ? -1000 : 0,
      start: () => this.tileJob(cx, cz, lod, placeholder, id, holder),
      cancel: () => {
        this.tileJobs.delete(id);
        if (!holder.mesh) holder.geo?.dispose(); // not mounted: nobody else owns it
      },
    });
  }

  private *tileJob(cx: number, cz: number, lod: Lod, placeholder: boolean, id: string, holder: { geo: THREE.BufferGeometry | null; mesh: THREE.Mesh | null }): JobStep {
    yield* this.buildTerrainTile(cx, cz, lod, holder);
    const key = `${cx}_${cz}`;
    const cur = this.terrainTiles.get(key);
    this.tileJobs.delete(id);
    if (placeholder && cur) {
      // The real tile got there first
      holder.geo?.dispose();
      holder.geo = null;
      return;
    }
    const mesh = holder.mesh!;
    if (cur) {
      // Replace the stale-LOD tile only once the new one is in hand — never a gap
      this.terrainGroup.remove(cur.mesh);
      unfreeze(cur.mesh);
      cur.mesh.geometry.dispose();
    }
    freezeStatic(mesh);
    this.terrainGroup.add(mesh);
    const bounds = mesh.geometry.boundingBox!.clone().translate(mesh.position).expandByScalar(0.01);
    this.terrainTiles.set(key, { cx, cz, lod, mesh, bounds });
    if (this.distToRect(cx * CHUNK_SIZE, cz * CHUNK_SIZE, (cx + 1) * CHUNK_SIZE, (cz + 1) * CHUNK_SIZE) < this.fogReach) this.appearStats.tilesInFog++;
    this.onTileLod?.(cx, cz, lod);
  }

  /** Distance from the mover to a rectangle (m). */
  private distToRect(minX: number, minZ: number, maxX: number, maxZ: number): number {
    const x = this.scheduler.moverX;
    const z = this.scheduler.moverZ;
    return Math.hypot(Math.max(minX - x, 0, x - maxX), Math.max(minZ - z, 0, z - maxZ));
  }

  /**
   * One terrain tile, in slices: the plane, its heights a row at a time, the vertex colours a row
   * at a time, then the normals a row of cells at a time (the same sums, in the same order, as
   * BufferGeometry.computeVertexNormals(), so the tile is exactly what one call would make).
   */
  private *buildTerrainTile(cx: number, cz: number, lod: Lod, holder: { geo: THREE.BufferGeometry | null; mesh: THREE.Mesh | null }): JobStep {
    // High LOD = 160 segs (exact 5 m cells matching getTerrainHeight lattice so roads never clip)
    const segs = SEGS[lod];
    const step = CHUNK_SIZE / segs;
    const x0 = cx * CHUNK_SIZE;
    const z0 = cz * CHUNK_SIZE;

    let grid = this.grids.get(lod);
    if (!grid) {
      grid = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, segs, segs);
      grid.rotateX(-Math.PI / 2);
      this.grids.set(lod, grid);
    }
    const geo = new THREE.BufferGeometry().copy(grid);
    holder.geo = geo;
    yield;

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const p = pos.array as Float32Array;
    const count = pos.count;
    let minY = Infinity, maxY = -Infinity;
    const half = CHUNK_SIZE * 0.5;
    const worldCenterX = x0 + half;
    const worldCenterZ = z0 + half;
    const row = segs + 1;

    for (let iz = 0; iz <= segs; iz++) {
      for (let i = iz * row, end = i + row; i < end; i++) {
        const wx = p[i * 3] + worldCenterX;
        const wz = p[i * 3 + 2] + worldCenterZ;
        // Coarse tiles keep the river channels below the water (see coarseTerrainHeight)
        const h = lod === 'high' ? getTerrainMeshHeight(wx, wz) : coarseTerrainHeight(wx, wz, step);
        p[i * 3 + 1] = h;
        minY = Math.min(minY, h);
        maxY = Math.max(maxY, h);
      }
      if (lod === 'high' || iz % 8 === 7) yield;
    }

    // Vertex colour mask for TerrainMaterial: r = shore sand, g = lakebed, b = steep/high darkening
    const colors = new Float32Array(count * 3);
    for (let iz = 0; iz <= segs; iz++) {
      for (let i = iz * row, end = i + row; i < end; i++) {
        const wx = p[i * 3] + worldCenterX;
        const wz = p[i * 3 + 2] + worldCenterZ;
        const y = p[i * 3 + 1];

        const lakeDist = signedLakeDistance(wx, wz);
        // Around Zapora w Tresnej the LiDAR ground has the real shore: paved dam face, rocks and
        // the road's verges, not a beach. Sand only right at the waterline there.
        const sand =
          THREE.MathUtils.smoothstep(lakeDist, -16, -6) *
          (1 - damNmtWeight(wx, wz) * THREE.MathUtils.smoothstep(y, 0.7, 1.6));
        const lakebed = THREE.MathUtils.smoothstep(lakeDist, 1, 9);

        const ix = i % row;
        const xl = ix > 0 ? i - 1 : i;
        const xr = ix < segs ? i + 1 : i;
        const zu = iz > 0 ? i - row : i;
        const zd = iz < segs ? i + row : i;
        const sx = (p[xr * 3 + 1] - p[xl * 3 + 1]) / (step * Math.max(1, xr - xl));
        const sz = (p[zd * 3 + 1] - p[zu * 3 + 1]) / (step * Math.max(1, (zd - zu) / row));
        const slope = Math.hypot(sx, sz);
        const dark = Math.max(
          THREE.MathUtils.smoothstep(y, 30, 55) * 0.6,
          THREE.MathUtils.smoothstep(slope, 0.08, 0.2) * 0.75
        );

        colors[i * 3] = sand;
        colors[i * 3 + 1] = lakebed;
        colors[i * 3 + 2] = dark;
      }
      if (lod === 'high' || iz % 8 === 7) yield;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    // Normals: per cell row, faces (a, b, d) and (b, c, d) as PlaneGeometry indexes them
    const normal = geo.attributes.normal as THREE.BufferAttribute;
    const n = normal.array as Float32Array;
    n.fill(0);
    const face = (vA: number, vB: number, vC: number): void => {
      const ax = p[vA * 3], ay = p[vA * 3 + 1], az = p[vA * 3 + 2];
      const bx = p[vB * 3], by = p[vB * 3 + 1], bz = p[vB * 3 + 2];
      const cx2 = p[vC * 3], cy = p[vC * 3 + 1], cz2 = p[vC * 3 + 2];
      const cbx = cx2 - bx, cby = cy - by, cbz = cz2 - bz;
      const abx = ax - bx, aby = ay - by, abz = az - bz;
      const nx = cby * abz - cbz * aby;
      const ny = cbz * abx - cbx * abz;
      const nz = cbx * aby - cby * abx;
      n[vA * 3] += nx; n[vA * 3 + 1] += ny; n[vA * 3 + 2] += nz;
      n[vB * 3] += nx; n[vB * 3 + 1] += ny; n[vB * 3 + 2] += nz;
      n[vC * 3] += nx; n[vC * 3 + 1] += ny; n[vC * 3 + 2] += nz;
    };
    const normalizeRow = (iz: number): void => {
      for (let i = iz * row, end = i + row; i < end; i++) {
        const x = n[i * 3], y = n[i * 3 + 1], z = n[i * 3 + 2];
        const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
        n[i * 3] = x * inv;
        n[i * 3 + 1] = y * inv;
        n[i * 3 + 2] = z * inv;
      }
    };
    for (let iy = 0; iy < segs; iy++) {
      for (let ix = 0; ix < segs; ix++) {
        const a = ix + row * iy;
        const b = ix + row * (iy + 1);
        const c = ix + 1 + row * (iy + 1);
        const d = ix + 1 + row * iy;
        face(a, b, d);
        face(b, c, d);
      }
      normalizeRow(iy); // every face touching this row of vertices is in
      if (lod === 'high' || iy % 8 === 7) yield;
    }
    normalizeRow(segs);
    normal.needsUpdate = true;
    pos.needsUpdate = true;
    geo.boundingBox = new THREE.Box3(new THREE.Vector3(-half, minY, -half), new THREE.Vector3(half, maxY, half));
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, this.terrainMat);
    mesh.name = `terrain-tile-${lod}`;
    mesh.position.set(worldCenterX, 0, worldCenterZ);
    mesh.receiveShadow = lod === 'high';
    holder.mesh = mesh;
  }

  private chunkWanted(cx: number, cz: number, radius: number): boolean {
    return FEATURES.chunks && Math.max(Math.abs(cx - this.lastPlayerCx), Math.abs(cz - this.lastPlayerCz)) <= radius;
  }

  private updateContentChunks(pcx: number, pcz: number): void {
    // Unload distant chunks to keep memory & draw calls low
    for (const [key, chunk] of this.loadedChunks.entries()) {
      if (!this.chunkWanted(chunk.cx, chunk.cz, UNLOAD_RADIUS)) {
        this.unmountChunk(key, chunk);
      }
    }
    // A chunk still being built that is no longer wanted is dropped
    this.scheduler.cancelWhere((job) => {
      if (job.kind !== 'chunk') return false;
      const [cx, cz] = job.id.slice(6).split('_').map(Number);
      return !this.chunkWanted(cx, cz, UNLOAD_RADIUS);
    });

    // Fetch nearby available chunks on demand
    if (!FEATURES.chunks) return;
    for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
      for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = `${cx}_${cz}`;
        if (!AVAILABLE_CHUNKS.has(key)) continue;
        if (this.loadedChunks.has(key) || this.pendingChunks.has(key) || this.scheduler.has(`chunk:${key}`)) continue;
        const data = this.chunkData.get(key);
        if (data) {
          this.queueChunk(key, cx, cz, data);
          continue;
        }
        this.pendingChunks.add(key);
        void this.fetchChunk(key).then((d) => {
          this.pendingChunks.delete(key);
          // The player may have gone far away while the download was in flight
          if (!d || !this.chunkWanted(cx, cz, UNLOAD_RADIUS) || this.loadedChunks.has(key)) return;
          this.queueChunk(key, cx, cz, d);
        });
      }
    }
  }

  private unmountChunk(key: string, chunk: LoadedChunk): void {
    this.contentGroup.remove(chunk.group);
    unfreeze(chunk.group);
    disposeGroup(chunk.group);
    chunk.disposeSigns?.();
    releaseFurniture(chunk.furniture);
    unregisterStreamedRoads(key);
    this.colliderRevision++;
    this.loadedChunks.delete(key);
    const i = this.appearing.findIndex((a) => a.obj === chunk.group);
    if (i >= 0) this.appearing.splice(i, 1);
  }

  private fetchChunk(key: string): Promise<ChunkJson | null> {
    const have = this.chunkData.get(key);
    if (have) return Promise.resolve(have);
    // The chunk's street furniture sidecar comes with it (StreetFurniture.ts)
    return Promise.all([fetch(assetUrl(`chunks/c_${key}.json`)), loadChunkFurniture(key)])
      .then(([res]) => (res.ok ? (res.json() as Promise<ChunkJson>) : null))
      .then((data) => {
        if (data) this.chunkData.set(key, data);
        return data;
      })
      .catch(() => null);
  }

  private queueChunk(key: string, cx: number, cz: number, data: ChunkJson): void {
    const built = { chunk: null as LoadedChunk | null };
    this.scheduler.add({
      id: `chunk:${key}`,
      kind: 'chunk',
      event: 'chunk',
      minX: cx * CHUNK_SIZE,
      minZ: cz * CHUNK_SIZE,
      maxX: (cx + 1) * CHUNK_SIZE,
      maxZ: (cz + 1) * CHUNK_SIZE,
      solid: true, // roads and colliders
      start: () => this.chunkJob(key, data, built),
      cancel: () => {
        // Dropped half way: nothing of it was registered yet
        if (built.chunk) {
          disposeGroup(built.chunk.group);
          built.chunk.disposeSigns?.();
          releaseFurniture(built.chunk.furniture);
        }
      },
    });
  }

  private *chunkJob(key: string, data: ChunkJson, built: { chunk: LoadedChunk | null }): JobStep {
    yield* this.buildChunkScene(key, data, built);
    const chunk = built.chunk!;
    // A long road can cross several tile boundaries. Use the actual geometry,
    // including instances, with room for its entire rise from below ground.
    for (const node of chunk.group.children) {
      this.registerStaticBatches(node, chunk.batches);
      yield;
    }
    // Its canvases (town signs, ...) reach the GPU in a step of their own, before it is seen
    warmTextures(chunk.group);
    yield;
    const old = this.loadedChunks.get(key);
    if (old) this.unmountChunk(key, old);
    // roads, houses, bridges and trees of a chunk never move; the chunk's own group may rise
    for (const child of chunk.group.children) freezeStatic(child);
    const x0 = chunk.cx * CHUNK_SIZE;
    const z0 = chunk.cz * CHUNK_SIZE;
    // Within the fog's reach it would be seen to appear: it rises, unless a jump hides the view
    // (it must be in place when the veil clears) or it is right by the mover (no road rising
    // under a car; only a capped jump or a debug scene can mount content that close)
    const d = this.distToRect(x0, z0, x0 + CHUNK_SIZE, z0 + CHUNK_SIZE);
    if (!this.instantAppear && d < APPEAR_SEEN && d > APPEAR_MIN_DIST) this.appear(chunk.group);
    else freezeStatic(chunk.group);
    this.contentGroup.add(chunk.group);
    this.colliderRevision++;
    this.loadedChunks.set(key, chunk);
    // Roads, junction asphalt and colliders go live in the same step as the meshes
    registerStreamedRoads(key, chunk.roads);
    for (const poly of chunk.junctions) registerJunctionArea(key, poly);
    registerRaisedStrips(chunk.islandStrips, `${key}#islands`);
    goLiveFurniture(chunk.furniture);
    chunk.goLiveSigns?.();
  }

  /** Brings `obj` up out of the ground over APPEAR_S (it is frozen when it gets there). */
  private appear(obj: THREE.Object3D): void {
    obj.position.y = -APPEAR_DEPTH;
    this.appearing.push({ obj, t: 0 });
    this.appearStats.risen++;
  }

  private updateAppearing(): void {
    const now = performance.now();
    // A jump began: anything still rising is put in place at once
    const dt = this.instantAppear ? APPEAR_S : Math.min(0.1, (now - this.lastAppearAt) / 1000);
    this.lastAppearAt = now;
    for (let i = this.appearing.length - 1; i >= 0; i--) {
      const a = this.appearing[i];
      a.t += dt / APPEAR_S;
      const k = Math.min(1, a.t);
      a.obj.position.y = -APPEAR_DEPTH * (1 - k) * (1 - k) * (1 - k);
      if (k >= 1) {
        a.obj.position.y = 0;
        freezeStatic(a.obj);
        this.appearing.splice(i, 1);
      }
    }
  }

  /**
   * A chunk's scene, in slices: roundabouts, one road at a time, bridges, houses, trees in
   * batches, street name posts. Its roads are registered at the same point as ever (houses and
   * posts read them); the meshes and colliders go live together when the job ends.
   */
  private *buildChunkScene(key: string, data: ChunkJson, built: { chunk: LoadedChunk | null }): JobStep {
    const group = new THREE.Group();
    const colliders: ColliderBox[] = [];
    const roadSegs: RoadSegment[] = [];
    // Held from the start, so a job dropped half way can dispose what it made
    built.chunk = { batches: [], key, cx: data.cx, cz: data.cz, group, colliders, signs: [], goLiveSigns: null, disposeSigns: null, roads: [], junctions: [], islandStrips: [], furniture: null };

    // 1. Draped roads + center stripes (same drift width bonus as the village core). A way that
    //    is a road bridge itself lies on the bridge deck, not on the ground under it.
    //    Roundabout rings are drawn whole by RoundaboutBuilder, above the arms that end on them.
    const rondo = buildRoundabouts(data.roads, sharedRoadMat, sharedTrunkMat, sharedPineMat);
    group.add(rondo.group);
    colliders.push(...rondo.colliders);
    yield;
    const net = basinRoadNetwork();
    for (const r of data.roads) {
      if (r.points.length < 2) continue;
      // As drawn: the lane model gives a one-way carriageway one lane's width
      const gi = net.byKey.get(roadShapeKey(r.points));
      const roadW = gi !== undefined ? net.roads[gi].width : widenForDrift(r.width);
      for (let i = 0; i < r.points.length - 1; i++) {
        roadSegs.push({
          id: `${r.id}-${i}`,
          name: r.name,
          x1: r.points[i][0],
          z1: r.points[i][1],
          x2: r.points[i + 1][0],
          z2: r.points[i + 1][1],
          width: roadW,
          isMain: r.isMain,
          noWalk: /^motorway/.test(r.highway),
        });
      }
      yield;
    }
    // The chunk's carriageways and every junction they meet, laid out with the whole basin's
    // roads (a side street often lives in a neighbouring chunk): one mesh, one draw call
    const own = new Set<number>();
    for (const r of data.roads) {
      if (r.points.length < 2 || rondo.ringRoadIds.has(r.id)) continue;
      const gi = net.byKey.get(roadShapeKey(r.points));
      if (gi !== undefined) own.add(gi);
    }
    const ownAny = new Set<number>(own);
    for (const r of data.roads) {
      const gi = r.points.length >= 2 ? net.byKey.get(roadShapeKey(r.points)) : undefined;
      if (gi !== undefined) ownAny.add(gi);
    }
    if (ownAny.size > 0) {
      const terrainRoad = (x: number, z: number) => getTerrainHeight(x, z) + STREAMED_ROAD_LIFT;
      // A way that is a road bridge itself lies on the bridge deck, not on the ground under it
      const deckRoad = (x: number, z: number) => {
        const deck = getBridgeDeckHeight(x, z);
        return deck !== null ? deck + STREAMED_ROAD_LIFT - ROAD_SURFACE_LIFT.main : getTerrainHeight(x, z) + STREAMED_ROAD_LIFT;
      };
      const meets = (node: RoadNode) => node.arms.some((a) => ownAny.has(a.pi));
      // The junctions this chunk draws become asphalt for the movers when it goes live
      for (const node of net.layout.nodes) {
        if (meets(node)) built.chunk.junctions.push(...junctionPolygons(node));
      }
      // One surface for the whole basin, carved into disjoint regions (roadSurface.ts); this
      // chunk draws the part inside its square(s). Bridges and roundabout rings stay ribbons.
      const areas = roadAreas(net.layout, net.roads, (pi) => net.bridge[pi] || !!net.roads[pi].ring);
      const surface = { geo: null as THREE.BufferGeometry | null };
      yield* buildRoadAreaSteps(areas, chunkSquares(areas, data.cx, data.cz, CHUNK_SIZE, AVAILABLE_CHUNKS), {
        groundForRoad: (pi) => (net.bridge[pi] ? deckRoad : terrainRoad),
        groundForNode: (node) => (node.arms.some((a) => net.bridge[a.pi]) ? deckRoad : terrainRoad),
        includeRibbon: (pi) => own.has(pi),
      }, surface);
      const geo = surface.geo;
      if (geo) {
        const roadMesh = new THREE.Mesh(geo, sharedRoadMat);
        roadMesh.name = 'road-surface';
        roadMesh.receiveShadow = true;
        group.add(roadMesh);
      }
      // Splitter islands whose centre lies in a square this chunk draws
      const rects = chunkSquares(areas, data.cx, data.cz, CHUNK_SIZE, AVAILABLE_CHUNKS);
      const mine = roadIslands(net.layout, net.roads).filter((i) => rects.some((r) => i.cx >= r.minX && i.cx < r.maxX && i.cz >= r.minZ && i.cz < r.maxZ));
      if (mine.length > 0) {
        const isl = { build: null as IslandBuild | null };
        yield* buildIslandsSteps(mine, STREAMED_ROAD_LIFT, isl);
        group.add(isl.build!.group);
        built.chunk.islandStrips = isl.build!.strips;
        yield;
      }
    }
    // Registered when the chunk goes live (chunkJob), with its junctions and colliders
    built.chunk.roads = roadSegs;

    // 2. Chunk bridges (road decks widen with their approaches; rail decks do not)
    for (const br of data.bridges) {
      group.add(buildBridgeMesh({ ...br, width: widenedBridgeWidth(br.kind, br.width) }));
      yield;
    }

    // 3. Houses from the village kit (textured facades, gable roofs, chimneys, lit windows)
    //    (the stations, hotel and houses on the summits are drawn by their own scenery)
    const kit = data.buildings.filter((b) => !replacesFootprint(b.x, b.z));
    if (kit.length > 0) {
      const houses = yield* buildStreamedHouses(kit, roadSegs);
      tagFeature(houses.group, 'buildings');
      group.add(houses.group);
      colliders.push(...houses.colliders);
      yield;
    }

    // 3b. Street furniture: kerbs and pavements, lamps, crossings, bus stops, town signs,
    //     delineators and guardrails, by the same rules as the core (StreetFurniture.ts)
    built.chunk.furniture = yield* buildChunkFurniture(key, data.roads, group, colliders, STREAMED_ROAD_LIFT);

    // 4. Trees: none of the chunk's own. Every tree outside the core, in a chunk or not, comes from
    // ForestStreamer (measured LiDAR crowns where the tiles exist, woods from the land cover map
    // elsewhere): the core's species and variety, solid inside the playable area.
    const x0 = data.cx * CHUNK_SIZE;
    const z0 = data.cz * CHUNK_SIZE;
    const x1 = x0 + CHUNK_SIZE;
    const z1 = z0 + CHUNK_SIZE;

    // 5. Street name plates at the junctions this chunk owns (the core builds its own: none
    // here). Junctions come from every basin road, whichever chunk file holds it, and posts
    // clear every carriageway in the game (roadClearance.ts).
    const signs = buildStreetSigns(
      findBasinJunctionSigns(
        (x, z) =>
          (Math.abs(x) < 1200 && Math.abs(z) < 1200) ||
          isPointInLake(x, z) ||
          signedLakeDistance(x, z) > -3 ||
          getBridgeDeckHeight(x, z) !== null ||
          colliders.some((c) => x > c.minX - 0.6 && x < c.maxX + 0.6 && z > c.minZ - 0.6 && z < c.maxZ + 0.6),
        (x, z) => x >= x0 && x < x1 && z >= z0 && z < z1
      )
    );
    if (signs) {
      group.add(signs.mesh);
      colliders.push(...signs.colliders);
      built.chunk.signs = signs.info;
      built.chunk.goLiveSigns = () => signs.goLive(key);
      built.chunk.disposeSigns = signs.dispose;
    }
  }
}
