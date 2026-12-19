// Street furniture for the whole map (the Zarzecze core, the streamed basin and the Przegibek
// corridor), from OpenStreetMap plus rules for what OSM does not map:
//   - which stretches of which roads have a pavement (OSM sidewalk=* tags and footway=sidewalk
//     ways where mapped; otherwise built-up main / tertiary streets, judged by the houses along
//     them), where street lamps stand (built-up stretches), and where U-1a delineators guide
//     the way (rural main roads);
//   - zebra crossings (highway=crossing, marked), bus stops (highway=bus_stop, with or without
//     a shelter), street lamps mapped as nodes (highway=street_lamp), speed bumps
//     (traffic_calming=bump|hump|table|cushion) and town entry / exit signs where a main road
//     enters or leaves a place's built-up area (place=village|town + landuse=residential).
//
// Writes:
//   - src/world/streetPlan.json: per road (keyed by roadShapeKey, core and basin alike), its
//     class and arc-length intervals (m) of pavement per side, lamps and delineators;
//   - src/world/coreFurniture.json: the point furniture on the core's roads;
//   - public/chunks/f_{cx}_{cz}.json: the point furniture on the roads a chunk file owns.
// It only reads osmZarzecze.json and the c_*.json chunk files (never rewrites them).
//
// Re-run after fetch-osm.mjs / fetch-basin-osm.mjs (road shapes are the keys):
//   node scripts/fetch-basin-furniture.mjs            (uses data-raw/furniture/overpass.json if present)
//   node scripts/fetch-basin-furniture.mjs --refresh  (fetches from Overpass again)
//   node scripts/fetch-basin-furniture.mjs --corridors (only the roads corridors-osm.mjs added: the
//     plan and the furniture of every other road stay as they are in the files)
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const osm = JSON.parse(readFileSync(join(root, 'src/world/osmZarzecze.json'), 'utf8'));
const chunksDir = join(root, 'public/chunks');
const rawDir = join(root, 'data-raw/furniture');
const corridorsOnly = process.argv.includes('--corridors');
const rawPath = join(rawDir, corridorsOnly ? 'overpass-corridors.json' : 'overpass.json');

const LAT0 = osm.origin.lat;
const LON0 = osm.origin.lon;
const M_LAT = 111_194.9;
const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);
const CHUNK_SIZE = 800;
const toXZ = (lat, lon) => [(lon - LON0) * M_LON, (LAT0 - lat) * M_LAT];
const toLatLon = (x, z) => [LAT0 - z / M_LAT, LON0 + x / M_LON];
const r1 = (v) => Math.round(v * 10) / 10;

// Same key as roadNetwork.ts roadShapeKey()
const shapeKey = (pts) => {
  const a = pts[0];
  const b = pts[pts.length - 1];
  return `${pts.length}|${a[0].toFixed(1)},${a[1].toFixed(1)}|${b[0].toFixed(1)},${b[1].toFixed(1)}`;
};

// ---------------------------------------------------------------------------------------------
// 1. Roads and buildings of the game (core + every chunk file)
// ---------------------------------------------------------------------------------------------
const isAdded = (id) => /^co[rs]-/.test(id); // corridors-osm.mjs
const roads = []; // { key, owner: 'core' | 'cx_cz', wayId, name, highway, width, pts, cum, len }
const addRoad = (owner, r, wayId) => {
  if (!r.points || r.points.length < 2) return;
  const pts = r.points.map(([x, z]) => [x, z]);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  roads.push({ key: shapeKey(pts), owner, wayId, added: isAdded(r.id), name: r.name ?? '', highway: r.highway, width: r.width, pts, cum, len: cum[cum.length - 1] });
};
for (const r of osm.roads) addRoad('core', r, Number(/^way-(\d+)/.exec(r.id)?.[1] ?? 0));
const buildings = osm.buildings.map((b) => [b.x, b.z, b.w * b.d]);
// Full footprints (local x runs along (cos rot, sin rot) in (x, z), as BuildingBuilder draws them), so a
// pavement never runs through a wall where a building stands at the street line
const footprints = osm.buildings.map((b) => ({ x: b.x, z: b.z, w: b.w, d: b.d, rot: b.rot ?? 0, owner: 'core' }));
const chunkFiles = readdirSync(chunksDir).filter((f) => /^c_-?\d+_-?\d+\.json$/.test(f)).sort();
for (const file of chunkFiles) {
  const data = JSON.parse(readFileSync(join(chunksDir, file), 'utf8'));
  const owner = `${data.cx}_${data.cz}`;
  for (const r of data.roads ?? []) addRoad(owner, r, Number(/^(?:basin|co[rs])-(\d+)-/.exec(r.id)?.[1] ?? 0));
  for (const b of data.buildings ?? []) {
    buildings.push([b.x, b.z, b.w * b.d]);
    footprints.push({ x: b.x, z: b.z, w: b.w, d: b.d, rot: b.rot ?? 0, owner, added: !!b.c });
  }
}
console.log(`${roads.length} roads (${roads.filter((r) => r.owner === 'core').length} core), ${buildings.length} buildings`);

