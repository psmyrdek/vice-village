import * as THREE from 'three';
import { getWaterSurfaceY as getZywieckieSurfaceY } from '../world/lakeWater';
import { getWaterFloorY, waterBodyAt } from '../world/mapData';

/** Visible water surface at (x, z): Jezioro Międzybrodzkie and the reservoir on Żar have their own still levels. */
function getWaterSurfaceY(x: number, z: number, t: number): number {
  if (waterBodyAt(x, z) !== 'zywieckie') {
    const y = getWaterFloorY(x, z, 0.35);
    if (y > -Infinity) return y;
  }
  return getZywieckieSurfaceY(x, z, t);
}

/**
 * Pooled water effects for the lake: flying spray droplets and flat foam patches riding the
 * surface (boat wake, swimmer splashes). Two instanced meshes, additive blending, so a
 * particle fades out by darkening its instance colour to black. No allocation per frame.
 */
const MAX_SPRAY = 360;
const MAX_FOAM = 320;

export class WaterFx {
  public readonly group = new THREE.Group();

  private readonly spray: THREE.InstancedMesh;
  private readonly foam: THREE.InstancedMesh;

  // Spray: position, velocity, age, life, size
  private readonly sp = new Float32Array(MAX_SPRAY * 3);
  private readonly sv = new Float32Array(MAX_SPRAY * 3);
  private readonly sAge = new Float32Array(MAX_SPRAY);
  private readonly sLife = new Float32Array(MAX_SPRAY);
  private readonly sSize = new Float32Array(MAX_SPRAY);
  private sNext = 0;

  // Foam: x, z, drift velocity, yaw, base size (w, l), growth, age, life, brightness
  private readonly fp = new Float32Array(MAX_FOAM * 2);
  private readonly fv = new Float32Array(MAX_FOAM * 2);
  private readonly fYaw = new Float32Array(MAX_FOAM);
  private readonly fW = new Float32Array(MAX_FOAM);
  private readonly fL = new Float32Array(MAX_FOAM);
  private readonly fGrow = new Float32Array(MAX_FOAM);
  private readonly fAge = new Float32Array(MAX_FOAM);
  private readonly fLife = new Float32Array(MAX_FOAM);
  private readonly fBright = new Float32Array(MAX_FOAM);
  private fNext = 0;

  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly pos = new THREE.Vector3();
  private readonly scl = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  /** 0..1 scene brightness so foam does not glow at night. */
  private light = 1;

