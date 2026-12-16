import * as THREE from 'three';
import polygonClipping, { type MultiPolygon, type Ring } from 'polygon-clipping';
import { Earcut } from 'three/src/extras/Earcut.js';
import { getBridgeDeckHeight } from './mapData';
import {
  DASH_PERIOD,
  type NetworkRoad,
  type RibbonJoint,
  type RibbonPiece,
  type RoadLayout,
  type RoadNode,
  SurfaceAccumulator,
  buildRoadSurfaceSteps,
  junctionAttr,
  junctionOutline,
  ribbonPieces,
} from './roadNetwork';

/**
 * The road surface as ONE 2D area per network, carved into disjoint owner regions.
 *
 * Every junction polygon and every ribbon piece (roadNetwork.ts) is an owner with an outline.
 * Owners are ranked (junctions, then painted, wider, lower index), and each owner's region is
 * its outline minus the outlines of every owner ranked before it that it touches (polygon
 * boolean ops, polygon-clipping). So:
 *  - no two asphalt triangles can overlap, whatever the source data does (overlap is impossible
 *    by construction, not avoided case by case);
 *  - the surface is the union of all outlines: where two carriageways part, the ground left
 *    between them is a hole in the union, a splitter island with a clean, tapered nose;
 *  - inside a region every vertex belongs to one way (or one junction), so the asphalt shader's
 *    lane attributes (uv, roadMark) interpolate within one carriageway: lines are painted by the
 *    region's owner only and stop where another owner's region begins (never two crossing sets).
 * Regions are triangulated with Earcut, cut along the terrain mesh's cells (emitPolygon) and to
 * the square each streamed chunk draws.
 *
 * Bridges keep their ribbons (a deck must not merge with the road under it).
 */

export interface AreaOwner {
  kind: 'piece' | 'node';
  pi: number;
  piece?: RibbonPiece;
  node?: RoadNode;
  outline: Ring;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface RoadAreas {
  layout: RoadLayout;
  roads: NetworkRoad[];
  owners: AreaOwner[];
  /** owner indices per 100 m cell */
  grid: Map<number, number[]>;
  regions: Array<MultiPolygon | undefined>;
  /** roads drawn as ribbons instead (bridges) */
  ribbonRoads: Set<number>;
  /** boolean ops that threw on degenerate input (validator reports them) */
  failures: number;
}

const GRID = 100;
// 65,536 cells per row spans 6,553 km, well beyond the entire road network.
// Use the same signed coordinates as before without building strings per kerb probe.
function gridKey(gx: number, gz: number): number {
  return gz * 65536 + gx;
}
const NO_OWNERS: readonly never[] = [];
/** Longest owner cut from one ribbon piece (m), and most cross-sections in one. */
const SUB_LEN = 30;
const SUB_JOINTS = 14;
/** Triangles emitted between two yields of a surface build. */
const TRIS_PER_SLICE = 220;
/** The terrain mesh's cell size: the asphalt is cut along its lines and diagonals. */
const LATTICE = 5;

const cache = new WeakMap<RoadLayout, RoadAreas>();

/** The owners of a network (computed once per layout; regions are computed lazily). */
export function roadAreas(layout: RoadLayout, roads: NetworkRoad[], ribbonOnly: (pi: number) => boolean = () => false): RoadAreas {
  const hit = cache.get(layout);
  if (hit) return hit;
  const pieces = ribbonPieces(layout, roads);
  const owners: AreaOwner[] = [];
  const ribbonRoads = new Set<number>();
  const bbox = (outline: Ring) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of outline) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    return { minX, maxX, minZ, maxZ };
  };
  for (const node of layout.nodes) {
    if (node.kind !== 'junction' || node.boundary.length < 3) continue;
    const outline = junctionOutline(node).map(([x, z]) => [x, z] as [number, number]);
    owners.push({ kind: 'node', pi: node.arms[0].pi, node, outline, ...bbox(outline) });
  }
  const patches: AreaOwner[] = [];
  for (const node of layout.nodes) {
    if (node.kind !== 'junction') continue;
    for (const c of node.corners) {
      if (!c.patch) continue;
      const outline = c.patch.map(([x, z]) => [x, z] as [number, number]);
      patches.push({ kind: 'node', pi: node.arms[0].pi, node, outline, ...bbox(outline) });
    }
  }
  const ranked: Array<{ piece: RibbonPiece; key: number[] }> = [];
  pieces.forEach((list, pi) => {
    if (roads[pi].render === false) return;
    if (ribbonOnly(pi)) {
      ribbonRoads.add(pi);
      return;
    }
    list.forEach((piece, k) => ranked.push({ piece, key: [roads[pi].painted ? 0 : 1, -roads[pi].width, pi, k] }));
  });
  ranked.sort((a, b) => {
    for (let i = 0; i < 4; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
    return 0;
  });
  for (const { piece } of ranked) {
    const { joints } = piece;
    if (joints.length < 2) continue;
    // Long pieces are cut into owners of at most SUB_LEN metres / SUB_JOINTS sections (sharing
    // the section where they meet): each region's boolean ops, triangulation and lane lookups
    // then stay small enough for one streaming slice
    let a = 0;
    while (a < joints.length - 1) {
      let b = a + 1;
      while (b < joints.length - 1 && joints[b + 1].cum - joints[a].cum <= SUB_LEN && b - a < SUB_JOINTS) b++;
      const sub = a === 0 && b === joints.length - 1 ? piece : { ...piece, joints: joints.slice(a, b + 1) };
      const outline: Ring = [];
      for (const j of sub.joints) outline.push([j.lx, j.lz]);
      for (let i = sub.joints.length - 1; i >= 0; i--) outline.push([sub.joints[i].rx, sub.joints[i].rz]);
      owners.push({ kind: 'piece', pi: piece.pi, piece: sub, outline, ...bbox(outline) });
      a = b;
    }
  }
  // Fillet patches last: they only fill the grass corner the ribbons and polygons leave
  owners.push(...patches);
  const grid = new Map<number, number[]>();
  owners.forEach((o, k) => {
    for (let gx = Math.floor(o.minX / GRID); gx <= Math.floor(o.maxX / GRID); gx++) {
      for (let gz = Math.floor(o.minZ / GRID); gz <= Math.floor(o.maxZ / GRID); gz++) {
        const key = gridKey(gx, gz);
        const l = grid.get(key);
        if (l) l.push(k);
        else grid.set(key, [k]);
      }
    }
  });
  const areas: RoadAreas = { layout, roads, owners, grid, regions: [], ribbonRoads, failures: 0 };
  cache.set(layout, areas);
  return areas;
}

