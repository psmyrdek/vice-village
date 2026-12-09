import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ColliderBox } from './mapData';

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
}

export interface TreeSite {
  conifer: boolean;
  nearWater: boolean;
  nearBuilding: boolean;
}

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
    return r < 0.55 ? 'apple' : r < 0.75 ? 'lime' : r < 0.9 ? 'birch' : 'spruce';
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
function finish(geo: THREE.BufferGeometry, colorFn: ColorFn): THREE.BufferGeometry {
  const flat = geo.index ? geo.toNonIndexed() : geo;
  flat.deleteAttribute('uv');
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

function trunk(rBottom: number, rTop: number, height: number, colorFn: ColorFn, lean = 0): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, height, 6, 5);
  geo.translate(0, height / 2 - 0.3, 0); // sunk a little for the downhill side
  if (lean !== 0) {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const t = Math.max(0, pos.getY(i)) / height;
      pos.setX(i, pos.getX(i) + lean * t * t * height);
    }
  }
  const result = finish(geo, colorFn);
  result.userData.stem = { height, lean };
  return result;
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
  const result = finish(geo, colorFn);
  if (radius > 0.3) result.userData.crownCentre = at;
  return result;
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
    const k = 0.84 + hash(a, seed) * 0.32;
    pos.setXYZ(i, x * k, pos.getY(i) - hash(a, seed + 5) * radius * 0.22, z * k);
  }
  geo.translate(0, y, 0);
  const result = finish(geo, colorFn);
  result.userData.crownCentre = [0, y, 0];
  return result;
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
      const parts = [trunk(0.3, 0.1, 4.2, bark('#4a3424'))];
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
      const parts = [trunk(0.32, 0.17, 8.2, ramp('#5b3d2a', '#b9642f', 1.5, 6.5), lean)];
      const top = lean * 8.2;
      const leaves = ramp('#24523a', '#4a8656', 6.6, 9.8);
      parts.push(blob(2.1, 0, [1.15, 0.5, 1.15], [top, 8.4, 0], seed, leaves, 0.25));
      parts.push(blob(1.5, 0, [1.1, 0.5, 1.1], [top + 1.1, 7.5, 0.7], seed + 1, leaves, 0.25));
      parts.push(blob(1.4, 0, [1.1, 0.55, 1.1], [top - 0.9, 9.1, -0.6], seed + 2, leaves, 0.25));
      parts.push(blob(0.9, 0, [1.2, 0.45, 1.2], [top * 0.6 - 1.3, 5.9, 0.5], seed + 3, leaves, 0.2));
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
        parts.push(blob(r, 0, [1, 1.3, 1], [x + bend, y, z], seed + i, leaves, 0.3));
      });
      return parts;
    },
  },
  oak: {
    variants: 2,
    size: [0.9, 1.35],
    stretch: [0.9, 1.1],
    build(seed) {
      const parts = [trunk(0.55, 0.34, 3.6, bark('#4b3827'))];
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
      const parts = [trunk(0.34, 0.2, 3.0, bark('#5a4230'))];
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
      const parts = [trunk(0.3, 0.14, 3.0, bark('#5d5343'))];
      parts.push(blob(1.3, 1, [1, 4.4, 1], [0, 8.2, 0], seed, ramp('#3b7a34', '#7fb04c', 2.5, 13.5), 0.16));
      return parts;
    },
  },
  willow: {
    variants: 2,
    size: [0.9, 1.3],
    stretch: [0.9, 1.1],
    build(seed) {
      const lean = (hash(seed, 2) - 0.5) * 0.12;
      const parts = [trunk(0.5, 0.32, 3.0, bark('#584836'), lean)];
      const top = lean * 3;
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
      const parts = [trunk(0.19, 0.11, 2.4, bark('#4e3b2b'), lean)];
      const leaves = ramp('#3f7f33', '#7fb44a', 1.6, 4.6);
      const top = lean * 2.4;
      parts.push(blob(1.45, 1, [1.05, 0.95, 1.05], [top, 3.3, 0], seed, leaves, 0.22));
      parts.push(blob(0.85, 0, [1, 0.9, 1], [top + 1.0, 2.8, 0.5], seed + 1, leaves, 0.25));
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

/** Exposed before merge for geometric regression checks. Each leaf mass receives a
 * six-sided woody support that starts inside the bent stem and ends inside the
 * crown. All parts are merged into the existing one draw call per variant. */
export function buildTreeParts(species: TreeSpecies, variant: number): THREE.BufferGeometry[] {
  const parts = SPECIES[species].build(variant * 17 + 3);
  const stem = parts[0].userData.stem as { height: number; lean: number };
  const supports: THREE.BufferGeometry[] = [];
  for (const crown of parts) {
    const centre = crown.userData.crownCentre as [number, number, number] | undefined;
    if (!centre) continue;
    const y = Math.min(stem.height * 0.65, centre[1] * 0.65);
    const start = new THREE.Vector3(stem.lean * y * y / stem.height, y, 0);
    const end = new THREE.Vector3(...centre);
    const delta = end.clone().sub(start);
    const branch = new THREE.CylinderGeometry(0.055, species === 'birch' ? 0.085 : 0.14, delta.length(), 5, 1);
    branch.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize()));
    branch.translate(...start.clone().add(end).multiplyScalar(0.5).toArray());
    const finished = finish(branch, bark(species === 'birch' ? '#d5d2c7' : '#58412d'));
    finished.userData.support = { start: start.toArray(), end: end.toArray(), crown: parts.indexOf(crown) };
    supports.push(finished);
  }
  return [...parts, ...supports];
}

