import type * as THREE from 'three';
import polygonClipping, { type MultiPolygon, type Ring } from 'polygon-clipping';
import { AVAILABLE_CHUNKS, CHUNK_SIZE, ROAD_SURFACE_LIFT, getBridgeDeckHeight, getRoadSurfaceHeight, getTerrainHeight } from './mapData';
import { type LayoutOptions, type NetworkRoad, type RoadLayout, basinRoadNetwork, basinRoads, buildRoadSurfaceSteps, computeRoadLayout, coreRoadNetwork, coreRoads, junctionOutline, ribbonPieces, ringCrossesItself } from './roadNetwork';
import { type RoadAreas, buildRoadAreaSteps, chunkSquares, meshDraped, ownerRegion, ownersIn, roadAreas } from './roadSurface';
import { roadIslands } from './roadIslands';
import { pavementsForCheck } from './StreetFurniture';
import { liftFromStrips } from './mapData';

/**
 * Map-wide road validator: `__vv.roadCheck()` in the game, `node scripts/road-check.mjs` from
 * the shell. Runs over the core network and every streamed chunk (Przegibek corridor included)
 * and reports defect classes with positions:
 *   ribbonOverlap         two drawn asphalt pieces cover the same ground (z-fighting, doubled wear)
 *   markingsCrossing      ... and both carry paint there (lines run over each other)
 *   terrainAboveAsphalt   the 5 m terrain mesh rises through the drawn surface
 *   junctionsWithoutFillet a junction corner under 160° with no kerb fillet (square corner)
 *   heightSteps           the surface jumps in height: across a seam between two pieces, or
 *                         along a way's centreline (> 0.15 m per metre)
 *   kerbKinks             the asphalt edge (and the kerb and pavement that follow it) turns
 *                         sharply where the road does not: a ribbon edge bending > 15° more than
 *                         its centreline, a one-way carriageway leaving a split at > 12° to the
 *                         two-way road's edge, or a junction whose straight-through side steps
 *                         sideways (> 0.3 m at > 20°) between two arms of different width
 *   oneway                carriageways the lane model made one-way (informational)
 *   splits                two-way roads parting into a carriageway pair (informational)
 *   regionFailures        polygon booleans that could not be resolved (drawn as plain outlines)
 * and along every drawn pavement (kerb cross-sections every ~2.5 m, lowered kerbs skipped where
 * a class is about full height):
 *   kerbGap               ground shows between the asphalt edge and the kerb (no verge is ever
 *                         planned: the kerb stands on the asphalt edge); info: gap width
 *   kerbOverAsphalt       the asphalt runs on under the kerb and pavement (> 0.3 m, hidden)
 *   pavementBelowRoad     pavement top not 8-18 cm above the asphalt next to the kerb
 *   kerbFloating          kerb top > 20 cm above the asphalt, or its foot above the asphalt
 *                         (a gap under it)
 *   kerbBuried            kerb top < 3 cm above the asphalt, or the terrain mesh over it
 *   terrainAbovePavement  the 5 m terrain mesh rises through the pavement's top
 *   pavementMoverMismatch where a foot or wheel stands on the pavement (its raised strip) is
 *                         > 3 cm off the drawn top
 *   pavementCrossSlope    the pavement climbs > 8 % across with the ground rising beside it
 *                         (informational: it is cut into a slope rather than buried by it)
 * `mode: 'legacy'` checks the old per-way ribbons (for before / after comparisons);
 * `mode: 'checkpoint1'` the area surface with the lane model but no tapers or added fillets.
 */

export interface RoadDefect {
  x: number;
  z: number;
  /** samples / m² / count behind this place */
  n: number;
  info?: string;
}

export type RoadCheckMode = 'area' | 'legacy' | 'checkpoint1';

export interface RoadCheckReport {
  mode: RoadCheckMode;
  ms: number;
  counts: Record<string, number>;
  places: Record<string, RoadDefect[]>;
}

const STREAMED_ROAD_LIFT = ROAD_SURFACE_LIFT.main + 0.04; // as WorldStreamer.ts

interface Net {
  name: 'core' | 'basin';
  layout: RoadLayout;
  roads: NetworkRoad[];
  areas: RoadAreas;
  bridge: (pi: number) => boolean;
  groundForRoad: (pi: number) => (x: number, z: number) => number;
  groundForNode: (bridgeArm: boolean) => (x: number, z: number) => number;
}

