// Fetches railway line 139 (Bielsko-Biała – Żywiec) across the whole Jezioro Żywieckie basin:
// the running tracks, their level crossings and the stations and halts on them.
//
// Writes src/world/basinRailways.json:
//   lines     – one continuous polyline per track ([x, z] metres, same origin and projection as
//               osmZarzecze.json and lakeBasinMeta.json), chained from the OSM ways over shared
//               nodes and clipped to RAIL_CLIP (the playable basin plus a margin, so the track
//               runs on past the map's edge instead of stopping where the player can see it)
//   crossings – railway=level_crossing nodes on those tracks (barrier type, road name)
//   stations  – railway=station|halt nodes (and public_transport=station + train=yes) near them
//
// The Zarzecze core extract (osmZarzecze.json → railways / levelCrossings, from fetch-osm.mjs) is
// a clipped piece of the same line; mapData.ts uses this file instead when it is present, so the
// line is one piece across the map.
//
// Usage: node scripts/fetch-basin-rail.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const osm = JSON.parse(readFileSync(join(root, 'src/world/osmZarzecze.json'), 'utf8'));
const outPath = join(root, 'src/world/basinRailways.json');

// Same projection as fetch-osm.mjs / fetch-basin-osm.mjs: never change the origin
const LAT0 = osm.origin.lat;
const LON0 = osm.origin.lon;
const M_LAT = 111_194.9;
const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);

/** Playable basin (WORLD_BOUNDS in mapData.ts). */
const BASIN = { minX: -1250, maxX: 4750, minZ: -3550, maxZ: 3150 };
/**
 * Track is kept this far: past the basin edge by ~600 m (visible from inside the map), but not
 * past the streamed terrain tiles (TERRAIN_TILE_BOUNDS: z ≤ 3550).
 */
const RAIL_CLIP = { minX: BASIN.minX - 600, maxX: BASIN.maxX + 300, minZ: BASIN.minZ - 300, maxZ: 3500 };

const toXZ = (lat, lon) => [
  Math.round((lon - LON0) * M_LON * 10) / 10,
  Math.round((LAT0 - lat) * M_LAT * 10) / 10,
];
const toLatLon = (x, z) => [LAT0 - z / M_LAT, LON0 + x / M_LON];

const [south, west] = toLatLon(RAIL_CLIP.minX - 100, RAIL_CLIP.maxZ + 100);
const [north, east] = toLatLon(RAIL_CLIP.maxX + 100, RAIL_CLIP.minZ - 100);
const BBOX = `${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}`;

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

/** POSTs an Overpass query; on a 429/502/504 or a timeout, backs off and tries the next mirror. */
async function overpass(query) {
  for (let attempt = 0; attempt < 5; attempt++) {
    for (const url of ENDPOINTS) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'vice-village-map-build/1.0' },
          body: 'data=' + encodeURIComponent(query),
          signal: AbortSignal.timeout(90_000),
        });
        const text = await res.text();
        if (res.ok && text.trim().startsWith('{')) {
          const json = JSON.parse(text);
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
    const wait = 4000 * 2 ** attempt;
    console.warn(`  all mirrors failed, retrying in ${wait / 1000} s`);
    await new Promise((r) => setTimeout(r, wait));
  }
  throw new Error('All Overpass endpoints failed');
}

console.log(`Fetching railway=rail, level crossings and stations in ${BBOX} ...`);
const data = await overpass(`[out:json][timeout:90];
(
  way["railway"="rail"](${BBOX});
  node["railway"="level_crossing"](${BBOX});
  node["railway"~"^(station|halt)$"](${BBOX});
  node["public_transport"="station"]["train"="yes"](${BBOX});
);
out body;
>;
out skel qt;`);

const nodes = new Map();
const ways = [];
const tagged = [];
for (const el of data.elements) {
  if (el.type === 'node') {
    if (!nodes.has(el.id) || el.tags) nodes.set(el.id, el);
    if (el.tags) tagged.push(el);
  } else if (el.type === 'way') ways.push(el);
}

// Running lines only: sidings, yards, spurs and crossovers are not part of the line the train runs
const running = ways.filter((w) => {
  const t = w.tags ?? {};
  if (t.service) return false;
  if (t.usage && !/^(main|branch)$/.test(t.usage)) return false;
  return (w.nodes ?? []).length >= 2;
});
console.log(`  ${ways.length} rail ways, ${running.length} on running lines`);