  constructor() {
    const sprayMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.spray = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.1, 0), sprayMat, MAX_SPRAY);
    this.spray.frustumCulled = false;

    // Soft round foam blob drawn into a small canvas
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(canvas);
    const foamGeo = new THREE.PlaneGeometry(1, 1);
    foamGeo.rotateX(-Math.PI / 2);
    const foamMat = new THREE.MeshBasicMaterial({
      map: tex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.foam = new THREE.InstancedMesh(foamGeo, foamMat, MAX_FOAM);
    this.foam.frustumCulled = false;

    for (let i = 0; i < MAX_SPRAY; i++) {
      this.spray.setMatrixAt(i, this.hidden);
      this.spray.setColorAt(i, this.col.setRGB(0, 0, 0));
    }
    for (let i = 0; i < MAX_FOAM; i++) {
      this.foam.setMatrixAt(i, this.hidden);
      this.foam.setColorAt(i, this.col.setRGB(0, 0, 0));
    }
    this.group.add(this.foam, this.spray);
  }

  public setLight(level: number): void {
    this.light = THREE.MathUtils.clamp(level, 0.15, 1);
  }

  public emitSpray(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size = 1,
    life = 0.7
  ): void {
    const i = this.sNext;
    this.sNext = (this.sNext + 1) % MAX_SPRAY;
    this.sp[i * 3] = x;
    this.sp[i * 3 + 1] = y;
    this.sp[i * 3 + 2] = z;
    this.sv[i * 3] = vx;
    this.sv[i * 3 + 1] = vy;
    this.sv[i * 3 + 2] = vz;
    this.sAge[i] = 0;
    this.sLife[i] = life;
    this.sSize[i] = size;
  }

  /**
   * A flat foam patch on the surface: `width` x `length` metres along `yaw`, drifting with
   * (vx, vz), growing by `grow` (fraction per second) and fading over `life` seconds.
   */
  public emitFoam(
    x: number,
    z: number,
    yaw: number,
    width: number,
    length: number,
    vx = 0,
    vz = 0,
    grow = 0.6,
    life = 3,
    brightness = 0.8
  ): void {
    const i = this.fNext;
    this.fNext = (this.fNext + 1) % MAX_FOAM;
    this.fp[i * 2] = x;
    this.fp[i * 2 + 1] = z;
    this.fv[i * 2] = vx;
    this.fv[i * 2 + 1] = vz;
    this.fYaw[i] = yaw;
    this.fW[i] = width;
    this.fL[i] = length;
    this.fGrow[i] = grow;
    this.fAge[i] = 0;
    this.fLife[i] = life;
    this.fBright[i] = brightness;
  }

  /** Ring of droplets and a foam ring, e.g. someone jumping in or a hull slamming down. */
  public splash(x: number, z: number, t: number, strength = 1): void {
    const y = getWaterSurfaceY(x, z, t);
    const n = Math.round(10 + strength * 14);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.4;
      const sp = (0.8 + Math.random() * 1.6) * strength;
      this.emitSpray(x, y + 0.05, z, Math.cos(a) * sp, 1.6 + Math.random() * 2.4 * strength, Math.sin(a) * sp, 0.9 + strength * 0.5, 0.6 + Math.random() * 0.4);
    }
    this.emitFoam(x, z, Math.random() * 3, 1.2 * strength + 0.6, 1.2 * strength + 0.6, 0, 0, 0.9, 2.2, 0.9);
  }

  public update(dt: number, t: number): void {
    // The instance buffers are re-uploaded only when some live particle actually wrote
    // into them this frame; with everything dead (dry road) there is nothing to upload.
    let sprayDirty = false;
    const s = this.spray;
    for (let i = 0; i < MAX_SPRAY; i++) {
      if (this.sAge[i] >= this.sLife[i]) continue;
      this.sAge[i] += dt;
      const k = this.sAge[i] / this.sLife[i];
      if (k >= 1) {
        s.setMatrixAt(i, this.hidden);
        sprayDirty = true;
        continue;
      }
      sprayDirty = true;
      const o = i * 3;
      this.sv[o + 1] -= 9.8 * dt;
      this.sv[o] *= 1 - 0.8 * dt;
      this.sv[o + 2] *= 1 - 0.8 * dt;
      this.sp[o] += this.sv[o] * dt;
      this.sp[o + 1] += this.sv[o + 1] * dt;
      this.sp[o + 2] += this.sv[o + 2] * dt;
      const sz = this.sSize[i] * (0.6 + k * 1.4);
      this.pos.set(this.sp[o], this.sp[o + 1], this.sp[o + 2]);
      this.scl.set(sz, sz, sz);
      this.m.compose(this.pos, this.q.identity(), this.scl);
      s.setMatrixAt(i, this.m);
      const b = (1 - k) * this.light;
      s.setColorAt(i, this.col.setRGB(b, b, b));
    }
    if (sprayDirty) {
      s.instanceMatrix.needsUpdate = true;
      if (s.instanceColor) s.instanceColor.needsUpdate = true;
    }

    let foamDirty = false;
    const f = this.foam;
    for (let i = 0; i < MAX_FOAM; i++) {
      if (this.fAge[i] >= this.fLife[i]) continue;
      this.fAge[i] += dt;
      const k = this.fAge[i] / this.fLife[i];
      if (k >= 1) {
        f.setMatrixAt(i, this.hidden);
        foamDirty = true;
        continue;
      }
      foamDirty = true;
      const o = i * 2;
      this.fv[o] *= 1 - 0.6 * dt;
      this.fv[o + 1] *= 1 - 0.6 * dt;
      this.fp[o] += this.fv[o] * dt;
      this.fp[o + 1] += this.fv[o + 1] * dt;
      const x = this.fp[o];
      const z = this.fp[o + 1];
      const g = 1 + this.fGrow[i] * this.fAge[i];
      this.pos.set(x, getWaterSurfaceY(x, z, t) + 0.03, z);
      this.q.setFromAxisAngle(this.up, this.fYaw[i]);
      this.scl.set(this.fW[i] * g, 1, this.fL[i] * g);
      this.m.compose(this.pos, this.q, this.scl);
      f.setMatrixAt(i, this.m);
      // Quick fade-in, long fade-out
      const fade = Math.min(1, k * 8) * (1 - k) * (1 - k);
      const b = fade * this.fBright[i] * this.light;
      f.setColorAt(i, this.col.setRGB(b, b, b));
    }
    if (foamDirty) {
      f.instanceMatrix.needsUpdate = true;
      if (f.instanceColor) f.instanceColor.needsUpdate = true;
    }
  }
}
