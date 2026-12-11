import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ColliderBox, LEVEL_CROSSINGS, getRailBedHeight } from './mapData';
import {
  BOOM_UP,
  RAIL_CROSSINGS,
  RAIL_PATH,
  RAIL_STOPS,
  RAIL_TOP,
  RailCrossing,
  crossingBoomAngles,
  crossingVisuals,
  railPointAt,
  railProject,
  railTangentAt,
} from './railLine';

/**
 * Line 139's trains and every level crossing on it (railLine.ts: ul. Beskidzka's half barriers
 * in Zarzecze, the field road in Pietrzykowice, whatever the data has).
 *
 * The line is single track here, so one train runs it at a time, end to end across the whole
 * map: in from beyond the map's edge, a stop at each halt, out past the other edge. A train
 * enters every few minutes, alternating directions (none in the small hours). Each crossing
 * closes for a train on its own: lights and bell, booms down, the train, booms up; a crossing
 * with signs only has none of that, but traffic and people still wait while the train is near.
 * The state runs whether or not a crossing's cell is built (RailroadBuilder streams the visuals
 * and lends the booms and lamps through crossingVisuals).
 *
 * The game opens at ul. Beskidzka (`begin`): booms down, a train passing from the player's right
 * to their left, then the road into Zarzecze opens.
 */

type Phase = 'open' | 'warning' | 'lowering' | 'closed' | 'raising';

/** Region traffic must not enter while the crossing is closed (see TrafficSystem.update). */
export interface TrafficGate {
  x: number;
  z: number;
  /** Distance from the centre to each barrier, along the road. */
  half: number;
}

/** A crossing as the rest of the game sees it (WP-C traffic, villagers, debug). */
export interface LevelCrossingInfo {
  id: string;
  x: number;
  z: number;
  kind: RailCrossing['kind'];
  roadName: string;
  roadDirX: number;
  roadDirZ: number;
  /** Distance from the centre to each stop line / barrier, along the road. */
  gateHalf: number;
}

const WARNING_TIME = 3.5;
const BOOM_TIME = 3.2;
/** Seconds of running before the train reaches a crossing that it closes (warning + booms + margin). */
const CLOSE_LEAD = 14;
/** The road opens once the last car is this far past. */
const CLEAR_AFTER = 14;
const VMAX = 22; // m/s, ~80 km/h
const ACCEL = 0.55;
const BRAKE = 0.7;
const EMERGENCY = 1.2;
const DWELL = 25;
const CAR_PITCH = 20.2;
const CAR_LENGTH = 19.6;
const CAR_COUNT = 3;
const TRAIN_LEN = CAR_PITCH * CAR_COUNT;
const BOGIE_HALF = 6.6;
const OPENING_LEAD = 3; // seconds from game start until the train reaches the crossing
/** Seconds between one train leaving the line and the next entering (random in between). */
const HEADWAY_MIN = 60;
const HEADWAY_MAX = 140;
/** Game hours with no service (the last train is in before midnight, the first leaves at 4:30). */
const NIGHT_FROM = 23.75;
const NIGHT_TO = 4.5;
/** A train only appears or disappears at a line end this far from the player (else it waits). */
const HIDE_DIST = 520;
/** Something on the track within this lateral distance fouls it (the driver brakes and sounds the horn). */
const FOUL_HALF = 1.9;

interface CrossingState {
  c: RailCrossing;
  phase: Phase;
  phaseTime: number;
  boomAngle: number;
  /** A train is near enough that the road must wait (also for crossings with signs only). */
  need: boolean;
  gate: TrafficGate;
  bellTime: number;
}

interface Train {
  sFront: number;
  dir: 1 | -1;
  v: number;
  /** Stops still to serve on this run (ids), and the one it is standing at. */
  served: Set<string>;
  dwell: number;
  dwellAt: string | null;
  hornedFor: Set<string>;
  obstacleHornIn: number;
}

