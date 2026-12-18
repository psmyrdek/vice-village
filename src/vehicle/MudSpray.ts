import * as THREE from 'three';

const GRAVITY = 9.81;

/**
 * Clods of mud and torn turf flung off spinning or sliding tyres on soft ground.
 * Unlike smoke these are solid bits on ballistic arcs: they fly up and back in a rooster
 * tail, fall, and stay on the ground for a moment before shrinking away.
 */
export class MudSpray {
  public readonly mesh: THREE.InstancedMesh;

  private readonly max: number;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly spin: Float32Array;
  private readonly rot: Float32Array;
  private readonly scale: Float32Array;
  private readonly groundY: Float32Array;
  /** < 0: free slot; while flying counts up from 0; after landing counts the time on the ground. */
  private readonly age: Float32Array;
  private readonly landed: Uint8Array;
  private cursor = 0;
  private carry = 0;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor(max = 500) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.spin = new Float32Array(max * 3);
    this.rot = new Float32Array(max * 3);
    this.scale = new Float32Array(max);
    this.groundY = new Float32Array(max);
    this.age = new Float32Array(max).fill(-1);
    this.landed = new Uint8Array(max);

    const geo = new THREE.IcosahedronGeometry(0.05, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < max; i++) {
      this.mesh.setMatrixAt(i, hidden);
      this.mesh.setColorAt(i, this.color.set(0x4a3523));
    }
    this.mesh.visible = false;
  }

  /**
   * Throws mud from one tyre contact point this frame.
   * @param dirX,dirZ direction the tyre throws the mud (unit, horizontal)
   * @param carVx,carVz velocity of the car, partly inherited by the clods
   * @param intensity 0..1
   * @param dry pale dry grit (trail dirt in the dry) instead of wet mud and turf
   */
  public emit(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirZ: number,
    carVx: number,
    carVz: number,
    intensity: number,
    dt: number,
    dry = false,
    powder = false
  ): void {
    if (intensity <= 0.02) return;
    this.carry += (25 + 95 * intensity) * dt;
    const n = Math.floor(this.carry);
    this.carry -= n;
    const r = Math.random;
    for (let k = 0; k < n; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.max;
      const i3 = i * 3;
      this.pos[i3] = x + (r() - 0.5) * 0.25;
      this.pos[i3 + 1] = y + 0.05;
      this.pos[i3 + 2] = z + (r() - 0.5) * 0.25;
      // A fan behind the tyre: mostly back and up, with a wide sideways scatter
      const throwSpeed = (2.5 + r() * 6.5) * (0.5 + 0.5 * intensity);
      const side = (r() - 0.5) * 1.1;
      this.vel[i3] = carVx * 0.45 + (dirX - dirZ * side) * throwSpeed;
      this.vel[i3 + 1] = 1.5 + r() * r() * 6 * (0.5 + 0.5 * intensity);
      this.vel[i3 + 2] = carVz * 0.45 + (dirZ + dirX * side) * throwSpeed;
      this.spin[i3] = (r() - 0.5) * 16;
      this.spin[i3 + 1] = (r() - 0.5) * 16;
      this.spin[i3 + 2] = (r() - 0.5) * 16;
      // Mostly small spatter, the odd big clod
      this.scale[i] = 0.5 + r() * r() * 2.6;
      this.groundY[i] = y;
      this.age[i] = 0;
      this.landed[i] = 0;
      // Wet brown earth, with some bits of torn grass; dry trail dirt is pale grit (`dry`)
      if (powder) {
        this.color.setRGB(0.76, 0.85, 0.97);
        this.scale[i] *= 0.64;
      } else if (dry) {
        const v = 0.8 + r() * 0.4;
        this.color.setRGB(0.5 * v, 0.4 * v, 0.29 * v);
        this.scale[i] *= 0.55;
      } else if (r() < 0.22) this.color.setRGB(0.16 + r() * 0.06, 0.3 + r() * 0.1, 0.1);
      else {
        const v = 0.75 + r() * 0.5;
        this.color.setRGB(0.25 * v, 0.17 * v, 0.1 * v);
      }
      this.mesh.setColorAt(i, this.color);
    }
    if (n > 0 && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /**
   * One-shot ballistic debris burst for collisions:
   *  - 'plaster': pale masonry / concrete chunks off a building wall
   *  - 'sparks': bright warm-gold metallic flecks off poles, signs, lamps, guardrails
   *  - 'wood': dark bark & splinter bits off a tree trunk
   */
  public burstImpact(
    x: number,
    y: number,
    z: number,
    nx: number,
    nz: number,
    carVx: number,
    carVz: number,
    kind: 'plaster' | 'sparks' | 'wood',
    intensity: number
  ): void {
    const str = Math.max(0.15, Math.min(1, intensity));
    const count = Math.round((kind === 'sparks' ? 14 : 18) * (0.45 + 0.55 * str));
    const r = Math.random;
    for (let k = 0; k < count; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.max;
      const i3 = i * 3;
      this.pos[i3] = x + (r() - 0.5) * 0.45;
      this.pos[i3 + 1] = y + (r() - 0.3) * 0.5;
      this.pos[i3 + 2] = z + (r() - 0.5) * 0.45;

      const throwSpeed = (kind === 'sparks' ? 4.5 + r() * 8.5 : 2.2 + r() * 5.8) * (0.5 + 0.5 * str);
      const side = (r() - 0.5) * 1.8;
      this.vel[i3] = carVx * 0.25 + (nx - nz * side) * throwSpeed;
      this.vel[i3 + 1] = (kind === 'sparks' ? 2.2 : 1.8) + r() * 4.5 * (0.5 + 0.5 * str);
      this.vel[i3 + 2] = carVz * 0.25 + (nz + nx * side) * throwSpeed;
      this.spin[i3] = (r() - 0.5) * 20;
      this.spin[i3 + 1] = (r() - 0.5) * 20;
      this.spin[i3 + 2] = (r() - 0.5) * 20;
      this.groundY[i] = y - 0.7;
      this.age[i] = 0;
      this.landed[i] = 0;

      if (kind === 'sparks') {
        this.scale[i] = 0.35 + r() * 0.45;
        this.color.setRGB(1.0, 0.72 + r() * 0.28, 0.18 + r() * 0.25);
      } else if (kind === 'plaster') {
        this.scale[i] = 0.65 + r() * r() * 2.1;
        const v = 0.68 + r() * 0.28;
        if (r() < 0.25) this.color.setRGB(0.62 * v, 0.34 * v, 0.26 * v); // brick chip
        else this.color.setRGB(0.8 * v, 0.77 * v, 0.71 * v); // plaster / render
      } else {
        this.scale[i] = 0.55 + r() * 1.4;
        const v = 0.7 + r() * 0.4;
        this.color.setRGB(0.32 * v, 0.22 * v, 0.13 * v);
      }
      this.mesh.setColorAt(i, this.color);
    }
    if (count > 0 && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public update(dt: number): void {
    let alive = 0;
    const drag = Math.exp(-dt * 0.6);
    const d = this.dummy;
    for (let i = 0; i < this.max; i++) {
      if (this.age[i] < 0) continue;
      const i3 = i * 3;
      this.age[i] += dt;
      let s = this.scale[i];
      if (!this.landed[i]) {
        this.vel[i3] *= drag;
        this.vel[i3 + 2] *= drag;
        this.vel[i3 + 1] -= GRAVITY * dt;
        this.pos[i3] += this.vel[i3] * dt;
        this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
        this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
        this.rot[i3] += this.spin[i3] * dt;
        this.rot[i3 + 1] += this.spin[i3 + 1] * dt;
        this.rot[i3 + 2] += this.spin[i3 + 2] * dt;
        if (this.pos[i3 + 1] <= this.groundY[i] + 0.02 && this.vel[i3 + 1] < 0) {
          // Splat: it sticks where it lands
          this.pos[i3 + 1] = this.groundY[i] + 0.02;
          this.landed[i] = 1;
          this.age[i] = 0;
        } else if (this.age[i] > 4) {
          this.age[i] = -1; // flew off a drop; give up on it
        }
      } else {
        const t = this.age[i] / 1.6;
        if (t >= 1) {
          this.age[i] = -1;
        } else {
          s *= 1 - t * t;
        }
      }
      if (this.age[i] < 0) {
        d.scale.setScalar(0);
      } else {
        alive++;
        d.scale.set(s, this.landed[i] ? s * 0.45 : s, s);
        d.rotation.set(this.rot[i3], this.rot[i3 + 1], this.rot[i3 + 2]);
      }
      d.position.set(this.pos[i3], this.pos[i3 + 1], this.pos[i3 + 2]);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
    }
    if (alive > 0 || this.mesh.visible) this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = alive > 0;
  }
}
