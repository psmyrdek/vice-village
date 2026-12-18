/**
 * Street name plates at junctions, as on Polish streets: a blue plate with a white frame,
 * a small "ul." and the name in white capitals, on a grey post at the corner. One post per
 * junction (streets that meet within a few metres share it), carrying a plate for each
 * street; each plate runs along the street it names, so it faces the drivers on the cross
 * street and reads along their approach.
 *
 * Where a post may stand is decided against every carriageway, track and river in the game
 * (roadClearance.ts: core streets, every chunk's roads loaded or not, the Przegibek road,
 * the railway), never against the roads of one file only. Posts stand behind the pavement
 * where there is one, so the walker's path stays free.
 *
 * Cost: every sign of one build (the Zarzecze core, or one streamed chunk) is one merged
 * mesh with one material and one texture atlas (all its names plus a metal swatch for the
 * posts), so a chunk adds one draw call. Posts are solid (a ColliderBox each).
 */
import * as THREE from 'three';
import { ColliderBox, getRaisedSurfaceLift, getTerrainHeight } from './mapData';
import { breakableProps } from './BreakableProps';
import { BASIN_ROADS, EXPRESSWAY_NAMES, clearanceAt } from './roadClearance';
import { StreetName, splitStreetName, streetNameForms } from './streetNames';

export interface SignRoad {
  name: string;
  /** Full carriageway width (m), as built. */
  width: number;
  points: Array<[number, number]>;
}

interface Plate {
  name: StreetName;
  /** Unit direction the plate runs from the post (along its street). */
  dx: number;
  dz: number;
}

export interface SignSpot {
  x: number;
  z: number;
  plates: Plate[];
}

interface Arm {
  raw: string;
  name: StreetName | null;
  half: number;
  dx: number;
  dz: number;
  ang: number;
}

interface Junction {
  x: number;
  z: number;
  key: string;
  arms: Arm[];
}

const POST_RADIUS = 0.05;
/** Plate height (m): a little over life size, so the name reads from a moving car. */
const PLATE_H = 0.56;
const PLATE_T = 0.025;
/**
 * Plate centres above the ground, top level first. The third level is used only by posts
 * with three or more streets and keeps its lower edge above 1.4 m (posts stand off the pavement).
 */
const PLATE_Y = [2.9, 2.3, 1.7];
const MAX_PLATES = 5;
/** Clearances of a post from the nearest carriageway edge tried in turn: verge, behind the pavement. */
const EDGE_CLEARS = [1.7, 2.75, 3.4];
/** Junctions closer than this share one post. */
const CLUSTER_R = 25;
/** Atlas: plate height in texture pixels and the widest plate. */
const SLOT_H = 96;
const SLOT_MAX_W = 448;
const PLATE_MIN_PX = 200;
const GUTTER = 6;
const ATLAS_W = 2048;
const NAME_PX = 66;

// ---- night glow and texture upload, shared by every build ----------------------------

const liveMaterials = new Set<THREE.MeshStandardMaterial>();
let glow = 0;
let initTexture: ((tex: THREE.Texture) => void) | null = null;

/** Uploads each atlas as it is made (renderer.initTexture), so its first frame never stalls. */
export function setStreetSignTextureInit(fn: (tex: THREE.Texture) => void): void {
  initTexture = fn;
}

/**
 * Plates are retroreflective: at night and in thick weather they pick up headlights and
 * lamps and stay readable. Modelled as a little emission on the plate faces only (the posts,
 * the plate edges and the backs of nothing else light up); 0 = daylight.
 */
export function setStreetSignGlow(value: number): void {
  if (Math.abs(value - glow) < 1e-3) return;
  glow = value;
  for (const m of liveMaterials) m.emissiveIntensity = glow;
}

/** Plate names and post positions, for the debug API. */
export interface StreetSignInfo {
  x: number;
  z: number;
  names: string[];
}

// ---- where posts go ------------------------------------------------------------------

/** Unit direction from (point at segment `seg`, parameter `t`) walking `sign` along the polyline ~8 m. */
function armFrom(points: Array<[number, number]>, seg: number, t: number, sign: 1 | -1): { dx: number; dz: number } | null {
  const [ax, az] = points[seg];
  const [bx, bz] = points[seg + 1];
  const sx = ax + (bx - ax) * t;
  const sz = az + (bz - az) * t;
  let i = sign > 0 ? seg + 1 : seg;
  let px = sx;
  let pz = sz;
  let walked = 0;
  while (i >= 0 && i < points.length) {
    const [qx, qz] = points[i];
    walked = Math.hypot(qx - sx, qz - sz);
    px = qx;
    pz = qz;
    if (walked >= 8) break;
    i += sign;
  }
  if (walked < 3) return null;
  return { dx: (px - sx) / walked, dz: (pz - sz) / walked };
}

