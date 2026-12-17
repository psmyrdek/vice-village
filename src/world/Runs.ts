/**
 * Odcinki: five timed segments, each a fixed route from A to B for one mover. The routes are
 * computed from the game's road and water data by scripts/build-run-routes.mjs (runRoutes.json:
 * polyline, checkpoints, turns, medal times); heights along them come from the shared height
 * queries at run time.
 *
 * Every start gate stands in the world (and on the maps) from the beginning. Standing still in a
 * gate on its mover for START_HOLD_S seconds starts the clock (driving through does nothing).
 * The run is then driven along the route: its checkpoints have to be passed in order, and the
 * finish only counts once all of them are, so a shortcut across fields or water does not.
 *
 * The best time of each run is saved (the save, src/save/ProgressStore.ts, keyed by run `id`, with the route's revision:
 * a best time set on a route that has since changed is dropped, for that run only) and earns a
 * medal against the run's three target times. Medal points (bronze 1, silver 2, gold 3) open car
 * paints; an opened paint stays open even when the best time that opened it is dropped.
 *
 * A run ends early (no time recorded) when the player leaves the mover, switches mover, jumps on
 * the map, presses Backspace, drives a car or a bike into the water, leaves the route (further
 * than OFF_ROUTE_M from it for OFF_ROUTE_S seconds, or three times as far at once), stands still
 * too long, or runs past the time limit. Nothing of a run is saved until it finishes, so a reload
 * mid-run simply ends it. See RunTracker.abort() callers in main.ts.
 */
import {
  findNearestRoadPoint,
  getBridgeDeckHeight,
  getPierDeckHeight,
  getRaisedSurfaceLift,
  getRoadSurfaceHeight,
  getTerrainHeight,
  getWaterFloorY,
  isOnHalnyPier,
  isPointInLake,
} from './mapData';
import type { DiscoveryMover } from './Discoveries';
import { progress } from '../save/ProgressStore';
import ROUTES from './runRoutes.json';
import { MTB_TRAILS } from './mtbTrails';

export type RunMover = DiscoveryMover;
export type Medal = 'gold' | 'silver' | 'bronze';

interface RouteData {
  rev: string;
  length: number;
  climb: number;
  model: number;
  measured: number | null;
  medals: number[];
  cpRadius: number;
  checkpoints: number[];
  turns: Array<{ s: number; a: number; rb?: number[] }>;
  points: number[][];
}

/**
 * A bend of the route: where (arc length, m) and how much it turns (degrees, + = left). A
 * roundabout is one turn from its entry (`s`) to its exit, with `rb`: how far round it goes
 * (degrees, anticlockwise), the centre of its island and the island's radius (m).
 */
export interface RouteTurn {
  s: number;
  angle: number;
  rb: { travel: number; cx: number; cz: number; island: number } | null;
}

/**
 * A fixed route: the polyline with its arc length, the checkpoints and the turns. Points are
 * read with pointAt() (no allocation); heights come from surfaceY() (the shared queries).
 */
export class RunRoute {
  public readonly xs: Float32Array;
  public readonly zs: Float32Array;
  /** Arc length at each point (m). */
  public readonly cum: Float32Array;
  public readonly length: number;
  public readonly checkpoints: Float32Array;
  /** Checkpoint positions, x and z interleaved. */
  public readonly cpXZ: Float32Array;
  public readonly cpRadius: number;
  public readonly turns: readonly RouteTurn[];
  public readonly rev: string;
  public readonly climb: number;

  constructor(data: RouteData, private readonly mover: RunMover) {
    const n = data.points.length;
    this.xs = new Float32Array(n);
    this.zs = new Float32Array(n);
    this.cum = new Float32Array(n);
    let s = 0;
    for (let i = 0; i < n; i++) {
      this.xs[i] = data.points[i][0];
      this.zs[i] = data.points[i][1];
      if (i > 0) s += Math.hypot(this.xs[i] - this.xs[i - 1], this.zs[i] - this.zs[i - 1]);
      this.cum[i] = s;
    }
    this.length = s;
    this.checkpoints = Float32Array.from(data.checkpoints.map((c) => Math.min(c, s)));
    this.checkpoints[this.checkpoints.length - 1] = s;
    this.cpXZ = new Float32Array(this.checkpoints.length * 2);
    const p = { x: 0, z: 0 };
    this.checkpoints.forEach((c, i) => {
      this.pointAt(c, p);
      this.cpXZ[i * 2] = p.x;
      this.cpXZ[i * 2 + 1] = p.z;
    });
    this.cpRadius = data.cpRadius;
    this.turns = data.turns.map((t) => ({ s: t.s, angle: t.a, rb: t.rb ? { travel: t.rb[0], cx: t.rb[1], cz: t.rb[2], island: t.rb[3] } : null }));
    this.rev = data.rev;
    this.climb = data.climb;
  }

