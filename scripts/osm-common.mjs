// Shared by fetch-basin-osm.mjs and corridors-osm.mjs: the map's projection and bounds, Overpass,
// and how OSM ways, footprints and places become what the game ships.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const existingOsm = JSON.parse(readFileSync(join(root, 'src/world/osmZarzecze.json'), 'utf8'));

export const LAT0 = existingOsm.origin.lat;
export const LON0 = existingOsm.origin.lon;
export const M_LAT = 111_194.9;
export const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);

export const CHUNK_SIZE = 800;

// Zarzecze core (loaded eagerly in osmZarzecze.json)
export const ZARZECZE_CORE = existingOsm.bounds || { minX: -950, maxX: 620, minZ: -850, maxZ: 1100 };

// Full Jezioro Żywieckie basin playable bounds
export const BASIN_BOUNDS = {
  minX: -1250,
  maxX: 4750,
  minZ: -3550,
  maxZ: 3150,
};

export function toXZ(lat, lon) {
  return [
    Math.round((lon - LON0) * M_LON * 10) / 10,
    Math.round((LAT0 - lat) * M_LAT * 10) / 10,
  ];
}

export function toLatLon(x, z) {
  return [LAT0 - z / M_LAT, LON0 + x / M_LON];
}

export function clipSegment(x0, z0, x1, z1, box) {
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

export function clipPolyline(pts, box) {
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

export function simplifyPolyline(pts, minDist) {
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

export function formatStreetName(raw) {
  if (!raw || !raw.trim()) return '';
  const n = raw.trim();
  if (/^(ul\.|al\.|pl\.|os\.|droga|dw|dk|s1)/i.test(n)) return n;
  return `ul. ${n}`;
}

// Roads being rebuilt are tagged highway=construction in OSM (e.g. ul. Beskidzka between
// Zarzecze and Tresna); treat them as the road class they are being built as, so the map keeps
// the connection. Unlabelled ones default to tertiary; expressways under construction are skipped.
export function drivableClass(tags) {
  if (tags.highway !== 'construction') return tags.highway;
  const cls = tags.construction || (tags.name ? 'tertiary' : '');
  return /^(secondary|tertiary|unclassified|residential)$/.test(cls) ? cls : '';
}

export function roadWidth(highway, name) {
  if (/^(trunk|primary)/.test(highway)) return 9.5;
  if (/^secondary/.test(highway)) return 9.0;
  if (/^tertiary/.test(highway) || /Beskidzka|Kopernika|Wyszyńskiego|Krakowska|Żywiecka/.test(name)) return 8.5;
  if (highway === 'unclassified') return 6.5;
  if (highway === 'living_street') return 5.0;
  if (highway === 'service') return 4.8;
  return 6.0;
}

export function pointToSegDist(px, pz, x1, z1, x2, z2) {
  const dx = x2 - x1, dz = z2 - z1;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-6) return Math.hypot(px - x1, pz - z1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / l2));
  return Math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz));
}

export function fitBuildingBox(pts) {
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
export function buildingTags(tags = {}) {
  const out = {};
  if (tags.building && tags.building !== 'yes') out.bt = tags.building;
  const lv = parseFloat(tags['building:levels']);
  if (Number.isFinite(lv) && lv > 0 && lv < 40) out.lv = lv;
  const use = poiUse(tags);
  if (use) out.use = use;
  if (tags.name) out.n = tags.name;
  return out;
}

export function poiUse(tags = {}) {
  if (tags.amenity) return tags.amenity;
  if (tags.shop) return `shop:${tags.shop}`;
  if (tags.tourism) return `tourism:${tags.tourism}`;
  if (tags.historic) return `historic:${tags.historic}`;
  if (tags.leisure) return `leisure:${tags.leisure}`;
  return '';
}

export function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Douglas-Peucker on an open polyline (closed rings: pass them with the first point repeated). */
export function dpSimplify(pts, tol) {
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

export async function overpass(query) {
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
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'osm-bake/1.0' },
          body: 'data=' + encodeURIComponent(query),
        });
        const text = await res.text();
        if (res.ok && text.trim().startsWith('{')) {
          const json = JSON.parse(text);
          // Some mirrors lag months behind: their answer would be an older map than the others'
          const age = (Date.now() - Date.parse(json.osm3s?.timestamp_osm_base ?? 0)) / 86_400_000;
          if (age > 7) {
            console.warn(`  ${url}: its data is ${Math.round(age)} days old, trying the next server`);
            continue;
          }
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
export function stitchRings(waysNodesList) {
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

// Core roads in osmZarzecze.json end exactly on the core rectangle, so outer pieces are cut on
// that same line: the two halves of a road then meet end to end instead of overlapping.
// (Also used with BASIN_BOUNDS to keep only the Przegibek corridor road outside the basin.)
export function trimCoreInterior(pts, box = ZARZECZE_CORE) {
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

export const MAIN_HW_RE = /^(trunk|primary|secondary|tertiary)(_link)?$/;
export const LOCAL_HW_RE = /^(unclassified|residential|living_street|service)$/;


/**
 * Every OSM building of an extract as { id, poly, box, tags }: tagged ways, plus multipolygon
 * relations (large churches, schools and halls are often mapped that way) by their largest
 * outer ring.
 */
export function collectBuildings(elements, wayMap, toPt) {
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
export const AMENITY_RE = '^(place_of_worship|school|kindergarten|college|townhall|fire_station|restaurant|bar|cafe|pub|fast_food|ice_cream|pharmacy|post_office|bank|library|police|clinic|doctors|hospital|community_centre|arts_centre|theatre|cinema|marketplace|fuel|bus_station)$';
export const TOURISM_RE = '^(hotel|guest_house|hostel|motel|museum|attraction|viewpoint|camp_site|chalet|apartment|gallery)$';
export const HISTORIC_RE = '^(castle|manor|palace|church|monument|memorial|wayside_shrine|wayside_cross)$';
export const LEISURE_RE = '^(marina|park|sports_centre|stadium|beach_resort|water_park|playground|pitch)$';
export const poiStatements = (bbox) => `
  nwr["name"]["amenity"~"${AMENITY_RE}"](${bbox});
  nwr["name"]["shop"](${bbox});
  nwr["name"]["tourism"~"${TOURISM_RE}"](${bbox});
  nwr["name"]["historic"~"${HISTORIC_RE}"](${bbox});
  nwr["name"]["leisure"~"${LEISURE_RE}"](${bbox});`;

/** Compact POI kind: what a villager, a pin or a sign needs to know. */
export function poiKind(tags) {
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


// Named places outside the core as map pins (the core keeps its own hand-picked list in
// osmZarzecze.json). `minor` pins (shops, cafés, hotels) are labelled only when zoomed in.
export const PIN_TYPE = {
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

/** Splits a long way into ~pieceLen pieces at existing vertices (pieces share their end points). */
export function splitPieces(chain, pieceLen) {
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
    if (acc >= pieceLen && i < chain.length - 1 && turn < 0.06) {
      pieces.push(cur);
      cur = [chain[i]];
      acc = 0;
    }
  }
  if (cur.length >= 2) pieces.push(cur);
  return pieces;
}

/** Splits a polyline into the stretches within `reach` of the route, cut exactly at that distance. */
export function withinReach(pts, reach, distTo) {
  const chains = [];
  let cur = [];
  const inside = (p) => distTo(p[0], p[1]) <= reach;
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