/** Plate width (m) for a name, as drawn in the atlas. */
function plateWidthM(name: StreetName): number {
  return (PLATE_H * plateWidthPx(name)) / SLOT_H;
}

/** Every junction of `roads` where streets with different names meet, with its arms. */
function findJunctions(roads: SignRoad[]): Junction[] {
  const out: Junction[] = [];
  const bbox = roads.map((r) => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of r.points) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    return { minX, maxX, minZ, maxZ };
  });
  for (let a = 0; a < roads.length; a++) {
    const ra = roads[a];
    if (ra.points.length < 2) continue;
    for (let v = 0; v < ra.points.length; v++) {
      const [vx, vz] = ra.points[v];
      for (let b = 0; b < roads.length; b++) {
        if (b === a) continue;
        const rb = roads[b];
        if (rb.name === ra.name || rb.points.length < 2) continue;
        const bb = bbox[b];
        if (vx < bb.minX - 1 || vx > bb.maxX + 1 || vz < bb.minZ - 1 || vz > bb.maxZ + 1) continue;
        // Does road b pass through this vertex of road a?
        let hitSeg = -1;
        let hitT = 0;
        for (let i = 0; i < rb.points.length - 1; i++) {
          const [x1, z1] = rb.points[i];
          const [x2, z2] = rb.points[i + 1];
          const dx = x2 - x1;
          const dz = z2 - z1;
          const l2 = dx * dx + dz * dz;
          if (l2 < 1e-4) continue;
          const t = Math.max(0, Math.min(1, ((vx - x1) * dx + (vz - z1) * dz) / l2));
          if (Math.hypot(vx - (x1 + t * dx), vz - (z1 + t * dz)) < 0.8) {
            hitSeg = i;
            hitT = t;
            break;
          }
        }
        if (hitSeg < 0) continue;
        const nameA = splitStreetName(ra.name);
        const nameB = splitStreetName(rb.name);
        if (!nameA && !nameB) continue;
        const key = [ra.name, rb.name].sort().join('|');
        if (out.some((j) => j.key === key && Math.hypot(j.x - vx, j.z - vz) < 2)) continue;

        const arms: Arm[] = [];
        const addArm = (road: SignRoad, name: StreetName | null, dir: { dx: number; dz: number } | null) => {
          if (!dir) return;
          arms.push({ raw: road.name, name, half: road.width / 2, dx: dir.dx, dz: dir.dz, ang: Math.atan2(dir.dz, dir.dx) });
        };
        const segA = Math.min(v, ra.points.length - 2);
        const tA = v === ra.points.length - 1 ? 1 : 0;
        addArm(ra, nameA, armFrom(ra.points, segA, tA, 1));
        addArm(ra, nameA, armFrom(ra.points, segA, tA, -1));
        addArm(rb, nameB, armFrom(rb.points, hitSeg, hitT, 1));
        addArm(rb, nameB, armFrom(rb.points, hitSeg, hitT, -1));
        if (arms.length < 2) continue;
        arms.sort((p, q) => p.ang - q.ang);
        out.push({ x: vx, z: vz, key, arms });
      }
    }
  }
  return out;
}

/** A post spot: off every carriageway, track and river, off the pavement, not refused by `blocked`. */
function postSpotFree(x: number, z: number, blocked: (x: number, z: number) => boolean): boolean {
  if (clearanceAt(x, z).gap < 1.1) return false;
  for (const [ox, oz] of [[0, 0], [0.45, 0], [-0.45, 0], [0, 0.45], [0, -0.45]]) {
    if (getRaisedSurfaceLift(x + ox, z + oz) > 0) return false;
  }
  return !blocked(x, z);
}

/** A plate running from (x, z) along (dx, dz) must not overhang a carriageway. */
function plateFree(x: number, z: number, dx: number, dz: number, len: number): boolean {
  for (const f of [0.5, 1]) {
    if (clearanceAt(x + dx * len * f, z + dz * len * f).gap < 0.3) return false;
  }
  return true;
}

