import { AtticDetails } from './atticDetails';
import { enableInstanceRanges } from './instanceRanges';
import * as THREE from 'three';
import {
  ColliderBox,
  Landmark,
  OsmBuilding,
  RoadSegment,
  getTerrainHeight,
  getTerrainNormal,
  isOnHalnyPier,
  isPointInFootballPitch,
  getRaisedSurfaceLift,
  getTrailSurface,
  isPointInLake,
  signedLakeDistance,
  pointToSegmentDistance,
  VENUES,
} from './mapData';
import { ArchetypeFacadeKind, createArchetypeFacade } from './ArchetypeFacades';
import { foundationShapes, houseDoorX } from './GroundShade';
import { applyDistanceFade, LOD_DISTANCES } from './DistanceLod';
import { softenCrown } from './Foliage';
import { gardenMaterial } from './gardenFlowers';
import { dustWithSnow } from './SnowCover';
import { isInSchoolGround } from './schoolGround';
import { clearanceAt, forEachClearSegment } from './roadClearance';
import {
  createBrickMaterial,
  createFacadeMaterial,
  createFoundationMaterial,
  createGableMaterial,
  createRoofMaterial,
  makeMasonry,
} from './ProceduralSurfaces';

export interface BuildingBuildResult {
  group: THREE.Group;
  colliders: ColliderBox[];
  windowMaterials: THREE.MeshStandardMaterial[];
}

type HouseArchetype = 'kostka' | 'beskidzki' | 'cottage';
type RoofColorKey = 'terracotta' | 'brown' | 'graphite';

interface TexturePair {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

interface PlacedBuilding {
  x: number;
  y: number;
  foundationBottomY: number;
  z: number;
  w: number;
  d: number;
  wallH: number;
  roofH: number;
  rot: number;
  archetype: HouseArchetype;
  /** What the footprint is built as (house = one of the archetypes above) */
  kind: BuildingKind;
  /** Flat roof with parapet (kostka, most bloks, halls); roofH is then the parapet height */
  flat: boolean;
  /** Church tower (or chapel turret) side length, 0 = none */
  towerW: number;
  /** Height of the tower top above the building's base y */
  towerTop: number;
  /** Which end of the nave the tower stands at (local ±x) */
  towerSide: number;
  variant: number;
  roofColor: RoofColorKey;
  /** Pitched roof shape (ignored for flat-roofed kostka) */
  roofForm: 'gable' | 'hip';
  /** Ridge runs along the footprint's short side (d) instead of the long one (w) */
  ridgeAcross: boolean;
  /** Per-instance multiplier on the roof palette, from the orthophoto (null: palette as is) */
  roofTint: THREE.Color | null;
  balcony?: boolean;
  hasChimney: boolean;
  chimneyOffsetX: number;
  chimneyOffsetZ: number;
}

// ---------------------------------------------------------------------------
// Deterministic pseudo-random utilities
// ---------------------------------------------------------------------------

function hashCoords(x: number, z: number, salt = 0): number {
  let h = Math.imul(Math.floor(x * 13.37) ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ Math.floor(z * 29.71) ^ salt, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Samples terrain elevation at the center, 4 corners, and 4 edge midpoints of a rotated
 * rectangular footprint so vertical buildings can anchor their foundations below the lowest
 * downhill point without burying uphill doors or windows.
 */
function sampleFootprintTerrain(
  cx: number,
  cz: number,
  w: number,
  d: number,
  rot: number
): { centerY: number; minY: number; maxY: number } {
  const centerY = getTerrainHeight(cx, cz);
  let minY = centerY;
  let maxY = centerY;
  const hw = w * 0.5;
  const hd = d * 0.5;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);

  for (let ix = -1; ix <= 1; ix++) {
    for (let iz = -1; iz <= 1; iz++) {
      if (ix === 0 && iz === 0) continue;
      const lx = ix * hw;
      const lz = iz * hd;
      const wx = cx + lx * cos + lz * sin;
      const wz = cz - lx * sin + lz * cos;
      const h = getTerrainHeight(wx, wz);
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
  }
  return { centerY, minY, maxY };
}

// ---------------------------------------------------------------------------
// Road clearance & collider helpers
// ---------------------------------------------------------------------------

function nearestPointOnSegment(
  px: number,
  pz: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number
): { x: number; z: number; dist: number } {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) {
    return { x: x1, z: z1, dist: Math.hypot(px - x1, pz - z1) };
  }
  const t = clamp(((px - x1) * dx + (pz - z1) * dz) / lenSq, 0, 1);
  const nx = x1 + t * dx;
  const nz = z1 + t * dz;
  return { x: nx, z: nz, dist: Math.hypot(px - nx, pz - nz) };
}

function findNearestRoad(
  x: number,
  z: number,
  roads: RoadSegment[]
): { road: RoadSegment | null; dist: number; nx: number; nz: number } {
  let bestDist = Infinity;
  let bestRoad: RoadSegment | null = null;
  let bestNx = x;
  let bestNz = z;

  for (const r of roads) {
    const res = nearestPointOnSegment(x, z, r.x1, r.z1, r.x2, r.z2);
    if (res.dist < bestDist) {
      bestDist = res.dist;
      bestRoad = r;
      bestNx = res.x;
      bestNz = res.z;
    }
  }
  return { road: bestRoad, dist: bestDist, nx: bestNx, nz: bestNz };
}

/**
 * Nudges a hero landmark position slightly away from any road whose asphalt
 * edge would otherwise intersect the landmark footprint.
 */
function ensureHeroRoadClearance(
  x: number,
  z: number,
  footprintRadius: number,
  roads: RoadSegment[]
): { x: number; z: number; faceAngle: number } {
  let cx = x;
  let cz = z;

  for (let iter = 0; iter < 6; iter++) {
    let pushed = false;
    for (const r of roads) {
      const res = nearestPointOnSegment(cx, cz, r.x1, r.z1, r.x2, r.z2);
      const minClearance = r.width / 2 + footprintRadius + 1.6;
      if (res.dist < minClearance) {
        const vx = cx - res.x;
        const vz = cz - res.z;
        const len = Math.hypot(vx, vz);
        const pushDist = minClearance - res.dist + 0.4;
        if (len > 0.01) {
          cx += (vx / len) * pushDist;
          cz += (vz / len) * pushDist;
        } else {
          // Perpendicular to road direction
          const rdx = r.x2 - r.x1;
          const rdz = r.z2 - r.z1;
          const rLen = Math.hypot(rdx, rdz) || 1;
          cx += (-rdz / rLen) * pushDist;
          cz += (rdx / rLen) * pushDist;
        }
        pushed = true;
      }
    }
    if (!pushed) break;
  }

  const nearest = findNearestRoad(cx, cz, roads);
  let faceAngle = 0;
  if (nearest.road) {
    // Face +Z local axis toward the nearest road point
    faceAngle = Math.atan2(nearest.nx - cx, nearest.nz - cz);
  }
  return { x: cx, z: cz, faceAngle };
}

function addRotatedCollider(
  colliders: ColliderBox[],
  cx: number,
  cz: number,
  w: number,
  d: number,
  rot: number,
  label?: string,
  topY?: number,
  doorX?: number,
  porchY?: number
): void {
  const c = Math.abs(Math.cos(rot));
  const s = Math.abs(Math.sin(rot));
  const first = colliders.length;
  const shape = { x: cx, z: cz, w, d, rot, doorX, porchY };
  // For axis-aligned or small footprints, a single AABB is already tight.
  // For larger rotated buildings (e.g. T-REX, OSP Zarzecze), a single AABB creates huge
  // invisible corner triangles in adjacent parking lots/driveways; decompose into a tight
  // grid of small AABBs aligned along the building's rotated footprint instead.
  if (Math.abs(Math.sin(2 * rot)) < 0.2 || (w < 8 && d < 8)) {
    const halfX = (w * c + d * s) * 0.48;
    const halfZ = (w * s + d * c) * 0.48;
    colliders.push({
      minX: cx - halfX,
      maxX: cx + halfX,
      minZ: cz - halfZ,
      maxZ: cz + halfZ,
      label,
      topY,
    });
    foundationShapes.set(colliders[first], shape);
    return;
  }

  // Always use odd cell counts so the center cell sits at (cx, cz) and is emitted first
  // (preserving callers like BikeRack.ts that read a hero building's center from its collider).
  const toOdd = (n: number): number => (n % 2 === 1 ? n : n + 1);
  const nx = Math.min(7, toOdd(Math.max(1, Math.round(w / 4.5))));
  const nz = Math.min(5, toOdd(Math.max(1, Math.round(d / 4.5))));
  const cw = w / nx;
  const cd = d / nz;
  const halfX = (cw * c + cd * s) * 0.48;
  const halfZ = (cw * s + cd * c) * 0.48;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const midX = (nx - 1) / 2;
  const midZ = (nz - 1) / 2;

  const pushCell = (ix: number, iz: number): void => {
    const lx = (ix - midX) * cw;
    const lz = (iz - midZ) * cd;
    // Local -> world matching Three.js rotation.y = rot: +X = (cos, -sin), +Z = (sin, cos)
    const wx = cx + lx * cosR + lz * sinR;
    const wz = cz - lx * sinR + lz * cosR;
    colliders.push({
      minX: wx - halfX,
      maxX: wx + halfX,
      minZ: wz - halfZ,
      maxZ: wz + halfZ,
      label,
      topY,
    });
  };

  // Emit center cell first, then all remaining cells
  pushCell(midX, midZ);
  foundationShapes.set(colliders[first], shape);
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      if (ix === midX && iz === midZ) continue;
      pushCell(ix, iz);
    }
  }
}

// ---------------------------------------------------------------------------
// Procedural CanvasTexture helpers
// ---------------------------------------------------------------------------

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createSignTexture(
  bgColor: string,
  textColor: string,
  mainText: string,
  subText?: string,
  accentStripeColor?: string
): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 128);
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, 512, 128);

  if (accentStripeColor) {
    ctx.fillStyle = accentStripeColor;
    ctx.fillRect(0, 0, 512, 18);
    ctx.fillRect(0, 110, 512, 18);
  }

  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 4;
  ctx.strokeRect(6, 6, 500, 116);

  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = subText ? '900 50px "Arial Black", Impact, sans-serif' : '900 58px "Arial Black", Impact, sans-serif';
  // A long name is drawn narrower, never past the board's edges
  ctx.fillText(mainText, 256, subText ? 52 : 66, 476);

  if (subText) {
    ctx.font = '700 24px Arial, sans-serif';
    ctx.fillText(subText, 256, 94, 476);
  }

  return finalizeTexture(canvas, true);
}

function createGarageDoorTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#b91c1c';
  ctx.fillRect(0, 0, 256, 256);

  // Horizontal sectional garage door panels
  const sections = 6;
  const sh = 256 / sections;
  for (let i = 0; i < sections; i++) {
    const y = i * sh;
    ctx.fillStyle = i % 2 === 0 ? '#c82222' : '#bc1e1e';
    ctx.fillRect(0, y + 2, 256, sh - 4);
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.fillRect(0, y + sh - 3, 256, 3);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(0, y + 2, 256, 2);
  }

  // Row of 4 rectangular vision windows on 2nd panel from top
  const wy = sh + 8;
  const wh = sh - 16;
  for (let i = 0; i < 4; i++) {
    const wx = 18 + i * 58;
    ctx.fillStyle = '#222b36';
    ctx.fillRect(wx, wy, 44, wh);
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 3;
    ctx.strokeRect(wx, wy, 44, wh);
  }

  return finalizeTexture(canvas, true);
}

