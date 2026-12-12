import { LOOPS } from './Loops';
/**
 * Osiągnięcia: things done in the game, each earned once and kept in the save
 * (src/save/ProgressStore.ts, keyed by `id`: keep ids stable).
 *
 * Most are counted from cumulative stats kept in the same save, measured from the active
 * mover's real state only (the parked car, a racked bike or a drifting boat earn nothing):
 * - distance per mover (on foot and swimming apart), from the way actually travelled between
 *   frames; a relocation (map jump, Backspace, a debug `pos`, switching mover) or a step longer
 *   than the mover's own speed allows starts a new baseline and adds nothing;
 * - nothing counts while `live` is false (opening, map jump flight) or for a car or a bike in
 *   the water;
 * - a drift counts only on a hard surface (the car's isDrifting on a road, not in water),
 *   the same condition as the tyre smoke and the squeal;
 * - places (the pass, the dam crest) count only when they are reached by travelling: a
 *   relocation that drops the player inside one does not.
 * Stat thresholds are checked twice a second; places found and run results are checked when
 * they happen. The frame update allocates nothing.
 */
import { progress } from '../save/ProgressStore';
import type { MoverKind } from '../hud/moverIcons';
import { DISCOVERIES } from './Discoveries';
import { RUNS, type Medal } from './Runs';
import lakeBasinMeta from './lakeBasinMeta.json';

export type AchievementUnit = 'km' | 'm' | 'kmh' | 'count' | 'once';

export interface AchievementDef {
  id: string;
  name: string;
  /** Emoji pictogram; with `mover`, a small badge on the mover's own icon. */
  icon: string;
  mover?: MoverKind;
  target: number;
  unit: AchievementUnit;
}

/** Stat keys (counters in metres; `max.` keys are maxima). */
const S = {
  car: 'dist.car', roadbike: 'dist.roadbike', mtb: 'dist.mtb', foot: 'dist.foot', swim: 'dist.swim', boat: 'dist.boat',
  nightBike: 'dist.nightBike', stormBoat: 'dist.stormBoat', fog: 'dist.fog',
  drift: 'max.drift', carKmh: 'max.carKmh', roadbikeKmh: 'max.roadbikeKmh', bumpKmh: 'max.bumpKmh',
} as const;

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  { id: 'km-car', name: 'Niedzielny kierowca', icon: '', mover: 'car', target: 50, unit: 'km' },
  { id: 'km-roadbike', name: 'Peleton z Zarzecza', icon: '', mover: 'roadbike', target: 25, unit: 'km' },
  { id: 'km-mtb', name: 'Góral z wyboru', icon: '', mover: 'mtb', target: 15, unit: 'km' },
  { id: 'km-foot', name: 'Na piechotę do Żywca', icon: '', mover: 'foot', target: 10, unit: 'km' },
  { id: 'km-boat', name: 'Kapitan Flauty', icon: '', mover: 'boat', target: 20, unit: 'km' },
  { id: 'swim', name: 'Mors z Zarzecza', icon: '🏊', target: 250, unit: 'm' },
  { id: 'total', name: 'Tu się mieszka', icon: '🏡', target: 100, unit: 'km' },
  { id: 'odk-1', name: 'Pierwsze koty za płoty', icon: '★', target: 1, unit: 'count' },
  { id: 'odk-8', name: 'Krajoznawca', icon: '🧭', target: 8, unit: 'count' },
  { id: 'odk-all', name: 'Chodząca mapa', icon: '🗺️', target: DISCOVERIES.length, unit: 'count' },
  { id: 'loops', name: 'Osiem pętli', icon: '↻', target: LOOPS.length, unit: 'count' },
  { id: 'cup', name: 'Trzy medale dnia', icon: '🏆', target: 3, unit: 'count' },
  { id: 'medal-1', name: 'Na pudle', icon: '🥉', target: 1, unit: 'count' },
  { id: 'gold-1', name: 'Złota rączka', icon: '🥇', target: 1, unit: 'count' },
  { id: 'medals-all', name: 'Komplet', icon: '🏅', target: RUNS.length, unit: 'count' },
  { id: 'gold-all', name: 'Szczere złoto', icon: '🏆', target: RUNS.length, unit: 'count' },
  { id: 'pass', name: 'Tour de Przegibek', icon: '⛰️', mover: 'roadbike', target: 1, unit: 'once' },
  { id: 'lake', name: 'Na drugi brzeg', icon: '🌊', mover: 'boat', target: 1, unit: 'once' },
  { id: 'dam', name: 'Korona zapory', icon: '👑', target: 1, unit: 'once' },
  { id: 'night', name: 'Nocny Marek', icon: '🌙', mover: 'roadbike', target: 5, unit: 'km' },
  { id: 'storm', name: 'Burza w szklance wody', icon: '⛈️', mover: 'boat', target: 1, unit: 'km' },
  { id: 'fog', name: 'Jak we mgle', icon: '🌫️', target: 3, unit: 'km' },
  { id: 'drift', name: 'Bokiem przez wieś', icon: '💨', mover: 'car', target: 100, unit: 'm' },
  { id: 'hop', name: 'Hopsasa', icon: '🦘', mover: 'car', target: 70, unit: 'kmh' },
  { id: 'vmax', name: 'Szybciej niż PKS', icon: '🏁', mover: 'car', target: 200, unit: 'kmh' },
  { id: 'bike-vmax', name: 'Bez trzymanki', icon: '💨', mover: 'roadbike', target: 55, unit: 'kmh' },
];

