import { LevelCrossingTrain } from './world/LevelCrossingTrain';
import * as THREE from 'three';
import { NissanSkyline } from './vehicle/NissanSkyline';
import { CarPhysics, CarState } from './vehicle/CarPhysics';
import { Bicycle } from './vehicle/Bicycle';
import { BikeInput, BikePhysics } from './vehicle/BikePhysics';
import { ZarzeczeWorld } from './world/ZarzeczeWorld';
import { TrafficSystem } from './world/TrafficSystem';
import { SkyTrafficSystem } from './world/SkyTrafficSystem';
import {
  ColliderBox,
  LEVEL_CROSSINGS,
  OSM_POLYLINES,
  ROAD_SURFACE_LIFT,
  findNearestRoadPoint,
  getLocationName,
  getRaisedSurfaceLift,
  getRoadSurfaceHeight,
  getTerrainHeight,
  getTerrainNormal,
  getWaterFloorY,
  isBelowDam,
} from './world/mapData';
import { AudioManager } from './audio/AudioManager';
import { HudManager } from './hud/HudManager';
import { MobileControls } from './hud/MobileControls';
import { WeatherState, WeatherSystem } from './world/WeatherSystem';
import { MoodFilter } from './world/MoodFilter';
import { EnvironmentIBL } from './world/EnvironmentIBL';
import { Vegetation } from './world/Vegetation';
import { HALNY_PIER, isOnHalnyPier, signedLakeDistance } from './world/mapData';
import { BikeSlot, buildOspBikeRack } from './world/BikeRack';
import { LakeLife } from './world/LakeLife';
import { CircleObstacle, OrientedBoxObstacle, WalkerPhysics } from './vehicle/WalkerPhysics';
import { Pedestrian } from './vehicle/Pedestrian';
import { TireSmoke } from './vehicle/TireSmoke';
import { MudSpray } from './vehicle/MudSpray';
import { BoatPhysics } from './vehicle/BoatPhysics';
import { Motorboat } from './vehicle/Motorboat';
import { WaterFx } from './vehicle/WaterFx';
import { ChaseCameraCollision } from './camera/CameraCollision';
import { DebugHost, DebugOverrides, installDebugApi } from './debug/DebugApi';
import { QUALITY, ResolutionGovernor, installMobileShadowFilter } from './quality';
import { hasCrashed, installCrashHandler, reportCrash } from './crash/CrashDialog';

type CameraMode = 'chase' | 'close' | 'hood' | 'interior';
/** What the player is doing: on foot, or driving / riding one of the vehicles. */
type VehicleMode = 'foot' | 'car' | 'roadbike' | 'mtb' | 'boat';
type BikeMode = 'roadbike' | 'mtb';

/** Something the player can get into with F while on foot. */
type Interaction = { kind: 'car' } | { kind: 'bike'; bike: BikeMode } | { kind: 'boat' };

interface TeleportAnim {
  t: number;
  duration: number;
  moved: boolean;
  startCam: THREE.Vector3;
  startLook: THREE.Vector3;
  startX: number;
  startY: number;
  startZ: number;
  destX: number;
  destY: number;
  destZ: number;
  destHeading: number;
  cruiseAlt: number;
}

/** Camera modes each way of moving supports (C cycles through them). */
const CAMERA_MODES: Record<VehicleMode, CameraMode[]> = {
  car: ['chase', 'close', 'hood', 'interior'],
  roadbike: ['chase', 'close', 'hood'],
  mtb: ['chase', 'close', 'hood'],
  boat: ['chase', 'close', 'hood'],
  foot: ['chase', 'close'],
};

interface SpawnPose {
  x: number;
  z: number;
  heading: number;
}

/**
 * Computes exact right-hand-lane spawn position & heading on ul. Beskidzka. The game starts
 * just outside the village, a few car lengths before the line 139 level crossing, facing in
 * towards Zarzecze. Without a crossing in the map data it falls back to the village centre.
 */