/**
 * Finds the junctions of `roads` where streets with different names meet and puts one post
 * at each junction cluster (streets meeting within CLUSTER_R share it), on the corner nearest
 * a right angle whose spot is clear of every carriageway and pavement and not refused by
 * `blocked` (water, bridge deck, building, tree). `owns` picks the clusters this build is
 * responsible for (a streamed chunk owns those whose first junction lies inside it).
 */
export function findJunctionSigns(
  roads: SignRoad[],
  blocked: (x: number, z: number) => boolean,
  owns: (x: number, z: number) => boolean = () => true
): SignSpot[] {
  return placeSigns(clusterJunctions(findJunctions(roads)), blocked, owns);
}

/**
 * Groups junctions that share a post: within CLUSTER_R of any member (an offset crossroads,
 * a roundabout's entries) and within 1.6 × CLUSTER_R of the first, so a chain of junctions
 * along a street never becomes one long cluster. Deterministic (sorted by position).
 */
function clusterJunctions(junctions: Junction[]): Junction[][] {
  const sorted = [...junctions].sort((a, b) => a.x - b.x || a.z - b.z);
  const clusters: Junction[][] = [];
  for (const j of sorted) {
    const c = clusters.find(
      (cl) => Math.hypot(cl[0].x - j.x, cl[0].z - j.z) < CLUSTER_R * 1.6 && cl.some((m) => Math.hypot(m.x - j.x, m.z - j.z) < CLUSTER_R)
    );
    if (c) c.push(j);
    else clusters.push([j]);
  }
  return clusters;
}

let basinClusters: Junction[][] | null = null;

/**
 * Street name posts for the junctions of the streamed basin that lie in one chunk. Junctions
 * and clusters are worked out once for the whole basin (every chunk's roads), so a junction
 * on a chunk border gets exactly one post whichever chunk loads first.
 */
export function findBasinJunctionSigns(
  blocked: (x: number, z: number) => boolean,
  owns: (x: number, z: number) => boolean
): SignSpot[] {
  basinClusters ??= clusterJunctions(findJunctions(BASIN_ROADS));
  return placeSigns(basinClusters, blocked, owns);
}

/**
 * Heights for plates on one post: one level each, so a plate running towards a driver never
 * hides the one facing them; only past three plates do two share a level (when they run apart).
 */
function plateLevels(plates: Plate[]): number[] {
  const levels: number[] = [];
  plates.forEach((p, i) => {
    if (i < PLATE_Y.length) {
      levels.push(i);
      return;
    }
    let lv = 0;
    for (;;) {
      const clash = plates.some((q, k) => k < i && levels[k] === lv && p.dx * q.dx + p.dz * q.dz > Math.cos((50 * Math.PI) / 180));
      if (!clash) break;
      lv++;
    }
    levels.push(lv);
  });
  return levels;
}