  public get startX(): number {
    return this.xs[0];
  }
  public get startZ(): number {
    return this.zs[0];
  }
  public get endX(): number {
    return this.xs[this.xs.length - 1];
  }
  public get endZ(): number {
    return this.zs[this.zs.length - 1];
  }

  /** Index of the segment that holds arc length s. */
  private segAt(s: number): number {
    const c = this.cum;
    let lo = 0;
    let hi = c.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (c[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Point at arc length s (clamped to the route); `out.h` is the heading there. */
  public pointAt(s: number, out: { x: number; z: number; h?: number }): void {
    const t0 = Math.max(0, Math.min(this.length, s));
    const i = this.segAt(t0);
    const l = this.cum[i + 1] - this.cum[i] || 1;
    const t = (t0 - this.cum[i]) / l;
    const dx = this.xs[i + 1] - this.xs[i];
    const dz = this.zs[i + 1] - this.zs[i];
    out.x = this.xs[i] + dx * t;
    out.z = this.zs[i] + dz * t;
    if (out.h !== undefined) out.h = Math.atan2(-dx, -dz);
  }

  /**
   * Nearest point of the route to (x, z) with arc length in [sMin, sMax] (a window, so a
   * hairpin's other leg is not mistaken for this one). Writes `out.s` and `out.d` (m).
   */
  public project(x: number, z: number, sMin: number, sMax: number, out: { s: number; d: number }): void {
    const a = this.segAt(Math.max(0, sMin));
    const b = this.segAt(Math.min(this.length, sMax));
    let bestD2 = Infinity;
    let bestS = 0;
    for (let i = a; i <= b; i++) {
      const x1 = this.xs[i];
      const z1 = this.zs[i];
      const dx = this.xs[i + 1] - x1;
      const dz = this.zs[i + 1] - z1;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / l2)) : 0;
      const px = x1 + dx * t - x;
      const pz = z1 + dz * t - z;
      const d2 = px * px + pz * pz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = this.cum[i] + Math.sqrt(l2) * t;
      }
    }
    out.s = Math.max(sMin, Math.min(sMax, bestS));
    out.d = Math.sqrt(bestD2);
  }

  /** Height of the surface the route's mover travels on at (x, z): road (bridge decks, kerbs, the corridor's road bed), pier deck or water. */
  public surfaceY(x: number, z: number): number {
    return routeSurfaceY(this.mover, x, z);
  }

  /** The first turn whose apex lies ahead of arc length s (null when none is left). */
  public nextTurn(s: number): RouteTurn | null {
    for (const t of this.turns) if (t.s > s) return t;
    return null;
  }
}

/** Surface height a mover travels on at (x, z), from the shared height queries. */
export function routeSurfaceY(mover: RunMover, x: number, z: number): number {
  if (mover === 'boat') {
    const w = getWaterFloorY(x, z, 0);
    return Number.isFinite(w) ? w : getTerrainHeight(x, z);
  }
  if (isOnHalnyPier(x, z)) return getPierDeckHeight(x);
  const deck = getBridgeDeckHeight(x, z);
  if (deck !== null) return deck;
  return getRoadSurfaceHeight(x, z) + getRaisedSurfaceLift(x, z);
}

export interface RunDef {
  id: string;
  mover: RunMover;
  /** The finish, as the HUD names it. */
  finishName: string;
  /** Start gate radius (m). */
  gateRadius: number;
  route: RunRoute;
  /** Target times in seconds: gold, silver, bronze. */
  medals: readonly [number, number, number];
  /** An MTB trail from the pass (src/world/mtbTrails.ts): its id. The route is the trail itself. */
  trail?: string;
}

