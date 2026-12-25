import { dustWithSnow } from './SnowCover';
import { leafSprays, mapTreePart, treeAtlas } from './treeAtlas';
import { softenCrown, SOLID_UV } from './Foliage';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Low-poly tree species of the Żywiec Basin. Each species is a couple of pre-merged
 * trunk + crown geometries with baked vertex colours, drawn as one InstancedMesh per
 * variant; per-tree variety comes from rotation, non-uniform scale, lean and a colour tint.
 */
export type TreeSpecies =
  | 'spruce' // świerk: tall layered cone, the Beskid classic
  | 'pine' // sosna: bare orange trunk, flat crown high up
  | 'birch' // brzoza: white trunk, airy light crown
  | 'oak' // dąb: thick trunk, broad lumpy crown
  | 'lime' // lipa / klon: round full crown
  | 'poplar' // topola: tall column
  | 'willow' // wierzba: wide drooping crown, by the water
  | 'apple'; // jabłoń: small garden tree with fruit

export interface TreeInstance {
  x: number;
  y: number;
  z: number;
  species: TreeSpecies;
  /** Measured top height (m above ground) from LiDAR; absent: random size within the species range */
  h?: number;
  /** Measured crown radius (m) from LiDAR */
  crown?: number;
}

export interface TreeSite {
  conifer: boolean;
  nearWater: boolean;
  nearBuilding: boolean;
  /** Measured top height (m), when known: a 15 m crown by a house is not a fruit tree */
  height?: number;
}

/** Tallest a garden fruit tree (the apple model) is allowed to be; taller garden trees are limes or birches. */
const FRUIT_TREE_MAX_H = 9;

// ---------------------------------------------------------------------------
// Deterministic noise
// ---------------------------------------------------------------------------

function hash(a: number, b: number, c = 0): number {
  const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth 2D value noise, 0..1. Trees of a kind grow in stands rather than salt-and-pepper. */
function standNoise(x: number, z: number, cell: number, seed: number): number {
  const fx = x / cell;
  const fz = z / cell;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = hash(ix, iz, seed);
  const b = hash(ix + 1, iz, seed);
  const c = hash(ix, iz + 1, seed);
  const d = hash(ix + 1, iz + 1, seed);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** Picks what grows at a spot from what is around it. */
export function pickTreeSpecies(x: number, z: number, site: TreeSite): TreeSpecies {
  const r = hash(x, z, 1);
  if (site.conifer) {
    // Pine stands on some slopes, spruce everywhere else
    return standNoise(x, z, 110, 3) + (r - 0.5) * 0.3 < 0.36 ? 'pine' : 'spruce';
  }
  if (site.nearWater) {
    return r < 0.6 ? 'willow' : r < 0.85 ? 'lime' : 'birch';
  }
  if (site.nearBuilding) {
    const fruit = site.height === undefined || site.height <= FRUIT_TREE_MAX_H;
    if (r < 0.55) return fruit ? 'apple' : r < 0.35 ? 'lime' : 'birch';
    return r < 0.75 ? 'lime' : r < 0.9 ? 'birch' : 'spruce';
  }
  const stand = standNoise(x, z, 85, 7) + (r - 0.5) * 0.35;
  if (stand < 0.3) return 'birch';
  if (stand < 0.56) return 'oak';
  if (stand < 0.84) return 'lime';
  return hash(x, z, 2) < 0.5 ? 'poplar' : 'spruce';
}

// ---------------------------------------------------------------------------
// Geometry parts
// ---------------------------------------------------------------------------

const tmpColor = new THREE.Color();

type ColorFn = (out: THREE.Color, x: number, y: number, z: number, face: number) => void;

/** Converts to un-indexed triangles and bakes a colour per vertex. */
function finish(geo: THREE.BufferGeometry, colorFn: ColorFn, solid = false): THREE.BufferGeometry {
  const flat = geo.index ? geo.toNonIndexed() : geo;
  if (solid) flat.attributes.uv.array.fill(SOLID_UV);
  const pos = flat.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    colorFn(tmpColor, pos.getX(i), pos.getY(i), pos.getZ(i), Math.floor(i / 3));
    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }
  flat.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  flat.computeVertexNormals(); // un-indexed, so these are flat facet normals
  return flat;
}

/** Vertical colour ramp between two heights: shaded underside, sunlit top. */
function ramp(low: string, high: string, y0: number, y1: number): ColorFn {
  const a = new THREE.Color(low);
  const b = new THREE.Color(high);
  return (out, _x, y) => {
    out.copy(a).lerp(b, THREE.MathUtils.clamp((y - y0) / (y1 - y0), 0, 1));
  };
}

/**
 * Sideways offset of a leaning trunk at height y (the bend `trunk()` gives it), so crown masses
 * are put on the trunk's axis where it actually is, not where the trunk would be if straight.
 */
function leanX(y: number, height: number, lean: number): number {
  const t = Math.max(0, y) / height;
  return lean * t * t * height;
}

/**
 * A tapered trunk from just below the ground to `height - 0.3`. Every species' trunk runs well
 * up into its crown (at least ~40 % of the crown's height, checked by `treeAnatomy()`), so the
 * crown sits on the stem from every side and at every scale a measured tree gives it.
 */
function trunk(rBottom: number, rTop: number, height: number, colorFn: ColorFn, lean = 0): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, height, 6, 3);
  geo.translate(0, height / 2 - 0.3, 0); // sunk a little for the downhill side
  if (lean !== 0) {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const t = Math.max(0, pos.getY(i)) / height;
      pos.setX(i, pos.getX(i) + lean * t * t * height);
    }
  }
  // Flared foot and longitudinal strips of bark on the existing trunk rings.
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > -0.29) continue;
    pos.setXYZ(i, pos.getX(i) * 1.14, pos.getY(i), pos.getZ(i) * 1.14);
  }
  return finish(geo, (out, x, y, z, face) => {
    colorFn(out, x, y, z, face);
    const grain = hash(Math.round(Math.atan2(z, x - leanX(y, height, lean)) * 3), height);
    out.multiplyScalar((0.72 + grain * 0.65) * (y < 0 ? 0.56 : 1));
  });
}

