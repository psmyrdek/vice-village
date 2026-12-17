import { freezeStatic } from './world/sceneGraph';
import { LoopRace } from './world/Loops';
import { Play } from './hud/Play';
import { ArcadeMatch, type MatchOptions } from './match/ArcadeMatch';
import { FEATURES } from './debug/features';
import { LevelCrossingTrain } from './world/LevelCrossingTrain';
import * as THREE from 'three';
import { NissanSkyline } from './vehicle/NissanSkyline';
import { CAR_CONTACTS, CarPhysics, CarState } from './vehicle/CarPhysics';
import { Bicycle, restoreBikeReflections } from './vehicle/Bicycle';
import { BikeInput, BikePhysics } from './vehicle/BikePhysics';
import { STATIONS, type Station } from './world/ZarScenery';
import { ZarzeczeWorld } from './world/ZarzeczeWorld';
import { TERRACE_HOURS, TERRACE_PLAYER_SEATS, TERRACE_SCREEN, tavernToWorld, terraceSeatNear } from './world/tavernTerrace';
import { TrafficSystem, type TrafficPlayer } from './world/TrafficSystem';
import { VillagerObstacle, VillagerSystem } from './world/Villagers';
import { SkyTrafficSystem } from './world/SkyTrafficSystem';
import {
  ColliderBox,
  LEVEL_CROSSINGS,
  OSM_POLYLINES,
  ROAD_SURFACE_LIFT,
  clampToPlayableArea,
  isAtPlayableEdge,
  findNearestRoadPoint,
  getRaisedSurfaceLift,
  isOnPavement,
  getRoadSurfaceHeight,
  getWheelSurfaceY,
  deckLevelAt,
  getTerrainHeight,
  getTerrainNormal,
  getBridgeDeckHeight,
  getWaterFloorY,
  WATER_BODIES,
  waterBodyAt,
  isPointInLake,
} from './world/mapData';
import { AudioManager } from './audio/AudioManager';
import { HudManager } from './hud/HudManager';
import { MobileControls } from './hud/MobileControls';
import { WeatherState, WeatherSystem } from './world/WeatherSystem';
import { MoodFilter } from './world/MoodFilter';
import { EnvironmentIBL } from './world/EnvironmentIBL';
import { Vegetation } from './world/Vegetation';
import { setStreetSignGlow, setStreetSignTextureInit } from './world/StreetSigns';
import { StreetLocator } from './world/StreetLocator';
import { BRIDGE_BARRIERS, FOOTBALL_PITCH, HALNY_PIER, VENUES, isOnHalnyPier, signedLakeDistance } from './world/mapData';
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
import { CameraLook } from './camera/CameraLook';
import { FootActions, WHOLE_PLACE } from './FootActions';
import { ArcadeMatchCommand, DebugHost, DebugOverrides, installDebugApi } from './debug/DebugApi';
import { QUALITY, ResolutionGovernor, installMobileShadowFilter } from './quality';
import { installHeightFog } from './world/heightFog';
import { hasCrashed, installCrashHandler, reportCrash } from './crash/CrashDialog';
import { DISCOVERIES, DiscoveryTracker } from './world/Discoveries';
import { HudDiscoveryMark, HudDiscoveryTarget, HudRunFinish, HudRunMark, HudRunRoute, HudVehicleMark } from './hud/HudManager';
import { CAR_PAINTS, RUN_SITES, RunTracker, START_HOLD_S, markerBaseY, type RunSite } from './world/Runs';
import { BEACON_GOLD, PlaceBeacons } from './world/PlaceBeacons';
import { RunGuide } from './world/RunGuide';
import { RunsHud, type TurnCue } from './hud/RunsHud';
import { MOVER_COLOR } from './hud/moverIcons';
import { AchievementTracker } from './world/Achievements';
import { AchievementsHud } from './hud/AchievementsHud';
import { progress, type SavedSession } from './save/ProgressStore';
import { HoopGame } from './world/HoopGame';
import { MTB_PARKS, type TrailParkId, isInTrailArea, parkAt, parkById } from './world/mtbTrails';
import { BluetoothTrainer, RIDER_KG } from './trainer/BluetoothTrainer';
import { RideProfile } from './vehicle/rideProfile';
import { RideGuide, RIDE_REACH } from './vehicle/RideGuide';
import { HeartRateMonitor } from './trainer/HeartRateMonitor';
import { RideRecorder } from './trainer/RideRecorder';
import { keepAwake } from './trainer/wakeLock';
import { TrainerHud } from './hud/TrainerHud';
import { findRideSpot } from './world/rideNetwork';
import { invalidateTextureUploads, setTextureUploader, warmScene } from './world/textureWarm';
import { DownloadMeter } from './boot/DownloadMeter';

type CameraMode = 'chase' | 'close' | 'hood' | 'interior';
/** What the player is doing: on foot, or driving / riding one of the vehicles. */
type VehicleMode = 'foot' | 'car' | 'roadbike' | 'mtb' | 'boat';
type BikeMode = 'roadbike' | 'mtb';

type RelocationKind = 'match' | 'race' | 'jump' | 'trails' | 'reset' | 'resume';