const routes = ROUTES as Record<string, RouteData>;
const def = (id: string, mover: RunMover, finishName: string, gateRadius: number, trail?: string): RunDef => {
  const data = routes[id];
  if (!data) throw new Error(`Odcinki: no route ${id} in runRoutes.json`);
  return { id, mover, finishName, gateRadius, route: new RunRoute(data, mover), medals: [data.medals[0], data.medals[1], data.medals[2]], trail };
};
/** An MTB trail as a run: same id, its name on the panel, a gate where it leaves the trailhead. */
const trailRun = (id: string): RunDef => def(id, 'mtb', MTB_TRAILS.find((t) => t.id === id)?.name ?? id, 5, id);

// Ids are the save keys (a route that changed keeps its id: only its best time is dropped).
// Every MTB trail in mtbTrails.json becomes a timed run automatically (maslo stays third for UI order).
const FEATURED_TRAIL = MTB_TRAILS.find((t) => t.id === 'maslo');
export const RUNS: readonly RunDef[] = [
  // Car: from Żywiec round Rondo Jänicha, over the Soła, through the village streets of
  // Pietrzykowice to the train stop (south of the railway all the way)
  def('zywiec', 'car', 'Przystanek Pietrzykowice Żywieckie', 8),
  // Road bike: the hairpins of the Przegibek road, the last 2.4 km up to the pass
  def('przegibek', 'roadbike', 'Przełęcz Przegibek', 6),
  // MTB: the flowing blue trail from Przełęcz Przegibek down to the road in the valley
  ...(FEATURED_TRAIL ? [trailRun(FEATURED_TRAIL.id)] : []),
  // On foot: the dance hall to the end of the Halny pier
  def('pomost', 'foot', 'Pomost', 5),
  // Boat: from the Halny pier down the western shore, round the marks, to the mouth of the Soła
  def('zapora', 'boat', 'Ujście Soły', 12),
  // Every remaining MTB downhill trail across all parks
  ...MTB_TRAILS.filter((t) => t.id !== FEATURED_TRAIL?.id).map((t) => trailRun(t.id)),
];

/** A run's gate and finish where they really stand, with ground heights. */
export interface RunSite {
  run: RunDef;
  gx: number;
  gz: number;
  gy: number;
  /** Heading of the route out of the gate (radians, 0 = north). */
  gh: number;
  fx: number;
  fz: number;
  fy: number;
  /** Finish radius (m). */
  fr: number;
}

/** Ground (or water surface) height for a marker at (x, z). */
export function markerBaseY(x: number, z: number): number {
  if (isPointInLake(x, z)) {
    const w = getWaterFloorY(x, z, 0);
    if (Number.isFinite(w)) return w;
  }
  return getTerrainHeight(x, z);
}

export const RUN_SITES: readonly RunSite[] = RUNS.map((run) => {
  const r = run.route;
  const p = { x: 0, z: 0, h: 0 };
  r.pointAt(8, p);
  const gh = Math.atan2(-(p.x - r.startX), -(p.z - r.startZ));
  if (run.mover !== 'boat' && run.mover !== 'foot' && !run.trail) {
    // The gate stands by the road the route starts on (on its verge, out of the traffic)
    const road = findNearestRoadPoint(r.startX, r.startZ);
    if (road.dist > 12) console.warn(`Odcinki: ${run.id} does not start by a road`);
  }
  return {
    run,
    gx: r.startX,
    gz: r.startZ,
    gy: r.surfaceY(r.startX, r.startZ),
    gh,
    fx: r.endX,
    fz: r.endZ,
    fy: r.surfaceY(r.endX, r.endZ),
    fr: r.cpRadius,
  };
});

export const MEDAL_POINTS: Record<Medal, number> = { gold: 3, silver: 2, bronze: 1 };
export const MAX_MEDAL_POINTS = RUNS.length * MEDAL_POINTS.gold;

/**
 * Car paints: the first is the car's own; the others open at a number of medal points, or (with
 * `achievement`) when that achievement is earned (src/world/Achievements.ts). The save keeps the
 * paint by `id`: keep ids stable.
 */