/** A lumpy leaf mass: an icosphere with every vertex pushed in or out. */
function blob(
  radius: number,
  detail: number,
  scale: [number, number, number],
  at: [number, number, number],
  seed: number,
  colorFn: ColorFn,
  lumpiness = 0.22
): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    // Hash the rounded position so the copies of a shared corner move together
    const x = Math.round(pos.getX(i) * 100) / 100;
    const y = Math.round(pos.getY(i) * 100) / 100;
    const z = Math.round(pos.getZ(i) * 100) / 100;
    const k = 1 + (hash(x + seed, y - seed, z) - 0.5) * 2 * lumpiness;
    const flatten = y < 0 ? 0.7 : 1; // crowns are flatter underneath
    pos.setXYZ(i, x * k * scale[0] + at[0], y * k * flatten * scale[1] + at[1], z * k * scale[2] + at[2]);
  }
  const crown = finish(geo, colorFn, radius < 0.2);
  softenCrown(crown, ...at);
  return crown;
}

/** One whorl of conifer boughs: a cone with a ragged, drooping skirt. */
function bough(radius: number, height: number, y: number, seed: number, colorFn: ColorFn): THREE.BufferGeometry {
  const geo = new THREE.ConeGeometry(radius, height, 7, 1);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > -height / 2 + 0.01) continue; // only the base ring
    const x = pos.getX(i);
    const z = pos.getZ(i);
    if (Math.abs(x) + Math.abs(z) < 0.01) continue; // base centre
    const a = Math.round(Math.atan2(z, x) * 10);
    const k = 0.89 + hash(a, seed) * 0.31;
    pos.setXYZ(i, x * k, pos.getY(i) - hash(a, seed + 5) * radius * 0.22, z * k);
  }
  geo.translate(0, y, 0);
  const whorl = finish(geo, colorFn);
  return whorl;
}

// ---------------------------------------------------------------------------
// Species
// ---------------------------------------------------------------------------