export const TREE_VARIANTS = Object.fromEntries(Object.entries(SPECIES).map(([name, def]) => [name, def.variants])) as Record<TreeSpecies, number>;

// ---------------------------------------------------------------------------
// Collision match: round trunk colliders sized from the actual stem geometry
// ---------------------------------------------------------------------------

/** The lowest solid trunk layer every mover probes: contact spheres sweep roughly
 * this far above the tree's ground point (car centre y+0.7±0.92, bike ±0.65, walker ±0.32). */
export const MOVER_BAND_M = [-0.25, 1.9] as const;

export interface TreeInstanceParams {
  variant: number;
  size: number;
  stretch: number;
  tiltX: number;
  tiltZ: number;
  yaw: number;
}

/** Deterministic per-instance transform. One source for the mesh matrix and the collider. */
export function treeInstanceParams(x: number, z: number, species: TreeSpecies): TreeInstanceParams {
  const def = SPECIES[species];
  const variant = Math.floor(hash(x, z, 21) * def.variants) % def.variants;
  const r1 = hash(x, z, 31);
  const r2 = hash(x, z, 32);
  const r3 = hash(x, z, 33);
  return {
    variant,
    size: THREE.MathUtils.lerp(def.size[0], def.size[1], r1),
    stretch: THREE.MathUtils.lerp(def.stretch[0], def.stretch[1], r2),
    tiltX: (r2 - 0.5) * 0.09,
    tiltZ: (r1 - 0.5) * 0.09,
    yaw: r3 * Math.PI * 2,
  };
}

interface StemSpec {
  height: number;
  lean: number;
  /** [x, y, z] triples of the actual trunk triangles (with baked lean). */
  verts: Float32Array;
  /** Horizontal silhouette rings (y, centre, circumradius, vertex angles) of the actual trunk. */
  rings: Array<{ y: number; cx: number; cz: number; r: number; angles: number[] }>;
}

const stemSpecCache = new Map<string, StemSpec>();

/** The actual stem triangles of a species variant, built once per variant (15 total). */
export function stemSpec(species: TreeSpecies, variant: number): StemSpec {
  const key = `${species}:${variant}`;
  let spec = stemSpecCache.get(key);
  if (!spec) {
    const parts = SPECIES[species].build(variant * 17 + 3);
    const stem = parts[0];
    const { height, lean } = stem.userData.stem as { height: number; lean: number };
    const verts = Float32Array.from(stem.attributes.position.array);
    // Group the real triangles' vertices into height rings (baked lean shifts centres).
    const byY = new Map<number, Array<{ x: number; z: number }>>();
    for (let i = 0; i < verts.length; i += 3) {
      const y = Math.round(verts[i + 1] * 1e4) / 1e4;
      let pts = byY.get(y);
      if (!pts) byY.set(y, pts = []);
      const x = verts[i], z = verts[i + 2];
      if (!pts.some((p) => Math.abs(p.x - x) < 1e-5 && Math.abs(p.z - z) < 1e-5)) pts.push({ x, z });
    }
    const rings = [...byY.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([y, pts]) => {
        const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
        const cz = pts.reduce((s, p) => s + p.z, 0) / pts.length;
        const r = Math.max(...pts.map((p) => Math.hypot(p.x - cx, p.z - cz)));
        const angles = pts.map((p) => Math.atan2(p.z - cz, p.x - cx));
        return { y, cx, cz, r, angles };
      });
    spec = { height, lean, verts, rings };
    parts.forEach((part) => part.dispose());
    stemSpecCache.set(key, spec);
  }
  return spec;
}

/** Horizontal half-extent of the actual trunk cross-section polygon at a local height,
 * interpolated between the real rings. `out` receives the polygon vertex angles. */