function pointInRing(x: number, z: number, r: Ring): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i];
    const [xj, zj] = r[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

const asphaltTests = new WeakMap<RoadAreas, (x: number, z: number) => boolean>();
/**
 * Is (x, z) on the drawn asphalt of this network? The union of the owners' outlines (the same
 * ground as the union of their regions) plus the ways drawn as ribbons (bridges, roundabout
 * rings). Kerbs stand on its edge (RoadBuilder.buildPavementSteps) and the validator checks it.
 */
export function asphaltTest(areas: RoadAreas): (x: number, z: number) => boolean {
  const hit = asphaltTests.get(areas);
  if (hit) return hit;
  const extra = new Map<number, Array<{ ring: Ring; minX: number; maxX: number; minZ: number; maxZ: number }>>();
  if (areas.ribbonRoads.size > 0) {
    const pieces = ribbonPieces(areas.layout, areas.roads);
    for (const pi of areas.ribbonRoads) {
      for (const piece of pieces[pi] ?? []) {
        const ring: Ring = [...piece.joints.map((j) => [j.lx, j.lz] as [number, number]), ...[...piece.joints].reverse().map((j) => [j.rx, j.rz] as [number, number])];
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const [x, z] of ring) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minZ = Math.min(minZ, z);
          maxZ = Math.max(maxZ, z);
        }
        const e = { ring, minX, maxX, minZ, maxZ };
        for (let gx = Math.floor(minX / GRID); gx <= Math.floor(maxX / GRID); gx++) {
          for (let gz = Math.floor(minZ / GRID); gz <= Math.floor(maxZ / GRID); gz++) {
            const key = gridKey(gx, gz);
            const l = extra.get(key);
            if (l) l.push(e);
            else extra.set(key, [e]);
          }
        }
      }
    }
  }
  const test = (x: number, z: number): boolean => {
    const key = gridKey(Math.floor(x / GRID), Math.floor(z / GRID));
    for (const k of areas.grid.get(key) ?? NO_OWNERS) {
      const o = areas.owners[k];
      if (x >= o.minX && x <= o.maxX && z >= o.minZ && z <= o.maxZ && pointInRing(x, z, o.outline)) return true;
    }
    for (const e of extra.get(key) ?? NO_OWNERS) if (x >= e.minX && x <= e.maxX && z >= e.minZ && z <= e.maxZ && pointInRing(x, z, e.ring)) return true;
    return false;
  };
  asphaltTests.set(areas, test);
  return test;
}