interface SpeciesDef {
  variants: number;
  build(seed: number): THREE.BufferGeometry[];
  /** Uniform size range, and how much height may stretch on top of it. */
  size: [number, number];
  stretch: [number, number];
}

const bark = (c: string): ColorFn => (out) => void out.set(c);

const SPECIES: Record<TreeSpecies, SpeciesDef> = {
  spruce: {
    variants: 2,
    size: [0.85, 1.45],
    stretch: [0.9, 1.25],
    build(seed) {
      const parts = [trunk(0.3, 0.08, 5.6, bark('#4a3424'))];
      const tiers = 5;
      for (let i = 0; i < tiers; i++) {
        const t = i / (tiers - 1);
        const radius = THREE.MathUtils.lerp(2.35, 0.75, t) * (0.94 + hash(i, seed) * 0.12);
        const y = 2.9 + i * 1.55;
        const base = y - 1.3;
        parts.push(
          bough(radius, 2.6, y, seed + i * 3, ramp(i % 2 ? '#1c4a30' : '#18402b', '#3a7a4c', base, base + 2.6))
        );
      }
      return parts;
    },
  },
  pine: {
    variants: 2,
    size: [0.9, 1.3],
    stretch: [0.9, 1.2],
    build(seed) {
      // Scots pine bark turns from grey-brown to orange up the trunk
      const lean = (hash(seed, 9) - 0.5) * 0.07;
      const H = 9.2;
      const parts = [trunk(0.32, 0.17, H, ramp('#5b3d2a', '#b9642f', 1.5, 6.5), lean)];
      const leaves = ramp('#24523a', '#4a8656', 6.6, 9.8);
      parts.push(blob(2.1, 1, [1.15, 0.5, 1.15], [leanX(8.4, H, lean), 8.4, 0], seed, leaves, 0.25));
      parts.push(blob(1.5, 0, [1.1, 0.5, 1.1], [leanX(7.5, H, lean) + 1.1, 7.5, 0.7], seed + 1, leaves, 0.25));
      parts.push(blob(1.4, 0, [1.1, 0.55, 1.1], [leanX(9.1, H, lean) - 0.9, 9.1, -0.6], seed + 2, leaves, 0.25));
      // A lower bough, touching the stem
      parts.push(blob(0.9, 0, [1.2, 0.45, 1.2], [leanX(5.9, H, lean) - 0.9, 5.9, 0.45], seed + 3, leaves, 0.2));
      return parts;
    },
  },
  birch: {
    variants: 2,
    size: [0.85, 1.25],
    stretch: [0.95, 1.25],
    build(seed) {
      // White bark with dark scars
      const white = new THREE.Color('#e9e6da');
      const scar = new THREE.Color('#34332f');
      const lean = (hash(seed, 4) - 0.5) * 0.06;
      const parts = [
        trunk(0.15, 0.06, 7.2, (out, x, y, z) => {
          out.copy(hash(Math.round(y * 3), Math.round(Math.atan2(z, x) * 2), seed) < 0.22 ? scar : white);
        }, lean),
      ];
      const leaves = ramp('#6fa23f', '#b3d062', 3.6, 8.6);
      const placements: Array<[number, number, number, number]> = [
        [0, 7.3, 0, 1.25],
        [0.45, 6.0, 0.2, 1.15],
        [-0.4, 5.0, -0.35, 1.1],
        [0.15, 4.1, 0.4, 0.9],
      ];
      placements.forEach(([x, y, z, r], i) => {
        const bend = lean * y * (y / 7.2);
        parts.push(blob(r, i === 0 ? 1 : 0, [1, 1.3, 1], [x + bend, y, z], seed + i, leaves, 0.3));
      });
      return parts;
    },
  },
  oak: {
    variants: 2,
    size: [0.9, 1.35],
    stretch: [0.9, 1.1],
    build(seed) {
      const parts = [trunk(0.55, 0.3, 6.0, bark('#4b3827'))];
      const leaves = ramp('#2f6a2b', '#6aa443', 3.2, 8);
      parts.push(blob(2.7, 1, [1.3, 0.85, 1.3], [0, 5.6, 0], seed, leaves, 0.2));
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + hash(seed, i) * 1.2;
        const d = 2.1 + hash(seed, i + 7) * 0.6;
        parts.push(
          blob(1.7, 0, [1.15, 0.85, 1.15], [Math.cos(a) * d, 4.6 + hash(i, seed) * 1.6, Math.sin(a) * d], seed + i + 1, leaves, 0.25)
        );
      }
      return parts;
    },
  },
  lime: {
    variants: 2,
    size: [0.85, 1.3],
    stretch: [0.9, 1.2],
    build(seed) {
      const parts = [trunk(0.34, 0.17, 5.6, bark('#5a4230'))];
      const leaves = ramp('#3c7f33', '#84b950', 2.8, 7.8);
      parts.push(blob(2.35, 1, [1, 1.15, 1], [0, 5.1, 0], seed, leaves, 0.2));
      parts.push(blob(1.3, 0, [1, 1, 1], [1.5, 4.1, 0.6], seed + 1, leaves, 0.25));
      parts.push(blob(1.2, 0, [1, 1, 1], [-1.2, 6.2, -0.8], seed + 2, leaves, 0.25));
      return parts;
    },
  },
  poplar: {
    variants: 1,
    size: [0.9, 1.25],
    stretch: [1, 1.3],
    build(seed) {
      // Lombardy poplar: the column of leaves starts low on a stem that runs up through it
      const parts = [trunk(0.3, 0.12, 8.0, bark('#5d5343'))];
      parts.push(blob(1.3, 1, [1, 4.4, 1], [0, 7.0, 0], seed, ramp('#3b7a34', '#7fb04c', 2.0, 12.5), 0.16));
      return parts;
    },
  },
  willow: {
    variants: 2,
    size: [0.9, 1.3],
    stretch: [0.9, 1.1],
    build(seed) {
      const lean = (hash(seed, 2) - 0.5) * 0.12;
      const H = 5.0;
      const parts = [trunk(0.5, 0.28, H, bark('#584836'), lean)];
      const top = leanX(4.6, H, lean);
      const leaves = ramp('#5f9038', '#a3c45a', 1.2, 6.4);
      parts.push(blob(2.8, 1, [1.3, 0.72, 1.3], [top, 4.6, 0], seed, leaves, 0.2));
      // Curtain of drooping branches: long narrow masses hanging from the rim of the crown
      const strands = 7;
      for (let i = 0; i < strands; i++) {
        const a = (i / strands) * Math.PI * 2 + hash(seed, i, 3) * 0.5;
        const d = 2.7 + hash(seed, i, 4) * 0.5;
        const drop = 1.5 + hash(seed, i, 5) * 0.7;
        parts.push(
          blob(0.85, 0, [0.95, drop, 0.95], [top + Math.cos(a) * d, 3.7 - drop * 0.35, Math.sin(a) * d], seed + i + 1, leaves, 0.25)
        );
      }
      return parts;
    },
  },
  apple: {
    variants: 2,
    size: [0.85, 1.2],
    stretch: [0.9, 1.1],
    build(seed) {
      const lean = (hash(seed, 6) - 0.5) * 0.25;
      const H = 3.7;
      const parts = [trunk(0.19, 0.09, H, bark('#4e3b2b'), lean)];
      const leaves = ramp('#3f7f33', '#7fb44a', 1.6, 4.6);
      const top = leanX(3.3, H, lean);
      parts.push(blob(1.45, 1, [1.05, 0.95, 1.05], [top, 3.3, 0], seed, leaves, 0.22));
      parts.push(blob(0.85, 0, [1, 0.9, 1], [leanX(2.8, H, lean) + 1.0, 2.8, 0.5], seed + 1, leaves, 0.25));
      // Fruit: small red or golden apples sitting on the outside of the crown
      const fruit = bark(seed % 2 ? '#c63d2f' : '#e3b23c');
      for (let i = 0; i < 9; i++) {
        const a = hash(seed, i, 12) * Math.PI * 2;
        const up = (hash(seed, i, 13) - 0.35) * 1.1;
        const r = Math.sqrt(Math.max(0.2, 1 - up * up)) * 1.5;
        parts.push(blob(0.13, 0, [1, 1, 1], [top + Math.cos(a) * r, 3.3 + up * 1.25, Math.sin(a) * r], i, fruit, 0));
      }
      return parts;
    },
  },
};