export const CAR_PAINTS: ReadonlyArray<{ id: string; hex: number; css: string; points: number; achievement?: string }> = [
  { id: 'bayside', hex: 0x123c8c, css: '#1d4ed8', points: 0 },
  { id: 'czerwien', hex: 0x9b1010, css: '#c81e1e', points: 2 },
  { id: 'biel', hex: 0xd8dde3, css: '#e5e7eb', points: 4 },
  { id: 'zielen', hex: 0x0d5b34, css: '#15803d', points: 7 },
  { id: 'pomarancz', hex: 0xd2560c, css: '#f97316', points: 10 },
  { id: 'czern', hex: 0x0b0d10, css: '#111827', points: 13 },
  { id: 'zloto', hex: 0xb8860b, css: '#d4a017', points: MAX_MEDAL_POINTS },
  { id: 'turkus', hex: 0x0b7d7a, css: '#14a3a0', points: Infinity, achievement: 'lake' },
  { id: 'fiolet', hex: 0x3b1f6e, css: '#6d3fc0', points: Infinity, achievement: 'night' },
  { id: 'mgla', hex: 0x7d868f, css: '#9aa3ad', points: Infinity, achievement: 'fog' },
  { id: 'limonka', hex: 0x9aca23, css: '#bbef41', points: Infinity, achievement: 'loops' },
  { id: 'malina', hex: 0xc01855, css: '#e32a70', points: Infinity, achievement: 'cup' },
  { id: 'miedz', hex: 0x8a4320, css: '#c06a35', points: Infinity, achievement: 'odk-all' },
];

export function medalFor(run: RunDef, seconds: number): Medal | null {
  if (seconds <= run.medals[0]) return 'gold';
  if (seconds <= run.medals[1]) return 'silver';
  if (seconds <= run.medals[2]) return 'bronze';
  return null;
}

export type RunPhase = 'idle' | 'armed' | 'running';

export interface RunResult {
  run: RunDef;
  seconds: number;
  /** Best time before this one (null on the first finish). */
  previousBest: number | null;
  record: boolean;
  medal: Medal | null;
  /** Paints opened by this finish (indices into CAR_PAINTS). */
  newPaints: number[];
}

export type RunAbortReason = 'exit' | 'jump' | 'reset' | 'water' | 'away' | 'time' | 'stopped';

/** How far from the route a mover may be (m) before the off-route clock runs. */
const OFF_ROUTE_M: Record<RunMover, number> = { car: 40, roadbike: 32, mtb: 32, foot: 24, boat: 140 };
/** Seconds off the route that end the run (three times the distance ends it at once). */
const OFF_ROUTE_S = 5;
/** Below this the mover counts as standing still (km/h). */
const STOP_KMH = 2;
/** Standing still in a gate this long starts the run (s). */
export const START_HOLD_S = 5;
/** Standing still this long during a run ends it (s). */
const STOPPED_ABORT_S = 30;
/** Distance from a gate within which it is "near" (the HUD shows the run). */
export const GATE_NEAR_M = 90;
/** Longest way (m) one frame's movement may sweep for checkpoints (more is a relocation). */
const SWEEP_MAX_M = 40;
/** How far past the next checkpoint progress along the route may run ahead (m). */
const PROGRESS_LEAD_M = 25;

// Local calendar days, including 23/25 hour days. Keep only the latest standings.
const cupKey = (r: RunDef) => r.id + '.' + r.route.rev;
export function dailyCup(date = new Date()) {
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const trails = RUN_SITES.filter(s => s.run.trail);
  const others = RUN_SITES.filter(s => !s.run.trail);
  const i = day % others.length;
  const entries = [trails[day % trails.length], others[i], others[(i+1+Math.floor(day/4)%3)%others.length]];
  const saved = progress.doc.cup;
  const legs = entries.map(site => {
    const time = day === saved.day ? saved.best[cupKey(site.run)] : undefined;
    return { site, time, medal: time ? medalFor(site.run,time) : null };
  });
  const points = legs.reduce((sum,l) => sum + (l.medal ? MEDAL_POINTS[l.medal] : 0), 0);
  return { day, legs, points };
}

function scoreCup(run: RunDef, seconds: number) {
  const date = new Date();
  const cup = dailyCup(date);
  if (!cup.legs.some(l => l.site.run === run)) return;
  if (progress.doc.cup.day !== cup.day) progress.doc.cup = { day: cup.day, best: {} };
  const best = progress.doc.cup.best;
  const key = cupKey(run);
  best[key] = Math.min(seconds,best[key] ?? Infinity);
  progress.maxStat('max.cupMedals', dailyCup(date).legs.filter(l => l.medal).length);
}

export class RunTracker {
  private revision = 0;