function nets(mode: RoadCheckMode): Net[] {
  // Earlier builders: the same data laid out as they did it
  const opts: LayoutOptions | null = mode === 'legacy' ? { laneModel: false } : mode === 'checkpoint1' ? { tapers: false, fillets: false, kerbFixes: false } : null;
  const fresh = (roads: NetworkRoad[], o: LayoutOptions) => computeRoadLayout(roads, o);
  const core = opts ? (() => {
    const roads = coreRoads();
    return { roads, layout: fresh(roads, opts) };
  })() : coreRoadNetwork();
  const basin = opts ? (() => {
    const b = basinRoads();
    return { ...b, layout: fresh(b.roads, opts) };
  })() : basinRoadNetwork();
  const terrainRoad = (x: number, z: number) => getTerrainHeight(x, z) + STREAMED_ROAD_LIFT;
  const deckRoad = (x: number, z: number) => {
    const deck = getBridgeDeckHeight(x, z);
    return deck !== null ? deck + STREAMED_ROAD_LIFT - ROAD_SURFACE_LIFT.main : terrainRoad(x, z);
  };
  return [
    {
      name: 'core',
      layout: core.layout,
      roads: core.roads,
      areas: roadAreas(core.layout, core.roads),
      bridge: () => false,
      groundForRoad: () => getRoadSurfaceHeight,
      groundForNode: () => getRoadSurfaceHeight,
    },
    {
      name: 'basin',
      layout: basin.layout,
      roads: basin.roads,
      areas: roadAreas(basin.layout, basin.roads, (pi) => basin.bridge[pi] || !!basin.roads[pi].ring),
      bridge: (pi) => basin.bridge[pi],
      groundForRoad: (pi) => (basin.bridge[pi] ? deckRoad : terrainRoad),
      groundForNode: (b) => (b ? deckRoad : terrainRoad),
    },
  ];
}

/** The chunk a streamed way is stored in: the one of its first point. */
function homeChunk(road: NetworkRoad): string {
  return `${Math.floor(road.points[0][0] / CHUNK_SIZE)}_${Math.floor(road.points[0][1] / CHUNK_SIZE)}`;
}

function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return Math.abs(a) / 2;
}
function multiArea(m: MultiPolygon): { area: number; x: number; z: number } {
  let area = 0;
  let x = 0;
  let z = 0;
  for (const poly of m) {
    poly.forEach((r, i) => {
      const a = ringArea(r) * (i === 0 ? 1 : -1);
      area += a;
      if (i === 0 && r.length) {
        x += r[0][0] * Math.abs(a);
        z += r[0][1] * Math.abs(a);
      }
    });
  }
  const w = Math.max(1e-9, Math.abs(area));
  return { area, x: x / w, z: z / w };
}

/** Collects defect positions into places (one per ~25 m). */
class Places {
  list: RoadDefect[] = [];
  samples = 0;
  add(x: number, z: number, n = 1, info?: string): void {
    this.samples += n;
    const p = this.list.find((q) => Math.abs(q.x - x) < 25 && Math.abs(q.z - z) < 25);
    if (p) p.n += n;
    else this.list.push({ x: Math.round(x), z: Math.round(z), n, info });
  }
}

/** Height of the rendered 5 m terrain mesh (PlaneGeometry cells: faces (a, b, d) and (b, c, d)). */
function terrainMeshHeight(cache: Map<number, number>, x: number, z: number): number {
  const L = 5;
  const ix = Math.floor(x / L);
  const iz = Math.floor(z / L);
  const h = (i: number, k: number) => {
    const key = i * 100003 + k;
    let v = cache.get(key);
    if (v === undefined) cache.set(key, (v = getTerrainHeight(i * L, k * L)));
    return v;
  };
  const fx = x / L - ix;
  const fz = z / L - iz;
  const h00 = h(ix, iz);
  const h10 = h(ix + 1, iz);
  const h01 = h(ix, iz + 1);
  const h11 = h(ix + 1, iz + 1);
  if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}