// ---------------------------------------------------------------------------
// Anatomy: where the trunk ends and the crown begins, for the checks
// ---------------------------------------------------------------------------

/**
 * Where a tree model's trunk meets its crown, in the model's own frame (y up from the root).
 * Computed once per geometry; `treeCheck()` (src/world/treeCheck.ts, `__vv.treeCheck`) moves it
 * through each instance's matrix to measure every tree as drawn.
 */
export interface TreeAnatomy {
  species: string;
  /** Centre of the trunk's top end */
  trunkTop: [number, number, number];
  /** Trunk radius at the ground */
  trunkRadius: number;
  /** Height where the line up the trunk's top enters the crown (null: it never does) */
  crownBase: number | null;
  crownTop: number;
  /** Centroid of the leaf masses (x, z) and the middle of the crown (y) */
  crownCentre: [number, number, number];
  /** Mean horizontal half-extent of the crown */
  crownRadius: number;
}

type Tri = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) => void;
function forEachTriangle(geo: THREE.BufferGeometry, fn: Tri): void {
  const p = geo.attributes.position;
  const idx = geo.index;
  const n = idx ? idx.count : p.count;
  for (let i = 0; i + 2 < n; i += 3) {
    const a = idx ? idx.getX(i) : i;
    const b = idx ? idx.getX(i + 1) : i + 1;
    const c = idx ? idx.getX(i + 2) : i + 2;
    fn(p.getX(a), p.getY(a), p.getZ(a), p.getX(b), p.getY(b), p.getZ(b), p.getX(c), p.getY(c), p.getZ(c));
  }
}

