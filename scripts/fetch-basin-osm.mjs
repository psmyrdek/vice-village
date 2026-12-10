// Fetches full Jezioro Żywieckie basin data:
// - Closed Jezioro Żywieckie water polygon & Zapora Tresna dam
// - Żylica & Soła rivers + all road & rail bridges
// - Main lake-loop road network (Tresna - Oczków - Żywiec - Pietrzykowice - Zarzecze)
// - Roadside buildings & landmarks along the lake loop
// - The Przegibek corridor: DW 948 + ul. Bielska from Zapora w Tresnej up to Przełęcz Przegibek,
//   its roadside buildings, the Soła below the dam and Jezioro Międzybrodzkie (meta.przegibek)
// Writes:
//   - updates src/world/osmZarzecze.json with Zarzecze rivers & bridges
//   - src/world/lakeBasinMeta.json (lake polygon, dam, rivers, bridges, loop roads overview, landmarks)
//   - public/chunks/manifest.json & public/chunks/c_{cx}_{cz}.json (800 m spatial chunks for lazy streaming)
// Usage: node scripts/fetch-basin-osm.mjs
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const osmPath = join(root, 'src/world/osmZarzecze.json');
const existingOsm = JSON.parse(readFileSync(osmPath, 'utf8'));

const LAT0 = existingOsm.origin.lat;
const LON0 = existingOsm.origin.lon;
const M_LAT = 111_194.9;
const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);

const CHUNK_SIZE = 800;

// Zarzecze core (loaded eagerly in osmZarzecze.json)
const ZARZECZE_CORE = existingOsm.bounds || { minX: -950, maxX: 620, minZ: -850, maxZ: 1100 };

// Full Jezioro Żywieckie basin playable bounds
const BASIN_BOUNDS = {
  minX: -1250,
  maxX: 4750,
  minZ: -3550,
  maxZ: 3150,
};

function toXZ(lat, lon) {
  return [
    Math.round((lon - LON0) * M_LON * 10) / 10,
    Math.round((LAT0 - lat) * M_LAT * 10) / 10,
  ];
}

function toLatLon(x, z) {
  return [LAT0 - z / M_LAT, LON0 + x / M_LON];
}

const [south, west] = toLatLon(BASIN_BOUNDS.minX - 150, BASIN_BOUNDS.maxZ + 150);
const [north, east] = toLatLon(BASIN_BOUNDS.maxX + 150, BASIN_BOUNDS.minZ - 150);
const BBOX = `${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}`;

function clipSegment(x0, z0, x1, z1, box) {
  const LEFT = 1, RIGHT = 2, BOTTOM = 4, TOP = 8;
  const code = (x, z) =>
    (x < box.minX ? LEFT : x > box.maxX ? RIGHT : 0) |
    (z < box.minZ ? TOP : z > box.maxZ ? BOTTOM : 0);
  let c0 = code(x0, z0), c1 = code(x1, z1);
  while (true) {
    if (!(c0 | c1)) return [[x0, z0], [x1, z1]];
    if (c0 & c1) return null;
    const c = c0 || c1;
    let x, z;
    if (c & TOP) { x = x0 + ((x1 - x0) * (box.minZ - z0)) / (z1 - z0); z = box.minZ; }
    else if (c & BOTTOM) { x = x0 + ((x1 - x0) * (box.maxZ - z0)) / (z1 - z0); z = box.maxZ; }
    else if (c & RIGHT) { z = z0 + ((z1 - z0) * (box.maxX - x0)) / (x1 - x0); x = box.maxX; }
    else { z = z0 + ((z1 - z0) * (box.minX - x0)) / (x1 - x0); x = box.minX; }
    if (c === c0) { x0 = x; z0 = z; c0 = code(x0, z0); }
    else { x1 = x; z1 = z; c1 = code(x1, z1); }
  }
}

function clipPolyline(pts, box) {
  const chains = [];
  let cur = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = clipSegment(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], box);
    if (!seg) {
      if (cur.length >= 2) chains.push(cur);
      cur = [];
      continue;
    }
    const [a, b] = seg.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]);
    if (cur.length === 0) cur.push(a, b);
    else {
      const prev = cur[cur.length - 1];
      if (Math.hypot(prev[0] - a[0], prev[1] - a[1]) > 0.25) {
        if (cur.length >= 2) chains.push(cur);
        cur = [a, b];
      } else cur.push(b);
    }
  }
  if (cur.length >= 2) chains.push(cur);
  return chains;
}