function checkGeometry(geo: THREE.BufferGeometry, terrain: Places, seams: Places, cache: Map<number, number>): void {
  const p = geo.getAttribute('position').array as ArrayLike<number>;
  const idx = geo.index!.array as ArrayLike<number>;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3;
    const b = idx[t + 1] * 3;
    const c = idx[t + 2] * 3;
    for (const [wa, wb, wc] of [
      [1 / 3, 1 / 3, 1 / 3],
      [0.5, 0.5, 0],
      [0, 0.5, 0.5],
      [0.5, 0, 0.5],
    ]) {
      const x = p[a] * wa + p[b] * wb + p[c] * wc;
      const y = p[a + 1] * wa + p[b + 1] * wb + p[c + 1] * wc;
      const z = p[a + 2] * wa + p[b + 2] * wb + p[c + 2] * wc;
      if (getBridgeDeckHeight(x, z) !== null) continue;
      const above = terrainMeshHeight(cache, x, z) - y;
      if (above > 0.005) terrain.add(x, z, 1, `${above.toFixed(2)} m`);
    }
  }
  // Vertices on the same spot at different heights: a step (or a crack) in the surface
  const at = new Map<string, number[]>();
  for (let i = 0; i < p.length; i += 3) {
    const k = `${Math.round(p[i] * 50)},${Math.round(p[i + 2] * 50)}`;
    const l = at.get(k);
    if (l) l.push(p[i + 1]);
    else at.set(k, [p[i + 1]]);
  }
  for (const [k, ys] of at) {
    if (ys.length < 2) continue;
    const d = Math.max(...ys) - Math.min(...ys);
    if (d > 0.05) {
      const [x, z] = k.split(',').map((v) => Number(v) / 50);
      seams.add(x, z, 1, `${d.toFixed(2)} m`);
    }
  }
}

