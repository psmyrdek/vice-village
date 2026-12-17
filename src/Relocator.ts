import * as THREE from 'three';
import { QUALITY } from './quality';
import { getWheelSurfaceY } from './world/mapData';
import { warmScene } from './world/textureWarm';
import type { ColliderBox } from './world/mapData';

export type RelocationKind = 'match' | 'race' | 'jump' | 'trails' | 'reset' | 'resume';

/** A jump under way (see Relocator.start()). */
export interface Relocation {
  kind: RelocationKind;
  /** Desktop map jumps: the camera lifts off before the frost closes and comes down after. */
  flight: boolean;
  phase: 'cover' | 'hold' | 'reveal';
  /** Seconds in the current phase. */
  t: number;
  /** How frosted the view is (0..1). */
  veil: number;
  /** The veil when the cover began (a jump taken over mid-reveal frosts over from there). */
  veilFrom: number;
  /** A fully frosted frame was drawn: the hold may begin. */
  coverDone: boolean;
  /** The mover is at the destination. */
  arrived: boolean;
  /** Seconds spent waiting for the world. */
  held: number;
  destX: number;
  destY: number;
  destZ: number;
  destHeading: number;
  /** Puts the mover at the destination (once, when the view is covered). */
  arrive: (r: Relocation) => void;
  /** Called once the world around the destination is built, before the reveal. */
  settle?: (r: Relocation) => void;
  startX: number;
  startY: number;
  startZ: number;
  startHeading: number;
  /** Camera pose the flight leaves from (cover) or comes down from (reveal). */
  fromPos: THREE.Vector3;
  fromQuat: THREE.Quaternion;
  cruiseAlt: number;
}

export interface RelocationSpec {
  kind: RelocationKind;
  destX: number;
  destZ: number;
  destY: number;
  destHeading: number;
  arrive: (r: Relocation) => void;
  settle?: (r: Relocation) => void;
}

export interface RelocatorHost {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  getActivePosition: () => THREE.Vector3;
  getCamHeading: () => number;
  setCamHeading: (h: number) => void;
  getCamFov: () => number;
  setCamFov: (fov: number) => void;
  resetCamCollision: () => void;
  isWorldReady: (x: number, z: number, radius: number) => boolean;
  updateCamera: (dt: number, elapsed: number, colliders: ColliderBox[]) => void;
  setCarDropOffset: (y: number) => void;
  onBeforeStart: () => void;
  onFlightStart: () => void;
  onArrive: (r: Relocation) => void;
  onFinish: (r: Relocation) => void;
}

const RELOC_COVER_FLIGHT = 0.5;
const RELOC_COVER_PLACE = 0.22;
const RELOC_REVEAL_FLIGHT = 0.8;
const RELOC_REVEAL_PLACE = 0.45;
export const RELOC_READY_RADIUS = 900;
const RELOC_HOLD_CAP = QUALITY.name === 'mobile' ? 5 : 3.5;

/**
 * Manages smooth relocations / map jumps: cover frost (with desktop lift-off flight),
 * world-streaming hold, GPU scene warming, reveal descent with draped touchdown ring, and cleanup.
 */
export class Relocator {
  private _current: Relocation | null = null;
  private _frozen = false;

  private readonly ring: THREE.Mesh;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly ringBase: Float32Array;

  private readonly mat = new THREE.Matrix4();
  private readonly eye = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();

  constructor(private readonly host: RelocatorHost) {
    // Expanding ground ring where the mover touches down after a flown map jump
    const ringGeo = new THREE.RingGeometry(1.8, 2.35, 48);
    ringGeo.rotateX(-Math.PI / 2);
    this.ringBase = Float32Array.from(ringGeo.attributes.position.array as ArrayLike<number>);
    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ring = new THREE.Mesh(ringGeo, this.ringMat);
    this.ring.visible = false;
    this.ring.frustumCulled = false; // its vertices move every frame
    this.host.scene.add(this.ring);
  }