/** Lowest height where the vertical line through (x, z) meets any of the triangles, or null. */
function lowestHitAt(geos: THREE.BufferGeometry[], x: number, z: number): number | null {
  let best: number | null = null;
  for (const g of geos) {
    forEachTriangle(g, (ax, ay, az, bx, by, bz, cx, cy, cz) => {
      // Barycentric coordinates of (x, z) in the triangle's ground projection
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) return;
      const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
      const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
      const w = 1 - u - v;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) return;
      const y = u * ay + v * by + w * cy;
      if (best === null || y < best) best = y;
    });
  }
  return best;
}

/**
 * The anatomy of a tree drawn from a trunk part and its crown parts (in one frame). The trunk's
 * top is the centre of its highest vertices; `axis` forces the line the crown base is looked for
 * on (a separate crown mesh is centred on its own axis, x = z = 0).
 */
export function treeAnatomy(
  species: string,
  trunkGeo: THREE.BufferGeometry,
  crownGeos: THREE.BufferGeometry[],
  axis?: [number, number]
): TreeAnatomy {
  const tp = trunkGeo.attributes.position;
  let maxY = -Infinity;
  let minY = Infinity;
  for (let i = 0; i < tp.count; i++) {
    maxY = Math.max(maxY, tp.getY(i));
    minY = Math.min(minY, tp.getY(i));
  }
  let tx = 0;
  let tz = 0;
  let tn = 0;
  let bx = 0;
  let bz = 0;
  let bn = 0;
  for (let i = 0; i < tp.count; i++) {
    if (tp.getY(i) > maxY - 1e-3) {
      tx += tp.getX(i);
      tz += tp.getZ(i);
      tn++;
    }
    if (tp.getY(i) < minY + 1e-3) {
      bx += tp.getX(i);
      bz += tp.getZ(i);
      bn++;
    }
  }
  tx /= tn;
  tz /= tn;
  bx /= bn;
  bz /= bn;
  let trunkRadius = 0;
  for (let i = 0; i < tp.count; i++) {
    if (tp.getY(i) < minY + 1e-3) trunkRadius = Math.max(trunkRadius, Math.hypot(tp.getX(i) - bx, tp.getZ(i) - bz));
  }

  let cx = 0;
  let cz = 0;
  let cn = 0;
  let top = -Infinity;
  const box = new THREE.Box3();
  for (const g of crownGeos) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      cx += p.getX(i);
      cz += p.getZ(i);
      cn++;
      top = Math.max(top, p.getY(i));
    }
    if (!g.boundingBox) g.computeBoundingBox();
    box.union(g.boundingBox!);
  }
  cx /= cn;
  cz /= cn;
  const ax = axis ? axis[0] : tx;
  const az = axis ? axis[1] : tz;
  // An open cone (no base disk) meets the axis only at its tip: its skirt is the crown's base
  // when the skirt's lowest ring goes all round the axis
  let ringBase: number | null = null;
  {
    let minY = Infinity;
    for (const g of crownGeos) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) minY = Math.min(minY, p.getY(i));
    }
    const tol = 0.02 * Math.max(0.1, top - minY);
    const angles: number[] = [];
    for (const g of crownGeos) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        if (p.getY(i) < minY + tol && Math.hypot(p.getX(i) - ax, p.getZ(i) - az) > 1e-3) {
          angles.push(Math.atan2(p.getZ(i) - az, p.getX(i) - ax));
        }
      }
    }
    if (angles.length >= 3) {
      angles.sort((a, b) => a - b);
      let gap = angles[0] + Math.PI * 2 - angles[angles.length - 1];
      for (let i = 1; i < angles.length; i++) gap = Math.max(gap, angles[i] - angles[i - 1]);
      if (gap < Math.PI) ringBase = minY;
    }
  }
  const hit = lowestHitAt(crownGeos, ax, az);
  const crownBase = hit === null ? ringBase : ringBase === null ? hit : Math.min(hit, ringBase);
  return {
    species,
    trunkTop: [tx, maxY, tz],
    trunkRadius,
    crownBase,
    crownTop: top,
    crownCentre: [cx, ((crownBase ?? box.min.y) + top) / 2, cz],
    crownRadius: (box.max.x - box.min.x + box.max.z - box.min.z) / 4,
  };
}