// ---- Chain ways into continuous tracks over shared end nodes -----------------------------------
const byEnd = new Map();
const addEnd = (id, w) => {
  if (!byEnd.has(id)) byEnd.set(id, []);
  byEnd.get(id).push(w);
};
for (const w of running) {
  addEnd(w.nodes[0], w);
  addEnd(w.nodes[w.nodes.length - 1], w);
}
const used = new Set();
const chains = [];
// Start from ways whose end is a true end (meets no other way there), then the rest (loops)
const startOrder = [...running].sort((a, b) => {
  const endA = (byEnd.get(a.nodes[0]).length === 1 ? 0 : 1) + (byEnd.get(a.nodes[a.nodes.length - 1]).length === 1 ? 0 : 1);
  const endB = (byEnd.get(b.nodes[0]).length === 1 ? 0 : 1) + (byEnd.get(b.nodes[b.nodes.length - 1]).length === 1 ? 0 : 1);
  return endA - endB;
});
for (const start of startOrder) {
  if (used.has(start.id)) continue;
  used.add(start.id);
  let ids = [...start.nodes];
  const meta = { ways: [start.id], tags: start.tags ?? {} };
  // Grow at the tail, then at the head; at a fork keep going on the way that turns least
  const grow = () => {
    for (;;) {
      const tail = ids[ids.length - 1];
      const cands = (byEnd.get(tail) ?? []).filter((w) => !used.has(w.id));
      if (cands.length === 0) return;
      const pa = nodes.get(ids[ids.length - 2]);
      const pb = nodes.get(tail);
      const dir = [pb.lon - pa.lon, pb.lat - pa.lat];
      let best = null;
      let bestDot = -Infinity;
      for (const w of cands) {
        const seq = w.nodes[0] === tail ? w.nodes : [...w.nodes].reverse();
        const pn = nodes.get(seq[1]);
        const d = [pn.lon - pb.lon, pn.lat - pb.lat];
        const dot = (dir[0] * d[0] + dir[1] * d[1]) / (Math.hypot(...dir) * Math.hypot(...d) || 1);
        if (dot > bestDot) {
          bestDot = dot;
          best = { w, seq };
        }
      }
      if (bestDot < 0.5) return; // a sharp reversal is a junction with another line, not this one
      used.add(best.w.id);
      meta.ways.push(best.w.id);
      ids = ids.concat(best.seq.slice(1));
    }
  };
  grow();
  ids.reverse();
  grow();
  chains.push({ ids, meta });
}

// ---- Clip to RAIL_CLIP, keep each chain's longest inside run ------------------------------------
const inside = (x, z) => x >= RAIL_CLIP.minX && x <= RAIL_CLIP.maxX && z >= RAIL_CLIP.minZ && z <= RAIL_CLIP.maxZ;
function clipChain(pts) {
  const runs = [];
  let cur = [];
  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i];
    if (inside(x, z)) {
      if (cur.length === 0 && i > 0) cur.push(edgePoint(pts[i - 1], pts[i]));
      cur.push(pts[i]);
    } else if (cur.length > 0) {
      cur.push(edgePoint(pts[i], pts[i - 1]));
      runs.push(cur);
      cur = [];
    }
  }
  if (cur.length > 0) runs.push(cur);
  return runs.filter((r) => r.length >= 2);
}
/** Where segment out→in crosses the clip rectangle (bisection; exact enough at 0.1 m). */
function edgePoint(out, inn) {
  let a = out;
  let b = inn;
  for (let k = 0; k < 30; k++) {
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (inside(m[0], m[1])) b = m;
    else a = m;
  }
  return [Math.round(b[0] * 10) / 10, Math.round(b[1] * 10) / 10];
}

