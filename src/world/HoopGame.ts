import * as THREE from 'three';
import type { AudioManager } from '../audio/AudioManager';
import { FEATURES } from '../debug/features';
import { HoopHud } from '../hud/HoopHud';
import { progress } from '../save/ProgressStore';
import type { Pedestrian } from '../vehicle/Pedestrian';
import type { WalkerPhysics } from '../vehicle/WalkerPhysics';
import { BALL_R, HoopRound, PATH_HZ, PHASE_S, RELEASE_Y, type SolidBox, SPOTS, type Spot, flyShot, spotPosition } from './hoopShot';
import { getTerrainHeight } from './mapData';
import { HOOPS, type Hoop, SCHOOL, SCHOOL_LIFT } from './schoolGround';
import { RING_Y, type SchoolGround } from './SchoolGroundBuilder';

/** Best round, kept with the other maxima (ProgressStore merges `max.*` by the larger value). */
const BEST_KEY = 'max.hoops';
/** On foot within this of a ring the round is offered: the whole three-point area. */
const REACH = 7.2;

/** Something standing on the court: centre, heading and half sizes. */
export interface ParkedBody {
  x: number;
  z: number;
  heading: number;
  halfL: number;
  halfW: number;
  /** Height the ball can land on; 0: too slight to stop a ball (a bike). */
  top: number;
}

export interface HoopGameHost {
  scene: THREE.Scene;
  ground: SchoolGround;
  walker: WalkerPhysics;
  pedestrian: Pedestrian;
  audio: AudioManager;
  parked(): ParkedBody[];
  snow(): boolean;
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Rzuty do kosza on the school's court: ten shots at one of its four hoops. hoopShot.ts has the
 * rules and the ball's flight; this walks the player from spot to spot, shows the throw, the
 * ball and the net, and holds the camera behind the shooter. Nothing runs while no round does.
 */
export class HoopGame {
  private readonly hud: HoopHud;
  private readonly ball: THREE.Mesh;
  private round: HoopRound | null = null;
  private hoop: Hoop = HOOPS[0];
  private hoopIndex = 0;
  private floorY = 0;
  private readonly spot = { x: 0, z: 0, heading: 0 };
  private readonly from = { x: 0, z: 0 };
  private lastShot = -1;
  private lastPhase = '';
  private nextEvent = 0;
  private record = false;
  private paused = false;
  /** Seconds since the ball went through, for the net; NaN when it hangs still. */
  private netT = NaN;
  /** 1: the shooter's camera, 0: the game's own. */
  private blend = 0;
  private readonly camPos = new THREE.Vector3();
  private readonly camLook = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly spin = new THREE.Vector3();

