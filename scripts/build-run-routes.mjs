// Writes src/world/runRoutes.json: the fixed route of every Odcinek (src/world/Runs.ts), computed
// from the game's own data, never typed in by hand:
//  - roads: shortest path over one graph of the core OSM roads (osmZarzecze.json) and every
//    chunk road (basinRoadIndex.json), from the start to the finish through optional via points;
//  - the Przegibek climb: a stretch of the corridor route (lakeBasinMeta.json → przegibek.route);
//  - the Halny pier: its deck centreline (HALNY_PIER), joined to the end of ul. Plażowa;
//  - water: A* over a grid of the lake as the game sees it (isPointInLake / signedLakeDistance,
//    kept well off the shore the boat is held from), then pulled straight and rounded.
// The game's own mapData.ts is bundled with esbuild and imported, so heights, the lake and the
// bridges are exactly what the movers use.
//
// Per route the file also holds its checkpoints (ordered, every turn and at most a set spacing
// apart), its turns (for the HUD turn indicator and the chevrons), a revision hash (a saved best
// time for a route whose hash changed is dropped, that segment only) and the medal times, from the
// time the debug autopilot drove on the route (MEASURED) or else a speed model of the mover
// (`modelTime`). Run after changing roads or the lake:
//   node scripts/build-run-routes.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const world = join(root, 'src/world');