/** Owner indices whose bounding box meets the rectangle. */
export function ownersIn(areas: RoadAreas, minX: number, minZ: number, maxX: number, maxZ: number): number[] {
  const out = new Set<number>();
  for (let gx = Math.floor(minX / GRID); gx <= Math.floor(maxX / GRID); gx++) {
    for (let gz = Math.floor(minZ / GRID); gz <= Math.floor(maxZ / GRID); gz++) {
      for (const k of areas.grid.get(gridKey(gx, gz)) ?? NO_OWNERS) {
        const o = areas.owners[k];
        if (o.maxX >= minX && o.minX <= maxX && o.maxZ >= minZ && o.minZ <= maxZ) out.add(k);
      }
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** Owner k's region: its outline minus every higher-ranked outline it touches. */
export function ownerRegion(areas: RoadAreas, k: number): MultiPolygon {
  const hit = areas.regions[k];
  if (hit) return hit;
  const o = areas.owners[k];
  const before = ownersIn(areas, o.minX, o.minZ, o.maxX, o.maxZ).filter((j) => j < k);
  let region: MultiPolygon | null = null;
  // polygon-clipping can trip over nearly collinear edges: snapped to 1 mm, then to 1 cm
  for (const q of [1000, 100]) {
    const snap = (r: Ring): Ring => r.map(([x, z]) => [Math.round(x * q) / q, Math.round(z * q) / q]);
    try {
      region =
        before.length > 0
          ? polygonClipping.difference([snap(o.outline)], ...before.map((j) => [snap(areas.owners[j].outline)]))
          : polygonClipping.union([snap(o.outline)]);
      break;
    } catch {
      region = null;
    }
  }
  if (!region) {
    // Still degenerate: drawn as its plain outline (may overlap a neighbour), counted for the validator
    areas.failures++;
    region = [[o.outline]];
  }
  areas.regions[k] = region;
  return region;
}

export interface Rect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface AreaSurfaceOptions {
  groundForRoad: (pi: number) => (x: number, z: number) => number;
  groundForNode: (node: RoadNode) => (x: number, z: number) => number;
  /** Bridge ways (ribbons) this build draws. */
  includeRibbon?: (pi: number) => boolean;
}

/**
 * Builds the surface inside the given squares, a step per owner (StreamScheduler slices).
 * Ribbon-only ways (bridges) selected by includeRibbon are added to the same geometry.
 */
export function* buildRoadAreaSteps(
  areas: RoadAreas,
  rects: Rect[],
  opts: AreaSurfaceOptions,
  out: { geo: THREE.BufferGeometry | null; stats?: { owners: number; triangles: number } }
): Generator<unknown, void, unknown> {
  const acc = new SurfaceAccumulator();
  const { layout, roads } = areas;
  let ownersBuilt = 0;
  for (const rect of rects) {
    const rectPoly: Ring = [
      [rect.minX, rect.minZ],
      [rect.maxX, rect.minZ],
      [rect.maxX, rect.maxZ],
      [rect.minX, rect.maxZ],
      [rect.minX, rect.minZ],
    ];
    for (const k of ownersIn(areas, rect.minX, rect.minZ, rect.maxX, rect.maxZ)) {
      yield;
      const o = areas.owners[k];
      let region = ownerRegion(areas, k);
      if (region.length === 0) continue;
      const inside = o.minX >= rect.minX && o.maxX < rect.maxX && o.minZ >= rect.minZ && o.maxZ < rect.maxZ;
      if (!inside) {
        try {
          region = polygonClipping.intersection(region, [rectPoly]);
        } catch (e) {
          areas.failures++;
          console.warn('roadSurface: clip of owner', k, 'failed', e);
          continue;
        }
      }
      if (region.length === 0) continue;
      ownersBuilt++;
      const ground = meshDraped(o.kind === 'node' ? opts.groundForNode(o.node!) : opts.groundForRoad(o.pi));
      const attr = o.kind === 'node' ? junctionAttr(layout, roads, o.node!) : pieceAttr(roads[o.pi], o.piece!);
      const sections = o.piece ? bendSections(o.piece) : NO_SECTIONS;
      for (const poly of region) yield* emitPolygon(acc, poly, ground, attr, sections);
    }
  }
  if (opts.includeRibbon) {
    const ribbons = opts.includeRibbon;
    yield* buildRoadSurfaceSteps(
      layout,
      roads,
      {
        groundForRoad: opts.groundForRoad,
        groundForNode: opts.groundForNode,
        includeRoad: (pi) => areas.ribbonRoads.has(pi) && ribbons(pi),
        includeNode: () => false,
      },
      { geo: null },
      acc
    );
  }
  yield;
  out.geo = acc.vertexCount > 0 ? yield* acc.toGeometrySteps() : null;
  if (out.stats) {
    out.stats.owners = ownersBuilt;
    out.stats.triangles = out.geo?.index ? out.geo.index.count / 3 : 0;
  }
}

/** The whole surface of a network at once (the core). */
export function buildRoadAreaGeometry(areas: RoadAreas, rects: Rect[], opts: AreaSurfaceOptions): THREE.BufferGeometry | null {
  const out = { geo: null as THREE.BufferGeometry | null };
  const it = buildRoadAreaSteps(areas, rects, opts, out);
  while (!it.next().done) {
    // all at once
  }
  return out.geo;
}

/**
 * The ground as the terrain MESH has it: the 5 m lattice (PlaneGeometry cells, faces (a, b, d)
 * and (b, c, d)), not the smooth height function between its vertices. Asphalt vertices sit on
 * lattice vertices and lattice lines, so the surface keeps its lift above the drawn terrain
 * wherever the terrain is curved (sampling the smooth function let concave ground rise through).
 * Bridge decks keep their own height.
 */
/**
 * `ground` as the 5 m terrain mesh carries it: sampled at the lattice's vertices and interpolated
 * over its triangles (decks excepted). The asphalt is drawn on it, so anything that must meet the
 * asphalt (a kerb's foot, a pavement's top) reads the same function.
 */
export function meshDraped(ground: (x: number, z: number) => number): (x: number, z: number) => number {
  const L = LATTICE;
  const lattice = new Map<number, number>();
  const at = (i: number, k: number) => {
    const key = i * 1048576 + k;
    let v = lattice.get(key);
    if (v === undefined) lattice.set(key, (v = ground(i * L, k * L)));
    return v;
  };
  return (x, z) => {
    if (getBridgeDeckHeight(x, z) !== null) return ground(x, z);
    const ix = Math.floor(x / L);
    const iz = Math.floor(z / L);
    const fx = x / L - ix;
    const fz = z / L - iz;
    const h00 = at(ix, iz);
    const h10 = at(ix + 1, iz);
    const h01 = at(ix, iz + 1);
    const h11 = at(ix + 1, iz + 1);
    if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
  };
}

type Attr = (x: number, z: number) => { u: number; v: number; mark: [number, number, number, number] };

/**
 * Lane attributes of a point on a ribbon piece's region: across (0 right edge .. 1 left, or the
 * joints' own ur..ul on a tapered carriageway, whose lane is not all of its asphalt) and along
 * (metres along the way, or from the split on a hatched approach).
 */
function pieceAttr(road: NetworkRoad, piece: RibbonPiece): Attr {
  const { joints, sStart, sEnd, flags, vFrom } = piece;
  const cx = joints.map((j) => (j.lx + j.rx) / 2);
  const cz = joints.map((j) => (j.lz + j.rz) / 2);
  /** Distance from section `j` (its line, across the road). */
  const off = (j: RibbonJoint, x: number, z: number) => {
    const wx = j.lx - j.rx;
    const wz = j.lz - j.rz;
    return Math.abs((x - j.rx) * wz - (z - j.rz) * wx) / (Math.hypot(wx, wz) || 1);
  };
  return (x, z) => {
    let best = Infinity;
    let s = sStart;
    let lat = 0;
    let seg = 0;
    let segT = 0;
    for (let i = 0; i < joints.length - 1; i++) {
      if (
        x < Math.min(cx[i], cx[i + 1]) - best ||
        x > Math.max(cx[i], cx[i + 1]) + best ||
        z < Math.min(cz[i], cz[i + 1]) - best ||
        z > Math.max(cz[i], cz[i + 1]) + best
      )
        continue;
      const dx = cx[i + 1] - cx[i];
      const dz = cz[i + 1] - cz[i];
      const l2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - cx[i]) * dx + (z - cz[i]) * dz) / l2));
      const px = cx[i] + dx * t;
      const pz = cz[i] + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d < best - 1e-6) {
        best = d;
        const l = Math.sqrt(l2);
        // left normal of the direction (dx, dz) is (-dz, dx)... seen with +z south: the joints'
        // left edge, which is where u = 1
        const lnx = joints[i].lx - joints[i].rx;
        const lnz = joints[i].lz - joints[i].rz;
        const sgn = lnx * -dz + lnz * dx >= 0 ? 1 : -1;
        lat = (((x - px) * -dz + (z - pz) * dx) / l) * sgn;
        seg = i;
        segT = t;
      }
    }
    const J0 = joints[seg];
    const J1 = joints[Math.min(seg + 1, joints.length - 1)];
    // Along: by the distance from the two sections the point lies between, so that a point on the
    // section they share reads the same from both sides, on the inside of a bend as on the outside
    const d0 = off(J0, x, z);
    const d1 = off(J1, x, z);
    if (d0 + d1 > 1e-3) segT = d0 / (d0 + d1);
    s = J0.cum + (J1.cum - J0.cum) * segT;
    if (J0.lw === undefined) return { u: 0.5 + lat / road.width, v: s / DASH_PERIOD, mark: [road.width, flags, s - sStart, sEnd - s] };
    const lerp = (a: number, b: number) => a + (b - a) * segT;
    const half = lerp(Math.hypot(J0.lx - J0.rx, J0.lz - J0.rz), Math.hypot(J1.lx - J1.rx, J1.lz - J1.rz)) / 2 || 1;
    const f = 0.5 + lat / (2 * half);
    const ur = lerp(J0.ur ?? 0, J1.ur ?? 0);
    const ul = lerp(J0.ul ?? 1, J1.ul ?? 1);
    const lw = lerp(J0.lw, J1.lw ?? J0.lw);
    const v = vFrom ? vFrom.sigma0 + vFrom.dir * s : s;
    return { u: ur + (ul - ur) * f, v: v / DASH_PERIOD, mark: [lw, flags, s - sStart, sEnd - s] };
  };
}

