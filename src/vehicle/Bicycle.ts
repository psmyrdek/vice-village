import * as THREE from 'three';
import { gearMesh } from './gear';
import { buildHead, limbSegment, loft, type LoftSection } from './CharacterParts';
import { BikeType } from './BikePhysics';
import { BikeComputer } from './BikeComputer';
import { HOOD_GRIP, buildRoadCockpit, gloveGeometry } from './roadCockpit';

function jerseyPrint(road: boolean): THREE.CanvasTexture {
  const panel = document.createElement('canvas');
  panel.width = 512;
  panel.height = 352;
  const ctx = panel.getContext('2d')!;
  const dye = ctx.createLinearGradient(0, 0, 0, panel.height);
  dye.addColorStop(0, road ? '#ae1228' : '#065860');
  dye.addColorStop(0.62, road ? '#ed3028' : '#18c1aa');
  dye.addColorStop(1, road ? '#8c1022' : '#064357');
  ctx.fillStyle = dye;
  ctx.fillRect(0, 0, panel.width, panel.height);
  // Two overlapping ridges and a contrasting reflective piping.
  for (const [layer, color] of [road ? '#a51830' : '#097573', '#101e34'].entries()) {
    ctx.beginPath();
    ctx.moveTo(0, 352);
    for (let i = 0; i <= 64; i++) {
      const y = 207 + 52 * layer + 38 * Math.sin(i * 0.24 + 3 * layer)
        + 13 * Math.sin(i * 0.62 + layer) + 5 * Math.sin(i * 2.1);
      ctx.lineTo(i * 8, y);
    }
    ctx.lineTo(512, 352);
    ctx.fillStyle = color;
    ctx.fill();
    if (layer) {
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#ffede1';
      ctx.stroke();
    }
  }
  ctx.strokeStyle = '#fff6e8';
  ctx.lineWidth = 13;
  for (const x of [214, 253]) {
    ctx.beginPath();
    ctx.moveTo(x, 138);
    ctx.lineTo(x + 25, 86);
    ctx.lineTo(x + 50, 138);
    ctx.stroke();
  }
  const map = new THREE.CanvasTexture(panel);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

export interface BikeLights {
  headlight: THREE.SpotLight;
  headlightMat: THREE.MeshStandardMaterial;
  tailLightMat: THREE.MeshStandardMaterial;
}

/** Direction of the thigh (angle in the bike's y-z plane) that puts the foot on its pedal, knee forward. */
export function kneeAngle(hipY: number, hipZ: number, footY: number, footZ: number, thigh: number, shin: number): number {
  const dy = footY - hipY;
  const dz = footZ - hipZ;
  const dist = THREE.MathUtils.clamp(Math.hypot(dy, dz), 0.15, thigh + shin - 0.01);
  const cos = THREE.MathUtils.clamp((thigh * thigh + dist * dist - shin * shin) / (2 * thigh * dist), -1, 1);
  return Math.atan2(dy, dz) - Math.acos(cos);
}

interface CyclistLeg {
  hipPos: THREE.Vector3;
  thighGroup: THREE.Group;
  shinGroup: THREE.Group;
  footMesh: THREE.Group;
  sideX: number;
  phaseOffset: number;
}

interface CyclistArm {
  side: number;
  shoulderLocal: THREE.Vector3; // in cyclistTorsoPivot space
  gripLocal: THREE.Vector3; // in steerPivot space
  upperGroup: THREE.Group;
  forearmGroup: THREE.Group;
  handMesh: THREE.Mesh;
}

let sharedBikeEnvMap: THREE.Texture | null = null;
let sharedCarbonTex: THREE.CanvasTexture | null = null;

function getBikeEnvMap(renderer?: THREE.WebGLRenderer): THREE.Texture | null {
  if (sharedBikeEnvMap) return sharedBikeEnvMap;
  if (!renderer) return null;

  const W = 256;
  const H = 128;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const sky = ctx.createLinearGradient(0, 0, 0, H * 0.52);
  sky.addColorStop(0.0, '#1e3a5f');
  sky.addColorStop(0.55, '#5b86b0');
  sky.addColorStop(0.92, '#b4cce0');
  sky.addColorStop(1.0, '#dce7f0');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H * 0.52);

  const sun = ctx.createRadialGradient(78, 28, 2, 78, 28, 22);
  sun.addColorStop(0.0, 'rgba(255, 252, 236, 0.95)');
  sun.addColorStop(0.45, 'rgba(255, 246, 214, 0.32)');
  sun.addColorStop(1.0, 'rgba(255, 246, 214, 0.0)');
  ctx.fillStyle = sun;
  ctx.fillRect(50, 4, 56, 56);

  const ground = ctx.createLinearGradient(0, H * 0.5, 0, H);
  ground.addColorStop(0.0, '#334235');
  ground.addColorStop(0.28, '#1e2820');
  ground.addColorStop(1.0, '#0d1115');
  ctx.fillStyle = ground;
  ctx.fillRect(0, H * 0.5, W, H * 0.5);

  const equirect = new THREE.CanvasTexture(canvas);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.SRGBColorSpace;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envRT = pmrem.fromEquirectangular(equirect);
  equirect.dispose();
  pmrem.dispose();
  sharedBikeEnvMap = envRT.texture;
  return sharedBikeEnvMap;
}

/** Both bikes use the same GPU-baked reflection, including when parked. */
export function restoreBikeReflections(renderer: THREE.WebGLRenderer, ...bikes: Bicycle[]): void {
  const old = sharedBikeEnvMap;
  if (!old) return;
  sharedBikeEnvMap = null;
  const fresh = getBikeEnvMap(renderer);
  for (const bike of bikes) bike.root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    for (const mat of Array.isArray(node.material) ? node.material : [node.material]) {
      if (mat.envMap === old) mat.envMap = fresh;
    }
  });
}