export function roadCheck(opts: { mode?: RoadCheckMode; places?: number } = {}): RoadCheckReport {
  const mode = opts.mode ?? 'area';
  const t0 = performance.now();
  const overlap = new Places();
  const crossing = new Places();
  const terrain = new Places();
  const steps = new Places();
  const fillets = new Places();
  const kinks = new Places();
  const cache = new Map<number, number>();
  let oneway = 0;
  let splits = 0;
  let islands = 0;
  const islandPlaces = new Places();
  const islandStrips = new Places();
  let failures = 0;

  for (const net of nets(mode)) {
    const { layout, roads, areas } = net;
    oneway += roads.filter((r) => r.oneway).length;
    splits += layout.nodes.filter((n) => n.kind === 'split').length;
    // Islands: between every pair, with raised strips covering them (movers read them)
    if (mode === 'area') {
      const list = roadIslands(layout, roads);
      islands += list.length;
      for (const isl of list) {
        islandPlaces.add(isl.cx, isl.cz, Math.round(isl.area), `${isl.kostka ? 'kostka' : 'grass'} ${Math.round(isl.area)} m²`);
        if (isl.spine.length < 2) islandStrips.add(isl.cx, isl.cz, 1, 'no spine');
      }
    }
    const painted = (k: number) => {
      const o = areas.owners[k];
      return o.kind === 'piece' ? roads[o.pi].painted : false;
    };

    // 1-2. Overlaps between drawn pieces (outside junctions in the legacy mode)
    const junctions = areas.owners.map((o, k) => (o.kind === 'node' ? k : -1)).filter((k) => k >= 0);
    const isJ = new Set(junctions);
    for (let k = 0; k < areas.owners.length; k++) {
      const o = areas.owners[k];
      for (const j of ownersIn(areas, o.minX, o.minZ, o.maxX, o.maxZ)) {
        if (j <= k) continue;
        let inter: MultiPolygon;
        try {
          if (mode !== 'legacy') {
            inter = polygonClipping.intersection(ownerRegion(areas, k), ownerRegion(areas, j));
          } else {
            if (isJ.has(k) && isJ.has(j)) continue;
            inter = polygonClipping.intersection([o.outline], [areas.owners[j].outline]);
            if (inter.length) {
              const near = ownersIn(areas, o.minX, o.minZ, o.maxX, o.maxZ).filter((q) => isJ.has(q) && q !== k && q !== j);
              if (near.length) inter = polygonClipping.difference(inter, ...near.map((q) => [areas.owners[q].outline]));
            }
          }
        } catch {
          continue;
        }
        if (!inter.length) continue;
        const m = multiArea(inter);
        if (m.area < 0.3) continue;
        overlap.add(m.x, m.z, Math.round(m.area));
        if (painted(k) && painted(j)) crossing.add(m.x, m.z, Math.round(m.area));
      }
    }

    // 3. Junction corners without a kerb fillet
    for (const node of layout.nodes) {
      if (node.kind !== 'junction') continue;
      const bare = node.corners.filter((c) => c.phi < (160 * Math.PI) / 180 && !c.fillet).length;
      if (bare) fillets.add(node.x, node.z, bare, node.capped ? 'capped' : undefined);
    }

    // 3b. Kerb-line kinks
    checkKinks(layout, roads, kinks);

    // 4. Height steps along centrelines
    layout.centrelines.forEach((line, pi) => {
      const g = net.groundForRoad(pi);
      for (let i = 0; i < line.length - 1; i++) {
        const [x1, z1] = line[i];
        const [x2, z2] = line[i + 1];
        const L = Math.hypot(x2 - x1, z2 - z1);
        let prev = g(x1, z1);
        for (let s = 1; s <= L; s += 1) {
          const x = x1 + ((x2 - x1) * s) / L;
          const z = z1 + ((z2 - z1) * s) / L;
          const y = g(x, z);
          if (Math.abs(y - prev) > 0.15) steps.add(x, z, 1, `${(y - prev).toFixed(2)} m/m`);
          prev = y;
        }
      }
    });

    // 5. The built surface: terrain through it, seams at different heights
    const opt = {
      groundForRoad: net.groundForRoad,
      groundForNode: (node: { arms: Array<{ pi: number }> }) => net.groundForNode(node.arms.some((a) => net.bridge(a.pi))),
    };
    const run = (it: Generator<unknown, void, unknown>) => {
      while (!it.next().done) {
        // all at once
      }
    };
    if (mode === 'legacy') {
      const out = { geo: null as THREE.BufferGeometry | null };
      run(buildRoadSurfaceSteps(layout, roads, opt, out));
      if (out.geo) checkGeometry(out.geo, terrain, steps, cache);
      out.geo?.dispose();
    } else if (net.name === 'core') {
      const out = { geo: null as THREE.BufferGeometry | null };
      run(buildRoadAreaSteps(areas, [{ minX: -1e5, minZ: -1e5, maxX: 1e5, maxZ: 1e5 }], opt, out));
      if (out.geo) checkGeometry(out.geo, terrain, steps, cache);
      out.geo?.dispose();
    } else {
      for (const key of AVAILABLE_CHUNKS) {
        const [cx, cz] = key.split('_').map(Number);
        const out = { geo: null as THREE.BufferGeometry | null };
        run(buildRoadAreaSteps(areas, chunkSquares(areas, cx, cz, CHUNK_SIZE, AVAILABLE_CHUNKS), { ...opt, includeRibbon: (pi) => homeChunk(roads[pi]) === key && !roads[pi].ring }, out));
        if (out.geo) checkGeometry(out.geo, terrain, steps, cache);
        out.geo?.dispose();
      }
    }
    failures += areas.failures;
  }

  // 6. Kerbs and pavements, as built
  const pave = {
    kerbGap: new Places(),
    kerbOverAsphalt: new Places(),
    pavementBelowRoad: new Places(),
    kerbFloating: new Places(),
    kerbBuried: new Places(),
    terrainAbovePavement: new Places(),
    pavementMoverMismatch: new Places(),
    pavementCrossSlope: new Places(),
  };
  let pavementSections = 0;
  if (mode === 'area') {
    for (const net of nets(mode)) {
      pavementSections += checkPavements(net, cache, pave);
    }
  }

  const cap = opts.places ?? 40;
  const top = (p: Places) => p.list.sort((a, b) => b.n - a.n).slice(0, cap);
  return {
    mode,
    ms: Math.round(performance.now() - t0),
    counts: {
      ribbonOverlap: overlap.list.length,
      ribbonOverlapM2: overlap.samples,
      markingsCrossing: crossing.list.length,
      terrainAboveAsphalt: terrain.list.length,
      terrainAboveAsphaltSamples: terrain.samples,
      junctionsWithoutFillet: fillets.list.length,
      kerbKinks: kinks.list.length,
      heightSteps: steps.list.length,
      oneway,
      splits,
      islands,
      islandsWithoutStrips: islandStrips.list.length,
      regionFailures: failures,
      pavementSections,
      ...Object.fromEntries(Object.entries(pave).flatMap(([k, p]) => [[k, p.list.length], [`${k}Samples`, p.samples]])),
    },
    places: {
      ribbonOverlap: top(overlap),
      markingsCrossing: top(crossing),
      terrainAboveAsphalt: top(terrain),
      junctionsWithoutFillet: top(fillets),
      kerbKinks: top(kinks),
      heightSteps: top(steps),
      islands: top(islandPlaces),
      islandsWithoutStrips: top(islandStrips),
      ...Object.fromEntries(Object.entries(pave).map(([k, p]) => [k, top(p)])),
    },
  };
}

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function nearestOn(x: number, z: number, line: Array<[number, number]>): [number, number] {
  let best = Infinity;
  let q: [number, number] = line[0];
  for (let i = 0; i < line.length - 1; i++) {
    const [x1, z1] = line[i];
    const [x2, z2] = line[i + 1];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / (dx * dx + dz * dz || 1e-9)));
    const d = (x - x1 - dx * t) ** 2 + (z - z1 - dz * t) ** 2;
    if (d < best) {
      best = d;
      q = [x1 + dx * t, z1 + dz * t];
    }
  }
  return q;
}

