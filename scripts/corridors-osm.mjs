// The mountain road corridors beyond the Przegibek one: the road up Góra Żar, DW 781 to Przełęcz
// Kocierska, and the second way up to it, ul. Turystyczna and ul. Widokowa. Adds to what fetch-basin-osm.mjs built and never changes it: every existing road,
// building, river, bridge, place and landmark stays as it is in the files, so the existing map
// (and the timed runs on it) cannot drift when OSM changes. A run first takes out what an earlier
// run added (roads `cor-*` / `cos-*`, buildings marked `c: 1`), then adds it again; the LiDAR
// heights already measured for the same footprints are kept.
//
// Adds, per corridor in CORRIDORS:
//   - the route: the shortest path over the ways it names, from a point on the existing map to its
//     end, as chunk roads (meta.corridors holds the polyline);
//   - the streets and roads within STREET_REACH of it, buildings within 85 m of any of those,
//     bridges, rivers, POIs and map pins, localities, minimap roads.
// And meta.upperReservoir: the water of the upper reservoir on Żar.
//
// Usage: node scripts/fetch-basin-osm.mjs --corridors   (also runs at the end of a full fetch)
//        ... --refresh   downloads the OSM extracts again (else data-raw/osm/*.json are used)
// Then, in the order of AGENTS.md: fetch-lidar --basin, bake-lidar, ...
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BASIN_BOUNDS,
  CHUNK_SIZE,
  LOCAL_HW_RE,
  MAIN_HW_RE,
  PIN_TYPE,
  buildingTags,
  collectBuildings,
  dpSimplify,
  drivableClass,
  formatStreetName,
  overpass,
  poiKind,
  poiStatements,
  pointInRing,
  pointToSegDist,
  roadWidth,
  root,
  simplifyPolyline,
  splitPieces,
  stitchRings,
  toLatLon,
  toXZ,
  trimCoreInterior,
  withinReach,
} from './osm-common.mjs';

/**
 * `road(tags, way)`: the ways the route may use. The road up Żar is ul. Górska whatever its class:
 * residential above the funicular, a private service road of the power station along the
 * reservoir, then an unnamed one to the square by the upper station.
 * `buildings`: OSM ways of buildings to take although no road of the map passes within 85 m.
 * `square`: where the route goes on to over open ground OSM maps no road on.
 * `through`: a road that meets the rest of the map at both ends, so it has no summit at its end.
 * `via`: waypoints to visit in order (for example to approach Skrzyczne through Zimnik).
 * `extract`: the corridor whose OSM download (same bbox) it is read from.
 */
const CORRIDORS = [
  {
    id: 'zar',
    name: 'Góra Żar',
    bbox: { minX: 1500, maxX: 6100, minZ: -8500, maxZ: -4300 },
    start: [2094.3, -5228.7], // DW 948, the junction with ul. Beskidzka over the lake
    end: [3611.2, -7563.7],
    // The gravel square by the upper station, open ground on the orthophoto: room for the turnaround
    square: [3586, -7571],
    road: (t, w) => /^tertiary/.test(t.highway) || t.name === 'Górska' || w.id === 110420718,
  },
  {
    id: 'kocierz',
    name: 'Przełęcz Kocierska',
    bbox: { minX: 3900, maxX: 11800, minZ: -7300, maxZ: 100 },
    start: [4640, -640], // ul. Suska (DW 946), still inside the basin rectangle
    end: [10779.2, -6310.7], // OSM saddle, 718 m
    road: (t) => t.highway === 'secondary',
    // The lodges and sheds round Hotel Kocierz: farther than 85 m from a road of the map, but in
    // sight of it (the hotel itself is drawn by KocierzScenery.ts)
    buildings: [388612321, 388613030, 388612865, 1194318105, 388612933],
  },
  // The loop off DW 781 below the pass: ul. Turystyczna along the valley, then the steep one-lane
  // ul. Widokowa up the hillside, back onto DW 781 for its last climb to the pass
  {
    id: 'turystyczna',
    name: 'ul. Turystyczna',
    extract: 'kocierz',
    through: true,
    bbox: { minX: 3900, maxX: 11800, minZ: -7300, maxZ: 100 },
    start: [8702, -4360.6],
    end: [10775.8, -4843.2],
    road: (t) => t.name === 'Turystyczna' || t.name === 'Widokowa',
  },
  {
    id: 'widokowa',
    name: 'ul. Widokowa',
    extract: 'kocierz',
    through: true,
    bbox: { minX: 3900, maxX: 11800, minZ: -7300, maxZ: 100 },
    start: [10775.8, -4843.2],
    end: [9762.8, -5573.9],
    road: (t) => t.name === 'Widokowa',
  },
  // The western loop: ul. Żywiecka north-west from Łodygowice to Bielsko-Biała, then the turn
  // east into ul. Górska through Straconka and up ul. Bielska to Przełęcz Przegibek
  {
    id: 'zywiecka',
    name: 'ul. Żywiecka',
    through: true,
    bbox: { minX: -8800, maxX: -1100, minZ: -9700, maxZ: 700 },
    start: [-1248.1, 421.4],
    end: [-8238.2, -8999.4],
    road: (t) => t.name === 'Żywiecka' || t.ref === '945' || t.ref === '942' || /\b52\b/.test(t.ref ?? ''),
  },
  {
    id: 'gorska',
    name: 'ul. Górska',
    extract: 'zywiecka',
    through: true,
    bbox: { minX: -8800, maxX: -1100, minZ: -9700, maxZ: 700 },
    start: [-8232.2, -8988.8],
    end: [-3287.7, -8214.5],
    road: (t) => t.name === 'Górska' || t.name === 'Bielska',
  },
  // Expressway S1 from Węzeł Rybarzowice (roundabouts already on ul. Żywiecka) to Węzeł Mikuszowice
  {
    id: 's1',
    name: 'Droga ekspresowa S1',
    extract: 'zywiecka',
    through: true,
    expressway: true,
    bbox: { minX: -8800, maxX: -1100, minZ: -9700, maxZ: 700 },
    start: [-5107, -2048],
    end: [-7668, -7228],
    road: (t, w) => (t.highway === 'motorway' || t.highway === 'motorway_link') && !S1_EXCLUDE.has(w.id),
  },
  {
    id: 'skrzyczne',
    name: 'Skrzyczne',
    bbox: { minX: -12200, maxX: -600, minZ: 200, maxZ: 9050 },
    // Wielodroga → Lipowska → Doliny Zimnika → Jaski → the L-5 forest road.
    // Keep to L-5's bends, avoiding the steep logging shortcuts through the woods.
    start: [-1113.5, 1493.8],
    via: [[-5853.3, 4914.8], [-6709.9, 5681.4], [-8473.8, 6419.6], [-9643.5, 5398.1], [-10705.2, 4629.6]],
    end: [-10430.6, 3854.5],
    road: (t, w) => MAIN_HW_RE.test(t.highway) || LOCAL_HW_RE.test(t.highway) ||
      [1198477884, 98445680, 114694561, 573140999, 30912329].includes(w.id),
  },
];
/**
 * Decks longer than OSM has them: way id -> the stretch (m from its start) that is in the air too.
 * OSM ends the Mikuszowice viaducts where the ramps join; on the GUGiK surface model the decks run
 * on 6 m and more above the ground (NMPT against NMT along each way).
 */