const runLen = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
const lines = [];
for (const c of chains) {
  const raw = c.ids.map((id) => nodes.get(id)).filter(Boolean);
  const pts = raw.map((n) => toXZ(n.lat, n.lon));
  for (const run of clipChain(pts)) {
    // Drop duplicate points (< 0.3 m apart); every OSM vertex is kept otherwise (curves)
    const clean = [run[0]];
    for (const p of run.slice(1)) {
      const q = clean[clean.length - 1];
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= 0.3) clean.push(p);
    }
    const len = runLen(clean);
    if (len < 150) continue; // stray stubs at the clip edge
    const t = c.meta.tags;
    lines.push({
      id: `rail139-${lines.length}`,
      name: t.name || (t.ref ? `Linia kolejowa nr ${t.ref}` : 'Linia kolejowa nr 139'),
      ref: t.ref ?? '139',
      electrified: t.electrified ? t.electrified !== 'no' : true,
      maxspeed: Number.parseInt(t.maxspeed ?? '', 10) || null,
      osmWays: c.meta.ways,
      length: Math.round(len),
      points: clean,
    });
  }
}
lines.sort((a, b) => b.length - a.length);
lines.forEach((l, i) => (l.id = `rail139-${i}`));

// ---- Level crossings and stations on the kept tracks --------------------------------------------
function distToLines(x, z) {
  let best = Infinity;
  for (const l of lines) {
    const p = l.points;
    for (let i = 0; i < p.length - 1; i++) {
      const [ax, az] = p[i];
      const [bx, bz] = p[i + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
    }
  }
  return best;
}

// Road names at crossings: the highway ways through the crossing node
const crossingNodeIds = tagged.filter((n) => n.tags.railway === 'level_crossing').map((n) => n.id);
const roadNameAt = new Map();
{
  // One query: every highway through any crossing node, with its node list to match them up
  const r = crossingNodeIds.length
    ? await overpass(`[out:json][timeout:60];node(id:${crossingNodeIds.join(',')});way(bn)["highway"];out body qt;`).catch(() => ({ elements: [] }))
    : { elements: [] };
  for (const id of crossingNodeIds) {
    const through = r.elements.filter((e) => e.type === 'way' && e.nodes?.includes(id));
    const w = through.find((e) => e.tags?.name) ?? through[0];
    if (w) roadNameAt.set(id, { name: w.tags?.name ?? '', highway: w.tags?.highway ?? '' });
  }
}

const crossings = [];
for (const n of tagged) {
  if (n.tags.railway !== 'level_crossing') continue;
  const [x, z] = toXZ(n.lat, n.lon);
  if (!inside(x, z) || distToLines(x, z) > 3) continue;
  const road = roadNameAt.get(n.id);
  crossings.push({
    id: `node-${n.id}`,
    x,
    z,
    // OSM crossing:barrier = yes | full | half | double_half | no (absent: guarded is the norm on 139)
    barrier: n.tags['crossing:barrier'] ?? (n.tags.crossing === 'uncontrolled' ? 'no' : 'unknown'),
    lights: n.tags['crossing:light'] ?? null,
    road: road?.name ?? '',
    highway: road?.highway ?? '',
  });
}

// Roads that cross the track at grade without a mapped crossing node. In OSM a highway that
// crosses a railway on the same layer, neither on a bridge nor in a tunnel, is a level crossing
// (validators flag the missing node); Pietrzykowice and Sporysz have several mapped that way.
// Only the road classes the game builds count (fetch-basin-osm.mjs's filter).
const GAME_ROAD = /^(trunk|primary|secondary|tertiary)(_link)?$|^(unclassified|residential|living_street|construction)$/;
{
  const near = await overpass(`[out:json][timeout:90];
way["railway"="rail"](${BBOX})->.r;
way(around.r:30)["highway"];
out body;
>;
out skel qt;`);
  const hn = new Map();
  for (const el of near.elements) if (el.type === 'node') hn.set(el.id, el);
  const segHit = (a, b, c, d) => {
    const r = [b[0] - a[0], b[1] - a[1]];
    const s = [d[0] - c[0], d[1] - c[1]];
    const den = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(den) < 1e-9) return null;
    const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
    const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
    // A road split at the crossing node ends exactly on the track: allow a hair of slack
    if (t < -0.01 || t > 1.01 || u < -0.01 || u > 1.01) return null;
    return [a[0] + r[0] * t, a[1] + r[1] * t];
  };
  let derived = 0;
  for (const w of near.elements) {
    if (w.type !== 'way' || !w.tags?.highway) continue;
    const t = w.tags;
    const cls = t.highway;
    const named = Boolean(t.name);
    if (!GAME_ROAD.test(cls) && !(cls === 'service' && named)) continue;
    if (t.bridge && t.bridge !== 'no') continue;
    if (t.tunnel && t.tunnel !== 'no') continue;
    if (t.layer && t.layer !== '0') continue;
    const pts = (w.nodes ?? []).map((id) => hn.get(id)).filter(Boolean).map((n) => toXZ(n.lat, n.lon));
    if (pts.length < 2) continue;
    // A road drawn up to the track from each side but not joined across it (a field road in
    // Pietrzykowice): an end within 2.5 m of the rails is a crossing too
    const ends = [
      [pts[0], pts[1]],
      [pts[pts.length - 1], pts[pts.length - 2]],
    ];
    for (const l of lines) {
      const hits = [];
      for (let i = 0; i < pts.length - 1; i++) {
        for (let j = 0; j < l.points.length - 1; j++) {
          const hit = segHit(pts[i], pts[i + 1], l.points[j], l.points[j + 1]);
          if (hit) hits.push([hit, j]);
        }
      }
      for (const [end, prev] of ends) {
        for (let j = 0; j < l.points.length - 1; j++) {
          const [ax, az] = l.points[j];
          const [bx, bz] = l.points[j + 1];
          const dx = bx - ax;
          const dz = bz - az;
          const tt = Math.max(0, Math.min(1, ((end[0] - ax) * dx + (end[1] - az) * dz) / (dx * dx + dz * dz || 1)));
          const px = ax + dx * tt;
          const pz = az + dz * tt;
          // ...and pointing at it, not running alongside
          const ux = end[0] - prev[0];
          const uz = end[1] - prev[1];
          const sin = Math.abs(ux * dz - uz * dx) / (Math.hypot(ux, uz) * Math.hypot(dx, dz) || 1);
          if (Math.hypot(end[0] - px, end[1] - pz) < 2.5 && sin > 0.5) hits.push([[px, pz], j]);
        }
      }
      for (const [hit, j] of hits) {
        {
          if (!inside(hit[0], hit[1])) continue;
          if (crossings.some((c) => Math.hypot(c.x - hit[0], c.z - hit[1]) < 15)) continue;
          console.log(`    ${cls} ${t.name ?? '(unnamed)'} way ${w.id} crosses at (${hit[0].toFixed(1)}, ${hit[1].toFixed(1)})`);
          crossings.push({
            id: `way-${w.id}-x${j}`,
            x: Math.round(hit[0] * 10) / 10,
            z: Math.round(hit[1] * 10) / 10,
            barrier: 'unknown',
            lights: null,
            road: t.name ?? '',
            highway: cls,
          });
          derived++;
        }
      }
    }
  }
  console.log(`  ${derived} crossing(s) where a road crosses the track at grade without a crossing node`);
}