function simplifyPolyline(pts, minDist) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = out[out.length - 1];
    if (Math.hypot(pts[i][0] - prev[0], pts[i][1] - prev[1]) >= minDist) {
      out.push(pts[i]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function formatStreetName(raw) {
  if (!raw || !raw.trim()) return '';
  const n = raw.trim();
  if (/^(ul\.|al\.|pl\.|os\.|droga|dw|dk|s1)/i.test(n)) return n;
  return `ul. ${n}`;
}

// Roads being rebuilt are tagged highway=construction in OSM (e.g. ul. Beskidzka between
// Zarzecze and Tresna); treat them as the road class they are being built as, so the map keeps
// the connection. Unlabelled ones default to tertiary; expressways under construction are skipped.
function drivableClass(tags) {
  if (tags.highway !== 'construction') return tags.highway;
  const cls = tags.construction || (tags.name ? 'tertiary' : '');
  return /^(secondary|tertiary|unclassified|residential)$/.test(cls) ? cls : '';
}

function roadWidth(highway, name) {
  if (/^(trunk|primary)/.test(highway)) return 9.5;
  if (/^secondary/.test(highway)) return 9.0;
  if (/^tertiary/.test(highway) || /Beskidzka|Kopernika|Wyszyńskiego|Krakowska|Żywiecka/.test(name)) return 8.5;
  if (highway === 'unclassified') return 6.5;
  if (highway === 'living_street') return 5.0;
  if (highway === 'service') return 4.8;
  return 6.0;
}

function pointToSegDist(px, pz, x1, z1, x2, z2) {
  const dx = x2 - x1, dz = z2 - z1;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-6) return Math.hypot(px - x1, pz - z1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / l2));
  return Math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz));
}

function fitBuildingBox(pts) {
  if (pts.length < 3) return null;
  const n = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1] ? pts.length - 1 : pts.length;
  if (n < 3) return null;
  let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += pts[i][0]; cz += pts[i][1]; }
  cx /= n; cz /= n;
  let bestLen = 0, rot = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > bestLen) { bestLen = len; rot = Math.atan2(b[1] - a[1], b[0] - a[0]); }
  }
  const cos = Math.cos(-rot), sin = Math.sin(-rot);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < n; i++) {
    const dx = pts[i][0] - cx, dz = pts[i][1] - cz;
    const u = dx * cos - dz * sin, v = dx * sin + dz * cos;
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }
  const w = maxU - minU, d = maxV - minV;
  if (w < 3 || d < 3 || w > 90 || d > 90) return null;
  return {
    x: Math.round(cx * 10) / 10,
    z: Math.round(cz * 10) / 10,
    w: Math.round(w * 10) / 10,
    d: Math.round(d * 10) / 10,
    rot: Math.round(rot * 1000) / 1000,
  };
}

async function overpass(query) {
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ];
  for (let attempt = 0; attempt < 4; attempt++) {
    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'vice-village/1.0' },
          body: 'data=' + encodeURIComponent(query),
        });
        const text = await res.text();
        if (res.ok && text.trim().startsWith('{')) {
          const json = JSON.parse(text);
          if (Array.isArray(json.elements)) {
            console.log(`  Fetched ${json.elements.length} elements from ${url}`);
            return json;
          }
        }
        console.warn(`  ${url}: HTTP ${res.status}`);
      } catch (e) {
        console.warn(`  ${url}: ${e.message}`);
      }
    }
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  throw new Error('All Overpass endpoints failed');
}

