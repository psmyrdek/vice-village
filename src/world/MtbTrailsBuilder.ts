import { dustWithSnow } from './SnowCover';
import { LOD_DISTANCES, applyDistanceFade } from './DistanceLod';
import { mapTreePart, treeAtlas } from './treeAtlas';
import { softenCrown, tieredConifer } from './Foliage';
import * as THREE from 'three';
import { freezeStatic } from './sceneGraph';
import { type JobStep, type StreamJob, StreamScheduler } from './StreamScheduler';
import {
  CHUNK_SIZE,
  ColliderBox,
  SUMMIT_PAD_RADIUS,
  coarseTerrainHeight,
  getTerrainHeight,
  getTerrainMeshHeight,
} from './mapData';
import {
  BERM_WALL,
  LEVEL_CSS,
  MTB_PARKS,
  MTB_TRAILS,
  type MtbPark,
  type MtbTrail,
  TRAIL_HALF,
  type TrailParkId,
  nearestTrail,
  parkAt,
  pointOnTrail,
  trailGroundAt,
} from './mtbTrails';
import { corridorById, nearestCorridorPoint } from './corridors';
import { isOnSummitScenery } from './summitFootprints';
import { signedUpperReservoirDistance } from './upperReservoir';
import { tagTreePair } from './TreeBuilder';
import TRAIL_DATA from './mtbTrails.json';

/**
 * Everything the MTB parks put in the world (the lines and the ground
 * they make are in mtbTrails.ts):
 *  - the dirt ribbon of each trail with its fill slopes and berm walls. Its heights follow the
 *    terrain tile it lies on at that tile's level of detail (WorldStreamer tells setTileLod()),
 *    plus the trail's lift above the terrain, so it never floats over or sinks into a coarse tile;
 *  - spruce and beech forest along the trails, every trunk solid (colliders, collect());
 *  - each trailhead (park board with the map of the trails, a start arch per
 *    trail with its name, colour and length, a rail fence between them), name posts in the
 *    trail's colour along the way, and bollards with rails where a trail meets the road (a bike
 *    goes through, a car does not).
 * Scenery that stands on the exact terrain (trees, posts) is shown only while its tile is at
 * high detail; beyond that it is past the fog anyway.
 *
 * Nothing is built at load. The first time a terrain tile of the trails' area exists (a far
 * tile, about 4 km out) or a mover is in the area, the work is queued on the StreamScheduler
 * as jobs that run in slices, nearest first: the forest's layout (all trunks solid), its
 * instanced meshes per 400 m cell, each trail's ribbon a piece at a time, the trailhead, and
 * each trail's posts and crossings. Riding up, it is all done long before the pass; a map jump
 * builds it while the view is masked. A mover inside the area with solid work still queued
 * gets it finished at once (never a tree that is not solid yet).
 */

type Lod = 'high' | 'mid' | 'far';

/** Where the map jump to Gibki Park lands (kept exported for compatibility; see MTB_PARKS). */
export const TRAILHEAD_SPAWN = MTB_PARKS[0].spawn;

const RIBBON_STEP = 1;
const RIBBON_LIFT = 0.035;
const TREE_CELL = 400;
/** A trails spruce's height stretch (its cone's y scale over its size). */
const spruceStretch = (tr: { rot: number }): number => 0.9 + (tr.rot % 0.3);
const COLLIDER_CELL = 16;

interface RibbonPiece {
  mesh: THREE.Mesh;
  key: string;
  pos: Record<Lod, Float32Array>;
  lod: Lod;
}

interface TreeCell {
  key: string;
  chunk: string;
  cx: number;
  cz: number;
  meshes: THREE.InstancedMesh[];
}

const chunkKey = (x: number, z: number): string => `${Math.floor(x / CHUNK_SIZE)}_${Math.floor(z / CHUNK_SIZE)}`;

/** Per-park chunks and bounding box (each park is built lazily when entered). */
const PARK_INFO = new Map<TrailParkId, { chunks: ReadonlySet<string>; box: { minX: number; minZ: number; maxX: number; maxZ: number } }>(
  MTB_PARKS.map((park) => {
    const chunks = new Set<string>();
    const mark = (x: number, z: number): void => {
      const cx = Math.floor(x / CHUNK_SIZE);
      const cz = Math.floor(z / CHUNK_SIZE);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) chunks.add(`${cx + dx}_${cz + dz}`);
      }
    };
    mark(park.spawn.x, park.spawn.z);
    let minX = park.spawn.x - 60;
    let maxX = park.spawn.x + 60;
    let minZ = park.spawn.z - 60;
    let maxZ = park.spawn.z + 60;
    for (const t of MTB_TRAILS) {
      if (t.park !== park.id) continue;
      for (let i = 0; i < t.xs.length; i++) {
        mark(t.xs[i], t.zs[i]);
        minX = Math.min(minX, t.xs[i] - 30);
        maxX = Math.max(maxX, t.xs[i] + 30);
        minZ = Math.min(minZ, t.zs[i] - 30);
        maxZ = Math.max(maxZ, t.zs[i] + 30);
      }
    }
    return [park.id, { chunks, box: { minX, minZ, maxX, maxZ } }];
  })
);

function trailBox(t: MtbTrail): { minX: number; minZ: number; maxX: number; maxZ: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < t.xs.length; i++) {
    minX = Math.min(minX, t.xs[i] - 30);
    maxX = Math.max(maxX, t.xs[i] + 30);
    minZ = Math.min(minZ, t.zs[i] - 30);
    maxZ = Math.max(maxZ, t.zs[i] + 30);
  }
  return { minX, minZ, maxX, maxZ };
}