  private phase: RunPhase = 'idle';
  private site: RunSite | null = null;
  private elapsed = 0;
  /** Seconds stood still in the armed gate (the start countdown). */
  private hold = 0;
  /** Seconds stood still during the run. */
  private stoppedFor = 0;
  /** Seconds spent off the route in a row. */
  private offFor = 0;
  /** Index of the next checkpoint to pass. */
  private nextCp = 0;
  private splits: number[] = [];
  private reference?: number[];
  public splitLabel = '';
  /** Arc length along the route reached so far (m). */
  private progressS = 0;
  /** Distance from the route now (m). */
  private offDist = 0;
  private lastX = 0;
  private lastZ = 0;
  private readonly proj = { s: 0, d: 0 };
  /** Ids whose saved best was dropped at load because the route changed (for the debug API). */
  public readonly droppedOnLoad: string[] = [];

  public onStart?: (site: RunSite) => void;
  public onFinish?: (result: RunResult) => void;
  public onAbort?: (site: RunSite, reason: RunAbortReason) => void;
  /** A checkpoint was passed (not the finish). */
  public onCheckpoint?: (site: RunSite, index: number) => void;

  constructor() {
    // A best time from a route that has since changed does not count on the new one
    const saved = progress.doc.runs;
    let dropped = false;
    for (const run of RUNS) {
      if (saved.best[run.id] !== undefined && saved.rev[run.id] !== run.route.rev) {
        delete saved.best[run.id];
        delete saved.rev[run.id];
        delete saved.splits[run.id];
        this.droppedOnLoad.push(run.id);
        dropped = true;
      }
    }
    for (const id of progress.status.legacyDroppedRuns) if (RUNS.some((r) => r.id === id) && !this.droppedOnLoad.includes(id)) this.droppedOnLoad.push(id);
    if (dropped) progress.markDirty();
  }

  /** Another tab saved times or paints: the HUD caches redraw. */
  public noteExternalChange(): void {
    this.revision++;
  }

  /** The best time on the run's current route (a time saved on another revision does not count). */
  private bestTime(run: RunDef): number | undefined {
    const saved = progress.doc.runs;
    const t = saved.best[run.id];
    return t !== undefined && saved.rev[run.id] === run.route.rev ? t : undefined;
  }

  private get earned(): number {
    return progress.doc.runs.earned;
  }

  public get changeRevision(): number {
    return this.revision;
  }

  public get currentPhase(): RunPhase {
    return this.phase;
  }

  /** The run being timed or armed, or null. */
  public get currentSite(): RunSite | null {
    return this.site;
  }

  public get time(): number {
    return this.elapsed;
  }

  /** Arc length reached along the running route (m). */
  public get progress(): number {
    return this.progressS;
  }

  /** Index of the next checkpoint to pass on the running route. */
  public get nextCheckpoint(): number {
    return this.nextCp;
  }

  /** Distance from the running route (m) and whether it counts as off the route. */
  public get distanceFromRoute(): number {
    return this.offDist;
  }

  public get isOffRoute(): boolean {
    return this.phase === 'running' && !!this.site && this.offDist > OFF_ROUTE_M[this.site.run.mover];
  }

  public bestOf(id: string): number | null {
    const run = RUNS.find((r) => r.id === id);
    return (run && this.bestTime(run)) ?? null;
  }

  public medalOf(id: string): Medal | null {
    const run = RUNS.find((r) => r.id === id);
    const t = run ? this.bestTime(run) : undefined;
    return t === undefined || !run ? null : medalFor(run, t);
  }

  /** Medal points of the best times held now. */
  public get points(): number {
    let p = 0;
    for (const run of RUNS) {
      const m = this.medalOf(run.id);
      if (m) p += MEDAL_POINTS[m];
    }
    return p;
  }

  /** Medal points that count for paints: the most ever held. */
  public get earnedPoints(): number {
    return Math.max(this.earned, this.points);
  }

  public isPaintUnlocked(index: number): boolean {
    const paint = CAR_PAINTS[index];
    if (!paint) return false;
    if (paint.achievement) return progress.doc.achievements[paint.achievement] !== undefined;
    return this.earnedPoints >= paint.points;
  }

  /** The paint on the car (index into CAR_PAINTS); the car's own when the saved one is unknown or locked. */
  public get paint(): number {
    const i = CAR_PAINTS.findIndex((p) => p.id === progress.doc.paint.id);
    return i > 0 && this.isPaintUnlocked(i) ? i : 0;
  }

