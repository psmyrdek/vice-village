import * as THREE from 'three';
import { freezeStatic, unfreeze } from './sceneGraph';
import {
  AVAILABLE_CHUNKS,
  BASIN_RIVERS,
  CHUNK_SIZE,
  ColliderBox,
  OsmBridge,
  OsmBuilding,
  PRZEGIBEK_ROUTE,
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
  registerStreamedRoads,
  signedLakeDistance,
  unregisterStreamedRoads,
  widenForDrift,
  widenedBridgeWidth,
} from './mapData';
import { buildStreamedHouses } from './BuildingBuilder';
import { createAsphaltMaterial } from './ProceduralSurfaces';
import { buildBridgeMesh } from './RiverAndBridgeBuilder';
import { buildRoundabouts } from './RoundaboutBuilder';
import { StreetSignInfo, buildStreetSigns, findBasinJunctionSigns } from './StreetSigns';
import { TRAIL_PLAY_HALF, forEachTrailSegment } from './mtbTrails';
import { FEATURES, tagFeature } from '../debug/features';
import { hitchEvent } from '../debug/hitches';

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
}

interface LoadedChunk {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  colliders: ColliderBox[];
  /** Street name posts of this chunk, and how to free their mesh. */
  signs: StreetSignInfo[];
  disposeSigns: (() => void) | null;
}

// Terrain tiles cover the basin and the mountains around the Przegibek corridor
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
const sharedMainRoadMat = withRoadOffset(createAsphaltMaterial('main'));
const sharedLocalRoadMat = withRoadOffset(createAsphaltMaterial('secondary'));
const sharedTrunkMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.9 });
const sharedPineMat = new THREE.MeshStandardMaterial({ color: 0x245c38, roughness: 0.88, flatShading: true });

function disposeGroup(group: THREE.Object3D): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
    // Kit geometries (houses) are shared across chunks and must outlive this one
    if (obj instanceof THREE.Mesh && !obj.geometry.userData.shared) {
      obj.geometry.dispose();
    }
  });
}

/**
 * Rounds interior corners of an OSM polyline with quadratic Bézier fillets (endpoints untouched)
 * so outer-basin road bends read as smooth curves instead of polygonal kinks.
 */
function roundCorners(pts: Array<[number, number]>): Array<[number, number]> {
  if (pts.length < 3) return pts;
  const out: Array<[number, number]> = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, pz] = pts[i - 1];
    const [x, z] = pts[i];
    const [nx, nz] = pts[i + 1];
    const dxIn = x - px;
    const dzIn = z - pz;
    const lenIn = Math.hypot(dxIn, dzIn);
    const dxOut = nx - x;
    const dzOut = nz - z;
    const lenOut = Math.hypot(dxOut, dzOut);
    if (lenIn < 0.4 || lenOut < 0.4) {
      out.push(pts[i]);
      continue;
    }
    const uxIn = dxIn / lenIn;
    const uzIn = dzIn / lenIn;
    const uxOut = dxOut / lenOut;
    const uzOut = dzOut / lenOut;
    const dot = Math.max(-1, Math.min(1, uxIn * uxOut + uzIn * uzOut));
    if (dot > 0.9986) {
      out.push(pts[i]);
      continue;
    }
    const cut = Math.min(11, lenIn * 0.44, lenOut * 0.44);
    if (cut < 0.35) {
      out.push(pts[i]);
      continue;
    }
    const ax = x - uxIn * cut;
    const az = z - uzIn * cut;
    const cx = x + uxOut * cut;
    const cz = z + uzOut * cut;
    const steps = Math.max(4, Math.min(14, Math.ceil((cut * Math.acos(dot) + Math.hypot(cx - ax, cz - az) * 0.5) / 1.4)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const omt = 1 - t;
      const bx = omt * omt * ax + 2 * omt * t * x + t * t * cx;
      const bz = omt * omt * az + 2 * omt * t * z + t * t * cz;
      const prev = out[out.length - 1];
      if (Math.hypot(bx - prev[0], bz - prev[1]) > 0.1) {
        out.push([bx, bz]);
      }
    }
  }
  const last = pts[pts.length - 1];
  const prev = out[out.length - 1];
  if (Math.hypot(last[0] - prev[0], last[1] - prev[1]) > 0.05) {
    out.push(last);
  } else {
    out[out.length - 1] = last;
  }
  return out;
}

