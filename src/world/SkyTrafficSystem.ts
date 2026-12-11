import * as THREE from 'three';
import { getTerrainHeight, getWaterFloorY, isPointInLake } from './mapData';

/** Góra Żar (761 m), the gliding field above Jezioro Międzybrodzkie (49.783 N, 19.212 E). */
const GORA_ZAR: [number, number] = [2614, -7097];

/** Ground (or water) height under a point in the sky, so flights clear the hills everywhere. */
function groundUnder(x: number, z: number): number {
  const water = getWaterFloorY(x, z, 0);
  return Math.max(getTerrainHeight(x, z), Number.isFinite(water) && isPointInLake(x, z) ? water : -Infinity);
}

interface NavLightRig {
  portMat: THREE.MeshBasicMaterial;
  starboardMat: THREE.MeshBasicMaterial;
  strobeMat: THREE.MeshBasicMaterial;
  portMesh: THREE.Mesh;
  starboardMesh: THREE.Mesh;
  strobeMeshes: THREE.Mesh[];
  strobeOffset: number;
}

interface ContrailPuff {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  vx: number;
  vy: number;
  vz: number;
  baseScale: number;
}

interface AirlinerInstance {
  root: THREE.Group;
  lights: NavLightRig;
  altitude: number;
  dirX: number;
  dirZ: number;
  /** Perpendicular offset from world origin so the track crosses near the village/lake */
  offsetX: number;
  offsetZ: number;
  speed: number;
  trackPos: number;
  halfTrack: number;
  engineOffsets: THREE.Vector3[];
  contrails: ContrailPuff[];
  contrailIndex: number;
  contrailTimer: number;
}

interface HelicopterInstance {
  root: THREE.Group;
  mainRotor: THREE.Group;
  mainBlurMat: THREE.MeshBasicMaterial;
  tailRotor: THREE.Group;
  beaconMat: THREE.MeshBasicMaterial;
  navPortMat: THREE.MeshBasicMaterial;
  navStbdMat: THREE.MeshBasicMaterial;
  searchlightBeam: THREE.Mesh;
  searchlightBeamMat: THREE.ShaderMaterial;
  searchlightPivot: THREE.Group;
  searchlight: THREE.SpotLight;
  /** 0 = off, 1 = full: eased so the lamp fades up at dusk instead of popping on. */
  searchlightLevel: number;
  searchlightLensMat: THREE.MeshBasicMaterial;
  smoothedRoll: number;
  smoothedPitch: number;
}

interface GliderInstance {
  root: THREE.Group;
  smoothedRoll: number;
  smoothedPitch: number;
}

interface PropPlaneInstance {
  root: THREE.Group;
  propeller: THREE.Group;
  propBlurMat: THREE.MeshBasicMaterial;
  lights: NavLightRig;
  smoothedRoll: number;
  smoothedPitch: number;
}

type FlightKind = 'airliner' | 'helicopter' | 'glider' | 'prop';

interface ActiveFlight {
  kind: FlightKind;
  airlinerIndex: number;
  age: number;
  duration: number;
}

interface BirdFlockMember {
  root: THREE.Group;
  leftWing: THREE.Group;
  rightWing: THREE.Group;
  /** Offset in flock local coordinates (right, up, back) */
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  flapPhase: number;
  flapSpeed: number;
}

interface GullFlockInstance {
  group: THREE.Group;
  members: BirdFlockMember[];
}

interface SoaringHawkInstance {
  root: THREE.Group;
  leftWing: THREE.Group;
  rightWing: THREE.Group;
  centerX: number;
  centerZ: number;
  radius: number;
  baseY: number;
  yAmp: number;
  angularSpeed: number;
  phase: number;
  flapSeed: number;
  /** Ground under the circle's centre (its height is above that). */
  groundY: number;
}

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Overhead aviation & sky traffic over wherever the player is (each flight is laid out around the
 * player when it starts, at a height above the ground there, so the Przegibek pass gets it as
 * much as Zarzecze); gliders soar off Góra Żar when it is near, gulls fly over the nearest water,
 * buzzards find thermals near the player:
 * - One aircraft at a time, with 2–4 quiet minutes between complete passes
 * - Two commercial liveries, a rescue helicopter, a PZL glider and a prop plane
 * - Gliders and sightseeing flights start only during daylight
 * - Occasional lakeside gull flock (mewy) & soaring Beskid hawks/buzzards (myszołowy) during daytime
 */
export class SkyTrafficSystem {
  public readonly group = new THREE.Group();

  private readonly airliners: AirlinerInstance[] = [];
  private readonly helicopter: HelicopterInstance;
  /** Whether the helicopter's body is shown (its searchlight stays in the scene either way). */
  private helicopterShown: boolean | null = null;
  private readonly glider: GliderInstance;
  private readonly propPlane: PropPlaneInstance;
  private readonly gullFlock: GullFlockInstance;
  private readonly hawks: SoaringHawkInstance[] = [];
  private activeFlight: ActiveFlight | null = null;
  private nextFlightIn = 45 + Math.random() * 30;
  /** Where the player is (flights, birds and the gulls' water are chosen around it). */
  private focusX = 0;
  private focusZ = 0;
  /** The current flight's centre and the ground under it (paths are relative to them). */
  private flightX = 0;
  private flightZ = 0;
  private flightGround = 0;
  /** The gulls' pass this cycle: centre over the nearest water, its level, or null (no water near). */
  private gullAt: { x: number; z: number; y: number } | null = null;
  private gullCycle = -1;

  // Shared lightweight geometries
  private readonly puffGeo = new THREE.IcosahedronGeometry(1, 0);
  private readonly lightSphereGeo = new THREE.SphereGeometry(0.32, 8, 6);

  // Scratch vectors to avoid per-frame allocations
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpPrev = new THREE.Vector3();
  private readonly tmpNext = new THREE.Vector3();
  private readonly tmpWorldEngine = new THREE.Vector3();

  constructor() {
    this.group.name = 'SkyTrafficSystem';

    // 1. Two high-altitude airliners on diagonal cross-sky tracks
    this.airliners.push(
      this.createAirliner({
        altitude: 224,
        dirX: 0.76,
        dirZ: -0.65,
        offsetX: -35,
        offsetZ: -55,
        speed: 34,
        initialTrackPos: -190,
        halfTrack: 640,
        stripeColor: 0x1d4ed8,
        accentColor: 0xdc2626,
        strobeOffset: 0.0,
      }),
      this.createAirliner({
        altitude: 250,
        dirX: 0.62,
        dirZ: 0.78,
        offsetX: 115,
        offsetZ: 35,
        speed: 30,
        initialTrackPos: 260,
        halfTrack: 640,
        stripeColor: 0x0369a1,
        accentColor: 0xef4444,
        strobeOffset: 0.65,
      })
    );

    // 2. Polish LPR / GOPR Beskidy rescue helicopter
    this.helicopter = this.createHelicopter();
    this.group.add(this.helicopter.root);

    // 3. Occasional PZL glider from Góra Żar
    this.glider = this.createGlider();
    this.group.add(this.glider.root);

    // 4. Scenic high-wing prop plane
    this.propPlane = this.createPropPlane();
    this.group.add(this.propPlane.root);

    // 5. Occasional lakeside gull flock (7 birds in loose V-formation)
    this.gullFlock = this.createGullFlock();
    this.group.add(this.gullFlock.group);

    // 6. Soaring Beskid hawks / buzzards (3 birds circling foothills & village)
    this.hawks.push(
      this.createSoaringHawk({
        centerX: -95,
        centerZ: -110,
        radius: 62,
        baseY: 50,
        yAmp: 5.5,
        angularSpeed: 0.24,
        phase: 0.4,
        flapSeed: 1.2,
      }),
      this.createSoaringHawk({
        centerX: 185,
        centerZ: -145,
        radius: 74,
        baseY: 58,
        yAmp: 6.5,
        angularSpeed: -0.21,
        phase: 2.3,
        flapSeed: 4.7,
      }),
      this.createSoaringHawk({
        centerX: 45,
        centerZ: 120,
        radius: 56,
        baseY: 46,
        yAmp: 4.5,
        angularSpeed: 0.27,
        phase: 4.1,
        flapSeed: 8.3,
      })
    );

    // Initialize poses immediately so frame 0 has no aircraft at (0, 0, 0)
    this.update(0.016, 0, false);
  }