// Stitch OSM relation outer ways into closed rings
function stitchRings(waysNodesList) {
  const unused = waysNodesList.map((arr) => [...arr]);
  const rings = [];
  while (unused.length > 0) {
    let ring = unused.shift();
    let changed = true;
    while (changed && ring[0] !== ring[ring.length - 1]) {
      changed = false;
      const tail = ring[ring.length - 1];
      const head = ring[0];
      for (let i = 0; i < unused.length; i++) {
        const w = unused[i];
        if (w[0] === tail) {
          ring = ring.concat(w.slice(1));
          unused.splice(i, 1);
          changed = true;
          break;
        } else if (w[w.length - 1] === tail) {
          ring = ring.concat(w.slice(0, -1).reverse());
          unused.splice(i, 1);
          changed = true;
          break;
        } else if (w[w.length - 1] === head) {
          ring = w.slice(0, -1).concat(ring);
          unused.splice(i, 1);
          changed = true;
          break;
        } else if (w[0] === head) {
          ring = w.slice(1).reverse().concat(ring);
          unused.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    rings.push(ring);
  }
  return rings;
}

console.log('1/2 Fetching Jezioro Żywieckie, rivers, dam, main loop roads & bridges...');
const qMain = `[out:json][timeout:60];
(
  way["name"~"Jezioro Żywieckie",i]["natural"="water"](${BBOX});
  relation["name"~"Jezioro Żywieckie",i]["natural"="water"](${BBOX});
  way["waterway"="dam"](${BBOX});
  way["waterway"="river"](${BBOX});
  way["highway"~"^(trunk|primary|secondary|tertiary)(_link)?$"](${BBOX});
  way["highway"~"^(unclassified|residential|living_street)$"](${BBOX});
  way["highway"="service"]["name"](${BBOX});
  way["highway"="construction"](${BBOX});
  way["railway"="rail"](${BBOX});
  way["bridge"]["highway"](${BBOX});
  way["bridge"]["railway"](${BBOX});
);
out body;
>;
out skel qt;`;

const dMain = await overpass(qMain);
const nodes = new Map();
const waysById = new Map();
for (const el of dMain.elements) {
  if (el.type === 'node') nodes.set(el.id, el);
  else if (el.type === 'way') waysById.set(el.id, el);
}

// 1. Closed Jezioro Żywieckie outer polygon (way or relation)
const lakeWay = dMain.elements
  .filter((el) => el.type === 'way' && /Jezioro Żywieckie/i.test(el.tags?.name || ''))
  .sort((a, b) => (b.nodes?.length || 0) - (a.nodes?.length || 0))[0];
const lakeRel = dMain.elements.find(
  (el) => el.type === 'relation' && /Jezioro Żywieckie/i.test(el.tags?.name || '')
);
let lakePolygon = [];
if (lakeWay && lakeWay.nodes?.length >= 20) {
  const rawPts = lakeWay.nodes.map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  lakePolygon = simplifyPolyline(rawPts, 14);
} else if (lakeRel) {
  const outerNodeLists = [];
  for (const m of lakeRel.members || []) {
    if (m.type === 'way' && m.role === 'outer') {
      const w = waysById.get(m.ref);
      if (w && w.nodes?.length >= 2) outerNodeLists.push(w.nodes);
    }
  }
  const rings = stitchRings(outerNodeLists);
  rings.sort((a, b) => b.length - a.length);
  if (rings.length > 0) {
    const rawPts = rings[0].map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
    lakePolygon = simplifyPolyline(rawPts, 10);
  }
}
console.log(`  Lake polygon: ${lakePolygon.length} pts`);

// 2. Zapora Tresna dam
let damPolygon = [];
for (const el of dMain.elements) {
  if (el.type === 'way' && el.tags?.waterway === 'dam') {
    const pts = (el.nodes || []).map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
    if (pts.length > damPolygon.length) damPolygon = pts;
  }
}
console.log(`  Dam polygon: ${damPolygon.length} pts`);

// 3. Rivers (Żylica, Soła, Koszarawa, Kalonka)
const rivers = [];
for (const el of dMain.elements) {
  if (el.type !== 'way' || el.tags?.waterway !== 'river') continue;
  const name = el.tags.name || 'Rzeka';
  const pts = (el.nodes || []).map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  const chains = clipPolyline(pts, BASIN_BOUNDS);
  const width = /Soła/i.test(name) ? 24 : /Żylica/i.test(name) ? 14 : 10;
  chains.forEach((chain, idx) => {
    rivers.push({
      id: `river-${el.id}-${idx}`,
      name,
      width,
      points: simplifyPolyline(chain, 6),
    });
  });
}
console.log(`  Rivers: ${rivers.length} chains (${[...new Set(rivers.map((r) => r.name))].join(', ')})`);

// 4. Bridges (road & rail bridges)
const bridges = [];
for (const el of dMain.elements) {
  if (el.type !== 'way' || !el.tags?.bridge) continue;
  const hw = el.tags.highway || '';
  const rl = el.tags.railway || '';
  if (!hw && rl !== 'rail') continue;
  if (hw && !/^(primary|secondary|tertiary|unclassified|residential|living_street)$/.test(hw)) continue;
  const pts = (el.nodes || []).map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  if (pts.length < 2) continue;
  const len = pts.reduce((acc, p, i) => (i === 0 ? 0 : acc + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1])), 0);
  if (len < 10) continue; // skip tiny 3m culverts
  const cx = (pts[0][0] + pts[pts.length - 1][0]) / 2;
  const cz = (pts[0][1] + pts[pts.length - 1][1]) / 2;
  if (cx < BASIN_BOUNDS.minX || cx > BASIN_BOUNDS.maxX || cz < BASIN_BOUNDS.minZ || cz > BASIN_BOUNDS.maxZ) continue;
  const name = el.tags.name ? formatStreetName(el.tags.name) : rl === 'rail' ? 'Most kolejowy' : 'Most';
  bridges.push({
    id: `bridge-${el.id}`,
    name,
    kind: rl === 'rail' ? 'rail' : 'road',
    width: rl === 'rail' ? 5.2 : roadWidth(hw, name),
    points: pts,
  });
}
console.log(`  Bridges: ${bridges.length} (${bridges.filter((b) => b.kind === 'rail').length} rail, ${bridges.filter((b) => b.kind === 'road').length} road)`);

// 5. Outer roads (outside Zarzecze core: main loop + residential/living_street/named service streets)
const isInsideCore = (x, z) =>
  x >= ZARZECZE_CORE.minX + 5 && x <= ZARZECZE_CORE.maxX - 5 &&
  z >= ZARZECZE_CORE.minZ + 5 && z <= ZARZECZE_CORE.maxZ - 5;

// Core roads in osmZarzecze.json end exactly on the core rectangle, so outer pieces are cut on
// that same line: the two halves of a road then meet end to end instead of overlapping.
// (Also used with BASIN_BOUNDS to keep only the Przegibek corridor road outside the basin.)
function trimCoreInterior(pts, box = ZARZECZE_CORE) {
  const chains = [];
  let cur = [];
  const flush = () => {
    if (cur.length >= 2) chains.push(cur);
    cur = [];
  };
  const same = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.06;
  const r1 = ([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10];
  const addPiece = (p, q) => {
    if (same(p, q)) return;
    if (cur.length && same(cur[cur.length - 1], p)) cur.push(q);
    else {
      flush();
      cur = [p, q];
    }
  };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const inside = clipSegment(a[0], a[1], b[0], b[1], box);
    if (!inside) {
      addPiece(a, b);
      continue;
    }
    const in0 = r1(inside[0]), in1 = r1(inside[1]);
    addPiece(a, in0); // part before entering the core
    flush();
    addPiece(in1, b); // part after leaving the core
  }
  flush();
  return chains;
}

const MAIN_HW_RE = /^(trunk|primary|secondary|tertiary)(_link)?$/;
const LOCAL_HW_RE = /^(unclassified|residential|living_street|service)$/;

const outerRoads = [];
const allRoadSegments = [];
for (const el of dMain.elements) {
  if (el.type !== 'way' || !el.tags?.highway) continue;
  const hw = drivableClass(el.tags);
  const isMain = MAIN_HW_RE.test(hw);
  if (!isMain && !LOCAL_HW_RE.test(hw)) continue;
  if (hw === 'service' && !el.tags.name) continue;
  const pts = (el.nodes || []).map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  if (pts.length < 2) continue;
  const chains = clipPolyline(pts, BASIN_BOUNDS);
  const name = formatStreetName(el.tags.name || (el.tags.ref ? `DW ${el.tags.ref}` : isMain ? 'Droga wokół jeziora' : ''));
  const width = roadWidth(hw, name);
  chains.forEach((chain, idx) => {
    const outerChains = trimCoreInterior(chain);
    outerChains.forEach((oc, subIdx) => {
      const simp = simplifyPolyline(oc, 4);
      outerRoads.push({
        id: `basin-${el.id}-${idx}-${subIdx}`,
        name,
        highway: hw,
        width,
        points: simp,
        isMain,
      });
      for (let i = 0; i < simp.length - 1; i++) {
        allRoadSegments.push([simp[i][0], simp[i][1], simp[i + 1][0], simp[i + 1][1]]);
      }
    });
  });
}
console.log(`  Outer roads: ${outerRoads.length} ways (${outerRoads.filter((r) => r.isMain).length} main, ${outerRoads.filter((r) => !r.isMain).length} local)`);

// 6. Fetch roadside buildings along the lake loop (outside Zarzecze core)
console.log('2/2 Fetching lakeside buildings around the lake loop...');
const qBld = `[out:json][timeout:60];
(
  way["building"](${BBOX});
);
out body;
>;
out skel qt;`;

const dBld = await overpass(qBld);
const bNodes = new Map();
for (const el of dBld.elements) if (el.type === 'node') bNodes.set(el.id, el);

// Build spatial hash of outer road segments (200 m cells) so filtering buildings near roads is instant
const SEG_CELL = 200;
const segGrid = new Map();
for (const seg of allRoadSegments) {
  const minCx = Math.floor((Math.min(seg[0], seg[2]) - 100) / SEG_CELL);
  const maxCx = Math.floor((Math.max(seg[0], seg[2]) + 100) / SEG_CELL);
  const minCz = Math.floor((Math.min(seg[1], seg[3]) - 100) / SEG_CELL);
  const maxCz = Math.floor((Math.max(seg[1], seg[3]) + 100) / SEG_CELL);
  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const k = `${cx},${cz}`;
      if (!segGrid.has(k)) segGrid.set(k, []);
      segGrid.get(k).push(seg);
    }
  }
}