function createStainedGlassTexture(): TexturePair {
  const [canvas, ctx] = makeCanvas(128, 256);
  const [emCanvas, emCtx] = makeCanvas(128, 256);
  emCtx.fillStyle = '#000000';
  emCtx.fillRect(0, 0, 128, 256);

  // Stone surround
  ctx.fillStyle = '#dcd6c8';
  ctx.fillRect(0, 0, 128, 256);

  const drawArch = (c: CanvasRenderingContext2D) => {
    c.beginPath();
    c.moveTo(14, 244);
    c.lineTo(14, 72);
    c.arc(64, 72, 50, Math.PI, 0, false);
    c.lineTo(114, 244);
    c.closePath();
  };

  const colors = ['#2563eb', '#eab308', '#dc2626', '#16a34a', '#9333ea', '#38bdf8'];
  for (const [targetCtx, isEm] of [
    [ctx, false],
    [emCtx, true],
  ] as const) {
    targetCtx.save();
    drawArch(targetCtx);
    targetCtx.clip();

    // Mosaic stained glass grid
    const cell = 20;
    for (let y = 16; y < 248; y += cell) {
      for (let x = 14; x < 116; x += cell) {
        const idx = Math.abs(Math.floor(x / cell) * 3 + Math.floor(y / cell) * 5) % colors.length;
        targetCtx.fillStyle = colors[idx];
        targetCtx.globalAlpha = isEm ? 0.85 : 0.72;
        targetCtx.fillRect(x, y, cell - 2, cell - 2);
      }
    }
    targetCtx.globalAlpha = 1;

    // Lead cames / cross mullion
    targetCtx.fillStyle = isEm ? '#000000' : '#1e293b';
    targetCtx.fillRect(61, 16, 6, 230);
    targetCtx.fillRect(14, 96, 100, 6);
    targetCtx.fillRect(14, 168, 100, 6);
    targetCtx.restore();
  }

  return {
    map: finalizeTexture(canvas, true),
    emissiveMap: finalizeTexture(emCanvas, false),
  };
}

// ---------------------------------------------------------------------------
// Reusable Architectural Geometries (Proper Pitched Gable Roof + Gable Ends)
// ---------------------------------------------------------------------------

/** Wrap the perimeter in fascia boards. They share the roof draw and shadow
 * passes. The second UV coordinate runs from 2 to 3 on the edge alone. */
function roofWithFascia(top: Float32Array, tex: Float32Array, perimeter: number[]): THREE.BufferGeometry {
  const pos = Array.from(top);
  const uv = Array.from(tex);
  for (let i = 0; i < perimeter.length; i++) {
    const a = perimeter[i] * 3;
    const b = perimeter[(i + 1) % perimeter.length] * 3;
    for (const [k, low] of [[a, 0], [a, 1], [b, 1], [a, 0], [b, 1], [b, 0]]) {
      pos.push(top[k], top[k + 1] - low * 0.052, top[k + 2]);
      uv.push(k === a ? 0 : 1, 3 - low);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates a proper pitched gable roof (dach dwuspadowy) with ridge along X-axis.
 * Unit dimensions: base footprint 1x1 centered at (0,0), y=0 at wall top, y=1 at ridge.
 * Includes realistic overhanging eaves beyond [-0.5, +0.5].
 */
function createGableRoofGeometry(): THREE.BufferGeometry {
  const ox = 0.56;
  const oz = 0.57;
  const eaveY = -0.14; // overhang continues down along the roof slope

  const positions = new Float32Array([
    // Front (+Z) slope
    -ox, 1, 0,
    -ox, eaveY, oz,
    ox, eaveY, oz,

    -ox, 1, 0,
    ox, eaveY, oz,
    ox, 1, 0,

    // Back (-Z) slope
    ox, 1, 0,
    ox, eaveY, -oz,
    -ox, eaveY, -oz,

    ox, 1, 0,
    -ox, eaveY, -oz,
    -ox, 1, 0,
  ]);

  const uvs = new Float32Array([
    // Front slope
    0, 1,
    0, 0,
    2, 0,
    0, 1,
    2, 0,
    2, 1,

    // Back slope
    0, 1,
    0, 0,
    2, 0,
    0, 1,
    2, 0,
    2, 1,
  ]);

  return roofWithFascia(positions, uvs, [0, 1, 2, 5, 7, 8]);
}

/**
 * Hip roof (dach kopertowy / czterospadowy): four slopes, ridge along X between ±HIP_RIDGE.
 * Same unit frame and eave overhang as createGableRoofGeometry(), so it shares its transforms.
 */
const HIP_RIDGE = 0.22;
function createHipRoofGeometry(): THREE.BufferGeometry {
  const a = HIP_RIDGE;
  const oz = 0.57;
  const eaveY = -0.14;
  // Eave corner where the end slope (ridge end → wall at x = 0.5) meets the same drop as the sides
  const ox = a + (0.5 - a) * (1 - eaveY);
  const positions = new Float32Array([
    // Front (+Z) trapezoid
    -a, 1, 0, -ox, eaveY, oz, ox, eaveY, oz,
    -a, 1, 0, ox, eaveY, oz, a, 1, 0,
    // Back (-Z) trapezoid
    a, 1, 0, ox, eaveY, -oz, -ox, eaveY, -oz,
    a, 1, 0, -ox, eaveY, -oz, -a, 1, 0,
    // Hip ends (±X)
    a, 1, 0, ox, eaveY, oz, ox, eaveY, -oz,
    -a, 1, 0, -ox, eaveY, -oz, -ox, eaveY, oz,
  ]);
  return roofWithFascia(positions, new Float32Array(positions.length / 3 * 2), [1, 2, 7, 8]);
}

/** Orthophoto roof colour → nearest roof palette, plus a tint that moves the palette to the photo. */
const ROOF_REF: Record<RoofColorKey, THREE.Color> = {
  terracotta: new THREE.Color('#b04c30'),
  brown: new THREE.Color('#6c4530'),
  graphite: new THREE.Color('#40454e'),
};
/** The flat-roof membrane's own colour (flatRoofMat). */
const FLAT_ROOF_REF = new THREE.Color(0x3b3d42);
/** Aerial imagery is brighter and hazier than the palettes are authored for. */
const ORTHO_EXPOSURE = 0.8;
const WHITE = new THREE.Color(1, 1, 1);

function classifyRoofColour(rgb: number): RoofColorKey {
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  if (r > g * 1.3 && r - b > 45) return 'terracotta';
  if (r > b + 14 && r >= g) return 'brown';
  return 'graphite';
}

function roofTintFor(rgb: number, ref: THREE.Color): THREE.Color {
  const photo = new THREE.Color().setHex(rgb, THREE.SRGBColorSpace); // → linear working space
  // In shaded red tiles the orthophoto carries a violet cast. Keep the
  // measured value on slate and neutral roofs, limit blue only on warm tile.
  if (ref !== FLAT_ROOF_REF && photo.r > photo.g * 1.3 && photo.r > photo.b * 1.15) {
    photo.b = Math.min(photo.b, photo.g * 0.88);
  }
  const t = new THREE.Color(
    (photo.r * ORTHO_EXPOSURE) / Math.max(0.01, ref.r),
    (photo.g * ORTHO_EXPOSURE) / Math.max(0.01, ref.g),
    (photo.b * ORTHO_EXPOSURE) / Math.max(0.01, ref.b)
  );
  // Keep the palette's own tile variation readable: cap how far the photo may pull it
  t.r = clamp(t.r, 0.45, 2.2);
  t.g = clamp(t.g, 0.45, 2.2);
  t.b = clamp(t.b, 0.45, 2.2);
  return t;
}

/**
 * Creates the two closed triangular gable end walls (szczyty) at x = ±0.5,
 * matching createGableRoofGeometry().
 */
function createGableEndsGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    // Right gable (+X)
    0.5, 1, 0,
    0.5, 0, 0.5,
    0.5, 0, -0.5,

    // Left gable (-X)
    -0.5, 1, 0,
    -0.5, 0, -0.5,
    -0.5, 0, 0.5,
  ]);

  const uvs = new Float32Array([
    0.5, 1,
    0, 0,
    1, 0,

    0.5, 1,
    0, 0,
    1, 0,
  ]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Hero Landmark Builders (Real Zarzecze Architectural Landmarks)
// ---------------------------------------------------------------------------

function buildChurchHero(
  x: number,
  z: number,
  faceAngle: number,
  stainedGlass: TexturePair,
  windowMaterials: THREE.MeshStandardMaterial[],
  colliders: ColliderBox[]
): THREE.Group {
  const g = new THREE.Group();
  const terrain = sampleFootprintTerrain(x, z, 15.2, 22.4, faceAngle);
  const baseY = Math.max(terrain.centerY, terrain.maxY - 0.35);
  const skirtBelow = Math.max(0.8, baseY - terrain.minY + 0.8);
  g.position.set(x, baseY, z);
  g.rotation.y = faceAngle;

  const plasterMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0xf4f0e6, roughness: 0.85 }));
  const plinthMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0x6f6b64, roughness: 0.92 }), { grain: 0.3 });
  const copperMat = createRoofMaterial('copper', { roughness: 0.5, metalness: 0.32 });
  const woodDoorMat = new THREE.MeshStandardMaterial({
    color: 0x4d2e18,
    roughness: 0.72,
  });
  const crossMat = new THREE.MeshStandardMaterial({
    color: 0xd4af37,
    roughness: 0.35,
    metalness: 0.7,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    map: stainedGlass.map,
    emissive: 0xffd280,
    emissiveMap: stainedGlass.emissiveMap,
    emissiveIntensity: 0.04,
    roughness: 0.25,
    metalness: 0.2,
  });
  windowMaterials.push(glassMat);

  // Stone plinth foundation extending below the lowest corner of the sloped ground
  const plinthH = 1.0 + skirtBelow;
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(12.2, plinthH, 20.2), plinthMat);
  plinth.position.set(0, 1.0 - plinthH / 2, 0);
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  g.add(plinth);

  // Main modernist nave (Kościół pw. Wszystkich Świętych w Zarzeczu)
  const naveW = 11.6;
  const naveH = 8.4;
  const naveD = 19.6;
  const nave = new THREE.Mesh(new THREE.BoxGeometry(naveW, naveH, naveD), plasterMat);
  nave.position.set(0, 1.0 + naveH / 2, 0);
  nave.castShadow = true;
  nave.receiveShadow = true;
  g.add(nave);

  // Steep copper pitched gable roof (ridge along Z-axis -> rotateY PI/2)
  const roofGeo = createGableRoofGeometry();
  const roof = new THREE.Mesh(roofGeo, copperMat);
  roof.scale.set(naveD, 6.2, naveW);
  roof.rotation.y = Math.PI / 2;
  roof.position.set(0, 1.0 + naveH, 0);
  roof.castShadow = true;
  roof.receiveShadow = true;
  g.add(roof);

  // Closed plaster gable end triangles
  const gableEnds = new THREE.Mesh(createGableEndsGeometry(), plasterMat);
  gableEnds.scale.set(naveD, 6.2, naveW);
  gableEnds.rotation.y = Math.PI / 2;
  gableEnds.position.set(0, 1.0 + naveH, 0);
  gableEnds.castShadow = true;
  g.add(gableEnds);

  // Tall arched stained-glass windows along both sides of the nave
  const winGeo = new THREE.PlaneGeometry(1.7, 4.4);
  for (const side of [-1, 1]) {
    for (let i = -2; i <= 2; i++) {
      const win = new THREE.Mesh(winGeo, glassMat);
      win.position.set(side * (naveW / 2 + 0.04), 5.3, i * 3.4);
      win.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      g.add(win);
    }
  }

  // Front entrance portico (+Z) with steps & double timber doors
  const stepsH = 0.7 + skirtBelow;
  const steps = new THREE.Mesh(new THREE.BoxGeometry(5.8, stepsH, 2.2), plinthMat);
  steps.position.set(0, 0.7 - stepsH / 2, naveD / 2 + 1.1);
  steps.receiveShadow = true;
  g.add(steps);

  const porticoCanopy = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.35, 2.4), copperMat);
  porticoCanopy.position.set(0, 4.4, naveD / 2 + 1.1);
  porticoCanopy.castShadow = true;
  g.add(porticoCanopy);

  for (const px of [-2.4, 2.4]) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 3.8, 8), plasterMat);
    col.position.set(px, 2.5, naveD / 2 + 2.0);
    col.castShadow = true;
    g.add(col);
  }

  const door = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.4, 0.16), woodDoorMat);
  door.position.set(0, 2.4, naveD / 2 + 0.04);
  g.add(door);

  // Front facade stained-glass window above entrance
  const frontWin = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 4.8), glassMat);
  frontWin.position.set(0, 8.2, naveD / 2 + 0.05);
  g.add(frontWin);

  // Slender modernist bell tower / spire (wieża / sygnaturka) offset to front-right
  const towerH = 18.5 + skirtBelow;
  const tower = new THREE.Mesh(new THREE.BoxGeometry(3.4, towerH, 3.4), plasterMat);
  tower.position.set(naveW / 2 + 1.1, 18.5 - towerH / 2, naveD / 2 - 2.6);
  tower.castShadow = true;
  tower.receiveShadow = true;
  g.add(tower);

  // Louvered belfry openings near top of tower
  const louverMat = new THREE.MeshStandardMaterial({ color: 0x2c333b, roughness: 0.8 });
  for (const rotY of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const lv = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.6, 0.12), louverMat);
    lv.position.set(
      naveW / 2 + 1.1 + Math.sin(rotY) * 1.72,
      16.2,
      naveD / 2 - 2.6 + Math.cos(rotY) * 1.72
    );
    lv.rotation.y = rotY;
    g.add(lv);
  }

  // Copper spire cap + golden cross
  const spireCap = new THREE.Mesh(new THREE.ConeGeometry(2.55, 5.2, 4), copperMat);
  spireCap.rotation.y = Math.PI / 4;
  spireCap.position.set(naveW / 2 + 1.1, 18.5 + 2.6, naveD / 2 - 2.6);
  spireCap.castShadow = true;
  g.add(spireCap);

  const crossVert = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.4, 0.18), crossMat);
  crossVert.position.set(naveW / 2 + 1.1, 24.4, naveD / 2 - 2.6);
  g.add(crossVert);
  const crossHoriz = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.18, 0.18), crossMat);
  crossHoriz.position.set(naveW / 2 + 1.1, 24.9, naveD / 2 - 2.6);
  g.add(crossHoriz);

  // Ridge cross on front gable
  const gableCrossV = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.8, 0.14), crossMat);
  gableCrossV.position.set(0, 1.0 + naveH + 6.9, naveD / 2 - 0.1);
  g.add(gableCrossV);
  const gableCrossH = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.14, 0.14), crossMat);
  gableCrossH.position.set(0, 1.0 + naveH + 7.25, naveD / 2 - 0.1);
  g.add(gableCrossH);

  // Nave roof at baseY+15.6, tower & spire up to baseY+23.7
  addRotatedCollider(
    colliders, x, z, 15.2, 21.5, faceAngle, 'Kościół pw. Wszystkich Świętych', baseY + 23.7
  );
  return g;
}

