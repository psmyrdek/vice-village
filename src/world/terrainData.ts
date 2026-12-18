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
 *  - expressway: the 5 m NMT along the S1, as residuals over the relief, and its flyovers' deck heights (scripts/bake-expressway-nmt.mjs)
 *  - trees:  the core's LiDAR crowns [x, z, conifer, height, crown] (scripts/bake-lidar.mjs)
 *  - grading: every road's graded bed (scripts/bake-road-grading.mjs); optional, roadGrading.ts
 *    computes it at boot when it is missing or was baked for other roads
 * The horizon lattice is not here: DistantRelief.ts fetches it after boot.
 */
/** The dam's grid: a packed lattice; cells at `missing` have no NMT data. */
export type DamNmtFile = PackedLattice & { waterM: number; missing: number };

/** Blocks of `block` x `block` cells stacked in one lattice; `at`: each one's column and row in block sizes. */
export type BlockLatticeFile = PackedLattice & { block: number; at: Array<[number, number]> };

/** The S1's ground, and the measured deck heights of its flyovers (bridge id: equally spaced along its line). */
export type ExpresswayFile = BlockLatticeFile & { decks: Record<string, number[]> };

export interface TerrainData {
  relief: PackedLattice & { waterM: number };
  core: PackedLattice & { waterM: number };
  dam: DamNmtFile;
  expressway: ExpresswayFile;
  trees: Array<[number, number, number, number, number]>;
  grading: BakedRoadGrading | null;
}

export const TERRAIN_FILES: Record<keyof TerrainData, string> = {
  relief: 'terrain/reliefElevation.json',
  core: 'terrain/coreNmt.json',
  dam: 'terrain/tresnaDamNmt.json',
  expressway: 'terrain/expresswayNmt.json',
  trees: 'terrain/zarzeczeTrees.json',
  grading: 'terrain/roadGrading.json',
};

/** Files the game can boot without (a fallback computes the same data). */
const OPTIONAL: ReadonlySet<keyof TerrainData> = new Set(['grading']);

let data: TerrainData | null = null;

export function setTerrainData(d: TerrainData): void {
  data = d;
}

/** Waits between attempts: a phone waking a tab or switching networks drops the first requests. */
const RETRY_DELAYS_MS = [600, 2000, 5000];

/** One file, retried on network errors and server errors (not on 404: that will not change). */
async function fetchTerrainFile(k: keyof TerrainData): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    try {
      const res = await fetch(assetUrl(TERRAIN_FILES[k]));
      status = res.status;
      if (res.ok) return await res.json();
      if (OPTIONAL.has(k)) return null;
      if (status < 500 || attempt >= RETRY_DELAYS_MS.length) throw new Error(`${TERRAIN_FILES[k]}: HTTP ${status}`);
    } catch (error) {
      // Safari: "Load failed", Chrome: "Failed to fetch", Firefox: "NetworkError…" (all TypeError)
      if (!(error instanceof TypeError) || attempt >= RETRY_DELAYS_MS.length) {
        if (OPTIONAL.has(k)) return null;
        throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

/** Fetches every file in TERRAIN_FILES (once). */
export async function loadTerrainData(): Promise<void> {
  if (data) return;
  const keys = Object.keys(TERRAIN_FILES) as Array<keyof TerrainData>;
  const values = await Promise.all(keys.map(fetchTerrainFile));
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
    // A page left open across a deployment: reload into the current release instead.
    if (!(await window.__vvCheckRelease?.())) reportCrash('boot', error);
    throw error;
  }
}
