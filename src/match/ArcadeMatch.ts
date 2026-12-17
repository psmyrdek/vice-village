/**
 * A match under way: steps the simulation at its fixed rate, draws it, films it and shows its HUD.
 * What the match changes in the rest of the game (the mover, parked vehicles, villagers,
 * floodlights) is done and undone by beginMatch() / endMatch() in main.ts.
 */
import * as THREE from 'three';
import { FOOTBALL_PITCH } from '../world/mapData';
import { MatchHud } from '../hud/MatchHud';
import { drawFixture, type Fixture } from './fixture';
import { STEP, type MatchEvent } from './MatchSim';
import { MatchView } from './MatchView';

export interface MatchOptions {
  seed?: number;
  /** Index into OPPONENTS. */
  opponent?: number;
  half?: 1 | 2;
  /** Seconds played in that half. */
  clock?: number;
  score?: [number, number];
  /** Show the keys and wait for the player before the kick-off (not on touch screens). Default true. */
  controls?: boolean;
}

export interface MatchControls {
  /** Screen space: x right, y up, length 0..1. */
  x: number;
  y: number;
  sprint: boolean;
}

export class ArcadeMatch {
  public onEvent?: (event: MatchEvent) => void;
  public readonly hud = new MatchHud();
  private readonly view = new MatchView();
  private fixture: Fixture | null = null;
  private acc = 0;
  private elapsed = 0;
  private lastOpponent = -1;
  private held = false;
  /** What the camera follows, and where the streaming and the near shadows are centred (pitch frame). */
  private fx = 0;
  private fz = 0;
  private ax = 0;
  private az = 0;
  private lastHalf = 1;
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly input = { x: 0, z: 0, sprint: false };

  constructor(scene: THREE.Scene) {
    scene.add(this.view.group);
  }

  public get active(): boolean {
    return this.fixture !== null;
  }

  public get current(): Fixture | null {
    return this.fixture;
  }

  public get over(): boolean {
    return this.fixture?.sim.phase === 'full';
  }

  /** The keys are on show: nothing moves until kickOff(). Touch screens have their buttons instead. */
  public get waiting(): boolean {
    return this.active && this.held && !document.documentElement.classList.contains('touch-ui');
  }

  public kickOff(): void {
    this.held = false;
    this.hud.setControls(false);
  }

  /** A new draw. (x, z): where the player stands, in the world. */
  public start(x: number, z: number, opts: MatchOptions = {}): void {
    const seed = opts.seed ?? Math.floor(Math.random() * 2 ** 31);
    let f = drawFixture(seed, opts.opponent);
    // Never the same opponent twice running
    for (let k = 1; opts.seed === undefined && opts.opponent === undefined && f.opponent === this.lastOpponent; k++) f = drawFixture(seed + k);
    this.lastOpponent = f.opponent;
    if (opts.half !== undefined || opts.clock !== undefined) f.sim.setClock(opts.half ?? 1, opts.clock ?? 0);
    if (opts.score) [f.sim.score[0], f.sim.score[1]] = opts.score;
    const again = this.active;
    this.fixture = f;
    this.acc = 0;
    this.lastHalf = f.sim.half;
    this.fx = this.fz = 0;
    if (!again) [this.ax, this.az] = this.toPitch(x, z);
    this.view.dress(f.kits, f.seed);
    this.view.group.visible = true;
    this.view.update(f.sim, 1, 0, 0);
    this.hud.show(f);
    // Another match straight after one: the player knows the keys
    this.held = !again && opts.controls !== false;
    this.hud.setControls(this.held);
  }

  /** Debug switch `match`: the players are not drawn. */
  public setDrawn(on: boolean): void {
    this.view.group.visible = on && this.active;
  }

  public stop(): void {
    if (!this.fixture) return;
    this.fixture = null;
    this.kickOff();
    this.view.group.visible = false;
    this.hud.hide();
  }

  public toPitch(x: number, z: number): [number, number] {
    const fp = FOOTBALL_PITCH;
    const dx = x - fp.cx;
    const dz = z - fp.cz;
    return [dx * fp.cosR - dz * fp.sinR, dx * fp.sinR + dz * fp.cosR];
  }

  /** The middle of the action for everything that is centred on the player, never far from the touchline. */
  public anchor(): [number, number] {
    return FOOTBALL_PITCH.toWorld(this.ax, this.az);
  }

  /** Beside the pitch, level with the action, on the side the stands are not. */
  public exitSpot(): [number, number] {
    return FOOTBALL_PITCH.toWorld(THREE.MathUtils.clamp(this.ax, -38, 38), FOOTBALL_PITCH.halfW - 2.4);
  }

