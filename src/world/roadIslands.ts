import * as THREE from 'three';
import polygonClipping, { type MultiPolygon, type Ring } from 'polygon-clipping';
import { Earcut } from 'three/src/extras/Earcut.js';
import { getTerrainHeight } from './mapData';
import { meshDraped } from './roadSurface';
import { GeoAccumulator, type RaisedStripArgs, pavementMaterials } from './RoadBuilder';
import { type NetworkRoad, type RibbonJoint, type RoadLayout, junctionPolygons, ribbonPieces } from './roadNetwork';

/**
 * Splitter islands: the ground the area surface (roadSurface.ts) leaves between a pair of
 * one-way carriageways, built as a real kerbed island. One rule set for the core and every
 * streamed chunk:
 *  - outline: between the two carriageways' inner asphalt edges, minus every piece of asphalt
 *    near it (crossing roads, the roundabout ring), so it starts at the nose the taper leaves
 *    and ends at the ring's edge;
 *  - a concrete kerb all round (the pavements' kerb material), the top 15 cm above the asphalt:
 *    kostka on a narrow island (< 2.4 m or < 30 m²), grass on a wider one;
 *  - raised strips along its spine (registerRaisedStrip()), so every mover reads it: a car or a
 *    bike bumps up onto it, a walker steps up; NPC traffic keeps to the carriageways' centrelines,
 *    which never cross it.
 */

export interface RoadIsland {
  pair: number;
  outline: Array<[number, number]>;
  area: number;
  /** Centre of the outline (which chunk draws it). */
  cx: number;
  cz: number;
  /** Midline samples between the two carriageways with the island's half-width there. */
  spine: Array<{ x: number; z: number; half: number }>;
  kostka: boolean;
}

const cache = new WeakMap<RoadLayout, RoadIsland[]>();

/** Inner asphalt edge of one side of a pair, in chain order from its start. */
function innerEdge(layout: RoadLayout, roads: NetworkRoad[], side: { roads: number[]; fwd: boolean[] }): Array<[number, number]> {
  const pieces = ribbonPieces(layout, roads);
  const out: Array<[number, number]> = [];
  side.roads.forEach((r, k) => {
    const outerIsL = (roads[r].lane?.outer ?? 1) === 1;
    const joints: RibbonJoint[] = [];
    for (const pc of pieces[r]) for (const j of pc.joints) joints.push(j);
    if (!side.fwd[k]) joints.reverse();
    for (const j of joints) {
      const p: [number, number] = outerIsL ? [j.rx, j.rz] : [j.lx, j.lz];
      const q = out[out.length - 1];
      if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) > 0.05) out.push(p);
    }
  });
  return out;
}

function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return Math.abs(a) / 2;
}

function inRing(x: number, z: number, r: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i];
    const [xj, zj] = r[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

function nearest(x: number, z: number, line: Array<[number, number]>): { d: number; p: [number, number] } {
  let d = Infinity;
  let p: [number, number] = line[0];
  for (let i = 0; i < line.length - 1; i++) {
    const [x1, z1] = line[i];
    const [x2, z2] = line[i + 1];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / (dx * dx + dz * dz || 1e-9)));
    const q: [number, number] = [x1 + dx * t, z1 + dz * t];
    const e = Math.hypot(x - q[0], z - q[1]);
    if (e < d) {
      d = e;
      p = q;
    }
  }
  return { d, p };
}

