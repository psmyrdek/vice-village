// Fetches expanded OpenStreetMap data for Zarzecze (roads, buildings, shoreline,
// landmarks, railways, level crossings) and writes src/world/osmZarzecze.json.
// Usage: node scripts/fetch-osm.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const existingPath = join(root, 'src/world/osmZarzecze.json');
const existing = JSON.parse(readFileSync(existingPath, 'utf8'));

const LAT0 = existing.origin.lat; // 49.719238
const LON0 = existing.origin.lon; // 19.175363
const M_PER_DEG_LAT = 111_194.9;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((LAT0 * Math.PI) / 180);

// Expanded playable bounds (metres from origin):
// Covers Kwiatowa, Starowiejska, Różana, Sportowa, Sikorskiego, Beskidzka level crossing,
// Łęgowa, northern streets, and railroad line #139 down to Pietrzykowice Żywieckie halt.
const CLIP = {
  minX: -950,
  maxX: 620,
  minZ: -850,
  maxZ: 1100,
};
const SHORE_Z = { min: -1280, max: 1280 };

function toXZ(lat, lon) {
  const x = (lon - LON0) * M_PER_DEG_LON;
  const z = (LAT0 - lat) * M_PER_DEG_LAT;
  return [Math.round(x * 10) / 10, Math.round(z * 10) / 10];
}

function toLatLon(x, z) {
  return [LAT0 - z / M_PER_DEG_LAT, LON0 + x / M_PER_DEG_LON];
}

// Query bbox slightly larger than CLIP/SHORE_Z
const [south, west] = toLatLon(-1200, 1320);
const [north, east] = toLatLon(950, -1320);
const BBOX = `${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}`;

// Cohen-Sutherland polyline clipping to [minX, maxX] x [minZ, maxZ]
function clipSegment(x0, z0, x1, z1, box) {
  const INSIDE = 0, LEFT = 1, RIGHT = 2, BOTTOM = 4, TOP = 8;
  const code = (x, z) =>
    (x < box.minX ? LEFT : x > box.maxX ? RIGHT : 0) |
    (z < box.minZ ? TOP : z > box.maxZ ? BOTTOM : 0);

  let c0 = code(x0, z0);
  let c1 = code(x1, z1);
  while (true) {
    if (!(c0 | c1)) return [[x0, z0], [x1, z1]];
    if (c0 & c1) return null;
    const c = c0 || c1;
    let x, z;
    if (c & TOP) {
      x = x0 + ((x1 - x0) * (box.minZ - z0)) / (z1 - z0);
      z = box.minZ;
    } else if (c & BOTTOM) {
      x = x0 + ((x1 - x0) * (box.maxZ - z0)) / (z1 - z0);
      z = box.maxZ;
    } else if (c & RIGHT) {
      z = z0 + ((z1 - z0) * (box.maxX - x0)) / (x1 - x0);
      x = box.maxX;
    } else {
      z = z0 + ((z1 - z0) * (box.minX - x0)) / (x1 - x0);
      x = box.minX;
    }
    if (c === c0) {
      x0 = x; z0 = z; c0 = code(x0, z0);
    } else {
      x1 = x; z1 = z; c1 = code(x1, z1);
    }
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
    if (cur.length === 0) {
      cur.push(a, b);
    } else {
      const prev = cur[cur.length - 1];
      if (Math.hypot(prev[0] - a[0], prev[1] - a[1]) > 0.25) {
        if (cur.length >= 2) chains.push(cur);
        cur = [a, b];
      } else {
        cur.push(b);
      }
    }
  }
  if (cur.length >= 2) chains.push(cur);
  return chains;
}

function formatStreetName(raw) {
  if (!raw || !raw.trim()) return '';
  const n = raw.trim();
  if (/^(ul\.|al\.|pl\.|os\.|droga)/i.test(n)) return n;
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
  if (highway === 'primary' || highway === 'secondary') return 9.0;
  if (highway === 'tertiary' || /Beskidzka|Kopernika|Wyszyńskiego/.test(name)) return 8.5;
  if (highway === 'unclassified') return 6.5;
  if (highway === 'living_street') return 5.0;
  if (highway === 'service') return 4.5;
  return 6.0;
}