  // ---------------------------------------------------------------------------
  // 1. High-Altitude Airliner (Samolot pasażerski)
  // ---------------------------------------------------------------------------
  private createAirliner(cfg: {
    altitude: number;
    dirX: number;
    dirZ: number;
    offsetX: number;
    offsetZ: number;
    speed: number;
    initialTrackPos: number;
    halfTrack: number;
    stripeColor: number;
    accentColor: number;
    strobeOffset: number;
  }): AirlinerInstance {
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';

    // Normalize horizontal flight direction
    const len = Math.hypot(cfg.dirX, cfg.dirZ) || 1;
    const dirX = cfg.dirX / len;
    const dirZ = cfg.dirZ / len;

    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.35,
      metalness: 0.12,
      fog: false,
    });
    const bellyMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.45,
      metalness: 0.18,
      fog: false,
    });
    const engineMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.4,
      metalness: 0.35,
      fog: false,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.25,
      metalness: 0.3,
      fog: false,
    });
    const stripeMat = new THREE.MeshStandardMaterial({
      color: cfg.stripeColor,
      roughness: 0.35,
      metalness: 0.1,
      fog: false,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: cfg.accentColor,
      roughness: 0.35,
      metalness: 0.1,
      fog: false,
    });

    // Fuselage aligned along local -Z (nose at -Z, tail at +Z)
    const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.35, 17, 10), whiteMat);
    fuselage.rotation.x = Math.PI / 2;
    root.add(fuselage);

    // Subtle belly fairing
    const belly = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.7, 9.5), bellyMat);
    belly.position.set(0, -0.95, 0.5);
    root.add(belly);

    // Tapered nose cone (-Z)
    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.35, 4.6, 10), whiteMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, -0.05, -10.8);
    root.add(nose);

    // Cockpit windshield strip
    const cockpit = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.55, 1.4), darkMat);
    cockpit.position.set(0, 0.62, -9.4);
    root.add(cockpit);

    // Tapered tail cone (+Z)
    const tailCone = new THREE.Mesh(new THREE.ConeGeometry(1.35, 6.2, 10), whiteMat);
    tailCone.rotation.x = Math.PI / 2;
    tailCone.position.set(0, 0.18, 11.6);
    root.add(tailCone);

    // Swept main wings (port = -X, starboard = +X)
    const wingGeo = new THREE.BoxGeometry(13.2, 0.32, 3.2);
    for (const side of [-1, 1]) {
      const wingPivot = new THREE.Group();
      wingPivot.position.set(side * 1.1, -0.25, -1.0);
      wingPivot.rotation.y = side * -0.44; // swept backward toward +Z
      wingPivot.rotation.z = side * 0.06; // subtle upward dihedral

      const wing = new THREE.Mesh(wingGeo, whiteMat);
      wing.position.set(side * 6.4, 0, 0);
      wingPivot.add(wing);

      // Winglet
      const winglet = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.5, 1.1), stripeMat);
      winglet.position.set(side * 13.0, 0.72, 0.2);
      winglet.rotation.z = side * -0.18;
      wingPivot.add(winglet);

      root.add(wingPivot);
    }

    // Twin under-wing jet engines
    const engineOffsets: THREE.Vector3[] = [];
    for (const side of [-1, 1]) {
      const ex = side * 5.2;
      const ey = -1.15;
      const ez = -0.35;

      const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.9, 1.9), bellyMat);
      pylon.position.set(ex, ey + 0.55, ez + 0.1);
      root.add(pylon);

      const nacelle = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.68, 3.3, 10), engineMat);
      nacelle.rotation.x = Math.PI / 2;
      nacelle.position.set(ex, ey, ez);
      root.add(nacelle);

      const intake = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.22, 10), darkMat);
      intake.rotation.x = Math.PI / 2;
      intake.position.set(ex, ey, ez - 1.6);
      root.add(intake);

      // Contrail emission point slightly aft of engine exhaust
      engineOffsets.push(new THREE.Vector3(ex, ey, ez + 2.4));
    }

    // Vertical tail fin with blue/red livery stripe
    const vFin = new THREE.Mesh(new THREE.BoxGeometry(0.32, 4.9, 3.6), whiteMat);
    vFin.position.set(0, 2.8, 11.4);
    vFin.rotation.x = -0.34;
    root.add(vFin);

    const vStripeBlue = new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.7, 3.45), stripeMat);
    vStripeBlue.position.set(0, 3.55, 11.75);
    vStripeBlue.rotation.x = -0.34;
    root.add(vStripeBlue);

    const vStripeRed = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.58, 3.4), accentMat);
    vStripeRed.position.set(0, 2.45, 11.35);
    vStripeRed.rotation.x = -0.34;
    root.add(vStripeRed);

    // Swept horizontal stabilizers
    const hStabGeo = new THREE.BoxGeometry(5.2, 0.22, 1.7);
    for (const side of [-1, 1]) {
      const hPivot = new THREE.Group();
      hPivot.position.set(side * 0.5, 0.55, 11.5);
      hPivot.rotation.y = side * -0.4;
      const hStab = new THREE.Mesh(hStabGeo, whiteMat);
      hStab.position.set(side * 2.5, 0, 0);
      hPivot.add(hStab);
      root.add(hPivot);
    }

    // Aviation navigation lights (port = red at -X, starboard = green at +X) + white strobes
    const lights = this.createNavLightRig(
      root,
      new THREE.Vector3(-12.9, 0.65, 4.4),
      new THREE.Vector3(12.9, 0.65, 4.4),
      [new THREE.Vector3(-12.9, 0.72, 4.9), new THREE.Vector3(12.9, 0.72, 4.9), new THREE.Vector3(0, 0.85, 14.2)],
      1.35,
      cfg.strobeOffset
    );

    // Orient along constant cruise heading
    root.rotation.y = Math.atan2(-dirX, -dirZ);
    this.group.add(root);

    // Ring buffer of fading white contrail puffs (world-space)
    const contrailCount = 64;
    const contrails: ContrailPuff[] = [];
    for (let i = 0; i < contrailCount; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xf8fafc,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        fog: false,
      });
      const mesh = new THREE.Mesh(this.puffGeo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      contrails.push({
        mesh,
        material: mat,
        age: 99,
        maxAge: 11,
        vx: 0,
        vy: 0,
        vz: 0,
        baseScale: 1.0,
      });
    }

    return {
      root,
      lights,
      altitude: cfg.altitude,
      dirX,
      dirZ,
      offsetX: cfg.offsetX,
      offsetZ: cfg.offsetZ,
      speed: cfg.speed,
      trackPos: cfg.initialTrackPos,
      halfTrack: cfg.halfTrack,
      engineOffsets,
      contrails,
      contrailIndex: 0,
      contrailTimer: 0,
    };
  }

  private createNavLightRig(
    parent: THREE.Group,
    portPos: THREE.Vector3,
    starboardPos: THREE.Vector3,
    strobePositions: THREE.Vector3[],
    scale: number,
    strobeOffset: number
  ): NavLightRig {
    const portMat = new THREE.MeshBasicMaterial({ color: 0xff2a2a, fog: false });
    const starboardMat = new THREE.MeshBasicMaterial({ color: 0x22ff55, fog: false });
    const strobeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });

    const portMesh = new THREE.Mesh(this.lightSphereGeo, portMat);
    portMesh.position.copy(portPos);
    portMesh.scale.setScalar(scale);
    parent.add(portMesh);

    const starboardMesh = new THREE.Mesh(this.lightSphereGeo, starboardMat);
    starboardMesh.position.copy(starboardPos);
    starboardMesh.scale.setScalar(scale);
    parent.add(starboardMesh);

    const strobeMeshes: THREE.Mesh[] = [];
    for (const sp of strobePositions) {
      const m = new THREE.Mesh(this.lightSphereGeo, strobeMat);
      m.position.copy(sp);
      m.scale.setScalar(scale * 1.1);
      parent.add(m);
      strobeMeshes.push(m);
    }

    return {
      portMat,
      starboardMat,
      strobeMat,
      portMesh,
      starboardMesh,
      strobeMeshes,
      strobeOffset,
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Rescue Helicopter (Helikopter LPR / GOPR Beskidy)
  // ---------------------------------------------------------------------------
  private createHelicopter(): HelicopterInstance {
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';

    const yellowMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.35,
      metalness: 0.15,
    });
    const redMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      roughness: 0.38,
      metalness: 0.12,
    });
    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.4,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.15,
      metalness: 0.55,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.5,
      metalness: 0.5,
    });
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.45,
      metalness: 0.25,
    });

    // Main cabin fuselage (facing -Z)
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.35, 1.95, 5.0), yellowMat);
    cabin.position.set(0, 0.2, 0.1);
    root.add(cabin);

    // Lower red rescue stripe around belly
    const redBelly = new THREE.Mesh(new THREE.BoxGeometry(2.42, 0.55, 5.1), redMat);
    redBelly.position.set(0, -0.52, 0.1);
    root.add(redBelly);

    // Rounded nose & cockpit canopy (-Z)
    const nose = new THREE.Mesh(new THREE.SphereGeometry(1.18, 10, 8), yellowMat);
    nose.scale.set(0.98, 0.82, 1.35);
    nose.position.set(0, -0.05, -2.55);
    root.add(nose);

    const canopy = new THREE.Mesh(new THREE.SphereGeometry(1.12, 10, 8), glassMat);
    canopy.scale.set(0.96, 0.72, 1.18);
    canopy.position.set(0, 0.36, -2.15);
    root.add(canopy);

    // Side windows
    const sideWindow = new THREE.Mesh(new THREE.BoxGeometry(2.44, 0.72, 2.0), glassMat);
    sideWindow.position.set(0, 0.46, -0.4);
    root.add(sideWindow);

    // White rescue cross on each side
    for (const side of [-1, 1]) {
      const cx = side * 1.21;
      const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.28, 0.85), whiteMat);
      crossH.position.set(cx, 0.15, 1.35);
      root.add(crossH);
      const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.85, 0.28), whiteMat);
      crossV.position.set(cx, 0.15, 1.35);
      root.add(crossV);
    }

    // Upper engine cowling & rotor mast
    const cowling = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.8, 3.2), redMat);
    cowling.position.set(0, 1.4, 0.35);
    root.add(cowling);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.85, 8), darkMetalMat);
    mast.position.set(0, 2.05, 0.0);
    root.add(mast);

    // Tapered tail boom (+Z)
    const tailBoom = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.58, 6.2, 8), yellowMat);
    tailBoom.rotation.x = Math.PI / 2;
    tailBoom.position.set(0, 0.45, 5.4);
    root.add(tailBoom);

    // Red rescue band on tail boom
    const tailBand = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.43, 1.1, 8), redMat);
    tailBand.rotation.x = Math.PI / 2;
    tailBand.position.set(0, 0.45, 6.1);
    root.add(tailBand);

    // Tail vertical fin + horizontal stabilizer
    const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.22, 2.35, 1.35), redMat);
    tailFin.position.set(0, 1.15, 8.35);
    tailFin.rotation.x = -0.22;
    root.add(tailFin);

    const tailHStab = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.14, 0.65), yellowMat);
    tailHStab.position.set(0, 0.55, 6.8);
    root.add(tailHStab);

    // Landing skids
    for (const side of [-1, 1]) {
      const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 5.4, 6), darkMetalMat);
      skid.rotation.x = Math.PI / 2;
      skid.position.set(side * 1.25, -1.45, -0.2);
      root.add(skid);

      for (const sz of [-1.45, 1.05]) {
        const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.05, 6), darkMetalMat);
        strut.position.set(side * 1.0, -1.0, sz);
        strut.rotation.z = side * -0.32;
        root.add(strut);
      }
    }

    // 4-blade main rotor + semi-transparent spinning rotor blur disc
    const mainRotor = new THREE.Group();
    mainRotor.position.set(0, 2.48, 0.0);

    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 8), darkMetalMat);
    mainRotor.add(hub);

    const bladeGeo = new THREE.BoxGeometry(0.3, 0.05, 5.5);
    const tipGeo = new THREE.BoxGeometry(0.31, 0.06, 0.55);
    for (let i = 0; i < 4; i++) {
      const arm = new THREE.Group();
      arm.rotation.y = (i * Math.PI) / 2;

      const blade = new THREE.Mesh(bladeGeo, bladeMat);
      blade.position.set(0, 0, 2.9);
      arm.add(blade);

      const tip = new THREE.Mesh(tipGeo, yellowMat);
      tip.position.set(0, 0, 5.45);
      arm.add(tip);

      mainRotor.add(arm);
    }

    const mainBlurMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const blurDisc = new THREE.Mesh(new THREE.RingGeometry(0.6, 5.65, 24), mainBlurMat);
    blurDisc.rotation.x = -Math.PI / 2;
    mainRotor.add(blurDisc);
    root.add(mainRotor);

    // Spinning tail rotor
    const tailRotor = new THREE.Group();
    tailRotor.position.set(-0.24, 1.45, 8.45);
    const tBlade1 = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.95, 0.18), bladeMat);
    const tBlade2 = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.18, 1.95), bladeMat);
    tailRotor.add(tBlade1, tBlade2);
    root.add(tailRotor);

    // Blinking red anti-collision beacon on tail fin top
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff1e1e, fog: false });
    const beacon = new THREE.Mesh(this.lightSphereGeo, beaconMat);
    beacon.position.set(0, 2.38, 8.6);
    beacon.scale.setScalar(1.0);
    root.add(beacon);

    // Nav lights on horizontal stabilizer tips
    const navPortMat = new THREE.MeshBasicMaterial({ color: 0xff2a2a, fog: false });
    const navStbdMat = new THREE.MeshBasicMaterial({ color: 0x22ff55, fog: false });
    const navPort = new THREE.Mesh(this.lightSphereGeo, navPortMat);
    navPort.position.set(-1.3, 0.55, 6.8);
    navPort.scale.setScalar(0.75);
    const navStbd = new THREE.Mesh(this.lightSphereGeo, navStbdMat);
    navStbd.position.set(1.3, 0.55, 6.8);
    navStbd.scale.setScalar(0.75);
    root.add(navPort, navStbd);

    // Night downward white searchlight glow cone
    const searchlightLensMat = new THREE.MeshBasicMaterial({
      color: 0xfefce8,
      transparent: true,
      opacity: 0,
      fog: false,
    });
    const searchlightLens = new THREE.Mesh(this.lightSphereGeo, searchlightLensMat);
    searchlightLens.position.set(0, -0.9, -2.55);
    searchlightLens.scale.setScalar(1.1);
    root.add(searchlightLens);

    // Searchlight head: the beam, the real light and its aim point swing together on this pivot
    const searchlightPivot = new THREE.Group();
    searchlightPivot.position.set(0, -0.95, -2.55);
    root.add(searchlightPivot);

    // Visible shaft of light in the air. Bright at the lamp and thinning out towards the
    // ground, densest through the middle and soft at the edges, like light scattering in haze.
    const searchlightBeamMat = new THREE.ShaderMaterial({
      uniforms: { uOpacity: { value: 0 }, uColor: { value: new THREE.Color(0xdfeaff) } },
      vertexShader: /* glsl */ `
        varying float vAlong;
        varying vec3 vNormalV;
        varying vec3 vViewV;
        void main() {
          vAlong = uv.y; // 1 at the lamp, 0 at the far end
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormalV = normalize(normalMatrix * normal);
          vViewV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform vec3 uColor;
        varying float vAlong;
        varying vec3 vNormalV;
        varying vec3 vViewV;
        void main() {
          // Looking through the middle of the cone passes through more lit air than its edge
          float core = pow(abs(dot(normalize(vNormalV), normalize(vViewV))), 1.6);
          float falloff = 0.05 + 0.95 * pow(vAlong, 2.2);
          float fadeEnd = smoothstep(0.0, 0.12, vAlong);
          gl_FragColor = vec4(uColor, uOpacity * core * falloff * fadeEnd);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    const BEAM_LENGTH = 70;
    const BEAM_ANGLE = 0.085; // half-angle in radians: a tight rescue searchlight
    const beamGeo = new THREE.ConeGeometry(Math.tan(BEAM_ANGLE) * BEAM_LENGTH, BEAM_LENGTH, 24, 1, true);
    beamGeo.translate(0, -BEAM_LENGTH / 2, 0);
    const searchlightBeam = new THREE.Mesh(beamGeo, searchlightBeamMat);
    searchlightBeam.visible = false;
    searchlightPivot.add(searchlightBeam);

    // The light itself, so the beam actually lands: a pool that lights ground, trees and cars.
    // Always in the scene (intensity 0 by day) so switching it on never recompiles shaders.
    const searchlight = new THREE.SpotLight(0xdfeaff, 0, 190, BEAM_ANGLE * 1.15, 0.6, 2);
    searchlight.position.copy(searchlightPivot.position);
    const searchlightAim = new THREE.Object3D();
    searchlightAim.position.set(0, -BEAM_LENGTH, 0);
    searchlightPivot.add(searchlightAim);
    searchlight.target = searchlightAim;
    root.add(searchlight);

    // Slight scale boost for crisp visibility at 65–90m
    root.scale.setScalar(1.18);

    return {
      root,
      mainRotor,
      mainBlurMat,
      tailRotor,
      beaconMat,
      navPortMat,
      navStbdMat,
      searchlightBeam,
      searchlightBeamMat,
      searchlightPivot,
      searchlight,
      searchlightLevel: 0,
      searchlightLensMat,
      smoothedRoll: 0,
      smoothedPitch: 0,
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Occasional Glider from Góra Żar (Szybowiec PZL z Góry Żar)
  // ---------------------------------------------------------------------------
  private createGlider(): GliderInstance {
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';

    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.25,
      metalness: 0.08,
    });
    const redTipMat = new THREE.MeshStandardMaterial({
      color: 0xe11d48,
      roughness: 0.32,
      metalness: 0.08,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0x1e3a8a,
      roughness: 0.12,
      metalness: 0.55,
    });

    // Sleek tapered glider fuselage (facing -Z)
    const frontPod = new THREE.Mesh(new THREE.SphereGeometry(0.62, 10, 8), whiteMat);
    frontPod.scale.set(0.88, 0.92, 4.2);
    frontPod.position.set(0, 0, -1.6);
    root.add(frontPod);

    // Dark blue tinted bubble canopy
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8), canopyMat);
    canopy.scale.set(0.82, 0.72, 2.75);
    canopy.position.set(0, 0.34, -1.85);
    root.add(canopy);

    // Slim tapered tail boom (+Z)
    const tailBoom = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.44, 6.2, 8), whiteMat);
    tailBoom.rotation.x = Math.PI / 2;
    tailBoom.position.set(0, 0.06, 3.2);
    root.add(tailBoom);

    // Very long, high-aspect-ratio slender wings (~22m span) with slight dihedral & red wingtip stripes
    for (const side of [-1, 1]) {
      const wingGroup = new THREE.Group();
      wingGroup.position.set(side * 0.42, 0.14, -0.7);
      wingGroup.rotation.z = side * 0.055; // graceful upward dihedral

      const innerWing = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.16, 1.15), whiteMat);
      innerWing.position.set(side * 3.1, 0, 0);
      wingGroup.add(innerWing);

      const outerWing = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.13, 0.82), whiteMat);
      outerWing.position.set(side * 7.9, 0, 0.12);
      wingGroup.add(outerWing);

      // High-visibility red wingtip stripe
      const tipStripe = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.14, 0.66), redTipMat);
      tipStripe.position.set(side * 10.35, 0.02, 0.18);
      wingGroup.add(tipStripe);

      root.add(wingGroup);
    }

    // Classic T-tail
    const vFin = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.95, 1.1), whiteMat);
    vFin.position.set(0, 1.05, 6.0);
    vFin.rotation.x = -0.22;
    root.add(vFin);

    const vFinTip = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.36, 0.95), redTipMat);
    vFinTip.position.set(0, 1.88, 6.2);
    vFinTip.rotation.x = -0.22;
    root.add(vFinTip);

    const tHoriz = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.1, 0.68), whiteMat);
    tHoriz.position.set(0, 1.98, 6.22);
    root.add(tHoriz);

    return {
      root,
      smoothedRoll: 0,
      smoothedPitch: 0,
    };
  }

  // ---------------------------------------------------------------------------
  // 4. Scenic Prop Plane (Awionetka / Holownik z Żaru)
  // ---------------------------------------------------------------------------
  private createPropPlane(): PropPlaneInstance {
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';

    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.35,
      metalness: 0.1,
    });
    const blueMat = new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      roughness: 0.35,
      metalness: 0.15,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.15,
      metalness: 0.5,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x1f2937,
      roughness: 0.55,
      metalness: 0.35,
    });
    const yellowMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.4,
    });

    // Cabin fuselage (facing -Z)
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.55, 1.5, 3.4), whiteMat);
    cabin.position.set(0, 0.05, -0.3);
    root.add(cabin);

    // Blue fuselage cheatline
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.34, 4.9), blueMat);
    stripe.position.set(0, -0.1, 0.45);
    root.add(stripe);

    // Engine cowling (-Z)
    const cowling = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.15, 1.75), whiteMat);
    cowling.position.set(0, -0.08, -2.75);
    root.add(cowling);

    const cowlTop = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.25, 1.7), blueMat);
    cowlTop.position.set(0, 0.52, -2.75);
    root.add(cowlTop);

    // Windshield & side windows
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.65, 0.55), glassMat);
    windshield.position.set(0, 0.48, -1.95);
    windshield.rotation.x = 0.42;
    root.add(windshield);

    const sideWin = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.52, 2.0), glassMat);
    sideWin.position.set(0, 0.38, -0.4);
    root.add(sideWin);

    // Tapered rear fuselage (+Z)
    const tailBody = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.72, 4.6, 8), whiteMat);
    tailBody.rotation.x = Math.PI / 2;
    tailBody.position.set(0, 0.1, 3.6);
    root.add(tailBody);

    // High-mounted straight wing
    const highWing = new THREE.Mesh(new THREE.BoxGeometry(13.4, 0.22, 1.85), whiteMat);
    highWing.position.set(0, 0.92, -0.5);
    root.add(highWing);

    // Blue wingtip bands
    for (const side of [-1, 1]) {
      const tip = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.24, 1.87), blueMat);
      tip.position.set(side * 6.25, 0.92, -0.5);
      root.add(tip);

      // Diagonal wing strut from lower fuselage to mid-wing
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.3, 6), whiteMat);
      strut.position.set(side * 2.15, 0.18, -0.45);
      strut.rotation.z = side * -1.1;
      root.add(strut);
    }

    // Tail fin & horizontal stabilizer
    const vFin = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.85, 1.35), whiteMat);
    vFin.position.set(0, 1.1, 5.3);
    vFin.rotation.x = -0.25;
    root.add(vFin);

    const vFinTop = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.55, 1.15), blueMat);
    vFinTop.position.set(0, 1.78, 5.5);
    vFinTop.rotation.x = -0.25;
    root.add(vFinTop);

    const hStab = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.14, 1.0), whiteMat);
    hStab.position.set(0, 0.35, 5.4);
    root.add(hStab);

    // Fixed tricycle landing gear
    const wheelGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.18, 8);
    wheelGeo.rotateZ(Math.PI / 2);

    // Nose wheel
    const noseStrut = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.9, 6), darkMat);
    noseStrut.position.set(0, -0.95, -2.6);
    root.add(noseStrut);
    const noseWheel = new THREE.Mesh(wheelGeo, darkMat);
    noseWheel.position.set(0, -1.35, -2.6);
    root.add(noseWheel);

    // Main gear wheels
    for (const side of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.15, 6), darkMat);
      leg.position.set(side * 0.98, -0.92, -0.25);
      leg.rotation.z = side * -0.42;
      root.add(leg);

      const wheel = new THREE.Mesh(wheelGeo, darkMat);
      wheel.position.set(side * 1.25, -1.35, -0.25);
      root.add(wheel);
    }

    // Spinning front propeller + blur disc
    const propeller = new THREE.Group();
    propeller.position.set(0, -0.06, -3.72);

    const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.5, 8), blueMat);
    spinner.rotation.x = -Math.PI / 2;
    spinner.position.set(0, 0, -0.2);
    propeller.add(spinner);

    const propBlade = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.15, 0.05), darkMat);
    propeller.add(propBlade);

    for (const end of [-1, 1]) {
      const pTip = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.24, 0.06), yellowMat);
      pTip.position.set(0, end * 0.98, 0);
      propeller.add(pTip);
    }

    const propBlurMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const propBlur = new THREE.Mesh(new THREE.CircleGeometry(1.12, 18), propBlurMat);
    propeller.add(propBlur);
    root.add(propeller);

    // Nav lights & strobe
    const lights = this.createNavLightRig(
      root,
      new THREE.Vector3(-6.75, 0.92, -0.5),
      new THREE.Vector3(6.75, 0.92, -0.5),
      [new THREE.Vector3(0, 2.08, 5.65)],
      0.85,
      0.35
    );

    root.scale.setScalar(1.15);

    return {
      root,
      propeller,
      propBlurMat,
      lights,
      smoothedRoll: 0,
      smoothedPitch: 0,
    };
  }

  // ---------------------------------------------------------------------------
  // 5. Occasional Lakeside Gulls (Mewy nad Jeziorem Żywieckim)
  // ---------------------------------------------------------------------------
  private createGullFlock(): GullFlockInstance {
    const group = new THREE.Group();

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.55,
    });
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.5,
    });
    const wingTipMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.6,
    });

    const bodyGeo = new THREE.ConeGeometry(0.18, 1.05, 5);
    bodyGeo.rotateX(-Math.PI / 2);
    const innerWingGeo = new THREE.BoxGeometry(0.95, 0.05, 0.34);
    const outerWingGeo = new THREE.BoxGeometry(0.65, 0.04, 0.24);

    // 7 gulls arranged in a loose organic V-formation
    const formation: Array<[number, number, number]> = [
      [0.0, 0.0, 0.0],
      [-3.4, 0.5, 2.8],
      [3.6, -0.3, 3.1],
      [-6.8, -0.4, 5.9],
      [7.1, 0.7, 6.4],
      [-10.2, 0.3, 9.2],
      [10.8, -0.5, 9.6],
    ];

    const members: BirdFlockMember[] = formation.map(([ox, oy, oz], idx) => {
      const bird = new THREE.Group();
      bird.rotation.order = 'YXZ';

      const body = new THREE.Mesh(bodyGeo, bodyMat);
      bird.add(body);

      const leftWing = new THREE.Group();
      leftWing.position.set(-0.1, 0.03, -0.05);
      const lInner = new THREE.Mesh(innerWingGeo, wingMat);
      lInner.position.set(-0.47, 0, 0.04);
      const lOuter = new THREE.Mesh(outerWingGeo, wingTipMat);
      lOuter.position.set(-1.18, -0.04, 0.16);
      lOuter.rotation.y = 0.22;
      leftWing.add(lInner, lOuter);
      bird.add(leftWing);

      const rightWing = new THREE.Group();
      rightWing.position.set(0.1, 0.03, -0.05);
      const rInner = new THREE.Mesh(innerWingGeo, wingMat);
      rInner.position.set(0.47, 0, 0.04);
      const rOuter = new THREE.Mesh(outerWingGeo, wingTipMat);
      rOuter.position.set(1.18, -0.04, 0.16);
      rOuter.rotation.y = -0.22;
      rightWing.add(rInner, rOuter);
      bird.add(rightWing);

      // Slightly boosted scale so birds read cleanly at 26–48m
      bird.scale.setScalar(1.25 + (idx % 3) * 0.08);
      group.add(bird);

      return {
        root: bird,
        leftWing,
        rightWing,
        offsetX: ox,
        offsetY: oy,
        offsetZ: oz,
        flapPhase: idx * 0.95,
        flapSpeed: 6.2 + (idx % 3) * 0.45,
      };
    });

    return { group, members };
  }

  // ---------------------------------------------------------------------------
  // 6. Soaring Beskid Hawks / Buzzards (Myszołowy / Jastrzębie)
  // ---------------------------------------------------------------------------
  private createSoaringHawk(cfg: {
    centerX: number;
    centerZ: number;
    radius: number;
    baseY: number;
    yAmp: number;
    angularSpeed: number;
    phase: number;
    flapSeed: number;
  }): SoaringHawkInstance {
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x3b2618,
      roughness: 0.72,
    });
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0x4a3121,
      roughness: 0.7,
    });
    const tipMat = new THREE.MeshStandardMaterial({
      color: 0x1f140d,
      roughness: 0.75,
    });

    const body = new THREE.Mesh(new THREE.ConeGeometry(0.24, 1.35, 6), bodyMat);
    body.rotation.x = -Math.PI / 2;
    root.add(body);

    // Broad fanned tail
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.05, 0.58), tipMat);
    tail.position.set(0, 0, 0.75);
    root.add(tail);

    // Broad soaring wings
    const leftWing = new THREE.Group();
    leftWing.position.set(-0.14, 0.04, -0.05);
    const lMain = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.06, 0.62), wingMat);
    lMain.position.set(-0.68, 0, 0.05);
    const lTip = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.05, 0.44), tipMat);
    lTip.position.set(-1.55, 0.03, 0.12);
    leftWing.add(lMain, lTip);
    root.add(leftWing);

    const rightWing = new THREE.Group();
    rightWing.position.set(0.14, 0.04, -0.05);
    const rMain = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.06, 0.62), wingMat);
    rMain.position.set(0.68, 0, 0.05);
    const rTip = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.05, 0.44), tipMat);
    rTip.position.set(1.55, 0.03, 0.12);
    rightWing.add(rMain, rTip);
    root.add(rightWing);

    root.scale.setScalar(1.35);
    this.group.add(root);

    return {
      root,
      leftWing,
      rightWing,
      centerX: cfg.centerX,
      centerZ: cfg.centerZ,
      radius: cfg.radius,
      baseY: cfg.baseY,
      yAmp: cfg.yAmp,
      angularSpeed: cfg.angularSpeed,
      phase: cfg.phase,
      flapSeed: cfg.flapSeed,
      groundY: groundUnder(cfg.centerX, cfg.centerZ),
    };
  }

  // ---------------------------------------------------------------------------
  // Parametric Flight Paths
  // ---------------------------------------------------------------------------
  private sampleGullFlockPath(u: number, out: THREE.Vector3): void {
    // Sweeps across Jezioro Żywieckie & Zarzecze (u in [0, 1] over ~35s)
    // Relative to this cycle's water (the old pass over Zarzecze: centred on (130, -25))
    const g = this.gullAt ?? { x: 130, z: -25, y: 0 };
    const x = g.x + 360 - u * 720;
    const z = g.z - 205 + u * 410 + Math.sin(u * Math.PI * 2.5) * 65;
    const y = g.y + 34 + 9 * Math.sin(u * Math.PI * 2.0 + 0.4);
    out.set(x, y, z);
  }
  private sampleHelicopterPath(t: number, out: THREE.Vector3): void {
    // Scenic figure-8 patrol over Zarzecze & Jezioro Żywieckie (period ~78s)
    const omega = (Math.PI * 2) / 78;
    const phase = t * omega + 0.55;
    const x = this.flightX + 310 * Math.sin(phase);
    const z = this.flightZ + 210 * Math.sin(phase * 2) * 0.92;
    const y = this.flightGround + 77 + 10 * Math.sin(phase * 1.5 + 0.4);
    out.set(x, y, z);
    this.addFlightApproach(t, 78, out);
  }

  private sampleGliderPath(u: number, out: THREE.Vector3): void {
    // u in [0, 1] over the ~55s active soaring pass from NE (Góra Żar)
    const enterT = 1 - smoothstep(0.0, 0.24, u);
    const exitT = smoothstep(0.76, 1.0, u);
    const inThermal = Math.max(0, 1 - enterT - exitT);

    // Smooth banking thermal circles (~2.35 turns over Jezioro Żywieckie & Zarzecze)
    const theta = -0.7 + u * Math.PI * 2 * 2.35;
    const thermalX = this.flightX + 115 * Math.cos(theta);
    const thermalZ = this.flightZ + 115 * Math.sin(theta);

    // In from Góra Żar's side, out again toward it
    const zx = GORA_ZAR[0] - this.flightX;
    const zz = GORA_ZAR[1] - this.flightZ;
    const zl = Math.hypot(zx, zz) || 1;
    const ax = (zx / zl) * 560;
    const az = (zz / zl) * 560;
    const entryX = this.flightX + ax * (1 - u);
    const entryZ = this.flightZ + az * (1 - u);

    const exitX = this.flightX + ax * u;
    const exitZ = this.flightZ + az * u;

    const x = thermalX * inThermal + entryX * enterT + exitX * exitT;
    const z = thermalZ * inThermal + entryZ * enterT + exitZ * exitT;

    // Descend gently from Góra Żar, climb in the thermal updraft (90m -> 132m), glide off
    const thermalY = 92 + 40 * smoothstep(0.24, 0.76, u);
    const y = this.flightGround + 124 * enterT + thermalY * inThermal + 118 * exitT;

    out.set(x, y, z);
  }

  private samplePropPlanePath(t: number, out: THREE.Vector3): void {
    // Relaxed sightseeing oval/valley loop over Zarzecze & Jezioro Żywieckie (period ~68s)
    const omega = (Math.PI * 2) / 68;
    const a = t * omega + 1.9;
    const x = this.flightX + 295 * Math.cos(a) + 45 * Math.sin(a * 2);
    const z = this.flightZ + 265 * Math.sin(a);
    const y = this.flightGround + 107 + 11 * Math.sin(a * 2 + 0.8);
    out.set(x, y, z);
    this.addFlightApproach(t, 68, out);
  }

  /** Approach from, and depart toward, the distance instead of popping over the village. */
  private addFlightApproach(t: number, duration: number, out: THREE.Vector3): void {
    const away = (1 - smoothstep(0, 20, t)) + smoothstep(duration - 20, duration, t);
    const dx = out.x - this.flightX;
    const dz = out.z - this.flightZ;
    const radius = Math.hypot(dx, dz) || 1;
    out.x += dx / radius * away * 800;
    out.z += dz / radius * away * 800;
  }

  private updateFlightSchedule(dt: number, isNight: boolean): void {
    if (this.activeFlight) {
      this.activeFlight.age += dt;
      if (this.activeFlight.age >= this.activeFlight.duration) {
        this.activeFlight = null;
        this.nextFlightIn = 120 + Math.random() * 120;
      }
      return;
    }
    this.nextFlightIn -= dt;
    if (this.nextFlightIn > 0) return;

    const choices: FlightKind[] = isNight ? ['airliner', 'helicopter'] : ['airliner', 'helicopter', 'glider', 'prop'];
    const kind = choices[Math.floor(Math.random() * choices.length)];
    const airlinerIndex = Math.floor(Math.random() * this.airliners.length);
    const plane = this.airliners[airlinerIndex];
    const duration = kind === 'airliner' ? 2 * plane.halfTrack / plane.speed
      : kind === 'helicopter' ? 78 : kind === 'glider' ? 55 : 68;
    this.activeFlight = { kind, airlinerIndex, age: 0, duration };
    // Over wherever the player is now (the glider soars off Góra Żar's slopes when that is near)
    const nearZar = Math.hypot(this.focusX - GORA_ZAR[0], this.focusZ - GORA_ZAR[1]) < 3500;
    this.flightX = kind === 'glider' && nearZar ? GORA_ZAR[0] - 450 : this.focusX + 60;
    this.flightZ = kind === 'glider' && nearZar ? GORA_ZAR[1] + 150 : this.focusZ - 40;
    let ground = 0;
    for (const [ox, oz] of [[0, 0], [250, 0], [-250, 0], [0, 250], [0, -250]]) ground = Math.max(ground, groundUnder(this.flightX + ox, this.flightZ + oz));
    this.flightGround = ground;
    plane.contrailTimer = 0;
    // A daylight flight already in progress finishes its pass if the time jumps to night.
    this.glider.smoothedPitch = this.glider.smoothedRoll = 0;
    this.propPlane.smoothedPitch = this.propPlane.smoothedRoll = 0;
    this.helicopter.smoothedPitch = this.helicopter.smoothedRoll = 0;
  }

  // ---------------------------------------------------------------------------
  // Per-Frame Update
  // ---------------------------------------------------------------------------
  public update(dt: number, elapsed: number, isNight: boolean, focusX = this.focusX, focusZ = this.focusZ): void {
    const safeDt = Math.min(0.1, Math.max(0.001, dt));
    this.focusX = focusX;
    this.focusZ = focusZ;

    this.updateFlightSchedule(safeDt, isNight);
    this.updateAirliners(safeDt, elapsed, isNight);
    const flight = this.activeFlight;
    // The helicopter is hidden part by part, never at its root: the searchlight SpotLight must
    // stay in the scene (at intensity 0) between flights. A light that drops out changes the
    // scene's light count and every lit shader is rebuilt, a multi-second freeze on each
    // arrival and departure.
    const helicopterShown = flight?.kind === 'helicopter';
    if (helicopterShown !== this.helicopterShown) {
      this.helicopterShown = helicopterShown;
      for (const part of this.helicopter.root.children) {
        if (part !== this.helicopter.searchlight) part.visible = helicopterShown;
      }
    }
    this.glider.root.visible = flight?.kind === 'glider';
    this.propPlane.root.visible = flight?.kind === 'prop';
    if (flight?.kind === 'helicopter') this.updateHelicopter(safeDt, flight.age, isNight);
    else {
      this.helicopter.searchlightLevel = 0;
      this.helicopter.searchlight.intensity = 0;
      this.helicopter.searchlightBeam.visible = false;
      this.helicopter.searchlightBeamMat.uniforms.uOpacity.value = 0;
      this.helicopter.searchlightLensMat.opacity = 0;
    }
    if (flight?.kind === 'glider') this.updateGlider(safeDt, flight.age);
    if (flight?.kind === 'prop') this.updatePropPlane(safeDt, flight.age, isNight);
    this.updateGullFlock(elapsed, isNight);
    this.updateHawks(elapsed, isNight);
  }

  private updateNavLights(rig: NavLightRig, elapsed: number, isNight: boolean, baseScale: number): void {
    // Double-flash aviation strobe every 1.4s
    const cycle = (elapsed + rig.strobeOffset) % 1.4;
    const strobeOn = (cycle >= 0.0 && cycle < 0.07) || (cycle >= 0.16 && cycle < 0.23);

    const navScale = baseScale * (isNight ? 1.55 : 0.95);
    rig.portMesh.scale.setScalar(navScale);
    rig.starboardMesh.scale.setScalar(navScale);

    const strobeScale = baseScale * (isNight ? 2.15 : 1.15);
    for (const sm of rig.strobeMeshes) {
      sm.visible = strobeOn;
      sm.scale.setScalar(strobeScale);
    }
  }

  private updateAirliners(dt: number, elapsed: number, isNight: boolean): void {
    for (const [index, plane] of this.airliners.entries()) {
      const flight = this.activeFlight;
      const flying = flight?.kind === 'airliner' && flight.airlinerIndex === index;
      plane.root.visible = flying;
      if (flying) {
        plane.trackPos = -plane.halfTrack + plane.speed * flight.age;
        const x = this.flightX + plane.offsetX + plane.dirX * plane.trackPos;
        const z = this.flightZ + plane.offsetZ + plane.dirZ * plane.trackPos;
        plane.root.position.set(x, plane.altitude + Math.max(0, this.flightGround), z);
        plane.root.updateMatrixWorld();
        this.updateNavLights(plane.lights, elapsed, isNight, 1.35);
      }

      // Spawn twin fading contrail puffs behind the engines
      if (flying) plane.contrailTimer += dt;
      if (flying && plane.contrailTimer >= 0.34) {
        plane.contrailTimer = 0;
        for (const localOff of plane.engineOffsets) {
          const puff = plane.contrails[plane.contrailIndex];
          plane.contrailIndex = (plane.contrailIndex + 1) % plane.contrails.length;

          this.tmpWorldEngine.copy(localOff).applyMatrix4(plane.root.matrixWorld);
          puff.mesh.position.copy(this.tmpWorldEngine);
          puff.mesh.rotation.set(
            Math.random() * Math.PI,
            Math.random() * Math.PI,
            Math.random() * Math.PI
          );
          puff.age = 0;
          puff.maxAge = 10.5 + Math.random() * 2.0;
          puff.baseScale = 0.85 + Math.random() * 0.25;
          puff.vx = (Math.random() - 0.5) * 0.7;
          puff.vy = (Math.random() - 0.35) * 0.25;
          puff.vz = (Math.random() - 0.5) * 0.7;
          puff.mesh.scale.setScalar(puff.baseScale);
          puff.mesh.visible = true;
        }
      }

      // Advance & fade contrail puffs
      const peakOpacity = isNight ? 0.14 : 0.34;
      for (const puff of plane.contrails) {
        if (!puff.mesh.visible) continue;
        puff.age += dt;
        if (puff.age >= puff.maxAge) {
          puff.mesh.visible = false;
          continue;
        }
        const u = puff.age / puff.maxAge;
        puff.mesh.position.x += puff.vx * dt;
        puff.mesh.position.y += puff.vy * dt;
        puff.mesh.position.z += puff.vz * dt;
        puff.mesh.scale.setScalar(puff.baseScale + u * 3.8);

        // Quick fade-in, long graceful fade-out
        const fadeIn = Math.min(1, u * 10);
        const fadeOut = (1 - u) * (1 - u);
        puff.material.opacity = peakOpacity * fadeIn * fadeOut;
      }
    }
  }

  private updateHelicopter(dt: number, elapsed: number, isNight: boolean): void {
    const h = this.helicopter;
    const eps = 0.08;

    this.sampleHelicopterPath(elapsed, this.tmpPos);
    this.sampleHelicopterPath(elapsed - eps, this.tmpPrev);
    this.sampleHelicopterPath(elapsed + eps, this.tmpNext);

    const vx = (this.tmpNext.x - this.tmpPrev.x) / (2 * eps);
    const vy = (this.tmpNext.y - this.tmpPrev.y) / (2 * eps);
    const vz = (this.tmpNext.z - this.tmpPrev.z) / (2 * eps);
    const yaw = Math.atan2(-vx, -vz);

    // Estimate turn rate for gentle banking into curves
    const yawPrev = Math.atan2(-(this.tmpPos.x - this.tmpPrev.x), -(this.tmpPos.z - this.tmpPrev.z));
    const yawNext = Math.atan2(-(this.tmpNext.x - this.tmpPos.x), -(this.tmpNext.z - this.tmpPos.z));
    const yawRate = wrapAngle(yawNext - yawPrev) / eps;

    const targetRoll = THREE.MathUtils.clamp(yawRate * 1.45, -0.34, 0.34);
    // Forward flight nose-down pitch + gentle climb/descent influence
    const vh = Math.hypot(vx, vz) || 1;
    const targetPitch = THREE.MathUtils.clamp(-0.11 + Math.atan2(vy, vh) * 0.45, -0.22, 0.08);

    const lerpT = Math.min(1, dt * 4.5);
    h.smoothedRoll += (targetRoll - h.smoothedRoll) * lerpT;
    h.smoothedPitch += (targetPitch - h.smoothedPitch) * lerpT;

    h.root.position.copy(this.tmpPos);
    h.root.rotation.set(h.smoothedPitch, yaw, h.smoothedRoll);

    // Fast-spinning main & tail rotors
    h.mainRotor.rotation.y += dt * 34;
    h.tailRotor.rotation.x += dt * 48;
    h.mainBlurMat.opacity = isNight ? 0.1 : 0.22;

    // Blinking red anti-collision beacon
    const beaconOn = (elapsed % 1.1) < 0.28;
    h.beaconMat.color.setHex(beaconOn ? 0xff2424 : 0x450a0a);

    // Searchlight: on in real darkness only, slowly sweeping the ground ahead of the aircraft
    h.searchlightLevel += ((isNight ? 1 : 0) - h.searchlightLevel) * Math.min(1, dt * 1.5);
    const level = h.searchlightLevel;
    h.searchlightPivot.rotation.set(
      0.36 + Math.sin(elapsed * 0.43) * 0.14, // ahead of the nose, nodding
      0,
      Math.sin(elapsed * 0.31 + 1.3) * 0.26 // side to side
    );
    // A lamp has a little flicker and the haze it shines through is never even
    const shimmer = 0.93 + 0.07 * Math.sin(elapsed * 7.3) * Math.sin(elapsed * 2.1);
    h.searchlightBeam.visible = level > 0.01;
    h.searchlightBeamMat.uniforms.uOpacity.value = 0.34 * level * shimmer;
    h.searchlight.intensity = 16000 * level;
    h.searchlightLensMat.opacity = 0.95 * level;
  }

  private updateGlider(dt: number, elapsed: number): void {
    const g = this.glider;
    const activeDuration = 55;
    const u = elapsed / activeDuration;
    const epsU = 0.0025;

    this.sampleGliderPath(u, this.tmpPos);
    this.sampleGliderPath(Math.max(0, u - epsU), this.tmpPrev);
    this.sampleGliderPath(Math.min(1, u + epsU), this.tmpNext);

    const span = (Math.min(1, u + epsU) - Math.max(0, u - epsU)) * activeDuration;
    const vx = (this.tmpNext.x - this.tmpPrev.x) / span;
    const vy = (this.tmpNext.y - this.tmpPrev.y) / span;
    const vz = (this.tmpNext.z - this.tmpPrev.z) / span;
    const vh = Math.hypot(vx, vz) || 1;
    const yaw = Math.atan2(-vx, -vz);

    const yawPrev = Math.atan2(-(this.tmpPos.x - this.tmpPrev.x), -(this.tmpPos.z - this.tmpPrev.z));
    const yawNext = Math.atan2(-(this.tmpNext.x - this.tmpPos.x), -(this.tmpNext.z - this.tmpPos.z));
    const yawRate = wrapAngle(yawNext - yawPrev) / (span * 0.5);

    const targetRoll = THREE.MathUtils.clamp(yawRate * 1.65, -0.52, 0.52);
    const targetPitch = THREE.MathUtils.clamp(Math.atan2(vy, vh) * 0.85, -0.18, 0.18);

    const lerpT = Math.min(1, dt * 4.0);
    g.smoothedRoll += (targetRoll - g.smoothedRoll) * lerpT;
    g.smoothedPitch += (targetPitch - g.smoothedPitch) * lerpT;

    g.root.position.copy(this.tmpPos);
    g.root.rotation.set(g.smoothedPitch, yaw, g.smoothedRoll);
  }

  private updatePropPlane(dt: number, elapsed: number, isNight: boolean): void {
    const p = this.propPlane;
    const eps = 0.08;

    this.samplePropPlanePath(elapsed, this.tmpPos);
    this.samplePropPlanePath(elapsed - eps, this.tmpPrev);
    this.samplePropPlanePath(elapsed + eps, this.tmpNext);

    const vx = (this.tmpNext.x - this.tmpPrev.x) / (2 * eps);
    const vy = (this.tmpNext.y - this.tmpPrev.y) / (2 * eps);
    const vz = (this.tmpNext.z - this.tmpPrev.z) / (2 * eps);
    const vh = Math.hypot(vx, vz) || 1;
    const yaw = Math.atan2(-vx, -vz);

    const yawPrev = Math.atan2(-(this.tmpPos.x - this.tmpPrev.x), -(this.tmpPos.z - this.tmpPrev.z));
    const yawNext = Math.atan2(-(this.tmpNext.x - this.tmpPos.x), -(this.tmpNext.z - this.tmpPos.z));
    const yawRate = wrapAngle(yawNext - yawPrev) / eps;

    const targetRoll = THREE.MathUtils.clamp(yawRate * 1.9, -0.44, 0.44);
    const targetPitch = THREE.MathUtils.clamp(Math.atan2(vy, vh) * 0.8, -0.18, 0.18);

    const lerpT = Math.min(1, dt * 4.5);
    p.smoothedRoll += (targetRoll - p.smoothedRoll) * lerpT;
    p.smoothedPitch += (targetPitch - p.smoothedPitch) * lerpT;

    p.root.position.copy(this.tmpPos);
    p.root.rotation.set(p.smoothedPitch, yaw, p.smoothedRoll);

    // Spinning propeller
    p.propeller.rotation.z += dt * 42;
    p.propBlurMat.opacity = isNight ? 0.12 : 0.25;

    this.updateNavLights(p.lights, elapsed, isNight, 0.85);
  }

  /** Open water nearest (x, z) within ~1.6 km (either lake) and its level, or null. */
  private findWaterNear(x: number, z: number): { x: number; z: number; y: number } | null {
    for (let r = 0; r <= 1600; r += 100) {
      const n = r === 0 ? 1 : 16;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        const px = x + Math.cos(a) * r;
        const pz = z + Math.sin(a) * r;
        if (isPointInLake(px, pz) && isPointInLake(px + 40, pz) && isPointInLake(px - 40, pz)) {
          return { x: px, z: pz, y: getWaterFloorY(px, pz, 0) };
        }
      }
    }
    return null;
  }

  private updateGullFlock(elapsed: number, isNight: boolean): void {
    // Hide birds at deep night
    if (isNight) {
      this.gullFlock.group.visible = false;
      return;
    }

    // Active for ~35s, resting ~25s (60s cycle), offset so it appears early after launch
    const activeDuration = 35;
    const cycleDuration = 60;
    const cycleTime = (elapsed + 8) % cycleDuration;
    if (cycleTime >= activeDuration) {
      this.gullFlock.group.visible = false;
      return;
    }

    // A new pass: over the water nearest the player (none within reach: no gulls this time)
    const cycle = Math.floor((elapsed + 8) / cycleDuration);
    if (cycle !== this.gullCycle) {
      this.gullCycle = cycle;
      this.gullAt = this.findWaterNear(this.focusX, this.focusZ);
    }
    if (!this.gullAt) {
      this.gullFlock.group.visible = false;
      return;
    }
    this.gullFlock.group.visible = true;
    const u = cycleTime / activeDuration;
    const epsU = 0.004;

    this.sampleGullFlockPath(u, this.tmpPos);
    this.sampleGullFlockPath(Math.max(0, u - epsU), this.tmpPrev);
    this.sampleGullFlockPath(Math.min(1, u + epsU), this.tmpNext);

    const vx = this.tmpNext.x - this.tmpPrev.x;
    const vy = this.tmpNext.y - this.tmpPrev.y;
    const vz = this.tmpNext.z - this.tmpPrev.z;
    const vh = Math.hypot(vx, vz) || 1;
    const yaw = Math.atan2(-vx, -vz);
    const pitch = THREE.MathUtils.clamp(Math.atan2(vy, vh) * 0.65, -0.2, 0.2);

    // Local flock basis (forward = -Z rotated by yaw, right = +X rotated by yaw)
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    for (const m of this.gullFlock.members) {
      const bobY = Math.sin(elapsed * 2.1 + m.flapPhase) * 0.55;
      const swayX = Math.sin(elapsed * 1.3 + m.flapPhase * 1.4) * 0.7;

      const ox = m.offsetX + swayX;
      const oz = m.offsetZ;

      m.root.position.set(
        this.tmpPos.x + rightX * ox - fwdX * oz,
        this.tmpPos.y + m.offsetY + bobY,
        this.tmpPos.z + rightZ * ox - fwdZ * oz
      );
      m.root.rotation.set(pitch, yaw, Math.sin(elapsed * 1.2 + m.flapPhase) * 0.14);

      // Animated flapping V-wings with brief gliding pauses
      const glideCycle = (elapsed * 0.45 + m.flapPhase) % 1;
      const flapAmp = glideCycle < 0.72 ? 0.58 : 0.1;
      const flapAngle = Math.sin(elapsed * m.flapSpeed + m.flapPhase) * flapAmp;
      m.leftWing.rotation.z = -flapAngle - 0.14;
      m.rightWing.rotation.z = flapAngle + 0.14;
    }
  }

  private updateHawks(elapsed: number, isNight: boolean): void {
    for (const hawk of this.hawks) {
      if (isNight) {
        hawk.root.visible = false;
        continue;
      }

      // Buzzards circle over whatever hills and fields are around the player: one that is far
      // out of sight finds a new thermal near them
      if (Math.hypot(hawk.centerX - this.focusX, hawk.centerZ - this.focusZ) > 900) {
        const ang = Math.random() * Math.PI * 2;
        const r = 140 + Math.random() * 220;
        hawk.centerX = this.focusX + Math.cos(ang) * r;
        hawk.centerZ = this.focusZ + Math.sin(ang) * r;
        hawk.groundY = groundUnder(hawk.centerX, hawk.centerZ);
      }
      hawk.root.visible = true;
      const a = elapsed * hawk.angularSpeed + hawk.phase;
      const x = hawk.centerX + hawk.radius * Math.cos(a);
      const z = hawk.centerZ + hawk.radius * Math.sin(a);
      const y = hawk.groundY + hawk.baseY + hawk.yAmp * Math.sin(a * 0.65 + hawk.flapSeed);

      // Instantaneous tangent direction along the circle
      const vx = -hawk.radius * hawk.angularSpeed * Math.sin(a);
      const vz = hawk.radius * hawk.angularSpeed * Math.cos(a);
      const yaw = Math.atan2(-vx, -vz);

      // Bank inward toward the thermal circle center
      // angularSpeed > 0 => clockwise in XZ (yaw decreases => right turn => negative roll)
      const bankRoll = hawk.angularSpeed > 0 ? -0.28 : 0.28;
      hawk.root.position.set(x, y, z);
      hawk.root.rotation.set(0.03, yaw, bankRoll);

      // Mostly lazy soaring with occasional 2–3 gentle wingbeats every ~8s
      const burstCycle = (elapsed + hawk.flapSeed) % 8.5;
      let wingAngle = 0.08; // gentle upward dihedral while gliding
      if (burstCycle < 1.9) {
        const env = Math.sin((burstCycle / 1.9) * Math.PI);
        wingAngle = Math.sin(burstCycle * 7.2) * 0.42 * env;
      }
      hawk.leftWing.rotation.z = -wingAngle;
      hawk.rightWing.rotation.z = wingAngle;
    }
  }
}