/** The islands of a network (computed once per layout). */
export function roadIslands(layout: RoadLayout, roads: NetworkRoad[]): RoadIsland[] {
  const hit = cache.get(layout);
  if (hit) return hit;
  const islands: RoadIsland[] = [];
  const pieces = ribbonPieces(layout, roads);
  // Every asphalt outline (ribbon pieces, junction polygons, fillet patches), in a 50 m grid
  const outlines: Array<{ ring: Ring; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  const addOutline = (ring: Ring) => {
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
    outlines.push({ ring, minX, maxX, minZ, maxZ });
  };
  pieces.forEach((list) =>
    list.forEach((pc) => {
      const ring: Ring = pc.joints.map((j) => [j.lx, j.lz] as [number, number]);
      for (let i = pc.joints.length - 1; i >= 0; i--) ring.push([pc.joints[i].rx, pc.joints[i].rz]);
      addOutline(ring);
    })
  );
  for (const node of layout.nodes) for (const poly of junctionPolygons(node)) addOutline(poly.map(([x, z]) => [x, z] as [number, number]));

  layout.pairs.forEach((pair, id) => {
    const [ea, eb] = pair.sides.map((side) => innerEdge(layout, roads, side));
    if (ea.length < 2 || eb.length < 2) return;
    const ring: Ring = [...ea, ...[...eb].reverse()];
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
    const near = outlines.filter((o) => o.maxX >= minX - 1 && o.minX <= maxX + 1 && o.maxZ >= minZ - 1 && o.minZ <= maxZ + 1);
    let left: MultiPolygon;
    const q = 1000;
    const snap = (r: Ring): Ring => r.map(([x, z]) => [Math.round(x * q) / q, Math.round(z * q) / q]);
    try {
      left = polygonClipping.difference([snap(ring)], ...near.map((o) => [snap(o.ring)]));
    } catch {
      return;
    }
    for (const poly of left) {
      const outer = poly[0].slice(0, -1).map(([x, z]) => [x, z] as [number, number]);
      const area = ringArea(poly[0]) - poly.slice(1).reduce((s, h) => s + ringArea(h), 0);
      if (outer.length < 3 || area < 2) continue;
      // Between the pair: it touches both carriageways (not a sliver cut off beyond the ring)
      const touches = (edge: Array<[number, number]>) => outer.some(([x, z]) => nearest(x, z, edge).d < 0.3);
      if (!touches(ea) || !touches(eb)) continue;
      const spine: RoadIsland['spine'] = [];
      let maxHalf = 0;
      // Samples along the longer edge every ~1.5 m
      const edge = ea.length >= eb.length ? ea : eb;
      const other = edge === ea ? eb : ea;
      for (let i = 0; i < edge.length - 1; i++) {
        const [x1, z1] = edge[i];
        const [x2, z2] = edge[i + 1];
        const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 1.5));
        for (let k = 0; k < n; k++) {
          const ax = x1 + ((x2 - x1) * k) / n;
          const az = z1 + ((z2 - z1) * k) / n;
          const { p } = nearest(ax, az, other);
          const mx = (ax + p[0]) / 2;
          const mz = (az + p[1]) / 2;
          if (!inRing(mx, mz, outer)) continue;
          const half = Math.hypot(ax - p[0], az - p[1]) / 2;
          maxHalf = Math.max(maxHalf, half);
          spine.push({ x: mx, z: mz, half });
        }
      }
      let cx = 0;
      let cz = 0;
      for (const [x, z] of outer) {
        cx += x;
        cz += z;
      }
      islands.push({
        pair: id,
        outline: outer,
        area,
        cx: cx / outer.length,
        cz: cz / outer.length,
        spine,
        kostka: maxHalf < 1.2 || area < 30,
      });
    }
  });
  cache.set(layout, islands);
  return islands;
}

let grassMat: THREE.MeshStandardMaterial | null = null;
/** Mown grass on a wide island (the roundabouts' planted islands are the same green). */
function islandGrass(): THREE.MeshStandardMaterial {
  if (!grassMat) {
    grassMat = new THREE.MeshStandardMaterial({ color: 0x55803a, roughness: 0.95 });
    grassMat.name = 'island-grass';
  }
  return grassMat;
}

/** Hidden stand-ins so prewarmLightShaderVariants() compiles the island's materials. */
export function islandStandIns(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'island-prewarm';
  const tiny = new THREE.BoxGeometry(0.01, 0.01, 0.01);
  for (const shadow of [true, false]) {
    const m = new THREE.Mesh(tiny, islandGrass());
    m.receiveShadow = shadow;
    g.add(m);
  }
  g.visible = false;
  return g;
}

export interface IslandBuild {
  group: THREE.Group;
  strips: RaisedStripArgs[];
  count: number;
}

/** Kerb 15 cm above the asphalt, island top a little below the kerb's top (as a pavement). */
const KERB_W = 0.2;

/**
 * Meshes and raised strips of the given islands. `roadLift`: the asphalt's height above the
 * terrain where these islands lie (core 0.1, streamed roads a little more).
 */
export function buildIslands(list: RoadIsland[], roadLift: number): IslandBuild {
  const out = { build: null as IslandBuild | null };
  const it = buildIslandsSteps(list, roadLift, out);
  while (!it.next().done) {
    // all at once (the core, during loading)
  }
  return out.build!;
}