/**
 * Asphalt ribbon draped over the terrain. Cross-sections every 2.5 m with a vertex at least every
 * 2.5 m across, so the 5 m terrain lattice never pokes through between them.
 * UVs match createAsphaltMaterial: u = 0..1 across the road, v = metres along / 22.
 * `onBridge`: the way is a bridge itself, so it lies on the deck (getBridgeDeckHeight) instead.
 */
function buildDrapedRoadGeo(rawPts: Array<[number, number]>, width: number, onBridge = false): THREE.BufferGeometry {
  const pts = roundCorners(rawPts);
  const sampled: Array<[number, number]> = [pts[0]];
  const dist: number[] = [0];
  let run = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[i + 1];
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 0.2) continue;
    const steps = Math.max(1, Math.ceil(len / 2.5));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      sampled.push([x1 + (x2 - x1) * t, z1 + (z2 - z1) * t]);
      dist.push(run + len * t);
    }
    run += len;
  }

  const cols = Math.max(3, Math.ceil(width / 2.5) + 1);
  const lift = ROAD_SURFACE_LIFT.main + 0.04;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < sampled.length; i++) {
    const [x, z] = sampled[i];
    // Tangent averaged over ±2 samples so the ribbon edge stays smooth through polyline corners
    const prev = sampled[Math.max(0, i - 2)];
    const next = sampled[Math.min(sampled.length - 1, i + 2)];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const nx = -dz;
    const nz = dx;

    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const off = (u - 0.5) * width;
      const px = x + nx * off;
      const pz = z + nz * off;
      const deck = onBridge ? getBridgeDeckHeight(px, pz) : null;
      positions.push(px, deck !== null ? deck + lift - ROAD_SURFACE_LIFT.main : getTerrainHeight(px, pz) + lift, pz);
      uvs.push(u, dist[i] / 22);
    }
    if (i > 0) {
      for (let c = 0; c < cols - 1; c++) {
        const a = (i - 1) * cols + c;
        const b = i * cols + c;
        indices.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Streams chunked terrain tiles (with 3 LOD levels) and lazy-loads outer-basin JSON chunks
 * (roads, roadside buildings, bridges, trees) around Jezioro Żywieckie on demand.
 */
export class WorldStreamer {
  public readonly group = new THREE.Group();
  private readonly terrainGroup = new THREE.Group();
  private readonly contentGroup = new THREE.Group();

  private readonly terrainMat: THREE.MeshStandardMaterial;
  private readonly terrainTiles = new Map<string, TerrainTile>();
  private readonly loadedChunks = new Map<string, LoadedChunk>();
  private readonly pendingChunks = new Set<string>();

  private lastPlayerCx = Number.NaN;
  private lastPlayerCz = Number.NaN;
  /** Terrain tiles still missing this frame; drained on a small time budget (see processTerrainQueue). */
  private tileQueue: Array<{ cx: number; cz: number; lod: 'high' | 'mid' | 'far'; cheb: number }> = [];
  /** A terrain tile was built at a level of detail, or dropped (null): scenery draped on it follows (MtbTrailsBuilder). */
  public onTileLod?: (cx: number, cz: number, lod: 'high' | 'mid' | 'far' | null) => void;

  /** Every terrain tile standing now, with its level of detail. */
  public forEachTile(fn: (cx: number, cz: number, lod: 'high' | 'mid' | 'far') => void): void {
    for (const t of this.terrainTiles.values()) fn(t.cx, t.cz, t.lod);
  }

  constructor(terrainMat: THREE.MeshStandardMaterial, initX = 0, initZ = 0) {
    this.terrainMat = terrainMat;
    this.group.add(this.terrainGroup);
    this.group.add(this.contentGroup);
    // Queue initial terrain tiles & start chunk fetches around the actual spawn/resume spot
    // (boot() drains the terrain queue in frame-budgeted slices so the loading spinner stays smooth).
    this.update(initX, initZ, false);
  }

  /** Number of terrain tiles still queued to build. */
  public get terrainQueueRemaining(): number {
    return this.tileQueue.length;
  }

  /** Drains queued terrain tiles for up to `budgetMs` ms and returns how many remain. */
  public drainTerrainQueue(budgetMs: number): number {
    this.processTerrainQueue(false, budgetMs);
    return this.tileQueue.length;
  }

  /** Returns colliders from currently loaded outer-basin chunks near (x, z). */
  public getStreamedColliders(x: number, z: number): ColliderBox[] {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const out: ColliderBox[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const ch = this.loadedChunks.get(`${cx + dx}_${cz + dz}`);
        if (ch && ch.colliders.length > 0) {
          for (const c of ch.colliders) out.push(c);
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
      const data = await fetch(`chunks/c_${key}.json`).then((r) => (r.ok ? (r.json() as Promise<ChunkJson>) : null));
      if (!data || this.loadedChunks.has(key)) continue;
      const built = this.buildChunkScene(key, data);
      for (const s of built.signs) out.push({ ...s, chunk: key });
      disposeGroup(built.group);
      built.disposeSigns?.();
      unregisterStreamedRoads(key);
    }
    return out;
  }

  /** True while terrain tiles are still queued or chunk files are still downloading. */
  public get busy(): boolean {
    return this.tileQueue.length > 0 || this.pendingChunks.size > 0;
  }

  /** Debug: plan the tiles and chunks around the player again on the next update (a feature switch changed). */
  public debugRefresh(): void {
    this.lastPlayerCx = Number.NaN;
    this.lastPlayerCz = Number.NaN;
  }

  /** Debug: builds one terrain tile as streaming would, throws it away, and returns how long it took (ms). */
  public debugTileCost(cx: number, cz: number, lod: 'high' | 'mid' | 'far'): number {
    const t0 = performance.now();
    const mesh = this.buildTerrainTileMesh(cx, cz, lod);
    const ms = performance.now() - t0;
    mesh.geometry.dispose();
    return ms;
  }

  public update(playerX: number, playerZ: number, buildAllNow = false): void {
    const pcx = Math.floor(playerX / CHUNK_SIZE);
    const pcz = Math.floor(playerZ / CHUNK_SIZE);
    if (pcx !== this.lastPlayerCx || pcz !== this.lastPlayerCz) {
      this.lastPlayerCx = pcx;
      this.lastPlayerCz = pcz;
      this.refreshTerrainQueue(pcx, pcz);
      this.updateContentChunks(pcx, pcz);
    }
    // Tiles are built from the queue on a small per-frame budget, so crossing a chunk
    // line no longer stalls one frame to rebuild the whole ring at once. The boot-time
    // call (buildAllNow) still fills everything synchronously before the first frame.
    this.processTerrainQueue(buildAllNow);
  }

  private refreshTerrainQueue(pcx: number, pcz: number): void {
    const wanted = new Map<string, { cx: number; cz: number; lod: 'high' | 'mid' | 'far'; cheb: number }>();

    // Cover up to 5 chunks (~4 km) so the entire Jezioro Żywieckie & opposite shore stay visible
    const TERRAIN_RADIUS = 5;
    for (let dz = -TERRAIN_RADIUS; dz <= TERRAIN_RADIUS; dz++) {
      for (let dx = -TERRAIN_RADIUS; dx <= TERRAIN_RADIUS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (cx < MIN_CX || cx > MAX_CX || cz < MIN_CZ || cz > MAX_CZ) continue;
        const cheb = Math.max(Math.abs(dx), Math.abs(dz));
        const lod: 'high' | 'mid' | 'far' = cheb <= 1 ? 'high' : cheb === 2 ? 'mid' : 'far';
        if (lod === 'far' && !FEATURES.farTerrain) continue;
        wanted.set(`${cx}_${cz}`, { cx, cz, lod, cheb });
      }
    }

    // Drop tiles no longer wanted at all right away. Wrong-LOD tiles keep standing (a
    // blurry far tile beats a hole) until the queue gets their replacement built.
    for (const [key, tile] of this.terrainTiles.entries()) {
      const target = wanted.get(key);
      if (!target) {
        this.terrainGroup.remove(tile.mesh);
        unfreeze(tile.mesh);
        tile.mesh.geometry.dispose();
        this.terrainTiles.delete(key);
        this.onTileLod?.(tile.cx, tile.cz, null);
      }
    }

    const lodRank = { high: 0, mid: 1, far: 2 } as const;
    const queue: Array<{ cx: number; cz: number; lod: 'high' | 'mid' | 'far'; cheb: number }> = [];
    for (const [key, spec] of wanted.entries()) {
      const cur = this.terrainTiles.get(key);
      if (cur && cur.lod === spec.lod) continue;
      queue.push(spec);
    }
    queue.sort((a, b) => a.cheb - b.cheb || lodRank[a.lod] - lodRank[b.lod]);
    this.tileQueue = queue;
  }

  private processTerrainQueue(unlimited: boolean, budgetMs = 5): void {
    if (this.tileQueue.length === 0) return;
    const start = performance.now();
    while (this.tileQueue.length > 0) {
      if (!unlimited && performance.now() - start > budgetMs) break; // frame budget for scenery
      const spec = this.tileQueue.shift()!;
      const key = `${spec.cx}_${spec.cz}`;
      const cur = this.terrainTiles.get(key);
      if (cur && cur.lod === spec.lod) continue; // already served while it waited
      const t0 = performance.now();
      const mesh = this.buildTerrainTileMesh(spec.cx, spec.cz, spec.lod);
      hitchEvent('tile', `${key} ${spec.lod}`, performance.now() - t0);
      if (cur) {
        // Replace the stale-LOD tile only once the new one is in hand — never a gap
        this.terrainGroup.remove(cur.mesh);
        unfreeze(cur.mesh);
        cur.mesh.geometry.dispose();
      }
      freezeStatic(mesh);
      this.terrainGroup.add(mesh);
      this.terrainTiles.set(key, { cx: spec.cx, cz: spec.cz, lod: spec.lod, mesh });
      this.onTileLod?.(spec.cx, spec.cz, spec.lod);
    }
  }

  private buildTerrainTileMesh(cx: number, cz: number, lod: 'high' | 'mid' | 'far'): THREE.Mesh {
    // High LOD = 160 segs (exact 5 m cells matching getTerrainHeight lattice so roads never clip)
    const segs = lod === 'high' ? 160 : lod === 'mid' ? 32 : 16;
    const step = CHUNK_SIZE / segs;
    const x0 = cx * CHUNK_SIZE;
    const z0 = cz * CHUNK_SIZE;

    const geo = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const heights = new Float32Array(pos.count);
    const half = CHUNK_SIZE * 0.5;
    const worldCenterX = x0 + half;
    const worldCenterZ = z0 + half;

    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + worldCenterX;
      const wz = pos.getZ(i) + worldCenterZ;
      // Coarse tiles keep the river channels below the water (see coarseTerrainHeight)
      const h = lod === 'high' ? getTerrainMeshHeight(wx, wz) : coarseTerrainHeight(wx, wz, step);
      heights[i] = h;
      pos.setY(i, h);
    }

    // Vertex colour mask for TerrainMaterial: r = shore sand, g = lakebed, b = steep/high darkening
    const colors = new Float32Array(pos.count * 3);
    const row = segs + 1;
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + worldCenterX;
      const wz = pos.getZ(i) + worldCenterZ;
      const y = heights[i];

      const lakeDist = signedLakeDistance(wx, wz);
      const sand = THREE.MathUtils.smoothstep(lakeDist, -16, -6);
      const lakebed = THREE.MathUtils.smoothstep(lakeDist, 1, 9);

      const ix = i % row;
      const iz = (i - ix) / row;
      const xl = ix > 0 ? i - 1 : i;
      const xr = ix < segs ? i + 1 : i;
      const zu = iz > 0 ? i - row : i;
      const zd = iz < segs ? i + row : i;
      const sx = (heights[xr] - heights[xl]) / (step * Math.max(1, xr - xl));
      const sz = (heights[zd] - heights[zu]) / (step * Math.max(1, (zd - zu) / row));
      const slope = Math.hypot(sx, sz);
      const dark = Math.max(
        THREE.MathUtils.smoothstep(y, 30, 55) * 0.6,
        THREE.MathUtils.smoothstep(slope, 0.08, 0.2) * 0.75
      );

      colors[i * 3] = sand;
      colors[i * 3 + 1] = lakebed;
      colors[i * 3 + 2] = dark;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, this.terrainMat);
    mesh.name = `terrain-tile-${lod}`;
    mesh.position.set(worldCenterX, 0, worldCenterZ);
    mesh.receiveShadow = lod === 'high';
    return mesh;
  }

  private updateContentChunks(pcx: number, pcz: number): void {
    const LOAD_RADIUS = 1; // Load 3x3 (~2.4 km x 2.4 km) around the car
    const UNLOAD_RADIUS = 2; // Unload & dispose beyond 2 chunks away

    // Unload distant chunks to keep memory & draw calls low
    for (const [key, chunk] of this.loadedChunks.entries()) {
      if (!FEATURES.chunks || Math.max(Math.abs(chunk.cx - pcx), Math.abs(chunk.cz - pcz)) > UNLOAD_RADIUS) {
        this.contentGroup.remove(chunk.group);
        unfreeze(chunk.group);
        disposeGroup(chunk.group);
        chunk.disposeSigns?.();
        unregisterStreamedRoads(key);
        this.loadedChunks.delete(key);
      }
    }

    // Fetch nearby available chunks on demand
    if (!FEATURES.chunks) return;
    for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
      for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = `${cx}_${cz}`;
        if (!AVAILABLE_CHUNKS.has(key)) continue;
        if (this.loadedChunks.has(key) || this.pendingChunks.has(key)) continue;
        this.fetchAndMountChunk(key, cx, cz);
      }
    }
  }

  private fetchAndMountChunk(key: string, cx: number, cz: number): void {
    this.pendingChunks.add(key);
    fetch(`chunks/c_${key}.json`)
      .then((res) => (res.ok ? (res.json() as Promise<ChunkJson>) : null))
      .then((data) => {
        this.pendingChunks.delete(key);
        if (!data) return;
        // Player may have already driven far away while fetch was in flight
        if (!FEATURES.chunks || Math.max(Math.abs(cx - this.lastPlayerCx), Math.abs(cz - this.lastPlayerCz)) > 2) {
          return;
        }
        const t0 = performance.now();
        const built = this.buildChunkScene(key, data);
        freezeStatic(built.group); // roads, houses, bridges and trees of a chunk never move
        hitchEvent('chunk', key, performance.now() - t0);
        this.contentGroup.add(built.group);
        this.loadedChunks.set(key, built);
      })
      .catch(() => {
        this.pendingChunks.delete(key);
      });
  }

  private buildChunkScene(key: string, data: ChunkJson): LoadedChunk {
    const group = new THREE.Group();
    const colliders: ColliderBox[] = [];
    const roadSegs: RoadSegment[] = [];

    // 1. Draped roads + center stripes (same drift width bonus as the village core). A way that
    //    is a road bridge itself lies on the bridge deck, not on the ground under it.
    //    Roundabout rings are drawn whole by RoundaboutBuilder, above the arms that end on them.
    const bridgeWays = new Set(data.bridges.filter((b) => b.kind === 'road').map((b) => b.id.replace(/^bridge-/, '')));
    const rondo = buildRoundabouts(data.roads, sharedMainRoadMat, sharedTrunkMat, sharedPineMat);
    group.add(rondo.group);
    colliders.push(...rondo.colliders);
    for (const r of data.roads) {
      if (r.points.length < 2) continue;
      const roadW = widenForDrift(r.width);
      if (rondo.ringRoadIds.has(r.id)) {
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
          });
        }
        continue;
      }
      const roadMesh = new THREE.Mesh(
        buildDrapedRoadGeo(r.points, roadW, bridgeWays.has(/^basin-(\d+)-/.exec(r.id)?.[1] ?? '')),
        r.isMain ? sharedMainRoadMat : sharedLocalRoadMat
      );
      roadMesh.receiveShadow = true;
      group.add(roadMesh);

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
        });
      }
    }
    registerStreamedRoads(key, roadSegs);

    // 2. Chunk bridges (road decks widen with their approaches; rail decks do not)
    for (const br of data.bridges) {
      group.add(buildBridgeMesh({ ...br, width: widenedBridgeWidth(br.kind, br.width) }));
    }

    // 3. Houses from the village kit (textured facades, gable roofs, chimneys, lit windows)
    if (data.buildings.length > 0) {
      const houses = buildStreamedHouses(data.buildings, roadSegs);
      tagFeature(houses.group, 'buildings');
      group.add(houses.group);
      colliders.push(...houses.colliders);
    }

    // 4. Lightweight procedural lakeside & hillside trees for outer chunks (outside Zarzecze core)
    const x0 = data.cx * CHUNK_SIZE;
    const z0 = data.cz * CHUNK_SIZE;
    const trees: Array<{ x: number; y: number; z: number; s: number }> = [];
    let seed = ((data.cx + 50) * 73856093) ^ ((data.cz + 50) * 19349663);
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Pre-collect nearby basin roads, Przegibek route & rivers overlapping this chunk (including
    // segments whose midpoints belong to neighboring chunks!) so trees never spawn on asphalt or water.
    const pad = 24;
    const x1 = x0 + CHUNK_SIZE;
    const z1 = z0 + CHUNK_SIZE;
    const clearSegs: Array<{ x1: number; z1: number; x2: number; z2: number; minD: number }> = [];
    const addClearSeg = (ax: number, az: number, bx: number, bz: number, minD: number) => {
      if (
        Math.max(ax, bx) < x0 - pad ||
        Math.min(ax, bx) > x1 + pad ||
        Math.max(az, bz) < z0 - pad ||
        Math.min(az, bz) > z1 + pad
      ) {
        return;
      }
      clearSegs.push({ x1: ax, z1: az, x2: bx, z2: bz, minD });
    };
    for (const r of roadSegs) addClearSeg(r.x1, r.z1, r.x2, r.z2, r.width * 0.5 + 8.5);
    for (const r of RADAR_LOOP_ROADS) {
      for (let i = 0; i < r.points.length - 1; i++) {
        addClearSeg(r.points[i][0], r.points[i][1], r.points[i + 1][0], r.points[i + 1][1], r.width * 0.5 + 8.5);
      }
    }
    for (const r of RADAR_LOCAL_ROADS) {
      for (let i = 0; i < r.points.length - 1; i++) {
        addClearSeg(r.points[i][0], r.points[i][1], r.points[i + 1][0], r.points[i + 1][1], r.width * 0.5 + 8.0);
      }
    }
    // The MTB trails' strip has its own forest, every trunk solid (MtbTrailsBuilder)
    forEachTrailSegment((ax, az, bx, bz) => addClearSeg(ax, az, bx, bz, TRAIL_PLAY_HALF + 2));
    for (let i = 0; i < PRZEGIBEK_ROUTE.length - 1; i++) {
      addClearSeg(
        PRZEGIBEK_ROUTE[i][0],
        PRZEGIBEK_ROUTE[i][1],
        PRZEGIBEK_ROUTE[i + 1][0],
        PRZEGIBEK_ROUTE[i + 1][1],
        14
      );
    }
    for (const rv of BASIN_RIVERS) {
      for (let i = 0; i < rv.points.length - 1; i++) {
        addClearSeg(rv.points[i][0], rv.points[i][1], rv.points[i + 1][0], rv.points[i + 1][1], rv.width * 0.6 + 5);
      }
    }

    for (let i = 0; i < 140; i++) {
      const tx = x0 + rand() * CHUNK_SIZE;
      const tz = z0 + rand() * CHUNK_SIZE;
      // Don't duplicate trees inside Zarzecze's orthophoto tree dataset
      if (tx >= -1150 && tx <= 550 && tz >= -1150 && tz <= 1150) continue;
      if (isPointInLake(tx, tz) || signedLakeDistance(tx, tz) > -10) continue;
      // Keep clear of all roads (including across chunk borders), rivers, and buildings
      let blocked = false;
      for (const s of clearSegs) {
        const dx = s.x2 - s.x1;
        const dz = s.z2 - s.z1;
        const l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((tx - s.x1) * dx + (tz - s.z1) * dz) / l2));
        if (Math.hypot(tx - (s.x1 + t * dx), tz - (s.z1 + t * dz)) < s.minD) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      for (const b of data.buildings) {
        const br = Math.hypot(b.w, b.d) * 0.5 + 3.5;
        if (Math.hypot(tx - b.x, tz - b.z) < br) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      trees.push({ x: tx, y: getTerrainHeight(tx, tz), z: tz, s: 0.9 + rand() * 0.9 });
    }

    if (trees.length > 0) {
      const trunkGeo = new THREE.CylinderGeometry(0.24, 0.36, 2.5, 5);
      const crownGeo = new THREE.ConeGeometry(2.3, 5.6, 6);
      const trunkInst = new THREE.InstancedMesh(trunkGeo, sharedTrunkMat, trees.length);
      const crownInst = new THREE.InstancedMesh(crownGeo, sharedPineMat, trees.length);
      const dummy = new THREE.Object3D();

      trees.forEach((t, idx) => {
        dummy.position.set(t.x, t.y + 1.1 * t.s, t.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(t.s, t.s, t.s);
        dummy.updateMatrix();
        trunkInst.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(t.x, t.y + 4.4 * t.s, t.z);
        dummy.rotation.set(0, idx * 0.9, 0);
        dummy.updateMatrix();
        crownInst.setMatrixAt(idx, dummy.matrix);
      });
      trunkInst.instanceMatrix.needsUpdate = true;
      crownInst.instanceMatrix.needsUpdate = true;
      tagFeature(trunkInst, 'trees');
      tagFeature(crownInst, 'trees');
      group.add(trunkInst, crownInst);
    }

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
    }

    return { key, cx: data.cx, cz: data.cz, group, colliders, signs: signs?.info ?? [], disposeSigns: signs?.dispose ?? null };
  }
}