const stations = [];
const seenStation = new Set();
for (const n of tagged) {
  const t = n.tags;
  const isStop = t.railway === 'station' || t.railway === 'halt' || (t.public_transport === 'station' && t.train === 'yes');
  if (!isStop || !t.name) continue;
  const [x, z] = toXZ(n.lat, n.lon);
  if (!inside(x, z) || distToLines(x, z) > 60) continue;
  if (seenStation.has(t.name)) continue;
  seenStation.add(t.name);
  stations.push({ id: `node-${n.id}`, name: t.name, kind: t.railway === 'halt' ? 'halt' : 'station', x, z });
}

const out = {
  source: 'OpenStreetMap contributors (ODbL), via Overpass',
  generated: new Date().toISOString().slice(0, 10),
  clip: RAIL_CLIP,
  lines,
  crossings,
  stations,
};
writeFileSync(outPath, JSON.stringify(out) + '\n');
console.log(`Wrote ${outPath}`);
console.log(`  ${lines.length} track(s): ${lines.map((l) => `${l.id} ${l.length} m (${l.points.length} pts)`).join(', ')}`);
console.log(`  ${crossings.length} level crossing(s): ${crossings.map((c) => `${c.road || '?'} (${c.x}, ${c.z}) ${c.barrier}`).join('; ')}`);
console.log(`  ${stations.length} station(s): ${stations.map((s) => `${s.name} [${s.kind}] (${s.x}, ${s.z})`).join('; ')}`);
