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
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

/**
 * What a footprint is, kept compact for the chunk files (all optional, absent = unknown):
 *   bt  `building=*` when more than `yes` (apartments, church, school, garage, industrial...)
 *   lv  `building:levels`
 *   use amenity (`school`, `place_of_worship`), `shop:<kind>`, `tourism:<kind>` or `historic:<kind>`
 *   n   name
 * BuildingBuilder.ts turns these (with the LiDAR heights) into an archetype.
 */
function buildingTags(tags = {}) {
  const out = {};
  if (tags.building && tags.building !== 'yes') out.bt = tags.building;
  const lv = parseFloat(tags['building:levels']);
  if (Number.isFinite(lv) && lv > 0 && lv < 40) out.lv = lv;
  const use = poiUse(tags);
  if (use) out.use = use;
  if (tags.name) out.n = tags.name;
  return out;
}

function poiUse(tags = {}) {
  if (tags.amenity) return tags.amenity;
  if (tags.shop) return `shop:${tags.shop}`;
  if (tags.tourism) return `tourism:${tags.tourism}`;
  if (tags.historic) return `historic:${tags.historic}`;
  if (tags.leisure) return `leisure:${tags.leisure}`;
  return '';
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Douglas-Peucker on an open polyline (closed rings: pass them with the first point repeated). */
function dpSimplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, bestD = tol;
    for (let i = a + 1; i < b; i++) {
      const d = pointToSegDist(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

async function overpass(query) {
  // overpass-api.de refuses this client: the mirrors come first, and every one is retried with
  // a growing pause (they answer 502/504 under load)
  const endpoints = [
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass-api.de/api/interpreter',
  ];
  for (let attempt = 0; attempt < 8; attempt++) {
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
    await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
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
const qBld = `[out:json][timeout:90];
(
  way["building"](${BBOX});
  relation["building"](${BBOX});
);
out body;
>;
out skel qt;`;

const dBld = await overpass(qBld);
const bNodes = new Map();
const bWays = new Map();
for (const el of dBld.elements) {
  if (el.type === 'node') bNodes.set(el.id, el);
  else if (el.type === 'way') bWays.set(el.id, el);
}

/**
 * Every OSM building of an extract as { id, poly, box, tags }: tagged ways, plus multipolygon
 * relations (large churches, schools and halls are often mapped that way) by their largest
 * outer ring.
 */
function collectBuildings(elements, wayMap, toPt) {
  const out = [];
  for (const el of elements) {
    if (!el.tags?.building) continue;
    let ring = null;
    if (el.type === 'way') {
      ring = (el.nodes || []).map(toPt).filter(Boolean);
    } else if (el.type === 'relation') {
      const outer = (el.members || [])
        .filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === ''))
        .map((m) => wayMap.get(m.ref)?.nodes)
        .filter((n) => n && n.length >= 2);
      const rings = stitchRings(outer).sort((a, b) => b.length - a.length);
      if (rings.length) ring = rings[0].map(toPt).filter(Boolean);
    }
    if (!ring || ring.length < 3) continue;
    const box = fitBuildingBox(ring);
    if (!box) continue;
    out.push({ id: `${el.type}-${el.id}`, poly: ring, box, tags: el.tags });
  }
  return out;
}
const bPt = (id) => {
  const n = bNodes.get(id);
  return n ? toXZ(n.lat, n.lon) : null;
};
const fetchedBuildings = collectBuildings(dBld.elements, bWays, bPt);
console.log(`  Building footprints in the basin extract: ${fetchedBuildings.length}`);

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
/** Outline of each kept footprint (for the POI-in-building lookup below; never written out). */
const footprintPoly = new Map();
for (const fb of fetchedBuildings) {
  const box = { ...fb.box, ...buildingTags(fb.tags) };
  footprintPoly.set(box, fb.poly);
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
  relation["building"](${P_BBOX});
  way["highway"~"^(unclassified|residential|living_street)$"](${P_BBOX});
  way["highway"="service"]["name"](${P_BBOX});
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

// Side streets of the villages along the corridor (Czernichów, Międzybrodzie): residential,
// unclassified and named service ways, the stretch of each within SIDE_STREET_REACH of the route
// (the playable strip is CORRIDOR_HALF_WIDTH = 150 m; a little beyond so streets run out of view
// instead of ending at its edge). The route itself is never changed: it stays the shortest path
// over the main roads above.
const SIDE_STREET_REACH = 170;
const routeDist = (x, z) => {
  let best = Infinity;
  for (let i = 0; i < routePts.length - 1; i++) {
    const d = pointToSegDist(x, z, routePts[i][0], routePts[i][1], routePts[i + 1][0], routePts[i + 1][1]);
    if (d < best) best = d;
  }
  return best;
};
const insideBasin = (x, z) => x >= BASIN_BOUNDS.minX && x <= BASIN_BOUNDS.maxX && z >= BASIN_BOUNDS.minZ && z <= BASIN_BOUNDS.maxZ;
/** Splits a polyline into the stretches within `reach` of the route, cut exactly at that distance. */
function withinReach(pts, reach) {
  const chains = [];
  let cur = [];
  const inside = (p) => routeDist(p[0], p[1]) <= reach;
  const cut = (a, b) => {
    // a is inside, b outside: bisect for the crossing
    let lo = 0, hi = 1;
    for (let k = 0; k < 18; k++) {
      const m = (lo + hi) / 2;
      const p = [a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m];
      if (inside(p)) lo = m; else hi = m;
    }
    return [Math.round((a[0] + (b[0] - a[0]) * lo) * 10) / 10, Math.round((a[1] + (b[1] - a[1]) * lo) * 10) / 10];
  };
  for (let i = 0; i < pts.length; i++) {
    const inI = inside(pts[i]);
    if (inI) {
      if (cur.length === 0 && i > 0) cur.push(cut(pts[i], pts[i - 1]));
      cur.push(pts[i]);
    } else if (cur.length) {
      cur.push(cut(pts[i - 1], pts[i]));
      if (cur.length >= 2) chains.push(cur);
      cur = [];
    }
  }
  if (cur.length >= 2) chains.push(cur);
  return chains;
}
let sideStreetCount = 0;
let sideStreetLen = 0;
for (const w of pWays.values()) {
  const hw = w.tags?.highway ? drivableClass(w.tags) : '';
  if (!/^(unclassified|residential|living_street|service)$/.test(hw)) continue;
  if (hw === 'service' && !w.tags.name) continue;
  const pts = (w.nodes || []).map(pXZ).filter(Boolean);
  if (pts.length < 2) continue;
  // Quick reject: nowhere near the route
  if (!pts.some((p) => routeDist(p[0], p[1]) < SIDE_STREET_REACH + 400)) continue;
  const name = formatStreetName(w.tags.name || '');
  const width = roadWidth(hw, name);
  let k = 0;
  for (const near of withinReach(pts, SIDE_STREET_REACH)) {
    for (const chain of trimCoreInterior(near, BASIN_BOUNDS)) {
      const simp = simplifyPolyline(chain, 4);
      const len = simp.reduce((acc, p, i) => (i === 0 ? 0 : acc + Math.hypot(p[0] - simp[i - 1][0], p[1] - simp[i - 1][1])), 0);
      if (len < 15) continue;
      outerRoads.push({ id: `przs-${w.id}-${k++}`, name, highway: hw, width, points: simp, isMain: false });
      for (let i = 0; i < simp.length - 1; i++) corridorSegs.push([simp[i][0], simp[i][1], simp[i + 1][0], simp[i + 1][1]]);
      sideStreetCount++;
      sideStreetLen += len;
    }
  }
}
console.log(`  Corridor side streets: ${sideStreetCount} pieces, ${(sideStreetLen / 1000).toFixed(1)} km`);

// Roadside buildings along the corridor road and its side streets (same 85 m rule as the lake loop)
let corridorBuildings = 0;
for (const fb of collectBuildings(dPrz.elements, pWays, pXZ)) {
  const box = { ...fb.box, ...buildingTags(fb.tags) };
  if (insideBasin(box.x, box.z)) continue;
  if (corridorSegs.some((s) => pointToSegDist(box.x, box.z, s[0], s[1], s[2], s[3]) <= 85)) {
    footprintPoly.set(box, fb.poly);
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

// 6c. Named places for map pins, villagers' gathering spots and the HUD (basin + corridor), and
// the villages / town parts the HUD names the player's whereabouts by.
console.log('4/4 Fetching named places (POIs) and village boundaries...');
const AMENITY_RE = '^(place_of_worship|school|kindergarten|college|townhall|fire_station|restaurant|bar|cafe|pub|fast_food|ice_cream|pharmacy|post_office|bank|library|police|clinic|doctors|hospital|community_centre|arts_centre|theatre|cinema|marketplace|fuel|bus_station)$';
const TOURISM_RE = '^(hotel|guest_house|hostel|motel|museum|attraction|viewpoint|camp_site|chalet|apartment|gallery)$';
const HISTORIC_RE = '^(castle|manor|palace|church|monument|memorial|wayside_shrine|wayside_cross)$';
const LEISURE_RE = '^(marina|park|sports_centre|stadium|beach_resort|water_park|playground|pitch)$';
const poiStatements = (bbox) => `
  nwr["name"]["amenity"~"${AMENITY_RE}"](${bbox});
  nwr["name"]["shop"](${bbox});
  nwr["name"]["tourism"~"${TOURISM_RE}"](${bbox});
  nwr["name"]["historic"~"${HISTORIC_RE}"](${bbox});
  nwr["name"]["leisure"~"${LEISURE_RE}"](${bbox});`;
const dPoi = await overpass(`[out:json][timeout:120];
(${poiStatements(BBOX)}${poiStatements(P_BBOX)}
);
out tags center;`);

/** Compact POI kind: what a villager, a pin or a sign needs to know. */
function poiKind(tags) {
  const a = tags.amenity || '';
  if (a === 'place_of_worship' || tags.historic === 'church') return 'church';
  if (/^(school|college)$/.test(a)) return 'school';
  if (a === 'kindergarten') return 'kindergarten';
  if (a === 'townhall' || a === 'community_centre' || a === 'arts_centre' || a === 'library' || a === 'theatre' || a === 'cinema') return 'civic';
  if (a === 'fire_station') return 'fire_station';
  if (/^(restaurant|pub|fast_food)$/.test(a)) return 'restaurant';
  if (/^(bar|cafe|ice_cream)$/.test(a)) return 'cafe';
  if (/^(pharmacy|post_office|bank|police|clinic|doctors|hospital)$/.test(a)) return 'service';
  if (a === 'marketplace') return 'market';
  if (a === 'fuel') return 'fuel';
  if (a === 'bus_station') return 'bus';
  if (tags.shop) return /^(supermarket|mall|department_store|doityourself|hardware|furniture|car)$/.test(tags.shop) ? 'supermarket' : 'shop';
  const t = tags.tourism || '';
  if (/^(hotel|guest_house|hostel|motel|chalet|apartment|camp_site)$/.test(t)) return 'hotel';
  if (/^(museum|gallery|attraction)$/.test(t)) return 'museum';
  if (t === 'viewpoint') return 'viewpoint';
  const h = tags.historic || '';
  if (/^(castle|manor|palace)$/.test(h)) return 'castle';
  if (/^(monument|memorial|wayside_shrine|wayside_cross)$/.test(h)) return 'shrine';
  const l = tags.leisure || '';
  if (l === 'marina') return 'marina';
  if (/^(park|playground)$/.test(l)) return 'park';
  if (/^(sports_centre|stadium|pitch|water_park)$/.test(l)) return 'sport';
  if (l === 'beach_resort') return 'beach';
  return '';
}

// In the playable area (the basin rectangle, or near the corridor road): the rest cannot be reached
const POI_ROUTE_REACH = 250;
const pois = [];
const poiSeen = [];
for (const el of dPoi.elements) {
  const c = el.type === 'node' ? el : el.center;
  if (!c || !el.tags?.name) continue;
  const kind = poiKind(el.tags);
  if (!kind) continue;
  const [x, z] = toXZ(c.lat, c.lon);
  if (!insideBasin(x, z) && routeDist(x, z) > POI_ROUTE_REACH) continue;
  const name = el.tags.name.trim();
  // The same place mapped twice (a node on the building and the building itself)
  if (poiSeen.some((p) => p.name === name && Math.hypot(p.x - x, p.z - z) < 80)) continue;
  const poi = { id: `${el.type}-${el.id}`, kind, name, x: Math.round(x), z: Math.round(z), tags: el.tags };
  poiSeen.push(poi);
  pois.push(poi);
}
const poiCount = {};
for (const p of pois) poiCount[p.kind] = (poiCount[p.kind] || 0) + 1;
console.log(`  POIs: ${pois.length} (${Object.entries(poiCount).map(([k, n]) => `${k} ${n}`).join(', ')})`);

// A place mapped as a point inside a footprint tells what the building is used for
const POI_CELL = 100;
const footprintGrid = new Map();
for (const [box, poly] of footprintPoly) {
  const k = `${Math.floor(box.x / POI_CELL)},${Math.floor(box.z / POI_CELL)}`;
  if (!footprintGrid.has(k)) footprintGrid.set(k, []);
  footprintGrid.get(k).push([box, poly]);
}
let poiInBuilding = 0;
for (const p of pois) {
  if (p.id.startsWith('way') || p.id.startsWith('relation')) continue; // already the building itself
  const cx = Math.floor(p.x / POI_CELL), cz = Math.floor(p.z / POI_CELL);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (const [box, poly] of footprintGrid.get(`${cx + dx},${cz + dz}`) ?? []) {
        if (box.use || !pointInRing(p.x, p.z, poly)) continue;
        const t = buildingTags(p.tags);
        if (t.use) box.use = t.use;
        if (t.n && !box.n) box.n = t.n;
        poiInBuilding++;
      }
    }
  }
}
console.log(`  POIs that name the building they stand in: ${poiInBuilding}`);

// Villages and town parts: OSM village boundaries (admin_level 8: sołectwa and the town) and
// place=suburb points inside them (Żywiec's parts: Moszczanica, Oczków, Zabłocie...)
const [lSouth, lWest] = toLatLon(PRZEGIBEK_BBOX.minX - 500, BASIN_BOUNDS.maxZ + 500);
const [lNorth, lEast] = toLatLon(BASIN_BOUNDS.maxX + 500, PRZEGIBEK_BBOX.minZ - 500);
const L_BBOX = `${lSouth.toFixed(5)},${lWest.toFixed(5)},${lNorth.toFixed(5)},${lEast.toFixed(5)}`;
const dLoc = await overpass(`[out:json][timeout:120];
(
  relation["boundary"="administrative"]["admin_level"="8"](${L_BBOX});
  node["place"~"^(town|village|suburb)$"](${L_BBOX});
);
out geom;`);
const localityAreas = [];
const localityPlaces = [];
const CORRIDOR_REACH_FOR_LOCALITIES = 300;
const playableNear = (x, z, pad) =>
  (x >= BASIN_BOUNDS.minX - pad && x <= BASIN_BOUNDS.maxX + pad && z >= BASIN_BOUNDS.minZ - pad && z <= BASIN_BOUNDS.maxZ + pad) ||
  routeDist(x, z) < CORRIDOR_REACH_FOR_LOCALITIES + pad;
for (const el of dLoc.elements) {
  if (el.type === 'node' && el.tags?.name) {
    const [x, z] = toXZ(el.lat, el.lon);
    if (playableNear(x, z, 1500)) localityPlaces.push({ name: el.tags.name, kind: el.tags.place, x: Math.round(x), z: Math.round(z) });
    continue;
  }
  if (el.type !== 'relation' || !el.tags?.name) continue;
  // out geom: member ways carry their own coordinates; stitch the outer ones by shared end points
  const outerWays = (el.members || [])
    .filter((m) => m.type === 'way' && m.role === 'outer' && m.geometry?.length >= 2)
    .map((m) => m.geometry.map((g) => toXZ(g.lat, g.lon)));
  const key = (p) => `${p[0]},${p[1]}`;
  const ids = new Map();
  const asIds = outerWays.map((pts) => pts.map((p) => {
    const k = key(p);
    if (!ids.has(k)) ids.set(k, p);
    return k;
  }));
  const rings = stitchRings(asIds)
    .map((r) => r.map((k) => ids.get(k)))
    .filter((r) => r.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const ring of rings) {
    if (!ring.some(([x, z]) => playableNear(x, z, 0))) continue;
    const closed = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring : [...ring, ring[0]];
    const poly = dpSimplify(closed, 25).map(([x, z]) => [Math.round(x), Math.round(z)]);
    if (poly.length >= 4) localityAreas.push({ name: el.tags.name, poly });
  }
}
console.log(
  `  Localities: ${localityAreas.length} areas (${[...new Set(localityAreas.map((a) => a.name))].join(', ')}), ` +
    `${localityPlaces.length} place points`
);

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
// The core footprints (fetch-osm.mjs) get the same type tags, matched by their fitted centre, so
// the village is classified the same way as the basin (their LiDAR `l` stays as baked)
const TAG_KEYS = ['bt', 'lv', 'use', 'n'];
let coreTagged = 0;
for (const b of existingOsm.buildings) {
  let best = null, bestD = 1.5;
  for (const [box] of footprintPoly) {
    if (Math.abs(box.x - b.x) > bestD || Math.abs(box.z - b.z) > bestD) continue;
    const d = Math.hypot(box.x - b.x, box.z - b.z);
    if (d < bestD && Math.abs(Math.max(box.w, box.d) - Math.max(b.w, b.d)) < 2) { bestD = d; best = box; }
  }
  for (const k of TAG_KEYS) delete b[k];
  if (!best) continue;
  let any = false;
  for (const k of TAG_KEYS) if (best[k] !== undefined) { b[k] = best[k]; any = true; }
  if (any) coreTagged++;
}
console.log(`  Core footprints with type tags: ${coreTagged}/${existingOsm.buildings.length}`);
writeFileSync(osmPath, JSON.stringify(existingOsm, null, 2) + '\n');
console.log(`Updated osmZarzecze.json: ${existingOsm.rivers.length} rivers, ${existingOsm.bridges.length} bridges`);

// 8. Build chunked JSON tiles in public/chunks/
const chunksDir = join(root, 'public/chunks');
// Only this script's own files: other generators keep their sidecars here (f_*.json...)
mkdirSync(chunksDir, { recursive: true });
for (const f of readdirSync(chunksDir)) {
  if (/^c_-?\d+_-?\d+\.json$/.test(f) || f === 'manifest.json' || f === 'map-buildings.json') rmSync(join(chunksDir, f));
}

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
// Named places outside the core as map pins (the core keeps its own hand-picked list in
// osmZarzecze.json). `minor` pins (shops, cafés, hotels) are labelled only when zoomed in.
const PIN_TYPE = {
  church: ['church', false],
  school: ['school', false],
  kindergarten: ['school', true],
  civic: ['venue', false],
  castle: ['venue', false],
  museum: ['venue', false],
  fire_station: ['fire_station', false],
  hotel: ['hotel', true],
  supermarket: ['shop', false],
  shop: ['shop', true],
  restaurant: ['restaurant', true],
  cafe: ['restaurant', true],
  marina: ['marina', false],
  fuel: ['shop', true],
  market: ['shop', true],
};
let poiPins = 0;
for (const p of pois) {
  if (isInsideCore(p.x, p.z)) continue;
  const pin = PIN_TYPE[p.kind];
  if (!pin) continue;
  basinLandmarks.push({ id: `poi-${p.id}`, name: p.name, type: pin[0], x: p.x, z: p.z, ...(pin[1] ? { minor: 1 } : {}) });
  poiPins++;
}
console.log(`  Map pins from POIs: ${poiPins}`);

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
  // Every named place in the playable area, core included: [kind, name, x, z] (step 6c)
  pois: pois.map((p) => [p.kind, p.name, p.x, p.z]),
  // Village boundaries and town-part points for the HUD's locality line (step 6c)
  localities: { areas: localityAreas, places: localityPlaces },
};

writeFileSync(join(root, 'src/world/lakeBasinMeta.json'), JSON.stringify(meta));
writeFileSync(join(chunksDir, 'manifest.json'), JSON.stringify({ chunkSize: CHUNK_SIZE, chunks: chunkKeys.sort() }));
console.log(`Wrote ${chunkKeys.length} chunks + ${compactBuildings.length} map buildings to public/chunks/ and src/world/lakeBasinMeta.json`);

// Every chunk road in one index (street sign posts must clear roads of neighbouring chunks too)
await import('./build-road-index.mjs');