/**
 * Marks a crown InstancedMesh drawn apart from its trunk mesh (the streamed chunks' cone trees,
 * the trails' forest) so `treeCheck()` measures them like the species trees: crown instance i
 * stands on trunk instance `index[i]` (i itself without an index).
 */
export function tagTreePair(
  crown: THREE.InstancedMesh,
  trunkMesh: THREE.InstancedMesh,
  species: string,
  index: number[] | null = null
): void {
  const g = crown.geometry;
  const key = `treePair:${species}`;
  let anatomy = g.userData[key] as TreeAnatomy | undefined;
  if (!anatomy) {
    anatomy = treeAnatomy(species, trunkMesh.geometry, [g], [0, 0]);
    g.userData[key] = anatomy;
  }
  crown.userData.treePair = { trunk: trunkMesh, index, anatomy };
}

// ---------------------------------------------------------------------------
// Shared geometry, material and placement (the core's trees and every forest streamer)
// ---------------------------------------------------------------------------

/**
 * Builds the instanced meshes for every tree: one InstancedMesh per species variant
 * per TREE_CELL_SIZE metre cell (not one world-spanning mesh per variant). Instanced
 * meshes cull as a unit by their bounding sphere, so a single mesh across the whole
 * map meant every tree was vertex-transformed every frame — in the main pass and in
 * both shadow cascades. Cells let the frustum and the cascades drop distant stands.
 */
const TREE_CELL_SIZE = 300;

/** Forks run into the existing leaf masses. Reuse the triangle budget of
 * two trunk rings (24 triangles) for up to three tapered limbs. */