// Compute oriented bounding box for a building footprint polygon
function fitBuildingBox(pts) {
  if (pts.length < 3) return null;
  let cx = 0, cz = 0;
  const n = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]
    ? pts.length - 1
    : pts.length;
  if (n < 3) return null;
  for (let i = 0; i < n; i++) { cx += pts[i][0]; cz += pts[i][1]; }
  cx /= n; cz /= n;

  // Use longest edge as principal orientation
  let bestLen = 0, rot = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > bestLen) {
      bestLen = len;
      rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
    }
  }
  const cos = Math.cos(-rot), sin = Math.sin(-rot);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < n; i++) {
    const dx = pts[i][0] - cx, dz = pts[i][1] - cz;
    const u = dx * cos - dz * sin;
    const v = dx * sin + dz * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const w = maxU - minU;
  const d = maxV - minV;
  if (w < 2.5 || d < 2.5 || w > 90 || d > 90) return null;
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
    'https://overpass.private.coffee/api/interpreter',
  ];
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'vice-village/1.0',
          },
          body: 'data=' + encodeURIComponent(query),
        });
        const text = await res.text();
        if (res.ok && text.trim().startsWith('{')) {
          const json = JSON.parse(text);
          if (Array.isArray(json.elements)) {
            console.log(`Fetched ${json.elements.length} elements from ${url}`);
            return json;
          }
        }
        console.warn(`${url}: HTTP ${res.status}`);
      } catch (e) {
        console.warn(`${url}: ${e.message}`);
      }
    }
    await new Promise((r) => setTimeout(r, 2500 * (attempt + 1)));
  }
  throw new Error('All Overpass endpoints failed');
}

const query = `[out:json][timeout:60];
(
  way["highway"~"^(primary|secondary|tertiary|unclassified|residential|living_street|construction)$"](${BBOX});
  way["railway"="rail"](${BBOX});
  node["railway"~"^(station|halt|level_crossing)$"](${BBOX});
  way["building"](${BBOX});
  way["natural"="water"](${BBOX});
  relation["natural"="water"](${BBOX});
  node["name"]["amenity"~"^(place_of_worship|school|fire_station|restaurant|bar|cafe)$"](${BBOX});
  way["name"]["amenity"~"^(place_of_worship|school|fire_station|restaurant|bar|cafe)$"](${BBOX});
  node["name"]["shop"](${BBOX});
  way["name"]["shop"](${BBOX});
  node["name"]["tourism"~"^(hotel|guest_house|resort|camp_site)$"](${BBOX});
  way["name"]["tourism"~"^(hotel|guest_house|resort|camp_site)$"](${BBOX});
  way["name"]["leisure"="marina"](${BBOX});
);
out body;
>;
out skel qt;`;

const data = await overpass(query);
const nodes = new Map();
const waysById = new Map();
for (const el of data.elements) {
  if (el.type === 'node') nodes.set(el.id, el);
  else if (el.type === 'way') waysById.set(el.id, el);
}

// 1. Roads
const roads = [];
for (const el of data.elements) {
  if (el.type !== 'way' || !el.tags?.highway) continue;
  const hw = drivableClass(el.tags);
  if (!/^(primary|secondary|tertiary|unclassified|residential|living_street)$/.test(hw)) continue;
  const pts = (el.nodes || []).map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  if (pts.length < 2) continue;
  const chains = clipPolyline(pts, CLIP);
  const name = formatStreetName(el.tags.name || '');
  const width = roadWidth(hw, name);
  chains.forEach((chain, idx) => {
    roads.push({
      id: chains.length === 1 ? `way-${el.id}` : `way-${el.id}-${idx}`,
      name,
      highway: hw,
      width,
      points: chain,
    });
  });
}

// 2. Railways (clip to slightly wider box so tracks extend cleanly to the edge of the playable world)
const railBox = { minX: CLIP.minX - 100, maxX: CLIP.maxX + 100, minZ: CLIP.minZ - 100, maxZ: CLIP.maxZ + 100 };
const railways = [];
for (const el of data.elements) {
  if (el.type !== 'way' || el.tags?.railway !== 'rail') continue;
  const pts = (el.nodes || []).map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  if (pts.length < 2) continue;
  const chains = clipPolyline(pts, railBox);
  chains.forEach((chain, idx) => {
    railways.push({
      id: chains.length === 1 ? `rail-${el.id}` : `rail-${el.id}-${idx}`,
      name: el.tags.name || 'Linia kolejowa nr 139',
      points: chain,
    });
  });
}

// 3. Level crossings (from OSM nodes + geometric road-rail intersections)
const levelCrossings = [];
for (const el of data.elements) {
  if (el.type === 'node' && el.tags?.railway === 'level_crossing') {
    const [x, z] = toXZ(el.lat, el.lon);
    if (x >= CLIP.minX && x <= CLIP.maxX && z >= CLIP.minZ && z <= CLIP.maxZ) {
      levelCrossings.push({ id: `node-${el.id}`, x, z });
    }
  }
}

