import * as THREE from 'three';
import { buildHand, buildHead, limbSegment, loft } from './CharacterParts';

// Project the same mountain print onto the two panels of the windbreaker.
// The front is divided by the zip. Both panels flex with the existing torso.
function windbreaker(geo: THREE.BufferGeometry): THREE.Mesh {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#109f9b';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#ffb547';
  ctx.beginPath();
  ctx.arc(158, 95, 29, 0, Math.PI * 2);
  ctx.fill();
  const ridge = (color: string, heights: number[]) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, 256);
    heights.forEach((y, i) => ctx.lineTo(i * 256 / (heights.length - 1), y));
    ctx.lineTo(256, 256);
    ctx.fill();
  };
  ridge('#cef5df', [123, 108, 116, 96, 78, 99, 112, 95, 104, 98, 118]);
  ridge('#176479', [133, 119, 124, 109, 82, 110, 117, 101, 109, 102, 127]);
  ridge('#102f49', [114, 132, 123, 135, 125, 118, 130, 123, 114, 124, 112]);
  ctx.fillStyle = '#3cc3b6';
  ctx.fillRect(0, 143, 256, 5);
  ctx.fillStyle = '#ffb547';
  ctx.fillRect(0, 152, 256, 2);
  for (const [x, y, w] of [[144, 144, 28], [150, 149, 18], [155, 157, 8]]) ctx.fillRect(x, y, w, 2);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const p = geo.attributes.position;
  const uv = [];
  for (let i = 0; i < p.count; i++) uv.push(0.5 + p.getX(i) / 0.4, (p.getY(i) + 0.08) / 0.58);
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const torso = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map, roughness: 0.68 }));
  torso.castShadow = true;
  return torso;
}

export type PedestrianPose = 'walk' | 'wade' | 'swim' | 'sit';

export interface PedestrianAnimInput {
  /** Forward speed over ground or water, m/s (negative = stepping backward). */
  speed: number;
  /** Yaw rate, rad/s (used to turn on the spot with small steps). */
  turnRate: number;
  pose: PedestrianPose;
  running: boolean;
  /** Basketball in both hands: 0 held at the chest, then down and up to 1, arms stretched after the throw. */
  shoot?: number;
}

interface Limb {
  /** Shoulder or hip joint. */
  upper: THREE.Group;
  /** Elbow or knee joint. */
  lower: THREE.Group;
  side: number;
}

const HIP_Y = 0.96;
const THIGH = 0.45;
const SHIN = 0.44;
const UPPER_ARM = 0.29;
const FOREARM = 0.25;

/**
 * Stylised villager built from lofted body parts (see CharacterParts, shared with the cyclists):
 * teal windbreaker, jeans, white trainers. Fully procedural animation: walk, run, wade,
 * front crawl / treading water, and sitting at a helm.
 *
 * Local frame matches the vehicles: front = -Z, up = +Y, origin between the feet.
 */
export class Pedestrian {
  public readonly root = new THREE.Group();

  /** Everything above the feet origin; pitched forward for the crawl. */
  private readonly body = new THREE.Group();
  private readonly pelvis = new THREE.Group();
  private readonly spine = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly arms: Limb[] = [];
  private readonly legs: Limb[] = [];

  private phase = 0;
  private swimPhase = 0;
  private idleTime = 0;
  /** 0 = upright, 1 = horizontal crawl. */
  private crawl = 0;
  private sitBlend = 0;

