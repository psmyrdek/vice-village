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
  TERRAIN_SEGMENTS,
  TERRAIN_SIZE,
  getShoreXAtZ,
  getTerrainHeight,
  signedLakeDistance,
} from './mapData';
import { coreRoadNetwork } from './roadNetwork';
import { EMBANKMENT_FOOTPRINT } from './zarzeczeEmbankment';
import realTrees from './zarzeczeTrees.json';

/**
 * Low-poly vegetation for Zarzecze, built from the landcover map once it has loaded:
 *  - grass tufts / crop stubble / wildflowers that follow the camera (1 draw call, GPU-placed),
 *  - instanced bushes & undergrowth (1 draw call + shadow pass),
 *  - reed clumps along the Jezioro Żywieckie shore (1 draw call).
 */

const HALF = TERRAIN_SIZE / 2;
const MASK_RES = QUALITY.name === 'mobile' ? 1024 : 2048;
const MASK_PX_PER_M = MASK_RES / TERRAIN_SIZE;
const LANDCOVER_URL = 'textures/zarzecze-landcover.png';

/** Sand strip width (m) west of the shoreline that stays bare. */
const SAND_WIDTH = 11;
/** Grass-free shoulder (m) on each side of a road. */
const ROAD_SHOULDER = 1.5;

const REAL_TREES = realTrees as Array<[number, number, number]>;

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
// Masks
// ---------------------------------------------------------------------------

/**
 * Per-pixel vegetation data over x, z ∈ [−800, 800], 2048², row 0 = north (−Z):
 *   R = grass allowed (255) / excluded (0), G = woodland, B = built-up, A = ploughed field.
 * Plus the raw exclusion raster: R = near a road/building, G = road/building, B = water/sand.
 */
interface VegetationMasks {
  combined: Uint8Array;
  exclusion: Uint8ClampedArray;
}