/** Everything the frame tells the railway about the world (main.ts). */
export interface RailEnv {
  /** Game hour (0..24): the timetable has no trains in the small hours. */
  hour?: number;
  /** Dark: lit windows and the headlight beam. */
  night?: boolean;
  /** Fog density (0..1): the headlight beam shows in it by day too. */
  fog?: number;
  /** The player (the active mover). */
  x?: number;
  z?: number;
  /** Anything that may stand on the track and that the driver would see: movers, parked vehicles. */
  obstacles?: ReadonlyArray<{ x: number; z: number }>;
}

export class LevelCrossingTrain {
  public readonly group = new THREE.Group();
  /** One strike of a crossing's bell; (x, z) is the crossing. */
  public onBell?: (x: number, z: number) => void;
  /** The driver sounds the horn; (x, z) is the front of the train. */
  public onHorn?: (x: number, z: number) => void;

  private readonly crossings: CrossingState[] = [];
  private readonly opening: CrossingState | undefined;
  private flashTime = 0;

  private readonly trainGroup = new THREE.Group();
  private readonly cars: THREE.Group[] = [];
  private readonly trainBoxes: ColliderBox[] = [];
  private readonly glassMat: THREE.MeshStandardMaterial;
  private readonly beam: THREE.Mesh;
  private train: Train | null = null;
  private nextTrainIn = 150;
  private nextDir: 1 | -1 = 1;
  private readonly active: ColliderBox[] = [];
  private readonly gates: TrafficGate[] = [];
  private readonly pt: [number, number] = [0, 0];
  private readonly pt2: [number, number] = [0, 0];
  private hidden = true;

  constructor() {
    this.group.name = 'level-crossing';
    for (const c of RAIL_CROSSINGS) {
      this.crossings.push({
        c,
        phase: 'open',
        phaseTime: 0,
        boomAngle: BOOM_UP,
        need: false,
        gate: { x: c.x, z: c.z, half: c.gateHalf },
        bellTime: 0,
      });
    }
    // The opening scene's crossing: the core's first one (ul. Beskidzka)
    const first = LEVEL_CROSSINGS[0];
    this.opening = this.crossings.find((s) => s.c.id === first?.id);
    const built = this.buildTrain();
    this.glassMat = built.glass;
    this.beam = built.beam;
    this.trainGroup.name = 'train';
    this.trainGroup.visible = false;
    this.group.add(this.trainGroup);
  }

  /**
   * Opening scene: the crossing is already closed and a train is about to pass, travelling from
   * the right of someone at (x, z) facing `heading` to their left.
   */
  public begin(heading: number): void {
    const st = this.opening;
    if (!st || RAIL_PATH.length < 2) return;
    const rightX = Math.cos(heading);
    const rightZ = -Math.sin(heading);
    const [tx, tz] = railTangentAt(st.c.s);
    const dir: 1 | -1 = tx * rightX + tz * rightZ < 0 ? 1 : -1;
    st.phase = 'closed';
    st.phaseTime = 0;
    st.boomAngle = 0;
    st.need = true;
    this.launch(dir, st.c.s - dir * VMAX * OPENING_LEAD, VMAX);
  }

  /** True while the opening crossing's barriers are down or moving. */
  public get closed(): boolean {
    return (this.opening?.phase ?? 'open') !== 'open';
  }

  /** True once the train has cleared the opening crossing and its barriers are lifting or open. */
  public get trainCleared(): boolean {
    const p = this.opening?.phase ?? 'open';
    return p === 'raising' || p === 'open';
  }

  public update(dt: number, env: RailEnv = {}): void {
    if (RAIL_PATH.length < 2) return;
    this.updateTimetable(dt, env);
    if (this.train) this.moveTrain(dt, env);
    this.updateCrossings(dt);
    this.applyLights(dt, env);
  }

  // ---------------------------------------------------------------------------
  // Timetable
  // ---------------------------------------------------------------------------