/** buildIslands() in slices for the streaming scheduler: a step per island. */
export function* buildIslandsSteps(list: RoadIsland[], roadLift: number, out: { build: IslandBuild | null }): Generator<unknown, void, unknown> {
  const group = new THREE.Group();
  group.name = 'road-islands';
  const kerbs = new GeoAccumulator();
  const kostka = new GeoAccumulator();
  const grass = new GeoAccumulator();
  const strips: RaisedStripArgs[] = [];
  // As a pavement (RoadBuilder.buildPavementSteps): kerb and top level, 12 cm above the asphalt
  // as drawn (on the terrain mesh), the kerb's foot below it
  const road = meshDraped((x, z) => getTerrainHeight(x, z) + roadLift);
  const RISE = 0.12;
  const kerbH = roadLift + RISE;
  for (const isl of list) {
    yield;
    const r = isl.outline;
    // One winding for every island
    let s2 = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) s2 += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
    const ring = s2 > 0 ? r : [...r].reverse();
    const n = ring.length;
    // Which side of the outline's left normals the island lies on
    const fx = ring[1][0] - ring[0][0];
    const fz = ring[1][1] - ring[0][1];
    const fl = Math.hypot(fx, fz) || 1;
    const sgn = inRing((ring[0][0] + ring[1][0]) / 2 - (fz / fl) * 0.05, (ring[0][1] + ring[1][1]) / 2 + (fx / fl) * 0.05, ring) ? 1 : -1;
    const secs: Array<{ ax: number; az: number; bx: number; bz: number; s: number; ya: number; yb: number; fa: number; fb: number }> = [];
    let s = 0;
    for (let i = 0; i <= n; i++) {
      const p = ring[i % n];
      const prev = ring[(i - 1 + n) % n];
      const next = ring[(i + 1) % n];
      const e1x = p[0] - prev[0];
      const e1z = p[1] - prev[1];
      const e2x = next[0] - p[0];
      const e2z = next[1] - p[1];
      const l1 = Math.hypot(e1x, e1z) || 1;
      const l2 = Math.hypot(e2x, e2z) || 1;
      let mx = (-e1z / l1 - e2z / l2) * sgn;
      let mz = (e1x / l1 + e2x / l2) * sgn;
      const ml = Math.hypot(mx, mz) || 1;
      mx /= ml;
      mz /= ml;
      const cosHalf = Math.max(0.35, (mx * -e1z * sgn + mz * e1x * sgn) / l1);
      const w = Math.min(KERB_W / cosHalf, 0.6);
      if (i > 0) s += Math.hypot(p[0] - ring[(i - 1) % n][0], p[1] - ring[(i - 1) % n][1]);
      const y = road(p[0], p[1]);
      secs.push({ ax: p[0], az: p[1], bx: p[0] + mx * w, bz: p[1] + mz * w, s, ya: y + RISE, yb: y + RISE, fa: y - 0.18, fb: y - 0.18 });
    }
    kerbs.addPrismAbs(secs, KERB_W, 1.8, { inner: true, outer: false });

    // The top: triangulated, cut along the terrain's 5 m lattice so it follows the ground
    const data: number[] = [];
    for (const [x, z] of ring) data.push(x, z);
    const tris = Earcut.triangulate(data, [], 2);
    const acc = isl.kostka ? kostka : grass;
    for (let t = 0; t < tris.length; t += 3) {
      let polys: Array<Array<[number, number]>> = [[ring[tris[t]], ring[tris[t + 1]], ring[tris[t + 2]]]];
      for (const f of [(p: [number, number]) => p[0], (p: [number, number]) => p[1], (p: [number, number]) => p[0] + p[1]]) {
        polys = splitAlong(polys, f, 5);
      }
      for (const poly of polys) {
        const ids = poly.map(([x, z]) => acc.vertex(x, road(x, z) + RISE, z, x / 1.8, z / 1.8));
        for (let k = 1; k < ids.length - 1; k++) acc.tri(ids[0], ids[k], ids[k + 1], 0, 1, 0);
      }
    }

    // What the movers stand on
    for (let i = 0; i < isl.spine.length - 1; i++) {
      const a = isl.spine[i];
      const b = isl.spine[i + 1];
      if (Math.hypot(b.x - a.x, b.z - a.z) > 4) continue;
      const half = Math.min(a.half, b.half) - 0.02;
      if (half < 0.15) continue;
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      strips.push({
        x1: a.x, z1: a.z, x2: b.x, z2: b.z, half, height: kerbH, squareStart: false, squareEnd: false,
        top: { y1: road(a.x, a.z) + RISE, y2: road(b.x, b.z) + RISE, cross: 0, nx: -(b.z - a.z) / l, nz: (b.x - a.x) / l },
      });
    }
  }
  const { kerb, paver } = pavementMaterials();
  for (const [acc, mat, name] of [
    [kerbs, kerb, 'island-kerbs'],
    [kostka, paver, 'island-kostka'],
    [grass, islandGrass(), 'island-grass'],
  ] as const) {
    if (acc.isEmpty) continue;
    const m = new THREE.Mesh(acc.toGeometry(), mat);
    m.name = name;
    m.receiveShadow = true;
    m.castShadow = name === 'island-kerbs';
    group.add(m);
  }
  out.build = { group, strips, count: list.length };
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
