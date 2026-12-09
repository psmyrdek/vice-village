import * as THREE from 'three';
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
  computeTerrainHeight,
  getTerrainMeshHeight,
  getTerrainHeight,
  isPointInLake,
  registerStreamedRoads,
  signedLakeDistance,
  unregisterStreamedRoads,
} from './mapData';
import { buildStreamedHouses } from './BuildingBuilder';
import { createAsphaltMaterial } from './ProceduralSurfaces';
import { buildBridgeMesh } from './RiverAndBridgeBuilder';
import { StaticSceneryGroup } from './StaticSceneryGroup';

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
  roads: RoadSegment[];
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
 */
export function buildDrapedRoadGeo(rawPts: Array<[number, number]>, width: number): THREE.BufferGeometry {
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
      positions.push(px, getTerrainHeight(px, pz) + lift, pz);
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
  private readonly terrainGroup = new StaticSceneryGroup();
  private readonly contentGroup = new StaticSceneryGroup();

  private readonly terrainMat: THREE.MeshStandardMaterial;
  private readonly terrainTiles = new Map<string, TerrainTile>();
  private readonly loadedChunks = new Map<string, LoadedChunk>();
  private readonly pendingChunks = new Map<string, AbortController>();
  private disposed = false;

  private lastPlayerCx = Number.NaN;
  private lastPlayerCz = Number.NaN;

  constructor(terrainMat: THREE.MeshStandardMaterial) {
    this.terrainMat = terrainMat;
    this.group.add(this.terrainGroup);
    this.group.add(this.contentGroup);
    // Synchronously build initial terrain around origin (0, 0) before first frame
    this.update(0, 0);
  }

  public dispose(): void {
    this.disposed = true;
    for (const request of this.pendingChunks.values()) request.abort();
    this.pendingChunks.clear();
    for (const [key, chunk] of this.loadedChunks) {
      this.contentGroup.remove(chunk.group);
      disposeGroup(chunk.group);
      unregisterStreamedRoads(key);
    }
    this.loadedChunks.clear();
    for (const tile of this.terrainTiles.values()) tile.mesh.geometry.dispose();
    this.terrainTiles.clear();
    this.terrainGroup.clear();
    this.group.removeFromParent();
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

  public update(playerX: number, playerZ: number): void {
    if (this.disposed) return;
    const pcx = Math.floor(playerX / CHUNK_SIZE);
    const pcz = Math.floor(playerZ / CHUNK_SIZE);
    if (pcx === this.lastPlayerCx && pcz === this.lastPlayerCz) return;
    this.lastPlayerCx = pcx;
    this.lastPlayerCz = pcz;

    this.updateTerrainTiles(pcx, pcz);
    this.updateContentChunks(pcx, pcz);
  }

  private updateTerrainTiles(pcx: number, pcz: number): void {
    const wanted = new Map<string, { cx: number; cz: number; lod: 'high' | 'mid' | 'far' }>();

    // Cover up to 5 chunks (~4 km) so the entire Jezioro Żywieckie & opposite shore stay visible
    const TERRAIN_RADIUS = 5;
    for (let dz = -TERRAIN_RADIUS; dz <= TERRAIN_RADIUS; dz++) {
      for (let dx = -TERRAIN_RADIUS; dx <= TERRAIN_RADIUS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (cx < MIN_CX || cx > MAX_CX || cz < MIN_CZ || cz > MAX_CZ) continue;
        const cheb = Math.max(Math.abs(dx), Math.abs(dz));
        const lod: 'high' | 'mid' | 'far' = cheb <= 1 ? 'high' : cheb === 2 ? 'mid' : 'far';
        wanted.set(`${cx}_${cz}`, { cx, cz, lod });
      }
    }

    // Remove unneeded or wrong-LOD terrain tiles
    for (const [key, tile] of this.terrainTiles.entries()) {
      const target = wanted.get(key);
      if (!target || target.lod !== tile.lod) {
        this.terrainGroup.remove(tile.mesh);
        tile.mesh.geometry.dispose();
        this.terrainTiles.delete(key);
      }
    }

    // Build missing terrain tiles
    for (const [key, spec] of wanted.entries()) {
      if (this.terrainTiles.has(key)) continue;
      const mesh = this.buildTerrainTileMesh(spec.cx, spec.cz, spec.lod);
      this.terrainGroup.add(mesh);
      this.terrainTiles.set(key, { cx: spec.cx, cz: spec.cz, lod: spec.lod, mesh });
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
      const h = lod === 'high' ? getTerrainMeshHeight(wx, wz) : computeTerrainHeight(wx, wz);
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
    mesh.position.set(worldCenterX, 0, worldCenterZ);
    mesh.receiveShadow = lod === 'high';
    return mesh;
  }

  private updateContentChunks(pcx: number, pcz: number): void {
    const LOAD_RADIUS = 1; // Load 3x3 (~2.4 km x 2.4 km) around the car
    const UNLOAD_RADIUS = 2; // Unload & dispose beyond 2 chunks away

    for (const [key, request] of this.pendingChunks) {
      const [cx, cz] = key.split('_').map(Number);
      if (Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) > UNLOAD_RADIUS) {
        this.pendingChunks.delete(key);
        request.abort();
      }
    }

    // Unload distant chunks to keep memory & draw calls low
    for (const [key, chunk] of this.loadedChunks.entries()) {
      if (Math.max(Math.abs(chunk.cx - pcx), Math.abs(chunk.cz - pcz)) > UNLOAD_RADIUS) {
        this.contentGroup.remove(chunk.group);
        disposeGroup(chunk.group);
        unregisterStreamedRoads(key);
        this.loadedChunks.delete(key);
      }
    }

    // Fetch nearby available chunks on demand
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
    const request = new AbortController();
    this.pendingChunks.set(key, request);
    fetch(`chunks/c_${key}.json`, { signal: request.signal })
      .then((res) => (res.ok ? (res.json() as Promise<ChunkJson>) : null))
      .then((data) => {
        if (this.disposed || this.pendingChunks.get(key) !== request) return;
        this.pendingChunks.delete(key);
        if (!data) return;
        // Player may have already driven far away while fetch was in flight
        if (Math.max(Math.abs(cx - this.lastPlayerCx), Math.abs(cz - this.lastPlayerCz)) > 2) {
          return;
        }
        const built = this.buildChunkScene(key, data);
        this.contentGroup.add(built.group);
        this.loadedChunks.set(key, built);
        registerStreamedRoads(key, built.roads);
      })
      .catch(() => {
        if (this.pendingChunks.get(key) === request) this.pendingChunks.delete(key);
      });
  }

  private buildChunkScene(key: string, data: ChunkJson): LoadedChunk {
    const group = new THREE.Group();
    const colliders: ColliderBox[] = [];
    const roadSegs: RoadSegment[] = [];
    // Construction can fail on malformed chunk data. The half-built group was never
    // mounted, so release the graphics resources it already owns before rethrowing.
    try {
      return this.assembleChunkScene(group, colliders, roadSegs, key, data);
    } catch (err) {
      disposeGroup(group);
      throw err;
    }
  }

  private assembleChunkScene(
    group: THREE.Group,
    colliders: ColliderBox[],
    roadSegs: RoadSegment[],
    key: string,
    data: ChunkJson
  ): LoadedChunk {

    // 1. Draped roads + center stripes
    for (const r of data.roads) {
      if (r.points.length < 2) continue;
      const roadMesh = new THREE.Mesh(
        buildDrapedRoadGeo(r.points, r.width),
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
          width: r.width,
          isMain: r.isMain,
        });
      }
    }

    // 2. Chunk bridges
    for (const br of data.bridges) {
      group.add(buildBridgeMesh(br));
    }

    // 3. Houses from the village kit (textured facades, gable roofs, chimneys, lit windows)
    if (data.buildings.length > 0) {
      const houses = buildStreamedHouses(data.buildings, roadSegs);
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
      group.add(trunkInst, crownInst);

      // Trunk colliders fitted to the actual pentagonal prism at mover heights, so nobody
      // drives through a visible trunk; the crown stays soft because branches give way.
      const trunkPos = trunkGeo.attributes.position;
      for (const t of trees) {
        let reach = 0;
        for (let h = -0.25; h <= 1.9 + 1e-9; h += 0.05) {
          const localY = h / t.s - 1.1; // trunk centre sits 1.1*s above ground
          if (localY < -1.25) continue; // below the trunk; the ground blocks there
          for (let i = 0; i < trunkPos.count; i++) {
            if (trunkPos.getY(i) > localY + 1e-9) continue;
            const rr = Math.hypot(trunkPos.getX(i), trunkPos.getZ(i)) * t.s;
            if (rr > reach) reach = rr;
          }
        }
        colliders.push({
          minX: t.x - reach, maxX: t.x + reach, minZ: t.z - reach, maxZ: t.z + reach,
          minY: t.y - 0.15 * t.s, maxY: t.y + 2.35 * t.s,
          label: 'Drzewo', sourceId: `tree:${t.x},${t.z}`, circle: reach,
        });
      }
    }

    return { key, cx: data.cx, cz: data.cz, group, colliders, roads: roadSegs };
  }
}