  private updateTimetable(dt: number, env: RailEnv): void {
    if (this.train) return;
    this.nextTrainIn -= dt;
    if (this.nextTrainIn > 0) return;
    const h = env.hour ?? 12;
    if (h >= NIGHT_FROM || h < NIGHT_TO) {
      this.nextTrainIn = 5; // first train of the morning as soon as the service starts
      return;
    }
    // In from beyond the map's edge: wait (a little) while the player is right by that end
    const dir = this.nextDir;
    const startS = dir > 0 ? -40 : RAIL_PATH.length + 40;
    railPointAt(startS, this.pt);
    if (env.x !== undefined && env.z !== undefined && Math.hypot(this.pt[0] - env.x, this.pt[1] - env.z) < HIDE_DIST && this.nextTrainIn > -45) return;
    this.launch(dir, startS, VMAX);
  }

  private launch(dir: 1 | -1, sFront: number, v: number): void {
    this.train = { sFront, dir, v, served: new Set(), dwell: 0, dwellAt: null, hornedFor: new Set(), obstacleHornIn: 0 };
    // Stops already behind the front are not served on this run
    for (const st of RAIL_STOPS) if ((st.s - sFront) * dir < 0) this.train.served.add(st.id);
    this.nextDir = dir > 0 ? -1 : 1;
    this.trainGroup.visible = true;
    this.hidden = false;
    this.placeCars();
  }

  private retire(): void {
    this.train = null;
    this.trainGroup.visible = false;
    this.hidden = true;
    for (const b of this.trainBoxes) {
      b.minX = b.maxX = b.minZ = b.maxZ = 1e9;
    }
    this.nextTrainIn = HEADWAY_MIN + Math.random() * (HEADWAY_MAX - HEADWAY_MIN);
  }

  // ---------------------------------------------------------------------------
  // Train
  // ---------------------------------------------------------------------------

  private moveTrain(dt: number, env: RailEnv): void {
    const t = this.train!;
    const dir = t.dir;
    // Standing at a halt
    if (t.dwellAt) {
      t.dwell += dt;
      if (t.dwell < DWELL) {
        this.placeCars();
        return;
      }
      t.served.add(t.dwellAt);
      t.dwellAt = null;
    }
    let target = VMAX;
    let decel = BRAKE;
    // The next halt: the front stops near the far end of the platform
    for (const st of RAIL_STOPS) {
      if (t.served.has(st.id)) continue;
      const stopS = st.s + dir * (st.length / 2 - 4);
      const dist = (stopS - t.sFront) * dir;
      if (dist < -5) {
        t.served.add(st.id);
        continue;
      }
      if (dist < 0.6 && t.v < 0.8) {
        t.v = 0;
        t.dwellAt = st.id;
        t.dwell = 0;
        this.placeCars();
        return;
      }
      target = Math.min(target, Math.sqrt(2 * BRAKE * 0.85 * Math.max(0, dist)) + 0.4);
    }
    // Someone or something on the track ahead: horn and emergency brake (it may not stop in time)
    t.obstacleHornIn -= dt;
    const obs = this.obstacleAhead(t, env.obstacles);
    if (obs !== null) {
      target = Math.min(target, Math.sqrt(2 * EMERGENCY * Math.max(0, obs - 12)));
      decel = EMERGENCY;
      if (t.obstacleHornIn <= 0) {
        t.obstacleHornIn = 3.5;
        railPointAt(t.sFront, this.pt);
        this.onHorn?.(this.pt[0], this.pt[1]);
      }
    }
    const dv = target - t.v;
    t.v = Math.max(0, t.v + Math.max(-decel * dt, Math.min(ACCEL * dt, dv)));
    t.sFront += dir * t.v * dt;

    // Horn approaching a crossing (and the W-6 whistle board before it)
    for (const st of this.crossings) {
      const rel = (st.c.s - t.sFront) * dir;
      if (rel > 0 && rel < 95 && !t.hornedFor.has(st.c.id)) {
        t.hornedFor.add(st.c.id);
        railPointAt(t.sFront, this.pt);
        this.onHorn?.(this.pt[0], this.pt[1]);
      }
    }

    // Gone once the whole train has left the line and nobody is close enough to see it go
    const tail = t.sFront - dir * TRAIN_LEN;
    const past = dir > 0 ? tail - RAIL_PATH.length : -tail;
    if (past > 30) {
      railPointAt(t.sFront, this.pt);
      const far = env.x === undefined || env.z === undefined || Math.hypot(this.pt[0] - env.x, this.pt[1] - env.z) > HIDE_DIST;
      if (far || past > 450) {
        this.retire();
        return;
      }
    }
    this.placeCars();
  }