function buildOspHero(
  x: number,
  z: number,
  faceAngle: number,
  garageTex: THREE.CanvasTexture,
  windowMaterials: THREE.MeshStandardMaterial[],
  colliders: ColliderBox[]
): THREE.Group {
  const g = new THREE.Group();
  const w = 16.0;
  const h = 7.2;
  const d = 11.2;
  const terrain = sampleFootprintTerrain(x, z, w, d, faceAngle);
  const baseY = Math.max(terrain.centerY, terrain.maxY - 0.25);
  const skirtBelow = Math.max(0.8, baseY - terrain.minY + 0.8);
  g.position.set(x, baseY, z);
  g.rotation.y = faceAngle;

  const wallMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0xf2e8cf, roughness: 0.84 }));
  const plinthMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0x5f5e5b, roughness: 0.9 }), { grain: 0.3 });
  const redAccentMat = new THREE.MeshStandardMaterial({ color: 0xc81e1e, roughness: 0.55 });
  const roofMat = createRoofMaterial('terracotta', { roughness: 0.78, ridge: true });
  const garageMat = new THREE.MeshStandardMaterial({ map: garageTex, roughness: 0.45, metalness: 0.25 });

  const winMat = new THREE.MeshStandardMaterial({
    color: 0x263547,
    emissive: 0xffd584,
    emissiveIntensity: 0.04,
    roughness: 0.22,
    metalness: 0.4,
  });
  windowMaterials.push(winMat);

  // Main fire station body
  const plinthH = 0.7 + skirtBelow;
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 0.2, plinthH, d + 0.2), plinthMat);
  plinth.position.set(0, 0.7 - plinthH / 2, 0);
  g.add(plinth);

  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
  body.position.set(0, h / 2, 0);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // Pitched roof
  const roof = new THREE.Mesh(createGableRoofGeometry(), roofMat);
  roof.scale.set(w, 2.4, d);
  roof.position.set(0, h, 0);
  roof.castShadow = true;
  g.add(roof);

  const gableEnds = new THREE.Mesh(createGableEndsGeometry(), wallMat);
  gableEnds.scale.set(w, 2.4, d);
  gableEnds.position.set(0, h, 0);
  g.add(gableEnds);

  // Two large red sectional garage bays on front (+Z)
  for (const gx of [-4.0, 1.8]) {
    const door = new THREE.Mesh(new THREE.BoxGeometry(4.4, 3.8, 0.16), garageMat);
    door.position.set(gx, 1.9, d / 2 + 0.05);
    g.add(door);
    // White frame surround
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(4.7, 4.0, 0.08),
      new THREE.MeshStandardMaterial({ color: 0xe5e7eb, roughness: 0.7 })
    );
    frame.position.set(gx, 2.0, d / 2 + 0.01);
    g.add(frame);
  }

  // Personnel entrance on right side of front facade
  const sideDoor = new THREE.Mesh(
    new THREE.BoxGeometry(1.3, 2.3, 0.14),
    new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.6 })
  );
  sideDoor.position.set(6.0, 1.15, d / 2 + 0.04);
  g.add(sideDoor);

  // Red-and-yellow "OSP ZARZECZE" fascia sign above garage bays (illuminated at dusk/night)
  const signTex = createSignTexture('#b91c1c', '#fef08a', 'OSP ZARZECZE', 'OCHOTNICZA STRAŻ POŻARNA', '#facc15');
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    emissive: 0xffffff,
    emissiveMap: signTex,
    emissiveIntensity: 0.18,
    roughness: 0.4,
  });
  windowMaterials.push(signMat);
  const sign = new THREE.Mesh(new THREE.BoxGeometry(10.8, 1.55, 0.22), signMat);
  sign.position.set(-1.1, 4.95, d / 2 + 0.14);
  g.add(sign);

  // Upper floor meeting room windows
  for (const wx of [-5.2, -1.8, 1.6, 5.2]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.25, 0.1), winMat);
    win.position.set(wx, 6.2, d / 2 + 0.04);
    g.add(win);
    const backWin = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.25, 0.1), winMat);
    backWin.position.set(wx, 5.4, -d / 2 - 0.04);
    g.add(backWin);
  }

  // Hose-drying & siren tower (wieża OSP) on the right corner
  const tower = new THREE.Mesh(new THREE.BoxGeometry(3.2, 12.6, 3.2), wallMat);
  tower.position.set(w / 2 - 1.2, 6.3, -d / 2 + 1.8);
  tower.castShadow = true;
  g.add(tower);

  const towerCap = new THREE.Mesh(new THREE.ConeGeometry(2.5, 1.8, 4), redAccentMat);
  towerCap.rotation.y = Math.PI / 4;
  towerCap.position.set(w / 2 - 1.2, 12.6 + 0.9, -d / 2 + 1.8);
  towerCap.castShadow = true;
  g.add(towerCap);

  // Siren mast on top of hose tower
  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.08, 0.1, 1.8, 6),
    new THREE.MeshStandardMaterial({ color: 0x9ca3af, metalness: 0.7, roughness: 0.3 })
  );
  mast.position.set(w / 2 - 1.2, 15.0, -d / 2 + 1.8);
  g.add(mast);

  // Narrow vertical tower window
  const tWin = new THREE.Mesh(new THREE.BoxGeometry(0.9, 2.2, 0.1), winMat);
  tWin.position.set(w / 2 - 1.2, 10.2, -d / 2 + 3.45);
  g.add(tWin);

  // Pitched roof ridge at baseY+9.6, siren tower up to baseY+12.6
  addRotatedCollider(
    colliders, x, z, w + 0.8, d + 0.8, faceAngle, 'OSP Zarzecze', baseY + 12.6
  );
  return g;
}

function buildDinoHero(
  x: number,
  z: number,
  faceAngle: number,
  windowMaterials: THREE.MeshStandardMaterial[],
  colliders: ColliderBox[]
): THREE.Group {
  const g = new THREE.Group();
  const w = 21.0;
  const h = 4.9;
  const d = 12.6;
  const terrain = sampleFootprintTerrain(x, z, w, d, faceAngle);
  const baseY = Math.max(terrain.centerY, terrain.maxY - 0.25);
  const skirtBelow = Math.max(0.8, baseY - terrain.minY + 0.8);
  g.position.set(x, baseY, z);
  g.rotation.y = faceAngle;

  const wallMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.8 }));
  const plinthMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.88 }), { grain: 0.3 });
  const redBandMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
  const greenBandMat = new THREE.MeshStandardMaterial({ color: 0x16a34a, roughness: 0.45 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x3f4650, roughness: 0.85 });

  const shopGlassMat = new THREE.MeshStandardMaterial({
    color: 0x263849,
    emissive: 0xfff0c2,
    emissiveIntensity: 0.04,
    roughness: 0.15,
    metalness: 0.5,
  });
  windowMaterials.push(shopGlassMat);

  // Main commercial hall
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
  body.position.set(0, h / 2, 0);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // Dark plinth extending below lowest corner
  const plinthH = 0.65 + skirtBelow;
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 0.12, plinthH, d + 0.12), plinthMat);
  plinth.position.set(0, 0.65 - plinthH / 2, 0);
  g.add(plinth);

  // Flat roof slab
  const roof = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, 0.35, d + 0.3), roofMat);
  roof.position.set(0, h + 0.15, 0);
  g.add(roof);

  // Signature Polish Dino red + green horizontal fascia bands wrapping all 4 sides
  const redBand = new THREE.Mesh(new THREE.BoxGeometry(w + 0.24, 0.72, d + 0.24), redBandMat);
  redBand.position.set(0, h - 0.38, 0);
  g.add(redBand);

  const greenBand = new THREE.Mesh(new THREE.BoxGeometry(w + 0.26, 0.32, d + 0.26), greenBandMat);
  greenBand.position.set(0, h - 0.9, 0);
  g.add(greenBand);

  // Illuminated "T-REX" sign box on front (+Z) — glows softly with selective bloom at dusk/night
  const dinoSignTex = createSignTexture('#dc2626', '#ffffff', 'T-REX', 'MARKET SPOŻYWCZY', '#16a34a');
  const dinoSignMat = new THREE.MeshStandardMaterial({
    map: dinoSignTex,
    emissive: 0xffffff,
    emissiveMap: dinoSignTex,
    emissiveIntensity: 0.25,
    roughness: 0.35,
  });
  windowMaterials.push(dinoSignMat);
  const signBox = new THREE.Mesh(new THREE.BoxGeometry(7.2, 1.5, 0.32), dinoSignMat);
  signBox.position.set(0, h + 0.55, d / 2 + 0.12);
  g.add(signBox);

  // Wide glass sliding entrance & shopfront windows (+Z)
  const entranceCanopy = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.26, 1.8), redBandMat);
  entranceCanopy.position.set(-1.5, 3.25, d / 2 + 0.9);
  entranceCanopy.castShadow = true;
  g.add(entranceCanopy);

  const slidingDoor = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.75, 0.14), shopGlassMat);
  slidingDoor.position.set(-1.5, 1.4, d / 2 + 0.05);
  g.add(slidingDoor);

  // Large shopfront windows flanking the entrance
  for (const wx of [-7.4, 4.8, 8.2]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(3.0, 2.35, 0.12), shopGlassMat);
    win.position.set(wx, 1.75, d / 2 + 0.05);
    g.add(win);
  }

  // Flat roof slab top at baseY+5.25
  addRotatedCollider(colliders, x, z, w + 0.8, d + 1.0, faceAngle, 'T-REX', baseY + 5.3);
  return g;
}