/** Height of the drawn terrain tile at (x, z) at a level of detail (same lattice and triangle split as WorldStreamer's tiles). */
function makeTileMeshY(): (x: number, z: number, lod: Lod) => number {
  const caches: Record<Lod, Map<string, number>> = { high: new Map(), mid: new Map(), far: new Map() };
  const step: Record<Lod, number> = { high: CHUNK_SIZE / 160, mid: CHUNK_SIZE / 32, far: CHUNK_SIZE / 16 };
  const vertex = (ix: number, iz: number, lod: Lod): number => {
    const key = `${ix},${iz}`;
    const c = caches[lod];
    let h = c.get(key);
    if (h === undefined) {
      const x = ix * step[lod];
      const z = iz * step[lod];
      h = lod === 'high' ? getTerrainMeshHeight(x, z) : coarseTerrainHeight(x, z, step[lod]);
      c.set(key, h);
    }
    return h;
  };
  return (x, z, lod) => {
    const st = step[lod];
    const gx = x / st;
    const gz = z / st;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const hB = vertex(ix, iz + 1, lod);
    const hD = vertex(ix + 1, iz, lod);
    if (fx + fz <= 1) {
      const hA = vertex(ix, iz, lod);
      return hA + (hD - hA) * fx + (hB - hA) * fz;
    }
    const hC = vertex(ix + 1, iz + 1, lod);
    return hC + (hB - hC) * (1 - fx) + (hD - hC) * (1 - fz);
  };
}

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Packed dirt with tyre lines, stones and leaf litter (u across the trail, v along it). */
function makeDirtTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#8a6a4a';
  g.fillRect(0, 0, 128, 256);
  const r = seeded(7);
  for (let i = 0; i < 2200; i++) {
    const v = 0.7 + r() * 0.5;
    g.fillStyle = `rgba(${Math.round(96 * v)}, ${Math.round(72 * v)}, ${Math.round(50 * v)}, 0.55)`;
    g.fillRect(r() * 128, r() * 256, 1 + r() * 2, 1 + r() * 2);
  }
  // Worn line down the middle and tyre grooves
  for (const [x, w, a] of [[64, 38, 0.18], [52, 3, 0.25], [76, 3, 0.25]] as const) {
    g.fillStyle = `rgba(60, 42, 28, ${a})`;
    for (let y = 0; y < 256; y += 2) g.fillRect(x - w / 2 + Math.sin(y * 0.05) * 3, y, w, 2);
  }
  // Pebbles and leaves
  for (let i = 0; i < 70; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(170, 160, 145, 0.8)' : 'rgba(120, 82, 30, 0.75)';
    g.beginPath();
    g.ellipse(r() * 128, r() * 256, 1 + r() * 2.5, 1 + r() * 1.5, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function fmtKm(m: number): string {
  return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
}

/** A plate: the difficulty colour, the trail's name and its length. */
function makePlateTexture(t: MtbTrail): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f5efe2';
  g.fillRect(0, 0, 512, 128);
  g.fillStyle = t.css;
  g.fillRect(0, 0, 112, 128);
  // Level shape in the colour square (circle blue, square red, diamond black), white
  g.fillStyle = '#ffffff';
  g.beginPath();
  if (t.level === 'black') {
    g.moveTo(56, 30);
    g.lineTo(86, 64);
    g.lineTo(56, 98);
    g.lineTo(26, 64);
  } else if (t.level === 'red') g.rect(32, 40, 48, 48);
  else g.arc(56, 64, 26, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#1f2937';
  g.textBaseline = 'middle';
  g.font = '800 40px sans-serif';
  let size = 40;
  while (g.measureText(t.name).width > 380 && size > 24) g.font = `800 ${(size -= 2)}px sans-serif`;
  g.fillText(t.name, 128, 50);
  g.font = '700 28px sans-serif';
  g.fillStyle = '#4b5563';
  g.fillText(fmtKm(t.length), 128, 96);
  g.strokeStyle = '#3b2412';
  g.lineWidth = 8;
  g.strokeRect(4, 4, 504, 120);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** The trailhead board: the park's name and a map of its trails with their names and lengths. */
function makeBoardTexture(park: MtbPark): THREE.CanvasTexture {
  const trails = MTB_TRAILS.filter((t) => t.park === park.id);
  const W = 1024;
  const H = 768;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#8a5a2b');
  grad.addColorStop(1, '#6b4220');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#fdf6e3';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '900 78px sans-serif';
  g.fillText(park.boardName, W / 2, 70);
  // Map panel
  const mx = 40;
  const my = 130;
  const mw = 600;
  const mh = 590;
  g.fillStyle = '#e8e1c9';
  g.fillRect(mx, my, mw, mh);
  let minX = park.roadAnchor[0];
  let maxX = minX;
  let minZ = park.roadAnchor[1];
  let maxZ = minZ;
  for (const t of trails) {
    for (let i = 0; i < t.xs.length; i++) {
      minX = Math.min(minX, t.xs[i]);
      maxX = Math.max(maxX, t.xs[i]);
      minZ = Math.min(minZ, t.zs[i]);
      maxZ = Math.max(maxZ, t.zs[i]);
    }
  }
  const k = Math.min((mw - 60) / (maxX - minX), (mh - 60) / (maxZ - minZ));
  const ox = mx + (mw - (maxX - minX) * k) / 2;
  const oz = my + (mh - (maxZ - minZ) * k) / 2;
  const P = (x: number, z: number): [number, number] => [ox + (x - minX) * k, oz + (z - minZ) * k];
  // The road
  // Clip the continuous road to the panel. Joining only points inside the frame
  // would draw a shortcut across the trails when the road leaves and re-enters.
  const route = corridorById(park.corridorId)?.route ?? [];
  g.save();
  g.beginPath();
  g.rect(mx, my, mw, mh);
  g.clip();
  g.strokeStyle = '#6b7280';
  g.lineWidth = 9;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  route.forEach(([x, z], i) => (i ? g.lineTo(...P(x, z)) : g.moveTo(...P(x, z))));
  g.stroke();
  g.restore();
  for (const t of trails) {
    g.strokeStyle = t.css;
    g.lineWidth = 6;
    g.beginPath();
    for (let i = 0; i < t.xs.length; i += 3) (i ? g.lineTo(...P(t.xs[i], t.zs[i])) : g.moveTo(...P(t.xs[i], t.zs[i])));
    g.stroke();
  }
  // Trailhead triangle
  const [sx, sz] = P(park.roadAnchor[0], park.roadAnchor[1]);
  g.fillStyle = '#111827';
  g.beginPath();
  g.moveTo(sx, sz - 16);
  g.lineTo(sx + 14, sz + 10);
  g.lineTo(sx - 14, sz + 10);
  g.fill();
  // Legend
  g.textAlign = 'left';
  trails.forEach((t, i) => {
    const y = 180 + i * 140;
    g.fillStyle = t.css;
    g.fillRect(670, y - 34, 68, 68);
    g.strokeStyle = '#fdf6e3';
    g.lineWidth = 3;
    g.strokeRect(670, y - 34, 68, 68);
    g.fillStyle = '#fdf6e3';
    g.font = '800 34px sans-serif';
    let size = 34;
    while (g.measureText(t.name).width > 260 && size > 22) g.font = `800 ${(size -= 2)}px sans-serif`;
    g.fillText(t.name, 754, y - 12);
    g.font = '700 28px sans-serif';
    g.fillStyle = '#f3e2c3';
    g.fillText(fmtKm(t.length), 754, y + 24);
  });
  g.strokeStyle = '#3b2412';
  g.lineWidth = 14;
  g.strokeRect(7, 7, W - 14, H - 14);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export class MtbTrailsScenery {
  public readonly group = new THREE.Group();
  /** Canvas textures to upload at load (main.ts hands them to renderer.initTexture). */
  public readonly textures: THREE.Texture[] = [];
  /** Jump lips as speed bumps for the bike / car hop. */
  public readonly pieces: RibbonPiece[] = [];
  private readonly treeCells: TreeCell[] = [];
  /** Posts, arches, bollards: shown with their chunk's tile at high detail. */
  private readonly propsByChunk = new Map<string, THREE.Object3D[]>();
  private readonly colliderGrid = new Map<string, ColliderBox[]>();
  private colliderCount = 0;
  private readonly dirtMat: THREE.MeshStandardMaterial;
  private wetness = -1;
  private readonly tileMeshY = makeTileMeshY();
  private readonly chunkLod = new Map<string, Lod | null>();
  /** Parks whose jobs have been queued (once per park, on the first approach). */
  private readonly plannedParks = new Set<TrailParkId>();
  /** Solid jobs (they add colliders) not finished yet, per park. */
  private readonly solidJobs = new Map<TrailParkId, Set<string>>();
  /** Every trails job not finished yet. */
  private readonly jobs = new Set<string>();
  /** Debug: pieces of scenery that went live within the fog's reach of the mover (unmasked, that is a pop). */
  public appearedInFog = 0;
  /** While a map jump masks the view the movers are held: solid work waits for the scheduler. */
  public holdForcing = false;
  /** Called with canvas maps as the lazy build makes them, so main.ts can initTexture() them. */
  public onTexturesReady?: (textures: THREE.Texture[]) => void;
  // Forest geometry and materials, made up front so the shader prewarm compiles them
  private readonly trunkGeo: THREE.CylinderGeometry;
  private readonly spruceGeo: THREE.BufferGeometry;
  private readonly beechGeo: THREE.IcosahedronGeometry;
  private readonly trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a3b24, roughness: 0.92, map: treeAtlas() });
  private readonly spruceMat = new THREE.MeshStandardMaterial({ color: 0x2d683b, roughness: 0.94, map: treeAtlas(), alphaTest: 0.48, side: THREE.DoubleSide });
  private readonly beechMat = new THREE.MeshStandardMaterial({ color: 0x608338, roughness: 0.94, map: treeAtlas(), alphaTest: 0.48 });
  /** Hidden stand-ins for every material the build will use (compile() walks hidden objects). */
  private readonly prewarm = new THREE.Group();

  constructor(private readonly scheduler: StreamScheduler) {
    const dirt = makeDirtTexture();
    this.textures.push(dirt);
    this.dirtMat = new THREE.MeshStandardMaterial({
      map: dirt,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -1.5,
      polygonOffsetUnits: -2,
    });
    this.dirtMat.name = 'mtb-trail-dirt';
    // Gone before the edge of the detailed tiles (CHUNK_SIZE away at the nearest), where they are
    // switched on and off a tile at a time
    const treeEnd = Math.min(LOD_DISTANCES.treeFar, CHUNK_SIZE - 20);
    const treeFade = { start: treeEnd - LOD_DISTANCES.treeFarFade, end: treeEnd };
    applyDistanceFade(this.trunkMat, { ...treeFade, key: 'mtb-trunk' });
    applyDistanceFade(this.spruceMat, { ...treeFade, key: 'mtb-spruce' });
    applyDistanceFade(this.beechMat, { ...treeFade, key: 'mtb-beech' });
    for (const mat of [this.dirtMat, this.spruceMat, this.beechMat, this.woodMat, this.darkWoodMat]) dustWithSnow(mat);
    this.trunkGeo = new THREE.CylinderGeometry(0.2, 0.32, 3.2, 5, 1, true);
    this.trunkGeo.translate(0, 1.3, 0);
    this.spruceGeo = tieredConifer(2, 7.2);
    this.spruceGeo.translate(0, 5.6, 0);
    this.beechGeo = new THREE.IcosahedronGeometry(2.7, 0);
    this.beechGeo.scale(1, 1.15, 1);
    this.beechGeo.translate(0, 5.6, 0);
    softenCrown(this.beechGeo, 0, 5.6, 0);
    mapTreePart(this.trunkGeo, 'trunk');
    mapTreePart(this.spruceGeo, 'spruce');
    mapTreePart(this.beechGeo, 'broad');
    // Stand-ins: the ribbon, a plain and an instanced mesh of each forest and timber material,
    // a textured plate. Hidden, never drawn; only there so the boot's compile() builds the
    // programs before the trails ever show (a phone stalls on a program built mid-ride).
    const tiny = new THREE.BoxGeometry(0.01, 0.01, 0.01);
    const ribbonGeo = new THREE.BufferGeometry();
    ribbonGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    ribbonGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2));
    ribbonGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(9), 3));
    ribbonGeo.computeVertexNormals();
    // Programs differ by whether the mesh takes shadows: a stand-in for each case
    const stand = (mesh: THREE.Mesh): void => {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.prewarm.add(mesh);
      const plain = mesh.clone();
      plain.receiveShadow = false;
      this.prewarm.add(plain);
    };
    stand(new THREE.Mesh(ribbonGeo, this.dirtMat));
    for (const mat of [this.trunkMat, this.spruceMat, this.beechMat]) stand(new THREE.InstancedMesh(tiny, mat, 1));
    for (const mat of [this.woodMat, this.darkWoodMat]) stand(new THREE.Mesh(tiny, mat));
    const plateTex = new THREE.CanvasTexture(document.createElement('canvas'));
    stand(new THREE.Mesh(tiny, new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.7 })));
    stand(new THREE.Mesh(tiny, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 })));
    this.prewarm.visible = false;
    this.prewarm.name = 'mtb-trails-prewarm';
    this.group.add(this.prewarm);
  }

  /**
   * Queues one park's jobs on the scheduler (once). They run nearest first within the frame's
   * budget; solid ones (forest layout, trailhead, posts) carry colliders.
   */
  private plan(park: MtbPark): void {
    if (this.plannedParks.has(park.id)) return;
    this.plannedParks.add(park.id);
    const solidSet = new Set<string>();
    this.solidJobs.set(park.id, solidSet);
    const add = (id: string, box: { minX: number; minZ: number; maxX: number; maxZ: number }, solid: boolean, start: () => JobStep, rank = 0, forceByArea = solid): void => {
      this.jobs.add(id);
      if (solid) solidSet.add(id);
      const job: StreamJob = {
        id,
        kind: `trails:${id.split(':')[1]}`,
        event: 'scenery',
        ...box,
        solid: forceByArea,
        rank,
        start: () => this.tracked(park.id, id, start()),
      };
      this.scheduler.add(job);
    };
    const info = PARK_INFO.get(park.id)!;
    const [sx, sz] = [park.spawn.x, park.spawn.z];
    add(`trails:forest:${park.id}`, info.box, true, () => this.buildForest(park), 0, false);
    add(`trails:trailhead:${park.id}`, { minX: sx - 60, minZ: sz - 60, maxX: sx + 60, maxZ: sz + 60 }, true, () => this.buildTrailhead(park), 1);
    for (const t of MTB_TRAILS) {
      if (t.park !== park.id) continue;
      add(`trails:ribbon:${t.id}`, trailBox(t), false, () => this.buildRibbon(t), 2);
      add(`trails:posts:${t.id}`, trailBox(t), true, () => this.buildPostsAndCrossings(t), 3);
    }
  }

  /** Runs a job's steps and keeps the lists of what is still to come. */
  private *tracked(parkId: TrailParkId, id: string, it: JobStep): JobStep {
    yield* it;
    this.jobs.delete(id);
    this.solidJobs.get(parkId)?.delete(id);
  }

  /** Everything built now (debug checks; a player never needs this). */
  public ensureBuilt(): void {
    for (const park of MTB_PARKS) this.plan(park);
    // The forest's layout queues its cells' jobs as it ends: go round until nothing is left
    for (let guard = 0; this.jobs.size > 0 && guard < 8; guard++) this.scheduler.finishWhere((job) => this.jobs.has(job.id));
  }

  /** Jobs of the trails still queued (debug). */
  public get pendingJobs(): number {
    return this.jobs.size;
  }

  /** A piece of scenery goes live: shown as its tile's detail says, frozen, counted if it appeared in view. */
  private goLive(obj: THREE.Object3D, key: string, showAt: 'any' | 'high'): void {
    const lod = this.chunkLod.get(key) ?? null;
    obj.visible = showAt === 'any' ? lod !== null : lod === 'high';
    freezeStatic(obj);
    if (obj.visible) {
      const [cx, cz] = key.split('_').map(Number);
      const x = this.scheduler.moverX;
      const z = this.scheduler.moverZ;
      const d = Math.hypot(Math.max(cx * CHUNK_SIZE - x, 0, x - (cx + 1) * CHUNK_SIZE), Math.max(cz * CHUNK_SIZE - z, 0, z - (cz + 1) * CHUNK_SIZE));
      if (d < this.scheduler.fogReach) this.appearedInFog++;
    }
  }

  // ---------------------------------------------------------------------------------------- ribbon

  /** A trail's ribbon, a piece at a time from the top (each piece goes live when it is done). */
  private *buildRibbon(t: MtbTrail): JobStep {
    const p = { x: 0, z: 0, nx: 0, nz: 0 };
    // Sections every RIBBON_STEP m, broken where the trail is on the road and split by chunk
    type Sec = { s: number; x: number; z: number; nx: number; nz: number };
    const pieces: Array<{ secs: Sec[]; key: string }> = [];
    let run: Sec[] = [];
    let runKey = '';
    const flush = (): void => {
      if (run.length >= 2) pieces.push({ secs: run, key: runKey });
      run = [];
    };
    const onRoad = (s: number): boolean => t.road.some(([a, b]) => s >= a - 0.2 && s <= b + 0.2);
    let n = 0;
    for (let s = 0; s <= t.length + 1e-3; s += RIBBON_STEP) {
      if (++n % 400 === 0) yield;
      const sc = Math.min(s, t.length);
      if (onRoad(sc)) {
        flush();
        continue;
      }
      pointOnTrail(t, sc, p);
      const sec = { s: sc, x: p.x, z: p.z, nx: p.nx, nz: p.nz };
      const key = chunkKey(p.x, p.z);
      if (run.length > 0 && key !== runKey) {
        // Close this piece on the boundary section and start the next one from it (no gap)
        run.push(sec);
        const last = run[run.length - 2];
        flush();
        run.push(last, sec);
      } else run.push(sec);
      runKey = key;
    }
    flush();
    for (const piece of pieces) yield* this.addRibbonPiece(t, piece.secs, piece.key);
  }

  /** Lateral offsets of one cross-section: toe, edge, ..., edge, toe (left to right). */
  private sectionCols(t: MtbTrail, sec: { s: number; x: number; z: number; nx: number; nz: number }): number[] {
    const k = Math.round(sec.s / 0.5);
    const berm = t.bermH[Math.min(t.bermH.length - 1, k)] ?? 0;
    const side = t.bermSide[Math.min(t.bermSide.length - 1, k)] ?? 0;
    const halfL = TRAIL_HALF + (side < 0 ? (berm / 0.9) * BERM_WALL : 0);
    const halfR = TRAIL_HALF + (side > 0 ? (berm / 0.9) * BERM_WALL : 0);
    // Toe: where the fill slope meets the ground (a short skirt where there is none)
    const toe = (dir: number, half: number): number => {
      for (let d = half + 0.25; d <= half + 5; d += 0.25) {
        const x = sec.x + sec.nx * d * dir;
        const z = sec.z + sec.nz * d * dir;
        const g = trailGroundAt(x, z);
        if (g.trail !== t || g.y <= getTerrainHeight(x, z) + 0.01) return d;
      }
      return half + 5;
    };
    const tl = toe(-1, halfL);
    const tr = toe(1, halfR);
    return [-tl, -halfL, -halfL * 0.5, 0, halfR * 0.5, halfR, tr];
  }

  private *addRibbonPiece(t: MtbTrail, secs: Array<{ s: number; x: number; z: number; nx: number; nz: number }>, key: string): JobStep {
    const COLS = 7;
    const n = secs.length;
    const pos: Record<Lod, Float32Array> = { high: new Float32Array(n * COLS * 3), mid: new Float32Array(n * COLS * 3), far: new Float32Array(n * COLS * 3) };
    const uv = new Float32Array(n * COLS * 2);
    const col = new Float32Array(n * COLS * 3);
    const index: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i % 8 === 7) yield;
      const sec = secs[i];
      const lats = this.sectionCols(t, sec);
      for (let c = 0; c < COLS; c++) {
        const lat = lats[c];
        const x = sec.x + sec.nx * lat;
        const z = sec.z + sec.nz * lat;
        const terrain = getTerrainHeight(x, z);
        const g = trailGroundAt(x, z);
        const lift = c === 0 || c === COLS - 1 ? 0 : Math.max(0, (g.trail ? g.y : terrain) - terrain);
        const v = (i * COLS + c) * 3;
        for (const lod of ['high', 'mid', 'far'] as const) {
          pos[lod][v] = x;
          pos[lod][v + 1] = this.tileMeshY(x, z, lod) + lift + RIBBON_LIFT;
          pos[lod][v + 2] = z;
        }
        uv[(i * COLS + c) * 2] = (lat + 4) / 1.7;
        uv[(i * COLS + c) * 2 + 1] = sec.s / 3.4;
        // Packed light centre, darker edges, the fill slopes towards the colour of the grass
        const shade = c === 0 || c === COLS - 1 ? [0.36, 0.44, 0.27] : c === 1 || c === COLS - 2 ? [0.74, 0.68, 0.6] : c === 3 ? [1.12, 1.06, 1.0] : [1.02, 0.97, 0.9];
        col.set(shade, v);
      }
      if (i > 0) {
        for (let c = 0; c < COLS - 1; c++) {
          const a = (i - 1) * COLS + c;
          const b = i * COLS + c;
          index.push(a, a + 1, b, a + 1, b + 1, b); // counter-clockwise seen from above
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos.high), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(index);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    if (geo.boundingSphere) geo.boundingSphere.radius += 30; // room for the coarse tiles' heights
    const mesh = new THREE.Mesh(geo, this.dirtMat);
    mesh.name = `mtb-trail-${t.id}`;
    mesh.receiveShadow = true;
    mesh.userData.trail = t.id;
    const piece: RibbonPiece = { mesh, key, pos, lod: 'high' };
    // Heights for the tile's detail as it is now (setTileLod keeps it in step from here on)
    const lod = this.chunkLod.get(key) ?? null;
    if (lod && lod !== 'high') {
      piece.lod = lod;
      (geo.getAttribute('position').array as Float32Array).set(pos[lod]);
    }
    this.group.add(mesh);
    this.pieces.push(piece);
    this.goLive(mesh, key, 'any');
  }

  // ---------------------------------------------------------------------------------------- forest

  private addCollider(x: number, z: number, hx: number, hz: number, label: string): void {
    // Filed under the cell of its centre (collect() reaches far enough for the biggest box)
    const box: ColliderBox = { minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, label };
    const k = `${Math.floor(x / COLLIDER_CELL)},${Math.floor(z / COLLIDER_CELL)}`;
    let list = this.colliderGrid.get(k);
    if (!list) this.colliderGrid.set(k, (list = []));
    list.push(box);
    this.colliderCount++;
  }

  /**
   * The forest's layout in slices (a seeded walk down every trail: the same trees every time,
   * every trunk solid as soon as it is placed), then one job per 400 m cell for its meshes.
   */
  private *buildForest(park: MtbPark): JobStep {
    const rand = seeded(park.id === 'przegibek' ? 1337 : 2048);
    const keepOut = ((TRAIL_DATA as unknown as { keepOut?: number[][] }).keepOut ?? []).map(([x, z, r]) => ({ x, z, r }));
    keepOut.push({ x: park.roadAnchor[0], z: park.roadAnchor[1], r: SUMMIT_PAD_RADIUS + 14 });
    keepOut.push({ x: park.hub[0], z: park.hub[1], r: 30 }); // the start area
    const taken = new Map<string, Array<[number, number]>>();
    const near = (x: number, z: number, r: number): boolean => {
      const cx = Math.floor(x / 4);
      const cz = Math.floor(z / 4);
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const [px, pz] of taken.get(`${cx + i},${cz + j}`) ?? []) if (Math.hypot(px - x, pz - z) < r) return true;
        }
      }
      return false;
    };
    type Tree = { x: number; y: number; z: number; s: number; rot: number; beech: boolean };
    const cells = new Map<string, Tree[]>();
    const p = { x: 0, z: 0, nx: 0, nz: 0 };
    let steps = 0;
    for (const t of MTB_TRAILS) {
      if (t.park !== park.id) continue;
      for (let s = 0; s < t.length; s += 2.5) {
        if (++steps % 12 === 0) yield;
        pointOnTrail(t, s, p);
        for (const side of [-1, 1]) {
          for (const [lo, hi, prob] of [[2.6, 7, 0.6], [7, 26, 0.55]] as const) {
            if (rand() > prob) continue;
            const lat = lo + rand() * (hi - lo);
            const x = p.x + p.nx * lat * side + (rand() - 0.5) * 2;
            const z = p.z + p.nz * lat * side + (rand() - 0.5) * 2;
            // Clear of every trail's surface and fill slope, of the road, the pad, summit scenery and buildings
            const nt = nearestTrail(x, z, 8);
            if (nt.trail && nt.d < TRAIL_HALF + BERM_WALL + 1.2) continue;
            if (trailGroundAt(x, z).trail) continue;
            if (keepOut.some((k) => Math.hypot(k.x - x, k.z - z) < k.r)) continue;
            if (nearestCorridorPoint(x, z).d < 14) continue;
            if (isOnSummitScenery(x, z, 4)) continue;
            if (signedUpperReservoirDistance(x, z) > -6) continue;
            if (near(x, z, 2.4)) continue;
            const tk = `${Math.floor(x / 4)},${Math.floor(z / 4)}`;
            let tl = taken.get(tk);
            if (!tl) taken.set(tk, (tl = []));
            tl.push([x, z]);
            const beech = rand() < 0.35;
            const tree = { x, y: getTerrainHeight(x, z), z, s: 0.85 + rand() * 0.7, rot: rand() * Math.PI * 2, beech };
            const ck = `${Math.floor(x / TREE_CELL)},${Math.floor(z / TREE_CELL)}`;
            let list = cells.get(ck);
            if (!list) cells.set(ck, (list = []));
            list.push(tree);
            this.addCollider(x, z, 0.3, 0.3, beech ? 'Buk' : 'Świerk');
          }
        }
      }
    }
    for (const [key, trees] of cells) {
      const [cx, cz] = key.split(',').map(Number);
      const id = `trails:trees:${park.id}:${key}`;
      this.jobs.add(id);
      this.scheduler.add({
        id,
        kind: 'trails:trees',
        event: 'scenery',
        minX: cx * TREE_CELL,
        minZ: cz * TREE_CELL,
        maxX: (cx + 1) * TREE_CELL,
        maxZ: (cz + 1) * TREE_CELL,
        rank: 1,
        start: () => this.tracked(park.id, id, this.buildTreeCell(key, cx, cz, trees)),
      });
    }
  }

  /** The instanced trunks and crowns of one forest cell. */
  private *buildTreeCell(key: string, cx: number, cz: number, trees: Array<{ x: number; y: number; z: number; s: number; rot: number; beech: boolean }>): JobStep {
    const { trunkGeo, spruceGeo, beechGeo, trunkMat, spruceMat, beechMat } = this;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    {
      const spruces = trees.filter((tr) => !tr.beech);
      const beeches = trees.filter((tr) => tr.beech);
      const meshes: THREE.InstancedMesh[] = [];
      const trunk = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
      trees.forEach((tr, i) => {
        q.setFromAxisAngle(up, tr.rot);
        // The trunk runs ~40 % of the way up into its crown (TreeBuilder's rule): to 5.0 × the
        // spruce cone's height scale, to 5.8 m × s in the beech's ball
        const sy = tr.beech ? tr.s * 2.0 : tr.s * spruceStretch(tr) * 1.72;
        trunk.setMatrixAt(i, m.compose(v.set(tr.x, tr.y - 0.3, tr.z), q, sc.set(tr.s, sy, tr.s)));
      });
      meshes.push(trunk);
      if (spruces.length) {
        const crown = new THREE.InstancedMesh(spruceGeo, spruceMat, spruces.length);
        spruces.forEach((tr, i) => {
          q.setFromAxisAngle(up, tr.rot);
          crown.setMatrixAt(i, m.compose(v.set(tr.x, tr.y - 0.3, tr.z), q, sc.set(tr.s, tr.s * spruceStretch(tr), tr.s)));
        });
        crown.castShadow = true;
        tagTreePair(crown, trunk, 'spruce', spruces.map((tr) => trees.indexOf(tr)));
        meshes.push(crown);
      }
      if (beeches.length) {
        const crown = new THREE.InstancedMesh(beechGeo, beechMat, beeches.length);
        beeches.forEach((tr, i) => {
          q.setFromAxisAngle(up, tr.rot);
          crown.setMatrixAt(i, m.compose(v.set(tr.x, tr.y - 0.3 + tr.s * 0.6, tr.z), q, sc.set(tr.s, tr.s, tr.s)));
        });
        crown.castShadow = true;
        tagTreePair(crown, trunk, 'beech', beeches.map((tr) => trees.indexOf(tr)));
        meshes.push(crown);
      }
      const centre = chunkKey((cx + 0.5) * TREE_CELL, (cz + 0.5) * TREE_CELL);
      for (const mesh of meshes) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        mesh.receiveShadow = true;
        mesh.name = 'mtb-forest';
        this.group.add(mesh);
        this.goLive(mesh, centre, 'high');
      }
      this.treeCells.push({ key, chunk: centre, cx: (cx + 0.5) * TREE_CELL, cz: (cz + 0.5) * TREE_CELL, meshes });
    }
  }

  /** Trees, colliders: how many (debug). */
  public get stats(): { trees: number; colliders: number; pieces: number; treeMeshes: number } {
    let trees = 0;
    for (const c of this.treeCells) trees += c.meshes[0].count;
    return { trees, colliders: this.colliderCount, pieces: this.pieces.length, treeMeshes: this.treeCells.reduce((a, c) => a + c.meshes.length, 0) };
  }

  // ---------------------------------------------------------------------------------------- props

  private addProp(obj: THREE.Object3D, x: number, z: number): void {
    const key = chunkKey(x, z);
    let list = this.propsByChunk.get(key);
    if (!list) this.propsByChunk.set(key, (list = []));
    list.push(obj);
    this.group.add(obj);
    this.goLive(obj, key, 'high');
  }

  private readonly woodMat = new THREE.MeshStandardMaterial({ color: 0x7a4f2a, roughness: 0.85 });
  private readonly darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x4a2f18, roughness: 0.9 });
  private readonly plateMats = new Map<string, THREE.MeshStandardMaterial>();

  private plateMat(t: MtbTrail): THREE.MeshStandardMaterial {
    let mat = this.plateMats.get(t.id);
    if (!mat) {
      const tex = makePlateTexture(t);
      this.textures.push(tex);
      this.onTexturesReady?.([tex]);
      mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 });
      this.plateMats.set(t.id, mat);
    }
    return mat;
  }

  /** Ground for a prop at (x, z): the terrain (props stand beside the trail, never on it). */
  private groundY(x: number, z: number): number {
    return getTerrainHeight(x, z);
  }

  private *buildTrailhead(park: MtbPark): JobStep {
    // Board: beside the landing spot, facing it
    const [bx, bz] = park.boardPos;
    const board = new THREE.Group();
    board.position.set(bx, this.groundY(bx, bz), bz);
    board.rotation.y = Math.atan2(park.spawn.x - bx, park.spawn.z - bz);
    const dx = Math.cos(board.rotation.y);
    const dz = -Math.sin(board.rotation.y);
    for (const side of [-1.75, 1.75]) {
      const base = this.groundY(bx + dx * side, bz + dz * side) - board.position.y - 0.1;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.2, 3.6 - base, 0.2), this.darkWoodMat);
      post.position.set(side, (3.6 + base) / 2, 0);
      post.castShadow = true;
      board.add(post);
    }
    const tex = makeBoardTexture(park);
    this.textures.push(tex);
    this.onTexturesReady?.([tex]);
    yield;
    const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 });
    const panel = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.55, 0.1), [this.woodMat, this.woodMat, this.woodMat, this.woodMat, face, this.woodMat]);
    panel.position.set(0, 2.15, 0.08);
    panel.castShadow = true;
    board.add(panel);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.12, 0.8), this.darkWoodMat);
    roof.position.set(0, 3.55, 0.1);
    roof.rotation.x = -0.12;
    board.add(roof);
    this.addProp(board, bx, bz);
    // A diagonal board needs boxes along its face so the posts stay solid
    // without blocking the approach to a neighbouring start.
    for (let i = -3; i <= 3; i++) this.addCollider(bx + dx * i * 0.55, bz + dz * i * 0.55, 0.32, 0.32, park.boardName);

    // A start arch over each trail 3 m past its first point, facing up the trail
    const p = { x: 0, z: 0, nx: 0, nz: 0 };
    const gates: Array<[number, number, number, number]> = [];
    for (const t of MTB_TRAILS) {
      if (t.park !== park.id) continue;
      pointOnTrail(t, 3, p);
      const yaw = Math.atan2(-p.nz, p.nx); // the arch spans the trail (its local x along the normal)
      const arch = new THREE.Group();
      arch.position.set(p.x, this.groundY(p.x, p.z), p.z);
      arch.rotation.y = yaw;
      for (const side of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 2.9, 0.22), this.darkWoodMat);
        post.position.set(side * 1.35, 1.45, 0);
        post.castShadow = true;
        arch.add(post);
        this.addCollider(p.x + p.nx * 1.35 * side, p.z + p.nz * 1.35 * side, 0.14, 0.14, t.name);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.16, 0.2), this.darkWoodMat);
      beam.position.set(0, 2.85, 0);
      arch.add(beam);
      const plateMat = this.plateMat(t);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.6, 0.06), [this.woodMat, this.woodMat, this.woodMat, this.woodMat, plateMat, plateMat]);
      plate.position.set(0, 2.42, 0);
      arch.add(plate);
      // Difficulty marker on top: a disc in the trail's colour
      const marker = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.06, 16), new THREE.MeshStandardMaterial({ color: new THREE.Color(t.css), roughness: 0.5 }));
      marker.rotation.x = Math.PI / 2;
      marker.position.set(0, 3.25, 0);
      arch.add(marker);
      this.addProp(arch, p.x, p.z);
      gates.push([p.x + p.nx * 1.6, p.z + p.nz * 1.6, p.x - p.nx * 1.6, p.z - p.nz * 1.6]);
      yield;
    }
    // Rail fence between the arches: sorted across the spawn's right-hand axis so arches link in order
    const rx = Math.cos(park.spawn.heading);
    const rz = -Math.sin(park.spawn.heading);
    gates.sort((a, b) => (a[0] * rx + a[1] * rz) - (b[0] * rx + b[1] * rz));
    const rails: Array<[number, number, number, number]> = [];
    for (let i = 0; i < gates.length - 1; i++) {
      // Join the end of one arch to the nearer end of the next
      const a = gates[i];
      const b = gates[i + 1];
      const ends = [[a[0], a[1]], [a[2], a[3]]];
      const starts = [[b[0], b[1]], [b[2], b[3]]];
      let best: [number, number, number, number] = [0, 0, 0, 0];
      let bd = Infinity;
      for (const e of ends) for (const s of starts) {
        const d = Math.hypot(e[0] - s[0], e[1] - s[1]);
        if (d < bd) {
          bd = d;
          best = [e[0], e[1], s[0], s[1]];
        }
      }
      rails.push(best);
    }
    for (const r of rails) this.addRail(r[0], r[1], r[2], r[3]);
  }

  /** A two-rail timber fence from (ax, az) to (bx, bz), solid along its length. */
  private addRail(ax: number, az: number, bx: number, bz: number): void {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.5) return;
    const n = Math.max(1, Math.round(len / 2.5));
    const fence = new THREE.Group();
    const yaw = Math.atan2(bx - ax, bz - az);
    for (let i = 0; i <= n; i++) {
      const x = ax + ((bx - ax) * i) / n;
      const z = az + ((bz - az) * i) / n;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.1, 6), this.darkWoodMat);
      post.position.set(x, this.groundY(x, z) + 0.5, z);
      fence.add(post);
      this.addCollider(x, z, 0.35, 0.35, 'Barierka');
      if (i > 0) {
        const px = ax + ((bx - ax) * (i - 1)) / n;
        const pz = az + ((bz - az) * (i - 1)) / n;
        const y1 = this.groundY(px, pz);
        const y2 = this.groundY(x, z);
        for (const h of [0.45, 0.9]) {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, Math.hypot(x - px, z - pz)), this.woodMat);
          rail.position.set((x + px) / 2, (y1 + y2) / 2 + h, (z + pz) / 2);
          rail.rotation.set(-Math.atan2(y2 - y1, Math.hypot(x - px, z - pz)), yaw, 0, 'YXZ');
          fence.add(rail);
        }
        this.addCollider((x + px) / 2, (z + pz) / 2, 0.45, 0.45, 'Barierka');
      }
    }
    this.addProp(fence, (ax + bx) / 2, (az + bz) / 2);
  }

  /** Name posts every ~260 m, and bollards with rails where the trail meets the road. */
  private *buildPostsAndCrossings(t: MtbTrail): JobStep {
    const p = { x: 0, z: 0, nx: 0, nz: 0 };
    const nearRoad = (s: number, m: number): boolean => t.road.some(([a, b]) => s > a - m && s < b + m);
    const post = (s: number, side: number): void => {
      pointOnTrail(t, s, p);
      // Off the edge, past any fill slope
      let lat = TRAIL_HALF + 0.6;
      while (lat < 7 && trailGroundAt(p.x + p.nx * lat * side, p.z + p.nz * lat * side).trail) lat += 0.25;
      lat += 0.35;
      const x = p.x + p.nx * lat * side;
      const z = p.z + p.nz * lat * side;
      const g = new THREE.Group();
      g.position.set(x, this.groundY(x, z), z);
      // Plate faces riders coming down: its front (+z local) points back up the trail
      g.rotation.y = Math.atan2(-p.nz, p.nx);
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.5, 0.14), this.darkWoodMat);
      pole.position.y = 0.75;
      pole.castShadow = true;
      g.add(pole);
      const mat = this.plateMat(t);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.225, 0.04), [this.woodMat, this.woodMat, this.woodMat, this.woodMat, mat, mat]);
      plate.position.set(0, 1.32, 0.09);
      g.add(plate);
      this.addProp(g, x, z);
      this.addCollider(x, z, 0.12, 0.12, t.name);
    };
    for (let s = 120; s < t.length - 60; s += 260) {
      if (nearRoad(s, 40)) continue;
      post(s, s % 520 < 260 ? 1 : -1);
      yield;
    }
    // Where the trail meets the road: bollards a bike passes between (1.66 m) and rails either
    // side out to the trees, on each side of the carriageway it touches; a name post beside them
    for (const [a, b] of t.road) {
      for (const [s, dir] of [[a - 1.5, -1], [b + 1.5, 1]] as const) {
        if (s < 1 || s > t.length - 0.5) continue;
        pointOnTrail(t, s, p);
        for (const side of [-1, 1]) {
          const x = p.x + p.nx * 0.95 * side;
          const z = p.z + p.nz * 0.95 * side;
          const bol = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.95, 8), this.darkWoodMat);
          bol.position.set(x, getTerrainHeight(x, z) + 0.45, z);
          bol.castShadow = true;
          this.addProp(bol, x, z);
          this.addCollider(x, z, 0.12, 0.12, 'Słupek');
          this.addRail(p.x + p.nx * 1.7 * side, p.z + p.nz * 1.7 * side, p.x + p.nx * 7.5 * side, p.z + p.nz * 7.5 * side);
        }
        const off = Math.min(t.length - 1, Math.max(1, s + dir * 4));
        if (!nearRoad(off, 0.5)) post(off, 1);
        yield;
      }
    }
  }

  // ---------------------------------------------------------------------------------------- runtime

  /** The tile at chunk (cx, cz) is now drawn at `lod` (null: not drawn). */
  public setTileLod(cx: number, cz: number, lod: Lod | null): void {
    const key = `${cx}_${cz}`;
    if (this.chunkLod.get(key) === lod) return;
    this.chunkLod.set(key, lod);
    if (lod !== null) {
      for (const park of MTB_PARKS) {
        if (!this.plannedParks.has(park.id) && PARK_INFO.get(park.id)!.chunks.has(key)) this.plan(park);
      }
    }
    this.applyTileLod(key, lod);
  }

  private applyTileLod(key: string, lod: Lod | null): void {
    for (const piece of this.pieces) {
      if (piece.key !== key) continue;
      piece.mesh.visible = lod !== null;
      if (lod && lod !== piece.lod) {
        piece.lod = lod;
        const attr = piece.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        (attr.array as Float32Array).set(piece.pos[lod]);
        attr.needsUpdate = true;
      }
    }
    for (const obj of this.propsByChunk.get(key) ?? []) obj.visible = lod === 'high';
    for (const cell of this.treeCells) {
      if (cell.chunk === key) for (const m of cell.meshes) m.visible = lod === 'high';
    }
  }

  /** Current LOD of a piece's tile (debug). */
  public lodOf(key: string): Lod | null {
    return this.chunkLod.get(key) ?? null;
  }

  /** Dirt darkens and goes glossy as it gets wet (0..1). */
  public setWetness(w: number): void {
    const q = Math.round(w * 20) / 20;
    if (q === this.wetness) return;
    this.wetness = q;
    this.dirtMat.color.setScalar(1 - 0.38 * q);
    this.dirtMat.roughness = 0.96 - 0.4 * q;
  }

  /** Solid boxes near (x, z): tree trunks, posts, arches, rails (within `pad` m, at most 48). */
  public collect(x: number, z: number, pad: number, out: ColliderBox[]): void {
    const park = parkAt(x, z);
    if (park) {
      if (!this.plannedParks.has(park.id)) this.plan(park);
      const solidSet = this.solidJobs.get(park.id);
      if (solidSet && solidSet.size > 0 && !this.holdForcing) {
        this.scheduler.finishWhere((job) => solidSet.has(job.id));
      }
    } else if (this.plannedParks.size === 0) {
      return;
    }
    const r = Math.min(pad, 48) + 2;
    for (let cx = Math.floor((x - r) / COLLIDER_CELL); cx <= Math.floor((x + r) / COLLIDER_CELL); cx++) {
      for (let cz = Math.floor((z - r) / COLLIDER_CELL); cz <= Math.floor((z + r) / COLLIDER_CELL); cz++) {
        const list = this.colliderGrid.get(`${cx},${cz}`);
        if (list) for (const c of list) out.push(c);
      }
    }
  }

  /** Every solid box of the trails (debug checks). */
  public allColliders(): ColliderBox[] {
    this.ensureBuilt();
    const out: ColliderBox[] = [];
    for (const list of this.colliderGrid.values()) out.push(...list);
    return out;
  }
}

export { LEVEL_CSS };