  constructor(private readonly host: HoopGameHost) {
    this.ball = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_R, 20, 14),
      new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.75 })
    );
    this.ball.name = 'basketball';
    this.ball.castShadow = true;
    this.ball.visible = false;
    host.scene.add(this.ball);
    this.hud = new HoopHud({ press: () => this.press(), again: () => this.again(), leave: () => this.leave() });
  }

  get active(): boolean {
    return this.round !== null;
  }

  /** The ring the player on foot could shoot at from here, or -1. */
  private hoopNear(x: number, z: number): number {
    if (Math.abs(x - SCHOOL.x) > 30 || Math.abs(z - SCHOOL.z) > 30) return -1;
    let best = -1;
    let bestD = REACH;
    HOOPS.forEach((h, i) => {
      const d = Math.hypot(x - h.x, z - h.z);
      // From the court's side of the board only
      if (d < bestD && (x - h.x) * h.nx + (z - h.z) * h.nz > -0.2) {
        best = i;
        bestD = d;
      }
    });
    return best;
  }

  canStart(): boolean {
    if (!FEATURES.hoops || this.round || this.host.walker.pose !== 'walk') return false;
    const p = this.host.walker.state.position;
    return this.hoopNear(p.x, p.z) >= 0;
  }

  start(index = this.hoopNear(this.host.walker.state.position.x, this.host.walker.state.position.z)): void {
    if (index < 0 || this.round) return;
    this.hoopIndex = index;
    this.hoop = HOOPS[index];
    this.floorY = getTerrainHeight(this.hoop.x, this.hoop.z) + SCHOOL_LIFT;
    this.newRound();
    this.hud.show(true);
  }

  private newRound(): void {
    this.round = new HoopRound((_, aim, power) => this.fly(aim, power));
    this.lastShot = -1;
    this.lastPhase = '';
    this.record = false;
    this.hud.newRound(progress.stat(BEST_KEY));
  }

  /** Ends the round and gives the player back where they stand; the camera eases to its place. */
  leave(): void {
    if (!this.round) return;
    this.round = null;
    this.paused = false;
    this.ball.visible = false;
    this.hud.show(false);
    this.stillNet();
  }

  /** Ends everything at once: the player is being taken somewhere else. */
  abort(): void {
    this.leave();
    this.blend = 0;
  }

  private again(): void {
    if (this.round?.canRestart && !this.paused) this.newRound();
  }

  private press(): void {
    if (!this.round || this.paused) return;
    if (this.round.canRestart) this.again();
    else if (this.round.press()) this.host.audio.playBall('tick', 1);
  }

  /** A key pressed during a round; returns whether the round used it up. */
  key(code: string): boolean {
    if (!this.round) return false;
    if (code === 'Space' || code === 'KeyF') this.press();
    else if (code === 'Escape') {
      if (!this.paused) this.leave(); // under the map or the help panel Escape closes that
    } else if (this.round.over && /^(Key[WASD]|Arrow)/.test(code)) {
      if (!this.paused) this.leave();
    } else return code === 'KeyC'; // the round has its own camera
    return true;
  }

  // ---- the hoop's frame (hoopShot.ts) and the world ------------------------------------------

  private toWorld(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const h = this.hoop;
    return out.set(h.x + h.nz * x + h.nx * z, this.floorY + y, h.z - h.nx * x + h.nz * z);
  }

  private toHoop(x: number, z: number): [number, number] {
    const dx = x - this.hoop.x;
    const dz = z - this.hoop.z;
    return [dx * this.hoop.nz - dz * this.hoop.nx, dx * this.hoop.nx + dz * this.hoop.nz];
  }

  private blocked(x: number, z: number): boolean {
    for (const b of this.host.parked()) {
      const fx = -Math.sin(b.heading);
      const fz = -Math.cos(b.heading);
      const along = Math.abs((x - b.x) * fx + (z - b.z) * fz);
      const across = Math.abs((x - b.x) * fz - (z - b.z) * fx);
      if (along < b.halfL + 0.5 && across < b.halfW + 0.5) return true;
    }
    return false;
  }

  /** Where shot `i` is taken from: its spot, or the nearest place round the arc clear of a parked vehicle. */
  private chooseSpot(i: number): void {
    const s = SPOTS[i];
    const at = (spot: Spot): THREE.Vector3 => {
      const [x, z] = spotPosition(spot);
      return this.toWorld(x, 0, z, this.v);
    };
    let p = at(s);
    search: for (const dist of [s.dist, s.dist - 1.2, s.dist + 1.2]) {
      for (const turn of [0, 12, -12, 24, -24, 36, -36, 50, -50, 65, -65, 80, -80]) {
        if (Math.abs(s.angle + turn) > 75 || dist < 2.4 || dist > 7) continue;
        const q = at({ angle: s.angle + turn, dist });
        if (this.blocked(q.x, q.z)) continue;
        p = q;
        break search;
      }
    }
    this.spot.x = p.x;
    this.spot.z = p.z;
    this.spot.heading = Math.atan2(p.x - this.hoop.x, p.z - this.hoop.z);
    const w = this.host.walker.state.position;
    this.from.x = w.x;
    this.from.z = w.z;
  }

  private fly(aim: number, power: number): ReturnType<typeof flyShot> {
    const boxes: SolidBox[] = [];
    for (const b of this.host.parked()) {
      if (b.top <= 0) continue;
      const [x, z] = this.toHoop(b.x, b.z);
      if (Math.hypot(x, z) > 12) continue;
      const fx = -Math.sin(b.heading);
      const fz = -Math.cos(b.heading);
      const ax = Math.abs(fx * this.hoop.nz - fz * this.hoop.nx);
      const az = Math.abs(fx * this.hoop.nx + fz * this.hoop.nz);
      const hx = b.halfL * ax + b.halfW * az;
      const hz = b.halfL * az + b.halfW * ax;
      boxes.push({ minX: x - hx, maxX: x + hx, minY: 0, maxY: b.top, minZ: z - hz, maxZ: z + hz });
    }
    const [x, z] = this.toHoop(this.spot.x, this.spot.z);
    return flyShot(x, z, aim, power, this.releaseY(), boxes, this.host.snow() ? 0.25 : 0.74);
  }

  private releaseY(): number {
    return this.host.walker.state.position.y - this.floorY + RELEASE_Y;
  }

  // ---- every frame of a round ----------------------------------------------------------------

  /** In place of the walker's own update while a round runs. `paused`: the map, the help panel or a menu is open. */
  update(dt: number, time: number, paused: boolean): void {
    const r = this.round;
    if (!r) return;
    if (!FEATURES.hoops) {
      this.abort();
      return;
    }
    this.paused = paused;
    if (paused) return;
    r.update(dt);
    if (r.shot !== this.lastShot && !r.over) {
      this.lastShot = r.shot;
      this.chooseSpot(r.shot);
    }

    // The shooter: jogs to the spot, then faces the ring
    const { walker, pedestrian, audio } = this.host;
    const ws = walker.state;
    let speed = 0;
    if (r.phase === 'walk') {
      const k = Math.min(1, r.t / (PHASE_S.walk - 0.12));
      const e = k * k * (3 - 2 * k);
      const x = this.from.x + (this.spot.x - this.from.x) * e;
      const z = this.from.z + (this.spot.z - this.from.z) * e;
      const moved = Math.hypot(x - ws.position.x, z - ws.position.z);
      speed = dt > 0 ? Math.min(6, moved / dt) : 0;
      const course = speed > 0.8 && k < 0.7 ? Math.atan2(ws.position.x - x, ws.position.z - z) : this.spot.heading;
      const heading = ws.heading + wrap(course - ws.heading) * (1 - Math.exp(-dt * 12));
      walker.reset(x, z, heading, time, ws.position.y);
    } else if (ws.heading !== this.spot.heading || ws.position.x !== this.spot.x) {
      walker.reset(this.spot.x, this.spot.z, this.spot.heading, time, ws.position.y);
    }
    const shoot = r.over ? undefined
      : r.phase === 'throw' ? Math.min(1, r.t / PHASE_S.throw)
      : r.phase === 'flight' ? 1
      : r.phase === 'after' ? Math.max(0, 1 - r.t / 0.3)
      : 0;
    pedestrian.root.position.copy(ws.position);
    pedestrian.root.rotation.y = ws.heading;
    pedestrian.update(dt, { speed, turnRate: 0, pose: 'walk', running: speed > 2.8, shoot });

    this.updateBall(r, dt);
    this.swingNet(dt);

    if (r.phase !== this.lastPhase) {
      this.lastPhase = r.phase;
      if (r.phase === 'flight') this.nextEvent = 0;
      else if (r.phase === 'after') {
        if (r.flight!.made) audio.playRunTone('checkpoint');
        this.hud.result(r.flight!.outcome);
      } else if (r.over) {
        const best = progress.stat(BEST_KEY);
        this.record = r.made > best;
        progress.maxStat(BEST_KEY, r.made);
        audio.playRunTone(this.record ? 'record' : 'finish');
        this.hud.finish(r.made, Math.max(best, r.made), this.record);
      }
    }
    this.hud.update(r);
  }

  private updateBall(r: HoopRound, dt: number): void {
    const ball = this.ball;
    const t = r.ballTime;
    const was = this.w.copy(ball.position);
    if (Number.isNaN(t)) {
      ball.visible = !r.over;
      if (r.over) return;
      this.host.pedestrian.handsCentre(ball.position);
      if (r.phase === 'throw') {
        // The last of the push leads exactly into the flight
        const [x, z] = this.toHoop(this.spot.x, this.spot.z);
        const d = Math.hypot(x, z);
        this.toWorld(x - (x / d) * 0.25, this.releaseY(), z - (z / d) * 0.25, this.v);
        ball.position.lerp(this.v, THREE.MathUtils.smoothstep(r.t / PHASE_S.throw, 0.55, 1));
      }
      return;
    }
    const f = r.flight!;
    const i = Math.min(f.duration * PATH_HZ, t * PATH_HZ);
    const a = Math.floor(i);
    const b = Math.min(a + 1, f.path.length / 3 - 1);
    const k = i - a;
    const at = (c: number): number => f.path[a * 3 + c] + (f.path[b * 3 + c] - f.path[a * 3 + c]) * k;
    this.toWorld(at(0), at(1), at(2), ball.position);
    // Backspin about the axis across the flight
    this.spin.set(ball.position.z - was.z, 0, was.x - ball.position.x);
    if (this.spin.lengthSq() > 1e-8) ball.quaternion.premultiply(this.q.setFromAxisAngle(this.spin.normalize(), -9 * dt));
    while (this.nextEvent < f.events.length && f.events[this.nextEvent].t <= t) {
      const e = f.events[this.nextEvent++];
      this.host.audio.playBall(e.kind, Math.min(1, e.speed / 7) * (e.kind === 'floor' && this.host.snow() ? 0.35 : 1));
      if (e.kind === 'net') this.netT = 0;
    }
  }

  private setNet(stretch: number, flare: number): void {
    const nets = this.host.ground.nets;
    this.m.makeScale(flare, stretch, flare).setPosition(this.hoop.u, this.floorY + RING_Y, this.hoop.v);
    nets.setMatrixAt(this.hoopIndex, this.m);
    nets.instanceMatrix.needsUpdate = true;
  }

  private swingNet(dt: number): void {
    if (Number.isNaN(this.netT)) return;
    this.netT += dt;
    if (this.netT > 0.9) {
      this.stillNet();
      return;
    }
    const s = Math.sin(this.netT * 17) * Math.exp(-this.netT * 4.5);
    this.setNet(1 + 0.3 * s, 1 - 0.06 * s);
  }

  private stillNet(): void {
    if (Number.isNaN(this.netT)) return;
    this.netT = NaN;
    this.setNet(1, 1);
  }

  /** After the game's own camera has been placed: the view from behind the shooter, eased in and out. */
  applyCamera(camera: THREE.PerspectiveCamera, dt: number): void {
    if (!this.round && this.blend === 0) return;
    const was = this.blend;
    this.blend = THREE.MathUtils.clamp(this.blend + (this.round ? dt : -dt) / 0.55, 0, 1);
    if (this.round) {
      const dx = this.hoop.x - this.spot.x;
      const dz = this.hoop.z - this.spot.z;
      const d = Math.hypot(dx, dz) || 1;
      const fx = dx / d;
      const fz = dz / d;
      const portrait = camera.aspect < 1;
      const back = portrait ? 3.9 : 3.3;
      const side = portrait ? 0.55 : 0.85;
      const y = this.host.walker.state.position.y;
      this.v.set(this.spot.x - fx * back - fz * side, y + 2.05, this.spot.z - fz * back + fx * side);
      this.w.set(this.hoop.x - fx * d * 0.2, this.floorY + (portrait ? 2.5 : 2.75), this.hoop.z - fz * d * 0.2);
      const k = was === 0 ? 1 : 1 - Math.exp(-dt * 5);
      this.camPos.lerp(this.v, k);
      this.camLook.lerp(this.w, k);
    }
    const e = this.blend * this.blend * (3 - 2 * this.blend);
    this.m.lookAt(this.camPos, this.camLook, camera.up);
    camera.position.lerp(this.camPos, e);
    camera.quaternion.slerp(this.q.setFromRotationMatrix(this.m), e);
  }

  /** For the debug API: start at a hoop, give a shot its values, press the button, leave; returns the state. */
  debug(o: { start?: number | boolean; shoot?: [number, number]; press?: boolean; again?: boolean; leave?: boolean } = {}): Record<string, unknown> {
    if (o.start !== undefined && o.start !== false) this.start(o.start === true ? undefined : o.start);
    if (o.shoot) this.round?.shoot(o.shoot[0], o.shoot[1]);
    if (o.press) this.press();
    if (o.again) this.again();
    if (o.leave) this.leave();
    const r = this.round;
    const b = this.ball.position;
    return {
      active: this.active,
      offered: this.canStart(),
      best: progress.stat(BEST_KEY),
      blend: this.blend,
      ballVisible: this.ball.visible,
      ...(r && {
        hoop: this.hoopIndex, phase: r.phase, shot: r.shot, made: r.made, results: [...r.results], paused: this.paused,
        aim: r.marker('aim'), power: r.marker('power'), outcome: r.flight?.outcome ?? null, record: this.record,
        spot: [this.spot.x, this.spot.z], ball: [b.x, b.y, b.z],
      }),
    };
  }
}

function ballTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#c8662a';
  c.fillRect(0, 0, 128, 64);
  c.strokeStyle = '#2a1a14';
  c.lineWidth = 2.4;
  c.beginPath();
  c.moveTo(0, 32);
  c.lineTo(128, 32);
  for (const x of [0, 64, 128]) {
    c.moveTo(x, 0);
    c.lineTo(x, 64);
  }
  for (const x of [32, 96]) c.ellipse(x, 32, 17, 25, 0, 0, Math.PI * 2);
  c.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.name = 'basketball';
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