// Spatial grids
const GRID = 50;
const grid = (items, xy) => {
  const m = new Map();
  for (const it of items) {
    const [x, z] = xy(it);
    const k = `${Math.floor(x / GRID)},${Math.floor(z / GRID)}`;
    const l = m.get(k);
    if (l) l.push(it);
    else m.set(k, [it]);
  }
  return m;
};
const near = (m, x, z, r) => {
  const out = [];
  const n = Math.ceil(r / GRID);
  const gx = Math.floor(x / GRID);
  const gz = Math.floor(z / GRID);
  for (let dx = -n; dx <= n; dx++) for (let dz = -n; dz <= n; dz++) {
    const l = m.get(`${gx + dx},${gz + dz}`);
    if (l) out.push(...l);
  }
  return out;
};
const bGrid = grid(buildings, (b) => b);
const fGrid = new Map();
for (const f of footprints) {
  const r = Math.hypot(f.w, f.d) / 2;
  for (let gx = Math.floor((f.x - r) / GRID); gx <= Math.floor((f.x + r) / GRID); gx++) {
    for (let gz = Math.floor((f.z - r) / GRID); gz <= Math.floor((f.z + r) / GRID); gz++) {
      const k = `${gx},${gz}`;
      const l = fGrid.get(k);
      if (l) l.push(f);
      else fGrid.set(k, [f]);
    }
  }
}
/** Is (x, z) inside a building's footprint? */
const inBuilding = (x, z) => {
  for (const f of fGrid.get(`${Math.floor(x / GRID)},${Math.floor(z / GRID)}`) ?? []) {
    const dx = x - f.x;
    const dz = z - f.z;
    const c = Math.cos(f.rot);
    const sn = Math.sin(f.rot);
    if (Math.abs(dx * c + dz * sn) < f.w / 2 && Math.abs(-dx * sn + dz * c) < f.d / 2) return true;
  }
  return false;
};
const segs = [];
for (const r of roads) for (let i = 0; i < r.pts.length - 1; i++) segs.push({ r, i });
const segGrid = new Map();
for (const s of segs) {
  const [ax, az] = s.r.pts[s.i];
  const [bx, bz] = s.r.pts[s.i + 1];
  for (let gx = Math.floor(Math.min(ax, bx) / GRID); gx <= Math.floor(Math.max(ax, bx) / GRID); gx++) {
    for (let gz = Math.floor(Math.min(az, bz) / GRID); gz <= Math.floor(Math.max(az, bz) / GRID); gz++) {
      const k = `${gx},${gz}`;
      const l = segGrid.get(k);
      if (l) l.push(s);
      else segGrid.set(k, [s]);
    }
  }
}
/** Nearest road to (x, z) within r: road, arc length, signed lateral offset (+ = side +1), unit direction. */
const snap = (x, z, r, filter = () => true) => {
  let best = null;
  const seen = new Set();
  for (const s of near(segGrid, x, z, r)) {
    if (seen.has(s) || !filter(s.r)) continue;
    seen.add(s);
    const [ax, az] = s.r.pts[s.i];
    const [bx, bz] = s.r.pts[s.i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const l = Math.hypot(dx, dz) || 1;
    const ux = dx / l;
    const uz = dz / l;
    const t = Math.max(0, Math.min(l, (x - ax) * ux + (z - az) * uz));
    const px = ax + ux * t;
    const pz = az + uz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d > r || (best && d >= best.d)) continue;
    // side +1 lies along (-uz, ux), as in RoadBuilder's pavement stations
    const lat = (x - px) * -uz + (z - pz) * ux;
    best = { road: s.r, s: s.r.cum[s.i] + t, d, lat, ux, uz, x: px, z: pz };
  }
  return best;
};
const pointAt = (road, s) => {
  let i = 0;
  while (i < road.pts.length - 2 && road.cum[i + 1] < s) i++;
  const l = road.cum[i + 1] - road.cum[i] || 1;
  const t = Math.max(0, Math.min(1, (s - road.cum[i]) / l));
  const ux = (road.pts[i + 1][0] - road.pts[i][0]) / l;
  const uz = (road.pts[i + 1][1] - road.pts[i][1]) / l;
  return { x: road.pts[i][0] + (road.pts[i + 1][0] - road.pts[i][0]) * t, z: road.pts[i][1] + (road.pts[i + 1][1] - road.pts[i][1]) * t, ux, uz };
};