function rasteriseExclusions(): Uint8ClampedArray {
  const canvas = document.createElement('canvas');
  canvas.width = MASK_RES;
  canvas.height = MASK_RES;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, MASK_RES, MASK_RES);
  ctx.globalCompositeOperation = 'lighter';
  ctx.setTransform(MASK_PX_PER_M, 0, 0, MASK_PX_PER_M, MASK_RES / 2, MASK_RES / 2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Lake + sand strip (blue), matching the exact LAKE_POLYGON used by terrain and minimap
  ctx.fillStyle = 'rgb(0,0,255)';
  ctx.strokeStyle = 'rgb(0,0,255)';
  ctx.lineWidth = SAND_WIDTH * 2;
  if (LAKE_POLYGON.length >= 3) {
    ctx.beginPath();
    LAKE_POLYGON.forEach(([lx, lz], i) => (i === 0 ? ctx.moveTo(lx, lz) : ctx.lineTo(lx, lz)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(HALF + 50, -HALF - 50);
    for (let z = -HALF - 50; z <= HALF + 50; z += 4) {
      ctx.lineTo(getShoreXAtZ(z) - SAND_WIDTH, z);
    }
    ctx.lineTo(HALF + 50, HALF + 50);
    ctx.closePath();
    ctx.fill();
  }

  // Rivers & pebble banks (blue water channel -> no grass or bushes inside Żylica/Kalonka/Soła)
  ctx.strokeStyle = 'rgb(0,0,255)';
  for (const river of BASIN_RIVERS) {
    if (river.points.length < 2) continue;
    ctx.lineWidth = river.width * 1.35 + 4;
    ctx.beginPath();
    river.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
    ctx.stroke();
  }

  const drawRoads = (style: string, extra: number, includeSidewalk = false) => {
    ctx.strokeStyle = style;
    for (const poly of OSM_POLYLINES) {
      const walkPad = includeSidewalk && poly.isMain ? 2.4 : 0;
      ctx.lineWidth = poly.width + extra + walkPad;
      ctx.beginPath();
      poly.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.stroke();
    }
    // Junction polygons: their kerb fillets reach past both roads' edges
    ctx.fillStyle = style;
    ctx.lineWidth = extra;
    for (const node of coreRoadNetwork().layout.nodes) {
      if (node.boundary.length < 3) continue;
      ctx.beginPath();
      node.boundary.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.closePath();
      ctx.fill();
      if (extra > 0) ctx.stroke();
    }
    // Any segments not covered by a polyline (defensive; ROADS is derived from OSM_POLYLINES)
    if (OSM_POLYLINES.length === 0) {
      for (const r of ROADS) {
        ctx.lineWidth = r.width + extra;
        ctx.beginPath();
        ctx.moveTo(r.x1, r.z1);
        ctx.lineTo(r.x2, r.z2);
        ctx.stroke();
      }
    }
    // Streamed lake-basin roads that run through the grass area outside the village OSM extract
    // (their polylines are simplified, hence the extra metre each side)
    for (const list of [RADAR_LOOP_ROADS, RADAR_LOCAL_ROADS]) {
      for (const r of list) {
        if (!r.points.some(([x, z]) => Math.abs(x) < HALF + 60 && Math.abs(z) < HALF + 60)) continue;
        ctx.lineWidth = r.width + extra + 2;
        ctx.beginPath();
        r.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
        ctx.stroke();
      }
    }
    // Keep grass & bushes off the railway ballast bed
    for (const rail of OSM_RAILWAYS) {
      ctx.lineWidth = 5.4 + extra;
      ctx.beginPath();
      rail.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.stroke();
    }
  };
  const drawBuildings = (style: string, pad: number) => {
    ctx.fillStyle = style;
    for (const b of OSM_BUILDINGS) {
      ctx.save();
      ctx.translate(b.x, b.z);
      // Footprint local x runs along (cos rot, sin rot) in (x, z) (houses use rotation.y = −rot)
      ctx.rotate(b.rot);
      ctx.fillRect(-b.w / 2 - pad, -b.d / 2 - pad, b.w + pad * 2, b.d + pad * 2);
      ctx.restore();
    }
  };

  // Near zone (red): where garden shrubs & hedges like to grow
  drawRoads('rgb(255,0,0)', 16);
  drawBuildings('rgb(255,0,0)', 7);
  // Hard exclusions (green): roads with shoulders & main-road sidewalks, building footprints + 1 m, Dino & OSP paved plac
  drawRoads('rgb(0,255,0)', ROAD_SHOULDER * 2, true);
  drawBuildings('rgb(0,255,0)', 1);

  ctx.fillStyle = 'rgb(0,255,0)';
  ctx.strokeStyle = 'rgb(0,255,0)';
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  DINO_OSP_PLAZA.polygon.forEach(([px, pz], i) => (i === 0 ? ctx.moveTo(px, pz) : ctx.lineTo(px, pz)));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Keep tall meadow grass & bushes off the mowed football pitch
  ctx.beginPath();
  FOOTBALL_PITCH.polygon.forEach(([px, pz], i) => (i === 0 ? ctx.moveTo(px, pz) : ctx.lineTo(px, pz)));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // The wał of Zarzecze: mown grass, slabs and a paved path (drawn by EmbankmentBuilder.ts)
  if (EMBANKMENT_FOOTPRINT.length >= 3) {
    ctx.lineWidth = 6.0;
    ctx.beginPath();
    EMBANKMENT_FOOTPRINT.forEach(([px, pz], i) => (i === 0 ? ctx.moveTo(px, pz) : ctx.lineTo(px, pz)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  return ctx.getImageData(0, 0, MASK_RES, MASK_RES).data;
}

function buildMasks(landcover: HTMLImageElement): VegetationMasks {
  const lcRes = 1024;
  const lcCanvas = document.createElement('canvas');
  lcCanvas.width = lcRes;
  lcCanvas.height = lcRes;
  const lcCtx = lcCanvas.getContext('2d', { willReadFrequently: true })!;
  lcCtx.drawImage(landcover, 0, 0, lcRes, lcRes);
  const lc = lcCtx.getImageData(0, 0, lcRes, lcRes).data;

  const exclusion = rasteriseExclusions();
  const combined = new Uint8Array(MASK_RES * MASK_RES * 4);
  const ratio = lcRes / MASK_RES;
  for (let row = 0; row < MASK_RES; row++) {
    const lr = Math.min(lcRes - 1, Math.floor(row * ratio));
    for (let col = 0; col < MASK_RES; col++) {
      const i = (row * MASK_RES + col) * 4;
      const li = (lr * lcRes + Math.min(lcRes - 1, Math.floor(col * ratio))) * 4;
      const blocked = exclusion[i + 1] > 110 || exclusion[i + 2] > 110;
      combined[i] = blocked ? 0 : 255;
      combined[i + 1] = lc[li + 1];
      combined[i + 2] = lc[li + 2];
      combined[i + 3] = lc[li];
    }
  }
  return { combined, exclusion };
}

function maskIndex(x: number, z: number): number {
  const col = Math.floor((x + HALF) * MASK_PX_PER_M);
  const row = Math.floor((z + HALF) * MASK_PX_PER_M);
  if (col < 0 || row < 0 || col >= MASK_RES || row >= MASK_RES) return -1;
  return (row * MASK_RES + col) * 4;
}

function buildHeightTexture(): THREE.DataTexture {
  const n = TERRAIN_SEGMENTS + 1;
  const cell = TERRAIN_SIZE / TERRAIN_SEGMENTS;
  const data = new Float32Array(n * n);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      data[iz * n + ix] = getTerrainHeight(-HALF + ix * cell, -HALF + iz * cell);
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RedFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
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

// Every tuft of every layer goes through the vertex shader each frame (two texture reads,
// noise, wind), whether it ends up on screen or not. Desktop: ~35 700 tufts of 43 triangles
// in three rings around the camera. The mobile tier does not spend tufts behind the camera:
// its rings are smaller and centred GRASS_AHEAD of their radius in front of it, so grass
// reaches as far ahead as on desktop with ~13 800 tufts of 28 triangles (a quarter of the
// vertex work). Which tuft grows where is hashed from the world cell, so turning the camera
// moves the ring over the meadow, never the tufts.
const GRASS_AHEAD = QUALITY.name === 'mobile' ? 0.4 : 0;
const GRASS_LAYERS: GrassLayer[] = QUALITY.name === 'mobile'
  ? [
      { cell: 0.52, radius: 15, fadeStart: 9.5, salt: 17.0 },
      { cell: 0.98, radius: 34, fadeStart: 23, salt: 113.0 },
      { cell: 1.8, radius: 62, fadeStart: 44, salt: 271.0 },
    ]
  : [
      { cell: 0.48, radius: 22, fadeStart: 14, salt: 17.0 },
      { cell: 0.9, radius: 52, fadeStart: 36, salt: 113.0 },
      { cell: 1.65, radius: 92, fadeStart: 66, salt: 271.0 },
    ];
/** Blades, seed stalks and flowers in one tuft. */
const TUFT_PARTS = QUALITY.name === 'mobile' ? { blades: 6, stalks: 1, flowers: 2 } : { blades: 9, stalks: 2, flowers: 3 };

/**
 * One lush meadow tuft:
 *  - 9 curved 2-segment blades arching outward at varied heights & widths (aKind = 0)
 *  - 2 tall slender seed-head stalks for tall meadow tussocks (aKind = 2)
 *  - 3 staggered 3D cupped wildflower rosettes on stems (aKind = 1 petals, aKind = 2 stems)
 */
function buildTuftGeometry(): THREE.InstancedBufferGeometry {
  const pos: number[] = [];
  const kind: number[] = [];
  const rnd = mulberry32(4242);

  // 9 arching 2-segment grass blades
  const blades = TUFT_PARTS.blades;
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + (rnd() - 0.5) * 0.55;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const px = -sa;
    const pz = ca;
    const root = 0.02 + rnd() * 0.075;
    const leanMid = 0.06 + rnd() * 0.08;
    const leanTip = leanMid + 0.12 + rnd() * 0.16;
    const h = 0.55 + rnd() * 0.5;
    const hMid = h * 0.52;
    const hw0 = 0.04 + rnd() * 0.024;
    const hw1 = hw0 * 0.52;
    const twist = (rnd() - 0.5) * 0.03;

    const x0 = ca * root;
    const z0 = sa * root;
    const x1 = ca * (root + leanMid) + px * twist;
    const z1 = sa * (root + leanMid) + pz * twist;
    const x2 = ca * (root + leanTip) + px * twist * 1.8;
    const z2 = sa * (root + leanTip) + pz * twist * 1.8;

    // Lower quad (2 triangles)
    const bL = [x0 - px * hw0, 0, z0 - pz * hw0];
    const bR = [x0 + px * hw0, 0, z0 + pz * hw0];
    const mL = [x1 - px * hw1, hMid, z1 - pz * hw1];
    const mR = [x1 + px * hw1, hMid, z1 + pz * hw1];
    const tip = [x2, h, z2];

    pos.push(...bL, ...bR, ...mR);
    pos.push(...bL, ...mR, ...mL);
    // Upper tapered arching tip (1 triangle)
    pos.push(...mL, ...mR, ...tip);
    kind.push(0, 0, 0, 0, 0, 0, 0, 0, 0);
  }

  // 2 tall slender meadow seed-head stalks (shown on taller tussocks)
  for (let s = 0; s < TUFT_PARTS.stalks; s++) {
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
  for (const [fx, fz, fy, fr] of flowerSpecs.slice(0, TUFT_PARTS.flowers)) {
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
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const normals = new Float32Array(pos.length);
  for (let i = 0; i < normals.length; i += 3) normals[i + 1] = 1;
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  return geo;
}

const GRASS_VERTEX_HEAD = /* glsl */ `
attribute vec4 aGrid;   // base x, base z, cell size, wrap period
attribute vec3 aLayer;  // fade start, radius, salt
attribute float aKind;  // 0 blade, 1 flower blossom, 2 seed stalk
uniform vec2 uCam;
uniform vec2 uGrassAhead; // view direction on the ground * share of the ring radius
uniform vec2 uWind;
uniform float uTime;
uniform sampler2D uHeight;
uniform sampler2D uMask;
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

// Same lattice + triangle split as mapData.getTerrainHeight (THREE.PlaneGeometry diagonal)
float vvTerrainHeight(vec2 p) {
  vec2 g = clamp((p + ${HALF.toFixed(1)}) / ${(TERRAIN_SIZE / TERRAIN_SEGMENTS).toFixed(4)},
                 vec2(0.0), vec2(${(TERRAIN_SEGMENTS - 0.001).toFixed(3)}));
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

  vec2 uv = (wp + ${HALF.toFixed(1)}) / ${TERRAIN_SIZE.toFixed(1)};
  vec4 m = textureLod(uMask, uv, 0.0);
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  float wood = m.g;
  float built = m.b;
  float isField = step(h2.x * 0.6 + 0.2, m.a);

  // World-space organic meadow patches (tall lush tussocks vs shorter turf vs dry golden patches)
  float macro = vvNoise2(wp * 0.045);
  float clump = vvNoise2(wp * 0.22 + 19.3);
  float flowerPatch = smoothstep(0.42, 0.78, vvNoise2(wp * 0.11 + 53.7));
  float flowerSpecies = vvNoise2(wp * 0.065 + 107.1);

  float density = mix(mix(0.96, 0.62, built), 0.44, wood);
  density = mix(density, 0.9, isField);
  float keep = step(0.5, m.r) * step(h.z, density) * inside * step(0.02, fade);

  if (keep > 0.5) {
    float heightK = mix(mix(1.0, 0.65, built), 0.82, wood);
    heightK = mix(heightK, 0.78, isField);
    float patchH = 0.62 + 0.78 * clump + 0.22 * macro;
    float scale = (0.72 + 0.55 * h.w) * fade;
    float H = 0.46 * heightK * patchH * scale;
    float W = (0.95 + 0.55 * h2.y) * scale * mix(1.0, 0.72, isField);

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

    // Wind: rolling travelling waves + lively high-frequency blade flutter
    float windLen = length(uWind);
    vec2 wdir = windLen > 0.01 ? uWind / windLen : vec2(0.8, 0.6);
    float wavePhase = dot(wp, wdir) * 0.26 - uTime * (1.55 + windLen * 0.14);
    float gust = sin(wavePhase + macro * 2.4) * 0.5 + 0.5;
    gust = gust * 0.7 + (sin(wavePhase * 2.1 + dot(wp, vec2(-wdir.y, wdir.x)) * 0.18) * 0.5 + 0.5) * 0.3;
    float amp = clamp(0.06 + windLen * 0.032, 0.06, 0.56);
    vec2 bend = wdir * amp * (0.3 + 0.7 * gust) * H;
    bend += vec2(sin(uTime * 2.6 + h.x * 40.0), cos(uTime * 2.1 + h.y * 40.0)) * 0.03 * H;
    xz += bend * hf * hf;
    y -= dot(bend, bend) * hf * hf * 0.48 / max(H, 0.05);

    float ground = vvTerrainHeight(wp);
    transformed = vec3(wp.x + xz.x, ground - 0.04 + y, wp.y + xz.y);

    // Rich vertical gradient: shaded root AO -> vibrant sunlit meadow tips + wind-wave sheen
    vec3 meadowTip = mix(uMeadowTipA, uMeadowTipB, clamp(macro * 0.75 + h.x * 0.35, 0.0, 1.0));
    meadowTip = mix(meadowTip, uMeadowDryTip, smoothstep(0.62, 0.92, macro) * 0.55);
    vec3 base = mix(uMeadowBase, uWoodBase, wood);
    vec3 tip = mix(meadowTip, uWoodTip, wood);
    base = mix(base, uFieldBase, isField);
    tip = mix(tip, mix(uFieldTip, uFieldBase, h.y * 0.45), isField);

    float ao = 0.58 + 0.42 * smoothstep(0.0, 0.65, hf);
    vec3 col = mix(base, tip, smoothstep(0.05, 0.98, hf)) * ao * (0.85 + 0.3 * h2.y);
    // Sunlit translucent sheen on tips as wind waves pass
    col += vec3(0.07, 0.085, 0.015) * gust * hf * hf * (1.0 - wood * 0.6);

    // Golden-tan seed stalks
    vec3 seedCol = mix(tip * 0.95, uFieldTip * 1.08, smoothstep(0.55, 1.05, hf));
    col = mix(col, seedCol, isSeedKind);

    // Clustered wildflower palette: daisies, buttercups/dandelions, meadow clover, rare field poppies
    float fSel = fract(flowerSpecies * 1.65 + h.y * 0.32);
    vec3 flower = fSel < 0.36 ? uFlowerA : (fSel < 0.70 ? uFlowerB : (fSel < 0.91 ? uFlowerC : uFlowerD));
    flower *= 0.88 + 0.24 * h2.y;
    vGrassColor = mix(col, flower, isFlowerKind);
  }
}
`;

function createGrass(maskTex: THREE.Texture, heightTex: THREE.Texture, uniforms: GrassUniforms): THREE.Mesh {
  const geo = buildTuftGeometry();
  const grid: number[] = [];
  const layer: number[] = [];
  for (const L of GRASS_LAYERS) {
    const n = Math.ceil((2 * (L.radius + L.cell)) / L.cell);
    const period = n * L.cell;
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        grid.push((ix - n / 2) * L.cell, (iz - n / 2) * L.cell, L.cell, period);
        layer.push(L.fadeStart, L.radius, L.salt);
      }
    }
  }
  const count = grid.length / 4;
  geo.setAttribute('aGrid', new THREE.InstancedBufferAttribute(new Float32Array(grid), 4));
  geo.setAttribute('aLayer', new THREE.InstancedBufferAttribute(new Float32Array(layer), 3));
  geo.instanceCount = count;

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const shaderUniforms = {
    ...uniforms,
    uHeight: { value: heightTex },
    uMask: { value: maskTex },
  };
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

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.name = 'vegetation-grass';
  return mesh;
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
    [0, 0.48, 0, 0.55, 0.85],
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
    parts.push(g);
  });
  const geo = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  geo.computeVertexNormals(); // non-indexed → per-face (flat) normals
  // Darker toward the ground (cheap ambient occlusion)
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const t = THREE.MathUtils.clamp(pos.getY(i) / 0.95, 0, 1);
    const v = 0.55 + 0.45 * t;
    colors[i * 3] = v;
    colors[i * 3 + 1] = v;
    colors[i * 3 + 2] = v;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createBushes(masks: VegetationMasks): THREE.Group {
  const { combined, exclusion } = masks;
  const rnd = mulberry32(90210);
  const MAX = 2400;
  const xs: number[] = [];
  const zs: number[] = [];
  const ss: number[] = [];
  const kinds: number[] = []; // 0 meadow/garden, 1 woodland

  const woodAt = (x: number, z: number): number => {
    const i = maskIndex(x, z);
    return i < 0 ? 0 : combined[i + 1] / 255;
  };
  const clearAt = (x: number, z: number, r: number): boolean => {
    const probe = (px: number, pz: number) => {
      const i = maskIndex(px, pz);
      return i >= 0 && combined[i] > 127 && combined[i + 3] < 128;
    };
    return (
      probe(x, z) && probe(x + r, z) && probe(x - r, z) && probe(x, z + r) && probe(x, z - r)
    );
  };
  const tryPlace = (x: number, z: number, size: number, kind: number): void => {
    if (xs.length >= MAX) return;
    if (Math.abs(x) > HALF - 15 || Math.abs(z) > HALF - 15) return;
    if (!clearAt(x, z, size * 0.5)) return;
    xs.push(x);
    zs.push(z);
    ss.push(size);
    kinds.push(kind);
  };

  // Undergrowth around a share of the real (orthophoto-detected) trees
  for (const [tx, tz] of REAL_TREES) {
    if (rnd() > 0.32) continue;
    const a = rnd() * Math.PI * 2;
    const d = 2 + rnd() * 3;
    tryPlace(tx + Math.cos(a) * d, tz + Math.sin(a) * d, 0.8 + rnd() * 1.2, woodAt(tx, tz) > 0.5 ? 1 : 0);
  }

  // Landcover-driven scatter
  const attempts = 220000;
  for (let n = 0; n < attempts && xs.length < MAX; n++) {
    const x = (rnd() * 2 - 1) * (HALF - 20);
    const z = (rnd() * 2 - 1) * (HALF - 20);
    const i = maskIndex(x, z);
    if (i < 0 || combined[i] < 128 || combined[i + 3] > 127) continue;
    const wood = combined[i + 1] / 255;
    const built = combined[i + 2] / 255;
    const near = exclusion[i] > 127;
    let edge = false;
    const e = 7;
    const w1 = woodAt(x + e, z);
    const w2 = woodAt(x - e, z);
    const w3 = woodAt(x, z + e);
    const w4 = woodAt(x, z - e);
    if (wood > 0.5) edge = Math.min(w1, w2, w3, w4) < 0.5;
    else edge = Math.max(w1, w2, w3, w4) > 0.5;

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

  const count = xs.length;
  const geo = buildBushGeometry();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.9,
    metalness: 0,
    flatShading: true,
  });
  const tones = [srgb(0x3e6b2f), srgb(0x4b7a33), srgb(0x5b8a3b), srgb(0x6a8f3e)];
  const woodTones = [srgb(0x2f5a2a), srgb(0x3a6630), srgb(0x456f31)];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();

  // One InstancedMesh per BUSH_CELL_SIZE metre cell (not one world-spanning mesh):
  // instanced meshes are frustum- and cascade-culled by their bounding sphere as a
  // unit, so distant shoreline bushes stop being re-transformed for every shadow
  // cascade. The rnd() sequence is consumed in exactly the old order, so every bush
  // gets the same pose and tint as before — only the mesh it lands in changed.
  const BUSH_CELL_SIZE = 300;
  const cells = new Map<string, Array<{ m: THREE.Matrix4; c: THREE.Color }>>();
  for (let k = 0; k < count; k++) {
    const size = ss[k];
    const y = getTerrainHeight(xs[k], zs[k]) - 0.12 * size;
    p.set(xs[k], y, zs[k]);
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    const sx = size * (0.9 + rnd() * 0.3);
    s.set(sx, size * (0.75 + rnd() * 0.3), size * (0.9 + rnd() * 0.3));
    m.compose(p, q, s);
    const palette = kinds[k] === 1 ? woodTones : tones;
    c.copy(palette[Math.floor(rnd() * palette.length)]);
    c.offsetHSL((rnd() - 0.5) * 0.03, 0, (rnd() - 0.5) * 0.05);
    const key = `${Math.floor(xs[k] / BUSH_CELL_SIZE)}_${Math.floor(zs[k] / BUSH_CELL_SIZE)}`;
    let cell = cells.get(key);
    if (!cell) {
      cell = [];
      cells.set(key, cell);
    }
    cell.push({ m: m.clone(), c: c.clone() });
  }

  const group = new THREE.Group();
  group.name = 'vegetation-bushes';
  for (const [key, items] of cells) {
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    items.forEach((it, i) => {
      mesh.setMatrixAt(i, it.m);
      mesh.setColorAt(i, it.c);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `vegetation-bushes-${key}`;
    group.add(mesh);
  }
  group.userData.count = count;
  return group;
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
  const blades = TUFT_PARTS.blades;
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

function createReeds(masks: VegetationMasks, uniforms: GrassUniforms): THREE.InstancedMesh {
  const rnd = mulberry32(31337);
  // Where ul. Plażowa comes closest to the water there is a bathing beach: keep it open
  let beachZ = Number.NaN;
  let beachGap = Infinity;
  for (const poly of OSM_POLYLINES) {
    if (!poly.name.includes('Plażowa')) continue;
    for (const [x, z] of poly.points) {
      const gap = Math.abs(getShoreXAtZ(z) - x);
      if (gap < beachGap) {
        beachGap = gap;
        beachZ = z;
      }
    }
  }

  const MAX = 520;
  const xs: number[] = [];
  const zs: number[] = [];
  for (let n = 0; n < 6000 && xs.length < MAX; n++) {
    const z = (rnd() * 2 - 1) * (HALF - 20);
    // Patchy stands rather than a uniform fringe
    const patch = Math.sin(z * 0.045) + Math.sin(z * 0.11 + 1.7) * 0.6;
    if (patch < -0.25) continue;
    if (Math.abs(z - HALNY_PIER.z) < HALNY_PIER.halfWidth + 9) continue;
    if (Number.isFinite(beachZ) && Math.abs(z - beachZ) < 35) continue;
    const x = getShoreXAtZ(z) - 4.5 + rnd() * 8.5;
    const lakeDist = signedLakeDistance(x, z);
    if (lakeDist < -5 || lakeDist > 4) continue;
    const i = maskIndex(x, z);
    if (i < 0) continue;
    // Not on roads / buildings or right next to them (promenades, marina)
    if (masks.exclusion[i + 1] > 60) continue;
    const ground = getTerrainHeight(x, z);
    if (ground < -0.9) continue;
    xs.push(x);
    zs.push(z);
  }

  const geo = buildReedGeometry();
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
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      NORMAL_NO_FLIP
    );
  };
  mat.customProgramCacheKey = () => 'vv-reeds';

  const count = xs.length;
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
  mesh.count = count;
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();
  for (let k = 0; k < count; k++) {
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
  mesh.name = 'vegetation-reeds';
  return mesh;
}

// ---------------------------------------------------------------------------

export class Vegetation {
  public readonly group = new THREE.Group();
  public ready = false;

  private readonly uniforms: GrassUniforms = {
    uCam: { value: new THREE.Vector2() },
    uGrassAhead: { value: new THREE.Vector2() },
    uWind: { value: new THREE.Vector2() },
    uTime: { value: 0 },
    uMeadowBase: { value: srgb(0x2d5822) },
    uMeadowTipA: { value: srgb(0x649836) },
    uMeadowTipB: { value: srgb(0x90b446) },
    uMeadowDryTip: { value: srgb(0xbca854) },
    uWoodBase: { value: srgb(0x24461e) },
    uWoodTip: { value: srgb(0x557d34) },
    uFieldBase: { value: srgb(0x8a7844) },
    uFieldTip: { value: srgb(0xd4be78) },
    uFlowerA: { value: srgb(0xfaf7ec) },
    uFlowerB: { value: srgb(0xf5c82e) },
    uFlowerC: { value: srgb(0xb388d9) },
    uFlowerD: { value: srgb(0xe04a38) },
  };

  constructor(scene: THREE.Scene) {
    this.group.name = 'vegetation';
    scene.add(this.group);

    // Registered with the shared loading manager so the loading screen waits for the grass
    const manager = THREE.DefaultLoadingManager;
    manager.itemStart(LANDCOVER_URL);
    const img = new Image();
    img.onload = () => {
      try {
        this.build(img);
      } catch (err) {
        console.warn('Vegetation: build failed', err);
      }
      manager.itemEnd(LANDCOVER_URL);
    };
    img.onerror = () => {
      console.warn(`Vegetation: could not load ${LANDCOVER_URL}`);
      manager.itemError(LANDCOVER_URL);
      manager.itemEnd(LANDCOVER_URL);
    };
    img.src = LANDCOVER_URL;
  }

  private build(landcover: HTMLImageElement): void {
    const masks = buildMasks(landcover);

    const maskTex = new THREE.DataTexture(masks.combined, MASK_RES, MASK_RES, THREE.RGBAFormat);
    maskTex.minFilter = THREE.LinearFilter;
    maskTex.magFilter = THREE.LinearFilter;
    maskTex.generateMipmaps = false;
    maskTex.needsUpdate = true;
    const heightTex = buildHeightTexture();

    this.group.add(createGrass(maskTex, heightTex, this.uniforms));
    const bushes = createBushes(masks);
    const reeds = createReeds(masks, this.uniforms);
    this.group.add(bushes, reeds);
    this.ready = true;
  }

  update(_dt: number, elapsed: number, camera: THREE.Camera, wind: THREE.Vector2): void {
    const cameraPos = camera.position;
    this.uniforms.uCam.value.set(cameraPos.x, cameraPos.z);
    if (GRASS_AHEAD > 0) {
      // Not normalised on purpose: a camera looking straight down gets the rings back around it
      const e = camera.matrixWorld.elements;
      this.uniforms.uGrassAhead.value.set(-e[8], -e[10]).multiplyScalar(GRASS_AHEAD);
    }
    this.uniforms.uWind.value.copy(wind);
    this.uniforms.uTime.value = elapsed;
  }
}