  /** Metres from the front to the nearest thing fouling the track ahead (within braking sight), or null. */
  private obstacleAhead(t: Train, obstacles?: ReadonlyArray<{ x: number; z: number }>): number | null {
    if (!obstacles || obstacles.length === 0) return null;
    const sight = Math.max(60, (t.v * t.v) / (2 * EMERGENCY) + 80);
    railPointAt(t.sFront, this.pt);
    let best: number | null = null;
    for (const o of obstacles) {
      if (Math.abs(o.x - this.pt[0]) > sight + 10 || Math.abs(o.z - this.pt[1]) > sight + 10) continue;
      const p = railProject(o.x, o.z);
      if (p.d > FOUL_HALF) continue;
      const ahead = (p.s - t.sFront) * t.dir;
      if (ahead < -1 || ahead > sight) continue;
      // A crossing's own road traffic waits at the barriers, outside the fouling zone
      if (best === null || ahead < best) best = Math.max(0, ahead);
    }
    return best;
  }

  private placeCars(): void {
    const t = this.train;
    if (!t) return;
    const parts = this.trainBoxes.length / CAR_COUNT;
    for (let k = 0; k < CAR_COUNT; k++) {
      const centre = t.sFront - t.dir * (k * CAR_PITCH + CAR_LENGTH / 2);
      const [fx, fz] = railPointAt(centre + t.dir * BOGIE_HALF, this.pt);
      const [rx, rz] = railPointAt(centre - t.dir * BOGIE_HALF, this.pt2);
      // On the track bed: over a rail bridge that is the deck, not the river channel under it
      const fy = getRailBedHeight(fx, fz);
      const ry = getRailBedHeight(rx, rz);
      const car = this.cars[k];
      const cx = (fx + rx) / 2;
      const cz = (fz + rz) / 2;
      car.position.set(cx, (fy + ry) / 2 + RAIL_TOP, cz);
      const dx = fx - rx;
      const dz = fz - rz;
      const span = Math.hypot(dx, dz) || 1;
      // Local -Z is the front of the car
      car.rotation.set(Math.atan2(fy - ry, span), Math.atan2(-dx, -dz), 0, 'YXZ');

      const ux = dx / span;
      const uz = dz / span;
      const partHalf = CAR_LENGTH / 2 / parts;
      const extX = 1.45 * Math.abs(uz) + partHalf * Math.abs(ux);
      const extZ = 1.45 * Math.abs(ux) + partHalf * Math.abs(uz);
      for (let p = 0; p < parts; p++) {
        const along = (2 * p + 1 - parts) * partHalf;
        const b = this.trainBoxes[k * parts + p];
        b.minX = cx + ux * along - extX;
        b.maxX = cx + ux * along + extX;
        b.minZ = cz + uz * along - extZ;
        b.maxZ = cz + uz * along + extZ;
      }
    }
  }

  /** The middle of the train, for its rolling noise; null when none is about (or it stands still). */
  public getTrainSound(): { x: number; z: number } | null {
    const t = this.train;
    if (!t || t.v < 0.5) return null;
    const [x, z] = railPointAt(t.sFront - t.dir * TRAIN_LEN * 0.5, this.pt);
    return { x, z };
  }

  // ---------------------------------------------------------------------------
  // Crossings
  // ---------------------------------------------------------------------------

