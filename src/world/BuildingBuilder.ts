import { buildingRoads, clearHouseRoads, roadsClear } from './BuildingRoadClearance';
import { rotatedBox } from './CollisionGeometry';
import * as THREE from 'three';
import {
  ColliderBox,
  Landmark,
  OsmBuilding,
  RoadSegment,
  getTerrainHeight,
  isPointInLake,
  signedLakeDistance,
  pointToSegmentDistance,
} from './mapData';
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
  sourceId: string;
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
  variant: number;
  roofColor: RoofColorKey;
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
  label?: string
): void {
  const collider = rotatedBox(cx, cz, w, d, rot, label ? `landmark:${label}` : undefined);
  collider.label = label;
  colliders.push(collider);
}

/**
 * Match a rotated solid's actual footprint without blocking the empty corners of
 * its enclosing AABB. The shared movers consume AABBs, so cover the footprint in
 * narrow world-X slices instead. Use only for plaza landmarks: ordinary houses
 * keep their existing inexpensive bounds.
 */
function addMeshFootprintColliders(colliders: ColliderBox[], mesh: THREE.Mesh, label: string): void {
  mesh.updateWorldMatrix(true, false);
  mesh.geometry.computeBoundingBox();
  const { min, max } = mesh.geometry.boundingBox!;
  const corners = [[min.x, min.z], [max.x, min.z], [max.x, max.z], [min.x, max.z]];
  const vertex = new THREE.Vector3();
  const polygon = corners.map(([x, z]) => {
    vertex.set(x, min.y, z).applyMatrix4(mesh.matrixWorld);
    return { x: vertex.x, z: vertex.z };
  });
  const minX = Math.min(...polygon.map((p) => p.x));
  const maxX = Math.max(...polygon.map((p) => p.x));
  const clip = (points: typeof polygon, bound: number, keepRight: boolean): typeof polygon => {
    const result: typeof polygon = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      const aInside = keepRight ? a.x >= bound : a.x <= bound;
      const bInside = keepRight ? b.x >= bound : b.x <= bound;
      if (aInside) result.push(a);
      if (aInside !== bInside) {
        const t = (bound - a.x) / (b.x - a.x);
        result.push({ x: bound, z: a.z + t * (b.z - a.z) });
      }
    }
    return result;
  };
  // At the plaza's ~35-degree building angles this bounds the stair-step excess
  // to <0.6 m, rather than the old envelope's 6–9 m invisible wedges.
  const slices = Math.max(1, Math.ceil((maxX - minX) / 0.4));
  for (let i = 0; i < slices; i++) {
    const left = minX + (maxX - minX) * i / slices;
    const right = minX + (maxX - minX) * (i + 1) / slices;
    const slice = clip(clip(polygon, left, true), right, false);
    if (slice.length < 3) continue;
    colliders.push({
      minX: left, maxX: right,
      minZ: Math.min(...slice.map((p) => p.z)),
      maxZ: Math.max(...slice.map((p) => p.z)),
      label,
    });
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
  ctx.fillText(mainText, 256, subText ? 52 : 66);

  if (subText) {
    ctx.font = '700 24px Arial, sans-serif';
    ctx.fillText(subText, 256, 94);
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

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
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

  addRotatedCollider(colliders, x, z, 15.2, 21.5, faceAngle, 'Kościół pw. Wszystkich Świętych');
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

  addMeshFootprintColliders(colliders, plinth, 'OSP Zarzecze');
  addMeshFootprintColliders(colliders, tower, 'OSP Zarzecze');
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

  addMeshFootprintColliders(colliders, plinth, 'T-REX');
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

  addRotatedCollider(colliders, x, z, w + 0.6, d + 0.8, faceAngle, 'Mini Market');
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

  // "KŻ HALNY • ZARZECZE" nautical signboard
  const signTex = createSignTexture('#0c4a6e', '#ffffff', 'KŻ HALNY • ZARZECZE', 'KLUB ŻEGLARSKI • JEZIORO ŻYWIECKIE', '#38bdf8');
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

  addRotatedCollider(colliders, x, z, w + 1.4, d + 3.0, faceAngle, 'Klub Żeglarski Halny');
  return g;
}

// ---------------------------------------------------------------------------
// Main Exported Builder
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Shared house kit: one set of facade / roof materials and geometries for every ordinary house,
// in the village and in the streamed lake-basin chunks alike
// ---------------------------------------------------------------------------

interface HouseKit {
  kostkaMats: THREE.MeshStandardMaterial[];
  beskidzkiMats: THREE.MeshStandardMaterial[];
  cottageMats: THREE.MeshStandardMaterial[];
  roofMats: Record<RoofColorKey, THREE.MeshStandardMaterial>;
  beskidGableMat: THREE.MeshStandardMaterial;
  cottageGableMat: THREE.MeshStandardMaterial;
  flatRoofMat: THREE.MeshStandardMaterial;
  parapetMat: THREE.MeshStandardMaterial;
  chimneyMat: THREE.MeshStandardMaterial;
  foundationMat: THREE.MeshStandardMaterial;
  /** Materials whose windows light up at night */
  windowMaterials: THREE.MeshStandardMaterial[];
  boxGeo: THREE.BufferGeometry;
  gableRoofGeo: THREE.BufferGeometry;
  gableEndsGeo: THREE.BufferGeometry;
}

let houseKit: HouseKit | null = null;

function getHouseKit(): HouseKit {
  if (houseKit) return houseKit;
  const windowMaterials: THREE.MeshStandardMaterial[] = [];
  const lit = <T extends THREE.MeshStandardMaterial>(mat: T): T => {
    windowMaterials.push(mat);
    return mat;
  };

  const kostkaMats = ['#d4cdc1', '#e2d4b7', '#cbd0c8'].map((wall) =>
    lit(createFacadeMaterial({ arch: 'kostka', wall }))
  );
  const beskidzkiShutters = ['#5c3b24', '#385441', '#4a3525'];
  const beskidzkiMats = ['#efe6d5', '#f1e1b5', '#ebe8e1'].map((wall, v) =>
    lit(createFacadeMaterial({ arch: 'beskidzki', wall, accent: beskidzkiShutters[v], shutters: v !== 2 }))
  );
  const cottageMats = ['#b07a44', '#885a34'].map((wall) =>
    lit(createFacadeMaterial({ arch: 'cottage', wall, trim: '#8a5a36', accent: '#3d5a45', shutters: true }))
  );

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
  const chimneyMat = createBrickMaterial();
  const foundationMat = createFoundationMaterial();

  houseKit = {
    kostkaMats,
    beskidzkiMats,
    cottageMats,
    roofMats,
    beskidGableMat,
    cottageGableMat,
    flatRoofMat,
    parapetMat,
    chimneyMat,
    foundationMat,
    windowMaterials,
    boxGeo: new THREE.BoxGeometry(1, 1, 1),
    gableRoofGeo: createGableRoofGeometry(),
    gableEndsGeo: createGableEndsGeometry(),
  };
  // Shared by every chunk: WorldStreamer must not dispose these when a chunk unloads
  for (const geo of [houseKit.boxGeo, houseKit.gableRoofGeo, houseKit.gableEndsGeo]) {
    geo.userData.shared = true;
  }
  return houseKit;
}

interface PlaceHousesOptions {
  /** Houses within 18 m of these points are dropped (hand-built landmarks stand there) */
  heroExclusionPoints: Array<{ x: number; z: number }>;
  /** OSM atan2(dz, dx) is the negative of THREE yaw in XZ. */
  rotSign: 1 | -1;
  isLakeside: (b: OsmBuilding) => boolean;
}

/** Classifies OSM footprints into house archetypes and adds them to `group` as instanced meshes. */
function placeHouses(
  osmBuildings: OsmBuilding[],
  roads: RoadSegment[],
  group: THREE.Group,
  colliders: ColliderBox[],
  opts: PlaceHousesOptions
): void {
  const {
    kostkaMats,
    beskidzkiMats,
    cottageMats,
    roofMats,
    beskidGableMat,
    cottageGableMat,
    flatRoofMat,
    parapetMat,
    chimneyMat,
    foundationMat,
    boxGeo,
    gableRoofGeo,
    gableEndsGeo,
  } = getHouseKit();

  // 3. Filter & classify the ~587 real OSM buildings
  const placed: PlacedBuilding[] = [];

  for (const input of osmBuildings) {
    let b = input;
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

    // Strict road clearance check against ALL road segments
    const footRadius = Math.hypot(b.w, b.d) * 0.42;
    let touchesRoad = false;
    for (const r of roads) {
      const dist = pointToSegmentDistance(b.x, b.z, r.x1, r.z1, r.x2, r.z2);
      if (dist < r.width / 2 + footRadius + 1.2) {
        touchesRoad = true;
        break;
      }
    }
    if (touchesRoad) continue;

    // Normalize orientation so w >= d (ridge always runs along the long axis)
    let w = clamp(b.w, 5.5, 22);
    let d = clamp(b.d, 5.0, 18);
    let rot = b.rot * opts.rotSign;
    if (d > w) {
      const tmp = w;
      w = d;
      d = tmp;
      rot += Math.PI / 2;
    }

    const sourceId = `house:${input.x},${input.z}`;
    const roadList = buildingRoads(b.x, b.z, roads);
    const site = clearHouseRoads(b.x, b.z, w, d, rot, roadList);
    let finalSite: { x: number; z: number } | null = site;
    if (isPointInLake(site.x, site.z)) {
      // A relocation must never drop a house into the lake. Walk back toward the
      // input spot to the furthest position that is both dry and road-clear.
      finalSite = null;
      for (let t = 0.9; t >= 0; t -= 0.05) {
        const x = input.x + (site.x - input.x) * t;
        const z = input.z + (site.z - input.z) * t;
        if (!isPointInLake(x, z) && roadsClear(x, z, w, d, rot, roadList)) {
          finalSite = { x, z };
          break;
        }
      }
      // No dry road-clear position on the line: keep the original rejection policy.
      if (!finalSite) continue;
    }
    b = { ...b, ...finalSite };

    const r1 = hashCoords(b.x, b.z, 11);
    const r2 = hashCoords(b.x, b.z, 23);
    const r3 = hashCoords(b.x, b.z, 37);
    const r4 = hashCoords(b.x, b.z, 53);

    let archetype: HouseArchetype;
    if (opts.isLakeside(b)) {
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

    const terrain = sampleFootprintTerrain(b.x, b.z, w, d, rot);
    const y = Math.max(terrain.centerY, terrain.maxY - 0.25);
    const foundationBottomY = terrain.minY - 0.8;
    placed.push({
      sourceId,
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
      variant,
      roofColor,
      hasChimney: r2 > 0.2,
      chimneyOffsetX: (r3 - 0.5) * w * 0.45,
      chimneyOffsetZ: (r4 - 0.5) * d * 0.25,
    });

    const collider = rotatedBox(b.x, b.z, w + 0.12, d + 0.12, rot, sourceId);
    collider.minY = foundationBottomY;
    collider.maxY = y + wallH;
    colliders.push(collider);
  }

  // 4. Build InstancedMeshes per archetype/variant for locked 60 FPS rendering

  const dummy = new THREE.Object3D();

  // Helper to create an InstancedMesh from a list of buildings and a transform callback
  const buildInstanced = (
    items: PlacedBuilding[],
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    setTransform: (b: PlacedBuilding, obj: THREE.Object3D) => void,
    castShadow = true
  ): void => {
    if (items.length === 0) return;
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    if (setTransform === placeWall) mesh.userData.collisionRole = "wall";
    for (let i = 0; i < items.length; i++) {
      setTransform(items[i], dummy);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.userData.sourceIds = items.map(b => b.sourceId);
    group.add(mesh);
  };

  // 4a. Walls by archetype & variant
  const kostkaByVar: PlacedBuilding[][] = [[], [], []];
  const beskidzkiByVar: PlacedBuilding[][] = [[], [], []];
  const cottageByVar: PlacedBuilding[][] = [[], []];

  const allKostka: PlacedBuilding[] = [];
  const allBeskidzki: PlacedBuilding[] = [];
  const allCottages: PlacedBuilding[] = [];
  const gableRoofsByColor: Record<RoofColorKey, PlacedBuilding[]> = {
    terracotta: [],
    brown: [],
    graphite: [],
  };
  const allChimneys: PlacedBuilding[] = [];

  for (const b of placed) {
    if (b.archetype === 'kostka') {
      kostkaByVar[b.variant].push(b);
      allKostka.push(b);
    } else if (b.archetype === 'beskidzki') {
      beskidzkiByVar[b.variant].push(b);
      allBeskidzki.push(b);
      gableRoofsByColor[b.roofColor].push(b);
    } else {
      cottageByVar[b.variant].push(b);
      allCottages.push(b);
      gableRoofsByColor[b.roofColor].push(b);
    }
    if (b.hasChimney) {
      allChimneys.push(b);
    }
  }

  const placeWall = (b: PlacedBuilding, obj: THREE.Object3D) => {
    obj.position.set(b.x, b.y + b.wallH / 2, b.z);
    obj.rotation.set(0, b.rot, 0);
    obj.scale.set(b.w, b.wallH, b.d);
  };

  kostkaByVar.forEach((list, v) => buildInstanced(list, boxGeo, kostkaMats[v], placeWall));
  beskidzkiByVar.forEach((list, v) => buildInstanced(list, boxGeo, beskidzkiMats[v], placeWall));
  cottageByVar.forEach((list, v) => buildInstanced(list, boxGeo, cottageMats[v], placeWall));

  // 4b. Kostka flat roofs (parapet rim + dark tar-paper membrane)
  buildInstanced(allKostka, boxGeo, parapetMat, (b, obj) => {
    obj.position.set(b.x, b.y + b.wallH + 0.24, b.z);
    obj.rotation.set(0, b.rot, 0);
    obj.scale.set(b.w + 0.28, 0.48, b.d + 0.28);
  });
  buildInstanced(
    allKostka,
    boxGeo,
    flatRoofMat,
    (b, obj) => {
      obj.position.set(b.x, b.y + b.wallH + 0.49, b.z);
      obj.rotation.set(0, b.rot, 0);
      obj.scale.set(Math.max(1, b.w - 0.35), 0.08, Math.max(1, b.d - 0.35));
    },
    false
  );

  // 4c. Proper pitched gable roofs (dwuspadowy) by ceramic roof tile color
  const placeGable = (b: PlacedBuilding, obj: THREE.Object3D) => {
    obj.position.set(b.x, b.y + b.wallH, b.z);
    obj.rotation.set(0, b.rot, 0);
    obj.scale.set(b.w, b.roofH, b.d);
  };

  (Object.keys(gableRoofsByColor) as RoofColorKey[]).forEach((colorKey) => {
    buildInstanced(gableRoofsByColor[colorKey], gableRoofGeo, roofMats[colorKey], placeGable);
  });

  // 4d. Closed wood-trimmed gable end triangles (szczyty)
  buildInstanced(allBeskidzki, gableEndsGeo, beskidGableMat, placeGable, false);
  buildInstanced(allCottages, gableEndsGeo, cottageGableMat, placeGable, false);

  // 4e. Chimneys across all house archetypes
  buildInstanced(allChimneys, boxGeo, chimneyMat, (b, obj) => {
    const cos = Math.cos(b.rot);
    const sin = Math.sin(b.rot);
    const cx = b.x + b.chimneyOffsetX * cos + b.chimneyOffsetZ * sin;
    const cz = b.z - b.chimneyOffsetX * sin + b.chimneyOffsetZ * cos;
    const topY =
      b.archetype === 'kostka'
        ? b.y + b.wallH + 1.1
        : b.y + b.wallH + b.roofH * 0.78 + 0.65;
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
}

/**
 * Houses for a streamed lake-basin chunk, built from the same kit as the village so they get the
 * same facades, tiled gable roofs, chimneys and night-lit windows.
 */
export function buildStreamedHouses(
  osmBuildings: OsmBuilding[],
  roads: RoadSegment[]
): { group: THREE.Group; colliders: ColliderBox[] } {
  const group = new THREE.Group();
  const colliders: ColliderBox[] = [];
  placeHouses(osmBuildings, roads, group, colliders, {
    heroExclusionPoints: [],
    rotSign: -1,
    isLakeside: (b) => signedLakeDistance(b.x, b.z) > -220,
  });
  return { group, colliders };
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

  const halnyLm = findLandmark('way-1165572779', 'halny');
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
  placeHouses(osmBuildings, roads, group, colliders, {
    heroExclusionPoints,
    rotSign: -1,
    isLakeside: (b) => b.x > 280,
  });

  return { group, colliders, windowMaterials };
}