/**
 * Cross-sections of a piece, five numbers each: left x, z, right x, z and the width. `bounds`: the
 * box round every SECTIONS_PER_BLOCK of them in a row (a long road has thousands, a triangle meets
 * a few). Flat number arrays on purpose: over small [x, z] arrays of mixed kinds the engine kept
 * throwing its compiled code of splitAtSections away, which cost more than the cutting.
 */
interface Sections { data: Float64Array; bounds: Float64Array }
const SECTION_SIZE = 5;
const SECTIONS_PER_BLOCK = 12;
const NO_SECTIONS: Sections = { data: new Float64Array(0), bounds: new Float64Array(0) };

/** How far a road edge may bow off the straight between two cross-sections that are cut (m). */
const SECTION_TOLERANCE = 0.01;

/** The cross-sections of a piece at which its edges turn (or its width changes): see emitPolygon. */
function bendSections(piece: RibbonPiece): Sections {
  const { joints } = piece;
  const out: number[] = [];
  const bow = (ax: number, az: number, bx: number, bz: number, x: number, z: number) => {
    const dx = bx - ax;
    const dz = bz - az;
    return Math.abs((x - ax) * dz - (z - az) * dx) / (Math.hypot(dx, dz) || 1);
  };
  let last = 0;
  for (let i = 1; i < joints.length - 1; i++) {
    const a = joints[last];
    const b = joints[i + 1];
    let turns = false;
    for (let k = last + 1; k <= i && !turns; k++) {
      const j = joints[k];
      turns = bow(a.lx, a.lz, b.lx, b.lz, j.lx, j.lz) > SECTION_TOLERANCE || bow(a.rx, a.rz, b.rx, b.rz, j.rx, j.rz) > SECTION_TOLERANCE;
    }
    if (!turns) continue;
    const j = joints[i];
    const w = Math.hypot(j.lx - j.rx, j.lz - j.rz);
    if (w >= 0.1) out.push(j.lx, j.lz, j.rx, j.rz, w);
    last = i;
  }
  const data = Float64Array.from(out);
  const blocks = Math.ceil(data.length / (SECTION_SIZE * SECTIONS_PER_BLOCK));
  const bounds = new Float64Array(blocks * 4);
  for (let b = 0; b < blocks; b++) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const end = Math.min(data.length, (b + 1) * SECTION_SIZE * SECTIONS_PER_BLOCK);
    for (let k = b * SECTION_SIZE * SECTIONS_PER_BLOCK; k < end; k += SECTION_SIZE) {
      minX = Math.min(minX, data[k], data[k + 2]);
      maxX = Math.max(maxX, data[k], data[k + 2]);
      minZ = Math.min(minZ, data[k + 1], data[k + 3]);
      maxZ = Math.max(maxZ, data[k + 1], data[k + 3]);
    }
    bounds.set([minX, maxX, minZ, maxZ], b * 4);
  }
  return { data, bounds };
}

