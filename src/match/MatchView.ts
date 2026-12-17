/**
 * Draws the arcade match on the real pitch: 14 players, the ball and the marker over the player's
 * man in five draw calls. Everything hangs on one group in the pitch's own frame, so the
 * simulation's coordinates are the local ones. Hidden (no matrices, no drawing) without a match,
 * but in the scene from the start, so the shader prewarm compiles it.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FOOTBALL_PITCH } from '../world/mapData';
import { skipMatricesWhileHidden } from '../world/sceneGraph';
import type { Kit } from './kits';
import { makeRng } from './rng';
import { SQUAD, type MatchPlayer, type MatchSim } from './MatchSim';

const PLAYERS = SQUAD * 2;
const LIMBS = 10;
const BALLS = 8;
const THIGH = 0.45;
const SHIN = 0.44;
const UPPER_ARM = 0.29;
const FOREARM = 0.27;
const SKIN = [0xe8b998, 0xd9a27e, 0xf0c8a8, 0xc98f6b];
const HAIR = [0x2a1c14, 0x4a3020, 0x6b4a2a, 0x8f6b3d, 0x17130f, 0xb08a52];
const BOOTS = [0x15151a, 0xf0f0f0, 0xe0402c, 0x1a1a1f];

export class MatchView {
  public readonly group = new THREE.Group();
  private readonly limbs: THREE.InstancedMesh;
  private readonly torsos: THREE.InstancedMesh;
  private readonly rounds: THREE.InstancedMesh;
  private readonly ball: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly marker: THREE.Mesh;
  /** Stride phase and smoothed speed of each player. */
  private readonly stride = new Float32Array(PLAYERS);
  private readonly pace = new Float32Array(PLAYERS);
  private limbAt = 0;
  private roundAt = 0;

  private readonly f = new THREE.Vector3();
  private readonly u = new THREE.Vector3();
  private readonly r = new THREE.Vector3();
  private readonly o = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly x = new THREE.Vector3();
  private readonly z = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly roll = new THREE.Quaternion();

  constructor() {
    const fp = FOOTBALL_PITCH;
    this.group.name = 'arcade-match';
    this.group.position.set(fp.cx, fp.padY + 0.06, fp.cz);
    this.group.rotation.y = fp.rot;
    this.group.visible = false;
    skipMatricesWhileHidden(this.group);

    const mat = new THREE.MeshStandardMaterial({ roughness: 0.78 });
    // Along +y from 0 to 1, a little thicker at the root
    const limb = new THREE.LatheGeometry(
      [[0, -0.5], [0.6, -0.35], [1, 0], [0.98, 0.35], [0.8, 0.8], [0.74, 1], [0.45, 1.25], [0, 1.35]].map(([x, y]) => new THREE.Vector2(x, y < 0 ? y * 0.12 : y > 1 ? 1 + (y - 1) * 0.15 : y)),
      9,
    );
    // Pelvis to neck, wider at the shoulders, flat front to back (z is across the chest)
    const torso = new THREE.LatheGeometry(
      [[0, -0.1], [0.135, -0.08], [0.15, 0], [0.142, 0.16], [0.168, 0.34], [0.185, 0.43], [0.15, 0.49], [0.06, 0.53], [0, 0.54]].map(([x, y]) => new THREE.Vector2(x, y)),
      14,
    );
    torso.scale(0.68, 1, 1.12);
    const instanced = (geo: THREE.BufferGeometry, n: number): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geo, mat, n);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const white = new THREE.Color(0xffffff);
      for (let i = 0; i < n; i++) mesh.setColorAt(i, white);
      this.group.add(mesh);
      return mesh;
    };
    this.limbs = instanced(limb, PLAYERS * LIMBS);
    this.torsos = instanced(torso, PLAYERS);
    this.rounds = instanced(new THREE.SphereGeometry(1, 12, 9), PLAYERS * BALLS);

    this.ball = new THREE.Mesh(ballGeometry(), new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.5 }));
    this.ball.castShadow = true;
    this.ball.frustumCulled = false;
    this.group.add(this.ball);

    const ring = new THREE.RingGeometry(0.62, 0.8, 32).rotateX(-Math.PI / 2).translate(0, 0.05, 0);
    const arrow = new THREE.ConeGeometry(0.2, 0.34, 4).rotateX(Math.PI).translate(0, 2.3, 0);
    this.marker = new THREE.Mesh(mergeGeometries([ring, arrow])!, new THREE.MeshBasicMaterial({ color: 0xffe14a }));
    this.marker.frustumCulled = false;
    this.group.add(this.marker);
  }

  /** Dresses both teams. */
  public dress(kits: [Kit, Kit], seed: number): void {
    const rng = makeRng(seed ^ 0x2f6e2b1);
    const col = new THREE.Color();
    const pick = (list: number[]): number => list[Math.floor(rng() * list.length)];
    for (let i = 0; i < PLAYERS; i++) {
      const kit = kits[i < SQUAD ? 0 : 1];
      const keeper = i % SQUAD === 0;
      const shirt = keeper ? kit.keeper : kit.shirt;
      const skin = pick(SKIN);
      const boots = pick(BOOTS);
      const socks = keeper ? shirt : kit.socks;
      this.torsos.setColorAt(i, col.setHex(shirt));
      const l = i * LIMBS;
      // Thigh, shin, upper arm, forearm (left then right), the neck, the hips
      const limbs = [kit.shorts, kit.shorts, socks, socks, shirt, shirt, keeper ? shirt : skin, keeper ? shirt : skin, skin, kit.shorts];
      limbs.forEach((c, k) => this.limbs.setColorAt(l + k, col.setHex(c)));
      const hand = keeper ? 0xf4f4f4 : skin;
      [skin, pick(HAIR), skin, skin, boots, boots, hand, hand].forEach((c, k) => this.rounds.setColorAt(i * BALLS + k, col.setHex(c)));
    }
    for (const mesh of [this.limbs, this.torsos, this.rounds]) mesh.instanceColor!.needsUpdate = true;
  }

  public update(sim: MatchSim, alpha: number, dt: number, elapsed: number): void {
    this.limbAt = 0;
    this.roundAt = 0;
    for (let i = 0; i < PLAYERS; i++) this.pose(sim, sim.players[i], i, alpha, dt, elapsed);
    for (const mesh of [this.limbs, this.torsos, this.rounds]) mesh.instanceMatrix.needsUpdate = true;

    const b = sim.ball;
    const bx = b.px + (b.x - b.px) * alpha;
    const bz = b.pz + (b.z - b.pz) * alpha;
    const mesh = this.ball;
    // It rolls the way it goes
    const dx = bx - mesh.position.x;
    const dz = bz - mesh.position.z;
    const step = Math.hypot(dx, dz);
    if (step > 1e-4 && step < 3) mesh.quaternion.premultiply(this.roll.setFromAxisAngle(this.a.set(dz / step, 0, -dx / step), step / 0.16));
    mesh.position.set(bx, b.py + (b.y - b.py) * alpha, bz);
    mesh.material.color.setHex(sim.snow ? 0xff8a1f : 0xffffff);

    const p = sim.active;
    this.marker.visible = sim.phase !== 'full' && sim.phase !== 'break';
    this.marker.position.set(p.px + (p.x - p.px) * alpha, 0, p.pz + (p.z - p.pz) * alpha);
  }

  /** A tapered limb from `from` to `to`. */
  private limb(from: THREE.Vector3, to: THREE.Vector3, radius: number): void {
    const y = this.s.subVectors(to, from);
    if (y.lengthSq() < 1e-6) y.set(0, 1e-3, 0);
    this.x.crossVectors(y, this.r);
    if (this.x.lengthSq() < 1e-6) this.x.crossVectors(y, this.f);
    this.x.setLength(radius);
    this.z.crossVectors(this.x, y).setLength(radius);
    this.m.makeBasis(this.x, y, this.z).setPosition(from);
    this.limbs.setMatrixAt(this.limbAt++, this.m);
  }

  private round(at: THREE.Vector3, along: number, up: number, across: number): void {
    this.m.makeBasis(this.x.copy(this.f).multiplyScalar(along), this.s.copy(this.u).multiplyScalar(up), this.z.copy(this.r).multiplyScalar(across)).setPosition(at);
    this.rounds.setMatrixAt(this.roundAt++, this.m);
  }

  private pose(sim: MatchSim, p: MatchPlayer, i: number, alpha: number, dt: number, elapsed: number): void {
    const { f, u, r, o, a, b, c, d } = this;
    const x = p.px + (p.x - p.px) * alpha;
    const z = p.pz + (p.z - p.pz) * alpha;
    const speed = Math.min(9, Math.hypot(p.vx, p.vz));
    this.pace[i] += (speed - this.pace[i]) * Math.min(1, dt * 10);
    const v = this.pace[i];
    // Backwards or sideways steps keep the feet under the body
    const along = v > 0.3 ? Math.sign(p.vx * Math.cos(p.face) + p.vz * Math.sin(p.face)) || 1 : 1;
    this.stride[i] += dt * along * (v > 0.3 ? 4 + v * 1.55 : 0);
    const ph = this.stride[i] + i;
    const run = Math.min(1, v / 6);
    const cheer = sim.celebrating !== null && sim.celebrating.team === p.team;
    const lunge = Math.min(1, p.lunge / 0.12);
    const dive = p.dive > 0 ? Math.min(1, (0.75 - p.dive) / 0.14) * Math.min(1, p.dive / 0.12) : 0;
    const kick = p.kick > 0 ? p.kick / 0.32 : 0;
    const keeper = p.n === 0;
    const holds = keeper && sim.owner === p;

    // The body's own axes: forward, up, right; leaning into the run, thrown over in a dive
    const lean = run * 0.2 - lunge * 0.75 - kick * 0.12 + (p.stun > 0 ? 0.35 : 0) + (keeper && !holds && v < 2 ? 0.2 : 0);
    f.set(Math.cos(p.face), 0, Math.sin(p.face));
    r.set(-f.z, 0, f.x);
    u.set(0, 1, 0);
    if (dive > 0) {
      const side = Math.sign(r.z * p.diveSide) || 1;
      const t = dive * 1.35 * side;
      u.multiplyScalar(Math.cos(t)).addScaledVector(r, Math.sin(t));
      r.crossVectors(f, u);
    }
    const f0x = f.x;
    const f0z = f.z;
    a.copy(u);
    u.multiplyScalar(Math.cos(lean)).addScaledVector(f, Math.sin(lean));
    f.multiplyScalar(Math.cos(lean)).addScaledVector(a, -Math.sin(lean));
    const jump = cheer ? Math.abs(Math.sin(elapsed * 7 + i)) * 0.22 : 0;
    const crouch = keeper && !holds && v < 2 ? 0.07 : 0;
    const bob = Math.abs(Math.sin(ph)) * 0.05 * run;
    o.set(x, 0.93 - run * 0.05 + bob + jump - crouch - lunge * 0.55 + dive * (Math.sin(Math.min(1, (0.75 - p.dive) / 0.5) * Math.PI) * 0.45 - 0.35), z);

    this.m.makeBasis(f, u, r).setPosition(o);
    this.torsos.setMatrixAt(i, this.m);
    const roundBase = this.roundAt;

    // Legs: hip, knee, foot, in the plane of the run
    const thighs = this.limbAt;
    const knees = [a, b];
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? -1 : 1;
      const swing = Math.sin(ph + k * Math.PI);
      let hip = swing * (0.18 + run * 0.72) * Math.min(1, v * 1.2);
      let bend = Math.max(0, -Math.cos(ph + k * Math.PI)) * (0.3 + run * 1.25) * Math.min(1, v) + 0.08 + crouch * 5;
      if (kick > 0 && k === 1) {
        hip = -0.7 + (1 - kick) * 2;
        bend = kick * 1.2;
      }
      if (lunge > 0) {
        hip = THREE.MathUtils.lerp(hip, k === 1 ? 1.35 : 0.5, lunge);
        bend = THREE.MathUtils.lerp(bend, k === 1 ? 0.05 : 1.7, lunge);
      }
      if (crouch) hip += 0.18;
      const knee = knees[k];
      c.copy(o).addScaledVector(r, side * 0.095);
      // Legs hang from the hips whatever the trunk's lean
      const legU = dive > 0 ? u : this.d.set(0, 1, 0);
      const fx = dive > 0 ? f.x : f0x;
      const fy = dive > 0 ? f.y : 0;
      const fz = dive > 0 ? f.z : f0z;
      knee.copy(c).addScaledVector(legU, -Math.cos(hip) * THIGH);
      knee.x += fx * Math.sin(hip) * THIGH;
      knee.y += fy * Math.sin(hip) * THIGH;
      knee.z += fz * Math.sin(hip) * THIGH;
      const lo = hip - bend;
      const foot = k === 0 ? this.footL : this.footR;
      foot.copy(knee).addScaledVector(legU, -Math.cos(lo) * SHIN);
      foot.x += fx * Math.sin(lo) * SHIN;
      foot.y += fy * Math.sin(lo) * SHIN;
      foot.z += fz * Math.sin(lo) * SHIN;
      foot.y = Math.max(0.05, foot.y);
      this.hip[k].copy(c);
    }
    this.limbAt = thighs;
    // Shorts end above the knee: the leg shows between them and the socks
    for (let k = 0; k < 2; k++) this.limb(this.hip[k], c.lerpVectors(this.hip[k], knees[k], 0.82), 0.098);
    this.limb(this.kneeTmp[0].lerpVectors(a, this.footL, 0.12), this.footL, 0.056);
    this.limb(this.kneeTmp[1].lerpVectors(b, this.footR, 0.12), this.footR, 0.056);

    // Arms: opposite to the legs; up for a goal, out and ready on the line, round the ball
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? -1 : 1;
      let sw = -Math.sin(ph + k * Math.PI) * (0.15 + run * 0.75) * Math.min(1, v);
      let out = 0.16 + lunge * 0.9 + kick * 0.5;
      let el = 0.35 + run * 1.05;
      if (cheer) [sw, out, el] = [2.8, 0.35, 0.15];
      else if (dive > 0) [sw, out, el] = [2.7, 0.1, 0.1];
      else if (holds) [sw, out, el] = [0.75, 0.05, 1];
      else if (keeper && v < 4) [sw, out, el] = [0.45, 0.6, 0.6];
      const sh = this.shoulder[k].copy(o).addScaledVector(u, 0.42).addScaledVector(r, side * 0.185);
      const elb = this.elbow[k].copy(sh)
        .addScaledVector(u, -Math.cos(sw) * Math.cos(out) * UPPER_ARM)
        .addScaledVector(f, Math.sin(sw) * Math.cos(out) * UPPER_ARM)
        .addScaledVector(r, side * Math.sin(out) * UPPER_ARM);
      this.hand[k].copy(elb)
        .addScaledVector(u, -Math.cos(sw + el) * Math.cos(out * 0.6) * FOREARM)
        .addScaledVector(f, Math.sin(sw + el) * Math.cos(out * 0.6) * FOREARM)
        .addScaledVector(r, side * Math.sin(out * 0.6) * FOREARM);
    }
    for (let k = 0; k < 2; k++) this.limb(this.shoulder[k], this.elbow[k], 0.056);
    for (let k = 0; k < 2; k++) this.limb(this.elbow[k], this.hand[k], 0.042);
    c.copy(o).addScaledVector(u, 0.48);
    d.copy(o).addScaledVector(u, 0.6).addScaledVector(f, 0.02);
    this.limb(c, d, 0.052);
    // The hips, across
    c.copy(o).addScaledVector(r, -0.07).addScaledVector(u, -0.02);
    d.copy(o).addScaledVector(r, 0.07).addScaledVector(u, -0.02);
    this.limb(c, d, 0.115);

    this.roundAt = roundBase;
    c.copy(o).addScaledVector(u, 0.69).addScaledVector(f, 0.03);
    this.round(c, 0.1, 0.125, 0.085);
    c.addScaledVector(u, 0.035).addScaledVector(f, -0.022);
    this.round(c, 0.103, 0.108, 0.094);
    this.round(a, 0.062, 0.075, 0.06);
    this.round(b, 0.062, 0.075, 0.06);
    const level = dive > 0 || lunge > 0;
    for (const foot of [this.footL, this.footR]) {
      c.copy(foot);
      c.x += f0x * 0.06;
      c.z += f0z * 0.06;
      if (!level) c.y = Math.max(0.045, foot.y - 0.01);
      this.round(c, 0.135, 0.052, 0.052);
    }
    const glove = keeper ? 0.07 : 0.045;
    this.round(this.hand[0], glove, glove, glove);
    this.round(this.hand[1], glove, glove, glove);
  }

  private readonly footL = new THREE.Vector3();
  private readonly footR = new THREE.Vector3();
  private readonly hip = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly kneeTmp = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly shoulder = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly elbow = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly hand = [new THREE.Vector3(), new THREE.Vector3()];
}

/** White with dark patches round the twelve corners of an icosahedron. */
function ballGeometry(): THREE.BufferGeometry {
  // A little over life size, so it reads from the camera's distance
  const geo = new THREE.IcosahedronGeometry(0.17, 3);
  const corners = new THREE.IcosahedronGeometry(1, 0).getAttribute('position');
  const pos = geo.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const w = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    v.set(0, 0, 0);
    for (let k = 0; k < 3; k++) v.add(w.fromBufferAttribute(pos, i + k));
    v.normalize();
    let near = 0;
    for (let k = 0; k < corners.count; k++) near = Math.max(near, v.dot(w.fromBufferAttribute(corners, k)));
    col.fill(near > 0.93 ? 0.06 : 0.95, i * 3, i * 3 + 9);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
