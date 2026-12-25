/**
 * Debug and screenshot API: `window.__vv`.
 *
 * One place to put the game into a known state (where, in what, when, in which weather,
 * seen from where) and to read back what it is doing. `scripts/shot.mjs` drives it from
 * headless Chrome; the same scene works by hand as URL parameters, e.g.
 * `?pos=455,300,90&vehicle=mtb&time=21&weather=storm&ui=0`.
 *
 * Present in the Vite dev server always, in a production build only with `?debug`.
 * New debug needs go here (or into DebugHost in main.ts), not into one-off scripts.
 */
import type * as THREE_NS from 'three';
import { rollingStart, rideSample } from './ride';
import type { CarState } from '../vehicle/CarPhysics';
import { WEATHERS, type WeatherState, type WeatherSystem } from '../world/WeatherSystem';
import { getBridgeDeckHeight, getRaisedSurfaceLift, getTerrainHeight, getWaterFloorY, isOnPavement, isPointInLake, waterBodyAt } from '../world/mapData';
import { clearanceAt } from '../world/roadClearance';
import { basinRoadNetwork, coreRoadNetwork } from '../world/roadNetwork';
import { PRZEGIBEK_ROUTE } from '../world/przegibekCorridor';
import { measureRoadSteps } from '../world/roadSteps';
import { roadGradingNodes, roadGradingStats } from '../world/roadGrading';
import { roadCheck } from '../world/roadCheck';
import { treeCheck } from '../world/treeCheck';
import { QUALITY } from '../quality';
import type { PlayerLocation } from '../world/StreetLocator';
import type { StreetSignInfo } from '../world/StreetSigns';
import { countFrozen, findFrozenDrift } from '../world/sceneGraph';
import { CORRUPT_KEY, SAVE_KEY, progress } from '../save/ProgressStore';
import { ACHIEVEMENTS, type AchievementTracker } from '../world/Achievements';
import type { AchievementsHud } from '../hud/AchievementsHud';
import type { MtbTrailsScenery } from '../world/MtbTrailsBuilder';
import { MTB_TRAILS, TRAIL_HALF, pointOnTrail } from '../world/mtbTrails';
import { allTrailStats } from '../world/trailStats';
import { clampToPlayableArea, getTrailSurface } from '../world/mapData';
import { FEATURE_DEFS, FEATURES, applyFeatureSpec, featureString } from './features';
import { type GameFeatureTargets, bindGameFeatures, unavailableFeatures } from './gameFeatures';
import { textureWarmStats } from '../world/textureWarm';
import { groundContacts, corridorStretch } from './groundContact';
import { HitchRecorder, type HitchContext, hitchEvent, installTextureUploadTracker } from './hitches';
import { breakableProps } from '../world/BreakableProps';

export type DebugVehicle = 'car' | 'roadbike' | 'mtb' | 'foot' | 'boat';
const VEHICLES: DebugVehicle[] = ['car', 'roadbike', 'mtb', 'foot', 'boat'];

/** Values the frame loop in main.ts reads every frame; null means "game decides". */
export interface DebugOverrides {
  time: number | null;
  camera: { pos: [number, number, number]; look: [number, number, number]; fov: number | null } | null;
  onFrame: (() => void) | null;
  /** Called first thing in the frame loop, so the API can time the frame's JavaScript. */
  onFrameStart: (() => void) | null;
  /** Fixed simulation step in seconds during scripted drives. */
  driveDt?: number;
  paused?: boolean;
  /** Replaces the player's controls while set (the autopilot). */
  input: ((dt: number) => DebugInput | null) | null;
}

/** Controls as the movers read them (BikeInput in src/vehicle/BikePhysics.ts). */
export interface DebugInput {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  sprint: boolean;
  pitch?: number;
  /** Bikes: hold this speed (m/s) whatever the slope. */
  cruise?: number;
}

/** `false` ends the match; see `__vv.match()`. */
export type ArcadeMatchCommand = false | { opponent?: number; seed?: number; half?: 1 | 2; clock?: number; score?: [number, number]; auto?: boolean };

/** What the game lets the debug API touch (built by ViceVillageGame.createDebugHost()). */
export interface DebugHost {
  THREE: typeof THREE_NS;
  scene: THREE_NS.Scene;
  camera: THREE_NS.PerspectiveCamera;
  renderer: THREE_NS.WebGLRenderer;
  overrides: DebugOverrides;
  pause(paused: boolean): void;
  weather: WeatherSystem;
  isStarted(): boolean;
  isIntro(): boolean;
  skipIntro(): void;
  isStreaming(): boolean;
  getQuality(): { tier: string; pixelRatio: number };
  /** NPC cars; `way`: where each will be 30, 45 and 60 m on (x, z, heading in degrees); `wheelGap`: worst tyre-to-ground gap in m (+ floating, - sunk) against getWheelSurfaceY, what the player's car stands on. */
  getTraffic(): Array<{ model: string; detailed: boolean; pos: [number, number, number]; headingDeg: number; speedKmh: number; road: string; waiting: boolean; drawn: boolean; wheelGap: number; way: Array<[number, number, number]> }>;
  /** NPC traffic (src/world/TrafficSystem.ts): count, desired, fleet cap, ring radius, cars per km, cars by area, junction waits. */
  getTrafficStats(): import('../world/TrafficSystem').TrafficStats;
  trafficPreview(id: string | null, x: number, z: number, heading: number, detailed: boolean): void | Promise<void>;
  /** Lake life places beyond the Halny club (LakeLife.ts): position, boats, buoys, pedalos, shown now, on the lower lake. */
  getLakeLife(): Array<{ x: number; z: number; boats: number; buoys: number; pedalos: number; near: boolean; lower: boolean }>;
  /** Villagers (src/world/Villagers.ts): how many exist, how many the hour and weather call for, those within `r` m of (x, z). */
  getVillagers(x: number, z: number, r: number): {
    count: number;
    desired: number;
    near: Array<{ id: number; kind: string; mode: string; pos: [number, number, number]; d: number; umbrella: boolean; spot: string | null; street: boolean; pavement: boolean; water: boolean; leaving: boolean; group: number; act: string | null; buddy: number | null }>;
    /** Removals since boot by reason (far, hidden, door, jump) and, of those removed while in front of the camera and drawn, how many were in the picture (inViewNear < 30 m, inViewMid < 80 m, inViewFar) or off to its side (outOfFrame: more than 63° off the view direction). */
    removed: Readonly<Record<string, number>>;
  };
  /** Drops every villager; a fresh crowd is spawned round the mover on the next frame. */
  clearVillagers(): void;
  funicular(clock?: number): ReturnType<import('../world/ZarScenery').FunicularCars['state']>;
  matchGoal(): void;
  /** The arcade match (src/match): starts one, changes the running one, or ends it; its state. */
  arcadeMatch(cmd?: ArcadeMatchCommand): Record<string, unknown> | null;
  winter(sport?: import('../winter/WinterGame').WinterSport | false): unknown;
  /** Rzuty do kosza on the school's court (src/world/HoopGame.ts). */
  hoops: import('../world/HoopGame').HoopGame['debug'];
  /** The nearest villager who can makes this gesture at the mover; their id, or null when nobody can. */
  reactVillager(act: 'photo' | 'angry' | 'wave'): number | null;
  pinPixelRatio(ratio: number | true | null): void;
  getVehicle(): string;
  recordAudio(seconds: number): Promise<{ sampleRate: number; samples: Float32Array }>;
  /** The turbo trainer (src/trainer/): pretend readings, the exit picked, and what it and the guide are doing. */
  trainer: { simulate(reading: { watts: number; cadence: number | null } | null): void; heart(bpm: number | null): void; choose(index: number): void; state(): Record<string, unknown> };
  getVehicles(): Record<string, { x: number; z: number; off: number | null }>;
  getState(): CarState;
  isAirborne(): boolean;
  /** Where the tyres (front first) or the feet of the active mover touch, as drawn. */
  getContacts(): THREE_NS.Vector3[];
  /** Models of the player and of the vehicles, which no ground check may hit. */
  getMoverRoots(): THREE_NS.Object3D[];
  step(dt: number, draw: boolean): void;
  resetVisuals(): void;
  getWalkerPose(): string;
  getCameraMode(): string;
  getTime(): number;
  isDark(): boolean;
  setWeather(state: WeatherState): void;
  setVehicle(mode: string): boolean;
  teleport(x: number, z: number, heading: number | null, snapToRoad: boolean): void;
  /** Odkrycia: how many places are found, which, and the places a jump dropped the player into (`waiting`: they count after leaving and coming back). */
  getDiscoveries(): { found: number; total: number; waiting: string[]; ids: string[] };
  /** Odkrycia: forget every found place (also the saved copy). */
  resetDiscoveries(): void;
  /** Odcinki (src/world/Runs.ts): phase, run, clock, progress, best times, medals, paint, panel, gates. */
  getRuns(): {
    loop: { id: string; target: string | null; index: number; time: number; record: boolean } | null;
    split: string;
    phase: string;
    id: string | null;
    time: number;
    hold: number;
    progress: number;
    nextCp: number;
    offRoute: number;
    best: Record<string, number | null>;
    medals: Record<string, string | null>;
    points: number;
    earned: number;
    dropped: string[];
    paint: string;
    panel: string;
    finishShown: boolean;
    guideShown: boolean;
    routeOnMap: string | null;
    gates: Array<{ id: string; mover: string; x: number; z: number; h: number; r: number; finish: number[]; length: number; rev: string; medals: number[]; checkpoints: number }>;
  };
  /** The full map's jump: flies the car to (x, z) as a double-click and confirm on the map does. */
  mapJump(x: number, z: number): void;
  /** Opens (or closes) the full map, optionally at a zoom (CSS px per metre) and a centre (world x, z). */
  setMapView(open: boolean, zoom?: number, cx?: number, cz?: number): void;
  /** Static solid boxes (buildings, posts, fences...) the movers collide with within `radius` m of (x, z). */
  getColliders(x: number, z: number, radius: number): Array<{ minX: number; maxX: number; minZ: number; maxZ: number; label: string }>;
  /** A run's route sampled every `step` m: points `[x, surfaceY, z, heading]`, checkpoints `[x, z, s]`, turns `[s, degrees]`. */
  getRunRoute(id: string, step: number): {
    id: string;
    mover: string;
    length: number;
    cpRadius: number;
    gate: number[];
    points: Array<[number, number, number, number]>;
    /** Per point: 'water' | 'lowerWater' | 'upperWater' | 'pier' | 'bridge' | 'road' | 'off:<m to the nearest road>'. */
    surface: string[];
    checkpoints: number[][];
    turns: number[][];
  } | null;
  /** Odcinki: forget every time and paint (also the saved copy). */
  resetRuns(): void;
  /** Odcinki: add seconds to the clock of the run being timed. */
  advanceRun(seconds: number): void;
  /** Odcinki: put paint `index` on the car (only an unlocked one); returns whether it changed. */
  setPaint(index: number): boolean;
  /** Where the active mover is, as the HUD shows it (src/world/StreetLocator.ts). */
  getLocation(): PlayerLocation;
  /** The same answer for any point. */
  locate(x: number, z: number): PlayerLocation;
  /** Every street name post that exists now (core and loaded chunks). */
  getStreetSigns(): StreetSignInfo[];
  /** The posts of the core and of every chunk, loaded or not (unloaded chunks are built and dropped). */
  auditStreetSigns(): Promise<Array<StreetSignInfo & { chunk: string }>>;
  /** Osiągnięcia (src/world/Achievements.ts): the tracker and its HUD. */
  achievements?: { tracker: AchievementTracker; hud: AchievementsHud };
  /** MTB trails: the full map's jump to the trailhead (arrives on the MTB), whether a map jump is still flying, the trails' scenery. */
  trailJump?(parkId?: import('../world/mtbTrails').TrailParkId): void;
  isJumping?(): boolean;
  /**
   * The jump under way (main.ts relocate()): kind, phase ('cover' | 'hold' | 'reveal'), veil 0..1,
   * seconds held, flight, seconds in the phase, frozen, the frost's colour (sRGB) and lift, the
   * touchdown ring when it shows (opacity, outer radius in metres).
   */
  getJump?(): {
    kind: string; phase: string; veil: number; held: number; flight: boolean; t: number; frozen: boolean;
    frost: { color: number[]; lift: number }; ring: { opacity: number; radius: number } | null;
  } | null;
  /** Stops the jump under way where it is (still drawn), or lets it run on. */
  freezeJump?(on: boolean): void;
  /** Ends the jump under way at once (the mover at its destination, the view clear). */
  endJump?(): void;
  /** What the touch controls offer: during a jump, whether the driving controls show, the label of the button to get in or out. */
  getTouch?(): { jumping: boolean; drive: boolean; interact: string | null };
  /** A jump holds the view frosted and undrawn while the destination is built (the hold only: cover and reveal frames are drawn). */
  isMasked?(): boolean;
  getTrailScenery?(): MtbTrailsScenery;
  /** Railway line 139: the train and crossings' state, the streamed track, and a train put on the line now. */
  getRail?(): { state(): unknown; track(): unknown; spawn(opts: { at?: string | number; dir?: 1 | -1; lead?: number; kmh?: number }): void };
  /** The game objects the feature switches and hitch sections hook into (src/debug/gameFeatures.ts). */
  featureTargets?(): GameFeatureTargets;
}