function addForks(parts: THREE.BufferGeometry[], anatomy: TreeAnatomy, seed: number): void {
  if (anatomy.species === 'spruce' || anatomy.crownBase === null) return;
  const [tx, top, tz] = anatomy.trunkTop;
  const radius = anatomy.trunkRadius;
  const base = anatomy.crownBase;
  const color = parts[0].attributes.color;
  const wood = new THREE.Color().fromBufferAttribute(color, 0);
  const up = new THREE.Vector3(0, 1, 0);
  const lobes = parts.slice(1, anatomy.species === 'apple' ? 3 : 4);
  for (let i = 0; i < 3; i++) {
    const lobe = lobes[i % lobes.length];
    lobe.computeBoundingBox();
    const box = lobe.boundingBox!;
    const end = box.getCenter(new THREE.Vector3());
    // On a single central crown, spread the tips inside its lower half.
    if (Math.hypot(end.x - tx, end.z - tz) < radius * 2) {
      const a = seed + i * Math.PI * 2 / 3;
      end.x += Math.cos(a) * (box.max.x - box.min.x) * 0.29;
      end.z += Math.sin(a) * (box.max.z - box.min.z) * 0.29;
    }
    const y = Math.max(0.65, Math.min(end.y * 0.68, base - radius * (2.6 - i * 0.6)));
    const t = y / top;
    const start = new THREE.Vector3(tx * t * t, y, tz * t * t);
    const dir = end.sub(start);
    const limb = new THREE.CylinderGeometry(radius * 0.1, radius * 0.44, dir.length(), 4, 1, true);
    limb.translate(0, dir.length() / 2, 0);
    limb.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir.normalize()));
    limb.translate(start.x, start.y, start.z);
    parts.push(finish(limb, (out) => { out.copy(wood); }, true));
  }
}

/**
 * One merged geometry per species variant, shared by every mesh that draws it (core and
 * forests). Its `userData.treeAnatomy` says where the trunk meets the crown.
 */
const geoByKey = new Map<string, THREE.BufferGeometry>();
export function treeVariantGeometry(species: TreeSpecies, variant: number): THREE.BufferGeometry {
  const key = `${species}-${variant}`;
  let geometry = geoByKey.get(key);
  if (!geometry) {
    const parts = SPECIES[species].build(variant * 17 + 3);
    const sprays = leafSprays(parts.slice(1, species === 'apple' ? 3 : undefined), species === 'spruce');
    const anatomy = treeAnatomy(species, parts[0], [...parts.slice(1), sprays]);
    if (anatomy.crownBase === null || anatomy.crownBase > anatomy.trunkTop[1]) {
      console.warn(`[trees] ${key}: the trunk ends below its crown`, anatomy);
    }
    addForks(parts, anatomy, variant * 17 + 3);
    parts.forEach((g, i) => mapTreePart(g, i === 0 ? 'trunk' : species === 'spruce' ? 'spruce' : 'broad'));
    parts.push(sprays);
    geometry = mergeGeometries(parts)!;
    parts.forEach((p) => p.dispose());
    geometry.computeBoundingBox();
    geometry.userData.treeAnatomy = anatomy;
    geoByKey.set(key, geometry);
  }
  return geometry;
}

/** Which variant of its species a tree at (x, z) is. */
export function treeVariantOf(species: TreeSpecies, x: number, z: number): number {
  const def = SPECIES[species];
  return Math.floor(hash(x, z, 21) * def.variants) % def.variants;
}

/** Every species with its variant count (for stand-ins that prewarm their programs). */
export function treeVariants(): Array<[TreeSpecies, number]> {
  return (Object.keys(SPECIES) as TreeSpecies[]).map((s) => [s, SPECIES[s].variants]);
}

let sharedTreeMat: THREE.MeshStandardMaterial | null = null;
/** The material every species tree is drawn with. */
export function treeMaterial(): THREE.MeshStandardMaterial {
  if (!sharedTreeMat) {
    sharedTreeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, map: treeAtlas(), alphaTest: 0.48 });
    dustWithSnow(sharedTreeMat);
  }
  return sharedTreeMat;
}