  public setPaint(index: number): boolean {
    if (!this.isPaintUnlocked(index) || index === this.paint) return false;
    progress.doc.paint = { id: CAR_PAINTS[index].id, at: Date.now() };
    this.revision++;
    progress.markDirty();
    return true;
  }

  /** The player was moved without travelling (map jump, Backspace): a running clock stops. */
  public noteJump(reason: 'jump' | 'reset'): void {
    this.abort(reason);
  }

  /** Ends an armed or running run without a time. */
  public abort(reason: RunAbortReason): void {
    const site = this.site;
    const wasRunning = this.phase === 'running';
    this.phase = 'idle';
    this.site = null;
    this.elapsed = 0;
    this.hold = 0;
    this.offFor = 0;
    this.offDist = 0;
    if (site && wasRunning) this.onAbort?.(site, reason);
  }

  /**
   * Once a frame, with the active mover. `live` is false while nothing should count (opening,
   * map jump animation). `drowned` is true when a car or a bike is in the water.
   */
  public update(dt: number, x: number, z: number, speedKmh: number, mover: RunMover, live: boolean, drowned: boolean): void {
    if (!live) return;
    const stopped = Math.abs(speedKmh) < STOP_KMH;

    if (this.phase === 'running' && this.site) {
      const s = this.site;
      const r = s.run.route;
      if (mover !== s.run.mover) return this.abort('exit');
      if (drowned) return this.abort('water');
      this.elapsed += dt;
      this.stoppedFor = stopped ? this.stoppedFor + dt : 0;

      // Checkpoints in order: the way travelled this frame must come within the radius of the next
      // (a jump of more than SWEEP_MAX_M in one frame is a relocation, not travel: only where it
      // lands counts)
      const rad2 = r.cpRadius * r.cpRadius;
      const moved = Math.hypot(x - this.lastX, z - this.lastZ);
      const fromX = moved > SWEEP_MAX_M ? x : this.lastX;
      const fromZ = moved > SWEEP_MAX_M ? z : this.lastZ;
      while (this.nextCp < r.checkpoints.length) {
        const cx = r.cpXZ[this.nextCp * 2];
        const cz = r.cpXZ[this.nextCp * 2 + 1];
        if (segPointDist2(fromX, fromZ, x, z, cx, cz) > rad2) break;
        if (this.nextCp === r.checkpoints.length - 1) {
          this.lastX = x;
          this.lastZ = z;
          return this.finish(s);
        }
        const split = Math.round(this.elapsed * 10) / 10;
        this.splits.push(split);
        const previous = this.reference?.[this.nextCp];
        const diff = previous === undefined ? null : split - previous;
        this.splitLabel = diff === null ? (this.nextCp+1) + '/' + r.checkpoints.length
          : (diff < 0 ? '−' : '+') + Math.abs(diff).toFixed(1);
        this.nextCp++;
        this.onCheckpoint?.(s, this.nextCp - 1);
      }
      this.lastX = x;
      this.lastZ = z;

      // Progress along the route, held near the next checkpoint (a shortcut gains nothing)
      const cap = r.checkpoints[this.nextCp] + PROGRESS_LEAD_M;
      r.project(x, z, this.progressS - 60, Math.min(cap, this.progressS + 300), this.proj);
      if (this.proj.s > this.progressS) this.progressS = this.proj.s;
      this.offDist = this.proj.d;
      const limit = OFF_ROUTE_M[s.run.mover];
      this.offFor = this.offDist > limit ? this.offFor + dt : 0;

      if (this.offFor > OFF_ROUTE_S || this.offDist > limit * 3) {
        this.abort('away');
      } else if (this.elapsed > s.run.medals[2] * 2) {
        this.abort('time');
      } else if (this.stoppedFor > STOPPED_ABORT_S) {
        this.abort('stopped');
      }
      return;
    }

    // Which gate (for this mover) is the player inside?
    let inside: RunSite | null = null;
    for (const s of RUN_SITES) {
      if (s.run.mover !== mover) continue;
      if (Math.hypot(x - s.gx, z - s.gz) <= s.run.gateRadius) {
        inside = s;
        break;
      }
    }
    if (!inside || drowned) {
      // Out of the ring (or never in one): nothing armed, the countdown is gone
      this.phase = 'idle';
      this.site = null;
      this.hold = 0;
      return;
    }
    if (this.phase !== 'armed' || this.site !== inside) {
      this.phase = 'armed';
      this.site = inside;
      this.elapsed = 0;
      this.hold = 0;
    }
    // Standing still in the ring counts down; any movement starts the count again
    this.hold = stopped ? this.hold + dt : 0;
    if (this.hold >= START_HOLD_S) {
      this.phase = 'running';
      this.elapsed = 0;
      this.hold = 0;
      this.stoppedFor = 0;
      this.offFor = 0;
      this.offDist = 0;
      this.nextCp = 0;
      this.splits = [];
      this.splitLabel = '';
      const ref = progress.doc.runs.splits[inside.run.id];
      this.reference = this.bestTime(inside.run) && ref?.length === inside.run.route.checkpoints.length - 1 ? ref : undefined;
      this.progressS = 0;
      this.lastX = x;
      this.lastZ = z;
      this.onStart?.(inside);
    }
  }