function buildMiniMarketHero(
  x: number,
  z: number,
  faceAngle: number,
  windowMaterials: THREE.MeshStandardMaterial[],
  colliders: ColliderBox[]
): THREE.Group {
  const g = new THREE.Group();
  const w = 10.6;
  const h = 4.0;
  const d = 7.4;
  const terrain = sampleFootprintTerrain(x, z, w, d, faceAngle);
  const baseY = Math.max(terrain.centerY, terrain.maxY - 0.25);
  const skirtBelow = Math.max(0.8, baseY - terrain.minY + 0.8);
  g.position.set(x, baseY, z);
  g.rotation.y = faceAngle;

  const wallMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0xf7e6ca, roughness: 0.82 }));
  const plinthMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0x625f5a, roughness: 0.9 }), { grain: 0.3 });
  const roofMat = createRoofMaterial('terracotta', { roughness: 0.78, ridge: true });
  const vitrineMat = new THREE.MeshStandardMaterial({
    color: 0x263b4d,
    emissive: 0xffe49e,
    emissiveIntensity: 0.04,
    roughness: 0.18,
    metalness: 0.4,
  });
  windowMaterials.push(vitrineMat);

  const plinthH = 0.25 + skirtBelow;
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 0.14, plinthH, d + 0.14), plinthMat);
  plinth.position.set(0, 0.25 - plinthH / 2, 0);
  plinth.receiveShadow = true;
  g.add(plinth);

  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
  body.position.set(0, h / 2, 0);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  const roof = new THREE.Mesh(createGableRoofGeometry(), roofMat);
  roof.scale.set(w, 2.1, d);
  roof.position.set(0, h, 0);
  roof.castShadow = true;
  g.add(roof);

  const gableEnds = new THREE.Mesh(createGableEndsGeometry(), wallMat);
  gableEnds.scale.set(w, 2.1, d);
  gableEnds.position.set(0, h, 0);
  g.add(gableEnds);

  // "MINI MARKET" sign
  const signTex = createSignTexture('#15803d', '#ffffff', 'MINI MARKET', 'ART. SPOŻYWCZE • PIECZYWO', '#facc15');
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    emissive: 0xffffff,
    emissiveMap: signTex,
    emissiveIntensity: 0.25,
    roughness: 0.4,
  });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(7.2, 1.15, 0.2), signMat);
  sign.position.set(0, 3.45, d / 2 + 0.12);
  g.add(sign);

  // Striped colorful village awning
  const [awCanvas, awCtx] = makeCanvas(256, 64);
  for (let i = 0; i < 16; i++) {
    awCtx.fillStyle = i % 2 === 0 ? '#16a34a' : '#fef9c3';
    awCtx.fillRect(i * 16, 0, 16, 64);
  }
  const awningTex = finalizeTexture(awCanvas, true);
  const awning = new THREE.Mesh(
    new THREE.BoxGeometry(8.4, 0.16, 1.45),
    new THREE.MeshStandardMaterial({ map: awningTex, roughness: 0.7 })
  );
  awning.position.set(0, 2.75, d / 2 + 0.65);
  awning.rotation.x = 0.22;
  awning.castShadow = true;
  g.add(awning);

  // Vitrine windows & entrance door
  for (const wx of [-3.1, 3.1]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.85, 0.1), vitrineMat);
    win.position.set(wx, 1.55, d / 2 + 0.05);
    g.add(win);
  }
  const door = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.25, 0.12), vitrineMat);
  door.position.set(0, 1.15, d / 2 + 0.05);
  g.add(door);

  // Pitched roof ridge at baseY+6.1
  addRotatedCollider(colliders, x, z, w + 0.6, d + 0.8, faceAngle, 'Mini Market', baseY + 6.1);
  return g;
}

function buildHalnyClubHero(
  x: number,
  z: number,
  faceAngle: number,
  windowMaterials: THREE.MeshStandardMaterial[],
  colliders: ColliderBox[]
): THREE.Group {
  const g = new THREE.Group();
  const w = 13.0;
  const h = 4.4;
  const d = 8.4;
  const terrain = sampleFootprintTerrain(x, z, w + 2.4, d + 4.4, faceAngle);
  const baseY = Math.max(terrain.centerY, terrain.maxY - 0.2);
  const skirtBelow = Math.max(0.8, baseY - terrain.minY + 0.8);
  g.position.set(x, baseY, z);
  g.rotation.y = faceAngle;

  const timberMat = createFacadeMaterial({
    arch: 'cottage',
    wall: '#b07a44',
    trim: '#8a5a36',
    openings: false,
    dims: new THREE.Vector3(w, h, d),
  });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x9c6e44, roughness: 0.82 });
  const whiteTrimMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.65 });
  const roofMat = createRoofMaterial('graphite', { roughness: 0.75, ridge: true });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x1e3a5f,
    emissive: 0xffd78c,
    emissiveIntensity: 0.04,
    roughness: 0.16,
    metalness: 0.45,
  });
  windowMaterials.push(glassMat);

  // Wooden lakeside deck platform + stone foundation skirt below it
  const deck = new THREE.Mesh(new THREE.BoxGeometry(w + 2.4, 0.5, d + 4.4), deckMat);
  deck.position.set(0, 0.25, 1.2);
  deck.receiveShadow = true;
  g.add(deck);

  const deckSkirtMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0x5c5750, roughness: 0.92 }), { grain: 0.3 });
  const deckSkirt = new THREE.Mesh(new THREE.BoxGeometry(w + 2.2, skirtBelow, d + 4.2), deckSkirtMat);
  deckSkirt.position.set(0, -skirtBelow / 2, 1.2);
  deckSkirt.receiveShadow = true;
  g.add(deckSkirt);

  // Clubhouse body
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), timberMat);
  body.position.set(0, 0.5 + h / 2, -0.4);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // Dark graphite gable roof
  const roof = new THREE.Mesh(createGableRoofGeometry(), roofMat);
  roof.scale.set(w, 2.8, d + 1.8);
  roof.position.set(0, 0.5 + h, -0.1);
  roof.castShadow = true;
  g.add(roof);

  const gableEnds = new THREE.Mesh(createGableEndsGeometry(), whiteTrimMat);
  gableEnds.scale.set(w, 2.8, d + 1.8);
  gableEnds.position.set(0, 0.5 + h, -0.1);
  g.add(gableEnds);

  // Wide panoramic clubhouse windows
  for (const wx of [-3.6, 0, 3.6]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(2.8, 2.1, 0.1), glassMat);
    win.position.set(wx, 2.25, d / 2 - 0.35);
    g.add(win);
  }

  // White nautical deck posts & railings on veranda (+Z)
  for (const px of [-6.0, -3.0, 0, 3.0, 6.0]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 3.8, 0.18), whiteTrimMat);
    post.position.set(px, 2.4, d / 2 + 2.8);
    post.castShadow = true;
    g.add(post);
  }
  const rail = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.12, 0.12), whiteTrimMat);
  rail.position.set(0, 1.55, d / 2 + 2.8);
  g.add(rail);

  // Club signboard (name from VENUES)
  const signTex = createSignTexture('#0c4a6e', '#ffffff', VENUES.marina.sign, 'ZARZECZE • JEZIORO ŻYWIECKIE', '#38bdf8');
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    emissive: 0xffffff,
    emissiveMap: signTex,
    emissiveIntensity: 0.22,
    roughness: 0.35,
  });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(8.8, 1.3, 0.22), signMat);
  sign.position.set(0, 4.45, d / 2 + 2.85);
  g.add(sign);

  // Clubhouse roof ridge at baseY+7.7
  addRotatedCollider(
    colliders, x, z, w + 1.4, d + 3.0, faceAngle, VENUES.marina.name, baseY + 7.7
  );
  return g;
}

// ---------------------------------------------------------------------------
// Main Exported Builder
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Shared building kit: one set of facade / roof materials and geometries for every ordinary
// building, in the village and in the streamed lake-basin chunks alike
// ---------------------------------------------------------------------------

/**
 * What a footprint is built as. `house` keeps the village house archetypes (kostka, beskidzki,
 * cottage); the others have their own facades (ArchetypeFacades.ts) and roof furniture.
 */
type BuildingKind = 'house' | 'blok' | 'public' | 'hall' | 'retail' | 'garage' | 'church';

interface HouseKit {
  kostkaMats: THREE.MeshStandardMaterial[];
  beskidzkiMats: THREE.MeshStandardMaterial[];
  cottageMats: THREE.MeshStandardMaterial[];
  /** Facades of the other kinds, a few colour variants each */
  kindMats: Record<Exclude<BuildingKind, 'house'>, THREE.MeshStandardMaterial[]>;
  roofMats: Record<RoofColorKey, THREE.MeshStandardMaterial>;
  copperRoofMat: THREE.MeshStandardMaterial;
  beskidGableMat: THREE.MeshStandardMaterial;
  cottageGableMat: THREE.MeshStandardMaterial;
  /** Plain rendered gable triangles (blok, school, garage) and the white ones of churches */
  plainGableMat: THREE.MeshStandardMaterial;
  churchGableMat: THREE.MeshStandardMaterial;
  flatRoofMat: THREE.MeshStandardMaterial;
  parapetMat: THREE.MeshStandardMaterial;
  chimneyMat: THREE.MeshStandardMaterial;
  foundationMat: THREE.MeshStandardMaterial;
  crossMat: THREE.MeshStandardMaterial;
  /** Materials whose windows light up at night */
  windowMaterials: THREE.MeshStandardMaterial[];
  gardenGeo: THREE.BufferGeometry;
  gardenMat: THREE.MeshStandardMaterial;
  boxGeo: THREE.BufferGeometry;
  gableRoofGeo: THREE.BufferGeometry;
  hipRoofGeo: THREE.BufferGeometry;
  gableEndsGeo: THREE.BufferGeometry;
  /** Four-sided spire / tower cap, unit base square (1 × 1) at y = 0, apex at y = 1 */
  spireGeo: THREE.BufferGeometry;
}

let houseKit: HouseKit | null = null;

// Short flower clumps occupy only a few pixels before the taller meadow
// shrubs fade. Both CPU cells and the material use the same end distance.
const gardenFade = { start: LOD_DISTANCES.bush.start * 0.76, end: LOD_DISTANCES.bush.end * 0.76 };

function getHouseKit(): HouseKit {
  if (houseKit) return houseKit;
  const windowMaterials: THREE.MeshStandardMaterial[] = [];
  const lit = <T extends THREE.MeshStandardMaterial>(mat: T): T => {
    windowMaterials.push(mat);
    return mat;
  };

  const kostkaMats = ['#d7b79c', '#edcf91', '#abc3b7'].map((wall) =>
    lit(createFacadeMaterial({ arch: 'kostka', wall }))
  );
  const beskidzkiShutters = ['#5c3b24', '#385441', '#4a3525'];
  const beskidzkiMats = ['#edd8b6', '#eaba79', '#e5e3d7'].map((wall, v) =>
    lit(createFacadeMaterial({ arch: 'beskidzki', wall, accent: beskidzkiShutters[v], shutters: v !== 2 }))
  );
  const cottageMats = ['#b07a44', '#885a34'].map((wall) =>
    lit(createFacadeMaterial({ arch: 'cottage', wall, trim: '#8a5a36', accent: '#3d5a45', shutters: true }))
  );

  const variants = (
    kind: ArchetypeFacadeKind,
    walls: string[],
    accents: string[],
    trim?: string
  ): THREE.MeshStandardMaterial[] =>
    walls.map((wall, i) => lit(createArchetypeFacade({ kind, wall, accent: accents[i % accents.length], trim })));
  const kindMats: HouseKit['kindMats'] = {
    // Pastel render of thermo-modernised bloks, with coloured bands and balcony panels
    blok: variants('blok', ['#e9e1cf', '#dfe5e6', '#efe3d3', '#e2e7d8'], ['#c9774f', '#5f8fb5', '#d8a845', '#7ea56e'], '#d8d4cb'),
    public: variants('public', ['#efe2bf', '#e8d6bd', '#dcd8cf'], ['#8a6a4a'], '#f6f3ea'),
    hall: variants('hall', ['#a7adb2', '#7b8a98', '#c8c0a8'], ['#3f5f86', '#8a8f94', '#a8542f']),
    retail: variants('retail', ['#e9e9e5', '#d9d5cc'], ['#c0392b', '#2f6fb3']),
    garage: variants('garage', ['#cfc8bb', '#b9b2a6'], ['#5b6f86', '#8c3b2e']),
    church: variants('church', ['#f1ede2', '#ebe0c6'], ['#8d877c']),
  };

  const roofMats: Record<RoofColorKey, THREE.MeshStandardMaterial> = {
    terracotta: createRoofMaterial('terracotta', { roughness: 0.78, ridge: true }),
    brown: createRoofMaterial('brown', { roughness: 0.8, ridge: true }),
    graphite: createRoofMaterial('graphite', { roughness: 0.74, ridge: true }),
  };

  const beskidGableMat = lit(createGableMaterial('#8a5c36'));
  const cottageGableMat = lit(createGableMaterial('#6c482c', '#b9b3a6'));
  const flatRoofMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0x3b3d42, roughness: 0.92 }), {
    grain: 0.3,
    streak: 0,
    seams: true,
  });
  const parapetMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0xbcb6ab, roughness: 0.86 }));
  const plainGableMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0xe2dccf, roughness: 0.88 }));
  const churchGableMat = makeMasonry(new THREE.MeshStandardMaterial({ color: 0xf1ede2, roughness: 0.86 }));
  const chimneyMat = createBrickMaterial();
  const foundationMat = createFoundationMaterial();
  const copperRoofMat = createRoofMaterial('copper', { roughness: 0.5, metalness: 0.32 });
  const crossMat = new THREE.MeshStandardMaterial({ color: 0xd4af37, roughness: 0.35, metalness: 0.7 });

  const spireGeo = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1);
  spireGeo.rotateY(Math.PI / 4);
  spireGeo.translate(0, 0.5, 0);

  // One shared mesh and material for garden shrubs on all tiers. Roots stay at local y = 0.
  const gardenGeo = new THREE.IcosahedronGeometry(1, 0);
  gardenGeo.scale(0.78, 0.67, 0.63);
  gardenGeo.translate(0, 0.49, 0);
  softenCrown(gardenGeo, 0, 0.49, 0);
  const colors: number[] = [];
  const pos = gardenGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = clamp(y, 0, 1);
    colors.push(0.16 + 1.1 * t, 0.23 + 0.94 * t, 0.38 + 0.45 * t);
  }
  gardenGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const gardenMat = gardenMaterial();
  applyDistanceFade(gardenMat, { ...gardenFade, key: 'house-garden' });
  dustWithSnow(gardenMat);

  houseKit = {
    gardenGeo,
    gardenMat,
    kostkaMats,
    beskidzkiMats,
    cottageMats,
    kindMats,
    roofMats,
    copperRoofMat,
    beskidGableMat,
    cottageGableMat,
    plainGableMat,
    churchGableMat,
    flatRoofMat,
    parapetMat,
    chimneyMat,
    foundationMat,
    crossMat,
    windowMaterials,
    boxGeo: new THREE.BoxGeometry(1, 1, 1),
    gableRoofGeo: createGableRoofGeometry(),
    hipRoofGeo: createHipRoofGeometry(),
    gableEndsGeo: createGableEndsGeometry(),
    spireGeo,
  };
  // Shared by every chunk: WorldStreamer must not dispose these when a chunk unloads
  for (const geo of [gardenGeo, houseKit.boxGeo, houseKit.gableRoofGeo, houseKit.hipRoofGeo, houseKit.gableEndsGeo, spireGeo]) {
    geo.userData.shared = true;
  }
  return houseKit;
}