/** A jump under way (see ViceVillageGame.relocate()). */
interface Relocation {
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

/** How long the view takes to frost over / clear (s): with the desktop map jump's flight, and in place. */
const RELOC_COVER_FLIGHT = 0.5;
const RELOC_COVER_PLACE = 0.22;
const RELOC_REVEAL_FLIGHT = 0.8;
const RELOC_REVEAL_PLACE = 0.45;
/** The world within this of the destination is built before the view clears (the fog ends at 620 m). */
const RELOC_READY_RADIUS = 900;
/** Longest wait behind the veil (s); what is missing then streams in as usual. */
const RELOC_HOLD_CAP = QUALITY.name === 'mobile' ? 5 : 3.5;

/** Camera modes each way of moving supports (C cycles through them). */
const CAMERA_MODES: Record<VehicleMode, CameraMode[]> = {
  car: ['chase', 'close', 'hood', 'interior'],
  roadbike: ['chase', 'close', 'hood', 'interior'],
  mtb: ['chase', 'close', 'hood', 'interior'],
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

/** A bike this near (m) to a rack slot counts as standing in it. */
const BIKE_SLOT_REACH = 1.2;

class ViceVillageGame {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private world!: ZarzeczeWorld;
  private traffic!: TrafficSystem;
  /** People on foot around the player (src/world/Villagers.ts). */
  private villagers!: VillagerSystem;
  /** How hard the player hit something in the last frame. */
  private lastImpact = 0;
  private readonly trafficPlayerScratch: TrafficPlayer = { kind: 'car', x: 0, y: 0, z: 0, heading: 0, vx: 0, vz: 0, halfLength: 2.2, halfWidth: 0.92, impact: 0 };
  private readonly villagerCircles: VillagerObstacle[] = Array.from({ length: 6 }, () => ({ x: 0, z: 0, r: 0 }));
  private readonly villagerCircleList: VillagerObstacle[] = [];
  private readonly villagerViewDir = new THREE.Vector3();
  private skyTraffic!: SkyTrafficSystem;
  private carModel!: NissanSkyline;
  private carPhysics!: CarPhysics;
  private roadBikeModel!: Bicycle;
  private mtbBikeModel!: Bicycle;
  private roadBikePhysics!: BikePhysics;
  private mtbBikePhysics!: BikePhysics;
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
  private audio!: AudioManager;
  private hud!: HudManager;
  /** Odkrycia: places found so far (saved), and the same list as the maps draw it. */
  private readonly discoveries = new DiscoveryTracker();
  /** "Where am I": computed once a frame for the active mover, read by the HUD and the debug state. */
  private readonly locator = new StreetLocator();
  private readonly discoveryMarks: HudDiscoveryMark[] = DISCOVERIES.map((d) => ({
    id: d.id, name: d.name, x: d.x, z: d.z, radius: d.radius, landmark: d.landmark ?? null, found: false,
  }));
  /** The arrow's target, rewritten in place every frame. */
  /** Odcinki: timed runs on fixed routes, their gates, guidance and clock, car paints. */
  private readonly loopRace = new LoopRace();
  private play!: Play;
  private readonly runs = new RunTracker();
  private runsHud!: RunsHud;
  /** Osiągnięcia: counted from the active mover's real state, kept in the save with everything else. */
  private readonly achievements = new AchievementTracker({
    foundPlaces: () => this.discoveries.foundCount,
    medalOf: (id) => this.runs.medalOf(id),
  });
  private achHud!: AchievementsHud;
  private beacons!: PlaceBeacons;
  private runGuide!: RunGuide;
  /** The routes as the maps draw them (one per run, index as RUN_SITES). */
  private readonly hudRoutes: HudRunRoute[] = RUN_SITES.map((g) => ({ id: g.run.id, xs: g.run.route.xs, zs: g.run.route.zs, cum: g.run.route.cum, mover: g.run.mover }));
  /** Reused by the turn indicator every frame. */
  private readonly turnCue = { kind: 'straight', angle: 0, travel: 0, dist: 0 } as { kind: TurnCue['kind']; angle: number; travel: number; dist: number };
  private lastHoldTick = 0;
  private readonly runMarks: HudRunMark[] = [];
  private readonly runFinishMark: HudRunFinish = { x: 0, z: 0, radius: 0, mover: 'car' };
  private runMarksRev = -1;
  /**
   * Every vehicle the player can get into, for the maps. A new one needs only its entry here
   * (and, for a new kind, a pictogram and a colour in src/hud/moverIcons.ts).
   */
  private readonly drivables: ReadonlyArray<{ id: string; kind: Exclude<VehicleMode, 'foot'>; at: () => THREE.Vector3; taken: () => boolean }> = [
    { id: 'car', kind: 'car', at: () => this.carPhysics.state.position, taken: () => this.activeVehicle === 'car' },
    { id: 'roadbike', kind: 'roadbike', at: () => this.roadBikePhysics.state.position, taken: () => this.activeVehicle === 'roadbike' },
    { id: 'mtb', kind: 'mtb', at: () => this.mtbBikePhysics.state.position, taken: () => this.activeVehicle === 'mtb' },
    { id: 'boat', kind: 'boat', at: () => this.boatPhysics.state.position, taken: () => this.activeVehicle === 'boat' },
  ];
  private readonly vehicleMarks: HudVehicleMark[] = [];
  private shownFinish: RunSite | null = null;
  /** Rzuty do kosza on the school's court. */
  private hoops!: HoopGame;
  private readonly discoveryTarget: HudDiscoveryTarget = { id: '', name: '', distance: 0, relAngle: 0 };
  private weather!: WeatherSystem;
  private envIbl!: EnvironmentIBL;
  private mood!: MoodFilter;
  private readonly vegetation: Vegetation | null;
  private spawnPose: SpawnPose;

  private keys = new Set<string>();
  private readonly mobile = new MobileControls();
  // Turbo trainer (desktop): its power drives the bike, the guide steers it
  private readonly trainer = new BluetoothTrainer();
  private readonly heart = new HeartRateMonitor();
  private readonly rideGuide = new RideGuide();
  /** The path under a rider who steers, for the bike computer's profile only. */
  private readonly pathAhead = new RideGuide();
  private readonly rideProfile = new RideProfile();
  private trainerHud!: TrainerHud;
  private rideRecorder!: RideRecorder;
  private trainerGrade = 0;
  private started = false;
  private crossing!: LevelCrossingTrain;
  private ready = false;
  private introCinema = false;
  private introCamElapsed = 0;
  private static readonly INTRO_SWEEP_DURATION = 2.4;
  private welcomeShown = false;
  private sessionSaveTimer = 0;
  private lastSavedSession: { vehicle: VehicleMode; x: number; z: number } | null = null;
  private savingSession = false;
  private restoredSession = false;
  private loopRunning = false;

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
  private camViewOffset = 0;
  private readonly camCollision = new ChaseCameraCollision();
  /** The player's own turn of the camera (right mouse button, finger). */
  private look!: CameraLook;
  private relocation: Relocation | null = null;
  /** Debug (`__vv.jump({ freeze: true })`): the jump under way stops where it is, still drawn. */
  private jumpFrozen = false;
  /** The canvas was resized while a jump holds the view: draw the frosted frame once more. */
  private redrawHeld = false;
  private teleportRing!: THREE.Mesh;
  private teleportRingMat!: THREE.MeshBasicMaterial;
  /** The ring's flat vertices (x, 0, z) at scale 1, around its centre. */
  private teleportRingBase!: Float32Array;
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
  private skidMarkGeo!: THREE.PlaneGeometry;
  private skidMarkMat!: THREE.MeshBasicMaterial;
  private lastSkidPos = new THREE.Vector2(Infinity, Infinity);

  // Per-frame scratch (the frame loop refills these in place: no young-gen churn per frame)
  private readonly parkedScratch: THREE.Vector3[] = [];
  private readonly railObstaclesScratch: Array<{ x: number; z: number }> = [];
  private readonly allCollidersScratch: ColliderBox[] = [];
  private readonly soundRightVec = new THREE.Vector3();

  private clock = new THREE.Clock();
  /** Frame-rate governor of the canvas resolution (does nothing on the desktop tier). */
  private readonly governor = new ResolutionGovernor(QUALITY, window.devicePixelRatio || 1);
  private lastFrameAt = 0;
  private failedFrames = 0;
  private waterWarnCooldown = 0;
  private boundaryWarnCooldown = 0;
  private wasAtPlayableEdge = false;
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
    // Three r174 calls gl.getShaderInfoLog(shader).trim() in onFirstUse when checkShaderErrors
    // is true; when the WebGL context is lost (notably on WebKit/Safari before webglcontextlost
    // arrives) getShaderInfoLog returns null and throws TypeError. Keep checks in dev only.
    this.renderer.debug.checkShaderErrors = Boolean((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV);
    installMobileShadowFilter(); // before the first shader is compiled
    installHeightFog();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(this.governor.pixelRatio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = QUALITY.shadowMapType;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    root.appendChild(this.renderer.domElement);
    this.installCrashHandler();
    this.look = new CameraLook(this.renderer.domElement, () =>
      this.started && !this.introCinema && !this.hud.inputBlocked && !this.mobile.menuOpen && !this.relocation && (this.world.funicular.aboard || !this.footActions.current()));

    this.scene = new THREE.Scene();
    // An auto-updated root forces every descendant to recompute its world matrix,
    // including frozen scenery. Freeze the empty root before adding moving children.
    freezeStatic(this.scene);
    this.scene.background = new THREE.Color(0x7cc4f5);
    this.scene.fog = new THREE.Fog(0x7cc4f5, 150, 620);

    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.08,
      1100
    );

    // Street name plates upload their atlas as they are built (core now, chunks as they stream)
    setStreetSignTextureInit((tex) => {
      if (!this.renderer.getContext().isContextLost()) this.renderer.initTexture(tex);
    });
    // Textures go to the GPU where nobody looks: at load, in streaming jobs, behind a jump's veil
    setTextureUploader(
      (tex) => {
        if (!this.renderer.getContext().isContextLost()) this.renderer.initTexture(tex);
      },
      (tex) => (this.renderer.properties.get(tex) as { __version?: number }).__version === tex.version
    );

    // Resolve the actual initial spawn/resume spot BEFORE building WorldStreamer so the right
    // terrain ring and chunks load first instead of building (0, 0) and discarding it on frame 1.
    this.spawnPose = computeBeskidzkaSpawn();
    const saved = !new URLSearchParams(window.location.search).has('intro') ? progress.doc.session : null;
    const initPos = saved
      ? clampToPlayableArea(saved.x, saved.z, { x: saved.x, z: saved.z })
      : { x: this.spawnPose.x, z: this.spawnPose.z };

    // Kick off all async downloads immediately (terrain textures, initial chunks, car GLB,
    // landcover map) so they download in parallel while static geometry is built in slices.
    this.world = new ZarzeczeWorld(this.scene, initPos.x, initPos.z);
    this.scene.add(this.world.group);

    this.carModel = new NissanSkyline();
    this.scene.add(this.carModel.root);

    // Low vegetation is decorative. Terrain, trees and surface physics are independent.
    this.vegetation = QUALITY.name === 'desktop' ? new Vegetation(this.scene, this.world.scheduler) : null;
    this.vegetation?.setSolidsSource((x, z) => this.world.getStreamedSolids(x, z));
  }

  /**
   * Staged async initialization: yields between heavy geometry / terrain slices so the mobile
   * loading spinner and progress bar stay smooth instead of freezing in one long main-thread task.
   */
  public async init(onProgress: (fraction: number, status?: string) => void): Promise<void> {
    await this.world.buildScenery(nextFrame, (f) => {
      onProgress(0.08 + f * 0.28, 'Budowanie okolicy…');
    });
    // The trails' dirt, boards and plates upload as soon as they are built (lazily near Przegibek)
    const uploadTrailTextures = (textures: THREE.Texture[]): void => {
      for (const tex of textures) this.renderer.initTexture(tex);
    };
    this.world.trails.onTexturesReady = uploadTrailTextures;
    uploadTrailTextures(this.world.trails.textures);
    // The railway's ballast, used by every streamed track cell
    uploadTrailTextures(this.world.rail.textures);
    await nextFrame();

    this.traffic = new TrafficSystem();
    this.scene.add(this.traffic.group);
    // Built before the shader prewarm, so the crowd's instanced program is compiled with the rest
    this.villagers = new VillagerSystem();
    this.scene.add(this.villagers.group);
    this.traffic.onHonk = (x, z, pitch, long) => {
      // Louder the closer the impatient driver is; panned to their side of the camera
      const dx = x - this.camera.position.x;
      const dz = z - this.camera.position.z;
      const dist = Math.hypot(dx, dz);
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const pan = dist > 0.5 ? ((dx * right.x + dz * right.z) / dist) * 0.8 : 0;
      this.audio.playCarHorn(1 / (1 + (dist / 14) ** 2), pan, pitch, long);
      this.villagers.hear(x, z, long ? 32 : 20);
    };

    this.villagers.onShutter = (x, z) => {
      const { gain, pan } = this.soundAt(x, z, 8);
      this.audio.playShutter(gain, pan);
    };

    // In the scene before the prewarm too
    this.match = new ArcadeMatch(this.scene);
    this.bindMatch();

    if (this.world.matchScreen) this.world.matchScreen.onGoal = () => this.villagers.cheer();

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

    this.roadBikeModel = new Bicycle('road', this.renderer);
    this.roadBikeModel.setRiderVisible(false);
    this.scene.add(this.roadBikeModel.root);

    this.mtbBikeModel = new Bicycle('mtb', this.renderer);
    this.mtbBikeModel.setRiderVisible(false);
    this.scene.add(this.mtbBikeModel.root);

    this.carPhysics = new CarPhysics();
    this.parkVehicle('car', this.spawnPose.x, this.spawnPose.z, this.spawnPose.heading);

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

    onProgress(0.44, 'Przygotowanie pojazdów…');
    await nextFrame();

    this.audio = new AudioManager();
    this.hud = new HudManager(this.locator);
    this.hoops = new HoopGame({
      scene: this.scene, ground: this.world.schoolGround!, walker: this.walker, pedestrian: this.pedestrian, audio: this.audio,
      parked: () => [
        { s: this.carPhysics.state, halfL: 2.2, halfW: 0.95, top: 1.4 },
        { s: this.roadBikePhysics.state, halfL: 0.9, halfW: 0.3, top: 0 },
        { s: this.mtbBikePhysics.state, halfL: 0.9, halfW: 0.3, top: 0 },
      ].map(({ s, ...size }) => ({ x: s.position.x, z: s.position.z, heading: s.heading, ...size })),
      snow: () => this.weather.snowOnGround,
    });
    this.hud.onTeleportCar = (x, z) => this.startCarTeleport(x, z);
    this.hud.onTeleportTrails = (parkId) => this.startTrailheadJump(parkId as TrailParkId | undefined);
    this.hud.setTrailheadJumps(MTB_PARKS.map((p) => ({ id: p.id, x: p.spawn.x, z: p.spawn.z, label: p.name, title: p.title })));
    this.audio.onRadioStatusChange = (status) => {
      this.hud.setRadioStatus(status);
    };
    this.bindDiscoveries();
    this.bindRuns();
    this.bindTrainer();
    this.bindAchievements();
    progress.onBeforeFlush = () => this.saveSession(false);

    // Expanding ground ring where the mover touches down after a flown map jump (desktop: the
    // camera comes down from above, so it reads as a ring on the ground; it is draped on the
    // ground every frame, see updateTouchdownRing())
    const ringGeo = new THREE.RingGeometry(1.8, 2.35, 48);
    ringGeo.rotateX(-Math.PI / 2);
    this.teleportRingBase = Float32Array.from(ringGeo.attributes.position.array as ArrayLike<number>);
    this.teleportRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.teleportRing = new THREE.Mesh(ringGeo, this.teleportRingMat);
    this.teleportRing.visible = false;
    this.teleportRing.frustumCulled = false; // its vertices move every frame
    this.scene.add(this.teleportRing);

    // Procedural weather (after the world so it can find lights & asphalt)
    this.weather = new WeatherSystem(this.scene, this.world.group);
    this.weather.onStateChange = (_state, message) => {
      // Weather changes are announced on the radio strip only, never as an on-screen label
      this.hud.announceOnRadio(message);
    };
    this.weather.onLightning = (intensity, delay) => this.audio.playThunder(intensity, delay);

    // Scene-wide dynamic sky PMREM reflections (day baked now; other presets bake lazily)
    this.envIbl = new EnvironmentIBL(this.renderer, this.scene);

    // Weather-driven cinematic colour grade (post-process)
    this.mood = new MoodFilter(this.renderer, this.scene, this.camera);

    this.bindEvents();
    onProgress(0.52, 'Wczytywanie terenu…');
    await nextFrame();

    // Build the world around spawn/resume (terrain tiles, chunks as their files arrive, the
    // trails' scenery if it is near) in frame-budgeted slices so the loading spinner never freezes.
    const totalTiles = Math.max(1, this.world.terrainQueueRemaining);
    while (this.world.terrainQueueRemaining > 0) {
      this.world.drainInitialTerrain(18);
      const done = Math.max(0, totalTiles - this.world.terrainQueueRemaining);
      onProgress(0.52 + 0.24 * Math.min(1, done / totalTiles), 'Wczytywanie terenu…');
      await nextFrame();
    }
  }

  /** Boot: streaming work while the loading screen is up (chunks whose files arrive late). */
  public pumpStreaming(budgetMs: number): void {
    this.world.stream(budgetMs);
  }

  /** True while outer-basin chunks or terrain tiles are still loading. */
  public get isStreaming(): boolean {
    return this.world.isStreaming;
  }

  /** Odkrycia: card, chime and map markers when a place is found. */
  private bindDiscoveries(): void {
    const syncMarks = (): void => {
      for (const mark of this.discoveryMarks) mark.found = this.discoveries.isFound(mark.id);
      this.hud.setDiscoveries(this.discoveryMarks);
    };
    syncMarks();
    this.discoveries.onDiscover = (e) => {
      syncMarks();
      if (!this.loopRace.active) this.hud.showDiscovery(e.place.name, e.found, e.total, e.complete);
      if (!this.loopRace.active) this.audio.playDiscoveryChime(e.complete);
      this.achievements.check(false);
      // In the world: the column over the place flares up and goes (a run's gate rises if it has one)
      this.beacons.burst(e.place.x, markerBaseY(e.place.x, e.place.z), e.place.z, BEACON_GOLD);
    };
  }

  /**
   * Odcinki: light columns over the places still to find, the gates of the runs, the guidance
   * along the route being run, the clock panel, the paints. The columns, gates and guidance
   * meshes are added before the shader prewarm in markReady(), so they compile with everything
   * else (the guidance is hidden right after it).
   */
  private bindRuns(): void {
    this.beacons = new PlaceBeacons(
      DISCOVERIES.map((d) => ({ x: d.x, y: markerBaseY(d.x, d.z), z: d.z })),
      RUN_SITES.map((s) => ({ x: s.gx, y: s.gy, z: s.gz, radius: s.run.gateRadius, color: MOVER_COLOR[s.run.mover] }))
    );
    this.scene.add(this.beacons.mesh);
    this.runGuide = new RunGuide();
    this.scene.add(this.runGuide.lane, this.runGuide.markers);
    this.runsHud = new RunsHud();
    this.play = new Play(this.loopRace, route => {
      this.hud.setMapView(false);
      this.runs.abort('jump');
      this.runsHud.clearHold();
      this.loopRace.start(route);
      this.startBrake = null;
    }, this.runs, site => this.launchRun(site));
    this.hud.setRunRoutes(this.hudRoutes);
    const syncPaint = (): void => this.syncPaint();
    syncPaint();
    this.runsHud.onPaint = (i) => {
      if (this.runs.setPaint(i)) syncPaint();
    };
    this.runs.onStart = site => {
      this.play.last = site;
      this.audio.playRunTone('start');
    };
    this.runs.onCheckpoint = () => this.audio.playRunTone('checkpoint');
    this.runs.onFinish = (r) => {
      this.audio.playRunTone(r.record ? 'record' : 'finish');
      this.runsHud.showResult(r.run, r.seconds, r.previousBest, r.record, r.medal, r.newPaints.length > 0 ? CAR_PAINTS[r.newPaints[r.newPaints.length - 1]].css : null);
      const site = RUN_SITES.find((s) => s.run === r.run)!;
      this.beacons.burst(site.fx, site.fy, site.fz, MOVER_COLOR[r.run.mover]);
      if (r.newPaints.length > 0 || r.record) syncPaint();
      this.achievements.check(false);
    };
    this.runs.onAbort = (site) => {
      this.audio.playRunTone('abort');
      this.runsHud.showAborted(site.run);
    };
  }

  /** The car's paint and the swatches on the map, from the save. */
  private syncPaint(): void {
    this.carModel.setPaint(CAR_PAINTS[this.runs.paint].hex);
    this.runsHud.setPaints(this.runs.earnedPoints, this.runs.paint, (i) => this.runs.isPaintUnlocked(i));
  }

  /**
   * Osiągnięcia: a card and the chime when one is earned (a paint it opens goes on the car, as
   * a run's new paint does), the list on the full map. Whatever the save already satisfies
   * (places and medals from before) is earned quietly at boot. Another tab's progress merged
   * into the save refreshes every view of it.
   */
  private bindAchievements(): void {
    this.achHud = new AchievementsHud(this.achievements);
    // The paint an achievement opens goes on the car when its card comes up (not in the middle of a run)
    this.achHud.onShow = (def) => {
      this.audio.playAchievementChime();
      const paint = CAR_PAINTS.findIndex((p) => p.achievement === def.id);
      if (paint > 0 && this.runs.setPaint(paint)) this.syncPaint();
    };
    this.achievements.onEarn = (def) => {
      this.achHud.push(def);
      if (CAR_PAINTS.some((p) => p.achievement === def.id)) this.syncPaint();
    };
    this.achievements.check(true);
    this.achHud.refresh();
    progress.onExternalChange(() => {
      this.discoveries.noteExternalChange();
      this.runs.noteExternalChange();
      for (const mark of this.discoveryMarks) mark.found = this.discoveries.isFound(mark.id);
      this.hud.setDiscoveries(this.discoveryMarks);
      this.achievements.check(true);
      this.syncPaint();
      this.achHud.refresh();
    });
  }

  /**
   * Once a frame after the movers: runs, the columns, gates and route guidance in the world,
   * the run panel and the maps' gates and route. While a run is timed the Odkrycia arrow gives
   * way to the route.
   */
  private updateRuns(dt: number, elapsed: number, s: CarState, live: boolean): void {
    const mover = this.activeVehicle;
    const drowned = (mover === 'car' || this.isOnBike()) && s.inWater;
    const race = this.loopRace;
    if (race.route && !FEATURES.loops) race.start(null);
    if (live && race.active && race.update(dt, s.position.x, s.position.z, drowned)) {
      if (!race.active) {
        this.play.finish();
        this.achievements.check(false);
      }
      this.audio.playRunTone(!race.active ? race.record ? 'record' : 'finish' : race.index === 1 ? 'start' : 'checkpoint');
    }
    if (!race.active) this.runs.update(dt, s.position.x, s.position.z, s.speedKmh, mover, live, drowned);

    if (live && this.startBrake && (this.runs.currentPhase !== 'armed' || this.runs.currentSite !== this.startBrake)) this.startBrake = null;
    const phase = this.runs.currentPhase;
    const site = this.runs.currentSite;
    DISCOVERIES.forEach((d, i) => this.beacons.setBeacon(i, !this.discoveries.isFound(d.id)));
    // Every gate stands from the beginning; during a run only the run's own route is shown
    RUN_SITES.forEach((g, i) => {
      const state = phase === 'running' ? 'hidden' : phase === 'armed' && site === g ? 'armed' : 'idle';
      this.beacons.setGate(i, state, state === 'armed' ? this.runs.holdTime / START_HOLD_S : 0);
    });
    // Countdown in the gate: a tick on each whole second
    const holdTick = phase === 'armed' ? Math.floor(this.runs.holdTime) : 0;
    if (holdTick > this.lastHoldTick) this.audio.playRunTone('tick');
    this.lastHoldTick = holdTick;
    const finish = phase === 'running' ? site : null;
    if (finish !== this.shownFinish) {
      this.shownFinish = finish;
      if (finish) {
        this.beacons.setFinish(finish.fx, finish.fy, finish.fz, finish.fr, MOVER_COLOR[finish.run.mover]);
        const f = this.runFinishMark;
        f.x = finish.fx;
        f.z = finish.fz;
        f.radius = finish.fr;
        f.mover = finish.run.mover;
        this.hud.setRunFinish(f);
      } else {
        this.beacons.setFinish(null);
        this.hud.setRunFinish(null);
      }
    }
    const sunY = Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2);
    const fogFar = this.scene.fog instanceof THREE.Fog ? this.scene.fog.far : 620;
    const night = THREE.MathUtils.clamp((0.25 - sunY) / 0.4, 0, 1);
    this.beacons.update(dt, elapsed, fogFar, night);

    // Route guidance: the running route, or a preview out of the gate the player is at
    const near = race.active ? null : phase === 'armed' && site ? site : live && phase === 'idle' ? this.runs.nearGate(s.position.x, s.position.z, mover) : null;
    if (phase === 'running' && site) {
      const r = site.run.route;
      const cp = this.runs.nextCheckpoint;
      const off = this.runs.isOffRoute ? 1 : 0;
      this.runGuide.showRun(r, site.run.mover, MOVER_COLOR[site.run.mover], this.runs.progress, cp, off);
      this.hud.setActiveRoute(this.hudRoutes[RUN_SITES.indexOf(site)], this.runs.progress, r.cpXZ[cp * 2], r.cpXZ[cp * 2 + 1]);
    } else if (near && near.run.mover === mover) {
      this.runGuide.showPreview(near.run.route, near.run.mover, MOVER_COLOR[near.run.mover], 1);
      this.hud.setActiveRoute(this.hudRoutes[RUN_SITES.indexOf(near)], 0, near.run.route.cpXZ[0], near.run.route.cpXZ[1]);
    } else {
      this.runGuide.clear();
      this.hud.setActiveRoute(null);
    }
    this.runGuide.update(dt, elapsed, fogFar, night);

    // Gate markers on the maps: rebuilt only when what they show changes
    if (this.runs.changeRevision !== this.runMarksRev) {
      this.runMarksRev = this.runs.changeRevision;
      this.runMarks.length = 0;
      for (const g of RUN_SITES) {
        this.runMarks.push({ id: g.run.id, x: g.gx, z: g.gz, mover: g.run.mover, best: this.runs.bestOf(g.run.id), medal: this.runs.medalOf(g.run.id) });
      }
      this.hud.setRunMarks(this.runMarks);
    }

    if (!this.started) return;
    if (phase === 'running' && site) {
      const r = site.run.route;
      const progress = this.runs.progress;
      const remaining = Math.max(0, r.length - progress);
      // The next bend, or the finish when it comes first (or nothing turns for a kilometre)
      const turn = r.nextTurn(progress - 4);
      const cue = this.turnCue;
      if (turn && turn.s - progress < remaining - 15) {
        cue.dist = Math.max(0, turn.s - progress);
        cue.kind = cue.dist > 1000 ? 'straight' : turn.rb ? 'roundabout' : 'turn';
        cue.angle = turn.angle;
        cue.travel = turn.rb ? turn.rb.travel : 0;
      } else {
        cue.kind = remaining > 1000 ? 'straight' : 'finish';
        cue.dist = remaining;
      }
      this.runsHud.showRunning(site.run, this.runs.time, remaining, cue as TurnCue, this.runs.isOffRoute, this.runs.splitLabel);
      return;
    }
    if (near) this.runsHud.showNear(near.run, this.runs.bestOf(near.run.id), this.runs.medalOf(near.run.id), phase === 'armed', this.runs.holdTime);
    else this.runsHud.hide();
  }

  /** Once a frame: stats from the active mover's real state, and a waiting achievement card. */
  private updateAchievements(dt: number, s: CarState, live: boolean): void {
    const mover = this.activeVehicle;
    const w = this.weather;
    const sunY = Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2);
    this.achievements.update(
      dt, mover, s.position.x, s.position.z, s.speedKmh,
      s.isDrifting, s.isOnRoad, (mover === 'car' || this.isOnBike()) && s.inWater,
      mover === 'foot' && this.walker.pose === 'swim',
      sunY < 0, w.state === 'storm' && w.rainIntensity > 0.5, w.fogDensity > 0.5,
      this.carPhysics.bumpHops, this.carPhysics.bumpHopKmh, live
    );
    const phase = this.runs.currentPhase;
    this.achHud.tick(phase === 'running');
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

  /**
   * Restores the last persisted vehicle & world position from localStorage so reloads resume
   * where the player left off instead of replaying the fresh-start opening.
   */
  private restoreSavedSession(): boolean {
    const saved = progress.doc.session;
    if (!saved) return false;
    // Let explicit ?intro URL scenes still play the opening cinema
    if (new URLSearchParams(window.location.search).has('intro')) return false;

    const clamped = clampToPlayableArea(saved.x, saved.z, { x: saved.x, z: saved.z });
    const x = clamped.x;
    const z = clamped.z;
    const h = saved.heading;
    const t = this.clock.elapsedTime;

    // Whatever the player was not in stands where it was left
    for (const id of ['car', 'roadbike', 'mtb'] as const) {
      const p = saved.parked?.[id];
      if (!p || id === saved.vehicle) continue;
      const at = clampToPlayableArea(p.x, p.z, { x: p.x, z: p.z });
      this.parkVehicle(id, at.x, at.z, p.heading);
    }
    const boat = saved.parked?.boat;
    if (boat && saved.vehicle !== 'boat' && isPointInLake(boat.x, boat.z) && waterBodyAt(boat.x, boat.z) !== 'zar') this.boatPhysics.reset(boat.x, boat.z, boat.heading, t);

    if (saved.vehicle === 'boat') {
      if (isPointInLake(x, z) && waterBodyAt(x, z) !== 'zar') {
        this.boatPhysics.reset(x, z, h, t);
      }
      this.boatModel.root.add(this.pedestrian.root);
      this.pedestrian.root.position.set(0.45, 0.52, -0.35);
      this.pedestrian.root.rotation.set(0, 0, 0);
      this.setMode('boat');
    } else if (saved.vehicle === 'roadbike' || saved.vehicle === 'mtb') {
      const { physics, model } = this.bikeParts(saved.vehicle);
      physics.reset(x, z, h);
      const bs = physics.state;
      model.root.position.copy(bs.position);
      this.setSlopeAlignedRotation(model.root, bs.groundNormal, bs.heading);
      model.setRiderVisible(true);
      model.bodyGroup.rotation.set(0, 0, 0);
      this.setMode(saved.vehicle);
    } else if (saved.vehicle === 'foot') {
      this.walker.reset(x, z, h, t);
      const ws = this.walker.state;
      this.pedestrian.root.position.copy(ws.position);
      this.pedestrian.root.rotation.y = ws.heading;
      this.setMode('foot');
    } else {
      this.carPhysics.reset(x, z, h);
      this.setMode('car');
    }

    this.camHeading = h;
    this.camCollision.reset();
    this.discoveries.noteRelocate();
    this.achievements.noteRelocate();
    const pos = this.getActiveState().position;
    this.world.update(0, this.timeOfDayHours, pos);
    this.lastSavedSession = { vehicle: this.activeVehicle, x: pos.x, z: pos.z };
    return true;
  }

  /** The vehicles nobody is in that are not at their usual place (racked bikes, the moored boat). */
  private parkedPoses(): NonNullable<SavedSession['parked']> {
    const out: NonNullable<SavedSession['parked']> = {};
    const note = (id: 'car' | BikeMode | 'boat', s: { position: THREE.Vector3; heading: number }, usual?: { x: number; z: number }): void => {
      if (id === this.activeVehicle) return;
      // (a match in progress has moved it off the pitch for a while)
      const p = this.matchMoved.find((m) => m.id === id) ?? { x: s.position.x, z: s.position.z, heading: s.heading };
      if (!usual || Math.hypot(p.x - usual.x, p.z - usual.z) > 2.5) out[id] = { x: p.x, z: p.z, heading: p.heading };
    };
    note('car', this.carPhysics.state);
    note('roadbike', this.roadBikePhysics.state, this.bikeSlots[0]);
    note('mtb', this.mtbBikePhysics.state, this.bikeSlots[1]);
    note('boat', this.boatPhysics.state, this.boatMooring);
    return out;
  }

  /** Persists the active vehicle & world position into the versioned save (every ~7 s & on exit). */
  private saveSession(flushNow = false): void {
    if (this.savingSession || !this.started || this.introCinema || this.relocation || this.world.funicular.aboard) return;
    const s = this.getActiveState();
    const prev = this.lastSavedSession;
    if (
      prev &&
      prev.vehicle === this.activeVehicle &&
      Math.hypot(s.position.x - prev.x, s.position.z - prev.z) < 0.5
    ) {
      return;
    }
    this.savingSession = true;
    try {
      this.lastSavedSession = { vehicle: this.activeVehicle, x: s.position.x, z: s.position.z };
      progress.setSession(this.activeVehicle, s.position.x, s.position.z, s.heading, this.parkedPoses(), flushNow);
    } finally {
      this.savingSession = false;
    }
  }

  /**
   * Prepares the exact opening frame behind the still-opaque loading screen:
   *  - restores any saved session (or primes the level-crossing intro pose),
   *  - compiles both day & night shader variants (awaited, then lights restored cleanly),
   *  - renders 2 warmup frames so textures, shadow maps & post-process targets are ready
   *    before the loading screen fades away.
   */
  public async prepareFirstFrame(): Promise<void> {
    this.restoredSession = this.restoreSavedSession();
    // A resumed bike, walk or boat trip leaves the car parked. Only a driven car
    // syncs its model each frame, so place it at its collider before the first draw.
    const cs = this.carPhysics.state;
    this.carModel.root.position.copy(cs.position);
    this.setSlopeAlignedRotation(this.carModel.root, cs.groundNormal, cs.heading);
    if (!this.restoredSession) {
      this.introCinema = Boolean(LEVEL_CROSSINGS[0]);
      this.introCamElapsed = 0;
      // Prime camera parameters to the exact opening hero perspective so frame 1 never cuts
      if (this.introCinema) {
        this.camBack = 6.4;
        this.camHeight = 2.15;
        this.camRight = -2.2;
        this.camLookAhead = 6.5;
        this.camLookY = 1.05;
        this.camLookRight = 0;
      } else {
        this.camBack = 8.2;
        this.camHeight = 3.5;
        this.camRight = 0;
        this.camLookAhead = 5.2;
        this.camLookY = 1.15;
        this.camLookRight = 0;
      }
      this.camHeading = cs.heading;
      this.world.update(0, this.timeOfDayHours, cs.position);
    }

    // Place the camera at its opening pose before compiling shaders & rendering warmup frames
    this.updateCamera(0, 0, []);
    this.camera.updateMatrixWorld();

    await this.prewarmLightShaderVariants();
    // The route guidance was visible only so the prewarm compiled it
    this.runGuide.hideAll();
    if (this.renderer.getContext().isContextLost() || hasCrashed()) return;

    // Render two silent warmup frames behind the loading screen so GPU uploads & shadow passes
    // finish before the screen fades out (no first-frame hitch or dark/night flash).
    this.clock.getDelta();
    this.frame(0);
    if (this.renderer.getContext().isContextLost() || hasCrashed()) return;
    this.carModel.warmCockpit(this.renderer, this.scene, this.camera, this.mood.sceneTarget);
    await nextFrame();
    if (this.renderer.getContext().isContextLost() || hasCrashed()) return;
    this.frame(0);
    if (this.renderer.getContext().isContextLost() || hasCrashed()) return;
    // Every texture the world holds that those frames did not draw goes to the GPU now, still
    // behind the loading screen, not the first time it comes into view (a building's windows
    // behind the camera, the dam's or the pass's signs): see textureWarm.ts
    warmScene(this.scene);
  }

  /** Called by the boot sequence once shaders & warmup frames are done, right before reveal. */
  public markReady(): void {
    this.ready = true;
    this.started = true;
    // A resumed save (or any start) whose surroundings did not finish behind the loading screen
    // (a slow connection): the view opens frosted and clears when the world is there, as a jump does
    const p = this.getActiveState().position;
    if (!this.world.isReadyAround(p.x, p.z, RELOC_READY_RADIUS)) {
      this.relocate({ kind: 'resume', destX: p.x, destZ: p.z, destY: p.y, destHeading: this.getActiveState().heading, arrive: () => undefined });
      const r = this.relocation!;
      r.veil = 1;
      r.veilFrom = 1;
      r.flight = false;
    }
    // Reset clock & frame timer so the very first visible frame starts cleanly at dt ≈ 0
    this.clock.getDelta();
    this.lastFrameAt = performance.now();

    if (this.restoredSession) {
      this.introCinema = false;
      this.hud.setIntroActive(false);
      this.hud.setCinemaBars(false);
      this.hud.show();
      this.hud.setRadioStatus(this.audio.getRadioStatus());
      this.welcomeShown = true;
    } else {
      // Keep touch driving available throughout the opening; other HUD elements wait.
      this.crossing.begin(this.spawnPose.heading);
      if (LEVEL_CROSSINGS[0]) {
        this.introCinema = true;
        this.introCamElapsed = 0;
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

    if (!this.loopRunning) {
      this.loopRunning = true;
      this.animate();
    }
  }

  /** Ends the opening at the level crossing: letterbox off, full HUD on, title card if wanted. */
  private endIntro(showWelcome: boolean): void {
    if (!this.introCinema) return;
    this.introCinema = false;
    this.introCamElapsed = ViceVillageGame.INTRO_SWEEP_DURATION;
    if (!showWelcome) {
      // Debug skipIntro(): snap straight to the normal chase framing
      this.camBack = 8.2;
      this.camHeight = 3.5;
      this.camRight = 0;
      this.camLookAhead = 5.2;
      this.camLookY = 1.15;
      this.camLookRight = 0;
    }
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
    const overrides: DebugOverrides = { time: null, camera: null, onFrame: null, onFrameStart: null, input: null };
    this.debug = overrides;
    return {
      THREE,
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
      overrides,
      pause: paused => {
        if (paused === !!overrides.paused) return;
        overrides.paused = paused;
        if (paused) cancelAnimationFrame(this.animationFrame);
        else if (!hasCrashed()) this.animationFrame = requestAnimationFrame(this.animate);
      },
      weather: this.weather,
      isStarted: () => this.started,
      isIntro: () => this.introCinema,
      skipIntro: () => this.endIntro(false),
      isStreaming: () => this.world.isStreaming,
      getQuality: () => ({ tier: QUALITY.name, pixelRatio: this.renderer.getPixelRatio() }),
      getTraffic: () => this.traffic.debugCars(),
      getTrafficStats: () => this.traffic.debugStats(),
      getLakeLife: () => this.lakeLife.debugAnchors(),
      getVillagers: (x: number, z: number, r: number) => ({
        count: this.villagers.count,
        desired: this.villagers.desiredCount,
        near: this.villagers.debugList(x, z, r),
        removed: this.villagers.debugRemoved(),
      }),
      clearVillagers: () => this.villagers.clear(),
      funicular: (clock) => this.world.funicular.state(clock),
      matchGoal: () => this.world.matchScreen?.goal(0),
      arcadeMatch: (cmd) => this.debugMatch(cmd),
      hoops: (o) => {
        if (o?.start !== undefined && this.activeVehicle !== 'foot') this.debugSetVehicle('foot');
        return this.hoops.debug(o);
      },
      reactVillager: (act) => {
        const { x, z } = this.getActiveState().position;
        return this.villagers.react(act, x, z);
      },
      pinPixelRatio: (ratio: number | true | null) => {
        const next = this.governor.pin(ratio);
        if (next !== this.renderer.getPixelRatio()) this.resizePending = true;
      },
      getVehicle: () => this.activeVehicle,
      trainer: {
        simulate: (reading) => this.trainer.simulate(reading),
        heart: (bpm) => this.heart.simulate(bpm),
        choose: (i) => this.rideGuide.choose(i, this.bikePhysics.state.forwardSpeed),
        state: () => {
          const choice = this.onTrainer ? this.rideGuide.choice(this.bikePhysics.state.forwardSpeed) : null;
          return {
            state: this.trainer.state, name: this.trainer.name, error: this.trainer.error, controllable: this.trainer.controllable,
            watts: this.trainer.power, cadence: this.trainer.cadence, hr: this.heart.bpm, heart: this.heart.state, grade: this.trainerGrade, riding: this.onTrainer, guide: this.rideGuide.debug, rides: this.rideRecorder.rides,
            choice: choice && { dist: choice.dist, locked: choice.locked, chosen: choice.chosen, exits: choice.exits.map((e) => ({ name: e.name, angleDeg: Math.round((e.angle * 180) / Math.PI) })) },
          };
        },
      },
      getVehicles: () => {
        // Where each vehicle is for the game, and how far from there its model is drawn (null: not drawn)
        const of = (s: { position: THREE.Vector3 }, root: THREE.Object3D) => {
          let drawn = true;
          for (let o: THREE.Object3D | null = root; o; o = o.parent) drawn &&= o.visible && (o !== root || o.parent !== null);
          return { x: s.position.x, z: s.position.z, off: drawn ? Math.hypot(root.position.x - s.position.x, root.position.z - s.position.z) : null };
        };
        return {
          car: of(this.carPhysics.state, this.carModel.root),
          roadbike: of(this.roadBikePhysics.state, this.roadBikeModel.root),
          mtb: of(this.mtbBikePhysics.state, this.mtbBikeModel.root),
          boat: of(this.boatPhysics.state, this.boatModel.root),
        };
      },
      getState: () => this.getActiveState(),
      isAirborne: () => this.activeVehicle === 'car' ? this.carPhysics.airborne : this.isOnBike() && this.bikePhysics.airborne,
      getContacts: () => {
        if (this.isOnBike()) return this.getActiveBikeModel().tyreContacts();
        if (this.activeVehicle !== 'car') return [this.getActiveState().position.clone()];
        this.carModel.root.updateWorldMatrix(true, false);
        return CAR_CONTACTS.map(([ahead, right]) => this.carModel.root.localToWorld(new THREE.Vector3(right, 0, -ahead)));
      },
      getMoverRoots: () => [this.carModel.root, this.roadBikeModel.root, this.mtbBikeModel.root, this.pedestrian.root, this.boatModel.root],
      step: (dt, draw) => this.frame(dt, draw),
      resetVisuals: () => (this.isOnBike() ? this.getActiveBikeModel() : this.carModel).resetVisuals(),
      getWalkerPose: () => this.walker.pose,
      getCameraMode: () => this.world.funicular.aboard ? 'funicular' : this.effectiveCameraMode(),
      getTime: () => this.timeOfDayHours,
      isDark: () => this.isDark(),
      setWeather: (state: WeatherState) => this.weather.forceState(state),
      setVehicle: (mode: string) => this.debugSetVehicle(mode as VehicleMode),
      teleport: (x: number, z: number, heading: number | null, snapToRoad: boolean) => {
        this.loopRace.start(null);
        this.hoops.abort();
        this.finishRelocation(); // a debug scene puts the player down at once
        this.footActions.endAll();
        this.startBrake = null;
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
        this.look.reset();
        this.camCollision.reset();
        this.discoveries.noteRelocate();
        this.achievements.noteRelocate();
      },
      getDiscoveries: () => ({
        found: this.discoveries.foundCount,
        total: this.discoveries.total,
        waiting: this.discoveries.waitingIds,
        ids: DISCOVERIES.filter((d) => this.discoveries.isFound(d.id)).map((d) => d.id),
      }),
      getLocation: () => this.locator.current,
      locate: (x: number, z: number) => this.locator.locate(x, z),
      getStreetSigns: () => this.world.getStreetSigns(),
      auditStreetSigns: () => this.world.auditStreetSigns(),
      getRuns: () => {
        const site = this.runs.currentSite;
        return {
          loop: this.loopRace.route && { id: this.loopRace.route.id, target: this.loopRace.target?.id ?? null,
            index: this.loopRace.index, time: this.loopRace.time, record: this.loopRace.record },
          phase: this.runs.currentPhase,
          id: site?.run.id ?? null,
          time: Math.round(this.runs.time * 10) / 10,
          hold: Math.round(this.runs.holdTime * 10) / 10,
          progress: Math.round(this.runs.progress * 10) / 10,
          split: this.runs.currentPhase === 'running' ? this.runs.splitLabel : '',
          nextCp: this.runs.nextCheckpoint,
          offRoute: Math.round(this.runs.distanceFromRoute * 10) / 10,
          best: Object.fromEntries(RUN_SITES.map((g) => [g.run.id, this.runs.bestOf(g.run.id)])),
          medals: Object.fromEntries(RUN_SITES.map((g) => [g.run.id, this.runs.medalOf(g.run.id)])),
          points: this.runs.points,
          earned: this.runs.earnedPoints,
          dropped: [...this.runs.droppedOnLoad],
          paint: CAR_PAINTS[this.runs.paint].id,
          panel: this.runsHud.panelState,
          finishShown: this.beacons.isFinishShown,
          guideShown: this.runGuide.isShown,
          routeOnMap: this.hud.activeRouteId,
          gates: RUN_SITES.map((g) => ({
            id: g.run.id, mover: g.run.mover, x: Math.round(g.gx * 10) / 10, z: Math.round(g.gz * 10) / 10, h: g.gh, r: g.run.gateRadius,
            finish: [Math.round(g.fx), Math.round(g.fz), g.fr], length: Math.round(g.run.route.length), rev: g.run.route.rev,
            medals: [...g.run.medals], checkpoints: g.run.route.checkpoints.length,
          })),
        };
      },
      mapJump: (x: number, z: number) => this.startCarTeleport(x, z),
      trailJump: (parkId?: TrailParkId) => this.startTrailheadJump(parkId),
      isJumping: () => this.relocation !== null,
      getJump: () => {
        const r = this.relocation;
        if (!r) return null;
        const r2 = (v: number): number => Math.round(v * 100) / 100;
        const tint = this.mood.veilTint;
        return {
          kind: r.kind, phase: r.phase, veil: r2(r.veil), held: r2(r.held), flight: r.flight, t: r2(r.t), frozen: this.jumpFrozen,
          frost: { color: tint.color.map(r2), lift: r2(tint.lift) },
          ring: this.teleportRing.visible ? { opacity: r2(this.teleportRingMat.opacity), radius: r2(2.35 * (0.7 + THREE.MathUtils.clamp(r.t / RELOC_REVEAL_FLIGHT, 0, 1) * 2.6)) } : null,
        };
      },
      freezeJump: (on: boolean) => { this.jumpFrozen = on && this.relocation !== null; },
      endJump: () => this.finishRelocation(),
      getTouch: () => this.mobile.offered,
      // Only the hold is undrawn: the cover and the reveal draw every frame (frosted, but seen)
      isMasked: () => this.relocation !== null && this.relocation.phase === 'hold',
      getTrailScenery: () => this.world.trails,
      getRail: () => ({
        state: () => this.crossing.debugState(),
        track: () => this.world.rail.stats(),
        spawn: (opts) => this.crossing.debugSpawn(opts),
      }),
      setMapView: (open: boolean, zoom?: number, cx?: number, cz?: number) => this.hud.setMapView(open, zoom, cx, cz),
      getColliders: (x: number, z: number, radius: number) =>
        this.world.getActiveColliders(x, z, []).filter((c) => x >= c.minX - radius && x <= c.maxX + radius && z >= c.minZ - radius && z <= c.maxZ + radius)
          .map((c) => ({ minX: c.minX, maxX: c.maxX, minZ: c.minZ, maxZ: c.maxZ, label: c.label ?? '' }))
          // Guardrails (bridges, the dam, street furniture) are oriented segments every mover reads
          .concat(BRIDGE_BARRIERS.filter((b) => x >= b.minX - radius && x <= b.maxX + radius && z >= b.minZ - radius && z <= b.maxZ + radius)
            .map((b) => ({ minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ, label: `barrier ${b.ax.toFixed(1)},${b.az.toFixed(1)}>${b.bx.toFixed(1)},${b.bz.toFixed(1)}` }))),
      getRunRoute: (id: string, step: number) => {
        const g = RUN_SITES.find((x) => x.run.id === id);
        if (!g) return null;
        const r = g.run.route;
        const p = { x: 0, z: 0, h: 0 };
        const pts: Array<[number, number, number, number]> = [];
        const surface: string[] = [];
        for (let d = 0; d <= r.length + 1e-3; d += step) {
          r.pointAt(d, p);
          pts.push([p.x, r.surfaceY(p.x, p.z), p.z, p.h]);
          // What is under the route there (for checks): water, pier, bridge deck, road, or nothing
          const road = findNearestRoadPoint(p.x, p.z);
          surface.push(
            isPointInLake(p.x, p.z) ? ({ zywieckie: 'water', miedzybrodzkie: 'lowerWater', zar: 'upperWater' })[waterBodyAt(p.x, p.z)]
            : isOnHalnyPier(p.x, p.z) ? 'pier'
            : getBridgeDeckHeight(p.x, p.z) !== null ? 'bridge'
            : isOnPavement(p.x, p.z) ? 'kostka'
            : road.dist < 4 ? 'road' : `off:${road.dist.toFixed(1)}`
          );
        }
        const cps = Array.from({ length: r.checkpoints.length }, (_, i) => [r.cpXZ[i * 2], r.cpXZ[i * 2 + 1], r.checkpoints[i]]);
        return { id, mover: g.run.mover, length: r.length, cpRadius: r.cpRadius, gate: [g.gx, g.gz, g.gh], points: pts, surface, checkpoints: cps, turns: r.turns.map((t) => (t.rb ? [t.s, t.angle, t.rb.travel] : [t.s, t.angle])) };
      },
      resetRuns: () => {
        this.runs.reset();
        this.runsHud.clearHold();
        this.syncPaint();
      },
      advanceRun: (seconds: number) => this.runs.debugAdvance(seconds),
      setPaint: (index: number) => {
        const ok = this.runs.setPaint(index);
        this.syncPaint();
        return ok;
      },
      achievements: { tracker: this.achievements, hud: this.achHud },
      resetDiscoveries: () => {
        this.discoveries.reset();
        for (const mark of this.discoveryMarks) mark.found = false;
        this.hud.setDiscoveries(this.discoveryMarks);
      },
      // Feature switches and hitch sections (src/debug/gameFeatures.ts)
      featureTargets: () => ({
        renderer: this.renderer, scene: this.scene, camera: this.camera, world: this.world,
        traffic: this.traffic, skyTraffic: this.skyTraffic, lakeLife: this.lakeLife, villagers: this.villagers, crossing: this.crossing,
        vegetation: this.vegetation, weather: this.weather, envIbl: this.envIbl, mood: this.mood,
        carModel: this.carModel, tireSmoke: this.tireSmoke, mudSpray: this.mudSpray, waterFx: this.waterFx,
        match: this.match, hud: this.hud, audio: this.audio,
        movers: { car: this.carPhysics, roadbike: this.roadBikePhysics, mtb: this.mtbBikePhysics, foot: this.walker, boat: this.boatPhysics },
      }),
    };
  }

  /** Debug: switch mover the way a player would, by getting out and walking over to the next one. */
  private debugSetVehicle(mode: VehicleMode): boolean {
    if (!this.started) return false;
    this.finishRelocation();
    if (this.activeVehicle === mode) return true;
    this.footActions.endAll();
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
    this.walker.reset(target.position.x, target.position.z, target.heading, t, target.position.y);
    // Standing on the target itself; a second vehicle parked on the same spot could win the pick
    if (this.footActions.find()?.id !== mode) return false;
    this.interact();
    return this.activeVehicle === mode;
  }

  /**
   * The night lighting setup (street-lamp PointLights visible) compiles a different shader
   * variant than the day one (street lamps hidden). Headlight SpotLights and the helicopter
   * searchlight stay visible at all times and are switched by intensity only so daytime
   * rain/fog/helicopter flights never trigger a shader recompile.
   * Compile both lamp variants at boot, in the background: the dusk flip is then free on the
   * first night, and so is the first appearance of anything that starts out hidden (a traffic
   * car's full or distant mesh, see TrafficSystem.updateDetail). compile() walks hidden objects
   * too, where rendering would only build a program the first time the object is drawn,
   * which on a phone is a frozen frame in the middle of the drive.
   */
  private async prewarmLightShaderVariants(): Promise<void> {
    const lamps = this.world.streetPointLights;
    const wasDark = this.autoLightsDark;
    const setLights = (on: boolean): void => {
      for (const pl of lamps) pl.visible = on;
      this.carModel.setHeadlights(on);
      this.roadBikeModel.setHeadlights(on);
      this.mtbBikeModel.setHeadlights(on);
    };
    const restore = (): void => {
      // Back to whatever the light sensor says before the first visible frame is drawn.
      for (const pl of lamps) pl.visible = wasDark;
      this.autoLightsDark = wasDark;
      this.carModel.setHeadlights(wasDark);
      this.roadBikeModel.setHeadlights(wasDark);
      this.mtbBikeModel.setHeadlights(wasDark);
    };
    // compileAsync() reads the lights when called and builds programs for the bound render
    // target (MoodFilter's MSAA sceneTarget). Await both variants BEFORE revealing the scene
    // so the intro never stalls on shader compilation or flashes night lighting.
    if (this.renderer.getContext().isContextLost()) return;
    const prevTarget = this.renderer.getRenderTarget();
    try {
      this.renderer.setRenderTarget(this.mood.sceneTarget);
      setLights(false);
      await this.renderer.compileAsync(this.scene, this.camera);
      if (this.renderer.getContext().isContextLost()) return;
      setLights(true);
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch (err) {
      console.warn('prewarmLightShaderVariants failed:', err);
    } finally {
      if (!this.renderer.getContext().isContextLost()) this.renderer.setRenderTarget(prevTarget);
      restore();
    }
  }

  /**
   * True when lights are needed: from dusk to dawn (sun under ~9 degrees), and in daytime
   * rain, snow, storm or thick fog. Each limit is looser once the lights are on, so they do not
   * flicker right at a threshold.
   */
  private isDark(): boolean {
    const on = this.autoLightsDark;
    const sunY = Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2);
    return (
      sunY < (on ? 0.2 : 0.15) ||
      Math.max(this.weather.rainIntensity, this.weather.snowIntensity) > (on ? 0.12 : 0.25) ||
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
    this.mobile.homeLabel = () => this.homeLabel();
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
      this.resizePending = true;
    });

    // Unlock Web Audio on the player's first interaction (browsers block autoplay before a gesture)
    const unlockAudio = () => {
      if (!this.ready) return;
      this.audio.init();
      window.removeEventListener('pointerdown', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio);

    // Escape closes the map, the help or the menu first; only then does it leave a match
    window.addEventListener('keydown', () => {
      this.escapeTaken = this.hud.inputBlocked || this.mobile.menuOpen || this.trainerHud.isOpen;
    }, true);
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
    if (this.hoops.key(code)) return;
    // The keys of the match are on show: either of these only starts it (Space is the shot afterwards)
    if (this.match.waiting && (code === 'Enter' || code === 'NumpadEnter' || code === 'Space')) {
      this.kickOffMatch();
      return;
    }
    if (this.onTrainer && !this.hud.inputBlocked && !this.trainerHud.isOpen) {
      const step = code === 'ArrowLeft' || code === 'KeyA' ? -1 : code === 'ArrowRight' || code === 'KeyD' ? 1 : 0;
      if (step !== 0) this.rideGuide.shift(step, this.bikePhysics.state.forwardSpeed);
    }
    if (code === 'KeyM') { this.hud.toggleMap(); return; }
    if (code === 'Help') { document.getElementById('help-btn')!.click(); return; }
    if (code === 'Trainer') { this.trainerHud.setOpen(true); return; }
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
      if (this.world.funicular.aboard) { this.look.reset(); return; }
      if (this.match.active) return; // the match has its own camera
      const order = CAMERA_MODES[this.activeVehicle];
      const current = order.indexOf(this.effectiveCameraMode());
      this.cameraMode = order[(current + 1) % order.length];
      this.look.reset();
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
      if (!this.match.active) this.interact();
      else if (this.match.over) this.playAgain();
    } else if (code === 'KeyQ') {
      if (this.matchPlays) this.match.current!.sim.switchMan();
    } else if (code === 'KeyE' || code === 'Space') {
      if (this.matchPlays) this.match.current!.sim[code === 'KeyE' ? 'passOrTackle' : 'shoot']();
    } else if (code === 'Escape') {
      if (this.match.active && !this.escapeTaken) this.leaveMatch();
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
    this.footActions.endAll();
    // A run is timed on one mover: getting out of it (or into another) ends the run
    if (this.runs.currentPhase === 'running' && this.runs.currentSite?.run.mover !== mode) this.runs.abort('exit');
    this.hoops.abort(); // its camera too, still easing back after a round
    this.keys.clear();
    this.look.reset();
    this.mobile.setMode(mode);
    this.activeVehicle = mode;
    this.camCollision.reset();
    this.hud.setVehicleMode(mode);
    this.audio.setVehicleMode(mode);
    this.pedestrian.root.visible = mode === 'foot' || mode === 'boat';
    this.saveSession(false);
  }

  /** Puts a bike back in its rack slot, upright and riderless. */
  private parkBikeAtSlot(bike: BikeMode, slot: number): void {
    const s = this.bikeSlots[slot];
    if (!s) return;
    const { physics } = this.bikeParts(bike);
    physics.reset(s.x, s.z, s.heading);
    this.placeParkedBike(bike, true);
  }

  /** The road's profile and the head unit on the bars (read from the saddle only). */
  private updateBikeComputer(dt: number): void {
    const s = this.bikePhysics.state;
    const n = s.groundNormal;
    const { x, y, z } = s.position;
    this.rideProfile.ride(x, y, z, s.forwardSpeed, (n.x * Math.sin(s.heading) + n.z * Math.cos(s.heading)) / n.y, dt);
    if (this.effectiveCameraMode() !== 'interior') {
      this.pathAhead.reset();
      return;
    }
    let guide: RideGuide | null = this.rideGuide;
    if (!this.onTrainer || !guide.active) {
      guide = this.pathAhead;
      if (guide.opposes(s.heading)) guide.reset();
      if (!guide.track(dt, s, this.activeVehicle === 'mtb', 6)) guide = null;
    }
    const { computer } = this.getActiveBikeModel();
    if (!computer.due(dt)) return;
    this.rideProfile.sample(guide);
    computer.show(s.forwardSpeed * 3.6, this.onTrainer ? this.trainer.power : null, this.rideProfile);
  }

  /** Shows a riderless bike where its physics state stands, leaning on its stand unless racked. */
  private placeParkedBike(bike: BikeMode, upright: boolean): void {
    const { physics, model } = this.bikeParts(bike);
    const bs = physics.state;
    model.setRiderVisible(false);
    model.root.position.copy(bs.position);
    this.setSlopeAlignedRotation(model.root, bs.groundNormal, bs.heading);
    model.park(upright ? 0 : -0.13);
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

  /** Everything F offers on foot (see FootActions.ts). */
  private readonly footActions = new FootActions([
    {
      id: 'car',
      reach: () => {
        const d = this.distToAxis(this.carPhysics.state, 1.25, 0.95);
        return d < 1.3 ? d : null;
      },
      label: () => 'F: Jedź',
      start: () => this.setMode('car'),
    },
    ...(['roadbike', 'mtb'] as const).map((bike) => ({
      id: bike,
      reach: () => {
        const bs = this.bikeParts(bike).physics.state;
        const d = this.distToAxis(bs, 0.75, 0.15);
        return d < 1.2 && Math.abs(this.walker.state.position.y - bs.position.y) < 1.5 ? d : null;
      },
      label: () => (bike === 'roadbike' ? 'F: wsiądź na rower szosowy' : 'F: wsiądź na rower MTB'),
      start: () => this.mountBike(bike),
    })),
    {
      id: 'boat',
      reach: () => {
        const d = this.distToAxis(this.boatPhysics.state, 2.1, 1.0);
        return d < 2.6 ? d : null;
      },
      label: () => 'F: wsiądź do łodzi',
      start: () => this.boardBoat(),
    },
    {
      id: 'funicular',
      reach: () => this.nearStation() === null ? null : 8,
      label: () => {
        const line = this.world.funicular;
        if (line.aboard) return 'F: Wysiądź';
        if (!line.open(this.timeOfDayHours)) return 'F: Rozkład kolejki';
        if (line.moving) return 'F: Poczekaj na wagonik';
        return this.nearStation() === 0 ? 'F: Wjedź na Żar' : 'F: Zjedź kolejką';
      },
      start: () => this.useFunicular(),
      active: () => this.world.funicular.aboard,
      toggles: true,
      end: () => this.leaveFunicular(),
    },
    {
      // A bench on the Tawerna's terrace, while the match is on the screen
      id: 'watch',
      reach: () => {
        if (this.timeOfDayHours < TERRACE_HOURS[0] || this.timeOfDayHours >= TERRACE_HOURS[1]) return null;
        const p = this.walker.state.position;
        return terraceSeatNear(p.x, p.z, 0.9)?.d ?? null;
      },
      label: () => (this.watching ? 'F: Wstań' : 'F: Oglądaj'),
      start: () => (this.watching ? void (this.watching = null) : this.sitDown()),
      toggles: true,
      active: () => this.watching !== null,
      end: () => void (this.watching = null),
    },
    {
      id: 'match',
      reach: () => {
        if (!FEATURES.match) return null;
        const p = this.walker.state.position;
        const fp = FOOTBALL_PITCH;
        const [lx, lz] = this.match.toPitch(p.x, p.z);
        return Math.abs(lx) < fp.fieldLength / 2 + 6 && Math.abs(lz) < fp.fieldWidth / 2 + 6 && Math.abs(p.y - fp.padY) < 2 ? WHOLE_PLACE : null;
      },
      label: () => 'F: Zagraj mecz',
      start: () => this.startMatch(),
      active: () => this.match.active,
      end: () => this.endMatch(),
      endsOnArrival: true,
    },
    {
      id: 'hoops',
      reach: () => (this.hoops.canStart() ? WHOLE_PLACE : null),
      label: () => 'F: Rzuty do kosza',
      start: () => {
        this.keys.clear();
        this.mobile.reset();
        this.hoops.start();
      },
      active: () => this.hoops.active,
      end: () => this.hoops.abort(),
    },
  ]);

  /** Distance from the walker to a body axis of half-length `half`, minus its half-width. */
  private distToAxis(s: CarState, half: number, halfWidth: number): number {
    const p = this.walker.state.position;
    const fx = -Math.sin(s.heading);
    const fz = -Math.cos(s.heading);
    const t = THREE.MathUtils.clamp((p.x - s.position.x) * fx + (p.z - s.position.z) * fz, -half, half);
    return Math.hypot(p.x - (s.position.x + fx * t), p.z - (s.position.z + fz * t)) - halfWidth;
  }

  /**
   * The player sits on a bench of the Tawerna's terrace and watches the match. Only the figure
   * and the camera go to the bench: the walker stays where it stood beside the table, so getting
   * up (F, or any step) and everything that moves the player away start from a free spot.
   */
  private watching: { seat: number; x: number; z: number } | null = null;
  /** 0: the usual camera, 1: the view of the screen from the bench. */
  private watchView = 0;
  private watchSeat = 0;
  private readonly watchEye = new THREE.Vector3();
  private readonly watchLook = new THREE.Vector3();
  private readonly watchQuat = new THREE.Quaternion();

  private nearStation(): Station | null {
    const p = this.walker.state.position;
    return this.world.funicular.station(p.x, p.z);
  }

  private useFunicular(): void {
    if (this.hud.inputBlocked || this.mobile.menuOpen || this.trainerHud.isOpen) return;
    const line = this.world.funicular;
    if (line.aboard) {
      if (!line.moving) this.leaveFunicular();
      return;
    }
    const from = this.nearStation();
    if (from === null) return;
    if (!line.open(this.timeOfDayHours)) {
      this.hud.showToast('Kolej na Żar kursuje od 8:00 do 20:00');
      return;
    }
    if (line.moving) {
      line.wait();
      return;
    }
    // A reload mid-ride returns to the entrance, never to the fenced track.
    this.saveSession(true);
    this.runs.abort('exit');
    this.loopRace.start(null);
    this.achievements.noteRelocate();
    this.keys.clear();
    this.look.reset();
    this.camViewOffset = 0;
    this.mobile.setSeated(true);
    const s = this.walker.state;
    this.walker.reset(s.position.x, s.position.z, s.heading, this.clock.elapsedTime);
    s.forwardSpeed = 0;
    this.pedestrian.root.visible = false;
    line.board(from);
    document.documentElement.classList.add('on-funicular');
    this.hud.showToast(this.mobile.isEnabled
      ? 'Przesuń palcem, żeby się rozejrzeć'
      : 'Przytrzymaj prawy przycisk myszy, żeby się rozejrzeć', 3200);
  }

  private leaveFunicular(arrived = false): void {
    const line = this.world.funicular;
    const trip = line.trip();
    if (!trip) return;
    line.leave();
    const station = STATIONS[arrived ? trip.dest : trip.from];
    const { heading } = station;
    const [x, z] = this.findStepOutSpot(station.x, station.z, heading, [[0, 0], [1.5, 0], [-1.5, 0], [0, 2]]);
    this.walker.reset(x, z, heading, this.clock.elapsedTime);
    this.pedestrian.root.position.copy(this.walker.state.position);
    this.pedestrian.root.rotation.y = heading;
    this.pedestrian.root.visible = true;
    this.camHeading = heading;
    this.camera.fov = this.camFov;
    this.camera.updateProjectionMatrix();
    this.look.reset();
    this.camCollision.reset();
    this.keys.clear();
    this.mobile.setSeated(false);
    this.achievements.noteRelocate();
    document.documentElement.classList.remove('on-funicular');
    if (arrived) {
      this.saveSession(true);
      this.hud.showToast(station.name, 2400);
    }
  }

  private updateFunicular(): void {
    const line = this.world.funicular;
    const trip = line.trip();
    if (!trip) return;
    if (trip.arrived || !FEATURES.summits) {
      this.leaveFunicular(trip.arrived);
      return;
    }
    const s = this.walker.state;
    this.camHeading = s.heading = line.follow(s.position);
    this.hud.setFunicular(STATIONS[trip.dest].name, trip.moving, trip.seconds, trip.progress);
  }

  private sitDown(): void {
    const p = this.walker.state.position;
    const bench = terraceSeatNear(p.x, p.z, 1);
    if (!bench) return;
    this.walker.reset(p.x, p.z, this.walker.state.heading, this.clock.elapsedTime, p.y);
    this.watching = { seat: bench.seat, x: p.x, z: p.z };
    this.watchSeat = bench.seat;
  }

  /** Eases the camera between its usual place and the bench (after the usual camera and lens are set). */
  private applyWatchView(dt: number): void {
    // A jump has its own camera; the bench's view must not come back after it
    if (this.relocation || (!this.watching && this.activeVehicle !== 'foot')) this.watchView = 0;
    this.watchView = THREE.MathUtils.clamp(this.watchView + (this.watching ? dt : -dt) / 0.7, 0, 1);
    if (this.watchView <= 0) return;
    const k = THREE.MathUtils.smootherstep(this.watchView, 0, 1);
    const s = TERRACE_PLAYER_SEATS[this.watchSeat];
    const scr = TERRACE_SCREEN;
    // The picture takes most of the view. In a tall window that needs more room than the bench
    // has: the camera goes back along the same line and up, over those standing behind
    const need = Math.max(scr.h / 0.6, scr.w / 0.84 / this.camera.aspect);
    const near = s.v - scr.v - 0.3;
    const back = Math.max(near, need / 2 / Math.tan(THREE.MathUtils.degToRad(31)));
    const away = THREE.MathUtils.smoothstep(back - near, 0, 3);
    const [lx, lz] = tavernToWorld(scr.u, scr.v);
    const [ex, ez] = tavernToWorld(THREE.MathUtils.lerp(s.u, scr.u, 0.35 + 0.65 * away), scr.v + back);
    this.watchLook.set(lx, scr.y - 0.1, lz);
    this.watchEye.set(ex, s.y + 0.95 + 0.6 * away, ez);
    const fov = THREE.MathUtils.radToDeg(2 * Math.atan(need / 2 / back));
    this.lookQuat(this.watchEye, this.watchLook, this.watchQuat);
    this.camera.position.lerp(this.watchEye, k);
    this.camera.quaternion.slerp(this.watchQuat, k);
    this.camera.fov = THREE.MathUtils.lerp(this.camFov, fov, k);
    this.camera.updateProjectionMatrix();
  }

  /** The rack slot a point stands in or right by, or undefined. */
  private bikeSlotAt(x: number, z: number): BikeSlot | undefined {
    const d = (s: BikeSlot): number => Math.hypot(x - s.x, z - s.z);
    const near = this.bikeSlots.filter((s) => d(s) <= BIKE_SLOT_REACH);
    return near.sort((a, b) => d(a) - d(b))[0];
  }

  /** Where riding starts from a rack slot: bikes stand nose to the wall, a rider sets off from the yard, facing the road, far enough out for the camera to stand behind them. */
  private rideOutPose(slot: BikeSlot): BikeSlot {
    const heading = slot.heading + Math.PI;
    const [x, z] = this.findStepOutSpot(slot.x, slot.z, heading, [[0, 4.6], [0, 1.1], [0, 0.6], [0, 0]]);
    return { x, z, heading };
  }

  private mountBike(bike: BikeMode): void {
    const { model, physics } = this.bikeParts(bike);
    const slot = this.bikeSlotAt(physics.state.position.x, physics.state.position.z);
    if (slot) {
      const out = this.rideOutPose(slot);
      physics.reset(out.x, out.z, out.heading);
    }
    model.setRiderVisible(true);
    model.bodyGroup.rotation.set(0, 0, 0);
    if (this.isDark()) model.setHeadlights(true);
    this.setMode(bike);
    this.hud.showToast(
      this.mobile.isEnabled
        ? 'Prawy pedał: pedałuj. Błyskawica: sprint. Strzałki góra / dół: balans ciała.'
        : bike === 'mtb'
          ? 'Na MTB! Shift: sprint, Spacja: skok, ↓/↑: wheelie i stoppie, F: zsiądź'
          : 'Na rowerze! Shift: sprint, ↓/↑: wheelie i stoppie, F: zsiądź',
      2600
    );
  }

  private boardBoat(): void {
    this.boatModel.seatAnchor.add(this.pedestrian.root);
    this.pedestrian.root.position.set(0, 0.1 - 0.96, 0);
    this.pedestrian.root.rotation.set(0, 0, 0);
    if (this.isDark()) this.boatModel.setNavLights(true);
    this.setMode('boat');
    this.hud.showToast(this.mobile.isEnabled ? 'Prawy pedał: płyń. Hamulec: zwolnij i cofnij. Strzałki: ster.' : `${VENUES.marina.name}: W gaz, S wsteczny, A/D ster • F przy pomoście: wysiądź`, 4200);
  }

  /** F: get into whatever is in reach, or out of the current vehicle. */
  private interact(): void {
    // No getting in or out while a jump carries the player (the mover is held, the view frosted)
    if (this.relocation) return;
    const elapsed = this.clock.elapsedTime;
    if (this.activeVehicle === 'foot') {
      this.footActions.find()?.start();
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
      this.walker.reset(x, z, cs.heading, elapsed, cs.position.y);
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
        if (Math.hypot(bs.position.x - slot.x, bs.position.z - slot.z) > BIKE_SLOT_REACH) continue;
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
      this.walker.reset(x, z, bs.heading, elapsed, bs.position.y);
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
        this.walker.reset(landing[0], landing[1], bs.heading, elapsed, bs.position.y);
      } else {
        // No pier or beach in reach: over the side and into the lake
        const [x, z] = this.offsetPose(bs.position.x, bs.position.z, bs.heading, -2.0, 0);
        this.walker.reset(x, z, bs.heading - Math.PI / 2, elapsed, bs.position.y); // facing the boat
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
    this.carPhysics.settleSuspension();
    carState.bodySag = 0;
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

  private startBrake: RunSite | null = null;
  /** The touch arrow held on the trainer the frame before (+1 left, -1 right), to tell a new tap. */
  private trainerTouchSteer = 0;

  /** The bike under the player is ridden on the turbo trainer. */
  private get onTrainer(): boolean {
    return this.trainer.paired && this.isOnBike();
  }

  private bindTrainer(): void {
    this.rideRecorder = new RideRecorder(() => {
      if (!this.onTrainer || this.relocation) return null;
      const { x, y, z } = this.bikePhysics.state.position;
      return { x, y, z, watts: this.trainer.power, cadence: this.trainer.cadence, hr: this.heart.bpm };
    });
    this.trainerHud = new TrainerHud(this.trainer, this.heart, this.rideRecorder);
    this.rideRecorder.onChange = () => this.trainerHud.refreshRides();
    this.rideRecorder.onUnsaved = () => this.hud.showToast('Jazda nie zapisuje się w przeglądarce', 6000);
    this.trainerHud.onFileFailed = () => this.hud.showToast('Nie udało się pobrać jazdy');
    this.trainer.onChange = () => {
      keepAwake(this.trainer.paired);
      this.trainerHud.refresh();
    };
    this.heart.onChange = () => this.trainerHud.refresh();
    this.trainer.onConnected = () => {
      // Open a moment longer for a rider who has the heart rate still to pair
      if (this.heart.paired) this.trainerHud.setOpen(false);
      this.startTrainerRide();
    };
    this.trainer.onLost = () => this.hud.showToast('Trener rozłączony');
    this.trainerHud.onChoose = (i) => this.rideGuide.choose(i, this.bikePhysics.state.forwardSpeed);
  }

  /** A trainer has just been paired: onto a bike, on the nearest road, ready to pedal. */
  private startTrainerRide(): void {
    if (!this.started) return;
    if (this.introCinema) this.endIntro(false);
    const from = this.getActiveState();
    const mode: BikeMode = this.activeVehicle === 'mtb' ? 'mtb' : 'roadbike';
    this.rideGuide.reset();
    if (this.isOnBike() && !this.relocation && findRideSpot(from.position.x, from.position.z, from.heading, mode === 'mtb', RIDE_REACH)) return;
    // Out of the car the bike stands a few metres ahead of it, not inside it
    const ahead = this.activeVehicle === 'car' ? 7 : 0;
    this.runs.noteJump('jump');
    this.runsHud.clearHold();
    this.jumpToRidePath(from.position.x - Math.sin(from.heading) * ahead, from.position.z - Math.cos(from.heading) * ahead, from.heading, mode);
  }

  /** Puts the player on `mode` on the path nearest to (x, z), behind the veil. */
  private jumpToRidePath(x: number, z: number, heading: number, mode: BikeMode): void {
    const spot = findRideSpot(x, z, heading, mode === 'mtb');
    if (!spot) return;
    this.discoveries.noteJump();
    this.achievements.noteRelocate();
    this.haltActiveMover();
    this.relocate({
      kind: 'reset', destX: spot.x, destZ: spot.z, destHeading: spot.heading,
      destY: getRoadSurfaceHeight(spot.x, spot.z, deckLevelAt(spot.x, spot.z, -Math.sin(spot.heading), -Math.cos(spot.heading))),
      arrive: (r) => {
        this.switchMover(mode);
        this.placeActiveMover(r.destX, r.destZ, r.destHeading);
      },
    });
  }

  /**
   * Controls of a bike on the trainer: the rider's watts, steering and braking by the guide. Off
   * the roads and trails the rider steers with A / D. S brakes everywhere.
   */
  private readTrainerInput(dt: number, touch: BikeInput): BikeInput {
    const { state, grade } = this.bikePhysics;
    const phase = this.runs.currentPhase;
    const run = (phase === 'armed' || phase === 'running') && this.runs.currentSite?.run.mover === this.activeVehicle ? this.runs.currentSite.run : null;
    this.rideGuide.followRun(run?.route ?? null);
    const ride = this.rideGuide.update(dt, state, this.activeVehicle === 'mtb', this.weather.gripFactor, this.allCollidersScratch, this.crossing.getTrafficGates());
    // The slope the trainer is asked for: eased, so a kerb or a bump is not a wall
    this.trainerGrade += (grade - this.trainerGrade) * Math.min(1, dt * 1.5);
    this.trainer.setGrade(this.trainerGrade);
    const typing = this.hud.inputBlocked || this.trainerHud.isOpen;
    const held = !typing && (this.keys.has('KeyS') || touch.brake > 0);
    // A tap on an arrow picks the next exit, as A / D do on a keyboard; held off the paths, it steers
    const tap = Math.sign(touch.steer);
    if (tap !== 0 && tap !== this.trainerTouchSteer) this.rideGuide.shift(tap > 0 ? -1 : 1, state.forwardSpeed);
    this.trainerTouchSteer = tap;
    const brake = Math.max(held ? 1 : 0, ride?.brake ?? 0);
    const watts = this.trainer.power;
    const steer = ride ? ride.steer : typing ? 0
      : THREE.MathUtils.clamp((this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0) - (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) + touch.steer, -1, 1);
    return {
      throttle: watts > 0 && brake === 0 && (ride?.drive ?? true) ? 1 : 0,
      brake, steer, handbrake: false, sprint: false,
      power: watts / (RIDER_KG + (this.activeVehicle === 'mtb' ? 14 : 8)),
    };
  }

  /** Into `mode` from whatever the player is in, at once (behind the veil); the old one stays where it is. */
  private switchMover(mode: VehicleMode): void {
    const old = this.activeVehicle;
    if (old === mode) return;
    if (old === 'roadbike' || old === 'mtb') this.placeParkedBike(old, false);
    if (old === 'boat') this.scene.add(this.pedestrian.root);
    if (mode === 'boat') {
      this.boatModel.seatAnchor.add(this.pedestrian.root);
      this.pedestrian.root.position.set(0, -0.86, 0);
      this.pedestrian.root.rotation.set(0, 0, 0);
    }
    if (mode === 'roadbike' || mode === 'mtb') this.bikeParts(mode).model.setRiderVisible(true);
    this.setMode(mode);
  }

  // ------------------------------------------------------------ the arcade match (src/match)

  private match!: ArcadeMatch;
  /** Vehicles that stood on the pitch, moved beside it for the match, and where they were. */
  private readonly matchMoved: Array<{ id: 'car' | BikeMode; x: number; z: number; heading: number }> = [];
  /** Escape was closing the map, the help or the menu. */
  private escapeTaken = false;

  private bindMatch(): void {
    const sim = () => (this.matchPlays ? this.match.current!.sim : null);
    this.match.hud.onPass = () => sim()?.passOrTackle();
    this.match.hud.onShoot = () => sim()?.shoot();
    this.match.hud.onSwitch = () => sim()?.switchMan();
    this.match.hud.onLeave = () => this.leaveMatch();
    this.match.hud.onAgain = () => this.playAgain();
    this.match.hud.onKickOff = () => this.kickOffMatch();
    this.match.onEvent = (e) => {
      if (e === 'whistle') this.audio.playWhistle([0.35]);
      else if (e === 'half') this.audio.playWhistle([0.3, 0.6]);
      else if (e === 'full') this.audio.playWhistle([0.3, 0.3, 0.9]);
      else if (e === 'kick') this.audio.playKick(0.25);
      else if (e === 'shot') this.audio.playKick(1);
      else if (e === 'tackle') this.audio.playKick(0.1);
      else if (e === 'post') {
        this.audio.playKick(1, true);
        this.audio.playCrowd(0.4);
      } else if (e === 'save') this.audio.playCrowd(0.3);
      else {
        // The village cheers its own side; a few came with the visitors
        const home = e === 'goal0';
        this.audio.playCrowd(home ? 1 : 0.35);
        this.villagers.cheer('pitch', home ? 0.95 : 0.25);
      }
    };
  }

  /** The match is running and the player's keys belong to it. */
  private get matchPlays(): boolean {
    return this.matchInFront && !this.match.waiting;
  }

  private get matchInFront(): boolean {
    return this.match.active && this.relocation === null && !this.hud.inputBlocked && !this.mobile.menuOpen && !this.trainerHud.isOpen;
  }

  /** F at the pitch: behind the veil the teams come out and the camera goes to the touchline. */
  private startMatch(opts?: MatchOptions): void {
    this.runs.noteJump('jump');
    this.haltActiveMover();
    const { x, z } = this.walker.state.position;
    this.relocate({
      kind: 'match', destX: x, destZ: z, destY: this.walker.state.position.y, destHeading: this.walker.state.heading,
      arrive: () => this.beginMatch(opts),
    });
  }

  /** Out of the match: behind the veil the player is put down on foot beside the pitch. */
  private leaveMatch(): void {
    if (!this.match.active || this.relocation) return;
    const [x, z] = this.match.exitSpot();
    this.relocate({
      kind: 'match', destX: x, destZ: z, destY: FOOTBALL_PITCH.padY, destHeading: FOOTBALL_PITCH.rot,
      arrive: (r) => {
        this.endMatch();
        this.placeActiveMover(r.destX, r.destZ, r.destHeading);
      },
    });
  }

  private kickOffMatch(): void {
    if (this.matchInFront) this.match.kickOff();
  }

  private playAgain(): void {
    if (!this.matchPlays) return;
    this.match.start(0, 0);
  }

  private beginMatch(opts?: MatchOptions): void {
    this.endMatch();
    const { x, z } = this.walker.state.position;
    this.match.start(x, z, opts);
    this.pedestrian.root.visible = false;
    this.villagers.setMatch(true);
    this.world.setMatch(true);
    // Nothing stands on the pitch: a car or a bike left there waits beside it
    const fp = FOOTBALL_PITCH;
    for (const [id, physics, lx] of [['car', this.carPhysics, -20], ['roadbike', this.roadBikePhysics, -14], ['mtb', this.mtbBikePhysics, -11]] as const) {
      const p = physics.state.position;
      const [px, pz] = this.match.toPitch(p.x, p.z);
      if (Math.abs(px) > fp.fieldLength / 2 + 3.5 || Math.abs(pz) > fp.fieldWidth / 2 + 2.5) continue;
      this.matchMoved.push({ id, x: p.x, z: p.z, heading: physics.state.heading });
      const [tx, tz] = fp.toWorld(lx, fp.halfW + 1);
      this.parkVehicle(id, tx, tz, fp.rot - Math.PI / 2);
    }
  }

  /** Everything the match changed goes back as it was. The caller puts the player somewhere. */
  private endMatch(): void {
    if (!this.match.active) return;
    this.match.stop();
    this.keys.clear();
    for (const m of this.matchMoved) this.parkVehicle(m.id, m.x, m.z, m.heading);
    this.matchMoved.length = 0;
    this.villagers.setMatch(false);
    this.world.setMatch(false);
    this.achievements.noteRelocate();
    this.discoveries.noteJump();
    const [x, z] = this.match.exitSpot();
    this.walker.reset(x, z, FOOTBALL_PITCH.rot, this.clock.elapsedTime);
    this.pedestrian.root.position.copy(this.walker.state.position);
    this.pedestrian.root.rotation.y = FOOTBALL_PITCH.rot;
    this.pedestrian.root.visible = this.activeVehicle === 'foot' || this.activeVehicle === 'boat';
    this.camCollision.reset();
    this.camera.fov = this.camFov;
    this.camera.updateProjectionMatrix();
  }

  private parkVehicle(id: 'car' | BikeMode, x: number, z: number, heading: number): void {
    if (id !== 'car') {
      this.bikeParts(id).physics.reset(x, z, heading);
      this.placeParkedBike(id, false);
      return;
    }
    this.carPhysics.reset(x, z, heading);
    const cs = this.carPhysics.state;
    this.carModel.root.position.copy(cs.position);
    this.setSlopeAlignedRotation(this.carModel.root, cs.groundNormal, cs.heading);
  }

  /** A frame of the match: keys or the thumb stick go to the player's man; the walker, unseen, follows the play. */
  private updateMatch(dt: number): void {
    const plays = this.matchPlays;
    const stick = this.match.hud.stick;
    const held = (a: string, b: string): number => (plays && (this.keys.has(a) || this.keys.has(b)) ? 1 : 0);
    let x = held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft');
    let y = held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown');
    let sprint = held('ShiftLeft', 'ShiftRight') > 0;
    if (plays && (stick.x || stick.y)) {
      ({ x, y } = stick);
      sprint = Math.hypot(x, y) > 0.92;
    }
    const l = Math.hypot(x, y);
    if (l > 1) {
      x /= l;
      y /= l;
    }
    // The ground has to be wet or white, not the air: the same grip the bikes feel
    this.match.update(dt, !plays, { x, y, sprint }, this.weather.gripFactor, this.weather.snowOnGround);
    const [ax, az] = this.match.anchor();
    const p = this.walker.state.position;
    p.x = ax;
    p.z = az;
    p.y = FOOTBALL_PITCH.padY + 0.06;
  }

  private debugMatch(cmd?: ArcadeMatchCommand): Record<string, unknown> | null {
    if (cmd === false) {
      this.finishRelocation();
      if (this.match.active) {
        this.leaveMatch();
        this.finishRelocation();
      }
    } else if (cmd) {
      const { auto, ...opts } = cmd;
      if (this.match.active && cmd.seed === undefined && cmd.opponent === undefined) {
        const sim = this.match.current!.sim;
        if (cmd.clock !== undefined || cmd.half !== undefined) sim.setClock(cmd.half ?? sim.half, cmd.clock ?? 0);
        if (cmd.score) [sim.score[0], sim.score[1]] = cmd.score;
      } else {
        this.finishRelocation();
        if (!this.debugSetVehicle('foot')) return null;
        this.endMatch();
        const { x, z } = this.walker.state.position;
        if (Math.hypot(x - FOOTBALL_PITCH.cx, z - FOOTBALL_PITCH.cz) > 60) {
          const [tx, tz] = this.match.exitSpot();
          this.walker.reset(tx, tz, FOOTBALL_PITCH.rot, this.clock.elapsedTime);
        }
        this.startMatch({ controls: false, ...opts });
        this.finishRelocation();
      }
      if (auto !== undefined) this.match.current!.sim.auto = auto;
    }
    return this.match.debugState();
  }

  /** Change transport behind the veil so the departure scene still has its rider. */
  private launchRun(site: RunSite): void {
    this.hud.setMapView(false);
    this.runs.noteJump('jump');
    this.runsHud.clearHold();
    this.discoveries.noteJump();
    this.achievements.noteRelocate();
    this.haltActiveMover();
    this.relocate({
      kind: 'race', destX: site.gx, destZ: site.gz, destHeading: site.gh, destY: site.gy,
      arrive: r => {
        this.switchMover(site.run.mover);
        this.placeActiveMover(r.destX, r.destZ, r.destHeading);
        this.startBrake = site;
      },
    });
  }

  /** Snaps teleport destination onto the nearest road, preserving pre-teleport orientation. */
  private resolveTeleportPose(tx: number, tz: number): { x: number; z: number; heading: number } {
    const road = findNearestRoadPoint(tx, tz, this.getActiveState().heading);
    return { x: road.x, z: road.z, heading: road.heading };
  }

  /** The map's jump to (tx, tz), keeping the active land mover (see relocate()). */
  private startCarTeleport(tx: number, tz: number): void {
    if (!this.started) return;

    // A boat cannot land on a road: leave it floating and switch to the car.
    // Every land mover (car, road bike, MTB, on foot) stays active across the jump.
    if (this.activeVehicle === 'boat') {
      const bs = this.boatPhysics.state;
      this.scene.add(this.pedestrian.root);
      this.boatPhysics.reset(bs.position.x, bs.position.z, bs.heading, this.clock.elapsedTime);
      this.setMode('car');
    }
    this.haltActiveMover();

    // Flown in, not driven: places here only count after some real travel, and a run's clock stops
    this.discoveries.noteJump();
    this.runs.noteJump('jump');
    this.achievements.noteRelocate();
    const pose = this.resolveTeleportPose(tx, tz);
    this.relocate({
      kind: 'jump',
      destX: pose.x,
      destZ: pose.z,
      destY: getRoadSurfaceHeight(pose.x, pose.z, deckLevelAt(pose.x, pose.z, -Math.sin(pose.heading), -Math.cos(pose.heading))),
      destHeading: pose.heading,
      arrive: (r) => this.placeActiveMover(r.destX, r.destZ, r.destHeading),
    });
  }

  /** Brings the active land mover to rest where it is (before a jump takes it away). */
  private haltActiveMover(): void {
    const mover = this.activeVehicle;
    if (mover === 'car') {
      this.stopCar();
    } else if (mover === 'roadbike' || mover === 'mtb') {
      const { physics, model } = this.bikeParts(mover);
      const bs = physics.state;
      physics.reset(bs.position.x, bs.position.z, bs.heading);
      model.bodyGroup.rotation.set(0, 0, 0);
    } else if (mover === 'foot') {
      const ws = this.walker.state;
      this.walker.reset(ws.position.x, ws.position.z, ws.heading, this.clock.elapsedTime);
    }
  }

  /** Puts the active mover (car, bike, walker or boat) at a pose, at rest, its model with it. */
  private placeActiveMover(x: number, z: number, heading: number): void {
    const t = this.clock.elapsedTime;
    const mover = this.activeVehicle;
    if (mover === 'roadbike' || mover === 'mtb') {
      const { physics, model } = this.bikeParts(mover);
      physics.reset(x, z, heading);
      const bs = physics.state;
      model.root.position.copy(bs.position);
      this.setSlopeAlignedRotation(model.root, bs.groundNormal, bs.heading);
    } else if (mover === 'foot') {
      this.walker.reset(x, z, heading, t);
      const ws = this.walker.state;
      this.pedestrian.root.position.copy(ws.position);
      this.pedestrian.root.rotation.y = ws.heading;
    } else if (mover === 'boat') {
      this.boatPhysics.reset(x, z, heading, t);
    } else {
      this.carPhysics.reset(x, z, heading);
      this.audio.resetDriving();
      const cs = this.carPhysics.state;
      this.carModel.root.position.copy(cs.position);
      this.setSlopeAlignedRotation(this.carModel.root, cs.groundNormal, cs.heading);
    }
  }

  /**
   * The full map's jump to the MTB trails (Gibki Park at Przełęcz Przegibek), and Backspace on
   * them: the player arrives on the MTB at the trailhead, facing the start arches. Whatever the
   * player was in stays where it was, as a map jump leaves a bike or the boat (the car is
   * parked, the road bike stands on its stand, the boat drifts), and the MTB comes along from
   * wherever it was.
   */
  private startTrailheadJump(parkId?: TrailParkId): void {
    if (!this.started) return;
    const mp = this.mtbBikePhysics.state.position;
    const park = parkId ? parkById(parkId) : (parkAt(mp.x, mp.z) ?? MTB_PARKS[0]);
    const spawn = park.spawn;
    const t = this.clock.elapsedTime;
    if (this.activeVehicle === 'boat') {
      const bs = this.boatPhysics.state;
      this.scene.add(this.pedestrian.root);
      this.boatPhysics.reset(bs.position.x, bs.position.z, bs.heading, t);
    } else if (this.activeVehicle === 'car') {
      this.stopCar();
    } else if (this.activeVehicle === 'roadbike') {
      const bs = this.roadBikePhysics.state;
      this.roadBikePhysics.reset(bs.position.x, bs.position.z, bs.heading);
      this.placeParkedBike('roadbike', false);
    }
    const { model } = this.bikeParts('mtb');
    model.setRiderVisible(true);
    model.bodyGroup.rotation.set(0, 0, 0);
    if (this.isDark()) model.setHeadlights(true);
    if (this.activeVehicle !== 'mtb') this.setMode('mtb');
    // Flown in, not ridden: places count after real travel, and a run's clock stops
    this.discoveries.noteJump();
    this.runs.noteJump('jump');
    this.achievements.noteRelocate();
    const destY = getTerrainHeight(spawn.x, spawn.z) + getRaisedSurfaceLift(spawn.x, spawn.z) + ROAD_SURFACE_LIFT.secondary;
    this.relocate({
      kind: 'trails',
      destX: spawn.x,
      destZ: spawn.z,
      destY,
      destHeading: spawn.heading,
      // The MTB, whatever was active when the jump began (a jump can be retargeted mid-way)
      arrive: (r) => {
        if (this.activeVehicle !== 'mtb') this.setMode('mtb');
        this.placeActiveMover(r.destX, r.destZ, r.destHeading);
      },
    });
  }

  /**
   * Every jump goes through here: the map's jump, the jump to the trails, Backspace, and a
   * resumed save whose spot was not built in time behind the loading screen.
   *
   * 1. cover: the view frosts over (MoodFilter veil). On desktop a map jump first lifts the
   *    camera off into the sky, the old swoop; on a phone, and for Backspace anywhere, it frosts
   *    over in place (no long flight over a half-built valley on a phone GPU).
   * 2. hold: the mover is put down at the destination and held there, nothing is drawn (the
   *    frosted last frame stays on screen) and the world around the destination is built at
   *    the masked budget, until nothing within READY_RADIUS is left (at most HOLD_CAP).
   *    NPC traffic and villagers keep running, so the street is lived in when the view clears.
   * 3. reveal: the view clears as the camera comes down to the mover (desktop map jump) or
   *    settles behind it; control comes back at the end.
   *
   * A new jump while one runs takes over its destination: during cover it just flies on,
   * during hold the mover goes to the new place at once and the wait starts again, during
   * reveal the view frosts over again from where it is.
   */
  private relocate(spec: {
    kind: RelocationKind;
    destX: number;
    destZ: number;
    destY: number;
    destHeading: number;
    arrive: (r: Relocation) => void;
    settle?: (r: Relocation) => void;
  }): void {
    this.startBrake = null;
    this.footActions.endAll(true);
    this.look.reset();
    this.loopRace.start(null);
    this.hoops.abort();
    this.keys.clear();
    this.mobile.setJumping(true);
    this.mobile.reset();
    const flight = (spec.kind === 'jump' || spec.kind === 'trails') && QUALITY.name === 'desktop';
    const cur = this.relocation;
    if (cur) {
      Object.assign(cur, spec, { arrived: false, settle: spec.settle });
      if (cur.phase === 'hold') {
        cur.t = 0;
        this.arriveRelocation(cur);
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
    const start = this.getActiveState().position;
    const hopDist = Math.hypot(spec.destX - start.x, spec.destZ - start.z);
    this.relocation = {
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
      startHeading: this.camHeading,
      fromPos: this.camera.position.clone(),
      fromQuat: this.camera.quaternion.clone(),
      cruiseAlt: Math.max(start.y, spec.destY) + THREE.MathUtils.clamp(68 + hopDist * 0.035, 72, 135),
    };
    if (flight) {
      this.carModel.setInteriorView(false);
      this.roadBikeModel.setPovView(false);
      this.mtbBikeModel.setPovView(false);
    }
    this.teleportRing.visible = false;
  }

  /** The mover goes to the destination (the view is covered): held there until the reveal. */
  private arriveRelocation(r: Relocation): void {
    // Any other jump takes the player away from a match
    if (r.kind !== 'match') this.footActions.endAll();
    r.arrive(r);
    r.arrived = true;
    this.camHeading = r.destHeading;
    this.camCollision.reset();
    this.world.update(this.clock.elapsedTime, this.timeOfDayHours, this.getActiveState().position);
  }

  /** Camera pose at `eye` looking at `target`, as Camera.lookAt makes it. */
  private lookQuat(eye: THREE.Vector3, target: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
    this.relocMat.lookAt(eye, target, this.camera.up);
    return out.setFromRotationMatrix(this.relocMat);
  }

  private readonly relocMat = new THREE.Matrix4();
  private readonly relocEye = new THREE.Vector3();
  private readonly relocTarget = new THREE.Vector3();
  private readonly relocQuat = new THREE.Quaternion();

  /** Advances the jump: the camera, the veil, the wait for the world; ends it when the view is clear. */
  private updateRelocation(dt: number, elapsed: number, colliders: ColliderBox[]): void {
    const r = this.relocation;
    if (!r) return;
    r.t += dt;
    const smooth = (u: number): number => {
      const c = THREE.MathUtils.clamp(u, 0, 1);
      return c * c * (3 - 2 * c);
    };

    if (r.phase === 'cover') {
      const dur = r.flight ? RELOC_COVER_FLIGHT : RELOC_COVER_PLACE;
      const k = smooth(r.t / dur);
      // Flight: the frost closes over the second half of the lift-off
      const v = r.flight ? smooth((r.t - dur * 0.3) / (dur * 0.7)) : k;
      r.veil = r.veilFrom + (1 - r.veilFrom) * v;
      if (r.flight) {
        this.relocEye.set(r.startX + Math.sin(r.startHeading) * 20, r.cruiseAlt, r.startZ + Math.cos(r.startHeading) * 20);
        this.lookQuat(this.relocEye, this.relocTarget.set(r.startX, r.startY, r.startZ), this.relocQuat);
        this.camera.position.lerpVectors(r.fromPos, this.relocEye, k);
        this.camera.quaternion.slerpQuaternions(r.fromQuat, this.relocQuat, k);
        this.camFov = THREE.MathUtils.lerp(60, 72, k);
      } else {
        this.updateCamera(dt, elapsed, colliders);
      }
      if (r.t >= dur && !this.jumpFrozen) {
        // One frame fully frosted is drawn before anything is held (it stays on screen)
        r.veil = 1;
        if (r.coverDone) {
          r.phase = 'hold';
          r.t = 0;
          if (!r.arrived) this.arriveRelocation(r);
        }
        r.coverDone = true;
      }
    } else if (r.phase === 'hold') {
      r.veil = 1;
      r.held += dt;
      const ready = this.world.isReadyAround(r.destX, r.destZ, RELOC_READY_RADIUS);
      if ((ready || r.t >= RELOC_HOLD_CAP) && !this.jumpFrozen) {
        r.settle?.(r);
        // Still undrawn: whatever the hold built (and the core's or a chunk's textures never
        // drawn so far) goes to the GPU now, not in the reveal's first frame
        warmScene(this.scene);
        r.phase = 'reveal';
        r.t = 0;
        this.camHeading = r.destHeading;
        this.camCollision.reset();
        // Where a flight comes down from: high behind the destination, looking at it
        const fwdX = -Math.sin(r.destHeading);
        const fwdZ = -Math.cos(r.destHeading);
        r.fromPos.set(r.destX - fwdX * 22, r.cruiseAlt, r.destZ - fwdZ * 22);
        this.lookQuat(r.fromPos, this.relocTarget.set(r.destX, r.destY, r.destZ), r.fromQuat);
      }
    } else {
      const dur = r.flight ? RELOC_REVEAL_FLIGHT : RELOC_REVEAL_PLACE;
      const u = THREE.MathUtils.clamp(r.t / dur, 0, 1);
      r.veil = 1 - smooth(r.t / (r.flight ? dur * 0.7 : dur));
      // The chase pose the camera ends in (any mover, any camera mode)
      this.updateCamera(dt, elapsed, colliders);
      if (r.flight) {
        const k = 1 - Math.pow(1 - u, 3); // snappy ease-out descent
        this.camera.position.lerpVectors(r.fromPos, this.camera.position, k);
        this.camera.quaternion.slerpQuaternions(r.fromQuat, this.camera.quaternion, k);
        this.camFov = THREE.MathUtils.lerp(72, 60, k);
        // The car settles onto its suspension
        const drop = Math.max(0, 1 - u * 1.4);
        if (this.activeVehicle === 'car') this.carModel.bodyGroup.position.y = drop * drop * 0.55;
      } else {
        // Settles down behind the mover from a little above
        this.camera.position.y += (1 - u) * (1 - u) * 1.6;
      }
      // The touchdown ring belongs to the descent: seen from the falling camera it is a ring
      // on the ground. Without a flight (phones, Backspace, a jump taken over mid-reveal) the
      // camera is already low behind the mover, where the ring would only be a wide band
      // across the road behind it, so there is none.
      if (r.flight) this.updateTouchdownRing(r, u);
      if (u >= 1) this.finishRelocation();
    }

    if (r.flight && Math.abs(this.camera.fov - this.camFov) > 0.01) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** The touchdown ring at reveal progress `u`: expanding, fading in and out, draped on the ground. */
  private updateTouchdownRing(r: Relocation, u: number): void {
    const ring = this.teleportRing;
    const scale = 0.7 + u * 2.6;
    const pos = ring.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const base = this.teleportRingBase;
    // On what every wheel stands on (asphalt, kerbs and pavements, bridge decks), a little above
    // it, so the ring is never cut by the road's crossfall or a raised pavement
    for (let i = 0; i < base.length; i += 3) {
      const x = base[i] * scale;
      const z = base[i + 2] * scale;
      arr[i] = x;
      arr[i + 1] = getWheelSurfaceY(r.destX + x, r.destZ + z, true, r.destY) - r.destY + 0.06;
      arr[i + 2] = z;
    }
    pos.needsUpdate = true;
    ring.position.set(r.destX, r.destY, r.destZ);
    ring.visible = true;
    this.teleportRingMat.opacity = Math.sin(u * Math.PI) * 0.75;
  }

  private endTouchdown(r: Relocation): void {
    this.teleportRing.visible = false;
    if (r.flight && this.activeVehicle === 'car') this.carModel.bodyGroup.position.y = 0;
  }

  /** The view is clear: control comes back (also: a debug scene ends a jump at once). */
  private finishRelocation(): void {
    const r = this.relocation;
    if (!r) return;
    if (!r.arrived) this.arriveRelocation(r);
    this.endTouchdown(r);
    this.relocation = null;
    this.mobile.setJumping(false);
    this.jumpFrozen = false;
    if (r.flight) {
      this.camFov = 60;
      this.camera.fov = 60;
      this.camera.updateProjectionMatrix();
    }
    this.camHeading = r.destHeading;
    this.camCollision.reset();
    this.world.trails.holdForcing = false;
    this.mood.setVeil(0, this.veilColor());
    this.saveSession(true);
    if (r.kind === 'jump' || r.kind === 'trails') this.hud.showToast(`Przeskoczono: ${this.locator.locate(r.destX, r.destZ).title}`, 2200);
  }

  /** The veil's colour: the fog's (sky at the horizon), so it follows the hour and the weather. */
  private veilColor(): THREE.Color {
    return this.scene.fog instanceof THREE.Fog ? this.scene.fog.color : (this.scene.background as THREE.Color);
  }

  /** Where resetActive() would take the player now, as the touch menu's button says it. */
  private homeLabel(): string {
    switch (this.activeVehicle) {
      case 'foot':
        return 'Wróć do auta';
      case 'car':
        return 'Wróć na start';
      case 'boat':
        return 'Wróć do przystani';
      default: {
        const p = this.mtbBikePhysics.state.position;
        return this.activeVehicle === 'mtb' && isInTrailArea(p.x, p.z) ? 'Wróć na górę tras' : 'Wróć do stojaka';
      }
    }
  }

  /** Backspace: send whatever the player is using back home (on the MTB trails: back up to the trailhead). */
  private resetActive(): void {
    if (this.activeVehicle === 'mtb') {
      const p = this.mtbBikePhysics.state.position;
      if (isInTrailArea(p.x, p.z)) {
        this.startTrailheadJump();
        return;
      }
    }
    this.camCollision.reset();
    this.runs.noteJump('reset');
    if (this.onTrainer) {
      // Home to the rack's street, not into the rack: a rider on the trainer has no hands to steer out of it
      const slot = this.bikeSlots[this.activeVehicle === 'roadbike' ? 0 : 1] ?? { ...this.spawnPose };
      this.jumpToRidePath(slot.x, slot.z, slot.heading, this.activeVehicle as BikeMode);
      return;
    }
    this.discoveries.noteJump();
    this.achievements.noteRelocate();
    const mover = this.activeVehicle;
    let x: number;
    let z: number;
    let h: number;
    let settle: ((r: Relocation) => void) | undefined;
    if (mover === 'car') {
      ({ x, z, heading: h } = this.spawnPose);
    } else if (mover === 'roadbike' || mover === 'mtb') {
      const slot = this.bikeSlots[mover === 'roadbike' ? 0 : 1];
      const cur = this.bikePhysics.state;
      ({ x, z, heading: h } = slot ? this.rideOutPose(slot) : { x: cur.position.x, z: cur.position.z, heading: cur.heading });
    } else if (mover === 'boat') {
      ({ x, z, heading: h } = this.boatMooring);
    } else {
      // On foot: back beside the car, on the side clear of colliders (looked for once the
      // ground there is built, at the reveal)
      const cs = this.carPhysics.state;
      [x, z] = this.offsetPose(cs.position.x, cs.position.z, cs.heading, -1.65, 0.25);
      h = cs.heading;
      settle = (r) => {
        const c = this.carPhysics.state;
        const [sx, sz] = this.findStepOutSpot(c.position.x, c.position.z, c.heading, [
          [-1.65, 0.25],
          [1.65, 0.25],
          [0, 3.3],
        ]);
        r.destX = sx;
        r.destZ = sz;
        this.placeActiveMover(sx, sz, c.heading);
      };
    }
    this.haltActiveMover();
    this.relocate({
      kind: 'reset',
      destX: x,
      destZ: z,
      destY: getTerrainHeight(x, z),
      destHeading: h,
      arrive: (r) => this.placeActiveMover(r.destX, r.destZ, r.destHeading),
      settle,
    });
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
    const trainer = this.onTrainer;
    // On the trainer the ride goes on behind the map or the help: the legs do not stop
    const blocked = !this.started || this.relocation !== null || (!trainer && (this.hud.inputBlocked || this.trainerHud.isOpen || this.mobile.menuOpen));
    const touch = this.mobile.readInput(dt, blocked);
    if (this.startBrake?.run.mover === this.activeVehicle) {
      return { throttle: 0, brake: this.isOnBike() ? 1 : 0, steer: 0, handbrake: this.activeVehicle === 'car', sprint: false };
    }
    if (blocked) {
      return { throttle: 0, brake: 0, steer: 0, handbrake: false, sprint: false };
    }
    // The debug autopilot (DebugApi.autopilot) drives with the same controls
    const pilot = this.debug?.input?.(dt);
    if (pilot) return pilot;
    if (trainer) return this.readTrainerInput(dt, touch);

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
    const contact = emitting && !this.carPhysics.airborne && !cs.inWater && cs.suspensionBounce < 0.09;
    const powder = this.weather.snowOnGround;
    const onTarmac = contact && cs.isOnRoad && !powder;
    const burn = onTarmac ? this.carPhysics.burnout : 0;
    const target = Math.max(onTarmac && cs.isDrifting ? slide : 0, burn > 0.25 ? burn : 0);
    const k = target > this.smokeIntensity ? 9 : 3.2;
    this.smokeIntensity += (target - this.smokeIntensity) * Math.min(1, dt * k);
    const intensity = onTarmac && this.smokeIntensity > 0.04 ? this.smokeIntensity : 0;
    // Spinning tyres fling the smoke out behind the car
    const fling = 7 * burn;

    const rightX = Math.cos(cs.heading);
    const rightZ = -Math.sin(cs.heading);
    const fwdX = -Math.sin(cs.heading);
    const fwdZ = -Math.cos(cs.heading);
    // Tyres throw loose powder or mud, especially in a slide or burnout,
    // a light spatter whenever the car is driven hard across the grass
    const speed = Math.hypot(cs.vx, cs.vz);
    let mud = 0;
    if (contact && (!cs.isOnRoad || powder)) {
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
          dt,
          false,
          powder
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

  /**
   * A bike on the MTB trails' dirt: pale grit and dust off the rear wheel in the dry (more when
   * braking or sliding), mud flung off both wheels when the dirt is wet, nothing on a timber
   * bridge, in water or anywhere else; the tyres' roll heard on dirt and on timber. Every
   * effect ends with the condition (off the dirt, off the bike, stopped).
   */
  private updateBikeTrailFx(dt: number): void {
    const onBike = this.isOnBike();
    const physics = this.bikePhysics;
    const bs = physics.state;
    const contact = onBike && !bs.inWater && !physics.airborne;
    const surface = contact ? physics.trailSurface : null;
    const speed = Math.hypot(bs.vx, bs.vz);
    const wet = this.weather.wetness;
    let dust = 0;
    let mud = 0;
    let grit = 0;
    const powder = contact && this.weather.snowOnGround;
    if (powder && speed > 2.2) {
      mud = Math.min(1, (speed - 2.2) / 13);
    } else if (surface === 'dirt' && speed > 2.2) {
      const hard = bs.isBraking || bs.isDrifting || Math.abs(bs.lateralSpeed) > 1.2 ? 1 : 0;
      const base = Math.min(1, (speed - 2.2) / 9);
      if (wet > 0.35) mud = Math.min(1, base * 0.35 + hard * 0.55);
      else {
        dust = Math.min(1, base * 0.4 + hard * 0.5) * (1 - wet * 2);
        grit = hard * base;
      }
    }
    const fwdX = -Math.sin(bs.heading);
    const fwdZ = -Math.cos(bs.heading);
    const rx = bs.position.x - fwdX * 0.55;
    const rz = bs.position.z - fwdZ * 0.55;
    this.tireSmoke.emitFromTire('bike-rear', rx, bs.position.y, rz, bs.vx * 0.3, bs.vz * 0.3, dust * 0.55, true, dt);
    if (mud > 0) {
      this.mudSpray.emit(rx, bs.position.y, rz, -fwdX, -fwdZ, bs.vx, bs.vz, mud * 0.45, dt, false, powder);
      this.mudSpray.emit(bs.position.x + fwdX * 0.55, bs.position.y, bs.position.z + fwdZ * 0.55, -fwdX, -fwdZ, bs.vx, bs.vz, mud * 0.2, dt, false, powder);
    } else if (grit > 0.1) {
      this.mudSpray.emit(rx, bs.position.y, rz, -fwdX, -fwdZ, bs.vx, bs.vz, grit * 0.35, dt, true);
    }
    this.audio.setTrailRoll(!powder && surface && speed > 0.8 ? Math.min(1, speed / 12) : 0, surface === 'wood', wet);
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
        getRoadSurfaceHeight(dx, dz, pos.y),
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
    if (!this.started || this.match.active) return;
    const s = this.getActiveState();
    const speed = Math.abs(s.speedKmh);

    // Lens: 60° exterior (68° in car cockpit or bike POV so bars/hoods/wheel & road frame cleanly)
    const baseFov = (this.activeVehicle === 'car' || this.isOnBike()) && this.effectiveCameraMode() === 'interior' ? 68 : 60;
    const targetFov = baseFov + 3.5 * THREE.MathUtils.smoothstep(speed, 50, 150);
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
    if (this.match.active) {
      this.match.film(this.camera, dt);
      return;
    }
    const s = this.getActiveState();
    const isBike = this.isOnBike();
    const camMode = this.effectiveCameraMode();

    // Target car-local camera offsets so every camera switch flows smoothly along the car's
    // own axis (higher/lower & closer/further) with zero world-space velocity lag.
    let tBack: number;
    let tHeight: number;
    let tRight = 0;
    let tLookAhead: number;
    let tLookY: number;
    let tLookRight = 0;

    // Smooth cinematic opening glide: starts on a grounded low rear-left 3/4 hero angle
    // framing the Skyline and the flashing level crossing ahead, then eases into chase view
    // with zero cut or snap. Speeds up gently if the player accelerates early.
    const inIntroSweep =
      this.introCinema &&
      this.activeVehicle === 'car' &&
      camMode === 'chase' &&
      this.introCamElapsed < ViceVillageGame.INTRO_SWEEP_DURATION;
    if (inIntroSweep) {
      const rate = Math.abs(s.speedKmh) > 3 ? 2.0 : 1.0;
      if (this.started) {
        this.introCamElapsed = Math.min(
          ViceVillageGame.INTRO_SWEEP_DURATION,
          this.introCamElapsed + dt * rate
        );
      }
      const p = this.introCamElapsed / ViceVillageGame.INTRO_SWEEP_DURATION;
      const u = 1 - Math.pow(1 - p, 3); // cubic ease-out
      const chaseBack = 8.2 + (s.speedKmh / 160) * 1.1;
      tBack = THREE.MathUtils.lerp(6.4, chaseBack, u);
      tHeight = THREE.MathUtils.lerp(2.15, 3.5, u);
      tRight = THREE.MathUtils.lerp(-2.2, 0, u);
      tLookAhead = THREE.MathUtils.lerp(6.5, 5.2, u);
      tLookY = THREE.MathUtils.lerp(1.05, 1.15, u);
    } else if (this.activeVehicle === 'foot') {
      // Over-the-shoulder follow, pulled back a little when running and higher when swimming
      const swim = this.walker.pose === 'swim';
      const close = camMode === 'close';
      tBack = (close ? 2.7 : 4.3) + (close ? 0 : Math.min(0.6, s.speedKmh * 0.03)) + (swim ? 0.6 : 0);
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
        tBack = 9.4 + (s.speedKmh / 60) * 1.3;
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
    } else if (isBike && camMode === 'interior') {
      const bike = this.getActiveBikeModel();
      tBack = bike.povEyeLocal.z;
      tHeight = bike.povEyeLocal.y;
      tLookAhead = -bike.povLookLocal.z;
      tLookY = bike.povLookLocal.y;
    } else if (camMode === 'hood') {
      tBack = isBike ? -0.36 : -0.95;
      tHeight = isBike ? (this.activeVehicle === 'mtb' ? 1.54 : 1.48) : 1.12;
      tLookAhead = 22;
      tLookY = isBike ? 1.32 : 1.02;
    } else if (camMode === 'close') {
      tBack = isBike ? 3.2 : 5.6;
      tHeight = isBike ? 1.65 : 2.35;
      tLookAhead = isBike ? 3.5 : 5.0;
      tLookY = 1.15;
    } else {
      tBack = isBike
        ? 4.6 + (s.speedKmh / 48) * 0.575
        : 8.2 + (s.speedKmh / 160) * 1.1;
      tHeight = isBike ? 2.2 : 3.5;
      tLookAhead = isBike ? 3.5 : 5.2;
      tLookY = 1.15;
    }

    // Smooth frame-rate-independent glide between camera modes in car-local space.
    // During the opening sweep or warmup frames (dt === 0), follow the eased curve directly.
    const alpha = !this.started || inIntroSweep ? 1 : 1 - Math.exp(-dt * 9.5);
    this.camBack = THREE.MathUtils.lerp(this.camBack, tBack, alpha);
    this.camHeight = THREE.MathUtils.lerp(this.camHeight, tHeight, alpha);
    this.camRight = THREE.MathUtils.lerp(this.camRight, tRight, alpha);
    this.camLookAhead = THREE.MathUtils.lerp(this.camLookAhead, tLookAhead, alpha);
    this.camLookY = THREE.MathUtils.lerp(this.camLookY, tLookY, alpha);
    this.camLookRight = THREE.MathUtils.lerp(this.camLookRight, tLookRight, alpha);

    // Body-aware bike camera arc: when transitioning past the rider's head/helmet
    // (close -> hood -> POV -> chase), lift smoothly over the helmet instead of flying
    // through the inside of the rider's head.
    let bikeArcLift = 0;
    const headTopY = this.activeVehicle === 'mtb' ? 1.78 : 1.62;
    const clearY = headTopY + 0.24;
    if (isBike) {
      const distToTarget = Math.abs(this.camBack - tBack);
      const inTransit = distToTarget > 0.06 || (camMode === 'interior' && Math.abs(this.camHeight - tHeight) > 0.06);
      if (inTransit && this.camBack > -0.26 && this.camBack < 0.95) {
        // Smooth bell curve peaking directly over the rider's head/shoulders (z ≈ 0.22)
        const u = THREE.MathUtils.clamp((this.camBack + 0.26) / 1.21, 0, 1);
        const bell = Math.sin(u * Math.PI);
        // Taper the arc out smoothly as the camera arrives at its final POV eye position
        const settle = camMode === 'interior' ? THREE.MathUtils.smoothstep(distToTarget, 0.02, 0.22) : 1;
        bikeArcLift = bell * bell * settle;
      }
    }
    const effectiveCamHeight = isBike
      ? Math.max(this.camHeight, THREE.MathUtils.lerp(this.camHeight, clearY, bikeArcLift))
      : this.camHeight;

    // Show cockpit interior / bike POV only once the camera actually settles at the eye
    // (or while still inside the helmet envelope on frame 1 of leaving POV).
    const inCarInterior = this.activeVehicle === 'car' && camMode === 'interior';
    const inBikePov = isBike && camMode === 'interior';
    const settledBikePov =
      inBikePov &&
      Math.abs(this.camBack - tBack) < 0.08 &&
      Math.abs(this.camHeight - tHeight) < 0.1;
    const insideRiderHead =
      isBike && this.camBack > -0.22 && this.camBack < 0.42 && effectiveCamHeight < headTopY;
    const bikePovHidden = settledBikePov || insideRiderHead;
    this.carModel.setInteriorView(inCarInterior);
    this.roadBikeModel.setPovView(this.activeVehicle === 'roadbike' && bikePovHidden);
    this.mtbBikeModel.setPovView(this.activeVehicle === 'mtb' && bikePovHidden);
    this.hud.setSpeedPanelHidden(inCarInterior);

    // Shortest-angle heading follow: tightly locked to vehicle axis in hood/interior,
    // smoothly trailing in chase/close so cornering & drifting feel natural.
    let dHeading = s.heading - this.camHeading;
    while (dHeading > Math.PI) dHeading -= Math.PI * 2;
    while (dHeading < -Math.PI) dHeading += Math.PI * 2;
    const isCloseOrInterior = camMode === 'hood' || camMode === 'interior' || this.camBack < 1.2;
    const followRate = this.activeVehicle === 'foot' ? 5 : this.activeVehicle === 'boat' ? 4 : isBike ? 9 : 7.5;
    const headingRate = isCloseOrInterior ? 1 : 1 - Math.exp(-dt * followRate);
    this.camHeading += dHeading * headingRate;

    // The player's own turn of the camera. On board it turns the head, outside it carries the
    // camera round the mover (the car's seats and the boat's helm leave less room to turn)
    const onBoard = camMode === 'hood' || camMode === 'interior';
    this.look.update(dt, s.forwardSpeed > 1, onBoard ? (camMode === 'hood' && this.activeVehicle !== 'boat' ? 1.5 : 2.1) : Infinity);
    const { yaw, pitch } = this.look;

    // Once settled inside the cockpit or bike POV, bind directly to bodyGroup so lean/pitch
    // stays pixel-locked with the dashboard/handlebars.
    if (
      (inCarInterior || inBikePov) &&
      Math.abs(this.camBack - tBack) < 0.04 &&
      Math.abs(this.camHeight - tHeight) < 0.03
    ) {
      if (inCarInterior) {
        this.carModel.getInteriorCameraPose(this.interiorCamPos, this.interiorCamLook);
      } else {
        this.getActiveBikeModel().getPovCameraPose(this.interiorCamPos, this.interiorCamLook);
      }
      this.camera.position.copy(this.interiorCamPos);
      this.camera.lookAt(this.interiorCamLook);
      // A phone's buttons cover the bottom of the view: look down until the bike computer is above them
      if (!inCarInterior && document.documentElement.classList.contains('touch-ui')) this.camera.rotateX(-0.19);
      this.turnHead(yaw, pitch);
      this.camCollision.reset();
      return;
    }
    const viewHeading = this.camHeading + (onBoard ? 0 : yaw);
    const fwdX = -Math.sin(viewHeading);
    const fwdZ = -Math.cos(viewHeading);
    const rightX = Math.cos(viewHeading);
    const rightZ = -Math.sin(viewHeading);
    // Rise per metre travelled forward on the current slope
    const fwdSlope = -(s.groundNormal.x * fwdX + s.groundNormal.z * fwdZ) / s.groundNormal.y;

    // Up and down: along a circle round the mover, from just above the ground to nearly overhead;
    // what is left of a look upwards tips the view towards the sky
    let back = this.camBack;
    let height = effectiveCamHeight;
    let ahead = this.camLookAhead;
    let skyward = 0;
    if (!onBoard && pitch !== 0 && back > 0.5) {
      const rise = height - this.camLookY;
      const r = Math.hypot(back, rise);
      const usual = Math.atan2(rise, back);
      const wanted = usual + pitch;
      const angle = THREE.MathUtils.clamp(wanted, Math.min(usual, -0.03), 1.35);
      back = r * Math.cos(angle);
      height = this.camLookY + r * Math.sin(angle);
      ahead *= THREE.MathUtils.clamp(Math.cos(angle) / Math.cos(usual), 0, 1);
      skyward = Math.max(0, angle - wanted);
    }
    const camX = s.position.x - fwdX * back + rightX * this.camRight;
    const camZ = s.position.z - fwdZ * back + rightZ * this.camRight;
    // Eased: a kerb lifts the wheels at once, the view follows with the body
    const eyeY = s.position.y - s.bodySag;
    let camY = eyeY + height + (this.camBack < 0 ? fwdSlope * -this.camBack : 0);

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
      s.position.x + fwdX * ahead + rightX * this.camLookRight,
      eyeY + this.camLookY + fwdSlope * ahead,
      s.position.z + fwdZ * ahead + rightZ * this.camLookRight
    );
    if (onBoard) this.turnHead(yaw, pitch);
    else if (skyward > 0) this.camera.rotateX(skyward);
  }

  /** Turns the camera where it is: to the side about the vertical, then up or down. */
  private turnHead(yaw: number, pitch: number): void {
    if (yaw === 0 && pitch === 0) return;
    this.camera.rotateOnWorldAxis(this.worldUp, yaw);
    this.camera.rotateX(THREE.MathUtils.clamp(-pitch, -0.75, 0.75));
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
    if (this.watching) {
      const { seat, x, z } = this.watching;
      const p = w.state.position;
      // Any step gets the player up; so does being put somewhere else
      if (input.throttle || input.brake || input.steer || Math.hypot(p.x - x, p.z - z) > 0.05) this.watching = null;
      else {
        const s = TERRACE_PLAYER_SEATS[seat];
        this.pedestrian.root.position.set(s.x, s.y - 0.96, s.z);
        this.pedestrian.root.rotation.y = s.heading;
        this.pedestrian.update(dt, { speed: 0, turnRate: 0, pose: 'sit', running: false });
        return;
      }
    }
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
      const lake = WATER_BODIES[waterBodyAt(ws.position.x, ws.position.z)].locative;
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

  /** The player as NPC drivers see them: null on and in the water, and while a jump holds them. */
  private trafficPlayer(): TrafficPlayer | null {
    const s = this.getActiveState();
    if (this.activeVehicle === 'boat' || s.inWater || this.match.active) return null;
    const p = this.trafficPlayerScratch;
    const car = this.activeVehicle === 'car';
    const foot = this.activeVehicle === 'foot';
    p.kind = car ? 'car' : foot ? 'foot' : 'bike';
    p.x = s.position.x;
    p.y = s.position.y;
    p.z = s.position.z;
    p.heading = s.heading;
    p.vx = s.vx;
    p.vz = s.vz;
    p.halfLength = car ? 2.2 : foot ? 0.25 : 0.9;
    p.halfWidth = car ? 0.92 : foot ? 0.3 : 0.35;
    p.impact = this.lastImpact;
    return p;
  }

  /**
   * Villagers: they need the active mover (to step out of its way), every vehicle the player
   * has left standing (to walk round it), the player on foot, the NPC cars and the static solids.
   */
  private updateVillagers(dt: number, staticBoxes: readonly ColliderBox[]): void {
    const s = this.getActiveState();
    const list = this.villagerCircleList;
    list.length = 0;
    let k = 0;
    const circle = (x: number, z: number, r: number): void => {
      const c = this.villagerCircles[k++];
      c.x = x;
      c.z = z;
      c.r = r;
      list.push(c);
    };
    // The car (parked or driven) as three circles along its length
    const cs = this.carPhysics.state;
    if (!cs.inWater) {
      const fx = -Math.sin(cs.heading);
      const fz = -Math.cos(cs.heading);
      for (const along of [-1.35, 0, 1.35]) circle(cs.position.x + fx * along, cs.position.z + fz * along, 1.0);
    }
    for (const bike of [this.roadBikePhysics.state, this.mtbBikePhysics.state]) {
      if (!bike.inWater) circle(bike.position.x, bike.position.z, 0.75);
    }
    if (this.activeVehicle === 'foot' && this.walker.pose === 'walk' && !this.match.active) circle(s.position.x, s.position.z, 0.45);
    this.villagers.update({
      dt,
      moverX: s.position.x,
      moverZ: s.position.z,
      moverVX: s.vx,
      moverVZ: s.vz,
      moverKind: this.activeVehicle,
      moverHalfWidth: this.activeVehicle === 'car' ? 0.95 : 0.4,
      viewX: this.camera.position.x,
      viewZ: this.camera.position.z,
      viewDirX: this.villagerViewDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion).setY(0).normalize().x,
      viewDirZ: this.villagerViewDir.z,
      hour: this.timeOfDayHours,
      rain: this.weather.rainIntensity,
      boxes: staticBoxes,
      circles: list,
      cars: this.traffic.getCarPoses(),
      lamps: this.world.lampSpots,
      gates: this.crossing.getTrafficGates(),
      masked: this.relocation !== null && (this.relocation.phase === 'hold' || this.relocation.coverDone),
    });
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
  private animationFrame = 0;
  private animate = (): void => {
    if (hasCrashed()) return;
    this.animationFrame = requestAnimationFrame(this.animate);
    try {
      this.frame();
      this.failedFrames = 0;
    } catch (error) {
      // A WebGL context lost mid-frame will deliver webglcontextlost on the next task
      // and open the recoverable graphics dialog; do not misreport it as a frame crash.
      if (this.renderer.getContext().isContextLost()) return;
      if (++this.failedFrames >= 3) reportCrash('frame', error);
      else console.error(error);
    }
  };

  private resizePending = false;
  private lastResize = -Infinity;

  // Coalesce rotation and browser chrome changes. Never allocate a zero-sized
  // drawing buffer, or resize the HDR targets while the tab is hidden.
  private resizeGraphics(): void {
    const { innerWidth: w, innerHeight: h } = window;
    if (!w || !h || document.hidden || this.renderer.getContext().isContextLost()) return;
    this.resizePending = false;
    const ratio = this.governor.pixelRatio;
    const size = this.renderer.getSize(new THREE.Vector2());
    if (size.x === w && size.y === h && this.renderer.getPixelRatio() === ratio) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setDrawingBufferSize(w, h, ratio);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    this.mood.setSize(w, h, ratio);
    this.lastResize = performance.now();
    this.redrawHeld = true;
  }

  /** What the crash dialog needs from the game (see src/crash/CrashDialog.ts). */
  private installCrashHandler(): void {
    let resumeAudio: (() => void) | undefined;
    installCrashHandler(this.renderer.domElement, {
      graphicsState: () => ({
        phase: this.ready ? 'play' : 'boot',
        tier: QUALITY.name,
        recentlyResized: performance.now() - this.lastResize < 2000,
      }),
      restoreGraphics: () => {
        // Three recreates GL internals before this listener. Scene data and the
        // live game survive, but the GPU-generated reflection maps have no image.
        this.renderer.setRenderTarget(null);
        invalidateTextureUploads();
        this.resizeGraphics();
        restoreBikeReflections(this.renderer, this.roadBikeModel, this.mtbBikeModel);
        this.envIbl.restore();
        this.scene.traverse(node => {
          if (node instanceof THREE.DirectionalLight) node.shadow.needsUpdate = true;
        });
        this.redrawHeld = true;
        this.frame(0);
        if (this.renderer.getContext().isContextLost()) throw new Error('Graphics unavailable after restore');
        this.clock.getDelta();
        this.lastFrameAt = performance.now();
        this.failedFrames = 0;
        resumeAudio?.();
        if (!this.debug?.paused) this.animationFrame = requestAnimationFrame(this.animate);
      },
      // Draw once more and read the canvas in the same task, before the buffer is cleared
      captureFrame: () => {
        if (this.renderer.getContext().isContextLost()) return null;
        this.mood.render();
        return this.renderer.domElement.toDataURL('image/jpeg', 0.85);
      },
      describe: () => {
        const s = this.getActiveState();
        const hours = Math.floor(this.timeOfDayHours);
        const mins = Math.floor((this.timeOfDayHours - hours) * 60);
        return [
          `${this.activeVehicle} • ${this.locator.current.title} • ${Math.round(s.speedKmh)} km/h`,
          `x ${s.position.x.toFixed(1)}  y ${s.position.y.toFixed(1)}  z ${s.position.z.toFixed(1)} • ${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')} • ${this.weather.state}`,
          `${QUALITY.name} @${this.renderer.getPixelRatio()}x • ${window.innerWidth}×${window.innerHeight}`,
        ];
      },
      onCrash: (kind) => {
        cancelAnimationFrame(this.animationFrame);
        this.keys.clear();
        this.mobile?.reset();
        resumeAudio = this.audio?.silence();
        if (kind === 'graphics' && this.ready) progress.flush();
      },
    });
  }

  private frame(forcedDt?: number, draw = true): void {
    const recordDebug = forcedDt === undefined;
    if (recordDebug) this.debug?.onFrameStart?.();

    // Hold the frame rate on phones: fewer pixels when frames run long, more when there is room
    const frameAt = performance.now();
    const nextRatio = this.governor.sample(
      frameAt - this.lastFrameAt,
      this.started && !this.world.isStreaming && document.visibilityState === 'visible'
    );
    this.lastFrameAt = frameAt;
    if (nextRatio !== null) this.resizePending = true;
    if (this.resizePending) this.resizeGraphics();

    const realDt = forcedDt ?? Math.min(0.05, this.clock.getDelta());
    const dt = forcedDt ?? this.debug?.driveDt ?? realDt;
    const elapsed = this.clock.elapsedTime;

    // Gentle real-time day/night progression (~1 game hour per 25 seconds)
    // A match slows the day, and the four-minute funicular trip uses real time.
    const hoursPerSecond = this.world.funicular.aboard ? 1 / 3600 : this.match.active ? 0.0055 : 0.04;
    this.timeOfDayHours = (this.timeOfDayHours + dt * hoursPerSecond) % 24;
    if (this.debug && this.debug.time !== null) this.timeOfDayHours = this.debug.time;

    // Light sensor: headlights come on by themselves whenever it is actually dark (dusk to
    // dawn, measured by the sun's height like the sky and street lamps are) and go off again
    // in daylight. Rain, snow, storms and thick fog count as dark too. L still overrides by hand
    // until the next change between dark and light.
    const isNight = this.isDark();
    // Street plates are retroreflective: readable in headlights at night and in thick weather
    setStreetSignGlow(isNight ? 0.42 : 0);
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
    // Line 139: the timetable, the train (it brakes and sounds its horn for anything on the
    // track: the player and the vehicles nobody is in) and every level crossing
    const railObstacles = this.railObstaclesScratch;
    railObstacles.length = 0;
    const moverPos = this.getActiveState().position;
    railObstacles.push(moverPos, ...parked, ...this.villagers.getWalkers());
    this.crossing.update(dt, {
      hour: this.timeOfDayHours,
      night: isNight,
      fog: this.weather.fogDensity,
      x: moverPos.x,
      z: moverPos.z,
      obstacles: railObstacles,
    });
    const trainSound = this.crossing.getTrainSound();
    if (this.world.funicular.aboard) {
      this.audio.setTrainRumble(this.world.funicular.moving ? 0.18 : 0, 0);
    } else if (trainSound) {
      const { gain, pan } = this.soundAt(trainSound.x, trainSound.z, 38);
      this.audio.setTrainRumble(gain, pan);
    } else {
      this.audio.setTrainRumble(0, 0);
    }
    this.traffic.update(
      dt, this.getActiveState().position, isNight, parked, this.crossing.getTrafficGates(),
      // Detail by distance from the eye (last frame's camera); nothing is drawn past the fog
      this.camera.position, (this.scene.fog instanceof THREE.Fog ? this.scene.fog.far : 620) + 25,
      // People on foot in a car's path (last frame's positions)
      this.villagers.getWalkers(),
      // How busy the roads are, a jump's veil (cars may appear anywhere behind it), what the
      // camera sees (no car appears in view) and wet roads
      {
        hour: this.timeOfDayHours,
        masked: this.relocation !== null && (this.relocation.phase === 'hold' || this.relocation.coverDone),
        camera: this.camera,
        grip: this.weather.gripFactor,
        // Drivers give way at a zebra to anyone on it or waiting to cross
        crossers: this.villagers.getCrossers(),
        player: this.trafficPlayer(),
      }
    );
    // Aircraft lights follow the sun only: a searchlight in daytime rain would look wrong
    const sunDown = Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2) < 0.15;
    // Flights and birds over wherever the player is (gulls over the nearest water)
    const skyFocus = this.getActiveState().position;
    this.skyTraffic.update(dt, elapsed, sunDown, skyFocus.x, skyFocus.z);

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
    for (const c of this.crossing.getColliders(activePos.x, activePos.z)) allColliders.push(c);
    // Villagers walk round the static solids (the list so far), then are solid for every mover
    this.updateVillagers(dt, allColliders);
    for (const c of this.traffic.getDynamicColliders()) allColliders.push(c);
    for (const c of this.villagers.getColliders()) allColliders.push(c);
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
    // While a jump waits behind the veil the mover stays exactly where it was put down
    const moverHeld = this.relocation?.phase === 'hold';
    if (this.match.active) {
      this.updateMatch(dt);
    } else if (moverHeld) {
      // held: no physics, nothing moves (the view is frosted and not drawn)
    } else if (this.activeVehicle === 'car') {
      this.carPhysics.surfaceGrip = this.weather.gripFactor;
      impact = this.carPhysics.update(dt, input, allColliders, this.world.speedBumps);

      const cs = this.carPhysics.state;
      this.carModel.root.position.copy(cs.position);
      this.setSlopeAlignedRotation(this.carModel.root, cs.groundNormal, cs.heading);
      this.carModel.bodyGroup.position.y = cs.suspensionBounce * 0.35 - Math.min(0.07, cs.bodySag);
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
      if (cs.isDrifting && cs.isOnRoad && !cs.inWater && cs.suspensionBounce < 0.09 && !this.weather.snowOnGround) {
        this.placeDriftSkidMarks(cs.position, cs.heading);
      }
    } else if (this.activeVehicle === 'foot') {
      if (this.hoops.active) this.hoops.update(dt, elapsed, this.hud.inputBlocked || this.mobile.menuOpen);
      else if (!this.world.funicular.aboard) this.updateOnFoot(dt, input, allColliders, elapsed);
    } else if (this.activeVehicle === 'boat') {
      // Engine handled with the idle boat below
    } else {
      this.bikePhysics.surfaceGrip = this.weather.gripFactor;
      impact = this.bikePhysics.update(dt, input, allColliders, this.world.speedBumps);

      const bs = this.bikePhysics.state;
      const bikeModel = this.getActiveBikeModel();
      bikeModel.root.position.copy(bs.position);
      this.setSlopeAlignedRotation(bikeModel.root, bs.groundNormal, bs.heading);
      bikeModel.updateVisuals(
        dt,
        bs.forwardSpeed,
        bs.steerAngle,
        bs.isBraking,
        this.bikePhysics.leanAngle,
        this.bikePhysics.frontCompression,
        this.bikePhysics.rearCompression,
        this.bikePhysics.isSprinting,
        this.bikePhysics.pitchAngle,
        // The rider's own cadence; a trainer that does not report one still tells pedalling from coasting
        this.onTrainer ? this.trainer.cadence ?? (this.trainer.power > 0 ? undefined : 0) : undefined
      );
    }

    if (this.isOnBike() && !moverHeld) this.updateBikeComputer(dt);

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

    // Odkrycia: wherever the player is, in whatever they move (not during the opening or a map jump)
    const live = this.started && !this.introCinema && this.relocation === null && !this.match.active;
    this.discoveries.update(s.position.x, s.position.z, this.activeVehicle, live);
    this.updateRuns(dt, elapsed, s, live && !this.world.funicular.aboard);
    this.updateAchievements(dt, s, live && !this.world.funicular.aboard);
    if (live) {
      this.sessionSaveTimer += dt;
      if (this.sessionSaveTimer >= 7) {
        this.sessionSaveTimer = 0;
        this.saveSession(true);
      }
    }

    // Splash when a car or bike plunges into the lake
    if ((this.activeVehicle === 'car' || this.isOnBike()) && s.inWater && !this.wasInWater) {
      this.waterFx.splash(s.position.x, s.position.z, elapsed, 1.6);
      this.audio.playSplash(1);
    }
    this.wasInWater = (this.activeVehicle === 'car' || this.isOnBike()) && s.inWater;

    this.lastImpact = impact;
    if (impact > 0.05) {
      if (impact > 0.15 && this.activeVehicle !== 'boat') this.villagers.hear(s.position.x, s.position.z, 18 + impact * 30);
      if (impact > 0.3) this.camKick = Math.max(this.camKick, Math.min(1, impact));
      this.audio.playCrash(impact);
    }

    // Water warning toast
    this.waterWarnCooldown = Math.max(0, this.waterWarnCooldown - dt);
    if (s.inWater && (this.activeVehicle === 'car' || this.isOnBike()) && this.waterWarnCooldown <= 0) {
      const lake = WATER_BODIES[waterBodyAt(s.position.x, s.position.z)].locative;
      this.hud.showToast(
        `${this.activeVehicle === 'car' ? 'Auto' : 'Rower'} w ${lake}! F: wysiądź i płyń, Backspace: powrót na drogę.`
      );
      this.waterWarnCooldown = 4.0;
    }

    // Playable-area edge suggestion toast (all movers: car, bikes, foot, boat)
    this.boundaryWarnCooldown = Math.max(0, this.boundaryWarnCooldown - dt);
    const atEdge =
      !this.introCinema &&
      this.relocation === null &&
      !this.world.funicular.aboard &&
      isAtPlayableEdge(s.position.x, s.position.z);
    if (atEdge && !this.wasAtPlayableEdge && this.boundaryWarnCooldown <= 0) {
      this.hud.showToast(
        'Tutaj kończy się nasza trasa — daj znać autorowi, żeby rozbudować mapę właśnie w tym kierunku :)',
        4500
      );
      this.boundaryWarnCooldown = 8.0;
    }
    this.wasAtPlayableEdge = atEdge;

    // Interaction hint. During a jump F does nothing (interact()), so nothing is offered: the
    // held mover reads as stopped, but nobody gets in or out of it until the jump ends
    const jumping = this.relocation !== null;
    this.mobile.setJumping(jumping);
    this.mobile.setSeated(this.watching !== null || this.world.funicular.aboard);
    const interactionPrompt = jumping || (this.world.funicular.aboard && this.world.funicular.moving) ? null
      : this.activeVehicle === 'foot' ? this.footActions.find()?.label() ?? null
      : this.activeVehicle === 'boat' ? this.boatExitHint : null;
    // Touch: the button to get out appears once the vehicle has come to rest and goes again
    // when it moves off (two limits, so it does not flicker while creeping)
    const moverSpeed = Math.abs(this.getActiveState().speedKmh);
    this.exitOffered = !jumping && this.activeVehicle !== 'foot' && moverSpeed < (this.exitOffered ? 6 : 2.5);
    this.mobile.updateContext(this.activeVehicle === 'foot' && this.walker.pose === 'swim', interactionPrompt, this.exitOffered);
    this.hud.setPrompt(interactionPrompt);

    // The vehicles nobody is in, on both maps (the one being driven is the player's own dot)
    this.vehicleMarks.length = 0;
    for (const d of this.drivables) {
      if (d.taken()) continue;
      const p = d.at();
      this.vehicleMarks.push({ id: d.id, kind: d.kind, x: p.x, z: p.z });
    }
    this.hud.setVehicleMarks(this.vehicleMarks);

    this.lakeLife.update(dt, elapsed, this.waterFx, this.camera.position);
    this.waterFx.setLight(0.25 + 0.75 * THREE.MathUtils.clamp((Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2) + 0.12) / 0.55, 0, 1));
    this.waterFx.update(dt, elapsed);

    if (this.activeVehicle !== 'car') this.updateTireSmoke(dt, this.carPhysics.state, false);
    this.updateBikeTrailFx(dt);
    this.world.trails.setWetness(this.weather.wetness);
    const sunY = Math.sin(((this.timeOfDayHours - 6) / 24) * Math.PI * 2);
    this.mudSpray.update(dt);
    this.tireSmoke.update(
      dt,
      this.camera,
      this.renderer.domElement.height,
      0.45 + 0.55 * THREE.MathUtils.smoothstep(sunY, -0.1, 0.3)
    );

    // World & audio & HUD updates
    this.world.viewPos.copy(this.camera.position);
    this.world.update(elapsed, this.timeOfDayHours, s.position);
    if (this.world.funicular.aboard) this.updateFunicular();
    // Streaming work (StreamScheduler): its own small budget, a large one while a jump holds the
    // view frosted (nothing else is drawn then); solid work is not forced while movers are held
    this.world.trails.holdForcing = moverHeld;
    this.world.setInstantAppear(this.relocation !== null);
    this.world.stream(moverHeld ? QUALITY.maskBudgetMs : undefined);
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
      const onTarmac = s.isOnRoad && !s.inWater && !this.weather.snowOnGround && s.suspensionBounce < 0.09;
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
      this.hud.setLocation(this.locator.update(s.position.x, s.position.z, s.heading, this.activeVehicle));
      this.hud.update(
        s,
        this.timeOfDayHours,
        activeLightsOn
      );
      // Arrow to the nearest place still to find, relative to where the camera looks
      const target = this.loopRace.active || this.runs.currentPhase === 'running' ? null : this.discoveries.nearest(
        s.position.x,
        s.position.z,
        this.activeVehicle,
        this.activeVehicle === 'foot' && this.walker.pose === 'swim'
      );
      let hudTarget: HudDiscoveryTarget | null = null;
      if (this.loopRace.route || this.play.visible) {
        this.play.update(s.position.x, s.position.z, this.camHeading + this.look.yaw, live && FEATURES.loops && this.runs.currentPhase === 'idle');
      }
      const onTrainer = this.onTrainer;
      this.mobile.setTrainer(onTrainer);
      this.trainerHud.update(onTrainer, onTrainer && live ? this.rideGuide.choice(s.forwardSpeed) : null, this.effectiveCameraMode() === 'interior');
      if (onTrainer && live) this.rideRecorder.roll(s.forwardSpeed * dt);
      if (!onTrainer) {
        this.rideGuide.reset();
        this.trainer.setGrade(0);
        this.trainerGrade = 0;
      }
      this.hud.setLoopTarget(this.loopRace.target);
      if (target) {
        hudTarget = this.discoveryTarget;
        hudTarget.id = target.place.id;
        hudTarget.name = target.place.name;
        hudTarget.distance = target.distance;
        hudTarget.relAngle = target.bearing - this.camHeading - this.look.yaw;
      }
      this.hud.setDiscoveryTarget(hudTarget);
    }

    if (this.relocation) {
      this.updateRelocation(this.jumpFrozen ? 0 : dt, elapsed, allColliders);
      this.mood.setVeil(this.relocation?.veil ?? 0, this.veilColor());
    } else if (this.world.funicular.aboard) {
      this.look.update(dt, false, Infinity);
      this.world.funicular.film(this.camera, this.look.yaw, this.look.pitch);
    } else {
      this.updateCamera(dt, elapsed, allColliders);
      this.applyCameraFeel(dt, elapsed);
      this.applyWatchView(dt);
      this.hoops.applyCamera(this.camera, dt);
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
    // While a jump holds, the grass and bushes are planned where the view will open (the camera
    // is still over the start), so they are built and uploaded behind the veil; and in the
    // reveal, whose first frame still has the camera over the start
    const r = this.relocation;
    const held = r && r.arrived && (r.phase === 'hold' || r.phase === 'reveal') ? r : null;
    this.vegetation?.update(dt, elapsed, this.camera, this.weather.wind, held ? { x: held.destX, z: held.destZ } : null);
    // Portrait thumbs occupy the lower part of the screen. Lift the chase view
    // above them (including during the intro, where touch controls are already shown),
    // and damp smoothly so switching modes or leaving the intro never jolts vertically.
    const viewWidth = window.innerWidth, viewHeight = window.innerHeight;
    const cameraMode = this.effectiveCameraMode();
    const targetViewOffset = !this.world.funicular.aboard && this.mobile.isEnabled && viewHeight > viewWidth && !this.relocation?.flight && !this.match.active
      && (cameraMode === 'chase' || cameraMode === 'close')
      ? Math.round(viewHeight * (viewHeight < 700 ? .14 : .06)) : 0;
    if (!this.started || this.match.active) {
      this.camViewOffset = targetViewOffset;
    } else {
      const k = 1 - Math.exp(-dt * 6);
      this.camViewOffset += (targetViewOffset - this.camViewOffset) * k;
      if (Math.abs(targetViewOffset - this.camViewOffset) < 0.5) this.camViewOffset = targetViewOffset;
    }
    const viewOffset = Math.round(this.camViewOffset);
    const currentView = this.camera.view;
    if (viewOffset > 0) {
      if (!currentView?.enabled || currentView.offsetY !== viewOffset || currentView.fullWidth !== viewWidth || currentView.fullHeight !== viewHeight) {
        this.camera.setViewOffset(viewWidth, viewHeight, 0, viewOffset, viewWidth, viewHeight);
      }
    } else if (currentView?.enabled) this.camera.clearViewOffset();
    this.mood.update(dt, elapsed, this.timeOfDayHours, this.weather);
    // While a jump holds, the frosted frame drawn last stays on screen: the GPU and the frame's
    // time go to building the destination (a resize clears the canvas: draw once then)
    if (draw && (this.relocation?.phase !== 'hold' || this.redrawHeld)) {
      this.redrawHeld = false;
      if (!this.renderer.getContext().isContextLost()) {
        this.carModel.renderMirrors(this.renderer, this.scene);
        this.mood.render();
      }
    }
    if (recordDebug) this.debug?.onFrame?.();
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
  const downloadFillEl = document.getElementById('download-fill')!;
  const downloadPctEl = document.getElementById('download-pct')!;
  const downloadSizeEl = document.getElementById('download-size')!;
  const downloadProgressEl = document.getElementById('download-progress')!;

  // "Pobrano": bytes the boot has downloaded. Held under 100% until the boot stops waiting for
  // files (more of them start as the world is built), and never runs backwards.
  const downloads = new DownloadMeter();
  let downloadShown = 0;
  let downloadsDone = false;
  const megabytes = (bytes: number): string => (bytes / 1048576).toFixed(1);
  const showDownloads = (): void => {
    const { loaded, total } = downloads.snapshot();
    const fraction = downloadsDone ? 1 : total > 0 ? Math.min(0.99, loaded / total) : 0;
    downloadShown = Math.max(downloadShown, fraction);
    const pct = Math.round(downloadShown * 100);
    downloadFillEl.style.width = `${pct}%`;
    downloadPctEl.textContent = `${pct}%`;
    downloadProgressEl.setAttribute('aria-valuenow', String(pct));
    downloadSizeEl.textContent = `${megabytes(loaded)} / ${megabytes(downloadsDone ? loaded : Math.max(total, loaded))} MB`;
  };
  // The timer covers waits; the world build holds the main thread, so every stage update refreshes it too.
  const downloadTimer = window.setInterval(showDownloads, 150);
  showDownloads();
  const finishDownloads = (): void => {
    if (downloadsDone) return;
    downloadsDone = true;
    window.clearInterval(downloadTimer);
    showDownloads();
    downloads.stop();
  };

  let shown = 0;
  const setProgress = (fraction: number, status?: string): void => {
    shown = Math.max(shown, Math.min(1, fraction)); // never run backwards as new items register
    const pct = Math.round(shown * 100);
    fillEl.style.width = `${pct}%`;
    pctEl.textContent = `${pct}%`;
    progressEl.setAttribute('aria-valuenow', String(pct));
    if (status && statusEl.textContent !== status) statusEl.textContent = status;
    if (!downloadsDone) showDownloads();
  };

  const manager = THREE.DefaultLoadingManager;
  let assetsReady = false;
  const assetsLoaded = new Promise<void>((resolve) => {
    manager.onLoad = () => {
      assetsReady = true;
      resolve();
    };
  });
  manager.onProgress = (_url, loaded, total) => {
    setProgress(0.52 + 0.36 * (loaded / total), 'Wczytywanie okolicy…');
  };
  manager.onError = (url) => console.warn(`Asset failed to load: ${url}`);

  // Get the loading screen painted before doing any heavy setup
  setProgress(0.05, 'Przygotowanie trasy…');
  await nextFrame();

  const game = new ViceVillageGame();
  await game.init(setProgress);

  // Debug and screenshot API (window.__vv): always in the dev server, in a production build
  // only with ?debug in the URL. scripts/shot.mjs drives it; AGENTS.md describes it.
  const debugApi = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV || new URLSearchParams(location.search).has('debug')
    ? installDebugApi(game.createDebugHost())
    : null;

  // Wait for remaining downloads (car GLB, landcover, terrain textures) with a safety timeout
  if (!assetsReady) {
    setProgress(0.78, 'Wczytywanie okolicy…');
    const timeout = new Promise<void>((resolve) => window.setTimeout(resolve, 45000));
    await Promise.race([assetsLoaded, timeout]);
  }

  // Wait briefly for initial streamed chunks around spawn/resume so they don't pop during the intro
  const streamDeadline = performance.now() + 4000;
  while (game.isStreaming && performance.now() < streamDeadline) {
    game.pumpStreaming(24);
    await nextFrame();
  }

  finishDownloads();

  // Compile both day & night shader variants and render warmup frames BEHIND the loading screen
  setProgress(0.94, 'Ostatnie przygotowania…');
  await nextFrame();
  await game.prepareFirstFrame();
  if (hasCrashed()) return;

  setProgress(1, 'Ruszamy!');
  game.markReady();
  debugApi?.onGameReady();
  screenEl.classList.add('done');
  window.setTimeout(() => screenEl.remove(), 600);
}

// A boot that throws would leave the loading screen up forever
boot().catch((error: unknown) => reportCrash('boot', error));