// ---------------------------------------------------------------------------------------------
// 2. OSM data (cached)
// ---------------------------------------------------------------------------------------------
async function overpass(query) {
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ];
  for (let attempt = 0; attempt < 6; attempt++) {
    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'osm-bake/1.0' },
          body: 'data=' + encodeURIComponent(query),
        });
        const text = await res.text();
        if (res.ok && text.trim().startsWith('{')) {
          const json = JSON.parse(text);
          // Some mirrors lag months behind
          if (Date.now() - Date.parse(json.osm3s?.timestamp_osm_base ?? 0) > 7 * 86_400_000) {
            console.warn(`  ${url}: old data, trying the next server`);
            continue;
          }
          if (Array.isArray(json.elements)) {
            console.log(`  ${json.elements.length} elements from ${url}`);
            return json;
          }
        }
        console.warn(`  ${url}: HTTP ${res.status}`);
      } catch (e) {
        console.warn(`  ${url}: ${e.message}`);
      }
    }
    // Overpass answers 502 / 504 when busy: back off and go round the mirrors again
    await new Promise((r) => setTimeout(r, 4000 * 2 ** attempt));
  }
  throw new Error('All Overpass endpoints failed');
}

let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (const r of roads) for (const [x, z] of corridorsOnly && !r.added ? [] : r.pts) {
  minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
}
const [south, west] = toLatLon(minX - 400, maxZ + 400);
const [north, east] = toLatLon(maxX + 400, minZ - 400);
const BBOX = `${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}`;

let raw;
const cachedMatch = (path) => {
  if (!existsSync(path) || process.argv.includes('--refresh')) return null;
  const data = JSON.parse(readFileSync(path, 'utf8'));
  if ((corridorsOnly || data._bbox) && data._bbox !== BBOX) {
    console.log(`Cache ${path} bbox changed (${data._bbox} → ${BBOX}), re-fetching...`);
    return null;
  }
  return data;
};
raw = cachedMatch(rawPath);
if (raw) {
  console.log(`Overpass data from ${rawPath}`);
} else {
  console.log(`Fetching street furniture from Overpass (${BBOX})...`);
  raw = await overpass(`[out:json][timeout:180];
(
  node["highway"~"^(crossing|bus_stop|street_lamp)$"](${BBOX});
  node["public_transport"="platform"]["bus"="yes"](${BBOX});
  node["traffic_calming"](${BBOX});
  node["place"~"^(village|town|city)$"](${BBOX});
  way["landuse"="residential"](${BBOX});
  way["highway"]["sidewalk"](${BBOX});
  way["highway"]["sidewalk:both"](${BBOX});
  way["highway"]["sidewalk:left"](${BBOX});
  way["highway"]["sidewalk:right"](${BBOX});
  way["footway"="sidewalk"](${BBOX});
);
out tags geom;`);
  raw._bbox = BBOX;
  mkdirSync(rawDir, { recursive: true });
  writeFileSync(rawPath, JSON.stringify(raw));
}

// Locality boundaries (admin_level 8: Zarzecze, Bierna, Tresna, Żywiec...): a town sign carries
// the name of the locality its road is in
const placesPath = join(rawDir, corridorsOnly ? 'localities-corridors.json' : 'localities.json');
let localityRaw = cachedMatch(placesPath);
if (!localityRaw) {
  console.log('Fetching locality boundaries from Overpass...');
  localityRaw = await overpass(`[out:json][timeout:180];
relation["boundary"="administrative"]["admin_level"="8"](${BBOX});
out geom;`);
  localityRaw._bbox = BBOX;
  mkdirSync(rawDir, { recursive: true });
  writeFileSync(placesPath, JSON.stringify(localityRaw));
}
/** Outer ways of a multipolygon joined end to end into closed rings. */
const stitch = (ways) => {
  const left = ways.map((w) => [...w]);
  const rings = [];
  const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5;
  while (left.length) {
    let ring = left.shift();
    let grown = true;
    while (grown && !same(ring[0], ring[ring.length - 1])) {
      grown = false;
      for (let i = 0; i < left.length; i++) {
        const w = left[i];
        const end = ring[ring.length - 1];
        if (same(end, w[0])) ring = ring.concat(w.slice(1));
        else if (same(end, w[w.length - 1])) ring = ring.concat(w.slice(0, -1).reverse());
        else continue;
        left.splice(i, 1);
        grown = true;
        break;
      }
    }
    if (ring.length >= 4) rings.push(ring);
  }
  return rings;
};
const localities = [];
for (const rel of localityRaw.elements) {
  if (rel.type !== 'relation' || !rel.tags?.name) continue;
  const outer = (rel.members ?? []).filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => m.geometry.map((g) => toXZ(g.lat, g.lon)));
  for (const ring of stitch(outer)) localities.push({ name: rel.tags.name, ring });
}
console.log(`${localities.length} locality rings: ${[...new Set(localities.map((l) => l.name))].join(', ')}`);