function placeSigns(clusters: Junction[][], blocked: (x: number, z: number) => boolean, owns: (x: number, z: number) => boolean): SignSpot[] {
  const spots: SignSpot[] = [];
  for (const cluster of clusters) {
    if (!owns(cluster[0].x, cluster[0].z)) continue;
    // Each named street of the cluster, with its direction at the junction it was found at
    const streets = new Map<string, { name: StreetName; dx: number; dz: number }>();
    for (const j of cluster) for (const arm of j.arms) if (arm.name && !streets.has(arm.raw) && !EXPRESSWAY_NAMES.has(arm.raw)) streets.set(arm.raw, { name: arm.name, dx: arm.dx, dz: arm.dz });
    let left = [...streets.keys()];

    // Candidate post spots: every corner of every junction of the cluster, at each clearance
    const candidates: Array<{ x: number; z: number; j: Junction; p: Arm; q: Arm; score: number }> = [];
    for (const j of cluster) {
      for (let i = 0; i < j.arms.length; i++) {
        const p = j.arms[i];
        const q = j.arms[(i + 1) % j.arms.length];
        if (p.raw === q.raw) continue;
        let gap = q.ang - p.ang;
        if (gap <= 0) gap += Math.PI * 2;
        if (gap < (40 * Math.PI) / 180 || gap > (170 * Math.PI) / 180) continue;
        let bx = p.dx + q.dx;
        let bz = p.dz + q.dz;
        const bl = Math.hypot(bx, bz);
        if (bl < 1e-3) continue;
        bx /= bl;
        bz /= bl;
        EDGE_CLEARS.forEach((edge, k) => {
          const s = (Math.max(p.half, q.half) + edge) / Math.sin(gap / 2);
          if (s > 16) return;
          candidates.push({ x: j.x + bx * s, z: j.z + bz * s, j, p, q, score: Math.abs(gap - Math.PI / 2) + k * 0.15 });
        });
      }
    }
    candidates.sort((a, b) => a.score - b.score);

    // Place posts until every street of the cluster has its plate (normally one post)
    for (let guard = 0; guard < 3 && left.length > 0; guard++) {
      let best: { x: number; z: number; plates: Plate[]; names: string[] } | null = null;
      for (const c of candidates) {
        if (!postSpotFree(c.x, c.z, blocked)) continue;
        const plates: Plate[] = [];
        const names: string[] = [];
        // The corner's own streets first, then the rest of the cluster
        const order = [c.p.raw, c.q.raw, ...left].filter((n, i, a) => a.indexOf(n) === i && left.includes(n));
        for (const raw of order) {
          if (plates.length >= MAX_PLATES) break;
          const st = streets.get(raw)!;
          const own = raw === c.p.raw ? c.p : raw === c.q.raw ? c.q : null;
          const dirs = own ? [[own.dx, own.dz]] : [[st.dx, st.dz], [-st.dx, -st.dz]];
          const len = plateWidthM(st.name) + POST_RADIUS;
          const dir = dirs.find(
            ([dx, dz]) =>
              plateFree(c.x, c.z, dx, dz, len) &&
              Math.max(...plateLevels([...plates, { name: st.name, dx, dz }])) < PLATE_Y.length
          );
          if (!dir) continue;
          plates.push({ name: st.name, dx: dir[0], dz: dir[1] });
          names.push(raw);
        }
        if (plates.length === 0) continue;
        if (!best || plates.length > best.plates.length) best = { x: c.x, z: c.z, plates, names };
        if (best.plates.length === Math.min(MAX_PLATES, left.length)) break;
      }
      if (!best) break;
      // A second post of the same cluster stands well apart from the first
      for (const c of candidates) if (Math.hypot(c.x - best.x, c.z - best.z) < 8) c.score = Infinity;
      for (let i = candidates.length - 1; i >= 0; i--) if (candidates[i].score === Infinity) candidates.splice(i, 1);
      spots.push({ x: best.x, z: best.z, plates: best.plates });
      left = left.filter((n) => !best!.names.includes(n));
    }
  }
  return spots;
}

// ---- the mesh ------------------------------------------------------------------------

const NAME_FONT = (px: number) => `700 ${px}px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif`;
let measureCtx: CanvasRenderingContext2D | null = null;
const labelCache = new Map<string, { label: string; textW: number }>();

/** The text written on a plate: the longest spelling that fits without squeezing hard. */
function plateLabel(name: StreetName): { label: string; textW: number } {
  const hit = labelCache.get(name.full);
  if (hit) return hit;
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!;
  measureCtx.font = NAME_FONT(NAME_PX);
  const maxText = SLOT_MAX_W - 44;
  let pick = { label: name.main.toUpperCase(), textW: 0 };
  for (const form of streetNameForms(name.main)) {
    const label = form.toUpperCase();
    const textW = measureCtx.measureText(label).width;
    pick = { label, textW };
    if (textW <= maxText * 1.15) break;
  }
  labelCache.set(name.full, pick);
  return pick;
}

function plateWidthPx(name: StreetName): number {
  const { textW } = plateLabel(name);
  return Math.round(Math.max(PLATE_MIN_PX, Math.min(SLOT_MAX_W, textW + 44 + (name.prefix ? 22 : 0))));
}

function drawPlate(ctx: CanvasRenderingContext2D, x0: number, y0: number, name: StreetName, plateW: number): void {
  const { label, textW } = plateLabel(name);
  // Blue field over the slot and its gutter (mip levels then never bleed into the frame)
  ctx.fillStyle = '#1f4f9e';
  ctx.fillRect(x0 - GUTTER, y0 - GUTTER, plateW + GUTTER * 2, SLOT_H + GUTTER * 2);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 5;
  ctx.strokeRect(x0 + 6.5, y0 + 6.5, plateW - 13, SLOT_H - 13);

  ctx.fillStyle = '#ffffff';
  const prefixW = name.prefix ? 22 : 0;
  if (name.prefix) {
    ctx.font = '700 19px Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(name.prefix, x0 + 14, y0 + 13);
  }
  ctx.font = NAME_FONT(NAME_PX);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const maxText = plateW - 36 - prefixW;
  ctx.save();
  ctx.translate(x0 + 18 + prefixW + maxText / 2, y0 + 76);
  if (textW > maxText) ctx.scale(maxText / textW, 1);
  ctx.fillText(label, 0, 0);
  ctx.restore();
}