/** Cuts convex polygons along one cross-section (numbers k.. of `data`). */
function cutAtSection(polys: Array<Array<[number, number]>>, data: Float64Array, k: number): Array<Array<[number, number]>> {
  const rx = data[k + 2];
  const rz = data[k + 3];
  const wx = data[k] - rx;
  const wz = data[k + 1] - rz;
  const w = data[k + 4];
  const next: Array<Array<[number, number]>> = [];
  for (const p of polys) {
    // Signed distance from the section; a corner on it (the road edge's own vertex) counts as on it
    const d = new Float64Array(p.length);
    let neg = false;
    let pos = false;
    for (let i = 0; i < p.length; i++) {
      const v = ((p[i][0] - rx) * wz - (p[i][1] - rz) * wx) / w;
      if (Math.abs(v) < 2e-3) continue;
      d[i] = v;
      if (v < 0) neg = true;
      else pos = true;
    }
    if (!neg || !pos) {
      next.push(p);
      continue;
    }
    const below: Array<[number, number]> = [];
    const above: Array<[number, number]> = [];
    let within = true;
    for (let i = 0; i < p.length; i++) {
      const n = (i + 1) % p.length;
      let q: [number, number] | null = d[i] === 0 ? p[i] : null;
      if (d[i] <= 0) below.push(p[i]);
      if (d[i] >= 0) above.push(p[i]);
      if (d[i] * d[n] < 0) {
        const t = d[i] / (d[i] - d[n]);
        q = [p[i][0] + (p[n][0] - p[i][0]) * t, p[i][1] + (p[n][1] - p[i][1]) * t];
        below.push(q);
        above.push(q);
      }
      // The section's line beyond the road's edges may meet another part of a tight bend
      if (q) {
        const along = ((q[0] - rx) * wx + (q[1] - rz) * wz) / w;
        if (along < -0.05 || along > w + 0.05) within = false;
      }
    }
    if (!within || below.length < 3 || above.length < 3) next.push(p);
    else next.push(below, above);
  }
  return next;
}