const nodes = raw.elements.filter((e) => e.type === 'node');
const ways = raw.elements.filter((e) => e.type === 'way' && e.geometry);
const geomXZ = (w) => w.geometry.map((g) => toXZ(g.lat, g.lon));
const count = (f) => nodes.filter(f).length;
console.log(
  `OSM: ${count((n) => n.tags?.highway === 'crossing')} crossings, ${count((n) => n.tags?.highway === 'bus_stop')} bus stops, ` +
    `${count((n) => n.tags?.highway === 'street_lamp')} lamps, ${count((n) => n.tags?.traffic_calming)} calming, ` +
    `${count((n) => n.tags?.place)} places, ${ways.filter((w) => w.tags?.landuse === 'residential').length} residential areas, ` +
    `${ways.filter((w) => w.tags?.footway === 'sidewalk').length} sidewalk ways, ${ways.filter((w) => w.tags?.highway && w.tags.footway !== 'sidewalk').length} roads with sidewalk tags`
);

// ---------------------------------------------------------------------------------------------
// 3. Per-road plan: built-up density, pavements, lamps, delineators
// ---------------------------------------------------------------------------------------------
const BIN = 10;
const MAIN = new Set(['primary', 'secondary', 'tertiary', 'trunk']);
const STREET = new Set(['residential', 'living_street', 'unclassified']);

// OSM sidewalk tags per way id: [side -1 (left of the way), side +1 (right)] = true / false / null
const yes = (v) => v === 'both' || v === 'yes' || v === 'separate';
const tagSides = new Map();
for (const w of ways) {
  const t = w.tags ?? {};
  if (!t.highway || t.footway === 'sidewalk') continue;
  let left = null;
  let right = null;
  const sw = t.sidewalk;
  if (sw === 'both' || sw === 'yes' || sw === 'separate') left = right = true;
  else if (sw === 'left') { left = true; right = false; }
  else if (sw === 'right') { left = false; right = true; }
  else if (sw === 'no' || sw === 'none') left = right = false;
  if (t['sidewalk:both']) left = right = yes(t['sidewalk:both']);
  if (t['sidewalk:left']) left = yes(t['sidewalk:left']);
  if (t['sidewalk:right']) right = yes(t['sidewalk:right']);
  tagSides.set(w.id, [left, right]);
}
// Surveyed where OSM has no sidewalk tags yet (Zarzecze, checked against the orthophoto):
// pavements on both sides of the village's through road and its two side streets to the lake.
// Same rule as a sidewalk=both tag, wherever the way is.
const SURVEYED_BOTH = [87377671, 87377675, 189138440, 303751723, 85642794, 1527495348, 1527495349, 1527495350, 87276680, 1063516232];
for (const id of SURVEYED_BOTH) if (!tagSides.has(id)) tagSides.set(id, [true, true]);
// Mapped sidewalk footways: bins of the road they run beside
const sidewalkBins = new Map(); // road -> [Set(bins) side -1, Set(bins) side +1]
for (const w of ways) {
  if (w.tags?.footway !== 'sidewalk') continue;
  const pts = geomXZ(w);
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const l = Math.hypot(bx - ax, bz - az);
    for (let s = 0; s <= l; s += 4) {
      const x = ax + ((bx - ax) * s) / l;
      const z = az + ((bz - az) * s) / l;
      const hit = snap(x, z, 16, (r) => MAIN.has(r.highway) || STREET.has(r.highway));
      if (!hit || Math.abs(hit.lat) < hit.road.width / 2) continue;
      let e = sidewalkBins.get(hit.road);
      if (!e) sidewalkBins.set(hit.road, (e = [new Set(), new Set()]));
      e[hit.lat > 0 ? 1 : 0].add(Math.floor(hit.s / BIN));
    }
  }
}

/** Houses on one side of a road around arc length s: centres 0..45 m out, ±40 m along. */
const housesBeside = (road, s, side) => {
  const p = pointAt(road, s);
  let n = 0;
  for (const [bx, bz, area] of near(bGrid, p.x, p.z, 70)) {
    if (area < 30) continue; // sheds and garages do not make a street built-up
    const rx = bx - p.x;
    const rz = bz - p.z;
    const along = rx * p.ux + rz * p.uz;
    const lat = (rx * -p.uz + rz * p.ux) * side;
    if (Math.abs(along) <= 40 && lat > road.width / 2 && lat < road.width / 2 + 45) n++;
  }
  return n;
};