// ---------------------------------------------------------------------------
// Classification: OSM tags + LiDAR heights -> building kind
// ---------------------------------------------------------------------------

const CHURCH_BT = /^(church|chapel|cathedral|basilica|temple|religious|monastery|shrine)$/;
const GARAGE_BT = /^(garage|garages|shed|carport|hut|boathouse|toilets|service|transformer_tower|bunker|cabin|outbuilding)$/;
const BLOK_BT = /^(apartments|dormitory)$/;
const PUBLIC_BT = /^(school|kindergarten|university|college|public|civic|government|hospital|office|townhall|fire_station|train_station|transportation|sports_hall|hotel)$/;
const RETAIL_BT = /^(retail|supermarket|commercial|kiosk)$/;
const HALL_BT = /^(industrial|warehouse|manufacture|factory|brewery|hangar|sports_centre|grandstand|parking|storage_tank)$/;
/** A roof on posts (petrol station canopy): nothing to wall in, and vehicles pass under it */
const CANOPY_BT = /^(roof)$/;
/** Farm buildings: timber walls, a pitched roof, no chimney */
const BARN_BT = /^(barn|farm_auxiliary|stable|cowshed|sty|greenhouse)$/;
const PUBLIC_USE = /^(school|kindergarten|college|townhall|library|post_office|police|clinic|hospital|community_centre|fire_station|arts_centre|theatre|cinema|bank|doctors|tourism:hotel|tourism:museum)$/;
/** `building=*` values that only say "somebody lives here" (never a reason for a special kind) */
const DWELLING_BT = /^(house|detached|semidetached_house|terrace|residential|bungalow|farm)$/;

/** `w` >= `d` (the footprint's long and short side). */
function classifyBuilding(b: OsmBuilding, w: number, d: number): BuildingKind {
  const area = w * d;
  const bt = b.bt ?? '';
  const use = b.use ?? '';
  const eave = b.l ? b.l[0] : 0;
  const flat = b.l ? b.l[2] === 0 : false;
  if ((CHURCH_BT.test(bt) || use === 'place_of_worship') && area >= 25) return 'church';
  if (GARAGE_BT.test(bt)) return 'garage';
  if (BLOK_BT.test(bt)) return 'blok';
  if (PUBLIC_BT.test(bt) || (PUBLIC_USE.test(use) && area >= 120)) return 'public';
  if (RETAIL_BT.test(bt) || (use.startsWith('shop:') && area >= 250)) return area < 40 ? 'garage' : 'retail';
  if (HALL_BT.test(bt)) return 'hall';
  if (BARN_BT.test(bt)) return 'house';
  const plainDwelling = !bt || DWELLING_BT.test(bt);
  if (plainDwelling) {
    // Four or more storeys: a block of flats, mapped or measured
    // (a blok is a slab: deeper footprints are halls, markets or schools)
    if (((b.lv ?? 0) >= 4 && d <= 24) || (eave >= 10 && area >= 150 && d <= 20)) return 'blok';
    if (!bt && area < 30) return 'garage';
    // Big and unnamed: a hall (workshop, warehouse, market, farm shed)
    if (!bt && area >= 420 && (flat || !b.l) && (d > 20 || eave < 9)) return 'hall';
  }
  return 'house';
}

// ---------------------------------------------------------------------------
// Road clearance of a real (unclamped) footprint
// ---------------------------------------------------------------------------

/** Gap (m) between segment (x1,z1)-(x2,z2) and the footprint rectangle; 0 when they touch. */
function footprintSegmentGap(
  cx: number,
  cz: number,
  w: number,
  d: number,
  rot: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number
): number {
  // World -> footprint frame (three rotation.y = rot: local x = (cos, -sin), local z = (sin, cos))
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const ax = (x1 - cx) * c - (z1 - cz) * s;
  const az = (x1 - cx) * s + (z1 - cz) * c;
  const bx = (x2 - cx) * c - (z2 - cz) * s;
  const bz = (x2 - cx) * s + (z2 - cz) * c;
  const hw = w / 2;
  const hd = d / 2;
  // Liang-Barsky: does the segment cross the rectangle?
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (clip(-dx, ax + hw) && clip(dx, hw - ax) && clip(-dz, az + hd) && clip(dz, hd - az)) return 0;
  const boxDist = (px: number, pz: number) => Math.hypot(Math.max(0, Math.abs(px) - hw), Math.max(0, Math.abs(pz) - hd));
  let gap = Math.min(boxDist(ax, az), boxDist(bx, bz));
  for (const [qx, qz] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
    gap = Math.min(gap, pointToSegmentDistance(qx, qz, ax, az, bx, bz));
  }
  return gap;
}

/** Largest footprint the village house kit was tuned for (the old size clamp): smaller ones keep its road rule. */
const HOUSE_MAX_W = 22;
const HOUSE_MAX_D = 18;
/** Room left between a large building and the asphalt edge (verge, pavement, parking). */
const LARGE_ROAD_GAP = 1.5;

/**
 * True where a footprint would stand on a road of `roads` or of any streamed chunk, loaded or
 * not (roadClearance.ts: basin roads, the Przegibek road, the railway).
 */
function footprintBlocksRoad(
  b: OsmBuilding,
  w: number,
  d: number,
  rot: number,
  roads: RoadSegment[],
  allChunks: boolean
): boolean {
  const small = Math.max(w, d) <= HOUSE_MAX_W && Math.min(w, d) <= HOUSE_MAX_D;
  // Houses: the rule they always had (centre distance against a footprint radius)
  const footRadius = Math.hypot(Math.min(w, HOUSE_MAX_W), Math.min(d, HOUSE_MAX_D)) * 0.42;
  const blocked = (x1: number, z1: number, x2: number, z2: number, half: number): boolean =>
    small
      ? pointToSegmentDistance(b.x, b.z, x1, z1, x2, z2) < half + footRadius + 1.2
      : footprintSegmentGap(b.x, b.z, w, d, rot, x1, z1, x2, z2) < half + LARGE_ROAD_GAP;
  for (const r of roads) {
    if (blocked(r.x1, r.z1, r.x2, r.z2, r.width / 2)) return true;
  }
  if (!allChunks) return false;
  let hit = false;
  forEachClearSegment(b.x, b.z, Math.hypot(w, d) * 0.5 + 20, (s) => {
    if (!hit && s.kind !== 'river' && blocked(s.x1, s.z1, s.x2, s.z2, s.half)) hit = true;
  });
  return hit;
}

interface PlaceHousesOptions {
  /** Houses within 18 m of these points are dropped (hand-built landmarks stand there) */
  heroExclusionPoints: Array<{ x: number; z: number }>;
  /**
   * Sign applied to the footprint rotation. Both OSM extracts fit `rot` as the direction of the
   * longest edge, local x → (cos rot, sin rot), which three's rotation.y reaches with −rot.
   */
  rotSign: 1 | -1;
  isLakeside: (b: OsmBuilding) => boolean;
  /** Also keep clear of every streamed chunk's roads (a chunk's houses vs its neighbours' streets) */
  clearAllChunkRoads: boolean;
}

/** Number of buildings placed per kind since load (debug / reports). */
export const BUILDING_KIND_COUNTS: Record<string, number> = {};