function computeBeskidzkaSpawn(): SpawnPose {
  const crossing = LEVEL_CROSSINGS[0];
  // Aim point: 32 m out from the crossing, on the side away from the village centre (0, 0)
  let aimX = 0;
  let aimZ = 0;
  if (crossing) {
    const d = Math.hypot(crossing.x, crossing.z) || 1;
    aimX = crossing.x + (crossing.x / d) * 32;
    aimZ = crossing.z + (crossing.z / d) * 32;
  }

  let bestDist = Infinity;
  let bestX = 0;
  let bestZ = 0;
  let bestUx = 0;
  let bestUz = -1;
  let bestWidth = 7.5;

  const beskidzkaPolys = OSM_POLYLINES.filter((p) => p.name.includes('Beskidzka'));
  for (const poly of beskidzkaPolys) {
    for (let i = 0; i < poly.points.length - 1; i++) {
      const [x1, z1] = poly.points[i];
      const [x2, z2] = poly.points[i + 1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const lenSq = dx * dx + dz * dz;
      if (lenSq < 1e-4) continue;

      const t = Math.max(0, Math.min(1, ((aimX - x1) * dx + (aimZ - z1) * dz) / lenSq));
      const px = x1 + t * dx;
      const pz = z1 + t * dz;
      const dist = Math.hypot(px - aimX, pz - aimZ);

      if (dist < bestDist) {
        bestDist = dist;
        bestX = px;
        bestZ = pz;
        const len = Math.sqrt(lenSq);
        bestUx = dx / len;
        bestUz = dz / len;
        bestWidth = poly.width;
      }
    }
  }

  // Face the crossing and the village beyond it (or northerly along the road in the fallback)
  const towardVillage = crossing
    ? bestUx * (crossing.x - bestX) + bestUz * (crossing.z - bestZ) > 0
    : bestUz <= 0;
  if (!towardVillage) {
    bestUx = -bestUx;
    bestUz = -bestUz;
  }

  // Right-hand lane offset (~2.0m to the right of travel direction)
  const laneOffset = Math.min(2.1, Math.max(1.5, bestWidth * 0.27));
  const rx = -bestUz;
  const rz = bestUx;

  return {
    x: bestX + rx * laneOffset,
    z: bestZ + rz * laneOffset,
    // Heading convention: fwd = (-sin(h), -cos(h))
    heading: Math.atan2(-bestUx, -bestUz),
  };
}

class ViceVillageGame {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private world: ZarzeczeWorld;
  private traffic: TrafficSystem;
  private skyTraffic: SkyTrafficSystem;
  private carModel: NissanSkyline;
  private carPhysics: CarPhysics;
  private roadBikeModel: Bicycle;
  private mtbBikeModel: Bicycle;
  private roadBikePhysics: BikePhysics;
  private mtbBikePhysics: BikePhysics;
  private bikeSlots: BikeSlot[] = [];
  private activeVehicle: VehicleMode = 'car';
  // On foot
  private walker = new WalkerPhysics();
  private pedestrian = new Pedestrian();
  private readonly walkerCircles: CircleObstacle[] = [];
  /** The parked car as boxes along its length, added to the collider list of a ridden bike. */
  private readonly parkedCarBoxes: ColliderBox[] = [0, 1, 2].map(() => ({ minX: 0, maxX: 0, minZ: 0, maxZ: 0 }));
  /** The car's front and rear halves as obstacles for the boat while the car floats in a lake. */
  private readonly floatingCarCircles: CircleObstacle[] = [
    { x: 0, z: 0, r: 0.92 },
    { x: 0, z: 0, r: 0.92 },
  ];
  private readonly walkerBoxes: OrientedBoxObstacle[] = [
    { x: 0, z: 0, fwdX: 0, fwdZ: -1, halfW: 0.96, halfL: 2.35 },
    { x: 0, z: 0, fwdX: 0, fwdZ: -1, halfW: 1.05, halfL: 2.55 },
  ];
  private swimFxTimer = 0;
  // Lake: drivable boat, ambience, spray & wake
  private boatPhysics = new BoatPhysics();
  private boatModel = new Motorboat();
  private boatMooring = { x: 455, z: HALNY_PIER.z + HALNY_PIER.halfWidth + 1.3, heading: -Math.PI / 2 };
  private boatObstacles: CircleObstacle[] = [];
  private mooredBoatCircles: CircleObstacle[] = [];
  private waterFx = new WaterFx();
  private lakeLife = new LakeLife();
  private boatExitHint: string | null = null;
  private boatExitCheck = 0;
  private wasInWater = false;
  private audio: AudioManager;
  private hud: HudManager;
  private weather: WeatherSystem;
  private envIbl: EnvironmentIBL;
  private mood: MoodFilter;
  private vegetation: Vegetation;
  private spawnPose: SpawnPose;

  private keys = new Set<string>();
  private readonly mobile = new MobileControls();
  private started = false;
  private crossing: LevelCrossingTrain;
  private ready = false;
  private introCinema = false;
  private welcomeShown = false;

  // Scratch objects for aligning meshes to the terrain slope
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly slopeNormal = new THREE.Vector3();
  private readonly tiltQuat = new THREE.Quaternion();
  private readonly yawQuat = new THREE.Quaternion();
  private cameraMode: CameraMode = 'chase';
  private camBack = 8.2;
  private camHeight = 3.5;
  private camRight = 0;
  private camLookAhead = 5.0;
  private camLookY = 1.15;
  private camLookRight = 0;
  private camHeading = 0;
  private camFov = 60;
  private camRoll = 0;
  private camKick = 0; // 0..1, set on impact, decays
  private readonly camCollision = new ChaseCameraCollision();
  private teleportAnim: TeleportAnim | null = null;
  private teleportRing: THREE.Mesh;
  private teleportRingMat: THREE.MeshBasicMaterial;
  private readonly interiorCamPos = new THREE.Vector3();
  private readonly interiorCamLook = new THREE.Vector3();

  // Day/Night cycle (starts at sunny 13:00 in Zarzecze)
  private timeOfDayHours = 13.0;
  private autoLightsDark = false;

  // Tyre smoke (drifts, handbrake slides) and off-road dust
  private readonly tireSmoke = new TireSmoke();
  private readonly mudSpray = new MudSpray();
  private smokeIntensity = 0;

  // Persistent asphalt drift skid marks ring buffer (~160 quad decals)
  private readonly maxSkidMarks = 160;
  private skidMarks: THREE.Mesh[] = [];
  private skidMarkIndex = 0;
  private skidMarkGeo: THREE.PlaneGeometry;
  private skidMarkMat: THREE.MeshBasicMaterial;
  private lastSkidPos = new THREE.Vector2(Infinity, Infinity);

  // Per-frame scratch (the frame loop refills these in place: no young-gen churn per frame)
  private readonly parkedScratch: THREE.Vector3[] = [];
  private readonly allCollidersScratch: ColliderBox[] = [];
  private readonly soundRightVec = new THREE.Vector3();

  private clock = new THREE.Clock();
  /** Frame-rate governor of the canvas resolution (does nothing on the desktop tier). */
  private readonly governor = new ResolutionGovernor(QUALITY, window.devicePixelRatio || 1);
  private lastFrameAt = 0;
  private failedFrames = 0;
  private waterWarnCooldown = 0;
  /** Touch UI: the vehicle stands still, so the button to get out of it is shown. */
  private exitOffered = false;
  /** Set by the debug API (src/debug/DebugApi.ts) only: pinned time of day, fixed camera, frame callback. */
  private debug: DebugOverrides | null = null;

  constructor() {
    const root = document.getElementById('game-root')!;

    // MSAA on the canvas framebuffer is pure waste here: the frame renders into the
    // MoodFilter composer's own 4×-MSAA target and is only blitted to the canvas as a
    // textured quad, so the canvas' multisampling never influences a single pixel.
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    installMobileShadowFilter(); // before the first shader is compiled
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(this.governor.pixelRatio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = QUALITY.shadowMapType;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    root.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x7cc4f5);
    this.scene.fog = new THREE.Fog(0x7cc4f5, 150, 620);

    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.08,
      1100
    );

    // Build Zarzecze world, AI traffic & Nissan Skyline GT-R R34
    this.world = new ZarzeczeWorld(this.scene);
    this.scene.add(this.world.group);

    this.traffic = new TrafficSystem();
    this.scene.add(this.traffic.group);
    this.traffic.onHonk = (x, z, pitch, long) => {
      // Louder the closer the impatient driver is; panned to their side of the camera
      const dx = x - this.camera.position.x;
      const dz = z - this.camera.position.z;
      const dist = Math.hypot(dx, dz);
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const pan = dist > 0.5 ? ((dx * right.x + dz * right.z) / dist) * 0.8 : 0;
      this.audio.playCarHorn(1 / (1 + (dist / 14) ** 2), pan, pitch, long);
    };

    this.crossing = new LevelCrossingTrain();
    this.scene.add(this.crossing.group);
    this.crossing.onBell = (x, z) => {
      const { gain, pan } = this.soundAt(x, z, 22);
      this.audio.playCrossingBell(gain, pan);
    };
    this.crossing.onHorn = (x, z) => {
      const { gain, pan } = this.soundAt(x, z, 90);
      this.audio.playTrainHorn(gain, pan);
    };

    this.skyTraffic = new SkyTrafficSystem();
    this.scene.add(this.skyTraffic.group);

    this.carModel = new NissanSkyline(this.renderer);
    this.scene.add(this.carModel.root);

    this.roadBikeModel = new Bicycle('road', this.renderer);
    this.roadBikeModel.setRiderVisible(false);
    this.scene.add(this.roadBikeModel.root);

    this.mtbBikeModel = new Bicycle('mtb', this.renderer);
    this.mtbBikeModel.setRiderVisible(false);
    this.scene.add(this.mtbBikeModel.root);

    this.spawnPose = computeBeskidzkaSpawn();
    this.carPhysics = new CarPhysics();
    this.carPhysics.reset(this.spawnPose.x, this.spawnPose.z, this.spawnPose.heading);

    // The bikes stand in a rack at the strażnica (OSP Zarzecze) until someone rides them
    const rack = buildOspBikeRack(this.world.colliders, 3);
    this.scene.add(rack.group);
    this.bikeSlots = rack.slots;
    this.roadBikePhysics = new BikePhysics();
    this.roadBikePhysics.setBikeType('road');
    this.mtbBikePhysics = new BikePhysics();
    this.mtbBikePhysics.setBikeType('mtb');
    this.parkBikeAtSlot('roadbike', 0);
    this.parkBikeAtSlot('mtb', 1);

    // On-foot character (shown when out of a vehicle, or at the boat's helm)
    this.pedestrian.root.visible = false;
    this.scene.add(this.pedestrian.root);
    this.scene.add(this.tireSmoke.points);
    this.scene.add(this.mudSpray.mesh);

    // Jezioro Żywieckie: the Halny club runabout, ambience, spray & wake
    this.scene.add(this.waterFx.group);
    this.scene.add(this.lakeLife.group);
    this.scene.add(this.boatModel.root);
    this.boatPhysics.reset(this.boatMooring.x, this.boatMooring.z, this.boatMooring.heading);
    this.mooredBoatCircles = this.world.getMooredBoatCircles();

    this.camHeading = this.spawnPose.heading;

    // Shared geometry & material for asphalt drift skid marks
    this.skidMarkGeo = new THREE.PlaneGeometry(0.28, 0.72);
    this.skidMarkGeo.rotateX(-Math.PI / 2);
    this.skidMarkMat = new THREE.MeshBasicMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });

    this.audio = new AudioManager();
    this.hud = new HudManager();
    this.hud.onTeleportCar = (x, z) => this.startCarTeleport(x, z);
    this.audio.onRadioStatusChange = (status) => {
      this.hud.setRadioStatus(status);
    };

    // Expanding ground ring shown when the car lands after a map teleport
    const ringGeo = new THREE.RingGeometry(1.8, 2.35, 48);
    ringGeo.rotateX(-Math.PI / 2);
    this.teleportRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.teleportRing = new THREE.Mesh(ringGeo, this.teleportRingMat);
    this.teleportRing.visible = false;
    this.scene.add(this.teleportRing);

    // Procedural weather (after the world so it can find lights & asphalt)
    this.weather = new WeatherSystem(this.scene, this.world.group);
    this.weather.onStateChange = (_state, message) => {
      // Weather changes are announced on the radio strip only, never as an on-screen label
      this.hud.announceOnRadio(message);
    };
    this.weather.onLightning = (intensity, delay) => this.audio.playThunder(intensity, delay);

    // Grass, bushes & reeds (built once the landcover map has loaded)
    this.vegetation = new Vegetation(this.scene);

    // Scene-wide dynamic sky PMREM reflections (water, windows, roofs, wet asphalt, vehicles)
    this.envIbl = new EnvironmentIBL(this.renderer, this.scene);

    // Weather-driven cinematic colour grade (post-process)
    this.mood = new MoodFilter(this.renderer, this.scene, this.camera);

    this.bindEvents();
    this.installCrashHandler();
    this.animate();
  }

  /** Loudness (0..1, halved at `halfDist` metres) and stereo position of a sound at (x, z). */
  private soundAt(x: number, z: number, halfDist: number): { gain: number; pan: number } {
    const dx = x - this.camera.position.x;
    const dz = z - this.camera.position.z;
    const dist = Math.hypot(dx, dz);
    const right = this.soundRightVec.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    return {
      gain: 1 / (1 + (dist / halfDist) ** 2),
      pan: dist > 0.5 ? ((dx * right.x + dz * right.z) / dist) * 0.8 : 0,
    };
  }

  /** Called by the boot sequence once assets are in and the scene has rendered. */
  public markReady(): void {
    this.ready = true;
    this.started = true;
    this.prewarmLightShaderVariants();
    // Keep touch driving available throughout the opening; other HUD elements wait.
    this.crossing.begin(this.spawnPose.heading);
    if (LEVEL_CROSSINGS[0]) {
      this.introCinema = true;
      this.hud.setIntroActive(true);
      this.hud.show();
      this.hud.setCinemaBars(true);
    } else {
      this.hud.show();
      this.hud.setRadioStatus(this.audio.getRadioStatus());
      this.welcomeShown = true;
      this.hud.showWelcome();
    }
  }

  /** Ends the opening at the level crossing: letterbox off, full HUD on, title card if wanted. */
  private endIntro(showWelcome: boolean): void {
    if (!this.introCinema) return;
    this.introCinema = false;
    this.hud.setIntroActive(false);
    this.hud.setCinemaBars(false);
    this.hud.show();
    this.hud.setRadioStatus(this.audio.getRadioStatus());
    this.welcomeShown = true;
    if (showWelcome) this.hud.showWelcome();
  }

  /**
   * Everything `window.__vv` may do to the game (see src/debug/DebugApi.ts). Vehicle changes
   * go through interact(), the same path as the F key, so riders, lights, parked bikes and
   * the HUD end up exactly as they do for a player.
   */
  public createDebugHost(): DebugHost {
    const overrides: DebugOverrides = { time: null, camera: null, onFrame: null, onFrameStart: null };
    this.debug = overrides;
    return {
      THREE,
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
      overrides,
      weather: this.weather,
      isStarted: () => this.started,
      isIntro: () => this.introCinema,
      skipIntro: () => this.endIntro(false),
      isStreaming: () => this.world.isStreaming,
      getQuality: () => ({ tier: QUALITY.name, pixelRatio: this.renderer.getPixelRatio() }),
      getTraffic: () => this.traffic.debugCars(),
      pinPixelRatio: (ratio: number | true | null) => {
        const next = this.governor.pin(ratio);
        if (next !== this.renderer.getPixelRatio()) {
          this.renderer.setPixelRatio(next);
          this.mood.setSize(window.innerWidth, window.innerHeight, next);
        }
      },
      getVehicle: () => this.activeVehicle,
      getState: () => this.getActiveState(),
      getWalkerPose: () => this.walker.pose,
      getCameraMode: () => this.effectiveCameraMode(),
      getTime: () => this.timeOfDayHours,
      isDark: () => this.isDark(),
      setWeather: (state: WeatherState) => this.weather.forceState(state),
      setVehicle: (mode: string) => this.debugSetVehicle(mode as VehicleMode),
      teleport: (x: number, z: number, heading: number | null, snapToRoad: boolean) => {
        let h = heading ?? this.getActiveState().heading;
        if (snapToRoad) {
          const road = findNearestRoadPoint(x, z, h);
          x = road.x;
          z = road.z;
          if (heading === null) h = road.heading;
        }
        const t = this.clock.elapsedTime;
        if (this.activeVehicle === 'car') {
          this.carPhysics.reset(x, z, h);
          this.audio.resetDriving();
        } else if (this.isOnBike()) this.bikePhysics.reset(x, z, h);
        else if (this.activeVehicle === 'boat') this.boatPhysics.reset(x, z, h, t);
        else this.walker.reset(x, z, h, t);
        this.keys.clear();
        this.mobile.reset();
        this.camHeading = h;
        this.camCollision.reset();
      },
    };
  }

  /** Debug: switch mover the way a player would, by getting out and walking over to the next one. */
  private debugSetVehicle(mode: VehicleMode): boolean {
    if (!this.started) return false;
    if (this.activeVehicle === mode) return true;
    const t = this.clock.elapsedTime;
    if (this.activeVehicle !== 'foot') {
      // interact() refuses to let anyone out of a moving vehicle: bring it to rest first
      if (this.activeVehicle === 'car') this.stopCar();
      else if (this.activeVehicle === 'boat') {
        const bs = this.boatPhysics.state;
        this.boatPhysics.reset(bs.position.x, bs.position.z, bs.heading, t);
      } else {
        const bs = this.bikePhysics.state;
        this.bikePhysics.reset(bs.position.x, bs.position.z, bs.heading);
      }
      this.interact();
    }
    if (mode === 'foot') return this.activeVehicle === 'foot';
    const target = mode === 'car' ? this.carPhysics.state : mode === 'boat' ? this.boatPhysics.state : this.bikeParts(mode).physics.state;
    this.walker.reset(target.position.x, target.position.z, target.heading, t);
    // Standing on the target itself; a second vehicle parked on the same spot could win the pick
    if (this.findInteraction()?.target !== (mode === 'car' ? ViceVillageGame.CAR_TARGET : mode === 'boat' ? ViceVillageGame.BOAT_TARGET
      : mode === 'roadbike' ? ViceVillageGame.ROAD_BIKE_TARGET : ViceVillageGame.MTB_TARGET)) return false;
    this.interact();
    return this.activeVehicle === mode;
  }

  /**
   * The night lighting setup (street-lamp PointLights + headlight SpotLights visible)
   * compiles a different shader variant than the day one (no punctual lights at all).
   * Compile both at boot, in the background: the dusk flip is then free on the first night,
   * and so is the first appearance of anything that starts out hidden (a traffic car's
   * full or distant mesh, see TrafficSystem.updateDetail). compile() walks hidden objects
   * too, where rendering would only build a program the first time the object is drawn,
   * which on a phone is a frozen frame in the middle of the drive.
   */
  private prewarmLightShaderVariants(): void {
    const lamps = this.world.streetPointLights;
    const wasDark = this.autoLightsDark;
    const setLights = (on: boolean): void => {
      for (const pl of lamps) pl.visible = on;
      this.carModel.setHeadlights(on);
      this.roadBikeModel.setHeadlights(on);
      this.mtbBikeModel.setHeadlights(on);
    };
    const restore = (): void => {
      // Back to whatever the light sensor says; the next world.update() re-syncs lamps.
      this.autoLightsDark = wasDark;
      this.carModel.setHeadlights(wasDark);
      this.roadBikeModel.setHeadlights(wasDark);
      this.mtbBikeModel.setHeadlights(wasDark);
    };
    // compile() reads the lights when it is called, so each variant is set up just before its call
    // ... and it builds programs for the bound render target: the scene goes to the composer's
    const prevTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.mood.sceneTarget);
    setLights(false);
    const day = this.renderer.compileAsync(this.scene, this.camera);
    setLights(true);
    const night = this.renderer.compileAsync(this.scene, this.camera);
    this.renderer.setRenderTarget(prevTarget);
    void Promise.allSettled([day, night]).then(restore);
  }

  /**
   * True when lights are needed: from dusk to dawn (sun under ~9 degrees), and in daytime
   * rain, storm or thick fog. Each limit is looser once the lights are on, so they do not
   * flicker right at a threshold.
   */
  private isDark(): boolean {
    const on = this.autoLightsDark;
    const sunY = Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2);
    return (
      sunY < (on ? 0.2 : 0.15) ||
      this.weather.rainIntensity > (on ? 0.12 : 0.25) ||
      this.weather.fogDensity > (on ? 0.35 : 0.5)
    );
  }

  private tuneRadio(stationIndex: number): void {
    const st = this.audio.selectStation(stationIndex);
    this.hud.setRadioStatus(st);
    this.hud.showToast(`${st.preset} • ${st.stationName}`, 1800);
  }

  private bindEvents(): void {
    this.mobile.onAction = code => this.performAction(code);
    const clearInputs = (): void => { this.keys.clear(); this.mobile.reset(); };
    window.addEventListener('blur', clearInputs);
    document.addEventListener('visibilitychange', clearInputs);
    // Mouse clicks on the stereo faceplate
    this.hud.onRadioButton = (button) => {
      if (!this.started) return;
      this.audio.init();
      if (button === 'power') {
        const st = this.audio.cycleRadio();
        this.hud.setRadioStatus(st);
        this.hud.showToast(st.enabled ? st.trackLabel : 'Radio wyłączone');
      } else {
        this.tuneRadio(button - 1);
      }
    };

    window.addEventListener('resize', () => {
      clearInputs();
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.mood.setSize(window.innerWidth, window.innerHeight, this.renderer.getPixelRatio());
    });

    // Unlock Web Audio on the player's first interaction (browsers block autoplay before a gesture)
    const unlockAudio = () => {
      if (!this.ready) return;
      this.audio.init();
      window.removeEventListener('pointerdown', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio);

    window.addEventListener('keydown', (e) => {
      if (this.started) {
        this.audio.init();
      }

      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }
      this.keys.add(e.code);

      if (!this.started || e.repeat) return;
      // HudManager owns the keyboard map shortcut; touch calls toggleMap directly.
      if (e.code !== 'KeyM') this.performAction(e.code);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  /** Shared discrete actions for keyboard and the mobile action bar. */
  private performAction(code: string): void {
    if (!this.started) return;
    this.audio.init();
    if (code === 'KeyM') { this.hud.toggleMap(); return; }
    if (code === 'Help') { document.getElementById('help-btn')!.click(); return; }
    if (code === 'KeyR') {
      const st = this.audio.cycleRadio();
      this.hud.setRadioStatus(st);
      this.hud.showToast(st.enabled ? st.trackLabel : 'Radio wyłączone');
    } else if (/^Digit[1-6]$/.test(code)) {
      // Head-unit preset buttons 1-6
      this.tuneRadio(Number(code.slice(5)) - 1);
    } else if (code === 'Minus') {
      const pct = this.audio.adjustRadioVolume(-0.1);
      this.hud.showToast(`Głośność radia: ${pct}%`, 1400);
    } else if (code === 'Equal') {
      const pct = this.audio.adjustRadioVolume(0.1);
      this.hud.showToast(`Głośność radia: ${pct}%`, 1400);
    } else if (code === 'KeyC') {
      const order = CAMERA_MODES[this.activeVehicle];
      const current = order.indexOf(this.effectiveCameraMode());
      this.cameraMode = order[(current + 1) % order.length];
      this.camCollision.reset();
    } else if (code === 'KeyT') {
      // Jump time of day by +4 hours (Day -> Sunset -> Night -> Morning)
      this.timeOfDayHours = (this.timeOfDayHours + 4) % 24;
      this.hud.showToast(`Zmiana pory dnia: ${Math.floor(this.timeOfDayHours)}:00`);
    } else if (code === 'KeyL') {
      if (this.activeVehicle === 'car') {
        const next = !this.carModel.areHeadlightsOn();
        this.carModel.setHeadlights(next);
        this.hud.showToast(next ? 'Światła mijania: WŁĄCZONE' : 'Światła mijania: WYŁĄCZONE');
      } else if (this.activeVehicle === 'boat') {
        const next = !this.boatModel.areNavLightsOn();
        this.boatModel.setNavLights(next);
        this.hud.showToast(next ? 'Światła nawigacyjne: WŁĄCZONE' : 'Światła nawigacyjne: WYŁĄCZONE');
      } else if (this.isOnBike()) {
        const bike = this.getActiveBikeModel();
        const next = !bike.areHeadlightsOn();
        bike.setHeadlights(next);
        this.hud.showToast(next ? 'Lampka rowerowa LED: WŁĄCZONA' : 'Lampka rowerowa LED: WYŁĄCZONA');
      }
    } else if (code === 'KeyH' || code === 'KeyB') {
      if (this.isOnBike()) {
        this.audio.playBikeBell();
      }
    } else if (code === 'KeyP') {
      this.weather.cycleState();
    } else if (code === 'KeyF') {
      this.interact();
    } else if (code === 'Backspace') {
      this.resetActive();
    }
  }

  private isOnBike(): boolean {
    return this.activeVehicle === 'roadbike' || this.activeVehicle === 'mtb';
  }

  private getActiveBikeModel(): Bicycle {
    return this.activeVehicle === 'roadbike' ? this.roadBikeModel : this.mtbBikeModel;
  }

  /** Physics of the bike being ridden (or the MTB when not on a bike). */
  private get bikePhysics(): BikePhysics {
    return this.activeVehicle === 'roadbike' ? this.roadBikePhysics : this.mtbBikePhysics;
  }

  private bikeParts(bike: BikeMode): { physics: BikePhysics; model: Bicycle } {
    return bike === 'roadbike'
      ? { physics: this.roadBikePhysics, model: this.roadBikeModel }
      : { physics: this.mtbBikePhysics, model: this.mtbBikeModel };
  }

  /** The stored camera mode, or the nearest one the current vehicle supports. */
  private effectiveCameraMode(): CameraMode {
    const modes = CAMERA_MODES[this.activeVehicle];
    if (modes.includes(this.cameraMode)) return this.cameraMode;
    if (this.cameraMode === 'interior' && modes.includes('hood')) return 'hood';
    return 'close';
  }

  private setMode(mode: VehicleMode): void {
    this.keys.clear();
    this.mobile.setMode(mode);
    this.activeVehicle = mode;
    this.camCollision.reset();
    this.hud.setVehicleMode(mode);
    this.audio.setVehicleMode(mode);
    this.pedestrian.root.visible = mode === 'foot' || mode === 'boat';
  }

  /** Puts a bike back in its rack slot, upright and riderless. */
  private parkBikeAtSlot(bike: BikeMode, slot: number): void {
    const s = this.bikeSlots[slot];
    if (!s) return;
    const { physics } = this.bikeParts(bike);
    physics.reset(s.x, s.z, s.heading);
    this.placeParkedBike(bike, true);
  }

  /** Shows a riderless bike where its physics state stands, leaning on its stand unless racked. */
  private placeParkedBike(bike: BikeMode, upright: boolean): void {
    const { physics, model } = this.bikeParts(bike);
    const bs = physics.state;
    model.setRiderVisible(false);
    model.root.position.copy(bs.position);
    this.setSlopeAlignedRotation(model.root, bs.groundNormal, bs.heading);
    model.bodyGroup.position.y = 0;
    model.bodyGroup.position.z = 0;
    model.bodyGroup.rotation.set(0, 0, upright ? 0 : -0.13);
  }

  /** World (x, z) of a point `lateral` m to the right and `forward` m ahead of a pose. */
  private offsetPose(x: number, z: number, heading: number, lateral: number, forward: number): [number, number] {
    return [
      x + Math.cos(heading) * lateral - Math.sin(heading) * forward,
      z - Math.sin(heading) * lateral - Math.cos(heading) * forward,
    ];
  }

  /** First candidate spot (lateral, forward offsets) that is clear of colliders; else the first. */
  private findStepOutSpot(x: number, z: number, heading: number, offsets: Array<[number, number]>): [number, number] {
    const colliders = this.world.getActiveColliders(x, z);
    const dyn = this.traffic.getDynamicColliders();
    const pad = 0.4;
    const blocked = (px: number, pz: number): boolean => {
      for (const list of [colliders, dyn]) {
        for (const c of list) {
          if (px > c.minX - pad && px < c.maxX + pad && pz > c.minZ - pad && pz < c.maxZ + pad) return true;
        }
      }
      return false;
    };
    for (const [lat, fwd] of offsets) {
      const [px, pz] = this.offsetPose(x, z, heading, lat, fwd);
      if (!blocked(px, pz)) return [px, pz];
    }
    return this.offsetPose(x, z, heading, offsets[0][0], offsets[0][1]);
  }

  private static readonly CAR_TARGET: Interaction = { kind: 'car' };
  private static readonly ROAD_BIKE_TARGET: Interaction = { kind: 'bike', bike: 'roadbike' };
  private static readonly MTB_TARGET: Interaction = { kind: 'bike', bike: 'mtb' };
  private static readonly BOAT_TARGET: Interaction = { kind: 'boat' };
  private readonly interaction = { target: ViceVillageGame.CAR_TARGET, label: '' };

  /** Distance from the walker to a body axis of half-length `half`, minus its half-width. */
  private distToAxis(s: CarState, half: number, halfWidth: number): number {
    const p = this.walker.state.position;
    const fx = -Math.sin(s.heading);
    const fz = -Math.cos(s.heading);
    const t = THREE.MathUtils.clamp((p.x - s.position.x) * fx + (p.z - s.position.z) * fz, -half, half);
    return Math.hypot(p.x - (s.position.x + fx * t), p.z - (s.position.z + fz * t)) - halfWidth;
  }

  /** Closest thing within reach that F would get into, with its prompt (reused object). */
  private findInteraction(): { target: Interaction; label: string } | null {
    const p = this.walker.state.position;
    const out = this.interaction;
    let bestD = Infinity;
    const dCar = this.distToAxis(this.carPhysics.state, 1.25, 0.95);
    if (dCar < 1.3) {
      bestD = dCar;
      out.target = ViceVillageGame.CAR_TARGET;
      out.label = 'F: Jedź';
    }
    for (const bike of ['roadbike', 'mtb'] as const) {
      const bs = (bike === 'roadbike' ? this.roadBikePhysics : this.mtbBikePhysics).state;
      const d = this.distToAxis(bs, 0.75, 0.15);
      if (d < 1.2 && d < bestD && Math.abs(p.y - bs.position.y) < 1.5) {
        bestD = d;
        out.target = bike === 'roadbike' ? ViceVillageGame.ROAD_BIKE_TARGET : ViceVillageGame.MTB_TARGET;
        out.label = bike === 'roadbike' ? 'F: wsiądź na rower szosowy' : 'F: wsiądź na rower MTB';
      }
    }
    const dBoat = this.distToAxis(this.boatPhysics.state, 2.1, 1.0);
    if (dBoat < 2.6 && dBoat < bestD) {
      bestD = dBoat;
      out.target = ViceVillageGame.BOAT_TARGET;
      out.label = 'F: wsiądź do łodzi';
    }
    return bestD < Infinity ? out : null;
  }

  /** F: get into whatever is in reach, or out of the current vehicle. */
  private interact(): void {
    const elapsed = this.clock.elapsedTime;
    if (this.activeVehicle === 'foot') {
      const found = this.findInteraction();
      if (!found) return;
      const target = found.target;
      if (target.kind === 'car') {
        this.setMode('car');
      } else if (target.kind === 'bike') {
        const { model } = this.bikeParts(target.bike);
        model.setRiderVisible(true);
        model.bodyGroup.rotation.set(0, 0, 0);
        if (this.isDark()) model.setHeadlights(true);
        this.setMode(target.bike);
        this.hud.showToast(this.mobile.isEnabled ? 'Prawy pedał: pedałuj. Błyskawica: sprint. Strzałki góra / dół: balans ciała.' : 'Na rowerze! Shift: sprint, ↓/↑: wheelie i stoppie, H: dzwonek, F: zsiądź', 2600);
      } else {
        this.boatModel.seatAnchor.add(this.pedestrian.root);
        this.pedestrian.root.position.set(0, 0.1 - 0.96, 0);
        this.pedestrian.root.rotation.set(0, 0, 0);
        if (this.isDark()) this.boatModel.setNavLights(true);
        this.setMode('boat');
        this.hud.showToast(this.mobile.isEnabled ? 'Prawy pedał: płyń. Hamulec: zwolnij i cofnij. Strzałki: ster.' : 'Łódź KŻ „Halny”: W gaz, S wsteczny, A/D ster • F przy pomoście: wysiądź', 4200);
      }
      return;
    }

    if (this.activeVehicle === 'car') {
      const cs = this.carPhysics.state;
      if (cs.speedKmh > 12) {
        this.hud.showToast('Zatrzymaj auto, aby wysiąść', 1600);
        return;
      }
      this.stopCar();
      // Out of the driver's door (left), else the other side, else behind / ahead
      const [x, z] = this.findStepOutSpot(cs.position.x, cs.position.z, cs.heading, [
        [-1.65, 0.25],
        [1.65, 0.25],
        [0, 3.3],
        [0, -3.3],
      ]);
      this.walker.reset(x, z, cs.heading, elapsed);
      this.setMode('foot');
      if (this.walker.pose === 'swim') this.waterFx.splash(x, z, elapsed, 1);
    } else if (this.isOnBike()) {
      const bike = this.activeVehicle as BikeMode;
      const { physics } = this.bikeParts(bike);
      const bs = physics.state;
      if (bs.speedKmh > 14) {
        this.hud.showToast('Zwolnij, aby zsiąść z roweru', 1600);
        return;
      }
      // Back in a free rack slot? Snap it in neatly.
      let racked = false;
      for (let i = 0; i < this.bikeSlots.length; i++) {
        const slot = this.bikeSlots[i];
        if (Math.hypot(bs.position.x - slot.x, bs.position.z - slot.z) > 1.2) continue;
        const other = this.bikeParts(bike === 'roadbike' ? 'mtb' : 'roadbike').physics.state.position;
        if (Math.hypot(other.x - slot.x, other.z - slot.z) < 0.5) continue;
        physics.reset(slot.x, slot.z, slot.heading);
        racked = true;
        break;
      }
      if (!racked) physics.reset(bs.position.x, bs.position.z, bs.heading);
      const [x, z] = this.findStepOutSpot(bs.position.x, bs.position.z, bs.heading, [
        [-0.8, 0.1],
        [0.8, 0.1],
        [0, 1.6],
      ]);
      this.placeParkedBike(bike, racked);
      this.walker.reset(x, z, bs.heading, elapsed);
      this.setMode('foot');
    } else if (this.activeVehicle === 'boat') {
      const bs = this.boatPhysics.state;
      if (bs.speedKmh > 10) {
        this.hud.showToast('Zwolnij, aby wysiąść z łodzi', 1600);
        return;
      }
      const landing = this.findBoatLanding();
      this.scene.add(this.pedestrian.root);
      this.pedestrian.root.rotation.set(0, 0, 0);
      if (landing) {
        this.walker.reset(landing[0], landing[1], bs.heading, elapsed);
      } else {
        // No pier or beach in reach: over the side and into the lake
        const [x, z] = this.offsetPose(bs.position.x, bs.position.z, bs.heading, -2.0, 0);
        this.walker.reset(x, z, bs.heading - Math.PI / 2, elapsed); // facing the boat
        this.waterFx.splash(x, z, elapsed, 1.1);
        this.audio.playSplash(1);
        this.hud.showToast('Skok do wody! Podpłyń do łodzi i wciśnij F, aby wrócić.', 3000);
      }
      this.boatExitHint = null;
      this.setMode('foot');
    }
  }

  private stopCar(): void {
    const carState = this.carPhysics.state;
    carState.vx = 0;
    carState.vz = 0;
    carState.forwardSpeed = 0;
    carState.lateralSpeed = 0;
    carState.speedKmh = 0;
    carState.isBraking = false;
    carState.isDrifting = false;
    carState.isReversing = false;
    carState.lateralG = 0;
    carState.accelG = 0;
    carState.gear = 'N';
    // Nobody on the pedals: the rear tyres stop spinning and the body settles on its springs
    // (the car's physics is not stepped while it stands empty, so nothing else would end these)
    this.carPhysics.burnout = 0;
    carState.position.y -= carState.suspensionBounce;
    carState.suspensionBounce = 0;
    this.carModel.root.position.y = carState.position.y;
    this.carModel.bodyGroup.position.y = 0;
  }

  /** Nearest pier deck or dry beach spot within a few metres of the boat's sides, or null. */
  private findBoatLanding(): [number, number] | null {
    const bs = this.boatPhysics.state;
    const t = this.clock.elapsedTime;
    for (const lat of [1.7, 2.3, 3.0, 4.0, 5.5, 7.0]) {
      for (const fwd of [0, -1.4, 1.4]) {
        for (const side of [1, -1]) {
          const [x, z] = this.offsetPose(bs.position.x, bs.position.z, bs.heading, side * lat, fwd);
          if (isOnHalnyPier(x, z) && x > HALNY_PIER.xStart + 1) return [x, THREE.MathUtils.clamp(z, HALNY_PIER.z - HALNY_PIER.halfWidth + 0.5, HALNY_PIER.z + HALNY_PIER.halfWidth - 0.5)];
          this.walker.sampleSurface(x, z, t);
          if (this.walker.sampledPose === 'walk' && signedLakeDistance(x, z) < 0) return [x, z];
        }
      }
    }
    return null;
  }

  /** Snaps teleport destination onto the nearest road, preserving pre-teleport orientation. */
  private resolveTeleportPose(tx: number, tz: number): { x: number; z: number; heading: number } {
    const road = findNearestRoadPoint(tx, tz, this.carPhysics.state.heading);
    return { x: road.x, z: road.z, heading: road.heading };
  }

  /** Launches a 3-phase animated sky-swoop teleport of the Skyline R34 to (tx, tz). */
  private startCarTeleport(tx: number, tz: number): void {
    if (!this.started) return;

    // Ensure the player is in the car (cleanly detaching from bike/boat/foot if needed)
    if (this.activeVehicle === 'boat') {
      const bs = this.boatPhysics.state;
      this.scene.add(this.pedestrian.root);
      this.boatPhysics.reset(bs.position.x, bs.position.z, bs.heading, this.clock.elapsedTime);
      this.setMode('car');
    } else if (this.isOnBike()) {
      const { physics, model } = this.bikeParts(this.activeVehicle as BikeMode);
      const bs = physics.state;
      physics.reset(bs.position.x, bs.position.z, bs.heading);
      model.setRiderVisible(false);
      this.setMode('car');
    } else if (this.activeVehicle !== 'car') {
      this.setMode('car');
    }

    this.stopCar();
    const cs = this.carPhysics.state;
    const pose = this.resolveTeleportPose(tx, tz);
    const destY = getRoadSurfaceHeight(pose.x, pose.z);
    const hopDist = Math.hypot(pose.x - cs.position.x, pose.z - cs.position.z);
    const cruiseAlt = Math.max(cs.position.y, destY) + THREE.MathUtils.clamp(68 + hopDist * 0.035, 72, 135);

    const startLook = new THREE.Vector3(cs.position.x, cs.position.y + 1.0, cs.position.z);
    this.teleportAnim = {
      t: 0,
      duration: 1.65,
      moved: false,
      startCam: this.camera.position.clone(),
      startLook,
      startX: cs.position.x,
      startY: cs.position.y,
      startZ: cs.position.z,
      destX: pose.x,
      destY,
      destZ: pose.z,
      destHeading: pose.heading,
      cruiseAlt,
    };
    this.carModel.setInteriorView(false);
    this.teleportRing.visible = false;
  }

  /** Advances the 3-phase camera swoop, streams destination chunks, and plays the touchdown ring. */
  private updateTeleportAnim(dt: number, elapsed: number): void {
    const anim = this.teleportAnim;
    if (!anim) return;

    anim.t += dt;
    const smooth = (u: number) => {
      const c = THREE.MathUtils.clamp(u, 0, 1);
      return c * c * (3 - 2 * c);
    };

    const t1 = 0.45; // ascent end
    const t2 = 1.08; // glide end
    const t3 = anim.duration; // descent end

    const fwdX = -Math.sin(anim.destHeading);
    const fwdZ = -Math.cos(anim.destHeading);
    const endCamX = anim.destX - fwdX * 8.2;
    const endCamY = anim.destY + 3.5;
    const endCamZ = anim.destZ - fwdZ * 8.2;
    const endLookX = anim.destX + fwdX * 5.0;
    const endLookY = anim.destY + 1.15;
    const endLookZ = anim.destZ + fwdZ * 5.0;

    const hiStartX = anim.startX + Math.sin(this.camHeading) * 20;
    const hiStartZ = anim.startZ + Math.cos(this.camHeading) * 20;
    const hiEndX = anim.destX - fwdX * 22;
    const hiEndZ = anim.destZ - fwdZ * 22;

    if (anim.t < t1) {
      // Phase 1: Ascent into aerial view
      const k = smooth(anim.t / t1);
      this.camera.position.set(
        THREE.MathUtils.lerp(anim.startCam.x, hiStartX, k),
        THREE.MathUtils.lerp(anim.startCam.y, anim.cruiseAlt, k),
        THREE.MathUtils.lerp(anim.startCam.z, hiStartZ, k)
      );
      this.camera.lookAt(
        THREE.MathUtils.lerp(anim.startLook.x, anim.startX, k),
        THREE.MathUtils.lerp(anim.startLook.y, anim.startY, k),
        THREE.MathUtils.lerp(anim.startLook.z, anim.startZ, k)
      );
      this.camFov = THREE.MathUtils.lerp(60, 72, k);
    } else if (anim.t < t2) {
      // Phase 2: Teleport car & glide across the valley
      if (!anim.moved) {
        anim.moved = true;
        this.carPhysics.reset(anim.destX, anim.destZ, anim.destHeading);
        this.audio.resetDriving();
        const cs = this.carPhysics.state;
        this.carModel.root.position.copy(cs.position);
        this.setSlopeAlignedRotation(this.carModel.root, cs.groundNormal, cs.heading);
        this.world.update(elapsed, this.timeOfDayHours, cs.position);
      }
      const k = smooth((anim.t - t1) / (t2 - t1));
      const arc = Math.sin(k * Math.PI) * 18;
      this.camera.position.set(
        THREE.MathUtils.lerp(hiStartX, hiEndX, k),
        anim.cruiseAlt + arc,
        THREE.MathUtils.lerp(hiStartZ, hiEndZ, k)
      );
      this.camera.lookAt(
        THREE.MathUtils.lerp(anim.startX, anim.destX, k),
        THREE.MathUtils.lerp(anim.startY, anim.destY, k),
        THREE.MathUtils.lerp(anim.startZ, anim.destZ, k)
      );
      this.camFov = 72;
    } else {
      // Phase 3: Swoop down behind the Skyline R34 with soft arrival drop & expanding ground ring
      const u = THREE.MathUtils.clamp((anim.t - t2) / (t3 - t2), 0, 1);
      const k = 1 - Math.pow(1 - u, 3); // snappy ease-out descent
      this.camera.position.set(
        THREE.MathUtils.lerp(hiEndX, endCamX, k),
        THREE.MathUtils.lerp(anim.cruiseAlt, endCamY, k),
        THREE.MathUtils.lerp(hiEndZ, endCamZ, k)
      );
      this.camera.lookAt(
        THREE.MathUtils.lerp(anim.destX, endLookX, k),
        THREE.MathUtils.lerp(anim.destY, endLookY, k),
        THREE.MathUtils.lerp(anim.destZ, endLookZ, k)
      );
      this.camFov = THREE.MathUtils.lerp(72, 60, k);

      // Gentle car drop onto its suspension + expanding arrival ring
      const drop = Math.max(0, 1 - u * 1.4);
      this.carModel.bodyGroup.position.y = drop * drop * 0.55;
      this.teleportRing.visible = true;
      this.teleportRing.position.set(anim.destX, anim.destY + 0.14, anim.destZ);
      const ringScale = 0.7 + u * 2.6;
      this.teleportRing.scale.set(ringScale, 1, ringScale);
      this.teleportRingMat.opacity = Math.sin(u * Math.PI) * 0.75;
    }

    if (Math.abs(this.camera.fov - this.camFov) > 0.01) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }

    if (anim.t >= t3) {
      this.carModel.bodyGroup.position.y = 0;
      this.teleportRing.visible = false;
      this.camHeading = anim.destHeading;
      this.teleportAnim = null;
      this.camCollision.reset();
      this.hud.showToast(`Przeskoczono: ${getLocationName(anim.destX, anim.destZ)}`, 2200);
    }
  }

  /** Backspace: send whatever the player is using back home. */
  private resetActive(): void {
    this.keys.clear();
    this.mobile.reset();
    this.camCollision.reset();
    const t = this.clock.elapsedTime;
    if (this.activeVehicle === 'car') {
      this.carPhysics.reset(this.spawnPose.x, this.spawnPose.z, this.spawnPose.heading);
      this.audio.resetDriving();
      this.hud.showToast('Powrót na ul. Beskidzką');
    } else if (this.isOnBike()) {
      const slot = this.bikeSlots[this.activeVehicle === 'roadbike' ? 0 : 1];
      if (slot) this.bikePhysics.reset(slot.x, slot.z, slot.heading);
      this.hud.showToast('Powrót pod remizę OSP');
    } else if (this.activeVehicle === 'boat') {
      this.boatPhysics.reset(this.boatMooring.x, this.boatMooring.z, this.boatMooring.heading, t);
      this.hud.showToast('Powrót do przystani „Halny”');
    } else {
      const cs = this.carPhysics.state;
      const [x, z] = this.findStepOutSpot(cs.position.x, cs.position.z, cs.heading, [
        [-1.65, 0.25],
        [1.65, 0.25],
        [0, 3.3],
      ]);
      this.walker.reset(x, z, cs.heading, t);
      this.hud.showToast('Powrót do auta');
    }
  }

  private getActiveState(): CarState {
    switch (this.activeVehicle) {
      case 'car':
        return this.carPhysics.state;
      case 'foot':
        return this.walker.state;
      case 'boat':
        return this.boatPhysics.state;
      default:
        return this.bikePhysics.state;
    }
  }

  private readInput(dt: number): BikeInput {
    const blocked = !this.started || this.hud.inputBlocked || this.mobile.menuOpen || this.teleportAnim !== null;
    const touch = this.mobile.readInput(dt, blocked);
    if (blocked) {
      return { throttle: 0, brake: 0, steer: 0, handbrake: false, sprint: false };
    }

    // WSAD drives everything. The arrows double as driving keys except on a bike, where
    // up / down shift the rider's weight instead: down leans back (wheelie), up leans
    // over the bars (stoppie).
    const onBike = this.activeVehicle === 'roadbike' || this.activeVehicle === 'mtb';
    const arrows = !onBike;
    const throttle = this.keys.has('KeyW') || (arrows && this.keys.has('ArrowUp')) ? 1 : touch.throttle;
    const brake = this.keys.has('KeyS') || (arrows && this.keys.has('ArrowDown')) ? 1 : touch.brake;
    let steer = touch.steer;
    if (this.keys.has('KeyA') || (arrows && this.keys.has('ArrowLeft'))) steer += 1;
    if (this.keys.has('KeyD') || (arrows && this.keys.has('ArrowRight'))) steer -= 1;
    let pitch = touch.pitch ?? 0;
    if (onBike) {
      if (this.keys.has('ArrowDown')) pitch += 1;
      if (this.keys.has('ArrowUp')) pitch -= 1;
    }
    const handbrake = this.keys.has('Space') || touch.handbrake;
    const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || touch.sprint;

    return { throttle, brake, steer: THREE.MathUtils.clamp(steer, -1, 1), handbrake, sprint, pitch: THREE.MathUtils.clamp(pitch, -1, 1) };
  }

  /**
   * Pours smoke off both rear tyres. The amount follows how hard the car is sliding and eases
   * out over a moment after grip returns, like tyres that are still hot.
   */
  private updateTireSmoke(dt: number, cs: CarState, emitting: boolean): void {
    const slide = THREE.MathUtils.clamp((Math.abs(cs.lateralSpeed) - 2.5) / 7, 0.25, 1);
    // Rubber only smokes on a hard surface: nothing on grass, gravel or in the water
    const onTarmac = emitting && cs.isOnRoad && !cs.inWater;
    const burn = onTarmac ? this.carPhysics.burnout : 0;
    const target = Math.max(onTarmac && cs.isDrifting ? slide : 0, burn > 0.25 ? burn : 0);
    const k = target > this.smokeIntensity ? 9 : 3.2;
    this.smokeIntensity += (target - this.smokeIntensity) * Math.min(1, dt * k);
    const intensity = emitting && this.smokeIntensity > 0.04 ? this.smokeIntensity : 0;
    // Spinning tyres fling the smoke out behind the car
    const fling = 7 * burn;

    const rightX = Math.cos(cs.heading);
    const rightZ = -Math.sin(cs.heading);
    const fwdX = -Math.sin(cs.heading);
    const fwdZ = -Math.cos(cs.heading);
    // On soft ground the tyres dig in and throw mud instead: hard in a slide or a burnout,
    // a light spatter whenever the car is driven hard across the grass
    const speed = Math.hypot(cs.vx, cs.vz);
    let mud = 0;
    if (emitting && !cs.isOnRoad && !cs.inWater) {
      const drive = Math.abs(cs.accelG) > 2.5 && speed > 1.5 ? 0.35 : speed > 8 ? 0.15 : 0;
      mud = Math.max(cs.isDrifting ? slide : 0, this.carPhysics.burnout, drive);
    }
    // Thrown against the way the tyre scrubs: straight back in a burnout, out of the slide otherwise
    let mudX = -fwdX;
    let mudZ = -fwdZ;
    if (speed > 3 && this.carPhysics.burnout < 0.3) {
      mudX = -fwdX * 0.5 - (cs.vx / speed) * 0.5;
      mudZ = -fwdZ * 0.5 - (cs.vz / speed) * 0.5;
      const l = Math.hypot(mudX, mudZ) || 1;
      mudX /= l;
      mudZ /= l;
    }

    for (const side of [-0.82, 0.82]) {
      if (mud > 0) {
        this.mudSpray.emit(
          cs.position.x + rightX * side - fwdX * 1.32,
          cs.position.y,
          cs.position.z + rightZ * side - fwdZ * 1.32,
          mudX,
          mudZ,
          cs.vx,
          cs.vz,
          mud,
          dt
        );
      }
      this.tireSmoke.emitFromTire(
        side < 0 ? 'rl' : 'rr',
        cs.position.x + rightX * side - fwdX * 1.32,
        cs.position.y,
        cs.position.z + rightZ * side - fwdZ * 1.32,
        cs.vx - fwdX * fling,
        cs.vz - fwdZ * fling,
        intensity,
        false,
        dt
      );
    }
  }

  private placeDriftSkidMarks(pos: THREE.Vector3, heading: number): void {
    const moved = Math.hypot(pos.x - this.lastSkidPos.x, pos.z - this.lastSkidPos.y);
    if (moved < 0.45) return;
    this.lastSkidPos.set(pos.x, pos.z);

    const rightX = Math.cos(heading);
    const rightZ = -Math.sin(heading);
    const fwdX = -Math.sin(heading);
    const fwdZ = -Math.cos(heading);

    for (const side of [-0.82, 0.82]) {
      let decal: THREE.Mesh;
      if (this.skidMarks.length < this.maxSkidMarks) {
        decal = new THREE.Mesh(this.skidMarkGeo, this.skidMarkMat);
        this.scene.add(decal);
        this.skidMarks.push(decal);
      } else {
        decal = this.skidMarks[this.skidMarkIndex];
      }
      this.skidMarkIndex = (this.skidMarkIndex + 1) % this.maxSkidMarks;

      const dx = pos.x + rightX * side - fwdX * 1.32;
      const dz = pos.z + rightZ * side - fwdZ * 1.32;
      // On a kostka pavement the mark lies on the pavers, not on the terrain under them
      const surfaceY = Math.max(
        getRoadSurfaceHeight(dx, dz),
        getTerrainHeight(dx, dz) + getRaisedSurfaceLift(dx, dz)
      );
      decal.position.set(dx, surfaceY + 0.025, dz);
      const n = getTerrainNormal(dx, dz);
      this.setSlopeAlignedRotation(decal, this.slopeNormal.set(n.nx, n.ny, n.nz), heading);
    }
  }

  /** Yaw `heading` about the vertical, then lean so the object's up axis matches `normal`. */
  private setSlopeAlignedRotation(obj: THREE.Object3D, normal: THREE.Vector3, heading: number): void {
    this.tiltQuat.setFromUnitVectors(this.worldUp, normal);
    this.yawQuat.setFromAxisAngle(this.worldUp, heading);
    obj.quaternion.copy(this.tiltQuat).multiply(this.yawQuat);
  }

  /**
   * Subtle sense of speed at no rendering cost: the lens opens slightly as you accelerate and
   * the horizon tips a touch in corners. No continuous shake, so the view stays steady for
   * driving; only a hard impact gives one short, small jolt.
   */
  private applyCameraFeel(dt: number, elapsed: number): void {
    if (!this.started) return;
    const s = this.getActiveState();
    const speed = Math.abs(s.speedKmh);

    // Lens: 60° exterior (68° in cockpit so steering wheel, hands, MFD & road frame cleanly)
    const baseFov = this.activeVehicle === 'car' && this.effectiveCameraMode() === 'interior' ? 68 : 60;
    const targetFov = baseFov + 7 * THREE.MathUtils.smoothstep(speed, 50, 150);
    this.camFov += (targetFov - this.camFov) * Math.min(1, dt * 2);
    if (Math.abs(this.camera.fov - this.camFov) > 0.01) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }

    // Barely perceptible lean into the corner (max ~1°)
    const targetRoll = THREE.MathUtils.clamp((s.lateralG ?? 0) * 0.0015, -0.018, 0.018);
    this.camRoll += (targetRoll - this.camRoll) * Math.min(1, dt * 2.5);
    this.camera.rotateZ(this.camRoll);

    // One short jolt on a hard hit
    this.camKick = Math.max(0, this.camKick - dt * 5);
    if (this.camKick > 0.01) {
      this.camera.position.y += Math.sin(elapsed * 46) * this.camKick * 0.045;
    }
  }

  private updateCamera(dt: number, elapsed: number, colliders: ColliderBox[]): void {
    const s = this.getActiveState();
    const isBike = this.isOnBike();
    const camMode = this.effectiveCameraMode();

    if (!this.started) {
      this.camCollision.reset();
      this.carModel.setInteriorView(false);
      // Gentle showcase orbit around the Nissan Skyline GT-R R34 on ul. Beskidzka
      const angle = elapsed * 0.35;
      this.camera.position.set(
        s.position.x + Math.sin(angle) * 7.8,
        s.position.y + 3.1,
        s.position.z + Math.cos(angle) * 7.8
      );
      this.camera.lookAt(s.position.x, s.position.y + 0.9, s.position.z);
      this.camHeading = s.heading;
      return;
    }

    // Target car-local camera offsets so every camera switch flows smoothly along the car's
    // own axis (higher/lower & closer/further) with zero world-space velocity lag.
    let tBack: number;
    let tHeight: number;
    let tRight = 0;
    let tLookAhead: number;
    let tLookY: number;
    let tLookRight = 0;

    if (this.activeVehicle === 'foot') {
      // Over-the-shoulder follow, pulled back a little when running and higher when swimming
      const swim = this.walker.pose === 'swim';
      const close = camMode === 'close';
      tBack = (close ? 2.7 : 4.3) + (close ? 0 : Math.min(1.2, s.speedKmh * 0.06)) + (swim ? 0.6 : 0);
      tHeight = (close ? 1.9 : 2.25) + (swim ? 0.8 : 0);
      tLookAhead = close ? 2.2 : 3.0;
      tLookY = swim ? 1.35 : 1.45;
    } else if (this.activeVehicle === 'boat') {
      if (camMode === 'hood') {
        // At the helm, behind the windscreen
        tBack = -0.2;
        tHeight = 1.85;
        tRight = 0.45;
        tLookAhead = 24;
        tLookY = 1.0;
        tLookRight = 0.45;
      } else if (camMode === 'close') {
        tBack = 6.4;
        tHeight = 2.6;
        tLookAhead = 5;
        tLookY = 1.2;
      } else {
        tBack = 9.4 + (s.speedKmh / 60) * 2.6;
        tHeight = 3.5;
        tLookAhead = 6;
        tLookY = 1.3;
      }
    } else if (!isBike && camMode === 'interior') {
      const eye = this.carModel.interiorEyeLocal;
      const look = this.carModel.interiorLookLocal;
      tBack = eye.z;
      tHeight = eye.y;
      tRight = eye.x + this.carModel.getInteriorHeadLean();
      tLookAhead = -look.z;
      tLookY = look.y;
      tLookRight = look.x + this.carModel.getInteriorHeadLook();
    } else if (camMode === 'hood') {
      tBack = isBike ? -0.25 : -0.95;
      tHeight = isBike ? 1.56 : 1.12;
      tLookAhead = 22;
      tLookY = isBike ? 1.35 : 1.02;
    } else if (camMode === 'close') {
      tBack = isBike ? 3.2 : 5.6;
      tHeight = isBike ? 1.65 : 2.35;
      tLookAhead = isBike ? 3.5 : 5.0;
      tLookY = 1.15;
    } else {
      tBack = isBike
        ? 4.6 + (s.speedKmh / 48) * 1.15
        : 8.2 + (s.speedKmh / 160) * 2.2;
      tHeight = isBike ? 2.2 : 3.5;
      tLookAhead = isBike ? 3.5 : 5.2;
      tLookY = 1.15;
    }

    // Smooth frame-rate-independent glide between camera modes in car-local space
    const alpha = 1 - Math.exp(-dt * 9.5);
    this.camBack = THREE.MathUtils.lerp(this.camBack, tBack, alpha);
    this.camHeight = THREE.MathUtils.lerp(this.camHeight, tHeight, alpha);
    this.camRight = THREE.MathUtils.lerp(this.camRight, tRight, alpha);
    this.camLookAhead = THREE.MathUtils.lerp(this.camLookAhead, tLookAhead, alpha);
    this.camLookY = THREE.MathUtils.lerp(this.camLookY, tLookY, alpha);
    this.camLookRight = THREE.MathUtils.lerp(this.camLookRight, tLookRight, alpha);

    // Show cockpit interior whenever in interior mode (or gliding through the cabin)
    const inCarInterior = this.activeVehicle === 'car' && camMode === 'interior';
    this.carModel.setInteriorView(inCarInterior);
    this.hud.setSpeedPanelHidden(inCarInterior);

    // Shortest-angle heading follow: tightly locked to car axis in hood/interior,
    // smoothly trailing in chase/close so cornering & drifting feel natural.
    let dHeading = s.heading - this.camHeading;
    while (dHeading > Math.PI) dHeading -= Math.PI * 2;
    while (dHeading < -Math.PI) dHeading += Math.PI * 2;
    const isCloseOrInterior = camMode === 'hood' || camMode === 'interior' || this.camBack < 1.2;
    const followRate = this.activeVehicle === 'foot' ? 5 : this.activeVehicle === 'boat' ? 4 : isBike ? 9 : 7.5;
    const headingRate = isCloseOrInterior ? 1 : 1 - Math.exp(-dt * followRate);
    this.camHeading += dHeading * headingRate;

    // Once settled inside the cockpit, bind directly to bodyGroup so suspension pitch/roll
    // stays pixel-locked with the dashboard and steering wheel.
    if (
      inCarInterior &&
      Math.abs(this.camBack - tBack) < 0.04 &&
      Math.abs(this.camHeight - tHeight) < 0.03
    ) {
      this.carModel.getInteriorCameraPose(this.interiorCamPos, this.interiorCamLook);
      this.camera.position.copy(this.interiorCamPos);
      this.camera.lookAt(this.interiorCamLook);
      this.camCollision.reset();
      return;
    }
    const fwdX = -Math.sin(this.camHeading);
    const fwdZ = -Math.cos(this.camHeading);
    const rightX = Math.cos(this.camHeading);
    const rightZ = -Math.sin(this.camHeading);
    // Rise per metre travelled forward on the current slope
    const fwdSlope = -(s.groundNormal.x * fwdX + s.groundNormal.z * fwdZ) / s.groundNormal.y;

    const camX = s.position.x - fwdX * this.camBack + rightX * this.camRight;
    const camZ = s.position.z - fwdZ * this.camBack + rightZ * this.camRight;
    let camY = s.position.y + this.camHeight + (this.camBack < 0 ? fwdSlope * -this.camBack : 0);

    // Never let exterior chase cameras dip into a hillside behind the vehicle
    if (this.camBack > 1.5) {
      // (and never under the water of whichever lake is there; none in the Soła valley below the dam)
      camY = Math.max(camY, getTerrainHeight(camX, camZ) + 1.2, getWaterFloorY(camX, camZ, 0.35) + 0.6);
    }

    let finalX = camX;
    let finalZ = camZ;
    let finalY = camY;
    if (camMode === 'chase' || camMode === 'close') {
      // Float around buildings instead of peeking through their walls
      const cleared = this.camCollision.apply(
        dt,
        s.position.x,
        s.position.y + 0.9,
        s.position.z,
        camX,
        camY,
        camZ,
        colliders
      );
      if (cleared) {
        finalX = cleared.x;
        finalZ = cleared.z;
        // The pulled-in spot must clear the ground and the lake just like the free one
        finalY = Math.max(
          cleared.y,
          getTerrainHeight(finalX, finalZ) + 1.2,
          getWaterFloorY(finalX, finalZ, 0.35) + 0.6
        );
      }
    } else {
      // hood & interior sit inside the vehicle; buildings never block them from here
      this.camCollision.reset();
    }

    this.camera.position.set(finalX, finalY, finalZ);
    this.camera.lookAt(
      s.position.x + fwdX * this.camLookAhead + rightX * this.camLookRight,
      s.position.y + this.camLookY + fwdSlope * this.camLookAhead,
      s.position.z + fwdZ * this.camLookAhead + rightZ * this.camLookRight
    );
  }

  private readonly idleInput: BikeInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, sprint: false };

  /** Walking, wading and swimming: physics, character animation and water effects. */
  private updateOnFoot(dt: number, input: BikeInput, colliders: ColliderBox[], t: number): void {
    // The parked car and the boat are solid oriented boxes for someone walking or swimming around them
    const cs = this.carPhysics.state;
    const bs = this.boatPhysics.state;
    const carBox = this.walkerBoxes[0];
    carBox.x = cs.position.x;
    carBox.z = cs.position.z;
    carBox.fwdX = -Math.sin(cs.heading);
    carBox.fwdZ = -Math.cos(cs.heading);

    const boatBox = this.walkerBoxes[1];
    boatBox.x = bs.position.x;
    boatBox.z = bs.position.z;
    boatBox.fwdX = -Math.sin(bs.heading);
    boatBox.fwdZ = -Math.cos(bs.heading);
    // Up on the pier deck the hull is below your feet: it must not push you off the edge
    const wp = this.walker.state.position;
    if (isOnHalnyPier(wp.x, wp.z) && wp.y > bs.position.y + 0.4) {
      boatBox.x = 1e6;
    }

    const c = this.walkerCircles;
    c.length = 0;
    for (const o of this.lakeLife.getCircles()) c.push(o);
    // Moored sailboats are as solid for a swimmer as for the boat (from the pier deck above
    // them they are out of reach, like the runabout's hull)
    if (this.walker.pose !== 'walk') {
      for (const o of this.mooredBoatCircles) c.push(o);
    }

    const w = this.walker;
    w.update(dt, input, colliders, c, t, this.walkerBoxes);
    const ws = w.state;
    this.pedestrian.root.position.copy(ws.position);
    this.pedestrian.root.rotation.y = ws.heading;
    this.pedestrian.update(dt, { speed: w.moveSpeed, turnRate: w.turnRate, pose: w.pose, running: w.isRunning });

    const fx = -Math.sin(ws.heading);
    const fz = -Math.cos(ws.heading);
    if (w.enteredWater) {
      this.waterFx.splash(ws.position.x + fx * 0.6, ws.position.z + fz * 0.6, t, 1.2);
      this.audio.playSplash(0.9);
      const lake = isBelowDam(ws.position.x, ws.position.z) ? 'Jeziorze Międzybrodzkim' : 'Jeziorze Żywieckim';
      this.hud.showToast(this.mobile.isEnabled ? `Pływasz w ${lake}! Przytrzymaj błyskawicę, żeby przyspieszyć.` : `Pływasz w ${lake}! Shift: szybciej`, 2400);
    }
    this.swimFxTimer -= dt;
    if (this.swimFxTimer <= 0) {
      const moving = Math.abs(w.moveSpeed) > 0.3;
      if (w.pose === 'swim') {
        if (moving) {
          // A hand entering the water every stroke, and a trail of broken water behind
          this.swimFxTimer = 0.42;
          const side = Math.random() < 0.5 ? -1 : 1;
          const hx = ws.position.x + fx * 0.9 + Math.cos(ws.heading) * side * 0.3;
          const hz = ws.position.z + fz * 0.9 - Math.sin(ws.heading) * side * 0.3;
          this.waterFx.splash(hx, hz, t, 0.22);
          this.waterFx.emitFoam(ws.position.x - fx * 0.8, ws.position.z - fz * 0.8, ws.heading, 0.7, 1.3, 0, 0, 0.6, 2.5, 0.5);
          if (Math.random() < 0.5) this.audio.playSplash(0.12);
        } else {
          this.swimFxTimer = 0.9;
          this.waterFx.emitFoam(ws.position.x, ws.position.z, Math.random() * 3, 0.9, 0.9, 0, 0, 0.8, 2.2, 0.35);
        }
      } else if (w.pose === 'wade' && moving) {
        this.swimFxTimer = 0.3;
        this.waterFx.emitFoam(ws.position.x, ws.position.z, ws.heading, 0.6, 0.8, 0, 0, 1.0, 1.8, 0.45);
        this.waterFx.emitSpray(ws.position.x + fx * 0.3, getWaterFloorY(ws.position.x, ws.position.z, 0.35), ws.position.z + fz * 0.3, fx * 0.8, 1.2, fz * 0.8, 0.6, 0.4);
      }
    }
  }

  /** While aboard and nearly stopped: is there a pier or beach to step onto? (checked 4x/s) */
  private updateBoatExitHint(dt: number): void {
    this.boatExitCheck -= dt;
    if (this.boatExitCheck > 0) return;
    this.boatExitCheck = 0.25;
    if (this.boatPhysics.state.speedKmh > 10) {
      this.boatExitHint = null;
      return;
    }
    const landing = this.findBoatLanding();
    if (!landing) {
      this.boatExitHint = this.boatPhysics.state.speedKmh < 3 ? 'F: skocz do wody' : null;
    } else {
      this.boatExitHint = isOnHalnyPier(landing[0], landing[1]) ? 'F: wysiądź na pomost' : 'F: wysiądź na brzeg';
    }
  }

  /**
   * The frame loop. One frame that throws is logged and the next one is tried (a single bad
   * frame often leaves the game playable); three in a row mean the game cannot go on, and
   * the player gets the crash dialog instead of a frozen picture.
   */
  private animate = (): void => {
    if (hasCrashed()) return;
    requestAnimationFrame(this.animate);
    try {
      this.frame();
      this.failedFrames = 0;
    } catch (error) {
      if (++this.failedFrames >= 3) reportCrash('frame', error);
      else console.error(error);
    }
  };

  /** What the crash dialog needs from the game (see src/crash/CrashDialog.ts). */
  private installCrashHandler(): void {
    installCrashHandler(this.renderer.domElement, {
      // Draw once more and read the canvas in the same task, before the buffer is cleared
      captureFrame: () => {
        this.mood.render();
        return this.renderer.domElement.toDataURL('image/jpeg', 0.85);
      },
      describe: () => {
        const s = this.getActiveState();
        const hours = Math.floor(this.timeOfDayHours);
        const mins = Math.floor((this.timeOfDayHours - hours) * 60);
        return [
          `${this.activeVehicle} • ${getLocationName(s.position.x, s.position.z)} • ${Math.round(s.speedKmh)} km/h`,
          `x ${s.position.x.toFixed(1)}  y ${s.position.y.toFixed(1)}  z ${s.position.z.toFixed(1)} • ${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')} • ${this.weather.state}`,
          `${QUALITY.name} @${this.renderer.getPixelRatio()}x • ${window.innerWidth}×${window.innerHeight}`,
        ];
      },
      onCrash: () => {
        this.keys.clear();
        this.mobile.reset();
        this.audio.silence();
      },
    });
  }

  private frame(): void {
    this.debug?.onFrameStart?.();

    // Hold the frame rate on phones: fewer pixels when frames run long, more when there is room
    const frameAt = performance.now();
    const nextRatio = this.governor.sample(
      frameAt - this.lastFrameAt,
      this.started && !this.world.isStreaming && document.visibilityState === 'visible'
    );
    this.lastFrameAt = frameAt;
    if (nextRatio !== null) {
      this.renderer.setPixelRatio(nextRatio);
      this.mood.setSize(window.innerWidth, window.innerHeight, nextRatio);
    }

    const dt = Math.min(0.05, this.clock.getDelta());
    const elapsed = this.clock.elapsedTime;

    // Gentle real-time day/night progression (~1 game hour per 25 seconds)
    this.timeOfDayHours = (this.timeOfDayHours + dt * 0.04) % 24;
    if (this.debug && this.debug.time !== null) this.timeOfDayHours = this.debug.time;

    // Light sensor: headlights come on by themselves whenever it is actually dark (dusk to
    // dawn, measured by the sun's height like the sky and street lamps are) and go off again
    // in daylight. Rain, storms and thick fog count as dark too. L still overrides by hand
    // until the next change between dark and light.
    const isNight = this.isDark();
    if (isNight !== this.autoLightsDark) {
      this.autoLightsDark = isNight;
      this.carModel.setHeadlights(isNight);
      this.roadBikeModel.setHeadlights(isNight);
      this.mtbBikeModel.setHeadlights(isNight);
      this.boatModel.setNavLights(isNight);
    }

    // Update AI village traffic & overhead sky layer
    // Vehicles the player is not in still block the lane for traffic
    // (TrafficSystem only reads the list during the call, so one reused array is enough)
    const parked = this.parkedScratch;
    parked.length = 0;
    if (this.activeVehicle !== 'car') parked.push(this.carPhysics.state.position);
    if (this.activeVehicle !== 'roadbike') parked.push(this.roadBikePhysics.state.position);
    if (this.activeVehicle !== 'mtb') parked.push(this.mtbBikePhysics.state.position);
    this.crossing.update(dt);
    const trainSound = this.crossing.getTrainSound();
    if (trainSound) {
      const { gain, pan } = this.soundAt(trainSound.x, trainSound.z, 38);
      this.audio.setTrainRumble(gain, pan);
    } else {
      this.audio.setTrainRumble(0, 0);
    }
    this.traffic.update(
      dt, this.getActiveState().position, isNight, parked, this.crossing.getTrafficGates(),
      // Detail by distance from the eye (last frame's camera); nothing is drawn past the fog
      this.camera.position, (this.scene.fog instanceof THREE.Fog ? this.scene.fog.far : 620) + 25
    );
    // Aircraft lights follow the sun only: a searchlight in daytime rain would look wrong
    const sunDown = Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2) < 0.15;
    this.skyTraffic.update(dt, elapsed, sunDown);

    const input = this.readInput(dt);
    const activePos = this.getActiveState().position;
    if (this.introCinema) {
      const lc = LEVEL_CROSSINGS[0];
      if (lc) {
        const fwdX = -Math.sin(this.spawnPose.heading);
        const fwdZ = -Math.cos(this.spawnPose.heading);
        const past = (activePos.x - lc.x) * fwdX + (activePos.z - lc.z) * fwdZ;
        if (past > 6) this.endIntro(true);
      }
    }

    // Refilled in place each frame: the movers only read it during their update() calls.
    const allColliders = this.allCollidersScratch;
    allColliders.length = 0;
    this.world.getActiveColliders(activePos.x, activePos.z, allColliders);
    for (const c of this.traffic.getDynamicColliders()) allColliders.push(c);
    for (const c of this.crossing.getColliders()) allColliders.push(c);
    if (this.isOnBike()) {
      // The parked car is as solid for a bike as it is for someone on foot: three boxes along
      // its length (the same approximation the traffic cars use)
      const pc = this.carPhysics.state;
      const cfx = -Math.sin(pc.heading);
      const cfz = -Math.cos(pc.heading);
      const partHalf = 2.17 / this.parkedCarBoxes.length;
      const extX = 0.92 * Math.abs(cfz) + partHalf * Math.abs(cfx);
      const extZ = 0.92 * Math.abs(cfx) + partHalf * Math.abs(cfz);
      for (let k = 0; k < this.parkedCarBoxes.length; k++) {
        const along = (2 * k + 1 - this.parkedCarBoxes.length) * partHalf;
        const box = this.parkedCarBoxes[k];
        box.minX = pc.position.x + cfx * along - extX;
        box.maxX = pc.position.x + cfx * along + extX;
        box.minZ = pc.position.z + cfz * along - extZ;
        box.maxZ = pc.position.z + cfz * along + extZ;
        allColliders.push(box);
      }
    }

    let impact = 0;
    if (this.activeVehicle === 'car') {
      this.carPhysics.surfaceGrip = this.weather.gripFactor;
      impact = this.carPhysics.update(dt, input, allColliders, this.world.speedBumps);

      const cs = this.carPhysics.state;
      this.carModel.root.position.copy(cs.position);
      this.setSlopeAlignedRotation(this.carModel.root, cs.groundNormal, cs.heading);
      this.carModel.bodyGroup.position.y = cs.suspensionBounce * 0.35;
      this.carModel.updateVisuals(
        dt,
        cs.forwardSpeed,
        cs.steerAngle,
        cs.isBraking,
        cs.isReversing,
        cs.lateralG,
        cs.accelG,
        this.carPhysics.burnout,
        cs.rpm ?? 950
      );

      // Drift tyre smoke & persistent asphalt skid marks (car)
      this.updateTireSmoke(dt, cs, true);
      if (cs.isDrifting && cs.isOnRoad) {
        this.placeDriftSkidMarks(cs.position, cs.heading);
      }
    } else if (this.activeVehicle === 'foot') {
      this.updateOnFoot(dt, input, allColliders, elapsed);
    } else if (this.activeVehicle === 'boat') {
      // Engine handled with the idle boat below
    } else {
      this.bikePhysics.surfaceGrip = this.weather.gripFactor;
      impact = this.bikePhysics.update(dt, input, allColliders, this.world.speedBumps);

      const bs = this.bikePhysics.state;
      const bikeModel = this.getActiveBikeModel();
      bikeModel.root.position.copy(bs.position);
      this.setSlopeAlignedRotation(bikeModel.root, bs.groundNormal, bs.heading);
      bikeModel.bodyGroup.position.y = bs.suspensionBounce * 0.28;
      bikeModel.updateVisuals(
        dt,
        bs.forwardSpeed,
        bs.steerAngle,
        bs.isBraking,
        this.bikePhysics.leanAngle,
        this.bikePhysics.frontCompression,
        this.bikePhysics.rearCompression,
        this.bikePhysics.isSprinting,
        this.bikePhysics.pitchAngle
      );
    }

    // The boat always floats: driven, drifting after you jump off, or rocking at its mooring
    this.boatObstacles.length = 0;
    for (const c of this.mooredBoatCircles) this.boatObstacles.push(c);
    for (const c of this.lakeLife.getCircles()) this.boatObstacles.push(c);
    if (this.carPhysics.state.inWater) {
      // A car floating in the lake is in the boat's way like any other hull
      const pc = this.carPhysics.state;
      for (let k = 0; k < this.floatingCarCircles.length; k++) {
        const along = k === 0 ? 1.25 : -1.25;
        const circle = this.floatingCarCircles[k];
        circle.x = pc.position.x - Math.sin(pc.heading) * along;
        circle.z = pc.position.z - Math.cos(pc.heading) * along;
        this.boatObstacles.push(circle);
      }
    }
    const boatInput = this.activeVehicle === 'boat' ? input : this.idleInput;
    const boatImpact = this.boatPhysics.update(dt, boatInput, this.boatObstacles, elapsed);
    if (this.activeVehicle === 'boat') {
      impact = boatImpact;
      this.pedestrian.update(dt, {
        speed: this.boatPhysics.state.forwardSpeed,
        turnRate: 0,
        pose: 'sit',
        running: false,
      });
      this.updateBoatExitHint(dt);
    }
    this.boatModel.update(dt, this.boatPhysics, this.waterFx, elapsed, this.activeVehicle === 'boat');
    if (this.boatPhysics.slam > 0.2 && this.activeVehicle === 'boat') this.audio.playSplash(0.5 + this.boatPhysics.slam * 0.5);

    // A parked car sits still (it settles its body roll and lights)
    if (this.activeVehicle !== 'car') {
      const cs = this.carPhysics.state;
      this.carModel.updateVisuals(dt, 0, cs.steerAngle, false, false, 0, 0);
    }

    const s = this.getActiveState();

    // Splash when a car or bike plunges into the lake
    if ((this.activeVehicle === 'car' || this.isOnBike()) && s.inWater && !this.wasInWater) {
      this.waterFx.splash(s.position.x, s.position.z, elapsed, 1.6);
      this.audio.playSplash(1);
    }
    this.wasInWater = (this.activeVehicle === 'car' || this.isOnBike()) && s.inWater;

    if (impact > 0.05) {
      if (impact > 0.3) this.camKick = Math.max(this.camKick, Math.min(1, impact));
      this.audio.playCrash(impact);
    }

    // Water warning toast
    this.waterWarnCooldown = Math.max(0, this.waterWarnCooldown - dt);
    if (s.inWater && (this.activeVehicle === 'car' || this.isOnBike()) && this.waterWarnCooldown <= 0) {
      const lake = isBelowDam(s.position.x, s.position.z) ? 'Jeziorze Międzybrodzkim' : 'Jeziorze Żywieckim';
      this.hud.showToast(
        `${this.activeVehicle === 'car' ? 'Auto' : 'Rower'} w ${lake}! F: wysiądź i płyń, Backspace: powrót na drogę.`
      );
      this.waterWarnCooldown = 4.0;
    }

    // Interaction hint
    const interactionPrompt = this.activeVehicle === 'foot' ? this.findInteraction()?.label ?? null
      : this.activeVehicle === 'boat' ? this.boatExitHint : null;
    // Touch: the button to get out appears once the vehicle has come to rest and goes again
    // when it moves off (two limits, so it does not flicker while creeping)
    const moverSpeed = Math.abs(this.getActiveState().speedKmh);
    this.exitOffered = this.activeVehicle !== 'foot' && moverSpeed < (this.exitOffered ? 6 : 2.5);
    this.mobile.updateContext(this.activeVehicle === 'foot' && this.walker.pose === 'swim', interactionPrompt, this.exitOffered);
    this.hud.setPrompt(interactionPrompt);

    this.lakeLife.update(dt, elapsed, this.waterFx, this.camera.position);
    this.waterFx.setLight(0.25 + 0.75 * THREE.MathUtils.clamp((Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2) + 0.12) / 0.55, 0, 1));
    this.waterFx.update(dt, elapsed);

    if (this.activeVehicle !== 'car') this.updateTireSmoke(dt, this.carPhysics.state, false);
    const sunY = Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2);
    this.mudSpray.update(dt);
    this.tireSmoke.update(
      dt,
      this.camera,
      this.renderer.domElement.height,
      0.45 + 0.55 * THREE.MathUtils.smoothstep(sunY, -0.1, 0.3)
    );

    // World & audio & HUD updates
    this.world.update(elapsed, this.timeOfDayHours, s.position);
    this.weather.update(dt, elapsed, this.camera, this.timeOfDayHours);
    this.envIbl.update(
      this.timeOfDayHours,
      this.weather.cloudCover,
      this.weather.rainIntensity,
      this.weather.lightningFlash
    );
    const fogColor =
      this.scene.fog instanceof THREE.Fog
        ? this.scene.fog.color
        : this.scene.background instanceof THREE.Color
          ? this.scene.background
          : new THREE.Color(0xcfd6dc);
    // Veil the Beskidy backdrop by the scene fog's real reach, not by the raw weather values:
    // the rings ignore scene fog, so they must be gone before the town horizon is. Fog reaching
    // 560 m or more leaves them clear; by 300 m they are fully veiled.
    const fogReach = this.scene.fog instanceof THREE.Fog ? this.scene.fog.far : 620;
    const skylineFogCover = THREE.MathUtils.clamp((560 - fogReach) / 260, 0, 1);
    this.world.applyWeatherFog(skylineFogCover, fogColor);
    if (this.started) {
      // Tyres only screech on a hard surface (same condition as the tyre smoke): a slide or a
      // burnout on grass throws mud without the squeal, and in water there is no sound at all
      const onTarmac = s.isOnRoad && !s.inWater;
      // Gradual tyre scrub for actual lateral slip, never a full-volume on/off
      // squeal. A decaying burnout value alone must not squeal after driving away.
      const slideSqueal = s.isDrifting ? THREE.MathUtils.clamp((Math.abs(s.lateralSpeed) - 3.2) / 8, 0, 1) : 0;
      const burnoutSqueal = this.activeVehicle === 'car' && input.throttle > 0 && input.brake > 0
        ? THREE.MathUtils.clamp((this.carPhysics.burnout - 0.3) / 0.7, 0, 1) : 0;
      this.audio.updateDriving(s.speedKmh, this.activeVehicle === 'foot' ? 0 : input.throttle,
        onTarmac ? Math.max(slideSqueal, burnoutSqueal) : 0,
        s.rpm,
        this.activeVehicle === 'car' ? {
          rpm: s.rpm ?? 950,
          // Reverse is driven by the brake key, which becomes the accelerator below zero.
          throttle: s.isReversing ? input.brake : input.throttle,
          reversing: s.isReversing,
          shifting: s.isShifting ?? false,
          inWater: s.inWater,
          interior: this.effectiveCameraMode() === 'interior',
          speedKmh: s.speedKmh,
          onRoad: s.isOnRoad,
          gear: s.gear,
        } : undefined
      );
      this.audio.setRainIntensity(this.weather.rainIntensity);
      const activeLightsOn =
        this.activeVehicle === 'car'
          ? this.carModel.areHeadlightsOn()
          : this.activeVehicle === 'boat'
            ? this.boatModel.areNavLightsOn()
            : this.isOnBike()
              ? this.getActiveBikeModel().areHeadlightsOn()
              : false;
      this.hud.update(
        s,
        this.timeOfDayHours,
        activeLightsOn
      );
    }

    if (this.teleportAnim) {
      this.updateTeleportAnim(dt, elapsed);
    } else {
      this.updateCamera(dt, elapsed, allColliders);
      this.applyCameraFeel(dt, elapsed);
    }
    const debugCam = this.debug?.camera;
    if (debugCam) {
      this.camera.position.set(debugCam.pos[0], debugCam.pos[1], debugCam.pos[2]);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(debugCam.look[0], debugCam.look[1], debugCam.look[2]);
      if (debugCam.fov !== null && this.camera.fov !== debugCam.fov) {
        this.camera.fov = debugCam.fov;
        this.camera.updateProjectionMatrix();
      }
    }
    this.camera.updateMatrixWorld();
    this.vegetation.update(dt, elapsed, this.camera, this.weather.wind);
    // Portrait thumbs occupy the lower part of the screen. Lift the chase view
    // above them, while hood/interior and cinematic cameras keep their framing.
    const viewWidth = window.innerWidth, viewHeight = window.innerHeight;
    const cameraMode = this.effectiveCameraMode();
    const viewOffset = this.mobile.isEnabled && viewHeight > viewWidth && !this.introCinema && !this.teleportAnim
      && (cameraMode === 'chase' || cameraMode === 'close')
      ? Math.round(viewHeight * (viewHeight < 700 ? .14 : .06)) : 0;
    const currentView = this.camera.view;
    if (viewOffset > 0) {
      if (!currentView?.enabled || currentView.offsetY !== viewOffset || currentView.fullWidth !== viewWidth || currentView.fullHeight !== viewHeight) {
        this.camera.setViewOffset(viewWidth, viewHeight, 0, viewOffset, viewWidth, viewHeight);
      }
    } else if (currentView?.enabled) this.camera.clearViewOffset();
    this.mood.update(dt, elapsed, this.timeOfDayHours, this.weather);
    this.carModel.renderMirrors(this.renderer, this.scene);
    this.mood.render();
    this.debug?.onFrame?.();
  }
}

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Boot sequence: paint the loading screen, build the world, wait for every asset
 * registered with THREE's shared loading manager (car + traffic models, Draco decoder,
 * terrain textures, vegetation landcover), let a few frames render so shaders are
 * compiled, and only then offer the start button.
 */