const outerBuildings = [];
for (const el of dBld.elements) {
  if (el.type !== 'way' || !el.tags?.building) continue;
  const pts = (el.nodes || []).map((id) => bNodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  const box = fitBuildingBox(pts);
  if (!box) continue;
  if (isInsideCore(box.x, box.z)) continue;
  if (box.x < BASIN_BOUNDS.minX || box.x > BASIN_BOUNDS.maxX || box.z < BASIN_BOUNDS.minZ || box.z > BASIN_BOUNDS.maxZ) continue;
  // Keep buildings within 85 m of the main loop road so driving around the lake looks rich & lightweight
  const k = `${Math.floor(box.x / SEG_CELL)},${Math.floor(box.z / SEG_CELL)}`;
  const nearby = segGrid.get(k);
  if (!nearby) continue;
  let close = false;
  for (const s of nearby) {
    if (pointToSegDist(box.x, box.z, s[0], s[1], s[2], s[3]) <= 85) { close = true; break; }
  }
  if (close) outerBuildings.push(box);
}
console.log(`  Outer roadside buildings: ${outerBuildings.length}`);

// 6b. Przegibek corridor: outside the basin rectangle only one road is playable, the real route
// from Zapora w Tresnej along DW 948 (Soła valley, Jezioro Międzybrodzkie) and up ul. Bielska to
// Przełęcz Przegibek. It ends at the pass: the descent to Bielsko-Biała is not built.
// The route is found as a shortest path over the OSM road graph, so it follows the real ways.
console.log('3/3 Fetching the Przegibek corridor (route, roadside buildings, Jezioro Międzybrodzkie)...');
const PRZEGIBEK_BBOX = { minX: -3700, maxX: 3000, minZ: -9200, maxZ: -2900 };
const PRZEGIBEK_START = [2468, -2984]; // east end of the road over Zapora w Tresnej (DW 948)
const PRZEGIBEK_SUMMIT_FALLBACK = [-3296, -8220]; // OSM saddle "Przegibek", 659-663 m
const PRZEGIBEK_PIECE_LEN = 320; // split the route so each piece streams with the chunk it lies in
const [pSouth, pWest] = toLatLon(PRZEGIBEK_BBOX.minX, PRZEGIBEK_BBOX.maxZ);
const [pNorth, pEast] = toLatLon(PRZEGIBEK_BBOX.maxX, PRZEGIBEK_BBOX.minZ);
const P_BBOX = `${pSouth.toFixed(5)},${pWest.toFixed(5)},${pNorth.toFixed(5)},${pEast.toFixed(5)}`;
const qPrz = `[out:json][timeout:90];
(
  way["highway"~"^(secondary|tertiary)$"](${P_BBOX});
  way["highway"="construction"](${P_BBOX});
  node["natural"="saddle"]["name"="Przegibek"](${P_BBOX});
  relation["natural"="water"]["name"="Jezioro Międzybrodzkie"](${P_BBOX});
  way["waterway"="river"]["name"="Soła"](${P_BBOX});
  way["building"](${P_BBOX});
);
out body;
>;
out skel qt;`;
const dPrz = await overpass(qPrz);
const pNodes = new Map();
const pWays = new Map();
for (const el of dPrz.elements) {
  if (el.type === 'node') pNodes.set(el.id, el);
  else if (el.type === 'way') pWays.set(el.id, el);
}
const pXZ = (id) => {
  const n = pNodes.get(id);
  return n ? toXZ(n.lat, n.lon) : null;
};

// Road graph over drivable secondary/tertiary ways
const adj = new Map();
for (const w of pWays.values()) {
  if (!w.tags?.highway || !/^(secondary|tertiary)$/.test(drivableClass(w.tags))) continue;
  for (let i = 0; i < (w.nodes?.length ?? 0) - 1; i++) {
    const a = w.nodes[i], b = w.nodes[i + 1];
    const pa = pXZ(a), pb = pXZ(b);
    if (!pa || !pb) continue;
    const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    for (const [u, v] of [[a, b], [b, a]]) {
      if (!adj.has(u)) adj.set(u, []);
      adj.get(u).push({ v, len, way: w });
    }
  }
}
const nearestGraphNode = ([x, z]) => {
  let best = null, bestD = Infinity;
  for (const id of adj.keys()) {
    const p = pXZ(id);
    const d = Math.hypot(p[0] - x, p[1] - z);
    if (d < bestD) { bestD = d; best = id; }
  }
  return best;
};
const saddle = dPrz.elements.find((el) => el.type === 'node' && el.tags?.natural === 'saddle');
const summitTarget = saddle ? toXZ(saddle.lat, saddle.lon) : PRZEGIBEK_SUMMIT_FALLBACK;
const startId = nearestGraphNode(PRZEGIBEK_START);
const goalId = nearestGraphNode(summitTarget);
const dist = new Map([[startId, 0]]);
const prev = new Map();
const done = new Set();
const queue = [[0, startId]];
while (queue.length) {
  queue.sort((a, b) => a[0] - b[0]);
  const [du, u] = queue.shift();
  if (done.has(u)) continue;
  done.add(u);
  if (u === goalId) break;
  for (const e of adj.get(u) ?? []) {
    const nd = du + e.len;
    if (nd < (dist.get(e.v) ?? Infinity)) {
      dist.set(e.v, nd);
      prev.set(e.v, { u, way: e.way });
      queue.push([nd, e.v]);
    }
  }
}
if (!prev.has(goalId)) throw new Error('Przegibek route: no road connection from Zapora w Tresnej to the pass');
const routeNodes = [goalId];
const routeEdgeWays = [];
for (let c = goalId; c !== startId; ) {
  const p = prev.get(c);
  routeEdgeWays.push(p.way);
  routeNodes.push(p.u);
  c = p.u;
}
routeNodes.reverse();
routeEdgeWays.reverse();
const routePts = routeNodes.map(pXZ);
const summit = routePts[routePts.length - 1];
console.log(`  Route: ${Math.round(dist.get(goalId))} m, ${routePts.length} nodes, summit at [${summit}]`);

// Route pieces outside the basin rectangle, grouped per OSM way (name, class, bridge)
const corridorSegs = [];
const runs = [];
for (let i = 0; i < routeEdgeWays.length; i++) {
  const w = routeEdgeWays[i];
  const last = runs[runs.length - 1];
  if (last && last.way === w) last.pts.push(routePts[i + 1]);
  else runs.push({ way: w, pts: [routePts[i], routePts[i + 1]] });
}
let corridorRoadCount = 0;
for (const run of runs) {
  const tags = run.way.tags;
  const hw = drivableClass(tags);
  const name = formatStreetName(tags.name || (tags.ref ? `DW ${tags.ref}` : 'Droga na Przegibek'));
  const width = roadWidth(hw, name);
  const outside = trimCoreInterior(run.pts, BASIN_BOUNDS);
  for (const chain of outside) {
    const len = chain.reduce((acc, p, i) => (i === 0 ? 0 : acc + Math.hypot(p[0] - chain[i - 1][0], p[1] - chain[i - 1][1])), 0);
    if (tags.bridge && len >= 10) {
      bridges.push({ id: `bridge-${run.way.id}`, name, kind: 'road', width, points: chain });
    }
    // Split long ways into ~320 m pieces at existing vertices (pieces share their end points)
    const pieces = [];
    let cur = [chain[0]];
    let acc = 0;
    for (let i = 1; i < chain.length; i++) {
      cur.push(chain[i]);
      acc += Math.hypot(chain[i][0] - chain[i - 1][0], chain[i][1] - chain[i - 1][1]);
      // Split only where the road runs nearly straight, so the cut never lands in a hairpin
      const turn = i < chain.length - 1
        ? Math.abs(
            Math.atan2(
              (chain[i][0] - chain[i - 1][0]) * (chain[i + 1][1] - chain[i][1]) - (chain[i][1] - chain[i - 1][1]) * (chain[i + 1][0] - chain[i][0]),
              (chain[i][0] - chain[i - 1][0]) * (chain[i + 1][0] - chain[i][0]) + (chain[i][1] - chain[i - 1][1]) * (chain[i + 1][1] - chain[i][1])
            )
          )
        : Math.PI;
      if (acc >= PRZEGIBEK_PIECE_LEN && i < chain.length - 1 && turn < 0.06) {
        pieces.push(cur);
        cur = [chain[i]];
        acc = 0;
      }
    }
    if (cur.length >= 2) pieces.push(cur);
    pieces.forEach((piece, k) => {
      const simp = simplifyPolyline(piece, 4);
      outerRoads.push({
        id: `prz-${run.way.id}-${corridorRoadCount++}-${k}`,
        name,
        highway: hw,
        width,
        points: simp,
        isMain: true,
      });
      for (let i = 0; i < simp.length - 1; i++) corridorSegs.push([simp[i][0], simp[i][1], simp[i + 1][0], simp[i + 1][1]]);
    });
  }
}
console.log(`  Corridor road pieces: ${corridorRoadCount}`);

// Roadside buildings along the corridor road (same 85 m rule as the lake loop)
let corridorBuildings = 0;
for (const w of pWays.values()) {
  if (!w.tags?.building) continue;
  const box = fitBuildingBox((w.nodes || []).map(pXZ).filter(Boolean));
  if (!box) continue;
  if (box.x >= BASIN_BOUNDS.minX && box.x <= BASIN_BOUNDS.maxX && box.z >= BASIN_BOUNDS.minZ && box.z <= BASIN_BOUNDS.maxZ) continue;
  if (corridorSegs.some((s) => pointToSegDist(box.x, box.z, s[0], s[1], s[2], s[3]) <= 85)) {
    outerBuildings.push(box);
    corridorBuildings++;
  }
}
console.log(`  Corridor roadside buildings: ${corridorBuildings}`);

// Nothing may stand on the route's carriageway (e.g. the gate house footprint on the dam crest)
const blocksRoute = (b) => {
  const reach = 0.45 * Math.min(b.w, b.d) + 5.5;
  for (let i = 0; i < routePts.length - 1; i++) {
    if (pointToSegDist(b.x, b.z, routePts[i][0], routePts[i][1], routePts[i + 1][0], routePts[i + 1][1]) < reach) return true;
  }
  return false;
};
const beforeRouteFilter = outerBuildings.length;
for (let i = outerBuildings.length - 1; i >= 0; i--) {
  if (blocksRoute(outerBuildings[i])) outerBuildings.splice(i, 1);
}
console.log(`  Removed ${beforeRouteFilter - outerBuildings.length} buildings standing on the route`);

// Soła between Zapora w Tresnej and Jezioro Międzybrodzkie (the basin rivers stop at its edge)
const SOLA_BELOW_DAM = { minX: 1900, maxX: 2900, minZ: -5400, maxZ: BASIN_BOUNDS.minZ };
for (const w of pWays.values()) {
  if (w.tags?.waterway !== 'river') continue;
  const pts = (w.nodes || []).map(pXZ).filter(Boolean);
  clipPolyline(pts, SOLA_BELOW_DAM).forEach((chain, idx) => {
    rivers.push({ id: `river-${w.id}-p${idx}`, name: w.tags.name, width: 24, points: simplifyPolyline(chain, 6) });
  });
}

// Jezioro Międzybrodzkie (lower reservoir below Zapora w Tresnej): closed outer ring
let lowerLakePolygon = [];
const lowerLakeRel = dPrz.elements.find((el) => el.type === 'relation' && el.tags?.name === 'Jezioro Międzybrodzkie');
if (lowerLakeRel) {
  const outer = (lowerLakeRel.members || [])
    .filter((m) => m.type === 'way' && m.role === 'outer')
    .map((m) => pWays.get(m.ref)?.nodes)
    .filter((n) => n && n.length >= 2);
  const rings = stitchRings(outer).sort((a, b) => b.length - a.length);
  if (rings.length) lowerLakePolygon = simplifyPolyline(rings[0].map(pXZ).filter(Boolean), 12);
}
console.log(`  Jezioro Międzybrodzkie polygon: ${lowerLakePolygon.length} pts`);

const przegibekMeta = {
  route: routePts,
  summit,
  lowerLakePolygon,
};

// 7. Update src/world/osmZarzecze.json with Zarzecze rivers & bridges
const corePad = {
  minX: ZARZECZE_CORE.minX - 150,
  maxX: ZARZECZE_CORE.maxX + 150,
  minZ: ZARZECZE_CORE.minZ - 150,
  maxZ: ZARZECZE_CORE.maxZ + 150,
};
existingOsm.rivers = rivers.flatMap((r) =>
  clipPolyline(r.points, corePad).map((chain, idx) => ({
    id: `${r.id}-c${idx}`,
    name: r.name,
    width: r.width,
    points: chain,
  }))
);
existingOsm.bridges = bridges.filter((b) => {
  const [x, z] = b.points[0];
  return x >= corePad.minX && x <= corePad.maxX && z >= corePad.minZ && z <= corePad.maxZ;
});
writeFileSync(osmPath, JSON.stringify(existingOsm, null, 2) + '\n');
console.log(`Updated osmZarzecze.json: ${existingOsm.rivers.length} rivers, ${existingOsm.bridges.length} bridges`);

// 8. Build chunked JSON tiles in public/chunks/
const chunksDir = join(root, 'public/chunks');
rmSync(chunksDir, { recursive: true, force: true });
mkdirSync(chunksDir, { recursive: true });

const chunks = new Map();
function getChunk(cx, cz) {
  const key = `${cx}_${cz}`;
  if (!chunks.has(key)) {
    chunks.set(key, { cx, cz, roads: [], buildings: [], bridges: [] });
  }
  return chunks.get(key);
}

// Assign outer roads to chunks by segment midpoint (or polyline centroid/bbox)
for (const r of outerRoads) {
  const touched = new Set();
  for (const [x, z] of r.points) {
    touched.add(`${Math.floor(x / CHUNK_SIZE)},${Math.floor(z / CHUNK_SIZE)}`);
  }
  // Assign road to the chunk of its first point (or clip per chunk? First-point chunk keeps road continuous;
  // since we load a radius of 1-2 chunks around the player, any road crossing a boundary is always loaded!)
  const cx = Math.floor(r.points[0][0] / CHUNK_SIZE);
  const cz = Math.floor(r.points[0][1] / CHUNK_SIZE);
  getChunk(cx, cz).roads.push(r);
}

for (const b of outerBuildings) {
  const cx = Math.floor(b.x / CHUNK_SIZE);
  const cz = Math.floor(b.z / CHUNK_SIZE);
  getChunk(cx, cz).buildings.push(b);
}

for (const br of bridges) {
  const [x, z] = br.points[0];
  if (x >= corePad.minX && x <= corePad.maxX && z >= corePad.minZ && z <= corePad.maxZ) continue;
  const cx = Math.floor(x / CHUNK_SIZE);
  const cz = Math.floor(z / CHUNK_SIZE);
  getChunk(cx, cz).bridges.push(br);
}

const chunkKeys = [];
for (const [key, data] of chunks.entries()) {
  if (data.roads.length === 0 && data.buildings.length === 0 && data.bridges.length === 0) continue;
  writeFileSync(join(chunksDir, `c_${key}.json`), JSON.stringify(data));
  chunkKeys.push(key);
}

// Key landmarks around Jezioro Żywieckie
const basinLandmarks = [
  { id: 'lm-zapora-tresna', name: 'Zapora w Tresnej', type: 'marina', x: 2290, z: -3085 },
  { id: 'lm-tresna', name: 'Tresna • DW 948', type: 'venue', x: 2680, z: -2650 },
  { id: 'lm-oczkow', name: 'Oczków • Zatoka', type: 'marina', x: 3560, z: -1020 },
  { id: 'lm-zadziele', name: 'Zadziele • Plaża', type: 'marina', x: 3080, z: 680 },
  { id: 'lm-zywiec-sola', name: 'Żywiec • Most na Sole', type: 'venue', x: 1450, z: 2680 },
  { id: 'lm-przegibek', name: 'Przełęcz Przegibek', type: 'pass', x: Math.round(summit[0]), z: Math.round(summit[1]) },
];

// Write compact outer buildings for the 2D map / minimap (lazy-loaded on startup)
const compactBuildings = outerBuildings.map((b) => [
  Math.round(b.x),
  Math.round(b.z),
  Math.round(b.w * 2) / 2,
  Math.round(b.d * 2) / 2,
  Math.round(b.rot * 100) / 100,
]);
writeFileSync(join(chunksDir, 'map-buildings.json'), JSON.stringify(compactBuildings));

// Write lightweight lakeBasinMeta.json (used for lake polygon, radar overview, rivers, dam, landmarks)
const roundPts = (pts) => pts.map(([x, z]) => [Math.round(x), Math.round(z)]);
const meta = {
  chunkSize: CHUNK_SIZE,
  bounds: BASIN_BOUNDS,
  lakePolygon,
  damPolygon,
  rivers,
  bridges,
  landmarks: basinLandmarks,
  // Simplified overview of main loop roads & local streets for the minimap/full map
  radarLoopRoads: outerRoads
    .filter((r) => r.isMain)
    .map((r) => ({ name: r.name, width: r.width, points: roundPts(simplifyPolyline(r.points, 20)) })),
  radarLocalRoads: outerRoads
    .filter((r) => !r.isMain)
    .map((r) => ({ name: r.name, width: r.width, points: roundPts(simplifyPolyline(r.points, 12)) })),
  availableChunks: chunkKeys.sort(),
  // Playable road corridor outside `bounds`: dam -> Przełęcz Przegibek (see step 6b)
  przegibek: przegibekMeta,
};

writeFileSync(join(root, 'src/world/lakeBasinMeta.json'), JSON.stringify(meta));
writeFileSync(join(chunksDir, 'manifest.json'), JSON.stringify({ chunkSize: CHUNK_SIZE, chunks: chunkKeys.sort() }));
console.log(`Wrote ${chunkKeys.length} chunks + ${compactBuildings.length} map buildings to public/chunks/ and src/world/lakeBasinMeta.json`);

// Every chunk road in one index (street sign posts must clear roads of neighbouring chunks too)
await import('./build-road-index.mjs');