const bundled = await build({
  stdin: { contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'", resolveDir: root, loader: 'ts' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'error',
});
globalThis.__VV_ROOT = root;
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

// ---------------------------------------------------------------- road graph
const osm = JSON.parse(readFileSync(join(world, 'osmZarzecze.json'), 'utf8'));
const index = JSON.parse(readFileSync(join(world, 'basinRoadIndex.json'), 'utf8'));
const polylines = [...osm.roads.map((r) => r.points), ...index.map((r) => r[2])];

const MERGE_M = 3;
const nodes = []; // [x, z]
const adj = []; // Map<node, metres>
const grid = new Map();
const cellKey = (x, z) => `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
function nodeAt(x, z) {
  const cx = Math.floor(x / 8);
  const cz = Math.floor(z / 8);
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      for (const n of grid.get(`${cx + i},${cz + j}`) ?? []) {
        if (Math.hypot(nodes[n][0] - x, nodes[n][1] - z) <= MERGE_M) return n;
      }
    }
  }
  return addNode(x, z);
}
function addNode(x, z) {
  const n = nodes.length;
  nodes.push([x, z]);
  adj.push(new Map());
  const k = cellKey(x, z);
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(n);
  return n;
}
function link(a, b) {
  if (a === b) return;
  const d = Math.hypot(nodes[a][0] - nodes[b][0], nodes[a][1] - nodes[b][1]);
  adj[a].set(b, d);
  adj[b].set(a, d);
}
function unlink(a, b) {
  adj[a].delete(b);
  adj[b].delete(a);
}
for (const pts of polylines) {
  let prev = -1;
  for (const [x, z] of pts) {
    const n = nodeAt(x, z);
    if (prev >= 0) link(prev, n);
    prev = n;
  }
}

/** Nearest point on any edge: [a, b, t, px, pz, dist]. */
function nearestEdge(x, z) {
  let best = null;
  for (let a = 0; a < nodes.length; a++) {
    for (const b of adj[a].keys()) {
      if (b < a) continue;
      const [x1, z1] = nodes[a];
      const [x2, z2] = nodes[b];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / l2)) : 0;
      const px = x1 + dx * t;
      const pz = z1 + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (!best || d < best[5]) best = [a, b, t, px, pz, d];
    }
  }
  return best;
}
/** A node on the graph at the point of the road nearest (x, z) (splits the edge there). */
function snapNode(x, z) {
  const [a, b, t, px, pz] = nearestEdge(x, z);
  if (t <= 0.001) return a;
  if (t >= 0.999) return b;
  const n = addNode(px, pz);
  unlink(a, b);
  link(a, n);
  link(n, b);
  return n;
}
// A way that ends on another way without sharing a vertex (where the core data meets the chunk
// data) is joined to it when the gap is a few metres
for (let n = 0, count = nodes.length; n < count; n++) {
  if (adj[n].size !== 1) continue;
  const [x, z] = nodes[n];
  const e = nearestEdge(x, z);
  if (!e || e[5] > 6 || e[0] === n || e[1] === n || adj[n].has(e[0]) || adj[n].has(e[1])) continue;
  link(n, snapNode(x, z));
}

// Roundabouts: the ring ways (named "Rondo ...") are one way, anticlockwise seen from above
// (right-hand traffic), so a route goes round them the right way and enters and leaves by the
// arms. Each ring is fitted with a circle (ul. Rondo im. Michała Caputy is cut open by the edge
// of the basin data); an edge whose ends and middle lie on the ring polyline is a ring edge and
// keeps only its anticlockwise direction.
function fitCircle(pts) {
  // Algebraic (Kasa) fit: x² + z² + D x + E z + F = 0
  let sx = 0, sz = 0, sxx = 0, szz = 0, sxz = 0, sxr = 0, szr = 0, sr = 0;
  for (const [x, z] of pts) {
    const r = x * x + z * z;
    sx += x; sz += z; sxx += x * x; szz += z * z; sxz += x * z; sxr += x * r; szr += z * r; sr += r;
  }
  const n = pts.length;
  const A = [[sxx, sxz, sx], [sxz, szz, sz], [sx, sz, n]];
  const b = [-sxr, -szr, -sr];
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d0 = det(A);
  const col = (k) => A.map((row, i) => row.map((v, j) => (j === k ? b[i] : v)));
  const D = det(col(0)) / d0;
  const E = det(col(1)) / d0;
  const F = det(col(2)) / d0;
  const cx = -D / 2;
  const cz = -E / 2;
  return { cx, cz, r: Math.sqrt(cx * cx + cz * cz - F) };
}
const ringLines = new Map();
for (const r of [...osm.roads.map((r) => [r.name, r.points]), ...index.map((r) => [r[0], r[2]])]) {
  if (!/^(ul\.\s*)?rondo\b/i.test((r[0] ?? '').trim())) continue;
  if (!ringLines.has(r[0])) ringLines.set(r[0], []);
  ringLines.get(r[0]).push(r[1]);
}
const RINGS = [...ringLines].map(([name, lines]) => ({ name, lines, ...fitCircle(lines.flat()) }));
const onRingLine = (ring, x, z) => ring.lines.some((l) => l.some((p, i) => i > 0 && M.pointToSegmentDistance(x, z, l[i - 1][0], l[i - 1][1], p[0], p[1]) < 1.2));
for (const ring of RINGS) {
  for (let a = 0; a < nodes.length; a++) {
    const [ax, az] = nodes[a];
    if (Math.abs(Math.hypot(ax - ring.cx, az - ring.cz) - ring.r) > 6 || !onRingLine(ring, ax, az)) continue;
    for (const b of [...adj[a].keys()]) {
      const [bx, bz] = nodes[b];
      if (!onRingLine(ring, bx, bz) || !onRingLine(ring, (ax + bx) / 2, (az + bz) / 2)) continue;
      // Anticlockwise seen from above (north up, +z south): cross > 0
      const mx = (ax + bx) / 2 - ring.cx;
      const mz = (az + bz) / 2 - ring.cz;
      const cross = -mx * (bz - az) + mz * (bx - ax);
      if (cross < 0) adj[a].delete(b);
    }
  }
}

function dijkstra(from, to) {
  const dist = new Float64Array(nodes.length).fill(Infinity);
  const prev = new Int32Array(nodes.length).fill(-1);
  dist[from] = 0;
  const heap = [[0, from]];
  const push = (item) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length > 0) {
    const [d, n] = pop();
    if (n === to) break;
    if (d > dist[n]) continue;
    for (const [m, w] of adj[n]) {
      if (d + w < dist[m]) {
        dist[m] = d + w;
        prev[m] = n;
        push([d + w, m]);
      }
    }
  }
  if (!Number.isFinite(dist[to])) throw new Error('no road path');
  const path = [];
  for (let n = to; n >= 0; n = prev[n]) path.push(nodes[n]);
  return path.reverse();
}

function roadPath(points) {
  // (snapNode splits a two-way edge; a via point is never put on a ring)
  const snapped = points.map(([x, z]) => snapNode(x, z));
  let out = [];
  for (let i = 0; i < snapped.length - 1; i++) {
    const leg = dijkstra(snapped[i], snapped[i + 1]);
    out = out.length ? out.concat(leg.slice(1)) : leg;
  }
  return out;
}

// ---------------------------------------------------------------- water
/** Clearance from the shore (m) the water route keeps; BoatPhysics holds the hull 11 m off. */
const WATER_CLEAR = 40; // (signedLakeDistance tops out at 45)
function wet(x, z, clear) {
  if (!M.isPointInLake(x, z)) return false;
  if (M.isBelowDam(x, z)) return false;
  return M.signedLakeDistance(x, z) >= clear;
}
function waterPath(from, to) {
  const STEP = 20;
  const minX = Math.min(from[0], to[0]) - 1500;
  const maxX = Math.max(from[0], to[0]) + 1500;
  const minZ = Math.min(from[1], to[1]) - 1500;
  const maxZ = Math.max(from[1], to[1]) + 1500;
  const cols = Math.ceil((maxX - minX) / STEP) + 1;
  const rows = Math.ceil((maxZ - minZ) / STEP) + 1;
  const ok = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) ok[r * cols + c] = wet(minX + c * STEP, minZ + r * STEP, WATER_CLEAR) ? 1 : 0;
  const cell = ([x, z]) => {
    // Nearest open cell to a point (the start and the finish lie closer to the shore)
    let best = -1;
    let bd = Infinity;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!ok[r * cols + c]) continue;
        const d = Math.hypot(minX + c * STEP - x, minZ + r * STEP - z);
        if (d < bd) {
          bd = d;
          best = r * cols + c;
        }
      }
    }
    return best;
  };
  const a = cell(from);
  const b = cell(to);
  const g = new Float64Array(cols * rows).fill(Infinity);
  const prev = new Int32Array(cols * rows).fill(-1);
  const open = [[0, a]];
  g[a] = 0;
  const h = (i) => Math.hypot((i % cols) - (b % cols), Math.floor(i / cols) - Math.floor(b / cols));
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
    const [, i] = open.splice(bi, 1)[0];
    if (i === b) break;
    const c = i % cols;
    const r = Math.floor(i / cols);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nc = c + dc;
        const nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const j = nr * cols + nc;
        if (!ok[j]) continue;
        const ng = g[i] + Math.hypot(dc, dr);
        if (ng < g[j]) {
          g[j] = ng;
          prev[j] = i;
          open.push([ng + h(j), j]);
        }
      }
    }
  }
  if (!Number.isFinite(g[b])) throw new Error('no water path');
  const cells = [];
  for (let i = b; i >= 0; i = prev[i]) cells.push([minX + (i % cols) * STEP, minZ + Math.floor(i / cols) * STEP]);
  cells.reverse();
  const raw = [from, ...cells, to];
  // Pull the path straight wherever the water between two of its points stays open
  const clearLine = (p, q, clear) => {
    const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 8);
    for (let k = 1; k < n; k++) if (!wet(p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n, clear)) return false;
    return true;
  };
  const pulled = [raw[0]];
  let i = 0;
  while (i < raw.length - 1) {
    let j = raw.length - 1;
    while (j > i + 1 && !clearLine(raw[i], raw[j], WATER_CLEAR * 0.8)) j--;
    pulled.push(raw[j]);
    i = j;
  }
  return pulled;
}

// ---------------------------------------------------------------- helpers
const len = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5) out.push([p[0], p[1]]);
  }
  return out;
}
/** Even samples every `step` metres along a polyline: [x, z, s]. */
function resample(pts, step) {
  const out = [[pts[0][0], pts[0][1], 0]];
  let s = 0;
  let next = step;
  for (let i = 1; i < pts.length; i++) {
    const [x0, z0] = pts[i - 1];
    const [x1, z1] = pts[i];
    const l = Math.hypot(x1 - x0, z1 - z0);
    while (next <= s + l) {
      const t = (next - s) / l;
      out.push([x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, next]);
      next += step;
    }
    s += l;
  }
  const last = pts[pts.length - 1];
  if (s - out[out.length - 1][2] > 0.5) out.push([last[0], last[1], s]);
  return out;
}
/** Rounds every corner of a polyline with a curve starting at most `cut` metres before it. */
function round(pts, cut) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [ax, az] = pts[i - 1];
    const [bx, bz] = pts[i];
    const [cx, cz] = pts[i + 1];
    const l1 = Math.hypot(bx - ax, bz - az);
    const l2 = Math.hypot(cx - bx, cz - bz);
    const d1 = Math.min(cut, l1 * 0.45);
    const d2 = Math.min(cut, l2 * 0.45);
    const p0 = [bx + ((ax - bx) * d1) / l1, bz + ((az - bz) * d1) / l1];
    const p2 = [bx + ((cx - bx) * d2) / l2, bz + ((cz - bz) * d2) / l2];
    // Quadratic Bezier with the corner as its control point
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      const u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * bx + t * t * p2[0], u * u * p0[1] + 2 * u * t * bz + t * t * p2[1]]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}
/** Removes points that lie within `tol` of the line through their neighbours (Douglas-Peucker). */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = 0;
    let mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = M.pointToSegmentDistance(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > tol) {
      keep[mi] = 1;
      stack.push([a, mi], [mi, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}
const headingOf = (dx, dz) => Math.atan2(-dx, -dz);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Width (m) of the road nearest (x, z) (core streets and chunk roads). */
const ROAD_LINES = [...osm.roads.map((r) => [r.width, r.points]), ...index.map((r) => [r[1], r[2]])];
function roadWidthAt(x, z) {
  let best = Infinity;
  let w = 6;
  for (const [width, pts] of ROAD_LINES) {
    for (let i = 1; i < pts.length; i++) {
      const d = M.pointToSegmentDistance(x, z, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
      if (d < best) {
        best = d;
        w = width;
      }
    }
  }
  return w;
}

/**
 * The polyline moved sideways off the road centreline (`side` +1 = left of the direction of
 * travel, -1 = right) by half the road's width plus `extra` m, mitred at the corners like
 * RoadBuilder's kerbs. With extra = 0.22 + 1.0 it runs down the middle of the kostka footway that
 * RoadBuilder lays along ul. Beskidzka, Wyszyńskiego and Plażowa (registerRaisedStrip).
 */
function offsetPath(pts, side, extra) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    const u1 = i > 0 ? [pts[i][0] - a[0], pts[i][1] - a[1]] : [b[0] - pts[i][0], b[1] - pts[i][1]];
    const u2 = i < n - 1 ? [b[0] - pts[i][0], b[1] - pts[i][1]] : u1;
    const l1 = Math.hypot(u1[0], u1[1]) || 1;
    const l2 = Math.hypot(u2[0], u2[1]) || 1;
    // Left of the direction of travel (x east, z south): (uz, -ux)
    const n1 = [u1[1] / l1, -u1[0] / l1];
    const n2 = [u2[1] / l2, -u2[0] / l2];
    let mx = n1[0] + n2[0];
    let mz = n1[1] + n2[1];
    const ml = Math.hypot(mx, mz) || 1;
    mx /= ml;
    mz /= ml;
    const scale = Math.min(2, 1 / Math.max(0.3, mx * n1[0] + mz * n1[1]));
    // Width from the middle of the segment ahead (a corner sits on both roads)
    const q = i < n - 1 ? [(pts[i][0] + b[0]) / 2, (pts[i][1] + b[1]) / 2] : [(pts[i][0] + a[0]) / 2, (pts[i][1] + a[1]) / 2];
    const off = (roadWidthAt(q[0], q[1]) / 2 + extra) * side * scale;
    out.push([pts[i][0] + mx * off, pts[i][1] + mz * off]);
  }
  return out;
}

/**
 * A start where stopping is natural: the gate stands `off` m to the right of the road's edge (the
 * verge, the forecourt, the lay-by side), `back` m before the route's own first point, and the
 * route pulls out from it onto the carriageway over `merge` m. NPC traffic keeps driving past.
 */
function verge(path, off, back, merge) {
  const [x0, z0] = path[0];
  let i = 1;
  while (i < path.length - 1 && Math.hypot(path[i][0] - x0, path[i][1] - z0) < 4) i++;
  const ux = (path[i][0] - x0) / Math.hypot(path[i][0] - x0, path[i][1] - z0);
  const uz = (path[i][1] - z0) / Math.hypot(path[i][0] - x0, path[i][1] - z0);
  // Right of the direction of travel: (-uz, ux)
  const side = roadWidthAt(x0, z0) / 2 + off;
  const g = [x0 - ux * back - uz * side, z0 - uz * back + ux * side];
  // Pull-out: along the verge, then a smooth diagonal onto the lane, joining at `merge` m
  const out = [g];
  for (let k = 1; k <= 6; k++) {
    const t = k / 6;
    const e = t * t * (3 - 2 * t);
    const along = -back + (back + merge) * t;
    out.push([x0 + ux * along - uz * side * (1 - e), z0 + uz * along + ux * side * (1 - e)]);
  }
  // The rest of the road path past the merge point
  let s = 0;
  for (let k = 1; k < path.length; k++) {
    s += Math.hypot(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]);
    if (s > merge + 2) out.push(path[k]);
  }
  return out;
}

/** True when segments p1-p2 and q1-q2 cross. */
function segmentsCross(p1, p2, q1, q2) {
  const o = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return o(p1, p2, q1) !== o(p1, p2, q2) && o(q1, q2, p1) !== o(q1, q2, p2);
}
/** Where a route crosses a railway (every in-game railway is in osmZarzecze.json): [x, z]s. */
function railwayCrossings(pts) {
  const hits = [];
  for (const rail of osm.railways) {
    for (let j = 1; j < rail.points.length; j++) {
      for (let i = 1; i < pts.length; i++) {
        if (segmentsCross(pts[i - 1], pts[i], rail.points[j - 1], rail.points[j])) hits.push([Math.round(pts[i][0]), Math.round(pts[i][1])]);
      }
    }
  }
  return hits;
}

/**
 * Passages through roundabouts along resampled points: where the route enters and leaves each
 * ring, its heading change and how far round it goes (degrees anticlockwise). Throws when a route
 * goes round a ring the wrong way.
 */
function roundabouts(samples) {
  const out = [];
  for (const ring of RINGS) {
    const inside = samples.map(([x, z]) => Math.hypot(x - ring.cx, z - ring.cz) < ring.r + 4);
    for (let i = 0; i < samples.length; i++) {
      if (!inside[i]) continue;
      let j = i;
      while (j + 1 < samples.length && inside[j + 1]) j++;
      const a = Math.max(0, i - 2);
      const b = Math.min(samples.length - 1, j + 2);
      const hIn = headingOf(samples[i][0] - samples[a][0], samples[i][1] - samples[a][1]);
      const hOut = headingOf(samples[b][0] - samples[j][0], samples[b][1] - samples[j][1]);
      // Angle round the centre, anticlockwise seen from above (north up)
      let travel = 0;
      for (let k = i + 1; k <= j; k++) {
        const p = Math.atan2(-(samples[k - 1][1] - ring.cz), samples[k - 1][0] - ring.cx);
        const q = Math.atan2(-(samples[k][1] - ring.cz), samples[k][0] - ring.cx);
        travel += wrap(q - p);
      }
      if (travel < -0.05) throw new Error(`route goes clockwise round ${ring.name} at s=${samples[i][2]}`);
      // The island the boards stand on (RoundaboutBuilder: ring radius less half the widened
      // carriageway, 9.5 → 10.5 m, and the 0.35 m kerb)
      out.push({ s0: samples[i][2], s1: samples[j][2], angle: wrap(hOut - hIn), travel, cx: ring.cx, cz: ring.cz, island: ring.r - 5.25 - 0.35, name: ring.name });
      i = j;
    }
  }
  return out.sort((p, q) => p.s0 - q.s0);
}

/** Surface height under the route for the mover (the shared height queries). */
function surfaceY(mover, x, z) {
  if (mover === 'boat') return M.getWaterFloorY(x, z, 0);
  if (M.isOnHalnyPier(x, z)) return M.getPierDeckHeight(x);
  return M.getRoadSurfaceHeight(x, z) + M.getRaisedSurfaceLift(x, z);
}

/**
 * Turns along the route: where the heading changes by more than ~28 degrees over 50 m.
 * Returns [{ s, angle }] (angle in radians, + = left, as heading grows towards the west).
 */
function findTurns(samples) {
  const STEP = samples[1][2] - samples[0][2];
  const W = Math.round(25 / STEP);
  const head = samples.map((p, i) => {
    const q = samples[Math.min(samples.length - 1, i + 1)];
    const o = samples[Math.max(0, i - 1)];
    return headingOf(q[0] - o[0], q[1] - o[1]);
  });
  const change = samples.map((_, i) => wrap(head[Math.min(samples.length - 1, i + W)] - head[Math.max(0, i - W)]));
  const turns = [];
  let i = 0;
  while (i < samples.length) {
    if (Math.abs(change[i]) < (28 * Math.PI) / 180) {
      i++;
      continue;
    }
    // One bend: the run of samples over the threshold with the same sign; the apex is its peak
    const sign = Math.sign(change[i]);
    let j = i;
    let peak = i;
    while (j < samples.length && Math.sign(change[j]) === sign && Math.abs(change[j]) >= (20 * Math.PI) / 180) {
      if (Math.abs(change[j]) > Math.abs(change[peak])) peak = j;
      j++;
    }
    // Total heading change through the bend (a hairpin is longer than the 50 m window)
    const a = Math.max(0, i - W);
    const b = Math.min(samples.length - 1, j + W - 1);
    const angle = wrap(head[b] - head[a]) || change[peak];
    // Apex: the centre of the bend, weighted by how sharply each sample turns
    let wsum = 0;
    let ssum = 0;
    for (let k = Math.max(1, a); k < Math.min(samples.length - 1, b + 1); k++) {
      const turn = Math.abs(wrap(head[k + 1] - head[k - 1]));
      wsum += turn;
      ssum += turn * samples[k][2];
    }
    const s = wsum > 0 ? ssum / wsum : samples[peak][2];
    // Very near the start or the finish a bend is not worth announcing
    if (Math.abs(angle) >= (22 * Math.PI) / 180 && s > 15 && s < samples[samples.length - 1][2] - 10) turns.push({ s: Math.round(s), a: Math.round((angle * 180) / Math.PI) });
    i = j;
  }
  return turns;
}

// ---------------------------------------------------------------- speed model
/**
 * Clean time over the route for the mover, from its physics (src/vehicle/*Physics.ts): top speed
 * on the flat, the bikes' climb factor (BikePhysics: top speed / (1 + 7 * grade)) and roll-out
 * downhill, a cornering limit from the turn radius, and acceleration / braking between them.
 */
const MODEL = {
  car: { vmax: 150 / 3.6, alat: 7.5, acc: 6.5, brake: 9 },
  roadbike: { vmax: 9.45, alat: 4.5, acc: 2.2, brake: 6, bike: true },
  mtb: { vmax: 6.95, alat: 4.5, acc: 2.0, brake: 6, bike: true },
  foot: { vmax: 5.6, alat: 9, acc: 2.4, brake: 6 },
  boat: { vmax: 17.5, alat: 2.2, acc: 2.0, brake: 3 },
};
const CLIMB_K = 7;
const DOWNHILL_K = 6;
function modelTime(mover, pts) {
  const m = MODEL[mover];
  const S = resample(pts, 4);
  const n = S.length;
  const y = S.map(([x, z]) => surfaceY(mover, x, z));
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let lim = m.vmax;
    if (m.bike) {
      const a = Math.max(0, i - 3);
      const b = Math.min(n - 1, i + 3);
      const grade = (y[b] - y[a]) / Math.max(1, S[b][2] - S[a][2]);
      lim = grade > 0 ? m.vmax / (1 + CLIMB_K * grade) : m.vmax * Math.min(1.75, 1 - DOWNHILL_K * grade);
    }
    // Radius from three points 12 m apart
    const a = Math.max(0, i - 3);
    const b = Math.min(n - 1, i + 3);
    const h1 = headingOf(S[i][0] - S[a][0], S[i][1] - S[a][1]);
    const h2 = headingOf(S[b][0] - S[i][0], S[b][1] - S[i][1]);
    const dh = Math.abs(wrap(h2 - h1));
    const arc = (S[b][2] - S[a][2]) || 1;
    if (dh > 0.01) lim = Math.min(lim, Math.sqrt(m.alat * (arc / dh)));
    v[i] = lim;
  }
  v[0] = 0;
  for (let i = 1; i < n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] ** 2 + 2 * m.acc * (S[i][2] - S[i - 1][2])));
  for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * m.brake * (S[i + 1][2] - S[i][2])));
  let t = 0;
  for (let i = 1; i < n; i++) t += (S[i][2] - S[i - 1][2]) / Math.max(0.5, (v[i] + v[i - 1]) / 2);
  return t;
}

// ---------------------------------------------------------------- the runs
const P = (id) => {
  const fix = M.LANDMARK_POSITION_FIX[id];
  if (!fix) throw new Error(`no landmark ${id}`);
  return fix;
};

/** Slice of the Przegibek corridor route from arc length `fromS` to its end (the pass). */
function przegibekFrom(fromS) {
  const R = M.PRZEGIBEK_ROUTE;
  const out = [];
  let s = 0;
  for (let i = 0; i < R.length; i++) {
    if (i) s += Math.hypot(R[i][0] - R[i - 1][0], R[i][1] - R[i - 1][1]);
    if (s >= fromS) {
      if (!out.length && i > 0) {
        const l = Math.hypot(R[i][0] - R[i - 1][0], R[i][1] - R[i - 1][1]);
        const t = 1 - (s - fromS) / l;
        out.push([R[i - 1][0] + (R[i][0] - R[i - 1][0]) * t, R[i - 1][1] + (R[i][1] - R[i - 1][1]) * t]);
      }
      out.push(R[i]);
    }
  }
  return out;
}

/** Checkpoint spacing (m) and radius (m) per mover. */
const CP = {
  car: { gap: 260, r: 16 },
  roadbike: { gap: 200, r: 12 },
  mtb: { gap: 120, r: 8 }, // narrow trails, switchbacks: a tighter gate
  foot: { gap: 110, r: 8 },
  boat: { gap: 320, r: 40 },
};

/** The boat course: start off the Halny pier, the marks in order, the finish in the Soła mouth. */
const BOAT_MARKS = [
  [660, -170],
  [650, -40],
  [545, 130],
  [700, 300],
  [545, 470],
  [690, 640],
  [450, 860],
  [330, 1090],
  [500, 1340],
  [1190, 1395],
  [1282, 1505],
];

const RUNS = [
  {
    // Car (id kept: it is the save key): from Żywiec across the Soła and back to the lake, all of
    // it south of the railway (no level crossing on the way). From the verge of ul. Aleja Wolności
    // half round Rondo im. Tadeusza Jänicha, west over the Soła bridge, the first exit of Rondo
    // im. Michała Caputy (its south side is cut by the edge of the map, so the route never goes
    // round it), north up ul. Wesoła, left along ul. Jana Pawła II, right up ul. Przelotowa, right
    // onto ul. Stojałowskiego, left down the bends of ul. Zjazdowa, ul. Kościuszki, and left up
    // Dworcowa to the stop at Pietrzykowice Żywieckie.
    id: 'zywiec',
    mover: 'car',
    path: () => verge(roadPath([[1334, 3065], [1200, 2953], [700, 3080], [440, 2960], [200, 2549], [-13, 2255], [-74, 1881], [-65, 1715], [-186, 1350], [-229, 1126]]), 2.5, 0, 26),
  },
  {
    // Road bike: the last 2.4 km of the Przegibek road, the hairpins up to the pass
    id: 'przegibek',
    mover: 'roadbike',
    path: () => przegibekFrom(9775),
  },
  // MTB: the downhill trails from Przełęcz Przegibek (scripts/build-mtb-trails.mjs writes them):
  // each run is its trail, from the start arch to the road
  ...JSON.parse(readFileSync(join(world, 'mtbTrails.json'), 'utf8')).trails.map((t) => ({ id: t.id, mover: 'mtb', path: () => t.points })),
  {
    // On foot: the dance hall to the end of the Halny pier, on the kostka footway of
    // ul. Wyszyńskiego and ul. Plażowa (the left one all the way: the inside of every bend, no
    // road to cross), starting on the footway in front of the hall
    id: 'pomost',
    mover: 'foot',
    path: () => {
      const pier = M.HALNY_PIER;
      const roads = offsetPath(roadPath([[78, -12], [410, -111]]), 1, 0.22 + 1.0);
      // The clubhouse stands over the root of the pier (its collider spans x 420.5..431.5,
      // z -130.7..-116.9, see __vv.colliders(426, -124)): round its lake-side corner on the sand
      // and step onto the deck just past it
      return [...roads, [434, -114.5], [436.5, -120], [438.5, pier.z], [pier.xEnd - 4, pier.z]];
    },
  },
  {
    // Boat (id kept: it is the save key): a course down the western shore from the Halny pier to
    // the mouth of the Soła, round the marks the lake has: out round the headland south of the
    // marina, a slalom in and out along the shore, into the south-west bay, round the point at its
    // far end, then east across the bay to the delta and in between its two spits
    id: 'zapora',
    mover: 'boat',
    path: () => {
      const marks = BOAT_MARKS;
      let path = [marks[0]];
      for (let i = 1; i < marks.length; i++) path = path.concat(waterPath(marks[i - 1], marks[i]).slice(1));
      path = dedupe(path);
      // Round the corners of the pulled path and check it is still open water all the way
      const rounded = round(path, 60);
      const S = resample(rounded, 5);
      const bad = S.filter(([x, z]) => !wet(x, z, 20)); if (bad.length) throw new Error('water route touches the shore ' + JSON.stringify(bad.map(([x, z, s]) => [Math.round(x), Math.round(z), Math.round(s), Math.round(M.signedLakeDistance(x, z))]).slice(0, 12)));
      return rounded;
    },
  },
];

/**
 * Clean times the debug autopilot drove on each route (dry, midday), with the route revision they
 * were driven on; a changed route falls back to the model until it is driven again:
 *   npm run shot -- --state --eval @artifacts/round-4/scripts/drive-runs.js
 */
const MEASURED = {
  zywiec: { rev: '894acb4b6c', seconds: 123.7 },
  przegibek: { rev: 'b63aab0b7d', seconds: 401.4 },
  pomost: { rev: '713e8efe6e', seconds: 122.9 },
  zapora: { rev: '5e3b11cf43', seconds: 171.3 },
  listonosz: { rev: '204ba2ecb2', seconds: 160 },
  szus: { rev: 'd469fc1877', seconds: 117.5 },
  agrafki: { rev: 'f90fd2b293', seconds: 177.1 },
  maslo: { rev: '1986b76c47', seconds: 185.3 },
};
const roundPts = (pts) => pts.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]);
const routeRev = (pts) => createHash('sha1').update(JSON.stringify(roundPts(pts))).digest('hex').slice(0, 10);

const out = {};
for (const def of RUNS) {
  let pts = dedupe(def.path());
  if (def.mover !== 'boat') pts = simplify(pts, 0.4);
  else pts = simplify(pts, 1.5);
  const total = len(pts);
  const samples = resample(pts, 5);
  // No route crosses a railway at grade: a closed crossing would cost more than a medal step
  const rails = railwayCrossings(pts);
  if (rails.length) throw new Error(`${def.id}: route crosses the railway at ${JSON.stringify(rails)}`);
  // Roundabouts are one turn each (entry to exit, with how far round it goes); the bends of the
  // ring itself and of its arms are not announced separately
  const rbs = def.mover === 'boat' ? [] : roundabouts(samples);
  const turns = findTurns(samples).filter((t) => !rbs.some((b) => t.s > b.s0 - 25 && t.s < b.s1 + 25));
  for (const b of rbs) {
    turns.push({ s: Math.round(b.s0), a: Math.round((b.angle * 180) / Math.PI), rb: [Math.round((b.travel * 180) / Math.PI), Math.round(b.cx * 10) / 10, Math.round(b.cz * 10) / 10, Math.round(b.island * 10) / 10] });
  }
  turns.sort((p, q) => p.s - q.s);
  // Checkpoints: just past every bend (taking it counts; past the exit of a roundabout), then
  // filled in so no gap is wider than the mover's spacing; the last is the finish
  const { gap, r } = CP[def.mover];
  const marks = turns.map((t) => Math.min(total, (t.rb ? rbs.find((b) => Math.round(b.s0) === t.s).s1 : t.s) + 15));
  marks.push(total);
  const cps = [];
  let last = 0;
  for (const s of marks.sort((a, b) => a - b)) {
    if (s - last < 40 && s !== total) continue;
    const parts = Math.ceil((s - last) / gap);
    for (let k = 1; k <= parts; k++) cps.push(Math.round(last + ((s - last) * k) / parts));
    last = s;
  }
  // A checkpoint gate does not stand on a bridge (its posts would hang beside the railings) or
  // in a roundabout (they would stand on the island): it moves on to the first place past it
  const at = (s) => samples[Math.min(samples.length - 1, Math.round(s / 5))];
  const blockedAt = (s) => {
    const [x, z] = at(s);
    return M.getBridgeDeckHeight(x, z) !== null || RINGS.some((g) => Math.hypot(x - g.cx, z - g.cz) < g.r + 16);
  };
  for (let i = 0; i < cps.length - 1; i++) {
    let s = cps[i];
    while (blockedAt(s) && s < total - 10) s += 5;
    cps[i] = Math.min(s, Math.max(cps[i], (cps[i + 1] ?? total) - 10));
  }
  // Mover surface check along the whole route
  for (const [x, z] of samples) {
    const wetHere = M.isPointInLake(x, z);
    if (def.mover === 'boat' ? !wetHere : wetHere && !M.isOnHalnyPier(x, z) && M.getBridgeDeckHeight(x, z) === null) {
      throw new Error(`${def.id}: route leaves its surface at ${x.toFixed(0)},${z.toFixed(0)}`);
    }
  }
  const clean = modelTime(def.mover, pts);
  // The reference: the time the debug autopilot drove (real controls and physics, a clean line),
  // where it has driven this route; the model's otherwise. Gold is a clean run (+5 %), silver
  // +22 %, bronze +50 %, which a first run with a missed braking point or a bump, or a wet road,
  // still makes.
  //
  // One set of medal times holds in every weather (a best time is one record, whatever the sky
  // did), so the targets have to be within reach in the worst of it: where the autopilot also
  // drove the route in a storm (wet grip), gold is at least that clean wet time +2 %, and silver
  // and bronze keep the same steps above it.
  const measured = MEASURED[def.id];
  const fresh = measured && measured.rev === routeRev(pts);
  const ref = fresh ? measured.seconds : clean;
  const wetRef = fresh && measured.storm ? (measured.storm * 1.02) / 1.05 : 0;
  const medals = [Math.ceil(Math.max(ref, wetRef) * 1.05), Math.ceil(Math.max(ref, wetRef) * 1.22), Math.ceil(Math.max(ref, wetRef) * 1.5)];
  const rounded = roundPts(pts);
  const rev = routeRev(pts);
  const ys = samples.map(([x, z]) => surfaceY(def.mover, x, z));
  const climb = ys.reduce((c, yv, i) => (i && yv > ys[i - 1] ? c + yv - ys[i - 1] : c), 0);
  out[def.id] = { rev, length: Math.round(total), climb: Math.round(climb), model: Math.round(clean), measured: measured?.seconds ?? null, medals, cpRadius: r, checkpoints: cps, turns, points: rounded };
  console.log(`${def.id.padEnd(10)} ${def.mover.padEnd(8)} ${(total / 1000).toFixed(2)} km  +${Math.round(climb)} m  ${rounded.length} pts  ${turns.length} turns  ${cps.length} cps  model ${clean.toFixed(0)} s  driven ${measured?.seconds ?? '-'} s  medals ${medals.join('/')}  rev ${rev}`);
}
// RUNS_OUT=<file> writes elsewhere (trying a route out without touching the game's copy)
writeFileSync(process.env.RUNS_OUT ?? join(world, 'runRoutes.json'), JSON.stringify(out));