/** Bins -> merged intervals [s0, s1], gaps shorter than `fill` closed, runs shorter than `min` dropped. */
const intervals = (flags, len, fill, min) => {
  const out = [];
  let start = -1;
  for (let i = 0; i <= flags.length; i++) {
    if (i < flags.length && flags[i]) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      out.push([start * BIN, Math.min(len, i * BIN)]);
      start = -1;
    }
  }
  const merged = [];
  for (const iv of out) {
    const last = merged[merged.length - 1];
    if (last && iv[0] - last[1] < fill) last[1] = iv[1];
    else merged.push([...iv]);
  }
  return merged.filter(([a, b]) => b - a >= min || (a <= 0.01 && b >= len - 0.01)).map(([a, b]) => [r1(a), r1(b)]);
};

/** Pavement intervals minus the stretches where the 2 m strip would run into a building. */
const PAVE_W = 2.2; // kerb + walk (RoadBuilder.buildPavementSteps)
/** mapData.widenForDrift(): the drawn carriageway, which the kerb hugs. */
const drawnWidth = (w) => (w >= 8 ? w + 1.0 : w >= 6 ? w + 0.8 : w + 0.5);
const cutAtBuildings = (road, side, ivs) => {
  if (ivs.length === 0) return ivs;
  const half = drawnWidth(road.width) / 2;
  const out = [];
  for (const [a, b] of ivs) {
    let start = a;
    let blockedFrom = -1;
    for (let s = a; s <= b + 0.01; s += 1) {
      const p = pointAt(road, Math.min(s, b));
      let hit = false;
      for (const off of [0.3, 1.0, PAVE_W - 0.2]) {
        const lat = (half + off) * side;
        if (inBuilding(p.x - p.uz * lat, p.z + p.ux * lat)) { hit = true; break; }
      }
      if (hit && blockedFrom < 0) {
        blockedFrom = s;
        if (s - 1.5 - start >= 10) out.push([r1(start), r1(s - 1.5)]);
      } else if (!hit && blockedFrom >= 0) {
        start = s + 1.5;
        blockedFrom = -1;
      }
    }
    if (blockedFrom < 0 && b - start >= 10) out.push([r1(start), r1(b)]);
    else if (blockedFrom < 0 && start === a) out.push([a, b]);
  }
  return out;
};

const plan = {};
const stats = { pave: { core: 0, out: 0 }, lamps: { core: 0, out: 0 }, road: { core: 0, out: 0 } };
for (const road of roads) {
  const n = Math.max(1, Math.ceil(road.len / BIN));
  const cls = road.highway;
  const kind = MAIN.has(cls) ? 'main' : STREET.has(cls) ? 'street' : 'other';
  const left = [];
  const right = [];
  for (let b = 0; b < n; b++) {
    const s = Math.min(road.len, (b + 0.5) * BIN);
    left.push(housesBeside(road, s, -1));
    right.push(housesBeside(road, s, 1));
  }
  const tags = tagSides.get(road.wayId) ?? [null, null];
  const mapped = sidewalkBins.get(road) ?? [new Set(), new Set()];
  const pave = [left, right].map((own, k) => {
    const other = k === 0 ? right : left;
    if (tags[k] === false) return [];
    if (kind === 'other') return [];
    const flags = own.map((h, b) => {
      if (tags[k] === true) return true;
      if (mapped[k].has(b)) return true;
      // Main roads through a village have a pavement on the built-up side; a town street
      // (houses close on both sides) has them on both
      if (kind === 'main') return h >= 3 || (h >= 2 && other[b] >= 2);
      return h >= 4 && other[b] >= 3;
    });
    return cutAtBuildings(road, k === 0 ? -1 : 1, intervals(flags, road.len, 40, 30));
  });
  const built = left.map((h, b) => h + right[b] >= 3 || (h >= 2 || right[b] >= 2));
  const lampIv = kind === 'other' ? [] : intervals(built, road.len, 80, 60);
  // Lamps stand on the pavement side, or the side with more houses
  const lamps = lampIv.map(([a, b]) => {
    const b0 = Math.floor(a / BIN);
    const b1 = Math.ceil(b / BIN);
    let l = 0;
    let rr = 0;
    for (let i = b0; i < b1 && i < n; i++) { l += left[i]; rr += right[i]; }
    const pl = pave[0].some(([p0, p1]) => p1 > a && p0 < b);
    const pr = pave[1].some(([p0, p1]) => p1 > a && p0 < b);
    const side = pl && !pr ? -1 : pr && !pl ? 1 : l > rr ? -1 : 1;
    return [a, b, side];
  });
  const rural = built.map((v) => !v);
  const deli = kind === 'main' || cls === 'unclassified' ? intervals(rural, road.len, 30, 60) : [];
  const entry = { h: cls, p: pave, l: lamps, d: deli };
  plan[road.key] = entry;
  const where = road.owner === 'core' ? 'core' : 'out';
  stats.road[where] += road.len;
  for (const side of pave) for (const [a, b] of side) stats.pave[where] += b - a;
  for (const [a, b] of lamps) stats.lamps[where] += (b - a) / 42;
}
console.log(
  `Plan: road km core ${(stats.road.core / 1000).toFixed(1)} / outside ${(stats.road.out / 1000).toFixed(1)}; ` +
    `pavement km core ${(stats.pave.core / 1000).toFixed(1)} / outside ${(stats.pave.out / 1000).toFixed(1)}; ` +
    `~lamps core ${Math.round(stats.lamps.core)} / outside ${Math.round(stats.lamps.out)}`
);