/**
 * A scene: every field is optional, and only the fields given are changed.
 * Applied in this order: intro, vehicle, pos, time, weather, camera, pixelRatio, ui.
 */
export interface DebugScene {
  /** Mover to be in. Switched the way the F key does it. */
  vehicle?: DebugVehicle;
  /** `[x, z]` or `[x, z, headingDeg]` in world metres. Heading: 0 = north (-Z), 90 = west, 180 = south, 270 = east. */
  pos?: [number, number] | [number, number, number];
  /** Snap `pos` to the nearest road; with no heading given, face along it. */
  snap?: boolean;
  /** Hour of day 0..24, pinned until `null` hands the clock back. */
  time?: number | null;
  /** Weather state, held until changed (the automatic weather stops). */
  weather?: WeatherState;
  /** Fixed camera position `[x, y, z]`, y in world metres (see `ground()`); `null` returns to the game camera. */
  cam?: [number, number, number] | null;
  /** Point the fixed camera looks at. Default: the active mover. */
  look?: [number, number, number];
  /** Field of view of the fixed camera in degrees. */
  fov?: number;
  /** `false` hides every DOM layer (HUD, toasts, vignette) so only the 3D world shows. */
  ui?: boolean;
  /** `true` keeps the opening at the level crossing; by default a scene skips it. */
  intro?: boolean;
  /** Show the debug read-out (also F3). */
  overlay?: boolean;
  /** Extra frames to render after the world has finished streaming. Default 8. */
  /**
   * Canvas pixel ratio. A scene holds it at the quality tier's maximum, so two captures
   * never differ because the frame-rate governor (mobile tier) stepped the resolution in
   * between. A number holds that ratio instead; `null` lets the governor run.
   */
  pixelRatio?: number | null;
  settleFrames?: number;
  /**
   * Feature switches (src/debug/features.ts): `"traffic=0,shadows=0"`, `"all=0,traffic=1"`,
   * `"-grass,-trees"`, or `{ traffic: false }`. Only the switches named change; `"all=1"`
   * turns every one back on.
   */
  features?: string | Record<string, boolean | number | string>;
}

const round = (v: number, digits = 2): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
const radToDeg = (r: number): number => ((((r * 180) / Math.PI) % 360) + 360) % 360;

function corridorPoints(id: string, from: number, to: number): number[][] {
  const pts = corridorStretch(id, from, to);
  return pts.map((p, i) => {
    const [a, b] = i < pts.length - 1 ? [p, pts[i + 1]] : [pts[i - 1], p];
    return [p[0], p[1], (Math.atan2(-(b[0] - a[0]), -(b[1] - a[1])) * 180) / Math.PI];
  });
}