const DECK_STRETCHES = {
  388524442: [0, 80], // S1 to Bielsko
  431536995: [200, Infinity], // S1 from Bielsko: the last 44 m
  134212644: [70, Infinity], // DW 942 from Bielsko: the last 14 m
  388524451: [0, Infinity], // the ramp joining the S1
  318948002: [66, Infinity], // the ramp climbing to it
};
/** Cuts the ways of DECK_STRETCHES there and tags the part in the air as a bridge. */
function splitDecks(ways, nodes, ptsOf) {
  let fresh = -1;
  for (const [key, [from, to]] of Object.entries(DECK_STRETCHES)) {
    const w = ways.get(Number(key));
    if (!w) continue;
    const ids = [...w.nodes];
    const cut = (at) => {
      const pts = ptsOf({ nodes: ids });
      let s = 0;
      for (let i = 1; i < pts.length; i++) {
        const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        if (at < s + l) {
          // An existing node within 5 m will do
          if (at - s < 5 && i > 1) return i - 1;
          if (s + l - at < 5 && i < pts.length - 1) return i;
          const a = nodes.get(ids[i - 1]);
          const b = nodes.get(ids[i]);
          const t = (at - s) / l;
          const id = fresh--;
          nodes.set(id, { type: 'node', id, lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
          ids.splice(i, 0, id);
          return i;
        }
        s += l;
      }
      return ids.length - 1;
    };
    const i = from > 0 ? cut(from) : 0;
    const j = Number.isFinite(to) ? cut(to) : ids.length - 1;
    ways.delete(w.id);
    const part = (n, a, b, tags) => b > a && ways.set(n, { ...w, id: n, nodes: ids.slice(a, b + 1), tags });
    part(w.id, 0, i, w.tags);
    part(w.id * 10 + 1, i, j, { ...w.tags, bridge: 'viaduct', layer: '1' });
    part(i > 0 ? w.id * 10 + 2 : w.id, j, ids.length - 1, w.tags);
  }
}
/**
 * S1 ways beyond the Rybarzowice (south) and Mikuszowice (north) interchanges: the route (and with it
 * the playable strip) ends at both. They are still built, as far as EXPRESSWAY_REACH: the carriageways run
 * on through both interchanges, under and over the ramps, and their cut ends are out of reach.
 */
const S1_EXCLUDE = new Set([
  85625241, 311410588, 290897561, 290897562, // Rybarzowice south-facing ramps
  311410586, 1176669980, // S1 main carriageways south of Rybarzowice
  134603792, 134603793, 134603787, 134212643, // S1 main carriageways north of Mikuszowice
  129435355, 129435368, 129435372, 134603789, 134603791, 184864301, 297279309, 388524440, 388524446, 388524449, // Mikuszowice north-side ramps
]);
/** Two-way roads of a single lane (OSM lanes=1), narrower than their class: way id -> width (m). */
const ONE_LANE = { 238171945: 4.5 };
/** Streets run this far from the route (the playable strip is 150 m), so none stops in view. */
const STREET_REACH = 300;
/**
 * ... and the expressway's ways, whole, when they come this near (m) to the route: on over the
 * Mikuszowice viaduct to where it lands, the ramps to where they join, and past the Rybarzowice
 * loop, so every deck has both its ends and the cut ends lie 300 m and more past the playable strip.
 */
const EXPRESSWAY_REACH = { motorway: 515, motorway_link: 625 };
/** ... and a street whose rest is no longer than this goes on to its real end. */
const TAIL = 250;
const PIECE_LEN = 320;
const POI_ROUTE_REACH = 250;
const LOCALITY_REACH = 300;
/** Widths (m) of the mountain rivers along the routes; the Soła is the reservoir here. */
const RIVER_WIDTH = { Kocierzanka: 8, Isepnica: 6, Biała: 10, Żylica: 12, Straconka: 5 };
/** Upper reservoir: the OSM water outline, and its level in metres above sea level (see bake-relief.mjs). */
const UPPER_RESERVOIR_WAY = 26631540;

const chunksDir = join(root, 'public/chunks');
const metaPath = join(root, 'src/world/lakeBasinMeta.json');
const CHUNK_RE = /^c_-?\d+_-?\d+\.json$/;
const r1 = (v) => Math.round(v * 10) / 10;
const lenOf = (p) => p.reduce((a, q, i) => (i ? a + Math.hypot(q[0] - p[i - 1][0], q[1] - p[i - 1][1]) : 0), 0);
const distToLine = (x, z, line) => {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) best = Math.min(best, pointToSegDist(x, z, line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]));
  return best;
};
/** Two polylines cross between their vertices (no shared node: one passes over the other). */
const linesCross = (a, b) => {
  const side = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      if (side(a[i - 1], a[i], b[j - 1]) * side(a[i - 1], a[i], b[j]) < 0 && side(b[j - 1], b[j], a[i - 1]) * side(b[j - 1], b[j], a[i]) < 0) return true;
    }
  }
  return false;
};
const insideBasin = (x, z) => x >= BASIN_BOUNDS.minX && x <= BASIN_BOUNDS.maxX && z >= BASIN_BOUNDS.minZ && z <= BASIN_BOUNDS.maxZ;
const bboxOf = (b) => {
  const [s, w] = toLatLon(b.minX, b.maxZ);
  const [n, e] = toLatLon(b.maxX, b.minZ);
  return `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
};
const isAdded = (id) => /^co[rs]-/.test(id);

async function cached(name, query, bboxKey = '') {
  const dir = join(root, 'data-raw/osm');
  const file = join(dir, `${name}.json`);
  if (existsSync(file) && !process.argv.includes('--refresh')) {
    const prev = JSON.parse(readFileSync(file, 'utf8'));
    if (!bboxKey || prev._bbox === bboxKey) return prev;
    console.log(`  cache ${name}.json bbox changed (${prev._bbox} → ${bboxKey}), re-fetching...`);
  }
  const json = await overpass(query);
  if (bboxKey) json._bbox = bboxKey;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(json));
  return json;
}

/** A one-lane arm of a small junction island or a link is no two-lane road. */
function corridorWidth(hw, name, t, id) {
  if (ONE_LANE[id]) return ONE_LANE[id];
  if (hw === 'motorway') return 8.5;
  if (/_link$/.test(hw)) return 5.5;
  if (t.oneway === 'yes' && MAIN_HW_RE.test(hw)) return 5.5;
  return roadWidth(hw === 'path' ? 'service' : hw, name);
}

/** Shortest path over the ways `c.road` allows: the node ids and the way of each edge. */
function findRoute(c, ways, xz) {
  const adj = new Map();
  for (const w of ways.values()) {
    if (!w.tags?.highway || !c.road(w.tags, w)) continue;
    for (let i = 0; i < w.nodes.length - 1; i++) {
      const a = w.nodes[i], b = w.nodes[i + 1];
      const pa = xz(a), pb = xz(b);
      if (!pa || !pb) continue;
      const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
      for (const [u, v] of [[a, b], [b, a]]) {
        if (!adj.has(u)) adj.set(u, []);
        adj.get(u).push({ v, len, way: w });
      }
    }
  }
  const nearest = (p) => {
    let best = null, bestD = Infinity;
    for (const id of adj.keys()) {
      const q = xz(id);
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < bestD) { bestD = d; best = id; }
    }
    if (bestD > 60) throw new Error(`${c.id}: no road of the route within 60 m of [${p}]`);
    return best;
  };
  const start = nearest(c.start), goal = nearest(c.end);
  const dist = new Map([[start, 0]]), prev = new Map(), done = new Set(), queue = [[0, start]];
  while (queue.length) {
    queue.sort((a, b) => a[0] - b[0]);
    const [du, u] = queue.shift();
    if (done.has(u)) continue;
    done.add(u);
    if (u === goal) break;
    for (const e of adj.get(u) ?? []) {
      if (du + e.len < (dist.get(e.v) ?? Infinity)) {
        dist.set(e.v, du + e.len);
        prev.set(e.v, { u, way: e.way });
        queue.push([du + e.len, e.v]);
      }
    }
  }
  if (!prev.has(goal)) throw new Error(`${c.id}: the route does not connect`);
  const ids = [goal], edges = [];
  for (let u = goal; u !== start; u = prev.get(u).u) {
    edges.unshift(prev.get(u).way);
    ids.unshift(prev.get(u).u);
  }
  return { ids, edges };
}

/**
 * The stretches of a way no existing road of the same way covers yet. An end where an existing
 * piece goes on takes that piece's own end point, so the two meet end to end.
 */
function uncovered(pts, existing) {
  if (!existing?.length) return [pts];
  const ends = existing.flatMap((p) => [p[0], p[p.length - 1]]);
  const covered = (x, z) => existing.some((p) => distToLine(x, z, p) < 3.5);
  const snap = (p) => {
    let best = p, bestD = 8;
    for (const e of ends) {
      const d = Math.hypot(e[0] - p[0], e[1] - p[1]);
      if (d < bestD) { bestD = d; best = e; }
    }
    return [...best];
  };
  const out = [];
  let cur = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let k = i ? 1 : 0; k <= n; k++) {
      const p = [r1(a[0] + ((b[0] - a[0]) * k) / n), r1(a[1] + ((b[1] - a[1]) * k) / n)];
      const vertex = k === 0 || k === n;
      if (covered(p[0], p[1])) {
        if (cur) { cur.push(snap(p)); out.push(cur); cur = null; }
      } else if (!cur) cur = i === 0 && k === 0 ? [p] : [snap(p)];
      else if (vertex) cur.push(p);
    }
  }
  if (cur && cur.length >= 2) out.push(cur);
  return out.filter((c) => c.length >= 2 && lenOf(c) >= 10);
}

/** Like withinReach(), and a short rest of the street beyond the reach stays on it. */
function streetStretches(pts, distTo) {
  const chains = withinReach(pts, STREET_REACH, distTo);
  if (!chains.length) return [];
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1];
  const at = (p) => {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const l = cum[i + 1] - cum[i] || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - pts[i][0]) * (pts[i + 1][0] - pts[i][0]) + (p[1] - pts[i][1]) * (pts[i + 1][1] - pts[i][1])) / (l * l)));
      const d = Math.hypot(pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t - p[0], pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t - p[1]);
      if (d < bestD) { bestD = d; best = cum[i] + l * t; }
    }
    return best;
  };
  // Stretches close to each other, or to an end of the way, grow together
  const iv = chains.map((c) => [at(c[0]), at(c[c.length - 1])]);
  if (pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) return iv.length === 1 && total - (iv[0][1] - iv[0][0]) > TAIL ? chains : [pts];
  if (iv[0][0] < TAIL) iv[0][0] = 0;
  if (total - iv[iv.length - 1][1] < TAIL) iv[iv.length - 1][1] = total;
  const merged = [iv[0]];
  for (const v of iv.slice(1)) {
    const last = merged[merged.length - 1];
    if (v[0] - last[1] < TAIL) last[1] = v[1];
    else merged.push(v);
  }
  const pointAt = (s) => {
    let i = 0;
    while (i < pts.length - 2 && cum[i + 1] < s) i++;
    const t = (s - cum[i]) / (cum[i + 1] - cum[i] || 1);
    return [r1(pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t), r1(pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t)];
  };
  return merged.map(([a, b]) => [pointAt(a), ...pts.filter((_, i) => cum[i] > a + 0.1 && cum[i] < b - 0.1), pointAt(b)]);
}

/**
 * Streets that hang in the air because what links them to the rest is an unnamed service road
 * (left out otherwise): the shortest such link up to LINK_MAX is laid too. A street nothing links
 * is taken out.
 */
const LINK_MAX = 700;
function joinLoose(list, ways, xz, lay) {
  const key = (p) => `${p[0]},${p[1]}`;
  const adj = new Map();
  for (const w of ways.values()) {
    const hw = w.tags?.highway ? drivableClass(w.tags) : '';
    if (!MAIN_HW_RE.test(hw) && !LOCAL_HW_RE.test(hw)) continue;
    for (let i = 0; i < w.nodes.length - 1; i++) {
      const a = xz(w.nodes[i]), b = xz(w.nodes[i + 1]);
      if (!a || !b) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (const [u, v] of [[a, b], [b, a]]) {
        if (!adj.has(key(u))) adj.set(key(u), []);
        adj.get(key(u)).push({ to: v, from: u, len, way: w });
      }
    }
  }
  const touch = (a, b) => [a.points[0], a.points[a.points.length - 1]].some((p) => distToLine(p[0], p[1], b.points) < 3) || [b.points[0], b.points[b.points.length - 1]].some((p) => distToLine(p[0], p[1], a.points) < 3);
  const net = list.filter((r) => r.id.startsWith('cor-'));
  let loose = list.filter((r) => !r.id.startsWith('cor-'));
  const absorb = () => {
    for (let grown = true; grown; ) {
      grown = false;
      loose = loose.filter((r) => {
        // Streets that go on inside the basin rectangle are joined there
        const atEdge = [r.points[0], r.points[r.points.length - 1]].some(
          ([x, z]) =>
            Math.abs(x - BASIN_BOUNDS.minX) < 0.2 ||
            Math.abs(x - BASIN_BOUNDS.maxX) < 0.2 ||
            Math.abs(z - BASIN_BOUNDS.minZ) < 0.2 ||
            Math.abs(z - BASIN_BOUNDS.maxZ) < 0.2
        );
        if (!atEdge && !r.meets && !net.some((n) => touch(r, n))) return true;
        net.push(r);
        grown = true;
        return false;
      });
    }
  };
  absorb();
  const alone = [];
  while (loose.length) {
    const r = loose[0];
    const onNet = (p) => net.some((n) => distToLine(p[0], p[1], n.points) < 1);
    const dist = new Map(), prev = new Map(), queue = [];
    for (const p of r.points) if (adj.has(key(p))) { dist.set(key(p), 0); queue.push([0, p]); }
    let goal = null;
    while (queue.length) {
      queue.sort((a, b) => a[0] - b[0]);
      const [du, u] = queue.shift();
      if (du > dist.get(key(u)) || du > LINK_MAX) continue;
      if (onNet(u)) { goal = u; break; }
      for (const e of adj.get(key(u)) ?? []) {
        if (du + e.len < (dist.get(key(e.to)) ?? Infinity)) {
          dist.set(key(e.to), du + e.len);
          prev.set(key(e.to), e);
          queue.push([du + e.len, e.to]);
        }
      }
    }
    if (!goal) {
      alone.push(loose.shift());
      continue;
    }
    const runs = [];
    for (let e = prev.get(key(goal)); e; e = prev.get(key(e.from))) {
      const last = runs[runs.length - 1];
      if (last?.way === e.way) last.pts.push(e.from);
      else runs.push({ way: e.way, pts: [e.to, e.from] });
    }
    console.log(`  ${r.id} ${r.name} joined over ${Math.round(dist.get(key(goal)))} m of ${runs.map((q) => q.way.id).join(', ')}`);
    for (const q of runs) {
      lay(q.way, q.pts);
      net.push({ id: 'cos-link', points: q.pts });
    }
    const left = loose.length;
    absorb();
    if (loose.length === left) { net.push(r); loose.shift(); }
  }
  // Some may hang on a street that was joined after them
  loose = alone;
  absorb();
  for (const r of loose) {
    console.log(`  taken out, joined to nothing: ${r.id} ${r.name}`);
    r.drop = true;
  }
}

export async function addCorridors() {
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));

  // ---- The existing map, without what an earlier run added -----------------------------------
  const chunks = new Map(); // key -> { text, data }
  for (const f of readdirSync(chunksDir).filter((n) => CHUNK_RE.test(n)).sort()) {
    const text = readFileSync(join(chunksDir, f), 'utf8');
    chunks.set(f.slice(2, -5), { text, data: JSON.parse(text) });
  }
  const roundPts = (pts) => pts.map(([x, z]) => [Math.round(x), Math.round(z)]);
  const radarOf = (r) => ({ name: r.name, width: r.width, points: roundPts(simplifyPolyline(r.points, r.isMain ? 20 : 12)) });
  const compactOf = (b) => [Math.round(b.x), Math.round(b.z), Math.round(b.w * 2) / 2, Math.round(b.d * 2) / 2, Math.round(b.rot * 100) / 100];
  const footKey = (b) => `${b.x},${b.z},${b.w},${b.d},${b.rot}`;
  const oldRadar = new Set(), oldCompact = new Set(), oldLidar = new Map();
  const oldBridges = new Set();
  for (const { data } of chunks.values()) {
    for (const r of data.roads) if (isAdded(r.id)) oldRadar.add(JSON.stringify(radarOf(r)));
    for (const b of data.buildings) if (b.c) { oldCompact.add(JSON.stringify(compactOf(b))); if (b.l) oldLidar.set(footKey(b), b.l); }
    for (const b of data.bridges) if (b.c) oldBridges.add(b.id);
    data.roads = data.roads.filter((r) => !isAdded(r.id));
    data.buildings = data.buildings.filter((b) => !b.c);
    data.bridges = data.bridges.filter((b) => !b.c);
  }
  const notOld = (set) => (v) => !set.has(JSON.stringify(v));
  meta.radarLoopRoads = meta.radarLoopRoads.filter(notOld(oldRadar));
  meta.radarLocalRoads = meta.radarLocalRoads.filter(notOld(oldRadar));
  meta.bridges = meta.bridges.filter((b) => !oldBridges.has(b.id));
  meta.rivers = meta.rivers.filter((r) => !/-c\d+-\d+$/.test(r.id));
  const mapBuildings = JSON.parse(readFileSync(join(chunksDir, 'map-buildings.json'), 'utf8')).filter(notOld(oldCompact));

  /** Existing road polylines per OSM way id: a way an earlier fetch covers is not laid twice. */
  const byWay = new Map();
  const existingBuildings = new Map();
  const nearKey = (x, z) => `${Math.round(x / 4)},${Math.round(z / 4)}`;
  for (const { data } of chunks.values()) {
    for (const r of data.roads) {
      const id = Number(/^[a-z]+-(\d+)-/.exec(r.id)?.[1]);
      if (!byWay.has(id)) byWay.set(id, []);
      byWay.get(id).push(r.points);
    }
    for (const b of data.buildings) existingBuildings.set(nearKey(b.x, b.z), b);
  }
  const buildingExists = (b) => {
    for (let dx = -4; dx <= 4; dx += 4) for (let dz = -4; dz <= 4; dz += 4) {
      const e = existingBuildings.get(nearKey(b.x + dx, b.z + dz));
      if (e && Math.hypot(e.x - b.x, e.z - b.z) < 3) return true;
    }
    return false;
  };

  const roads = [], buildings = [], footprints = new Map(), bridges = [], rivers = [], corridors = [], newPois = [], landmarks = [];

  // ---- Each corridor ---------------------------------------------------------------------------
  for (const c of CORRIDORS) {
    const bb = bboxOf(c.bbox);
    console.log(`Corridor ${c.id} (${c.name})...`);
    const d = await cached(
      `corridor-${c.extract ?? c.id}`,
      `[out:json][timeout:170];
(
  way["highway"](${bb});
  way["waterway"="river"](${bb});
  way["natural"="water"](${bb});
  way["building"](${bb});
  relation["building"](${bb});
);
out body;
>;
out skel qt;`
    );
    const nodes = new Map(), ways = new Map();
    for (const el of d.elements) {
      if (el.type === 'node') nodes.set(el.id, el);
      else if (el.type === 'way') ways.set(el.id, el);
    }
    const xz = (id) => {
      const n = nodes.get(id);
      return n ? toXZ(n.lat, n.lon) : null;
    };
    const ptsOf = (w) => (w.nodes ?? []).map(xz).filter(Boolean);
    splitDecks(ways, nodes, ptsOf);

    const route = { ids: [], edges: [] };
    let start = c.start;
    for (const end of [...(c.via ?? []), c.end]) {
      const leg = findRoute({ ...c, start, end }, ways, xz);
      route.ids.push(...leg.ids.slice(route.ids.length ? 1 : 0));
      route.edges.push(...leg.edges);
      start = end;
    }
    const routePts = route.ids.map(xz);
    if (c.square) {
      routePts.push(c.square);
      route.edges.push(route.edges[route.edges.length - 1]);
    }
    const routeWays = new Set(route.edges.map((w) => w.id));
    const summit = routePts[routePts.length - 1];
    // (without the points splitDecks() adds on its lines)
    corridors.push({ id: c.id, name: c.name, route: routePts.filter((_, i) => !(route.ids[i] < 0)), ...(c.through ? {} : { summit }) });
    console.log(`  route ${Math.round(lenOf(routePts))} m, ${routePts.length} nodes, [${routePts[0]}] to [${summit}]`);

    // Boxes to turn far ways away before measuring
    const box = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const [x, z] of routePts) {
      box.minX = Math.min(box.minX, x - 400); box.maxX = Math.max(box.maxX, x + 400);
      box.minZ = Math.min(box.minZ, z - 400); box.maxZ = Math.max(box.maxZ, z + 400);
    }
    const inBox = ([x, z]) => x > box.minX && x < box.maxX && z > box.minZ && z < box.maxZ;
    const routeDist = (x, z) => distToLine(x, z, routePts);

    // The road beyond the route's end is not built: neither the way the route ends on past the
    // end, nor the ways it goes on as
    const beyond = new Set();
    const endRef = route.edges[route.edges.length - 1].tags.ref;
    if (endRef) {
      const open = [route.ids[route.ids.length - 1]];
      while (open.length) {
        const id = open.pop();
        for (const w of ways.values()) {
          if (w.tags?.ref !== endRef || routeWays.has(w.id) || beyond.has(w.id)) continue;
          if (w.nodes[0] === id || w.nodes[w.nodes.length - 1] === id) {
            beyond.add(w.id);
            open.push(w.nodes[0], w.nodes[w.nodes.length - 1]);
          }
        }
      }
    }

    const expressways = [...ways.values()].filter((w) => /^motorway/.test(w.tags?.highway ?? '')).map((w) => ({ w, pts: ptsOf(w) }));
    const overExpressway = (w, pts) => expressways.some((e) => e.w !== w && linesCross(pts, e.pts));
    const segs = [];
    const lay = (prefix, w, chain, k) => {
      const t = w.tags;
      const hw = prefix === 'cor' && ['track', 'path'].includes(t.highway) ? 'service' : drivableClass(t);
      const isExp = /^motorway/.test(hw);
      const isMain = MAIN_HW_RE.test(hw) || isExp;
      const name = isExp ? 'Droga ekspresowa S1' : /^L-\d+$/.test(t.ref) ? t.name || `Droga leśna ${t.ref}`
        : formatStreetName(t.name || (t.ref ? `DW ${t.ref}` : ''));
      const points = simplifyPolyline(chain, 4);
      // A way two corridors reach: the later one's pieces are numbered on
      while (Number.isInteger(k) && roads.some((r) => r.id === `${prefix}-${w.id}-${k}`)) k++;
      const oneway = isExp && t.oneway === 'yes' ? 1 : undefined;
      roads.push({ id: `${prefix}-${w.id}-${k}`, name, highway: hw, width: corridorWidth(hw, name, t, w.id), points, isMain, ...(oneway ? { oneway } : {}), corridor: c.id });
    };
    const bridgeOn = (w, pts) => {
      const hw = drivableClass(w.tags);
      const t = w.tags;
      if (!t.bridge || lenOf(pts) < 10 || !/^((motorway|trunk|primary|secondary|tertiary)(_link)?|unclassified|residential|living_street|service)$/.test(hw)) return;
      const exp = /^motorway/.test(hw);
      // A flyover (the expressway over a road, a road or ramp over the expressway, a deck that bends
      // or branches): its deck follows the way and the road's own graded bed (FLYOVER_DECKS in mapData.ts)
      const fly = exp || /_link$/.test(hw) || ((c.expressway || c.id === 'zywiecka' || c.extract === 'zywiecka') && overExpressway(w, pts));
      if (!fly && !/^(primary|secondary|tertiary|unclassified|residential|living_street)$/.test(hw)) return;
      const id = `bridge-${w.id}`;
      const mid = [(pts[0][0] + pts[pts.length - 1][0]) / 2, (pts[0][1] + pts[pts.length - 1][1]) / 2];
      if (insideBasin(...mid) || meta.bridges.some((b) => b.id === id) || bridges.some((b) => b.id === id)) return;
      const name = exp ? 'Droga ekspresowa S1' : t.name ? formatStreetName(t.name) : 'Most';
      bridges.push({ id, name, kind: 'road', width: corridorWidth(hw, name, t, w.id), points: pts, c: 1, ...(fly ? { fly: 1 } : {}) });
    };

    // The route, per OSM way (only its own stretch of each), cut to ~320 m pieces.
    // For a dual-carriageway expressway (c.expressway), lay BOTH carriageways and all interchange
    // ramps in their native OSM one-way direction (skipping ways beyond the terminal interchanges).
    let routeRoads = 0;
    const runs = [];
    if (c.expressway) {
      // Seed with both carriageways (parallel within 45 m of the route) and flood-fill all
      // connected motorway / motorway_link ways that come near enough to be seen
      const expWays = new Set(routeWays);
      const openNodes = new Set(route.ids);
      for (const w of ways.values()) {
        if (w.tags?.highway !== 'motorway') continue;
        const pts = ptsOf(w);
        if (pts.length >= 2 && pts.some((p) => routeDist(p[0], p[1]) < 45)) {
          expWays.add(w.id);
          for (const id of w.nodes) openNodes.add(id);
        }
      }
      let grown = true;
      while (grown) {
        grown = false;
        for (const w of ways.values()) {
          if (expWays.has(w.id)) continue;
          if (!/^motorway/.test(w.tags?.highway ?? '')) continue;
          if (!w.nodes.some((id) => openNodes.has(id))) continue;
          const pts = ptsOf(w);
          if (pts.length < 2 || !pts.some((p) => routeDist(p[0], p[1]) < EXPRESSWAY_REACH[w.tags.highway])) continue;
          expWays.add(w.id);
          for (const id of w.nodes) openNodes.add(id);
          grown = true;
        }
      }
      for (const id of expWays) {
        const w = ways.get(id);
        const pts = ptsOf(w);
        if (pts.length < 2) continue;
        let k = 0;
        for (const free of uncovered(pts, byWay.get(w.id))) {
          for (const chain of trimCoreInterior(free, BASIN_BOUNDS)) {
            for (const piece of splitPieces(chain, PIECE_LEN)) { lay('cor', w, piece, k++); routeRoads++; }
          }
        }
        if (k) bridgeOn(w, pts);
      }
    } else {
      route.edges.forEach((w, i) => {
        const last = runs[runs.length - 1];
        if (last?.way === w) last.pts.push(routePts[i + 1]);
        else runs.push({ way: w, pts: [routePts[i], routePts[i + 1]] });
      });
      for (const run of runs) {
        let k = 0;
        for (const free of uncovered(run.pts, byWay.get(run.way.id))) {
          for (const chain of trimCoreInterior(free, BASIN_BOUNDS)) {
            for (const piece of splitPieces(chain, PIECE_LEN)) { lay('cor', run.way, piece, k++); routeRoads++; }
          }
        }
        bridgeOn(run.way, run.pts);
      }
    }

    // Streets and roads around it
    let streets = 0, streetLen = 0;
    const skipped = [];
    for (const w of ways.values()) {
      const t = w.tags;
      const hw = t?.highway ? drivableClass(t) : '';
      if (!MAIN_HW_RE.test(hw) && !LOCAL_HW_RE.test(hw)) continue;
      if (hw === 'service' && !t.name) continue;
      if (beyond.has(w.id)) continue;
      if (t.smoothness === 'very_bad' || t.smoothness === 'horrible') { skipped.push(w.id); continue; } // forest tracks in all but name
      const pts = ptsOf(w);
      if (pts.length < 2 || !pts.some(inBox)) continue;
      const own = routeWays.has(w.id) ? [...(byWay.get(w.id) ?? []), ...runs.filter((r) => r.way === w).map((r) => r.pts)] : byWay.get(w.id);
      let k = 0;
      for (const near of streetStretches(pts, routeDist)) {
        for (const free of uncovered(near, own)) {
          for (const chain of trimCoreInterior(free, BASIN_BOUNDS)) {
            if (lenOf(chain) < (near.length === pts.length ? 2 : 15)) continue;
            for (const piece of MAIN_HW_RE.test(hw) ? splitPieces(chain, PIECE_LEN) : [chain]) lay('cos', w, piece, k++);
            streets++;
            streetLen += lenOf(chain);
          }
        }
      }
      if (k) bridgeOn(w, pts);
    }
    console.log(`  ${routeRoads} route pieces, ${streets} streets (${(streetLen / 1000).toFixed(1)} km); left out as tracks: ${skipped.join(', ') || 'none'}`);

    const existingRoads = [...[...chunks.values()].flatMap(({ data }) => data.roads), ...roads.filter((r) => r.corridor !== c.id)].filter((r) => r.points.some(inBox));
    for (const r of roads) {
      if (r.corridor === c.id) r.meets = [r.points[0], r.points[r.points.length - 1]].some((p) => existingRoads.some((e) => distToLine(p[0], p[1], e.points) < 3));
    }
    joinLoose(roads.filter((r) => r.corridor === c.id), ways, xz, (w, pts) => {
      if (roads.some((r) => r.id.startsWith(`cos-${w.id}-`) && pts.every((p) => distToLine(p[0], p[1], r.points) < 3.5))) return;
      streets++;
      lay('cos', w, pts, 'j');
    });
    for (let i = roads.length - 1; i >= 0; i--) if (roads[i].drop) roads.splice(i, 1);
    segs.length = 0;
    for (const r of roads) if (r.corridor === c.id) for (let i = 0; i < r.points.length - 1; i++) segs.push([...r.points[i], ...r.points[i + 1]]);

    // Roadside buildings (85 m, as everywhere), none on the route's carriageway
    let built = 0, onRoad = 0;
    for (const fb of collectBuildings(d.elements, ways, xz)) {
      const b = { ...fb.box, ...buildingTags(fb.tags) };
      if (insideBasin(b.x, b.z) || !inBox([b.x, b.z]) && routeDist(b.x, b.z) > 800 || buildingExists(b)) continue;
      const named = c.buildings?.some((id) => fb.id === `way-${id}`);
      if (!named && !segs.some((s) => pointToSegDist(b.x, b.z, s[0], s[1], s[2], s[3]) <= 85)) continue;
      if (routeDist(b.x, b.z) < 0.45 * Math.min(b.w, b.d) + 5.5) { onRoad++; continue; }
      b.c = 1;
      buildings.push(b);
      existingBuildings.set(nearKey(b.x, b.z), b);
      footprints.set(b, fb.poly);
      built++;
    }
    console.log(`  ${built} buildings (${onRoad} on the carriageway left out)`);

    // Rivers of the valley, as far as the streets reach
    for (const w of ways.values()) {
      const width = RIVER_WIDTH[w.tags?.name];
      if (w.tags?.waterway !== 'river' || !width) continue;
      withinReach(ptsOf(w), STREET_REACH + 100, routeDist).forEach((chain, i) => {
        // An earlier corridor may have laid a stretch of it
        const laid = rivers.filter((r) => r.id.startsWith(`river-${w.id}-`));
        const free = laid.length ? uncovered(chain, laid.map((r) => r.points)) : [chain];
        for (const [j, part] of free.flatMap((f) => trimCoreInterior(f, BASIN_BOUNDS)).entries()) {
          rivers.push({ id: `river-${w.id}-c${i + laid.length}-${j}`, name: w.tags.name, width, points: simplifyPolyline(part, 6) });
        }
      });
    }

    // The next corridor lays only what this one has not
    for (const r of roads) {
      if (r.corridor !== c.id) continue;
      const id = Number(r.id.split('-')[1]);
      if (!byWay.has(id)) byWay.set(id, []);
      byWay.get(id).push(r.points);
    }

    const water = ways.get(UPPER_RESERVOIR_WAY);
    if (water) {
      const ring = ptsOf(water);
      if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
      // The level is measured in the NMT by bake-relief.mjs; until then the normal maximum, 753 m
      meta.upperReservoir = { polygon: ring, level: meta.upperReservoir?.level ?? 411.7 };
      console.log(`  upper reservoir: ${ring.length} points, level ${meta.upperReservoir.level}`);
    }

    const dPoi = await cached(`pois-${c.extract ?? c.id}`, `[out:json][timeout:120];(${poiStatements(bb)}\n);\nout tags center;`);
    for (const el of dPoi.elements) {
      const p = el.type === 'node' ? el : el.center;
      const kind = p && el.tags?.name ? poiKind(el.tags) : '';
      if (!kind) continue;
      const [x, z] = toXZ(p.lat, p.lon);
      if (insideBasin(x, z) || routeDist(x, z) > POI_ROUTE_REACH) continue;
      const name = el.tags.name.trim();
      const id = `poi-${el.type}-${el.id}`;
      if (el.type === 'node') {
        for (const [b, poly] of footprints) {
          if (b.use || Math.abs(b.x - x) > 60 || Math.abs(b.z - z) > 60 || !pointInRing(x, z, poly)) continue;
          const t = buildingTags(el.tags);
          if (t.use) b.use = t.use;
          if (t.n && !b.n) b.n = t.n;
        }
      }
      if (newPois.some((q) => q[1] === name && Math.hypot(q[2] - x, q[3] - z) < 80)) continue;
      newPois.push([kind, name, Math.round(x), Math.round(z)]);
      const pin = PIN_TYPE[kind];
      if (pin) landmarks.push({ id, name, type: pin[0], x: Math.round(x), z: Math.round(z), ...(pin[1] ? { minor: 1 } : {}) });
    }
    if (!c.through) landmarks.push({ id: `lm-${c.id}`, name: c.name, type: 'pass', x: Math.round(summit[0]), z: Math.round(summit[1]) });
  }

  // ---- Localities the new roads run through ----------------------------------------------------
  const all = { minX: Math.min(...CORRIDORS.map((c) => c.bbox.minX)), maxX: Math.max(...CORRIDORS.map((c) => c.bbox.maxX)), minZ: Math.min(...CORRIDORS.map((c) => c.bbox.minZ)), maxZ: Math.max(...CORRIDORS.map((c) => c.bbox.maxZ)) };
  const allBbox = bboxOf(all);
  const dLoc = await cached(
    'corridor-localities',
    `[out:json][timeout:120];
(
  relation["boundary"="administrative"]["admin_level"="8"](${allBbox});
  node["place"~"^(town|village|suburb)$"](${allBbox});
);
out geom;`,
    allBbox
  );
  const anyDist = (x, z) => Math.min(...corridors.map((c) => distToLine(x, z, c.route)));
  const hadArea = new Set(meta.localities.areas.map((a) => a.name));
  const added = [];
  for (const el of dLoc.elements) {
    const name = el.tags?.name;
    if (!name) continue;
    if (el.type === 'node') {
      const [x, z] = toXZ(el.lat, el.lon);
      if (anyDist(x, z) < LOCALITY_REACH + 1500 && !meta.localities.places.some((p) => p.name === name && Math.hypot(p.x - x, p.z - z) < 1500)) {
        meta.localities.places.push({ name, kind: el.tags.place, x: Math.round(x), z: Math.round(z) });
      }
      continue;
    }
    if (el.type !== 'relation' || hadArea.has(name)) continue;
    const ids = new Map();
    const outer = (el.members ?? [])
      .filter((m) => m.type === 'way' && m.role === 'outer' && m.geometry?.length >= 2)
      .map((m) => m.geometry.map((g) => {
        const p = toXZ(g.lat, g.lon);
        const k = p.join();
        ids.set(k, p);
        return k;
      }));
    for (const ring of stitchRings(outer).map((r) => r.map((k) => ids.get(k)))) {
      if (ring.length < 4 || !corridors.some((c) => c.route.some(([x, z]) => pointInRing(x, z, ring)) || ring.some(([x, z]) => distToLine(x, z, c.route) < LOCALITY_REACH))) continue;
      const a = ring[0], b = ring[ring.length - 1];
      const poly = dpSimplify(a[0] === b[0] && a[1] === b[1] ? ring : [...ring, a], 25).map(([x, z]) => [Math.round(x), Math.round(z)]);
      if (poly.length >= 4) { meta.localities.areas.push({ name, poly }); added.push(name); }
    }
  }
  console.log(`Localities added: ${added.join(', ') || 'none'}`);

  for (const b of buildings) {
    const l = oldLidar.get(footKey(b));
    if (l) b.l = l;
  }

  // ---- Merge and write ------------------------------------------------------------------------
  const chunkAt = (x, z) => {
    const cx = Math.floor(x / CHUNK_SIZE), cz = Math.floor(z / CHUNK_SIZE);
    const key = `${cx}_${cz}`;
    if (!chunks.has(key)) chunks.set(key, { text: '', data: { cx, cz, roads: [], buildings: [], bridges: [] } });
    return chunks.get(key).data;
  };
  for (const r of roads) {
    delete r.corridor;
    delete r.meets;
    chunkAt(...r.points[0]).roads.push(r);
  }
  for (const b of buildings) chunkAt(b.x, b.z).buildings.push(b);
  for (const b of bridges) chunkAt(...b.points[0]).bridges.push(b);
  const keys = [];
  let written = 0, bytes = 0;
  for (const [key, { text, data }] of chunks) {
    if (!data.roads.length && !data.buildings.length && !data.bridges.length && !text) continue;
    keys.push(key);
    const out = JSON.stringify(data);
    if (out === text) continue;
    writeFileSync(join(chunksDir, `c_${key}.json`), out);
    written++;
    bytes += out.length;
  }
  keys.sort();
  writeFileSync(join(chunksDir, 'map-buildings.json'), JSON.stringify([...mapBuildings, ...buildings.map(compactOf)]));
  writeFileSync(join(chunksDir, 'manifest.json'), JSON.stringify({ chunkSize: CHUNK_SIZE, chunks: keys }));
  meta.rivers.push(...rivers);
  meta.bridges.push(...bridges);
  for (const l of landmarks) if (!meta.landmarks.some((o) => o.id === l.id)) meta.landmarks.push(l);
  for (const p of newPois) if (!meta.pois.some((o) => o[1] === p[1] && Math.hypot(o[2] - p[2], o[3] - p[3]) < 80)) meta.pois.push(p);
  meta.radarLoopRoads.push(...roads.filter((r) => r.isMain).map(radarOf));
  meta.radarLocalRoads.push(...roads.filter((r) => !r.isMain).map(radarOf));
  meta.availableChunks = keys;
  meta.corridors = corridors;
  writeFileSync(metaPath, JSON.stringify(meta));
  console.log(
    `Corridors: ${roads.length} roads, ${buildings.length} buildings, ${bridges.length} bridges, ${rivers.length} river stretches, ${newPois.length} POIs; ` +
      `${written} chunk files written (${(bytes / 1024).toFixed(0)} KB), ${keys.length} chunks`
  );
  await import('./build-road-index.mjs');
}