// ---------------------------------------------------------------------------------------------
// 4. Point furniture, assigned to the chunk file (or the core) that owns the road it stands on
// ---------------------------------------------------------------------------------------------
const files = new Map(); // owner -> { crossings, busStops, lamps, bumps, townSigns, houses }
const bucket = (owner) => {
  let f = files.get(owner);
  if (!f) files.set(owner, (f = { crossings: [], busStops: [], lamps: [], bumps: [], townSigns: [], houses: [] }));
  return f;
};

// Houses another owner builds (the core, a neighbouring chunk) within reach of this owner's
// roads: the runtime only knows its own houses, so a post at a chunk edge would otherwise stand
// in a wall. [x, z, w, d, rot] in the footprint frame of the chunk files.
let foreignHouses = 0;
for (const f of footprints) {
  const reach = Math.hypot(f.w, f.d) / 2 + 16;
  const owners = new Set();
  for (const sg of near(segGrid, f.x, f.z, reach)) {
    if (sg.r.owner === f.owner || owners.has(sg.r.owner)) continue;
    const [ax, az] = sg.r.pts[sg.i];
    const [bx, bz] = sg.r.pts[sg.i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((f.x - ax) * dx + (f.z - az) * dz) / l2));
    if (Math.hypot(f.x - ax - dx * t, f.z - az - dz * t) <= reach) owners.add(sg.r.owner);
  }
  for (const o of owners) {
    bucket(o).houses.push([r1(f.x), r1(f.z), r1(f.w), r1(f.d), Math.round(f.rot * 1000) / 1000]);
    foreignHouses++;
  }
}
const drivable = (r) => MAIN.has(r.highway) || STREET.has(r.highway) || r.highway === 'service';

// Zebra crossings: crossing nodes on a carriageway, painted unless mapped as unmarked
let skippedCrossings = 0;
for (const n of nodes) {
  const t = n.tags ?? {};
  if (t.highway !== 'crossing') continue;
  if (t.crossing === 'unmarked' || t.crossing === 'no' || t['crossing:markings'] === 'no' || t.railway) {
    skippedCrossings++;
    continue;
  }
  const [x, z] = toXZ(n.lat, n.lon);
  // The game's polylines are simplified a little: a node on the way can sit up to ~5 m off
  const hit = snap(x, z, 6, drivable);
  if (!hit) {
    skippedCrossings++;
    continue;
  }
  const f = bucket(hit.road.owner);
  if (f.crossings.some((c) => Math.hypot(c.x - hit.x, c.z - hit.z) < 6)) continue;
  f.crossings.push({ k: hit.road.key, s: r1(hit.s), x: r1(hit.x), z: r1(hit.z) });
}

// Bus stops: the stop pole (and shelter, unless mapped without one) beside the road, on the
// side the node lies; platforms mapped next to a stop node are the same stop
const stopNodes = nodes.filter((n) => n.tags?.highway === 'bus_stop' || (n.tags?.public_transport === 'platform' && n.tags?.bus === 'yes'));
stopNodes.sort((a, b) => (a.tags?.highway === 'bus_stop' ? 0 : 1) - (b.tags?.highway === 'bus_stop' ? 0 : 1));
const stopsPlaced = [];
for (const n of stopNodes) {
  const t = n.tags ?? {};
  const [x, z] = toXZ(n.lat, n.lon);
  if (stopsPlaced.some(([px, pz]) => Math.hypot(px - x, pz - z) < 25)) continue;
  const hit = snap(x, z, 30, (r) => MAIN.has(r.highway) || STREET.has(r.highway));
  if (!hit) continue;
  stopsPlaced.push([x, z]);
  // A node mapped on the carriageway: the stop is on the right of the way's direction
  const side = Math.abs(hit.lat) < 1 ? 1 : Math.sign(hit.lat);
  bucket(hit.road.owner).busStops.push({
    k: hit.road.key,
    s: r1(hit.s),
    side,
    name: (t.name ?? '').slice(0, 40),
    shelter: t.shelter === 'no' ? 0 : 1,
  });
}