  private updateCrossings(dt: number): void {
    const t = this.train;
    for (const st of this.crossings) {
      let need = false;
      if (t) {
        const rel = (st.c.s - t.sFront) * t.dir; // ahead of the front (+), behind it (−)
        const approaching = rel > -1 && rel < t.v * CLOSE_LEAD + 30;
        const onIt = rel <= 0 && rel + TRAIN_LEN > -CLEAR_AFTER;
        need = approaching || onIt;
      }
      st.need = need;
      const guarded = st.c.kind === 'half' || st.c.kind === 'full';
      const lit = st.c.kind !== 'signs';
      st.phaseTime += dt;
      switch (st.phase) {
        case 'open':
          if (need && lit) this.setPhase(st, 'warning');
          break;
        case 'warning':
          if (!need) this.setPhase(st, 'raising');
          else if (st.phaseTime >= WARNING_TIME) this.setPhase(st, guarded ? 'lowering' : 'closed');
          break;
        case 'lowering':
          st.boomAngle = Math.max(0, st.boomAngle - (BOOM_UP / BOOM_TIME) * dt);
          if (st.boomAngle <= 0) this.setPhase(st, 'closed');
          break;
        case 'closed':
          if (!need) this.setPhase(st, 'raising');
          break;
        case 'raising':
          if (need) {
            this.setPhase(st, guarded ? 'lowering' : 'warning');
            break;
          }
          if (st.phaseTime > 1.0) st.boomAngle = Math.min(BOOM_UP, st.boomAngle + (BOOM_UP / BOOM_TIME) * dt);
          if (st.boomAngle >= BOOM_UP || !guarded) this.setPhase(st, 'open');
          break;
      }
      crossingBoomAngles.set(st.c.id, st.boomAngle);
      const vis = crossingVisuals.get(st.c.id);
      if (vis) for (const boom of vis.booms) boom.rotation.z = st.boomAngle;
    }
  }

  private setPhase(st: CrossingState, phase: Phase): void {
    st.phase = phase;
    st.phaseTime = 0;
  }

  private applyLights(dt: number, env: RailEnv): void {
    this.flashTime += dt;
    const first = Math.floor(this.flashTime / 0.5) % 2 === 0;
    for (const st of this.crossings) {
      const lit = st.c.kind !== 'signs' && st.phase !== 'open';
      const vis = crossingVisuals.get(st.c.id);
      if (vis) {
        for (const [a, b] of vis.lampPairs) {
          a.emissiveIntensity = lit && first ? 3.2 : 0.02;
          b.emissiveIntensity = lit && !first ? 3.2 : 0.02;
        }
      }
      if (lit) {
        st.bellTime -= dt;
        if (st.bellTime <= 0) {
          st.bellTime = 0.5;
          this.onBell?.(st.c.x, st.c.z);
        }
      } else st.bellTime = 0;
    }
    if (!this.hidden) {
      const dark = env.night ?? false;
      this.glassMat.emissiveIntensity = dark ? 0.55 : 0;
      this.beam.visible = dark || (env.fog ?? 0) > 0.35;
    }
  }

  /** Solid boxes near (x, z): lowered booms and the train. */
  public getColliders(x?: number, z?: number): ColliderBox[] {
    this.active.length = 0;
    const near = (c: RailCrossing) => x === undefined || z === undefined || Math.hypot(c.x - x, c.z - z) < 250;
    for (const st of this.crossings) {
      if (st.boomAngle < 0.75 && near(st.c)) this.active.push(...st.c.barrierBoxes);
    }
    if (this.train) this.active.push(...this.trainBoxes);
    return this.active;
  }

  /** Every crossing traffic and people must not enter now (closed, or a train near a crossing without barriers). */
  public getTrafficGates(): TrafficGate[] {
    this.gates.length = 0;
    for (const st of this.crossings) if (st.need || st.phase !== 'open') this.gates.push(st.gate);
    return this.gates;
  }

  /** The line's level crossings (for traffic, villagers and the debug API). */
  public getLevelCrossings(): LevelCrossingInfo[] {
    return this.crossings.map((st) => ({
      id: st.c.id,
      x: st.c.x,
      z: st.c.z,
      kind: st.c.kind,
      roadName: st.c.roadName,
      roadDirX: st.c.roadDirX,
      roadDirZ: st.c.roadDirZ,
      gateHalf: st.c.gateHalf,
    }));
  }