/** Cuts a triangle along the cross-sections that run through it. */
function splitAtSections(tri: Array<[number, number]>, { data, bounds }: Sections): Array<Array<[number, number]>> {
  let polys = [tri];
  const ax = tri[0][0];
  const az = tri[0][1];
  const bx = tri[1][0];
  const bz = tri[1][1];
  const cx = tri[2][0];
  const cz = tri[2][1];
  // A cut counts only within the section itself (5 cm over, see `within`): the far ones drop out
  const minX = Math.min(ax, bx, cx) - 0.06;
  const maxX = Math.max(ax, bx, cx) + 0.06;
  const minZ = Math.min(az, bz, cz) - 0.06;
  const maxZ = Math.max(az, bz, cz) + 0.06;
  for (let b = 0; b < bounds.length; b += 4) {
    if (bounds[b + 1] < minX || bounds[b] > maxX || bounds[b + 3] < minZ || bounds[b + 2] > maxZ) continue;
    const start = (b / 4) * SECTION_SIZE * SECTIONS_PER_BLOCK;
    const end = Math.min(data.length, start + SECTION_SIZE * SECTIONS_PER_BLOCK);
    for (let k = start; k < end; k += SECTION_SIZE) {
      const lx = data[k];
      const lz = data[k + 1];
      const rx = data[k + 2];
      const rz = data[k + 3];
      if ((lx < minX && rx < minX) || (lx > maxX && rx > maxX) || (lz < minZ && rz < minZ) || (lz > maxZ && rz > maxZ)) continue;
      // Most triangles lie wholly to one side
      const wx = lx - rx;
      const wz = lz - rz;
      const eps = 2e-3 * data[k + 4];
      const da = (ax - rx) * wz - (az - rz) * wx;
      const db = (bx - rx) * wz - (bz - rz) * wx;
      const dc = (cx - rx) * wz - (cz - rz) * wx;
      if (Math.min(da, db, dc) >= -eps || Math.max(da, db, dc) <= eps) continue;
      polys = cutAtSection(polys, data, k);
    }
  }
  return polys;
}

/** Splits convex polygons along the lines value(x, z) = k * step. */
function splitAlong(polys: Array<Array<[number, number]>>, value: (p: [number, number]) => number, step: number) {
  const out: Array<Array<[number, number]>> = [];
  for (const poly of polys) {
    let rest = poly;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of poly) {
      const v = value(p);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    for (let k = Math.floor(lo / step) + 1; k * step < hi; k++) {
      const c = k * step;
      const below: Array<[number, number]> = [];
      const above: Array<[number, number]> = [];
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        const b = rest[(i + 1) % rest.length];
        const va = value(a) - c;
        const vb = value(b) - c;
        if (va <= 0) below.push(a);
        if (va >= 0) above.push(a);
        if ((va < 0 && vb > 0) || (va > 0 && vb < 0)) {
          const t = va / (va - vb);
          const q: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          below.push(q);
          above.push(q);
        }
      }
      if (below.length >= 3) out.push(below);
      rest = above;
      if (rest.length < 3) break;
    }
    if (rest.length >= 3) out.push(rest);
  }
  return out;
}

/**
 * How far a flat asphalt triangle may lie off the ground it is draped on before it is cut (m).
 * `under` it, the terrain would show through in the end (the lift is 10 cm). `over` it, the tyres,
 * which stand on the draped ground, are in the asphalt: that shows at once, so it is kept to what
 * a loaded tyre squashes.
 */
const CUT_TOLERANCE = { under: 0.02, over: 0.005 };
const offGround = (groundAbove: number): boolean => groundAbove > CUT_TOLERANCE.under || groundAbove < -CUT_TOLERANCE.over;