// Street lamps mapped as nodes (a few in the basin)
for (const n of nodes) {
  if (n.tags?.highway !== 'street_lamp') continue;
  const [x, z] = toXZ(n.lat, n.lon);
  const hit = snap(x, z, 25, drivable);
  if (!hit) continue;
  bucket(hit.road.owner).lamps.push({ k: hit.road.key, s: r1(hit.s), side: hit.lat >= 0 ? 1 : -1 });
}

// Speed bumps
for (const n of nodes) {
  const tc = n.tags?.traffic_calming;
  if (!tc || !/^(bump|hump|table|cushion|yes)$/.test(tc)) continue;
  const [x, z] = toXZ(n.lat, n.lon);
  const hit = snap(x, z, 6, drivable);
  if (!hit) continue;
  bucket(hit.road.owner).bumps.push({ k: hit.road.key, s: r1(hit.s), kind: tc === 'table' ? 'table' : 'bump' });
}

// Town signs: where a road the through traffic uses enters or leaves a place's built-up area.
// A landuse=residential area belongs to the nearest village / town; the road is "in" a place
// where it runs inside (or within 25 m of) one of its areas.
const places = nodes
  .filter((n) => n.tags?.place && n.tags?.name)
  .map((n) => ({ name: n.tags.name, kind: n.tags.place, xz: toXZ(n.lat, n.lon) }));
const areas = [];
for (const w of ways) {
  if (w.tags?.landuse !== 'residential') continue;
  const poly = geomXZ(w);
  if (poly.length < 4) continue;
  let cx = 0, cz = 0;
  for (const [x, z] of poly) { cx += x; cz += z; }
  cx /= poly.length; cz /= poly.length;
  let best = null;
  for (const p of places) {
    const d = Math.hypot(p.xz[0] - cx, p.xz[1] - cz);
    const reach = p.kind === 'village' ? 2200 : 4500;
    if (d < reach && (!best || d < best.d)) best = { p, d };
  }
  if (!best) continue;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  areas.push({ poly, name: best.p.name, box: [x0 - 30, x1 + 30, z0 - 30, z1 + 30] });
}
const inPoly = (x, z, poly) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};
const distToPoly = (x, z, poly) => {
  let d = Infinity;
  for (let i = 0; i < poly.length - 1; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[i + 1];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    d = Math.min(d, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return d;
};
/** Name of the locality whose boundary holds (x, z). */
const localityAt = (x, z) => localities.find((l) => inPoly(x, z, l.ring))?.name ?? null;
/** The built-up area (a residential landuse, or within 25 m of one) of a locality, or null outside any. */
const placeAt = (x, z) => {
  for (const a of areas) {
    if (x < a.box[0] || x > a.box[1] || z < a.box[2] || z > a.box[3]) continue;
    if (inPoly(x, z, a.poly) || distToPoly(x, z, a.poly) < 25) return localityAt(x, z) ?? a.name;
  }
  return null;
};
// Through roads are chained across OSM way splits (same class, end to end), so a boundary at a
// way split is still one transition
const signRoads = roads.filter((r) => MAIN.has(r.highway) || r.highway === 'unclassified');
const endKey = (p) => `${Math.round(p[0])},${Math.round(p[1])}`;
const byStart = new Map();
for (const r of signRoads) {
  const k = endKey(r.pts[0]);
  const l = byStart.get(k);
  if (l) l.push(r);
  else byStart.set(k, [r]);
}
const hasPred = new Set();
for (const r of signRoads) for (const q of byStart.get(endKey(r.pts[r.pts.length - 1])) ?? []) if (q !== r && q.highway === r.highway) hasPred.add(q);
const used = new Set();
const chains = [];
for (const start of [...signRoads.filter((r) => !hasPred.has(r)), ...signRoads]) {
  if (used.has(start)) continue;
  const chain = [];
  let cur = start;
  while (cur && !used.has(cur)) {
    used.add(cur);
    chain.push(cur);
    cur = (byStart.get(endKey(cur.pts[cur.pts.length - 1])) ?? []).find((q) => !used.has(q) && q.highway === cur.highway);
  }
  chains.push(chain);
}
let townSignCount = 0;
const townNames = new Set();
for (const chain of chains) {
  // Sample the chain every 10 m: [road, s, place]
  const samples = [];
  for (const road of chain) {
    for (let s = 0; s < road.len; s += 10) {
      const p = pointAt(road, s);
      samples.push({ road, s, name: placeAt(p.x, p.z) });
    }
  }
  if (samples.length < 2) continue;
  // Close gaps shorter than 150 m inside a place; ignore stretches shorter than 120 m
  const runs = [];
  for (const smp of samples) {
    const last = runs[runs.length - 1];
    if (last && last.name === smp.name) last.to = smp;
    else runs.push({ name: smp.name, from: smp, to: smp, n0: runs.length });
  }
  const len = (run) => samples.indexOf(run.to) - samples.indexOf(run.from) + 1;
  for (let i = 1; i < runs.length - 1; i++) {
    if (runs[i].name === null && runs[i - 1].name && runs[i - 1].name === runs[i + 1].name && len(runs[i]) * 10 < 300) runs[i].name = runs[i - 1].name;
  }
  const merged = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.name === run.name) last.to = run.to;
    else merged.push({ ...run });
  }
  const solid = merged.filter((run) => run.name === null || len(run) * 10 >= 150);
  for (let i = 1; i < solid.length; i++) {
    const a = solid[i - 1];
    const b = solid[i];
    if (a.name === b.name) continue;
    // The boundary lies between a's last sample and b's first: put the signs at b's start
    const at = b.from;
    const sign = (name, kind, dir) => {
      townSignCount++;
      townNames.add(name);
      bucket(at.road.owner).townSigns.push({ k: at.road.key, s: r1(at.s), name, kind, dir });
    };
    // dir +1: for traffic along the way's direction; -1: against it
    if (b.name) sign(b.name, 'entry', 1);
    if (a.name) sign(a.name, 'exit', 1);
    if (a.name) sign(a.name, 'entry', -1);
    if (b.name) sign(b.name, 'exit', -1);
  }
}