  /** True while crossing `id` must not be entered (barriers moving or down, or a train near). */
  public isCrossingClosed(id: string): boolean {
    const st = this.crossings.find((s) => s.c.id === id);
    return !!st && (st.need || st.phase !== 'open');
  }

  /** Debug read-out (`__vv.rail()`). */
  public debugState() {
    const t = this.train;
    const r1 = (v: number) => Math.round(v * 10) / 10;
    let pos: [number, number] | null = null;
    if (t) {
      railPointAt(t.sFront, this.pt);
      pos = [r1(this.pt[0]), r1(this.pt[1])];
    }
    return {
      lineLengthM: Math.round(RAIL_PATH.length),
      train: t ? { s: r1(t.sFront), dir: t.dir, kmh: r1(t.v * 3.6), front: pos, dwellAt: t.dwellAt, served: [...t.served] } : null,
      nextTrainInS: t ? null : r1(this.nextTrainIn),
      nextDir: this.nextDir,
      crossings: this.crossings.map((st) => ({
        id: st.c.id,
        kind: st.c.kind,
        road: st.c.roadName,
        at: [st.c.x, st.c.z],
        phase: st.phase,
        boom: r1(st.boomAngle),
        need: st.need,
        mounted: crossingVisuals.has(st.c.id),
      })),
      stops: RAIL_STOPS.map((s) => ({ id: s.id, name: s.name, s: r1(s.s) })),
    };
  }

  /**
   * Debug: puts a train on the line now, `lead` seconds before crossing / stop `at` (an id) or
   * at arc length `at`, running in `dir` (default: towards Żywiec).
   */
  public debugSpawn(opts: { at?: string | number; dir?: 1 | -1; lead?: number; kmh?: number } = {}): void {
    const dir = opts.dir ?? 1;
    const v = (opts.kmh ?? VMAX * 3.6) / 3.6;
    let s = RAIL_PATH.length / 2;
    if (typeof opts.at === 'number') s = opts.at;
    else if (typeof opts.at === 'string') {
      const c = this.crossings.find((st) => st.c.id === opts.at)?.c.s ?? RAIL_STOPS.find((st) => st.id === opts.at || st.name === opts.at)?.s;
      if (c !== undefined) s = c;
    }
    this.launch(dir, s - dir * v * (opts.lead ?? 0), v);
  }

  // ---------------------------------------------------------------------------
  // Model
  // ---------------------------------------------------------------------------