export function installDebugApi(host: DebugHost) {
  const style = document.createElement('style');
  style.textContent = `
    body.vv-no-ui > *:not(#game-root):not(#vv-debug-overlay) { display: none !important; }
    #vv-debug-overlay { position: fixed; top: 8px; left: 8px; z-index: 99999; margin: 0; padding: 8px 10px;
      font: 11px/1.45 ui-monospace, Menlo, monospace; color: #d7ffe0; background: rgba(0, 0, 0, .72);
      border-radius: 6px; pointer-events: none; white-space: pre; }`;
  document.head.append(style);

  // Per-frame counters. The frame is drawn in several passes (mirrors, scene, post-process),
  // so the renderer's own per-render reset would report the last pass only.
  host.renderer.info.autoReset = false;
  let fps = 0;
  let frameCount = 0;
  let fpsFrames = 0;
  let fpsSince = performance.now();
  const lastRender = { calls: 0, triangles: 0 };
  let overlayEl: HTMLPreElement | null = null;
  let overlayTick = 0;
  const status = { ready: false, error: null as string | null };
  let frameWaiters: Array<{ left: number; resolve: () => void }> = [];

  // JavaScript time of one frame (simulation + draw-call submission; GPU time is not in it)
  let frameStart = 0;
  let jsMsSum = 0;
  let jsMsMax = 0;
  let jsMsFrames = 0;
  const jsMs = { avg: 0, max: 0 };
  let crashRequested = false;

  // ---- feature switches and hitch telemetry (features.ts, gameFeatures.ts, hitches.ts)
  const featureHooks = host.featureTargets ? bindGameFeatures(host.featureTargets()) : null;
  /** The scene being applied (or the last one), for hitch records. */
  let sceneLabel = '';
  let applying = 0;
  const hitchContext = (): HitchContext => {
    const s = host.getState();
    return {
      mover: host.getVehicle(),
      pos: [round(s.position.x, 1), round(s.position.y, 1), round(s.position.z, 1)],
      speedKmh: round(s.speedKmh, 0),
      streaming: host.isStreaming(),
      tier: host.getQuality().tier,
      dpr: host.getQuality().pixelRatio,
      features: featureString(),
      scene: sceneLabel,
      phase: framePhase(),
      calls: lastRender.calls,
      triangles: lastRender.triangles,
      stream: host.featureTargets?.().world.debugParts().scheduler.brief ?? '',
    };
  };
  /**
   * 'apply' while a scene moves the player, 'mask' while a jump holds the view (nothing drawn),
   * 'jump' in a jump's drawn frames (the cover and the reveal: frosted, but on screen).
   */
  const framePhase = (): string =>
    applying > 0 ? 'apply' : host.isMasked?.() ? 'mask' : host.isJumping?.() ? 'jump' : host.isIntro() ? 'intro' : 'play';
  const hitchRec = new HitchRecorder(
    () => ({ programs: host.renderer.info.programs?.length ?? 0, textures: host.renderer.info.memory.textures, geometries: host.renderer.info.memory.geometries }),
    hitchContext,
    framePhase
  );
  installTextureUploadTracker(host.renderer);
  const isDev = !!(import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV;
  const hitchSession = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${Math.random().toString(36).slice(2, 6)}`;
  /** Sends every hitch so far to the dev server (vite.config.ts), which writes .vv-debug/hitches/. */
  const saveHitches = async (label = ''): Promise<{ file: string; hitches: number } | { error: string }> => {
    const body = JSON.stringify({
      session: hitchSession,
      label,
      url: location.href,
      userAgent: navigator.userAgent,
      viewport: [window.innerWidth, window.innerHeight, window.devicePixelRatio],
      quality: host.getQuality(),
      features: featureString(),
      summary: hitchRec.summary(25),
      records: hitchRec.list,
    });
    try {
      const res = await fetch('/__vv/hitches', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      if (!res.ok) return { error: `HTTP ${res.status} (the endpoint exists in the Vite dev server only)` };
      return (await res.json()) as { file: string; hitches: number };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  };
  if (isDev) {
    // Kept on disk as they happen, so a run that dies half way still leaves its hitches
    let savedCount = -1;
    window.setInterval(() => {
      if (hitchRec.list.length !== savedCount) {
        savedCount = hitchRec.list.length;
        void saveHitches('auto');
      }
    }, 10000);
  }

  host.overrides.onFrameStart = () => {
    if (crashRequested) throw new Error('__vv.crash(): debug crash in the frame loop');
    frameStart = performance.now();
    hitchRec.frameStart();
  };

  // ---- autopilot (see api.autopilot)
  interface Pilot {
    xs: number[];
    zs: number[];
    cum: number[];
    length: number;
    s: number;
    stuckFor: number;
    done: boolean;
    lat: number;
    vmax: number;
    sprint: boolean;
    offset: number;
    vehicle: string;
    /** Scales how far ahead on the line it steers at (below 1: cuts corners less). */
    lookScale: number;
    /** A bike holds its speed whatever the slope. */
    cruise: boolean;
    /** Getting free of something it ran into: seconds of backing off left, then a detour. */
    backOff: number;
    detourUntil: number;
    detour: number;
    unsticks: number;
  }
  let pilot: Pilot | null = null;
  const pilotAt = (p: Pilot, s: number): [number, number, number] => {
    const t0 = Math.max(0, Math.min(p.length, s));
    let i = 0;
    while (i < p.cum.length - 2 && p.cum[i + 1] < t0) i++;
    const l = p.cum[i + 1] - p.cum[i] || 1;
    const t = (t0 - p.cum[i]) / l;
    const dx = p.xs[i + 1] - p.xs[i];
    const dz = p.zs[i + 1] - p.zs[i];
    const h = Math.atan2(-dx, -dz);
    // Offset sideways (+ = right of the route) to test running wide
    const off = p.offset + (s < p.detourUntil ? p.detour : 0);
    return [p.xs[i] + dx * t + Math.cos(h) * off, p.zs[i] + dz * t - Math.sin(h) * off, h];
  };
  const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
  const pilotStatus = () => (pilot ? { on: true, s: round(pilot.s, 1), length: round(pilot.length, 1), done: pilot.done, unsticks: pilot.unsticks } : { on: false });
  const pilotInput = (dt: number): DebugInput | null => {
    const p = pilot;
    if (!p) return null;
    const st = host.getState();
    const x = st.position.x;
    const z = st.position.z;
    const speed = Math.abs(st.forwardSpeed);
    // Progress: nearest point of the line a little behind to well ahead of the last one
    let bestD = Infinity;
    let bestS = p.s;
    for (let d = -10; d <= 60; d += 1) {
      const [px, pz] = pilotAt(p, p.s + d);
      const dd = Math.hypot(px - x, pz - z);
      if (dd < bestD) {
        bestD = dd;
        bestS = p.s + d;
      }
    }
    p.s = Math.max(p.s, Math.min(p.length, bestS));
    if (p.s >= p.length - 0.5) p.done = true;
    const foot = p.vehicle === 'foot';
    const look = (foot ? Math.max(2.5, speed * 0.6) : p.vehicle === 'boat' ? Math.max(14, speed * 1.6) : Math.max(5, speed * 0.75)) * p.lookScale;
    const [tx, tz] = pilotAt(p, p.s + look);
    const want = Math.atan2(-(tx - x), -(tz - z));
    const err = wrapAngle(want - st.heading);
    // Speed for the bends ahead: v^2 <= v_bend^2 + 2 * brake * distance
    const brake = p.vehicle === 'boat' ? 2.5 : foot ? 5 : p.vehicle === 'car' ? 7 : 5;
    let vT = p.vmax;
    // Curvature over 30 m (the polyline's corners are kinks; the road between them is a curve)
    for (let d = 0; d <= 200; d += 6) {
      const h1 = pilotAt(p, p.s + d - 15)[2];
      const h2 = pilotAt(p, p.s + d + 15)[2];
      const k = Math.abs(wrapAngle(h2 - h1)) / 30;
      const vBend = k > 1e-4 ? Math.sqrt(p.lat / k) : p.vmax;
      vT = Math.min(vT, Math.sqrt(vBend * vBend + 2 * brake * d));
    }
    if (p.done) vT = 0;
    p.stuckFor = !p.done && speed < 0.8 && p.backOff <= 0 ? p.stuckFor + dt : 0;
    if (p.stuckFor > 1.5) {
      // Ran into something (a post, a parked car): back off, then pass it on the other side
      p.stuckFor = 0;
      p.unsticks++;
      p.backOff = 0.9;
      p.detour = (p.unsticks % 2 === 1 ? 1 : -1) * (p.vehicle === 'boat' ? 8 : 2.5);
      p.detourUntil = p.s + 25;
    }
    if (p.backOff > 0) {
      p.backOff -= dt;
      return { throttle: 0, brake: 1, steer: 0, handbrake: false, sprint: false };
    }
    const steer = Math.max(-1, Math.min(1, err * (foot ? 3 : 2.4)));
    return {
      throttle: speed < vT ? 1 : 0,
      brake: speed > vT + 1.2 ? Math.min(1, (speed - vT) / 4) : 0,
      steer,
      handbrake: false,
      sprint: p.sprint,
      ...(p.cruise ? { cruise: p.done ? 0 : vT } : {}),
    };
  };

  host.overrides.onFrame = () => {
    hitchRec.frameEnd();
    featureHooks?.tick();
    const spent = performance.now() - frameStart;
    jsMsSum += spent;
    jsMsMax = Math.max(jsMsMax, spent);
    jsMsFrames++;
    const info = host.renderer.info;
    lastRender.calls = info.render.calls;
    lastRender.triangles = info.render.triangles;
    info.reset();
    frameCount++;
    fpsFrames++;
    const now = performance.now();
    if (now - fpsSince >= 500) {
      fps = (fpsFrames * 1000) / (now - fpsSince);
      jsMs.avg = jsMsSum / jsMsFrames;
      jsMs.max = jsMsMax;
      jsMsSum = jsMsMax = jsMsFrames = 0;
      fpsFrames = 0;
      fpsSince = now;
    }
    if (frameWaiters.length) {
      for (const w of frameWaiters) if (--w.left <= 0) w.resolve();
      frameWaiters = frameWaiters.filter((w) => w.left > 0);
    }
    if (overlayEl && ++overlayTick % 10 === 0) overlayEl.textContent = overlayText();
  };

  /** Resolves after `n` more rendered frames. */
  const frames = (n = 1): Promise<void> =>
    new Promise((resolve) => frameWaiters.push({ left: Math.max(1, Math.round(n)), resolve }));

  /**
   * Feet / wheel height of the ground at (x, z): terrain with whatever is built on it (kerbs,
   * kostka, the MTB trails' benches and jumps: getRaisedSurfaceLift), or the water surface over a lake.
   */
  const ground = (x: number, z: number): number =>
    isPointInLake(x, z) ? getWaterFloorY(x, z, 0) : getTerrainHeight(x, z) + getRaisedSurfaceLift(x, z);

  /** Everything worth asserting on, as plain JSON. */
  const state = () => {
    const s = host.getState();
    const cam = host.camera;
    const w = host.weather;
    const vehicle = host.getVehicle();
    return {
      ready: status.ready,
      intro: host.isIntro(),
      vehicle,
      vehicles: host.getVehicles(),
      pose: vehicle === 'foot' ? host.getWalkerPose() : null,
      pos: [round(s.position.x), round(s.position.y), round(s.position.z)],
      headingDeg: round(radToDeg(s.heading), 1),
      speedKmh: round(s.speedKmh, 1),
      onRoad: s.isOnRoad,
      inWater: s.inWater,
      inLake: isPointInLake(s.position.x, s.position.z),
      drifting: s.isDrifting,
      reversing: s.isReversing,
      terrainY: round(getTerrainHeight(s.position.x, s.position.z)),
      location: host.getLocation().title,
      place: (({ kind, title, detail }) => ({ kind, title, detail }))(host.getLocation()),
      time: round(host.getTime()),
      timePinned: host.overrides.time !== null,
      dark: host.isDark(),
      weather: {
        state: w.state,
        rain: round(w.rainIntensity),
        snow: round(w.snowIntensity),
        snowCover: round(w.snowDepth),
        fog: round(w.fogDensity),
        wetness: round(w.wetness),
        grip: round(w.gripFactor),
      },
      camera: {
        mode: host.overrides.camera ? 'fixed' : host.getCameraMode(),
        pos: [round(cam.position.x), round(cam.position.y), round(cam.position.z)],
        fov: round(cam.fov, 1),
      },
      discoveries: host.getDiscoveries(),
      runs: (({ gates: _gates, ...rest }) => rest)(host.getRuns()),
      streaming: host.isStreaming(),
      features: featureString(),
      hitches: hitchRec.list.length,
      ui: !document.body.classList.contains('vv-no-ui'),
      touch: host.getTouch?.() ?? null,
      viewport: [window.innerWidth, window.innerHeight, window.devicePixelRatio],
      quality: host.getQuality(),
      villagers: (({ count, desired }) => ({ count, desired }))(host.getVillagers(0, 0, 0)),
      traffic: (({ count, desired, ringRadius, perKm, byArea }) => ({ count, desired, ringRadius, perKm, byArea }))(host.getTrafficStats()),
      render: {
        fps: round(fps, 1),
        jsMs: round(jsMs.avg, 1),
        jsMsMax: round(jsMs.max, 1),
        frame: frameCount,
        calls: lastRender.calls,
        triangles: lastRender.triangles,
        geometries: host.renderer.info.memory.geometries,
        textures: host.renderer.info.memory.textures,
      },
    };
  };

  const overlayText = (): string => {
    const s = state();
    return [
      `${s.vehicle}${s.pose ? ` (${s.pose})` : ''}  ${s.speedKmh} km/h  ${s.location}`,
      `pos ${s.pos.join(', ')}  heading ${s.headingDeg}°  terrain ${s.terrainY}`,
      `road ${s.onRoad}  water ${s.inWater}  drift ${s.drifting}  dark ${s.dark}`,
      `time ${s.time}${s.timePinned ? ' (pinned)' : ''}  ${s.weather.state}  rain ${s.weather.rain}  snow ${s.weather.snow}  fog ${s.weather.fog}  grip ${s.weather.grip}`,
      `cam ${s.camera.mode}  ${s.camera.pos.join(', ')}  fov ${s.camera.fov}`,
      `${s.quality.tier} @${s.quality.pixelRatio}x  ${s.render.fps} fps  js ${s.render.jsMs} ms (max ${s.render.jsMsMax})  ${s.render.calls} calls  ${(s.render.triangles / 1000).toFixed(0)}k tris  geo ${s.render.geometries}  tex ${s.render.textures}${s.streaming ? '  streaming…' : ''}`,
      `hitches ${s.hitches}${s.features ? `  off: ${s.features}` : ''}`,
    ].join('\n');
  };

  const overlay = (on: boolean): void => {
    if (on && !overlayEl) {
      overlayEl = document.createElement('pre');
      overlayEl.id = 'vv-debug-overlay';
      overlayEl.textContent = overlayText();
      document.body.append(overlayEl);
    } else if (!on && overlayEl) {
      overlayEl.remove();
      overlayEl = null;
    }
  };

  /** Waits for the streamed world around the player, then renders `settleFrames` more. */
  const settle = async (settleFrames = 8, timeoutMs = 30000): Promise<void> => {
    const deadline = performance.now() + timeoutMs;
    await frames(2); // the streamer notices a new position on the next world update
    while (host.isStreaming() && performance.now() < deadline) await frames(1);
    await frames(settleFrames);
  };

  const num = (v: unknown, name: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`__vv: "${name}" must be a finite number, got ${JSON.stringify(v)}`);
    return v;
  };
  const triple = (v: unknown, name: string): [number, number, number] => {
    if (!Array.isArray(v) || v.length !== 3) throw new Error(`__vv: "${name}" must be [x, y, z]`);
    return [num(v[0], name), num(v[1], name), num(v[2], name)];
  };

  /** Puts the game into `scene` and resolves with `state()` once the world has settled. */
  const apply = async (scene: DebugScene = {}): Promise<ReturnType<typeof state>> => {
    if (!host.isStarted()) throw new Error('__vv: the game has not started yet; wait for __vv.ready');
    applying++;
    try {
      return await applyScene(scene);
    } finally {
      applying--;
    }
  };
  const applyScene = async (scene: DebugScene): Promise<ReturnType<typeof state>> => {
    sceneLabel = JSON.stringify(scene).slice(0, 160);
    // A debug scene puts the player down at once: a jump under way ends here, whatever the scene sets
    host.endJump?.();
    if (!scene.intro) host.skipIntro();
    if (scene.features !== undefined) applyFeatureSpec(scene.features);

    if (scene.vehicle !== undefined) {
      if (!VEHICLES.includes(scene.vehicle)) throw new Error(`__vv: unknown vehicle "${scene.vehicle}" (${VEHICLES.join(', ')})`);
      if (!host.setVehicle(scene.vehicle)) throw new Error(`__vv: could not switch to "${scene.vehicle}" from "${host.getVehicle()}"`);
    }

    if (scene.pos !== undefined) {
      if (!Array.isArray(scene.pos) || scene.pos.length < 2) throw new Error('__vv: "pos" must be [x, z] or [x, z, headingDeg]');
      const x = num(scene.pos[0], 'pos');
      const z = num(scene.pos[1], 'pos');
      const heading = scene.pos.length > 2 ? (num(scene.pos[2], 'pos') * Math.PI) / 180 : null;
      const boat = host.getVehicle() === 'boat';
      if (boat && (!isPointInLake(x, z) || waterBodyAt(x, z) === 'zar')) throw new Error(`__vv: the boat cannot be placed on land at ${x}, ${z}`);
      host.teleport(x, z, heading, !!scene.snap && !boat);
    }

    if (scene.time !== undefined) host.overrides.time = scene.time === null ? null : ((num(scene.time, 'time') % 24) + 24) % 24;

    if (scene.weather !== undefined) {
      if (!WEATHERS.includes(scene.weather)) throw new Error(`__vv: unknown weather "${scene.weather}" (${WEATHERS.join(', ')})`);
      host.setWeather(scene.weather);
    }

    if (scene.cam === null) {
      host.overrides.camera = null;
    } else if (scene.cam !== undefined || (host.overrides.camera && (scene.look !== undefined || scene.fov !== undefined))) {
      const prev = host.overrides.camera;
      const p = host.getState().position;
      host.overrides.camera = {
        pos: scene.cam !== undefined ? triple(scene.cam, 'cam') : prev!.pos,
        look: scene.look !== undefined ? triple(scene.look, 'look') : prev?.look ?? [p.x, p.y + 1, p.z],
        fov: scene.fov !== undefined ? num(scene.fov, 'fov') : prev?.fov ?? null,
      };
    }

    host.pinPixelRatio(scene.pixelRatio === undefined ? true : scene.pixelRatio === null ? null : num(scene.pixelRatio, 'pixelRatio'));
    if (scene.ui !== undefined) document.body.classList.toggle('vv-no-ui', !scene.ui);
    if (scene.overlay !== undefined) overlay(scene.overlay);

    await settle(scene.settleFrames);
    return state();
  };

  /** Scene from the page URL (`?pos=455,300,90&vehicle=mtb&time=21&weather=storm&cam=…&look=…&ui=0`), or null. */
  const sceneFromUrl = (): DebugScene | null => {
    const q = new URLSearchParams(location.search);
    const scene: DebugScene = {};
    const list = (key: string): number[] | undefined => (q.has(key) ? q.get(key)!.split(',').map(Number) : undefined);
    const flag = (key: string): boolean | undefined => (q.has(key) ? !['0', 'false', 'off'].includes(q.get(key)!) : undefined);
    const pos = list('pos');
    if (pos) scene.pos = pos as [number, number, number];
    const cam = list('cam');
    if (cam) scene.cam = cam as [number, number, number];
    const look = list('look');
    if (look) scene.look = look as [number, number, number];
    if (q.has('vehicle')) scene.vehicle = q.get('vehicle') as DebugVehicle;
    if (q.has('weather')) scene.weather = q.get('weather') as WeatherState;
    if (q.has('time')) scene.time = Number(q.get('time'));
    if (q.has('fov')) scene.fov = Number(q.get('fov'));
    if (q.has('features')) scene.features = q.get('features')!;
    if (q.has('pixelRatio')) scene.pixelRatio = q.get('pixelRatio') === 'auto' ? null : Number(q.get('pixelRatio'));
    for (const key of ['snap', 'ui', 'intro', 'overlay'] as const) {
      const v = flag(key);
      if (v !== undefined) scene[key] = v;
    }
    return Object.keys(scene).length ? scene : null;
  };

  // F3 is not a game key in any movement mode, and the read-out is not player-facing
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'F3') return;
    e.preventDefault();
    overlay(!overlayEl);
  });

  /**
   * What the scene holds in memory, estimated from the scene graph: textures as uncompressed
   * pixels with their mip chain (what the GPU keeps, whatever the file format was), geometry
   * as its buffers. The browser keeps the decoded image of most textures as well, and the
   * geometry twice (JavaScript and GPU), so the real cost is up to twice these numbers.
   * `topTextures` lists the largest ones with the object and material slot that use them.
   */
  const memory = (top = 15) => {
    const T = host.THREE;
    const textures = new Map<string, { tex: THREE_NS.Texture; owner: string; slot: string }>();
    const geometries = new Set<THREE_NS.BufferGeometry>();
    const note = (value: unknown, owner: string, slot: string): void => {
      const tex = value as THREE_NS.Texture | null;
      if (tex && tex.isTexture && !textures.has(tex.uuid)) textures.set(tex.uuid, { tex, owner, slot });
    };
    host.scene.traverse((obj) => {
      const mesh = obj as THREE_NS.Mesh;
      const owner = obj.name || obj.parent?.name || obj.type;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const mats = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
      for (const mat of mats) {
        for (const [slot, value] of Object.entries(mat as unknown as Record<string, unknown>)) note(value, owner, slot);
        const uniforms = (mat as THREE_NS.ShaderMaterial).uniforms;
        if (uniforms) for (const [slot, u] of Object.entries(uniforms)) note(u?.value, owner, slot);
      }
      const shadowMap = (obj as THREE_NS.DirectionalLight).shadow?.map;
      if (shadowMap) note(shadowMap.texture, owner, 'shadow map');
    });
    note(host.scene.background, 'scene', 'background');
    note(host.scene.environment, 'scene', 'environment');

    let textureBytes = 0;
    const sized: Array<{ mb: number; text: string }> = [];
    for (const { tex, owner, slot } of textures.values()) {
      const image = (tex.image ?? {}) as { width?: number; height?: number };
      const w = image.width ?? 0;
      const h = image.height ?? 0;
      const bytesPerPixel = tex.type === T.FloatType ? 16 : tex.type === T.HalfFloatType ? 8 : 4;
      const mips = tex.generateMipmaps || (tex.mipmaps?.length ?? 0) > 1 ? 4 / 3 : 1;
      const bytes = w * h * bytesPerPixel * mips * ((tex as THREE_NS.CubeTexture).isCubeTexture ? 6 : 1);
      textureBytes += bytes;
      sized.push({ mb: bytes / 1048576, text: `${w}x${h} ${owner} ${slot}` });
    }
    let geometryBytes = 0;
    for (const geo of geometries) {
      for (const attr of Object.values(geo.attributes)) geometryBytes += (attr as THREE_NS.BufferAttribute).array.byteLength;
      if (geo.index) geometryBytes += geo.index.array.byteLength;
    }
    const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    return {
      textureMB: round(textureBytes / 1048576, 1),
      textureCount: textures.size,
      geometryMB: round(geometryBytes / 1048576, 1),
      geometryCount: geometries.size,
      /** Objects three.js has on the GPU right now; a number that only grows while driving is a leak. */
      gpu: { ...host.renderer.info.memory, programs: host.renderer.info.programs?.length ?? 0 },
      /** Textures uploaded ahead of their first draw (src/world/textureWarm.ts): sweeps, count, ms. */
      textureWarm: { ...textureWarmStats, uploadedMB: round(textureWarmStats.uploadedMB, 2), sweepMs: round(textureWarmStats.sweepMs, 1) },
      jsHeapMB: heap ? round(heap / 1048576, 1) : null,
      topTextures: sized.sort((a, b) => b.mb - a.mb).slice(0, top).map((t) => `${round(t.mb, 1)} MB ${t.text}`),
    };
  };

  // Keep the frame service independent of which vehicle the previous request left on the road.
  const parking = new Map<string, [number, number, number]>();
  const rememberParking = () => {
    const s = host.getState();
    if (!parking.has(host.getVehicle())) parking.set(host.getVehicle(), [s.position.x, s.position.z, s.heading]);
  };
  // Independent test cases must not inherit parked obstacles from an earlier drive.
  const prepareVehicle = (vehicle: DebugVehicle) => {
    rememberParking();
    if (host.getVehicle() === vehicle) return;
    host.teleport(...parking.get(host.getVehicle())!, false);
    if (!host.setVehicle(vehicle)) throw new Error('Could not switch vehicle');
    rememberParking();
  };
  // Streaming takes a variable number of frames. Discard all movement, grade
  // smoothing and suspension history accumulated while loading the road.
  const prepareDrive = async (scene: Omit<DebugScene, 'pos'> & { pos: [number, number, number] }) => {
    await apply({ settleFrames: 2, ...scene });
    const [x, z, degrees] = scene.pos;
    host.teleport(x, z, degrees * Math.PI / 180, false);
    host.resetVisuals();
    return state();
  };
  /** Settle streaming first, reset again, then advance only the requested fixed ticks.
   * Read the WebGL canvas synchronously before Chrome discards its drawing buffer. */
  const snapshot = async (request: {
    scene: Omit<DebugScene, 'pos'> & { vehicle: 'car' | 'roadbike' | 'mtb'; pos: [number, number, number] };
    speed: number; tick: number; hz: number; input: DebugInput; camera: 'side' | 'chase' | 'fixed';
  }, png = true) => {
    const { scene, speed, tick, hz, input, camera } = request;
    if (!Number.isInteger(tick) || tick < 0 || tick > 600 || !(hz >= 20 && hz <= 120)) throw new Error('Invalid simulation range');
    const previous = host.overrides.input;
    host.pause(false);
    try {
      prepareVehicle(scene.vehicle);
      await prepareDrive({ ...scene, cam: scene.cam ?? null, ui: false,
        features: 'traffic=0,villagers=0,skyTraffic=0,train=0,lakeLife=0,audio=0' });
      rollingStart(host.getState(), speed / 3.6);
      // A zero-dt update can still consume an edge-triggered input (MTB hop).
      host.overrides.input = tick ? () => input : () => ({
        throttle: 0, steer: 0, brake: 0, handbrake: false, sprint: false,
      });
      for (let i = 1; i < tick; i++) host.step(1 / hz, false);
      const s = host.getState();
      if (camera !== 'fixed') {
        const { x, y, z } = s.position;
        const a = s.heading + (camera === 'side' ? Math.PI / 2 : 0);
        const distance = scene.vehicle === 'car' ? 8 : 5;
        host.overrides.camera = {
          pos: [x + distance * Math.sin(a), y + (camera === 'side' ? 1.1 : 2.4), z + distance * Math.cos(a)],
          look: [x, y + 0.75, z], fov: scene.fov ?? 38,
        };
      }
      host.step(tick ? 1 / hz : 0, true);
      return { sample: rideSample(s, host.isAirborne()), image: png ? host.renderer.domElement.toDataURL('image/png') : null };
    } finally {
      host.overrides.input = previous;
    }
  };

  const api = {
    /** True once the game runs and any scene from the URL has been applied. */
    get ready(): boolean {
      return status.ready;
    },
    /** Set instead of `ready` when the URL scene could not be applied. */
    get error(): string | null {
      return status.error;
    },
    apply,
    /**
     * Makes every following frame throw, the way a real bug in the frame loop would: after
     * three failed frames the crash dialog opens (src/crash/CrashDialog.ts). `'graphics'`
     * drops the WebGL context instead, as iOS does to a tab that runs out of memory.
     */
    crash(kind: 'frame' | 'graphics' = 'frame'): void {
      if (kind === 'graphics') host.renderer.getContext().getExtension('WEBGL_lose_context')?.loseContext();
      else crashRequested = true;
    },
    state,
    snapshot,
    prepareVehicle,
    prepareDrive,
    pause: host.pause,
    frames,
    /** Sample every physics tick. Between displayed frames the same game loop
     * runs synchronously, omitting only the final WebGL draw. */
    drive: async (control: (step: number) => DebugInput | null, hz = 30, drawEvery = 1) => {
      if (!Number.isInteger(drawEvery) || drawEvery < 1) throw new Error('Invalid draw interval');
      if (!(hz >= 20 && hz <= 120) || host.overrides.driveDt) throw new Error('Invalid or overlapping drive');
      const previous = host.overrides.input;
      host.overrides.driveDt = 1 / hz;
      try {
        for (let step = 0; step < 1800; step++) {
          const input = control(step);
          if (!input) return;
          host.overrides.input = () => input;
          if (step % drawEvery === 0) await frames();
          else host.step(1 / hz, false);
        }
        throw new Error('Drive exceeded 1800 steps');
      } finally {
        host.overrides.input = previous;
        delete host.overrides.driveDt;
      }
    },
    /** Rolling start after scene settlement. Leave the drivetrain to the normal frame loop. */
    rollingStart: (speed: number) => {
      if (!['car', 'mtb', 'roadbike'].includes(host.getVehicle()) || !Number.isFinite(speed) || speed < 0) {
        throw new Error('Expected a wheeled vehicle and a nonnegative speed in m/s');
      }
      rollingStart(host.getState(), speed);
    },
    ride: () => rideSample(host.getState(), host.isAirborne()),
    /**
     * With the game paused (`pause(true)`): runs `ticks` fixed ticks with the controls in force (the
     * autopilot's), draws the last one and returns it as a JPEG when `image` is set. Frame by frame
     * recordings come from this; streaming goes on between calls as in play.
     */
    advance: (ticks: number, hz = 30, image = false): string | null => {
      for (let i = 1; i <= ticks; i++) host.step(1 / hz, i === ticks);
      return image ? host.renderer.domElement.toDataURL('image/jpeg', 0.9) : null;
    },
    /** Where tyres or feet are against the ground that is drawn (not the height queries). */
    contacts: () => groundContacts(host),
    /** Points of a mountain road (przegibek, zar, kocierz, skrzyczne) every 2 m: `[x, z, heading in degrees]`. */
    corridor: (id: string, from = 0, to = Infinity) => corridorPoints(id, from, to),
    /** The same for the Przegibek road. */
    przegibek: (from = 0, to = Infinity) => corridorPoints('przegibek', from, to),
    settle,
    /**
     * Feature switches (src/debug/features.ts). `features()` lists them with their state;
     * `features("traffic=0,shadows=0")` (or `{ traffic: false }`, `"all=0,traffic=1"`,
     * `"-grass"`, `"all=1"`) switches and returns the same list. `off` is the spec of the
     * switches that are off now (what a scene or a URL would need to reproduce it).
     */
    features: (spec?: string | Record<string, boolean | number | string>) => {
      const changed = spec === undefined ? [] : applyFeatureSpec(spec);
      return {
        off: featureString(),
        changed,
        list: FEATURE_DEFS.map((d) => ({ name: d.name, on: FEATURES[d.name], what: d.what, ...(unavailableFeatures.has(d.name) ? { unavailable: unavailableFeatures.get(d.name) } : {}) })),
      };
    },
    /**
     * Hitch telemetry (src/debug/hitches.ts): `{ frames, frameMs: { p50, p90, p99, max }, over,
     * hitches, byPhase, byCause, sections: [{ name, avgMs, maxMs }], worst: [one line each] }`.
     * Options: `reset` (start counting again, after reading), `threshold` (ms, default 50),
     * `top` (worst N, default 12), `phase` ('play' leaves out hitches while a scene was being
     * applied), `all` (every record in full under `records`).
     */
    hitches: (opts: { reset?: boolean; threshold?: number; top?: number; phase?: string; all?: boolean } = {}) => {
      const out = { ...hitchRec.summary(opts.top ?? 12, opts.phase), ...(opts.all ? { records: [...hitchRec.list] } : {}) };
      if (opts.threshold !== undefined) hitchRec.thresholdMs = num(opts.threshold, 'threshold');
      if (opts.reset) hitchRec.reset();
      return out;
    },
    /**
     * Writes every hitch so far, with the summary, to `.vv-debug/hitches/<session>.json` and
     * `.vv-debug/hitches/latest.json` through the Vite dev server (`{ file, hitches }`). The dev
     * server also saves them every 10 s by itself while there are new ones.
     */
    saveHitches: (label?: string) => saveHitches(label),
    /**
     * Cost of streaming terrain: builds tile (cx, cz) (800 m tiles, cx = floor(x / 800)) at a level
     * of detail `n` times as the streamer does, throws them away, returns the ms of each.
     */
    tileCost: (cx: number, cz: number, lod: 'high' | 'mid' | 'far' = 'high', n = 3): number[] | null => {
      const streamer = host.featureTargets?.().world.debugParts().streamer;
      if (!streamer) return null;
      return Array.from({ length: Math.max(1, Math.round(n)) }, () => round(streamer.debugTileCost(num(cx, 'cx'), num(cz, 'cz'), lod), 1));
    },
    /**
     * Cost of streaming content: builds chunk `cx_cz` (roads, junctions, bridges, houses, trees)
     * `n` times as the streamer does, throws it away, returns the ms of each. null for a chunk
     * that is loaded right now (it is not rebuilt under the player) or has no data.
     */
    chunkCost: async (cx: number, cz: number, n = 3): Promise<number[] | null> => {
      const streamer = host.featureTargets?.().world.debugParts().streamer;
      if (!streamer) return null;
      const out: number[] = [];
      for (let i = 0; i < Math.max(1, Math.round(n)); i++) {
        const ms = await streamer.debugChunkCost(`${num(cx, 'cx')}_${num(cz, 'cz')}`);
        if (ms === null) return null;
        out.push(round(ms, 1));
      }
      return out;
    },
    ground,
    overlay,
    /**
     * Scenery with frozen matrices (sceneGraph.ts): how many objects, and the ones whose
     * position / rotation / scale something still writes to (must be empty).
     */
    frozen: (): { count: number; drift: string[] } => ({
      count: countFrozen(host.scene),
      drift: findFrozenDrift(host.scene),
    }),
    /**
     * Street name posts (src/world/StreetSigns.ts) within `r` metres of (x, z), default: of the
     * active mover, 150 m. `{ total, near: [{ x, z, names, d }] }`, nearest first.
     */
    signs: (x?: number, z?: number, r = 150) => {
      const s = host.getState();
      const px = x ?? s.position.x;
      const pz = z ?? s.position.z;
      const all = host.getStreetSigns();
      const near = all
        .map((g) => ({ ...g, d: Math.round(Math.hypot(g.x - px, g.z - pz)) }))
        .filter((g) => g.d <= r)
        .sort((a, b) => a.d - b.d);
      return { total: all.length, near };
    },
    /**
     * Audit of every street name post in the game: the core's and every streamed chunk's,
     * loaded or not. For each post, the gap (m) to the nearest edge of any carriageway, track
     * or river (core streets, every chunk road, the Przegibek road, the railway: negative =
     * inside it), and whether it stands on a pavement, in water or on a bridge deck; plus
     * posts closer than 25 m to another. `await __vv.signAudit()`.
     */
    signAudit: async () => {
      const posts = await host.auditStreetSigns();
      const rows = posts.map((p) => {
        const c = clearanceAt(p.x, p.z, 40);
        return {
          ...p,
          gap: Math.round(c.gap * 100) / 100,
          nearest: c.seg ? `${c.seg.kind}:${c.seg.name}` : '',
          pavement: isOnPavement(p.x, p.z),
          water: isPointInLake(p.x, p.z),
          bridge: getBridgeDeckHeight(p.x, p.z) !== null,
        };
      });
      const close: string[] = [];
      for (let i = 0; i < rows.length; i++) {
        for (let j = i + 1; j < rows.length; j++) {
          const d = Math.hypot(rows[i].x - rows[j].x, rows[i].z - rows[j].z);
          if (d < 25) close.push(`${rows[i].names.join('/')} @${rows[i].x},${rows[i].z} ↔ ${rows[j].names.join('/')} ${Math.round(d)} m`);
        }
      }
      const plates: Record<number, number> = {};
      for (const r of rows) plates[r.names.length] = (plates[r.names.length] ?? 0) + 1;
      const sorted = [...rows].sort((a, b) => a.gap - b.gap);
      return {
        posts: rows.length,
        core: rows.filter((r) => r.chunk === 'core').length,
        chunksWithPosts: new Set(rows.filter((r) => r.chunk !== 'core').map((r) => r.chunk)).size,
        inCarriageway: rows.filter((r) => r.gap < 0).length,
        under1m: rows.filter((r) => r.gap < 1).length,
        minGap: sorted[0]?.gap ?? null,
        onPavement: rows.filter((r) => r.pavement).length,
        inWater: rows.filter((r) => r.water).length,
        onBridge: rows.filter((r) => r.bridge).length,
        platesPerPost: plates,
        postsWithin25m: close,
        closest: sorted.slice(0, 5).map((r) => ({ x: r.x, z: r.z, chunk: r.chunk, names: r.names, gap: r.gap, nearest: r.nearest })),
      };
    },
    /** Where a point is, as the HUD would name it: `{ kind, title, detail, ... }`. */
    locate: (x: number, z: number) => host.locate(x, z),
    /** Every NPC traffic car: body type, position, heading, speed, road, waiting at a junction. */
    traffic: () => host.getTraffic(),
    /** Stage one stationary NPC for captures, metres ahead of the player and yawed relative to it.
     * Pass false for the distant mesh, or null as the id to remove the preview. */
    async trafficPreview(id: string | null, yawDegrees = 145, distance = 5, detailed = true) {
      const { position, heading } = host.getState();
      const d = num(distance, 'distance');
      const x = position.x - Math.sin(heading) * d;
      const z = position.z - Math.cos(heading) * d;
      const yaw = heading + (num(yawDegrees, 'yawDegrees') * Math.PI) / 180;
      await host.trafficPreview(id, x, z, yaw, detailed);
      if (!host.overrides.paused) await frames(2);
      return id === null ? null : { id, x, z, headingDeg: radToDeg(yaw), detailed };
    },
    /**
     * NPC traffic summary: `{ count, desired, cap, ringRadius, perKm, liveKm, byArea: { core, basin,
     * corridor, belowDam }, waiting, spawned, recycled, forcedAdmits, maxWait, graph }`.
     */
    trafficStats: () => host.getTrafficStats(),
    /** Lake life at the basin's places (Oczków, Zadziele, Tresna, Jezioro Międzybrodzkie): `[{ x, z, boats, buoys, pedalos, near, lower }]`. */
    lakeLife: () => host.getLakeLife(),
    /**
     * Villagers on foot (src/world/Villagers.ts) within `r` m (default 150) of (x, z) (default: the
     * active mover): `{ count, desired, removed, near: [{ id, kind, mode, pos, d, umbrella, spot, street, pavement, water, leaving, group }] }`,
     * nearest first (`leaving`: going home because fewer are wanted; `group`: chat group members present;
     * `removed`: removals by reason, and how many were drawn in front of the camera when they went). `villagers('clear')` drops them all (they respawn round the mover).
     * `act`: the gesture they are making (photo, angry, wave, thanks, nod); `buddy`: who they walk or talk with.
     */
    villagers: (x?: number | 'clear', z?: number, r = 150) => {
      if (x === 'clear') {
        host.clearVillagers();
        return host.getVillagers(0, 0, 0);
      }
      const s = host.getState();
      return host.getVillagers(x ?? s.position.x, z ?? s.position.z, r);
    },
    /**
     * The arcade match on the football pitch (src/match): its state (score, clock, phase, ball,
     * players), or null. `match({ opponent: 0..9, seed, half, clock, score: [h, a] })` starts one
     * at once, wherever the player was (clock: seconds played in the half); `match({ clock: 170 })`
     * on a running match moves its clock; `auto: true` lets both teams play by themselves;
     * `match(false)` ends it. Keyboard events drive it as a player does.
     */
    match: (cmd?: ArcadeMatchCommand) => host.arcadeMatch(cmd),
    /** A goal on the screen of the Tawerna's terrace (the people there cheer). */
    matchGoal: () => host.matchGoal(),
    /** Read the cable clock or seek it in seconds. Zero puts car 0 at the lower station. */
    funicular: (clock?: number) => host.funicular(clock === undefined ? undefined : num(clock, 'clock')),
    /** On foot at Skrzyczne: winter('ski' | 'snowboard') starts, winter(false) exits. */
    winter: (sport?: Parameters<DebugHost['winter']>[0]) => host.winter(sport),
    /**
     * Rzuty do kosza (src/world/HoopGame.ts). `hoops({ start: 0..3 })` starts a round at that hoop from
     * anywhere on foot (`true`: the hoop in reach), `{ shoot: [aim, power] }` takes the next shot with
     * chosen values (-1..1, 0 perfect), `{ press: true }` is the button, `{ again: true }`, `{ leave: true }`.
     * Always returns the state: phase, shot, made, results, markers, outcome, best, spot, ball.
     */
    hoops: (o?: Parameters<DebugHost['hoops']>[0]) => host.hoops(o),
    /** Makes the nearest villager who can take a picture of the mover, shake a fist at it or wave: their id, or null. */
    villagerReact: (act: 'photo' | 'angry' | 'wave') => host.reactVillager(act),
    /**
     * Odkrycia (src/world/Discoveries.ts): found / total / ids / waiting, as in `state().discoveries`.
     * `discoveries(true)` forgets them all first. A `pos` jump is a debug relocation: it clears `waiting`
     * (places a map jump or Backspace dropped the player into), and standing inside a place's radius
     * after it records it on the next frame.
     */
    discoveries: (reset = false) => {
      if (reset) host.resetDiscoveries();
      return host.getDiscoveries();
    },
    /**
     * Odcinki (src/world/Runs.ts): `{ phase, id, time, best, medals, points, paint, panel, finishShown, gates }`.
     * `runs('reset')` forgets every time and paint first; `runs({ advance: s })` adds s seconds to the
     * running clock; `runs({ paint: i })` puts an unlocked paint on the car. `hold` is the start countdown
     * (seconds stood still in the gate). A `pos` jump keeps a run that is being timed (so a test can step
     * it along); the map jump and Backspace stop it.
     */
    /**
     * Odcinki: a run's route sampled every `step` m (default 5): `points` `[x, y, z, heading]`
     * (y from the same height query the guidance uses), `checkpoints` `[x, z, s]`, `turns` `[s, deg]`.
     */
    /** The map jump (double-click and confirm on the full map): the car flies to (x, z). Unlike a `pos` jump it ends a run. */
    mapJump: (x: number, z: number) => host.mapJump(num(x, 'x'), num(z, 'z')),
    /** Whether a jump (map jump, trails jump, Backspace, resumed save) is still under way. */
    isJumping: (): boolean => host.isJumping?.() ?? false,
    /**
     * The jump under way: `{ kind, phase: 'cover' | 'hold' | 'reveal', veil, held, flight, t, frozen,
     * frost: { color, lift }, ring }`, or null. `jump({ freeze: true })` stops it where it is (to
     * capture a frame of it; nothing advances, the frame is still drawn), `freeze: false` lets it
     * run on; any debug scene (`apply`) ends a jump, frozen or not.
     */
    jump: (opts: { freeze?: boolean } = {}) => {
      if (opts.freeze !== undefined) host.freezeJump?.(!!opts.freeze);
      return host.getJump?.() ?? null;
    },
    /**
     * Streaming scheduler (src/world/StreamScheduler.ts): jobs queued by kind, the next ones in
     * order, budget per frame and how much of it was used (avg / max), overruns, jobs forced
     * (solid work the mover reached), finished jobs by kind with their total and worst slice,
     * the trails' scenery and the soft-appearance counters. `{ reset: true }` starts counting
     * again; `{ budget: ms }` sets the per-frame budget (null: the quality tier's).
     */
    stream: (opts: { reset?: boolean; budget?: number | null } = {}) => {
      const parts = host.featureTargets?.().world.debugParts();
      if (!parts) return null;
      if (opts.budget !== undefined) parts.scheduler.budgetMs = opts.budget === null ? parts.defaultBudgetMs : num(opts.budget, 'budget');
      return {
        ...parts.scheduler.report(!!opts.reset),
        appear: { ...parts.streamer.appearStats, trailsInFog: parts.trails.appearedInFog },
        trails: { pending: parts.trails.pendingJobs, ...parts.trails.stats },
        forest: parts.forest.stats,
        jump: host.getJump?.() ?? null,
      };
    },
    /** Full map: `map(true)` opens it (following the player), `map(true, zoom, x, z)` at a zoom (CSS px per metre, default 0.45) centred on (x, z); `map(false)` closes it. */
    map: (open = true, zoom?: number, x?: number, z?: number) => {
      host.setMapView(open, zoom, x, z);
      return open;
    },
    /**
     * Map-wide road validator (src/world/roadCheck.ts, also `node scripts/road-check.mjs`): counts
     * and positions of ribbon overlap, crossing markings, terrain through the asphalt, junctions
     * without kerb fillets and height steps, over the core and every chunk (loaded or not).
     * `roadCheck({ mode: 'legacy' })` checks the old per-way ribbons; `places` caps the list per class.
     */
    roadCheck: (opts: { mode?: 'area' | 'legacy'; places?: number } = {}) => roadCheck(opts),
    /**
     * Trees drawn within `radius` m (default 50) of (x, z), measured from their instance matrices
     * (src/world/treeCheck.ts): per tree the gap from trunk top to crown base (> 0: floating crown),
     * how far the trunk reaches into the crown, the crown's offset from the trunk's axis; totals per
     * kind and the `worst` trees. `treeCheck(0, 0, 1700)` covers the whole core.
     */
    treeCheck: (x: number, z: number, radius = 50, worst = 10) =>
      treeCheck(host.scene, num(x, 'x'), num(z, 'z'), num(radius, 'radius'), worst),
    /**
     * Non-finite pixels in the view: draws the scene from the current camera (fixed or game) into
     * a float target with the tier's MSAA, as the mood filter's HDR target, and counts pixels whose
     * colour is NaN or infinite. One such pixel is enough for the bloom pass to smear it into a
     * black block over much of the screen. `box` is their extent in canvas pixels (top-left
     * origin); `hits` names what draws the first `pick` of them (raycast: object path, material,
     * point). `badNormals` counts drawn vertices with a zero or non-finite normal (the shader's
     * normalize() turns those into NaN) and names the meshes. Must be `{ pixels: 0, badNormals: 0 }`.
     */
    nanCheck: (pick = 4) => {
      const T = host.THREE;
      const r = host.renderer;
      const size = r.getDrawingBufferSize(new T.Vector2());
      const W = size.x;
      const H = size.y;
      const rt = new T.WebGLRenderTarget(W, H, { type: T.FloatType, samples: QUALITY.msaaSamples });
      const prev = r.getRenderTarget();
      r.setRenderTarget(rt);
      r.clear();
      r.render(host.scene, host.camera);
      r.setRenderTarget(prev);
      const buf = new Float32Array(W * H * 4);
      r.readRenderTargetPixels(rt, 0, 0, W, H, buf);
      rt.dispose();
      const px: Array<[number, number]> = [];
      let box: [number, number, number, number] | null = null;
      for (let i = 0; i < W * H; i++) {
        if (Number.isFinite(buf[i * 4]) && Number.isFinite(buf[i * 4 + 1]) && Number.isFinite(buf[i * 4 + 2])) continue;
        const x = i % W;
        const y = H - 1 - Math.floor(i / W);
        px.push([x, y]);
        box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y];
      }
      const pathOf = (o: THREE_NS.Object3D | null) => {
        const names: string[] = [];
        for (let q = o; q && names.length < 5; q = q.parent) names.push(q.name || q.type);
        return names.join(' < ');
      };
      const rc = new T.Raycaster();
      const hits = px.slice(0, Math.max(0, pick)).map(([x, y]) => {
        rc.setFromCamera(new T.Vector2(((x + 0.5) / W) * 2 - 1, 1 - ((y + 0.5) / H) * 2), host.camera);
        const h = rc.intersectObject(host.scene, true).find((i) => i.object.visible);
        const mat = h && (h.object as THREE_NS.Mesh).material;
        return h
          ? { x, y, object: pathOf(h.object), material: Array.isArray(mat) ? 'multi' : mat?.name ?? '', point: h.point.toArray().map((v) => round(v)) }
          : { x, y, object: null };
      });
      // Vertex normals a triangle with any area uses
      const meshes: Array<{ object: string; vertices: number }> = [];
      let badNormals = 0;
      host.scene.traverseVisible((o) => {
        const g = (o as THREE_NS.Mesh).geometry as THREE_NS.BufferGeometry | undefined;
        const n = g?.getAttribute?.('normal');
        const p = g?.getAttribute?.('position');
        if (!(o as THREE_NS.Mesh).isMesh || !n || !p) return;
        const idx = g!.index;
        const tris = idx ? idx.count / 3 : p.count / 3;
        const v = new T.Vector3();
        const e1 = new T.Vector3();
        const e2 = new T.Vector3();
        const bad = new Set<number>();
        for (let t = 0; t < tris; t++) {
          const ids = [0, 1, 2].map((k) => (idx ? idx.getX(t * 3 + k) : t * 3 + k));
          v.fromBufferAttribute(p, ids[0]);
          e1.fromBufferAttribute(p, ids[1]).sub(v);
          e2.fromBufferAttribute(p, ids[2]).sub(v);
          if (e1.cross(e2).lengthSq() === 0) continue;
          for (const i of ids) {
            const l = Math.hypot(n.getX(i), n.getY(i), n.getZ(i));
            if (!(l > 1e-6)) bad.add(i);
          }
        }
        if (bad.size) {
          badNormals += bad.size;
          meshes.push({ object: pathOf(o), vertices: bad.size });
        }
      });
      return { pixels: px.length, box, hits, badNormals, meshes: meshes.slice(0, 10) };
    },
    /** Solid boxes the movers collide with within `radius` m (default 10) of (x, z): `{ minX, maxX, minZ, maxZ, label }`. */
    colliders: (x: number, z: number, radius = 10) => host.getColliders(num(x, 'x'), num(z, 'z'), num(radius, 'radius')),
    /**
     * The turbo trainer without the trainer: `trainer({ watts: 200, cadence: 90 })` pairs one that
     * is not there and keeps pedalling at that (pairing puts the player on a bike on the nearest
     * road, as the real one does), `trainer({ choose: 0 })` picks an exit of the junction ahead
     * (left to right), `trainer({ hr: 142 })` puts a heart rate sensor on the rider,
     * `trainer(null)` takes both away. Returns its state: watts, cadence, slope
     * sent, the guide (`offLine`: metres from its line) and the exits on offer.
     */
    trainer: (arg?: { watts?: number; cadence?: number | null; hr?: number | null; choose?: number } | null) => {
      if (arg === null) {
        host.trainer.simulate(null);
        host.trainer.heart(null);
      }
      if (arg?.watts !== undefined) host.trainer.simulate({ watts: num(arg.watts, 'watts'), cadence: arg.cadence === undefined ? 90 : arg.cadence });
      if (arg?.hr !== undefined) host.trainer.heart(arg.hr === null ? null : num(arg.hr, 'hr'));
      if (arg?.choose !== undefined) host.trainer.choose(num(arg.choose, 'choose'));
      return host.trainer.state();
    },
    /**
     * Records what the speakers get for `seconds` (default 4): `{ sampleRate, rms, wav }`, `wav` a
     * base64 mono 16-bit file. Needs `--autoplay-policy=no-user-gesture-required` or a real click.
     */
    listen: async (seconds = 4) => {
      const { sampleRate, samples } = await host.recordAudio(Math.min(120, Math.max(0.1, num(seconds, 'seconds'))));
      const bytes = new DataView(new ArrayBuffer(44 + samples.length * 2));
      const text = (at: number, s: string): void => [...s].forEach((c, i) => bytes.setUint8(at + i, c.charCodeAt(0)));
      text(0, 'RIFF'); bytes.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVEfmt ');
      bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true);
      bytes.setUint32(24, sampleRate, true); bytes.setUint32(28, sampleRate * 2, true);
      bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true);
      text(36, 'data'); bytes.setUint32(40, samples.length * 2, true);
      let sum = 0;
      samples.forEach((v, i) => {
        sum += v * v;
        bytes.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true);
      });
      let raw = '';
      const all = new Uint8Array(bytes.buffer);
      for (let i = 0; i < all.length; i += 8192) raw += String.fromCharCode(...all.subarray(i, i + 8192));
      return { sampleRate, rms: Math.sqrt(sum / samples.length), wav: btoa(raw) };
    },
    /** Where the autopilot is: `{ on, s, length, done, stuck }`. */
    pilot: () => pilotStatus(),
    runRoute: (id: string, step = 5) => host.getRunRoute(id, Math.max(0.5, num(step, 'step'))),
    /**
     * Holds the active mover still (a bike's brakes, a car's handbrake) until `brakeHold(false)` or an
     * `autopilot(...)` takes the controls: what a player does in a start gate on a slope, so the
     * scripted drives wait out the countdown (artifacts/round-4/scripts/drive-runs.js).
     */
    brakeHold: (on: boolean) => {
      pilot = null;
      // A car's brake key reverses from a standstill and a boat's backs it off: the car holds the
      // handbrake, a bike its brakes (they hold it on a slope, BikePhysics), on foot and on the
      // water nothing is pressed
      host.overrides.input = on
        ? () => {
            const v = host.getVehicle();
            const bike = v === 'roadbike' || v === 'mtb';
            return { throttle: 0, brake: bike ? 1 : 0, steer: 0, handbrake: v === 'car', sprint: false };
          }
        : null;
      return on;
    },
    /**
     * Drives the active mover along a run's route (or any `points` polyline) with the real controls
     * and physics: steers at a point ahead on the line, brakes for the bends it sees coming
     * (`lat`: lateral grip it trusts, m/s², or `latScale` times the mover's default), holds Shift on a bike or on foot (`sprint`, default on);
     * `lookScale` (default 1) shortens or lengthens how far ahead it aims (below 1 it cuts tight village corners less).
     * `cruise` (bikes): the speed is held whatever the slope, so a climb is ridden as fast as the flat;
     * steering, ground following and drawing stay the real ones. `road: 'przegibek'` is the road from
     * Zapora w Tresnej to the pass, from metre `from` to metre `to` of it (the climb starts near 5500);
     * 'zar' and 'kocierz' are the roads up Góra Żar and to Przełęcz Kocierska (`reverse`: downhill).
     * `autopilot(null)` hands the controls back. Returns `{ on, s, length, done, stuck }`; poll it.
     */
    autopilot: (opts: { run?: string; road?: 'przegibek' | 'zar' | 'kocierz' | 'skrzyczne'; reverse?: boolean; from?: number; to?: number; cruise?: boolean; points?: number[][]; lat?: number; latScale?: number; maxKmh?: number; sprint?: boolean; offset?: number; lookScale?: number } | null) => {
      if (!opts) {
        pilot = null;
        host.overrides.input = null;
        return { on: false };
      }
      let pts: number[][];
      const setupAt = performance.now();
      if (opts.run) {
        const r = host.getRunRoute(opts.run, 2);
        if (!r) throw new Error(`no run ${opts.run}`);
        pts = r.points.map((p) => [p[0], p[2]]);
      } else if (opts.road) {
        pts = corridorStretch(opts.road, opts.from ?? 0, opts.to ?? Infinity);
        if (opts.reverse) pts.reverse();
      } else if (opts.points && opts.points.length > 1) {
        pts = opts.points;
      } else {
        throw new Error('autopilot needs { run }, { road } or { points }');
      }
      const xs = pts.map((p) => p[0]);
      const zs = pts.map((p) => p[1]);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]));
      const vehicle = host.getVehicle();
      const defaults: Record<string, [number, number]> = { car: [7, 230], roadbike: [4.5, 60], mtb: [4.5, 60], foot: [9, 30], boat: [2.4, 70] };
      const [lat, maxKmh] = defaults[vehicle] ?? [5, 100];
      pilot = {
        xs, zs, cum, length: cum[cum.length - 1], s: 0, stuckFor: 0, done: false,
        lat: (opts.lat ?? lat) * (opts.latScale ?? 1), vmax: (opts.maxKmh ?? maxKmh) / 3.6, sprint: opts.sprint ?? true, offset: opts.offset ?? 0, vehicle, lookScale: opts.lookScale ?? 1, cruise: opts.cruise ?? false,
        backOff: 0, detourUntil: -1, detour: 0, unsticks: 0,
      };
      host.overrides.input = pilotInput;
      // Sampling a run's route is not free: say so, so it is not taken for a game hitch
      hitchEvent('debug', 'autopilot setup', performance.now() - setupAt);
      return pilotStatus();
    },
    runs: (arg?: 'reset' | { advance?: number; paint?: number }) => {
      if (arg === 'reset') host.resetRuns();
      else if (arg && typeof arg === 'object') {
        if (arg.advance !== undefined) host.advanceRun(num(arg.advance, 'advance'));
        if (arg.paint !== undefined) host.setPaint(num(arg.paint, 'paint'));
      }
      return host.getRuns();
    },
    memory,
    /**
     * Starts a weather transition through the same timed blend as the automatic weather
     * (`next` null: its own weighted pick for the hour), `blendSec` long, then holds for `holdSec`
     * before it may change again by itself. Returns the state it is heading to.
     */
    weatherTransition: (next: WeatherState | null = null, blendSec = 12, holdSec = 60): WeatherState => {
      if (next !== null && !WEATHERS.includes(next)) throw new Error(`__vv: unknown weather "${next}" (${WEATHERS.join(', ')})`);
      return host.weather.debugTransition(next, num(blendSec, 'blendSec'), num(holdSec, 'holdSec'), host.getTime());
    },
    vehicles: VEHICLES,
    weathers: WEATHERS,
    /** Raw handles for one-off scene-graph checks: `__vv.scene.getObjectByName(…)`. */
    THREE: host.THREE,
    scene: host.scene,
    camera: host.camera,
    renderer: host.renderer,
    /** Called by boot() in main.ts once the loading screen is done. */
    onGameReady(): void {
      const scene = sceneFromUrl();
      if (!scene) {
        status.ready = true;
        return;
      }
      apply(scene).then(
        () => {
          status.ready = true;
        },
        (err: unknown) => {
          status.error = err instanceof Error ? err.message : String(err);
          console.error(status.error);
        }
      );
    },
  };
  Object.assign(api, {
    /**
     * The save (src/save/ProgressStore.ts): `progress()` is `{ key, status, doc, pending, stored }`
     * (`stored`: the raw text in localStorage now). `progress('flush')` writes now; `progress('reload')`
     * runs the boot load again (migration, corrupt and newer-version handling) on what is stored;
     * `progress('reset')` forgets everything. `progress({ seed: { key: text | null } })` holds every
     * write until the page reloads, removes the game's keys and stores the given ones (a following
     * scene with `"reload": true` boots from them). `progress({ merge: text })` merges a document
     * as another tab's `storage` event would. `progress({ throwStorage: true })` makes localStorage
     * throw on every call for the rest of this page.
     */
    progress: (arg?: 'flush' | 'reload' | 'reset' | { seed?: Record<string, string | null>; merge?: string; throwStorage?: boolean }) => {
      if (arg === 'flush') progress.flush();
      else if (arg === 'reload') progress.debugReload();
      else if (arg === 'reset') progress.debugReset();
      else if (arg && typeof arg === 'object') {
        if (arg.seed) {
          progress.debugSuspend();
          for (const k of Object.keys(localStorage)) if (k.startsWith('vv.')) localStorage.removeItem(k);
          for (const [k, v] of Object.entries(arg.seed)) if (v !== null) localStorage.setItem(k, v);
        }
        if (arg.merge !== undefined) progress.debugMerge(arg.merge);
        if (arg.throwStorage) {
          const fail = (): never => {
            throw new DOMException('blocked (debug)', 'SecurityError');
          };
          Storage.prototype.getItem = fail;
          Storage.prototype.setItem = fail;
          Storage.prototype.removeItem = fail;
        }
      }
      let stored: string | null = null;
      try {
        stored = localStorage.getItem(SAVE_KEY);
      } catch {
        stored = null;
      }
      let corrupt: string | null = null;
      try {
        corrupt = localStorage.getItem(CORRUPT_KEY);
      } catch {
        corrupt = null;
      }
      const legacy: Record<string, string | null> = {};
      try {
        for (const k of ['vv.discoveries.v1', 'vv.runs.v2', 'vv.runs.v1']) legacy[k] = localStorage.getItem(k);
      } catch {
        // storage throws
      }
      return { key: SAVE_KEY, status: { ...progress.status }, doc: JSON.parse(JSON.stringify(progress.doc)), pending: progress.pendingStats, stored, corrupt, legacy };
    },
    /**
     * Osiągnięcia: `{ earned, total, ids, list: [{ id, name, earned, value, target }], stats, card }`
     * (`card`: notices waiting and the one on show). `achievements('reset')` forgets every
     * achievement and stat; `achievements({ earn: id })` earns one through the play path.
     */
    achievements: (arg?: 'reset' | { earn?: string }) => {
      const a = host.achievements;
      if (!a) return null;
      if (arg === 'reset') {
        a.tracker.reset();
        a.hud.refresh();
      } else if (arg && typeof arg === 'object' && arg.earn) a.tracker.debugEarn(arg.earn);
      return {
        earned: a.tracker.earnedCount,
        total: a.tracker.total,
        ids: ACHIEVEMENTS.filter((d) => a.tracker.isEarned(d.id)).map((d) => d.id),
        list: ACHIEVEMENTS.map((d) => ({ id: d.id, name: d.name, earned: a.tracker.isEarned(d.id), value: Math.round(a.tracker.value(d) * 100) / 100, target: d.target })),
        stats: Object.fromEntries(Object.keys({ ...progress.doc.stats, ...progress.pendingStats }).map((k) => [k, Math.round(progress.stat(k) * 10) / 10])),
        card: a.hud.debugState,
        panelOpen: a.hud.isOpen,
      };
    },
    /** Opens or closes the achievements list on the full map (opens the map first). */
    achievementsPanel: (open = true) => {
      if (open) host.setMapView(true);
      host.achievements?.hud.setOpen(open);
      return open;
    },
  });
  Object.assign(api, {
    /**
     * MTB trails from Przełęcz Przegibek (src/world/mtbTrails.ts, MtbTrailsBuilder.ts): per trail
     * `{ id, name, level, length, drop, grade: [steepest, most uphill] over 10 m of the surface,
     * climb, features }` and the scenery `{ trees, colliders, pieces, treeMeshes }`.
     */
    /**
     * Roads against the ground they lie on: every `step` m (default 4) along the streamed basin
     * roads and the Przegibek road within `r` m of (x, z) (default: the mover, 600 m), a ray down
     * hits the drawn road surface and the drawn terrain tile. `sunk` counts samples where the
     * tile is above the road (terrain pokes through), `floating` where the road is more than
     * 0.6 m above the tile; the worst of each with its place. Only what is built now is checked,
     * against the high (5 m) tiles only. __vv.roadSteps() checks every road of the map at once.
     */
    roadTileCheck: (x?: number, z?: number, r = 600, step = 4) => {
      const T = host.THREE;
      const st = host.getState();
      const cx = x ?? st.position.x;
      const cz = z ?? st.position.z;
      const roads: THREE_NS.Object3D[] = [];
      const tiles: THREE_NS.Object3D[] = [];
      host.scene.traverse((o) => {
        if (!o.visible) return;
        if (o.name === 'road-surface') roads.push(o);
        // The road lies on the 5 m ground: a coarser tile (a distant level of detail, or a
        // placeholder still waiting for its high tile) is not what it is checked against
        if (o.name === 'terrain-tile-high') tiles.push(o);
      });
      const ray = new T.Raycaster();
      const down = new T.Vector3(0, -1, 0);
      // Every road the game draws: the core's, every chunk's and the Przegibek road (the other
      // corridors are chunk roads)
      const lines: number[][][] = [...coreRoadNetwork().roads, ...basinRoadNetwork().roads].map((rd) => rd.points);
      lines.push(PRZEGIBEK_ROUTE);
      let samples = 0;
      let sunk = 0;
      let floating = 0;
      let worstSunk: unknown = null;
      let worstFloat: unknown = null;
      let minGap = Infinity;
      let maxGap = -Infinity;
      for (const pts of lines) {
        for (let i = 0; i < pts.length - 1; i++) {
          const [ax, az] = pts[i];
          const [bx, bz] = pts[i + 1];
          const len = Math.hypot(bx - ax, bz - az);
          for (let s = 0; s < len; s += step) {
            const px = ax + ((bx - ax) * s) / len;
            const pz = az + ((bz - az) * s) / len;
            if (Math.hypot(px - cx, pz - cz) > r) continue;
            if (getBridgeDeckHeight(px, pz) !== null) continue;
            ray.set(new T.Vector3(px, 2000, pz), down);
            const hr = ray.intersectObjects(roads, false)[0];
            const ht = ray.intersectObjects(tiles, false)[0];
            if (!hr || !ht) continue;
            samples++;
            const gap = hr.point.y - ht.point.y;
            if (gap < minGap) minGap = gap;
            if (gap > maxGap) maxGap = gap;
            if (gap < -0.005) {
              sunk++;
              if (!worstSunk || gap < (worstSunk as { gap: number }).gap) worstSunk = { gap: round(gap, 3), x: round(px, 1), z: round(pz, 1) };
            }
            if (gap > 0.6) {
              floating++;
              if (!worstFloat || gap > (worstFloat as { gap: number }).gap) worstFloat = { gap: round(gap, 3), x: round(px, 1), z: round(pz, 1) };
            }
          }
        }
      }
      return { samples, sunk, floating, minGap: round(minGap, 3), maxGap: round(maxGap, 3), worstSunk, worstFloat };
    },
    /**
     * Longitudinal smoothness of every road on the map (roadSteps.ts), built or not: per road the
     * largest height step and second difference ("kink") every `step` m (default 5) of the drawn
     * surface, counts over 0.1 / 0.2 / 0.4 m, the worst roads, and the graded bed's stats
     * (roadGrading.ts: ways, nodes, init ms, baked, max cut / fill). `{ x, z, r }` limits it to a
     * circle; `{ nodes: [x, z, r] }` lists the bed's nodes there instead.
     */
    roadSteps: (opts: { step?: number; x?: number; z?: number; r?: number; top?: number; nodes?: [number, number, number?] } = {}) => {
      if (opts.nodes) return roadGradingNodes(opts.nodes[0], opts.nodes[1], opts.nodes[2] ?? 20);
      return { ...measureRoadSteps(opts), grading: { ...roadGradingStats } };
    },
    trails: () => {
      const p = { x: 0, z: 0, nx: 0, nz: 0 };
      const list = MTB_TRAILS.map((t) => {
        const ys: number[] = [];
        for (let s = 0; s <= t.length; s += 2) {
          pointOnTrail(t, s, p);
          ys.push(ground(p.x, p.z));
        }
        let lo = 0;
        let hi = -1;
        let climb = 0;
        for (let i = 5; i < ys.length; i++) {
          const g = (ys[i] - ys[i - 5]) / 10;
          lo = Math.min(lo, g);
          hi = Math.max(hi, g);
        }
        for (let i = 1; i < ys.length; i++) if (ys[i] > ys[i - 1]) climb += ys[i] - ys[i - 1];
        const count: Record<string, number> = {};
        for (const f of t.features) count[f.kind] = (count[f.kind] ?? 0) + 1;
        return {
          id: t.id, name: t.name, level: t.level, length: round(t.length, 0), drop: round(ys[0] - ys[ys.length - 1], 1),
          grade: [round(lo * 100, 1), round(hi * 100, 1)], climb: round(climb, 1), features: count,
          start: [round(t.xs[0], 1), round(t.zs[0], 1)], end: [round(t.xs[t.xs.length - 1], 1), round(t.zs[t.zs.length - 1], 1)],
        };
      });
      return { trails: list, scenery: host.getTrailScenery?.().stats ?? null };
    },
    /** Breakable roadside props (poles, signs, lamps, delineators) near the active mover. */
    breakables: (radius = 80) => {
      const p = host.getState().position;
      return breakableProps.stats(p.x, p.z, radius);
    },
    /**
     * How much of each MTB trail goes downhill (trailStats.ts, the same numbers as
     * scripts/trail-report.mjs): length, drop, average grade, shares over 6 / 12 / 20 % down and
     * near flat, the longest flat stretch, the steepest grade, ground climbs, the most fill.
     */
    trailStats: () => allTrailStats(getTerrainHeight),
    /**
     * Railway line 139 (railLine.ts, LevelCrossingTrain.ts, RailroadBuilder.ts): the train
     * (position, km/h, the halt it stands at), every crossing (kind, phase, boom angle, whether
     * its cell is built) and the streamed track cells. `{ spawn: { at, dir, lead, kmh } }` first
     * puts a train on the line `lead` s before crossing / stop `at` (id or name) or arc length.
     */
    rail: (opts: { spawn?: { at?: string | number; dir?: 1 | -1; lead?: number; kmh?: number } } = {}) => {
      const r = host.getRail?.();
      if (!r) return null;
      if (opts.spawn) r.spawn(opts.spawn);
      return { ...(r.state() as object), track: r.track() };
    },
    /**
     * Checks one trail every `step` m (default 2): the surface across its width is the trail's
     * ('dirt' / 'wood') where it is not on the road; the nearest solid box to the line (its own
     * start arch and the bollards at the road are reported apart); the drawn ribbon (raycast) and
     * the drawn terrain tile under it against `ground()` (ribbon - ground: + floats, - sunk;
     * ribbon - tile < 0: the tile covers it), at whatever level of detail the tiles are now.
     */
    trailCheck: (id: string, step = 2) => {
      const t = MTB_TRAILS.find((x) => x.id === id);
      const scenery = host.getTrailScenery?.();
      if (!t || !scenery) return null;
      const T = host.THREE;
      const ray = new T.Raycaster();
      const down = new T.Vector3(0, -1, 0);
      const ribbons = scenery.pieces.filter((pc) => pc.mesh.userData.trail === id && pc.mesh.visible).map((pc) => pc.mesh);
      const tiles: THREE_NS.Object3D[] = [];
      host.scene.traverse((o) => {
        if (o.name.startsWith('terrain-tile-') && o.visible) tiles.push(o);
      });
      const colliders = scenery.allColliders();
      const p = { x: 0, z: 0, nx: 0, nz: 0 };
      let offSurface = 0;
      const offAt: number[][] = [];
      let minClear = Infinity;
      let minClearAt: unknown = null;
      let minBollard = Infinity;
      let ribbonVsGround = [Infinity, -Infinity];
      let ribbonVsTile = Infinity;
      let worstFloat: unknown = null;
      let worstSink: unknown = null;
      let ribbonMissing = 0;
      let samples = 0;
      const lods: Record<string, number> = {};
      const onRoad = (s: number): boolean => t.road.some(([a, b]) => s > a - 1 && s < b + 1);
      for (let s = 0.5; s < t.length - 0.5; s += step) {
        pointOnTrail(t, s, p);
        samples++;
        if (!onRoad(s)) {
          for (const lat of [-TRAIL_HALF + 0.15, 0, TRAIL_HALF - 0.15]) {
            if (!getTrailSurface(p.x + p.nx * lat, p.z + p.nz * lat)) {
              offSurface++;
              if (offAt.length < 10) offAt.push([round(s, 1), lat]);
            }
          }
        }
        for (const c of colliders) {
          if (c.maxX < p.x - 6 || c.minX > p.x + 6 || c.maxZ < p.z - 6 || c.minZ > p.z + 6) continue;
          const dx = Math.max(c.minX - p.x, 0, p.x - c.maxX);
          const dz = Math.max(c.minZ - p.z, 0, p.z - c.maxZ);
          const d = Math.hypot(dx, dz);
          if (c.label === 'Słupek' || (c.label === t.name && s < 8)) minBollard = Math.min(minBollard, d);
          else if (d < minClear) {
            minClear = d;
            minClearAt = { s: round(s, 1), label: c.label, x: round(p.x, 1), z: round(p.z, 1) };
          }
        }
        if (onRoad(s)) continue;
        ray.set(new T.Vector3(p.x, 2000, p.z), down);
        const hr = ray.intersectObjects(ribbons, false)[0];
        const ht = ray.intersectObjects(tiles, false)[0];
        if (!hr) {
          ribbonMissing++;
          continue;
        }
        const gy = ground(p.x, p.z);
        const d = hr.point.y - gy;
        if (d < ribbonVsGround[0]) {
          ribbonVsGround[0] = d;
          worstSink = { s: round(s, 1), d: round(d, 3) };
        }
        if (d > ribbonVsGround[1]) {
          ribbonVsGround[1] = d;
          worstFloat = { s: round(s, 1), d: round(d, 3) };
        }
        if (ht) {
          ribbonVsTile = Math.min(ribbonVsTile, hr.point.y - ht.point.y);
          lods[ht.object.name] = (lods[ht.object.name] ?? 0) + 1;
        }
      }
      ribbonVsGround = ribbonVsGround.map((v) => round(v, 3));
      return {
        id, samples, offSurface, offAt, minClear: round(minClear, 2), minClearAt, bollardGap: round(minBollard, 2),
        ribbonVsGround, worstFloat, worstSink, ribbonVsTile: round(ribbonVsTile, 3), ribbonMissing, tileLods: lods,
      };
    },
    /** The map jump to the MTB trailhead (as its button on the full map); resolves when the player has control again. */
    trailJump: async (parkId?: import('../world/mtbTrails').TrailParkId) => {
      host.trailJump?.(parkId);
      const t0 = performance.now();
      while (host.isJumping?.() && performance.now() - t0 < 15000) await frames(5);
      return { vehicle: host.getVehicle(), pos: [round(host.getState().position.x), round(host.getState().position.y), round(host.getState().position.z)], headingDeg: round(radToDeg(host.getState().heading), 1) };
    },
    /** Where clampToPlayableArea() puts (x, z) (with its default margin). */
    clamp: (x: number, z: number) => {
      const o = clampToPlayableArea(num(x, 'x'), num(z, 'z'), { x: 0, z: 0 });
      return [round(o.x, 2), round(o.z, 2)];
    },
  });
  (window as unknown as { __vv?: unknown }).__vv = api;
  return api;
}
