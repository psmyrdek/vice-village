import * as THREE from 'three';
import { BoatPhysics } from './BoatPhysics';
import { WaterFx } from './WaterFx';

/** [z, half-beam at the gunwale, gunwale y, chine half-beam, chine y, keel y] from stern to bow. */
const STATIONS: Array<[number, number, number, number, number, number]> = [
  [2.6, 1.02, 0.56, 0.92, 0.02, -0.2],
  [1.3, 1.1, 0.57, 0.98, 0.01, -0.24],
  [-0.2, 1.08, 0.6, 0.92, 0.03, -0.26],
  [-1.4, 0.92, 0.66, 0.68, 0.12, -0.2],
  [-2.25, 0.56, 0.72, 0.32, 0.28, -0.04],
  [-2.8, 0.05, 0.78, 0.03, 0.52, 0.36],
];

/**
 * 5.4 m outboard runabout in Przystań KŻ „Halny” colours: white V-hull with a red sheer
 * stripe, foredeck, windscreen, side console with wheel, bench seats and a pivoting outboard.
 * Origin on the waterline at the hull's centre; front = -Z like the other vehicles.
 */
export class Motorboat {
  public readonly root = new THREE.Group();
  /** Pitch & roll pivot (near the stern, where a planing hull rotates). */
  private readonly attitude = new THREE.Group();
  private readonly hull = new THREE.Group();
  private readonly outboard = new THREE.Group();
  private readonly wheel = new THREE.Group();
  private readonly prop = new THREE.Group();
  /** The driver sits here (seat cushion top). */
  public readonly seatAnchor = new THREE.Group();
  private readonly navMats: THREE.MeshStandardMaterial[] = [];
  private navOn = false;

  private foamTimer = 0;
  private sprayTimer = 0;
  private rippleTimer = 0;

  constructor() {
    this.root.add(this.attitude);
    this.attitude.position.z = 1.1;
    this.attitude.add(this.hull);
    this.hull.position.z = -1.1;
    this.build();
  }