export interface StreetSignBuild {
  mesh: THREE.Mesh;
  colliders: ColliderBox[];
  info: StreetSignInfo[];
  /** Registers this build's posts as breakable under `owner` when the build goes live. */
  goLive(owner: string): void;
  /** Frees the geometry, material and atlas (streamed chunks call this on unload). */
  dispose(): void;
}

/** Only the plate faces catch light at night: a per-vertex mask on the emission. */
function maskEmission(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float glowMask;\nvarying float vGlowMask;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlowMask = glowMask;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlowMask;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vGlowMask;');
  };
  mat.customProgramCacheKey = () => 'street-sign-glow-mask';
}

/** Builds the posts and plates of `spots` as one mesh, or null when there are none. */
export function buildStreetSigns(spots: SignSpot[]): StreetSignBuild | null {
  if (spots.length === 0) return null;

  // Atlas: the post metal, then each distinct name, packed in shelves
  const names = new Map<string, StreetName>();
  for (const s of spots) for (const p of s.plates) names.set(p.name.full, p.name);
  const rects = new Map<string, { x: number; y: number; w: number }>();
  const step = SLOT_H + GUTTER * 2;
  let cx = GUTTER + 64 + GUTTER * 2; // slot 0 (metal swatch, 64 px) at the left of the first shelf
  let cy = GUTTER;
  for (const [full, name] of names) {
    const w = plateWidthPx(name);
    if (cx + w + GUTTER > ATLAS_W) {
      cx = GUTTER;
      cy += step;
    }
    rects.set(full, { x: cx, y: cy, w });
    cx += w + GUTTER * 2;
  }
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_W;
  canvas.height = cy + step;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#1f4f9e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#8d969e';
  ctx.fillRect(0, 0, 64 + GUTTER * 2, SLOT_H + GUTTER * 2);
  for (const [full, r] of rects) drawPlate(ctx, r.x, r.y, names.get(full)!, r.w);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16; // clamped to what the GPU offers: keeps letters sharp at a glancing angle
  tex.flipY = false;
  const W = canvas.width;
  const H = canvas.height;
  const metalU = (GUTTER + 32) / W;
  const metalV = (GUTTER + SLOT_H / 2) / H;

  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const mask: number[] = [];
  const idx: number[] = [];
  const quad = (
    p: Array<[number, number, number]>,
    n: [number, number, number],
    uvs: Array<[number, number]>,
    lit = 0
  ) => {
    const base = pos.length / 3;
    for (let i = 0; i < 4; i++) {
      pos.push(...p[i]);
      nor.push(...n);
      uv.push(...uvs[i]);
      mask.push(lit);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const metal: Array<[number, number]> = [[metalU, metalV], [metalU, metalV], [metalU, metalV], [metalU, metalV]];

  const colliders: ColliderBox[] = [];
  const info: StreetSignInfo[] = [];
  const postSlices: Array<{ x: number; y: number; z: number; collider: ColliderBox; vStart: number; vCount: number; iStart: number; iCount: number }> = [];
  for (const s of spots) {
    const vStart = pos.length / 3;
    const iStart = idx.length;
    const gy = getTerrainHeight(s.x, s.z) + getRaisedSurfaceLift(s.x, s.z);
    const postH = PLATE_Y[0] + PLATE_H / 2 + 0.08;
    // Post: a six-sided tube
    const sides = 6;
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      const am = (a0 + a1) / 2;
      const x0 = s.x + Math.cos(a0) * POST_RADIUS;
      const z0 = s.z + Math.sin(a0) * POST_RADIUS;
      const x1 = s.x + Math.cos(a1) * POST_RADIUS;
      const z1 = s.z + Math.sin(a1) * POST_RADIUS;
      const yb = gy - 0.15;
      const yt = gy + postH;
      quad([[x1, yb, z1], [x0, yb, z0], [x0, yt, z0], [x1, yt, z1]], [Math.cos(am), 0, Math.sin(am)], metal);
    }
    quad(
      [[s.x - POST_RADIUS, gy + postH, s.z + POST_RADIUS], [s.x + POST_RADIUS, gy + postH, s.z + POST_RADIUS],
       [s.x + POST_RADIUS, gy + postH, s.z - POST_RADIUS], [s.x - POST_RADIUS, gy + postH, s.z - POST_RADIUS]],
      [0, 1, 0],
      metal
    );
    const col: ColliderBox = { minX: s.x - 0.15, maxX: s.x + 0.15, minZ: s.z - 0.15, maxZ: s.z + 0.15, label: 'Słupek z nazwą ulicy' };
    colliders.push(col);
    info.push({ x: Math.round(s.x * 10) / 10, z: Math.round(s.z * 10) / 10, names: s.plates.map((p) => p.name.full) });

    const levels = plateLevels(s.plates);
    s.plates.forEach((plate, k) => {
      const r = rects.get(plate.name.full)!;
      const hw = plateWidthM(plate.name) / 2;
      const hh = PLATE_H / 2;
      const ax = plate.dx;
      const az = plate.dz;
      const nx = -az; // plate normal (front side)
      const nz = ax;
      const cx = s.x + ax * (hw + POST_RADIUS);
      const cz = s.z + az * (hw + POST_RADIUS);
      const cy = gy + PLATE_Y[Math.min(levels[k], PLATE_Y.length - 1)];
      const t = PLATE_T / 2;
      const u0 = (r.x + 1) / W;
      const u1 = (r.x + r.w - 1) / W;
      const v0 = (r.y + 1) / H; // top of the slot (flipY off)
      const v1 = (r.y + SLOT_H - 1) / H;
      const P = (along: number, up: number, out: number): [number, number, number] => [
        cx + ax * along + nx * out,
        cy + up,
        cz + az * along + nz * out,
      ];
      // Front: reads left to right along +a; back: along -a, so both sides read correctly
      quad([P(-hw, -hh, t), P(hw, -hh, t), P(hw, hh, t), P(-hw, hh, t)], [nx, 0, nz], [[u0, v1], [u1, v1], [u1, v0], [u0, v0]], 1);
      quad([P(hw, -hh, -t), P(-hw, -hh, -t), P(-hw, hh, -t), P(hw, hh, -t)], [-nx, 0, -nz], [[u0, v1], [u1, v1], [u1, v0], [u0, v0]], 1);
      // Edges
      quad([P(-hw, hh, t), P(hw, hh, t), P(hw, hh, -t), P(-hw, hh, -t)], [0, 1, 0], metal);
      quad([P(-hw, -hh, -t), P(hw, -hh, -t), P(hw, -hh, t), P(-hw, -hh, t)], [0, -1, 0], metal);
      quad([P(hw, -hh, t), P(hw, -hh, -t), P(hw, hh, -t), P(hw, hh, t)], [ax, 0, az], metal);
    });
    postSlices.push({
      x: s.x,
      y: gy,
      z: s.z,
      collider: col,
      vStart,
      vCount: pos.length / 3 - vStart,
      iStart,
      iCount: idx.length - iStart,
    });
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('glowMask', new THREE.Float32BufferAttribute(mask, 1));
  geo.setIndex(idx);
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    emissiveMap: tex,
    emissive: 0xffffff,
    emissiveIntensity: glow,
    roughness: 0.5,
    metalness: 0.15,
  });
  maskEmission(mat);
  liveMaterials.add(mat);
  initTexture?.(tex);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'street-signs';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  let liveOwner: string | null = null;
  return {
    mesh,
    colliders,
    info,
    goLive: (owner: string) => {
      if (liveOwner) return;
      liveOwner = `signs:${owner}`;
      for (const p of postSlices) {
        breakableProps.register({
          owner: liveOwner,
          kind: 'sign',
          x: p.x,
          y: p.y,
          z: p.z,
          colliders: [p.collider],
          slices: [{ mesh, vStart: p.vStart, vCount: p.vCount, iStart: p.iStart, iCount: p.iCount }],
        });
      }
    },
    dispose: () => {
      if (liveOwner) {
        breakableProps.unregisterOwner(liveOwner);
        liveOwner = null;
      }
      liveMaterials.delete(mat);
      geo.dispose();
      mat.dispose();
      tex.dispose();
    },
  };
}