/** Where the edge p-q crosses the lattice lines and cell diagonals: is the ground off its chord there? */
function edgeBends(p: [number, number], q: [number, number], yp: number, yq: number, ground: (x: number, z: number) => number): boolean {
  for (const f of LATTICE_LINES) {
    const vp = f(p);
    const vq = f(q);
    for (let k = Math.floor(Math.min(vp, vq) / LATTICE) + 1; k * LATTICE < Math.max(vp, vq); k++) {
      const t = (k * LATTICE - vp) / (vq - vp);
      if (offGround(ground(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t) - yp - (yq - yp) * t)) return true;
    }
  }
  return false;
}
const LATTICE_LINES = [(r: [number, number]) => r[0], (r: [number, number]) => r[1], (r: [number, number]) => r[0] + r[1]];

/** Whether the draped ground is off the plane through a triangle's corners at a lattice vertex inside it. */
function insideBends(tri: Array<[number, number]>, ground: (x: number, z: number) => number, ya: number, yb: number, yc: number): boolean {
  const [a, b, c] = tri;
  const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  if (Math.abs(det) < 1e-9) return false;
  const maxX = Math.max(a[0], b[0], c[0]);
  const maxZ = Math.max(a[1], b[1], c[1]);
  for (let gx = Math.ceil(Math.min(a[0], b[0], c[0]) / LATTICE); gx * LATTICE <= maxX; gx++) {
    for (let gz = Math.ceil(Math.min(a[1], b[1], c[1]) / LATTICE); gz * LATTICE <= maxZ; gz++) {
      const x = gx * LATTICE;
      const z = gz * LATTICE;
      const l1 = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (z - a[1])) / det;
      const l2 = ((b[0] - a[0]) * (z - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
      if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue;
      if (offGround(ground(x, z) - ya - (yb - ya) * l1 - (yc - ya) * l2)) return true;
    }
  }
  return false;
}

/**
 * Triangulates one polygon (outer ring + holes) into acc. Earcut's triangles are cut along the
 * terrain mesh's lattice lines and cell diagonals (x = 5k, z = 5k, x + z = 5k: global lines, so
 * neighbouring triangles and regions are cut at the same points) wherever the terrain bends
 * more than CUT_TOLERANCE inside one: the asphalt then keeps its lift above the drawn terrain,
 * which is the surface every mover stands on, and flat ground keeps Earcut's few large triangles.
 * A cut point on an edge that itself needed no cut stays on the edge's chord: the triangle on its
 * other side may be whole, and a vertex beside its straight edge would open a bright hairline.
 *
 * Before that they are cut along `sections`, the carriageway's cross-sections where it bends. The
 * painted lines are interpolated over each triangle, and Earcut's have all three corners on the
 * road's edges: one reaching over several sections of a bend drew its lines torn and displaced.
 */
function* emitPolygon(acc: SurfaceAccumulator, poly: Ring[], ground: (x: number, z: number) => number, attr: Attr, sections: Sections): Generator<unknown, void, unknown> {
  const data: number[] = [];
  const holes: number[] = [];
  const verts: Array<[number, number]> = [];
  poly.forEach((r, i) => {
    const closed = r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1];
    const n = r.length - (closed ? 1 : 0);
    if (n < 3) return;
    if (i > 0) holes.push(verts.length);
    for (let k = 0; k < n; k++) {
      data.push(r[k][0], r[k][1]);
      verts.push([r[k][0], r[k][1]]);
    }
  });
  if (verts.length < 3) return;
  const tris = Earcut.triangulate(data, holes, 2);
  // Millimetres, packed into one number (the map is far smaller than the 33 km this holds)
  const key = (p: [number, number]) => (Math.round(p[0] * 1000) + 0x2000000) * 0x4000000 + Math.round(p[1] * 1000) + 0x2000000;
  // One slot per point: its height and, once a triangle uses it, its vertex
  const slots = new Map<number, number>();
  const heights: number[] = [];
  const ids: number[] = [];
  const slot = (p: [number, number]) => {
    const k = key(p);
    let n = slots.get(k);
    if (n === undefined) {
      slots.set(k, (n = heights.length));
      heights.push(ground(p[0], p[1]));
      ids.push(-1);
    }
    return n;
  };
  const vertexAt = (p: [number, number], n: number) => {
    if (ids[n] < 0) {
      const a = attr(p[0], p[1]);
      ids[n] = acc.vertex(p[0], p[1], () => heights[n], a.u, a.v, a.mark, true);
    }
    return ids[n];
  };
  const h = (p: [number, number]) => heights[slot(p)];
  const vid = (p: [number, number]) => vertexAt(p, slot(p));
  let emitted = 0;
  const emit = (a: number, b: number, c: number) => {
    emitted++;
    if (a !== b && b !== c && a !== c) acc.tri(a, b, c);
  };
  /** Puts the points cut into a triangle's straight edges on those edges (before the ground is read there). */
  const ontoChords = (tri: Array<[number, number]>, ys: number[], bends: boolean[], pieces: Array<Array<[number, number]>>) => {
    if (bends[0] && bends[1] && bends[2]) return;
    for (const piece of pieces) for (const p of piece) {
      const k = key(p);
      if (slots.has(k)) continue;
      for (let e = 0; e < 3; e++) {
        if (bends[e]) continue;
        const [px, pz] = tri[e];
        const [qx, qz] = tri[(e + 1) % 3];
        const l2 = (qx - px) ** 2 + (qz - pz) ** 2;
        const t = l2 > 0 ? ((p[0] - px) * (qx - px) + (p[1] - pz) * (qz - pz)) / l2 : 0;
        if (t > 0 && t < 1 && Math.hypot(px + (qx - px) * t - p[0], pz + (qz - pz) * t - p[1]) < 1e-4) {
          slots.set(k, heights.length);
          heights.push(ys[e] + (ys[(e + 1) % 3] - ys[e]) * t);
          ids.push(-1);
          break;
        }
      }
    }
  };
  const edges = (tri: Array<[number, number]>, ys: number[]) => tri.map((p, e) => edgeBends(p, tri[(e + 1) % 3], ys[e], ys[(e + 1) % 3], ground));
  const drape = (tri: Array<[number, number]>) => {
    const corners = [slot(tri[0]), slot(tri[1]), slot(tri[2])];
    const ys = [heights[corners[0]], heights[corners[1]], heights[corners[2]]];
    const bends = edges(tri, ys);
    if (!bends.includes(true) && !insideBends(tri, ground, ys[0], ys[1], ys[2])) {
      emit(vertexAt(tri[0], corners[0]), vertexAt(tri[1], corners[1]), vertexAt(tri[2], corners[2]));
      return;
    }
    let pieces = splitAlong([tri], (p) => p[0], LATTICE);
    pieces = splitAlong(pieces, (p) => p[1], LATTICE);
    pieces = splitAlong(pieces, (p) => p[0] + p[1], LATTICE);
    ontoChords(tri, ys, bends, pieces);
    for (const piece of pieces) {
      const at = piece.map(vid);
      for (let k = 1; k < at.length - 1; k++) emit(at[0], at[k], at[k + 1]);
    }
  };
  for (let t = 0; t < tris.length; t += 3) {
    if (emitted >= TRIS_PER_SLICE) {
      emitted = 0;
      yield;
    }
    const tri: Array<[number, number]> = [verts[tris[t]], verts[tris[t + 1]], verts[tris[t + 2]]];
    const cells = splitAtSections(tri, sections);
    if (cells.length > 1) {
      const ys = tri.map(h);
      ontoChords(tri, ys, edges(tri, ys), cells);
    }
    for (const cell of cells) for (let k = 1; k < cell.length - 1; k++) drape([cell[0], cell[k], cell[k + 1]]);
  }
}