  public update(dt: number, paused: boolean, controls: MatchControls, grip: number, snow: boolean): void {
    const f = this.fixture;
    if (!f) return;
    const sim = f.sim;
    sim.grip = grip;
    sim.snow = snow;
    if (!paused) {
      const i = this.input;
      const d = sim.dir(0);
      // From the side (landscape) right is +x; from behind (portrait) up is where the team attacks
      if (this.portrait) {
        i.x = controls.y * d;
        i.z = controls.x * d;
      } else {
        i.x = controls.x;
        i.z = -controls.y;
      }
      i.sprint = controls.sprint;
      this.acc += dt;
      for (; this.acc >= STEP; this.acc -= STEP) sim.step(i);
      this.elapsed += dt;
      for (const e of sim.events) this.onEvent?.(e);
      sim.events.length = 0;
    }
    if (sim.half !== this.lastHalf) {
      this.lastHalf = sim.half;
      this.fx = this.fz = 0;
    }
    this.view.update(sim, paused ? 1 : this.acc / STEP, paused ? 0 : dt, this.elapsed);
    this.hud.update(f);
    const k = 1 - Math.exp(-dt * 0.8);
    this.ax += (THREE.MathUtils.clamp(sim.ball.x, -20, 20) - this.ax) * k;
    this.az += (THREE.MathUtils.clamp(sim.ball.z, -8, 8) - this.az) * k;
  }

  private readonly man = new THREE.Vector3();

  private get portrait(): boolean {
    return window.innerHeight > window.innerWidth;
  }

  public film(camera: THREE.PerspectiveCamera, dt: number): void {
    const sim = this.fixture!.sim;
    const b = sim.ball;
    const d = sim.dir(0);
    const k = dt > 0 ? 1 - Math.exp(-dt * 2.4) : 0;
    let fov: number;
    if (this.portrait) {
      // Behind the team, looking the way it attacks, the ball above the thumbs
      const tx = THREE.MathUtils.clamp(b.x * d + 5, -34, 37) * d;
      this.fx += (tx - this.fx) * k;
      this.fz += (THREE.MathUtils.clamp(b.z, -17, 17) - this.fz) * k;
      this.eye.set(this.fx - 33 * d, 27, this.fz * 0.94);
      this.look.set(this.fx - 5 * d, 0, this.fz);
      fov = 52;
    } else {
      this.fx += (THREE.MathUtils.clamp(b.x + b.vx * 0.25, -32, 32) - this.fx) * k;
      this.fz += (THREE.MathUtils.clamp(b.z, -18, 20) - this.fz) * k;
      this.eye.set(this.fx * 0.96, 17.5, this.fz + 31);
      this.look.set(this.fx, 0, this.fz + 1.5);
      fov = 37;
    }
    const fp = FOOTBALL_PITCH;
    const [ex, ez] = fp.toWorld(this.eye.x, this.eye.z);
    const [lx, lz] = fp.toWorld(this.look.x, this.look.z);
    camera.position.set(ex, fp.padY + this.eye.y, ez);
    camera.up.set(0, 1, 0);
    camera.lookAt(lx, fp.padY + this.look.y, lz);
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    // The player's man stays theirs when the ball, and the view with it, has gone elsewhere
    const [mx, mz] = fp.toWorld(sim.active.x, sim.active.z);
    camera.updateMatrixWorld();
    const man = this.man.set(mx, fp.padY + 0.9, mz).applyMatrix4(camera.matrixWorldInverse);
    const t = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * Math.max(0.5, -man.z);
    this.hud.pointTo(man.x / (t * camera.aspect), man.z < 0 ? man.y / t : -2);
  }

  /** For the debug API. */
  public debugState() {
    const f = this.fixture;
    if (!f) return null;
    const s = f.sim;
    const r = (v: number): number => Math.round(v * 100) / 100;
    return {
      seed: f.seed, home: f.names[0], away: f.names[1], kits: f.kits,
      score: [...s.score], shots: [...s.shots], half: s.half, clock: r(s.clock), phase: s.phase, waiting: this.waiting, dir: s.dir(0),
      hasBall: s.hasBall, active: s.active.n, owner: s.owner ? [s.owner.team, s.owner.n] : null,
      ball: [r(s.ball.x), r(s.ball.y), r(s.ball.z)],
      players: s.players.map((p) => [p.team, p.n, r(p.x), r(p.z)]),
    };
  }
}