function stemSectionAt(stem: StemSpec, localY: number, out: { cx: number; cz: number; r: number; angles: number[] }): boolean {
  const rings = stem.rings;
  if (!rings.length || localY < rings[0].y) return false;
  for (let i = rings.length - 1; i >= 0; i--) {
    if (localY >= rings[i].y) {
      const a = rings[i];
      if (i === rings.length - 1) {
        out.cx = a.cx; out.cz = a.cz; out.r = a.r; out.angles = a.angles;
        return true;
      }
      const b = rings[i + 1];
      const f = (localY - a.y) / (b.y - a.y);
      out.cx = a.cx + (b.cx - a.cx) * f;
      out.cz = a.cz + (b.cz - a.cz) * f;
      out.r = a.r + (b.r - a.r) * f;
      out.angles = a.angles;
      return true;
    }
  }
  return false;
}

const reachScratch = { cx: 0, cz: 0, r: 0, angles: [] as number[] };
const reachVec = new THREE.Vector3();

/** Widest horizontal extent of the actual trunk solid within the mover height band:
 * the cross-section polygon at each band height, scaled and rotated exactly like the
 * rendered instance (taper, baked lean, instance end-tilt and yaw all included). */
export function trunkReach(x: number, z: number, species: TreeSpecies, p: TreeInstanceParams): number {
  const stem = stemSpec(species, p.variant);
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(p.tiltX, p.yaw, p.tiltZ));
  const sy = p.size * p.stretch;
  let reach = 0;
  for (let h = MOVER_BAND_M[0]; h <= MOVER_BAND_M[1] + 1e-9; h += 0.05) {
    const localY = h / sy;
    if (localY < -0.3) continue; // below the sunk trunk base; the ground blocks there
    if (!stemSectionAt(stem, localY, reachScratch)) continue;
    const { cx, cz, r, angles } = reachScratch;
    for (const a of angles) {
      reachVec.set((cx + r * Math.cos(a)) * p.size, localY * sy, (cz + r * Math.sin(a)) * p.size).applyQuaternion(q);
      reach = Math.max(reach, Math.hypot(reachVec.x, reachVec.z));
    }
  }
  return reach;
}

/** Collider radius for the hashed per-instance transform of this exact tree. */
export function trunkReachAtMoverHeights(x: number, z: number, species: TreeSpecies): number {
  return trunkReach(x, z, species, treeInstanceParams(x, z, species));
}

/** Round collider fitted to the visible trunk at mover heights: exact circle-circle
 * contact, with the trunk's own vertical range so movers on decks above are untouched.
 * `params` overrides the hashed per-instance transform (verification of parameter extremes). */
export function treeCollider(x: number, z: number, groundY: number, species: TreeSpecies, params?: TreeInstanceParams): ColliderBox {
  const p = params ?? treeInstanceParams(x, z, species);
  const r = trunkReach(x, z, species, p);
  const stem = stemSpec(species, p.variant);
  return {
    minX: x - r, maxX: x + r, minZ: z - r, maxZ: z + r,
    minY: groundY - 0.3, maxY: groundY + (stem.height - 0.3) * p.size * p.stretch,
    label: 'Drzewo', sourceId: `tree:${x},${z}`, circle: r,
  };
}

/**
 * Builds the instanced meshes for every tree. One draw call per species variant.
 */
export function buildTreeMeshes(trees: TreeInstance[]): THREE.InstancedMesh[] {
  const buckets = new Map<string, { species: TreeSpecies; variant: number; items: TreeInstance[] }>();
  for (const tree of trees) {
    const def = SPECIES[tree.species];
    const variant = Math.floor(hash(tree.x, tree.z, 21) * def.variants) % def.variants;
    const key = `${tree.species}-${variant}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { species: tree.species, variant, items: [] };
      buckets.set(key, bucket);
    }
    bucket.items.push(tree);
  }

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.9,
  });

  const meshes: THREE.InstancedMesh[] = [];
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();

  for (const { species, variant, items } of buckets.values()) {
    const def = SPECIES[species];
    const parts = buildTreeParts(species, variant);
    const geometry = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());

    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    mesh.name = `trees-${species}-${variant}`;
    mesh.castShadow = true;

    items.forEach((t, i) => {
      const p = treeInstanceParams(t.x, t.z, species);
      const r1 = hash(t.x, t.z, 31);
      const r3 = hash(t.x, t.z, 33);
      dummy.position.set(t.x, t.y, t.z);
      // A slight random lean; the yaw makes each copy of a variant read differently
      dummy.rotation.set(p.tiltX, p.yaw, p.tiltZ);
      dummy.scale.set(p.size, p.size * p.stretch, p.size);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      // Small shifts in hue and brightness so a stand is not one flat green
      tint.setHSL(0.27 + (r3 - 0.5) * 0.1, 0.22, 0.78 + r1 * 0.2);
      tint.lerp(WHITE, 0.45);
      mesh.setColorAt(i, tint);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    meshes.push(mesh);
  }
  return meshes;
}

const WHITE = new THREE.Color(1, 1, 1);