async function boot(): Promise<void> {
  const screenEl = document.getElementById('loading-screen')!;
  const fillEl = document.getElementById('loading-fill')!;
  const pctEl = document.getElementById('loading-pct')!;
  const statusEl = document.getElementById('loading-status')!;
  const progressEl = document.getElementById('loading-progress')!;

  let shown = 0;
  const setProgress = (fraction: number, status?: string): void => {
    shown = Math.max(shown, Math.min(1, fraction)); // never run backwards as new items register
    const pct = Math.round(shown * 100);
    fillEl.style.width = `${pct}%`;
    pctEl.textContent = `${pct}%`;
    progressEl.setAttribute('aria-valuenow', String(pct));
    if (status && statusEl.textContent !== status) statusEl.textContent = status;
  };

  const manager = THREE.DefaultLoadingManager;
  const assetsLoaded = new Promise<void>((resolve) => {
    manager.onLoad = () => resolve();
  });
  manager.onProgress = (_url, loaded, total) => {
    setProgress(0.15 + 0.75 * (loaded / total), 'Wczytywanie okolicy…');
  };
  manager.onError = (url) => console.warn(`Asset failed to load: ${url}`);

  // Building the world blocks the main thread, so get the loading screen on screen first
  setProgress(0.05, 'Przygotowanie trasy…');
  await nextFrame();
  await nextFrame();

  const game = new ViceVillageGame();
  // Debug and screenshot API (window.__vv): always in the dev server, in a production build
  // only with ?debug in the URL. scripts/shot.mjs drives it; AGENTS.md describes it.
  const debugApi = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV || new URLSearchParams(location.search).has('debug')
    ? installDebugApi(game.createDebugHost())
    : null;
  setProgress(0.15, 'Wczytywanie okolicy…');

  // A stalled download must not lock the player out forever
  const timeout = new Promise<void>((resolve) => window.setTimeout(resolve, 45000));
  await Promise.race([assetsLoaded, timeout]);

  // The first frames with all models in the scene compile shaders and upload textures
  setProgress(0.94, 'Ostatnie przygotowania…');
  for (let i = 0; i < 5; i++) {
    await nextFrame();
  }

  setProgress(1, 'Ruszamy!');
  game.markReady();
  debugApi?.onGameReady();
  screenEl.classList.add('done');
  window.setTimeout(() => screenEl.remove(), 600);
}

// A boot that throws would leave the loading screen up forever
boot().catch((error: unknown) => reportCrash('boot', error));