/** Classifies OSM footprints into building kinds and adds them to `group` as instanced meshes. */
function* placeHouseSteps(
  osmBuildings: OsmBuilding[],
  roads: RoadSegment[],
  group: THREE.Group,
  colliders: ColliderBox[],
  opts: PlaceHousesOptions
): Generator<void> {
  const kit = getHouseKit();
  const {
    kostkaMats,
    beskidzkiMats,
    cottageMats,
    kindMats,
    roofMats,
    beskidGableMat,
    cottageGableMat,
    plainGableMat,
    churchGableMat,
    flatRoofMat,
    parapetMat,
    chimneyMat,
    foundationMat,
    copperRoofMat,
    crossMat,
    boxGeo,
    gableRoofGeo,
    hipRoofGeo,
    gableEndsGeo,
    spireGeo,
  } = kit;

  // 3. Filter & classify the real OSM footprints
  const placed: PlacedBuilding[] = [];
  const attic = new AtticDetails();
  const gardens: { b: PlacedBuilding; doorX?: number }[] = [];

  // Pause even when a footprint is rejected. Keep one ordered list so material
  // batches and their instance indices are identical across frame boundaries.
  let checked = 0;
  for (const b of osmBuildings) {
    if (checked++ % 8 === 0) yield;
    if (isPointInLake(b.x, b.z)) continue;

    // Skip any OSM building within 18m of a hero landmark
    let nearHero = false;
    for (const hp of opts.heroExclusionPoints) {
      if (Math.hypot(b.x - hp.x, b.z - hp.z) < 18) {
        nearHero = true;
        break;
      }
    }
    if (nearHero) continue;
    if (CANOPY_BT.test(b.bt ?? '')) continue;

    // Real footprint, normalised so w >= d (ridge along the long axis unless LiDAR says otherwise)
    let w = b.w;
    let d = b.d;
    let rot = b.rot * opts.rotSign;
    // LiDAR ridge axis is given against the footprint's own w / d; follow the swap below
    let ridgeAcross = b.l ? b.l[3] === 1 : false;
    if (d > w) {
      const tmp = w;
      w = d;
      d = tmp;
      rot += Math.PI / 2;
      ridgeAcross = !ridgeAcross;
    }
    const area = w * d;
    const kind = classifyBuilding(b, w, d);
    // The house kit draws houses down to a small cottage; sheds and garages keep their real size
    if (kind === 'house') {
      w = Math.max(w, 5.5);
      d = Math.max(d, 5.0);
    }

    // A large footprint whose bounding box reaches a road (a cross-shaped church, an L-shaped
    // school, a road widened for drifting) shrinks about its centre until it clears, never below
    // the size it was always drawn at; a footprint that cannot clear even then is dropped as before.
    if (footprintBlocksRoad(b, w, d, rot, roads, opts.clearAllChunkRoads)) {
      const minS = Math.min(1, Math.max(HOUSE_MAX_W / w, HOUSE_MAX_D / d));
      let fitted = false;
      for (let i = 1; i <= 6 && minS < 1; i++) {
        const sc = 1 - ((1 - minS) * i) / 6;
        if (!footprintBlocksRoad(b, w * sc, d * sc, rot, roads, opts.clearAllChunkRoads)) {
          w *= sc;
          d *= sc;
          fitted = true;
          break;
        }
      }
      // Last resort: the old house-size clamp and its rule (what stood here before)
      if (!fitted && (w > HOUSE_MAX_W || d > HOUSE_MAX_D)) {
        const cw = Math.min(w, HOUSE_MAX_W);
        const cd = Math.min(d, HOUSE_MAX_D);
        if (!footprintBlocksRoad(b, cw, cd, rot, roads, opts.clearAllChunkRoads)) {
          w = cw;
          d = cd;
          fitted = true;
        }
      }
      if (!fitted) continue;
    }

    const r1 = hashCoords(b.x, b.z, 11);
    const r2 = hashCoords(b.x, b.z, 23);
    const r3 = hashCoords(b.x, b.z, 37);
    const r4 = hashCoords(b.x, b.z, 53);

    let archetype: HouseArchetype;
    if (BARN_BT.test(b.bt ?? '')) {
      archetype = 'cottage';
    } else if (opts.isLakeside(b)) {
      // Lakeside cottages near Jezioro Żywieckie
      archetype = r1 < 0.65 ? 'cottage' : 'beskidzki';
    } else {
      // Village mix of Kostka Polska & Dom Beskidzki
      archetype = r1 < 0.38 ? 'kostka' : 'beskidzki';
    }

    let wallH: number;
    let roofH: number;
    let variant: number;
    let roofColor: RoofColorKey;

    if (archetype === 'kostka') {
      wallH = 6.4 + r2 * 1.8;
      roofH = 0.45; // parapet height
      variant = Math.floor(r3 * kostkaMats.length);
      roofColor = 'graphite';
    } else if (archetype === 'beskidzki') {
      wallH = 4.6 + r2 * 1.6;
      roofH = 2.6 + r4 * 1.3;
      variant = Math.floor(r3 * beskidzkiMats.length);
      roofColor = r4 < 0.45 ? 'terracotta' : r4 < 0.78 ? 'brown' : 'graphite';
    } else {
      // Lakeside cottage (steeper A-frame / gabled silhouette)
      wallH = 3.0 + r2 * 0.9;
      roofH = 2.7 + r4 * 1.2;
      variant = Math.floor(r3 * cottageMats.length);
      roofColor = r4 < 0.6 ? 'graphite' : 'brown';
    }

    // Measured building (scripts/bake-lidar.mjs): real eave and ridge height, roof form and
    // colour replace the procedural guesses; facade style still comes from the archetype mix.
    let roofForm: 'gable' | 'hip' = 'gable';
    let roofTint: THREE.Color | null = null;
    let flat = archetype === 'kostka';
    if (b.l) {
      const [eaveH, measuredRoofH, form, , rgb] = b.l;
      if (form === 0) {
        if (kind === 'house') {
          archetype = 'kostka';
          variant = Math.floor(r3 * kostkaMats.length);
        }
        flat = true;
        wallH = eaveH;
        roofH = 0.45;
        roofColor = 'graphite';
        if (rgb >= 0) roofTint = roofTintFor(rgb, FLAT_ROOF_REF);
      } else {
        if (archetype === 'kostka') {
          archetype = 'beskidzki';
          variant = Math.floor(r3 * beskidzkiMats.length);
        }
        flat = false;
        roofForm = form === 2 ? 'hip' : 'gable';
        wallH = eaveH;
        roofH = measuredRoofH;
        if (rgb >= 0) {
          roofColor = classifyRoofColour(rgb);
          roofTint = roofTintFor(rgb, ROOF_REF[roofColor]);
        }
      }
    } else {
      ridgeAcross = false;
    }

    // The other kinds: their own height rules where LiDAR did not measure, flat unless measured pitched
    let towerW = 0;
    let towerTop = 0;
    if (kind !== 'house') {
      variant = Math.floor(r3 * kindMats[kind].length);
      const levels = b.lv ?? 0;
      if (!b.l) {
        flat = kind !== 'church';
        roofH = 0.45;
        roofColor = 'graphite';
        if (kind === 'blok') wallH = (levels || 4 + Math.floor(r2 * 2)) * 2.8 + 1.1;
        else if (kind === 'public') wallH = (levels || 2 + Math.floor(r2 * 2)) * 3.6 + 1.1;
        else if (kind === 'hall' || kind === 'retail') wallH = levels ? levels * 4 + 0.6 : 5.5 + r2 * 2.5;
        else if (kind === 'garage') wallH = 2.5 + r2 * 0.4;
        else wallH = clamp(0.6 * d, 6, 12);
      }
      if (kind === 'garage') wallH = clamp(wallH, 2.2, 4.5);
      if (kind === 'blok') wallH = Math.max(wallH, 7);
      if (kind === 'church') {
        // Always a pitched nave: LiDAR often reads a tall nave with a tower as "flat"
        flat = false;
        roofForm = 'gable';
        // The nave's ridge runs along it (the tower or turret stands on its axis)
        ridgeAcross = false;
        wallH = Math.max(wallH, 6);
        if (!b.l || b.l[2] === 0) {
          roofH = clamp(0.55 * d, 3, 9);
          if (!b.l) roofColor = r4 < 0.5 ? 'graphite' : 'brown';
          roofTint = null;
        }
        if (area >= 120) {
          towerW = clamp(d * 0.45, 3.5, 7);
          towerTop = clamp(wallH + roofH + 0.9 * d, 20, 45);
        } else {
          // Chapel: a small ridge turret (sygnaturka) instead of a tower
          towerW = 1.3;
          towerTop = wallH + roofH + 1.6;
        }
      }
    }
    // A hip ridge always runs along the long side
    if (roofForm === 'hip') ridgeAcross = false;
    if (flat) roofH = kind === 'garage' ? 0.25 : 0.45;
    BUILDING_KIND_COUNTS[kind] = (BUILDING_KIND_COUNTS[kind] ?? 0) + 1;

    const doorX = kind === 'house' && !BARN_BT.test(b.bt ?? '') ? houseDoorX(w, archetype) : undefined;
    // A footprint records an axis, not which face is the street entrance.
    // Turning it half a turn preserves the measured roof ridge and footprint.
    if (doorX !== undefined) {
      const fx = Math.sin(rot) * d / 2, fz = Math.cos(rot) * d / 2;
      const back = clearanceAt(b.x - fx, b.z - fz, 28);
      if (back.seg?.kind === 'road' && back.gap < 28) {
        const front = clearanceAt(b.x + fx, b.z + fz, 28);
        if (front.seg?.kind !== 'road' || back.gap + 1 < front.gap) rot += Math.PI;
      }
    }
    const terrain = sampleFootprintTerrain(b.x, b.z, w, d, rot);
    const y = Math.max(terrain.centerY, terrain.maxY - 0.25);
    const foundationBottomY = terrain.minY - 0.8;
    placed.push({
      x: b.x,
      y,
      foundationBottomY,
      z: b.z,
      w,
      d,
      wallH,
      roofH,
      rot,
      archetype,
      kind,
      flat,
      variant,
      roofColor,
      roofForm,
      ridgeAcross,
      roofTint,
      towerW,
      towerTop,
      towerSide: r2 < 0.5 ? -1 : 1,
      hasChimney: kind === 'house' && !BARN_BT.test(b.bt ?? '') && r2 > 0.2,
      // Near the ridge, wherever it runs
      chimneyOffsetX: ridgeAcross ? (r4 - 0.5) * w * 0.25 : (r3 - 0.5) * w * 0.45,
      chimneyOffsetZ: ridgeAcross ? (r3 - 0.5) * d * 0.45 : (r4 - 0.5) * d * 0.25,
    });

    let porchY: number | undefined;
    // Keep the hood clear of the eaves and any balcony on a crosswise gable.
    if (doorX !== undefined && w > 4 && wallH - (flat ? 0 : roofH * 0.20) > 3.55) {
      const base = archetype === 'kostka' ? 0.7 : archetype === 'beskidzki' ? 0.55 : 0.4;
      porchY = y + base + 2.46;
      attic.entrance(b.x, porchY, b.z, rot, doorX, d / 2);
    }
    if (doorX !== undefined && !flat && roofForm === 'gable' && wallH >= 2.8) {
      const house = placed[placed.length - 1];
      const cx = house.hasChimney ? house.chimneyOffsetX : Infinity;
      const cz = house.hasChimney ? house.chimneyOffsetZ : Infinity;
      house.balcony = attic.add(b.x, y + wallH, b.z, rot + (ridgeAcross ? Math.PI / 2 : 0),
        ridgeAcross ? d : w, ridgeAcross ? w : d, roofH, hashCoords(b.x, b.z, 67),
        ridgeAcross ? -cz : cx, ridgeAcross ? cx : cz);
    }
    if (doorX !== undefined || kind === 'blok') gardens.push({ b: placed[placed.length - 1], doorX });
    addRotatedCollider(colliders, b.x, b.z, w, d, rot, undefined, y + Math.max(wallH + roofH, towerTop), doorX, porchY);
  }

  yield;
  // 4. Build InstancedMeshes per archetype/variant for locked 60 FPS rendering

  const dummy = new THREE.Object3D();

  // Helper to create an InstancedMesh from a list of buildings and a transform callback;
  // `tintOf` gives a per-instance colour multiplier (measured roof colours)
  const buildInstanced = (
    items: PlacedBuilding[],
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    setTransform: (b: PlacedBuilding, obj: THREE.Object3D) => void,
    castShadow = true,
    tintOf?: (b: PlacedBuilding) => THREE.Color | null
  ): void => {
    if (items.length === 0) return;
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    const tinted = tintOf ? items.some((b) => tintOf(b) !== null) : false;
    for (let i = 0; i < items.length; i++) {
      setTransform(items[i], dummy);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (tinted) mesh.setColorAt(i, tintOf!(items[i]) ?? WHITE);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    enableInstanceRanges(mesh);
    group.add(mesh);
  };
  const roofTintOf = (b: PlacedBuilding) => b.roofTint;

  // 4a. Walls by archetype & variant
  const kostkaByVar: PlacedBuilding[][] = kostkaMats.map(() => []);
  const beskidzkiByVar: PlacedBuilding[][] = beskidzkiMats.map(() => []);
  const cottageByVar: PlacedBuilding[][] = cottageMats.map(() => []);
  const kindByVar = Object.fromEntries(
    (Object.keys(kindMats) as Array<keyof typeof kindMats>).map((k) => [k, kindMats[k].map((): PlacedBuilding[] => [])])
  ) as Record<keyof typeof kindMats, PlacedBuilding[][]>;

  const flatRoofs: PlacedBuilding[] = [];
  const beskidzkiGables: PlacedBuilding[] = [];
  const cottageGables: PlacedBuilding[] = [];
  const plainGables: PlacedBuilding[] = [];
  const churchGables: PlacedBuilding[] = [];
  const hallGablesByVar: PlacedBuilding[][] = kindMats.hall.map(() => []);
  const retailGablesByVar: PlacedBuilding[][] = kindMats.retail.map(() => []);
  const gableRoofsByColor: Record<RoofColorKey, PlacedBuilding[]> = {
    terracotta: [],
    brown: [],
    graphite: [],
  };
  const hipRoofsByColor: Record<RoofColorKey, PlacedBuilding[]> = {
    terracotta: [],
    brown: [],
    graphite: [],
  };
  const allChimneys: PlacedBuilding[] = [];
  const churches: PlacedBuilding[] = [];
  const roofHousings: Array<{ b: PlacedBuilding; lx: number }> = [];

  for (const b of placed) {
    if (b.kind === 'house') {
      if (b.archetype === 'kostka') kostkaByVar[b.variant].push(b);
      else if (b.archetype === 'beskidzki') beskidzkiByVar[b.variant].push(b);
      else cottageByVar[b.variant].push(b);
    } else {
      kindByVar[b.kind][b.variant].push(b);
    }
    if (b.flat) {
      flatRoofs.push(b);
    } else {
      if (b.roofForm === 'hip') {
        hipRoofsByColor[b.roofColor].push(b);
      } else {
        gableRoofsByColor[b.roofColor].push(b);
        if (b.kind === 'house') (b.archetype === 'cottage' ? cottageGables : beskidzkiGables).push(b);
        else if (b.kind === 'church') churchGables.push(b);
        else if (b.kind === 'hall') hallGablesByVar[b.variant].push(b);
        else if (b.kind === 'retail') retailGablesByVar[b.variant].push(b);
        else plainGables.push(b);
      }
    }
    if (b.hasChimney) allChimneys.push(b);
    if (b.kind === 'church') churches.push(b);
    // Stair and lift housings on a flat-roofed blok
    if (b.kind === 'blok' && b.flat && b.w >= 18) {
      const n = Math.max(1, Math.round(b.w / 22));
      for (let i = 0; i < n; i++) roofHousings.push({ b, lx: ((i + 0.5) / n - 0.5) * b.w });
    }
  }

  const placeWall = (b: PlacedBuilding, obj: THREE.Object3D) => {
    obj.position.set(b.x, b.y + b.wallH / 2, b.z);
    obj.rotation.set(0, b.rot, 0);
    obj.scale.set(b.w, b.wallH, b.d);
  };

  yield;
  kostkaByVar.forEach((list, v) => buildInstanced(list, boxGeo, kostkaMats[v], placeWall));
  beskidzkiByVar.forEach((list, v) => buildInstanced(list, boxGeo, beskidzkiMats[v], placeWall));
  cottageByVar.forEach((list, v) => buildInstanced(list, boxGeo, cottageMats[v], placeWall));
  (Object.keys(kindByVar) as Array<keyof typeof kindByVar>).forEach((k) =>
    kindByVar[k].forEach((list, v) => buildInstanced(list, boxGeo, kindMats[k][v], placeWall))
  );

  // Keep the taller garden borders in the existing soft planting draw.
  // Smaller cells cull more of the extra plants before the vertex shader.
  const cellSize = 180;
  const cells = new Map<string, { matrix: THREE.Matrix4; tint: THREE.Color }[]>();
  const leaves = [0x65923e, 0x467849, 0x8caa48, 0x516f30, 0x426848];
  const blossoms = [0xff3054, 0xffb439, 0xfff0cf, 0xc579fc, 0xff418a];

  // Front borders extend further from the walls than window beds. Reserve
  // nearby footprints and their entrances before laying out any garden.
  const lots = new Map<number, PlacedBuilding[]>();
  const lotKey = (x: number, z: number) => x * 65536 + z;
  for (let i = 0; i < placed.length; i++) {
    if (i % 80 === 0) yield;
    const b = placed[i];
    const radius = Math.hypot(b.w, b.d) / 2 + 3;
    for (let x = Math.floor((b.x - radius) / 24); x <= Math.floor((b.x + radius) / 24); x++) {
      for (let z = Math.floor((b.z - radius) / 24); z <= Math.floor((b.z + radius) / 24); z++) {
        const key = lotKey(x, z);
        let list = lots.get(key);
        if (!list) lots.set(key, list = []);
        list.push(b);
      }
    }
  }
  for (let i = 0; i < gardens.length; i++) {
    if (i % 5 === 0) yield;
    const { b, doorX } = gardens[i];
    const rand = createRng(hashCoords(b.x, b.z, 67) * 0xffffffff);
    const c = Math.cos(b.rot), s = Math.sin(b.rot);
    const green = new THREE.Color(leaves[Math.floor(rand() * leaves.length)]);
    const bloom = new THREE.Color(blossoms[Math.floor(rand() * blossoms.length)]).multiplyScalar(1.7);
    // Keep an opening along the same dogleg as the worn path from the door.
    const door = doorX ?? 0;
    const px = b.x + door * c + (b.d / 2 + 2) * s;
    const pz = b.z - door * s + (b.d / 2 + 2) * c;
    const { seg, gap } = clearanceAt(px, pz, 32);
    const street = seg?.kind === 'road' ? nearestPointOnSegment(px, pz, seg.x1, seg.z1, seg.x2, seg.z2) : null;
    const plant = (lx: number, lz: number, scale: number, height: number, tone: THREE.Color): void => {
      const x = b.x + lx * c + lz * s;
      const z = b.z - lx * s + lz * c;
      if (doorX !== undefined && street && lz > b.d / 2 &&
          pointToSegmentDistance(x, z, px, pz, street.x, street.z) < 0.85 + scale * 0.78) return;
      const neighbours = lots.get(lotKey(Math.floor(x / 24), Math.floor(z / 24)));
      if (neighbours) for (const other of neighbours) {
        if (b === other) continue;
        const dx = x - other.x, dz = z - other.z;
        const co = Math.cos(other.rot), so = Math.sin(other.rot);
        const across = dx * co - dz * so, along = dx * so + dz * co;
        if (Math.abs(across) < other.w / 2 + 1.3 && along > -other.d / 2 - 1.3 && along < other.d / 2 + 3) return;
      }
      // Use the full road/rail/river index even before adjacent chunks load.
      if (clearanceAt(x, z, 4).gap < 3.2 || isPointInLake(x, z) || isOnHalnyPier(x, z)) return;
      if (isInSchoolGround(x, z, 1) || isPointInFootballPitch(x, z, 1)) return;
      if (getTrailSurface(x, z) || getRaisedSurfaceLift(x, z) > 0) return;
      const h = getTerrainHeight(x, z);
      if (Math.abs(h - b.y) > 1.25 || getTerrainNormal(x, z).ny < 0.96) return;
      const key = Math.floor(x / cellSize) + ',' + Math.floor(z / cellSize);
      let cell = cells.get(key);
      if (!cell) cells.set(key, cell = []);
      dummy.position.set(x, h, z);
      dummy.rotation.set(0, b.rot + rand() * Math.PI, 0);
      dummy.scale.set(scale, height, scale);
      dummy.updateMatrix();
      cell.push({ matrix: dummy.matrix.clone(), tint: tone.clone().multiplyScalar(0.82 + rand() * 0.35) });
    };

    // The front door can be a whole half bay off centre. Keep the entrance
    // path open and use the strips under the windows on either side of it.
    // A block has multiple entrances so its garden goes behind it instead.
    if (doorX !== undefined) {
      for (const side of [-1, 1]) {
        const space = b.w / 2 - side * doorX;
        if (space < 2.45) continue;
        const start = doorX + side * 1.95;
        plant(start, b.d / 2 + 0.98, 1.17, 0.9 + rand() * 0.41, green);
        const count = space >= 3.9 ? 2 : 1;
        for (let j = 0; j < count; j++) {
          const offset = Math.min(space - 2.25, 0.36 + j * 1.06);
          plant(start + side * offset, b.d / 2 + 1.75 + rand() * 0.35, 0.88 + rand() * 0.28, 0.61 + rand() * 0.44, bloom);
        }
      }
    }

    // A broken border set out in front of the house. Leave both the
    // door axis and the turn towards the street clear. On a tight site
    // the clearance checks remove clumps individually, following bends.
    if (doorX !== undefined && street && gap > 4 && gap < 27) {
      const depth = Math.min(8.5, gap - 1.7);
      const tallSide = rand() < 0.5 ? 1 : -1;
      for (const flank of [-1, 1]) {
        const extent = b.w / 2 - flank * doorX;
        const n = Math.min(4, Math.floor(extent / 1.4));
        for (let j = 0; j < n; j++) {
          const distance = extent - 0.24 - 1.46 * j;
          if (distance < 2.05) break;
          const tall = flank === tallSide && j === 0;
          const lx = doorX + flank * distance;
          const lz = b.d / 2 + depth - j * 0.19 + rand() * 0.28;
          plant(lx, lz, 1.32 + rand() * 0.33, tall ? 1.92 : 1.06 + rand() * 0.5, j % 2 ? bloom : green);
          if (tall) plant(lx - flank * 0.48, lz + 0.83, 1.1, 0.77, bloom);
        }
      }
    }

    // Broken runs of shrubs wrap a rear corner. On narrower plots a short
    // side hedge leaves the back windows clear. Follow the actual slope.
    const side = rand() < 0.5 ? -1 : 1;
    const back = doorX === undefined || rand() < 0.62;
    const n = Math.min(5, Math.floor(back ? b.w : b.d) - 1);
    const tall = 1.15 + rand() * 0.64;
    for (let k = 0; k < n; k++) {
      const along = 0.68 + k * 1.05 + rand() * 0.16;
      const out = 1.26 + rand() * 0.33;
      const lx = side * (b.w / 2 + (back ? -along : out));
      const lz = -b.d / 2 + (back ? -out : along);
      plant(lx, lz, 1.21 + rand() * 0.32, tall * (0.72 + rand() * 0.49), k === 1 && doorX !== undefined ? bloom : green);
    }
  }
  for (const cell of cells.values()) {
    yield;
    const shrubs = new THREE.InstancedMesh(kit.gardenGeo, kit.gardenMat, cell.length);
    shrubs.receiveShadow = true;
    for (let i = 0; i < cell.length; i++) {
      shrubs.setMatrixAt(i, cell[i].matrix);
      shrubs.setColorAt(i, cell[i].tint);
    }
    shrubs.computeBoundingSphere();
    const bounds = shrubs.boundingSphere!;
    const lod = new THREE.LOD();
    lod.position.copy(bounds.center);
    shrubs.position.copy(bounds.center).negate();
    lod.addLevel(shrubs, 0);
    lod.addLevel(new THREE.Group(), gardenFade.end + bounds.radius);
    group.add(lod);
  }

  // 4b. Flat roofs (parapet rim + dark tar-paper membrane)
  yield;
  buildInstanced(flatRoofs, boxGeo, parapetMat, (b, obj) => {
    obj.position.set(b.x, b.y + b.wallH + b.roofH / 2 + 0.005, b.z);
    obj.rotation.set(0, b.rot, 0);
    obj.scale.set(b.w + 0.28, b.roofH + 0.01, b.d + 0.28);
  });
  buildInstanced(
    flatRoofs,
    boxGeo,
    flatRoofMat,
    (b, obj) => {
      obj.position.set(b.x, b.y + b.wallH + b.roofH + 0.04, b.z);
      obj.rotation.set(0, b.rot, 0);
      obj.scale.set(Math.max(1, b.w - 0.35), 0.08, Math.max(1, b.d - 0.35));
    },
    false,
    roofTintOf
  );

  // 4c. Pitched roofs: gable (dwuspadowy) and hip (kopertowy), by roof tile colour. The unit roof
  // geometries run their ridge along local X; a ridge across the short side turns the roof 90°.
  const placeGable = (b: PlacedBuilding, obj: THREE.Object3D) => {
    obj.position.set(b.x, b.y + b.wallH, b.z);
    if (b.ridgeAcross) {
      obj.rotation.set(0, b.rot + Math.PI / 2, 0);
      obj.scale.set(b.d, b.roofH, b.w);
    } else {
      obj.rotation.set(0, b.rot, 0);
      obj.scale.set(b.w, b.roofH, b.d);
    }
  };

  (Object.keys(gableRoofsByColor) as RoofColorKey[]).forEach((colorKey) => {
    buildInstanced(gableRoofsByColor[colorKey], gableRoofGeo, roofMats[colorKey], placeGable, true, roofTintOf);
    buildInstanced(hipRoofsByColor[colorKey], hipRoofGeo, roofMats[colorKey], placeGable, true, roofTintOf);
  });

  // 4d. Closed gable end triangles (szczyty), gable roofs only: wood-trimmed on houses, plain
  // render on bloks, schools and garages, white on churches, the hall's own cladding on halls
  // The gable shader reads the instance colour as a door/window flag.
  const windowOnly = new THREE.Color(0);
  const glazing = (b: PlacedBuilding) => b.balcony ? WHITE : windowOnly;
  buildInstanced(beskidzkiGables, gableEndsGeo, beskidGableMat, placeGable, false, glazing);
  buildInstanced(cottageGables, gableEndsGeo, cottageGableMat, placeGable, false, glazing);
  buildInstanced(plainGables, gableEndsGeo, plainGableMat, placeGable, false);
  buildInstanced(churchGables, gableEndsGeo, churchGableMat, placeGable, false);
  hallGablesByVar.forEach((list, v) => buildInstanced(list, gableEndsGeo, kindMats.hall[v], placeGable, false));
  retailGablesByVar.forEach((list, v) => buildInstanced(list, gableEndsGeo, kindMats.retail[v], placeGable, false));

  attic.build(group);

  // 4e. Chimneys across all house archetypes
  yield;
  buildInstanced(allChimneys, boxGeo, chimneyMat, (b, obj) => {
    const cos = Math.cos(b.rot);
    const sin = Math.sin(b.rot);
    const cx = b.x + b.chimneyOffsetX * cos + b.chimneyOffsetZ * sin;
    const cz = b.z - b.chimneyOffsetX * sin + b.chimneyOffsetZ * cos;
    const topY = b.flat ? b.y + b.wallH + 1.1 : b.y + b.wallH + b.roofH * 0.78 + 0.65;
    obj.position.set(cx, topY, cz);
    obj.rotation.set(0, b.rot, 0);
    obj.scale.set(0.68, 1.45, 0.68);
  });

  // 4f. Coursed-stone foundations (podmurówka) anchored below the lowest hillside corner
  buildInstanced(placed, boxGeo, foundationMat, (b, obj) => {
    const topY = b.y + 0.12;
    const foundH = Math.max(0.5, topY - b.foundationBottomY);
    obj.position.set(b.x, topY - foundH / 2, b.z);
    obj.rotation.set(0, b.rot, 0);
    obj.scale.set(b.w + 0.12, foundH, b.d + 0.12);
  });

  // 4g. Blok roofs: stair and lift housings
  if (roofHousings.length) {
    const mesh = new THREE.InstancedMesh(boxGeo, parapetMat, roofHousings.length);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    roofHousings.forEach(({ b, lx }, i) => {
      const hd = Math.min(4.5, b.d * 0.35);
      dummy.position.set(b.x + lx * Math.cos(b.rot), b.y + b.wallH + b.roofH + 1.2, b.z - lx * Math.sin(b.rot));
      dummy.rotation.set(0, b.rot, 0);
      dummy.scale.set(3.0, 2.4, hd);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
  }

  // 4h. Church towers (or a chapel's ridge turret), their spires and crosses. The tower stands
  // in one end of the nave and juts 0.35 m out of it (its door is drawn on the outer face).
  const towerX = (b: PlacedBuilding) => b.towerSide * (b.w / 2 - b.towerW / 2 + (b.towerW > 2 ? 0.35 : -0.6));
  const atLocal = (b: PlacedBuilding, lx: number, y: number, obj: THREE.Object3D) => {
    obj.position.set(b.x + lx * Math.cos(b.rot), y, b.z - lx * Math.sin(b.rot));
    obj.rotation.set(0, b.rot, 0);
  };
  const towers = churches.filter((b) => b.towerW > 2);
  const turrets = churches.filter((b) => b.towerW <= 2);
  buildInstanced(towers, boxGeo, kindMats.church[0], (b, obj) => {
    const bottom = b.foundationBottomY + 0.3;
    atLocal(b, towerX(b), (bottom + b.y + b.towerTop) / 2, obj);
    obj.scale.set(b.towerW, b.y + b.towerTop - bottom, b.towerW);
  });
  buildInstanced(turrets, boxGeo, churchGableMat, (b, obj) => {
    const base = b.y + b.wallH + b.roofH * 0.6;
    atLocal(b, towerX(b), (base + b.towerTop + b.y) / 2, obj);
    obj.scale.set(b.towerW, b.y + b.towerTop - base, b.towerW);
  });
  const spireH = (b: PlacedBuilding) => (b.towerW > 2 ? b.towerW * 1.6 : 1.6);
  const placeSpire = (b: PlacedBuilding, obj: THREE.Object3D) => {
    atLocal(b, towerX(b), b.y + b.towerTop, obj);
    obj.scale.set(b.towerW + 0.3, spireH(b), b.towerW + 0.3);
  };
  const copperSpires = churches.filter((b) => hashCoords(b.x, b.z, 71) < 0.55);
  const slateSpires = churches.filter((b) => hashCoords(b.x, b.z, 71) >= 0.55);
  buildInstanced(copperSpires, spireGeo, copperRoofMat, placeSpire);
  buildInstanced(slateSpires, spireGeo, roofMats.graphite, placeSpire);
  const crossParts: Array<{ b: PlacedBuilding; vertical: boolean }> = [];
  for (const b of churches) crossParts.push({ b, vertical: true }, { b, vertical: false });
  if (crossParts.length) {
    const mesh = new THREE.InstancedMesh(boxGeo, crossMat, crossParts.length);
    mesh.castShadow = true;
    crossParts.forEach(({ b, vertical }, i) => {
      const top = b.y + b.towerTop + spireH(b);
      const s = b.towerW > 2 ? 1 : 0.6;
      atLocal(b, towerX(b), vertical ? top + 1.0 * s : top + 1.35 * s, dummy);
      dummy.scale.set(vertical ? 0.16 * s : 1.0 * s, vertical ? 2.0 * s : 0.16 * s, 0.16 * s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
  }
}

/**
 * Houses for a streamed lake-basin chunk, built from the same kit as the village so they get the
 * same facades, tiled gable roofs, chimneys and night-lit windows. Footprints keep clear of this
 * chunk's `roads` and of every other chunk's roads too (roadClearance.ts), loaded or not.
 */
export function* buildStreamedHouses(
  osmBuildings: OsmBuilding[],
  roads: RoadSegment[]
): Generator<void, { group: THREE.Group; colliders: ColliderBox[] }> {
  const group = new THREE.Group();
  const colliders: ColliderBox[] = [];
  yield* placeHouseSteps(osmBuildings, roads, group, colliders, {
    heroExclusionPoints: [],
    rotSign: -1,
    isLakeside: (b) => signedLakeDistance(b.x, b.z) > -220,
    clearAllChunkRoads: true,
  });
  return { group, colliders };
}

/**
 * One tiny instance of every kit material that the village itself did not use, under the
 * ground at the origin: the start-up shader prewarm (compileAsync over the scene) then compiles
 * the blok, hall, church... programs before play, so the first streamed chunk that has one does
 * not freeze a frame compiling it.
 */
function buildKitWarmers(group: THREE.Group): void {
  const kit = getHouseKit();
  const used = new Set<THREE.Material>();
  group.traverse((o) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) used.add((o as THREE.InstancedMesh).material as THREE.Material);
  });
  const all: Array<[THREE.BufferGeometry, THREE.Material, boolean]> = [];
  for (const list of Object.values(kit.kindMats)) for (const m of list) all.push([kit.boxGeo, m, false]);
  for (const m of [...kit.kostkaMats, ...kit.beskidzkiMats, ...kit.cottageMats]) all.push([kit.boxGeo, m, false]);
  for (const m of Object.values(kit.roofMats)) all.push([kit.gableRoofGeo, m, true]);
  all.push(
    [kit.gardenGeo, kit.gardenMat, true],
    [kit.gableEndsGeo, kit.plainGableMat, false],
    [kit.gableEndsGeo, kit.churchGableMat, false],
    [kit.spireGeo, kit.copperRoofMat, false],
    [kit.boxGeo, kit.crossMat, false],
    [kit.boxGeo, kit.flatRoofMat, true]
  );
  const m4 = new THREE.Matrix4().compose(
    new THREE.Vector3(0, -60, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(0.01, 0.01, 0.01)
  );
  for (const [geo, mat, tinted] of all) {
    if (used.has(mat)) continue;
    const mesh = new THREE.InstancedMesh(geo, mat, 1);
    mesh.setMatrixAt(0, m4);
    if (tinted) mesh.setColorAt(0, WHITE);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = 'kit-shader-warmer';
    // Drawn by the prewarm and the warm-up frames only
    let frames = 0;
    mesh.onAfterRender = () => {
      if (++frames > 3) mesh.visible = false;
    };
    group.add(mesh);
  }
}


export function buildZarzeczeBuildings(
  osmBuildings: OsmBuilding[],
  roads: RoadSegment[],
  landmarks: Landmark[]
): BuildingBuildResult {
  const group = new THREE.Group();
  group.name = 'ZarzeczeBuildings';
  const colliders: ColliderBox[] = [];
  const windowMaterials: THREE.MeshStandardMaterial[] = [];

  // 1. Shared materials. Facades, roofs, gables and chimneys are drawn analytically in the
  //    shader from each building's real size (see ProceduralSurfaces.ts), not from bitmaps.
  const stainedGlassTex = createStainedGlassTexture();
  const garageDoorTex = createGarageDoorTexture();

  const lit = <T extends THREE.MeshStandardMaterial>(mat: T): T => {
    windowMaterials.push(mat);
    return mat;
  };

  const kit = getHouseKit();
  windowMaterials.push(...kit.windowMaterials);

  // 2. Build Detailed Hero Landmarks at real OSM coordinates (with road clearance)
  const heroExclusionPoints: Array<{ x: number; z: number }> = [];

  const findLandmark = (id: string, keyword: string): Landmark | undefined =>
    landmarks.find((lm) => lm.id === id) ??
    landmarks.find((lm) => lm.name.toLowerCase().includes(keyword.toLowerCase()));

  const churchLm = findLandmark('way-91377550', 'kościół');
  if (churchLm) {
    const pos = ensureHeroRoadClearance(churchLm.x, churchLm.z, 11.5, roads);
    group.add(
      buildChurchHero(pos.x, pos.z, pos.faceAngle, stainedGlassTex, windowMaterials, colliders)
    );
    heroExclusionPoints.push({ x: churchLm.x, z: churchLm.z }, { x: pos.x, z: pos.z });
  }

  const ospLm = findLandmark('way-198736242', 'straż');
  if (ospLm) {
    const pos = ensureHeroRoadClearance(ospLm.x, ospLm.z, 9.2, roads);
    group.add(
      buildOspHero(
        pos.x,
        pos.z,
        pos.faceAngle,
        garageDoorTex,
        windowMaterials,
        colliders
      )
    );
    heroExclusionPoints.push({ x: ospLm.x, z: ospLm.z }, { x: pos.x, z: pos.z });
  }

  const dinoLm = findLandmark('way-1285863579', 't-rex');
  if (dinoLm) {
    const pos = ensureHeroRoadClearance(dinoLm.x, dinoLm.z, 11.2, roads);
    group.add(buildDinoHero(pos.x, pos.z, pos.faceAngle, windowMaterials, colliders));
    heroExclusionPoints.push({ x: dinoLm.x, z: dinoLm.z }, { x: pos.x, z: pos.z });
  }

  const miniMarketLm = findLandmark('node-10101447332', 'mini market');
  if (miniMarketLm) {
    const pos = ensureHeroRoadClearance(miniMarketLm.x, miniMarketLm.z, 6.2, roads);
    group.add(
      buildMiniMarketHero(
        pos.x,
        pos.z,
        pos.faceAngle,
        windowMaterials,
        colliders
      )
    );
    heroExclusionPoints.push({ x: miniMarketLm.x, z: miniMarketLm.z }, { x: pos.x, z: pos.z });
  }

  const halnyLm = findLandmark(VENUES.marina.id, VENUES.marina.short);
  if (halnyLm) {
    const pos = ensureHeroRoadClearance(halnyLm.x, halnyLm.z, 7.6, roads);
    // Face lakeside (+X) or toward pier
    group.add(
      buildHalnyClubHero(
        pos.x,
        pos.z,
        Math.PI / 2,
        windowMaterials,
        colliders
      )
    );
    heroExclusionPoints.push({ x: halnyLm.x, z: halnyLm.z }, { x: pos.x, z: pos.z });
  }

  // 3-4. The ~587 real OSM houses, instanced per archetype
  const houses = placeHouseSteps(osmBuildings, roads, group, colliders, {
    heroExclusionPoints,
    rotSign: -1, // same frame as the basin footprints: local x along (cos rot, sin rot), checked against LiDAR
    isLakeside: (b) => b.x > 280,
    clearAllChunkRoads: false,
  });
  // The starting village must be complete before play.
  for (const _ of houses) { /* drain during loading */ }
  buildKitWarmers(group);

  return { group, colliders, windowMaterials };
}