  /** Seconds of standing still in the gate so far (0 .. START_HOLD_S), while armed. */
  public get holdTime(): number {
    return this.phase === 'armed' ? this.hold : 0;
  }

  /** Nearest gate within GATE_NEAR_M, for the HUD (not while running). */
  public nearGate(x: number, z: number, mover: RunMover): RunSite | null {
    let best: RunSite | null = null;
    let bestD = GATE_NEAR_M;
    for (const s of RUN_SITES) {
      const d = Math.hypot(x - s.gx, z - s.gz) - s.run.gateRadius;
      // A gate for another mover shows too (it tells what it is for), but only up close
      const limit = s.run.mover === mover ? bestD : Math.min(bestD, 25);
      if (d < limit) {
        best = s;
        bestD = Math.max(0, d);
      }
    }
    return best;
  }

  private finish(s: RunSite): void {
    const seconds = Math.round(this.elapsed * 10) / 10;
    scoreCup(s.run, seconds);
    const previousBest = this.bestTime(s.run) ?? null;
    const record = previousBest === null || seconds < previousBest;
    const pointsBefore = this.earnedPoints;
    const saved = progress.doc.runs;
    if (record || (seconds === previousBest && !this.reference)) saved.splits[s.run.id] = this.splits;
    if (record) {
      saved.best[s.run.id] = seconds;
      saved.rev[s.run.id] = s.run.route.rev;
      this.revision++;
    }
    saved.earned = this.earnedPoints;
    const pointsAfter = saved.earned;
    const newPaints: number[] = [];
    CAR_PAINTS.forEach((p, i) => {
      if (p.points > pointsBefore && p.points <= pointsAfter) newPaints.push(i);
    });
    // A newly opened paint goes straight on the car (the newest one)
    if (newPaints.length > 0) progress.doc.paint = { id: CAR_PAINTS[newPaints[newPaints.length - 1]].id, at: Date.now() };
    progress.markDirty();
    this.phase = 'idle';
    this.site = null;
    this.elapsed = 0;
    this.offDist = 0;
    this.onFinish?.({ run: s.run, seconds, previousBest, record, medal: medalFor(s.run, seconds), newPaints });
  }

  /** Debug: add time to the clock of the running run. */
  public debugAdvance(seconds: number): void {
    if (this.phase === 'running') this.elapsed += seconds;
  }

  /** Debug: forget every time and paint (also the saved copy). */
  public reset(): void {
    this.abort('reset');
    progress.doc.runs = { splits: {}, best: {}, rev: {}, earned: 0 };
    progress.doc.paint = { id: CAR_PAINTS[0].id, at: Date.now() };
    this.revision++;
    progress.debugOverwrite();
  }
}

/** Squared distance from point (px, pz) to the segment (ax, az)-(bx, bz). */
function segPointDist2(ax: number, az: number, bx: number, bz: number, px: number, pz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  const ex = ax + dx * t - px;
  const ez = az + dz * t - pz;
  return ex * ex + ez * ez;
}

/** "1:23.4" (or "23.4" under a minute). */
export function formatRunTime(seconds: number): string {
  const tenths = Math.max(0, Math.round(seconds * 10));
  const m = Math.floor(tenths / 600);
  const s = (tenths - m * 600) / 10;
  return m > 0 ? `${m}:${s.toFixed(1).padStart(4, '0')}` : s.toFixed(1);
}