  /** A three-car regional electric unit (Koleje Śląskie colours), each car a few merged meshes. */
  private buildTrain(): { glass: THREE.MeshStandardMaterial; beam: THREE.Mesh } {
    const painted = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.25 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.12, metalness: 0.7, emissive: 0xffe2a8, emissiveIntensity: 0 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4d6, emissiveIntensity: 3 });
    const tailMat = new THREE.MeshStandardMaterial({ color: 0xff2a2a, emissive: 0xff1a1a, emissiveIntensity: 2.2 });
    painted.name = 'train-body';
    glass.name = 'train-glass';

    const col = new THREE.Color();
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: number, rx = 0): THREE.BufferGeometry => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      g.deleteAttribute('uv');
      col.setHex(color);
      const n = g.attributes.position.count;
      const c = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) c.set([col.r, col.g, col.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      return g;
    };
    const plain = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0): THREE.BufferGeometry => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      return g;
    };

    const L = CAR_LENGTH;
    const WHITE = 0xe9ecef;
    const NAVY = 0x1f3a6e;
    const YELLOW = 0xf2b705;
    const ROOF = 0x8b9199;
    const DARK = 0x1c1f24;
    for (let k = 0; k < CAR_COUNT; k++) {
      const car = new THREE.Group();
      const body: THREE.BufferGeometry[] = [
        box(2.86, 2.5, L - 0.5, 0, 2.3, 0, WHITE),
        box(2.9, 0.5, L - 0.5, 0, 1.2, 0, NAVY),
        box(2.9, 0.16, L - 0.5, 0, 1.56, 0, YELLOW),
        box(2.55, 0.3, L - 1.2, 0, 3.68, 0, ROOF),
        box(2.3, 0.55, L - 6, 0, 0.68, 0, DARK),
      ];
      const windows: THREE.BufferGeometry[] = [plain(2.9, 0.86, L - 4.4, 0, 2.72, 0)];
      for (const dz of [-L * 0.27, L * 0.27]) body.push(box(2.92, 2.05, 1.35, 0, 2.12, dz, YELLOW));
      for (const bz of [-BOGIE_HALF, BOGIE_HALF]) {
        body.push(box(2.3, 0.62, 3.2, 0, 0.36, bz, DARK));
        // Wheels showing below the skirt
        for (const wz of [-1.05, 1.05]) body.push(box(2.0, 0.84, 0.84, 0, 0.12, bz + wz, 0x2a2a2e));
      }
      if (k < CAR_COUNT - 1) body.push(box(2.3, 2.3, 0.9, 0, 2.25, L / 2 + 0.1, DARK));
      // Driving cabs at both outer ends: raked nose, windscreen, lamps
      const cabEnd = k === 0 ? -1 : k === CAR_COUNT - 1 ? 1 : 0;
      const head: THREE.BufferGeometry[] = [];
      const tail: THREE.BufferGeometry[] = [];
      if (cabEnd !== 0) {
        const zEnd = (cabEnd * (L - 0.5)) / 2;
        body.push(box(2.8, 1.5, 1.1, 0, 1.75, zEnd + cabEnd * 0.4, YELLOW));
        windows.push(plain(2.5, 1.05, 0.5, 0, 2.95, zEnd + cabEnd * 0.2, -cabEnd * 0.32));
        // Three-lamp headlight pattern at the front, two red tail lamps at the rear
        const lamps = cabEnd < 0 ? head : tail;
        for (const lx of [-0.95, 0.95]) lamps.push(plain(0.3, 0.2, 0.1, lx, 1.45, zEnd + cabEnd * 0.97));
        if (cabEnd < 0) head.push(plain(0.3, 0.2, 0.1, 0, 3.55, zEnd - 0.2));
      }
      // Pantograph on the middle car, raised to the contact wire (5.5 m above the rail top)
      if (k === 1) {
        body.push(box(1.3, 0.12, 1.6, 0, 3.9, 0, DARK));
        body.push(box(0.08, 1.75, 0.08, 0, 4.7, 0.35, DARK, 0.45));
        body.push(box(0.08, 1.0, 0.08, 0, 5.05, -0.05, DARK, -0.6));
        body.push(box(1.7, 0.07, 0.3, 0, 5.45, -0.05, DARK));
      }
      const bodyMesh = new THREE.Mesh(mergeGeometries(body)!, painted);
      bodyMesh.castShadow = true;
      car.add(bodyMesh);
      car.add(new THREE.Mesh(mergeGeometries(windows)!, glass));
      if (head.length) car.add(new THREE.Mesh(mergeGeometries(head)!, headMat));
      if (tail.length) car.add(new THREE.Mesh(mergeGeometries(tail)!, tailMat));
      this.cars.push(car);
      this.trainGroup.add(car);
    }

    // Headlight beam on the track ahead (shown after dark and in fog): a faint additive cone
    const beamGeo = new THREE.ConeGeometry(1.8, 26, 12, 1, true);
    beamGeo.rotateX(Math.PI / 2); // tip towards +Z, then moved so the tip sits at the lamps
    beamGeo.translate(0, 0, -13);
    const beam = new THREE.Mesh(
      beamGeo,
      new THREE.MeshBasicMaterial({ color: 0xfff1c8, transparent: true, opacity: 0.022, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    beam.position.set(0, 1.6, -(CAR_LENGTH - 0.5) / 2 - 0.6);
    beam.visible = false;
    beam.name = 'train-headlight-beam';
    this.cars[0].add(beam);

    const parts = 4;
    for (let i = 0; i < CAR_COUNT * parts; i++) {
      this.trainBoxes.push({ minX: 1e9, maxX: 1e9, minZ: 1e9, maxZ: 1e9, label: 'train' });
    }
    return { glass, beam };
  }
}