  constructor() {
    const jacket = new THREE.MeshStandardMaterial({ color: 0x0f9f9a, roughness: 0.62 });
    const jacketDark = new THREE.MeshStandardMaterial({ color: 0x0b6f6c, roughness: 0.7 });
    const jeans = new THREE.MeshStandardMaterial({ color: 0x2c3e64, roughness: 0.85 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xe0ac86, roughness: 0.7 });
    const hair = new THREE.MeshStandardMaterial({ color: 0x3b2414, roughness: 0.9 });
    const shoe = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.55 });
    const sole = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 });

    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, shadow = true): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = shadow;
      return m;
    };

    this.root.add(this.body);
    this.pelvis.position.set(0, HIP_Y, 0);
    this.body.add(this.pelvis);

    // Hips and seat of the jeans (the jacket hem overlaps the top)
    this.pelvis.add(
      mesh(
        loft(
          [
            { y: -0.105, rx: 0.07, rz: 0.075, z: 0.004 },
            { y: -0.07, rx: 0.14, rz: 0.1, z: 0.008 },
            { y: -0.01, rx: 0.168, rz: 0.116, z: 0.01 },
            { y: 0.07, rx: 0.165, rz: 0.112, z: 0.006 },
            { y: 0.14, rx: 0.155, rz: 0.105 },
          ],
          14,
          2.4
        ),
        jeans
      )
    );

    // Spine / torso: one continuous windbreaker from hem to collar
    this.spine.position.set(0, 0.08, 0);
    this.pelvis.add(this.spine);
    this.spine.add(
      windbreaker(
        loft(
          [
            { y: -0.075, rx: 0.178, rz: 0.124, z: 0.006 },
            { y: -0.05, rx: 0.186, rz: 0.13, z: 0.006 },
            { y: 0.02, rx: 0.182, rz: 0.126, z: 0.004 },
            { y: 0.12, rx: 0.172, rz: 0.118 },
            { y: 0.24, rx: 0.184, rz: 0.124, z: -0.004 },
            { y: 0.35, rx: 0.196, rz: 0.13, z: -0.006 },
            { y: 0.43, rx: 0.19, rz: 0.118 },
            { y: 0.475, rx: 0.15, rz: 0.1, z: 0.004 },
            { y: 0.5, rx: 0.09, rz: 0.08, z: 0.008 },
          ],
          22,
          2.3
        )
      )
    );
    // Elasticated hem, zip & stand collar
    this.spine.add(
      mesh(
        loft(
          [
            { y: -0.085, rx: 0.184, rz: 0.129, z: 0.006 },
            { y: -0.045, rx: 0.19, rz: 0.134, z: 0.006 },
          ],
          22,
          2.3
        ),
        jacketDark,
        false
      )
    );
    // Zip follows the front of the jacket from hem to collar
    const zipLine = [
      [-0.07, -0.119],
      [0.02, -0.123],
      [0.12, -0.119],
      [0.24, -0.129],
      [0.35, -0.137],
      [0.44, -0.121],
    ];
    for (let i = 0; i < zipLine.length - 1; i++) {
      const [y0, z0] = zipLine[i];
      const [y1, z1] = zipLine[i + 1];
      const seg = mesh(new THREE.BoxGeometry(0.014, Math.hypot(y1 - y0, z1 - z0) + 0.004, 0.006), jacketDark, false);
      seg.position.set(0, (y0 + y1) / 2, (z0 + z1) / 2);
      seg.rotation.x = Math.atan2(z1 - z0, y1 - y0);
      this.spine.add(seg);
    }
    this.spine.add(
      mesh(
        loft(
          [
            { y: 0.475, rx: 0.074, rz: 0.076, z: 0.01 },
            { y: 0.535, rx: 0.066, rz: 0.07, z: 0.012 },
          ],
          12
        ),
        jacketDark
      )
    );

    // Head
    this.head.position.set(0, 0.5, 0);
    this.spine.add(this.head);
    this.head.add(buildHead({ skin, hair, dark: sole }));

    // Arms (shoulder -> elbow -> hand), hanging along -Y
    for (const side of [-1, 1]) {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.194, 0.4, 0.0);
      this.spine.add(shoulder);
      shoulder.add(mesh(limbSegment(UPPER_ARM, 0.066, 0.048, { bulge: 0.004, bulgeAt: 0.35 }), jacket));
      const elbow = new THREE.Group();
      elbow.position.y = -UPPER_ARM;
      shoulder.add(elbow);
      elbow.add(mesh(limbSegment(FOREARM, 0.046, 0.036, { bulge: 0.003, bulgeAt: 0.25 }), jacket));
      const cuff = mesh(new THREE.CylinderGeometry(0.039, 0.037, 0.032, 10), jacketDark, false);
      cuff.position.y = -FOREARM + 0.004;
      elbow.add(cuff);
      const hand = buildHand(skin, side);
      hand.position.y = -FOREARM - 0.012;
      elbow.add(hand);
      this.arms.push({ upper: shoulder, lower: elbow, side });
    }

    // Legs (hip -> knee -> foot)
    for (const side of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(side * 0.088, 0, 0);
      this.pelvis.add(hip);
      hip.add(mesh(limbSegment(THIGH, 0.086, 0.058, { bulge: 0.004, bulgeAt: 0.3, depth: 1.08 }), jeans));
      const knee = new THREE.Group();
      knee.position.y = -THIGH;
      hip.add(knee);
      // Straight-cut jeans: calf swell at the back, open hem above the ankle
      knee.add(
        mesh(
          loft(
            [
              { y: 0.035, rx: 0.045 },
              { y: 0, rx: 0.058, rz: 0.061 },
              { y: -0.12, rx: 0.056, rz: 0.062, z: 0.007 },
              { y: -0.27, rx: 0.05, rz: 0.053, z: 0.004 },
              { y: -0.385, rx: 0.05, rz: 0.054 },
            ],
            10
          ),
          jeans
        )
      );
      const foot = new THREE.Group();
      foot.position.y = -SHIN;
      knee.add(foot);
      const ankle = mesh(new THREE.CylinderGeometry(0.032, 0.034, 0.09, 8), shoe, false);
      ankle.position.y = 0.03;
      foot.add(ankle);
      // Trainer: rounded toe box sloping up to a padded ankle collar, on a darker sole
      foot.add(
        mesh(
          loft(
            [
              { y: -0.048, rx: 0.05, rz: 0.13, z: -0.045 },
              { y: -0.02, rx: 0.049, rz: 0.126, z: -0.043 },
              { y: 0.005, rx: 0.045, rz: 0.095, z: -0.018 },
              { y: 0.028, rx: 0.041, rz: 0.06, z: 0.008 },
              { y: 0.045, rx: 0.037, rz: 0.046, z: 0.012 },
            ],
            12,
            2.6
          ),
          shoe
        )
      );
      foot.add(
        mesh(
          loft(
            [
              { y: -0.07, rx: 0.05, rz: 0.13, z: -0.045 },
              { y: -0.045, rx: 0.053, rz: 0.134, z: -0.045 },
            ],
            12,
            2.6
          ),
          sole,
          false
        )
      );
      this.legs.push({ upper: hip, lower: knee, side });
    }

    // Soft contact shadow so the feet read as planted
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
    grad.addColorStop(0, 'rgba(0,0,0,0.45)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.75, 0.75),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(canvas),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.02;
    shadow.name = 'contactShadow';
    this.root.add(shadow);
    this.contactShadow = shadow;
  }

  private readonly contactShadow: THREE.Mesh;

  private readonly handAt = new THREE.Vector3();
  /** World position of a ball held between the two hands. */
  public handsCentre(out: THREE.Vector3): THREE.Vector3 {
    out.set(0, 0, 0);
    for (const arm of this.arms) {
      arm.lower.updateWorldMatrix(true, false);
      out.addScaledVector(this.handAt.set(0, -FOREARM - 0.09, -0.07).applyMatrix4(arm.lower.matrixWorld), 0.5);
    }
    return out;
  }

  /** Eases a joint angle toward a target along the shortest arc. */
  private static ease(current: number, target: number, k: number): number {
    let d = target - current;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return current + d * k;
  }

  public update(dt: number, a: PedestrianAnimInput): void {
    const k = 1 - Math.exp(-dt * 14);
    const kSlow = 1 - Math.exp(-dt * 5);
    const speed = a.speed;
    const absSpeed = Math.abs(speed);
    const ease = Pedestrian.ease;
    this.idleTime += dt;

    const swimming = a.pose === 'swim';
    const sitting = a.pose === 'sit';
    this.crawl += ((swimming && absSpeed > 0.35 ? 1 : 0) - this.crawl) * kSlow;
    this.sitBlend += ((sitting ? 1 : 0) - this.sitBlend) * (1 - Math.exp(-dt * 10));
    this.contactShadow.visible = a.pose === 'walk';

    // Targets: [hipX, kneeX, shoulderX, shoulderZ, elbowX] per side, plus body pitch/bob
    let bob = 0;
    let lean = 0;
    let spineTwist = 0;

    if (sitting) {
      for (const leg of this.legs) {
        leg.upper.rotation.x = ease(leg.upper.rotation.x, 1.45, k);
        leg.upper.rotation.z = ease(leg.upper.rotation.z, leg.side * 0.08, k);
        leg.lower.rotation.x = ease(leg.lower.rotation.x, -1.35, k);
      }
      for (const arm of this.arms) {
        arm.upper.rotation.x = ease(arm.upper.rotation.x, 0.95, k);
        arm.upper.rotation.z = ease(arm.upper.rotation.z, arm.side * 0.06, k);
        arm.lower.rotation.x = ease(arm.lower.rotation.x, 0.75, k);
      }
      // Lean into the boat's acceleration a little
      lean = THREE.MathUtils.clamp(-0.05 + absSpeed * 0.004, -0.1, 0.12);
    } else if (swimming) {
      const moving = absSpeed > 0.35;
      // Strokes per second follow speed; treading water keeps a slow sculling rhythm
      const rate = moving ? 2.2 + absSpeed * 1.4 : 1.6;
      this.swimPhase += dt * rate;
      const p = this.swimPhase;
      const c = this.crawl;
      for (const arm of this.arms) {
        // Crawl: arms windmill in opposition. Treading: wide sculling sweeps.
        const windmill = p * 1.0 + (arm.side > 0 ? 0 : Math.PI);
        const crawlX = -windmill; // reach forward over the head, pull down and back
        const treadX = 0.55 + Math.sin(p * 2 + arm.side) * 0.25;
        const shoulderX = c > 0.5 ? crawlX : treadX;
        arm.upper.rotation.x = c > 0.5 ? shoulderX : ease(arm.upper.rotation.x, shoulderX, k);
        const treadZ = arm.side * (0.95 + Math.sin(p * 2) * 0.3);
        arm.upper.rotation.z = ease(arm.upper.rotation.z, c > 0.5 ? arm.side * 0.18 : treadZ, k);
        arm.lower.rotation.x = ease(arm.lower.rotation.x, c > 0.5 ? 0.35 + Math.max(0, Math.sin(windmill)) * 0.9 : 0.5, k);
      }
      for (const leg of this.legs) {
        // Flutter kick vs. slow eggbeater
        const kick = c > 0.5 ? Math.sin(p * 3 + (leg.side > 0 ? 0 : Math.PI)) * 0.32 : Math.sin(p * 1.6 + (leg.side > 0 ? 0 : Math.PI)) * 0.5 + 0.35;
        leg.upper.rotation.x = ease(leg.upper.rotation.x, kick, k);
        leg.upper.rotation.z = ease(leg.upper.rotation.z, leg.side * (c > 0.5 ? 0.04 : 0.22), k);
        leg.lower.rotation.x = ease(leg.lower.rotation.x, c > 0.5 ? -0.25 - Math.max(0, kick) * 0.6 : -0.9 + Math.sin(p * 1.6) * 0.3, k);
      }
      spineTwist = c * Math.sin(p) * 0.28; // body roll with each stroke
      bob = (1 - c) * Math.sin(p * 2) * 0.03;
    } else {
      // Walking / running / wading: gait phase advances with distance travelled
      // The gait blends from walk to run with speed, so speeding up and slowing down pass
      // smoothly through a jog instead of snapping between two cycles
      const wading = a.pose === 'wade';
      const run = wading ? 0 : THREE.MathUtils.smoothstep(absSpeed, 2.0, 4.6);
      const mix = (walk: number, runV: number): number => walk + (runV - walk) * run;
      const stride = wading ? 1.0 : mix(1.45, 2.5); // metres per full cycle (two steps)
      let travel = absSpeed;
      // Turning on the spot still shuffles the feet
      if (travel < 0.2 && Math.abs(a.turnRate) > 0.3) travel = 0.45;
      this.phase += ((travel * dt) / stride) * Math.PI * 2 * (speed < -0.05 ? -1 : 1);
      const p = this.phase;
      const amount = THREE.MathUtils.clamp(travel / 1.2, 0, 1);
      const hipAmp = (wading ? 0.32 : mix(0.42, 0.72)) * amount;
      const kneeAmp = (wading ? 0.95 : mix(0.7, 1.35)) * amount;
      const armAmp = (wading ? 0.25 : mix(0.42, 0.85)) * amount;

      for (const leg of this.legs) {
        const lp = p + (leg.side > 0 ? 0 : Math.PI);
        // Thigh swings forward (+X rotation); knee flexes during the swing (when moving forward)
        const hip = Math.sin(lp) * hipAmp + 0.12 * run * amount;
        const knee = -(Math.max(0, Math.cos(lp)) * kneeAmp + mix(0.06, 0.25) * amount);
        leg.upper.rotation.x = ease(leg.upper.rotation.x, hip, k);
        leg.upper.rotation.z = ease(leg.upper.rotation.z, leg.side * 0.025, k);
        leg.lower.rotation.x = ease(leg.lower.rotation.x, knee, k);
      }
      for (const arm of this.arms) {
        // Arms swing against the leg on their side
        const ap = p + (arm.side > 0 ? 0 : Math.PI);
        const swing = -Math.sin(ap) * armAmp;
        const idleSway = amount < 0.1 ? Math.sin(this.idleTime * 1.3 + arm.side) * 0.025 : 0;
        arm.upper.rotation.x = ease(arm.upper.rotation.x, swing + idleSway + 0.1 * run, k);
        arm.upper.rotation.z = ease(arm.upper.rotation.z, arm.side * (wading ? 0.45 : 0.07), k);
        arm.lower.rotation.x = ease(arm.lower.rotation.x, mix(0.22, 1.35) * Math.max(0.3, amount) + (wading ? 0.4 : 0), k);
      }
      // Two bobs per cycle; deeper when running. Breathing at rest.
      bob = -Math.abs(Math.cos(p)) * mix(0.03, 0.07) * amount + (amount < 0.1 ? Math.sin(this.idleTime * 2) * 0.004 : 0);
      lean = mix(0.04, 0.2) * amount * Math.sign(speed || 1);
      spineTwist = Math.sin(p) * 0.12 * amount;
    }

    if (a.shoot !== undefined) {
      const up = THREE.MathUtils.smoothstep(a.shoot, 0.3, 1);
      const dip = Math.sin(Math.min(1, a.shoot / 0.75) * Math.PI) * 0.5;
      const kShoot = 1 - Math.exp(-dt * 34);
      for (const arm of this.arms) {
        arm.upper.rotation.x = ease(arm.upper.rotation.x, 0.62 + 2.2 * up, kShoot);
        arm.upper.rotation.z = ease(arm.upper.rotation.z, -arm.side * 0.16, kShoot);
        arm.lower.rotation.x = ease(arm.lower.rotation.x, 1.25 - 1.1 * up, kShoot);
      }
      if (absSpeed < 0.3) {
        for (const leg of this.legs) {
          leg.upper.rotation.x = ease(leg.upper.rotation.x, dip, kShoot);
          leg.lower.rotation.x = ease(leg.lower.rotation.x, -2 * dip, kShoot);
        }
        bob -= (THIGH + SHIN) * (1 - Math.cos(dip));
      }
    }

    // Body: pitch forward into the crawl and float the hips up to the surface
    const crawlPitch = -1.38 * this.crawl;
    this.body.rotation.x = ease(this.body.rotation.x, crawlPitch, k);
    // Pivot about the hips (not the feet) so the swimmer stays centred on its position;
    // in the crawl the hips rise to just under the surface.
    const pitch = this.body.rotation.x;
    const hipTarget = HIP_Y + this.crawl * 0.34;
    this.body.position.y = hipTarget - HIP_Y * Math.cos(pitch);
    this.body.position.z = -HIP_Y * Math.sin(pitch);
    this.pelvis.position.y = HIP_Y + bob;
    this.spine.rotation.x = ease(this.spine.rotation.x, -lean, k);
    this.spine.rotation.y = ease(this.spine.rotation.y, spineTwist, k);
    this.pelvis.rotation.y = ease(this.pelvis.rotation.y, -spineTwist * 0.5, k);
    // Head comes up to breathe / look ahead in the crawl
    this.head.rotation.x = ease(this.head.rotation.x, this.crawl * 0.9 + lean * 0.5, k);
  }
}