/**
 * Horizontal and vertical scale of the species model `geometry` for tree `t`. A measured tree
 * gets its real height and, as far as the model's shape allows, its real crown: the crown may
 * be 0.55..1.5 times as wide (relative to its height) as the model's, so a LiDAR blob that merged
 * two crowns, or caught one thin stem, never turns the model into a disc on a post or a needle.
 * The model scales as one piece, so the trunk stays inside the crown at any size.
 * A far level of detail for the same tree should use these too, so the switch does not jump.
 */
export function treeScale(t: TreeInstance, geometry: THREE.BufferGeometry): { sxz: number; sy: number } {
  if (t.h === undefined) {
    const def = SPECIES[t.species];
    const size = THREE.MathUtils.lerp(def.size[0], def.size[1], hash(t.x, t.z, 31));
    return { sxz: size, sy: size * THREE.MathUtils.lerp(def.stretch[0], def.stretch[1], hash(t.x, t.z, 32)) };
  }
  const bb = geometry.boundingBox ?? (geometry.computeBoundingBox(), geometry.boundingBox!);
  // Natural size of this variant at scale 1, to fit measured trees to their real height and crown
  const baseH = Math.max(1, bb.max.y);
  const baseR = Math.max(0.5, (bb.max.x - bb.min.x + bb.max.z - bb.min.z) / 4);
  const sy = THREE.MathUtils.clamp(t.h / baseH, 0.3, 3.2);
  let sxz = THREE.MathUtils.clamp((t.crown ?? baseR) / baseR, 0.35, 2.6);
  sxz = THREE.MathUtils.clamp(sxz, sy * 0.55, sy * 1.5);
  return { sxz, sy };
}

const dummy = new THREE.Object3D();
const tint = new THREE.Color();
/**
 * Writes tree `t` as instance `i` of `mesh` (whose geometry is its species variant): real height
 * and crown when measured, else a size from the species range; a slight lean, a random yaw and a
 * small shift in hue and brightness. Trunk and crown are one model under one matrix, so they
 * cannot come apart.
 */
export function writeTreeInstance(mesh: THREE.InstancedMesh, i: number, t: TreeInstance): void {
  const r1 = hash(t.x, t.z, 31);
  const r2 = hash(t.x, t.z, 32);
  const r3 = hash(t.x, t.z, 33);
  const { sxz, sy } = treeScale(t, mesh.geometry);
  dummy.position.set(t.x, t.y, t.z);
  // A slight random lean; the yaw makes each copy of a variant read differently
  dummy.rotation.set((r2 - 0.5) * 0.09, r3 * Math.PI * 2, (r1 - 0.5) * 0.09);
  dummy.scale.set(sxz, sy, sxz);
  dummy.updateMatrix();
  mesh.setMatrixAt(i, dummy.matrix);
  // Small shifts in hue and brightness so a stand is not one flat green
  tint.setHSL(0.27 + (r3 - 0.5) * 0.1, 0.22, 0.78 + r1 * 0.2);
  tint.lerp(WHITE, 0.45);
  mesh.setColorAt(i, tint);
}

export function buildTreeMeshes(trees: TreeInstance[]): THREE.InstancedMesh[] {
  const buckets = new Map<string, { species: TreeSpecies; variant: number; items: TreeInstance[] }>();
  for (const tree of trees) {
    const variant = treeVariantOf(tree.species, tree.x, tree.z);
    const key = `${tree.species}-${variant}`
      + `|${Math.floor(tree.x / TREE_CELL_SIZE)}|${Math.floor(tree.z / TREE_CELL_SIZE)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { species: tree.species, variant, items: [] };
      buckets.set(key, bucket);
    }
    bucket.items.push(tree);
  }

  const material = treeMaterial();
  const meshes: THREE.InstancedMesh[] = [];
  for (const { species, variant, items } of buckets.values()) {
    const mesh = new THREE.InstancedMesh(treeVariantGeometry(species, variant), material, items.length);
    mesh.name = `trees-${species}-${variant}`;
    mesh.castShadow = true;
    items.forEach((t, i) => writeTreeInstance(mesh, i, t));
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    meshes.push(mesh);
  }
  return meshes;
}

const WHITE = new THREE.Color(1, 1, 1);