// 4. Buildings inside CLIP
const buildings = [];
for (const el of data.elements) {
  if (el.type !== 'way' || !el.tags?.building) continue;
  const pts = (el.nodes || []).map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  const box = fitBuildingBox(pts);
  if (!box) continue;
  if (box.x < CLIP.minX - 10 || box.x > CLIP.maxX + 10 || box.z < CLIP.minZ - 10 || box.z > CLIP.maxZ + 10) continue;
  // What it is (same fields as fetch-basin-osm.mjs, which also fills them in on an existing file;
  // POIs mapped as points inside the outline are added there)
  const t = el.tags;
  if (t.building !== 'yes') box.bt = t.building;
  const lv = parseFloat(t['building:levels']);
  if (Number.isFinite(lv) && lv > 0 && lv < 40) box.lv = lv;
  const use = t.amenity || (t.shop ? `shop:${t.shop}` : t.tourism ? `tourism:${t.tourism}` : t.historic ? `historic:${t.historic}` : '');
  if (use) box.use = use;
  if (t.name) box.n = t.name;
  buildings.push(box);
}

// 5. Shoreline of Jezioro Żywieckie (western shore, x between 200 and 700, z in SHORE_Z)
// Find the Jezioro Żywieckie water relation or way
let shorePoints = [];
const waterRel = data.elements.find(
  (el) => el.type === 'relation' && el.tags?.natural === 'water' && /Żywieckie/i.test(el.tags?.name || '')
);
const waterWayIds = new Set();
if (waterRel) {
  for (const m of waterRel.members || []) {
    if (m.type === 'way' && m.role === 'outer') waterWayIds.add(m.ref);
  }
} else {
  // fallback: any water way with points near x=430, z=0
  for (const el of data.elements) {
    if (el.type === 'way' && el.tags?.natural === 'water') waterWayIds.add(el.id);
  }
}
// Collect all outer segments near the western shore of the lake (x in [200, 750], z in SHORE_Z)
const shoreRawPts = [];
for (const wid of waterWayIds) {
  const w = waysById.get(wid);
  if (!w) continue;
  const pts = (w.nodes || []).map((id) => nodes.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
  for (const [x, z] of pts) {
    if (x >= 200 && x <= 750 && z >= SHORE_Z.min && z <= SHORE_Z.max) {
      shoreRawPts.push([x, z]);
    }
  }
}
if (shoreRawPts.length > 30) {
  // Sort north-to-south (increasing Z) and deduplicate near-identical Z
  shoreRawPts.sort((a, b) => a[1] - b[1]);
  // Merge with existing shoreline in [-615, 750] where existing is already clean, and use new points outside
  const existingShore = existing.shoreline;
  const exMinZ = Math.min(...existingShore.map((p) => p[1]));
  const exMaxZ = Math.max(...existingShore.map((p) => p[1]));
  const northExt = shoreRawPts.filter((p) => p[1] < exMinZ - 5);
  const southExt = shoreRawPts.filter((p) => p[1] > exMaxZ + 5);
  // Thin extension points to every ~15 m in Z, taking westernmost x in each bin
  const thinByZ = (arr) => {
    const out = [];
    for (const pt of arr) {
      if (out.length === 0 || pt[1] - out[out.length - 1][1] >= 12) {
        out.push(pt);
      } else if (pt[0] < out[out.length - 1][0]) {
        out[out.length - 1] = pt;
      }
    }
    return out;
  };
  shorePoints = [...thinByZ(northExt), ...existingShore, ...thinByZ(southExt)];
} else {
  shorePoints = existing.shoreline;
}

// 6. Landmarks: keep all 12 existing landmarks + add Pietrzykowice Żywieckie railway halt
const landmarks = [...existing.landmarks];
const existingIds = new Set(landmarks.map((l) => l.id));
for (const el of data.elements) {
  if (el.type === 'node' && (el.tags?.railway === 'halt' || el.tags?.railway === 'station') && el.tags?.name) {
    const [x, z] = toXZ(el.lat, el.lon);
    if (x >= CLIP.minX && x <= CLIP.maxX && z >= CLIP.minZ && z <= CLIP.maxZ) {
      const id = `node-${el.id}`;
      if (!existingIds.has(id)) {
        landmarks.push({ id, name: `PKP ${el.tags.name}`, type: 'station', x, z });
        existingIds.add(id);
      }
    }
  }
}

const out = {
  origin: existing.origin,
  bounds: CLIP,
  roads,
  railways,
  levelCrossings,
  shoreline: shorePoints,
  landmarks,
  buildings,
};

writeFileSync(existingPath, JSON.stringify(out, null, 2) + '\n');
console.log('Wrote src/world/osmZarzecze.json:');
console.log(`  roads: ${roads.length} ways (${new Set(roads.map((r) => r.name)).size} unique names)`);
console.log(`  railways: ${railways.length} ways, levelCrossings: ${levelCrossings.length}`);
console.log(`  buildings: ${buildings.length}`);
console.log(`  shoreline: ${shorePoints.length} pts (Z: ${Math.min(...shorePoints.map((p) => p[1]))}..${Math.max(...shorePoints.map((p) => p[1]))})`);
console.log(`  landmarks: ${landmarks.length}`);