  public get current(): Relocation | null { return this._current; }
  public get active(): boolean { return this._current !== null; }
  public get frozen(): boolean { return this._frozen; }

  public freeze(on: boolean): void {
    this._frozen = on && this._current !== null;
  }

  public ringDebug(r: Relocation): { opacity: number; radius: number } | null {
    if (!this.ring.visible) return null;
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    return {
      opacity: r2(this.ringMat.opacity),
      radius: r2(2.35 * (0.7 + THREE.MathUtils.clamp(r.t / RELOC_REVEAL_FLIGHT, 0, 1) * 2.6)),
    };
  }

  /**
   * Starts (or takes over) a relocation. A new jump while one runs takes over its destination:
   * during cover it flies on, during hold the mover goes to the new place at once, during
   * reveal the view frosts over again from where it is.
   */
  public start(spec: RelocationSpec): void {
    this.host.onBeforeStart();
    const flight = (spec.kind === 'jump' || spec.kind === 'trails') && QUALITY.name === 'desktop';
    const cur = this._current;
    if (cur) {
      Object.assign(cur, spec, { arrived: false, settle: spec.settle });
      if (cur.phase === 'hold') {
        cur.t = 0;
        this.arrive(cur);
      } else if (cur.phase === 'reveal') {
        this.endTouchdown(cur);
        cur.phase = 'cover';
        cur.flight = false;
        cur.t = 0;
        cur.coverDone = false;
        cur.veilFrom = cur.veil;
      }
      return;
    }
    const start = this.host.getActivePosition();
    const hopDist = Math.hypot(spec.destX - start.x, spec.destZ - start.z);
    this._current = {
      ...spec,
      flight,
      phase: 'cover',
      t: 0,
      veil: 0,
      veilFrom: 0,
      coverDone: false,
      arrived: false,
      held: 0,
      startX: start.x,
      startY: start.y,
      startZ: start.z,
      startHeading: this.host.getCamHeading(),
      fromPos: this.host.camera.position.clone(),
      fromQuat: this.host.camera.quaternion.clone(),
      cruiseAlt: Math.max(start.y, spec.destY) + THREE.MathUtils.clamp(68 + hopDist * 0.035, 72, 135),
    };
    if (flight) this.host.onFlightStart();
    this.ring.visible = false;
  }

  private arrive(r: Relocation): void {
    this.host.onArrive(r);
    r.arrived = true;
    this.host.setCamHeading(r.destHeading);
    this.host.resetCamCollision();
  }

  private lookQuat(eye: THREE.Vector3, target: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
    this.mat.lookAt(eye, target, this.host.camera.up);
    return out.setFromRotationMatrix(this.mat);
  }

