// What scripts/check-shore.mjs measures: the wał of Zarzecze and the roads by its shore, on the
// surfaces the game draws.
import { getTerrainHeight, getTerrainMeshHeight, getBridgeDeckHeight, getWaterFloorY, isPointInLake, LOWER_LAKE_LEVEL } from '../src/world/mapData';
import { EMBANKMENT, EMBANKMENT_SAMPLES as S, embankmentProfile } from '../src/world/zarzeczeEmbankment';
import { coreRoadNetwork, basinRoadNetwork } from '../src/world/roadNetwork';

const CELL = 5;
/** The terrain as the high tiles draw it: 5 m vertices, planar triangles. */
function drawnTerrain(x: number, z: number): number {
  const ix = Math.floor(x / CELL);
  const iz = Math.floor(z / CELL);
  const fx = x / CELL - ix;
  const fz = z / CELL - iz;
  const h = (i: number, k: number) => getTerrainMeshHeight(i * CELL, k * CELL);
  if (fx + fz <= 1) return h(ix, iz) + (h(ix + 1, iz) - h(ix, iz)) * fx + (h(ix, iz + 1) - h(ix, iz)) * fz;
  return h(ix + 1, iz + 1) + (h(ix, iz + 1) - h(ix + 1, iz + 1)) * (1 - fx) + (h(ix + 1, iz) - h(ix + 1, iz + 1)) * (1 - fz);
}

export interface ShoreReport {
  /** Per part of the wał: share (%) of samples the terrain covers, and by how much at most (m). */
  wal: Record<'path' | 'crest' | 'slabs' | 'grass', { samples: number; coveredPct: number; worst: number; at: [number, number] | null }>;
  pathGrade: { worstPct: number; at: [number, number] | null };
  roads: Array<{ name: string; gradePct: number; gradeAt: [number, number]; crossPct: number; crossAt: [number, number] }>;
}

export function shoreReport(): ShoreReport {
  const part = () => ({ samples: 0, covered: 0, worst: 0, at: null as [number, number] | null });
  const parts = { path: part(), crest: part(), slabs: part(), grass: part() };
  const ends = Math.ceil(EMBANKMENT.taper / S.step);
  const pathGrade = { worstPct: 0, at: null as [number, number] | null };
  for (let i = ends; i < S.count - ends; i++) {
    // The last half cell before each toe is left out: the 5 m terrain cannot follow that corner
    for (let o = -(S.toeLand[i] - CELL / 2); o <= S.toeWater[i] - CELL / 2; o += 0.5) {
      const x = S.x[i] + S.nx[i] * o;
      const z = S.z[i] + S.nz[i] * o;
      const a = Math.abs(o);
      const p = a <= EMBANKMENT.pathHalf ? parts.path : a <= EMBANKMENT.halfCrest ? parts.crest : o > 0 ? parts.slabs : parts.grass;
      const y = embankmentProfile(S.crestY[i], o) + (a <= EMBANKMENT.pathHalf ? EMBANKMENT.pathLift : 0);
      const over = drawnTerrain(x, z) - y;
      p.samples++;
      if (over > 0) p.covered++;
      if (over > p.worst) {
        p.worst = over;
        p.at = [Math.round(x), Math.round(z)];
      }
    }
    const g = (Math.abs(S.crestY[i + 1] - S.crestY[i]) / S.step) * 100;
    if (g > pathGrade.worstPct) {
      pathGrade.worstPct = g;
      pathGrade.at = [Math.round(S.x[i]), Math.round(S.z[i])];
    }
  }

  const byLake = (x: number, z: number) => {
    for (const r of [0, 30, 60, 100, 150]) {
      for (let a = 0; a < 12; a++) if (isPointInLake(x + Math.cos((a * Math.PI) / 6) * r, z + Math.sin((a * Math.PI) / 6) * r)) return true;
    }
    return false;
  };
  const roads: ShoreReport['roads'] = [];
  for (const net of [coreRoadNetwork(), basinRoadNetwork()]) {
    net.layout.centrelines.forEach((line, pi) => {
      const road = net.roads[pi];
      const row = { name: road.name ?? '', gradePct: 0, gradeAt: [0, 0] as [number, number], crossPct: 0, crossAt: [0, 0] as [number, number] };
      let seen = false;
      for (let i = 0; i < line.length - 1; i++) {
        const [x1, z1] = line[i];
        const L = Math.hypot(line[i + 1][0] - x1, line[i + 1][1] - z1);
        if (L < 0.5) continue;
        const ux = (line[i + 1][0] - x1) / L;
        const uz = (line[i + 1][1] - z1) / L;
        for (let s = 0; s < L; s += 2) {
          const x = x1 + ux * s;
          const z = z1 + uz * s;
          if (Math.abs(x) > 1300 || Math.abs(z) > 1400 || getBridgeDeckHeight(x, z) !== null || !byLake(x, z)) continue;
          seen = true;
          const grade = (Math.abs(getTerrainHeight(x + ux * 2.5, z + uz * 2.5) - getTerrainHeight(x - ux * 2.5, z - uz * 2.5)) / 5) * 100;
          const w = road.width * 0.45;
          const cross = (Math.abs(getTerrainHeight(x - uz * w, z + ux * w) - getTerrainHeight(x + uz * w, z - ux * w)) / (2 * w)) * 100;
          if (grade > row.gradePct) [row.gradePct, row.gradeAt] = [grade, [Math.round(x), Math.round(z)]];
          if (cross > row.crossPct) [row.crossPct, row.crossAt] = [cross, [Math.round(x), Math.round(z)]];
        }
      }
      if (seen) roads.push(row);
    });
  }
  const out = (p: ReturnType<typeof part>) => ({ samples: p.samples, coveredPct: (p.covered / Math.max(1, p.samples)) * 100, worst: p.worst, at: p.at });
  return { wal: { path: out(parts.path), crest: out(parts.crest), slabs: out(parts.slabs), grass: out(parts.grass) }, pathGrade, roads };
}

// Sample the drawn bed separately from the surface a mover stands on.
// The Beskidzka deck must stay dry above the continuous water underneath.
export function checkSola(): void {
  const level = LOWER_LAKE_LEVEL - 0.35;
  const submerged = (x: number, z: number) => {
    if (getWaterFloorY(x, z, 0.35) !== level || drawnTerrain(x, z) >= level) {
      throw new Error(`Dry break in the Soła at ${x},${z}`);
    }
  };
  for (let z = -3168; z >= -3230; z--) submerged(2300, z);
  for (let x = 2180; x <= 2420; x += 5) submerged(x, -5200);
  for (let i = 0; i <= 20; i++) {
    const x = 2236 + (i - 10) * 2;
    const z = -5306 + (i - 10) * 4;
    submerged(x, z);
    if (i === 10 && ((getBridgeDeckHeight(x, z) ?? -Infinity) <= level || isPointInLake(x, z))) {
      throw new Error('Missing or flooded Beskidzka bridge deck');
    }
  }
}
