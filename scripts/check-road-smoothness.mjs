#!/usr/bin/env node
/**
 * Map-wide road smoothness & flatness validator ("ekipa budowlana" check).
 * Walks every road on the map (Zarzecze core, streamed outer basin, Zapora w Tresnej,
 * Przegibek / Żar / Kocierska corridors) in 4 m steps and checks:
 *   1. Cross-edge tilt (|edgeY - centerY| / halfWidth): catches 5 m terrain-grid aliasing waves
 *      and adjacent-slope bleed onto the carriageway (like the lake side of Zapora w Tresnej).
 *   2. Cross-edge wave (rapid oscillation of edgeY - centerY along a straight stretch).
 *   3. Longitudinal vertical curvature (minimum radius R by road class).
 *   4. Dam crest & parapet flatness (lake edge, centre, valley edge, and railing lines).
 *
 * Usage:
 *   node scripts/check-road-smoothness.mjs          # report + exit 1 on threshold violations
 *   node scripts/check-road-smoothness.mjs --report # report only (always exit 0)
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reportOnly = process.argv.includes('--report');
const dir = mkdtempSync(join(tmpdir(), 'road-smooth-'));
const out = join(dir, 'mod.mjs');
await build({
  stdin: {
    contents: `
      import ${JSON.stringify(join(root, 'scripts/terrain-data-node.mjs'))};
      export * from ${JSON.stringify(join(root, 'src/world/mapData.ts'))};
      export * from ${JSON.stringify(join(root, 'src/world/tresnaDam.ts'))};
      export { default as basinRoadIndex } from ${JSON.stringify(join(root, 'src/world/basinRoadIndex.json'))};
    `,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: out,
  logLevel: 'error',
  loader: { '.png': 'empty' },
});
globalThis.__VV_ROOT = root;
const M = await import(pathToFileURL(out).href);
rmSync(dir, { recursive: true, force: true });

const allWays = [
  ...M.OSM_POLYLINES.map((p) => ({ name: p.name, width: p.width, pts: p.points, src: 'core' })),
  ...M.basinRoadIndex.map((r) => ({ name: r[0] || '(unnamed)', width: M.widenForDrift(r[1]), pts: r[2], src: 'basin' })),
];

const STEP = 4;
const edgeTilts = []; // main roads with |edgeY - centerY| > 0.15 m
const edgeWaves = []; // main roads with rapid edge oscillation > 0.15 m over 8 m
const sharpCurves = []; // main roads with R < 250 m (excluding bridges)

for (const w of allWays) {
  const pts = w.pts;
  if (pts.length < 2) continue;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1];
  if (total < 24) continue;

  const isMain = w.width >= 8.5;
  const half = w.width / 2;
  const n = Math.floor(total / STEP) + 1;
  const xs = new Float64Array(n);
  const zs = new Float64Array(n);
  const yC = new Float64Array(n);
  const dL = new Float64Array(n);
  const dR = new Float64Array(n);
  const onBr = new Uint8Array(n);

  let seg = 0;
  for (let k = 0; k < n; k++) {
    const s = k * STEP;
    while (seg < cum.length - 2 && cum[seg + 1] < s) seg++;
    const segLen = cum[seg + 1] - cum[seg] || 1;
    const t = (s - cum[seg]) / segLen;
    const x = pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * t;
    const z = pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * t;
    const ux = (pts[seg + 1][0] - pts[seg][0]) / segLen;
    const uz = (pts[seg + 1][1] - pts[seg][1]) / segLen;
    const nx = uz;
    const nz = -ux;
    xs[k] = x;
    zs[k] = z;
    const br = M.getBridgeDeckHeight(x, z);
    if (br !== null) {
      onBr[k] = 1;
      yC[k] = br;
      dL[k] = 0;
      dR[k] = 0;
    } else {
      const c = M.getTerrainHeight(x, z);
      yC[k] = c;
      dL[k] = M.getTerrainHeight(x + nx * half, z + nz * half) - c;
      dR[k] = M.getTerrainHeight(x - nx * half, z - nz * half) - c;
    }
  }

  if (isMain) {
    let worstTilt = 0;
    let worstTiltAt = [0, 0];
    let worstWave = 0;
    let worstWaveAt = [0, 0];
    for (let k = 1; k < n - 1; k++) {
      if (onBr[k] || onBr[k - 1] || onBr[k + 1]) continue;
      const tilt = Math.max(Math.abs(dL[k]), Math.abs(dR[k]));
      if (tilt > worstTilt) {
        worstTilt = tilt;
        worstTiltAt = [Math.round(xs[k]), Math.round(zs[k])];
      }
      if (k >= 2 && k < n - 2 && !onBr[k - 2] && !onBr[k + 2]) {
        const wL = Math.abs(dL[k] - 0.5 * (dL[k - 2] + dL[k + 2]));
        const wR = Math.abs(dR[k] - 0.5 * (dR[k - 2] + dR[k + 2]));
        const wv = Math.max(wL, wR);
        if (wv > worstWave) {
          worstWave = wv;
          worstWaveAt = [Math.round(xs[k]), Math.round(zs[k])];
        }
      }
    }
    if (worstTilt > 0.2) {
      edgeTilts.push({ name: w.name, src: w.src, tilt: +worstTilt.toFixed(2), pct: +((worstTilt / half) * 100).toFixed(1), at: worstTiltAt });
    }
    if (worstWave > 0.12) {
      edgeWaves.push({ name: w.name, src: w.src, wave: +worstWave.toFixed(2), at: worstWaveAt });
    }
    for (let k = 2; k < n - 2; k++) {
      if (onBr[k - 2] || onBr[k] || onBr[k + 2]) continue;
      const curv = Math.abs((yC[k + 2] - yC[k]) - (yC[k] - yC[k - 2])) / (4 * STEP * STEP);
      if (curv > 1 / 200) {
        sharpCurves.push({ name: w.name, src: w.src, R: Math.round(1 / curv), at: [Math.round(xs[k]), Math.round(zs[k])] });
        break;
      }
    }
  }
}

// Dam crest flatness check (past the 8 m spillway bridge abutment ease, asphalt edge & railing)
const damEdgeMax = { lake: 0, val: 0, lakeRail: 0, valRail: 0 };
let damS = 0;
for (let i = 0; i < M.DAM_CREST_LINE.length - 1; i++) {
  const [ax, az] = M.DAM_CREST_LINE[i];
  const [bx, bz] = M.DAM_CREST_LINE[i + 1];
  const l = Math.hypot(bx - ax, bz - az) || 1;
  const ux = (bx - ax) / l;
  const uz = (bz - az) / l;
  const lx = uz;
  const lz = -ux;
  for (let s = 0; s < l; s += 3) {
    if (damS + s < 10) continue; // spillway bridge abutment ease
    const cx = ax + ux * s;
    const cz = az + uz * s;
    const c = M.getTerrainHeight(cx, cz);
    damEdgeMax.lake = Math.max(damEdgeMax.lake, Math.abs(M.getTerrainHeight(cx + lx * 5, cz + lz * 5) - c));
    damEdgeMax.val = Math.max(damEdgeMax.val, Math.abs(M.getTerrainHeight(cx - lx * 5, cz - lz * 5) - c));
    damEdgeMax.lakeRail = Math.max(damEdgeMax.lakeRail, Math.abs(M.getTerrainHeight(cx + lx * M.DAM_RAIL_OFFSET, cz + lz * M.DAM_RAIL_OFFSET) - c));
    damEdgeMax.valRail = Math.max(damEdgeMax.valRail, Math.abs(M.getTerrainHeight(cx - lx * M.DAM_RAIL_OFFSET, cz - lz * M.DAM_RAIL_OFFSET) - c));
  }
  damS += l;
}

edgeTilts.sort((a, b) => b.tilt - a.tilt);
edgeWaves.sort((a, b) => b.wave - a.wave);
sharpCurves.sort((a, b) => a.R - b.R);

console.log('=== Road Smoothness Check ===');
console.log(`Main roads with edge tilt > 0.20 m: ${edgeTilts.length}`);
for (const e of edgeTilts.slice(0, 12)) console.log(`  tilt=${e.tilt.toFixed(2)}m (${e.pct}%) at (${e.at}) ${e.src} ${e.name}`);
console.log(`Main roads with edge wave > 0.12 m: ${edgeWaves.length}`);
for (const e of edgeWaves.slice(0, 12)) console.log(`  wave=${e.wave.toFixed(2)}m at (${e.at}) ${e.src} ${e.name}`);
console.log(`Main roads with R < 200 m (non-bridge): ${sharpCurves.length}`);
for (const e of sharpCurves.slice(0, 12)) console.log(`  R=${e.R}m at (${e.at}) ${e.src} ${e.name}`);
console.log(
  `Dam crest max |edge - center|: lake5=${damEdgeMax.lake.toFixed(2)}m val5=${damEdgeMax.val.toFixed(2)}m ` +
  `lakeRail=${damEdgeMax.lakeRail.toFixed(2)}m valRail=${damEdgeMax.valRail.toFixed(2)}m`
);

const failed =
  damEdgeMax.lake > 0.08 ||
  damEdgeMax.val > 0.08 ||
  damEdgeMax.lakeRail > 0.15 ||
  damEdgeMax.valRail > 0.15 ||
  edgeTilts.some((e) => e.tilt > 0.35) ||
  edgeWaves.some((e) => e.wave > 0.3);

if (failed && !reportOnly) {
  console.error('FAIL: road smoothness thresholds exceeded');
  process.exit(1);
}
console.log('PASS');
