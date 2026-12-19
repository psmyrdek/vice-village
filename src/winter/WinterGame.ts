import * as THREE from 'three';
import { type ColliderBox, getTerrainHeight, getRaisedSurfaceLift } from '../world/mapData';
import { MTB_TRAILS, pointOnTrail } from '../world/mtbTrails';
import { Slalom, type WinterSport } from './Slalom';
import { WinterHud } from './WinterHud';
import { WinterView } from './WinterView';

export type { WinterSport };

// Start below the MTB arch. Leave room to stop above the crossing and its bollards.
const START = 25;
const ground = (x: number, z: number) => getTerrainHeight(x, z) + getRaisedSurfaceLift(x, z);
const mark = () => ({ x: 0, z: 0, nx: 0, nz: 0 });

export class WinterGame {
  readonly position = new THREE.Vector3();
  heading = 0;
  active = false;
  private readonly trail = MTB_TRAILS.find(t => t.id === 'maszt')!;
  private run!: Slalom;
  private readonly view: WinterView;
  private readonly hud: WinterHud;
  private readonly best = { ski: 0, snowboard: 0 };
  private readonly a = mark();
  private readonly b = mark();
  private readonly p = mark();
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private snap = false;
  private crashed = false;
  private paused = false;
  private grade = 0;

  constructor(scene: THREE.Scene, private readonly onLeave: () => void) {
    this.view = new WinterView(scene);
    this.hud = new WinterHud(code => this.key(code));
  }

  start(sport?: WinterSport) {
    const crossing = this.trail.road.find(([, end]) => end > START);
    const end = Math.min(this.trail.length - 25, crossing ? crossing[0] - 12 : Infinity);
    this.run = new Slalom(end - START);
    this.active = true;
    this.paused = this.crashed = false;
    this.snap = this.view.root.visible = true;
    this.run.start(sport);
    this.hud.show(true);
    this.view.placeGates(this.run, this.place);
    this.move(false);
    this.hud.draw(this.run, false, 0);
  }

  stop() {
    this.active = this.view.root.visible = false;
    this.hud.show(false);
  }

  key(code: string): boolean {
    if (!this.active || this.paused) return false;
    if (code === 'Escape') this.onLeave();
    else if (code === 'KeyR' && this.run.phase !== 'choose') this.start(this.run.sport);
    else if (code === 'Enter' && (this.run.phase === 'finish' || this.crashed)) this.start();
    else if (this.run.phase === 'choose' && (code === 'Digit1' || code === 'Digit2')) this.start(code === 'Digit1' ? 'ski' : 'snowboard');
    else return false;
    return true;
  }

  /** Average the tangent across vertices so a turn cannot jerk the rider sideways. */
  private sample(distance: number, offset: number) {
    const { a, b, p, trail } = this;
    const s = START + distance;
    pointOnTrail(trail, s - 2, a);
    pointOnTrail(trail, s + 2, b);
    pointOnTrail(trail, s, p);
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    p.nx = (a.z - b.z) / length;
    p.nz = (b.x - a.x) / length;
    p.x += offset * p.nx;
    p.z += offset * p.nz;
    return p;
  }

  private place = (object: THREE.Object3D, s: number, offset: number) => {
    const p = this.sample(s, offset);
    object.position.set(p.x, ground(p.x, p.z), p.z);
    object.rotation.y = Math.atan2(-p.nz, p.nx);
  };

  private move(brake: boolean) {
    const r = this.run;
    const { x, z, nx, nz } = this.sample(r.distance, r.offset);
    this.heading = Math.atan2(-nz, nx);
    const front = ground(x + nz * 0.7, z - nx * 0.7);
    const back = ground(x - nz * 0.7, z + nx * 0.7);
    this.position.set(x, Math.max(ground(x, z), (front + back) / 2) + 0.045, z);
    this.view.rider.position.copy(this.position);
    this.view.pose(r, Math.atan2(front - back, 1.4), this.heading, brake);
    const p = this.sample(r.distance + 9, 0);
    this.grade = (this.position.y - ground(p.x, p.z)) / 9;
  }

  update(dt: number, keys: ReadonlySet<string>, paused: boolean, colliders: readonly ColliderBox[]) {
    this.paused = paused;
    const r = this.run;
    if (!this.active || paused || this.crashed || r.phase === 'choose' || r.phase === 'finish') return;
    const l = keys.has('KeyA') || keys.has('ArrowLeft');
    const d = keys.has('KeyD') || keys.has('ArrowRight');
    const brake = this.hud.braking || keys.has('KeyS') || keys.has('ArrowDown');
    const passed = r.passed;
    const steer = this.hud.steer || Number(d) - Number(l);
    // Keep collision samples closer together than the rider's diameter at full speed.
    while (dt > 0) {
      const t = Math.min(dt, 1 / 60);
      r.step(t, steer, brake, this.grade);
      dt -= t;
      if (r.phase === 'ready') continue;
      const { x, z } = this.sample(r.distance, r.offset);
      for (const c of colliders) {
        if (c.disabled || x < c.minX - 0.32 || x > c.maxX + 0.32 || z < c.minZ - 0.32 || z > c.maxZ + 0.32) continue;
        this.crashed = true;
        r.speed = 0;
        this.hud.draw(r, true, 0);
        return;
      }
    }
    if (passed !== r.passed) this.view.placeGates(r, this.place);
    this.move(brake);
    if (r.distance === r.length && (!this.best[r.sport] || this.best[r.sport] > r.score)) this.best[r.sport] = r.score;
    this.hud.draw(r, false, this.best[r.sport]);
  }

  film(camera: THREE.PerspectiveCamera, dt: number) {
    const r = this.run;
    const portrait = camera.aspect < 0.9;
    const fov = portrait ? 74 : 62;
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    const rear = this.sample(r.distance - (portrait ? 6 : 4.7), r.offset * 0.42);
    const alpha = this.snap ? 1 : 1 - Math.exp(-13 * dt);
    this.eye.set(rear.x, Math.max(ground(rear.x, rear.z), this.position.y) + 2.4, rear.z);
    camera.position.lerp(this.eye, alpha);
    const ahead = this.sample(r.distance + 5.5, r.offset * 0.35);
    this.target.set(ahead.x, ground(ahead.x, ahead.z) + 1.15, ahead.z);
    this.look.lerp(this.target, alpha);
    camera.up.set(0, 1, 0);
    camera.lookAt(this.look);
    this.snap = false;
  }

  debugState() {
    if (!this.active) return null;
    const r = this.run;
    return {
      phase: this.crashed ? 'crash' : r.phase, sport: r.sport, distance: r.distance, length: r.length,
      time: r.time, speed: r.speed, offset: r.offset, gates: r.gates.length, passed: r.passed,
      missed: r.missed, next: r.gates[r.passed] ?? null, score: r.score, best: this.best[r.sport],
    };
  }
}