/** What the tracker reads from the rest of the game for the place and medal achievements. */
export interface AchievementSources {
  foundPlaces(): number;
  medalOf(runId: string): Medal | null;
}

// Przełęcz Przegibek: the summit turnaround (Discoveries' circle)
const PASS_X = -3287.7;
const PASS_Z = -8214.5;
const PASS_R = 50;
// Dam crest: the corridor road from the dam's east end to its west abutment (x 2216, as the road bed has it)
const CREST: number[] = [];
for (const [x, z] of (lakeBasinMeta as { przegibek: { route: number[][] } }).przegibek.route) {
  CREST.push(x, z);
  if (x <= 2216) break;
}
const CREST_HALF_WIDTH = 16;
const CREST_END_M = 30;
// The lake crossing: one boat trip from the Zarzecze shore to the far side
const LAKE_WEST_X = 900;
const LAKE_EAST_X = 2700;

/** Distance from (x, z) to the crest polyline. */
function crestDistance(x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i + 3 < CREST.length; i += 2) {
    const ax = CREST[i];
    const az = CREST[i + 1];
    const dx = CREST[i + 2] - ax;
    const dz = CREST[i + 3] - az;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    const ex = ax + dx * t - x;
    const ez = az + dz * t - z;
    const d = ex * ex + ez * ez;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

const DIST_KEY: Record<MoverKind, string> = { car: S.car, roadbike: S.roadbike, mtb: S.mtb, foot: S.foot, boat: S.boat };

export class AchievementTracker {
  /** An achievement was earned during play (not at load or from another tab). */
  public onEarn?: (def: AchievementDef) => void;

  private baseX = 0;
  private baseZ = 0;
  private baseMover: MoverKind | '' = '';
  /** A relocation happened: the next live frame only sets the baseline. */
  private relocated = true;
  private driftRun = 0;
  private lastHops = -1;
  private checkIn = 0;
  // Places reached by travelling
  private inPass = false;
  private crestFrom: 'e' | 'w' | null = null;
  private tripMinX = Infinity;
  private tripMaxX = -Infinity;

  constructor(private readonly sources: AchievementSources) {}

  public get total(): number {
    return ACHIEVEMENTS.length;
  }

  public isEarned(id: string): boolean {
    return progress.doc.achievements[id] !== undefined;
  }

  public get earnedCount(): number {
    let n = 0;
    for (const a of ACHIEVEMENTS) if (this.isEarned(a.id)) n++;
    return n;
  }

  /** Progress towards the target, in the achievement's unit. */
  public value(def: AchievementDef): number {
    const km = (key: string): number => progress.stat(key) / 1000;
    switch (def.id) {
      case 'km-car': return km(S.car);
      case 'km-roadbike': return km(S.roadbike);
      case 'km-mtb': return km(S.mtb);
      case 'km-foot': return km(S.foot);
      case 'km-boat': return km(S.boat);
      case 'swim': return progress.stat(S.swim);
      case 'total': return km(S.car) + km(S.roadbike) + km(S.mtb) + km(S.foot) + km(S.boat) + km(S.swim);
      case 'odk-1':
      case 'odk-8':
      case 'odk-all': return this.sources.foundPlaces();
      case 'loops': return LOOPS.filter(l => progress.doc.loops[l.id]).length;
      case 'cup': return progress.stat('max.cupMedals');
      case 'medal-1':
      case 'medals-all': return this.countMedals(false);
      case 'gold-1':
      case 'gold-all': return this.countMedals(true);
      case 'night': return km(S.nightBike);
      case 'storm': return km(S.stormBoat);
      case 'fog': return km(S.fog);
      case 'drift': return progress.stat(S.drift);
      case 'hop': return progress.stat(S.bumpKmh);
      case 'vmax': return progress.stat(S.carKmh);
      case 'bike-vmax': return progress.stat(S.roadbikeKmh);
      default: return this.isEarned(def.id) ? 1 : 0;
    }
  }

  private countMedals(gold: boolean): number {
    let n = 0;
    for (const run of RUNS) {
      const m = this.sources.medalOf(run.id);
      if (m && (!gold || m === 'gold')) n++;
    }
    return n;
  }

  /** The player was moved without travelling (map jump, Backspace, debug position). */
  public noteRelocate(): void {
    this.relocated = true;
  }

  /**
   * Once a frame with the active mover's state. `drowned`: a car or a bike in the water.
   * `night`: the sun is down. `storm` / `fog`: the weather really is that (not only heading there).
   * `bumpHops` / `bumpKmh`: the car's speed-bump hop counter and the speed of the last hop.
   */
  public update(
    dt: number, mover: MoverKind, x: number, z: number, speedKmh: number,
    drifting: boolean, onRoad: boolean, drowned: boolean, swimming: boolean,
    night: boolean, storm: boolean, fog: boolean, bumpHops: number, bumpKmh: number, live: boolean
  ): void {
    if (!live || dt <= 0) {
      this.relocated = true;
      return;
    }
    if (this.relocated || mover !== this.baseMover) {
      this.rebase(mover, x, z, bumpHops);
      return;
    }
    const dx = x - this.baseX;
    const dz = z - this.baseZ;
    const d = Math.sqrt(dx * dx + dz * dz);
    // More than the mover's own speed allows (plus slack for collisions and rounding) is a relocation
    if (d > (Math.abs(speedKmh) / 3.6) * dt * 1.6 + 0.6) {
      this.rebase(mover, x, z, bumpHops);
      return;
    }
    this.baseX = x;
    this.baseZ = z;

    if (!drowned && d > 0) {
      progress.addStat(mover === 'foot' && swimming ? S.swim : DIST_KEY[mover], d);
      if (night && (mover === 'roadbike' || mover === 'mtb')) progress.addStat(S.nightBike, d);
      if (storm && mover === 'boat') progress.addStat(S.stormBoat, d);
      if (fog) progress.addStat(S.fog, d);
    }

    if (mover === 'car' && !drowned) {
      // A drift on a hard surface, measured along the way it slid
      if (drifting && onRoad) {
        this.driftRun += d;
        progress.maxStat(S.drift, this.driftRun);
      } else {
        this.driftRun = 0;
      }
      progress.maxStat(S.carKmh, speedKmh);
      if (bumpHops !== this.lastHops) {
        this.lastHops = bumpHops;
        progress.maxStat(S.bumpKmh, bumpKmh);
      }
    } else {
      this.driftRun = 0;
    }
    if (mover === 'roadbike' && !drowned) progress.maxStat(S.roadbikeKmh, speedKmh);

    this.places(mover, x, z, drowned, swimming);

    this.checkIn -= dt;
    if (this.checkIn <= 0) {
      this.checkIn = 0.5;
      this.check(false);
    }
  }

  /** A new baseline after a relocation or a change of mover: whatever the player was dropped into does not count. */
  private rebase(mover: MoverKind, x: number, z: number, bumpHops: number): void {
    this.relocated = false;
    this.baseMover = mover;
    this.baseX = x;
    this.baseZ = z;
    this.driftRun = 0;
    this.lastHops = bumpHops;
    this.inPass = Math.hypot(x - PASS_X, z - PASS_Z) <= PASS_R;
    this.crestFrom = null;
    this.tripMinX = this.tripMaxX = mover === 'boat' ? x : NaN;
  }

  private places(mover: MoverKind, x: number, z: number, drowned: boolean, swimming: boolean): void {
    // The pass, reached on a bike
    const inPass = Math.abs(x - PASS_X) < PASS_R && Math.abs(z - PASS_Z) < PASS_R && Math.hypot(x - PASS_X, z - PASS_Z) <= PASS_R;
    if (inPass && !this.inPass && (mover === 'roadbike' || mover === 'mtb') && !drowned) this.earn('pass');
    this.inPass = inPass;

    // The dam crest, end to end on land (either way)
    if (mover !== 'boat' && !drowned && !swimming && x > 2150 && x < 2520 && z > -3200 && z < -2940 && crestDistance(x, z) <= CREST_HALF_WIDTH) {
      const atEast = Math.hypot(x - CREST[0], z - CREST[1]) < CREST_END_M;
      const n = CREST.length;
      const atWest = Math.hypot(x - CREST[n - 2], z - CREST[n - 1]) < CREST_END_M;
      if (this.crestFrom === null) this.crestFrom = atEast ? 'e' : atWest ? 'w' : null;
      else if ((this.crestFrom === 'e' && atWest) || (this.crestFrom === 'w' && atEast)) this.earn('dam');
    } else {
      this.crestFrom = null;
    }

    // Across the lake in one boat trip
    if (mover === 'boat') {
      if (!(x >= this.tripMinX)) this.tripMinX = x;
      if (!(x <= this.tripMaxX)) this.tripMaxX = x;
      if (this.tripMinX <= LAKE_WEST_X && this.tripMaxX >= LAKE_EAST_X) this.earn('lake');
    }
  }

  /** Earns every achievement whose target is reached. `silent`: no notice (load, another tab). */
  public check(silent: boolean): void {
    for (const def of ACHIEVEMENTS) {
      if (def.unit === 'once' || this.isEarned(def.id)) continue;
      if (this.value(def) >= def.target - 1e-9) this.earn(def.id, silent);
    }
  }

  private earn(id: string, silent = false): void {
    if (this.isEarned(id)) return;
    const def = ACHIEVEMENTS.find((a) => a.id === id);
    if (!def) return;
    progress.doc.achievements[id] = Date.now();
    progress.markDirty();
    if (!silent) this.onEarn?.(def);
  }

  /** Debug: forget every achievement and stat (the save's other parts stay). */
  public reset(): void {
    progress.doc.achievements = {};
    progress.doc.stats = {};
    progress.debugOverwrite();
    this.relocated = true;
  }

  /** Debug: earn one now, through the same path as play (notice and reward included). */
  public debugEarn(id: string): boolean {
    if (this.isEarned(id) || !ACHIEVEMENTS.some((a) => a.id === id)) return false;
    this.earn(id);
    return true;
  }
}

/** "12.3 / 50 km", "3 / 5", "70 km/h", or '' for a place achievement. */
export function formatAchievementProgress(def: AchievementDef, value: number, earned: boolean): string {
  const shown = earned ? def.target : Math.min(value, def.target);
  switch (def.unit) {
    case 'km': return earned ? `${def.target} km` : `${shown < 10 ? shown.toFixed(1) : Math.floor(shown)} / ${def.target} km`;
    case 'm': return earned ? `${def.target} m` : `${Math.floor(shown)} / ${def.target} m`;
    case 'kmh': return earned ? `${def.target} km/h` : `${Math.floor(shown)} / ${def.target} km/h`;
    case 'count': return `${Math.floor(shown)} / ${def.target}`;
    default: return '';
  }
}
