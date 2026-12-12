import { assetUrl } from '../assetUrl';
import type { PackedLattice } from './reliefLattice';
import type { BakedRoadGrading } from './roadGrading';
import { reportCrash } from '../crash/CrashDialog';

/**
 * The ground data every height query needs synchronously, kept out of the JS bundle: it lives in
 * public/terrain/ and this module awaits it at its top level, so the modules that read it
 * (elevation.ts first) run once it is in. index.html preloads the files, so they download in
 * parallel with the bundle. Node scripts that bundle mapData.ts fill it from disk first
 * (scripts/terrain-data-node.mjs).
 *
 *  - relief: the 25 m NMT lattice over every terrain tile (scripts/bake-relief.mjs)
 *  - core:   the 5 m NMT lattice over the Zarzecze core (scripts/bake-core-nmt.mjs)
 *  - dam:    the 5 m NMT grid around Zapora w Tresnej (scripts/bake-tresna-dam.mjs)
 *  - trees:  the core's LiDAR crowns [x, z, conifer, height, crown] (scripts/bake-lidar.mjs)
 *  - grading: every road's graded bed (scripts/bake-road-grading.mjs); optional, roadGrading.ts
 *    computes it at boot when it is missing or was baked for other roads
 * The horizon lattice is not here: DistantRelief.ts fetches it after boot.
 */
/** The dam's grid: a packed lattice; cells at `missing` have no NMT data. */
export type DamNmtFile = PackedLattice & { waterM: number; missing: number };

export interface TerrainData {
  relief: PackedLattice & { waterM: number };
  core: PackedLattice & { waterM: number };
  dam: DamNmtFile;
  trees: Array<[number, number, number, number, number]>;
  grading: BakedRoadGrading | null;
}

export const TERRAIN_FILES: Record<keyof TerrainData, string> = {
  relief: 'terrain/reliefElevation.json',
  core: 'terrain/coreNmt.json',
  dam: 'terrain/tresnaDamNmt.json',
  trees: 'terrain/zarzeczeTrees.json',
  grading: 'terrain/roadGrading.json',
};

/** Files the game can boot without (a fallback computes the same data). */
const OPTIONAL: ReadonlySet<keyof TerrainData> = new Set(['grading']);

let data: TerrainData | null = null;

export function setTerrainData(d: TerrainData): void {
  data = d;
}

/** Fetches every file in TERRAIN_FILES (once). */
export async function loadTerrainData(): Promise<void> {
  if (data) return;
  const keys = Object.keys(TERRAIN_FILES) as Array<keyof TerrainData>;
  const values = await Promise.all(
    keys.map(async (k) => {
      const res = await fetch(assetUrl(TERRAIN_FILES[k]));
      if (!res.ok && OPTIONAL.has(k)) return null;
      if (!res.ok) throw new Error(`${TERRAIN_FILES[k]}: HTTP ${res.status}`);
      return res.json();
    })
  );
  const d = {} as Record<keyof TerrainData, unknown>;
  keys.forEach((k, i) => (d[k] = values[i]));
  data = d as unknown as TerrainData;
}

export function terrainData(): TerrainData {
  if (!data) throw new Error('terrain data read before loadTerrainData() finished');
  return data;
}

// In the browser the bundle's evaluation waits here (the files were preloaded by index.html)
if (typeof window !== 'undefined') {
  try {
    await loadTerrainData();
  } catch (error) {
    reportCrash('boot', error);
    throw error;
  }
}