function getCarbonTexture(): THREE.CanvasTexture {
  if (sharedCarbonTex) return sharedCarbonTex;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#181c22';
  ctx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 8) {
    for (let x = 0; x < 64; x += 8) {
      const parity = ((x + y) / 8) % 2 === 0;
      ctx.fillStyle = parity ? '#262c36' : '#111419';
      ctx.fillRect(x, y, 7, 4);
      ctx.fillStyle = parity ? '#14181f' : '#2a313c';
      ctx.fillRect(x, y + 4, 7, 4);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.SRGBColorSpace;
  sharedCarbonTex = tex;
  return tex;
}

/**
 * High-detail 3D Bicycle + Sculpted Animated Cyclist supporting two distinct builds:
 *   - `'road'`: Aero carbon race road bike (drop bars, deep-section 50mm wheels, gumwall tires,
 *               STI hoods, GPS computer, twin bottles, tucked aero road cyclist)
 *   - `'mtb'`:  Full-suspension enduro MTB (working telescoping Kashima-gold front fork,
 *               articulated 4-bar rear swingarm, rocker link & piggyback shock, 29er knobby
 *               tires, dropper post, wide riser bars, enduro rider with peak helmet & pack)
 *
 * Coordinate convention (matches NissanSkyline):
 *   Front = -Z, Rear = +Z, Left = -X, Right = +X, Up = +Y, Ground = 0.
 */
export class Bicycle {
  public readonly root = new THREE.Group();
  public readonly bodyGroup = new THREE.Group();
  public readonly lights: BikeLights;
  public readonly bikeType: BikeType;

  private steerPivot = new THREE.Group();
  private forkLowersGroup = new THREE.Group();
  private rearSwingarmGroup = new THREE.Group();
  private rockerLinkGroup = new THREE.Group();
  private shockBodyGroup = new THREE.Group();
  private shockShaftGroup = new THREE.Group();

  private frontWheel = new THREE.Group();
  private rearWheel = new THREE.Group();
  private crankGroup = new THREE.Group();
  private leftPedal = new THREE.Group();
  private rightPedal = new THREE.Group();
  private cyclistPelvisGroup = new THREE.Group();
  private cyclistTorsoPivot = new THREE.Group();
  private legs: CyclistLeg[] = [];
  private arms: CyclistArm[] = [];

  private headlightsOn = false;
  private riderVisible = true;
  private povViewActive = false;
  private crankAngle = 0;
  /** Axle positions along the bike (front = -Z), the pivots for wheelies and stoppies. */
  private rearAxleZ = 0.5;
  private frontAxleZ = -0.52;

  // Per-build geometry parameters
  private readonly wheelRadius: number;
  private readonly bbPos: THREE.Vector3;
  private readonly steerOrigin: THREE.Vector3;
  private readonly forkAxisLocal = new THREE.Vector3(0, -0.89, -0.456).normalize();
  private readonly crankRadius = 0.17;
  private readonly thighLen = 0.43;
  private readonly shinLen = 0.43;
  private readonly upperArmLen: number;
  private readonly forearmLen: number;
  private readonly baseTorsoLean: number;
  private readonly basePelvisPos: THREE.Vector3;
  public readonly povEyeLocal: THREE.Vector3;
  public readonly povLookLocal: THREE.Vector3;

  // MTB rear shock anchor points in bodyGroup space
  private readonly shockFrameMount = new THREE.Vector3(0, 0.45, -0.02);
  private readonly rockerPivotPos = new THREE.Vector3(0, 0.65, 0.22);
  private readonly rockerShockOffset = new THREE.Vector3(0, 0.04, -0.07);

  // Reusable scratch vectors for zero-alloc per-frame IK
  private readonly tmpV1 = new THREE.Vector3();
  private readonly tmpV2 = new THREE.Vector3();
  private readonly tmpV3 = new THREE.Vector3();
  private readonly tmpV4 = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly downVec = new THREE.Vector3(0, -1, 0);
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly xAxis = new THREE.Vector3(1, 0, 0);

  // The traffic bake has its own distance budget and no renderer.
  private readonly playerDetail: boolean;

  constructor(type: BikeType = 'mtb', renderer?: THREE.WebGLRenderer) {
    this.playerDetail = renderer !== undefined;
    this.bikeType = type;

    if (type === 'road') {
      this.wheelRadius = 0.345;
      this.bbPos = new THREE.Vector3(0, 0.285, 0.08);
      this.steerOrigin = new THREE.Vector3(0, 0.76, -0.375);
      this.baseTorsoLean = -0.84; // Sleek aero road tuck
      this.basePelvisPos = new THREE.Vector3(0, 1.03, 0.255);
      this.upperArmLen = 0.36;
      this.forearmLen = 0.35;
      this.povEyeLocal = new THREE.Vector3(0, 1.34, 0.00);
      this.povLookLocal = new THREE.Vector3(0, -1.65, -12.0);
    } else {
      this.wheelRadius = 0.365;
      this.bbPos = new THREE.Vector3(0, 0.325, 0.11);
      this.steerOrigin = new THREE.Vector3(0, 0.82, -0.408);
      this.baseTorsoLean = -0.54; // Upright trail attack posture
      this.basePelvisPos = new THREE.Vector3(0, 1.02, 0.245);
      this.upperArmLen = 0.36;
      this.forearmLen = 0.35;
      this.povEyeLocal = new THREE.Vector3(0, 1.40, 0.09);
      this.povLookLocal = new THREE.Vector3(0, -1.75, -12.0);
    }

    this.root.add(this.bodyGroup);
    const envMap = getBikeEnvMap(renderer);
    this.lights = this.buildModel(envMap);
    this.setHeadlights(false);

    // Pose limbs at rest
    this.updateCyclistLegs(0);
    this.updateCyclistArms(0);
  }

  /** Lowest point of the front and the rear tyre in the world, as drawn (debug checks). */
  public tyreContacts(): THREE.Vector3[] {
    this.root.updateWorldMatrix(true, true);
    // The lowest point of a leaning wheel: down its own plane
    const up = new THREE.Vector3(0, 1, 0).applyEuler(new THREE.Euler(0, 0, this.bodyGroup.rotation.z)).applyQuaternion(this.root.quaternion);
    return [this.frontWheel, this.rearWheel].map((w) => w.getWorldPosition(new THREE.Vector3()).addScaledVector(up, -this.wheelRadius));
  }

  /** The parts of the bike and its rider, posed at rest, for the cyclists in the traffic (CyclistModel.ts). */
  public bakeSource() {
    // The right foot forward and down a little: a fair angle between shin and shoe for the whole turn
    this.crankAngle = 0.9;
    this.crankGroup.rotation.x = this.crankAngle;
    this.leftPedal.rotation.x = this.rightPedal.rotation.x = -this.crankAngle;
    this.updateCyclistLegs(0);
    this.standOnWheels(0);
    this.root.updateMatrixWorld(true);
    return {
      body: this.bodyGroup,
      rider: [this.cyclistPelvisGroup, ...this.arms.flatMap((a) => [a.upperGroup, a.forearmGroup, a.handMesh])] as THREE.Object3D[],
      frontWheel: this.frontWheel,
      rearWheel: this.rearWheel,
      crank: this.crankGroup,
      legs: this.legs.map((l) => ({ thigh: l.thighGroup, shin: l.shinGroup, foot: l.footMesh, pedal: l.sideX > 0 ? this.rightPedal : this.leftPedal, hip: l.hipPos, side: l.sideX, phase: l.phaseOffset })),
      bb: this.bbPos,
      crankRadius: this.crankRadius,
      thighLen: this.thighLen,
      shinLen: this.shinLen,
      wheelRadius: this.wheelRadius,
    };
  }

  private readonly axleF = new THREE.Vector3();
  private readonly axleR = new THREE.Vector3();

  /**
   * Puts the frame on its two wheels (the root's y = 0 is the ground, see groundHold.ts). Whatever
   * moved a wheel in the frame (fork and shock travel, lean) moves the frame, never the tyre: with
   * both tyres down the frame's pitch follows from the two axles, so a compressed fork dips the
   * bars. In a wheelie or stoppie (`pitch`) the lower wheel stays on the ground.
   */
  private standOnWheels(pitch: number): void {
    const g = this.bodyGroup;
    const f = this.axleInBody(this.frontWheel, this.axleF);
    const r = this.axleInBody(this.rearWheel, this.axleR);
    const lean = Math.cos(g.rotation.z);
    const level = Math.atan(((f.y - r.y) * lean) / (f.z - r.z));
    const turn = level + pitch;
    const sinP = Math.sin(turn);
    const cosP = Math.cos(turn);
    const bottom = (a: THREE.Vector3): number => a.y * lean * cosP - a.z * sinP - this.wheelRadius * lean;
    g.rotation.x = turn;
    g.position.y = -Math.min(bottom(f), bottom(r));
    // The grounded wheel does not slide along the road as the frame turns about it
    const pivotZ = pitch >= 0 ? this.rearAxleZ : this.frontAxleZ;
    g.position.z = pitch === 0 ? 0 : pivotZ * (1 - Math.cos(pitch)) - this.wheelRadius * Math.sin(pitch);
  }

  /** Riderless, upright or leaning on its stand. */
  public park(lean: number): void {
    this.bodyGroup.rotation.set(0, 0, lean);
    this.standOnWheels(0);
  }

  /** A wheel's axle in bodyGroup's frame, with the fork and the shock where they are now. */
  private axleInBody(wheel: THREE.Object3D, out: THREE.Vector3): THREE.Vector3 {
    out.copy(wheel.position);
    for (let o = wheel.parent; o && o !== this.bodyGroup; o = o.parent) {
      o.updateMatrix();
      out.applyMatrix4(o.matrix);
    }
    return out;
  }

  /** The bike's head unit; main.ts feeds it while the player looks from the saddle. */
  public computer!: BikeComputer;

  private mountComputer(body: THREE.Material, at: THREE.Vector3): void {
    this.computer = new BikeComputer(body, 0.1, 0.133);
    this.computer.group.position.copy(at);
    this.computer.group.rotation.x = -Math.PI / 2 + 0.42;
    this.steerPivot.add(this.computer.group);
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 256);
    ctx.save();
    ctx.scale(1, 2);
    const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 58);
    grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.62)');
    grad.addColorStop(0.5, 'rgba(0, 0, 0, 0.30)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    ctx.restore();
    return new THREE.CanvasTexture(canvas);
  }

  /** Creates a tapered or uniform cylindrical tube connecting two 3D points. */
  private createTube(
    p1: THREE.Vector3,
    p2: THREE.Vector3,
    r1: number,
    mat: THREE.Material,
    radialSegments = 12,
    r2 = r1,
    scaleX = 1,
    scaleZ = 1
  ): THREE.Mesh {
    const dir = new THREE.Vector3().subVectors(p2, p1);
    const len = Math.max(0.001, dir.length());
    // CylinderGeometry(radiusTop, radiusBottom, height): top is +Y (p2), bottom is -Y (p1)
    const geo = new THREE.CylinderGeometry(r2, r1, len, radialSegments);
    if (scaleX !== 1 || scaleZ !== 1) {
      geo.scale(scaleX, 1, scaleZ);
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(p1).add(p2).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(this.upVec, dir.normalize());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  /** Builds a high-detail wheel (deep-section aero road OR knobby 29er MTB) centered at origin. */
  private buildWheel(
    isRear: boolean,
    mats: {
      tire: THREE.Material;
      sidewall: THREE.Material;
      rim: THREE.Material;
      rimAccent: THREE.Material;
      hub: THREE.Material;
      spoke: THREE.Material;
      rotor: THREE.Material;
      spider: THREE.Material;
      cassette: THREE.Material;
      cassetteGold: THREE.Material;
    }
  ): THREE.Group {
    const wheel = new THREE.Group();
    const isRoad = this.bikeType === 'road';
    const R = this.wheelRadius;

    if (isRoad) {
      // Sleek 700x28c tire + warm tan gumwall sidewall band
      const tireTubeR = 0.022;
      const tire = new THREE.Mesh(
        new THREE.TorusGeometry(R - tireTubeR, tireTubeR, 14, this.playerDetail ? 64 : 40),
        mats.tire
      );
      tire.rotation.y = Math.PI / 2;
      tire.castShadow = true;
      wheel.add(tire);

      // Gumwall sidewall ring slightly recessed inside outer tread
      const gumwall = new THREE.Mesh(
        new THREE.TorusGeometry(R - tireTubeR - 0.008, tireTubeR * 0.86, 10, this.playerDetail ? 64 : 36),
        mats.sidewall
      );
      gumwall.rotation.y = Math.PI / 2;
      wheel.add(gumwall);

      // 50mm deep-section aero carbon rim (sculpted wider ring via scaled torus)
      const rimCenterR = R - 0.056;
      const rimGeo = new THREE.TorusGeometry(rimCenterR, 0.024, 12, this.playerDetail ? 64 : 40);
      rimGeo.scale(1, 1, 0.56); // narrow aerodynamic width along X after rotateY(PI/2)
      const rim = new THREE.Mesh(rimGeo, mats.rim);
      rim.rotation.y = Math.PI / 2;
      rim.castShadow = true;
      wheel.add(rim);

      // Subtle gloss rim brand accent arcs (2 opposite decals)
      for (let i = 0; i < 2; i++) {
        const arcGeo = new THREE.TorusGeometry(rimCenterR, 0.0252, 8, 12, Math.PI * 0.24);
        arcGeo.scale(1, 1, 0.56);
        const arc = new THREE.Mesh(arcGeo, mats.rimAccent);
        arc.rotation.y = Math.PI / 2;
        arc.rotation.x = i * Math.PI + 0.3;
        wheel.add(arc);
      }

      // 16 thin bladed aero spokes (8 full-diameter spokes, subtly angled from left/right hub flanges)
      const spokeLen = (rimCenterR - 0.02) * 2;
      const spokeGeo = new THREE.CylinderGeometry(0.0022, 0.0022, spokeLen, 5);
      for (let i = 0; i < 8; i++) {
        const sp = new THREE.Mesh(spokeGeo, mats.spoke);
        sp.rotation.x = (i / 8) * Math.PI;
        sp.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.05;
        wheel.add(sp);
      }
    } else {
      // Fat 29x2.4" knobby MTB tire
      const tireTubeR = 0.036;
      const tire = new THREE.Mesh(
        new THREE.TorusGeometry(R - tireTubeR, tireTubeR, 14, this.playerDetail ? 64 : 36),
        mats.tire
      );
      tire.rotation.y = Math.PI / 2;
      tire.castShadow = true;
      wheel.add(tire);

      // Molded knobby tread blocks around circumference (center + alternating shoulder lugs)
      const lugCount = 32;
      const centerLugGeo = new THREE.BoxGeometry(0.028, 0.012, 0.022);
      const sideLugGeo = new THREE.BoxGeometry(0.016, 0.012, 0.02);
      for (let i = 0; i < lugCount; i++) {
        const a = (i / lugCount) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const rOuter = R - 0.003;
        const lug = new THREE.Mesh(centerLugGeo, mats.tire);
        lug.position.set(0, c * rOuter, s * rOuter);
        lug.rotation.x = a;
        wheel.add(lug);

        // Shoulder lugs
        const side = i % 2 === 0 ? 1 : -1;
        const rSide = R - 0.011;
        const sLug = new THREE.Mesh(sideLugGeo, mats.tire);
        sLug.position.set(side * 0.026, c * rSide, s * rSide);
        sLug.rotation.x = a;
        sLug.rotation.z = -side * 0.52;
        wheel.add(sLug);
      }

      // Wide alloy enduro rim
      const rimCenterR = R - 0.072;
      const rimGeo = new THREE.TorusGeometry(rimCenterR, 0.018, 10, this.playerDetail ? 64 : 36);
      rimGeo.scale(1, 1, 1.15);
      const rim = new THREE.Mesh(rimGeo, mats.rim);
      rim.rotation.y = Math.PI / 2;
      wheel.add(rim);

      // Subtle rim decals
      for (let i = 0; i < 3; i++) {
        const arcGeo = new THREE.TorusGeometry(rimCenterR, 0.0192, 6, 8, Math.PI * 0.15);
        arcGeo.scale(1, 1, 1.15);
        const arc = new THREE.Mesh(arcGeo, mats.rimAccent);
        arc.rotation.y = Math.PI / 2;
        arc.rotation.x = (i / 3) * Math.PI * 2;
        wheel.add(arc);
      }

      // 20 spokes (10 crossing pairs)
      const spokeLen = (rimCenterR - 0.016) * 2;
      const spokeGeo = new THREE.CylinderGeometry(0.0026, 0.0026, spokeLen, 5);
      for (let i = 0; i < 10; i++) {
        const sp = new THREE.Mesh(spokeGeo, mats.spoke);
        sp.rotation.x = (i / 10) * Math.PI;
        sp.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.075;
        wheel.add(sp);
      }
    }

    // Hub shell + flanges
    const hubW = isRoad ? 0.095 : 0.115;
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, hubW, 12), mats.hub);
    hub.rotation.z = Math.PI / 2;
    wheel.add(hub);

    for (const side of [-1, 1]) {
      const flange = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.007, 14), mats.hub);
      flange.rotation.z = Math.PI / 2;
      flange.position.x = side * (hubW * 0.34);
      wheel.add(flange);
    }

    // Valve stem
    const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.032, 6), mats.hub);
    valve.position.set(0, R - (isRoad ? 0.09 : 0.10), 0);
    wheel.add(valve);

    // Centerlock disc brake rotor on left side (-X): outer steel ring + black alloy spider
    const rotorR = isRoad ? 0.08 : 0.10;
    const rotorX = -(hubW * 0.42);
    const rotorRing = new THREE.Mesh(
      new THREE.TorusGeometry(rotorR - 0.012, 0.012, 6, 28),
      mats.rotor
    );
    rotorRing.rotation.y = Math.PI / 2;
    rotorRing.scale.set(1, 1, 0.22);
    rotorRing.position.x = rotorX;
    wheel.add(rotorRing);

    const spiderCenter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.024, 0.024, 0.008, 12),
      mats.spider
    );
    spiderCenter.rotation.z = Math.PI / 2;
    spiderCenter.position.x = rotorX;
    wheel.add(spiderCenter);

    const spiderArmGeo = new THREE.BoxGeometry(0.005, rotorR * 1.75, 0.011);
    for (let i = 0; i < 3; i++) {
      const arm = new THREE.Mesh(spiderArmGeo, mats.spider);
      arm.position.x = rotorX;
      arm.rotation.x = (i / 3) * Math.PI;
      wheel.add(arm);
    }

    // Rear multi-speed cassette on right side (+X)
    if (isRear) {
      const cogCount = isRoad ? 5 : 6;
      const maxCogR = isRoad ? 0.056 : 0.095;
      const minCogR = 0.024;
      for (let i = 0; i < cogCount; i++) {
        const t = i / (cogCount - 1);
        const r = THREE.MathUtils.lerp(maxCogR, minCogR, t);
        const mat = !isRoad && i === 0 ? mats.cassetteGold : mats.cassette;
        const cog = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.004, 18), mat);
        cog.rotation.z = Math.PI / 2;
        cog.position.x = hubW * 0.22 + i * 0.0055;
        wheel.add(cog);
      }
    }

    return wheel;
  }

  /** Orient a bidon along its mounting tube, with the cap towards the top.
   * In the frame triangle, the seat and down tubes face opposite ways. */
  private addBottle(
    tubeEnd: THREE.Vector3, along: number, offset: number, length: number,
    body: THREE.Material, cap: THREE.Material
  ): void {
    const axis = tubeEnd.clone().sub(this.bbPos).normalize();
    const bottle = new THREE.Group();
    bottle.rotation.x = Math.atan2(axis.z, axis.y);
    bottle.position.copy(this.bbPos).addScaledVector(axis, along);
    bottle.position.y -= axis.z * offset;
    bottle.position.z += axis.y * offset;
    const h = length / 2;
    bottle.add(new THREE.Mesh(loft([
      { y: -h, rx: 0.026 }, { y: -h + 0.006, rx: 0.034 },
      { y: h - 0.052, rx: 0.034 }, { y: h - 0.041, rx: 0.028 },
      { y: h - 0.024, rx: 0.028 }, { y: h - 0.017, rx: 0.034 }, { y: h, rx: 0.033 },
    ], 12), body));
    bottle.add(new THREE.Mesh(loft([
      { y: h - 0.002, rx: 0.034 }, { y: h + 0.009, rx: 0.034 },
      { y: h + 0.017, rx: 0.01 }, { y: h + 0.029, rx: 0.009 },
    ], 12), cap));
    this.bodyGroup.add(bottle);
  }

  /** Builds a sculpted ergonomic cycling saddle with rails. */
  private buildSaddle(
    pos: THREE.Vector3,
    shellMat: THREE.Material,
    railMat: THREE.Material,
    accentMat: THREE.Material
  ): THREE.Group {
    const g = new THREE.Group();
    g.position.copy(pos);
    const isRoad = this.bikeType === 'road';

    // Rear wings (wide contoured back)
    const rearPad = new THREE.Mesh(
      new THREE.SphereGeometry(isRoad ? 0.068 : 0.074, 14, 10),
      shellMat
    );
    rearPad.scale.set(1.05, 0.28, 1.35);
    rearPad.position.set(0, 0.012, 0.05);
    rearPad.castShadow = true;
    g.add(rearPad);

    // Tapered nose
    const nose = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.022, 0.12, 6, 10),
      shellMat
    );
    nose.rotation.x = Math.PI / 2;
    nose.scale.set(1.1, 1, 0.55);
    nose.position.set(0, 0.008, -0.055);
    nose.castShadow = true;
    g.add(nose);

    // Subtle colored trim stripe on saddle rear
    const trim = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.009, 0.022), accentMat);
    trim.position.set(0, 0.014, 0.125);
    g.add(trim);

    // Metallic saddle rails underneath
    for (const side of [-1, 1]) {
      const rail = this.createTube(
        new THREE.Vector3(side * 0.022, -0.014, 0.07),
        new THREE.Vector3(side * 0.016, -0.008, -0.06),
        0.0038,
        railMat,
        6
      );
      g.add(rail);
    }

    return g;
  }

  /** Adds hydraulic disc brake caliper + rotor mount detail. */
  private addBrakeCaliper(parent: THREE.Object3D, pos: THREE.Vector3, mat: THREE.Material): void {
    const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.044, 0.052), mat);
    caliper.position.copy(pos);
    parent.add(caliper);
  }

  /** Builds crankset, 4-arm spider, chainring, chain runs & rear derailleur. */
  private buildDrivetrain(
    rearAxleInParent: THREE.Vector3,
    rearParent: THREE.Object3D,
    mats: {
      darkMetal: THREE.Material;
      chrome: THREE.Material;
      matteBlack: THREE.Material;
      gold: THREE.Material;
    }
  ): void {
    const isRoad = this.bikeType === 'road';
    this.crankGroup.position.copy(this.bbPos);
    this.bodyGroup.add(this.crankGroup);

    const bbShell = new THREE.Mesh(
      new THREE.CylinderGeometry(0.031, 0.031, 0.095, 14),
      mats.darkMetal
    );
    bbShell.rotation.z = Math.PI / 2;
    this.crankGroup.add(bbShell);

    // Outer chainring (larger 52T aero ring on road, 32T narrow-wide on MTB)
    const ringR = isRoad ? 0.105 : 0.074;
    const chainringOuter = new THREE.Mesh(
      new THREE.TorusGeometry(ringR - 0.012, 0.012, 8, 28),
      mats.darkMetal
    );
    chainringOuter.rotation.y = Math.PI / 2;
    chainringOuter.scale.set(1, 1, 0.3);
    chainringOuter.position.x = 0.052;
    this.crankGroup.add(chainringOuter);

    // Inner spider arms (4-arm Shimano/SRAM look)
    const spiderGeo = new THREE.BoxGeometry(0.007, ringR * 1.75, 0.016);
    for (let i = 0; i < 2; i++) {
      const arm = new THREE.Mesh(spiderGeo, mats.darkMetal);
      arm.position.x = 0.052;
      arm.rotation.x = (i * Math.PI) / 2 + 0.35;
      this.crankGroup.add(arm);
    }

    // Small inner ring on road bike (2x drivetrain)
    if (isRoad) {
      const innerRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.068, 0.007, 6, 22),
        mats.chrome
      );
      innerRing.rotation.y = Math.PI / 2;
      innerRing.scale.set(1, 1, 0.3);
      innerRing.position.x = 0.044;
      this.crankGroup.add(innerRing);
    }

    // Tapered crank arms + clipless/platform pedals
    const armGeo = new THREE.BoxGeometry(0.016, this.crankRadius, 0.032);
    const pedalGeo = isRoad
      ? new THREE.BoxGeometry(0.068, 0.016, 0.088)
      : new THREE.BoxGeometry(0.098, 0.018, 0.102);

    const rightArm = new THREE.Mesh(armGeo, mats.darkMetal);
    rightArm.position.set(0.068, this.crankRadius * 0.5, 0);
    this.crankGroup.add(rightArm);

    this.rightPedal.position.set(0.115, this.crankRadius, 0);
    this.rightPedal.add(new THREE.Mesh(pedalGeo, mats.matteBlack));
    this.crankGroup.add(this.rightPedal);

    const leftArm = new THREE.Mesh(armGeo, mats.darkMetal);
    leftArm.position.set(-0.068, -this.crankRadius * 0.5, 0);
    this.crankGroup.add(leftArm);

    this.leftPedal.position.set(-0.115, -this.crankRadius, 0);
    this.leftPedal.add(new THREE.Mesh(pedalGeo, mats.matteBlack));
    this.crankGroup.add(this.leftPedal);

    // Chain runs (upper tension & lower return)
    const chainMat = isRoad ? mats.chrome : mats.gold;
    const rearAxleWorld = rearAxleInParent.clone();
    if (rearParent === this.rearSwingarmGroup) {
      rearAxleWorld.add(this.rearSwingarmGroup.position);
    }
    const chainX = 0.052;
    this.bodyGroup.add(
      this.createTube(
        new THREE.Vector3(chainX, this.bbPos.y + ringR - 0.01, this.bbPos.z),
        new THREE.Vector3(chainX, rearAxleWorld.y + 0.038, rearAxleWorld.z),
        0.0045,
        chainMat,
        6
      )
    );
    this.bodyGroup.add(
      this.createTube(
        new THREE.Vector3(chainX, this.bbPos.y - ringR + 0.01, this.bbPos.z),
        new THREE.Vector3(chainX, rearAxleWorld.y - 0.085, rearAxleWorld.z - 0.025),
        0.0045,
        chainMat,
        6
      )
    );

    // Rear derailleur body + cage + twin jockey pulleys
    const rdGroup = new THREE.Group();
    rdGroup.position.set(0.062, rearAxleInParent.y - 0.035, rearAxleInParent.z + 0.015);
    const rdBody = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.04, 0.035), mats.darkMetal);
    rdGroup.add(rdBody);
    const rdCage = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.075, 0.022), mats.darkMetal);
    rdCage.position.set(0, -0.042, -0.02);
    rdCage.rotation.x = 0.42;
    rdGroup.add(rdCage);
    for (const [py, pz] of [
      [-0.02, -0.008],
      [-0.068, -0.036],
    ]) {
      const pulley = new THREE.Mesh(
        new THREE.CylinderGeometry(0.014, 0.014, 0.008, 10),
        mats.matteBlack
      );
      pulley.rotation.z = Math.PI / 2;
      pulley.position.set(0, py, pz);
      rdGroup.add(pulley);
    }
    rearParent.add(rdGroup);
  }

  private buildModel(envMap: THREE.Texture | null): BikeLights {
    const isRoad = this.bikeType === 'road';
    const carbonTex = getCarbonTexture();

    // === MATERIALS ===
    const frameMat = isRoad
      ? new THREE.MeshPhysicalMaterial({
          color: 0xdc2626, // Deep Italian racing crimson
          metalness: 0.45,
          roughness: 0.18,
          clearcoat: 1.0,
          clearcoatRoughness: 0.08,
          envMap,
          envMapIntensity: 1.15,
        })
      : new THREE.MeshPhysicalMaterial({
          color: 0x0f766e, // Metallic enduro emerald-teal
          metalness: 0.58,
          roughness: 0.24,
          clearcoat: 0.9,
          clearcoatRoughness: 0.12,
          envMap,
          envMapIntensity: 1.15,
        });

    const carbonMat = new THREE.MeshPhysicalMaterial({
      color: 0x22262e,
      map: carbonTex,
      metalness: 0.25,
      roughness: 0.34,
      clearcoat: 0.55,
      clearcoatRoughness: 0.22,
      envMap,
      envMapIntensity: 0.85,
    });

    const accentMat = new THREE.MeshStandardMaterial({
      color: isRoad ? 0xf8fafc : 0xf97316, // Crisp pearl white on road, copper-orange on MTB
      roughness: 0.26,
      metalness: isRoad ? 0.15 : 0.4,
      envMap,
      envMapIntensity: 0.8,
    });

    const kashimaGoldMat = new THREE.MeshPhysicalMaterial({
      color: 0xd99b26, // Iconic Kashima gold stanchion & shock coating
      metalness: 0.92,
      roughness: 0.14,
      clearcoat: 0.5,
      envMap,
      envMapIntensity: 1.35,
    });

    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x1b222c,
      metalness: 0.72,
      roughness: 0.32,
      envMap,
      envMapIntensity: 0.9,
    });

    const matteBlackMat = new THREE.MeshStandardMaterial({
      color: 0x11151b,
      roughness: 0.88,
      metalness: 0.05,
    });

    const gumwallMat = new THREE.MeshStandardMaterial({
      color: 0xc2955e,
      roughness: 0.78,
      metalness: 0.04,
    });

    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.92,
      roughness: 0.16,
      envMap,
      envMapIntensity: 1.2,
    });

    const spokeMat = new THREE.MeshStandardMaterial({
      color: isRoad ? 0x1e293b : 0x94a3b8,
      metalness: 0.8,
      roughness: 0.25,
    });

    const anodizedRedMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      metalness: 0.82,
      roughness: 0.22,
      envMap,
    });

    const headlightMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      emissive: 0xfff7d6,
      emissiveIntensity: 0.18,
      roughness: 0.1,
    });

    const tailLightMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      emissive: 0xef4444,
      emissiveIntensity: 0.28,
      roughness: 0.18,
    });

    const wheelMats = {
      tire: matteBlackMat,
      sidewall: gumwallMat,
      rim: isRoad ? carbonMat : darkMetalMat,
      rimAccent: accentMat,
      hub: darkMetalMat,
      spoke: spokeMat,
      rotor: chromeMat,
      spider: darkMetalMat,
      cassette: chromeMat,
      cassetteGold: kashimaGoldMat,
    };

    // === 0. SOFT GROUND CONTACT SHADOW ===
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(isRoad ? 0.82 : 1.05, isRoad ? 1.95 : 2.2),
      new THREE.MeshBasicMaterial({
        map: this.createContactShadowTexture(),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(0, 0.022, -0.02);
    this.root.add(shadowPlane);

    // Steering pivot sits at head tube center
    this.steerPivot.position.copy(this.steerOrigin);
    this.bodyGroup.add(this.steerPivot);

    let headlight: THREE.SpotLight;

    if (isRoad) {
      headlight = this.buildRoadFrameAndCockpit(
        wheelMats,
        {
          frameMat,
          carbonMat,
          accentMat,
          darkMetalMat,
          matteBlackMat,
          chromeMat,
          headlightMat,
          tailLightMat,
        },
        envMap
      );
    } else {
      headlight = this.buildFullSusMtbFrameAndCockpit(
        wheelMats,
        {
          frameMat,
          carbonMat,
          accentMat,
          kashimaGoldMat,
          darkMetalMat,
          matteBlackMat,
          chromeMat,
          anodizedRedMat,
          headlightMat,
          tailLightMat,
        }
      );
    }

    // === SCULPTED ANIMATED CYCLIST ===
    this.buildCyclist(
      {
        helmetMat: isRoad ? accentMat : frameMat,
        accentMat,
        carbonMat,
        darkMetalMat,
        matteBlackMat,
      },
      envMap
    );

    return {
      headlight,
      headlightMat,
      tailLightMat,
    };
  }

  private buildRoadFrameAndCockpit(
    wheelMats: Parameters<Bicycle['buildWheel']>[1],
    mats: {
      frameMat: THREE.Material;
      carbonMat: THREE.Material;
      accentMat: THREE.Material;
      darkMetalMat: THREE.Material;
      matteBlackMat: THREE.Material;
      chromeMat: THREE.Material;
      headlightMat: THREE.Material;
      tailLightMat: THREE.Material;
    },
    envMap: THREE.Texture | null
  ): THREE.SpotLight {
    const bb = this.bbPos.clone();
    const seatCluster = new THREE.Vector3(0, 0.77, 0.24);
    const droppedStayJoint = new THREE.Vector3(0, 0.65, 0.20);
    const headBottom = new THREE.Vector3(0, 0.67, -0.40);
    const headTop = new THREE.Vector3(0, 0.84, -0.35);
    const rearAxle = new THREE.Vector3(0, this.wheelRadius, 0.50);

    // Aero flattened carbon main triangle (red upper + exposed carbon lower two-tone)
    const dtMid = new THREE.Vector3().lerpVectors(bb, headBottom, 0.52);
    this.bodyGroup.add(this.createTube(bb, dtMid, 0.027, mats.carbonMat, 12, 0.025, 0.72, 1.25));
    this.bodyGroup.add(this.createTube(dtMid, headBottom, 0.025, mats.frameMat, 12, 0.026, 0.72, 1.25));
    // Crisp white racing band on down tube
    const band1 = new THREE.Vector3().lerpVectors(bb, headBottom, 0.49);
    const band2 = new THREE.Vector3().lerpVectors(bb, headBottom, 0.55);
    this.bodyGroup.add(this.createTube(band1, band2, 0.0265, mats.accentMat, 12, 0.0265, 0.74, 1.27));

    // Sleek aero top tube (tapers toward seat cluster)
    this.bodyGroup.add(this.createTube(seatCluster, headTop, 0.017, mats.frameMat, 12, 0.023, 0.78, 1.15));
    // Aero seat tube (blends into carbon BB)
    this.bodyGroup.add(this.createTube(bb, seatCluster, 0.021, mats.carbonMat, 12, 0.019, 0.72, 1.22));
    // Integrated tapered head tube
    this.bodyGroup.add(this.createTube(headBottom, headTop, 0.026, mats.frameMat, 14, 0.024));

    // Dropped aero seatstays + horizontal chainstays
    for (const side of [-1, 1]) {
      const bbSide = new THREE.Vector3(side * 0.032, bb.y, bb.z);
      const seatSide = new THREE.Vector3(side * 0.018, droppedStayJoint.y, droppedStayJoint.z);
      const rearSide = new THREE.Vector3(side * 0.052, rearAxle.y, rearAxle.z);
      this.bodyGroup.add(this.createTube(bbSide, rearSide, 0.013, mats.carbonMat, 10, 0.009));
      this.bodyGroup.add(this.createTube(seatSide, rearSide, 0.0085, mats.frameMat, 8, 0.0075));
    }

    // Twin aero bidons (water bottles) inside main triangle
    this.addBottle(headBottom, 0.31, 0.061, 0.175, mats.accentMat, mats.matteBlackMat);
    this.addBottle(seatCluster, 0.213, -0.055, 0.175, mats.accentMat, mats.matteBlackMat);

    // Aero D-shaped carbon seatpost + sculpted race saddle
    const seatTop = new THREE.Vector3(0, 0.96, 0.295);
    this.bodyGroup.add(this.createTube(seatCluster, seatTop, 0.014, mats.carbonMat, 10, 0.013, 0.72, 1.35));
    this.bodyGroup.add(
      this.buildSaddle(new THREE.Vector3(0, 0.975, 0.29), mats.matteBlackMat, mats.chromeMat, mats.frameMat)
    );

    // Aero seatpost-mounted rear LED tail light
    const tailHousing = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.058, 0.022), mats.darkMetalMat);
    tailHousing.position.set(0, 0.875, 0.285);
    tailHousing.rotation.x = -0.3;
    this.bodyGroup.add(tailHousing);

    const tailLens = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.046, 0.01), mats.tailLightMat);
    tailLens.position.set(0, 0.875, 0.297);
    tailLens.rotation.x = -0.3;
    this.bodyGroup.add(tailLens);

    // Rear wheel + disc brake caliper + drivetrain
    this.rearWheel = this.buildWheel(true, wheelMats);
    this.rearWheel.position.copy(rearAxle);
    this.bodyGroup.add(this.rearWheel);
    this.addBrakeCaliper(
      this.bodyGroup,
      new THREE.Vector3(-0.048, rearAxle.y + 0.05, rearAxle.z - 0.05),
      mats.darkMetalMat
    );
    this.buildDrivetrain(rearAxle, this.bodyGroup, {
      darkMetal: mats.darkMetalMat,
      chrome: mats.chromeMat,
      matteBlack: mats.matteBlackMat,
      gold: mats.chromeMat,
    });

    // === ROAD AERO CARBON FORK & DROP BAR COCKPIT (in steerPivot) ===
    const forkCrown = new THREE.Vector3(0, -0.09, -0.025);
    const frontAxleLocal = new THREE.Vector3(
      0,
      this.wheelRadius - this.steerOrigin.y,
      -0.52 - this.steerOrigin.z
    );

    // Sculpted aero fork crown + bladed carbon fork legs
    const crown = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.042, 0.048), mats.frameMat);
    crown.position.copy(forkCrown);
    this.steerPivot.add(crown);

    for (const side of [-1, 1]) {
      const top = new THREE.Vector3(side * 0.036, forkCrown.y - 0.01, forkCrown.z);
      const bot = new THREE.Vector3(side * 0.048, frontAxleLocal.y, frontAxleLocal.z);
      this.steerPivot.add(this.createTube(top, bot, 0.018, mats.frameMat, 10, 0.011, 0.55, 1.45));
    }

    // Front wheel + flat-mount disc caliper
    this.frontWheel = this.buildWheel(false, wheelMats);
    this.frontWheel.position.copy(frontAxleLocal);
    this.steerPivot.add(this.frontWheel);
    this.addBrakeCaliper(
      this.steerPivot,
      new THREE.Vector3(-0.045, frontAxleLocal.y + 0.05, frontAxleLocal.z + 0.045),
      mats.darkMetalMat
    );

    // One-piece aero bar and stem, hoods and levers (roadCockpit.ts)
    const barTapeMat = new THREE.MeshStandardMaterial({ color: 0x1b1d23, roughness: 0.9, metalness: 0.02 });
    buildRoadCockpit(this.steerPivot, { carbon: mats.carbonMat, tape: barTapeMat, metal: mats.darkMetalMat, accent: mats.frameMat });

    // Out-front head unit, its screen turned up towards the rider
    this.steerPivot.add(this.createTube(new THREE.Vector3(0, 0.108, -0.112), new THREE.Vector3(0, 0.126, -0.19), 0.008, mats.darkMetalMat, 8, 0.009, 1.6, 0.6));
    this.mountComputer(mats.matteBlackMat, new THREE.Vector3(0, 0.155, -0.195));

    // Sleek under-computer aero LED headlight
    const lightHousing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.019, 0.017, 0.072, 12),
      mats.darkMetalMat
    );
    lightHousing.rotation.x = Math.PI / 2;
    lightHousing.position.set(0, 0.098, -0.155);
    this.steerPivot.add(lightHousing);

    const lightLens = new THREE.Mesh(new THREE.CircleGeometry(0.016, 12), mats.headlightMat);
    lightLens.rotation.y = Math.PI;
    lightLens.position.set(0, 0.098, -0.192);
    this.steerPivot.add(lightLens);

    const headlight = new THREE.SpotLight(0xfffbeb, 0, 42, Math.PI * 0.24, 0.52, 1.35);
    headlight.position.set(0, 0.098, -0.2);
    const lightTarget = new THREE.Object3D();
    lightTarget.position.set(0, -0.65, -15);
    this.steerPivot.add(lightTarget);
    headlight.target = lightTarget;
    this.steerPivot.add(headlight);

    return headlight;
  }

  private buildFullSusMtbFrameAndCockpit(
    wheelMats: Parameters<Bicycle['buildWheel']>[1],
    mats: {
      frameMat: THREE.Material;
      carbonMat: THREE.Material;
      accentMat: THREE.Material;
      kashimaGoldMat: THREE.Material;
      darkMetalMat: THREE.Material;
      matteBlackMat: THREE.Material;
      chromeMat: THREE.Material;
      anodizedRedMat: THREE.Material;
      headlightMat: THREE.Material;
      tailLightMat: THREE.Material;
    }
  ): THREE.SpotLight {
    const bb = this.bbPos.clone();
    const mainPivot = new THREE.Vector3(0, 0.39, 0.14);
    const seatCluster = new THREE.Vector3(0, 0.74, 0.26);
    const headBottom = new THREE.Vector3(0, 0.75, -0.44);
    const headTop = new THREE.Vector3(0, 0.89, -0.375);
    const rearAxleWorld = new THREE.Vector3(0, this.wheelRadius, 0.59);
    this.rearAxleZ = rearAxleWorld.z;
    this.frontAxleZ = -0.64;

    // === 1. HYDROFORMED FRONT TRIANGLE ===
    // Beefy down tube + black downtube rock guard
    this.bodyGroup.add(this.createTube(bb, headBottom, 0.031, mats.frameMat, 14, 0.029, 0.92, 1.15));
    const guardP1 = new THREE.Vector3().lerpVectors(bb, headBottom, 0.08);
    const guardP2 = new THREE.Vector3().lerpVectors(bb, headBottom, 0.45);
    this.bodyGroup.add(
      this.createTube(
        guardP1.clone().add(new THREE.Vector3(0, -0.012, 0.008)),
        guardP2.clone().add(new THREE.Vector3(0, -0.012, 0.008)),
        0.024,
        mats.matteBlackMat,
        10,
        0.022
      )
    );

    // Copper-orange accent stripe on upper down tube
    const stripe1 = new THREE.Vector3().lerpVectors(bb, headBottom, 0.56);
    const stripe2 = new THREE.Vector3().lerpVectors(bb, headBottom, 0.82);
    this.bodyGroup.add(this.createTube(stripe1, stripe2, 0.0305, mats.accentMat, 12, 0.0298, 0.92, 1.15));

    // Low-slung modern sloped top tube + seat-tube gusset brace
    this.bodyGroup.add(this.createTube(seatCluster, headTop, 0.021, mats.frameMat, 12, 0.026, 1.1, 0.85));
    const braceTop = new THREE.Vector3().lerpVectors(seatCluster, headTop, 0.24);
    const braceSeat = new THREE.Vector3().lerpVectors(bb, seatCluster, 0.76);
    this.bodyGroup.add(this.createTube(braceSeat, braceTop, 0.013, mats.frameMat, 10));

    // Seat tube + tapered head tube
    this.bodyGroup.add(this.createTube(bb, seatCluster, 0.023, mats.frameMat, 12, 0.022));
    this.bodyGroup.add(this.createTube(headBottom, headTop, 0.029, mats.darkMetalMat, 14, 0.026));

    // Compact Fidlock-style trail water bottle on down tube
    this.addBottle(headBottom, 0.385, 0.068, 0.145, mats.matteBlackMat, mats.accentMat);

    // Dropper seatpost (black outer collar + Kashima gold telescoping dropper stanchion!)
    const dropperCollar = new THREE.Vector3(0, 0.78, 0.275);
    const seatTop = new THREE.Vector3(0, 0.95, 0.33);
    this.bodyGroup.add(this.createTube(seatCluster, dropperCollar, 0.021, mats.darkMetalMat, 10));
    this.bodyGroup.add(this.createTube(dropperCollar, seatTop, 0.0155, mats.kashimaGoldMat, 12));
    this.bodyGroup.add(
      this.buildSaddle(new THREE.Vector3(0, 0.968, 0.32), mats.matteBlackMat, mats.chromeMat, mats.accentMat)
    );

    // Under-saddle trail rear LED tail light
    const tailHousing = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.032, 0.03), mats.darkMetalMat);
    tailHousing.position.set(0, 0.925, 0.435);
    this.bodyGroup.add(tailHousing);
    const tailLens = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.024, 0.012), mats.tailLightMat);
    tailLens.position.set(0, 0.925, 0.451);
    this.bodyGroup.add(tailLens);

    // === 2. ARTICULATED 4-BAR REAR SWINGARM + ROCKER LINK + PIGGYBACK SHOCK ===
    this.rearSwingarmGroup.position.copy(mainPivot);
    this.bodyGroup.add(this.rearSwingarmGroup);

    const rearAxleLocal = rearAxleWorld.clone().sub(mainPivot);

    // CNC main pivot bolt
    const pivotBolt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.02, 0.02, 0.105, 12),
      mats.darkMetalMat
    );
    pivotBolt.rotation.z = Math.PI / 2;
    this.rearSwingarmGroup.add(pivotBolt);

    // Twin sculpted chainstays + seatstays + chainstay rubber protector
    const rockerTopLocal = new THREE.Vector3(0, 0.25, 0.14);
    for (const side of [-1, 1]) {
      const csStart = new THREE.Vector3(side * 0.042, 0, 0);
      const csEnd = new THREE.Vector3(side * 0.068, rearAxleLocal.y, rearAxleLocal.z);
      this.rearSwingarmGroup.add(this.createTube(csStart, csEnd, 0.016, mats.frameMat, 10, 0.012));

      const ssTop = new THREE.Vector3(side * 0.044, rockerTopLocal.y, rockerTopLocal.z);
      this.rearSwingarmGroup.add(this.createTube(ssTop, csEnd, 0.012, mats.frameMat, 10, 0.01));

      // Pivot bearing cap at seatstay-rocker joint
      const bearing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.013, 0.013, 0.016, 10),
        mats.accentMat
      );
      bearing.rotation.z = Math.PI / 2;
      bearing.position.copy(ssTop);
      this.rearSwingarmGroup.add(bearing);
    }

    // Seatstay arch bridge above rear tire
    this.rearSwingarmGroup.add(
      this.createTube(
        new THREE.Vector3(-0.048, rockerTopLocal.y - 0.06, rockerTopLocal.z + 0.08),
        new THREE.Vector3(0.048, rockerTopLocal.y - 0.06, rockerTopLocal.z + 0.08),
        0.011,
        mats.darkMetalMat,
        8
      )
    );

    // Rear 29er wheel + brake caliper + derailleur inside swingarm so they move with suspension!
    this.rearWheel = this.buildWheel(true, wheelMats);
    this.rearWheel.position.copy(rearAxleLocal);
    this.rearSwingarmGroup.add(this.rearWheel);
    this.addBrakeCaliper(
      this.rearSwingarmGroup,
      new THREE.Vector3(-0.056, rearAxleLocal.y + 0.055, rearAxleLocal.z - 0.055),
      mats.darkMetalMat
    );
    this.buildDrivetrain(rearAxleLocal, this.rearSwingarmGroup, {
      darkMetal: mats.darkMetalMat,
      chrome: mats.chromeMat,
      matteBlack: mats.matteBlackMat,
      gold: mats.kashimaGoldMat,
    });

    // Rocker link pivoting on seat tube
    this.rockerLinkGroup.position.copy(this.rockerPivotPos);
    this.bodyGroup.add(this.rockerLinkGroup);
    const rockerCenterBolt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.016, 0.016, 0.088, 12),
      mats.accentMat
    );
    rockerCenterBolt.rotation.z = Math.PI / 2;
    this.rockerLinkGroup.add(rockerCenterBolt);
    for (const side of [-1, 1]) {
      const linkPlate = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.032, 0.14), mats.darkMetalMat);
      linkPlate.position.set(side * 0.036, -0.012, -0.015);
      linkPlate.rotation.x = 0.25;
      this.rockerLinkGroup.add(linkPlate);
    }

    // Rear piggyback air shock (dynamically telescopes & aims between frame mount and rocker link)
    this.shockBodyGroup.position.copy(this.shockFrameMount);
    this.bodyGroup.add(this.shockBodyGroup);

    // Main air can (along +Y of shockBodyGroup)
    const airCan = new THREE.Mesh(new THREE.CylinderGeometry(0.023, 0.021, 0.165, 14), mats.darkMetalMat);
    airCan.position.y = 0.082;
    this.shockBodyGroup.add(airCan);

    // Piggyback oil reservoir cylinder parallel to air can
    const piggyback = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.014, 0.105, 12),
      mats.darkMetalMat
    );
    piggyback.position.set(0, 0.065, -0.034);
    this.shockBodyGroup.add(piggyback);

    // Anodized red rebound adjuster dial + Kashima shock cap
    const redDial = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.012, 0.016, 10),
      mats.anodizedRedMat
    );
    redDial.position.set(0, 0.012, -0.034);
    this.shockBodyGroup.add(redDial);

    // Telescoping Kashima-gold shock shaft (anchored to rocker shock eyelet, points back into air can)
    this.bodyGroup.add(this.shockShaftGroup);
    const shaftMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.013, 0.013, 0.155, 12),
      mats.kashimaGoldMat
    );
    shaftMesh.position.y = -0.077;
    this.shockShaftGroup.add(shaftMesh);

    const sagRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.0145, 0.003, 6, 14),
      mats.anodizedRedMat
    );
    sagRing.rotation.x = Math.PI / 2;
    sagRing.position.y = -0.045;
    this.shockShaftGroup.add(sagRing);

    // === 3. TELESCOPING LONG-TRAVEL FRONT FORK & WIDE ENDURO COCKPIT (in steerPivot) ===
    const forkCrown = new THREE.Vector3(0, -0.07, -0.032);
    const frontAxleLocal = new THREE.Vector3(
      0,
      this.wheelRadius - this.steerOrigin.y,
      -0.64 - this.steerOrigin.z
    );
    this.forkAxisLocal.subVectors(frontAxleLocal, forkCrown).normalize();

    // Beefy CNC fork crown
    const crownMesh = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.038, 0.052), mats.darkMetalMat);
    crownMesh.position.copy(forkCrown);
    this.steerPivot.add(crownMesh);

    // Anodized blue/red top-cap air & compression dials on fork crown
    const leftDial = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.012, 10), mats.anodizedRedMat);
    leftDial.position.set(-0.056, forkCrown.y + 0.022, forkCrown.z);
    this.steerPivot.add(leftDial);
    const rightDial = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.012, 10), mats.accentMat);
    rightDial.position.set(0.056, forkCrown.y + 0.022, forkCrown.z);
    this.steerPivot.add(rightDial);

    // Fixed upper 38mm Kashima-gold stanchions
    const forkLen = forkCrown.distanceTo(frontAxleLocal);
    const stanchionEnd = forkCrown.clone().addScaledVector(this.forkAxisLocal, forkLen * 0.62);
    for (const side of [-1, 1]) {
      const top = new THREE.Vector3(side * 0.056, forkCrown.y, forkCrown.z);
      const bot = new THREE.Vector3(side * 0.056, stanchionEnd.y, stanchionEnd.z);
      this.steerPivot.add(this.createTube(top, bot, 0.0165, mats.kashimaGoldMat, 12));
    }

    // Telescoping lower fork casting + arch bridge + brake caliper + 29er front wheel
    this.steerPivot.add(this.forkLowersGroup);
    const lowerTop = forkCrown.clone().addScaledVector(this.forkAxisLocal, forkLen * 0.44);
    for (const side of [-1, 1]) {
      const top = new THREE.Vector3(side * 0.058, lowerTop.y, lowerTop.z);
      const bot = new THREE.Vector3(side * 0.058, frontAxleLocal.y, frontAxleLocal.z);
      this.forkLowersGroup.add(this.createTube(top, bot, 0.022, mats.matteBlackMat, 12, 0.019));

      // Dust wiper seal ring at top of lower leg
      const wiper = new THREE.Mesh(
        new THREE.CylinderGeometry(0.024, 0.024, 0.016, 12),
        mats.darkMetalMat
      );
      wiper.position.copy(top);
      wiper.quaternion.setFromUnitVectors(this.upVec, this.forkAxisLocal);
      this.forkLowersGroup.add(wiper);
    }

    // Curved magnesium fork arch bridge connecting lowers above the front tire
    const archCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.058, lowerTop.y - 0.015, lowerTop.z - 0.01),
      new THREE.Vector3(-0.042, lowerTop.y + 0.025, lowerTop.z - 0.025),
      new THREE.Vector3(0, lowerTop.y + 0.04, lowerTop.z - 0.03),
      new THREE.Vector3(0.042, lowerTop.y + 0.025, lowerTop.z - 0.025),
      new THREE.Vector3(0.058, lowerTop.y - 0.015, lowerTop.z - 0.01),
    ]);
    this.forkLowersGroup.add(
      new THREE.Mesh(new THREE.TubeGeometry(archCurve, 14, 0.011, 8, false), mats.matteBlackMat)
    );

    // Front wheel + 4-piston disc caliper
    this.frontWheel = this.buildWheel(false, wheelMats);
    this.frontWheel.position.copy(frontAxleLocal);
    this.forkLowersGroup.add(this.frontWheel);
    this.addBrakeCaliper(
      this.forkLowersGroup,
      new THREE.Vector3(-0.054, frontAxleLocal.y + 0.055, frontAxleLocal.z + 0.055),
      mats.darkMetalMat
    );

    // Short CNC enduro stem (35mm) + wide 780mm riser handlebar
    const stemBase = new THREE.Vector3(0, 0.088, 0.03);
    const stemTip = new THREE.Vector3(0, 0.115, -0.025);
    this.steerPivot.add(this.createTube(stemBase, stemTip, 0.02, mats.darkMetalMat, 10, 0.022));

    const barCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.39, 0.15, 0.02),
      new THREE.Vector3(-0.22, 0.145, -0.005),
      new THREE.Vector3(-0.08, 0.12, -0.024),
      new THREE.Vector3(0, 0.115, -0.025),
      new THREE.Vector3(0.08, 0.12, -0.024),
      new THREE.Vector3(0.22, 0.145, -0.005),
      new THREE.Vector3(0.39, 0.15, 0.02),
    ]);
    const barMesh = new THREE.Mesh(new THREE.TubeGeometry(barCurve, 24, 0.014, 10, false), mats.carbonMat);
    barMesh.castShadow = true;
    this.steerPivot.add(barMesh);

    // Lock-on grips with gold anodized lock rings + hydraulic brake levers
    for (const side of [-1, 1]) {
      const gStart = new THREE.Vector3(side * 0.25, 0.146, 0.0);
      const gEnd = new THREE.Vector3(side * 0.39, 0.15, 0.02);
      this.steerPivot.add(this.createTube(gStart, gEnd, 0.019, mats.matteBlackMat, 10));
      const lockRing = this.createTube(
        gStart,
        new THREE.Vector3().lerpVectors(gStart, gEnd, 0.12),
        0.0205,
        mats.kashimaGoldMat,
        10
      );
      this.steerPivot.add(lockRing);

      // Hydraulic brake lever & reservoir
      const lever = this.createTube(
        new THREE.Vector3(side * 0.22, 0.138, -0.022),
        new THREE.Vector3(side * 0.30, 0.134, -0.055),
        0.005,
        mats.darkMetalMat,
        6
      );
      this.steerPivot.add(lever);
    }

    // Head unit out in front of the stem, over the light
    this.mountComputer(mats.matteBlackMat, new THREE.Vector3(0, 0.198, -0.075));

    // Rugged bar-mounted trail LED headlight
    const lightHousing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.026, 0.023, 0.078, 12),
      mats.darkMetalMat
    );
    lightHousing.rotation.x = Math.PI / 2;
    lightHousing.position.set(0, 0.148, -0.065);
    this.steerPivot.add(lightHousing);

    const lightLens = new THREE.Mesh(new THREE.CircleGeometry(0.022, 12), mats.headlightMat);
    lightLens.rotation.y = Math.PI;
    lightLens.position.set(0, 0.148, -0.105);
    this.steerPivot.add(lightLens);

    const headlight = new THREE.SpotLight(0xfffbeb, 0, 44, Math.PI * 0.26, 0.55, 1.35);
    headlight.position.set(0, 0.148, -0.12);
    const lightTarget = new THREE.Object3D();
    lightTarget.position.set(0, -0.65, -15);
    this.steerPivot.add(lightTarget);
    headlight.target = lightTarget;
    this.steerPivot.add(headlight);

    this.updateRearSuspension(0.2);

    return headlight;
  }

  /** Updates MTB 4-bar rear swingarm, rocker link, and telescoping piggyback shock. */
  private updateRearSuspension(rearComp: number): void {
    if (this.bikeType !== 'mtb') return;

    // Swingarm rotates upward (-X rotation moves rear wheel at +Z upward along +Y)
    this.rearSwingarmGroup.rotation.x = -rearComp * 0.15;
    // Rocker link rotates in sync (-X drives front eyelet downward into the rear shock)
    this.rockerLinkGroup.rotation.x = -rearComp * 0.42;

    // Compute world-in-bodyGroup position of rocker shock eyelet
    this.tmpV1.copy(this.rockerShockOffset);
    this.tmpV1.applyAxisAngle(this.xAxis, this.rockerLinkGroup.rotation.x);
    this.tmpV1.add(this.rockerPivotPos);

    // Aim shock body from shockFrameMount -> rocker eyelet
    this.tmpDir.subVectors(this.tmpV1, this.shockFrameMount).normalize();
    this.shockBodyGroup.quaternion.setFromUnitVectors(this.upVec, this.tmpDir);

    // Anchor shock shaft at rocker eyelet and point back toward shockFrameMount
    this.shockShaftGroup.position.copy(this.tmpV1);
    this.shockShaftGroup.quaternion.setFromUnitVectors(this.upVec, this.tmpDir);
  }

  private buildCyclist(
    mats: {
      helmetMat: THREE.Material;
      accentMat: THREE.Material;
      carbonMat: THREE.Material;
      darkMetalMat: THREE.Material;
      matteBlackMat: THREE.Material;
    },
    envMap: THREE.Texture | null
  ): void {
    const isRoad = this.bikeType === 'road';

    const jerseyMat = new THREE.MeshStandardMaterial({
      color: isRoad ? 0x0f172a : 0x334155, // Pro stealth navy/black road kit vs slate enduro jersey
      roughness: 0.62,
      metalness: 0.05,
    });

    const jerseyPanelMat = new THREE.MeshStandardMaterial({
      color: isRoad ? 0xdc2626 : 0x14b8a6, // Matching crimson road chest stripe / teal MTB panels
      roughness: 0.55,
      metalness: 0.08,
    });

    const shortsMat = new THREE.MeshStandardMaterial({
      color: isRoad ? 0x0b0f17 : 0x1e293b,
      roughness: 0.78,
    });

    const skinMat = new THREE.MeshStandardMaterial({
      color: 0xeec092,
      roughness: 0.68,
    });

    const sockMat = new THREE.MeshStandardMaterial({
      color: isRoad ? 0xf8fafc : 0x1f2937,
      roughness: 0.75,
    });

    const shoeMat = new THREE.MeshStandardMaterial({
      color: isRoad ? 0xf8fafc : 0x18181b, // Crisp pro white road shoes vs stealth MTB flats
      roughness: 0.35,
      metalness: 0.1,
    });

    const visorMat = new THREE.MeshPhysicalMaterial({
      color: isRoad ? 0x0284c7 : 0xf97316, // Iridescent blue road shades / orange MTB trail lenses
      metalness: 0.85,
      roughness: 0.08,
      clearcoat: 1.0,
      envMap,
      envMapIntensity: 1.4,
    });

    const backpackMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.84,
    });

    // === PELVIS GROUP (allows subtle standing sprint lift!) ===
    this.cyclistPelvisGroup.position.copy(this.basePelvisPos);
    this.bodyGroup.add(this.cyclistPelvisGroup);

    const pelvis = new THREE.Mesh(
      loft(
        [
          { y: -0.1, rx: 0.075, rz: 0.075 },
          { y: -0.06, rx: 0.135, rz: 0.1 },
          { y: 0.0, rx: 0.15, rz: 0.108 },
          { y: 0.07, rx: 0.142, rz: 0.1 },
        ],
        14,
        2.3
      ),
      shortsMat
    );
    pelvis.castShadow = true;
    this.cyclistPelvisGroup.add(pelvis);

    // === TORSO PIVOT ===
    this.cyclistTorsoPivot.position.set(0, 0.055, -0.01);
    this.cyclistTorsoPivot.rotation.x = this.baseTorsoLean;
    this.cyclistPelvisGroup.add(this.cyclistTorsoPivot);

    // One continuous torso from waist to neck, split at the ribs into the two jersey colours
    const lowerTorso = new THREE.Mesh(
      loft(
        [
          { y: -0.03, rx: 0.136, rz: 0.098 },
          { y: 0.06, rx: 0.138, rz: 0.098 },
          { y: 0.15, rx: 0.14, rz: 0.097 },
          { y: 0.235, rx: 0.156, rz: 0.104 },
        ],
        this.playerDetail ? 28 : 16,
        2.4
      ),
      jerseyMat
    );
    lowerTorso.castShadow = true;
    this.cyclistTorsoPivot.add(lowerTorso);

    const upperTorso = new THREE.Mesh(
      loft(
        [
          { y: 0.235, rx: 0.156, rz: 0.104 },
          { y: 0.33, rx: 0.172, rz: 0.108, z: -0.004 },
          { y: 0.41, rx: 0.176, rz: 0.1 },
          { y: 0.455, rx: 0.14, rz: 0.085 },
          { y: 0.485, rx: 0.075, rz: 0.066 },
        ],
        this.playerDetail ? 28 : 16,
        2.4
      ),
      jerseyPanelMat
    );
    if (this.playerDetail) {
      // Project the same mountain motif on chest and back, without a UV seam
      // along the spine. Keep the sleeve material solid.
      const geo = upperTorso.geometry;
      const pos = geo.attributes.position;
      const uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        uv[i * 2] = 0.5 + pos.getX(i) / 0.36;
        uv[i * 2 + 1] = (pos.getY(i) - 0.235) / 0.25;
      }
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      upperTorso.material = jerseyPanelMat.clone();
      upperTorso.material.color.set(0xffffff);
      upperTorso.material.map = jerseyPrint(isRoad);
    }
    upperTorso.castShadow = true;
    this.cyclistTorsoPivot.add(upperTorso);

    // Collar
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.07, 0.04, 12), jerseyMat);
    collar.position.set(0, 0.49, 0);
    this.cyclistTorsoPivot.add(collar);

    if (isRoad) {
      // Road cyclist: sleek rear jersey pockets & aero white racing band
      const band = new THREE.Mesh(
        loft(
          [
            { y: 0.222, rx: 0.156, rz: 0.104 },
            { y: 0.262, rx: 0.162, rz: 0.107 },
          ],
          this.playerDetail ? 28 : 16,
          2.4
        ),
        mats.accentMat
      );
      this.cyclistTorsoPivot.add(band);

      for (const px of [-0.07, 0, 0.07]) {
        const pocket = new THREE.Mesh(loft([
          { y: -0.052, rx: 0.026, rz: 0.011 },
          { y: -0.044, rx: 0.034, rz: 0.019 },
          { y: 0.048, rx: 0.034, rz: 0.023 },
          { y: 0.054, rx: 0.033, rz: 0.019 },
        ], 10, 3), jerseyMat);
        pocket.position.set(px, 0.122, px ? 0.084 : 0.098);
        pocket.rotation.y = px * 5;
        this.cyclistTorsoPivot.add(pocket);
      }
    } else {
      // MTB cyclist: contoured hydration pack + shoulder straps
      this.cyclistTorsoPivot.add(gearMesh('pack'));

      for (const side of [-1, 1]) {
        const strap = this.createTube(
          new THREE.Vector3(side * 0.09, 0.44, 0.06),
          new THREE.Vector3(side * 0.11, 0.20, -0.10),
          0.016,
          backpackMat,
          6
        );
        this.cyclistTorsoPivot.add(strap);
      }
    }

    // === NECK, HEAD, SUNGLASSES & HELMET ===
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.525, -0.025);
    // Counter-pitch so rider looks straight down the road
    headGroup.rotation.x = -this.baseTorsoLean * 0.78;
    this.cyclistTorsoPivot.add(headGroup);

    // Shared head (eye line lands at y ≈ 0.085, where the shades and helmet sit)
    const head = buildHead({ skin: skinMat, dark: mats.matteBlackMat });
    head.position.set(0, -0.1, 0);
    headGroup.add(head);

    // Wraparound pro cycling shield eyewear (Oakley Sutro / POC Aspire style)
    const shades = new THREE.Mesh(
      new THREE.CylinderGeometry(0.104, 0.102, 0.048, 16, 1, true, Math.PI * 0.66, Math.PI * 0.68),
      visorMat
    );
    shades.scale.set(0.84, 1, 1);
    shades.position.set(0, 0.086, -0.005);
    headGroup.add(shades);

    // Thin matte top frame bar on the sunglasses
    const shadeFrame = new THREE.Mesh(
      new THREE.CylinderGeometry(0.105, 0.105, 0.007, 16, 1, true, Math.PI * 0.66, Math.PI * 0.68),
      mats.matteBlackMat
    );
    shadeFrame.scale.set(0.84, 1, 1);
    shadeFrame.position.set(0, 0.111, -0.005);
    headGroup.add(shadeFrame);

    // Subtle Y-straps descending along both cheeks
    const strapMat = mats.matteBlackMat;
    for (const side of [-1, 1]) {
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.095, 0.014), strapMat);
      strap.position.set(side * 0.082, 0.04, -0.012);
      strap.rotation.z = side * 0.24;
      strap.rotation.x = -0.18;
      headGroup.add(strap);
    }

    const epsMat = new THREE.MeshStandardMaterial({
      color: 0x15181d,
      roughness: 0.88,
      metalness: 0.04,
    });

    // Helmet shell
    if (isRoad) {
      // Pro aero road helmet inspired by Specialized S-Works Evade 3 / Giro Eclipse / POC Ventral:
      // pearl-white elongated Kamm-tail upper shell, matte black lower EPS & rear diffuser,
      // longitudinal sculpted aero ribs, recessed dark vent channels, crimson pro-team stripe,
      // and rear occipital retention dial.
      const roadWhiteMat = new THREE.MeshPhysicalMaterial({
        color: 0xf4f6f9,
        roughness: 0.22,
        metalness: 0.04,
        clearcoat: 0.65,
        clearcoatRoughness: 0.18,
      });
      const roadCrimsonMat = new THREE.MeshStandardMaterial({
        color: 0xdc2626,
        roughness: 0.35,
        metalness: 0.08,
      });

      // Lower matte-black in-mold EPS core (visible inside vents & along lower temple line)
      const epsCore = new THREE.Mesh(
        new THREE.SphereGeometry(0.111, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.54),
        epsMat
      );
      epsCore.scale.set(0.95, 0.88, 1.24);
      epsCore.position.set(0, 0.09, 0.02);
      headGroup.add(epsCore);

      // Sculpted pearl-white aero upper shell
      const shell = new THREE.Mesh(
        new THREE.SphereGeometry(0.116, this.playerDetail ? 36 : 22, this.playerDetail ? 20 : 14, 0, Math.PI * 2, 0, Math.PI * 0.49),
        roadWhiteMat
      );
      shell.scale.set(0.97, 0.9, 1.26);
      shell.position.set(0, 0.095, 0.02);
      shell.castShadow = true;
      headGroup.add(shell);

      // Elongated Kamm-tail aero rear fairing (flared, clipped back like S-Works Evade)
      const kammTail = new THREE.Mesh(
        new THREE.CylinderGeometry(0.068, 0.092, 0.085, 14),
        roadWhiteMat
      );
      kammTail.rotation.x = Math.PI / 2 - 0.16;
      kammTail.scale.set(1.02, 1.0, 0.68);
      kammTail.position.set(0, 0.122, 0.115);
      kammTail.castShadow = true;
      headGroup.add(kammTail);

      // Recessed dark Kamm-tail rear exhaust diffuser port (iconic pro-aero rear signature)
      const rearDiffuser = new THREE.Mesh(
        new THREE.BoxGeometry(0.082, 0.032, 0.018),
        epsMat
      );
      rearDiffuser.position.set(0, 0.117, 0.151);
      rearDiffuser.rotation.x = -0.18;
      headGroup.add(rearDiffuser);

      // Twin crimson pro-team aero stripes hugging the curved crown flush
      for (const side of [-1, 1]) {
        const stripe = new THREE.Mesh(
          new THREE.TorusGeometry(0.109, 0.005, 6, 18, Math.PI * 0.72),
          roadCrimsonMat
        );
        stripe.rotation.set(0, Math.PI / 2, Math.PI * 0.14);
        stripe.scale.set(1.25, 0.91, 1);
        stripe.position.set(side * 0.032, 0.095, 0.02);
        headGroup.add(stripe);
      }

      // Recessed dark longitudinal aero vent channels (front intake + rear exhaust slots)
      for (const vx of [-0.046, -0.018, 0.018, 0.046]) {
        const frontVent = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.014, 0.046), epsMat);
        frontVent.position.set(vx, 0.152 - Math.abs(vx) * 0.25, -0.072 + Math.abs(vx) * 0.35);
        frontVent.rotation.x = 0.55;
        frontVent.rotation.y = -vx * 2.2;
        headGroup.add(frontVent);

        const rearVent = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.016, 0.05), epsMat);
        rearVent.position.set(vx * 0.92, 0.156 - Math.abs(vx) * 0.22, 0.104 - Math.abs(vx) * 0.25);
        rearVent.rotation.x = -0.45;
        rearVent.rotation.y = vx * 2.0;
        headGroup.add(rearVent);
      }

      // Crisp lower EPS rim wrapping temples and tail
      const lowerRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.108, 0.01, 8, 24),
        epsMat
      );
      lowerRim.rotation.x = Math.PI / 2 - 0.06;
      lowerRim.scale.set(0.96, 1.23, 1);
      lowerRim.position.set(0, 0.086, 0.022);
      headGroup.add(lowerRim);

      // Rear occipital fit cradle + crimson micro-dial
      const cradle = new THREE.Mesh(
        new THREE.TorusGeometry(0.062, 0.0065, 6, 12, Math.PI * 0.72),
        epsMat
      );
      cradle.rotation.set(Math.PI / 2 + 0.26, 0, Math.PI * 0.14);
      cradle.position.set(0, 0.054, 0.055);
      headGroup.add(cradle);

      const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.008, 10), roadCrimsonMat);
      dial.rotation.x = Math.PI / 2;
      dial.position.set(0, 0.052, 0.112);
      headGroup.add(dial);
    } else {
      // Enduro / trail open-face MTB helmet inspired by Fox Speedframe Pro / POC Tectal Race / TLD A3:
      // two-tone matte slate + vibrant teal crown/rear ribs, deep occipital drop, flush dark
      // exhaust vents, rear goggle-strap clip, Kashima-gold micro-dial & visor pivot bolts.
      const mtbShellMat = new THREE.MeshStandardMaterial({
        color: 0x2a3b44,
        roughness: 0.72,
        metalness: 0.06,
      });
      const mtbTealMat = new THREE.MeshStandardMaterial({
        color: 0x14b8a6,
        roughness: 0.52,
        metalness: 0.1,
      });
      const mtbGoldMat = new THREE.MeshStandardMaterial({
        color: 0xe59824,
        roughness: 0.28,
        metalness: 0.72,
      });

      // Matte-black EPS core underneath
      const epsCore = new THREE.Mesh(
        new THREE.SphereGeometry(0.113, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.6),
        epsMat
      );
      epsCore.scale.set(0.95, 0.9, 1.15);
      epsCore.position.set(0, 0.09, 0.016);
      headGroup.add(epsCore);

      // Main matte slate-teal trail shell
      const shell = new THREE.Mesh(
        new THREE.SphereGeometry(0.118, this.playerDetail ? 36 : 22, this.playerDetail ? 20 : 14, 0, Math.PI * 2, 0, Math.PI * 0.56),
        mtbShellMat
      );
      shell.scale.set(0.97, 0.92, 1.17);
      shell.position.set(0, 0.094, 0.016);
      shell.castShadow = true;
      headGroup.add(shell);

      // Sculpted matte-teal crown ribs hugging the shell flush (Fox / TLD signature)
      for (const side of [-1, 1]) {
        const rib = new THREE.Mesh(
          new THREE.TorusGeometry(0.109, 0.0075, 6, 18, Math.PI * 0.68),
          mtbTealMat
        );
        rib.rotation.set(0, Math.PI / 2, Math.PI * 0.16);
        rib.scale.set(1.16, 0.92, 1);
        rib.position.set(side * 0.036, 0.094, 0.016);
        headGroup.add(rib);
      }

      // Rear sculpted spoiler brow above the exhaust vents
      const rearCrest = new THREE.Mesh(
        new THREE.CylinderGeometry(0.096, 0.104, 0.018, 16, 1, false, -Math.PI * 0.28, Math.PI * 0.56),
        mtbTealMat
      );
      rearCrest.scale.set(0.98, 1, 1.16);
      rearCrest.position.set(0, 0.118, 0.032);
      rearCrest.rotation.x = -0.2;
      headGroup.add(rearCrest);

      // Bold recessed dark rear exhaust ports & top crown vents (flush on outer contour)
      for (const vx of [-0.044, 0, 0.044]) {
        const rearPort = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.022, 0.02), epsMat);
        rearPort.position.set(vx, 0.102 - Math.abs(vx) * 0.15, 0.144 - Math.abs(vx) * 0.45);
        rearPort.rotation.x = -0.32;
        rearPort.rotation.y = vx * 3.0;
        headGroup.add(rearPort);

        const topPort = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.014, 0.044), epsMat);
        topPort.position.set(vx * 0.85, 0.194 - Math.abs(vx) * 0.45, -0.015 + Math.abs(vx) * 0.2);
        topPort.rotation.x = 0.15;
        headGroup.add(topPort);
      }

      // Lower matte-black EPS wrap rim
      const lowerRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.11, 0.011, 8, 22),
        epsMat
      );
      lowerRim.rotation.x = Math.PI / 2 + 0.06;
      lowerRim.scale.set(0.96, 1.14, 1);
      lowerRim.position.set(0, 0.074, 0.018);
      headGroup.add(lowerRim);

      // Rear goggle-strap retention clip + occipital cradle with Kashima-gold micro-dial
      const goggleClip = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.032, 0.014), mtbTealMat);
      goggleClip.position.set(0, 0.072, 0.144);
      goggleClip.rotation.x = -0.14;
      headGroup.add(goggleClip);

      const cradle = new THREE.Mesh(
        new THREE.TorusGeometry(0.066, 0.007, 6, 12, Math.PI * 0.72),
        epsMat
      );
      cradle.rotation.set(Math.PI / 2 + 0.24, 0, Math.PI * 0.14);
      cradle.position.set(0, 0.042, 0.048);
      headGroup.add(cradle);

      const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.01, 10), mtbGoldMat);
      dial.rotation.x = Math.PI / 2;
      dial.position.set(0, 0.042, 0.112);
      headGroup.add(dial);

      // Sculpted contoured MTB trail visor (curved arch hugging the brow + gold pivot bolts)
      const peakOuter = new THREE.Mesh(
        new THREE.CylinderGeometry(0.104, 0.122, 0.014, 16, 1, false, Math.PI * 0.7, Math.PI * 0.6),
        mtbShellMat
      );
      peakOuter.scale.set(0.98, 1, 0.86);
      peakOuter.position.set(0, 0.126, -0.064);
      peakOuter.rotation.x = 0.16;
      peakOuter.castShadow = true;
      headGroup.add(peakOuter);

      // Thin teal underside trim lip on the visor + anodized gold side pivot screws
      const peakLip = new THREE.Mesh(
        new THREE.CylinderGeometry(0.105, 0.121, 0.0045, 16, 1, true, Math.PI * 0.72, Math.PI * 0.56),
        mtbTealMat
      );
      peakLip.scale.set(0.98, 1, 0.87);
      peakLip.position.set(0, 0.118, -0.065);
      peakLip.rotation.x = 0.16;
      headGroup.add(peakLip);

      for (const side of [-1, 1]) {
        const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.009, 8), mtbGoldMat);
        bolt.rotation.z = Math.PI / 2;
        bolt.position.set(side * 0.108, 0.112, -0.052);
        headGroup.add(bolt);
      }
    }

    // === DYNAMIC 2-BONE IK ARMS (track steering handlebars live!) ===
    const gripLocalBase = isRoad
      ? HOOD_GRIP
      : new THREE.Vector3(0.32, 0.15, 0.01); // Wide MTB grips

    for (const side of [-1, 1]) {
      const upperGroup = new THREE.Group();
      const upperMesh = new THREE.Mesh(
        limbSegment(this.upperArmLen, 0.047, 0.035, { bulge: 0.003, bulgeAt: 0.35, radial: this.playerDetail ? 16 : 10 }),
        isRoad ? jerseyPanelMat : jerseyMat
      );
      upperMesh.castShadow = true;
      upperGroup.add(upperMesh);
      this.bodyGroup.add(upperGroup);

      const forearmGroup = new THREE.Group();
      const forearmMesh = new THREE.Mesh(
        limbSegment(this.forearmLen, 0.034, 0.025, { bulge: 0.004, bulgeAt: 0.25, radial: this.playerDetail ? 16 : 10 }),
        skinMat
      );
      forearmMesh.castShadow = true;
      forearmGroup.add(forearmMesh);
      this.bodyGroup.add(forearmGroup);

      const handMesh = new THREE.Mesh(gloveGeometry(side < 0), shortsMat);
      handMesh.castShadow = true;
      this.bodyGroup.add(handMesh);

      this.arms.push({
        side,
        shoulderLocal: new THREE.Vector3(side * 0.175, 0.43, -0.01),
        gripLocal: new THREE.Vector3(side * gripLocalBase.x, gripLocalBase.y, gripLocalBase.z),
        upperGroup,
        forearmGroup,
        handMesh,
      });
    }

    // === DYNAMIC 2-BONE IK PEDALING LEGS ===
    const legConfigs = [
      { sideX: -0.115, phaseOffset: Math.PI },
      { sideX: 0.115, phaseOffset: 0 },
    ];

    for (const cfg of legConfigs) {
      const hipPos = new THREE.Vector3(cfg.sideX, this.basePelvisPos.y - 0.02, this.basePelvisPos.z);

      const thighGroup = new THREE.Group();
      thighGroup.position.copy(hipPos);
      // Shorts over the thigh, bare knee below (knee pad on the MTB)
      const cuffT = 0.7;
      const thighR = (t: number): number => 0.074 - 0.026 * t + 0.006 * Math.exp(-Math.pow((t - 0.3) / 0.3, 2));
      const thighSections = (t0: number, t1: number, pad: number): LoftSection[] => {
        const out: LoftSection[] = [];
        for (let i = 0; i <= 4; i++) {
          const t = t0 + ((t1 - t0) * i) / 4;
          out.push({ y: -this.thighLen * t, rx: thighR(t) + pad, rz: (thighR(t) + pad) * 1.08 });
        }
        return out;
      };
      const shortsLeg = new THREE.Mesh(
        loft([{ y: 0.05, rx: 0.045 }, ...thighSections(0, cuffT, 0.003)], 12),
        shortsMat
      );
      shortsLeg.castShadow = true;
      thighGroup.add(shortsLeg);

      const lowerThigh = new THREE.Mesh(
        loft([...thighSections(cuffT, 1, isRoad ? 0 : 0.004), { y: -this.thighLen - 0.03, rx: 0.03 }], 12),
        isRoad ? skinMat : mats.darkMetalMat // Knee pad on MTB!
      );
      lowerThigh.castShadow = true;
      thighGroup.add(lowerThigh);
      this.bodyGroup.add(thighGroup);

      const shinGroup = new THREE.Group();
      const sockT = 0.66;
      const calfMesh = new THREE.Mesh(
        loft(
          [
            { y: 0.03, rx: 0.032 },
            { y: 0, rx: 0.045, rz: 0.047 },
            { y: -this.shinLen * 0.25, rx: 0.047, rz: 0.053, z: 0.008 },
            { y: -this.shinLen * 0.45, rx: 0.041, rz: 0.045, z: 0.005 },
            { y: -this.shinLen * sockT, rx: 0.033, rz: 0.035 },
          ],
          12
        ),
        skinMat
      );
      calfMesh.castShadow = true;
      shinGroup.add(calfMesh);

      const sockMesh = new THREE.Mesh(
        loft(
          [
            { y: -this.shinLen * sockT + 0.004, rx: 0.035, rz: 0.037 },
            { y: -this.shinLen * 0.85, rx: 0.031, rz: 0.033 },
            { y: -this.shinLen, rx: 0.03, rz: 0.034 },
          ],
          12
        ),
        sockMat
      );
      shinGroup.add(sockMesh);
      this.bodyGroup.add(shinGroup);

      // Sculpted cycling shoe (rounded upper + stiff carbon/rubber sole)
      const footGroup = new THREE.Group();
      const shoeUpper = new THREE.Mesh(
        loft(
          [
            { y: 0.0, rx: 0.036, rz: 0.092, z: -0.022 },
            { y: 0.022, rx: 0.035, rz: 0.088, z: -0.02 },
            { y: 0.045, rx: 0.032, rz: 0.06, z: 0.0 },
            { y: 0.066, rx: 0.03, rz: 0.04, z: 0.018 },
          ],
          12,
          2.5
        ),
        shoeMat
      );
      shoeUpper.position.y = -0.014;
      shoeUpper.castShadow = true;
      footGroup.add(shoeUpper);

      const sole = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.014, 0.175), mats.matteBlackMat);
      sole.position.set(0, -0.004, -0.02);
      footGroup.add(sole);
      this.bodyGroup.add(footGroup);

      this.legs.push({
        hipPos,
        thighGroup,
        shinGroup,
        footMesh: footGroup,
        sideX: cfg.sideX,
        phaseOffset: cfg.phaseOffset,
      });
    }
  }

  /**
   * 2-bone planar IK in the YZ plane so the cyclist's feet track the spinning pedals
   * with natural forward-bending knees.
   */
  private updateCyclistLegs(pelvisLiftY: number): void {
    const L1 = this.thighLen;
    const L2 = this.shinLen;

    for (const leg of this.legs) {
      const hipY = leg.hipPos.y + pelvisLiftY;
      const hipZ = leg.hipPos.z - pelvisLiftY * 0.5;
      leg.thighGroup.position.set(leg.sideX, hipY, hipZ);

      const a = this.crankAngle + leg.phaseOffset;
      const footY = this.bbPos.y + Math.cos(a) * this.crankRadius + 0.025;
      const footZ = this.bbPos.z + Math.sin(a) * this.crankRadius;

      const knee = kneeAngle(hipY, hipZ, footY, footZ, L1, L2);
      const kneeZ = hipZ + Math.cos(knee) * L1;
      const kneeY = hipY + Math.sin(knee) * L1;

      this.tmpDir.set(0, kneeY - hipY, kneeZ - hipZ).normalize();
      leg.thighGroup.quaternion.setFromUnitVectors(this.downVec, this.tmpDir);

      leg.shinGroup.position.set(leg.sideX, kneeY, kneeZ);
      this.tmpDir.set(0, footY - kneeY, footZ - kneeZ).normalize();
      leg.shinGroup.quaternion.setFromUnitVectors(this.downVec, this.tmpDir);

      leg.footMesh.position.set(leg.sideX, footY, footZ - 0.01);
    }
  }

  /**
   * 2-bone 3D IK for both arms so the rider's hands stay locked onto the steering
   * handlebars (or road STI hoods) even while cornering & bobbing!
   */
  private updateCyclistArms(steerAngle: number): void {
    const L1 = this.upperArmLen;
    const L2 = this.forearmLen;
    const cosS = Math.cos(steerAngle);
    const sinS = Math.sin(steerAngle);

    // Ensure pelvis & torso local transforms are up-to-date
    this.cyclistPelvisGroup.updateMatrix();
    this.cyclistTorsoPivot.updateMatrix();

    for (const arm of this.arms) {
      // Shoulder position in bodyGroup space
      const shoulder = this.tmpV1
        .copy(arm.shoulderLocal)
        .applyMatrix4(this.cyclistTorsoPivot.matrix)
        .applyMatrix4(this.cyclistPelvisGroup.matrix);

      // Grip position in bodyGroup space (rotate gripLocal around Y by steerAngle + steerOrigin)
      const gx = arm.gripLocal.x * cosS + arm.gripLocal.z * sinS + this.steerOrigin.x;
      const gy = arm.gripLocal.y + this.steerOrigin.y;
      const gz = -arm.gripLocal.x * sinS + arm.gripLocal.z * cosS + this.steerOrigin.z;
      const hand = this.tmpV2.set(gx, gy, gz);

      // Vector shoulder -> hand
      const toHand = this.tmpV3.subVectors(hand, shoulder);
      const rawDist = toHand.length();
      const dist = THREE.MathUtils.clamp(rawDist, 0.12, L1 + L2 - 0.008);
      const dir = toHand.divideScalar(rawDist || 1);

      // Bend pole vector: elbows bend slightly downward & outward
      const pole = this.tmpV4.set(arm.side * 0.45, -1.0, 0.15).normalize();
      // Orthogonalize pole against dir
      const proj = pole.dot(dir);
      pole.addScaledVector(dir, -proj).normalize();

      const cosA = THREE.MathUtils.clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
      const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

      // Elbow position = shoulder + dir*(L1*cosA) + pole*(L1*sinA)
      const elbowX = shoulder.x + dir.x * (L1 * cosA) + pole.x * (L1 * sinA);
      const elbowY = shoulder.y + dir.y * (L1 * cosA) + pole.y * (L1 * sinA);
      const elbowZ = shoulder.z + dir.z * (L1 * cosA) + pole.z * (L1 * sinA);

      arm.upperGroup.position.copy(shoulder);
      this.tmpDir.set(elbowX - shoulder.x, elbowY - shoulder.y, elbowZ - shoulder.z).normalize();
      arm.upperGroup.quaternion.setFromUnitVectors(this.downVec, this.tmpDir);

      arm.forearmGroup.position.set(elbowX, elbowY, elbowZ);
      this.tmpDir.set(hand.x - elbowX, hand.y - elbowY, hand.z - elbowZ).normalize();
      arm.forearmGroup.quaternion.setFromUnitVectors(this.downVec, this.tmpDir);
      // From the saddle only the forearms are drawn: long enough that no open elbow shows
      const reach = this.povViewActive ? 1.7 : 1;
      arm.forearmGroup.scale.y = reach;
      arm.forearmGroup.position.addScaledVector(this.tmpDir, L2 * (1 - reach));

      arm.handMesh.position.copy(hand);
      // Along a hood the fingers close over its outside, across a flat bar over its front
      arm.handMesh.rotation.y = steerAngle + (this.bikeType === 'road' ? 0 : arm.side * (Math.PI / 2));
    }
  }

  private syncRiderVisibility(): void {
    const show = this.riderVisible && !this.povViewActive;
    this.cyclistPelvisGroup.visible = show;
    for (const arm of this.arms) {
      arm.upperGroup.visible = show;
      // Keep forearms and gloved hands visibly holding the hoods/handlebars in POV
      arm.forearmGroup.visible = this.riderVisible;
      arm.handMesh.visible = this.riderVisible;
    }
    for (const leg of this.legs) {
      leg.thighGroup.visible = show;
      leg.shinGroup.visible = show;
      leg.footMesh.visible = show;
    }
  }

  /** Shows or hides the cyclist (hidden while the bike stands parked). */
  public setRiderVisible(visible: boolean): void {
    this.riderVisible = visible;
    if (!visible) {
      this.povViewActive = false;
      this.computer.sleep();
    }
    this.syncRiderVisibility();
  }

  /** First-person POV view: hides torso/head/legs so nothing clips the lens while keeping forearms & hands on the bars. */
  public setPovView(active: boolean): void {
    if (this.povViewActive === active) return;
    this.povViewActive = active;
    if (!active) this.computer.sleep();
    this.syncRiderVisibility();
  }

  public getPovCameraPose(outPos: THREE.Vector3, outLook: THREE.Vector3): void {
    this.root.updateMatrixWorld(true);
    outPos.copy(this.povEyeLocal).applyMatrix4(this.bodyGroup.matrixWorld);
    outLook.copy(this.povLookLocal).applyMatrix4(this.bodyGroup.matrixWorld);
  }

  public setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    // The SpotLight stays in the scene and is switched by intensity only. Hiding it would
    // change the scene's light count, and every lit shader would be rebuilt: daytime rain or
    // fog switches headlights on with the street lamps off, a light setup the boot prewarm
    // (main.ts) does not cover, so each such change froze the game for seconds.
    this.lights.headlight.visible = true;
    this.lights.headlight.intensity = on ? 46 : 0;
    this.lights.headlightMat.emissiveIntensity = on ? 2.8 : 0.18;
  }

  public areHeadlightsOn(): boolean {
    return this.headlightsOn;
  }

  /** Reset accumulated animation phases before an independent debug snapshot. */
  public resetVisuals(): void {
    this.frontWheel.rotation.x = this.rearWheel.rotation.x = 0;
    this.crankAngle = this.crankGroup.rotation.x = this.leftPedal.rotation.x = this.rightPedal.rotation.x = 0;
    this.cyclistPelvisGroup.position.copy(this.basePelvisPos);
    this.bodyGroup.rotation.z = 0;
  }

  public updateVisuals(
    dt: number,
    speed: number,
    steerAngle: number,
    braking: boolean,
    leanAngle: number,
    frontCompression = 0,
    rearCompression = 0,
    isSprinting = false,
    pitch = 0,
    /** The rider's real crank rpm (turbo trainer); without it the legs follow the speed. */
    cadence?: number
  ): void {
    // Pivot front fork, handlebars, wheel & LED headlight with steering
    this.steerPivot.rotation.y = steerAngle;

    // Spin wheels proportionally to forward speed
    const wheelSpin = -(speed * dt) / this.wheelRadius;
    this.frontWheel.rotation.x += wheelSpin;
    this.rearWheel.rotation.x += wheelSpin;

    // Full-suspension MTB articulation (telescoping front fork + 4-bar rear swingarm & shock)
    if (this.bikeType === 'mtb') {
      const forkTravel = frontCompression * 0.115; // 115mm visible fork travel
      this.forkLowersGroup.position.copy(this.forkAxisLocal).multiplyScalar(-forkTravel);
      this.updateRearSuspension(rearCompression);
    }

    // Spin crankset when moving forward (freewheel coasts when reversing or stopped)
    if (cadence !== undefined ? cadence > 0 : speed > 0.25) {
      const cadenceScale = isSprinting ? 0.88 : 0.72;
      const cadenceRate = cadence !== undefined ? (cadence * Math.PI) / 30 : Math.min(13.0, 2.4 + speed * cadenceScale);
      this.crankAngle -= cadenceRate * dt;
      this.crankGroup.rotation.x = this.crankAngle;
      this.leftPedal.rotation.x = -this.crankAngle;
      this.rightPedal.rotation.x = -this.crankAngle;
    }

    // Out-of-the-saddle sprint posture & athletic cadence bob
    const targetSprintLift = isSprinting && speed > 2.5 ? 0.065 : 0;
    const currentLift = this.cyclistPelvisGroup.position.y - this.basePelvisPos.y;
    const liftY = THREE.MathUtils.lerp(currentLift, targetSprintLift, Math.min(1, dt * 8));
    this.cyclistPelvisGroup.position.set(
      this.basePelvisPos.x,
      this.basePelvisPos.y + liftY,
      this.basePelvisPos.z - liftY * 0.6
    );

    const bobAmp = speed > 0.5 ? Math.min(isSprinting ? 0.055 : 0.032, speed * 0.0028) : 0;
    this.cyclistTorsoPivot.rotation.x =
      this.baseTorsoLean - liftY * 1.4 + Math.sin(this.crankAngle * 2) * bobAmp;
    this.cyclistTorsoPivot.rotation.z = Math.cos(this.crankAngle) * bobAmp * (isSprinting ? 1.5 : 0.85);

    // Update cyclist pedaling legs & steering-tracked arms
    this.updateCyclistLegs(liftY);
    this.updateCyclistArms(steerAngle);

    // Lean bicycle & cyclist smoothly INTO corners!
    this.bodyGroup.rotation.z = THREE.MathUtils.lerp(
      this.bodyGroup.rotation.z,
      leanAngle,
      Math.min(1, dt * 10)
    );

    this.standOnWheels(pitch);

    // Rear red LED tail light (brighter when braking or headlights on)
    this.lights.tailLightMat.emissiveIntensity = braking
      ? 3.2
      : this.headlightsOn
        ? 1.5
        : 0.28;
  }
}