// ---------------------------------------------------------------------------------------------
// 5. Write
// ---------------------------------------------------------------------------------------------
/** --corridors: what the files hold for every road that was there before stays, word for word. */
function keepExisting() {
  const addedKeys = new Set(roads.filter((r) => r.added).map((r) => r.key));
  const oldPlan = JSON.parse(readFileSync(join(root, 'src/world/streetPlan.json'), 'utf8'));
  const merged = {};
  for (const k in oldPlan) if (!addedKeys.has(k)) merged[k] = oldPlan[k];
  for (const k of addedKeys) merged[k] = plan[k];
  for (const k in plan) delete plan[k];
  Object.assign(plan, merged);
  const addedHouses = new Set(footprints.filter((f) => f.added).map((f) => `${r1(f.x)},${r1(f.z)}`));
  for (const owner of ['core', ...chunkFiles.map((f) => f.slice(2, -5))]) {
    const path = owner === 'core' ? join(root, 'src/world/coreFurniture.json') : join(chunksDir, `f_${owner}.json`);
    if (!existsSync(path)) continue;
    const old = JSON.parse(readFileSync(path, 'utf8'));
    const now = bucket(owner);
    for (const list of Object.keys(now)) {
      if (list === 'houses') {
        const kept = old.houses.filter((h) => !addedHouses.has(`${h[0]},${h[1]}`));
        const have = new Set(kept.map((h) => `${h[0]},${h[1]}`));
        now.houses = owner === 'core' ? old.houses : [...kept, ...now.houses.filter((h) => !have.has(`${h[0]},${h[1]}`))];
      } else now[list] = [...old[list].filter((e) => !addedKeys.has(e.k)), ...now[list].filter((e) => addedKeys.has(e.k))];
    }
  }
}

if (corridorsOnly) keepExisting();
writeFileSync(join(root, 'src/world/streetPlan.json'), JSON.stringify(plan));
const empty = { crossings: [], busStops: [], lamps: [], bumps: [], townSigns: [], houses: [] };
writeFileSync(join(root, 'src/world/coreFurniture.json'), JSON.stringify(files.get('core') ?? empty));
for (const f of readdirSync(chunksDir)) if (/^f_-?\d+_-?\d+\.json$/.test(f)) rmSync(join(chunksDir, f));
let written = 0;
for (const file of chunkFiles) {
  const owner = file.slice(2, -5);
  // Every chunk gets its sidecar (an empty one too), so the game never asks for a missing file
  writeFileSync(join(chunksDir, `f_${owner}.json`), JSON.stringify(files.get(owner) ?? empty));
  written++;
}
const total = (k) => [...files.values()].reduce((a, f) => a + f[k].length, 0);
const core = (k) => (files.get('core')?.[k].length ?? 0);
console.log(
  `Furniture (core / all): crossings ${core('crossings')} / ${total('crossings')} (${skippedCrossings} unmarked or off-road), ` +
    `bus stops ${core('busStops')} / ${total('busStops')}, OSM lamps ${core('lamps')} / ${total('lamps')}, ` +
    `bumps ${core('bumps')} / ${total('bumps')}, town signs ${core('townSigns')} / ${townSignCount}`
);
console.log(`Town signs for: ${[...townNames].sort().join(', ')}`);
console.log(`${foreignHouses} houses listed for the owners whose roads pass them`);
console.log(`Wrote streetPlan.json, coreFurniture.json and ${written} f_*.json chunk files`);