  private build(): void {
    const white = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.35,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    const hullMesh = new THREE.Mesh(this.buildHullGeometry(), white);
    hullMesh.castShadow = true;
    hullMesh.receiveShadow = true;
    this.hull.add(hullMesh);

    const deckMat = new THREE.MeshStandardMaterial({ color: 0xe8e2d4, roughness: 0.8 });
    const teak = new THREE.MeshStandardMaterial({ color: 0x9a6b3e, roughness: 0.75 });
    const vinyl = new THREE.MeshStandardMaterial({ color: 0xf5f5f0, roughness: 0.6 });
    const vinylAccent = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.6 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.5, metalness: 0.3 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xd1d5db, roughness: 0.25, metalness: 0.85 });
    const glass = new THREE.MeshStandardMaterial({
      color: 0x9fd4e8,
      roughness: 0.05,
      metalness: 0.1,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
    });

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = this.hull): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    // Cockpit sole (teak) and foredeck
    add(new THREE.BoxGeometry(1.6, 0.05, 3.3), teak, 0, 0.14, 0.85);
    const fore = new THREE.Shape();
    const g3 = STATIONS[3];
    const g4 = STATIONS[4];
    const g5 = STATIONS[5];
    fore.moveTo(-g3[1], -g3[0]);
    fore.lineTo(g3[1], -g3[0]);
    fore.lineTo(g4[1], -g4[0]);
    fore.lineTo(g5[1], -g5[0]);
    fore.lineTo(-g5[1], -g5[0]);
    fore.lineTo(-g4[1], -g4[0]);
    fore.closePath();
    const foreGeo = new THREE.ShapeGeometry(fore);
    foreGeo.rotateX(Math.PI / 2); // shape y -> world z (shape y = -z, so flip below)
    foreGeo.scale(1, 1, -1);
    const foreDeck = add(foreGeo, deckMat, 0, 0.7, 0);
    (foreDeck.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
    // Raise the deck toward the bow sheer
    const fp = foreGeo.attributes.position;
    for (let i = 0; i < fp.count; i++) {
      const z = fp.getZ(i);
      fp.setY(i, THREE.MathUtils.mapLinear(z, -1.4, -2.8, -0.04, 0.08));
    }
    fp.needsUpdate = true;
    foreGeo.computeVertexNormals();

    // Side decks / gunwale caps along the cockpit
    for (const side of [-1, 1]) {
      const cap = add(new THREE.BoxGeometry(0.16, 0.05, 4.1), deckMat, side * 0.98, 0.585, 0.55);
      cap.rotation.z = side * 0.05;
      // Rub rail
      add(new THREE.BoxGeometry(0.06, 0.06, 4.1), dark, side * 1.075, 0.5, 0.55);
    }
    // Windscreen across the front of the cockpit
    const screen = add(new THREE.BoxGeometry(1.9, 0.42, 0.03), glass, 0, 0.92, -1.32);
    screen.rotation.x = -0.45;
    screen.castShadow = false;
    add(new THREE.BoxGeometry(1.94, 0.04, 0.05), chrome, 0, 1.11, -1.23);

    // Starboard helm console with wheel, gauge and throttle
    add(new THREE.BoxGeometry(0.62, 0.62, 0.55), deckMat, 0.45, 0.47, -0.85);
    const dash = add(new THREE.BoxGeometry(0.6, 0.06, 0.4), dark, 0.45, 0.8, -0.82);
    dash.rotation.x = -0.35;
    this.wheel.position.set(0.45, 0.92, -0.62);
    this.wheel.rotation.x = -1.0;
    this.hull.add(this.wheel);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.018, 6, 18), dark);
    this.wheel.add(rim);
    for (let k = 0; k < 3; k++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.17, 0.015), chrome);
      spoke.position.y = 0.085;
      const holder = new THREE.Group();
      holder.rotation.z = (k / 3) * Math.PI * 2;
      holder.add(spoke);
      this.wheel.add(holder);
    }
    const throttle = add(new THREE.CylinderGeometry(0.015, 0.015, 0.2, 6), chrome, 0.76, 0.88, -0.75);
    throttle.rotation.x = 0.4;
    add(new THREE.SphereGeometry(0.035, 8, 6), dark, 0.76, 0.98, -0.71);

    // Helm seat and rear bench
    add(new THREE.BoxGeometry(0.5, 0.36, 0.48), vinyl, 0.45, 0.33, 0.25);
    add(new THREE.BoxGeometry(0.5, 0.42, 0.1), vinylAccent, 0.45, 0.72, 0.5);
    add(new THREE.BoxGeometry(0.5, 0.36, 0.48), vinyl, -0.45, 0.33, 0.25);
    add(new THREE.BoxGeometry(0.5, 0.42, 0.1), vinylAccent, -0.45, 0.72, 0.5);
    add(new THREE.BoxGeometry(1.8, 0.36, 0.6), vinyl, 0, 0.33, 2.15);
    add(new THREE.BoxGeometry(1.8, 0.3, 0.12), vinylAccent, 0, 0.66, 2.42);
    this.seatAnchor.position.set(0.45, 0.52, 0.22);
    this.hull.add(this.seatAnchor);

    // Outboard on the transom: cowling, leg, cavitation plate, propeller. Pivots to steer.
    this.outboard.position.set(0, 0.55, 2.72);
    this.hull.add(this.outboard);
    const cowlMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.35, metalness: 0.2 });
    const cowl = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.32, 4, 10), cowlMat);
    cowl.scale.set(1, 1, 1.25);
    cowl.position.set(0, 0.42, 0.22);
    cowl.castShadow = true;
    this.outboard.add(cowl);
    const decal = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.06, 0.4), vinylAccent);
    decal.position.set(0, 0.45, 0.22);
    this.outboard.add(decal);
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.95, 0.22), cowlMat);
    leg.position.set(0, -0.2, 0.2);
    leg.castShadow = true;
    this.outboard.add(leg);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.02, 0.4), cowlMat);
    plate.position.set(0, -0.48, 0.2);
    this.outboard.add(plate);
    this.prop.position.set(0, -0.62, 0.36);
    this.outboard.add(this.prop);
    for (let k = 0; k < 3; k++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.012), chrome);
      blade.position.y = 0.08;
      blade.rotation.y = 0.5;
      const holder = new THREE.Group();
      holder.rotation.z = (k / 3) * Math.PI * 2;
      holder.add(blade);
      this.prop.add(holder);
    }

    // Navigation lights: red port, green starboard, white all-round on a stern pole
    const navRed = new THREE.MeshStandardMaterial({ color: 0x7f1d1d, emissive: 0xff2020, emissiveIntensity: 0.15 });
    const navGreen = new THREE.MeshStandardMaterial({ color: 0x14532d, emissive: 0x20ff60, emissiveIntensity: 0.15 });
    const navWhite = new THREE.MeshStandardMaterial({ color: 0xe5e7eb, emissive: 0xffffff, emissiveIntensity: 0.1 });
    this.navMats.push(navRed, navGreen, navWhite);
    add(new THREE.SphereGeometry(0.045, 8, 6), navRed, -0.28, 0.86, -2.35);
    add(new THREE.SphereGeometry(0.045, 8, 6), navGreen, 0.28, 0.86, -2.35);
    add(new THREE.CylinderGeometry(0.015, 0.015, 1.0, 6), chrome, -0.75, 1.05, 2.45);
    add(new THREE.SphereGeometry(0.05, 8, 6), navWhite, -0.75, 1.58, 2.45);

    // Little "KŻ HALNY" flag on the stern pole
    const flagCanvas = document.createElement('canvas');
    flagCanvas.width = 128;
    flagCanvas.height = 64;
    const ctx = flagCanvas.getContext('2d')!;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 128, 32);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 32, 128, 32);
    const flagTex = new THREE.CanvasTexture(flagCanvas);
    flagTex.colorSpace = THREE.SRGBColorSpace;
    const flag = add(
      new THREE.PlaneGeometry(0.36, 0.22),
      new THREE.MeshStandardMaterial({ map: flagTex, side: THREE.DoubleSide, roughness: 0.8 }),
      -0.75,
      1.42,
      2.64
    );
    flag.rotation.y = Math.PI / 2;
  }

  /** Flat-shaded V-hull from STATIONS, with vertex colours: red sheer stripe, white topsides, blue bottom. */
  private buildHullGeometry(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const stripe = new THREE.Color(0xb91c1c);
    const topside = new THREE.Color(0xf8fafc);
    const bottom = new THREE.Color(0x1e3a5f);
    const tri = (a: number[], b: number[], c: number[], color: THREE.Color) => {
      pos.push(...a, ...b, ...c);
      for (let k = 0; k < 3; k++) col.push(color.r, color.g, color.b);
    };
    const quad = (a: number[], b: number[], c: number[], d: number[], color: THREE.Color) => {
      tri(a, b, c, color);
      tri(a, c, d, color);
    };
    // Profile points of a station, port to starboard
    const section = (st: (typeof STATIONS)[number]): number[][] => {
      const [z, gb, gy, cb, cy, ky] = st;
      const sy = gy - (gy - cy) * 0.28; // bottom of the sheer stripe
      const sb = gb - (gb - cb) * 0.28;
      return [
        [-gb, gy, z],
        [-sb, sy, z],
        [-cb, cy, z],
        [0, ky, z],
        [cb, cy, z],
        [sb, sy, z],
        [gb, gy, z],
      ];
    };
    const bandColor = [stripe, topside, bottom, bottom, topside, stripe];
    for (let i = 0; i < STATIONS.length - 1; i++) {
      const a = section(STATIONS[i]);
      const b = section(STATIONS[i + 1]);
      for (let k = 0; k < 6; k++) {
        quad(a[k], b[k], b[k + 1], a[k + 1], bandColor[k]);
      }
    }
    // Transom
    const t = section(STATIONS[0]);
    for (let k = 1; k < 6; k++) {
      tri(t[0], t[k], t[k + 1], k === 1 || k === 5 ? topside : topside);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    return geo;
  }

  public setNavLights(on: boolean): void {
    this.navOn = on;
    for (const m of this.navMats) m.emissiveIntensity = on ? 2.4 : 0.12;
  }

  public areNavLightsOn(): boolean {
    return this.navOn;
  }

  /** Places the model from the physics state and emits wake, prop wash and bow spray. */
  public update(dt: number, phys: BoatPhysics, fx: WaterFx, t: number, driven: boolean): void {
    const s = phys.state;
    this.root.position.copy(s.position);
    this.root.rotation.y = s.heading;
    this.attitude.rotation.set(phys.pitch, 0, phys.roll);
    // Waves rock an idle boat gently
    const idle = 1 - Math.min(1, s.speedKmh / 15);
    this.attitude.rotation.x += Math.sin(t * 1.7 + s.position.x) * 0.02 * idle;
    this.attitude.rotation.z += Math.sin(t * 1.3 + s.position.z) * 0.03 * idle;

    this.outboard.rotation.y = -s.steerAngle * 0.8;
    this.wheel.rotation.z = s.steerAngle * 2.4;
    this.prop.rotation.z += (driven ? 6 + Math.abs(phys.throttle) * 60 : 0) * dt * Math.sign(phys.throttle || 1);

    const fwdX = -Math.sin(s.heading);
    const fwdZ = -Math.cos(s.heading);
    const rX = Math.cos(s.heading);
    const rZ = -Math.sin(s.heading);
    const speed = Math.hypot(s.vx, s.vz);
    const fwd = s.forwardSpeed;
    this.px = s.position.x;
    this.pz = s.position.z;
    this.fX = fwdX;
    this.fZ = fwdZ;
    this.rX = rX;
    this.rZ = rZ;
    const wx = this.wx;
    const wz = this.wz;

    // Wake: V of foam spreading from the stern, plus a white prop-wash stripe
    this.foamTimer -= dt;
    if (speed > 0.8 && this.foamTimer <= 0) {
      this.foamTimer = THREE.MathUtils.clamp(0.5 / speed, 0.035, 0.18);
      const spread = 0.6 + speed * 0.22;
      const bright = Math.min(0.85, 0.25 + speed * 0.05);
      for (const side of [-1, 1]) {
        const lx = side * 0.95;
        this.foamPatch(fx, wx(lx, 2.4), wz(lx, 2.4), s.heading, 0.9, 1.4, rX * side * spread + s.vx * 0.1, rZ * side * spread + s.vz * 0.1, 0.7, 4.5, bright * 0.8);
      }
      const wash = Math.max(0.2, Math.abs(phys.throttle));
      this.foamPatch(fx, wx(0, 3.0), wz(0, 3.0), s.heading, 1.0 + speed * 0.05, 1.8, s.vx * 0.15, s.vz * 0.15, 0.35, 3.2, Math.min(0.95, bright * wash + 0.15));
    }

    // Spray off the bow once moving quickly; more on the outside of a turn
    this.sprayTimer -= dt;
    if (fwd > 4.5 && this.sprayTimer <= 0) {
      this.sprayTimer = 0.02;
      const n = Math.min(5, Math.round(fwd / 4));
      for (let k = 0; k < n; k++) {
        const side = Math.random() < 0.5 + THREE.MathUtils.clamp(-phys.roll * 2, -0.35, 0.35) ? 1 : -1;
        const lz = -1.2 + Math.random() * 1.2 - 1.2 * phys.planing * 0;
        const lx = side * 0.98;
        const out = 1.4 + fwd * 0.16 + Math.random() * 1.2;
        const up = 1.2 + fwd * 0.12 * (1 - 0.4 * phys.planing) + Math.random() * 1.4;
        fx.emitSpray(
          wx(lx, lz),
          s.position.y + 0.1,
          wz(lx, lz),
          rX * side * out + s.vx * 0.55,
          up,
          rZ * side * out + s.vz * 0.55,
          0.55 + Math.random() * 0.6,
          0.45 + Math.random() * 0.35
        );
      }
    }

    // A rocking moored boat laps a little foam along its sides
    this.rippleTimer -= dt;
    if (speed < 0.8 && this.rippleTimer <= 0) {
      this.rippleTimer = 0.6 + Math.random() * 0.6;
      const side = Math.random() < 0.5 ? -1 : 1;
      const lz = -1.5 + Math.random() * 3.5;
      this.foamPatch(fx, wx(side * 1.15, lz), wz(side * 1.15, lz), s.heading, 0.5, 1.2, 0, 0, 0.5, 2.0, 0.35);
    }

    if (phys.slam > 0) {
      fx.splash(wx(0, -1.8), wz(0, -1.8), t, 0.6 + phys.slam);
    }
  }

  // Local (x across, z along; -z = bow) to world, for the pose cached at the top of update()
  private px = 0;
  private pz = 0;
  private fX = 0;
  private fZ = -1;
  private rX = 1;
  private rZ = 0;
  private readonly wx = (lx: number, lz: number): number => this.px + this.rX * lx - this.fX * lz;
  private readonly wz = (lx: number, lz: number): number => this.pz + this.rZ * lx - this.fZ * lz;

  private foamPatch(
    fx: WaterFx,
    x: number,
    z: number,
    yaw: number,
    w: number,
    l: number,
    vx: number,
    vz: number,
    grow: number,
    life: number,
    bright: number
  ): void {
    fx.emitFoam(x, z, yaw + (Math.random() - 0.5) * 0.4, w, l, vx, vz, grow, life, bright);
  }
}