/** kerbKinks: see the header. */
function checkKinks(layout: RoadLayout, roads: NetworkRoad[], kinks: Places): void {
  const pieces = ribbonPieces(layout, roads);
  const deg = Math.PI / 180;
  pieces.forEach((list, pi) => {
    if (roads[pi].render === false) return;
    const line = layout.centrelines[pi];
    for (const piece of list) {
      const J = piece.joints;
      if (J.length < 3) continue;
      const c = J.map((j) => nearestOn((j.lx + j.rx) / 2, (j.lz + j.rz) / 2, line));
      for (const side of ['l', 'r'] as const) {
        const e = J.map((j): [number, number] => (side === 'l' ? [j.lx, j.lz] : [j.rx, j.rz]));
        for (let j = 1; j < J.length - 1; j++) {
          const seg = (p: Array<[number, number]>, a: number, b: number) => [p[b][0] - p[a][0], p[b][1] - p[a][1]];
          const [e1x, e1z] = seg(e, j - 1, j);
          const [e2x, e2z] = seg(e, j, j + 1);
          const [c1x, c1z] = seg(c, j - 1, j);
          const [c2x, c2z] = seg(c, j, j + 1);
          if (Math.hypot(e1x, e1z) < 0.3 || Math.hypot(e2x, e2z) < 0.3 || Math.hypot(c1x, c1z) < 0.3 || Math.hypot(c2x, c2z) < 0.3) continue;
          const de = wrapAngle(Math.atan2(e2z, e2x) - Math.atan2(e1z, e1x));
          const dc = wrapAngle(Math.atan2(c2z, c2x) - Math.atan2(c1z, c1x));
          if (Math.abs(wrapAngle(de - dc)) > 15 * deg) kinks.add(e[j][0], e[j][1], 1, `edge ${Math.round(Math.abs(wrapAngle(de - dc)) / deg)}°`);
        }
      }
    }
  });
  for (const node of layout.nodes) {
    if (node.kind === 'split') {
      // Each carriageway's outer edge leaves along the two-way road's edge
      const t = node.trunk!;
      for (const arm of node.arms) {
        if (arm === t) continue;
        const p = pieces[arm.pi].find((q) => (arm.dir === 1 ? Math.abs(q.sStart - 0) < 0.05 : true));
        if (!p) continue;
        const J = arm.dir === 1 ? p.joints : [...p.joints].reverse();
        const pc = pieces[arm.pi][arm.dir === 1 ? 0 : pieces[arm.pi].length - 1];
        const JJ = arm.dir === 1 ? pc.joints : [...pc.joints].reverse();
        if (JJ.length < 2 || J.length < 2) continue;
        // The outer edge point of the first section is the one farther from the node
        const dl = Math.hypot(JJ[0].lx - node.x, JJ[0].lz - node.z);
        const dr = Math.hypot(JJ[0].rx - node.x, JJ[0].rz - node.z);
        const [ax, az, bx, bz] = dl > dr ? [JJ[0].lx, JJ[0].lz, JJ[1].lx, JJ[1].lz] : [JJ[0].rx, JJ[0].rz, JJ[1].rx, JJ[1].rz];
        const a = Math.atan2(bz - az, bx - ax);
        const d = Math.abs(wrapAngle(a - Math.atan2(-t.uz, -t.ux)));
        if (d > 12 * deg) kinks.add(ax, az, 1, `split ${Math.round(d / deg)}°`);
      }
    } else if (node.kind === 'junction') {
      // An outline that crosses itself (sections of arms lying over each other): the area keeps
      // whatever the crossing leaves, a notch in the kerb line
      const fold = ringCrossesItself(junctionOutline(node));
      if (fold) kinks.add(node.x, node.z, 1, 'outline folds');
      // A nearly straight side (> 120°) the polygon closes with a chord from one arm's edge to the
      // other's: where the arms differ in width (a road narrowing into a carriageway pair, ...) the
      // chord turns sharply off both edges, a step in the kerb line
      for (const corner of node.corners) {
        if (corner.fillet || corner.phi <= (120 * Math.PI) / 180) continue;
        const { a: A, b: B } = corner;
        const ax = node.x + A.ux * A.setback - A.uz * A.h;
        const az = node.z + A.uz * A.setback + A.ux * A.h;
        const bx = node.x + B.ux * B.setback + B.uz * B.h;
        const bz = node.z + B.uz * B.setback - B.ux * B.h;
        const cl = Math.hypot(bx - ax, bz - az);
        if (cl < 0.3) continue;
        const ca = Math.atan2(bz - az, bx - ax);
        const t1 = Math.abs(wrapAngle(ca - Math.atan2(-A.uz, -A.ux)));
        const t2 = Math.abs(wrapAngle(Math.atan2(B.uz, B.ux) - ca));
        const t = Math.max(t1, t2);
        if (t > 20 * deg) kinks.add(node.x, node.z, 1, `chord ${Math.round(t / deg)}°`);
      }
    }
  }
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

/** Kerb and pavement classes (see the header) over every pavement of one network. */
function checkPavements(net: Net, cache: Map<number, number>, out: Record<string, Places>): number {
  const lift = net.name === 'core' ? ROAD_SURFACE_LIFT.secondary : STREAMED_ROAD_LIFT;
  const res = pavementsForCheck(net.name, lift);
  const { areas } = net;
  // Every drawn asphalt outline: area owners, plus the ways drawn as ribbons (bridges, rings)
  const extra: Array<{ ring: Ring; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  const pieces = ribbonPieces(areas.layout, areas.roads);
  for (const pi of areas.ribbonRoads) {
    for (const piece of pieces[pi] ?? []) {
      const ring: Ring = [...piece.joints.map((j) => [j.lx, j.lz] as [number, number]), ...[...piece.joints].reverse().map((j) => [j.rx, j.rz] as [number, number])];
      const xs = ring.map((p) => p[0]);
      const zs = ring.map((p) => p[1]);
      extra.push({ ring, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) });
    }
  }
  const onAsphalt = (x: number, z: number): boolean => {
    for (const k of ownersIn(areas, x, z, x, z)) if (pointInRing(x, z, areas.owners[k].outline)) return true;
    for (const e of extra) if (x >= e.minX && x <= e.maxX && z >= e.minZ && z <= e.maxZ && pointInRing(x, z, e.ring)) return true;
    return false;
  };
  // The drawn asphalt (on the terrain mesh) and the drawn terrain
  const roadAt = meshDraped(net.groundForRoad(-1));
  const mesh = (x: number, z: number) => terrainMeshHeight(cache, x, z);
  // The raised strips the movers will read, in a grid
  const CELL = 8;
  const grid = new Map<string, typeof res.strips>();
  for (const r of res.strips) {
    for (let gx = Math.floor((Math.min(r.x1, r.x2) - r.half) / CELL); gx <= Math.floor((Math.max(r.x1, r.x2) + r.half) / CELL); gx++) {
      for (let gz = Math.floor((Math.min(r.z1, r.z2) - r.half) / CELL); gz <= Math.floor((Math.max(r.z1, r.z2) + r.half) / CELL); gz++) {
        const key = `${gx},${gz}`;
        const l = grid.get(key);
        if (l) l.push(r);
        else grid.set(key, [r]);
      }
    }
  }
  const moverY = (x: number, z: number): number => {
    const g = getTerrainHeight(x, z);
    const list = (grid.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []).map((r) => ({ ...r, halfWidth: r.half }));
    return g + liftFromStrips(list, x, z, () => g);
  };
  const cm = (v: number) => `${Math.round(v * 100)} cm`;
  for (let i = 0; i < (res.diag?.length ?? 0); i++) {
    const d = res.diag![i];
    const { kx, kz, nx, nz } = d;
    const at = (off: number): [number, number] => [kx + nx * off, kz + nz * off];
    if (getBridgeDeckHeight(kx, kz) !== null) continue;
    // Gap: the asphalt must reach the kerb's face (probed just in from it, at the cross-section
    // and 0.2 m towards the run's next one: a run's very end may sit on the asphalt's own end)
    const nb = res.diag![i + 1]?.run === d.run ? res.diag![i + 1] : res.diag![i - 1]?.run === d.run ? res.diag![i - 1] : null;
    const reaches = (ox: number, oz: number) => onAsphalt(ox - nx * 0.04, oz - nz * 0.04) || onAsphalt(ox - nx * 0.09, oz - nz * 0.09);
    let toward: [number, number] = [kx, kz];
    if (nb) {
      const l = Math.hypot(nb.kx - kx, nb.kz - kz) || 1;
      toward = [kx + ((nb.kx - kx) / l) * Math.min(0.2, l / 2), kz + ((nb.kz - kz) / l) * Math.min(0.2, l / 2)];
    }
    if (!reaches(kx, kz) && !reaches(...toward)) {
      let gap = -1;
      for (let o = 0.15; o <= 3.0; o += 0.1) {
        if (onAsphalt(...at(-o))) {
          gap = o;
          break;
        }
      }
      out.kerbGap.add(kx, kz, 1, gap < 0 ? 'no asphalt within 3 m' : `${cm(gap)}`);
    } else if (onAsphalt(...at(0.3)) && onAsphalt(...at(d.curbW + d.walkW / 2))) {
      out.kerbOverAsphalt.add(kx, kz, 1);
    }
    const road = roadAt(...at(-0.06));
    const full = d.drop === 0;
    const rise = d.paveIn - road;
    if (full && (rise < 0.08 || rise > 0.18)) out.pavementBelowRoad.add(kx, kz, 1, `${cm(rise)}`);
    const kerbRise = d.kerbTop - road;
    if ((full && kerbRise > 0.2) || d.kerbBottom > road - 0.01) out.kerbFloating.add(kx, kz, 1, d.kerbBottom > road - 0.01 ? `foot ${cm(d.kerbBottom - road)} over` : `${cm(kerbRise)}`);
    const kerbMesh = mesh(...at(d.curbW / 2));
    if ((full && kerbRise < 0.03) || kerbMesh > d.kerbTop) out.kerbBuried.add(kx, kz, 1, kerbRise < 0.03 ? `${cm(kerbRise)}` : `terrain ${cm(kerbMesh - d.kerbTop)} over`);
    let worst = 0;
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const y = d.paveIn + (d.paveOut - d.paveIn) * f;
      worst = Math.max(worst, mesh(...at(d.curbW + d.walkW * f)) - y);
    }
    if (worst > 0.005) out.terrainAbovePavement.add(kx, kz, 1, cm(worst));
    const slope = (d.paveOut - d.paveIn) / d.walkW;
    if (slope > 0.08) out.pavementCrossSlope.add(kx, kz, 1, `${Math.round(slope * 100)} %`);
    // Where a foot stands half way to the next cross-section of the run, mid-pavement
    const nx2 = res.diag![i + 1];
    if (nx2 && nx2.run === d.run) {
      const off = d.curbW + d.walkW / 2;
      const px = (kx + nx * off + nx2.kx + nx2.nx * off) / 2;
      const pz = (kz + nz * off + nx2.kz + nx2.nz * off) / 2;
      const drawn = (d.paveIn + d.paveOut + nx2.paveIn + nx2.paveOut) / 4;
      const dy = moverY(px, pz) - drawn;
      if (Math.abs(dy) > 0.03) out.pavementMoverMismatch.add(px, pz, 1, cm(dy));
    }
  }
  return res.diag?.length ?? 0;
}