  /** Advances the jump: camera, veil, world wait; ends it when the view is clear. */
  public update(dt: number, elapsed: number, colliders: ColliderBox[]): void {
    const r = this._current;
    if (!r) return;
    const step = this._frozen ? 0 : dt;
    r.t += step;
    const smooth = (u: number): number => {
      const c = THREE.MathUtils.clamp(u, 0, 1);
      return c * c * (3 - 2 * c);
    };

    const cam = this.host.camera;
    if (r.phase === 'cover') {
      const dur = r.flight ? RELOC_COVER_FLIGHT : RELOC_COVER_PLACE;
      const k = smooth(r.t / dur);
      const v = r.flight ? smooth((r.t - dur * 0.3) / (dur * 0.7)) : k;
      r.veil = r.veilFrom + (1 - r.veilFrom) * v;
      if (r.flight) {
        this.eye.set(r.startX + Math.sin(r.startHeading) * 20, r.cruiseAlt, r.startZ + Math.cos(r.startHeading) * 20);
        this.lookQuat(this.eye, this.target.set(r.startX, r.startY, r.startZ), this.quat);
        cam.position.lerpVectors(r.fromPos, this.eye, k);
        cam.quaternion.slerpQuaternions(r.fromQuat, this.quat, k);
        this.host.setCamFov(THREE.MathUtils.lerp(60, 72, k));
      } else {
        this.host.updateCamera(step, elapsed, colliders);
      }
      if (r.t >= dur && !this._frozen) {
        r.veil = 1;
        if (r.coverDone) {
          r.phase = 'hold';
          r.t = 0;
          if (!r.arrived) this.arrive(r);
        }
        r.coverDone = true;
      }
    } else if (r.phase === 'hold') {
      r.veil = 1;
      r.held += step;
      const ready = this.host.isWorldReady(r.destX, r.destZ, RELOC_READY_RADIUS);
      if ((ready || r.t >= RELOC_HOLD_CAP) && !this._frozen) {
        r.settle?.(r);
        warmScene(this.host.scene);
        r.phase = 'reveal';
        r.t = 0;
        this.host.setCamHeading(r.destHeading);
        this.host.resetCamCollision();
        const fwdX = -Math.sin(r.destHeading);
        const fwdZ = -Math.cos(r.destHeading);
        r.fromPos.set(r.destX - fwdX * 22, r.cruiseAlt, r.destZ - fwdZ * 22);
        this.lookQuat(r.fromPos, this.target.set(r.destX, r.destY, r.destZ), r.fromQuat);
      }
    } else {
      const dur = r.flight ? RELOC_REVEAL_FLIGHT : RELOC_REVEAL_PLACE;
      const u = THREE.MathUtils.clamp(r.t / dur, 0, 1);
      r.veil = 1 - smooth(r.t / (r.flight ? dur * 0.7 : dur));
      this.host.updateCamera(step, elapsed, colliders);
      if (r.flight) {
        const k = 1 - Math.pow(1 - u, 3);
        cam.position.lerpVectors(r.fromPos, cam.position, k);
        cam.quaternion.slerpQuaternions(r.fromQuat, cam.quaternion, k);
        this.host.setCamFov(THREE.MathUtils.lerp(72, 60, k));
        const drop = Math.max(0, 1 - u * 1.4);
        this.host.setCarDropOffset(drop * drop * 0.55);
      } else {
        cam.position.y += (1 - u) * (1 - u) * 1.6;
      }
      if (r.flight) this.updateTouchdownRing(r, u);
      if (u >= 1) this.finish();
    }

    const fov = this.host.getCamFov();
    if (r.flight && Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }

  private updateTouchdownRing(r: Relocation, u: number): void {
    const scale = 0.7 + u * 2.6;
    const pos = this.ring.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const base = this.ringBase;
    for (let i = 0; i < base.length; i += 3) {
      const x = base[i] * scale;
      const z = base[i + 2] * scale;
      arr[i] = x;
      arr[i + 1] = getWheelSurfaceY(r.destX + x, r.destZ + z, true, r.destY) - r.destY + 0.06;
      arr[i + 2] = z;
    }
    pos.needsUpdate = true;
    this.ring.position.set(r.destX, r.destY, r.destZ);
    this.ring.visible = true;
    this.ringMat.opacity = Math.sin(u * Math.PI) * 0.75;
  }

  private endTouchdown(r: Relocation): void {
    this.ring.visible = false;
    if (r.flight) this.host.setCarDropOffset(0);
  }

  /** The view is clear: control comes back (also: a debug scene ends a jump at once). */
  public finish(): void {
    const r = this._current;
    if (!r) return;
    if (!r.arrived) this.arrive(r);
    this.endTouchdown(r);
    this._current = null;
    this._frozen = false;
    if (r.flight) {
      this.host.setCamFov(60);
      this.host.camera.fov = 60;
      this.host.camera.updateProjectionMatrix();
    }
    this.host.setCamHeading(r.destHeading);
    this.host.resetCamCollision();
    this.host.onFinish(r);
  }
}