/**
 * Which squares (CHUNK_SIZE) a streamed chunk draws: its own, plus squares that have road area
 * but no chunk file of their own (their area goes to the lowest-keyed available chunk whose ways
 * reach into them). Each square is drawn by exactly one chunk, so nothing is drawn twice.
 */
const squareDrawers = new WeakMap<RoadAreas, Map<string, string>>();
export function chunkSquares(areas: RoadAreas, cx: number, cz: number, size: number, available: Set<string>): Rect[] {
  let drawers = squareDrawers.get(areas);
  if (!drawers) {
    drawers = new Map();
    for (const o of areas.owners) {
      const home = areas.roads[o.pi].points[0];
      const homeKey = `${Math.floor(home[0] / size)}_${Math.floor(home[1] / size)}`;
      for (let gx = Math.floor(o.minX / size); gx <= Math.floor(o.maxX / size); gx++) {
        for (let gz = Math.floor(o.minZ / size); gz <= Math.floor(o.maxZ / size); gz++) {
          const sq = `${gx}_${gz}`;
          if (available.has(sq)) {
            drawers.set(sq, sq);
            continue;
          }
          if (!available.has(homeKey)) continue;
          const cur = drawers.get(sq);
          if (cur === undefined || homeKey < cur) drawers.set(sq, homeKey);
        }
      }
    }
    squareDrawers.set(areas, drawers);
  }
  const me = `${cx}_${cz}`;
  const rects: Rect[] = [];
  for (const [sq, d] of drawers) {
    if (d !== me) continue;
    const [gx, gz] = sq.split('_').map(Number);
    rects.push({ minX: gx * size, minZ: gz * size, maxX: (gx + 1) * size, maxZ: (gz + 1) * size });
  }
  return rects;
}
